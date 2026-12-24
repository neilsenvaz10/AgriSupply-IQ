# FASALYTICS / AgriSupply IQ: current project context

Refreshed 24 Dec 2026 from the actual repository, the running Docker stack, read-only database inspection and the project reports.
Labels used throughout:

* **[V]** independently verified in this session (command, query, test or browser check)
* **[R]** reported by earlier milestone documentation, not re-checked
* **[N]** not yet verified
* **[O]** pending owner decision

Earlier conversation memory was treated as unreliable; where it disagreed with the repository, the repository won.

## 1. Project overview

FASALYTICS is a farmer-facing agricultural market-intelligence platform for India: historical and regularly updated mandi prices,
market comparison, honest short-term price forecasts with stated uncertainty, saved farmer preferences behind phone-OTP sign-in, and (later)
decision tools. Repository `neilsenvaz10/AgriSupply-IQ` **[V]**. Prices are delayed government reports, never live (`is_live: false` everywhere **[V]**).
Division of work: Claude develops and tests; **Antigravity alone stages, commits and pushes** (no Git operation was performed in this session **[V]**).

## 2. Current architecture [V]

| Layer | Technology | Notes |
|---|---|---|
| Web | React 19, Vite 8, Tailwind, React Router 7.18 | Stitch-inspired design preserved. Dev container bind-mounts `src`. |
| API | Express 5 (JavaScript), `firebase-admin` (project id only), `express-rate-limit` | Read-only database role; JSON error envelope; OpenAPI at `docs/api/express.openapi.json`. |
| Database | PostgreSQL 17, Drizzle migrations | Roles: owner, migrator, application (read-only except profile tables), ingestion. |
| Intelligence | Python FastAPI | Statistical baselines (latest price, 7-day median) with chronological backtests and causal 80% intervals. No trained model artifacts. |
| Auth | Firebase Phone OTP | Token verified server-side; uid never taken from the request body. |
| Runtime | Docker Compose (db, intelligence, api, web), Windows 11 | Ports bound to 127.0.0.1. |

## 3. Verified repository state

