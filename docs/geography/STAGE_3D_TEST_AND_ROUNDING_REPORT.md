# FASALYTICS Milestone 14.1 — Stage 3D: Integration Test Compatibility & Decimal Rounding Consistency

**Status:** Completed and verified across API unit/contract suites, all 6 disposable PostgreSQL integration suites (`36/36`), Python intelligence tests (`73/73`), Web tests (`439/439`) & production build, and a `13/13` PostgreSQL/JavaScript/Python decimal rounding parity matrix. No development/production database writes, migrations, alias promotions, OGD ingestions, or Git commits/pushes occurred.

---

## 1. Exact Files Changed

| Workspace | File | Change Summary |
| --- | --- | --- |
| `apps/api` | [`summary.disposable.integration.test.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/integration/summary.disposable.integration.test.js) | Updated strict `.toEqual(...)` assertions at lines `333`, `414`, and `467` (plus non-empty `summary` `.toMatchObject(...)` blocks) to assert both all legacy fields **and** all additive Stage 3B representative-price/dispersion fields strictly. |
| `apps/api` | [`representativePrice.disposable.integration.test.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/integration/representativePrice.disposable.integration.test.js) | Hardened concurrent empty-DB `'Potato'` fixture creation using `ON CONFLICT (normalized_name) DO NOTHING` with fallback `SELECT`. |
| `apps/api` | [`forecast.disposable.integration.test.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/integration/forecast.disposable.integration.test.js) | Same `ON CONFLICT (normalized_name) DO NOTHING` guard when creating `'Potato'` on an empty disposable DB. |
| `apps/api` | [`representativePrice.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/market/representativePrice.js) | Replaced float-epsilon `round2` with exact `BigInt` decimal `toExactDecimal` + `roundRationalHalfUp2` (`ROUND_HALF_UP` to 2 dp) across `round2`, `exactMedian`, and `computeSpreadPct`, eliminating **179,323** IEEE-754 binary64 `.xx5` midpoint drifts across `[100.00, 15000.00]`. |
| `apps/api` | [`representativePrice.test.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/market/representativePrice.test.js) | Added regression fixtures for `600.655`, `583.285`, `100.075`, `100.105`, `100.005`, `1.005`, `2.675`, `15000.005`, `100.004`, `502.18`, `504.78`, odd/even counts, and screening boundaries (`99.999`, `100.0`, `15000.0`, `15000.001`). |
| `services/intelligence` | [`mandi_series.py`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/services/intelligence/app/data_prep/mandi_series.py) | Switched daily median, `min_price`, `max_price`, and `spread_pct` arithmetic to explicit `Decimal` (`Decimal(str(...))` + `_round_half_up_2` using `ROUND_HALF_UP`). Preserved **unrounded** `Decimal` daily medians internally inside `prior_clean_medians` for exact trailing causal `0.20x–5.0x` anomaly screening (`_causal_unit_anomaly`). |
| `services/intelligence` | [`test_forecast_mandi_modal.py`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/services/intelligence/tests/test_forecast_mandi_modal.py) | Added `test_decimal_half_up_rounding_and_screening_boundaries` covering `600.655`, `583.285`, `100.005`, `100.075`, `100.105`, `100.004`, `502.18`, `504.78`, odd/even counts, `99.99` / `100.00` / `15000.00` / `15000.01` bounds, and unrounded internal `Decimal` `0.20x` / `5.0x` causal boundaries. |

---

## 2. Original Stage 3C Failures & Exact Fixes

1. **`summary.disposable.integration.test.js` (`3/5` failed in Stage 3C → `5/5` passed in Stage 3D):**
   - **Line `333` (`C1` uniform window):** Legacy `.toEqual` expected `6` keys on each `series[]` item; updated to keep exact `.toEqual` checking all `6` legacy keys plus the `5` Stage 3B keys (`representative_modal_price`, `quote_count: 2/1/1`, `screened_outlier_count: 0`, `spread_pct: 0`, `high_intraday_dispersion: false`), and added the `8` Stage 3B fields to `summary` `.toMatchObject`.
   - **Line `414` (`C3` state-only empty window):** Legacy `.toEqual` expected `12` keys; updated to exact `.toEqual` across all `20` keys (including `representative_modal_price: null`, `representative_min_price: null`, `representative_max_price: null`, `quote_count: 0`, `screened_outlier_count: 0`, `high_dispersion_days: 0`, `max_intraday_spread_pct: null`, `high_intraday_dispersion: false`).
   - **Line `467` (`C4` null-price rows):** Legacy `.toEqual` expected `6` keys; updated to exact `.toEqual` across all `11` keys (`2024-03-01`: `representative_modal_price: null, quote_count: 0, spread_pct: null`; `2024-03-02`: `representative_modal_price: 500, quote_count: 1, spread_pct: 0`), plus `summary` Stage 3B keys (`representative_min_price: 400`, `representative_max_price: 600`).
2. **Parallel Empty-DB `'Potato'` Race Condition (observed during Stage 3D verification):**
   - When `forecast.disposable.integration.test.js` and `representativePrice.disposable.integration.test.js` ran simultaneously against an empty disposable DB, both queried `SELECT id FROM commodities WHERE name = 'Potato'` and attempted `INSERT INTO commodities (name) VALUES ('Potato')`. Added `ON CONFLICT (normalized_name) DO NOTHING` with fallback `SELECT`.
   - **Transparency note:** One parallel run still hit a transient delete/insert timing window if `forecast`'s `afterAll` deleted `'Potato'` before `representativePrice`'s fallback `SELECT`; the final clean run (`fasalytics-stage3d-test-a40ff7`) passed **`36/36`** (`exitCode: 0`). For permanently flake-free parallel CI runs, a future cleanup can either use `ON CONFLICT (normalized_name) DO UPDATE SET name = EXCLUDED.name RETURNING id` or run disposable API integration files sequentially (`--no-file-parallelism`).

---

## 3. Standardised Rounding Policy & Parity Evidence

- **Policy:** Exact decimal arithmetic rounded to **2 decimal places** with **`ROUND_HALF_UP` (half away from zero)** across PostgreSQL `round(numeric, 2)`, JavaScript `BigInt` decimal helpers (`representativePrice.js`), and Python `Decimal.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)` (`mandi_series.py`).
- **Internal precision:** `mandi_series.py` preserves **unrounded `Decimal` daily medians** inside `prior_clean_medians` for exact `0.20x–5.0x` trailing causal anomaly checks, avoiding compounding rounding drift across the 30-day window.
- **Root-cause bug caught during JS scan:** Scanning `[100.00, 15000.00]` in Node revealed the previous JS `Math.round((v + Number.EPSILON) * 100) / 100` drifted on **`179,323`** binary64 `.xx5` midpoints (e.g., `(100.07 + 100.08) / 2 = 100.07499999999999 → 100.07`). Replacing it with exact `BigInt` decimal arithmetic eliminated all drift.

### Disposable PostgreSQL / JS / Python Parity Matrix (`13/13` Agree, `0.00` Diff)

| Fixture | Values | SQL `PERCENTILE_CONT(0.5)` | JS `exactMedian` (`BigInt`) | Python `statistics.median` (`Decimal`) | Agree |
| --- | --- | ---: | ---: | ---: | :---: |
| `600.655` even (Barabanki `2026-11-21`) | `[600.65, 600.66]` | `600.66` | `600.66` | `600.66` | **Yes** |
| `583.285` even (Barabanki `2026-11-26`) | `[583.28, 583.29]` | `583.29` | `583.29` | `583.29` | **Yes** |
| `600.655` odd | `[600, 600.655, 610]` | `600.66` | `600.66` | `600.66` | **Yes** |
| `583.285` odd | `[580, 583.285, 590]` | `583.29` | `583.29` | `583.29` | **Yes** |
| `100.075` even (old JS float drift) | `[100.07, 100.08]` | `100.08` | `100.08` | `100.08` | **Yes** |
| `100.105` even (old JS float drift) | `[100.10, 100.11]` | `100.11` | `100.11` | `100.11` | **Yes** |
| `100.005` even (old Py float drift) | `[100, 100.01]` | `100.01` | `100.01` | `100.01` | **Yes** |
| `1.005` even (old Py float drift) | `[1, 1.01]` | `1.01` | `1.01` | `1.01` | **Yes** |
| `2.675` even (old Py float drift) | `[2.67, 2.68]` | `2.68` | `2.68` | `2.68` | **Yes** |
| `15000.005` even | `[15000, 15000.01]` | `15000.01` | `15000.01` | `15000.01` | **Yes** |
| `100.004` non-half-cent | `[100.004]` | `100` | `100` | `100` | **Yes** |
| `502.18` equal non-half-cent | `[502.18, 502.18]` | `502.18` | `502.18` | `502.18` | **Yes** |
| `504.78` single fractional | `[504.78]` | `504.78` | `504.78` | `504.78` | **Yes** |

---

## 4. Full Validation Results

| Suite | Result | Details |
| --- | --- | --- |
| `npm --prefix apps/api run check && npm --prefix apps/api run lint` | **Passed** | `0` TS/ESLint errors (re-verified after test race fix) |
| `npm --prefix apps/api test -- --exclude="**/integration/**"` | **18 files / 439 tests passed** | Unit & OpenAPI contract suites (including `representativePrice.test.js` `5/5`) |
| Disposable PG Integration (`fasalytics-stage3d-test-a40ff7`, `REQUIRE_DB=1`) | **6 files / 36 tests passed** | `forecast` (`2/2`), `latest` (`15/15`), `profile` (`12/12`), `representativePrice` (`1/1`), `sources` (`1/1`), `summary` (`5/5`); destroyed via `docker rm -f -v` |
| `pytest services/intelligence/tests` (`HTTP_PROXY='' HTTPS_PROXY='' NO_PROXY=127.0.0.1,localhost`) | **73 tests passed** (`16.98s`) | Includes new `test_decimal_half_up_rounding_and_screening_boundaries` |
| `npm --prefix apps/web run check && lint && test && build` | **Passed** (`22 files / 439 tests`, Vite `dist/` in `3.96s`) | Full Web typecheck, lint, Vitest, and production build |

---

## 5. Forecast Metric Comparison & Stage 3C Partial-Index Disposition

- **Forecast metrics unchanged:** Stage 3D changes only `.xx5` half-cent rounding (`0.01` INR/quintal on fractional `.xx5` midpoints) and internal `Decimal` precision for causal checks; `MIN_OBSERVED_DAYS = 365`, `MIN_COVERAGE_RATIO = 0.60`, `MAX_GAP_DAYS = 31`, baseline models (`persistence`, `rolling_7d_median`), rolling-origin evaluation (`WARMUP_DAYS = 180`, `CALIBRATION_WINDOW = 180`), and Stage 2E/3C backtest benchmarks (`Potato 477` total / `269` recent 2026, `Onion 437`, `Wheat 186`; shifted subsets `Wheat N=152`, `Potato N=71`, `Onion N=44`) are unchanged. No new full-corpus backfill container was spun up in Stage 3D.
- **Stage 3C partial-index results (documented as future candidate only — NOT created):**
  - `CREATE INDEX ... ON observation_conflicts (mandi_observation_id) WHERE fact_type = 'mandi_price' AND status <> 'dismissed'` (tested only inside `BEGIN ... ROLLBACK` in Stage 3C) reduced single-market latency (`summary` `5.81 → 4.82 ms`, `forecast` observations `18.00 → 16.52 ms`, ~19%–21% fewer shared buffer hits).
  - Wide scans (`state`, `national`, `latest` p100, `listForecastCandidateMarkets` Potato `1,891.85 → 1,800.42 ms`) still chose `Seq Scan` on `observation_conflicts` because `32,187 / 32,191` (`99.987%`) rows are active `mandi_price` conflicts; primary wide-scan cost is `mandi_observations` (`548,865` rows).
  - **Disposition:** No index or migration created in Stage 3D; kept strictly as a future Migration `0010` candidate pending full rehearsal approval.

---

## 6. Unchanged State Verification

- **Development PostgreSQL (`localhost:5433/fasalytics` via `db:inspect`):** `serverVersion: 17.11`, `migrationsApplied: 10`, `tableCount: 30`, `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`, `activeNonIdleSessions: 0`.
- **Active aliases & migrations:** `database/reference/aliases/` (`state-aliases.csv`, `district-aliases.csv`, no `market-aliases.csv`) and `database/migrations/` (`0000`–`0009`) untouched.
- **Docker:** All Stage 3D disposable containers destroyed (`docker rm -f -v`); development stack (`fasalytics-db`, `fasalytics-api`, `fasalytics-web`, `fasalytics-intelligence`) untouched.
- **Git:** No commits, pushes, tags, or merges executed.

**STOPPING for owner review.** Ready for Stage 4 / Migration `0010` / alias promotion / backfill planning upon explicit approval.
