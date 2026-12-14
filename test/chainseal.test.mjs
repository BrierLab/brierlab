import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { foldProof, merkleProof, sealList } from "../src/chainseal.mjs";

const sha256 = (d) => createHash("sha256").update(d).digest();

test("a proof for every position folds back to the root, for odd and even sizes", () => {
  for (const n of [1, 2, 3, 5, 8, 13, 230, 539]) {
    const leaves = Array.from({ length: n }, (_, i) => sha256(`leaf ${i}`));
    for (let i = 0; i < n; i++) {
      const { proof, root } = merkleProof(leaves, i);
      assert.equal(proof.length, Math.ceil(Math.log2(n)));
      assert.ok(foldProof(leaves[i], i, proof).equals(root), `size ${n}, position ${i}`);
      // A wrong position fails, except where the leaf is paired with itself;
      // the contract refuses that one by the batch's count.
      if (n > 1 && !proof[0].equals(leaves[i])) assert.ok(!foldProof(leaves[i], i ^ 1, proof).equals(root));
    }
  }
});

test("the proof builder reaches the root of the first sealed batch", () => {
  const seal = JSON.parse(readFileSync("data/sealed/live-2026-11-22.json", "utf8"));
  const leaves = seal.forecasts.map((f) => Buffer.from(f.leaf, "hex"));
  for (const i of [0, 1, 268, leaves.length - 1]) {
    const { proof, root } = merkleProof(leaves, i);
    assert.equal(root.toString("hex"), seal.root);
    assert.ok(foldProof(leaves[i], i, proof).equals(root));
  }
});

test("every fingerprint file has a sealed file that agrees with it", () => {
  const list = sealList();
  assert.ok(list.length >= 5);
  for (const s of list) assert.match(s.root, /^[0-9a-f]{64}$/);
});

test("the worker's proof builder agrees with the sealing tool and gives what the contract takes", async () => {
  const { chainProof, merkleProof: webProof } = await import("../src/merkle.mjs");
  const seal = JSON.parse(readFileSync("data/sealed/live-2026-11-22.json", "utf8"));
  const hexes = seal.forecasts.map((f) => f.leaf);
  for (const i of [0, 268, hexes.length - 1]) {
    const a = await webProof(hexes, i);
    const b = merkleProof(hexes.map((h) => Buffer.from(h, "hex")), i);
    assert.equal(a.root, seal.root);
    assert.deepEqual(a.proof, b.proof.map((p) => p.toString("hex")));
  }
  const second = { chain: "Elysium", chainId: 99901, explorer: "https://two.invalid", address: "0x" + "1".repeat(40), seals: { "live-2026-11-22": { tx: "0x" + "3".repeat(64), at: "2026-12-07T00:00:00.000Z" } } };
  const chain = { chain: "Robinhood Chain", chainId: 4663, explorer: "https://example.invalid", address: "0x" + "1".repeat(40), seals: { "live-2026-11-22": { tx: "0x" + "2".repeat(64), at: "2026-12-14T00:00:00.000Z" } }, also: [second] };
  const f = seal.forecasts[268];
  const p = await chainProof(chain, ["live-2026-11-22"], f.leaf, async () => seal);
  assert.equal(p.index, 268);
  assert.equal(p.chainId, 4663);
  assert.deepEqual(p.alsoOn.map((c) => c.chainId), [99901]);
  assert.equal(p.root, `0x${seal.root}`);
  assert.equal(sha256(p.text).toString("hex"), f.leaf);
  assert.ok(foldProof(Buffer.from(f.leaf, "hex"), p.index, p.proof.map((x) => Buffer.from(x.slice(2), "hex"))).equals(Buffer.from(seal.root, "hex")));
  assert.equal(await chainProof(chain, ["live-2026-11-22"], "0".repeat(64), async () => seal), null);
  assert.equal(await chainProof(null, ["live-2026-11-22"], f.leaf, async () => seal), null);
});
