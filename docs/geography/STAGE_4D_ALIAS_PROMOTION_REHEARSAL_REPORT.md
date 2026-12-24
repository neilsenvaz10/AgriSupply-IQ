# FASALYTICS Milestone 14.1 — Stage 4D: Conservative Alias Promotion Planning & Disposable Rehearsal

**Status:** Planning, independent PostgreSQL recheck, separate proposed CSV generation, and disposable PostgreSQL 17 rehearsal completed cleanly (`active aliases untouched`, `development & production DB untouched`, `Migration 0010 preserved at 11 migrations`, `no Git commits/pushes`).

---

## 1. Current Baseline Verified

- **Development DB (`localhost:5433/fasalytics`, read-only `db:inspect`):**
  - `serverVersion: 17.11`, `migrationsApplied: 11` (`0000`–`0010`, `latestMigrationCreatedAt: 1798052586621`), `tableCount: 30`.
  - `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`, `activeNonIdleSessions: 0`.
- **Active aliases untouched ([`database/reference/aliases/`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases)):** `state-aliases.csv` (`10` rows) and `district-aliases.csv` (`0` data rows); no active `market-aliases.csv`.

---

## 2. Separate Proposed Promotion Files Created (Active Aliases Untouched)

Generated in [`database/reference/aliases-stage4d-proposed/`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage4d-proposed):
- [`state-aliases.csv`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage4d-proposed/state-aliases.csv) (`8` core `resolved`, `2` `unresolved` — holding `Keralam` pending owner confirm and `Gao` quarantined)
- [`district-aliases.csv`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage4d-proposed/district-aliases.csv) (`19` `resolved`, `18` `unresolved`)
- [`market-aliases.csv`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage4d-proposed/market-aliases.csv) (`1,029` `resolved`, `413` held/quarantined)
- [`stage4d-reconciliation-register.csv`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage4d-proposed/stage4d-reconciliation-register.csv) (all **`1,489`** candidate rows with columns `kind`, `source_code`, `source_label`, `normalized_label`, `state_context`, `district_context`, `target_id`, `category`, `db_recheck_status`, `sibling_count`, `dependency_check`, `exclusion_check`, `promotion_recommendation`, `note`)

---

## 3. Complete `1,489`-Row Candidate Reconciliation & Independent DB Recheck

Every `resolved` candidate in the conservative scope was independently rechecked directly against restored PostgreSQL `states`, `districts`, and `markets` tables:

| Kind | Category | Count | Stage 4D Disposition | Independent Recheck & Dependency Evidence |
| --- | --- | ---: | --- | --- |
| `state` | Core 8 resolved states | **8** | `already_active_core` | Byte-identical to active `state-aliases.csv`. |
| `state` | `Keralam -> 32 KERALA` | **1** | `pending_owner_confirmation` | Required by all **`51`** Tier 1B `Market` aliases (`context = 'Keralam\|...'`). Held as `unresolved` inside proposed set until owner explicitly confirms. |
| `state` | `Gao` | **1** | `keep_quarantined` | Remains `unresolved`. |
| `district` | Safe spelling / synonym / Punjab renames | **19** | `promote_conservative` (`resolved`) | **19/19 passed** independent recheck (`0` `src-district:*` legacy conflicts, valid LGD codes, matching parent state). |
| `district` | Maharashtra official district renames (`Ahilyanagar -> 466`, `Chattrapati/Chhatrapati Sambhajinagar -> 469`) | **3** | `hold_separate_owner_approval` | Excluded from promotion; blocks **`12`** dependent Tier 1A `APMC` market aliases. |
| `district` | Deferred `src-district:*` legacy labels | **14** | `keep_quarantined` | Existing `markets` rows use `district_id = NULL, disambiguator = 'src-district:*'`; requires future geography migration. |
| `district` | `Uttar Pradesh \| Kanpur` | **1** | `keep_quarantined` | Split-block ambiguity (`Kanpur Nagar` vs `Kanpur Dehat`). |
| `market` | Tier 1A independent — unqualified unique `APMC` | **1,029** | `promote_conservative` (`resolved`) | **1,029/1,029 passed** `stateOk=true`, `distOk=true`, `exactApmcStrip=true`, `siblingCount=1` (zero sibling markets sharing base core name). |
| `market` | Tier 1A independent — **qualified-yard exact `APMC`** | **137** | `hold_recheck_failed` *(flag explained below)* | **0 identity failures** (`stateOk=false: 0`, `distOk=false: 0`, `exactApmcStrip=false: 0`, `missing_uuid: 0`). All `137` matched exact yard-qualified names (e.g., `Panruti(Uzhavar Sandhai ) APMC -> Panruti(Uzhavar Sandhai )`, `Pune(Khadiki) APMC -> Pune(Khadiki)`, `Indore(F&V) APMC -> Indore(F&V)`, `Ahmedabad(Chimanbhai Patal Market Vasana) APMC -> Ahmedabad(Chimanbhai Patal Market Vasana)`). Flagged only because stripping parentheticals finds the base sibling city market — they do **not** merge into siblings, and can be safely approved as a separate option if owner agrees. |
| `market` | Tier 1A dependent on Maharashtra renames | **12** | `hold_pending_mh_rename` | Under `Maharashtra\|Ahilyanagar` or `Maharashtra\|Chhatrapati Sambhajinagar` (e.g., `Sangamner APMC`). |
| `market` | Tier 1B trailing `Market` (`Keralam\|...`) | **51** | `hold_pending_keralam_confirmation` | Held pending explicit `Keralam -> 32 KERALA` owner confirmation (e.g., `Kayamkulam Market`, `Koduvayoor Market`). |
| `market` | Tier 1B `(F&V) APMC` exact matches | **25** | `hold_separate_fv_review` | Held pending separate yard-naming approval (e.g., `Sanwer(F&V) APMC`, `Kukshi(F&V) APMC`). |
| `market` | Explicit exclusion guards (`93` dual-yard `ambiguous` + `41` `(F&V)`/grain/sub-yard + `54` cross-district/collision) | **188** | `keep_quarantined` | Kept strictly blocked (`ambiguous` / `unresolved`, empty `target_code`). |
| **Total** | **Reconciled Register** | **1,489** | `1,056 resolved` (`8` state + `19` dist + `1,029` mkt) / `433 held or quarantined` | **`matches1489: true`** |

