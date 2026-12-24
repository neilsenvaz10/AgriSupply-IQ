# FASALYTICS Production Deployment & Agricultural Data Seed Runbook

> **Status:** Repository preparation complete (Milestone 15.4 Phase 2). **Nothing has been deployed.**
> Do not execute any production command below until the project owner approves hosting, Firebase billing, and the initial production database target.

---

## 1. Required Production Environment Variables

Never commit real values or pass secrets into `VITE_*` variables or Docker build args for `apps/web`.

### Web (`apps/web/dist` — build-time public identifiers only)
| Variable | Purpose |
|---|---|
| `VITE_API_BASE_URL` | Exact HTTPS API origin (e.g. `https://api.fasalytics.in`) |
| `VITE_FIREBASE_API_KEY` | Public Firebase web app API key (restrict by HTTP referrer in GCP Console) |
| `VITE_FIREBASE_AUTH_DOMAIN` | Public Firebase auth domain |
| `VITE_FIREBASE_PROJECT_ID` | Public Firebase project ID |
| `VITE_FIREBASE_APP_ID` | Optional public Firebase web app ID |

Before deploying `apps/web/dist`:
- **Cloudflare Pages / Netlify:** replace `https://REPLACE_WITH_API_ORIGIN` in `apps/web/public/_headers`.
- **Container (`apps/web/Dockerfile.prod` / `scripts/serve-dist.mjs`):** set runtime env `CSP_API_ORIGIN` to the exact HTTPS API origin (same value as `VITE_API_BASE_URL`).
- **Nginx (`apps/web/nginx.conf`):** replace `https://REPLACE_WITH_API_ORIGIN` in `Content-Security-Policy`.

### API (`apps/api` — `NODE_ENV=production` enforces all required entries)
| Variable | Requirement |
|---|---|
| `NODE_ENV` | `production` |
| `API_HOST` | `0.0.0.0` (inside container) |
| `API_PORT` | `4000` (or platform-assigned port) |
| `API_CORS_ORIGINS` | **Required, HTTPS-only**, comma-separated exact web origin(s) (no wildcard, no `http://`) |
| `API_TRUST_PROXY` | **Required explicitly** (`0`–`3`, matching exact reverse-proxy hops in front of Express) |
| `DATABASE_URL` | **Required**, `fasalytics_app` role only, TLS required (`?sslmode=require` on managed PG) |
| `ML_SERVICE_URL` | **Required**, private internal URL (e.g. `http://intelligence:8000`) |
| `FIREBASE_PROJECT_ID` | **Required**, production Firebase project ID (no service-account JSON key needed) |
| `INTERNAL_HEALTH_TOKEN` | **Required**, random ≥ 24-character secret protecting `/ready` and `/health/dependencies` |

### Intelligence (`services/intelligence` — private network only, never exposed publicly)
| Variable | Value |
|---|---|
| `APP_ENV` | `production` (disables `/docs` and `/openapi.json`) |
| `ML_SERVICE_HOST` | `0.0.0.0` |
| `ML_SERVICE_PORT` | `8000` |

### Daily OGD Sync Cron (`database/src/ingest/cli.js ogd:sync --days 3 --write --yes`)
| Variable | Purpose |
|---|---|
| `DATA_GOV_IN_API_KEY` | Official data.gov.in API key (secret store only) |
| `DATABASE_INGEST_URL` | `fasalytics_ingest` role TLS URL (`?sslmode=require`) |

> Do **not** pass `--allow-development-target` in production. Store `_daily-sync/reports/` and `_daily-sync/daily-sync.lock` on a persistent volume so `ogd:status` tracks runs across days.

---

## 2. Managed PostgreSQL Role Provisioning & Schema Migration

Managed PostgreSQL does **not** run `database/init/01-roles-and-privileges.sh`. Provision roles once as the provider admin:

```bash
psql "$PROVIDER_ADMIN_URL" -v ON_ERROR_STOP=1 \
  -v dbname=fasalytics \
  -v migrator_user=fasalytics_migrator -v migrator_pw="$DB_MIGRATOR_PASSWORD" \
  -v app_user=fasalytics_app           -v app_pw="$DB_APP_PASSWORD" \
  -v ingest_user=fasalytics_ingest     -v ingest_pw="$DB_INGEST_PASSWORD" \
  -f database/scripts/provision-managed-roles.sql
```

Then run schema migrations and grants as `fasalytics_migrator`:

```bash
DATABASE_MIGRATION_URL="$MIGRATOR_TLS_URL" npm --prefix database run db:migrate
DATABASE_MIGRATION_URL="$MIGRATOR_TLS_URL" npm --prefix database run db:grant-ingest
VERIFY_REQUIRE_INGEST=1 \
  DATABASE_URL="$APP_TLS_URL" \
  DATABASE_MIGRATION_URL="$MIGRATOR_TLS_URL" \
  DATABASE_INGEST_URL="$INGEST_TLS_URL" \
  npm --prefix database run db:verify
```

