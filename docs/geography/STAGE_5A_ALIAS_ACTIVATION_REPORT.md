# FASALYTICS Milestone 14.1 — Stage 5A: Controlled Activation of Independently Verified Market Aliases

**Status:** Pre-activation backup, disposable PostgreSQL 17 rehearsal (`82/82` `db:verify`, `19/19` district + `1,166/1,166` market verified, `0` exclusion violations, exact forecast parity), and controlled activation into [`database/reference/aliases/`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases) completed cleanly. **No OGD ingestion or historical backfill was executed.** Development database, production, historical observations, migrations (`0000`–`0010`), and running containers remain untouched.

---

## 1. Pre-Activation Backup & Rollback Safeguards (Outside Git)

- **Backup directory:** `C:\Users\DELL\Desktop\AgriSupply-IQ-backups\stage-5a-20261224T061055Z\`
- **PostgreSQL custom-format dump:**
  - File: `fasalytics-dev_20261224T061055Z_pre-stage5a.dump`
  - Size: `374,953,863` bytes (`403` TOC entries)
  - SHA-256: `0aa1680582e52391f3f68db4f0b3150a4e0953e530ab06aae3475a23f26012f9` (checksum file saved alongside dump as `.sha256`)
- **Development DB identity & baseline verified before and after activation (`db:inspect` + `pg_control_system()`):**
  - Target: `localhost:5433/fasalytics` (`system_identifier: 7697971194938445858`)
  - `serverVersion: 17.11`, `migrationsApplied: 11` (`0000`–`0010`, `latestMigrationCreatedAt: 1798052586621`), `tableCount: 30`
  - `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`, `activeNonIdleSessions: 0`
- **Previous active alias files backed up (`aliases-before/`):**
  - `state-aliases.csv` (`SHA-256: cc3cea205a9c8dc90bcd7ff41404ea017102ddf403275e070b7de190b901c26d`)
  - `district-aliases.csv` (`SHA-256: d207dd316abf7014ff6018e08bf734503ca4095af1f9a1a77a498b400895927c`)
  - *(No active `market-aliases.csv` existed prior to Stage 5A.)*

### Rollback Procedure

To revert Stage 5A alias activation cleanly without touching the database:
1. Restore `state-aliases.csv` and `district-aliases.csv` from `C:\Users\DELL\Desktop\AgriSupply-IQ-backups\stage-5a-20261224T061055Z\aliases-before\` into `database/reference/aliases/`.
2. Remove `database/reference/aliases/market-aliases.csv`.
3. Revert the updated test assertion in [`registry.test.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/src/ingest/registry.test.js#L178-L191) and verify SHA-256 values match `aliases-before/`.

---

## 2. Exact Active Alias Files Promoted (`database/reference/aliases/`)

| File | Before Stage 5A | After Stage 5A | SHA-256 (Verified Byte-Identical to Rehearsed Copy) |
| --- | --- | --- | --- |
| [`state-aliases.csv`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases/state-aliases.csv) | `10` rows (`8` core + `Keralam` owner-to-confirm + `Gao` unresolved) | **Unchanged** (preserved byte-for-byte) | `cc3cea205a9c8dc90bcd7ff41404ea017102ddf403275e070b7de190b901c26d` |
| [`district-aliases.csv`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases/district-aliases.csv) | `0` data rows (header only) | **`19` `resolved`** safe districts + **`18` `unresolved`** explicit holds/exclusions (`37` total) | `ccb279a71df3c415ac80a55076172099b6f6623449c8a45b226abd15263e07bf` |
| [`market-aliases.csv`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases/market-aliases.csv) | Did not exist | **`1,166` `resolved`** independent Tier 1A (`1,029` unqualified + `137` exact qualified-yard `APMC`) + **`276` held/excluded** (`1,442` total) | `dcad0defd7851f86d57b65f420ee111fe702e266f19abe614ebcbe032b169d40` |

