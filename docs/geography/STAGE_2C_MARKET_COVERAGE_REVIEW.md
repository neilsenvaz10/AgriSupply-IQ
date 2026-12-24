# FASALYTICS Milestone 14.1 — Stage 2C: Market Coverage Recovery Review

**Status:** Read-only investigation (`no database writes`, `no alias activation`, `no source changes`).  
**Inputs Analyzed:**
- [OGD_MARKET_IDENTITY_REVIEW.md](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/docs/geography/OGD_MARKET_IDENTITY_REVIEW.md)
- All **1,677** immutable Secondary OGD snapshots (`35985678-0d79-46b4-9ed6-6f13308a1d24`, `2025-06-12` through `2026-12-22`, **1,159,758** rows for `Potato`, `Onion`, `Wheat`) verified against the live PostgreSQL registry + existing `aliases` using `Resolver` (`BEGIN READ ONLY ... ROLLBACK`).
- Live Primary (`9ef84268-d588-465a-a308-a864a43d0070`) vs settled Secondary (`2026-12-22`) daily comparison.

---

## 1. Quarantine Breakdown (Exact Reconciliation with Stage 2B)

Across **1,159,758** core backfill records (`2025-06-12`..`2026-12-22`), **320,351** (**27.6%**) resolved to existing canonical markets (`299,391` newly loaded + `17,114` exact duplicates + `3,846` conflicting rows in Stage 2B), while **839,407** (**72.4%**) were quarantined cleanly:

### 1A. By Commodity

| Commodity | Total API Rows | Resolved & Accepted | Acceptance Rate | Quarantined (`unmapped_market`) | Invalid Price / Ordering | Unresolved-District Sub-count |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| **Potato** | 367,210 | 102,931 | 28.0% | 264,254 (72.0%) | 25 | 77,491 (`29.3%` of rejected) |
| **Onion** | 393,133 | 117,089 | 29.8% | 276,017 (70.2%) | 27 | 78,528 (`28.5%` of rejected) |
| **Wheat** | 399,415 | 100,331 | 25.1% | 299,062 (74.9%) | 22 | 66,196 (`22.1%` of rejected) |
| **Total** | **1,159,758** | **320,351** | **27.6%** | **839,333 (72.37%)** | **74 (0.01%)** | **222,215** |

- **Quarantine reasons across all 839,407 rejections:**
  - `unmapped_market`: **839,333** (**99.991%** of all quarantine rows across **3,383** distinct `(state, district, market)` tuples).
  - `invalid_value`: **56** rows (non-positive / non-numeric price).
  - `price_ordering_violation`: **18** rows (`min > modal` or `modal > max`).
  - `unmapped_state`: **0** rows under live DB `Resolver` (existing `state_aliases` already map `Keralam` -> `KERALA` [`24,494` rows], `Chattisgarh` -> `CHHATTISGARH` [`5,415`], `NCT of Delhi` -> `DELHI` [`3,911`], `Uttrakhand` -> `UTTARAKHAND` [`2,971`], and `Andaman and Nicobar` [`2`]). Note that if raw LGD names are used without DB `state_aliases`, those 36,793 rows drop at state lookup first.
  - `unsupported_commodity`: **0** rows on Secondary `35985678` when queried per crop (`Commodity=Potato|Onion|Wheat`). (Contrast with Primary `9ef84268`, where substring `filters[commodity]` leaked **310** unsupported rows — `129` for Potato, `180` for Onion, `1` for Wheat — in a single day.)

### 1B. By Observation Month (The November 2025 Structural Cliff)

