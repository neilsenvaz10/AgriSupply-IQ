# FASALYTICS Milestone 14.1 — Stage 3C: Disposable PostgreSQL Integration, Correctness & Performance Validation

**Status:** Read-only validation completed against isolated, throwaway PostgreSQL 17 containers (`no application source changes`, `no active alias promotion`, `no migrations`, `no development DB writes`, `no production writes`, `no Git commits/pushes`).

---

## 1. Disposable Isolation & Environment Teardown Proof

Two completely isolated ephemeral `postgres:17-alpine` containers were created on free loopback ports (`127.0.0.1`), stamped with per-run `fasalytics.disposable_token` secrets, verified for zero storage overlap against development `fasalytics-db` (`fasalytics_pgdata`), and destroyed unconditionally (`docker rm -f -v`) on exit:

| Container | Purpose | System Identifier vs Dev (`7697971194938445858`) | Volume Mount Overlap | Teardown Confirmed |
| --- | --- | --- | --- | --- |
| `fasalytics-stage3c-int-eb358e` (`127.0.0.1:58332`) | Fresh `0000..0009` migrations + API disposable integration suites + synthetic correctness/parity/role tests | Fresh empty init (`08d70eda...`) vs `fasalytics_pgdata` (`zeroOverlap: true`) | Zero overlap | **Yes** (`docker rm -f -v`, verified absent in `docker ps -a`) |
| `fasalytics-stage3c-perf-d616b2` (`127.0.0.1:52836`) | Pre-0009 dump restore + `0009` + Stage 2D OGD replay (`1,448,764` `mandi_observations`, `735,461` historical, `32,187` `mandi_price` / `32,191` total `observation_conflicts`, `1,610` markets) + `EXPLAIN ANALYZE` + Stage 2E backtest | `7722568203894300712` ≠ `7697971194938445858` | `df8ec4a3...` vs `fasalytics_pgdata` (`zeroOverlap: true`) | **Yes** (`docker rm -f -v`, verified absent in `docker ps -a`) |

---

## 2. Integration Test Results (Disposable PostgreSQL, `REQUIRE_DB=1`)

Ran all 6 disposable API integration files in [`apps/api/src/integration/`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/integration/) directly against PostgreSQL `fasalytics-stage3c-int-eb358e`:

| Integration File | Result | Tests Passed | Tests Failed | Notes |
| --- | --- | ---: | ---: | --- |
| [`representativePrice.disposable.integration.test.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/integration/representativePrice.disposable.integration.test.js) | **Passed** | 1 | 0 | Verified `PERCENTILE_CONT(0.5)` SQL/JS parity, `mandi_observations + observation_conflicts` union, causal outlier screening (`100` excluded vs `1200` prior), `dismissed` exclusion (`9000` ignored), `>20%` dispersion (`33.33%`), cross-endpoint parity |
| [`forecast.disposable.integration.test.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/integration/forecast.disposable.integration.test.js) | **Passed** | 2 | 0 | Eligible Potato, ineligible crop, empty market, `as_of_date`, 404 |
| [`latest.disposable.integration.test.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/integration/latest.disposable.integration.test.js) | **Passed** | 15 | 0 | Cursor paging, `representative_price` attachment, per-market latest date |
| [`profile.disposable.integration.test.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/integration/profile.disposable.integration.test.js) | **Passed** | 12 | 0 | UID isolation, `farmer_profile` / `farmer_profile_commodity` grants |
| [`sources.disposable.integration.test.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/integration/sources.disposable.integration.test.js) | **Passed** | 1 | 0 | Provenance & timeouts |
| [`summary.disposable.integration.test.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/integration/summary.disposable.integration.test.js) | **Failed (3)** | 2 | **3** | **Real finding:** Pre-Stage-3B strict `.toEqual(...)` assertions at lines `333`, `414`, and `467` reject the new additive Stage 3B `summary`/`series` fields (`representative_modal_price`, `quote_count`, `screened_outlier_count`, `spread_pct`, `high_intraday_dispersion`). OpenAPI schema validation passes cleanly (`validate(...) -> []`). |
| **Total (6 files / 36 assertions)** | **33 Passed, 3 Failed** | **33** | **3** | See Section 7 for exact remediation needed before CI push |

### `fasalytics_app` Least-Privilege Verification

