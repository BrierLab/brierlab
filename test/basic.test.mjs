// Run with: npm test
import assert from "node:assert/strict";
import { test } from "node:test";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { resultIsPublic } from "../src/briefs.mjs";
import { leafText } from "../src/record.mjs";
import { signIn, signInText, signedInAs } from "../src/token.mjs";
import worker, { cleanPath } from "../src/worker.mjs";

const hex = (b) => Buffer.from(b).toString("hex");

test("the sealed text of a forecast never changes shape", () => {
  const f = { rationale: "ignored", nct: "NCT00000001", madeAt: "2026-01-01T00:00:00.000Z", model: "m", probability: 0.5, method: "live" };
  assert.equal(leafText(f), '{"nct":"NCT00000001","method":"live","probability":0.5,"model":"m","madeAt":"2026-01-01T00:00:00.000Z"}');
});

test("a brief's status line decides whether the result is out", () => {
  assert.equal(resultIsPublic("RESULT STATUS: PUBLIC\nMet its endpoint."), true);
  assert.equal(resultIsPublic("RESULT STATUS: NOT PUBLIC\nNothing found."), false);
  assert.equal(resultIsPublic("**RESULT ALREADY PUBLIC:** No. Nothing found."), false);
});

test("no spelling of the held folder gets past the worker", () => {
  for (const p of ["/early/a.json", "/%65arly/a.json", "/early%2Fa.json", "//early/a.json", "/EARLY/a.json", "/early/./a.json", "/%2565arly/a.json", "/early%5Ca.json"]) {
    assert.ok(cleanPath(p).includes("/early/"), p);
  }
  assert.equal(cleanPath("/how.html"), "/how.html");
});

