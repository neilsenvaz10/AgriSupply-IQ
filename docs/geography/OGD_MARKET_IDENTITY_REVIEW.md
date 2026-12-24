# OGD Market, District, and State Identity Review (Milestone 14.1)

**Status:** Read-only review report (`manual_approval_required: true` for every item below).  
**Safety Policy:** Zero alias files modified (`database/reference/aliases/*.csv` untouched), `allowNewMarkets: false` preserved, zero LGD codes invented, and zero historical archive observations altered.

## 1. Evidence Sample Analyzed

This read-only review evaluated **44,313** OGD rows for **Potato, Onion, and Wheat** across:
- **Secondary historical API (`35985678-0d79-46b4-9ed6-6f13308a1d24`)**: 15 days in June 2025 (`2025-06-12`..`2025-06-26`) plus `2026-12-22`.
- **Primary daily API (`9ef84268-d588-465a-a308-a864a43d0070`)**: current snapshot (`2026-12-23`), plus targeted live checks for `Keralam`, `Chattisgarh`, and `East Champaran`.

Baseline exact-normalized resolution against the existing PostgreSQL registry (without modifying aliases):
- **Matched existing markets:** `31,369 / 44,313` (**70.8%**), of which `3,231` resolved to existing markets that already had unresolved (`src-district:*`) district links.
- **Quarantined (`unmapped_market`):** `12,944 / 44,313` (**29.2%**) across **1,461** distinct `(state, district, market)` tuples and **146** distinct unmapped district labels.
- Notice on Primary `9ef84268` across all commodities, **790** records use state `Keralam`, **183** use `Chattisgarh`, and **28** use district `East Champaran/ Motihari`.

---

## 2. State Spelling Variants (Primary vs Registry)

| Source Label | Candidate Existing State | Evidence | Confidence | Ambiguity | Manual Approval Required |
| --- | --- | --- | --- | --- | --- |
| `Keralam` | `KERALA` | Official/recent spelling in live OGD Primary (`9ef84268`, 790 rows across all commodities including Kozhikode/Palakkad mandis) | High | None | `true` |
| `Chattisgarh` | `CHHATTISGARH` | Phonetic omission of `h` in live OGD Primary (`9ef84268`, 183 rows; e.g. `Balod | Balod APMC`) | High | None | `true` |

---

## 3. High-Frequency Unmapped District Variants (Potato / Onion / Wheat)

| Source Label `(State \| District)` | Candidate Existing District | Sample Count | Evidence | Confidence | Ambiguity | Manual Approval Required |
| --- | --- | ---: | --- | --- | --- | --- |
| `Tamil Nadu \| Thiruvannamalai` | `TIRUVANNAMALAI` (LGD `593`) | 272 | Spelling variant (`Th` vs `T`) | High | None | `true` |
| `Uttar Pradesh \| Lakhimpur` | `KHERI` (LGD `159`) | 197 | Common town-name synonym for Lakhimpur Kheri | High | Needs check alongside `Khiri (Lakhimpur)` (100+ rows) | `true` |
| `Haryana \| Yamuna Nagar` | `YAMUNANAGAR` (LGD `76`) | 187 | Spacing variant (`Yamuna Nagar` vs `YAMUNANAGAR`) | High | None | `true` |
| `Punjab \| Mohali` | `S.A.S Nagar` (LGD `608`) | 183 | Official district rename (`Mohali` = `S.A.S. Nagar`) | High | None | `true` |
| `Punjab \| Bhatinda` | `BATHINDA` (LGD `28`) | 177 | Legacy British spelling (`Bhatinda` vs `Bathinda`) | High | None | `true` |
| `Maharashtra \| Sholapur` | `SOLAPUR` (LGD `496`) | 162 | Legacy spelling (`Sholapur` vs `Solapur`) | High | None | `true` |
| `Tamil Nadu \| Kancheepuram` | `KANCHIPURAM` (LGD `574`) | 152 | Spelling variant (`ee` vs `i`) | High | Also note newly split `Chengalpattu` district separation | `true` |
| `Haryana \| Gurgaon` | `GURUGRAM` (LGD `62`) | 148 | Official district rename (`Gurgaon` -> `Gurugram`) | High | None | `true` |
| `Haryana \| Hissar` | `HISAR` (LGD `63`) | 148 | Double-`s` spelling (`Hissar` -> `Hisar`) | High | None | `true` |
| `Haryana \| Mahendragarh-Narnaul` | `MAHENDRAGARH` (LGD `69`) | 79 | Compound headquarter suffix (`-Narnaul`) | High | None | `true` |
| `Kerala \| Kasargod` | `KASARAGOD` (LGD `558`) | 77 | Spelling variant (`Kasargod` -> `Kasaragod`) | High | None | `true` |
| `Bihar \| East Champaran/ Motihari` | `PURBI CHAMPARAN` (LGD `213`) | 4 (+28 Primary) | English/HQ name for `Purbi Champaran` | High | None | `true` |
| `Uttar Pradesh \| Pillibhit` | Verify `PILIBHIT` in LGD | 314 | Double-`l` spelling (`Pillibhit`); markets (`Pilibhit`, `Puranpur`, `Vishalpur`) are also absent in CSV archive | High (district) | Market-level new entries | `true` |
| `Uttar Pradesh \| Badaun` / `Bulandshahar` / `Raebarelli` / `Farukhabad` / `Kanpur` | Inspect UP districts | 439 / 365 / 250 / 173 / 184 | Legacy spellings (`Budaun`, `Bulandshahr`, `Rae Bareli`, `Farrukhabad`); `Kanpur` is **ambiguous** between `Kanpur Nagar` and `Kanpur Dehat` | Medium / Ambiguous (`Kanpur`) | **`Kanpur` MUST NOT auto-resolve** | `true` |
| `Maharashtra \| Chattrapati Sambhajinagar` | Renamed `AURANGABAD` | 179 | Official rename (`Chhatrapati Sambhajinagar` vs OGD typo `Chattrapati`) | High | Verify exact LGD code before adding | `true` |
| `Madhya Pradesh \| Hoshangabad` | Renamed `NARMADAPURAM` | 177 | Legacy district name for `Narmadapuram` | High | Check existing `src-district:hoshangabad` markets | `true` |

