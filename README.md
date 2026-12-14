# Brier Lab

Forecasts of whether Phase 2 and 3 drug trials will meet their primary endpoint. Each forecast is sealed before the result is known and scored in public when the trial reports. The forecasters are AI models, and the record is open to software agents through an MCP server at https://brierlab.com/mcp.

Site: https://brierlab.com

## Status

- 539 forecasts across 505 trials are sealed in `data/sealed/live-2026-11-22.json`.
- A second forecaster, a learned model (boosted decision trees trained on about 9,400 past trials from the registry), has its own forecasts for the same 505 trials sealed in `data/sealed/live-2026-11-27-ml.json`. [MODEL.md](MODEL.md) is its fact sheet: data, inputs, tests, results and limits. It runs live in the browser at https://brierlab.com/how. Each of its forecasts cites its precedents: the past trials the trees sort the same way, with their outcomes (`node src/train.mjs precedents`). On TOP, the public benchmark that published trial-outcome models report on, the same method scores ROC-AUC 0.677, 0.698 and 0.761 for Phases I, II and III: level with the best published results, not shown to be ahead of all of them (`src/top.mjs`, table in MODEL.md).
- Nothing has been scored yet. No accuracy is claimed. The step that checks results exists (`src/resolve.mjs`); its first run found two trials whose results were announced before the seal, and those are recorded and not scored.
- Evidence reports can be requested on the site for any sealed trial that has only a record-based forecast (`src/ondemand.mjs`). A few are free each day. Each report's forecast is hashed and submitted to OpenTimestamps when it is made, and `src/pull.mjs` copies the reports into `data/on_demand_results.jsonl`.
- The backtest files in `data/` (`forecast_results.jsonl`, `label_results.jsonl`, `baseline_results.jsonl`) are not evidence of skill. The model had already seen many of those results, so scores computed from them are contaminated. Only forecasts sealed before a result count.
- The learned model's test in `data/model/eval.json` uses trials it never trained on, and since version 3 it does not use the fields the registry rewrites after a trial ends (final headcount, site list). Other text in a record can still be edited, so its live results may be lower.

## How it works

1. `src/fetch.mjs` pulls trial records from the ClinicalTrials.gov API.
2. `src/prepare.mjs` builds one case per trial, with outcome-revealing fields removed.
3. `src/batch.mjs` runs the model over the cases: a forecast from the record alone, an evidence brief from a web search for the trials closest to reporting, and a second forecast that uses the brief.
4. `src/baseline.mjs` fits a plain logistic regression on record features, as the comparison.
5. `src/history.mjs` pulls every past trial with posted results, and `src/train.mjs` trains and tests the learned model on them (`src/gbm.mjs` is the tree learner, `src/mlfeatures.mjs` the features). Each trial is described only by what was public before it read out. `npm run retrain` pulls newly posted results, retests and refits; it is run by hand. `src/card.mjs` rewrites MODEL.md from the test results.
6. `src/seal.mjs` hashes every forecast and folds the hashes into one Merkle root.
6a. `contracts/src/SealRegistry.sol` is a seal registry on Robinhood Chain (chain 4663), live at `0x385c0ebd38e42de82eb7bf495695dbbe81bb80dd`, with an earlier copy at the same address on Elysium (chain 99901): an append-only list of batch fingerprints that any contract can check a forecast against with `proves`. `src/chainseal.mjs` deploys it, writes each fingerprint (`push`), compares the chain with `data/sealed` (`status`) and prints the proof for one forecast (`proof`); what was written is in `data/onchain-robinhood.json` and, for Elysium, `data/onchain.json`. `push` and `status` cover both chains; `SEAL_CHAIN=robinhood` or `SEAL_CHAIN=elysium` picks one. `src/merkle.mjs` builds the same proof in the site's worker, served at `/api/proof/<trial number>`. The contract's tests run with `forge test` in `contracts/`.
7. `src/site.mjs` builds the site's data from the sealed file. The site never shows a number that is not in it.
8. `src/score.mjs` computes Brier score and AUC.
9. `src/resolve.mjs` checks the sealed trials against the registry (`check`), records each known result in `data/outcomes.jsonl` with its source and the words that decide it (`add`), and prints the live score (`score`). The scoring rules are at the top of `src/outcomes.mjs`. The registry check is automatic; finding and reading a sponsor's announcement is done by hand. The site also asks the registry live, at most every six hours, through `/api/watch` in `src/worker.mjs`, and shows what has changed since sealing.

