# FASALYTICS Milestone 14.1 — Stage 4A: Migration 0010 Planning, Alias Promotion Review & Disposable Rehearsal

**Status:** Planning & disposable PostgreSQL 17 rehearsal completed cleanly (`no development or production DB writes`, `no migration file created`, `no alias promotion`, `no OGD backfill`, `no container rebuilds`, `no Git commits/pushes`).

---

## 1. Evidence Reviewed & Current Baseline

Reviewed directly against source files and prior validation reports:
- [STAGE_2D_CONTROLLED_MAPPING_REHEARSAL.md](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/docs/geography/STAGE_2D_CONTROLLED_MAPPING_REHEARSAL.md)
- [STAGE_2E_CONFLICT_AND_FORECAST_PRICE_POLICY.md](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/docs/geography/STAGE_2E_CONFLICT_AND_FORECAST_PRICE_POLICY.md)
- [STAGE_3A_IMPLEMENTATION_PLAN.md](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/docs/geography/STAGE_3A_IMPLEMENTATION_PLAN.md)
- [STAGE_3C_DISPOSABLE_VALIDATION_REPORT.md](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/docs/geography/STAGE_3C_DISPOSABLE_VALIDATION_REPORT.md)
- [STAGE_3D_TEST_AND_ROUNDING_REPORT.md](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/docs/geography/STAGE_3D_TEST_AND_ROUNDING_REPORT.md)
- Active vs candidate alias CSVs ([database/reference/aliases](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases) vs [database/reference/aliases-stage2d-candidate](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage2d-candidate)), [observations.js](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/src/schema/observations.js), [`_journal.json`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/migrations/meta/_journal.json), [verify.js](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/src/verify.js), and [inspect.js](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/src/inspect.js).

**Current Development DB Baseline (`db:inspect`, read-only):**
- `serverVersion: 17.11`, `migrationsApplied: 10` (`0000`–`0009`, latest `1798008999519`), `tableCount: 30`.
- `farmerProfileTables`: `farmer_profile`, `farmer_profile_commodity` (`fasalytics_app`: `INSERT,SELECT,UPDATE` and `DELETE,INSERT,SELECT`).
- `rowCountsDigest: ef4eada40a670155` *(post-0009 baseline was `72fe1eea27d7af62` before manual Milestone 13.5 OTP profile test rows)*, `privilegesDigest: 7efd7b285ed94e21`, `activeNonIdleSessions: 0`.

---

## 2. Conservative Alias Promotion Decision Register (`1,489` Stage 2D CSV Rows)

Verified directly by parsing every row of [`aliases-stage2d-candidate`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage2d-candidate) (**10** state + **37** district + **1,442** market = **1,489** total rows; *corrects minor prose typo in Stage 2D report which stated `1,179`/`187` instead of verified CSV counts `1,178`/`188`*):

