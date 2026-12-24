# FASALYTICS: Next product milestones (roadmap review)

Date: 24 Dec 2026. This reviews the four "Preview" features and the engineering needed around them. Nothing here was built in
this session; the first two are planned to the point where they can be started.

## 1. State of the four preview features (verified in the running app)

| Feature | Page | Today | Fabricates anything? |
|---|---|---|---|
| Compare Mandis | `/compare` | Static layout, badge "UI preview: data unavailable" | No |
| What-If Simulator | `/simulate` | Static layout, badge "UI preview: simulation not connected" | No |
| Harvest Allocation | `/allocate` | Static preview | No |
| AI Copilot | `/assistant` | Static preview | No |

The dashboard already contains a real, narrower "side-by-side historical mandi check" (two mandis, same crop and unit, with daily
medians and a chart); Compare Mandis should grow from that, not start over.

## 2. Recommended order (unchanged): Compare Mandis, What-If Simulator, Harvest Allocation, AI Copilot

Reasons: Compare uses only data that is now verified (one representative price per mandi per day); the Simulator then reuses Compare's price
inputs plus the forecast; Allocation needs both plus constraints a farmer must supply; the Copilot should explain verified numbers, so it
comes last.

## 3. Milestone A: Compare Mandis (smallest useful version, about 3 to 4 working days)

**What the farmer sees.** Choose a crop (Potato, Onion, Wheat, Tomato or Rice), then 2 to 5 mandis (search by name, or "forecast-ready mandis in my state"). A
table and cards show, for each mandi: the latest daily median price, **its own observation date**, quote count, min and max, a spread warning when
quotes differ by more than 20%, and how many days old the price is compared with the newest mandi in the list. Optional field: "Freight to this mandi
(INR per quintal)", typed by the farmer. The comparison then also shows "gross price minus the freight you entered", sorted, with the words
"based on the freight you entered; fees and spoilage not included".

**Rules.**
* Same crop and unit only (INR per quintal). Mixed units are refused.
* Prices come from `representative_price` (the same median as everywhere else). Never the raw row.
* **No distance, travel time or freight is ever calculated or guessed.** Freight is a number the farmer types, stored nowhere (or in the existing profile only if the farmer asks).
* If dates differ by more than 3 days between mandis, show a visible warning ("these prices are from different days").
* Mandis with no price in the last 60 days are shown as "no recent price", not as zero.
* Everything is labelled "historical government daily report, not live".

**Engineering.**
1. API: add an optional `market_id` list (maximum 5) to `GET /api/v1/mandi-prices/latest`, or a small `GET /api/v1/mandi-prices/compare`, returning one row per mandi with `representative_price`. Reuse the existing SQL; add OpenAPI schema, 429 and contract tests, a disposable-database integration test for parity with `/summary`. (about 1 day)
2. Web: extend the existing side-by-side component into `/compare`; freight inputs; validation (non-negative number, limit 5,000); sorting; mobile layout at 390 px. (about 1.5 days)
3. Tests: a comparison with identical dates, differing dates, a missing mandi, a high-spread mandi, freight reversing the ranking, mixed units refused. (about 1 day)

**Done when:** the numbers on `/compare` equal `/summary` and `/latest` for the same mandi and day (the existing parity test is extended), and a
farmer can finish a two-mandi comparison on a phone in under a minute.

## 4. Milestone B: What-If Simulator (about 4 days, after A)

**What the farmer sees.** Pick crop and one mandi. Type **quantity (quintals)** and costs per quintal: transport, packing, commission and any other,
plus, optionally, storage cost per day. The simulator shows potential revenue and net for:

* **Sell now at the latest daily median** (with the date it is from);
* **Sell in 1, 3 or 7 days** at the forecast point estimate, and at the lower and upper ends of the 80% range, **minus the storage cost the farmer entered** (only for crops and mandis where a forecast is available; otherwise only "sell now" is offered).

**Rules.**
* Every output is labelled "hypothetical, from the numbers you entered and a statistical estimate; not a guaranteed income".
* The assumptions used (price, date, forecast range, your costs) are listed beside the result and can be copied.
* No default costs, no invented prices, no market-wide "average farmer cost". Empty fields stay empty; a result needs at least a quantity.
* Exact decimal arithmetic (the same rounding policy as the price code), results in whole rupees with the formula shown.
* When no forecast exists the simulator says why, using the forecast page's own explanation.

**Engineering.** Mostly front-end: reuse `/mandi-prices/latest` (or the Compare endpoint) and `/forecasts/mandi`; a pure calculation module with unit tests (rounding, zero and negative costs refused, large quantities, missing forecast); a result card; no new API unless the farmer wants to save scenarios (not in the first version).

**Done when:** a worked example by hand equals the screen to the rupee, and the unavailable-forecast path is tested.

## 5. Later: Harvest Allocation and AI Copilot

* **Harvest Allocation** (split a harvest across mandis): needs Compare's prices, the Simulator's cost model, and constraints only the farmer knows (vehicle capacity, mandi capacity, timing). Start as a fixed-rules helper ("put at least X in the best net mandi"), not an optimiser, and only after A and B have been used by farmers.
* **AI Copilot**: no hosted LLM was requested. The first useful step is a rules-based "explain this forecast" panel using the already structured fields (selected method, backtest, range, regime, disclosures). A conversational assistant needs a retrieval layer over verified numbers, refusal of price advice beyond the data, and a cost decision.

## 6. Engineering milestones that unblock the product (recommended next five tasks)

| # | Task | Why |
|---|---|---|
| 1 | **Owner decisions on the daily sync** (writes, catch-up of 23 Dec 2026, alerting), then register the task | Prices are two days behind the source today. Everything a farmer sees is only as useful as its date. |
| 2 | **Data-quality review of Pothencode (Kerala)** (implausible Potato and Onion prices at the source: INR 13,000 to 39,000, then a flat 4,500), apply the same price screening in the SQL candidate screen so the counts agree, and add a "why is my mandi not forecastable" lookup | The 476 vs 475 and 418 vs 417 gap is this one mandi (verified). A lookup helps any farmer whose mandi is missing. |
| 3 | **Dashboard defaults to the farmer's saved crop and state**, whole-rupee ranges, explain "rows" vs "quotes" | Cheap, visible usability gains (Stage 5E list). |
| 4 | **Compare Mandis (Milestone A)** | First feature that helps a farmer decide where to sell. |
| 5 | **Production readiness block**: TLS and proxy count, shared rate-limit store, restricted readiness endpoints, secrets manager, revoked-token decision, account deletion, Python dependency audit, CI for Docker image build | Required before any real farmer uses it. Also decide Tomato/Rice backfill and the held alias groups, which together limit coverage. |

Also on the list, lower priority: Hindi and Marathi, notifications, a forecast cache warm-up, a mandi "near me" using real coordinates only if an authoritative source is added.