> **Target format note:** Market aliases use the exact Stage 4D/4E PostgreSQL-verified UUIDs from the canonical `markets` table (ensuring zero ambiguity around trailing spaces or `src-district:*` markets). If the canonical `markets` table is ever re-seeded from scratch with new UUIDs, convert `market-aliases.csv` targets to portable triples in a dedicated migration rehearsal.
>
> **Active `state-aliases.csv` preservation note:** `Keralam -> 32 KERALA` was already present in `database/reference/aliases/state-aliases.csv` with an "owner to confirm" note and was preserved unchanged per the Stage 5A instruction to preserve existing active mappings; all **`51` `Keralam`-dependent `Market` aliases remain strictly `unresolved`** with empty `target_code` in `market-aliases.csv`, so they are NOT activated and yielded exact forecast parity (`Potato 476/241`, `Onion 418/271`, `Wheat 185/185`).

---

## 3. Disposable PostgreSQL 17 Promotion Rehearsal (`fasalytics-stage5a-374166`, Destroyed)

- **Isolation:** Restored fresh pre-Stage-5A dump into `fasalytics-stage5a-374166` (`id: f304c5d8c15b`, `127.0.0.1:59170`, `postgres:17-alpine`, `system_identifier: 7722751565328044072` ≠ dev `7697971194938445858`, `zeroOverlap: true`).
- **Restored baseline check:** `migrationsApplied: 11`, `tableCount: 30`, `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21` — exact match to dev.
- **`db:verify` (`VERIFY_REQUIRE_INGEST=1`):** **`82/82` checks passed** (`exitCode: 0`).
- **Note on earlier rehearsal attempts:** Two earlier attempts exited safely at `db:verify` before writing any data (first lacked `DATABASE_MIGRATION_URL` override so `verify.js` refused port `5433`; second lacked `FASALYTICS_DISPOSABLE_TOKEN` so `verify.js` refused non-token URLs). Both disposable containers tore down cleanly (`teardownConfirmed: true`).

### 3A. Before / After Resolver Verification

| Check | Before Stage 5A | After Stage 5A (Rehearsed Exact Files) | Result |
| --- | ---: | ---: | --- |
| `deterministicLoadCheck` (`loadDecisions` twice) | — | `true` | **Pass** |
| District aliases (`resolved` / `unresolved`) | `0` / `0` | **`19` / `18`** | **`19/19` verified (`0` failed)** |
| Market aliases (`resolved` / non-resolved) | `0` / `0` | **`1,166` / `276`** | **`1,166/1,166` verified (`0` failed, `1,166` distinct UUIDs)** |
| Exclusion guards & holds (`295` rows across 10 categories) | — | **`0` violations** | **Pass** |

### 3B. Market, Observation, Duplicate & Idempotency Counts (Disposable Backfill)

Using `syncOgdDateRange` (`SECONDARY_OGD_RESOURCE_ID`: `35985678-0d79-46b4-9ed6-6f13308a1d24`, `2025-06-12..2026-12-22`, `Potato` / `Onion` / `Wheat`, `reuseCachedSnapshots: true`, `allowNewMarkets: false`):

| Metric | Pre-Backfill Baseline | Post-Rehearsal (Disposable Only) | Integrity Check |
| --- | ---: | ---: | --- |
| `markets` (canonical) | `1,610` | **`1,610`** (`0` created) | **Pass (`0` duplicates)** |
| `mandi_observations` (`is_historical_snapshot = true`) | `735,461` | **`735,461`** | **Pass (unchanged)** |
| `mandi_observations` (total) | `735,773` | **`1,429,123`** (`recent_ogd_mandi: 693,662`) | **Pass (matches Stage 4E)** |
| `observation_conflicts` | `4` | **`28,108`** | **Pass (matches Stage 4E)** |
| `ingestion_rejections` | — | **`442,366`** | **Pass (matches Stage 4E)** |
| Idempotency rerun (`2026-12-20..2026-12-22`) | `1,429,123` | **`1,429,123`** (`delta: 0`) | **Pass (`100%` idempotent)** |

### 3C. Exclusion Verification (All `10` Categories, `0` Violations)