| Group / File | Count | Decision in Candidate CSV | Conservative Stage 4A Disposition | Evidence & Cross-Table Dependency Warnings |
| --- | ---: | --- | --- | --- |
| `state-aliases.csv` — Core 8 resolved states | **8** | `resolved` | **Already active** (unchanged) | Byte-identical to [`database/reference/aliases/state-aliases.csv`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases/state-aliases.csv). |
| `state-aliases.csv` — `Keralam -> 32 KERALA` | **1** | `resolved` *(flagged owner confirm)* | **Separate owner approval** | Already present in active `state-aliases.csv` with "owner to confirm" note; **required** by ALL `51` Tier 1B `Market` aliases (`context = 'Keralam\|...'`). |
| `state-aliases.csv` — `Gao` | **1** | `unresolved` | **Keep quarantined** | Insufficient primary evidence; remains `unresolved`. |
| `district-aliases.csv` — Safe spelling/synonym/Punjab renames | **19** | `resolved` | **Potentially eligible** | `0` `src-district:*` legacy collisions (`Raebarelli`, `Bhatinda`, `Hissar`, `Farukhabad`, `Pillibhit`, `Mohali`, `Lakhimpur`, `Khiri (Lakhimpur)`, `East Champaran/ Motihari`, `Banaskanth`, `Panchmahals`, `Jhajar`, `Gautam Budh Nagar`, `Chitrakut`, `Jalaun (Orai)`, `Ferozpur`, `Ropar`, `Umariya`, `Badwani`). |
| `district-aliases.csv` — Maharashtra official renames (`Ahilyanagar -> 466`, `Chattrapati/Chhatrapati Sambhajinagar -> 469`) | **3** | `resolved` | **Separate owner approval** | Official renames (`0` `src-district:*` conflicts). **Dependency warning:** `12` of the `1,178` Tier 1A `APMC` market aliases live under `Maharashtra\|Ahilyanagar` or `Maharashtra\|Chhatrapati Sambhajinagar`; holding back the MH district renames requires holding back or separately verifying those `12` Tier 1A rows too. |
| `district-aliases.csv` — Deferred `src-district:*` legacy labels | **14** | `unresolved` | **Keep quarantined** | Existing `markets` rows store `district_id = NULL, disambiguator = 'src-district:<label>'`; resolving before a dedicated geography migration would break `resolver.existingMarket()`. |
| `district-aliases.csv` — `Uttar Pradesh \| Kanpur` | **1** | `unresolved` | **Keep quarantined** | Split-block ambiguity (`Kanpur Nagar` vs `Kanpur Dehat`). |
| `market-aliases.csv` — Tier 1A exact trailing `APMC` suffix | **1,178** | `resolved` | **Potentially eligible** *(note 12 MH dependency)* | Unique canonical market UUID within matching `(state, district/src-district)`, `0` sibling dual-yard collision (`1,166` independent of MH district renames + `12` under `Ahilyanagar`/`Chhatrapati Sambhajinagar`). |
| `market-aliases.csv` — Tier 1B trailing `Market` suffix (`Keralam`) | **51** | `resolved` | **Potentially eligible** *(depends on `Keralam` confirm)* | Exact suffix strip across `Keralam` markets (`0` sibling collisions); **all 51** depend on owner confirming `Keralam -> 32 KERALA`. |
| `market-aliases.csv` — Tier 1B `(F&V) APMC` exact matches | **25** | `resolved` | **Separate owner approval** | Historical archive confirms F&V trading (`potato`/`onion`/`tomato`) on canonical market IDs with `0` sibling yards, held separately pending explicit yard-naming sign-off. |
| `market-aliases.csv` — Explicit exclusion guards (`93` `ambiguous` dual-yard + `31` `ambiguous` `(F&V)` grain-only + `64` `unresolved` cross-district/collision, incl. `10` with `F&V` in label) | **188** | `ambiguous` / `unresolved` | **Keep quarantined** | Protects `Indore`, `Mandsaur`, `Ujjain`, `Shajapur`, `Ratlam`, `Barwala(Hisar)`, `Karera(F&V) APMC`, etc. against false merging. |
| **Total** | **1,489** | `1,285 resolved` / `204 quarantined` | — | **Conservative backfill crop scope:** **`Potato`, `Onion`, `Wheat` only** (`Tomato` and `Rice` remain explicitly outside initial backfill proposal). |

---

## 3. Proposed Migration `0010` Design (Minimal, Zero View Surface)

**Proposed file (NOT created yet):** `database/migrations/0010_obs_conflicts_mandi_active_idx.sql`

```sql
-- Minimal partial index for single-market active mandi_price conflict lookups
-- (Stage 3B unified representative-price CTEs in apps/api).
-- Note: Drizzle migrations run inside a transaction by default, so standard
-- CREATE INDEX IF NOT EXISTS is used here (safe at current row count; see
-- rollback/locking notes below for larger production tables).
CREATE INDEX IF NOT EXISTS "obs_conflicts_mandi_active_idx"
  ON "public"."observation_conflicts" ("mandi_observation_id")
  WHERE ("fact_type" = 'mandi_price' AND "status" <> 'dismissed');
```

