// Run with: npm test
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { BITCOIN, bitcoinBlocks, completed, hex, promises, readProof, writeProof } from "../src/ots.mjs";

const promise = readFileSync("test/fixtures/promise.ots");
const b64 = (bytes) => Buffer.from(bytes).toString("base64");

test("a timestamp proof is read and written back byte for byte", async () => {
  for (const file of [promise, readFileSync("data/sealed/live-2026-11-22.root.ots")]) {
    const proof = await readProof(file);
    assert.equal(Buffer.compare(Buffer.from(writeProof(proof)), file), 0);
  }
});

test("the first seal's proof is a proof of its fingerprint and reaches Bitcoin", async () => {
  const proof = await readProof(readFileSync("data/sealed/live-2026-11-22.root.ots"));
  assert.equal(hex(proof.digest), createHash("sha256").update(readFileSync("data/sealed/live-2026-11-22.root")).digest("hex"));
  const blocks = bitcoinBlocks(proof);
  assert.ok(blocks.length > 0);
  for (const b of blocks) assert.equal(b.root.length, 32);
});

test("a promise is completed from its own calendar and from nowhere else", async () => {
  const before = await readProof(promise);
  assert.equal(bitcoinBlocks(before).length, 0);
  const [{ point, calendar }] = promises(before);
  const asked = [];
  // The calendar's answer: hash once more, then "this is in block 5".
  const answer = Uint8Array.from([0x08, 0x00, ...Buffer.from(BITCOIN, "hex"), 1, 5]);
  const fetcher = async (url) => (asked.push(url), new Response(answer));
  const after = await readProof(Buffer.from(await completed(b64(promise), { fetcher }), "base64"));
  assert.deepEqual(asked, [`${calendar}/timestamp/${hex(point.value)}`]);
  assert.equal(hex(after.digest), hex(before.digest));
  assert.deepEqual(bitcoinBlocks(after).map((b) => [b.height, hex(b.root)]), [[5, createHash("sha256").update(point.value).digest("hex")]]);
  // Already complete: left alone, nothing asked.
  assert.equal(await completed(b64(writeProof(after)), { fetcher: () => assert.fail("asked again") }), null);
});

test("a calendar that has no Bitcoin block yet, or a damaged proof, changes nothing", async () => {
  assert.equal(await completed(b64(promise), { fetcher: async () => new Response("", { status: 404 }) }), null);
  assert.equal(await completed(b64(promise), { fetcher: async () => new Response(Uint8Array.from([0x08, 0x00, 1, 2])) }), null);
  assert.equal(await completed(b64(promise.subarray(0, 100)), { fetcher: () => assert.fail("asked") }), null);
  await assert.rejects(readProof(promise.subarray(0, 100)));
});
