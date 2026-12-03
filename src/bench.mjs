// The open bench: anyone may seal their own forecasts on the trials in the
// record, and is scored by the same rules as the lab (src/outcomes.mjs).
// A submission is hashed exactly like the lab's own sealed sets (one leaf per
// forecast, folded into one fingerprint), the fingerprint is sent to an
// outside timestamp service, and the sealed file is kept in the REPORTS store.
//
// An entry is a name and a key. The key is made here on the first submission
// and shown once; later submissions under the same name need it. No email,
// no account.
//
// Token holders (only once a token exists, src/token.mjs): an entry sealed
// from a signed-in wallet holding the early-access amount may re-seal daily
// (weekly otherwise), and holders read each sealed file and the field's
// spread from the moment of sealing. Everyone else reads them a week later.
// The fingerprint and its proof are public at once either way.
import { SETTLE, stamp } from "./ondemand.mjs";
import { completed } from "./ots.mjs";
import { leafText } from "./record.mjs";
import { Refused, holds, signedInAs, tokenInfo } from "./token.mjs";

export const METHOD = "outside";
export const HASHING = "leaf = sha256(JSON of {nct, method, probability, model, madeAt}); pairwise sha256 Merkle tree over leaves sorted by nct+method, odd node paired with itself";
const DAY = 86_400_000;
export const HOLD_DAYS = 7; // how long holders read a sealed file before everyone
export const MIN_FORECASTS = 10; // per submission
export const MIN_RANKED = 10; // scored forecasts before an entry is ranked
const FREE_GAP_DAYS = 7;
const MAX_BYTES = 300_000;
const MAX_ENTRIES = 300;
const NEW_PER_DAY = 25;
const PER_VISITOR_PER_DAY = 3;
const MAX_SEALS = 120;

const enc = new TextEncoder();
const hex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (data) => new Uint8Array(await crypto.subtle.digest("SHA-256", typeof data === "string" ? enc.encode(data) : data));
const today = () => new Date().toISOString().slice(0, 10);
const noStore = { headers: { "cache-control": "no-store" } };