---

## 4. Market-Level Patterns (`APMC`, `(F&V)`, Sub-yards, and True Unseen Markets)

### 4A. High-Confidence `APMC` / `(F&V)` Decorator Candidates (Same State & District)

| Source Label `(State \| District \| Market)` | Candidate Existing Market | Crops | Confidence | Ambiguity | Manual Approval Required |
| --- | --- | --- | --- | --- | --- |
| `Madhya Pradesh \| Indore \| Indore APMC` | `Indore` (`INDORE`) | Potato, Onion, Wheat | High | Low (`APMC` suffix) | `true` |
| `Madhya Pradesh \| Ujjain \| Ujjain APMC` | `Ujjain` (`UJJAIN`) | Potato, Onion, Wheat | High | Low (`APMC` suffix) | `true` |
| `Madhya Pradesh \| Shajapur \| Shajapur APMC` | `Shajapur(F&V)` (`SHAJAPUR`) | Potato, Onion, Wheat | High | Confirm F&V vs main grain yard merge policy | `true` |
| `Madhya Pradesh \| Vidisha \| Ganjbasoda APMC` | `Ganjbasoda` (`VIDISHA`) | Wheat | High | Low (`APMC` suffix) | `true` |
| `Madhya Pradesh \| Alirajpur \| Jobat(F&V)` | `Jobat` (`ALIRAJPUR`) | Wheat | High | Confirm `(F&V)` sub-yard equivalence | `true` |
| `Madhya Pradesh \| Narsinghpur \| Kareli(F&V)` | `Kareli` (`NARSINGHPUR`) | Wheat | High | Confirm `(F&V)` sub-yard equivalence | `true` |
| `Madhya Pradesh \| Raisen \| Obedullaganj(F&V)` | `Obedullaganj` (`RAISEN`) | Wheat | High | Confirm `(F&V)` sub-yard equivalence | `true` |
| `Madhya Pradesh \| Narsinghpur \| Gotegaon(F&V)` | `Gotegaon` (`NARSINGHPUR`) | Wheat | High | Confirm `(F&V)` sub-yard equivalence | `true` |
| `Madhya Pradesh \| Tikamgarh \| Tikamgarh(F&V)` | `Tikamgarh` (`TIKAMGARH`) | Wheat | High | Confirm `(F&V)` sub-yard equivalence | `true` |
| `Rajasthan \| Tonk \| Malpura(Todaraisingh)` | `Malpura` (`TONK`) | Wheat | Medium | Parenthetical sub-yard (`Todaraisingh` may be distinct sub-yard) | `true` |
| `Gujarat \| Ahmedabad \| Ahmedabad(Chimanbhai Patal Market Vasana) APMC` | `Ahmedabad(Chimanbhai Patal Market Vasana)` (`src-district:ahmedabad`) | Potato, Onion | High | Low (`APMC` suffix only) | `true` |

### 4B. Ambiguous / District-Shifted / False-Positive Traps (DO NOT Auto-Merge)

| Source Label `(State \| District \| Market)` | Observed Risk / Candidate Conflict | Classification | Manual Approval Required |
| --- | --- | --- | --- |
| `Haryana \| Hissar \| Barwala(Hisar)` | Existing `Barwala` belongs to district `PANCHKULA` (`sameDistrict: false`). Distinct mandi 180+ km away — **must never merge on town name**. | Ambiguous / Distinct Market | `true` |
| `Gujarat \| Sabarkantha \| Khedbrahma(Lambadia)` & `Khedbrahma(Posina)` | Existing `Khedbrahma` exists in `src-district:sabarkantha`; collapsing distinct tribal sub-yards (`Lambadia` vs `Posina`) requires domain sign-off. | Ambiguous Sub-yards | `true` |
| `Gujarat \| Dahod \| Zalod(Zalod)` | Existing `Zalod(Sanjeli)` is in `src-district:dahod`; `Zalod` main yard vs `Sanjeli` sub-yard may be distinct reporting units. | Ambiguous Sub-yards | `true` |
| `Tamil Nadu \| Thirupur \| Palladam(Uzhavar Sandhai )` & `Dharapuram(Uzhavar Sandhai )` | Existing `Palladam` (under `COIMBATORE`) and `Dharapuram` (under `ERODE`) use legacy parent districts before Tiruppur district split; also `Uzhavar Sandhai` (farmer market) vs main regulated yard. | District-Split + Yard Type Ambiguity | `true` |
| `Tamil Nadu \| Kallakuruchi \| Kallakurichi(Uzhavar Sandhai )` | Existing `Kallakurichi` is registered under legacy parent district `VILLUPURAM`. | District-Split + Yard Type Ambiguity | `true` |
| `Madhya Pradesh \| Sehore \| Sehore`, `UP \| Pillibhit \| Pilibhit`, `UP \| Ayodhya \| Faizabad`, `Karnataka \| Bengaluru \| Bengaluru APMC` | Verified absent from the 2020–2025 CSV `markets` table (fuzzy match would falsely attach `Sehore` -> `Sehora (JABALPUR)` or `Raibareilly` -> `Bareilly`). Must remain quarantined while `allowNewMarkets: false`. | Unseen New Markets (Not Aliases) | `true` |
