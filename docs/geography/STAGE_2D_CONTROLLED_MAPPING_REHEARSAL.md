# FASALYTICS Milestone 14.1 — Stage 2D: Controlled Market Identity Recovery Rehearsal

**Status:** Disposable PostgreSQL rehearsal completed cleanly (`no development DB writes`, `no production writes`, `database/reference/aliases/*.csv` untouched).  
**Reviewed Candidate Decision Set Location:** [aliases-stage2d-candidate](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage2d-candidate) (**1,489** total validated rows loaded via `loadDecisions()`).

---

## 1. Exact Approved Candidate Alias List (`aliases-stage2d-candidate`)

### 1A. State Aliases ([state-aliases.csv](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage2d-candidate/state-aliases.csv))
Preserved verbatim from [state-aliases.csv](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases/state-aliases.csv) (**10** state rules, including `Keralam -> 32 KERALA`, `Chattisgarh -> 22 CHHATTISGARH`, `NCT of Delhi -> 7 DELHI`, `Uttrakhand -> 5 UTTARAKHAND`, `Andaman and Nicobar -> 35 ANDAMAN AND NICOBAR ISLANDS`, with `Gao` explicitly kept `unresolved`).

### 1B. District Aliases ([district-aliases.csv](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage2d-candidate/district-aliases.csv), **37** rows)

#### Conflict-Free Spelling / Synonym / Official Rename Approvals (**22** `resolved` rows)
| Source State | Source District Label | Target Canonical District (LGD) | Rule Category | Existing `src-district:*` Conflict |
| --- | --- | --- | --- | ---: |
| `Uttar Pradesh` | `Raebarelli` | `RAE BARELI` (`175`) | Spelling | `0` |
| `Punjab` | `Bhatinda` | `BATHINDA` (`28`) | Spelling | `0` |
| `Haryana` | `Hissar` | `HISAR` (`63`) | Spelling | `0` |
| `Uttar Pradesh` | `Farukhabad` | `FARRUKHABAD` (`141`) | Spelling | `0` |
| `Uttar Pradesh` | `Pillibhit` | `PILIBHIT` (`173`) | Spelling | `0` |
| `Punjab` | `Mohali` | `S.A.S Nagar` (`608`) | Official rename | `0` |
| `Uttar Pradesh` | `Lakhimpur` | `KHERI` (`159`) | HQ synonym | `0` |
| `Uttar Pradesh` | `Khiri (Lakhimpur)` | `KHERI` (`159`) | Parenthetical synonym | `0` |
| `Bihar` | `East Champaran/ Motihari` | `PURBI CHAMPARAN` (`213`) | English/HQ synonym | `0` |
| `Gujarat` | `Banaskanth` | `BANAS KANTHA` (`441`) | Spelling | `0` |
| `Gujarat` | `Panchmahals` | `PANCH MAHALS` (`454`) | Spacing | `0` |
| `Haryana` | `Jhajar` | `JHAJJAR` (`64`) | Spelling | `0` |
| `Uttar Pradesh` | `Gautam Budh Nagar` | `GAUTAM BUDDHA NAGAR` (`144`) | Spelling | `0` |
| `Uttar Pradesh` | `Chitrakut` | `CHITRAKOOT` (`136`) | Spelling | `0` |
| `Uttar Pradesh` | `Jalaun (Orai)` | `JALAUN` (`151`) | HQ suffix | `0` |
| `Punjab` | `Ferozpur` | `FEROZEPUR` (`31`) | Spelling | `0` |
| `Punjab` | `Ropar` | `RUPNAGAR` (`42`) | Official rename | `0` |
| `Madhya Pradesh` | `Umariya` | `UMARIA` (`436`) | Spelling | `0` |
| `Madhya Pradesh` | `Badwani` | `BARWANI` (`393`) | Spelling | `0` |
| `Maharashtra` | `Ahilyanagar` | `AHMEDNAGAR` (`466`) | **Official district rename (separate approval)** — reconnects `22` canonical DB markets | `0` |
| `Maharashtra` | `Chattrapati Sambhajinagar` | `AURANGABAD` (`469`) | **Official district rename (separate approval)** — OGD typo variant, `2` canonical markets | `0` |
| `Maharashtra` | `Chhatrapati Sambhajinagar` | `AURANGABAD` (`469`) | **Official district rename (separate approval)** — standard spelling, `2` canonical markets | `0` |