// The same tree as src/seal.mjs. Returns each leaf and the root, as hex.
export async function sealForecasts(forecasts) {
  const sorted = [...forecasts].sort((a, b) => (a.nct + a.method < b.nct + b.method ? -1 : 1));
  const leaves = await Promise.all(sorted.map((f) => sha256(leafText(f))));
  let level = leaves;
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      const pair = new Uint8Array(64);
      pair.set(level[i]);
      pair.set(level[i + 1] ?? level[i], 32);
      next.push(await sha256(pair));
    }
    level = next;
  }
  return { root: hex(level[0]), rootBytes: level[0], forecasts: sorted.map((f, i) => ({ ...f, leaf: hex(leaves[i]) })) };
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{2,39}$/;
const MODEL = /^[A-Za-z0-9 ._\-\/:()+,]{2,80}$/;
export const slugOf = (name) => name.trim().toLowerCase().replace(/[ ._]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");

// Check a submission's shape against the trials still open. Throws Refused
// with the reason in plain words.
export function checkSubmission(body, open) {
  const name = String(body?.name ?? "").trim().replace(/\s+/g, " ");
  if (!NAME.test(name)) throw new Refused("The name must be 3 to 40 characters: letters, numbers, spaces, dots, dashes or underscores.");
  const slug = slugOf(name);
  if (slug.length < 3 || /brier|published-forecast|learned-model|statistical-baseline/.test(slug)) throw new Refused("That name is reserved for the lab's own forecasters. Pick another.");
  const model = String(body?.model ?? "").trim().replace(/\s+/g, " ");
  if (!MODEL.test(model)) throw new Refused("Describe the method in 2 to 80 plain characters, for example \"gradient boosting v3\" or \"analyst judgment\".");
  const list = body?.forecasts;
  if (!Array.isArray(list)) throw new Refused("Send the forecasts as a list of {nct, probability}.");
  if (list.length > 5000) throw new Refused("That is more forecasts than there are trials on the record.");
  const seen = new Map();
  const unknown = [];
  for (const f of list) {
    const nct = String(f?.nct ?? "").trim().toUpperCase();
    const p = f?.probability;
    if (!/^NCT\d{8}$/.test(nct)) throw new Refused(`"${String(f?.nct).slice(0, 20)}" is not a trial number.`);
    if (typeof p !== "number" || !(p >= 0 && p <= 1)) throw new Refused(`The probability for ${nct} must be a number from 0 to 1.`);
    if (seen.has(nct)) throw new Refused(`${nct} appears twice.`);
    if (!open.has(nct)) unknown.push(nct);
    else seen.set(nct, Math.round(p * 1e4) / 1e4);
  }
  if (unknown.length) throw new Refused(`${unknown.length} of these trials are not open on the record (not listed, or the result is already known): ${unknown.slice(0, 5).join(", ")}${unknown.length > 5 ? " and others" : ""}. The open list is at /bench-trials.csv.`);
  if (seen.size < MIN_FORECASTS) throw new Refused(`A submission needs at least ${MIN_FORECASTS} forecasts.`);
  return { name, slug, model, forecasts: [...seen].map(([nct, probability]) => ({ nct, probability })) };
}

const asset = async (env, request, path) => {
  const res = await env.ASSETS.fetch(new URL(path, request.url));
  return res.ok ? res.json() : null;
};

// A signed-in wallet that holds the early-access amount, or null. Always null
// while there is no token.
async function holderOf(env, request) {
  const token = await tokenInfo(env).catch(() => null);
  if (!token) return { token: null, wallet: null, holder: false };
  const wallet = await signedInAs(env, request);
  if (!wallet) return { token, wallet: null, holder: false };
  return { token, wallet, holder: (await holds(env, token, wallet)).holder };
}

export async function submit(request, env) {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BYTES) throw new Refused("That submission is too large.", 413);
  const text = await request.text();
  if (text.length > MAX_BYTES) throw new Refused("That submission is too large.", 413);
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Refused("The submission must be JSON.");
  }
  const bench = await asset(env, request, "/bench.json");
  if (!bench) throw new Refused("The bench is not open yet.", 503);
  const sub = checkSubmission(body, new Set(bench.open));

  const now = Date.now();
  const day = today();
  const visitor = hex(await sha256(`bench ${day} ${request.headers.get("cf-connecting-ip") ?? "local"} ${env.SESSION_SECRET ?? ""}`)).slice(0, 24);
  const used = Number((await env.REPORTS.get(`bench:v:${visitor}`)) ?? 0);
  if (used >= PER_VISITOR_PER_DAY) throw new Refused("Too many submissions from this address today. Try again tomorrow.", 429);

  const { token, wallet, holder } = await holderOf(env, request);
  let entry = await env.REPORTS.get(`bench:e:${sub.slug}`, "json");
  let key = null;
  if (entry) {
    const given = String(body.key ?? "");
    if (!given || hex(await sha256(`bench key ${given}`)) !== entry.keyHash) throw new Refused("That name is taken. To add to it, send the key you were given on its first submission.", 401);
    if (entry.seals.length >= MAX_SEALS) throw new Refused("This entry has reached its limit of sealed submissions.", 429);
    const last = entry.seals.at(-1);
    const gap = (holder ? 1 : FREE_GAP_DAYS) * DAY;
    if (last && now - Date.parse(last.at) < gap) {
      const next = new Date(Date.parse(last.at) + gap).toISOString().slice(0, 16).replace("T", " ");
      throw new Refused(`This entry can seal again after ${next} UTC.` + (token && !holder ? ` A signed-in wallet holding ${token.holdMin} ${token.symbol} can seal daily.` : ""), 429);
    }
  } else {
    const [count, fresh] = await Promise.all([env.REPORTS.get("bench:count"), env.REPORTS.get(`bench:new:${day}`)]);
    if (Number(count ?? 0) >= MAX_ENTRIES) throw new Refused("The bench is full for now.", 429);
    if (Number(fresh ?? 0) >= NEW_PER_DAY) throw new Refused("Enough new entries have joined today. Try again tomorrow.", 429);
    key = hex(crypto.getRandomValues(new Uint8Array(24)));
    entry = { name: sub.name, slug: sub.slug, keyHash: hex(await sha256(`bench key ${key}`)), createdAt: new Date(now).toISOString(), seals: [] };
    await Promise.all([
      env.REPORTS.put("bench:count", String(Number(count ?? 0) + 1)),
      env.REPORTS.put(`bench:new:${day}`, String(Number(fresh ?? 0) + 1), { expirationTtl: 3 * 86400 }),
    ]);
  }

  const madeAt = new Date(now).toISOString();
  const sealed = await sealForecasts(sub.forecasts.map((f) => ({ nct: f.nct, method: METHOD, probability: f.probability, model: sub.model, madeAt })));
  const n = entry.seals.length + 1;
  const stamped = await stamp(sealed.rootBytes);
  const file = { entry: entry.name, sealedAt: madeAt, count: sealed.forecasts.length, root: sealed.root, hashing: HASHING, forecasts: sealed.forecasts };
  // The compact copy the leaderboard reads: every seal's forecasts by trial.
  const book = (await env.REPORTS.get(`bench:m:${sub.slug}`, "json")) ?? [];
  book.push({ at: madeAt, p: Object.fromEntries(sub.forecasts.map((f) => [f.nct, f.probability])) });
  entry.model = sub.model;
  entry.seals.push({ n, at: madeAt, root: sealed.root, count: sealed.forecasts.length, stamped: !!stamped, holder: !!holder });
  if (wallet && holder) entry.holder = true;
  await Promise.all([
    env.REPORTS.put(`bench:s:${sub.slug}:${n}`, JSON.stringify(file)),
    stamped ? env.REPORTS.put(`bench:p:${sub.slug}:${n}`, stamped.proof) : null,
    env.REPORTS.put(`bench:m:${sub.slug}`, JSON.stringify(book)),
    env.REPORTS.put(`bench:e:${sub.slug}`, JSON.stringify(entry)),
    env.REPORTS.put(`bench:v:${visitor}`, String(used + 1), { expirationTtl: 86400 }),
  ]);
  const base = `/api/bench/entry/${sub.slug}/${n}`;
  return Response.json(
    {
      entry: entry.name,
      seal: n,
      sealedAt: madeAt,
      count: sealed.forecasts.length,
      root: sealed.root,
      stamped: !!stamped,
      file: `${base}.json`,
      proof: stamped ? `${base}.ots` : null,
      // Shown once. Without it nobody, including the lab, can add to this entry.
      ...(key ? { key } : {}),
      nextSeal: new Date(now + (holder ? 1 : FREE_GAP_DAYS) * DAY).toISOString(),
    },
    noStore,
  );
}

