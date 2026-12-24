# FASALYTICS Milestone 14.1 — Stage 4C: Migration 0010 Development Application Report

**Status:** Migration `0010_obs_conflicts_mandi_active_idx` successfully applied to development PostgreSQL (`localhost:5433/fasalytics`) and verified read-only (`no production access`, `no alias promotion`, `no OGD backfill`, `no container rebuilds`, `no Git commits/pushes`).

---

## 1. Pre-Application Identity & Backup Verification

Verified before any write:
- **Host / Database:** `localhost:5433/fasalytics` (`serverVersion: 17.11`)
- **Database `system_identifier`:** `7697971194938445858` (exact match)
- **Baseline migrations:** `10` (`0000`–`0009`, latest `1798008999519`)
- **Tables:** `30`
- **Baseline digests:** `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`
- **Active non-idle sessions:** `0`
- **Stage 4B backup verified:** `C:\Users\DELL\Desktop\AgriSupply-IQ-backups\migration-0010-20261223T190452Z\fasalytics-dev_20261223T190452Z_pre-0010.dump`
  - **SHA-256:** `9b668a5d992bc29e8b78af09f04c100af2de1b5539ebdbf7bbcfb44a3344bcfb` (**exact match** to expected checksum)

---

## 2. Migration Execution Result

Applied via the repository's established migration runner:
```text
npm --prefix database run db:migrate
Migrating as fasalytics_migrator@localhost:5433/fasalytics ...
Applied 1 migration(s); 11 total.
```
- **Only migration applied:** [`database/migrations/0010_obs_conflicts_mandi_active_idx.sql`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/migrations/0010_obs_conflicts_mandi_active_idx.sql) (`idx: 10`, `created_at: 1798052586621`).
- **Database change:** Created single partial B-tree index `obs_conflicts_mandi_active_idx` (`8,192` bytes):
  ```sql
  CREATE INDEX obs_conflicts_mandi_active_idx ON public.observation_conflicts
    USING btree (mandi_observation_id)
    WHERE ((fact_type = 'mandi_price'::text) AND (status <> 'dismissed'::text))
  ```
- **No other schema, data, permission, or alias changes.**

---

## 3. Before vs After Verification & Fingerprints

| Check | Before (`0009`) | After (`0010`) | Result |
| --- | --- | --- | --- |
| `migrationsApplied` | `10` | `11` (`latest: 1798052586621`) | **Pass** |
| `tableCount` | `30` | `30` | **Pass** |
| Index count (`mandi_observations` + `observation_conflicts`) | `11` | `12` (`obs_conflicts_mandi_active_idx` present) | **Pass** |
| `rowCountsDigest` | `ef4eada40a670155` | `ef4eada40a670155` | **Pass (exact match)** |
| `privilegesDigest` | `7efd7b285ed94e21` | `7efd7b285ed94e21` | **Pass (exact match)** |
| `farmerProfileGrants` | `farmer_profile: fasalytics_app INSERT,SELECT,UPDATE`; `farmer_profile_commodity: fasalytics_app DELETE,INSERT,SELECT` | Identical | **Pass** |
| `mandi_observations` (`is_historical_snapshot = true`) | `735,773` (`735,461`) | `735,773` (`735,461`) | **Pass (unchanged)** |
| `state_observations` / `national_monthly_prices` / `wpi_observations` | `1,953,793` / `2,800` / `6,273` | `1,953,793` / `2,800` / `6,273` | **Pass (unchanged)** |
| `observation_conflicts` / `markets` | `4` / `1,610` | `4` / `1,610` | **Pass (unchanged)** |
| `farmer_profile` / `farmer_profile_commodity` | `2` / `4` | `2` / `4` | **Pass (unchanged)** |
| `activeNonIdleSessions` | `0` | `0` | **Pass** |

---

## 4. Verification, Role Permissions & `db:verify` Note

- **Read-only privilege audit on development (`pg_tables` + `has_table_privilege`):**
  - `mandi_observations`: owner `fasalytics_migrator`; `fasalytics_app` `SELECT=t, INSERT=f, UPDATE=f, DELETE=f`
  - `observation_conflicts`: owner `fasalytics_migrator`; `fasalytics_app` `SELECT=t, INSERT=f, UPDATE=f, DELETE=f` (cannot `DROP INDEX` because it does not own the table/index)
  - `markets`: owner `fasalytics_migrator`; `fasalytics_app` `SELECT=t, INSERT=f, UPDATE=f, DELETE=f`
- **`db:verify` note:** By safety design (`database/src/verifyTargets.js`), `db:verify` executes forbidden-write probes and therefore refuses non-disposable targets like development. In Stage 4B, `db:verify` (`VERIFY_REQUIRE_INGEST=1`) passed **`82 / 82`** checks against an exact restored copy of this same development backup (`ef4eada40a670155` / `7efd7b285ed94e21`) after applying this exact Migration `0010`.

---

## 5. API & Container Health Checks

Probed live local services directly (`--noproxy "*"`):
- `GET http://127.0.0.1:4000/health` → **HTTP `200`** (`status: "ok"`)
- `GET http://127.0.0.1:4000/ready` → **HTTP `200`** (`status: "ready"`, `postgres: "healthy"`, `intelligence_service: "healthy"`, `blocking: []`)
- `GET http://127.0.0.1:4000/api/v1/me` (unauthenticated) → **HTTP `401`**
- Docker status: `fasalytics-db`, `fasalytics-intelligence`, `fasalytics-api`, `fasalytics-web` all `healthy` and untouched (zero restarts/rebuilds).

---

## 6. Exact Changes & Unchanged State Confirmation

- **Database change:** Applied `0010_obs_conflicts_mandi_active_idx` (`+1` partial index + `+1` `drizzle.__drizzle_migrations` journal row) on `localhost:5433/fasalytics`.
- **Report file created:** [`docs/geography/STAGE_4C_MIGRATION_0010_DEVELOPMENT_APPLICATION_REPORT.md`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/docs/geography/STAGE_4C_MIGRATION_0010_DEVELOPMENT_APPLICATION_REPORT.md).
- **Untouched:** Production databases, active aliases (`database/reference/aliases/`), historical observations, farmer profile records, Docker containers/volumes, backups, and Git history (`no commits/pushes/merges`).

**STOPPING for owner review** before any alias promotion, OGD backfill, container rebuild, or Git handover.