#### Deferred District Aliases (`unresolved`, **14** rows) & Ambiguous Block (**1** row)
During pre-rehearsal DB inspection, **14** requested/candidate district variants were verified to have **existing historical `markets` rows stored with `district_id = NULL` and `disambiguator = 'src-district:<label>'`**:
- `Uttar Pradesh | Bulandshahar` (`134`, 9 markets), `Uttar Pradesh | Badaun` (`133`, 8 markets), `Kerala | Palakad` & `Keralam | Palakad` (`563`, 2 markets), `Haryana | Yamuna Nagar` (`76`, 6 markets), `Gujarat | Sabarkantha` (`458`, 5 markets), `Gujarat | Dahod` (`445`, 4 markets), `Tamil Nadu | Thiruvannamalai` (`593`, 1 market), `Tamil Nadu | Thiruchirappalli` (`591`, 3 markets), `Haryana | Gurgaon` (`62`, 4 markets), `Punjab | Muktsar` (`39`, 4 markets), `Punjab | Nawanshahr` (`40`, 5 markets), `Madhya Pradesh | Hoshangabad` (`409`, 9 markets), `Maharashtra | Sholapur` (`496`, 12 markets).
- **Why deferred from `resolved` status in Stage 2D:** In [resolver.js](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/src/ingest/resolver.js#L420-L424), `existingMarket()` requires `target.districtId === district.districtId` once `district()` resolves; resolving those district labels *before* backfilling `markets.district_id` via a dedicated geography migration would break those exact historical markets (including `Sohna`, `Koduvayoor`, `Buland Shahr`, `Barshi`, `Jagadhri`). Instead, marking them `unresolved` in `district-aliases.csv` keeps all existing series intact while Tier 1A/1B market aliases map OGD updates directly to their exact canonical market UUIDs.
- **`Uttar Pradesh | Kanpur`:** Explicitly marked `unresolved` (ambiguous split between `Kanpur Nagar` and `Kanpur Dehat`).

### 1C. Market Aliases ([market-aliases.csv](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage2d-candidate/market-aliases.csv), **1,442** rows)
- **Tier 1A (`1,179` `resolved` rows, `402,858` records):** Strict exact trailing `APMC` suffix removal only, matched cleanly to a **single** canonical market UUID inside the identical `(state, verified district / src-district)` with zero sibling dual-yard variants.
  - High-volume examples: `Ganjbasoda APMC -> Ganjbasoda` (`2,121`), `Lalitpur APMC -> Lalitpur` (`2,081`), `Mathura APMC -> Mathura` (`1,853`), `Auraiya APMC -> Auraiya` (`1,754`), `Bareilly APMC -> Bareilly` (`1,558`), `Ahmedabad(Chimanbhai Patal Market Vasana) APMC -> Ahmedabad(Chimanbhai Patal Market Vasana)` (`1,520`), `Pamohi(Garchuk) APMC -> Pamohi(Garchuk)` (`1,473`), `Barabanki APMC -> Barabanki` (`1,406`), `Lucknow APMC -> Lucknow` (`1,350`), `Neemuch APMC -> Neemuch` (`1,319`), `Sarangpur APMC -> Sarangpur` (`1,297`), `Khairagarh APMC -> Khairagarh` (`1,283`), `Sitapur APMC -> Sitapur` (`1,281`), `Basti APMC -> Basti` (`1,260`), `Hardoi APMC -> Hardoi` (`1,231`), `Fatehpur APMC -> Fatehpur` (`1,225`), `Gorakhpur APMC -> Gorakhpur` (`1,214`), `Bindki APMC -> Bindki` (`1,209`).
- **Tier 1B (`76` `resolved` rows, `21,868` records):** Strict trailing `Market` suffix (`Keralam` markets cleanly matching single canonical Kerala markets, e.g., `Kayamkulam Market -> Kayamkulam` `748`, `Koduvayoor Market -> Koduvayoor` `711`, `Anchal Market -> Anchal` `681`, `Parappanangadi Market -> Parappanangadi` `603`, `Pala Market -> Pala` `566`, `Kollengode Market -> Kollengode` `564`, `Chengannur Market -> Chengannur` `552`, `Aralamoodu Market -> Aralamoodu` `540`, `Thalayolaparambu Market -> Thalayolaparambu` `531`, `Thalasserry Market -> Thalasserry` `484`, `North Paravur Market -> North Paravur` `483`, `Taliparamba Market -> Taliparamba` `474`, `Kondotty Market -> Kondotty` `468`) plus exact `(F&V) APMC` single-yard markets where historical DB rows confirm F&V trading (`Sanwer(F&V) APMC -> Sanwer` `487`, historical `onion/potato/tomato/wheat`; `Kukshi(F&V) APMC -> Kukshi` `473`, historical `onion/potato/tomato/wheat`).
- **Explicit Exclusion Guards (`187` rows with `decision = ambiguous` or `unresolved`, empty `target_code`):** Prevents any accidental bypass of exclusions during ingestion.

---

## 2. Evidence & Validation per Mapping Category

Every resolved market row in [market-aliases.csv](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage2d-candidate/market-aliases.csv) was verified against live PostgreSQL metadata before generation:
1. **Unique-within-district guarantee:** Zero sibling markets exist with the same base name (after removing parenthetical qualifiers) inside the same `(state, district)`.
2. **Historical F&V equivalence proof for Tier 1B:** Before mapping any `(F&V) APMC` source label to a base canonical market name, PostgreSQL historical archive rows (`is_historical_snapshot = true`) were queried to verify `potato`, `onion`, or `tomato` presence on that canonical market ID. Markets whose historical archive held grain (`wheat`) only failed this check and were quarantined as `ambiguous`.
3. **Zero new market creation:** Verified via `allowNewMarkets: false` and before/after `markets` table row count (`1,610 == 1,610`).

---

## 3. Explicit Exclusions Preserved in Quarantine

| Exclusion Class | Distinct Tuples | Quarantined Rows | Concrete Examples & Reason |
| --- | ---: | ---: | --- |
| **Dual-Yard Sibling Cities (Explicit Policy + Auto-Guard)** | 93 | 48,140 | `Indore APMC` (`2,514`), `Mandsaur APMC` (`2,017`), `Ujjain APMC` (`1,874`), `Shajapur APMC` (`1,735`), `Ratlam APMC` (`1,587`), `Katni APMC` (`1,502`), `Satna APMC` (`1,138`), `Jhansi APMC` (`1,045`), `Petlawad APMC` (`948`) — separate main vs `(F&V)` / `(Grain)` yards co-exist in the same district (`decision = ambiguous`). |
| **Cross-District Collisions & Split Districts** | 64 | 6,735 | `Barwala(Hisar)` vs Panchkula `Barwala`; `Chickkaballapura APMC` (`Chikkaballapur` vs `KOLAR`), `Hospet APMC` (`Vijayanagara` vs `src-district:bellary`), `Kalyan APMC` (`Palghar` vs `THANE`), `Soyatkalan APMC` (`Agar Malwa` vs `SHAJAPUR`) (`decision = unresolved`). |
| **`(F&V)` -> Grain-Only Yard Guard & Sub-yard Ambiguity** | 30 | 3,214 | `Karera(F&V) APMC` (`505`), `Burhanpur(F&V) APMC` (`391`), `Gadarwada (F&V) APMC` (`234`), `Bareli(F&V) APMC` (`229`), `Betul(F&V) APMC` (`214`), `Obedullaganj(F&V)` (`109`), `Kareli(F&V)` (`102`) — historical market archive contained `wheat` only (`decision = ambiguous`). |
| **`Kanpur` District & Market Split** | Included in Cat 4 | 5,282 | `Uttar Pradesh \| Kanpur \| Kanpur(Grain) APMC` (`1,867`) etc. blocked by ambiguous `Kanpur Nagar` vs `Kanpur Dehat`. |
| **Genuine Unseen Markets & Unmapped Split/Renamed Districts** | 1,791 total | ~351,000 | `Sehore APMC` (`2,303`), `Rura APMC` (`1,599`), `Bengaluru APMC` (`1,510`), `Kasganj APMC` (`1,479`), `Ayodhya APMC` (`1,429`), `Prayagraj APMC` (`1,262`) — absent from CSV archive (`allowNewMarkets: false`). |

---

## 4. Before-and-After Acceptance & Quarantine Statistics

Measured across all **1,159,758** Secondary OGD records (`2025-06-12`..`2026-12-22`, `Potato`, `Onion`, `Wheat`):

| Stage | Accepted Rows | Acceptance % | Potato Accepted | Onion Accepted | Wheat Accepted | `unmapped_market` Quarantine | Invalid Price/Order |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Stage 1 — Baseline (Stage 2B)** | 320,351 | 27.62% | 102,931 | 117,089 | 100,331 | 839,333 | 74 |
| **Stage 2 — + Safe District Aliases (incl. Renames)** | 320,754 | 27.66% | 102,931 | 117,223 | 100,600 | 838,930 | 74 |
| **Stage 3 — + Tier 1A (Exact Trailing `APMC`)** | 723,612 | 62.39% | 222,830 | 238,515 | 262,267 | 436,072 | 74 |
| **Stage 4 — + Tier 1B (`Market` & Verified `(F&V)`)** | **745,480** | **64.28%** | **231,959** | **251,219** | **262,302** | **414,204** | **74** |

- **Disposable Transactional Write Totals (`writeBackfill`, `1,677 / 1,677` tasks completed):**
  - `read`: **1,159,758**
  - `loaded`: **712,991**
  - `exact_duplicate` (with pre-0009 `2026-12-22` batch): **302**
  - `conflicting` (isolated in `observation_conflicts`): **32,187** (`712,991 + 302 + 32,187 = 745,480` exact match)
  - `rejected` (quarantined in `ingestion_rejections`): **414,278** (`414,204 unmapped_market + 74 invalid`)

---

## 5. Forecast Eligibility Improvements (Thresholds Unchanged)

Evaluated using `apps/api/src/forecast/repository.js` (`listForecastCandidateMarkets`) and Python FastAPI (`generate_mandi_modal_forecast`) under unchanged thresholds (**365-day min**, **60% min coverage**, **31-day max gap**):

| Metric | Stage 2B Baseline (Zero New Aliases) | Stage 2D Rehearsal (`aliases-stage2d-candidate`) | Net Change |
| --- | ---: | ---: | ---: |
| **Total Eligible Potato Markets** | 454 | **477** | **+23** |
| **Recent Continuous Potato Markets (`cutoff >= 2026-06`)** | **7** | **269** | **+262 (`38.4x`)** |
| **Historical-Regime-Only Potato Markets** | 447 | **208** | -239 (shifted cleanly into recent continuity) |

Sample verified `regime = "recent"` Potato outputs:
- `Durg` (`CHHATTISGARH`): `regime_start_date: 2023-06-06`, `cutoff_date: 2026-12-22`, `observed_days: 987`, `coverage_ratio: 0.7616`, `max_gap_days: 6`, model `rolling_7d_median`
- `Rajnandgaon` (`CHHATTISGARH`): `regime_start_date: 2023-06-06`, `cutoff_date: 2026-12-22`, `observed_days: 906`, `coverage_ratio: 0.6991`, `max_gap_days: 7`, model `persistence`
- `Tiphra` (`CHHATTISGARH`): `regime_start_date: 2025-01-29`, `cutoff_date: 2026-12-22`, `observed_days: 462`, `coverage_ratio: 0.6667`, `max_gap_days: 26`, model `rolling_7d_median`
- `Chandigarh(Grain/Fruit)` (`CHANDIGARH`): `regime_start_date: 2023-06-06`, `cutoff_date: 2026-06-17`, `observed_days: 754`, `coverage_ratio: 0.6805`, `max_gap_days: 18`
- `Azadpur` (`DELHI`): `regime_start_date: 2023-06-06`, `cutoff_date: 2026-06-10`, `observed_days: 860`, `coverage_ratio: 0.7811`, `max_gap_days: 21`

---

## 6. Duplicate, Conflict, Uniqueness & Historical Integrity Checks

- **Market Identity Uniqueness:**
  - `marketsBefore`: **1,610** -> `marketsAfter`: **1,610** (`0` new markets created).
  - Duplicate `(state_id, district_id, normalized_name, disambiguator)` rows in `markets`: **0**.
- **Historical Archive Integrity:**
  - `is_historical_snapshot = true` count: **735,461** before == **735,461** after (`0` rows added, modified, or deleted).
- **Conflict Breakdown (`observation_conflicts` = `32,187` rows across multi-lot daily filings):**
  - **Onion:** `11,203` conflicts (`654` markets)
  - **Potato:** `8,108` conflicts (`582` markets)
  - **Wheat:** `12,876` conflicts (`540` markets — top single-market conflict `Ganjbasoda`: 334 alternate daily Wheat quotes where multiple FAQ/Wheat lots report on the same date at different modal prices)
  - Zero cross-yard blending: every single dual-yard sibling city remained excluded.

---

## 7. Daily-Sync Rehearsal (`35985678`, Rolling 3-Day Catch-Up Window)

Tested `syncOgdDateRange` against disposable PostgreSQL over `2026-12-21`..`2026-12-23` (`Potato`, `Onion`, `Wheat` — 9 tasks, **4,135** API records) using Secondary `35985678-0d79-46b4-9ed6-6f13308a1d24`:
- **Catch-up Run 1:** `9/9` tasks completed (`reusedFromSnapshot: 9`, `loaded: 1`, `duplicate: 2,255`, `rejected: 1,835`).
- **Catch-up Run 2 (Immediate Rerun):** `9/9` tasks completed (`loaded: 0`, `duplicate: 2,256`, `rejected: 1,835`) — **100% idempotent**.
- No production scheduler was enabled or modified.

---

## 8. Database & Environment Isolation Confirmation

- Disposable rehearsal executed strictly inside isolated container `fasalytics-rehearsal-14-1-2d-5bdf85` (`eea53120a75d`) on `127.0.0.1:53043` (`system_identifier: 7722536687490228264` vs development `7697971194938445858`), using a separate anonymous volume (`sharedVolumeWithDev: false`), passing **82/82** `db:verify` checks before ingestion, and removed immediately afterward (`docker rm -f -v`).
- Development database (`localhost:5433/fasalytics`, `db:inspect`: `10` migrations, `30` tables, `privilegesDigest: 7efd7b285ed94e21`, `rowCountsDigest: ef4eada40a670155`, `activeNonIdleSessions: 0`), `fasalytics-db` / `fasalytics_pgdata` volume, live `database/reference/aliases/`, backups, snapshots, and Git (`HEAD` untouched, zero commits/pushes) remain completely untouched.

---

## 9. Remaining Risks

1. **Pending `markets.district_id` Backfill for `src-district:*` Markets (`14` District Labels):** Until a dedicated reviewed geography migration assigns `district_id` on those 63+ legacy `src-district:*` markets, their district aliases (`Bulandshahar`, `Badaun`, `Palakad`, `Yamuna Nagar`, `Gurgaon`, `Hoshangabad`, `Sholapur`, etc.) must stay `unresolved` in `district-aliases.csv` so `existingMarket()` does not break them.
2. **Excluded Dual-Yard MP Cities (`93` Tuples, `48,140` Rows):** High-volume hubs like `Indore APMC`, `Ujjain APMC`, `Mandsaur APMC`, `Shajapur APMC`, and `Ratlam APMC` remain quarantined until a domain policy decides whether `APMC` routes commodity-specifically (`Wheat -> base`, `Potato/Onion -> base(F&V)`) or stays split.
3. **Unseen New Mandis (`338,509` Rows):** Major markets absent from the 2020–2025 CSV archive (`Bengaluru APMC`, `Sehore APMC`, `Rura APMC`, `Prayagraj APMC`) require a governed new-market onboarding step if desired later.
4. **Daily Secondary Publication Timing:** Secondary `35985678` settles complete daily filings cleanly via `Arrival_Date`, so scheduling daily sync with a **rolling 3-day window** ensures delayed reports and transient misses are caught idempotently.

---

## 10. Recommended Next Step

1. Owner review and sign-off on:
   - Candidate alias files in [aliases-stage2d-candidate](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases-stage2d-candidate) (to promote into [database/reference/aliases](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/database/reference/aliases) only upon explicit approval).
   - Whether to commit **Stage 2A** + approved **Stage 2D** alias files to Git before executing a backed-up development backfill + container rebuild.