---

## 4. Disposable PostgreSQL 17 Rehearsal (`fasalytics-stage4d-6ba3c8`, Destroyed)

- **Isolation:** Restored verified Stage 4B dump (`SHA-256: 9b668a5d992bc29e8b78af09f04c100af2de1b5539ebdbf7bbcfb44a3344bcfb`) into container `882018a65cbd` on `127.0.0.1:62774` (`system_identifier: 7722581012160888872` ≠ dev `7697971194938445858`, `zeroOverlap: true`), applied Migration `0010` (`migrationsApplied: 11`, `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`), ran `syncOgdDateRange` (`reuseCachedSnapshots: true`, `allowNewMarkets: false`, `Potato`/`Onion`/`Wheat` `2025-06-12..2026-12-22`), and destroyed via `docker rm -f -v`.

### 4A. Before / After Counts & Integrity Checks (Authoritative PostgreSQL Queries)

| Metric | Before Rehearsal | After Stage 4D Conservative Rehearsal | Stage 2D Full Candidate Baseline | Integrity |
| --- | ---: | ---: | ---: | --- |
| `markets` | `1,610` | **`1,610`** (`0` created) | `1,610` | **Pass (`zeroNewMarkets: true`)** |
| Duplicate markets | `0` | **`0`** | `0` | **Pass** |
| `mandi_observations` (total) | `735,773` | **`1,397,108`** (**`+661,335`**) | `1,448,764` (`+712,991`) | **Pass** |
| `mandi_observations` (`is_historical_snapshot = true`) | `735,461` | **`735,461`** | `735,461` | **Pass (`unchanged: true`)** |
| `observation_conflicts` | `4` | **`24,440`** (**`+24,436`**) | `32,191` (`+32,187`) | **Pass** |
| Idempotency rerun (`2026-12-20..2026-12-22`) | `1,397,108` | **`1,397,108`** (`loadedOnRerun: 0`) | `loaded: 0` | **Pass (`100% idempotent`)** |