| Month | Total Rows | Accepted | Accepted % | `unmapped_market` | Structural Cause |
| --- | ---: | ---: | ---: | ---: | --- |
| `2025-06`..`2025-10` | 278,104 | 207,758 | **74.7%** | 70,293 | Pre-transition naming matches Dataset D CSV archive closely. |
| `2025-11` | 54,704 | 8,188 | **15.0%** | 46,511 | **2025-11-01 shift:** OGD appended ` APMC` / ` Market` suffixes across most states (`Pune(Manjri)` -> `Pune(Manjri) APMC`). |
| `2025-12`..`2026-02` | 148,349 | 8,041 | **5.4%** | 140,306 | Peak `APMC`-suffix mismatch trough (`94.6%` rejected). |
| `2026-03`..`2026-12` | 678,601 | 96,364 | **14.2%** | 582,223 | Partial easing (~95 exact Potato / ~101 exact Onion mandis via existing WB/Gujarat aliases & spaces), offset in Apr 2026 by Kerala shifting labels to `Keralam \| ... \| ... Market`. |

### 1C. Largest Contributors to Quarantine

**Top States by Quarantined Row Volume (raw source state counts before DB `state_aliases`):**
1. **Uttar Pradesh:** `182,223 / 232,360` rejected (**78.4%**) — driven by `APMC` suffix (`Lalitpur APMC`, `Mathura APMC`, `Auraiya APMC`) + district spellings (`Bulandshahar`, `Raebarelli`, `Badaun`, `Kanpur`, `Pillibhit`, `Farukhabad`, `Lakhimpur`).
2. **Madhya Pradesh:** `166,527 / 209,069` rejected (**79.7%**) — driven by `APMC` / `(F&V) APMC` suffixes (`Indore APMC`, `Ganjbasoda APMC`, `Mandsaur APMC`, `Ujjain APMC`) + district shifts (`Narmadapuram`/`Hoshangabad`, `Agar Malwa`, `Khandwa`).
3. **Tamil Nadu:** `90,494 / 174,501` rejected (**51.9%**) — driven by `(Uzhavar Sandhai )` / `APMC` + legacy-vs-split districts (`Thiruvannamalai`, `Thiruvellore`, `Thiruchirappalli`, `Thirupur`, `Kallakuruchi`, `Mayiladuthurai`).
4. **Maharashtra:** `67,070 / 85,229` rejected (**78.7%**) — `APMC` suffix + official district renames (`Ahilyanagar` [`5,329` rows, formerly `AHMEDNAGAR`], `Chattrapati Sambhajinagar` [`4,778` rows, formerly `AURANGABAD`]).
5. **West Bengal (`48,679`), Punjab (`45,506`), Haryana (`44,347`), Gujarat (`42,386`), Rajasthan (`38,338`), Kerala + Keralam (`46,766` combined)**.

---

## 2. Classification of the `839,333` Unmapped Market Rows (`3,383` Distinct Tuples)

| Recovery Category | Distinct Tuples | Total Rows | Potato | Onion | Wheat | Safe for Automated / Alias Mapping? |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| **Cat 1A — Existing Market + Trailing `APMC` Suffix (same district)** | **1,397** | **462,363** (`55.1%` of rej) | 128,513 | 137,798 | 196,052 | **High-confidence alias candidates** (pending yard-split policy check on dual-yard MP cities like Indore/Ujjain) |
| **Cat 1B — Existing Market + `Market` / `(F&V)` Decorator Suffix (same district)** | **110** | **25,784** (`3.1%` of rej) | 10,481 | 13,841 | 1,462 | **High-confidence alias candidates** (`Kayamkulam Market` -> `Kayamkulam`, `Karera(F&V) APMC` -> `Karera`) |
| **Cat 2 — Ambiguous / Sub-yard / Multiple Candidates in Same State** | **69** | **9,799** (`1.2%` of rej) | 2,940 | 4,312 | 2,547 | **No auto-merge** (sub-yards like `Khedbrahma(Lambadia)` vs `Khedbrahma(Posina)`, main vs `(F&V)`) |
| **Cat 3 — Cross-District Name Collision Traps** | **16** | **2,878** (`0.3%` of rej) | — | — | — | **Reject/Keep separate** (`Barwala(Hisar)` vs Panchkula `Barwala`; split districts `Kallakurichi`/`Tiruppur`/`Palghar`/`Agar Malwa`) |
| **Cat 4 — Genuine Unseen Markets + Renamed-District Markets** | **1,791** | **338,509** (`40.3%` of rej) | 121,262 | 118,758 | 98,489 | **Requires governed new-market onboarding** (except ~20k–40k rows under renamed districts like `Ahilyanagar`/`Chattrapati Sambhajinagar`/`Hoshangabad` once district aliases are mapped) |
| **Cat 5 — Invalid Price / Ordering Failures** | — | **74** (`0.01%`) | 25 | 27 | 22 | **Must stay quarantined** |

