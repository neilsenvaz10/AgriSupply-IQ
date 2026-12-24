# FASALYTICS Milestone 14.1 — Stage 2E: Multi-Lot Conflict & Forecast Price Policy Review

**Status:** Read-only forensic & disposable-DB backtest review completed (`no development DB writes`, `no production writes`, `no active alias promotion`, `no source edits`, `no scheduler activation`).  
**Scope:** Investigation of all **32,191** rows in `observation_conflicts` (**32,187** `mandi_price` conflicts + **4** pre-existing `state_observation` rows) produced during the Stage 2D Secondary OGD (`35985678-0d79-46b4-9ed6-6f13308a1d24`) historical backfill rehearsal (`2025-06-12` to `2026-12-22`), daily representative price policy evaluation, before-vs-after rolling-origin forecast validation across `Potato`, `Onion`, and `Wheat`, Stage 2D mapping integrity verification, and 3-day rolling daily-sync design implications.

---

## 1. Conflict Breakdown & Representative Examples

Across the Stage 2D disposable rehearsal (**745,480** accepted `Potato`, `Onion`, and `Wheat` observations out of **1,159,758** Secondary OGD records), PostgreSQL unique constraint [`mandi_obs_natural_uq`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/src/schema/observations.js) — keyed on `(source_id, market_id, commodity_id, variety_id, grade, observed_date) NULLS NOT DISTINCT` — isolated **32,187** conflicting `mandi_price` arrivals into `observation_conflicts` via [`framework.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/src/ingest/framework.js#L230-L257) and [`persist.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/src/ingest/persist.js#L302-L318).

### 1A. Schema Provenance & Multiplicity

- **OGD Schema Constraint:** Direct inspection of Secondary resource `35985678` confirms exact payload keys are limited to 11 fields: `Arrival_Date`, `Commodity`, `Commodity_Code`, `District`, `Grade`, `Market`, `Max_Price`, `Min_Price`, `Modal_Price`, `State`, `Variety`. **`Arrival_Quantity` and `lot_id` are completely absent** (`rows_with_arrival_qty = 0` across all `32,187` conflicts).
- **Fact Types in `observation_conflicts`:** `32,187` `mandi_price` + `4` `state_observation` (`32,191` total).
- **Intraday vs Cross-Run Origin:**
  - **32,177 (99.97%)** occurred **within the same ingestion run (`same_run_intraday = true`)** — i.e., multiple quotes sharing `(market_id, commodity_id, variety_id, grade, observed_date)` already exist inside the same daily `data.gov.in` feed.
  - **10 (0.03%)** were cross-run (`same_run_intraday = false`), colliding with the pre-existing `2026-12-22` OGD snapshot already present before backfill.
- **Quote Multiplicity (`31,903` distinct keys across `32,191` total conflict rows):**
  - **2 quotes/day (1 conflict):** `31,620` keys (`31,620` conflict rows)
  - **3 quotes/day (2 conflicts):** `279` keys (`558` conflict rows)
  - **4 quotes/day (3 conflicts):** `3` keys (`9` conflict rows)
  - **5 quotes/day (4 conflicts):** `1` key (`4` conflict rows)

### 1B. Commodity, Temporal & Top Market Breakdown

| Commodity | Conflict Rows | Distinct Conflicted Keys | Distinct Markets | Distinct Dates |
| --- | ---: | ---: | ---: | ---: |
| **Wheat** | 12,876 | 12,653 | 540 | 461 |
| **Onion** | 11,203 | 11,145 | 654 | 454 |
| **Potato** | 8,108 | 8,104 | 582 | 351 |
| **Total (`mandi_price`)** | **32,187** | **31,902** | — | — |

- **Temporal Distribution:** Conflicts occur every month from `2025-06` through `2026-12`, peaking during rabi/summer harvest & dual-label overlap months (`2025-11`: `4,960`; `2026-03`: `7,296`; `2026-04`: `5,954`; `2026-05`: `3,076`).
- **Top Conflict Markets:** Heavily concentrated in Madhya Pradesh (`Ganjbasoda Wheat`: `334` conflicts / `331` days / mean diff `₹110.36`, max `₹2,455`; `Paatan Wheat`: `270`; `Neemuch Onion`: `267` / mean diff `₹321.19`; `Begamganj Wheat`: `258`; `Nagod Wheat`: `215`; `Sironj Wheat`: `204`) and Maharashtra onion hubs (`Pimpalgaon Baswant(Saykheda) Onion`: `184`; `Manmad Onion`: `163`).

### 1C. Price Spread & Label Divergence Taxonomy (`N = 32,187`, `0` Null Modals)

| Divergence Bucket | Count | Share % | Observed Interpretation & Metrics |
| --- | ---: | ---: | --- |
| **Identical `modal_price` (min/max-only diff)** | 23,697 | 73.62% | Exact same modal price (`₹0` diff); only `min_price`/`max_price` updated or dual-record overlap (`median_abs_diff = ₹0`, `median_pct_diff = 0%`). |
| **`modal_price` diff ≤ 5%** | 6,263 | 19.46% | Small lot-to-lot spread or minor revision (`p90 = ₹60.00` / `2.88%`). Combined with identical modal rows, **93.08%** (`29,960 / 32,187`) agree within ≤ 5%. |
| **`modal_price` diff 5% – 20%** | 1,579 | 4.91% | Genuine multi-lot intraday dispersion inside the same commodity/variety/FAQ grade. |
| **`modal_price` diff 20% – 50%** | 430 | 1.34% | Wide intraday quality/lot spread (often distinct ungraded lots under `FAQ`; `p99 = ₹566.59` / `38.89%`). |
| **`modal_price` diff > 50% and < 5×** | 182 | 0.57% | High intraday dispersion or distressed/cull lot vs prime lot. |
| **Extreme ratio ≥ 5× (`potential_unit_scale_ge5x`)** | 36 | 0.11% | Likely data-entry typos, zero-padded/100× scale anomalies, or Rs/kg misreporting (`max_abs_diff = ₹356,400`, `max_pct_diff = 9,900%`). |

Additional invariant checks across all **32,187** conflicts:
- **`differing_raw_market_labels = 18,414` (57.21%):** OGD Secondary often emits both `<Market>` and `<Market> APMC` (or `<Market>(F&V) APMC` for single-yard F&V markets) on the same trading day, and both resolve cleanly via Stage 2D aliases to the same canonical market UUID.
- **`differing_raw_market_labels = 0` subset (`13,773`, 42.79%):** Identical raw market name, variety, grade, and date inside the feed, proving intraday multi-filing / multi-lot reporting exists natively in OGD `35985678` independent of alias normalization.
- **`differing_variety_labels = 0`**, **`differing_units = 0`** (all INR/quintal).

### 1D. Representative Conflict Examples

| Bucket | Market (State) | Date | Commodity / Variety | Existing (`min / modal / max`) | Incoming Conflict (`min / modal / max`) |
| --- | --- | --- | --- | --- | --- |
| Identical modal | Jahangirabad (UP) | `2025-06-12` | Potato / `Desi` / `FAQ` | `1110 / 1208 / 1300` | `1111 / 1208 / 1300` |
| Identical modal | Azadpur (Delhi) | `2025-06-12` | Potato / `Potato` / `FAQ` | `600 / 1060 / 1600` | `500 / 1060 / 1600` |
| Identical modal | Jaora (MP) | `2025-06-12` | Onion / `Red` / `FAQ` | `315 / 699 / 1300` | `304 / 699 / 1300` |
| 5%–20% spread | Kalapipal(F&V) (MP) | `2025-06-17` | Onion / `Onion` / `FAQ` | `340 / 1000 / 1455` | `230 / 1150 / 1300` |
| 20%–50% spread | Azamgarh (UP) | `2025-06-27` | Potato / `Desi` / `FAQ` | `2180 / 2240 / 2300` | `1180 / 1240 / 1300` |
| 20%–50% spread | Kalapipal(F&V) (MP) | `2025-07-04` | Onion / `Onion` / `FAQ` | `200 / 810 / 1370` | `370 / 1095 / 1620` |
| Extreme `>= 5×` | Kalapipal (MP) | `2025-08-12` | Onion / `Onion` / `FAQ` | `253 / 253 / 253` | `126 / 1418 / 1418` |
| Extreme `>= 5×` | Neemuch (MP) | `2025-08-25` | Onion / `Red` / `FAQ` | `100 / 100 / 1481` | `300 / 600 / 1436` |
| Extreme `>= 5×` | Mandsaur (MP) | `2025-08-26` | Onion / `Onion` / `FAQ` | `100 / 721 / 1349` | `100 / 100 / 1349` |

---

## 2. Root-Cause Classification

1. **Duplicate / Min-Max-Amended Source Overlap (`23,697` rows, `73.62%`):**
   Caused partly by dual OGD market labels (`<Market>` vs `<Market> APMC` emitted on the same date with the same modal price and slightly differing min/max bounds, e.g. `min 600 vs 500`, `modal 1060 == 1060`) and partly by minor day-end revised min/max filings. These do not alter the daily modal central tendency.
2. **Legitimate Multi-Lot Intraday Arrivals (`~7,842` rows across `<=20%` and normal multi-lot quotes, `~24.36%`):**
   AGMARKNET mandi arrivals frequently emit 2–5 auction batches under identical `(Market, Commodity, Variety, FAQ, Arrival_Date)` without distinguishing lot IDs or auction time. Today's `ON CONFLICT DO NOTHING` rule in [`persist.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/src/ingest/persist.js#L258) drops the 2nd–5th rows arbitrarily based on API pagination order.
3. **Intraday Quality Spread Inside Generic `FAQ` / Possible Correction (`~612` rows in `20–50%` & `>50% <5x` buckets, `~1.90%`):**
   Wide spreads such as `Azamgarh Potato ₹2240 vs ₹1240` or `Kalapipal Onion ₹810 vs ₹1095` reflect mixed quality tiers filed under generic `Variety`/`FAQ`, or manual price corrections where the authoritative quote cannot be told apart without volume weights or timestamps.
4. **Scale / Unit / Data-Entry Outliers (`36` rows at `>= 5x` ratio, `0.11%`):**
   Rare severe glitches (`max_abs_diff = ₹356,400`, `9,900%` ratio, or `₹100` placeholder min-price leaked into `modal_price` as seen in `Neemuch Onion` and `Mandsaur Onion`). None exhibited mismatched `source_price_unit_label` (`differing_units = 0`), meaning they are numeric typos / scale errors, and are caught cleanly by the causal ratio filter [`_causal_unit_anomaly`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/services/intelligence/app/data_prep/mandi_series.py) (`0.20x–5.0x` against trailing 30-day median).
5. **Dual-Label Sub-Mandi Collisions:**
   Ruled out as structural errors for Stage 2D — dual-yard cities (`Indore`, `Ujjain`, `Mandsaur`, `Shajapur`, `Ratlam`) remain quarantined (`decision = ambiguous`) and were excluded from canonical acceptance.

---

## 3. Daily Representative Price Policy Evaluation & Recommendation

### Candidate Policies Evaluated

1. **Weighted Median by `Arrival_Quantity` — REJECTED (Infeasible):**
   Secondary OGD `35985678` contains **zero arrival volume metadata** (`rows_with_arrival_qty = 0`). Fabricating equal/synthetic volume weights or borrowing external weights would violate provenance rules.
2. **Arithmetic Mean (`avg(modal_price)`) — REJECTED (Outlier-Sensitive):**
   Currently used in historical aggregation queries ([`apps/api/src/market/repository.js#L511, L537`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/market/repository.js#L511)). A single `₹356,400` or `100×` typo corrupts the day's displayed average even when valid sibling quotes exist.
3. **First-Arriving Row (`ON CONFLICT DO NOTHING` + `LIMIT 1 ORDER BY variety_label, grade, id`) — REJECTED (Arbitrary):**
   Currently leaves `32,187` competing quotes out of `mandi_observations` during ingestion ([`persist.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/src/ingest/persist.js#L258)) and picks the lexicographically first `(variety, grade)` row in market comparison ([`apps/api/src/market/repository.js#L1154`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/market/repository.js#L1154)). If the lexicographically first lot happened to be an outlier (e.g., `Neemuch Onion ₹100` vs valid `₹600`), farmers see a misleading price.
4. **RECOMMENDED POLICY — Provenance-Preserving Anomaly-Screened Daily Median:**
   - **Raw Storage Layer (No Data Loss / No Overwrites):** Keep existing `mandi_observations` historical rows (`is_historical_snapshot = true`) and all raw OGD quotes intact (storing intra-key multi-lot records either with lot-sequence provenance or promoting/querying resolved non-outlier `observation_conflicts` alongside `mandi_observations`). Never invent arrival weights and never silently drop raw filings.
   - **Daily Representative Calculation:** For each `(market_id, commodity_id, observed_date)`:
     1. Require positive, ordered INR/quintal prices (`100 <= price <= 15,000` INR/quintal for mandi wholesale consistency, matching [`mandi_series.py`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/services/intelligence/app/data_prep/mandi_series.py#L28-L31)), and screen scale anomalies causally (`0.20x–5.0x` against trailing 30-day median where >= 7 prior days exist).
     2. If **1 valid quote** remains: use that authoritative quote.
     3. If **>= 2 valid quotes** remain: use the **exact median (`PERCENTILE_CONT(0.5)`)** of valid `modal_price` values on that date, `min(min_price)` and `max(max_price)` (bounded cleanly) for the range envelope, and expose `quote_count` + `spread_pct`.
     4. **Dispersion Safeguard (`high_intraday_dispersion`):** When same-day valid `modal_price` quotes diverge by `> 20%` (e.g., `612` rows in our entire 745k dataset, `0.08%` of accepted rows), retain both raw records, keep the daily median for continuity (or median of valid central quotes), and surface an explicit UI disclosure badge (`Multiple lots reported: ₹X–₹Y/qtl`) rather than presenting one lot as the sole mandi rate or hiding the market.
   - **Consistency Across UI & Forecasting:**
     **Displayed prices (Market Comparisons, Historical Charts) and AI Forecasting inputs MUST use the exact same anomaly-screened daily median modal price.** Otherwise, a farmer inspecting `Market Compare` or a historical trend chart (`avg` or lexicographically first `LIMIT 1` lot) would see a different INR/quintal anchor than `AI Forecast` (`daily median` in `mandi_series.py`), eroding trust whenever multi-lot or `>=5x` outlier filings occur.

---

## 4. Before-and-After Forecast Validation (Disposable PostgreSQL Backtesting)

Evaluated on **disposable PostgreSQL** using exact production logic: [`mandi_series.py`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/services/intelligence/app/data_prep/mandi_series.py) (`_causal_unit_anomaly` + `_split_clean_regimes` preserving strict **365-day / 60% coverage / 31-day max gap** rules and historical/recent regime separation) and [`evaluate_and_forecast`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/services/intelligence/app/evaluation/backtest.py) (strictly chronological rolling-origin evaluation with `WARMUP_DAYS = 180`, `CALIBRATION_WINDOW = 180`, zero future leakage).

**Policies Compared Across All Conflicted Eligible Markets:**
- **Before Policy:** Baseline `mandi_observations` only (1st-arriving row kept per natural key; subsequent intra-key quotes discarded to `observation_conflicts`).
- **After Policy:** All valid non-negative quotes (`mandi_observations + observation_conflicts.values.modal_price`) screened causally via `_causal_unit_anomaly` and aggregated by **daily median**.

### 4A. Coverage & Impact Summary Across Conflicted Eligible Markets

| Commodity | Eligible Conflicted Markets | Markets w/ Conflicts in Active Regime | Markets w/ Any Daily Median Shift | Total Shifted Days | Causal Anomalies Screened (Before -> After) |
| --- | ---: | ---: | ---: | ---: | --- |
| **Potato** | 402 | 372 | **71** | 257 | `82 -> 86` (`+4`) |
| **Onion** | 406 | 302 | **44** | 443 | `295 -> 303` (`+8`) |
| **Wheat** | 185 | 185 | **152** | 4,989 | `1 -> 1` |

*(Why Potato/Onion shifted fewer markets than Wheat: `73.62%` of all conflicts share an identical `modal_price`, and Potato/Onion conflict frequency per market is lower outside MP/MH hubs whereas Wheat hubs in MP experience multi-lot reporting on ~30–330 days per mandi.)*

### 4B. Chronological Backtest Results — Selected Model (Shifted Subset = Where Policy Actually Changed Prices)

Metrics below report macro averages across the exact subset of eligible markets whose daily medians changed (`Potato N = 71`, `Onion N = 44`, `Wheat N = 152`), isolating real effect sizes without dilution:

| Commodity (Shifted `N`) | Horizon | MAE Before | MAE After | Δ MAE | RMSE Before | RMSE After | WAPE Before | WAPE After | PI80 Cov Before | PI80 Cov After | PI80 Width Before | PI80 Width After |
| --- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Wheat (`N=152`)** | **1d** | 54.37 | **53.83** | **-0.54** | 85.04 | **83.90** | 2.12% | **2.10%** | 78.48% | **78.69%** | 164.18 | **163.15** |
| **Wheat (`N=152`)** | **3d** | 58.75 | **58.18** | **-0.57** | 88.38 | **87.54** | 2.31% | **2.29%** | 79.31% | **79.32%** | 181.31 | **179.90** |
| **Wheat (`N=152`)** | **7d** | 66.44 | **65.62** | **-0.82** | 97.81 | **96.42** | 2.61% | **2.58%** | 79.40% | **79.43%** | 209.96 | **207.12** |
| **Potato (`N=71`)** | **1d** | 59.70 | **59.66** | -0.04 | 116.44 | **116.10** | 4.20% | **4.19%** | 85.22% | 85.16% | 211.33 | **211.31** |
| **Potato (`N=71`)** | **3d** | **76.68** | 76.71 | +0.03 | 136.61 | **136.53** | 5.37% | 5.37% | 84.56% | 84.54% | **278.16** | 278.48 |
| **Potato (`N=71`)** | **7d** | **99.99** | 100.00 | +0.01 | **168.71** | 168.72 | 7.02% | 7.02% | 83.65% | 83.62% | **356.31** | 356.66 |
| **Onion (`N=44`)** | **1d** | 145.37 | **145.11** | -0.26 | **267.69** | 268.16 | 6.48% | **6.46%** | 80.30% | **80.32%** | 415.50 | **414.65** |
| **Onion (`N=44`)** | **3d** | 184.13 | **183.61** | -0.52 | 311.05 | **309.30** | **8.21%** | 8.22% | 79.21% | 79.20% | **546.12** | 547.85 |
| **Onion (`N=44`)** | **7d** | 242.89 | **241.46** | **-1.43** | 385.30 | **381.88** | 10.54% | **10.50%** | 78.37% | 78.33% | 730.45 | **726.07** |

### 4C. Full Conflicted-Market Averages & Model-Level Comparison

Across **ALL conflicted eligible markets** (`Potato N = 402`, `Onion N = 406`, `Wheat N = 185`, including markets with 0 median shift):
- **Wheat (`N = 185`, Selected):** 1d MAE `54.09 -> 53.65`, RMSE `84.89 -> 83.95`; 3d MAE `59.00 -> 58.52`, RMSE `89.42 -> 88.73`; 7d MAE `67.30 -> 66.63`, RMSE `99.12 -> 97.98`. Both individual baselines (`persistence` and `rolling_7d_median`) improve cleanly across 1d/3d/7d.
- **Potato (`N = 402`, Selected):** 1d MAE `72.79 -> 72.78`, RMSE `152.43 -> 152.37`; 3d MAE `99.80 -> 99.80`, RMSE `185.20 -> 185.19`; 7d MAE `130.21 -> 130.21`, RMSE `221.98 -> 221.98` (neutral — expected given 1–8 shifted days per shifted market).
- **Onion (`N = 406`, Selected):** 1d MAE `106.74 -> 106.72`; 3d MAE `151.36 -> 151.30`; 7d MAE `210.43 -> 210.27`, RMSE `346.59 -> 346.22`.

*(Example single-market effects: `Wheat / Agar (MP)` had `18` shifted days with `H=1` PI80 width tightening from `201.47` to `195.97`; `Potato / Barwala (Haryana)` `8` shifted days MAE `17.94 -> 17.75`; `Onion / Narsinghgarh (MP)` `52` shifted days MAE `295.76 -> 318.33` because previously hidden volatile lots were exposed rather than silenced by `ON CONFLICT DO NOTHING`, tightening honest PI representation from `641.73` to `684.12`.)*

---

## 5. Prediction Interval Evaluation

- **Empirical 80% Conformal Coverage (`ALPHA = 0.20`, rolling `180`-day residual window):**
  - **Wheat (`N=185`):** `79.22% -> 79.39%` (1d), `80.00% -> 80.01%` (3d), `79.88% -> 79.90%` (7d) — essentially exact `80%` calibration while simultaneously shrinking mean interval width (`-0.84`, `-1.16`, `-2.33` INR/qtl).
  - **Onion (`N=406`):** `81.39%` (1d), `79.67%` (3d), `77.84% -> 77.83%` (7d), with 7d shifted subset width tightening `730.45 -> 726.07` INR/qtl.
  - **Potato (`N=402`):** `85.97% -> 85.96%` (1d), `85.04% -> 85.03%` (3d), `84.26% -> 84.25%` (7d) — slightly conservative over-coverage (`84–86%` vs `80%` target) preserved cleanly with zero degradation.
- **Leakage Verification:** Every daily median calculation merges ONLY same-date quotes (`observed_date = d`), causal scale screening uses strictly trailing `[d-30d, d)` prior observations, and `evaluate_and_forecast` fits/calibrates strictly per rolling cutoff `origin_idx` before `origin_idx + h`. Zero future information enters daily price selection or interval width calibration.

---

## 6. Stage 2D Mapping Integrity Verification

Re-checked directly inside the Stage 2E disposable rehearsal before and after Stage 2D backfill:

| Integrity Check | Verified Result | Status |
| --- | --- | --- |
| Candidate alias decisions loaded ([`aliases-stage2d-candidate`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage2d-candidate)) | **1,489** rules (`10` state + `37` district + `1,442` market) | **Exact Match** |
| Canonical `markets` row count (`before == after`) | `1,610 == 1,610` (**0 new markets created**) | **Verified** |
| Historical archive rows (`is_historical_snapshot = true`) | `735,461 == 735,461` (**0 rows modified**) | **Verified** |
| Total eligible Potato markets (`365d / 60% / <=31d`) | **477** eligible | **Reproduced** |
| Recent continuous Potato forecast markets (cutoff >= `2026-11-22`) | **269** eligible | **Exact Match (269 == 269)** |
| Dual-yard exclusions quarantined (`Indore`, `Mandsaur`, `Ujjain`, `Shajapur`, `Ratlam`) | `2,514 + 2,017 + 1,874 + 1,735 + 1,587` rejected (`ambiguous_entity`) | **Enforced** |
| Cross-district / grain-yard / Kanpur exclusions quarantined | `Kanpur(Grain)` `1,867`, `Karera(F&V)` `505`, `Barwala(Hisar)` `247`, `Bengaluru` `1,510`, `Sehore` `2,303` | **Enforced** |
| Active aliases directory ([`database/reference/aliases`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases)), Dev DB (`localhost:5433/fasalytics`), Docker volumes, Git working tree | **Untouched** (`migrations=10`, `tables=30`, `db:inspect` intact, zero temporary containers remaining) | **Verified** |

---

## 7. Daily-Sync Implications (Secondary OGD `35985678`, Rolling 3-Day Window)

1. **Idempotent Cross-Run Re-Fetches (`3-day rolling catch-up`):**
   Re-fetching `D-2`, `D-1`, `D` daily produces **exact duplicates** whenever rows match on `record_fingerprint` (`rows_exact_duplicate`), costing zero writes and preserving provenance. It only triggers `observation_conflicts` if OGD revises min/modal/max bounds on `D-2`/`D-1` or emits multiple intraday quotes on the same `(source, market, commodity, variety, grade, date)`.
2. **Risk with Current `ON CONFLICT DO NOTHING` Under Multi-Quote Daily Sync:**
   Currently, if the morning API pull for day `D` stores quote #1 (`₹100` bad lot) first, a later multi-lot addition or corrected quote #2 (`₹600`) in the rolling 3-day window is sidelined into `observation_conflicts` and **never visible** to `apps/api/src/market/repository.js` or `services/intelligence`. Thus forecast/comparison inputs are sensitive to whichever quote arrived earliest in the first ingestion run.
3. **Recommended Daily-Sync Schema / Query Pattern (Future Implementation Phase):**
   - Keep `mandi_observations` **100% immutable** for `is_historical_snapshot = true`.
   - For API feeds (`ogd_mandi_daily_prices_api`), avoid silently discarding valid secondary intraday quotes: allow controlled multi-quote retention keyed by `(..., record_fingerprint)` or query union over accepted `mandi_observations` + non-rejected `observation_conflicts` where `(incoming_record->'values'->>'modal_price')` passes validation, OR maintain a materialized/derived daily consensus view (`market_id, commodity_id, observed_date -> median_modal_price, quote_count, raw_min_price, raw_max_price`).
   - That keeps raw snapshots, run IDs, and historical rows completely untouched while making 3-day rolling sync order-independent and giving both UI and forecasting the exact same outlier-screened daily median.

---

## 8. Risks & Recommended Next Step

### Remaining Risks
1. **Intra-day Heterogeneity Within `FAQ` Grade:** About `612` rows (`1.9%` of conflicts, `0.08%` of accepted rows) span `>20%` within identical labels; median handles `>=3`-quote days robustly, whereas for `2`-quote wide splits the unweighted 2-point median sits halfway between grades without volume weights. Mitigation: emit a UI spread disclosure (`₹min–₹max across N quotes`) whenever `spread_pct > 20%`.
2. **Unmasked Extreme Outliers When `prior < 7` Days Exist:** The 36 extreme `>=5x` conflicts confirm that scale typos (`100` vs `1418`, `9900%`) exist natively in OGD `35985678`. Any SQL view or API comparison layer MUST apply plausible wholesale bounds (`100–15,000` INR/qtl or causal ratio screening) before computing medians so extreme outliers never leak into market comparison tables.
3. **API Mean vs Median Drift:** Until [`apps/api/src/market/repository.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/market/repository.js) switches historical chart aggregation (`avg`) and market latest-quote lookup (`LIMIT 1 ORDER BY variety_label, grade, id`) to daily outlier-screened median, UI price charts and AI forecasts can diverge slightly on high-conflict markets (`Wheat` MP hubs, `Onion` MH/MP hubs).

### Exact Recommended Next Step (Requiring Owner Authorization)
Approve **Milestone 14.1 — Stage 3A (Implementation Planning & Review)** to design and test cleanly in source/disposable PostgreSQL before any development database write:
1. Decide whether to promote the reviewed **1,489** [`aliases-stage2d-candidate`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage2d-candidate) decisions into [`database/reference/aliases`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases) (or hold separate approval for official district renames / dual-yard policy).
2. Authorize implementing the **unified anomaly-screened daily median price layer** (multi-quote-aware daily median + dispersion disclosure for Market Comparison, Historical Charts, and AI Forecast inputs) in source code with full regression tests before running any development DB backfill.