---

## 3. Safe Agricultural-Data-Only Production Seed Plan

**Rule:** Never copy development `farmer_profile` or `farmer_profile_commodity` rows into production.

### Option A (Preferred for initial launch): Verified Agricultural-Only Custom Dump
1. Create a fresh backup **excluding personal profile table data** (keeps schema, empty profile tables, all registries, active aliases, historical observations, OGD observations, conflicts, provenance, and migration journal):
   ```bash
   pg_dump "$SOURCE_READ_OR_ADMIN_URL" -Fc \
     --data-only \
     --exclude-table-data=public.farmer_profile \
     --exclude-table-data=public.farmer_profile_commodity \
     --exclude-table-data=drizzle.__drizzle_migrations \
     -f fasalytics-agri-seed.dump
   ```
   Encrypt the dump before transferring off-machine (e.g. `age` or `gpg`), compute its SHA-256 checksum, and store outside Git.
2. On the **freshly migrated** production database (11 migrations, 30 empty tables), restore data in dependency order as `fasalytics_migrator` (or provider admin with `session_replication_role = replica` only if required for FK load ordering, then immediately back to `origin`):
   ```bash
   pg_restore --data-only --disable-triggers --no-owner --no-privileges \
     -d "$PROD_MIGRATOR_TLS_URL" fasalytics-agri-seed.dump
   ```
   *(If the managed provider restricts `--disable-triggers`, restore into a fresh empty schema via `pg_dump -Fc --exclude-table-data=public.farmer_profile --exclude-table-data=public.farmer_profile_commodity`, then run `db:grant-ingest` and `db:verify`.)*
3. Run the idempotent Telangana parity check (safe no-op if already applied in the dump, fails closed on any mismatch):
   ```bash
   psql "$PROD_MIGRATOR_TLS_URL" -v ON_ERROR_STOP=1 \
     -f database/scripts/apply-telangana-reclassification.sql
   ```

### Option B (From Scratch): Re-import Historical CSVs + OGD Backfill
1. Run `npm --prefix database run db:load-lgd` and import datasets D, C, A, B with active aliases in `database/reference/aliases/`.
2. Run `database/scripts/apply-telangana-reclassification.sql` (verifies exact UUIDs; note: if freshly imported UUIDs differ from the Milestone 15.0 baseline, the script fails closed by design for manual review).
3. Replay OGD resource `35985678-0d79-46b4-9ed6-6f13308a1d24` with `allowNewMarkets: false`.

### Mandatory Post-Seed Verification Targets (Baseline as of Milestone 15.3)
| Check | Expected Baseline |
|---|---|
| `migrationsApplied` / `tableCount` | `11` / `30` |
| `farmer_profile` / `farmer_profile_commodity` | **`0` / `0`** (zero dev test accounts!) |
| `markets` (`TELANGANA` LGD 36 / `ANDHRA PRADESH` LGD 28) | `1,610` (`19` / `11`) |
| Historical archive (`source <> 'ogd_mandi_daily_prices_api'`) | `735,461` rows, max date `2025-06-11` |
| `duplicate_source_record_keys` | `0` |
| `privilegesDigest` (`db:inspect`) | `7efd7b285ed94e21` |
| `db:verify` with `VERIFY_REQUIRE_INGEST=1` | PASS |
| Unresolved 8 AP markets | All remain `ANDHRA PRADESH` with `district_id IS NULL` |

*(Recent `mandi_observations`, `observation_conflicts`, and `api_last_date` will match the snapshot date + subsequent daily syncs.)*

---

## 4. Operational Endpoints & Monitoring

- **Public liveness:** `GET /health` (returns `200`, no dependency info, never rate-limited).
- **Protected probes:** `GET /ready` and `GET /health/dependencies` require `X-Internal-Probe-Token: <INTERNAL_HEALTH_TOKEN>` (or `Authorization: Bearer <INTERNAL_HEALTH_TOKEN>`). Public/unauthenticated calls receive `403 FORBIDDEN`.
- **Daily cron alert:** Schedule `ogd:sync --days 3 --write --yes` at `07:30 IST` and run `ogd:status --json` at `09:00 IST`. Alert on any non-zero exit code.
- **Retention note:** `ingestion_rejections` grows ~`1,910` rows/day (~`280 MB` as of M15.3). Size managed PG storage to **≥ 20 GB SSD** and plan a periodic 90-day rejection archival job post-MVP.

---

## 5. Rollback Summary

- **Web:** Roll back to the previous immutable static deployment on Cloudflare Pages.
- **API / Intelligence:** Roll back container image to the previous pinned Git commit.
- **Database:** Restore from the encrypted pre-deploy managed PostgreSQL snapshot / PITR.
- **Auth abuse spike:** Disable Phone sign-in or lower SMS quota in Firebase Console; public market browsing and AI forecasting stay online unaffected.
