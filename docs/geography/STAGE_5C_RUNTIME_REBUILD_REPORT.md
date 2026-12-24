# FASALYTICS Milestone 14.1: Stage 5C, Application runtime rebuild report

Date: 24 Dec 2026 (IST). Scope: rebuild and validate `api`, `intelligence` and `web` only.
**PostgreSQL, its container and its volume were not touched.** No migration, no backfill, no alias change, no Git operation.

## 1. Starting point (independently verified)

| Item | Finding |
|---|---|
| Containers | `fasalytics-api`, `-intelligence`, `-web` created 23 Dec 2026 19:43 to 19:46 IST from images built the evening before (the Stage 5B report calls them "Milestone 13.7 images"). |
| API container source | `/app/src/market` had **no `representativePrice.js`**: the Stage 3B to 3D unified daily-median code was not running. |
| Intelligence container | `mandi_series.py` had **no `ROUND_HALF_UP`** (0 matches): the Python mirror was not running. |
| Development database | 11 migrations, 30 tables, `rowCountsDigest 516bea8f9df18c66`, `privilegesDigest 7efd7b285ed94e21`, 0 active sessions (read-only `db:inspect`). Matches the Stage 5B report exactly. |
| Active aliases | `state/district/market-aliases.csv` SHA-256 identical to the Stage 5A report. |

## 2. Before rebuilding: the working tree was validated

The code that would be deployed was tested first (all against throwaway PostgreSQL, never the development database).
This found problems that were fixed before deployment:

| Finding | Class | Fix |
|---|---|---|
| `market.integration.test.js`: two tests pinned to pre-backfill data (Kerala January 2026 "has no mandi rows"; Potato 22 Dec "94 rows / 93 mandis"). They failed on the real data (real OGD rows now exist). | Test debt | Expected values are now read from the database itself (read-only) for the latest OGD day, and the "no substitution" test finds a state-month that really has no mandi rows. |
| `ruff check` failed (4 long lines) and `ruff format` flagged 2 files; Prettier flagged 5 files. | Maintainability | Formatted and wrapped; no logic change. |

## 3. Rebuild

```powershell
docker compose --env-file database/.env --env-file .env.firebase build intelligence api web
docker compose --env-file database/.env --env-file .env.firebase up -d --no-deps --wait intelligence api web
```

Three rebuilds were done in this session, each followed by checks. The later ones carried code changes made after
validation (Onion and Wheat forecasting, the web fixes in the Stage 5E report).

| # | What changed | Replaced |
|---|---|---|
| 1 | Stage 3B to 3D unified price code, Stage 13.3 hardening | intelligence, api, web |
| 2 | Onion and Wheat forecasting (API allow-list, intelligence allow-list) | intelligence, api |
| 3 | Final images matching the final source | web changed (api and intelligence layers cached, identical) |

Final images: `fasalytics-web:dev` `202016c23aa5`, `fasalytics-api:dev` `6acd93783ce7`, `fasalytics-intelligence:dev` `671fbcae129e`.
All three containers report `healthy`. The `fasalytics-db` container shows the same `StartedAt` (`2026-12-24T05:35:17Z`) and
`RestartCount 0` after each rebuild; volume `fasalytics_pgdata` created `2026-10-18T11:39:47Z`, present.

## 4. Runtime verification (independently verified, live stack)

### API (`http://127.0.0.1:4000`)

| Endpoint | Result |
|---|---|
| `GET /health` | 200 |
| `GET /ready` | 200 `ready` (PostgreSQL healthy, intelligence healthy; also reports forecasting-model status) |
| `GET /health/dependencies` | 200 (public; see the security review) |
| `GET /api/v1/commodities` | 200; mandi data for Onion 526,763, Potato 543,023, Rice 7,781, Tomato 26,573, Wheat 324,983 rows |
| `GET /api/v1/mandi-prices/summary` | 200; carries `representative_modal_price`, `quote_count`, `screened_outlier_count`, `high_intraday_dispersion` |
| `GET /api/v1/mandi-prices/latest` | 200; each row carries `representative_price` (`method: causal_screened_daily_median`) |
| `GET /api/v1/forecasts/eligible-markets` | 200; Potato 475, Onion 417, Wheat 185 verified markets; Tomato empty with `supported_commodities` listed |
| `GET /api/v1/forecasts/mandi` | 200 `available` for 23 sampled mandis (Potato, Onion, Wheat; recent and historical regimes), 0 problems (section 5) |
| `GET /api/v1/me`, `PUT /api/v1/me` | **401** `UNAUTHENTICATED` with no token, a junk token, or the wrong scheme |

### Intelligence (inside the Docker network)