// Score one entry's book against the resolved trials, by the lab's rule 4:
// the latest forecast sealed at least one full day before the result.
export function scoreEntry(book, resolved) {
  const rows = [];
  for (const r of resolved) {
    const reported = Date.parse(r.reportedOn);
    const seal = book.filter((s) => Date.parse(s.at) + DAY <= reported && s.p[r.nct] != null).at(-1);
    if (seal) rows.push({ p: seal.p[r.nct], y: r.y, lab: r.lab });
  }
  if (!rows.length) return { n: 0, brier: null, lab: null, right: 0 };
  const mean = (f) => rows.reduce((s, r) => s + f(r), 0) / rows.length;
  const withLab = rows.filter((r) => r.lab != null);
  return {
    n: rows.length,
    brier: mean((r) => (r.p - r.y) ** 2),
    // The lab's published forecast on exactly the trials this entry was scored on.
    lab: withLab.length === rows.length ? mean((r) => (r.lab - r.y) ** 2) : null,
    right: rows.filter((r) => r.p !== 0.5 && r.p > 0.5 === (r.y === 1)).length,
  };
}

async function entries(env) {
  const out = [];
  let cursor;
  do {
    const page = await env.REPORTS.list({ prefix: "bench:e:", cursor });
    out.push(...page.keys.map((k) => k.name.slice(8)));
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor);
  return Promise.all(
    out.map(async (slug) => {
      const [entry, book] = await Promise.all([env.REPORTS.get(`bench:e:${slug}`, "json"), env.REPORTS.get(`bench:m:${slug}`, "json")]);
      return entry && book ? { entry, book } : null;
    }),
  ).then((list) => list.filter(Boolean));
}

