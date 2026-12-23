# FASALYTICS project handover

> Written for a new engineer or assistant taking over the repository. Facts below were checked against the
> repository on **2026-12-23** unless marked _unverified_. When this file and the code disagree, the code wins:
> fix this file. It contains no credentials, tokens or private data and must stay that way.

## 1. Verified Git baseline

| Item | Value (checked 2026-12-23, at the start of Milestone 13.3) |
| --- | --- |
| Repository | `neilsenvaz10/AgriSupply-IQ` (remote `origin`, https) |
| Branch / HEAD | `main` at `4ca2e9f` (`feat(auth): add Firebase farmer authentication and saved profiles`), equal to `origin/main` |
| Working tree | uncommitted: the Milestone 13.2 migration-0009 privilege fix, then the Milestone 13.3 work (see section 9). **Git is owned by Antigravity.** |
| CI | the 13.1 commit passed all five jobs (reported by the owner, not re-verified here) |

Earlier history: Milestone 13.1 (Firebase sign-in and saved profiles, `4ca2e9f`); OGD daily ingestion and portable market aliases (`f8443e1`);
OGD freshness and provenance labels; the farmer price forecasting page; the Express forecast gateway; the causal mandi forecasting
service; the historical mandi dashboard; the Milestone 2.4 identity work (PRs #14, #15).

## 2. Architecture

Monorepo, JavaScript (ES modules) everywhere except the Python service. CI: five jobs (Web, API, Database on a
throwaway PostgreSQL, Python intelligence service, Docker Compose check).

| Directory | What it is |
| --- | --- |
| `apps/web` | React 19 + Vite 8 + Tailwind, converted from the Google Stitch designs (originals in `design/stitch/original/`). Talks only to the Express API. |
| `apps/api` | Express 5 gateway (Helmet, CORS allowlist, request id, timeout, one error contract). Read-only market endpoints and the forecast gateway under `/api/v1`. |
| `services/intelligence` | FastAPI forecasting service (causal mandi modal-price model). Only reachable from the API. |
| `database` | PostgreSQL 17, Drizzle schema (`src/schema`), SQL migrations (`migrations/0000`-`0008`), ingestion, geography and identity tooling, integration tests. |
| `docs` | API contracts (`docs/api`, OpenAPI 3.1 checked by tests), geography/identity design (`docs/geography`), security (`docs/security`), process. |
| `compose.yaml` | Local stack: `db` (127.0.0.1:5433), `intelligence`, `api` (127.0.0.1:4000), `web` (127.0.0.1:5173). Hardened containers, named volume `fasalytics_pgdata`. |

Database roles (created by `database/init/01-roles-and-privileges.sh`): admin (bootstrap), **migrator** (owns schema,
runs migrations), **app** (used by the API; **read-only on every canonical table** since migration 0004, DML only on
`system_metadata`), optional ingest role, and NOLOGIN review groups. The API refuses an admin/migrator role in
`DATABASE_URL`.

## 3. Product as it exists

Public and working (real data, labelled historical or recently ingested, never presented as live):
- **Dashboard**, **Explore Markets**, **Commodities**: historical mandi prices from the OGD/Agmarknet imports, state and
  mandi granularity kept separate, units and freshness/provenance labels (OGD daily batch), unresolved geography shown as such.
- **Price Forecasting** (`/forecast`): AI forecast for eligible mandi-commodity series via
  `GET /api/v1/forecasts/mandi` (Express to FastAPI), with uncertainty chart and disclosures. Ineligible series return an
  honest refusal, never a fabricated forecast. This is a core feature; eligibility rules must not be weakened.
- **System Status** diagnostics page.

UI previews only (explicit "unavailable" states, no backend): Compare Mandis, Harvest Allocation, What-If Simulator, AI Copilot.

**Profile** (`/profile`): placeholder before Milestone 13.1 (all controls disabled, nothing stored).

Mobile layout: a five-entry bottom bar (Dashboard, Mandis, Allocate, AI Copilot, Profile) plus a menu already exists.

## 4. Database and data facts relevant to development

- Migrations `0000`-`0008` (8 are applied on the development database as of the last verified state, 28 tables).
- Registries use UUID ids: `states`, `districts` (with `state_id`), `markets` (with `state_id`, `district_id`, nullable
  district when unresolved), `commodities`. These are exactly the ids the public registry endpoints return.
- Development data: about 2.7 million mandi observations; 4 official LGD reference sets (2,899 rows). Identity decision
  tables exist and are governed by separate gates (see `docs/geography/STAGE_3C_OPERATOR_RUNBOOK.md`).
- **Development database writes require explicit approval.** Never drop or reset `fasalytics_pgdata`; no destructive Docker
  operations. Write-capable tests run only against a verified disposable PostgreSQL (`npm run test:disposable` in `database/`).
- Drizzle migrations are forward-only. Reversal of a migration is a documented, tested SQL script (see Milestone 13.1 notes).

## 5. Authentication status

Firebase phone sign-in (web), `firebase-admin` ID-token verification with the phone provider required (API), `GET`/`PUT /api/v1/me`
scoped to the verified uid, a `farmer_profile` table (migration 0009, **not yet applied to the development database**) and per-client
rate limits (Milestone 13.3). Public routes stay public: `/dashboard`, `/markets`, `/commodities`, `/forecast` and every existing
`/api/v1` read endpoint. Design, configuration, Firebase Console steps, limits and known gaps:
[`docs/security/AUTHENTICATION.md`](security/AUTHENTICATION.md). **Revoked-token checking is not implemented** (it needs a
service account). Verified against a real Firebase project with test phone numbers in Milestone 13.2 (local servers, disposable database).

## 6. Test commands

| Area | Command (from the directory) | Notes |
| --- | --- | --- |
| API | `apps/api`: `npm test`, `npm run lint`, `npm run check`, `npm run format:check` | database-backed tests skip without a disposable DB |
| Web | `apps/web`: `npm test`, `npm run lint`, `npm run check`, `npm run format:check`, `npm run build` | |
| Database | `database`: `npm run test:disposable` | starts and removes its own throwaway container; the only way to run write tests and `db:verify` with the ingestion role |
| Database (development, read-only) | `database`: `npm run db:inspect` | one `BEGIN READ ONLY` transaction; counts and digests only. **`db:verify` refuses anything that is not a disposable database** (Milestone 13.3) |
| Python | `services/intelligence`: `.venv/Scripts/python.exe -m pytest -q` and `-m ruff check .` | |

**Hazard to remember:** database scripts and tests may read `database/.env`, which holds the DEVELOPMENT database URLs. For any
run that writes, set every URL explicitly (and blank `DATABASE_INGEST_URL`) or use `test:disposable`. `db:verify` now enforces this itself.

Latest verified results (Milestone 13.3, 2026-12-23, disposable PostgreSQL only): API 26 files / 480 passed, 17 skipped; web 22 files / 430 passed;
database 31 files / 578 passed, 16 skipped through `test:disposable` (and 552 passed, 42 skipped in the CI-style run); Python 68 passed.
`npm audit`: 0 open advisories in `apps/api` and `apps/web`.

## 7. Known issues and unfinished work

- Compare Mandis, Harvest Allocation, What-If Simulator and AI Copilot are previews.
- Market identities remain unverified; some mandi districts are unresolved (reported, never guessed).
- The Milestone 13.0 audit report is **not in the repository**; its gaps were re-checked in code (see `docs/security/AUTHENTICATION.md`).
- **The running Docker `web` and `api` containers are older builds** (the web one cannot even resolve the `firebase` package). They must be
  rebuilt together with applying migration 0009, in that order; both need approval. Plan and exact commands are in the 13.2 report.
- Rate limits are in memory per API process (one instance only); a shared store is needed before scaling out. Revoked Firebase tokens are not detected.
- `GET /health/dependencies` and `/ready` are unauthenticated and describe the infrastructure; restrict before any public deployment.
- `drizzle-kit` still pulls 4 moderate dev-tooling advisories (esbuild); no stable fix exists (see `docs/security/DEPENDENCY_AUDIT.md`).
- Production security and deployment (TLS, hosting, secrets management, a shared rate-limit store) are a separate milestone.
- Docker Desktop has stopped on its own on this machine; restart existing containers with `docker start`, never recreate volumes.

## 8. Restrictions (always)

- Never commit or print credentials, tokens, phone numbers, service-account files or `.env` files. Firebase service accounts
  stay in git-ignored paths (`secrets/`, `service-account*.json`, `firebase-adminsdk*.json` are already ignored).
- Application code is JavaScript/JSX, not TypeScript.
- Preserve the Stitch-derived frontend design and tokens.
- No invented market data; no fabricated forecasts; do not weaken forecast eligibility.
- No commit, push, merge, deployment or development-database write without separate explicit approval.

## 9. Current milestone and next steps

**Milestone 13.3: security, reliability and production readiness** (this working tree, uncommitted; Git is owned by Antigravity).
Includes the Milestone 13.2 fix to migration 0009 (profile tables private to the application role).

1. **Database privileges:** migration 0009 revokes everything from every role but the application role; `src/ingest/privileges.js` no longer re-grants it;
   `db:verify` and tests assert it; rollback rehearsed on a restored copy of the development backup.
2. **`db:verify` safety:** explicit URLs only, no `.env` fallback, development targets (port 5433, `db`) refused, token proof for every URL in the
   environment, never prints credentials; new read-only `db:inspect`; CI's disposable database moved to port 55433.
3. **API hardening:** rate limiting (`middleware/rateLimit.js`, `429 RATE_LIMITED`), `API_TRUST_PROXY`, 8 KB body limit on `/me`, verifier outages logged by code only,
   rate-limit headers exposed over CORS, more authorization-gap tests.
4. **Dependencies:** API and web audits at 0; React Router 7.18.8; Vite 8.4.5; Express stays on 5.3.0.
5. **Product regression:** public pages, real-data forecast (Potato), mobile and desktop layouts verified in a browser against a restored copy of the backup.

Next steps, each needing separate approval: (a) review and commit this work (Antigravity); (b) apply migration 0009 to the development database
(backup exists at `AgriSupply-IQ-backups/migration-0009-20261223`, SHA-256 in the neighbouring file; take a new one if the importer ran since), then
`db:inspect`; (c) rebuild `api` and `web` with `docker compose --env-file database/.env --env-file .env.firebase build api web` and
`up -d --no-deps api web`; (d) a real-phone SMS test; (e) a shared rate-limit store and TLS before any deployment.
