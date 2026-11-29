// Features for the learned model. Two kinds:
//   1. facts read off the registration record (design, size, endpoint type);
//   2. track records: how earlier trials from the same sponsor, of the same
//      drug, in the same condition and with similar endpoints turned out,
//      counting only results that were public before this trial read out.
import { features as baseFeatures } from "./features.mjs";

const b = (x) => (x ? 1 : 0);
const AREAS = {
  oncology: /cancer|carcinoma|tumou?r|lymphoma|leuk(a)?emia|myeloma|melanoma|neoplasm|sarcoma|glioma|metasta/i,
  infection: /infect|hiv|hepatitis|influenza|covid|sars|pneumonia|sepsis|malaria|tubercul|bacter|viral|virus|fung/i,
  neuro: /alzheimer|parkinson|epilep|seizure|migraine|multiple sclerosis|neuropath|stroke|dementia|schizophren|depress|bipolar|anxiety|adhd|autism|insomnia/i,
  cardio: /cardi|heart|hypertens|atrial|coronary|thrombo|stroke|cholesterol|lipid|vascular/i,
  metabolic: /diabet|obes|glyc|insulin|metabolic|nash|fatty liver|weight/i,
  respiratory: /asthma|copd|pulmonary|respirat|cystic fibrosis|lung disease|bronch/i,
  immune: /arthritis|psoria|lupus|crohn|colitis|dermatitis|eczema|autoimmun|spondyl|inflammat/i,
  pain: /pain|analges|an(a)?esth|postoperative|opioid/i,
  eye: /macular|glaucoma|retin|ocular|dry eye|ophthalm|uveitis/i,
};
const ENDPOINTS = {
  epSurvival: /overall survival|progression.free|disease.free|event.free|time to (death|progression)/i,
  epResponse: /response rate|objective response|complete response|remission|responder|proportion of (patients|participants|subjects)|percentage of (patients|participants|subjects)/i,
  epChange: /change from baseline|change in|mean change|reduction in/i,
  epPk: /pharmacokinetic|\bauc\b|cmax|plasma concentration|bioequivalen|bioavailab/i,
  epSafety: /adverse event|safety|tolerab|toxicit|dose.limiting/i,
  epImmuno: /antibod|titer|seroconver|seroprotect|immunogenic|geometric mean/i,
  epScale: /score|scale|index|questionnaire|rating/i,
  epEvent: /incidence|occurrence|time to first|number of (events|episodes)|rate of/i,
};
const MASK = { NONE: 0, SINGLE: 1, DOUBLE: 2, TRIPLE: 3, QUADRUPLE: 4 };

const years = (text) => {
  const m = /(\d+)\s*(year|month|week|day)/i.exec(text ?? "");
  if (!m) return null;
  const k = { year: 1, month: 1 / 12, week: 1 / 52, day: 1 / 365 }[m[2].toLowerCase()];
  return Number(m[1]) * k;
};

// A time frame such as "Week 24" or "up to 2 years", in days.
function span(text) {
  let best = null;
  for (const m of (text ?? "").matchAll(/(\d+(?:\.\d+)?)\s*-?\s*(year|month|week|day|hour)|(year|month|week|day)\s*(\d+)/gi)) {
    const n = Number(m[1] ?? m[4]);
    const unit = (m[2] ?? m[3]).toLowerCase();
    const days = n * { year: 365, month: 30, week: 7, day: 1, hour: 1 / 24 }[unit];
    if (Number.isFinite(days) && days < 365 * 15) best = Math.max(best ?? 0, days);
  }
  return best;
}

export function time(text) {
  if (!text) return null;
  const t = Date.parse(text.length === 7 ? `${text}-15` : text);
  return Number.isFinite(t) ? t : null;
}

