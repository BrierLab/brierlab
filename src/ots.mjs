// Read, complete and re-write OpenTimestamps proofs, with nothing but hashes.
// A proof is a list of steps (add these bytes before, add these after, hash)
// leading from our fingerprint to something a third party vouches for. A new
// proof ends at a calendar server's promise. A complete one ends at the
// transaction tree of a Bitcoin block, which is held in place by proof of
// work, not by a signature.
// Runs the same in Node and in the site's worker.
const enc = new TextEncoder();
const dec = new TextDecoder();
const MAGIC = [0x00, ...enc.encode("OpenTimestamps"), 0x00, 0x00, ...enc.encode("Proof"), 0x00, 0xbf, 0x89, 0xe2, 0xe8, 0x84, 0xe8, 0x92, 0x94];
const SHA256 = 0x08, APPEND = 0xf0, PREPEND = 0xf1, FORK = 0xff, ATTESTATION = 0x00;
export const PENDING = "83dfe30d2ef90c8e";
export const BITCOIN = "0588960d73d71901";
// The only servers a proof is ever completed from.
const CALENDARS = new Set([
  "https://alice.btc.calendar.opentimestamps.org",
  "https://bob.btc.calendar.opentimestamps.org",
  "https://finney.calendar.eternitywall.com",
  "https://btc.calendar.catallaxy.com",
]);
const MAX_STEPS = 2000;

export const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const join = (a, b) => {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
};
const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

function reader(bytes) {
  let at = 0;
  const r = {
    byte() {
      if (at >= bytes.length) throw new Error("the proof ends early");
      return bytes[at++];
    },
    take(n) {
      if (at + n > bytes.length) throw new Error("the proof ends early");
      return bytes.slice(at, (at += n));
    },
    number() {
      let value = 0;
      for (let shift = 0; shift < 49; shift += 7) {
        const b = r.byte();
        value += (b & 0x7f) * 2 ** shift;
        if (!(b & 0x80)) return value;
      }
      throw new Error("a number in the proof is too large");
    },
    bytes: () => r.take(r.number()),
    done: () => at === bytes.length,
  };
  return r;
}

const number = (n) => {
  const out = [];
  do {
    out.push((n % 128) | (n >= 128 ? 0x80 : 0));
    n = Math.floor(n / 128);
  } while (n > 0);
  return out;
};
const withLength = (bytes) => [...number(bytes.length), ...bytes];

// One point on the path: the value reached so far, who vouches for that
// value, and the steps that lead on from it.
async function readPoint(r, value, budget) {
  const point = { value, vouchers: [], steps: [] };
  const one = async (tag) => {
    if (--budget.left < 0) throw new Error("the proof is too long");
    if (tag === ATTESTATION) {
      point.vouchers.push({ kind: hex(r.take(8)), payload: r.bytes() });
      return;
    }
    let next, extra = null;
    if (tag === SHA256) next = await sha256(value);
    else if (tag === APPEND) next = join(value, (extra = r.bytes()));
    else if (tag === PREPEND) next = join((extra = r.bytes()), value);
    else throw new Error(`the proof uses a step this code does not know (0x${tag.toString(16)})`);
    point.steps.push({ tag, extra, to: await readPoint(r, next, budget) });
  };
  let tag = r.byte();
  while (tag === FORK) {
    await one(r.byte());
    tag = r.byte();
  }
  await one(tag);
  return point;
}

function writePoint(point, out) {
  const voucher = (v) => out.push(ATTESTATION, ...v.kind.match(/../g).map((h) => parseInt(h, 16)), ...withLength(v.payload));
  const step = (s) => {
    out.push(s.tag);
    if (s.extra) out.push(...withLength(s.extra));
    writePoint(s.to, out);
  };
  const parts = [...point.vouchers.map((v) => () => voucher(v)), ...point.steps.map((s) => () => step(s))];
  parts.forEach((write, i) => {
    if (i < parts.length - 1) out.push(FORK);
    write();
  });
}

// A proof file: what was stamped (a SHA-256 hash) and the path from it.
export async function readProof(bytes) {
  const r = reader(bytes);
  if (hex(r.take(MAGIC.length)) !== hex(MAGIC)) throw new Error("this is not an OpenTimestamps proof");
  if (r.number() !== 1) throw new Error("this proof is a version this code does not know");
  if (r.byte() !== SHA256) throw new Error("this proof does not start from a SHA-256 hash");
  const digest = r.take(32);
  const path = await readPoint(r, digest, { left: MAX_STEPS });
  if (!r.done()) throw new Error("the proof has bytes left over");
  return { digest, path };
}

export function writeProof({ digest, path }) {
  const out = [...MAGIC, 1, SHA256, ...digest];
  writePoint(path, out);
  return Uint8Array.from(out);
}

function walk(point, visit) {
  visit(point);
  for (const s of point.steps) walk(s.to, visit);
}

// Every Bitcoin block this proof reaches: the block's height and the value
// that must equal that block's transaction tree root.
export function bitcoinBlocks(proof) {
  const found = [];
  walk(proof.path, (p) => {
    for (const v of p.vouchers) if (v.kind === BITCOIN) found.push({ height: reader(v.payload).number(), root: p.value });
  });
  return found;
}

export function promises(proof) {
  const found = [];
  walk(proof.path, (p) => {
    for (const v of p.vouchers) if (v.kind === PENDING) found.push({ point: p, calendar: dec.decode(reader(v.payload).bytes()).replace(/\/+$/, "") });
  });
  return found;
}

// Ask each calendar that made a promise for the rest of the path. Returns
// true if the proof now reaches a Bitcoin block it did not reach before.
export async function complete(proof, { fetcher = fetch, timeout = 8000 } = {}) {
  const before = bitcoinBlocks(proof).length;
  for (const { point, calendar } of promises(proof)) {
    if (!CALENDARS.has(calendar)) continue;
    if (point.steps.length) continue; // this promise was already followed
    try {
      const res = await fetcher(`${calendar}/timestamp/${hex(point.value)}`, { headers: { accept: "application/vnd.opentimestamps.v1" }, signal: AbortSignal.timeout(timeout) });
      if (!res.ok) continue;
      const answer = new Uint8Array(await res.arrayBuffer());
      if (answer.length > 20_000) continue;
      const r = reader(answer);
      const rest = await readPoint(r, point.value, { left: MAX_STEPS });
      if (!r.done()) continue;
      for (const v of rest.vouchers) if (!point.vouchers.some((w) => w.kind === v.kind && hex(w.payload) === hex(v.payload))) point.vouchers.push(v);
      point.steps.push(...rest.steps);
    } catch {}
  }
  return bitcoinBlocks(proof).length > before;
}

// For a stored proof (base64): the completed proof if it could be completed
// just now, otherwise null. A proof already in Bitcoin is left alone.
export async function completed(base64, options) {
  try {
    const proof = await readProof(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    if (bitcoinBlocks(proof).length) return null;
    if (!(await complete(proof, options))) return null;
    const bytes = writeProof(proof);
    const again = await readProof(bytes);
    if (hex(again.digest) !== hex(proof.digest) || !bitcoinBlocks(again).length) return null;
    let text = "";
    for (let i = 0; i < bytes.length; i += 4096) text += String.fromCharCode(...bytes.subarray(i, i + 4096));
    return btoa(text);
  } catch {
    return null;
  }
}
