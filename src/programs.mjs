// Pull a slim copy of every drug or biologic trial on ClinicalTrials.gov, of
// any phase and any status, with or without posted results. The learned model
// uses it to see a drug's whole development programme: what was run before
// the trial being forecast, how it ended, and what its earlier-phase results
// were (src/prior.mjs). Each record keeps the dates needed to tell what was
// public on a given day.
// Usage: node src/programs.mjs [out.jsonl]   (default data/programs_raw.jsonl)
import { createWriteStream } from "node:fs";

const out = process.argv[2] ?? "data/programs_raw.jsonl";
const BASE = "https://clinicaltrials.gov/api/v2/studies";
const FIELDS = [
  "NCTId", "Phase", "OverallStatus", "WhyStopped", "StartDate", "PrimaryCompletionDate", "PrimaryCompletionDateType",
  "CompletionDate", "ResultsFirstPostDate", "StudyFirstPostDate", "InterventionName", "InterventionType",
  "InterventionOtherName", "Condition", "ConditionMeshTerm", "LeadSponsorName", "LeadSponsorClass", "EnrollmentCount",
  "DesignAllocation", "OutcomeMeasureType", "OutcomeAnalysisPValue",
].join(",");

function slim(s) {
  const p = s.protocolSection ?? {};
  const st = p.statusModule ?? {};
  const primaries = (s.resultsSection?.outcomeMeasuresModule?.outcomeMeasures ?? []).filter((o) => o.type === "PRIMARY");
  return {
    nct: p.identificationModule?.nctId,
    phases: p.designModule?.phases ?? [],
    status: st.overallStatus,
    why: st.whyStopped,
    start: st.startDateStruct?.date,
    primaryDone: st.primaryCompletionDateStruct?.date,
    primaryDoneActual: st.primaryCompletionDateStruct?.type === "ACTUAL",
    done: st.completionDateStruct?.date,
    registered: st.studyFirstPostDateStruct?.date,
    resultsPosted: st.resultsFirstPostDateStruct?.date,
    randomized: p.designModule?.designInfo?.allocation === "RANDOMIZED",
    enrollment: p.designModule?.enrollmentInfo?.count,
    sponsor: p.sponsorCollaboratorsModule?.leadSponsor?.name,
    sponsorClass: p.sponsorCollaboratorsModule?.leadSponsor?.class,
    conditions: p.conditionsModule?.conditions ?? [],
    mesh: (s.derivedSection?.conditionBrowseModule?.meshes ?? []).map((m) => m.term),
    interventions: (p.armsInterventionsModule?.interventions ?? []).map((i) => ({ type: i.type, name: i.name, other: i.otherNames })),
    hasResults: Boolean(st.resultsFirstPostDateStruct?.date),
    primaryP: primaries.map((o) => (o.analyses ?? []).map((a) => a.pValue).filter((v) => v != null)),
  };
}

const stream = createWriteStream(out);
let token = null;
let n = 0;
do {
  const url = new URL(BASE);
  url.searchParams.set("filter.advanced", "AREA[StudyType]INTERVENTIONAL AND (AREA[InterventionType]DRUG OR AREA[InterventionType]BIOLOGICAL)");
  url.searchParams.set("fields", FIELDS);
  url.searchParams.set("pageSize", "1000");
  if (token) url.searchParams.set("pageToken", token);
  let res;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(url).catch(() => null);
    if (res?.ok) break;
    if (attempt >= 6) throw new Error(`ClinicalTrials.gov ${res?.status ?? "network error"} after retries`);
    await new Promise((r) => setTimeout(r, 3000 * (attempt + 1)));
  }
  const page = await res.json();
  for (const s of page.studies ?? []) {
    stream.write(JSON.stringify(slim(s)) + "\n");
    n++;
  }
  token = page.nextPageToken ?? null;
  process.stderr.write(`\r${n} trials`);
} while (token);

await new Promise((r) => stream.end(r));
console.error(`\nwrote ${n} trials to ${out}`);