export function staticFeatures(p) {
  const design = p.designModule ?? {};
  const info = design.designInfo ?? {};
  const arms = p.armsInterventionsModule?.armGroups ?? [];
  const interventions = p.armsInterventionsModule?.interventions ?? [];
  const outcomes = p.outcomesModule ?? {};
  const elig = p.eligibilityModule ?? {};
  const sponsor = p.sponsorCollaboratorsModule ?? {};
  const loc = p.contactsLocationsModule ?? {};
  const sites = loc.siteCount ?? (loc.locations ?? []).length;
  const countries = loc.countries ?? [...new Set((loc.locations ?? []).map((l) => l.country).filter(Boolean))];
  const phases = design.phases ?? [];
  const conditionText = [...(p.conditionsModule?.conditions ?? []), ...(p.conditionsModule?.keywords ?? [])].join(" ");
  const endpointText = (outcomes.primaryOutcomes ?? []).map((o) => o.measure).join(" ; ");
  const titleText = [p.identificationModule?.briefTitle, p.identificationModule?.officialTitle].join(" ");
  const start = time(p.statusModule?.startDateStruct?.date);
  const minAge = years(elig.minimumAge);
  const maxAge = years(elig.maximumAge);
  const cls = sponsor.leadSponsor?.class ?? "UNKNOWN";

  const f = { ...baseFeatures(p) };
  f.phase2only = b(phases.length === 1 && phases[0] === "PHASE2");
  f.phase2and3 = b(phases.includes("PHASE2") && phases.includes("PHASE3"));
  f.sponsorNih = b(cls === "NIH" || cls === "FED");
  f.sponsorAcademic = b(cls === "OTHER" || cls === "NETWORK");
  f.collaborators = (sponsor.collaborators ?? []).length;
  f.masking = MASK[info.maskingInfo?.masking ?? "NONE"] ?? 0;
  f.crossover = b(info.interventionModel === "CROSSOVER");
  f.factorial = b(info.interventionModel === "FACTORIAL");
  f.prevention = b(info.primaryPurpose === "PREVENTION");
  f.treatment = b(info.primaryPurpose === "TREATMENT");
  f.interventionCount = interventions.length;
  f.drugCount = interventions.filter((i) => i.type === "DRUG" || i.type === "BIOLOGICAL").length;
  f.primaryCount = (outcomes.primaryOutcomes ?? []).length;
  f.secondaryCount = Math.min((outcomes.secondaryOutcomes ?? []).length, 40);
  f.logSites = Math.log10(sites + 1);
  f.countryCount = countries.length;
  f.usOnly = b(countries.length === 1 && countries[0] === "United States");
  f.hasUs = b(countries.includes("United States"));
  f.startYear = start ? new Date(start).getUTCFullYear() + new Date(start).getUTCMonth() / 12 : 2015;
  f.healthyVolunteers = b(elig.healthyVolunteers);
  f.pediatric = b(maxAge != null && maxAge <= 18);
  f.adultsOnly = b(minAge != null && minAge >= 18);
  f.oneSex = b(elig.sex && elig.sex !== "ALL");
  f.logCriteria = Math.log10((elig.eligibilityCriteria ?? "").length + 1);
  f.logSummary = Math.log10((p.descriptionModule?.briefSummary ?? "").length + 1);
  // How long after dosing the main endpoint is measured, when the record says.
  const frames = (outcomes.primaryOutcomes ?? []).map((o) => span(o.timeFrame)).filter((d) => d != null);
  f.logTimeFrame = frames.length ? Math.log10(Math.max(...frames) + 1) : -1;
  f.logEnrollPerSite = f.logEnrollment - f.logSites;
  f.titlePilot = b(/pilot|exploratory|proof.of.concept|feasibility/i.test(titleText));
  f.titleDose = b(/dose.(finding|ranging|escalation|response)/i.test(titleText));
  f.titleExtension = b(/extension|long.term|open.label/i.test(titleText));
  f.biosimilar = b(/biosimilar|bioequivalen|generic/i.test(titleText));
  for (const [name, re] of Object.entries(AREAS)) if (name !== "oncology") f[`area_${name}`] = b(re.test(conditionText));
  for (const [name, re] of Object.entries(ENDPOINTS)) f[name] = b(re.test(endpointText));
  return f;
}

const STOP = new Set(
  "the of and in to a at for with from by on or as is per that be an after during between than versus vs each all any using were was not time number patients participants subjects who percentage proportion baseline week weeks day days month months".split(" "),
);
export const words = (text) => (text ?? "").toLowerCase().match(/[a-z][a-z-]{2,}/g)?.filter((w) => !STOP.has(w)) ?? [];
export const CONTROL = /placebo|saline|vehicle|sham|standard of care|standard care|best supportive|usual care|no treatment|observation/i;

