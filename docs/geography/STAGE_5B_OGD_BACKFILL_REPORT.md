# FASALYTICS Milestone 14.1 — Stage 5B: Controlled Historical OGD Backfill Report

**Status:** All four phases passed cleanly (`fresh backup verified`, `disposable PostgreSQL 17 rehearsal passed`, `controlled development backfill succeeded`, `idempotency rerun delta=0`, `live API & forecast smoke passed`). **No production access, no Tomato/Rice ingestion, no new canonical markets, no historical overwrites, no alias or migration changes, and no Git commits/pushes.**

---

## 1. Phase 1 — Preflight & Fresh Pre-Backfill Backup (Outside Git)

- **Active alias SHA-256 verified against Stage 5A:**
  - `state-aliases.csv`: `cc3cea205a9c8dc90bcd7ff41404ea017102ddf403275e070b7de190b901c26d` (**exact match**)
  - `district-aliases.csv`: `ccb279a71df3c415ac80a55076172099b6f6623449c8a45b226abd15263e07bf` (**exact match**)
  - `market-aliases.csv`: `dcad0defd7851f86d57b65f420ee111fe702e266f19abe614ebcbe032b169d40` (**exact match**)
- **Development DB identity & baseline (`localhost:5433/fasalytics`):**
  - `system_identifier`: `7697971194938445858`, `serverVersion: 17.11`
  - `migrationsApplied: 11` (`0000`–`0010`, `latestMigrationCreatedAt: 1798052586621`), `tableCount: 30`
  - Pre-backfill `rowCountsDigest`: `ef4eada40a670155`, `privilegesDigest`: `7efd7b285ed94e21`, `activeNonIdleSessions: 0`