| Check | Result |
|---|---|
| `GET /health` | 200 |
| `GET /ready` | **503 `not_ready`, `model_ready: false`**, artifact directory missing. This is honest and unchanged: the forecasts come from statistical baselines, not trained models. The API's `/ready` stays 200 because it does not require model artifacts. Responding to `/health` is not evidence of model readiness and is not claimed as such. |
| Input validation | Empty body gives 422 with field names; zero observations gives 422 `too_short`. |
| Unsupported crop | Tomato, Rice and others return `unavailable` with `commodity_not_supported`. |
| Horizons | Only 1, 3, 7; 30 is rejected with 422. |
| Regime separation | `active_regime` is `recent` or `historical`; gaps over 31 days start a new regime; isolated late batches are disclosed, not blended. |
| Missing artifacts | `/ready` reports it; forecasting does not need artifacts. |

### Web (`http://localhost:5173`)

Dashboard, Explore Markets (including "Latest by mandi"), Commodities, Price Forecasting (Potato, Onion, Wheat) and Profile all loaded
with real data, no console errors and no horizontal overflow at 1280 and 390 px. No `/api/v1/me` request appears in the browser's
retained network log for the public pages visited (the log keeps only the most recent requests). Details are in the Stage 5E report.

### Logs after the rebuild

API: 0 error or warning lines. Web: none. Intelligence: access lines only (the string "error" appears only in the
`uvicorn.error` logger name on informational lines).

## 5. Unified representative price: same price everywhere (independently verified)

Market "Ahmedabad (Chimanbhai Patal Market Vasana)", Potato, which has four differing quotes per day:

| Date | Quotes | Expected median | `/summary` | `/latest` | `/forecasts/mandi` actuals | Spread | Warning |
|---|---|---:|---:|---:|---:|---:|---|
| 22 Dec 2026 | 550, 1,150, 1,400, 1,950 | 1,275 | 1,275 | 1,275 | 1,275 | 254.55% | yes (>20%) |
| 16 Dec 2026 | 475, 1,500, 1,700, 1,800 | 1,600 | 1,600 | n/a | 1,600 | 278.95% | yes |

Single-quote market (Durg, 22 Dec): raw 1,800; every endpoint 1,800, `quote_count 1`, spread 0, no warning.
Forecast "last observed" and chart actuals use the same series as the dashboard.

**One mismatch was found and fixed** (it was in the web app, not the API): the "Latest by mandi" card showed one arbitrary raw row
(1,950, labelled with one variety) while every other surface showed the median (1,275). It now shows the API's
`representative_price` with quote count, min/max and the >20% spread warning, falling back to the raw row only
when no median exists, and says so. Regression tests: `LatestObservationCard.test.jsx` (4 tests).

## 6. Discrepancies between reports and the running system

| Report said | Found |
|---|---|
| Stage 4E/5B: eligible Potato 476, Onion 418, Wheat 185 | The API lists **475, 417, 185** (and 241, 271, 185 recent). The earlier reports counted 476 and 418 with the SQL screen. The API list additionally runs each candidate through the intelligence service's backtest, so it is the stricter number; the same single mandi is missing for Potato and Onion: **Pothencode (Kerala, Thiruvananthapuram)**. Reason (verified, read-only): its recorded Potato prices are INR 13,000 to 39,000 per quintal through 2023 to early 2025 (outside the INR 100 to 15,000 plausibility bounds) and then a constant INR 4,500 from Q4 2025; the service screens 417 of its Potato rows (353 Onion) as anomalies, leaving 221 clean days with a 634-day gap, so it is correctly `unavailable`. The SQL screen has no price-level screening, which is why it counts the mandi. It is a data-quality signal about that mandi's source rows, not a forecasting bug. The recent counts match exactly. |
| Stage 5B: containers are "13.7 images" | They were already newer than that (they had the 13.3 security work) but lacked Stage 3B to 3D. |
| Forecast eligibility "Onion 418 / Wheat 185" implies those crops are forecast | They were **not**: both the API and the intelligence service allowed Potato only. Fixed (Stage 5E report, section 4). |
| Forecast page banner: "archive ends 11 Jun 2025, isolated OGD batch 22 Dec 2026" | Stale after the backfill; replaced with an accurate statement. |
| `ogdSync.test.js` expected a tampered snapshot to return `null` | The code throws `Corrupted immutable OGD snapshot` (stricter). Test aligned with the code. |
| 0009 rollback rehearsal test assumed 0009 is the newest migration | 0010 exists now; the rollback script correctly refuses. The test now undoes 0010 first. |

## 7. Not done (outside the boundaries or not possible here)

* No real Firebase OTP sign-in was performed (the owner types OTPs); the authentication boundary was checked with tokens that must be rejected. Profile persistence and two-account isolation are covered by the 13.x automated tests, not re-run against the Docker stack with a real phone.
* Cold-start cost of the forecast-ready list (about 4 s for the first page after an API restart) was measured, not changed (see the performance review).