| Excluded / Held Category | Rows | Violations | Sample Verified `ingestion_rejections` Evidence |
| --- | ---: | ---: | --- |
| `market_tier1b_keralam_51` | `51` | **`0`** | `Kayamkulam Market` (`unmapped_entity: 757`), `Koduvayoor Market` (`unmapped_entity: 720`) |
| `market_tier1a_mh_dep_12` | `12` | **`0`** | `Sangamner APMC` (`Ahilyanagar`, `unmapped_entity: 112`) |
| `market_tier1b_fv_25` | `25` | **`0`** | `Sanwer(F&V) APMC` (`unmapped_entity: 493`), `Kukshi(F&V) APMC` (`unmapped_entity: 475`) |
| `market_excl_dual_yard_93` | `93` | **`0`** | `Indore APMC` (`ambiguous_entity: 2,526`), `Mandsaur APMC` (`2,030 + 1 invalid`), `Ujjain APMC` (`1,887`), `Shajapur APMC` (`1,746`), `Ratlam APMC` (`1,591`), `Rahuri APMC` (`278 + 254`) |
| `market_excl_fv_grain_or_subyard` | `41` | **`0`** | `Karera(F&V) APMC` (`ambiguous_entity: 509`) |
| `market_excl_cross_district_collision` | `54` | **`0`** | `Barwala(Hisar)` (`unmapped_entity: 247`) |
| `district_mh_rename_3` | `3` | **`0`** | `Ahilyanagar`, `Chattrapati Sambhajinagar`, `Chhatrapati Sambhajinagar` (`unresolved`, empty target) |
| `district_src_deferred_14` | `14` | **`0`** | Legacy `src-district:*` labels (`unresolved`, empty target) |
| `district_kanpur_split_1` | `1` | **`0`** | `Kanpur(Grain) APMC` (`unmapped_entity: 1,880`) |
| `state_gao_unresolved` | `1` | **`0`** | `Gao` (`unresolved`, empty target) |
| **Total** | **`295`** | **`0`** | **100% excluded** |

### 3D. Forecast Eligibility Verification (`365d / 60% / 31d` Unchanged)

| Commodity | Expected (Stage 4E) | Rehearsed (Stage 5A Exact Active Files) | Match? |
| --- | ---: | ---: | --- |
| **Potato** (`total` / `recent2026`) | `476` / `241` | **`476` / `241`** | **Exact match** |
| **Onion** (`total` / `recent2026`) | `418` / `271` | **`418` / `271`** | **Exact match** |
| **Wheat** (`total` / `recent2026`) | `185` / `185` | **`185` / `185`** | **Exact match** |

---

## 4. Test Update & Post-Activation Verification

- Updated the obsolete assertion in [`database/src/ingest/registry.test.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/src/ingest/registry.test.js#L178-L191) (previously asserted `district-aliases.csv` had zero rows) to verify the exact activated Stage 5A counts (`19` resolved districts, `18` unresolved districts, `1,166` resolved markets, `276` non-resolved markets, and `entityId === null` on every non-resolved entry).
- Verified `registry.test.js` passes cleanly and `database/reference/aliases/*.csv` checksums match the rehearsed backup byte-for-byte.
- Verified `fasalytics-stage5a-374166` is removed (`teardownConfirmed: true`, absent from `docker ps -a`).

---

## 5. Unchanged State Confirmation

- **Development DB (`localhost:5433/fasalytics`, read-only `db:inspect`):** `migrationsApplied: 11`, `tableCount: 30`, `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`, `activeNonIdleSessions: 0` — **no writes, no backfill performed**.
- **Production:** Never accessed.
- **Historical observations & canonical markets:** Untouched (`735,461` historical observations, `1,610` canonical markets in dev).
- **Migrations (`0000`–`0010`), backups, snapshots, running dev containers, and Git:** Untouched (no commits, pushes, merges, or container rebuilds).

**STOPPING after Stage 5A activation and verification.** Ready for separate owner authorization before Stage 5B (controlled development backfill).