Verified against disposable PostgreSQL (`fasalytics_app` role):
- `SELECT count(*) FROM mandi_observations` → **Allowed**
- `SELECT count(*) FROM observation_conflicts` → **Allowed**
- `INSERT INTO mandi_observations ...` → **Denied (`SQLSTATE 42501`)**
- `DELETE FROM observation_conflicts WHERE status = 'open'` → **Denied (`SQLSTATE 42501`)**
- `UPDATE markets SET name = 'X' WHERE id = ...` → **Denied (`SQLSTATE 42501`)**

---

## 3. Correctness Scenarios & SQL / Python / JavaScript Median Parity

All correctness scenarios ran end-to-end against real PostgreSQL, Express (`createApp`), [`representativePrice.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/market/representativePrice.js), and Python [`generate_mandi_modal_forecast`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/services/intelligence/app/forecasting/service.py):

| Scenario | SQL `PERCENTILE_CONT(0.5)` | JS `exactMedian` | Python `statistics.median` | Result |
| --- | ---: | ---: | ---: | --- |
| 1 quote (`[1500]`) | 1500 | 1500 | 1500 | **Pass (`0.00` diff)** |
| Equal modal, different min/max (`[1110/1208/1300, 1111/1208/1300]`) | 1208 | 1208 | 1208 | **Pass (`min=1110, max=1300, spread=0%, dispersion=false`)** |
| Odd count (`[1200, 1400, 1900]`) | 1400 | 1400 | 1400 | **Pass (`quotes=3, spread=58.33%, dispersion=true`)** |
| Even count (`[1240, 2240]` with out-of-bounds `15500`, causal outlier `100`, dismissed `9000`) | 1740 | 1740 | 1740 | **Pass (`quotes=2, screened_outliers=2, spread=80.65%, dispersion=true`)** |
| Even latest (`[1200, 1600]` with causal outlier `100`, dismissed `9000`) | 1400 | 1400 | 1400 | **Pass (`quotes=2, screened_outliers=1, spread=33.33%, dispersion=true`)** |
| Zero valid quotes (`[90, 15500]` — both outside `[100, 15000]`) | `null` | `null` | Omitted (`null`) | **Pass (zero fabricated values)** |
| No future-data leakage (added `2024-01-17` extreme quotes `14000 / 14500`) | Identical | Identical | Identical | **Pass (`summary` & `forecast.actuals.series` `2024-01-11..16` bit-for-bit identical)** |
| `>31`-day gap causal reset (`10d @ 1400` → `32d` gap → `200`) | `200` | `200` | — | **Pass (`representative_modal_price=200, screened_outlier_count=0`)** |
| Historical / recent regime separation (`400d` through `2025-06-11` + `2d` in `2026-12`) | — | — | `regime='historical'`, `cutoff='2025-06-11'`, `dataset_last='2026-12-22'`, `separated_recent=2` | **Pass (`365 / 0.60 / 31` thresholds unchanged)** |

*(Note: Dismissed conflict status `'dismissed'` was ignored across all SQL CTEs, while `'open'`, `'kept_existing'`, and `'replaced_existing'` conflict statuses were included identically across summary, latest, and forecast paths.)*

---

## 4. Endpoint Parity (`/summary`, `/latest`, `/forecasts/mandi`)

### 4A. Synthetic Multi-Scenario Parity Matrix (`2024-01-11..2024-01-16`, Potato)

| Date | `/mandi-prices/summary` (`rep_modal / quotes / screened / spread% / disp`) | `/forecasts/mandi` `actuals.series` (`modal / raw_rows / spread% / disp`) | `/mandi-prices/latest` (`representative_price`) | Agreement |
| --- | --- | --- | --- | --- |
| `2024-01-11` | `1500 / 1 / 0 / 0 / false` | `1500 / 1 / 0 / false` | *(not latest date)* | **Exact Match** |
| `2024-01-12` | `1208 / 2 / 0 / 0 / false` | `1208 / 2 / 0 / false` | *(not latest date)* | **Exact Match** |
| `2024-01-13` | `1400 / 3 / 0 / 58.33 / true` | `1400 / 3 / 58.33 / true` | *(not latest date)* | **Exact Match** |
| `2024-01-14` | `1740 / 2 / 2 / 80.65 / true` | `1740 / 2 / 80.65 / true` | *(not latest date)* | **Exact Match** |
| `2024-01-15` | `null / 0 / 0 / null / false` | *(omitted — 0 valid quotes)* | *(not latest date)* | **Scope-consistent** |
| `2024-01-16` *(latest)* | `1400 / 2 / 1 / 33.33 / true` | `1400 / 2 / 33.33 / true` | `1400 / 2 / 1 / 33.33 / true` | **Exact Match** |

### 4B. Real Populated Disposable Dataset Check (`Barabanki`, Uttar Pradesh, Potato — Discovered `0.01` INR Rounding Edge Case)

Testing against real OGD backfill records (`1,448,764` `mandi_observations`, `32,187` `mandi_price` conflicts) surfaced an important boundary difference on fractional `.xx5` midpoints:

| Date (`Barabanki`, Potato) | `/mandi-prices/summary` (`rep_modal / quotes / spread%`) | `/forecasts/mandi` `actuals.series` (`modal / quotes / spread%`) | `/mandi-prices/latest` | Finding |
| --- | --- | --- | --- | --- |
| `2026-11-21` | `600.66 / 2 / 0.22%` | **`600.65` / `2` / `0.22%`** | — | **0.01 INR drift**: odd midpoint `600.655` rounded half-up in SQL/JS (`600.66`) vs IEEE-754 float banker's rounding in Python `round()` (`600.65`) |
| `2026-11-26` | `583.29 / 2 / 26.01%` | **`583.28` / `2` / `26.01%`** | — | **0.01 INR drift**: odd midpoint `583.285` rounded half-up (`583.29`) vs Python float `round()` (`583.28`); dispersion (`26.01% > 20%`) agreed |
| `2026-12-01` | `502.18 / 2 / 0.87%` | `502.18 / 2 / 0.87%` | — | **Exact Match** |
| `2026-12-22` *(latest)* | `504.78 / 1 / 0%` | `504.78 / 1 / 0%` | `504.78 / 1 / 0%` | **Exact Match across all 3 endpoints** |

**Legitimate endpoint scope differences (intentional):**
1. `/mandi-prices/summary` covers any chosen `[from, to]` window (`<= 366d`) and retains calendar/summary nulls when 0 valid quotes remain (`representative_modal_price: null`); `/forecasts/mandi` `actuals.series` omits zero-valid-quote days and enforces `MIN_OBSERVED_DAYS = 365` / `MIN_COVERAGE_RATIO = 0.60` / `MAX_GAP_DAYS = 31` for forecast generation.
2. `/mandi-prices/latest` computes `representative_price` strictly for each market's newest `observed_date` (plus `60`-day trailing causal lookback).
3. In Python [`mandi_series.py`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/services/intelligence/app/data_prep/mandi_series.py), `round(statistics.median(...), 2)` uses Python float half-even rounding while PostgreSQL/JS round `.xx5` half-up (`1` paise difference on fractional OGD quotes whose midpoint ends in `.xx5`).

---

## 5. Query-Plan & Performance Validation (`EXPLAIN (ANALYZE, BUFFERS)`)

Measured against `1,448,764` `mandi_observations` and `32,191` `observation_conflicts` (`32,187` active `mandi_price` rows, `1,610` markets) after `ANALYZE`. The proposed partial index:
`CREATE INDEX ... ON observation_conflicts (mandi_observation_id) WHERE fact_type = 'mandi_price' AND status <> 'dismissed'`
was evaluated **only inside a `BEGIN ... ROLLBACK` transaction** in disposable PG (`indexesAfterRollbackCheck: countBefore=11, countAfter=11, unchanged=true`).

| Query (Actual Stage 3B SQL) | Baseline Exec (ms) | Temp Partial Index Exec (ms) | Baseline Shared Blocks (Hit / Read) | Temp Partial Index Blocks (Hit / Read) | Planner Scan Behaviour & Diagnosis |
| --- | ---: | ---: | ---: | ---: | --- |
| `summary` — Single market (`Ganjbasoda` Wheat, `90d + 60d`) | **5.81** | **4.82** | `3,166 / 0` | `2,570 / 0` | Uses `mandi_obs_history_idx`; partial index replaces `obs_conflicts_candidate_uq` (`18.8%` fewer shared hits, `-17%` ms). |
| `forecast` observations — Single market (`Ganjbasoda` Wheat) | **18.00** | **16.52** | `12,361 / 0` | `9,786 / 0` | Partial index replaces `obs_conflicts_candidate_uq` (`20.8%` fewer shared hits, `-8.2%` ms). |
| `latest` — Wheat page 100 (`60d` lookback) | **107.54** | **108.91** | `128,056 / 11,287` | `128,037 / 11,306` | Planner keeps `Seq Scan` on `observation_conflicts` (`32,187` active rows) because `99.98%` of `observation_conflicts` are active `mandi_price` rows. |
| `summary` — State scope (MP Wheat, `90d + 60d`) | **226.50** | **171.55** | `156,127 / 12,531` | `156,849 / 11,809` | Uses `mandi_obs_history_idx` (`21,945` rows) + `Seq Scan` on `observation_conflicts` (`32,187`). |
| `summary` — National Wheat (`90d + 60d`) | **321.66** | **352.01** | `133,470 / 12,102` | `133,153 / 12,419` | `Seq Scan` on `observation_conflicts` + `mandi_observations` scan (`41,636` grouped output rows). |
| `summary` — National Wheat max (`366d + 60d`) | **919.47** | **761.06** | `162,105 / 76,706` | `162,105 / 76,706` | **Main cost driver:** `Seq Scan` on `mandi_observations` (`190,377` rows) + `32,188` conflicts (`~76.7k` shared reads); partial index not used by planner here. |
| `forecast` candidate markets — Potato (`all history`) | **1,891.85** | **1,800.42** | `134,155 / 81,565` | `134,368 / 81,352` | **Highest latency (~1.8–1.9s):** PostgreSQL scans `548,865` rows in `mandi_observations` (`Seq Scan`) + `32,174` conflicts (`Seq Scan`) across full commodity history to compute continuity islands. |

### Evidence-Based Index Evaluation
1. **Partial index on `observation_conflicts (mandi_observation_id) WHERE fact_type = 'mandi_price' AND status <> 'dismissed'`:**
   - **Measured benefit:** Cleanly improves single-market lookup plans (`5.81 → 4.82 ms`, `18.00 → 16.52 ms`, ~20% fewer buffer hits by removing key-prefix bloat from `obs_conflicts_candidate_uq`).
   - **Measured limitation:** Because `32,187 / 32,191` (`99.987%`) rows in `observation_conflicts` currently match `fact_type = 'mandi_price' AND status <> 'dismissed'`, PostgreSQL rightly prefers a `Seq Scan` + Hash Join on all wide state/national/`latest`-p100/`candidate` queries (`0 ms` gain from the partial index alone on wide scans).
2. **Primary bottleneck identified on wide candidate/summary queries:**
   - `listForecastCandidateMarkets` (`~1.80–1.89s` cold/warm buffer scan on Potato) scans `548,865` `mandi_observations` rows sequentially because existing indexes `(commodity_id, observed_date, market_id)` / `(market_id, commodity_id, observed_date)` do not cover `modal_price, price_currency, price_unit` without heap fetches (and `~81k` shared blocks must be read). For future optimization beyond Migration `0010`, either a covering/partial index or application-level caching on `GET /api/v1/forecasts/eligible-markets` will matter far more than the `observation_conflicts` index alone.

---

## 6. Forecast Validation (Stage 2E Rolling-Origin Re-run on Stage 3B Repository)

Re-executed [`stage2e-backtest.py`](file:///C:/Users/DELL/.gemini/antigravity/brain/f3c99f44-9a0a-454d-b564-688f07f93dc8/scratch/stage2e-backtest.py) using actual Stage 3B [`getForecastObservations`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/forecast/repository.js) and [`listForecastCandidateMarkets`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/forecast/repository.js) outputs against the populated disposable database (`365d / 60% / 31d` thresholds unchanged).

- **Total Eligible Counts (`listForecastCandidateMarkets`):** Potato **`477`** (`269` in recent 2026 regime), Onion **`437`**, Wheat **`186`** — identical to Stage 2D/2E baseline.
- **Eligible Conflicted Subset Metrics (Shifted Subset = Where Unified Median Changed `daily_prices`):**

| Commodity (Shifted `N` / Eligible Conflicted) | Horizon | MAE Before → After | RMSE Before → After | WAPE Before → After | PI80 Cov Before → After | PI80 Width Before → After |
| --- | :---: | ---: | ---: | ---: | ---: | ---: |
| **Potato** (`N=71` / `402` el., `257` days changed, anomalies `82→86`) | **1d** | `59.70 → 59.66` | `116.44 → 116.10` | `4.20% → 4.19%` | `85.22% → 85.16%` | `211.33 → 211.31` |
| **Potato** (`N=71`) | **3d** | `76.68 → 76.71` | `136.61 → 136.53` | `5.37% → 5.37%` | `84.56% → 84.54%` | `278.16 → 278.48` |
| **Potato** (`N=71`) | **7d** | `99.99 → 100.00` | `168.71 → 168.72` | `7.02% → 7.02%` | `83.65% → 83.62%` | `356.31 → 356.66` |
| **Onion** (`N=44` / `406` el., `443` days changed, anomalies `295→303`) | **1d** | `145.37 → 145.11` | `267.69 → 268.16` | `6.48% → 6.46%` | `80.30% → 80.32%` | `415.50 → 414.65` |
| **Onion** (`N=44`) | **3d** | `184.13 → 183.61` | `311.05 → 309.30` | `8.21% → 8.22%` | `79.21% → 79.20%` | `546.12 → 547.85` |
| **Onion** (`N=44`) | **7d** | `242.89 → 241.46` | `385.30 → 381.88` | `10.54% → 10.50%` | `78.37% → 78.33%` | `730.45 → 726.07` |
| **Wheat** (`N=152` / `185` el., `4,989` days changed, anomalies `1→1`) | **1d** | `54.37 → 53.83` | `85.04 → 83.90` | `2.12% → 2.10%` | `78.48% → 78.69%` | `164.18 → 163.15` |
| **Wheat** (`N=152`) | **3d** | `58.75 → 58.18` | `88.38 → 87.54` | `2.31% → 2.29%` | `79.31% → 79.32%` | `181.31 → 179.90` |
| **Wheat** (`N=152`) | **7d** | `66.44 → 65.62` | `97.81 → 96.42` | `2.61% → 2.58%` | `79.40% → 79.43%` | `209.96 → 207.12` |

Every metric across all `402` Potato, `406` Onion, and `185` Wheat conflicted eligible markets matches Stage 2E to `0.00` discrepancy.

---

## 7. Failures, Unresolved Issues & Recommended Fixes Before Stage 4

1. **Test Failure in CI Disposable Integration Suite (`summary.disposable.integration.test.js`):**
   - `3/5` assertions at lines `333`, `414`, and `467` fail with Vitest `.toEqual(...)` shape mismatch because they omit the additive Stage 3B fields on `/mandi-prices/summary`.
   - **Action needed (on owner approval):** Relax lines `333` & `467` to `.toMatchObject(...)` (or assert explicit Stage 3B keys) and add the `8` Stage 3B empty-summary fields at line `414` so `36/36` API disposable tests pass cleanly.
2. **Fractional `.xx5` Midpoint `0.01` INR Parity Drift (`mandi_series.py`):**
   - Python `round(statistics.median(...), 2)` uses IEEE-754 float half-even rounding while PostgreSQL/JS round `.xx5` half-up (`600.65` vs `600.66` on `Barabanki` Potato).
   - **Action needed (optional on owner approval):** Use `Decimal(str(statistics.median(...))).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)` in `mandi_series.py` to guarantee exact `0.00` INR parity on every fractional midpoint.
3. **Unchanged Candidate Decisions (Pending Owner Sign-Off):**
   - Stage 2D candidate aliases (`aliases-stage2d-candidate`), Migration `0010` (`observation_conflicts` partial index vs wide candidate scan optimization), and OGD backfill crop scope (`Potato/Onion/Wheat` vs `+Tomato/Rice`) remain unactivated/unapplied pending owner authorization.

---

## 8. Unchanged State Verification

- **Development PostgreSQL (`localhost:5433/fasalytics` via `db:inspect`):** `serverVersion: 17.11`, `migrationsApplied: 10`, `tableCount: 30`, `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`, `activeNonIdleSessions: 0` — **100% unchanged**.
- **Active Aliases & Migrations:** `database/reference/aliases/state-aliases.csv` & `district-aliases.csv` untouched (no `market-aliases.csv`), `database/migrations/` contains only `0000`–`0009`.
- **Docker:** Both Stage 3C disposable containers removed (`docker rm -f -v`); development stack (`fasalytics-db`, `fasalytics-api`, `fasalytics-web`, `fasalytics-intelligence`) untouched.
- **Git:** No commits, pushes, tags, merges, or application source changes performed during Stage 3C.

**STOPPING for owner review.** Awaiting authorization to fix the `summary.disposable.integration.test.js` assertions (and optional `.xx5` rounding alignment) before proceeding to Stage 4 / Migration `0010` / backfill planning.
