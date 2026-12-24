# FASALYTICS Milestone 14.1 — Stage 4B: Migration 0010 Authoring & Fresh Development Backup

**Status:** Completed and verified against a fresh restored disposable PostgreSQL 17 container (`Migration 0010 NOT applied to development`, `no production access`, `no alias promotion`, `no OGD backfill`, `no Git commits/pushes`).

---

## 1. Authored Migration `0010` SQL & Drizzle Metadata

**Created / updated files for Migration `0010`:**
- [`database/migrations/0010_obs_conflicts_mandi_active_idx.sql`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/migrations/0010_obs_conflicts_mandi_active_idx.sql)
- [`database/migrations/meta/0010_snapshot.json`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/migrations/meta/0010_snapshot.json)
- [`database/migrations/meta/_journal.json`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/migrations/meta/_journal.json) (`idx: 10`, `when: 1798052586621`, `tag: "0010_obs_conflicts_mandi_active_idx"`)
- [`database/src/schema/observations.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/src/schema/observations.js) (added `obs_conflicts_mandi_active_idx` definition to `observationConflicts`)

**Exact SQL in `0010_obs_conflicts_mandi_active_idx.sql`:**
```sql
CREATE INDEX IF NOT EXISTS "obs_conflicts_mandi_active_idx"
  ON "public"."observation_conflicts" ("mandi_observation_id")
  WHERE ("fact_type" = 'mandi_price' AND "status" <> 'dismissed');
```

**Static verification:** `npm --prefix database run db:check` (`Everything's fine`), `tsc -p jsconfig.json` (`0` errors), `eslint .` (`0` errors/warnings). No table/column/data/permission/alias changes.

---

## 2. Development Database Baseline (`localhost:5433/fasalytics`, Read-Only)

Verified both preflight and post-task via `npm --prefix database run db:inspect`:
- `serverVersion: 17.11`
- `system_identifier: 7697971194938445858`
- `migrationsApplied: 10` (`0000`–`0009`, latest `1798008999519`)
- `tableCount: 30`
- `farmerProfileTables`: `farmer_profile`, `farmer_profile_commodity`
- `farmerProfileGrants`: `farmer_profile: fasalytics_app INSERT,SELECT,UPDATE`, `farmer_profile_commodity: fasalytics_app DELETE,INSERT,SELECT`
- `rowCountsDigest: ef4eada40a670155`
- `privilegesDigest: 7efd7b285ed94e21`
- `activeNonIdleSessions: 0`

---

## 3. Fresh Development Backup & Checksum

Created outside the Git repository without overwriting any previous backups (`migration-0009-20261223` untouched):
- **Directory:** `C:\Users\DELL\Desktop\AgriSupply-IQ-backups\migration-0010-20261223T190452Z`
- **Backup file:** `fasalytics-dev_20261223T190452Z_pre-0010.dump` (`374,953,386` bytes, PostgreSQL custom format `-Fc`)
- **Checksum file:** `fasalytics-dev_20261223T190452Z_pre-0010.dump.sha256.txt`
- **Metadata file:** `backup-metadata.json`
- **SHA-256:** `9b668a5d992bc29e8b78af09f04c100af2de1b5539ebdbf7bbcfb44a3344bcfb` (`shaVerifiedMatchesFile: true`)
- **Archive readability:** `pg_restore --list` succeeded (`402` TOC entries)

---

## 4. Disposable Restore Verification (`fasalytics-stage4b-0010-b83c2f`)

- **Isolation:** Container `5bbd3e64f4ee` on `127.0.0.1:60209`, `system_identifier: 7722578147525402664` ≠ dev `7697971194938445858`, `zeroVolumeOverlap: true`.
- **Restore result:** `pg_restore` exited **`0`**; restored state matched live dev identically:
  - `migrationsApplied: 10` (`latestMigrationCreatedAt: 1798008999519`)
  - `tableCount: 30`
  - `rowCountsDigest: ef4eada40a670155` (`matchesDevRowCountsDigest: true`)
  - `privilegesDigest: 7efd7b285ed94e21` (`matchesDevPrivilegesDigest: true`)
  - `farmerProfileGrants` matched identically
  - Exact restored row counts: `mandi_observations: 735,773` (`historical_mandi: 735,461`), `state_observations: 1,953,793`, `national_monthly_prices: 2,800`, `wpi_observations: 6,273`, `observation_conflicts: 4`, `markets: 1,610`, `farmer_profile: 2`, `farmer_profile_commodity: 4`.

---

## 5. Disposable Migration `0010`, Idempotency, Permission & Rollback Tests

Executed against the restored disposable copy only (reading actual repository `database/migrations/`):

| Check | Result | Details |
| --- | --- | --- |
| Apply Migration `0010` (`runMigrations`) | **Pass** | `appliedCount: 1`, `migrationsAppliedAfter: 11`, `latestMigrationCreatedAt: 1798052586621`, `tableCount: 30` |
| Created index definition | **Pass** | `CREATE INDEX obs_conflicts_mandi_active_idx ON public.observation_conflicts USING btree (mandi_observation_id) WHERE ((fact_type = 'mandi_price'::text) AND (status <> 'dismissed'::text))` (`8,192 B`), index count `11 → 12`, digest `461e7e7d525e274d → b5fb315e2b65ce05` |
| Row counts & privileges unchanged | **Pass** | `rowCountsDigestUnchanged: true`, `privilegesDigestUnchanged: true`, `historicalCountsUnchanged: true` |
| Idempotency (runner + direct SQL) | **Pass** | Second `runMigrations` reported `0` applied; direct SQL re-execution succeeded (`IF NOT EXISTS`); index count/digest unchanged (`12`, `b5fb315e2b65ce05`) |
| `db:verify` (`VERIFY_REQUIRE_INGEST=1`) | **Pass** | **`82 / 82`** checks passed |
| `fasalytics_app` role checks | **Pass** | `SELECT observation_conflicts` allowed; `DROP INDEX` & `INSERT` denied (`SQLSTATE 42501`) |
| Rollback (`DROP INDEX` + journal delete) | **Pass** | Restored exact `migrationsApplied: 10`, `indexCount: 11`, `indexDigest: 461e7e7d525e274d`, unchanged `rowCountsDigest` & `privilegesDigest` |
| Teardown | **Pass** | Both the initial failed run's container (`fasalytics-stage4b-0010-9852cf`, stopped early by `pg_restore --list` stream `EPIPE`) and the verification container (`fasalytics-stage4b-0010-b83c2f`) were removed (`docker rm -f -v`), verified absent in `docker ps -a`. |

---

## 6. Git Status & Changed-File List (Stage 4B Additions)

All pre-existing Stage 2A–4A working-tree changes were preserved untouched. Stage 4B added/modified only:
- **Modified:** `database/migrations/meta/_journal.json`, `database/src/schema/observations.js`
- **Created:** `database/migrations/0010_obs_conflicts_mandi_active_idx.sql`, `database/migrations/meta/0010_snapshot.json`, `docs/geography/STAGE_4B_MIGRATION_0010_BACKUP_REPORT.md`

---

## 7. Explicit Confirmation

- **Migration `0010` was NOT applied to development (`localhost:5433/fasalytics`).** Post-task `db:inspect` confirmed `migrationsApplied: 10` (`latestMigrationCreatedAt: 1798008999519`).
- **Production was NOT accessed.**
- **Active aliases (`database/reference/aliases/`), historical observations, Docker development containers/volumes, and Git history (no commits/pushes/merges) remain completely untouched.**

**STOPPING for owner approval** before applying Migration `0010` to development PostgreSQL.