// Drug names as written on the record, with doses and brackets removed.
export const drugName = (name) =>
  name
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/\b\d+(\.\d+)?\s*(mg|mcg|µg|ug|g|ml|iu|units?|%)(\/\w+)?\b/g, " ")
    .replace(/\b(tablets?|capsules?|injection|oral|solution|cream|gel|dose|low|high|group|arm)\b/g, " ")
    .replace(/[^a-z0-9-]+/g, " ")
    .trim();

// The track records a trial is filed under once it has a result (file), and
// the ones it is read against before it has one (read). Disease terms and
// their parent categories come from the registry's own tagging.
export function keys(p, mesh = {}) {
  const interventions = p.armsInterventionsModule?.interventions ?? [];
  const outcomes = p.outcomesModule?.primaryOutcomes ?? [];
  const uniq = (list) => [...new Set(list.filter(Boolean))];
  const sponsor = uniq([p.sponsorCollaboratorsModule?.leadSponsor?.name?.toLowerCase()]);
  const drug = uniq(interventions.filter((i) => !CONTROL.test(i.name ?? "")).map((i) => drugName(i.name ?? "")));
  const condition = uniq((p.conditionsModule?.conditions ?? []).map((c) => c.toLowerCase().trim()));
  const terms = uniq(mesh.terms ?? []);
  const parents = uniq(mesh.parents ?? []);
  const phase = (p.designModule?.phases ?? []).includes("PHASE3") ? "P3" : "P2";
  const disease = terms.length ? terms : condition;
  const pair = (a, b) => a.flatMap((x) => b.map((y) => `${x}|${y}`));
  const file = {
    sponsor,
    drug,
    condition,
    conditionWord: uniq((p.conditionsModule?.conditions ?? []).flatMap(words)),
    endpointWord: uniq(outcomes.flatMap((o) => words(o.measure))),
    mesh: terms,
    meshParent: parents,
    drugPhase: pair(drug, [phase]),
    drugDisease: pair(drug, disease),
    sponsorPhase: pair(sponsor, [phase]),
  };
  const read = {
    sponsor: ["sponsor", file.sponsor],
    drug: ["drug", file.drug],
    condition: ["condition", file.condition],
    conditionWord: ["conditionWord", file.conditionWord],
    endpointWord: ["endpointWord", file.endpointWord],
    mesh: ["mesh", file.mesh],
    meshParent: ["meshParent", file.meshParent],
    drugSamePhase: ["drugPhase", file.drugPhase],
    // Only a Phase 3 trial has an earlier phase to look back on.
    drugEarlier: ["drugPhase", phase === "P3" ? pair(drug, ["P2"]) : []],
    drugDisease: ["drugDisease", file.drugDisease],
    sponsorPhase: ["sponsorPhase", file.sponsorPhase],
  };
  return { file, read };
}

// Running tallies of outcomes per key. read() turns a trial's keys into
// features; add() files a finished trial. The caller decides the order, so a
// trial is only ever read against results that were public before it.
export class TrackRecord {
  constructor() {
    this.tables = new Map();
    this.n = 0;
    this.met = 0;
  }
  add(file, label) {
    this.n++;
    this.met += label;
    for (const [name, list] of Object.entries(file)) {
      if (!this.tables.has(name)) this.tables.set(name, new Map());
      const table = this.tables.get(name);
      for (const key of list) {
        const row = table.get(key) ?? [0, 0];
        row[0]++;
        row[1] += label;
        table.set(key, row);
      }
    }
  }
  read(read) {
    const prior = this.n ? this.met / this.n : 0.5;
    const out = {};
    for (const [g, [name, list]] of Object.entries(read)) {
      const table = this.tables.get(name);
      let n = 0;
      let met = 0;
      let lift = 0;
      let seen = 0;
      for (const key of list) {
        const row = table?.get(key);
        if (!row) continue;
        n += row[0];
        met += row[1];
        // How far this key's own rate sits from the overall rate, shrunk toward zero when it has few trials.
        lift += (row[1] + 4 * prior) / (row[0] + 4) - prior;
        seen++;
      }
      out[`${g}_n`] = Math.log10(n + 1);
      out[`${g}_rate`] = (met + 6 * prior) / (n + 6) - prior;
      out[`${g}_lift`] = seen ? lift / seen : 0;
    }
    return out;
  }
}