---

## 3. Highest-Impact Unresolved Labels & Evidence-Backed Mapping Proposals

All mappings below carry **`manual_approval_required: true`**; zero aliases have been activated.

### 3A. Highest-Impact District Aliases (`169` unresolved district labels; `222,215` unmapped-market rows affected)

| Source District Label | Total Unmapped Rows | Candidate Existing District (LGD) | Evidence | Confidence | Ambiguity |
| --- | ---: | --- | --- | --- | --- |
| `Uttar Pradesh \| Bulandshahar` | 7,452 | `BULANDSHAHR` (LGD `142`) | Vowel omission (`ar` vs `r`); markets (`Bulandshahar APMC`, `Siyana APMC`) match state LGD district | **High** | None |
| `Tamil Nadu \| Thiruvannamalai` | 7,313 | `TIRUVANNAMALAI` (LGD `593`) | `Th` vs `T` transliteration | **High** | None |
| `Uttar Pradesh \| Raebarelli` | 6,346 | `RAE BARELI` (LGD `185`) | Concatenation & double-`l` (`Raebarelli`) | **High** | None |
| `Uttar Pradesh \| Badaun` | 6,219 | `BUDAUN` (LGD `141`) | Phonetic spelling (`Badaun` vs `Budaun`) | **High** | None |
| `Maharashtra \| Ahilyanagar` | 5,329 | `AHMEDNAGAR` (LGD `466`) | Official Maharashtra district rename (2023–2024); verify post-rename LGD alignment | **High** | District rename policy |
| `Punjab \| Bhatinda` | 5,324 | `BATHINDA` (LGD `28`) | Legacy spelling (`Bhatinda`) | **High** | None |
| `Uttar Pradesh \| Kanpur` | 5,282 | **NONE (Ambiguous)** | Split into `KANPUR NAGAR` and `KANPUR DEHAT`; `Kanpur(Grain) APMC` (`1,867` rows) must NOT auto-resolve on district `Kanpur` alone | **Blocked** | **High (`Nagar` vs `Dehat`)** |
| `Maharashtra \| Chattrapati Sambhajinagar` | 4,778 | `AURANGABAD` (LGD `469`) | Official Maharashtra rename (`Chhatrapati Sambhajinagar` with OGD typo `Chattrapati`) | **High** | District rename policy |
| `Tamil Nadu \| Thiruchirappalli` | 4,110 | `TIRUCHIRAPPALLI` (LGD `592`) | `Th` vs `T` transliteration | **High** | None |
| `Haryana \| Hissar` | 4,057 | `HISAR` (LGD `63`) | Double-`s` spelling (`Hissar`) | **High** | None |
| `Uttar Pradesh \| Pillibhit` | 4,045 | `PILIBHIT` (LGD `183`) | Double-`l` spelling (`Pillibhit`) | **High** | Markets absent in CSV archive |
| `Uttar Pradesh \| Farukhabad` | 4,029 | `FARRUKHABAD` (LGD `150`) | Single-`r` spelling (`Farukhabad`) | **High** | None |
| `Uttar Pradesh \| Lakhimpur` | 3,968 | `KHERI` (LGD `159`) | HQ town synonym for Lakhimpur Kheri | **High** | Coordinate with `Khiri (Lakhimpur)` |
| `Haryana \| Yamuna Nagar` | 3,716 | `YAMUNANAGAR` (LGD `76`) | Space in compound name | **High** | None |
| `Kerala \| Palakad` (and `Keralam \| Palakad`) | 3,675+ | `PALAKKAD` (LGD `563`) | Single-`k` typo | **High** | None |
| `Punjab \| Mohali` | 3,588 | `S.A.S Nagar` (LGD `608`) | Common name for SAS Nagar | **High** | None |