| Item | Value |
|---|---|
| Branch / HEAD **[V]** | `main` / `570be1e` "feat(ux): improve forecast clarity, saved farmer defaults, district filters and mobile nav" (after `4f76237` Milestone 13.3 and `4ca2e9f` Milestone 13.1). |
| Working tree **[V]** | 69 entries, nothing staged: 33 modified, 36 untracked (after this session's documents). |
| **Uncommitted Stage 2D to 5B work** **[V]** | Migration `0010_obs_conflicts_mandi_active_idx.sql` + snapshot + journal entry, the active alias files (`district-aliases.csv` changes, new `market-aliases.csv`), the unified representative-price code (`apps/api/src/market/representativePrice.js` and mirrors), OGD range sync, all Stage 2C to 5B reports. **Migration 0010 is applied to the development database but exists only in the working tree**: commit it. |
| Added by this session | Daily-sync tooling, Onion/Wheat forecasting, web fixes, tests, reports (list in `docs/AUTONOMOUS_SESSION_FINAL_REPORT.md`). |
| Migrations **[V]** | `0000` to `0010` (11 files, journal 11 entries). |
| Active aliases **[V]** | SHA-256 of `state`, `district` and `market-aliases.csv` equal the Stage 5A report (`cc3cea20...`, `ccb279a7...`, `dcad0def...`). Not modified. |
| Ignored local files **[V]** | `.env.firebase`, `apps/api/.env`, `apps/web/.env.local`, `database/.env`, `services/intelligence/.env` are git-ignored and absent from the change list. |
| Leftover container **[V]** | `fasalytics-inspect-d42b92` (stopped since 18 Oct 2026), not from this session. |

## 4. Current database state (read-only inspection) [V]

`localhost:5433/fasalytics`, PostgreSQL 17.11; checked with `npm run db:inspect` (read-only) and read-only queries before and after the session.

| Metric | Value | Reported earlier |
|---|---:|---|
| Migrations applied / tables | 11 / 30 | same |
| Canonical markets | 1,610 | same |
| `mandi_observations` total | 1,429,123 | same |
| of which historical archive (to 11 Jun 2025) | 735,461 | same |
| of which OGD recent (12 Jun 2025 to 22 Dec 2026) | 693,662 | same |
| Potato / Onion / Wheat recent rows | 216,099 / 228,869 / 248,694 | same |
| Tomato / Rice recent rows | 0 / 0 (latest 6 Nov 2023 / 6 Jun 2025) | same |
| `observation_conflicts` | 28,108 | same |
| `state_observations` | 1,953,793 | same |
| `farmer_profile` rows | 2 | same |
| Latest mandi observation date | 22 Dec 2026 | same |
| `rowCountsDigest` / `privilegesDigest` | `516bea8f9df18c66` / `7efd7b285ed94e21` | same (unchanged by this session) |
| Active sessions | 0 | n/a |

Not written to by this session. (Active alias counts 19 districts and 1,166 markets are **[R]**; the file hashes are **[V]**.)

## 5. Completed milestones

Reported complete **[R]** with the evidence noted: Milestone 13 farmer dashboard and mobile; 13.1 to 13.3 Firebase auth, profiles, rate limits, safer `db:verify`,
dependency fixes (the audits are re-verified clean, section 9); OGD ingestion (Stage 1); market identity recovery and conservative alias activation (2C to 5A);
conflict analysis and the unified daily representative-price policy (2E to 3D); migration 0010 (4A to 4C); eligibility investigation (4E); the Potato/Onion/Wheat OGD
backfill (5B). **Re-verified here [V]:** database fingerprints and counts, alias hashes, the unified price on live endpoints, 82/82 `db:verify`, all test suites.
**Stage 5C (runtime rebuild)**, **5D (sync preparation)** and **5E (farmer QA)** were done in this session; see their reports. Antigravity had not done 5C before this session
(the containers lacked the Stage 3B to 3D code) **[V]**.

## 6. Active features [V unless marked]

Dashboard with representative median, spread warnings and trend; Explore Markets (mandi prices, "Latest by mandi", state-level prices); Commodities coverage;
side-by-side mandi check; Price Forecasting for **Potato, Onion and Wheat** with 1/3/7-day estimates and accuracy; Profile and phone sign-in **[R; live sign-in not repeated]**;
System Status; honest previews of Compare Mandis, What-If Simulator, Harvest Allocation, AI Copilot.

## 7. Forecasting architecture [V]

Daily representative price (median of valid quotes, `PERCENTILE_CONT(0.5)` in SQL, mirrored exactly in JavaScript and Python, half-up rounding, INR 100 to 15,000 bounds,
causal 0.2x to 5x screening, no look-ahead, open conflicts included, dismissed excluded) feeds the Python service, which tests "latest price" and "7-day median" on the
mandi's own past, picks the better per horizon, and builds the 80% range from the latest 180 realised errors. Eligibility is unchanged: 365 days, 60% coverage, 31-day maximum gap; a longer gap starts a new regime and forecasts use only the latest one.
Current verified lists: **Potato 475, Onion 417, Wheat 185** mandis (recent regime 307 / 276 / 184) **[V]**; the earlier SQL screen counted 476 / 418 / 185 **[R]**. The difference is one mandi, **Pothencode (Kerala)**, whose Potato and Onion quotes are mostly outside the plausible price range (Potato INR 13,000 to 39,000, then a flat 4,500), so the anomaly screening leaves it without enough clean days **[V]**.
Honest limits: statistical baselines only; the intelligence `/ready` is 503 by design (no model artifacts); not live; not guaranteed.
**[O]** Onion and Wheat were enabled in this session on offline backtest evidence (Stage 5E report); the owner should confirm.

## 8. Data ingestion architecture

Source: data.gov.in secondary resource `35985678-...` for dated, per-crop reads. Immutable snapshots with SHA-256 manifests outside the repository, resumable
reuse, bounded concurrency, retries, fail-closed truncation, per-batch transactions, quarantine in `ingestion_rejections` (442,366 cumulative **[R]**; about half of rows are quarantined because held aliases are inactive).
**Daily sync prepared, not enabled** (`ogd:sync --days 3`, Windows wrapper, runbook) **[V]**: one live dry run (9 of 9 tasks, 3,975 rows read, nothing written). The source already has 23 Dec 2026; the database ends 22 Dec **[V]**.
Held alias groups (not to be changed without authorisation) **[R]**: 51 Keralam markets, Maharashtra renames with 12 dependent markets, 25 `(F&V)` markets, 188 exclusion guards, 14 deferred `src-district:*` labels, Kanpur, Gao.

## 9. Authentication and security status

See `docs/security/FASALYTICS_SECURITY_AND_PERFORMANCE_REVIEW.md`. Verified: 401 on all unauthenticated `/me` calls, rate limits present, CORS allow-list, body limit, no secrets in 63 changed files,
audits clean (API 0, web 0, database 4 moderate tooling-only). Not implemented: revoked-token checking, TLS, shared rate-limit store, account deletion. Not verified: real SMS and real OTP sign-in on the Docker stack.

## 10. Docker runtime status [V]

`fasalytics-web` `202016c23aa5`, `fasalytics-api` `6acd9378...`, `fasalytics-intelligence` `671fbcae...`: rebuilt 24 Dec 2026, healthy, logs clean.
`fasalytics-db` untouched (started 24 Dec 05:35 UTC, 0 restarts, volume from 18 Oct 2026). Details: `docs/geography/STAGE_5C_RUNTIME_REBUILD_REPORT.md`.

## 11. Known bugs and discrepancies

Fixed this session **[V]**: stale real-data tests; "Latest by mandi" raw-price card; forecast directory ignoring the chosen crop; stale "isolated batch" banner; Onion/Wheat blocked; 0009 rollback rehearsal and a snapshot-tamper test out of step with the code; lint/format drift.
Open: (1) the SQL candidate screen does not apply price-level screening, so its counts (476, 418) exceed the verified lists (475, 417) by Pothencode, a mandi with implausible source prices **[V]**; (2) dashboard defaults to Onion rather than the farmer's crop; (3) half-rupee interval figures; (4) first forecast-list request after a restart takes about 4 s.

## 12. Technical debt

Migration 0010 and months of work uncommitted; `loadVerifiedOgdSnapshot` picks among snapshot versions by file name; the reference-loader login still has broad `SELECT`; `drizzle-kit` advisories; Python dependencies not audited; some test files pin real-data numbers (fixed for two, search for more when data grows); CRLF/LF warnings on some docs.

## 13. Pending development

Register the daily sync (after **[O]** decision); Compare Mandis, What-If Simulator; Hindi/Marathi; profile-aware dashboard; Tomato and Rice coverage **[O]**; held alias groups **[O]**.

## 14. Production readiness gaps

TLS and proxy configuration, shared rate limiting, restricted readiness endpoints, secrets manager, backups and restore drills on a schedule, monitoring and alerting (sync exit codes, API errors), revoked-token policy, account deletion, SMS abuse controls, CI that builds the Docker images and audits Python packages, a real-OTP test on the deployed stack.

## 15. Recommended next milestones

1. Commit the pending work (Antigravity), then run the owner decisions on the daily sync and catch up 23 Dec 2026.
2. Explain the 476/475 and 418/417 eligibility gaps and add a "why is my mandi not forecastable" lookup.
3. Profile-aware dashboard and the small usability fixes.
4. Compare Mandis, then What-If Simulator (`docs/product/FASALYTICS_NEXT_PRODUCT_MILESTONES.md`).
5. Production-readiness block (section 14) and the Tomato/Rice and alias decisions.