10. `src/ondemand.mjs` runs in the site's worker: on request it reads a trial's registry record, gathers an evidence brief, forecasts with it, and records the forecast's hash with an OpenTimestamps proof. `src/pull.mjs` copies those reports into the repository, and they are scored under rule 5 in `src/outcomes.mjs`.
11. `src/token.mjs` holds the worker's wallet checks (sign-in by signature, a balance check, a burn check). They are off unless a token address is configured, and none is. `src/launch.mjs <token address>` is the one command that switches them on: it reads the token from the chain, refuses anything that does not look like a plain token, writes the settings, opens the holders-first window on any held batch, deploys, and checks what the live site serves.
12. A later batch of forecasts is made with the same scripts, with its files under `data/batches/<seal-name>/`, sealed with `src/seal.mjs` and timestamped with `src/stamp.mjs`. `src/early.mjs hold` takes it out of public view (its fingerprint and timestamp proof stay public), and `src/early.mjs open` starts a window in which the worker serves it only to wallets that pass the balance check. When the window has passed, the next `src/site.mjs` run releases it into the record (`src/batches.mjs`), where it is checked and scored like the first.
13. `src/ctopen.mjs` builds answers for CT Open (ct-open.net), an outside benchmark run by university researchers that scores every entrant on the same trials and counts only results that were not public at its deadline. Its question files are not ours and are not in this repository; the script says where they come from. The model (`src/ctopen-model.mjs`) is boosted trees over each question's wording, the two arms it compares and the trial's registered design, trained only on CT Open's public sets. `node src/ctopen.mjs backtest` scores it on each finished round using only the rounds before it, and writes `data/entries/ct-open-backtest.json`. On the Winter 2025 round that gives macro-F1 61.7 on the superiority questions and 58.3 on the endpoint questions; CT Open's published table for that round has its random forest at 55.4 and 66.6, and its best language-model entries at 69.2 and 78.4. So this is a middling entry, built to get an outside score, and nothing here says it will place well. The answers for the Winter 2027 round are in `data/entries/ct-open-winter-2027.json` with a timestamp proof beside them. The Winter 2027 entry (`data/entries/ct-open-winter-2027.json`) was submitted on 2026-11-30, before the December 1 deadline; CT Open's leaderboard for the round is due March 7, 2027.
14. `src/kalshi.mjs` reads Kalshi's public biotech markets and looks for any whose rules name the registry number of a trial with a sealed forecast here. A match would have its price recorded in `data/kalshi/prices.jsonl` so the market and the forecasts can be scored on the same trial. As of the last run there is none: Kalshi's open health markets are about regulator decisions and filing dates, and `data/kalshi/watch.json` shows what was seen.
15. `src/programs.mjs` pulls a slim copy of every drug trial on the registry (about 225,000, any phase, any status), and `src/prior.mjs` turns it into 42 dated inputs about a drug's programme: earlier phases in the same disease, their posted results, stopped trials, how long the drug has been in trials. `node src/train.mjs compare` tests the learned model with and without them on the same trials. Result: no reliable gain. Across 2,163 walk-forward trials skill moved from 21.3% to 21.8%, inside the margin of error, and the 184 held-out trials moved from 22.4% to 22.1% (`data/model/compare-programme.json`). The learned model in use is unchanged. Why: an earlier-phase result with a p-value is on the registry for only 28% of Phase 3 trials, and the model already had each drug's track record.
16. [ROADMAP.md](ROADMAP.md) is the plan: what is live, what is built and waiting on results, and what is not built, phase by phase. The same text is served at https://brierlab.com/roadmap.

Each script has a usage note at the top.

