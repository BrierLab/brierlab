// Programme inputs for the learned model: what was already known about a
// trial's drug on the day the trial read out. Built from a slim copy of every
// drug trial on the registry (src/programs.mjs), of any phase and status.
//
// Every fact is dated, and a trial only ever sees facts dated before it:
//   - another trial counts once it was registered (it was public from then);
//   - a finished or stopped trial counts once its own end date had passed;
//   - a result counts once it was posted on the registry.
// The trial being forecast is never counted towards itself.
import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { parsePValue } from "./features.mjs";
import { CONTROL, drugName, time } from "./mlfeatures.mjs";

const YEAR = 365.25 * 86_400_000;
// Names that say what kind of treatment it is, not which drug.
const GENERIC = new Set(
  "chemotherapy radiotherapy radiation surgery drug drugs active comparator experimental control treatment therapy vaccine vaccines antibiotics antibiotic steroid steroids corticosteroids standard combination investigational study medication product other antiretroviral anesthesia".split(" "),
);
const DRUG_TYPES = new Set(["DRUG", "BIOLOGICAL", "COMBINATION_PRODUCT", "GENETIC"]);
const STOPPED = new Set(["TERMINATED", "WITHDRAWN", "SUSPENDED"]);
const FUTILE = /efficacy|futil|lack of (effect|benefit|response)|no (benefit|effect)|did not meet|failed to|ineffective|negative result/i;
const UNSAFE = /safety|toxicit|adverse|risk.benefit|tolerab/i;

// The cleaned names one intervention goes by: its name and its listed other names.
function namesOf(i) {
  if (!DRUG_TYPES.has(i.type) || !i.name || CONTROL.test(i.name)) return [];
  const all = [i.name, ...(i.other ?? i.otherNames ?? [])];
  return [...new Set(all.filter((n) => n && !CONTROL.test(n)).map(drugName).filter((k) => k.length >= 3 && !GENERIC.has(k)))];
}
const phaseBits = (phases) =>
  (phases.some((p) => p === "PHASE1" || p === "EARLY_PHASE1") ? 1 : 0) | (phases.includes("PHASE2") ? 2 : 0) | (phases.includes("PHASE3") ? 4 : 0) | (phases.includes("PHASE4") ? 8 : 0);
const top = (bits) => (bits & 8 ? 4 : bits & 4 ? 3 : bits & 2 ? 2 : bits & 1 ? 1 : 0);
const diseaseKeys = (conditions, mesh) => [...new Set([...(mesh ?? []), ...(conditions ?? [])].map((c) => c.toLowerCase().trim()).filter(Boolean))];

// What the model needs to know about the trial being forecast.
export function programmeQuery(p, mesh = {}) {
  return {
    nct: p.identificationModule?.nctId,
    phase: top(phaseBits(p.designModule?.phases ?? [])),
    start: time(p.statusModule?.startDateStruct?.date),
    sponsor: p.sponsorCollaboratorsModule?.leadSponsor?.name?.toLowerCase(),
    disease: diseaseKeys(p.conditionsModule?.conditions, mesh.terms),
    drugs: (p.armsInterventionsModule?.interventions ?? []).map(namesOf).filter((n) => n.length),
  };
}

const log = (n) => Math.log10(n + 1);
const BASE = 0.55; // roughly the share of labelled trials that met their endpoint