### 3B. Top High-Confidence Market Aliases (`APMC` / `Market` / `(F&V)` Suffixes)

| Source Label `(State \| District \| Market)` | Rows (`P`/`O`/`W`) | Existing DB Market Candidate | Evidence | Confidence | Ambiguity / Notes |
| --- | ---: | --- | --- | --- | --- |
| `Madhya Pradesh \| Vidisha \| Ganjbasoda APMC` | 2,121 (`0`/`0`/`2,121`) | `Ganjbasoda` (`VIDISHA`) | Exact core after trailing `APMC`, same LGD district | **High** | None |
| `Uttar Pradesh \| Lalitpur \| Lalitpur APMC` | 2,081 (`105`/`103`/`1,873`) | `Lalitpur` (`LALITPUR`) | Exact core after trailing `APMC`, same LGD district | **High** | None |
| `Uttar Pradesh \| Mathura \| Mathura APMC` | 1,853 (`403`/`319`/`1,131`) | `Mathura` (`MATHURA`) | Exact core after trailing `APMC`, same LGD district | **High** | None |
| `Uttar Pradesh \| Auraiya \| Auraiya APMC` | 1,754 (`364`/`245`/`1,145`) | `Auraiya` (`AURAIYA`) | Exact core after trailing `APMC`, same LGD district | **High** | None |
| `Uttar Pradesh \| Bareilly \| Bareilly APMC` | 1,558 (`302`/`86`/`1,170`) | `Bareilly` (`BAREILLY`) | Exact core after trailing `APMC`, same LGD district | **High** | None |
| `Gujarat \| Ahmedabad \| Ahmedabad(Chimanbhai Patal Market Vasana) APMC` | 1,520 (`832`/`688`/`0`) | `Ahmedabad(Chimanbhai Patal Market Vasana)` (`src-district:ahmedabad`) | Exact core after trailing `APMC` | **High** | Keep `src-district:ahmedabad` link aligned |
| `Assam \| Kamrup \| Pamohi(Garchuk) APMC` | 1,473 (`767`/`706`/`0`) | `Pamohi(Garchuk)` (`KAMRUP`) | Exact core after trailing `APMC`, same LGD district | **High** | None |
| `Uttar Pradesh \| Barabanki \| Barabanki APMC` | 1,406 (`442`/`208`/`756`) | `Barabanki` (`BARABANKI`) | Exact core after trailing `APMC`, same LGD district | **High** | None |
| `Keralam \| Alappuzha \| Kayamkulam Market` | 748 (`249`/`499`/`0`) | `Kayamkulam` (`ALAPPUZHA`) | Exact core after `Market` suffix (`Keralam` -> `KERALA`) | **High** | None |
| `Madhya Pradesh \| Shivpuri \| Karera(F&V) APMC` | 505 (`276`/`229`/`0`) | `Karera` (`SHIVPURI`) | Exact core after `(F&V) APMC`, unique in `SHIVPURI` | **Medium-High** | Confirm `(F&V)` yard equivalence |
| **Dual-Yard Exception (`Indore`, `Mandsaur`, `Ujjain`, `Shajapur`, `Ratlam`)** | 9,729 combined | `Indore` vs `Indore(F&V)`, `Ujjain` vs `Ujjain(F&V)` | Historical DB holds separate grain vs `(F&V)` markets; OGD emits a single `Indore APMC` (`458 P`, `1,132 O`, `924 W`) | **Policy Decision Needed** | **Dual-yard provenance nuance**: trailing-`APMC` stripping hits main `Indore`; confirm before merging Potato/Onion |

