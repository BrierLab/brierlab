// Watch Kalshi's public biotech markets for any that settle on the result of a
// trial we have a sealed forecast for, and keep the market's price beside it.
//   node src/kalshi.mjs
// Reads the public market list (no account, no key). A market counts as a match
// only when its own rules name the trial's registry number, so a price is never
// attached to a different question such as a regulator's decision on the drug.
// Each run appends one line per matched market to data/kalshi/prices.jsonl and
// rewrites data/kalshi/watch.json with what was seen.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";

const API = "https://api.elections.kalshi.com/trade-api/v2";
const get = async (url) => {
  for (let attempt = 0; attempt < 5; attempt++) {
    const r = await fetch(url);
    if (r.ok) return r.json();
    await new Promise((s) => setTimeout(s, 1500 * (attempt + 1)));
  }
  throw new Error(`Kalshi did not answer: ${url}`);
};

// Every trial with a forecast on the record, released or still held.
const lines = (p) => (existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const sealed = new Set(lines("data/live_cases.jsonl").map((c) => c.nct));
for (const root of ["data/batches", "data/held"]) {
  if (!existsSync(root)) continue;
  for (const dir of readdirSync(root)) for (const c of lines(`${root}/${dir}/cases.jsonl`)) sealed.add(c.nct);
}

const series = ((await get(`${API}/series`)).series ?? []).filter((s) => (s.tags ?? []).some((t) => /^(Biotech|Medicine|FDA Approval)$/.test(t)));
const markets = [];
for (const s of series) {
  let cursor = "";
  do {
    const page = await get(`${API}/markets?series_ticker=${s.ticker}&limit=1000${cursor ? `&cursor=${cursor}` : ""}`);
    markets.push(...(page.markets ?? []));
    cursor = page.cursor;
  } while (cursor);
  await new Promise((r) => setTimeout(r, 80));
}

const at = new Date().toISOString();
const named = (m) => [...new Set(`${m.title} ${m.rules_primary ?? ""} ${m.rules_secondary ?? ""}`.match(/NCT\d{8}/g) ?? [])];
const onTrials = markets.filter((m) => named(m).length);
const matches = onTrials.flatMap((m) => named(m).filter((n) => sealed.has(n)).map((nct) => ({
  at, nct, ticker: m.ticker, title: m.title, status: m.status, result: m.result || null,
  bid: Number(m.yes_bid_dollars), ask: Number(m.yes_ask_dollars), last: Number(m.last_price_dollars), volume: Number(m.volume_fp), closes: m.close_time,
})));

mkdirSync("data/kalshi", { recursive: true });
for (const row of matches) appendFileSync("data/kalshi/prices.jsonl", JSON.stringify(row) + "\n");
writeFileSync("data/kalshi/watch.json", JSON.stringify({
  checkedAt: at,
  series: series.length,
  markets: markets.length,
  open: markets.filter((m) => m.status === "active").length,
  namingATrial: onTrials.map((m) => ({ ticker: m.ticker, status: m.status, trials: named(m) })),
  matched: matches.map((m) => ({ nct: m.nct, ticker: m.ticker })),
}, null, 1) + "\n");
console.log(`Kalshi: ${markets.length} biotech markets in ${series.length} series, ${markets.filter((m) => m.status === "active").length} open`);
console.log(`  markets whose rules name a registered trial: ${onTrials.length} (${onTrials.filter((m) => m.status === "active").length} open)`);
console.log(`  of those, on a trial we have sealed: ${matches.length}`);