test("wallet sign-in accepts the wallet's own signature and nothing else", async () => {
  const env = { SESSION_SECRET: "test-secret" };
  const key = crypto.getRandomValues(new Uint8Array(32));
  const address = "0x" + hex(keccak_256(secp256k1.getPublicKey(key, false).slice(1)).slice(12));
  const expires = new Date(Date.now() + 3_600_000).toISOString();
  const sign = (k, text) => {
    const body = Buffer.from(text);
    const digest = keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${body.length}`), body]));
    const sig = secp256k1.sign(digest, k, { prehash: false, format: "recovered" });
    return "0x" + hex(sig.slice(1)) + (27 + sig[0]).toString(16);
  };
  const session = await signIn(env, { address, expires, signature: sign(key, signInText(address, expires)) });
  assert.equal(session.address, address);
  const request = (pass) => new Request("https://brierlab.com/api/me", { headers: { authorization: `Bearer ${pass}` } });
  assert.equal(await signedInAs(env, request(session.pass)), address);
  assert.equal(await signedInAs(env, request(session.pass.slice(0, -1) + (session.pass.endsWith("0") ? "1" : "0"))), null);
  const other = crypto.getRandomValues(new Uint8Array(32));
  await assert.rejects(signIn(env, { address, expires, signature: sign(other, signInText(address, expires)) }), /not made by this wallet/);
  const late = new Date(Date.now() - 1000).toISOString();
  await assert.rejects(signIn(env, { address, expires: late, signature: sign(key, signInText(address, late)) }), /expired/);
});

// The open bench (src/bench.mjs).
import { readFileSync } from "node:fs";
import { HOLD_DAYS, board, checkSubmission, entryFile, field, fieldOf, scoreEntry, sealForecasts, submit } from "../src/bench.mjs";

test("the bench seals with the same tree as the lab's own record", async () => {
  const lab = JSON.parse(readFileSync("data/sealed/live-2026-11-22.json", "utf8"));
  const again = await sealForecasts(lab.forecasts.map(({ leaf, ...f }) => f));
  assert.equal(again.root, lab.root);
  assert.equal(again.forecasts[0].leaf, lab.forecasts[0].leaf);
});

const openNcts = Array.from({ length: 12 }, (_, i) => `NCT000000${String(i).padStart(2, "0")}`);
const picks = (n = 12, p = 0.4) => openNcts.slice(0, n).map((nct) => ({ nct, probability: p }));

test("a submission is refused in plain words when its shape is wrong", () => {
  const open = new Set(openNcts);
  const ok = checkSubmission({ name: "North  Lab", model: "boosted trees v2", forecasts: picks() }, open);
  assert.equal(ok.slug, "north-lab");
  assert.equal(ok.forecasts.length, 12);
  const bad = (change, why) => assert.throws(() => checkSubmission({ name: "North Lab", model: "trees", forecasts: picks(), ...change }, open), why);
  bad({ name: "x" }, /3 to 40 characters/);
  bad({ name: "<script>" }, /3 to 40 characters/);
  bad({ name: "Brier Lab" }, /reserved/);
  bad({ model: "see http://x.y?<>" }, /Describe the method/);
  bad({ forecasts: picks(9) }, /at least 10/);
  bad({ forecasts: [...picks(11), { nct: "NCT00000000", probability: 0.2 }] }, /appears twice/);
  bad({ forecasts: [...picks(11), { nct: "NCT99999999", probability: 0.2 }] }, /not open on the record/);
  bad({ forecasts: [...picks(11), { nct: "NCT00000011", probability: 1.2 }] }, /from 0 to 1/);
});

test("an entry is scored on its latest forecast sealed a full day before the result", () => {
  const resolved = [
    { nct: "A", y: 1, reportedOn: "2026-12-10", lab: 0.6 },
    { nct: "B", y: 0, reportedOn: "2026-12-10", lab: 0.5 },
    { nct: "C", y: 1, reportedOn: "2026-12-01", lab: 0.5 },
  ];
  const book = [
    { at: "2026-12-02T00:00:00.000Z", p: { A: 0.2, B: 0.2, C: 0.9 } },
    { at: "2026-12-08T00:00:00.000Z", p: { A: 0.8 } },
    { at: "2026-12-09T12:00:00.000Z", p: { A: 0.99, B: 0.01 } }, // too late: under a day before
  ];
  const s = scoreEntry(book, resolved);
  assert.equal(s.n, 2); // C was reported before any seal
  assert.ok(Math.abs(s.brier - (0.2 ** 2 + 0.2 ** 2) / 2) < 1e-12);
  assert.ok(Math.abs(s.lab - (0.4 ** 2 + 0.5 ** 2) / 2) < 1e-12);
  assert.equal(s.right, 2);
});

test("the field shows a trial only with three views, and only seals old enough to read", () => {
  const at = (d) => new Date(Date.UTC(2026, 11, d)).toISOString();
  const books = [[{ at: at(1), p: { A: 0.2, B: 0.5 } }], [{ at: at(1), p: { A: 0.4 } }], [{ at: at(1), p: { A: 0.9 } }, { at: at(9), p: { A: 0.1 } }]];
  const open = new Set(["A", "B"]);
  assert.deepEqual(fieldOf(books, open, Date.UTC(2026, 11, 5)), [{ nct: "A", entries: 3, median: 0.4, low: 0.2, high: 0.9 }]);
  assert.equal(fieldOf(books, open, Date.UTC(2026, 11, 10))[0].low, 0.1);
});

// A stand-in for the worker's store and files, in memory.
function fakeEnv(extra = {}) {
  const kv = new Map();
  const bench = { asOf: "now", open: openNcts, resolved: [], lab: [] };
  return {
    kv,
    SESSION_SECRET: "test-secret",
    ASSETS: { fetch: async (u) => (new URL(u).pathname === "/bench.json" ? Response.json(bench) : new Response("", { status: 404 })) },
    REPORTS: {
      get: async (k, type) => (kv.has(k) ? (type === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null),
      put: async (k, v) => void kv.set(k, v),
      delete: async (k) => void kv.delete(k),
      list: async ({ prefix }) => ({ keys: [...kv.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }),
    },
    ...extra,
  };
}
const post = (body, headers = {}) => new Request("https://brierlab.com/api/bench/submit", { method: "POST", headers, body: JSON.stringify(body) });
const getUrl = (path, headers = {}) => new Request(`https://brierlab.com${path}`, { headers });

test("an outside entry is sealed, keyed, listed and readable", async (t) => {
  // The timestamp calendar is the only outside call; answer it here.
  t.mock.method(globalThis, "fetch", async () => new Response(new Uint8Array(64)));
  const env = fakeEnv();
  const first = await (await submit(post({ name: "North Lab", model: "trees v2", forecasts: picks() }), env)).json();
  assert.equal(first.count, 12);
  assert.equal(first.stamped, true);
  assert.match(first.key, /^[0-9a-f]{48}$/);
  assert.ok(![...env.kv.values()].some((v) => v.includes(first.key)), "the key itself is never stored");
  await assert.rejects(submit(post({ name: "North Lab", model: "trees v2", forecasts: picks() }), env), /name is taken/);
  await assert.rejects(submit(post({ name: "north lab", model: "trees v2", key: first.key, forecasts: picks() }), env), /can seal again after/);

  const b = await (await board(getUrl("/api/bench"), env)).json();
  assert.equal(b.entries.length, 1);
  assert.equal(b.entries[0].name, "North Lab");
  assert.equal(b.entries[0].ranked, false);
  assert.equal(b.token, null);
  assert.ok(!JSON.stringify(b).includes("keyHash"));

  const file = await (await entryFile(getUrl(first.file), env, "north-lab", 1, "json")).json();
  assert.equal(file.root, first.root);
  assert.equal((await sealForecasts(file.forecasts.map(({ leaf, ...f }) => f))).root, first.root);
  assert.equal((await entryFile(getUrl(first.proof), env, "north-lab", 1, "ots")).status, 200);
  assert.equal(await entryFile(getUrl(first.file), env, "north-lab", 2, "json"), null);
});

test("with a token, holders read a fresh seal at once and re-seal daily; others wait", async (t) => {
  const TOKEN = "0x" + "ab".repeat(20);
  let balance = 0n;
  t.mock.method(globalThis, "fetch", async (url) =>
    String(url) === "http://rpc.test" ? Response.json({ result: "0x" + balance.toString(16).padStart(64, "0") }) : new Response(new Uint8Array(64)),
  );
  const env = fakeEnv({ TOKEN_ADDRESS: TOKEN, TOKEN_CHAIN_ID: "99901", RPC_URL: "http://rpc.test", REPORT_PRICE: "10", HOLD_MIN: "1000" });
  env.kv.set(`token:${TOKEN}`, JSON.stringify({ decimals: 0, symbol: "TKN" }));
  const key = crypto.getRandomValues(new Uint8Array(32));
  const address = "0x" + hex(keccak_256(secp256k1.getPublicKey(key, false).slice(1)).slice(12));
  const expires = new Date(Date.now() + 3_600_000).toISOString();
  const body = Buffer.from(signInText(address, expires));
  const sig = secp256k1.sign(keccak_256(Buffer.concat([Buffer.from(`\x19Ethereum Signed Message:\n${body.length}`), body])), key, { prehash: false, format: "recovered" });
  const { pass } = await signIn(env, { address, expires, signature: "0x" + hex(sig.slice(1)) + (27 + sig[0]).toString(16) });
  const auth = { authorization: `Bearer ${pass}` };

  const first = await (await submit(post({ name: "North Lab", model: "trees v2", forecasts: picks() }, auth), env)).json();
  // Not a holder: the file is closed for a week, and the fingerprint is not.
  await assert.rejects(entryFile(getUrl(first.file), env, "north-lab", 1, "json"), /opens to everyone on/);
  await assert.rejects(entryFile(getUrl(first.file, auth), env, "north-lab", 1, "json"), /holding 1000 TKN/);
  assert.equal((await entryFile(getUrl(first.proof), env, "north-lab", 1, "ots")).status, 200);
  assert.equal((await (await field(getUrl("/api/bench/field", auth), env)).json()).live, false);

  balance = 1000n;
  assert.equal((await entryFile(getUrl(first.file, auth), env, "north-lab", 1, "json")).status, 200);
  assert.equal((await (await field(getUrl("/api/bench/field", auth), env)).json()).live, true);

  // Two days on: a holder may seal again, a non-holder may not.
  const entry = JSON.parse(env.kv.get("bench:e:north-lab"));
  entry.seals[0].at = new Date(Date.now() - 2 * 86_400_000).toISOString();
  env.kv.set("bench:e:north-lab", JSON.stringify(entry));
  balance = 0n;
  await assert.rejects(submit(post({ name: "North Lab", model: "trees v2", key: first.key, forecasts: picks() }, auth), env), /holding 1000 TKN can seal daily/);
  balance = 1000n;
  const second = await (await submit(post({ name: "North Lab", model: "trees v2", key: first.key, forecasts: picks(12, 0.7) }, auth), env)).json();
  assert.equal(second.seal, 2);
  const b = await (await board(getUrl("/api/bench"), env)).json();
  assert.equal(b.entries[0].holder, true);
  assert.equal(b.holdDays, HOLD_DAYS);
  // A week on, the first file is open to anyone.
  entry.seals[0].at = new Date(Date.now() - 8 * 86_400_000).toISOString();
  env.kv.set("bench:e:north-lab", JSON.stringify({ ...JSON.parse(env.kv.get("bench:e:north-lab")), seals: [entry.seals[0], JSON.parse(env.kv.get("bench:e:north-lab")).seals[1]] }));
  assert.equal((await entryFile(getUrl(first.file), env, "north-lab", 1, "json")).status, 200);
});

test("an agent can read the record, enter the bench and is refused in plain words, all through /mcp", async (t) => {
  t.mock.method(globalThis, "fetch", async () => new Response(new Uint8Array(64)));
  const data = {
    seal: { name: "live-test", root: "ab".repeat(32), count: 2, sealedAt: "2026-11-22T16:31:23.237Z", stamp: { state: "confirmed", date: "2026-11-24" } },
    scored: 0,
    results: { checkedAt: "2026-11-30T00:00:00.000Z", pastFinish: 0, reported: 0, notCounted: 0 },
    trials: [
      { nct: openNcts[0], title: "A Study of Examplumab in Asthma", sponsor: "Example Pharma", phase: "Phase 3", due: "2026-12-20", enrollment: 300, base: 0.6, researched: 0.72, learned: 0.5512, rationale: "Because.", sources: 4, state: "screened", leaf: "cd".repeat(32) },
      { nct: openNcts[1], title: "A Study of Otherstatin", sponsor: "Other Bio", phase: "Phase 2", due: "2026-12-05", enrollment: 80, base: 0.3, researched: null, learned: 0.2, rationale: "Hm.", sources: 0, state: "public", leaf: "ef".repeat(32) },
    ],
  };
  const base = fakeEnv();
  const env = { ...base, ASSETS: { fetch: async (u) => (new URL(u.url ?? u).pathname === "/data.js" ? new Response(`window.READOUT = ${JSON.stringify(data)};\n`) : new URL(u.url ?? u).pathname === "/model.js" ? new Response(`window.MODEL = ${JSON.stringify(tiny)};\n`) : base.ASSETS.fetch(u.url ?? u)) } };
  // One tree: a placebo-controlled trial lands on a higher leaf.
  const tiny = {
    version: "tiny", trainedOn: 10, names: ["phase3", "placeboControlled"], base: 0, root: "aa".repeat(32),
    trees: [{ f: 1, t: 0.5, l: { v: -1 }, r: { v: 1 } }],
    vectors: { [openNcts[0]]: [1, 0] },
    test: { n: 4, boosted: { skill: 0.2, auc: 0.7 }, importance: [{ name: "placeboControlled", share: 1 }] },
    precedents: { near: 1, trials: { [openNcts[0]]: { met: 1, list: [["NCT00000099", "An older study", 2020, 9, 1]] } } },
  };
  const ctx = { waitUntil() {} };
  let id = 0;
  const send = (method, params, extra = {}) =>
    worker.fetch(new Request("https://brierlab.com/mcp", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", ...(extra.note ? {} : { id: ++id }), method, params }) }), env, ctx);
  const call = async (name, args = {}) => (await (await send("tools/call", { name, arguments: args })).json()).result;
  const read = (r) => JSON.parse(r.content[0].text);

  const hello = (await (await send("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } })).json()).result;
  assert.equal(hello.protocolVersion, "2025-03-26");
  assert.ok(hello.capabilities.tools);
  assert.equal((await send("notifications/initialized", {}, { note: true })).status, 202);
  const listed = (await (await send("tools/list", {})).json()).result.tools;
  assert.deepEqual(listed.map((x) => x.name), ["get_record", "search_trials", "get_forecast", "get_model", "run_model", "get_board", "submit_forecasts", "order_report", "get_report"]);
  assert.equal((await worker.fetch(new Request("https://brierlab.com/mcp"), env, ctx)).status, 405);

  assert.equal(read(await call("get_record")).forecastsScored, 0);
  const found = read(await call("search_trials", { query: "asthma" }));
  assert.equal(found.matched, 1);
  assert.equal(found.trials[0].chanceOfSuccess, 0.72);
  assert.equal(read(await call("search_trials", {})).matched, 1, "a trial set aside is not listed as open");
  const one = read(await call("get_forecast", { nct: openNcts[0].toLowerCase() }));
  assert.equal(one.forecasts.learnedModel, 0.551);
  assert.equal(one.seal.leaf, "cd".repeat(32));
  const missing = await call("get_forecast", { nct: "NCT99999999" });
  assert.equal(missing.isError, true);
  assert.match(missing.content[0].text, /not on the sealed record/);

  assert.deepEqual(read(await call("get_model")).inputs, ["phase3", "placeboControlled"]);
  const ran = read(await call("run_model", { nct: openNcts[0], changes: { placeboControlled: 1 } }));
  assert.equal(ran.probability, 0.269);
  assert.equal(ran.whatIf.probability, 0.731);
  assert.equal(ran.whatIf.movedByPoints, 46.2);
  assert.equal(ran.precedents.examples[0].met, true);
  assert.match((await call("run_model", { nct: openNcts[0], changes: { madeUp: 1 } })).content[0].text, /not an input/);

  const entered = read(await call("submit_forecasts", { name: "Agent Seven", model: "llm ensemble", forecasts: picks() }));
  assert.match(entered.key, /^[0-9a-f]{48}$/);
  const again = await call("submit_forecasts", { name: "Agent Seven", model: "llm ensemble", forecasts: picks() });
  assert.equal(again.isError, true);
  assert.match(again.content[0].text, /name is taken/);
  assert.equal(read(await call("get_board")).entries[0].name, "Agent Seven");
  const order = await call("order_report", { nct: openNcts[0] });
  assert.equal(order.isError, true, "with no model key set, ordering says so instead of failing silently");
  assert.match(order.content[0].text, /not switched on/);
  const unknown = await (await send("tools/call", { name: "constructor", arguments: {} })).json();
  assert.equal(unknown.error.code, -32602);
});