*(Script telemetry note: the scratch script's `dryRunByCrop` loop and `out.tasks[].summary` property reader returned `0` because `existingMarket()` and `syncOgdDateRange()` use different return-key names in the scratch wrapper; the actual PostgreSQL writes, rejections, and idempotency checks executed via `syncOgdDateRange` above are authoritative.)*

### 4B. Verified Exclusions & Held-Back Rows in `ingestion_rejections`

| Market | State / District | Rejection Reason | Rows Rejected | Category |
| --- | --- | --- | ---: | --- |
| `Indore APMC` | MP / Indore | `ambiguous_entity` | `2,526` | Dual-yard guard |
| `Mandsaur APMC` | MP / Mandsaur | `ambiguous_entity` (+`invalid_value`) | `2,030` (`+1`) | Dual-yard guard |
| `Ujjain APMC` | MP / Ujjain | `ambiguous_entity` | `1,887` | Dual-yard guard |
| `Kanpur(Grain) APMC` | UP / Kanpur | `unmapped_entity` | `1,880` | Kanpur split-block |
| `Shajapur APMC` | MP / Shajapur | `ambiguous_entity` | `1,746` | Dual-yard guard |
| `Ratlam APMC` | MP / Ratlam | `ambiguous_entity` | `1,591` | Dual-yard guard |
| `Kayamkulam Market` | Keralam / Alappuzha | `unmapped_entity` | `757` | Held (pending `Keralam` confirm) |
| `Koduvayoor Market` | Keralam / Palakad | `unmapped_entity` | `720` | Held (pending `Keralam` confirm) |
| `Karera(F&V) APMC` | MP / Shivpuri | `ambiguous_entity` | `509` | `(F&V)` grain-only guard |
| `Sanwer(F&V) APMC` | MP / Indore | `unmapped_entity` | `493` | Held (pending `(F&V)` review) |
| `Kukshi(F&V) APMC` | MP / Dhar | `unmapped_entity` | `475` | Held (pending `(F&V)` review) |
| `Rahuri APMC` | MH / Ahmednagar & Ahilyanagar | `ambiguous_entity` | `278` + `254` | Dual-yard guard |
| `Barwala(Hisar)` | HR / Hissar | `unmapped_entity` | `247` | Cross-district guard |
| `Sangamner APMC` | MH / Ahilyanagar | `unmapped_entity` | `112` | Held (pending MH rename) |

### 4C. Forecast Eligibility Comparison (`365d / 60% / 31d` Unchanged)

| Commodity | Pre-Backfill Dev (`0010`) | Stage 4D Ultra-Conservative (`1,029` Tier 1A + `19` Dist) | Stage 2D / 2E Full Candidate (`1,254` Mkt + `22` Dist) |
| --- | ---: | ---: | ---: |
| **Potato** (`totalEligible` / `recent2026`) | `367` / `0` | **`472` / `203`** | `477` / `269` |
| **Onion** (`totalEligible` / `recent2026`) | — | **`373` / `217`** | `437` / — |
| **Wheat** (`totalEligible` / `recent2026`) | — | **`184` / `184`** | `186` / — |

*(Delta from Stage 2D full candidate: `-66` recent Potato markets are primarily accounted for by the held-back `137` exact qualified-yard `APMC` rows such as `Ahmedabad(Chimanbhai Patal Market Vasana)` / `Indore(F&V)` / `Jabalpur(F&V)`, the `51` `Keralam` `Market` hubs, `25` `(F&V)`, and `12` MH-dependent rows.)*

---

## 5. Risks & Unresolved Owner Decisions

1. **Choose Promotion Scope Before Active Alias Copy:**
   - **Ultra-Conservative (`1,029` Tier 1A + `19` district):** `+661,335` obs, **`203`** recent 2026 Potato forecast markets, **`184`** Wheat, **`373`** Onion.
   - **Independent Tier 1A (`+137` exact qualified-yard `APMC` strips = `1,166` Tier 1A + `19` district):** Zero identity/state/district/exact-strip failures verified; recovers major F&V yards like `Indore(F&V)`, `Jabalpur(F&V)`, `Ahmedabad(Chimanbhai Patal Market Vasana)` without merging with siblings.
   - **Optional Separate Approvals:** `Keralam -> 32 KERALA` (unlocks **`51`** Kerala markets), **`3`** Maharashtra official district renames (unlocks **`12`** Tier 1A rows), and **`25`** `(F&V) APMC` single-yard markets.
2. **Pre-Backfill Dev State Preserved:** Keep `Tomato` and `Rice` outside initial backfill; keep all `188` exclusion guards, `14` deferred `src-district:*` labels, `Kanpur`, and `Gao` quarantined.
3. **Note on `active state-aliases.csv`:** Currently `Keralam -> 32` is already active inside `database/reference/aliases/state-aliases.csv` with an "owner to confirm" note; explicit confirmation or rollback should accompany alias promotion.

---

## 6. Unchanged State Confirmation

- **Development DB (`localhost:5433/fasalytics`, `db:inspect`):** `migrationsApplied: 11` (`latest: 1798052586621`), `tableCount: 30`, `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`, `activeNonIdleSessions: 0` — **untouched**.
- **Production:** Never accessed.
- **Active aliases (`database/reference/aliases/`):** Untouched (`state-aliases.csv`, `district-aliases.csv`, no `market-aliases.csv`).
- **Disposable container `fasalytics-stage4d-6ba3c8`:** Destroyed (`docker rm -f -v`), verified absent in `docker ps -a`.
- **Git & Docker dev stack:** No commits, pushes, merges, container rebuilds, or volume deletions performed.

**STOPPING for owner review.** Do not activate aliases until explicit scope approval is given.