### 3C. Genuine Unseen New Markets (`1,791` Tuples, `338,509` Rows — Keep Quarantined Under `allowNewMarkets: false`)

Examples verified absent from the 2020–2025 CSV `markets` table:
- `Madhya Pradesh | Sehore | Sehore APMC` (**2,303** rows — not `Sehora` in `JABALPUR`)
- `Uttar Pradesh | Kanpur | Kanpur(Grain) APMC` (**1,867** rows — district also ambiguous)
- `Uttar Pradesh | Kanpur Dehat | Rura APMC` (**1,599** rows)
- `Karnataka | Bengaluru | Bengaluru APMC` (**1,510** rows — `432` Potato, `864` Onion, `214` Wheat since Apr 2026)
- `Uttar Pradesh | Kasganj | Kasganj APMC` (**1,479** rows), `Ayodhya APMC` (**1,429** rows), `Prayagraj APMC` (**1,262** rows)

---

## 4. Estimated Coverage Improvement & Forecast Freshness Implications

Simulated in-memory over the exact `1,159,758`-row Stage 2B baseline while keeping **`>= 365` days, `>= 60%` coverage, `<= 31`-day max gap** completely unchanged:

| Scenario | Accepted Rows (% of 1.16M) | Remaining Quarantine | Eligible Potato Mandis (Total) | **Recent Continuous (`2026` Cutoff) Potato Mandis** |
| --- | ---: | ---: | ---: | ---: |
| **Baseline (Stage 2B, zero new aliases)** | 320,351 (**27.6%**) | 839,407 (72.4%) | 454 | **7** (`1.5%`) |
| **+ Tier 1A (Exact same-district trailing `APMC` suffix + district spellings, 1,397 markets)** | **782,714** (**67.5%**) | 377,044 (32.5%) | **477** (`+23`) | **255** (**36.4x** baseline; e.g., `Pune(Manjri)`, `Ladwa`, `Jasvantnagar`, `Bara Bazar`, `Birbhum`, `Sohna`) |
| **+ Tier 1B (Add exact same-district `Market`/`(F&V)` suffixes, +110 markets)** | **808,498** (**69.7%**) | 351,260 (30.3%) | **478** (`+24`) | **282** (**40.3x** baseline) |

### Why Only 7 Potato Markets Have Recent Continuous Regimes Today
- Out of **454** eligible Potato markets in the Stage 2B baseline, **447** (**98.5%**) were pinned back to their `regime="historical"` cutoffs (mostly May–June 2025 or late 2025) because **OGD appended `APMC` / `(F&V)` / `Market` on 1 Nov 2025**, breaking continuity (`> 31`-day gap) inside the exact-match resolver for **~250+ continuously reporting Potato markets** (`Pune(Manjri)` 1,177 obs through `2026-12-22`, `Jasvantnagar` 1,152 obs through `2026-12-22`, `Sohna` 1,092 obs through `2026-12-22`).
- Only **7** existing Potato markets (such as `Palitana`, where DB and 2025–2026 OGD labels stayed identical without `APMC`) retained uninterrupted `<= 31`-day continuity across `2025-06`..`2026-12-22`.

---

## 5. Daily-Sync Recommendation: Primary (`9ef84268`) vs Secondary (`35985678`)

Empirical comparison on live OGD responses:

| Dimension | Primary (`9ef84268-d588-465a-a308-a864a43d0070`) | Secondary (`35985678-0d79-46b4-9ed6-6f13308a1d24`) |
| --- | --- | --- |
| **Date filtering & catch-up** | **Unsupported** (ignores `arrival_date`; missed cron days are permanently lost) | **Full `Arrival_Date` (`DD/MM/YYYY`) catch-up** across missed days & 18-month history |
| **Commodity filter accuracy** | **Substring leak:** `Potato` returned `626` rows (`129` `Sweet Potato`); `Onion` returned `707` rows (`180` `Onion Green`) | **Exact crop separation:** `0` unsupported commodity leaks across 1,677 requests |
| **Daily market depth** | `95` Potato exact (`626` raw), `101` Onion (`707` raw), `2` Wheat (`387` raw) | Settled `2026-12-22`: `95` Potato (`632` raw), `101` Onion (`608` raw), `1` Wheat (`615` raw — **+59% more Wheat rows**) |
| **Pagination edge case** | No issue observed for single-crop `<1000` queries | Peak days (`>1000` rows, e.g., `17/03/2026 Wheat`) can emit tail shard duplicates (already handled safely in Stage 2A `ogdClient.js`) |