export async function loadProgrammes(path = "data/programs_raw.jsonl") {
  const trials = [];
  const standalone = new Map();
  for await (const line of createInterface({ input: createReadStream(path) })) {
    if (!line) continue;
    const s = JSON.parse(line);
    const names = s.interventions.map(namesOf).filter((n) => n.length);
    if (!names.length) continue;
    for (const list of names) for (const k of list) if (!k.includes(" ") && k.length >= 4) standalone.set(k, (standalone.get(k) ?? 0) + 1);
    // A rough reading of posted results: was any analysis on the first primary outcome with p-values under 0.05?
    let sig = null;
    let bestP = null;
    for (const list of s.primaryP ?? []) {
      const ps = list.map(parsePValue).filter((v) => v != null);
      if (!ps.length) continue;
      if (sig == null) sig = ps.some((v) => v < 0.05) ? 1 : 0;
      bestP = Math.min(bestP ?? 1, ...ps);
    }
    const ended = time(s.primaryDoneActual ? s.primaryDone : null) ?? (STOPPED.has(s.status) || s.status === "COMPLETED" ? time(s.done) : null);
    trials.push({
      nct: s.nct,
      bits: phaseBits(s.phases),
      registered: time(s.registered) ?? time(s.start),
      start: time(s.start) ?? time(s.registered),
      ended,
      completed: s.status === "COMPLETED",
      stopped: STOPPED.has(s.status),
      futile: STOPPED.has(s.status) && FUTILE.test(s.why ?? ""),
      unsafe: STOPPED.has(s.status) && UNSAFE.test(s.why ?? ""),
      posted: time(s.resultsPosted),
      sig,
      bestP,
      enrollment: s.enrollment ?? 0,
      sponsor: s.sponsor?.toLowerCase(),
      disease: new Set(diseaseKeys(s.conditions, s.mesh)),
      names,
    });
  }
  // A single word counts as a drug name when at least three trials list it as a whole intervention name.
  const vocab = new Set([...standalone].filter(([, n]) => n >= 3).map(([k]) => k));
  const expand = (list) => {
    const out = new Set(list);
    for (const k of list) for (const w of k.split(" ")) if (vocab.has(w)) out.add(w);
    return [...out];
  };
  const byDrug = new Map();
  const bySponsor = new Map();
  const push = (map, key, i) => (map.has(key) ? map.get(key).push(i) : map.set(key, [i]));
  trials.forEach((t, i) => {
    t.names = t.names.map(expand);
    for (const k of new Set(t.names.flat())) push(byDrug, k, i);
    if (t.sponsor) push(bySponsor, t.sponsor, i);
    if (t.registered == null) t.registered = Infinity;
  });

  // Inputs for one trial, counting only what was public before `at`.
  function read(q, at) {
    const perDrug = q.drugs.map((list) => new Set(expand(list).flatMap((k) => byDrug.get(k) ?? [])));
    const seen = new Set(perDrug.flatMap((s) => [...s]));
    const mine = new Set(q.disease);
    const start = q.start ?? at;
    const c = { n: 0, p1: 0, p2: 0, p3: 0, p4: 0, done: 0, stopped: 0, futile: 0, unsafe: 0, results: 0, lab: 0, sig: 0, own: 0, later: 0 };
    const d = { n: 0, p2done: 0, p3: 0, done: 0, stopped: 0, results: 0, lab: 0, sig: 0, later: 0, enroll: 0 };
    const e = { n: 0, results: 0, lab: 0, sig: 0, enroll: 0, last: null, stopped: 0 };
    const o = { lab: 0, sig: 0 }; // late-phase results in other diseases
    let first = null;
    let best = 0;
    let bestSame = 0;
    const sponsors = new Set();
    const counted = new Set();
    for (const i of seen) {
      const t = trials[i];
      if (t.nct === q.nct || !(t.registered < at)) continue;
      counted.add(i);
      const same = [...t.disease].some((k) => mine.has(k));
      const ended = t.ended != null && t.ended < at;
      const posted = t.posted != null && t.posted < at;
      const rank = top(t.bits);
      c.n++;
      if (t.bits & 1) c.p1++;
      if (t.bits & 2) c.p2++;
      if (t.bits & 4) c.p3++;
      if (t.bits & 8) c.p4++;
      if (t.sponsor) sponsors.add(t.sponsor);
      if (t.sponsor && t.sponsor === q.sponsor) c.own++;
      if (t.start != null && (first == null || t.start < first)) first = t.start;
      if (rank > q.phase) c.later++;
      if (ended && t.completed) c.done++;
      if (ended && t.stopped) c.stopped++;
      if (ended && t.futile) c.futile++;
      if (ended && t.unsafe) c.unsafe++;
      if (posted) c.results++;
      if (posted && t.sig != null) (c.lab++, (c.sig += t.sig), (best = Math.max(best, -Math.log10(Math.max(t.bestP, 1e-6)))));
      if (posted && t.sig != null && !same && rank >= 3) (o.lab++, (o.sig += t.sig));
      if (!same) continue;
      d.n++;
      if (t.bits & 4) d.p3++;
      if (rank > q.phase) d.later++;
      if (ended && t.completed) (d.done++, (d.enroll = Math.max(d.enroll, t.enrollment)));
      if (ended && t.completed && t.bits & 2) d.p2done++;
      if (ended && t.stopped) d.stopped++;
      if (posted) d.results++;
      if (posted && t.sig != null) (d.lab++, (d.sig += t.sig), (bestSame = Math.max(bestSame, -Math.log10(Math.max(t.bestP, 1e-6)))));
      // The step before this one: a lower phase, same drug, same disease, over before this trial began.
      if (rank && rank < q.phase && t.ended != null && t.ended < start) {
        if (t.completed) (e.n++, (e.enroll = Math.max(e.enroll, t.enrollment)), (e.last = Math.max(e.last ?? 0, t.ended)));
        if (t.stopped) e.stopped++;
        if (posted) e.results++;
        if (posted && t.sig != null) (e.lab++, (e.sig += t.sig));
      }
    }
    const rate = (sig, n) => (sig + 3 * BASE) / (n + 3) - BASE;
    // The least-tried drug in the trial: a new compound paired with an old one is still a new compound.
    const least = perDrug.length ? Math.min(...perDrug.map((s) => [...s].filter((i) => counted.has(i)).length)) : 0;
    let sp = 0;
    let spStopped = 0;
    let spEnded = 0;
    for (const i of bySponsor.get(q.sponsor) ?? []) {
      const t = trials[i];
      if (t.nct === q.nct || !(t.registered < at)) continue;
      sp++;
      if (t.ended != null && t.ended < at) (spEnded++, (spStopped += t.stopped ? 1 : 0));
    }
    return {
      pg_drugs: q.drugs.length,
      pg_n: log(c.n),
      pg_least: log(least),
      pg_p1: log(c.p1),
      pg_p2: log(c.p2),
      pg_p3: log(c.p3),
      pg_p4: log(c.p4),
      pg_later: log(c.later),
      pg_age: first != null ? Math.max(0, Math.min(40, (start - first) / YEAR)) : 0,
      pg_sponsors: log(sponsors.size),
      pg_ownShare: c.n ? c.own / c.n : 0,
      pg_done: log(c.done),
      pg_stopped: log(c.stopped),
      pg_stoppedShare: (c.stopped + 0.6) / (c.done + c.stopped + 4) - 0.15,
      pg_futile: log(c.futile),
      pg_unsafe: log(c.unsafe),
      pg_results: log(c.results),
      pg_sigN: log(c.lab),
      pg_sigRate: rate(c.sig, c.lab),
      pg_bestP: best,
      pg_elsewhereN: log(o.lab),
      pg_elsewhereRate: rate(o.sig, o.lab),
      ds_n: log(d.n),
      ds_p3: log(d.p3),
      ds_later: log(d.later),
      ds_done: log(d.done),
      ds_p2done: log(d.p2done),
      ds_stopped: log(d.stopped),
      ds_results: log(d.results),
      ds_sigN: log(d.lab),
      ds_sigRate: rate(d.sig, d.lab),
      ds_bestP: bestSame,
      ds_enroll: log(d.enroll),
      ep_n: log(e.n),
      ep_stopped: log(e.stopped),
      ep_results: log(e.results),
      ep_sigN: log(e.lab),
      ep_sigRate: rate(e.sig, e.lab),
      ep_enroll: log(e.enroll),
      ep_gap: e.last != null ? Math.max(0, Math.min(15, (start - e.last) / YEAR)) : -1,
      sp_n: log(sp),
      sp_stoppedShare: (spStopped + 0.6) / (spEnded + 4) - 0.15,
    };
  }
  return { trials: trials.length, drugs: byDrug.size, read };
}
