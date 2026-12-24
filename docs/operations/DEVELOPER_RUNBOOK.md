# Developer runbook (Windows, Docker Desktop)

Everything here was run on this machine on 24 Dec 2026 unless it says otherwise. No command below prints a
credential; where one needs a secret it reads a git-ignored file.

## 1. The stack

| Service | Container | Address on this machine | Notes |
|---|---|---|---|
| Web (React 19, Vite 8) | `fasalytics-web` | http://localhost:5173 | `apps/web/src` is bind-mounted read-only, so source edits show without a rebuild. A rebuild is only needed for dependency changes. |
| API (Express 5) | `fasalytics-api` | http://127.0.0.1:4000 | Connects to PostgreSQL as the **read-only application role**. |
| Intelligence (FastAPI) | `fasalytics-intelligence` | not published (reachable as `intelligence:8000` inside Docker) | Statistical baseline forecasts. `/ready` is 503 by design: there are no trained model artifacts. |
| PostgreSQL 17 | `fasalytics-db` | 127.0.0.1:5433 | Volume `fasalytics_pgdata`. **Port 5433 always means the development database.** |

Use `127.0.0.1` rather than `localhost` for scripts: on this machine `localhost` tries IPv6 first and adds
about 200 ms (2 s in Python's `urllib`) to every call. Browsers are not affected.

## 2. Start, stop, rebuild

Credentials come from `database/.env`; the Firebase public identifiers come from `.env.firebase`. Both are git-ignored.

```powershell
# start everything (the database volume is kept)
docker compose --env-file database/.env --env-file .env.firebase up -d --wait

# rebuild ONLY the application images and replace ONLY those containers (database untouched)
docker compose --env-file database/.env --env-file .env.firebase build intelligence api web
docker compose --env-file database/.env --env-file .env.firebase up -d --no-deps --wait intelligence api web

# stop (never add -v: it would delete the database volume)
docker compose --env-file database/.env --env-file .env.firebase stop
```

After any rebuild confirm the database container was not touched:

```powershell
docker inspect fasalytics-db --format 'started={{.State.StartedAt}} restarts={{.RestartCount}}'
```

Rebuild order when a database migration is also pending: **migrate first, then rebuild**.

## 3. Health checks

| Check | Expect |
|---|---|
| `GET http://127.0.0.1:4000/health` | 200 (never rate limited) |
| `GET http://127.0.0.1:4000/ready` | 200 `ready`; lists PostgreSQL and the intelligence service |
| `GET http://127.0.0.1:4000/api/v1/me` | **401** without a Firebase token |
| `GET http://127.0.0.1:4000/api/v1/commodities?limit=1` | 200 |
| `GET http://127.0.0.1:4000/api/v1/forecasts/eligible-markets?commodity_id=<id>&limit=5` | 200; Potato, Onion and Wheat return markets, other crops an empty list |
| Intelligence (inside the network) | `docker exec fasalytics-intelligence python -c "import urllib.request as u;print(u.urlopen('http://127.0.0.1:8000/health').status)"` gives 200 |
| Read-only database fingerprint | `cd database; npm run db:inspect` (never writes) |

Warm-up after an API restart: the first request for a crop's forecast-ready list verifies candidate mandis against the
intelligence service and takes about 4 s for the first page of 20 (about 8 s for 100; 25 to 50 s to walk the whole
list). The result is cached for 10 minutes. Open the forecast page once, or request
`/api/v1/forecasts/eligible-markets?commodity_id=<id>&limit=24` for each of Potato, Onion and Wheat, after a restart.

## 4. Tests and checks

```powershell
# API (unit tests run without a database; integration tests are skipped and reported as skipped)
cd apps/api;  npm test; npm run lint; npm run check; npx prettier --check .
# Web
cd apps/web;  npm test; npm run lint; npm run build
# Intelligence
cd services/intelligence; .venv\Scripts\python -m pytest -q; .venv\Scripts\python -m ruff check .
# Database: provisions and removes its own throwaway PostgreSQL, runs db:verify (82 checks) and every test
cd database;  npm run test:disposable
```

**Never** run `npm test` in `database` or the API integration tests with the development URLs in the environment. They
load `database/.env`. Use `test:disposable`, or point all four database URLs at a throwaway container that carries the
disposable token (`database/src/test/disposable.js`). `db:verify` itself refuses port 5433 and any database without
that token.

## 5. Backup and restore

Take a backup before any migration or load, and keep it outside the repository (existing backups are in
`C:\Users\DELL\Desktop\AgriSupply-IQ-backups\`).

```powershell
docker exec fasalytics-db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc -f /tmp/backup.dump'
docker cp fasalytics-db:/tmp/backup.dump C:\Users\DELL\Desktop\AgriSupply-IQ-backups\<stage>\fasalytics-dev_<time>.dump
docker exec fasalytics-db rm /tmp/backup.dump
Get-FileHash C:\Users\DELL\Desktop\AgriSupply-IQ-backups\<stage>\*.dump -Algorithm SHA256   # keep the hash beside the file
```

Rehearse a restore in a throwaway database, never in `fasalytics`: start a `postgres:17-alpine` container on a random
port with its own credentials, `pg_restore` the dump into it, then compare `npm run db:inspect` fingerprints
(`rowCountsDigest`, `privilegesDigest`) with the development database. The Stage 4B/5A/5B reports in `docs/geography`
record exactly this.

## 6. How a forecast is made (plain language)

1. The API takes every recorded quote for one crop in one mandi and sends them to the intelligence service.
2. **One price per day**: the daily median of the valid quotes (PostgreSQL `percentile_cont(0.5)`, a JavaScript
   mirror and a Python mirror agree to the paisa, rounding half up). Quotes outside INR 100 to 15,000 per quintal, or
   below 0.2x / above 5x of that mandi's recent median (using only earlier days), are set aside. Open (not dismissed)
   conflicting quotes count as quotes.
3. **Eligibility** (unchanged): at least 365 observed days, at least 60% of the days in the span, and no gap longer than 31 days.
   A gap of more than 31 days starts a new "regime"; the forecast uses only the latest continuous regime.
4. **Two simple methods are compared**: "latest price" and "median of the last 7 days". Each is tested day by day on
   the mandi's own past (using only information available on each past day) at +1, +3 and +7 days. The more accurate
   one is used for each horizon.
5. The **80% range** comes from that method's own past errors (the last 180 of them). About 8 in 10 past actual prices fell inside it.
6. The page shows the typical miss (MAE and WAPE), the big-miss measure (RMSE) and the range hit rate for that mandi.

What it is **not**: it is not a trained machine-learning model (the intelligence `/ready` stays 503 for that reason),
not live, not a guaranteed price, and it never fills missing days or borrows state or national prices.
Forecasting covers Potato, Onion and Wheat. Tomato and Rice have too little recent continuous history.

## 7. What "fresh" means

* Archive: files up to 11 Jun 2025 (`is_historical_snapshot = true`).
* Official OGD daily records: 12 Jun 2025 to 22 Dec 2026 in development (Potato, Onion, Wheat; backfilled in Stage 5B).
* The source already has 23 Dec 2026; the development database has not loaded it (no unattended writes).
* `is_live` stays `false` everywhere: these are delayed daily government reports, not live exchange prices.

## 8. Environment variables (names only; values are never in the repository)

| File (git-ignored unless `.example`) | Names |
|---|---|
| `database/.env` | `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_HOST_PORT`, `DB_MIGRATOR_USER`, `DB_MIGRATOR_PASSWORD`, `DB_APP_USER`, `DB_APP_PASSWORD`, `DB_INGEST_USER`, `DB_INGEST_PASSWORD`, `DATABASE_URL`, `DATABASE_MIGRATION_URL`, `DATABASE_INGEST_URL`, `DATA_GOV_IN_API_KEY` |
| `.env.firebase` | `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, `FIREBASE_PROJECT_ID` (public identifiers) |
| `apps/api/.env` | `API_HOST`, `API_PORT`, `API_CORS_ORIGINS`, `DATABASE_URL`, `DB_POOL_MAX`, `DB_*_TIMEOUT_MS`, `ML_SERVICE_URL`, `ML_SERVICE_TIMEOUT_MS`, `FIREBASE_PROJECT_ID`, `API_TRUST_PROXY`, `API_REQUEST_TIMEOUT_MS`, `LOG_LEVEL`, `RATE_LIMIT_*` |
| `apps/web/.env.local` | `VITE_API_BASE_URL`, `VITE_API_TIMEOUT_MS`, `VITE_FIREBASE_*` |
| `services/intelligence/.env` | `APP_ENV`, `ML_SERVICE_HOST`, `ML_SERVICE_PORT`, `LOG_LEVEL`, `ML_MODEL_DIR`, `ML_REQUEST_TIMEOUT_S`, `ML_MAX_BODY_BYTES` |

Report a variable as `SET` or `EMPTY`, never its value.

## 9. Troubleshooting

| Symptom | Cause and fix |
|---|---|
| Every web page returns 500 after a dependency change | The web image lacks the new package (the source is bind-mounted, `node_modules` is not). Rebuild `web` (section 2). |
| `/api/v1/me` returns 503 | `FIREBASE_PROJECT_ID` is empty in the API container, or Firebase's key service is unreachable. Public pages are unaffected. |
| 429 `RATE_LIMITED` | Limits are per client address and in memory; wait for `Retry-After` seconds. In dev they reset when the API restarts. |
| Forecast page shows "Forecast unavailable" | Read the reason shown: usually `insufficient_history`, `sparse_coverage` or `excessive_gap`. That is the rule working, not a fault. |
| Forecast list slow right after a restart | Cold verification cache (section 3). |
| `db:verify` refuses to run | Intended: it only runs against a disposable database. Use `npm run test:disposable`. |
| Scripts are 2 s slower than the browser | Use `127.0.0.1`, not `localhost`. |
| `docker compose` complains `DB_APP_USER is missing` | Pass `--env-file database/.env` (and `--env-file .env.firebase`). |
