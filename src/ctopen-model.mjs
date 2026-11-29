// The model behind the CT Open entry: boosted trees over the question's own
// wording, the two arms it compares and the trial's registered design. Nothing
// recorded after a trial ran is used. Trained only on CT Open's public sets.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { fit, predict } from "./gbm.mjs";

const DIR = "data/ctopen";
export const rowsOf = (name) => readFileSync(`${DIR}/rows-${name}.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const CATS = ["endpoint", "superiority", "comparative"];
// What the leaderboard scores: met, better, or (three-way) any significant difference.
export const positive = (r) => (r.cat === "comparative" ? r.answer !== 2 : r.answer === 0) ? 1 : 0;

const STOP = new Set("the and for with from who that this was were are has have had not all any per its their than then into over under each been being will would can may which while when where what also such both other more most less least between during after before within without about above below study studies trial participants participant patients patient subjects subject number percentage defined assessed measured using used based baseline".split(" "));
const words = (t) => [...new Set(((t ?? "").toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) ?? []).filter((w) => !STOP.has(w)))];
const pairs = (t) => { const w = (t ?? "").toLowerCase().match(/[a-z][a-z0-9-]{1,}/g) ?? []; const o = new Set(); for (let i = 0; i + 1 < w.length; i++) o.add(w[i] + " " + w[i + 1]); return [...o]; };

const PHASE = { EARLY_PHASE1: 0.5, PHASE1: 1, PHASE2: 2, PHASE3: 3, PHASE4: 4 };
const MASK = { NONE: 0, SINGLE: 1, DOUBLE: 2, TRIPLE: 3, QUADRUPLE: 4 };
const ARMTYPE = { EXPERIMENTAL: 3, ACTIVE_COMPARATOR: 2, OTHER: 1.5, NO_INTERVENTION: 1, SHAM_COMPARATOR: 0, PLACEBO_COMPARATOR: 0 };
const dummy = /placebo|sham|vehicle|saline|dummy|no treatment|standard of care|usual care|control/i;
const b = (x) => (x ? 1 : 0);

function weeks(t) {
  let best = -1;
  for (const m of (t ?? "").toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*(hour|day|week|month|year)/g)) {
    const k = { hour: 1 / 168, day: 1 / 7, week: 1, month: 4.35, year: 52 }[m[2]];
    best = Math.max(best, Number(m[1]) * k);
  }
  return best;
}

// The text keys of a question, grouped by where they come from.
function textOf(r, s) {
  const p = s?.protocolSection ?? {};
  const armOf = Object.fromEntries(r.arms.map((a) => [a.label, a]));
  const t = armOf[r.treatment ?? r.better_in_a];
  const c = armOf[r.comparator ?? r.worse_in_a];
  const names = (a) => (a?.interventions ?? []).map((i) => i.name).join(" ; ");
  return {
    measure: words(r.endpoint.measure),
    measure2: pairs(r.endpoint.measure),
    desc: words(r.endpoint.description),
    title: words((p.identificationModule?.officialTitle ?? "") + " " + (p.identificationModule?.briefTitle ?? r.title ?? "")),
    cond: words((p.conditionsModule?.conditions ?? []).join(" ") + " " + (p.conditionsModule?.keywords ?? []).join(" ")),
    drug: words(t ? names(t) : r.arms.filter((a) => a.type === "EXPERIMENTAL").map(names).join(" ; ")),
    versus: words(c ? names(c) + " " + c.label : ""),
    sponsor: [(p.sponsorCollaboratorsModule?.leadSponsor?.name ?? "").toLowerCase()].filter(Boolean),
  };
}
const TEXT = ["measure", "measure2", "desc", "title", "cond", "drug", "versus", "sponsor"];

function numbers(r, s) {
  const p = s?.protocolSection ?? {};
  const d = p.designModule ?? {};
  const armOf = Object.fromEntries(r.arms.map((a) => [a.label, a]));
  const t = armOf[r.treatment ?? r.better_in_a];
  const c = armOf[r.comparator ?? r.worse_in_a];
  const set = (a) => new Set((a?.interventions ?? []).map((i) => i.name.toLowerCase()));
  const ts = set(t), cs = set(c);
  const shared = [...ts].filter((x) => cs.has(x)).length;
  const kinds = new Set((t ? [t] : r.arms).flatMap((a) => (a.interventions ?? []).map((i) => i.type)));
  const ph = (d.phases ?? []).map((x) => PHASE[x]).filter(Boolean);
  const m = r.endpoint.measure.toLowerCase();
  const out = p.outcomesModule ?? {};
  const age = (x) => { const k = /(\d+)\s*(year|month)/i.exec(x ?? ""); return k ? Number(k[1]) / (k[2].toLowerCase() === "month" ? 12 : 1) : -1; };
  return {
    primary: b(r.endpoint.kind === "primary"),
    otherKind: b(r.endpoint.kind === "other"),
    anyArm: b(r.any_arm),
    measureLen: Math.log(1 + r.endpoint.measure.length),
    descLen: Math.log(1 + r.endpoint.description.length),
    weeks: weeks(r.endpoint.timeFrame),
    safety: b(/adverse|safety|tolerab|toxicit|side effect|complication|mortality|death/.test(m)),
    kinetics: b(/pharmacokinetic|cmax|auc|concentration|half-life|plasma level|clearance/.test(m)),
    change: b(/change|reduction|improvement|decrease|increase/.test(m)),
    rate: b(/rate|proportion|percentage|number of|incidence|responder/.test(m)),
    survival: b(/survival|time to|duration of/.test(m)),
    score: b(/score|scale|questionnaire|index|inventory/.test(m)),
    arms: r.arms.length,
    experimentalArms: r.arms.filter((a) => a.type === "EXPERIMENTAL").length,
    hasDummyArm: b(r.arms.some((a) => /PLACEBO|SHAM/.test(a.type))),
    treatType: t ? ARMTYPE[t.type] ?? 1.5 : -1,
    versusType: c ? ARMTYPE[c.type] ?? 1.5 : -1,
    versusDummy: c ? b(/PLACEBO|SHAM|NO_INTERVENTION/.test(c.type) || dummy.test(c.label) || [...cs].some((x) => dummy.test(x))) : -1,
    sameDrug: t && c ? (ts.size ? shared / ts.size : 0) : -1,
    addOn: t && c ? b(cs.size > 0 && shared === cs.size && ts.size > cs.size) : -1,
    treatCount: t ? ts.size : -1,
    drugKind: b(kinds.has("DRUG")),
    biologic: b(kinds.has("BIOLOGICAL")),
    device: b(kinds.has("DEVICE")),
    behavioural: b(kinds.has("BEHAVIORAL")),
    procedure: b(kinds.has("PROCEDURE")),
    phase: ph.length ? ph.reduce((x, y) => x + y, 0) / ph.length : -1,
    industry: b(p.sponsorCollaboratorsModule?.leadSponsor?.class === "INDUSTRY"),
    collaborators: (p.sponsorCollaboratorsModule?.collaborators ?? []).length,
    randomized: b(d.designInfo?.allocation === "RANDOMIZED"),
    masking: MASK[d.designInfo?.maskingInfo?.masking] ?? -1,
    crossover: b(d.designInfo?.interventionModel === "CROSSOVER"),
    singleGroup: b(d.designInfo?.interventionModel === "SINGLE_GROUP"),
    treatmentPurpose: b(d.designInfo?.primaryPurpose === "TREATMENT"),
    prevention: b(d.designInfo?.primaryPurpose === "PREVENTION"),
    conditions: (p.conditionsModule?.conditions ?? []).length,
    primaryCount: (out.primaryOutcomes ?? []).length,
    secondaryCount: (out.secondaryOutcomes ?? []).length,
    healthy: b(p.eligibilityModule?.healthyVolunteers),
    minAge: age(p.eligibilityModule?.minimumAge),
    startYear: Number((p.statusModule?.startDateStruct?.date ?? "").slice(0, 4)) || -1,
  };
}

// How far each word moves the odds, learned from the training rows it is given.
function lifts(rows, texts, y) {
  const base = y.reduce((s, v) => s + v, 0) / y.length;
  const prior = 12;
  const table = {};
  for (const key of TEXT) {
    const pos = new Map(), all = new Map();
    rows.forEach((_, i) => { for (const w of texts[i][key]) { all.set(w, (all.get(w) ?? 0) + 1); if (y[i]) pos.set(w, (pos.get(w) ?? 0) + 1); } });
    const t = new Map();
    for (const [w, n] of all) if (n >= 3) { const k = pos.get(w) ?? 0; t.set(w, Math.log(((k + prior * base) / (n - k + prior * (1 - base))) / (base / (1 - base)))); }
    table[key] = t;
  }
  return table;
}
function liftFeatures(text, table) {
  const f = [];
  for (const key of TEXT) {
    const v = text[key].map((w) => table[key].get(w)).filter((x) => x !== undefined);
    if (!v.length) { f.push(0, 0, 0); continue; }
    f.push(v.reduce((s, x) => s + x, 0) / v.length, Math.max(...v), Math.min(...v));
  }
  return f;
}

const fold = (nct, k) => { let h = 0; for (const c of nct) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % k; };

// One model per question type (or one for all three when pooled). Training rows
// get their word lifts from the other folds, so a row never sees its own answer
// through the text. copies(row) repeats a row, to weight recent rounds.
export function build(train, studyOf, opts = {}) {
  const { pooled = false, copies = () => 1, ...gbm } = opts;
  const models = {};
  for (const group of pooled ? [CATS] : CATS.map((c) => [c])) {
    const rows = train.filter((r) => group.includes(r.cat)).flatMap((r) => Array(copies(r)).fill(r));
    const y = rows.map(positive);
    const texts = rows.map((r) => textOf(r, studyOf(r)));
    const nums = rows.map((r) => [...CATS.map((c) => b(r.cat === c)), ...Object.values(numbers(r, studyOf(r)))]);
    const K = 5;
    const X = new Array(rows.length);
    for (let k = 0; k < K; k++) {
      const inn = rows.map((r, i) => i).filter((i) => fold(rows[i].nct, K) !== k);
      const table = lifts(inn.map((i) => rows[i]), inn.map((i) => texts[i]), inn.map((i) => y[i]));
      rows.forEach((r, i) => { if (fold(r.nct, K) === k) X[i] = [...nums[i], ...liftFeatures(texts[i], table)]; });
    }
    const table = lifts(rows, texts, y);
    const model = fit(X, y, { trees: 500, depth: 4, rate: 0.03, subsample: 0.7, colsample: 0.6, minLeaf: 20, lambda: 3, seed: 11, ...gbm });
    for (const cat of group) {
      const mine = y.filter((_, i) => rows[i].cat === cat);
      models[cat] = { model, table, base: mine.reduce((s, v) => s + v, 0) / mine.length, n: mine.length };
    }
  }
  return models;
}
export const score = (models, r, s) => predict(models[r.cat].model, [...CATS.map((c) => b(r.cat === c)), ...Object.values(numbers(r, s)), ...liftFeatures(textOf(r, s), models[r.cat].table)]);

// CT Open's two leaderboard numbers for a set of yes/no calls.
export function metrics(y, call) {
  let tp = 0, fp = 0, fn = 0, tn = 0;
  y.forEach((v, i) => { if (v && call[i]) tp++; else if (!v && call[i]) fp++; else if (v && !call[i]) fn++; else tn++; });
  const f1 = (a, bb, c) => (2 * a + bb + c ? (2 * a) / (2 * a + bb + c) : 0);
  const accs = [tp + fn ? tp / (tp + fn) : null, tn + fp ? tn / (tn + fp) : null].filter((x) => x !== null);
  return { f1: (f1(tp, fp, fn) + f1(tn, fn, fp)) / 2, bal: accs.reduce((s, x) => s + x, 0) / accs.length };
}
export function auc(y, p) {
  const idx = y.map((_, i) => i).sort((a, c) => p[a] - p[c]);
  let rank = 0, pos = 0;
  idx.forEach((i, r) => { if (y[i]) { rank += r + 1; pos++; } });
  const neg = y.length - pos;
  return pos && neg ? (rank - (pos * (pos + 1)) / 2) / (pos * neg) : NaN;
}

// The entry's recipe, settled on a rolling test over the finished rounds: one
// model per type reads "endpoint met" best, one pooled model reads "better than
// the other arm" best. Three seeds each, averaged. A three-way question is only
// called a difference when both agree strongly, because differences are rare
// among the questions that end up scored (12 of 144 so far).
const DIFFERENCE = 0.7;
function recipe(train, trainStudy, study) {
  const seeds = [11, 23, 37];
  const sep = seeds.map((seed) => build(train, trainStudy, { seed }));
  const pool = seeds.map((seed) => build(train, trainStudy, { pooled: true, seed }));
  const mean = (ms, r) => ms.reduce((s, m) => s + score(m, r, study(r)), 0) / ms.length;
  return {
    p: (r) => (r.cat === "endpoint" ? mean(sep, r) : r.cat === "superiority" ? mean(pool, r) : (mean(sep, r) + mean(pool, r)) / 2),
    cut: (r) => (r.cat === "comparative" ? DIFFERENCE : sep[0][r.cat].base),
  };
}

export async function run(cmd, args) {
  const registry = JSON.parse(readFileSync(`${DIR}/registry.json`, "utf8"));
  // The 2026 round ships its own registry records; use them where ours has none.
  if (existsSync(`${DIR}/summer2026-auxiliary.json`)) for (const [n, s] of Object.entries(JSON.parse(readFileSync(`${DIR}/summer2026-auxiliary.json`, "utf8")))) registry[n] ??= s;
  const past = (n) => rowsOf(n);
  const extra = existsSync(`${DIR}/rows-summer2026.jsonl`) ? past("summer2026") : [];
  if (cmd === "backtest") {
    // Rolling: each finished round is scored by models fitted only on what came
    // before it, with the same recipe the entry uses.
    const sets = { train: past("train"), winter2025: past("winter2025"), summer2025: past("summer2025"), ...(extra.length ? { summer2026: extra } : {}) };
    const order = Object.keys(sets);
    const report = {};
    for (let i = 1; i < order.length; i++) {
      const name = order[i];
      const held = new Set(sets[name].map((r) => r.nct));
      const fitRows = order.slice(0, i).flatMap((n) => sets[n]).filter((r) => !held.has(r.nct));
      const { p, cut } = recipe(fitRows, (r) => registry[r.nct], (r) => registry[r.nct]);
      report[name] = {};
      for (const cat of CATS) {
        const set = sets[name].filter((r) => r.cat === cat);
        const y = set.map(positive);
        const ps = set.map(p);
        const m = metrics(y, ps.map((x, j) => x > cut(set[j])));
        report[name][cat] = { questions: set.length, yes: y.reduce((s, v) => s + v, 0), auc: auc(y, ps), macroF1: m.f1, balancedAccuracy: m.bal };
        console.log(`${name.padEnd(11)} ${cat.padEnd(12)} n=${String(set.length).padEnd(4)} yes ${String(y.reduce((s, v) => s + v, 0)).padEnd(4)} AUC ${auc(y, ps).toFixed(3)}  macro-F1 ${(100 * m.f1).toFixed(1)}  balanced accuracy ${(100 * m.bal).toFixed(1)}`);
      }
    }
    console.log("The three-way cut (0.7) was chosen looking at these same rounds, so its line flatters the entry.");
    writeFileSync("data/entries/ct-open-backtest.json", JSON.stringify(report, null, 1) + "\n");
    return;
  }
  const round = args[0];
  if (!round) throw new Error("which round?");
  const aux = JSON.parse(readFileSync(`${DIR}/${round}/auxiliary.json`, "utf8"));
  const open = rowsOf(round);
  const openTrials = new Set(open.map((r) => r.nct));
  const train = [...past("train"), ...past("winter2025"), ...past("summer2025"), ...extra].filter((r) => !openTrials.has(r.nct));
  console.log(`training rows ${train.length}, open questions ${open.length}`);
  const { p: prob, cut } = recipe(train, (r) => registry[r.nct], (r) => aux[r.nct]);
  const answers = {};
  const forecasts = [];
  const tally = {};
  for (const r of open) {
    const p = prob(r);
    const yes = p > cut(r);
    let pick;
    if (r.cat !== "comparative") pick = yes ? "a" : "b";
    else {
      // Option a says the first-named arm did worse. When a difference is called,
      // the experimental arm is taken as the better one.
      const type = Object.fromEntries(r.arms.map((a) => [a.label, a.type]));
      const flip = type[r.worse_in_a] === "EXPERIMENTAL" && type[r.better_in_a] !== "EXPERIMENTAL";
      pick = yes ? (flip ? "b" : "a") : "c";
    }
    answers[r.id] = [pick];
    forecasts.push({ id: r.id, nct: r.nct, type: r.cat, p: Math.round(p * 1e4) / 1e4, pick });
    tally[`${r.cat}:${pick}`] = (tally[`${r.cat}:${pick}`] ?? 0) + 1;
  }
  writeFileSync(`${DIR}/${round}/submission.json`, JSON.stringify(answers));
  writeFileSync(`${DIR}/${round}/forecasts.jsonl`, forecasts.map((f) => JSON.stringify(f)).join("\n") + "\n");
  console.log(tally);
  console.log(`wrote ${DIR}/${round}/submission.json (${Object.keys(answers).length} answers) and forecasts.jsonl`);
}