- **Fresh pre-Stage-5B custom-format backup:**
  - Directory: `C:\Users\DELL\Desktop\AgriSupply-IQ-backups\stage-5b-20261224T063230Z\`
  - Dump file: `fasalytics-dev_20261224T063230Z_pre-stage5b.dump` (`374,953,863` bytes, `403` TOC entries)
  - SHA-256: `0ba5bf5436f00048f8f6ff7770f82f5670419334924ca1561405c245d7f688ee` (saved alongside as `.sha256`)

---

## 2. Phase 2 — Disposable PostgreSQL 17 Rehearsal (`fasalytics-stage5b-246df7`, Destroyed)

- **Isolation:** Restored fresh Stage 5B dump into `fasalytics-stage5b-246df7` (`id: e3165a7241da`, `127.0.0.1:58231`, `system_identifier: 7722754861597216808` ≠ dev `7697971194938445858`, `zeroOverlap: true`).
- **Baseline & `db:verify` (`VERIFY_REQUIRE_INGEST=1`):** `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`, **`82/82 checks passed`**.
- **Full rehearsal (`syncOgdDateRange`, `SECONDARY_OGD_RESOURCE_ID`: `35985678-0d79-46b4-9ed6-6f13308a1d24`, `2025-06-12..2026-12-22`, `Potato`/`Onion`/`Wheat`, `allowNewMarkets: false`, `reuseCachedSnapshots: true`):**
  - Chunk 1 (`2025-06-12..2025-12-31`, `609` tasks, `120 s`): `read=386,084`, `loaded=272,086`, `duplicate=0`, `conflicting=7,797`, `rejected=106,201`, `fetchedFromApi=0`.
  - Chunk 2 (`2026-01-01..2026-12-22`, `1,068` tasks, `227 s`): `read=773,674`, `loaded=421,264`, `duplicate=302`, `conflicting=20,307`, `rejected=331,801`, `fetchedFromApi=0`.
  - Post-rehearsal counts matched **Stage 4E and Stage 5A to the exact row**: `markets: 1,610` (`0` duplicates), `historical_mandi: 735,461`, `mandi_observations: 1,429,123` (`recent_ogd_mandi: 693,662`), `observation_conflicts: 28,108`, `ingestion_rejections: 442,366`, idempotency rerun `delta: 0`.
  - Forecast eligibility (`365d / 60% / 31d`): **Potato `476 / 241`**, **Onion `418 / 271`**, **Wheat `185 / 185`** (exact match to Stage 4E & Stage 5A).
  - Disposable container torn down cleanly (`teardownConfirmed: true`, verified absent in `docker ps -a`).

---

## 3. Phase 3 — Controlled Development Backfill (`localhost:5433/fasalytics`)

Executed strictly after Phase 1 & Phase 2 gates passed (`system_identifier: 7697971194938445858`, `activeNonIdleSessions: 0`, `fasalytics_ingest` role, `allowNewMarkets: false`, `reuseCachedSnapshots: true`, `concurrency: 1`):

| Chunk | Tasks | Duration | `read` | `loaded` | `duplicate` | `conflicting` | `rejected` | `fetchedFromApi` | Status |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| `2025-06-12..2025-12-31` | `609` | `138 s` | `386,084` | `272,086` | `0` | `7,797` | `106,201` | `0` | **`ok`** |
| `2026-01-01..2026-12-22` | `1,068` | `227 s` | `773,674` | `421,264` | `302` | `20,307` | `331,801` | `0` | **`ok`** |
| **Total (Stage 5B)** | **`1,677`** | **`365 s`** | **`1,159,758`** | **`693,350`** | **`302`** | **`28,104`** | **`438,002`** | **`0`** | **Exact parity with rehearsal** |

- **New `ingestion_runs` created:** `1,677` (`15 → 1,692` cumulative across all historical + OGD runs).
- **Cumulative `ingestion_runs` status summary** (includes the pre-existing `15` historical/OGD runs plus the `1,677` Stage 5B runs and the `9`-task `2026-12-20..2026-12-22` idempotency rerun):
  - `succeeded`: `9` runs (`rows_read: 13,851`, `rows_loaded: 7,384`, `rows_exact_duplicate: 6,467`, `rows_conflicting: 0`, `rows_rejected: 0`)
  - `succeeded_with_rejections`: `1,683` runs (`rows_read: 6,587,716`, `rows_loaded: 3,385,404`, `rows_exact_duplicate: 2,731,834`, `rows_conflicting: 28,112`, `rows_rejected: 442,366`)

---

## 4. Phase 4 — Post-Backfill Validation

### 4A. Before / After Development Database Counts & Digests

| Metric | Pre-Backfill Dev | Post-Backfill Dev | Stage 5B Disposable Rehearsal | Status |
| --- | ---: | ---: | ---: | --- |
| `markets` (canonical) | `1,610` | **`1,610`** (`0` created, `0` duplicates) | `1,610` | **Pass** |
| `mandi_observations` (total) | `735,773` | **`1,429,123`** (`+693,350`) | `1,429,123` | **Pass** |
| `mandi_observations` (`is_historical_snapshot = true`) | `735,461` | **`735,461`** (`+0`) | `735,461` | **Pass (unchanged)** |
| `mandi_observations` (`is_historical_snapshot = false`) | `312` | **`693,662`** (`+693,350`) | `693,662` | **Pass** |
| `state_observations` | `1,953,793` | **`1,953,793`** | `1,953,793` | **Pass (unchanged)** |
| `national_monthly_prices` | `2,800` | **`2,800`** | `2,800` | **Pass (unchanged)** |
| `wpi_observations` | `6,273` | **`6,273`** | `6,273` | **Pass (unchanged)** |
| `observation_conflicts` | `4` | **`28,108`** (`+28,104`) | `28,108` | **Pass** |
| `ingestion_rejections` | `4,364` | **`442,366`** (`+438,002`) | `442,366` | **Pass** |
| `farmer_profile` / `farmer_profile_commodity` | `2` / `4` | **`2` / `4`** | `2` / `4` | **Pass (unchanged)** |
| Idempotency rerun (`2026-12-20..2026-12-22`) | — | **`deltaObs: 0`, `deltaConflicts: 0`** | `delta: 0` | **Pass (`100%` idempotent)** |
| `migrationsApplied` / `tableCount` | `11` / `30` | **`11` / `30`** | `11` / `30` | **Pass** |
| `rowCountsDigest` | `ef4eada40a670155` | **`516bea8f9df18c66`** | — | **Recorded** |
| `privilegesDigest` | `7efd7b285ed94e21` | **`7efd7b285ed94e21`** | `7efd7b285ed94e21` | **Pass (unchanged)** |

### 4B. Per-Commodity Breakdown (Zero Tomato / Rice Additions)

| Commodity | Historical Rows (`unchanged`) | Pre-Backfill Recent OGD | Post-Backfill Recent OGD | Recent Date Window |
| --- | ---: | ---: | ---: | --- |
| **Potato** | `326,924` | `94` | **`216,099`** | `2025-06-12..2026-12-22` |
| **Onion** | `297,894` | `100` | **`228,869`** | `2025-06-12..2026-12-22` |
| **Wheat** | `76,289` | `118` | **`248,694`** | `2025-06-12..2026-12-22` |
| **Tomato** | `26,573` | `0` | **`0`** (`unchanged`) | `—` |
| **Rice** | `7,781` | `0` | **`0`** (`unchanged`) | `—` |

### 4C. Rejection Breakdown & Verified Exclusions (`442,366` Total Cumulative)

| `reason_code` | Cumulative Rows |
| --- | ---: |
| `unmapped_entity` | `386,582` |
| `ambiguous_entity` | `51,354` |
| `price_ordering_violation` | `2,534` |
| `invalid_value` | `1,416` |
| `structural_error` | `480` |
| **Total** | **`442,366`** |

Sample quarantined exclusions confirmed in dev `ingestion_rejections`: `Indore APMC` (`ambiguous_entity: 2,514`), `Mandsaur APMC` (`2,017 + 1 invalid`), `Ujjain APMC` (`1,874`), `Kanpur(Grain) APMC` (`unmapped_entity: 1,867`), `Shajapur APMC` (`1,735`), `Ratlam APMC` (`1,587`), `Kayamkulam Market` (`748`), `Koduvayoor Market` (`711`), `Karera(F&V) APMC` (`505`), `Sanwer(F&V) APMC` (`487`), `Kukshi(F&V) APMC` (`473`), `Rahuri APMC` (`278 + 254`), `Barwala(Hisar)` (`247`), `Sangamner APMC` (`112`).

### 4D. Forecast Eligibility (`365d / 60% / 31d` Unchanged)

| Commodity | Total Eligible Markets | Recent (`>= 2026-06-01`) | Latest Observed Date | Sample Recent Eligible Mandis |
| --- | ---: | ---: | --- | --- |
| **Potato** | **`476`** | **`241`** | `2026-12-22` | `Durg` (`987d`), `Rajnandgaon` (`906d`), `Chandigarh(Grain/Fruit)` (`754d`) |
| **Onion** | **`418`** | **`271`** | `2026-12-22` | `Durg` (`505d`), `Rajnandgaon` (`451d`), `Tiphra` (`458d`) |
| **Wheat** | **`185`** | **`185`** | `2026-12-22` | `Bagasara` (`397d`), `Dehgam` (`429d`), `Dehgam(Rekhiyal)` (`432d`) |

### 4E. Live API & Web Smoke Checks

| Endpoint | HTTP | Key Verified Output |
| --- | ---: | --- |
| `GET http://localhost:4000/health` | **`200`** | Healthy |
| `GET http://localhost:4000/ready` | **`200`** | Ready |
| `GET http://localhost:4000/api/v1/me` | **`401`** | Unauthenticated rejected as expected |
| `GET http://localhost:5173/` | **`200`** | Web app serving |
| `GET /api/v1/commodities` | **`200`** | `Potato: 543,023` (`2023-06-06..2026-12-22`), `Onion: 526,763` (`2023-06-06..2026-12-22`), `Wheat: 324,983` (`2023-06-06..2026-12-22`), `Tomato: 26,573` (`..2023-11-06`), `Rice: 7,781` (`..2025-06-06`) |
| `GET /api/v1/forecasts/eligible-markets` (Potato) | **`200`** | `21` states (`TAMIL NADU: 58`, `HARYANA: 36`, `UTTAR PRADESH: 34`, `WEST BENGAL: 31`, `KERALA: 23`, `PUNJAB: 22`, `MAHARASHTRA: 19`, `HIMACHAL PRADESH: 16`, `RAJASTHAN: 14`, `GUJARAT: 13`, ...); `Durg`: `987d`, `cov=0.7616`, `gap=6d`, `cutoff=2026-12-22` |
| `GET /api/v1/mandi-prices/summary` (Potato `Durg`) | **`200`** | `freshness.tier: "fresh_api_updates"`, `api_last_date: "2026-12-22"`, `api_age_days: 2`, `is_live: false`, `2026-12-22` modal `1800` |
| `GET /api/v1/mandi-prices/latest` (Potato, CG) | **`200`** | `data_status: "historical_snapshot"`, `Bilaspur APMC` → `Bilaspur` resolved |
| `GET /api/v1/mandi-prices` (Potato `Durg`) | **`200`** | `2026-12-22` modal `1800`, `source_labels: { Chattisgarh / Durg / Durg APMC }` |
| `GET /api/v1/forecasts/mandi` (Potato `Durg`, `1,3,7`) | **`200`** | `status: "available"`, `data_status: "historical_snapshot"`, `"Historical snapshot cutoff at 2026-12-22: actuals and model projections are kept strictly separate and are not live prices."` |

