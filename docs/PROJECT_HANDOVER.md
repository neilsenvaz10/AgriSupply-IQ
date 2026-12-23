# FASALYTICS project handover

> Written for a new engineer or assistant taking over the repository. Facts below were checked against the
> repository on **2026-12-23** unless marked _unverified_. When this file and the code disagree, the code wins:
> fix this file. It contains no credentials, tokens or private data and must stay that way.

## 1. Verified Git baseline

| Item | Value (checked 2026-12-23, before Milestone 13.1 work) |
| --- | --- |
| Repository | `neilsenvaz10/AgriSupply-IQ` (remote `origin`, https) |
| Branch / HEAD | `main` at `f8443e12131471cc13558c7c66f87b9720d51f23`, equal to `origin/main` |
| Working tree | clean (no modified, staged or untracked files) |
| Last commit | `feat(db): add OGD daily mandi ingestion and portable market-alias support` |
| Last known CI run | `51267435000` (all five jobs succeeded) is a **reference from the brief, not re-verified** here |

Recent history (newest first): OGD daily ingestion and portable market aliases; OGD batch freshness and provenance
labels in the web app; farmer price forecasting page and uncertainty chart; exact/prefix market search ranking;
mandi freshness classification; Express `GET /api/v1/forecasts/mandi` gateway; causal mandi modal-price forecasting
service; sources-overview fix; the historical mandi dashboard; then the Milestone 2.4 identity work (PRs #14, #15).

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

**Before Milestone 13.1** (verified in code): no Firebase SDK in any `package.json`, no ID-token verification, no
`Authorization` handling beyond allowing the header in CORS, no user or profile table, `/profile` was a disabled
placeholder. `.env.example` carried empty Firebase placeholders. The threat model listed authentication as _Planned_.

**Milestone 13.1** adds Firebase Phone OTP sign-in (web), `firebase-admin` ID-token verification (API), a
`farmer_profile` table and `GET/PUT /api/v1/me`. See section 9 and `docs/security/AUTHENTICATION.md`.
Public routes stay public: `/dashboard`, `/markets`, `/commodities`, `/forecast` and every existing `/api/v1` read endpoint.

## 6. Test commands

| Area | Command (from the directory) | Notes |
| --- | --- | --- |
| API | `apps/api`: `npm test`, `npm run lint`, `npm run check`, `npm run format:check` | database-backed tests skip without a disposable DB |
| Web | `apps/web`: `npm test`, `npm run lint`, `npm run check`, `npm run format:check`, `npm run build` | |
| Database | `database`: `npm run test:disposable` | starts and removes its own throwaway container; the only way to run write tests |
| Python | `services/intelligence`: `pytest`, `ruff check` | needs the project venv |

Latest verified results before 13.1 (2026-12-23): API 347 passed, 24 skipped (17 files passed, 4 skipped);
web 349 passed. Results after 13.1 are in section 9.

## 7. Known issues and unfinished work

- Compare Mandis, Harvest Allocation, What-If Simulator and AI Copilot are previews.
- Market identities remain unverified; some mandi districts are unresolved (reported, never guessed).
- The Milestone 13.0 audit report is **not in the repository**. Its gaps were re-checked in code: missing Firebase auth,
  token verification and profile persistence are **verified**. "Mobile navigation and district-filter improvements remain
  outstanding" is _unverified_ (a bottom bar and a state-dependent district filter exist; their quality was not reviewed).
- Production security and deployment (TLS, rate limiting, hosting, secrets management) are a separate milestone.
- Mapping-set activation independence for identity decisions is governed by migration 0008 and the Stage 3c runbook.
- Docker Desktop has stopped on its own on this machine; restart existing containers with `docker start`, never recreate volumes.

## 8. Restrictions (always)

- Never commit or print credentials, tokens, phone numbers, service-account files or `.env` files. Firebase service accounts
  stay in git-ignored paths (`secrets/`, `service-account*.json`, `firebase-adminsdk*.json` are already ignored).
- Application code is JavaScript/JSX, not TypeScript.
- Preserve the Stitch-derived frontend design and tokens.
- No invented market data; no fabricated forecasts; do not weaken forecast eligibility.
- No commit, push, merge, deployment or development-database write without separate explicit approval.

## 9. Current milestone and next steps

**Milestone 13.1: Firebase farmer authentication and saved profiles.** Implemented in the working tree on top of
`f8443e1`; **not committed, pushed, deployed or applied to the development database.** Design, configuration and
Firebase Console steps: [`docs/security/AUTHENTICATION.md`](security/AUTHENTICATION.md).

What exists now (verified by the tests listed below):
- `apps/api`: `auth/firebaseVerifier.js` (firebase-admin, phone provider required), `middleware/requireAuth.js`,
  `profile/repository.js`, `routes/me.routes.js` (`GET`/`PUT /api/v1/me`), config `FIREBASE_PROJECT_ID`, OpenAPI 0.4.0.
- `database`: migration `0009_farmer_profiles` (tables `farmer_profile`, `farmer_profile_commodity`, a location guard
  trigger, narrow privileges for the app role) and the tested reversal `database/rollback/0009_farmer_profiles.down.sql`.
- `apps/web`: `config/firebase.js`, `services/auth/*` (lazy Firebase SDK, local persistence, masked phone), `SignInPanel`
  (+91, OTP, 30 s resend cooldown), `RequireAuth`, and a real `ProfilePage` using the state/district/mandi/commodity registries.

Verified results, 2026-12-23 (disposable PostgreSQL 17 containers only; the development database was never contacted):

| Check | Result |
| --- | --- |
| API `npm test` with a disposable database | 25 files passed; 441 tests passed, 17 skipped |
| API lint, `tsc`, prettier | clean |
| Web `npm test` | 22 files, 428 tests passed |
| Web lint, `tsc`, prettier, `vite build` | clean; Firebase SDK lands in lazy chunks |
| Database `npm test` against a disposable database | 25 files passed, 4 skipped; 516 tests passed, 42 skipped |
| Database `npm run test:disposable` (fresh 0000 to 0009 upgrade, `db:verify` 75/75) | 542 passed, 16 skipped; verification PASSED |
| `drizzle-kit check`, `docker compose config` | valid |
| Real `firebase-admin` against garbage, `alg=none` and forged RS256 tokens | all rejected (401 path) |

**Not verified:** sign-in against a real Firebase project (needs console configuration, see AUTHENTICATION.md section 5 and
7); the Python intelligence tests (untouched by this milestone, not re-run); browser rendering by eye; deployment.

Next steps, each needing separate approval: review and commit the change; configure Firebase and run the manual check;
apply migration 0009 to the development database (backup first, then `npm run db:migrate`); then Milestone 13.2 (to be defined).