// The leaderboard: the lab's own forecasters and every outside entry.
export async function board(request, env) {
  const bench = await asset(env, request, "/bench.json");
  if (!bench) return null;
  const token = await tokenInfo(env).catch(() => null);
  const rows = (await entries(env)).map(({ entry, book }) => {
    const last = entry.seals.at(-1);
    const s = scoreEntry(book, bench.resolved);
    return {
      name: entry.name,
      slug: entry.slug,
      method: entry.model,
      joined: entry.createdAt,
      seals: entry.seals.map(({ n, at, root, count, stamped }) => ({ n, at, root, count, stamped })),
      forecasts: last.count,
      holder: token ? !!entry.holder : undefined,
      scored: s.n,
      brier: s.brier,
      labOnSame: s.lab,
      right: s.right,
      ranked: s.n >= MIN_RANKED,
    };
  });
  rows.sort((a, b) => (a.ranked !== b.ranked ? (a.ranked ? -1 : 1) : a.ranked ? a.brier - b.brier : a.joined < b.joined ? -1 : 1));
  return Response.json(
    { asOf: bench.asOf, open: bench.open.length, resolved: bench.resolved.length, minRanked: MIN_RANKED, lab: bench.lab, entries: rows, holdDays: token ? HOLD_DAYS : 0, token: token ? { symbol: token.symbol, holdMin: token.holdMin } : null },
    { headers: { "cache-control": "public, max-age=60" } },
  );
}

// May this request read a seal made at `at` yet? With no token everything is
// public at once. With one, holders read at once and everyone else a week on.
async function mayRead(env, request, at) {
  if (Date.now() - Date.parse(at) >= HOLD_DAYS * DAY) return true;
  const { token, holder } = await holderOf(env, request);
  return !token || holder;
}

// One sealed submission (.json) or its timestamp proof (.ots).
export async function entryFile(request, env, slug, n, part) {
  const entry = await env.REPORTS.get(`bench:e:${slug}`, "json");
  const seal = entry?.seals.find((s) => s.n === n);
  if (!seal) return null;
  if (part === "ots") {
    let proof = await env.REPORTS.get(`bench:p:${slug}:${n}`);
    if (!proof) return null;
    // Once the calendar has written the fingerprint into a Bitcoin block, the
    // rest of the proof is fetched and kept (src/ots.mjs).
    if (Date.now() - Date.parse(seal.at) > SETTLE) {
      const better = await completed(proof);
      if (better) await env.REPORTS.put(`bench:p:${slug}:${n}`, (proof = better));
    }
    return new Response(Uint8Array.from(atob(proof), (c) => c.charCodeAt(0)), {
      headers: { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${slug}-${n}.root.ots"`, "cache-control": "no-store" },
    });
  }
  if (!(await mayRead(env, request, seal.at))) {
    const token = await tokenInfo(env);
    const opens = new Date(Date.parse(seal.at) + HOLD_DAYS * DAY).toISOString().slice(0, 10);
    throw new Refused(`This sealed file opens to everyone on ${opens}. Its fingerprint is ${seal.root}. A signed-in wallet holding ${token.holdMin} ${token.symbol} can read it now.`, 403);
  }
  const file = await env.REPORTS.get(`bench:s:${slug}:${n}`);
  return file ? new Response(file, { headers: { "content-type": "application/json", "cache-control": "private, no-store" } }) : null;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

// The field: for each open trial, how the outside entries' latest readable
// forecasts spread. Shown only where at least three entries have a view.
export function fieldOf(books, open, readableBefore) {
  const byTrial = new Map();
  for (const book of books) {
    const latest = new Map();
    for (const s of book) if (Date.parse(s.at) <= readableBefore) for (const [nct, p] of Object.entries(s.p)) latest.set(nct, p);
    for (const [nct, p] of latest) if (open.has(nct)) byTrial.set(nct, [...(byTrial.get(nct) ?? []), p]);
  }
  return [...byTrial]
    .filter(([, ps]) => ps.length >= 3)
    .map(([nct, ps]) => ({ nct, entries: ps.length, median: median(ps), low: Math.min(...ps), high: Math.max(...ps) }))
    .sort((a, b) => (a.nct < b.nct ? -1 : 1));
}

export async function field(request, env) {
  const bench = await asset(env, request, "/bench.json");
  if (!bench) return null;
  const { token, holder } = await holderOf(env, request);
  const live = !token || holder;
  const books = (await entries(env)).map((e) => e.book);
  return Response.json(
    { live, delayDays: live ? 0 : HOLD_DAYS, trials: fieldOf(books, new Set(bench.open), live ? Date.now() : Date.now() - HOLD_DAYS * DAY) },
    { headers: { "cache-control": "private, no-store" } },
  );
}