// Version 3 inputs. More facts about the design, all of them fixed when the
// trial is registered.
export function designFeatures(p) {
  const design = p.designModule ?? {};
  const arms = p.armsInterventionsModule?.armGroups ?? [];
  const interventions = p.armsInterventionsModule?.interventions ?? [];
  const outcomes = p.outcomesModule?.primaryOutcomes ?? [];
  return {
    experimentalArms: arms.filter((a) => a.type === "EXPERIMENTAL").length,
    placeboArms: arms.filter((a) => a.type === "PLACEBO_COMPARATOR").length,
    noInterventionArm: b(arms.some((a) => a.type === "NO_INTERVENTION")),
    phase1and2: b((design.phases ?? []).includes("PHASE1")),
    fdaDrug: b(p.oversightModule?.isFdaRegulatedDrug),
    piResponsible: b((p.sponsorCollaboratorsModule?.responsibleParty?.type ?? "") !== "SPONSOR"),
    conditionCount: (p.conditionsModule?.conditions ?? []).length,
    keywordCount: Math.min((p.conditionsModule?.keywords ?? []).length, 20),
    otherIntervention: b(interventions.some((i) => !["DRUG", "BIOLOGICAL"].includes(i.type))),
    secondaryIds: Math.min((p.identificationModule?.secondaryIdInfos ?? []).length, 6),
    logTitle: Math.log10((p.identificationModule?.officialTitle ?? "").length + 1),
    logPrimaryText: Math.log10(outcomes.map((o) => (o.measure ?? "") + (o.description ?? "")).join("").length + 1),
    whoMasked: (design.designInfo?.maskingInfo?.whoMasked ?? []).length,
    combo: b(interventions.filter((i) => i.type === "DRUG" || i.type === "BIOLOGICAL").length >= 3),
    doseArms: b(arms.filter((a) => /\d+\s*(mg|mcg|µg|ug|iu|units?)\b/i.test((a.label ?? "") + " " + (a.description ?? ""))).length >= 2),
  };
}

// Inputs the registry rewrites once a trial ends: the final headcount and the
// final site list. A trial that struggled shows it there, so version 3 does
// not use them.
export const AFTER_THE_FACT = ["logEnrollment", "logEnrollPerSite", "logSites", "countryCount", "usOnly", "hasUs"];

// Word-level track records: how earlier trials whose title, drug names or
// entry criteria shared a word with this one turned out.
export function textKeys(p) {
  const interventions = p.armsInterventionsModule?.interventions ?? [];
  const uniq = (list) => [...new Set(list)];
  return {
    titleWord: uniq(words([p.identificationModule?.briefTitle, p.identificationModule?.officialTitle].join(" "))),
    drugWord: uniq(interventions.flatMap((i) => words(i.name))),
    criteriaWord: uniq(words(p.eligibilityModule?.eligibilityCriteria)).slice(0, 400),
    collaborator: uniq((p.sponsorCollaboratorsModule?.collaborators ?? []).map((c) => c.name?.toLowerCase()).filter(Boolean)),
  };
}
export function readText(record, text) {
  const prior = record.n ? record.met / record.n : 0.5;
  const out = {};
  for (const [name, list] of Object.entries(text)) {
    const table = record.tables.get(name);
    const lifts = [];
    for (const key of list) {
      const row = table?.get(key);
      // A word counts once at least 8 earlier trials used it; its rate is shrunk toward the overall rate.
      if (row && row[0] >= 8) lifts.push((row[1] + 8 * prior) / (row[0] + 8) - prior);
    }
    lifts.sort((a, z) => a - z);
    out[`${name}_mean`] = lifts.length ? lifts.reduce((s, v) => s + v, 0) / lifts.length : 0;
    out[`${name}_low`] = lifts.length ? lifts[Math.floor(lifts.length * 0.1)] : 0;
    out[`${name}_high`] = lifts.length ? lifts[Math.floor(lifts.length * 0.9)] : 0;
    out[`${name}_seen`] = Math.log10(lifts.length + 1);
  }
  return out;
}