> **Important runtime note (next recommended step):** The running `fasalytics-api`, `fasalytics-intelligence`, and `fasalytics-web` containers are still the **Milestone 13.7 images** (we did not rebuild containers during Stages 3B–5B). Therefore, `/api/v1/mandi-prices/summary` still displays the pre-Stage-3B `aggregation_note` (`unweighted arithmetic mean`) instead of the Stage 3B–3D unified exact-median `PERCENTILE_CONT(0.5)` / `ROUND_HALF_UP` code already sitting in the working tree. Rebuilding `api`, `intelligence`, and `web` (when separately authorized) will deploy the Stage 3B–3D code onto the newly backfilled database.

---

## 5. Rollback Guidance

If a full database rollback to pre-Stage-5B state is ever required:
1. Restore `C:\Users\DELL\Desktop\AgriSupply-IQ-backups\stage-5b-20261224T063230Z\fasalytics-dev_20261224T063230Z_pre-stage5b.dump` (verify `SHA-256: 0ba5bf5436f00048f8f6ff7770f82f5670419334924ca1561405c245d7f688ee` first) into a clean database / verified target.
2. Confirm `db:inspect` returns `migrationsApplied: 11`, `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`, `historical_mandi: 735,461`, `mandi_observations: 735,773`.
3. Stage 5A alias rollback remains independently available under `C:\Users\DELL\Desktop\AgriSupply-IQ-backups\stage-5a-20261224T061055Z\aliases-before\`.

---

## 6. Unchanged State & Safety Confirmation

- **Production:** Never accessed.
- **Tomato & Rice:** Zero recent OGD rows added (`0` / `0`).
- **Canonical markets & historical archive:** `1,610` markets (`0` created, `0` duplicates), `735,461` historical observations unchanged.
- **Active aliases, migrations (`0000`–`0010`), backups, raw OGD snapshots, running dev containers, and Git:** Untouched (no commits, pushes, merges, or container rebuilds).

**STOPPING after Stage 5B validation.** Ready for separate authorization to rebuild `api`/`intelligence`/`web` (activating Stage 3B–3D unified median & rounding on the live stack) and/or configure Stage 5C rolling 3-day daily sync.
