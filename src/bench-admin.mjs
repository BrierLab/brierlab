// The lab's tools for the open bench's store.
//   node src/bench-admin.mjs list            every entry and its seals
//   node src/bench-admin.mjs remove <entry>  take an entry and its files down
// Removal is for names that are abusive or pass off as someone else. It runs
// against the live store through wrangler, so it needs a signed-in wrangler.
import { execFileSync } from "node:child_process";

const SITE = "https://brierlab.com";
const NAMESPACE = "b146f230ed274f8b834896ff68e13e6c"; // REPORTS in wrangler.jsonc
const [cmd, slug] = process.argv.slice(2);
const kv = (...args) => execFileSync("npx", ["-y", "wrangler@latest", "kv", "key", ...args, "--namespace-id", NAMESPACE, "--remote"], { stdio: ["ignore", "pipe", "inherit"] }).toString();

if (cmd === "list") {
  const { entries } = await (await fetch(`${SITE}/api/bench`)).json();
  for (const e of entries) console.log(`${e.slug.padEnd(42)} ${String(e.seals.length).padStart(3)} seal(s)  ${e.forecasts} forecasts  "${e.name}" (${e.method})`);
  console.log(`${entries.length} entries`);
} else if (cmd === "remove" && /^[a-z0-9-]{3,40}$/.test(slug ?? "")) {
  const keys = JSON.parse(kv("list", "--prefix", "bench:")).map((k) => k.name).filter((k) => [`bench:e:${slug}`, `bench:m:${slug}`].includes(k) || k.startsWith(`bench:s:${slug}:`) || k.startsWith(`bench:p:${slug}:`));
  if (!keys.length) {
    console.error(`no entry "${slug}"`);
    process.exit(1);
  }
  for (const k of keys) kv("delete", k);
  const count = Number(/(\d+)\s*$/.exec(kv("get", "bench:count"))?.[1] ?? 0);
  if (keys.includes(`bench:e:${slug}`) && count > 0) kv("put", "bench:count", String(count - 1));
  console.log(`removed ${slug}: ${keys.length} keys. The board drops it within a few minutes.`);
} else {
  console.error("usage: node src/bench-admin.mjs list | remove <entry>");
  process.exit(1);
}
