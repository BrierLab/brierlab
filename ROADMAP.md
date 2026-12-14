# Brier Lab roadmap

The aim is a research lab whose every claim is sealed before the answer is known and scored where anyone can check it. That standing has to be earned on the record, so this page says what is live, what is built and waiting, and what is not built.

This is the text of https://brierlab.com/roadmap as of 14 December 2026. Each item is marked Live (usable on the site today), Built, waiting (finished, needs trial results or a market to exist) or Not built.

## Phase 00: The foundation (Today)

What a visitor can use and check right now.

| Item | State | What it is | Token use, once a token exists |
|---|---|---|---|
| Sealed forecasts | Live | Every forecast is hashed and the batch fingerprint is timestamped, so no number can be edited after the fact. Anyone can recompute a forecast's hash on the Verify panel. |  |
| A quantum resistant record | Live | The seal and its Bitcoin timestamp are made of hashes only, with no signature a quantum computer could forge, and the site agrees its encryption keys with a post-quantum method when the browser supports it. The site's certificate still uses today's signatures. |  |
| Three forecasters on the same trials | Live | A language model, a learned model trained on about 9,400 past trials, and a plain statistical baseline. The learned model runs in your browser on the How it works page. |  |
| Evidence reports on request | Live | Ask for a sourced report on a sealed trial. Three free reports a day across all visitors. | Burn the token to commission a report with no daily limit. |
| Public ledger of outcomes | Live | Each result is recorded with its source. Results that were public before a forecast was sealed are listed and never counted. |  |
| Open code and data | Live | The forecasts, the models, the tests and the failed experiments are in the public repository, including a fact sheet with the learned model's limits. |  |
| Scoring | Built, waiting | The scoring code is written and tested. It has nothing to score until sealed trials report. |  |

## Phase 01: The first scores (December 2026 to February 2027)

The record gets its first public grades, and new forecasts keep arriving.

| Item | State | What it is | Token use, once a token exists |
|---|---|---|---|
| First scored forecasts | Built, waiting | As trials report, each result enters the ledger and the score table appears on the home page, for all three forecasters. |  |
| New batches on a steady rhythm | Built, waiting | The tools to forecast and seal a new batch exist. The next step is a batch every one to two weeks, covering the next trials due to finish. | Hold the token to read each new batch during its first 7 days. |
| Forecasts beside market prices | Built, waiting | A watcher checks public prediction markets for any market on a sealed trial. When one exists, its price is shown beside the lab's number and both are scored the same way. No such market has been found yet. |  |
| First outside result | Built, waiting | CT Open scores every entrant on the same trials and counts only results that were not public at its deadline. Its Winter 2027 leaderboard is due 7 March 2027. |  |
| Watchlist alerts | Not built | Follow trials and be told when one reports, is stopped, or gets a new forecast. | Hold the token to use alerts. |

## Phase 02: A sharper forecaster (March to May 2027)

The lab gets measurably better, and visitors can direct its work.

| Item | State | What it is | Token use, once a token exists |
|---|---|---|---|
| Forecast updates | Not built | Re-forecast a trial shortly before it reports, with fresh evidence. Every revision is sealed and the earlier forecast stays on the record. | Hold the token to see revisions first. |
| Commission any trial | Not built | Add a trial that is not in the record yet. It gets a forecast from all three forecasters and an evidence report. | Burn the token to commission. |
| Challenge a forecast | Not built | Submit evidence you think the lab missed. The lab re-forecasts with it and publishes whether the number moved and why. | Burn the token to challenge. |
| Deep reports | Not built | A longer report on one trial: sister trials, the sponsor's record, the closest past trials and how they ended, and what would change the forecast. | Burn the token to commission, at a higher price. |
| Learned model, next version | Not built | Retrained on every result posted since, including the lab's own scored trials, sealed as a new version and tested the same way. One attempt to improve it has already been tested and published as a failure. |  |
| Every CT Open round | Not built | Enter each of the benchmark's four rounds a year, so the lab has a standing outside score. |  |

## Phase 03: A record that means something (June to November 2027)

Enough scored forecasts to say how good the lab is, in public, with the evidence.

| Item | State | What it is | Token use, once a token exists |
|---|---|---|---|
| Calibration report | Not built | Once about 100 forecasts are scored: how often the 70 percent calls come true, by phase and disease area, beside the baseline and any market price. |  |
| Regulator decisions | Not built | Forecast approval decisions as well as trial results, sealed and scored the same way. | Hold the token to read early, burn to commission. |
| Forecaster board | Not built | Enter your own probabilities and be scored on the same public table as the lab's models. No stakes and no prizes. | Hold the token to enter. |
| Data access | Not built | A key for pulling forecasts, revisions and outcomes in bulk. | Hold the token for access, with higher limits for larger holdings. |
| Coverage vote | Not built | A vote, by signed message, on which trials get the lab's free evidence reports each week. | Hold the token to vote. |

## Phase 04: The lab opens up (2028 onward)

From one lab's forecasts on one kind of question to a shared record that other researchers publish on.

| Item | State | What it is | Token use, once a token exists |
|---|---|---|---|
| Seals written on chain | Live | Every batch fingerprint is timestamped in Bitcoin through OpenTimestamps and also written to the lab's seal registry contract on Robinhood Chain (https://robinhoodchain.blockscout.com/address/0x385c0ebd38e42de82eb7bf495695dbbe81bb80dd), the lab's home chain since 14 December 2026. Any contract or agent on that chain can check a forecast against it without trusting this site, and a fingerprint written there cannot be changed or removed. An earlier copy on Elysium (https://elysium.kinetiq.xyz/address/0x385c0ebd38e42de82eb7bf495695dbbe81bb80dd), written 7 December 2026, is kept up to date. Reports made on request and open bench entries are not in the contract yet. |  |
| New fields, by a fixed rule | Not built | A new kind of question is taken on only when three things hold: the question is registered in public before the answer exists, the answer arrives on a known date from a named source, and enough past cases exist to test a forecaster before it is trusted. |  |
| Outside labs on the same record | Live | Any lab, model or person can seal forecasts on the open trials at https://brierlab.com/bench and is scored by the same rules, next to the lab's own forecasters. No entry has been scored yet. | Hold the token to seal daily, and to read sealed files and the field's spread first. |
| A door for agents | Live | Software agents can read the record, check a forecast, run the learned model, enter the open bench and order an evidence report through one address, https://brierlab.com/mcp. No account is needed. See https://brierlab.com/agents. |  |
| A standing others can check | Not built | The target is the largest public record of sealed scientific forecasts, with every score reproducible from open data, and a leading place on outside benchmarks. The lab will say it has reached that only when the record shows it. |  |

## Tests each step must pass

- A stranger can use it. Nothing moves to Live until it works on this site for someone who has never seen it.
- The seal comes first. Every new kind of forecast is sealed and timestamped before its answer can be known.
- Enough results. Accuracy is reported only once about 100 forecasts are scored. Thirty is too few to say anything.
- Failures are published. A model change that does not beat the old one on the same trials is written up and not shipped.

## What the lab will not do

- No betting on trial results. Prediction markets already do this. The lab uses their prices as a benchmark and takes no bets.
- No funding of trials or drug programs. The lab forecasts and scores. It does not invest.
- No accuracy claims ahead of the score. The home page says nothing has been scored, and that stays until it stops being true.
- No paying holders in the token. Holding opens things early and burning commissions work. Rewards are not a use.
