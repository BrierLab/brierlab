// Complete timestamp proofs and check them against Bitcoin itself.
// For each proof: confirm it is a proof of the file beside it, ask the
// calendar for the rest of the path if it still ends at a promise, then
// compare the end of the path with the block's transaction tree root as
// reported by two independent block explorers.
// Usage: node src/upgrade.mjs [proof.ots ...]   (default: every proof in data/sealed)
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { bitcoinBlocks, complete, hex, readProof, writeProof } from "./ots.mjs";

const EXPLORERS = ["https://blockstream.info/api", "https://mempool.space/api"];
const all = (dir) => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".ots")).map((f) => `${dir}/${f}`) : []);
const files = process.argv.slice(2).length ? process.argv.slice(2) : all("data/sealed");

async function block(explorer, height) {
  const id = await (await fetch(`${explorer}/block-height/${height}`, { signal: AbortSignal.timeout(15_000) })).text();
  if (!/^[0-9a-f]{64}$/.test(id)) throw new Error("no such block");
  return (await fetch(`${explorer}/block/${id}`, { signal: AbortSignal.timeout(15_000) })).json();
}

let bad = 0;
for (const file of files.sort()) {
  const name = file.split("/").pop();
  try {
    let bytes = readFileSync(file);
    const proof = await readProof(bytes);
    const stamped = file.replace(/\.ots$/, "");
    if (!existsSync(stamped)) throw new Error("the stamped file is missing");
    if (createHash("sha256").update(readFileSync(stamped)).digest("hex") !== hex(proof.digest)) throw new Error("the proof is for a different file");

    if (!bitcoinBlocks(proof).length && (await complete(proof))) {
      const next = writeProof(proof);
      const again = await readProof(next);
      if (hex(again.digest) !== hex(proof.digest) || !bitcoinBlocks(again).length) throw new Error("the completed proof did not read back");
      // The day the fingerprint was first submitted is written down before
      // the file is rewritten, so the site keeps showing that day.
      if (!existsSync(`${file}.date`)) writeFileSync(`${file}.date`, statSync(file).mtime.toISOString().slice(0, 10) + "\n");
      copyFileSync(file, `${file}.bak`);
      writeFileSync(file, next);
      bytes = next;
    }

    const blocks = bitcoinBlocks(await readProof(bytes));
    if (!blocks.length) {
      console.log(`WAITING    ${name}: the calendar has not reached a Bitcoin block yet`);
      continue;
    }
    for (const { height, root } of blocks) {
      if (root.length !== 32) throw new Error("the path does not end at a 32-byte value");
      const ours = hex([...root].reverse());
      let agreed = 0, when = null;
      for (const explorer of EXPLORERS) {
        try {
          const b = await block(explorer, height);
          if (b.merkle_root !== ours) throw new Error(`block ${height} has a different transaction root at ${explorer}`);
          agreed++;
          when = new Date(b.timestamp * 1000).toISOString();
        } catch (e) {
          if (/different transaction root/.test(e.message)) throw e;
        }
      }
      if (!agreed) throw new Error(`no block explorer answered for block ${height}`);
      console.log(`IN BITCOIN ${name}: block ${height}, mined ${when}, matched at ${agreed} of ${EXPLORERS.length} explorers`);
    }
  } catch (e) {
    bad++;
    console.log(`FAILED     ${name}: ${e.message}`);
  }
}
process.exit(bad ? 1 : 0);