**Recommendation:** Use **Secondary `35985678` as the authoritative scheduled daily ingestion source** (running a rolling 3-day window `today-2..today` to catch delayed mandi filings and recover missed runs deterministically via `Arrival_Date`), optionally retaining **Primary `9ef84268`** only if same-day pre-settlement monitoring is added later (always guarding `filters[commodity]` with strict exact post-filter).

---

## 6. Smallest Safe Set of Changes, Risks, and Exact Next Actions

### Minimal Safe Improvement Package (Recommended Order)
1. **Approve Tier-1 District Spellings & Renames (excluding `Kanpur`):** Explicitly review and approve ~35 high-confidence spelling aliases (`Bulandshahar`, `Thiruvannamalai`, `Raebarelli`, `Badaun`, `Bhatinda`, `Hissar`, `Farukhabad`, `Pillibhit`, `Yamuna Nagar`, `Mohali`, `Palakad`, `Thiruchirappalli`, `Lakhimpur`, etc.) plus decide policy for Maharashtra renames (`Ahilyanagar` -> `AHMEDNAGAR`, `Chattrapati Sambhajinagar` -> `AURANGABAD`) and TN/MP splits (`Tiruppur`, `Kallakurichi`, `Agar Malwa`).
2. **Approve Tier-1A (`APMC` trailing-suffix) Market Aliases (1,397 markets, `462,363` rows):** Recovers acceptance from **27.6% -> 67.5%** and boosts `2026`-continuous Potato forecast mandis from **7 -> 255**, while explicitly reviewing the ~5 dual-yard MP cities (`Indore APMC`, `Ujjain APMC`, `Shajapur APMC`, `Mandsaur APMC`, `Ratlam APMC`).
3. **Approve Tier-1B (`Market` / `(F&V) APMC` exact single-candidate aliases, 110 markets, `25,784` rows):** Lifts recovery to **69.7%** (`808,498` rows) and **282** recent continuous Potato forecast mandis.
4. **Keep Cat 2 (`9,799` sub-yard/ambiguous rows) & Cat 3 (`2,878` cross-district traps like `Barwala(Hisar)`) quarantined.**
5. **Defer `Genuine Unseen` (`1,791` markets, `338,509` rows like `Bengaluru APMC` & `Sehore APMC`)** to a separate governed onboarding workflow so major missing APMC hubs can be reviewed cleanly without auto-creating noisy unverified rows.

### Risks if Rushed
- Blind substring/regex auto-stripping across districts would falsely merge distinct yards (`Barwala(Hisar)` into Panchkula `Barwala`).
- Merging MP `(F&V)` and grain yards (`Indore(F&V)` vs `Indore`) without a policy check could blend distinct wholesale market types, though both trade `INR/quintal`.
- Updating `district_aliases` alone **must** be paired with checking existing `src-district:*` markets so previously district-unresolved markets do not split into two parallel `market_id` series across `2025-11-01`.

### Exact Next Action Awaiting Owner Approval
1. Review this Stage 2C report and [OGD_MARKET_IDENTITY_REVIEW.md](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/docs/geography/OGD_MARKET_IDENTITY_REVIEW.md).
2. Explicitly approve which alias set(s) (District Tier-1 + Market Tier-1A +/- Tier-1B, plus dual-yard MP decision) should be added to reviewed alias files and rehearsed in a disposable DB before any development database write or container rebuild.