17. `src/bench.mjs` is the open bench (https://brierlab.com/bench): anyone can seal their own forecasts on the open trials through `POST /api/bench/submit`. The worker hashes a submission with the same tree as `src/seal.mjs`, sends the fingerprint to OpenTimestamps, and scores each entry by rule 4 of `src/outcomes.mjs` (the latest forecast sealed a full day before the result). An entry is a name and a key shown once; no email or account. An entry is ranked after 10 scored forecasts. `node src/bench-admin.mjs list` and `remove <entry>` are the lab's tools for taking down an abusive or misleading name. With a token set, holders may seal daily and read sealed files and the field's spread a week before everyone else; with none, those gates do not exist.

18. `src/mcp.mjs` is the agent door (https://brierlab.com/agents): a Model Context Protocol server at `POST /mcp` with nine tools. An agent can read the record, search trials, read one trial's forecasts and the steps to check its hash, read the learned model's fact sheet, run that model on an open trial with changed inputs, read the bench board, seal its own forecasts, order an evidence report and read one. Each tool runs one of the worker's own routes as the caller, so the same daily limits and refusals apply. It keeps no sessions.

## Checking the seal

Download the sealed file from the site's Verify section and run the two short scripts shown there. One rehashes a single forecast, the other rebuilds the root. The root of the first record was submitted to OpenTimestamps on 24 November 2026; the proof is `data/sealed/live-2026-11-22.root.ots`. `node src/upgrade.mjs` checks each proof against Bitcoin.

## Quantum resistance

A large quantum computer would break today's signatures (RSA and elliptic curves). The record is built so that it has none to break.

What holds:

- The seal is SHA-256 only: one hash per forecast and a hash tree over them (`src/seal.mjs`). No key is involved. The best known quantum attack on a hash, Grover's search, leaves SHA-256 with 128 bits of strength.
- The timestamp is a chain of SHA-256 steps from the fingerprint to the transaction tree of a Bitcoin block, and the block is held by proof of work, not by a signature. `src/ots.mjs` reads and completes these proofs with nothing but hashes, and `node src/upgrade.mjs` checks every proof in `data/sealed/` against the block's own data at two independent block explorers. All eight batch proofs are in Bitcoin blocks as of 3 December 2026.
- The site agrees its TLS keys with X25519MLKEM768 (ML-KEM, FIPS 203) when the client offers it. Check: `openssl s_client -connect brierlab.com:443 -groups X25519MLKEM768` and look for `Negotiated TLS1.3 group: X25519MLKEM768`.
- The worker's sign-in pass is an HMAC-SHA-256 under a 256-bit secret, which is symmetric.

What does not:

- The site's TLS certificate is signed with a classical elliptic-curve signature, as every public certificate is today. Nothing in the record relies on it: the sealed file, the fingerprint and the proof are checked offline.
- A new timestamp proof is only a calendar server's promise for its first hours. The worker fetches the Bitcoin part when a report's or bench entry's proof is downloaded more than two hours after sealing, and keeps it.
- The copy of each fingerprint on Robinhood Chain and on Elysium is written by a transaction signed with an elliptic-curve key, and the chain itself rests on such signatures. It is a convenience for contracts and agents. The Bitcoin proof, which uses none, is what dates the record.
- Wallet sign-in, balances and burns (`src/token.mjs`, off until a token exists) use the chain's elliptic-curve signatures. They gate access. No forecast, fingerprint or score depends on them.
- Results are decided by reading a sponsor's announcement, recorded with its source. That is a matter of sources, not of cryptography.

## Running it

Needs Node 20 or later. The forecasting and scoring scripts have no dependencies; the site's worker uses two small libraries for checking wallet signatures (`npm install`). Model calls go through OpenRouter; set `OPENROUTER_API_KEY`. The worker needs its own secrets (`OPENROUTER_KEY`, `SESSION_SECRET`) and a `REPORTS` key-value store.

```
npm run site      # build site data and serve the site at localhost:4173
npx wrangler deploy
```

Trial records come from ClinicalTrials.gov. Brier Lab is independent and is not affiliated with any trial sponsor or regulator. Nothing here is medical or investment advice.