### Design Evaluation
1. **Why NO SQL view (`mandi_quote_candidates`) in Migration `0010`:** Stage 3B already executes the unified `UNION ALL` CTEs cleanly in [`apps/api/src/market/repository.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/market/repository.js) and [`apps/api/src/forecast/repository.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/forecast/repository.js) with zero privilege drift. Skipping an unnecessary view keeps Migration `0010` strictly additive, zero-DDL-risk to `fasalytics_app` grants, and trivially reversible.
2. **Existing Index & Duplicate-Index Check:** On `observation_conflicts`, existing indexes are:
   - `observation_conflicts_pkey` (`id`)
   - `obs_conflicts_run_idx` (`ingestion_run_id`)
   - `obs_conflicts_open_idx` (`status WHERE status = 'open'`)
   - `obs_conflicts_candidate_uq` (`fact_type, mandi_observation_id, state_observation_id, national_price_observation_id, wpi_observation_id, incoming_fingerprint`)
   There is **no** existing single-column or partial index leading with `mandi_observation_id`. Zero duplicate-index risk.
3. **Permissions & Read-Only Role Requirements:** Adding an index requires **zero** `GRANT`/`REVOKE` changes. `fasalytics_app` remains strictly `SELECT`-only on canonical tables (`INSERT,SELECT,UPDATE` on `farmer_profile`, `DELETE,INSERT,SELECT` on `farmer_profile_commodity`, `INSERT/UPDATE/DELETE` on `system_metadata`).
4. **Expected Query-Plan Impact (Stage 3C Full-Volume + Stage 4A Baseline Evidence):**
   - At full backfilled volume (`1.45M` `mandi_observations`, `32,187` active `mandi_price` conflicts), Stage 3C measured clean single-market improvements (`summary` single market `5.81 → 4.82 ms`, `forecast` observations `18.00 → 16.52 ms`, ~19%–21% fewer shared buffer hits).
   - Wide multi-market scans (`state`, `national`, `latest` p100, `listForecastCandidateMarkets` Potato `~1.80–1.89s`) keep `Seq Scan` on `observation_conflicts` because `99.987%` (`32,187 / 32,191`) of conflict rows satisfy the predicate; wide-scan speedups require future caching or a covering index on `mandi_observations`, not this index alone.
