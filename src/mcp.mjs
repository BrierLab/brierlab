// The agent door: a Model Context Protocol server at /mcp, so a software
// agent can do what a visitor does on the site. It can read the sealed
// forecasts, check one against the fingerprint, seal its own forecasts on the
// open bench, and order an evidence report. Every tool goes through the same
// routes as the pages, so the same limits and refusals apply. One request,
// one JSON answer: no sessions and no streams.
import { chainProof } from "./merkle.mjs";

const VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SITE = "https://brierlab.com";

const INSTRUCTIONS =
  "Brier Lab forecasts whether Phase 2 and 3 drug trials will meet their primary endpoint. Every forecast is hashed and timestamped before the result is known, then scored in public. " +
  "No forecast has a track record until its trial reports: check get_record for how many have been scored before leaning on any number. " +
  "Forecasts are probabilities from models, not medical or investment advice.";

const str = (description, extra = {}) => ({ type: "string", description, ...extra });

export const TOOLS = [
  {
    name: "get_record",
    title: "The record today",
    description: "How many forecasts are sealed, how many have been scored, the fingerprint and its timestamp, where the sealed files are, and how scoring works. Call this first.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "search_trials",
    title: "Search the sealed trials",
    description: "Find trials on the record by drug, condition, sponsor or trial number. Returns each trial's published chance of meeting its primary endpoint.",
    inputSchema: {
      type: "object",
      properties: {
        query: str("Words to look for in the title, sponsor or trial number. Leave out to list by results date."),
        status: str("open: result not yet known. evidence: open and backed by a sourced evidence brief. all: everything, including trials set aside.", { enum: ["open", "evidence", "all"] }),
        limit: { type: "integer", minimum: 1, maximum: 50, description: "How many to return. Default 10." },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_forecast",
    title: "One trial's forecasts",
    description: "Every forecast the lab sealed on one trial, the reasoning, the forecast's hash, what is needed to check the hash against the timestamped fingerprint, and the proof a contract on Robinhood Chain needs to check it against the lab's seal registry there.",
    inputSchema: { type: "object", properties: { nct: str("The trial number, for example NCT06839066.") }, required: ["nct"] },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_model",
    title: "The learned model's fact sheet",
    description: "The lab's second forecaster is a learned model: boosted decision trees trained on past trials. This returns its version, what it was trained on, how it did on trials it never saw, the inputs that matter most, and the name of every input run_model accepts.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "run_model",
    title: "Run the learned model, with what-ifs",
    description: "Run the lab's learned model on one open trial and see its probability, the past trials it leans on, and what happens when you change inputs. For example, set placeboControlled to 1 or phase3 to 0 and compare. A what-if is an experiment, not a sealed forecast.",
    inputSchema: {
      type: "object",
      properties: {
        nct: str("The trial number."),
        changes: { type: "object", description: "Optional. Input names from get_model mapped to new numbers, at most 20. Yes or no inputs take 1 or 0.", additionalProperties: { type: "number" } },
      },
      required: ["nct"],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "get_board",
    title: "The open bench board",
    description: "The lab's forecasters and every outside entry, scored by the same rule. Also says how many trials are open to forecast.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "submit_forecasts",
    title: "Seal your own forecasts",
    description: "Enter the open bench. Your forecasts are hashed, folded into one fingerprint, timestamped, and scored by the lab's own rule when results arrive. The first submission under a name returns a key, once: keep it, because adding to the entry later needs it. At least 10 forecasts, on open trials only. Nothing is paid or staked.",
    inputSchema: {
      type: "object",
      properties: {
        name: str("The entry's public name, 3 to 40 letters, numbers, spaces, dots or dashes."),
        model: str("The method in a few plain words, for example \"gradient boosting v3\"."),
        forecasts: {
          type: "array",
          description: "One item per trial.",
          items: { type: "object", properties: { nct: str("Trial number."), probability: { type: "number", minimum: 0, maximum: 1 } }, required: ["nct", "probability"] },
        },
        key: str("The key returned by this entry's first submission. Leave out for a new entry."),
      },
      required: ["name", "model", "forecasts"],
    },
  },
  {
    name: "order_report",
    title: "Order an evidence report",
    description: "Ask the lab to research one open trial that has no evidence brief yet and seal a new forecast on it. Takes about a minute: this returns at once, then read it with get_report. A few are free each day across all visitors; get_report with no trial says how many are left today and whether paid reports are switched on.",
    inputSchema: {
      type: "object",
      properties: { nct: str("The trial number."), tx: str("Optional, for a paid report only: the hash of the payment transaction.") },
      required: ["nct"],
    },
  },
  {
    name: "get_report",
    title: "Read an evidence report",
    description: "The evidence brief, sources and sealed forecast for a trial that has a report, or the list of reports and how many free ones are left today when no trial is given.",
    inputSchema: { type: "object", properties: { nct: str("The trial number. Leave out to list reports.") } },
    annotations: { readOnlyHint: true },
  },
];

let cached = null;
async function record(env, request) {
  if (cached) return cached;
  const text = await (await env.ASSETS.fetch(new URL("/data.js", request.url))).text();
  cached = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  return cached;
}

let model = null;
async function learned(env, request) {
  if (model) return model;
  const text = await (await env.ASSETS.fetch(new URL("/model.js", request.url))).text();
  model = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  return model;
}
// The same walk the How it works page does: start from the base, add the leaf
// each tree lands on, and squash the total into a probability.
export function walk(m, x) {
  let z = m.base;
  for (const tree of m.trees) {
    let node = tree;
    while (node.f !== undefined) node = x[node.f] <= node.t ? node.l : node.r;
    z += node.v;
  }
  return 1 / (1 + Math.exp(-z));
}

const STATE = {
  screened: "open, with an evidence brief",
  unscreened: "open, forecast from the registry record alone",
  public: "set aside: the result was already public when we sealed, so it is never scored",
};
const round = (p) => (typeof p === "number" ? Math.round(p * 1000) / 1000 : null);
const published = (t) => round(t.researched ?? t.base);
const brief = (t) => ({ nct: t.nct, title: t.title, sponsor: t.sponsor, phase: t.phase, resultsDue: t.due, status: STATE[t.state] ?? t.state, chanceOfSuccess: published(t) });

class Bad extends Error {}

// The public sealed files that hold published forecasts, first record first.
export const sealNames = (d) => [d.seal.name, ...(d.more ?? []).map((b) => b.name)];

// Run one of the site's own routes and hand back what it said.
async function viaSite(api, method, path, body) {
  const res = await api(method, path, body);
  if (!res) throw new Bad("Nothing there.");
  const type = res.headers.get("content-type") ?? "";
  return { res, data: type.includes("json") && !type.includes("ndjson") ? await res.json() : null };
}

const tools = {
  async get_record(_, { env, request }) {
    const d = await record(env, request);
    return {
      forecastsSealed: d.seal.count,
      trials: d.trials.length,
      forecastsScored: d.scored,
      note: d.scored === 0 ? "No forecast has been scored yet, so no accuracy is claimed." : undefined,
      fingerprint: { root: d.seal.root, sealedAt: d.seal.sealedAt, bitcoinTimestamp: d.seal.stamp ?? null },
      files: { sealedForecasts: `${SITE}/sealed/${d.seal.name}.json`, timestampProof: `${SITE}/sealed/${d.seal.name}.root.ots` },
      sealRegistry: d.chain
        ? {
            chain: d.chain.chain,
            chainId: d.chain.chainId,
            contract: d.chain.address,
            explorer: `${d.chain.explorer}/address/${d.chain.address}`,
            alsoOn: (d.chain.also ?? []).map((c) => ({ chain: c.chain, chainId: c.chainId, contract: c.address, explorer: `${c.explorer}/address/${c.address}` })),
            note: "Every batch fingerprint is also written to this contract. get_forecast returns the proof to check one forecast against it.",
          }
        : undefined,
      results: { lastChecked: d.results.checkedAt, trialsPastFinishDate: d.results.pastFinish, resultsKnown: d.results.reported, notCounted: d.results.notCounted },
      scoring: "Brier score: the squared gap between the forecast and what happened, averaged. Lower is better; always saying 50% scores 0.25. A forecast counts only if it was sealed at least one full day before the result was reported.",
      source: "https://github.com/BrierLab/brierlab",
    };
  },

  async search_trials({ query, status = "open", limit = 10 }, { env, request }) {
    const d = await record(env, request);
    const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    const n = Math.min(50, Math.max(1, Number(limit) || 10));
    const hits = d.trials
      .filter((t) => (status === "all" ? true : status === "evidence" ? t.state === "screened" : t.state !== "public"))
      .filter((t) => {
        const hay = `${t.nct} ${t.title} ${t.sponsor}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => String(a.due).localeCompare(String(b.due)));
    return { matched: hits.length, shown: Math.min(n, hits.length), trials: hits.slice(0, n).map(brief) };
  },

  async get_forecast({ nct }, { env, request }) {
    const id = String(nct ?? "").toUpperCase();
    if (!/^NCT\d{8}$/.test(id)) throw new Bad("That is not a trial number.");
    const d = await record(env, request);
    const t = d.trials.find((x) => x.nct === id);
    if (!t) throw new Bad("That trial is not on the sealed record. Use search_trials to find one that is.");
    const sealed = (name) => env.ASSETS.fetch(new URL(`/sealed/${name}.json`, request.url)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const onChain = await chainProof(d.chain, sealNames(d), t.leaf, sealed);
    return {
      ...brief(t),
      enrollment: t.enrollment,
      forecasts: {
        published: published(t),
        fromRecordAlone: round(t.base),
        withEvidenceBrief: round(t.researched),
        learnedModel: round(t.learned),
      },
      reasoning: t.rationale,
      sourcesInBrief: t.sources,
      seal: {
        leaf: t.leaf,
        root: d.seal.root,
        sealedAt: d.seal.sealedAt,
        sealRegistry: onChain ?? undefined,
        howToCheck: `Find this trial in ${SITE}/sealed/${d.seal.name}.json. Each entry there carries the fields that were hashed and the resulting leaf. Recompute sha256 over the JSON of {nct, method, probability, model, madeAt}, then fold all leaves pairwise (sorted by nct and method, an odd one paired with itself) to reach the root. The root is timestamped in ${SITE}/sealed/${d.seal.name}.root.ots.`,
      },
      registry: `https://clinicaltrials.gov/study/${t.nct}`,
    };
  },

  async get_model(_, { env, request }) {
    const m = await learned(env, request);
    return {
      version: m.version,
      kind: `${m.trees.length} boosted decision trees`,
      trainedOnPastTrials: m.trainedOn,
      heldOutTest: {
        trialsNeverSeen: m.test.n,
        shareOfErrorRemoved: round(m.test.boosted.skill),
        rocAuc: round(m.test.boosted.auc),
        note: "Measured on past trials the model never trained on. Its live forecasts have not been scored yet and may do worse.",
      },
      inputsThatMatterMost: (m.test.importance ?? []).slice(0, 12).map((i) => i.name),
      inputs: m.names,
      sealedFingerprint: m.root,
      factSheet: "https://github.com/BrierLab/brierlab/blob/main/MODEL.md",
    };
  },

  async run_model({ nct, changes }, { env, request }) {
    const id = String(nct ?? "").toUpperCase();
    if (!/^NCT\d{8}$/.test(id)) throw new Bad("That is not a trial number.");
    const m = await learned(env, request);
    const x = m.vectors[id];
    if (!x) throw new Bad("The learned model has no inputs for that trial. Use search_trials to find one on the record.");
    const asSealed = walk(m, x);
    const out = { nct: id, model: m.version, probability: round(asSealed) };
    const entries = Object.entries(changes && typeof changes === "object" ? changes : {});
    if (entries.length > 20) throw new Bad("Change at most 20 inputs at a time.");
    if (entries.length) {
      const y = [...x];
      const changed = [];
      for (const [name, value] of entries) {
        const i = m.names.indexOf(name);
        if (i < 0) throw new Bad(`"${String(name).slice(0, 40)}" is not an input. get_model lists them.`);
        if (typeof value !== "number" || !Number.isFinite(value)) throw new Bad(`The new value for ${name} must be a number.`);
        changed.push({ input: name, from: round(x[i]), to: value });
        y[i] = value;
      }
      const after = walk(m, y);
      out.whatIf = { changed, probability: round(after), movedByPoints: Math.round((after - asSealed) * 1000) / 10, note: "An experiment on the model, not a sealed forecast and not a claim about the real trial." };
    }
    const near = m.precedents?.trials?.[id];
    if (near) {
      out.precedents = {
        closestPastTrials: m.precedents.near,
        ofThoseMetEndpoint: near.met,
        examples: near.list.slice(0, 5).map(([n, title, year, , met]) => ({ nct: n, title, year, met: !!met })),
      };
    }
    return out;
  },

  async get_board(_, { api }) {
    return (await viaSite(api, "GET", "/api/bench")).data;
  },

  async submit_forecasts({ name, model, forecasts, key }, { api }) {
    const { res, data } = await viaSite(api, "POST", "/api/bench/submit", { name, model, forecasts, ...(key ? { key } : {}) });
    if (!res.ok) throw new Bad(data?.error ?? "The submission was refused.");
    return data;
  },

  async order_report({ nct, tx }, { api, ctx }) {
    const { res, data } = await viaSite(api, "POST", "/api/report", { nct, ...(tx ? { tx } : {}) });
    if (!res.ok) throw new Bad(data?.error ?? "The report could not be started.");
    // The site streams progress to a browser. An agent gets the answer by
    // asking for the report afterward, so the progress is read and dropped.
    const reader = res.body.getReader();
    ctx.waitUntil((async () => { while (!(await reader.read()).done); })().catch(() => {}));
    const id = String(nct).toUpperCase();
    return { started: true, nct: id, next: `The report takes about a minute. Call get_report with nct ${id} to read it. If it is not there after three minutes it failed and nothing was charged.` };
  },

  async get_report({ nct }, { api }) {
    if (!nct) return (await viaSite(api, "GET", "/api/reports")).data;
    const id = String(nct).toUpperCase();
    if (!/^NCT\d{8}$/.test(id)) throw new Bad("That is not a trial number.");
    const { res, data } = await viaSite(api, "GET", `/api/report/${id}`).catch(() => ({ res: null, data: null }));
    if (!res?.ok || !data) throw new Bad("That trial has no report yet. If one was just ordered, try again in a minute.");
    return { ...data, files: { sealedText: `${SITE}/api/report/${id}.txt`, timestampProof: `${SITE}/api/report/${id}.ots` } };
  },
};

const reply = (id, result) => ({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

// Answer one JSON-RPC message, or null for a notification.
export async function answer(msg, context) {
  if (!msg || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") return fail(msg?.id, -32600, "Not a JSON-RPC 2.0 request.");
  if (msg.id === undefined || msg.id === null) return null;
  const { id, method, params = {} } = msg;
  if (method === "initialize") {
    return reply(id, {
      protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: "brierlab", title: "Brier Lab", version: "1.0.0" },
      instructions: INSTRUCTIONS,
    });
  }
  if (method === "ping") return reply(id, {});
  if (method === "tools/list") return reply(id, { tools: TOOLS });
  if (method === "tools/call") {
    const run = Object.hasOwn(tools, params.name) ? tools[params.name] : null;
    if (!run) return fail(id, -32602, `Unknown tool: ${String(params.name).slice(0, 60)}`);
    try {
      const out = await run(params.arguments ?? {}, context);
      return reply(id, { content: [{ type: "text", text: JSON.stringify(out, null, 1) }] });
    } catch (e) {
      // A refusal is an answer the agent can act on, so it goes back as the
      // tool's result. Anything else is our fault and says only that.
      const plain = e instanceof Bad || typeof e?.status === "number";
      if (!plain) console.error("mcp", params.name, e?.message);
      return reply(id, { content: [{ type: "text", text: plain ? e.message : "Something went wrong on our side. Try again in a minute." }], isError: true });
    }
  }
  return fail(id, -32601, `Unknown method: ${method.slice(0, 60)}`);
}

// The /mcp route. `api(method, path, body)` runs one of the site's routes as
// this caller, so limits per visitor and wallet sign-in carry through.
export async function mcp(request, env, ctx, api) {
  if (request.method !== "POST") {
    return Response.json(fail(null, -32000, "Send JSON-RPC by POST. This server keeps no sessions and opens no streams."), { status: 405, headers: { allow: "POST" } });
  }
  const text = await request.text();
  if (text.length > 400_000) return Response.json(fail(null, -32600, "That request is too large."), { status: 413 });
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return Response.json(fail(null, -32700, "The request is not JSON."), { status: 400 });
  }
  const context = { env, ctx, request, api };
  const headers = { "cache-control": "no-store" };
  if (Array.isArray(body)) {
    if (!body.length || body.length > 20) return Response.json(fail(null, -32600, "Send between 1 and 20 messages."), { status: 400, headers });
    const out = [];
    for (const m of body) {
      const r = await answer(m, context);
      if (r) out.push(r);
    }
    return out.length ? Response.json(out, { headers }) : new Response(null, { status: 202, headers });
  }
  const out = await answer(body, context);
  return out ? Response.json(out, { headers }) : new Response(null, { status: 202, headers });
}
