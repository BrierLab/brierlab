// Entry for CT Open (ct-open.net), an outside benchmark that scores everyone on
// the same trials, counting only results that were not public at the deadline.
//
// Their files are not ours and stay out of this repository. To rebuild:
//   data/ctopen/train.json, winter2025.json, summer2025.json  from the datasets
//     folder of github.com/ClinicalTrial-OpenChallenge/CT_Open (converted to JSON)
//   data/ctopen/<round>/questions.json and auxiliary.json     from the round's
//     download links on ct-open.net
//
//   node src/ctopen.mjs registry              registry design fields for the past trials
//   node src/ctopen.mjs backtest              train on their training set, score on the 2025 rounds
//   node src/ctopen.mjs answer winter-2027    write the submission file for a round
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const DIR = "data/ctopen";

// ---- registry: only fields fixed by the design, never anything recorded after the trial ran
const FIELDS = [
  "protocolSection.identificationModule.nctId",
  "protocolSection.identificationModule.briefTitle",
  "protocolSection.identificationModule.officialTitle",
  "protocolSection.sponsorCollaboratorsModule",
  "protocolSection.designModule",
  "protocolSection.conditionsModule",
  "protocolSection.armsInterventionsModule",
  "protocolSection.outcomesModule",
  "protocolSection.eligibilityModule.sex",
  "protocolSection.eligibilityModule.minimumAge",
  "protocolSection.eligibilityModule.maximumAge",
  "protocolSection.eligibilityModule.healthyVolunteers",
  "protocolSection.statusModule.startDateStruct",
  "protocolSection.statusModule.studyFirstSubmitDate",
].join(",");

async function registry() {
  const out = `${DIR}/registry.json`;
  const have = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : {};
  const want = new Set();
  for (const f of ["train", "winter2025", "summer2025", "summer2026"]) {
    if (!existsSync(`${DIR}/rows-${f}.jsonl`)) continue;
    for (const l of readFileSync(`${DIR}/rows-${f}.jsonl`, "utf8").trim().split("\n")) want.add(JSON.parse(l).nct);
  }
  const todo = [...want].filter((n) => !have[n]);
  console.log(`${want.size} trials, ${todo.length} to fetch`);
  for (let i = 0; i < todo.length; i += 100) {
    const ids = todo.slice(i, i + 100);
    const url = `https://clinicaltrials.gov/api/v2/studies?filter.ids=${ids.join(",")}&pageSize=100&fields=${encodeURIComponent(FIELDS)}`;
    let r;
    for (let t = 0; t < 4; t++) { r = await fetch(url); if (r.ok) break; await new Promise((s) => setTimeout(s, 2000 * (t + 1))); }
    if (!r.ok) throw new Error(`registry ${r.status}`);
    for (const s of (await r.json()).studies ?? []) have[s.protocolSection.identificationModule.nctId] = s;
    if ((i / 100) % 10 === 0) { writeFileSync(out, JSON.stringify(have)); console.log(`  ${Math.min(i + 100, todo.length)} / ${todo.length}`); }
  }
  writeFileSync(out, JSON.stringify(have));
  console.log(`wrote ${out}: ${Object.keys(have).length} trials`);
}

const cmd = process.argv[2];
if (cmd === "registry") await registry();
else if (cmd === "backtest" || cmd === "answer") await (await import("./ctopen-model.mjs")).run(cmd, process.argv.slice(3));
else console.log("usage: node src/ctopen.mjs registry | backtest | answer <round>");