5. **Idempotency & Rollback Limitations:**
   - `CREATE INDEX IF NOT EXISTS` is idempotent on repeated execution (`0` errors, `12 == 12` indexes).
   - `CREATE INDEX` (non-`CONCURRENTLY`) acquires a `SHARE` lock on `observation_conflicts` during build (`46 ms` on current dev-sized copy; safe during low-traffic maintenance window, whereas large future tables should use out-of-band `CREATE INDEX CONCURRENTLY`).
   - **Rollback:** Safe schema reversal is `DROP INDEX IF EXISTS public.obs_conflicts_mandi_active_idx;` plus removing the journal entry from `drizzle.__drizzle_migrations` only if reverting migration history in lockstep. (Note: `CREATE INDEX CONCURRENTLY` cannot run inside Drizzle's transactional migrator.)

---

## 4. Disposable PostgreSQL 17 Rehearsal Results (`fasalytics-stage4a-0010-26cd11`)

- **Isolation:** Restored existing pre-0009 backup (`fasalytics-dev_20261223T114128Z_pre-0009.dump`, SHA-256 verified `694bd628e7e9e158577a131211ca80f4ee5af4a3486a33247cfc4bced507239a`) into isolated container `8ceea4010244` on `127.0.0.1:59793` (`system_identifier: 7722575640326438952` ≠ dev `7697971194938445858`, `zeroOverlap: true`), applied `0009`, ran baseline checks, applied proposed `0010` SQL (`46 ms`), verified idempotency and `DROP INDEX` rollback, and destroyed (`docker rm -f -v`).

| Check | Before `0010` | After `0010` (Applied + Re-applied) | After `DROP INDEX` Rollback | Result |
| --- | --- | --- | --- | --- |
| Index count (`mandi_observations` + `observation_conflicts`) | `11` | `12` (`obs_conflicts_mandi_active_idx`: `8,192 B`) | `11` | **Pass** |
| Index fingerprint digest | `461e7e7d525e274d` | `b5fb315e2b65ce05` | `461e7e7d525e274d` | **Pass (exact rollback)** |
| `db:verify` (`VERIFY_REQUIRE_INGEST=1`) | `82 / 82` | `82 / 82` | — | **Pass** |
| `rowCountsDigest` | `72fe1eea27d7af62` | `72fe1eea27d7af62` | — | **Pass (unchanged)** |
| `privilegesDigest` | `7efd7b285ed94e21` | `7efd7b285ed94e21` | — | **Pass (unchanged)** |
| Historical counts (`mandi` / `hist` / `state` / `national` / `wpi` / `conflicts` / `markets`) | `735,773` / `735,461` / `1,953,793` / `2,800` / `6,273` / `4` / `1,610` | Identical | — | **Pass (unchanged)** |
| `fasalytics_app` permissions (`SELECT` / `DROP INDEX` / `INSERT`) | — | `SELECT` ok; `DROP INDEX` & `INSERT` denied (`42501`) | — | **Pass** |
| Representative price SQL/JS `600.655` parity | — | SQL `600.66` == JS `600.66` | — | **Pass** |
| Potato forecast eligibility (`365d / 60% / 31d`, pre-backfill dump) | `367` total (`0` in 2026) | `367` total (`0` in 2026) | — | **Pass (unchanged)** |
| `EXPLAIN ANALYZE` single-market Potato obs | `1.11 ms` | `0.99 ms` | — | **Improved (`-11%`)** |
| `EXPLAIN ANALYZE` candidate markets Potato | `98.54 ms` | `90.31 ms` | — | **Improved (`-8.4%`)** |

*(At full 1.45M-row / 32k-conflict backfilled volume, refer to Stage 3C Section 5: `summary` single market `5.81 → 4.82 ms`, `forecast` obs `18.00 → 16.52 ms`, `listForecastCandidateMarkets` Potato `1,891.85 → 1,800.42 ms`.)*

---

## 5. Backup, Pre/Post-Check & Rollback Plan (For Future Approved Dev Run)

1. **Backup Command (outside Git, never overwrite existing backups):**
   ```powershell
   $ts = (Get-Date).ToUniversalTime().ToString('yyyyMMddTHHmmssZ')
   $dir = "C:\Users\DELL\Desktop\AgriSupply-IQ-backups\migration-0010-$ts"
   New-Item -ItemType Directory -Force -Path $dir | Out-Null
   docker exec fasalytics-db pg_dump -U fasalytics_admin -d fasalytics -Fc -f "/tmp/fasalytics-dev_${ts}_pre-0010.dump"
   docker cp "fasalytics-db:/tmp/fasalytics-dev_${ts}_pre-0010.dump" "$dir\fasalytics-dev_${ts}_pre-0010.dump"
   docker exec fasalytics-db rm "/tmp/fasalytics-dev_${ts}_pre-0010.dump"
   ```
2. **Checksum Verification:** `Get-FileHash -Algorithm SHA256 "$dir\fasalytics-dev_${ts}_pre-0010.dump" | Set-Content "$dir\fasalytics-dev_${ts}_pre-0010.dump.sha256.txt"` — verify checksum matches before and after copying.
3. **Disposable Restore Verification:** Restore dump into a fresh throwaway `postgres:17-alpine` container, confirm `db:inspect` digests match live dev (`rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`, `migrationsApplied: 10`), apply `0010`, verify `11` migrations, `12` indexes, `db:verify` (`VERIFY_REQUIRE_INGEST=1`).
4. **Pre-Migration Checks on Dev:** Verify `system_identifier = 7697971194938445858`, `activeNonIdleSessions = 0`, `migrationsApplied = 10`, backup SHA-256 verified.
5. **Post-Migration Checks on Dev:** Run `npm --prefix database run db:inspect` (expect `migrationsApplied: 11`, `tableCount: 30`, unchanged `rowCountsDigest`, unchanged `privilegesDigest`, `farmerProfileGrants` intact) + read-only `pg_indexes` confirmation of `obs_conflicts_mandi_active_idx` + API `/health`, `/ready`, `/api/v1/me` `401`.
6. **Recovery if Migration Fails:** Because Drizzle wraps `0010` in a transaction, a failed `CREATE INDEX` rolls back atomically with zero partial index or journal row. If recovery is required after commit, run `DROP INDEX IF EXISTS public.obs_conflicts_mandi_active_idx;` (or full dump restore into a clean volume if broader corruption ever occurred).
7. **Operations That Cannot Be Safely Rolled Back Automatically:**
   - Future **OGD backfill data writes** (`mandi_observations`, `observation_conflicts`, `ingestion_runs`, `ingestion_rejections`) are append-only provenance records; reverting them requires deleting by `ingestion_run_id` or restoring the pre-backfill `pg_dump`.
   - Any future **destructive alias / `markets.district_id` geography migration** (not part of `0010`) cannot be undone without a backup restore.

---

## 6. Exact Files Proposed for Future Modification (Not Changed Yet)

| Future Stage | Files | Purpose |
| --- | --- | --- |
| **Migration `0010` authoring** | `database/migrations/0010_obs_conflicts_mandi_active_idx.sql`, `database/migrations/meta/_journal.json`, `database/migrations/meta/0010_snapshot.json`, `database/src/schema/observations.js` | Add `obs_conflicts_mandi_active_idx` cleanly in SQL + Drizzle schema/snapshot. |
| **Conservative alias promotion (after approval)** | `database/reference/aliases/district-aliases.csv`, `database/reference/aliases/market-aliases.csv` *(keep `state-aliases.csv` pending `Keralam` sign-off)* | Copy only owner-approved subset (excluding all `204` guards + `14` deferred `src-district:*` + `Kanpur`). |
| **Optional CI test flake hardening** | `apps/api/src/integration/forecast.disposable.integration.test.js`, `apps/api/src/integration/representativePrice.disposable.integration.test.js` | Use `--no-file-parallelism` or `DO UPDATE RETURNING id` for `'Potato'` seed fixture. |

---

## 7. Unresolved Decisions Requiring Owner Approval

1. **Migration `0010` authoring & dev application:** Approve creating `0010_obs_conflicts_mandi_active_idx.sql` (index-only, zero view), taking a fresh pre-0010 backup, and applying it to development PostgreSQL.
2. **State & district approvals:**
   - Confirm **`Keralam -> 32 KERALA`** (required by all `51` Tier 1B `Market` aliases).
   - Approve or defer the **`3` Maharashtra official district renames** (`Ahilyanagar -> 466`, `Chattrapati/Chhatrapati Sambhajinagar -> 469`) — note the **`12` Tier 1A `APMC`** aliases depending on those labels.
3. **Tier 1B `(F&V) APMC` (`25` rows):** Approve promoting or keep excluded from active `market-aliases.csv`.
4. **Initial backfill scope:** Confirm **`Potato`, `Onion`, `Wheat` only** (`Tomato` and `Rice` excluded as requested) after Migration `0010` and approved aliases are in place.
5. **Git handover:** Confirm when to stage and commit completed Stages 2A–3D code/tests/docs separately from Migration `0010`.

---

## 8. Explicit Unchanged State Confirmation

- **Development PostgreSQL (`localhost:5433/fasalytics` via `db:inspect`):** `serverVersion: 17.11`, `migrationsApplied: 10`, `tableCount: 30`, `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`, `activeNonIdleSessions: 0` — **untouched**.
- **Production:** Never accessed or modified.
- **Active aliases & migrations:** `database/reference/aliases/` (`state-aliases.csv`, `district-aliases.csv`, no `market-aliases.csv`) and `database/migrations/` (`0000`–`0009`) **untouched**.
- **Docker & Git:** Disposable container `fasalytics-stage4a-0010-26cd11` removed (`docker rm -f -v`); dev containers untouched; zero commits, pushes, tags, or merges performed.

**STOPPING for owner review.** No migration created or applied to development.
