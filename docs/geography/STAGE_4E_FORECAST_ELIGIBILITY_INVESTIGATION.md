# FASALYTICS Milestone 14.1 — Stage 4E: Forecast Eligibility Difference Investigation

**Status:** Disposable PostgreSQL 17 forensic comparison completed cleanly (`development & production DB untouched`, `active aliases untouched`, `migrations 0000–0010 untouched`, `disposable container destroyed`, `no Git commits/pushes`).

---

## 1. Executive Summary

- **Every single one of the `66` fewer recent Potato markets (`269 → 203`) is alias-caused** — zero markets failed due to non-alias data loss or loosened thresholds (`365d / 60% / 31d` unchanged across all runs):
  - **`38`** (`57.6%`): Held-back exact qualified-yard `APMC` strips (`market_tier1a_independent_1166 / hold_recheck_failed`, **100% recovered** by `Stage 4D + 137`).
  - **`26`** (`39.4%`): Held-back `Keralam` `Market` hubs (`market_tier1b_keralam_51`, pending explicit `Keralam -> 32 KERALA` owner confirmation).
  - **`1`** (`1.5%`): Held-back `Kathua (F&V)` (`market_tier1b_fv_25`, J&K — pending separate `(F&V)` review).
  - **`1`** (`1.5%`): Held-back `Rahata APMC` (`market_tier1a_mh_dep_12`, Maharashtra/Ahilyanagar — pending official MH district rename approval).
- **Subtle finding on total Potato count (`477 → 472`):** This is **not** `5 lost`. Exact set arithmetic is **`470` retained, `7` lost, and `2` gained** (`470 + 2 = 472`). Similarly, `Stage 4D + 137` gives **`475` retained, `2` lost, and `1` gained** (`475 + 1 = 476`).
- **Historical regime cutoffs revealed in the data:**
  - Across Gujarat, Haryana, Maharashtra, Odisha, Punjab, and Tamil Nadu `Uzhavar Sandhai` yards, OGD switched labels from `<Market>` to `<Market> APMC` around **`2025-11-04 / 2025-11-05`**.
  - Across Kerala, OGD switched labels from `Kerala|<District>|<Market> APMC` to `Keralam|<District>|<Market> Market` around **`2026-05-20 / 2026-05-21`**.
- **Recommended final alias set (proposal only — NOT activated):** **`Stage 4D + 137` exact qualified-yard `APMC` strips** (`8` core active state + `19` safe district + **`1,166`** independent Tier 1A market aliases = **`1,193` resolved**, zero identity failures, zero dual-yard or cross-district merges, `0` new markets). Keep `Keralam` (`51`), MH renames (`3` dist + `12` mkt), and `(F&V)` (`25`) as separate explicit owner approvals; keep all `188` exclusion guards, `14` deferred `src-district:*` labels, `Kanpur`, and `Gao` strictly quarantined.

---

## 2. Disposable PostgreSQL Validation Setup & Teardown

- **Disposable container:** `fasalytics-stage4e-77322b` (`id: 3b95e959a804`, `127.0.0.1:56897`, `postgres:17-alpine`)
- **Isolation:** `system_identifier: 7722741208819023912` ≠ dev `7697971194938445858`, `zeroOverlap: true` (no `fasalytics_pgdata` mount).
- **Backup restored:** Stage 4B custom-format dump (`SHA-256: 9b668a5d992bc29e8b78af09f04c100af2de1b5539ebdbf7bbcfb44a3344bcfb`), Migration `0010` applied inside disposable template DB, cloned via `CREATE DATABASE ... WITH TEMPLATE fasalytics` into 3 isolated DBs: `fasalytics_2d`, `fasalytics_4d`, and `fasalytics_4d_137`.
- **Temporary `+137` alias set:** Written only to OS temp directory (not the repository); asserted `promoted137Count === 137`.
- **Sync parameters:** `syncOgdDateRange` with `SECONDARY_OGD_RESOURCE_ID` (`35985678-0d79-46b4-9ed6-6f13308a1d24`), `2025-06-12..2026-12-22`, `Potato` / `Onion` / `Wheat`, `reuseCachedSnapshots: true`, `allowNewMarkets: false`.
- **Teardown:** `docker rm -f -v fasalytics-stage4e-77322b` -> `teardownConfirmed: true` (verified absent in `docker ps -a`).

---

## 3. Three-Way Comparison (`Stage 2D` vs `Stage 4D` vs `Stage 4D + 137`)

| Metric | Stage 2D Full Candidate | Stage 4D Ultra-Conservative | Stage 4D + 137 Qualified-Yard `APMC` |
| --- | ---: | ---: | ---: |
| `markets` (canonical) | `1,610` | `1,610` | `1,610` |
| `mandi_observations` (total) | `1,448,764` | `1,397,108` | `1,429,123` |
| `historical_mandi` (unchanged) | `735,461` | `735,461` | `735,461` |
| `recent_ogd_mandi` (accepted) | `713,303` | `661,647` | `693,662` |
| `observation_conflicts` | `32,191` | `24,440` | `28,108` |
| `ingestion_rejections` | `418,642` | `478,049` | `442,366` |
| **Potato** (`total` / `recent2026`) | `477` / `269` | `472` / `203` | **`476` / `241`** |
| **Onion** (`total` / `recent2026`) | `437` / `304` | `373` / `217` | **`418` / `271`** |
| **Wheat** (`total` / `recent2026`) | `186` / `186` | `184` / `184` | **`185` / `185`** |

### 3A. Exact Set Reconciliation (Gained / Lost / Retained vs Stage 2D)

| Commodity | Window | 2D | 4D | Retained | Lost | Gained | 4D+137 | Retained vs 2D | Lost vs 2D | Gained vs 2D | Recovered vs 4D |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Potato** | Total | `477` | `472` | `470` | `7` | `2` | `476` | `475` | `2` | `1` | `+4` |
| **Potato** | Recent (`>=2026-06-01`) | `269` | `203` | `203` | `66` | `0` | `241` | `241` | `28` | `0` | `+38` |
| **Onion** | Total | `437` | `373` | `373` | `64` | `0` | `418` | `418` | `19` | `0` | `+45` |
| **Onion** | Recent (`>=2026-06-01`) | `304` | `217` | `217` | `87` | `0` | `271` | `271` | `33` | `0` | `+54` |
| **Wheat** | Total | `186` | `184` | `184` | `2` | `0` | `185` | `185` | `1` | `0` | `+1` |
| **Wheat** | Recent (`>=2026-06-01`) | `186` | `184` | `184` | `2` | `0` | `185` | `185` | `1` | `0` | `+1` |

> **Transparency note on the `2` Potato markets gained in `4D` vs `2D` (`1` in `4D+137` vs `2D`):** `stage4e-report.json` captured the exact set-difference counts (`totalGained: 2`, `totalGainedVs2D: 1`), without persisting those two individual market IDs. Inspecting [`listForecastCandidateMarkets`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/forecast/repository.js#L178-L297) shows only two SQL mechanisms by which excluding an alias in `4D` can make a market *pass*: (1) **coverage dilution** — sparse post-cutoff rows with `<= 31d` gaps extend `span_days` faster than `observed_days`, pulling `coverage_ratio` below `0.60` under `2D`; or (2) **`unit_variants > 1`** introduced by held-back rows. No speculative market names are listed here.

---

## 4. Breakdown & Forensics of All `66` Fewer Recent Potato Markets

| Cause Category | Count | Share | Outcome in `4D` | Recovered by `+137`? | Justified Hold? |
| --- | ---: | ---: | --- | --- | --- |
| `market_tier1a_independent_1166` (137 exact qualified-yard `APMC` strips) | **38** | `57.6%` | `33` fell back to historical (`2024-09-10` or `2025-11-01..05`); `5` became ineligible (`obs_days < 365`) | **Yes (`38/38`)** | **Over-conservative:** exact qualified-to-qualified trailing `APMC` strip; `0` identity failures, no sibling merge |
| `market_tier1b_keralam_51` (pending `Keralam -> 32 KERALA`) | **26** | `39.4%` | `24` fell back to historical (`2026-05-18..21`); `2` became ineligible (`obs_days < 365`) | No (`0/26`) | **Procedural hold only:** `Keralam -> 32` is already active in `database/reference/aliases/state-aliases.csv` pending owner confirmation |
| `market_tier1b_fv_25` (`Kathua (F&V) -> Kathua`) | **1** | `1.5%` | Fell back to historical (`2026-05-21`) | No (`0/1`) | **Yes (keep separate):** maps qualified `(F&V)` label onto unqualified canonical `Kathua` market |
| `market_tier1a_mh_dep_12` (`Rahata APMC` under `Ahilyanagar`) | **1** | `1.5%` | Fell back to historical (`2026-05-13`) | No (`0/1`) | **Yes (pending MH rename approval):** requires `Ahilyanagar -> 466 AHMEDNAGAR` |
| **Total** | **66** | **`100.0%`** | **`59` fell back historical / `7` lost total** | **`38` recovered (`28` remain)** | **`0` non-alias eligibility failures** |

### 4A. Complete Market-by-Market Table (All `66` Lost Recent Potato Markets)

| # | Market | State | District | OGD Labels in `2D` | Held Candidate Alias (`category`) | `2D` Series (`obs / cov / gap / last`) | `4D` Outcome (`status / failed rule`) | `+137`? |
| ---: | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Ahmedabad(Chimanbhai Patal Market Vasana) | GUJARAT | src-district:ahmedabad | Ahmedabad(Chimanbhai Patal Market Vasana) / Ahmedabad(Chimanbhai Patal Market Vasana) APMC | Ahmedabad(Chimanbhai Patal Market Vasana) APMC (`market_tier1a_independent_1166`) | `959d` / `0.74` / `6d` / `2026-12-22` | hist `668d` / `0.7565` / `6d` / `2025-11-04` | Yes |
| 2 | Dahod(Veg. Market) | GUJARAT | src-district:dahod | Dahod(Veg. Market) / Dahod(Veg. Market) APMC | Dahod(Veg. Market) APMC (`market_tier1a_independent_1166`) | `1234d` / `0.9522` / `4d` / `2026-12-22` | hist `827d` / `0.9366` / `4d` / `2025-11-04` | Yes |
| 3 | Gondal(Veg.market Gondal) | GUJARAT | RAJKOT | Gondal(Veg.market Gondal) / Gondal(Veg.market Gondal) APMC | Gondal(Veg.market Gondal) APMC (`market_tier1a_independent_1166`) | `838d` / `0.8534` / `17d` / `2026-12-22` | hist `464d` / `0.814` / `17d` / `2025-11-05` | Yes |
| 4 | Khambhat(Veg Yard Khambhat) | GUJARAT | ANAND | Khambhat(Veg Yard Khambhat) / Khambhat(Veg Yard Khambhat) APMC | Khambhat(Veg Yard Khambhat) APMC (`market_tier1a_independent_1166`) | `671d` / `0.7522` / `5d` / `2026-12-21` | hist `366d` / `0.7625` / `5d` / `2025-11-04` | Yes |
| 5 | Nadiyad(Chaklasi) | GUJARAT | KHEDA | Nadiyad(Chaklasi) / Nadiyad(Chaklasi) APMC | Nadiyad(Chaklasi) APMC (`market_tier1a_independent_1166`) | `893d` / `0.8009` / `9d` / `2026-12-22` | hist `556d` / `0.7909` / `8d` / `2025-11-05` | Yes |
| 6 | Nadiyad(Piplag) | GUJARAT | KHEDA | Nadiyad(Piplag) / Nadiyad(Piplag) APMC | Nadiyad(Piplag) APMC (`market_tier1a_independent_1166`) | `888d` / `0.7964` / `9d` / `2026-12-22` | hist `550d` / `0.7824` / `8d` / `2025-11-05` | Yes |
| 7 | Rajkot(Veg.Sub Yard) | GUJARAT | RAJKOT | Rajkot(Veg.Sub Yard) / Rajkot(Veg.Sub Yard) APMC | Rajkot(Veg.Sub Yard) APMC (`market_tier1a_independent_1166`) | `1025d` / `0.7909` / `9d` / `2026-12-22` | hist `695d` / `0.7862` / `9d` / `2025-11-05` | Yes |
| 8 | Sonepat(Kharkhoda) | HARYANA | SONIPAT | Sonepat(Kharkhoda) / Sonepat(Kharkhoda) APMC | Sonepat(Kharkhoda) APMC (`market_tier1a_independent_1166`) | `406d` / `0.9144` / `3d` / `2026-08-19` | ineligible: `141d/157d`, `cov=0.8981`, `gap=3d`, `last=2025-11-05` (`obs_days=141<365`) | Yes |
| 9 | Tohana(New Veg Market) | HARYANA | FATEHABAD | Tohana(New Veg Market) / Tohana(New Veg Market) APMC | Tohana(New Veg Market) APMC (`market_tier1a_independent_1166`) | `941d` / `0.7306` / `13d` / `2026-12-22` | hist `652d` / `0.7451` / `13d` / `2025-11-04` | Yes |
| 10 | Kathua | JAMMU AND KASHMIR | KATHUA | Kathua / Kathua (F&V) / Kathua APMC | Kathua (F&V) (`market_tier1b_fv_25`) | `940d` / `0.7259` / `17d` / `2026-12-21` | hist `779d` / `0.7206` / `17d` / `2026-05-21` | No |
| 11 | Aluva | KERALA | ERNAKULAM | Aluva / Aluva APMC / Aluva Market | Aluva Market (`market_tier1b_keralam_51`) | `925d` / `0.7143` / `6d` / `2026-12-21` | hist `772d` / `0.7142` / `6d` / `2026-05-21` | No |
| 12 | Anchal | KERALA | KOLLAM | Anchal / Anchal APMC / Anchal Market | Anchal Market (`market_tier1b_keralam_51`) | `1073d` / `0.8292` / `15d` / `2026-12-20` | hist `892d` / `0.8252` / `15d` / `2026-05-21` | No |
| 13 | Angamaly | KERALA | ERNAKULAM | Angamaly / Angamaly APMC / Angamaly Market | Angamaly Market (`market_tier1b_keralam_51`) | `884d` / `0.6821` / `22d` / `2026-12-22` | hist `727d` / `0.6725` / `22d` / `2026-05-21` | No |
| 14 | Aralamoodu | KERALA | THIRUVANANTHAPURAM | Aralamoodu / Aralamoodu APMC / Aralamoodu Market | Aralamoodu Market (`market_tier1b_keralam_51`) | `1067d` / `0.8233` / `9d` / `2026-12-22` | hist `886d` / `0.8204` / `9d` / `2026-05-20` | No |
| 15 | Balarampuram | KERALA | THIRUVANANTHAPURAM | Balarampuram / Balarampuram APMC / Balarampuram Market | Balarampuram Market (`market_tier1b_keralam_51`) | `531d` / `0.6941` / `21d` / `2026-12-20` | hist `380d` / `0.6897` / `21d` / `2026-05-20` | No |
| 16 | Chengannur | KERALA | ALAPPUZHA | Chengannur / Chengannur APMC / Chengannur Market | Chengannur Market (`market_tier1b_keralam_51`) | `872d` / `0.6728` / `9d` / `2026-12-22` | hist `735d` / `0.6799` / `9d` / `2026-05-21` | No |
| 17 | Ettumanoor | KERALA | KOTTAYAM | Ettumanoor / Ettumanoor APMC / Ettumanoor Market | Ettumanoor Market (`market_tier1b_keralam_51`) | `809d` / `0.6242` / `17d` / `2026-12-22` | hist `685d` / `0.6343` / `17d` / `2026-05-20` | No |
| 18 | Kanjirappally | KERALA | KOTTAYAM | Kanjirappally / Kanjirappally APMC / Kanjirappally Market | Kanjirappally Market (`market_tier1b_keralam_51`) | `1019d` / `0.7869` / `10d` / `2026-12-21` | hist `871d` / `0.8065` / `10d` / `2026-05-20` | No |
| 19 | Kayamkulam | KERALA | ALAPPUZHA | Kayamkulam / Kayamkulam APMC / Kayamkulam Market | Kayamkulam Market (`market_tier1b_keralam_51`) | `1218d` / `0.9398` / `4d` / `2026-12-22` | hist `1016d` / `0.9399` / `4d` / `2026-05-21` | No |
| 20 | Koduvayoor | KERALA | src-district:palakad | Koduvayoor / Koduvayoor APMC / Koduvayoor Market | Koduvayoor Market (`market_tier1b_keralam_51`) | `516d` / `0.9231` / `4d` / `2026-12-22` | ineligible: `327d/343d`, `cov=0.9534`, `gap=4d`, `last=2026-05-20` (`obs_days=327<365`) | No |
| 21 | Kollengode | KERALA | src-district:palakad | Kollengode / Kollengode APMC / Kollengode Market | Kollengode Market (`market_tier1b_keralam_51`) | `398d` / `0.7133` / `7d` / `2026-12-21` | ineligible: `243d/344d`, `cov=0.7064`, `gap=6d`, `last=2026-05-21` (`obs_days=243<365`) | No |
| 22 | Kothamangalam | KERALA | ERNAKULAM | Kothamangalam / Kothamangalam APMC / Kothamangalam Market | Kothamangalam Market (`market_tier1b_keralam_51`) | `893d` / `0.6896` / `6d` / `2026-12-21` | hist `776d` / `0.7185` / `6d` / `2026-05-20` | No |
| 23 | Kottakkal | KERALA | MALAPPURAM | Kottakkal / Kottakkal APMC / Kottakkal Market | Kottakkal Market (`market_tier1b_keralam_51`) | `542d` / `0.6514` / `13d` / `2026-12-21` | hist `444d` / `0.722` / `11d` / `2026-05-18` | No |
| 24 | Kottarakkara | KERALA | KOLLAM | Kottarakkara / Kottarakkara APMC / Kottarakkara Market | Kottarakkara Market (`market_tier1b_keralam_51`) | `814d` / `0.6672` / `8d` / `2026-10-07` | hist `714d` / `0.6611` / `8d` / `2026-05-20` | No |
| 25 | Kottayam | KERALA | KOTTAYAM | Kottayam / Kottayam APMC / Kottayam Market | Kottayam Market (`market_tier1b_keralam_51`) | `807d` / `0.6227` / `8d` / `2026-12-22` | hist `685d` / `0.6337` / `8d` / `2026-05-21` | No |
| 26 | Manjeri | KERALA | MALAPPURAM | Manjeri / Manjeri APMC / Manjeri Market | Manjeri Market (`market_tier1b_keralam_51`) | `881d` / `0.6808` / `9d` / `2026-12-20` | hist `692d` / `0.6401` / `9d` / `2026-05-21` | No |
| 27 | North Paravur | KERALA | ERNAKULAM | North Paravur / North Paravur APMC / North Paravur Market | North Paravur Market (`market_tier1b_keralam_51`) | `834d` / `0.7548` / `14d` / `2026-12-21` | hist `672d` / `0.7542` / `14d` / `2026-05-21` | No |
| 28 | Pala | KERALA | KOTTAYAM | Pala / Pala APMC / Pala Market | Pala Market (`market_tier1b_keralam_51`) | `886d` / `0.6852` / `10d` / `2026-12-21` | hist `732d` / `0.6784` / `10d` / `2026-05-21` | No |
| 29 | Parappanangadi | KERALA | MALAPPURAM | Parappanangadi / Parappanangadi APMC / Parappanangadi Market | Parappanangadi Market (`market_tier1b_keralam_51`) | `609d` / `0.8013` / `5d` / `2026-12-21` | hist `455d` / `0.8333` / `5d` / `2026-05-21` | No |
| 30 | Perumbavoor | KERALA | ERNAKULAM | Perumbavoor / Perumbavoor APMC / Perumbavoor Market | Perumbavoor Market (`market_tier1b_keralam_51`) | `1022d` / `0.7892` / `9d` / `2026-12-21` | hist `869d` / `0.8046` / `9d` / `2026-05-20` | No |
| 31 | Taliparamba | KERALA | KANNUR | Taliparamba / Taliparamba APMC / Taliparamba Market | Taliparamba Market (`market_tier1b_keralam_51`) | `815d` / `0.9025` / `5d` / `2026-12-22` | hist `624d` / `0.907` / `5d` / `2026-05-21` | No |
| 32 | Thalasserry | KERALA | KANNUR | Thalasserry / Thalasserry APMC / Thalasserry Market | Thalasserry Market (`market_tier1b_keralam_51`) | `822d` / `0.9405` / `6d` / `2026-12-22` | hist `626d` / `0.9514` / `6d` / `2026-05-20` | No |
| 33 | Thalayolaparambu | KERALA | KOTTAYAM | Thalayolaparambu / Thalayolaparambu APMC / Thalayolaparambu Market | Thalayolaparambu Market (`market_tier1b_keralam_51`) | `911d` / `0.7029` / `9d` / `2026-12-22` | hist `767d` / `0.7102` / `9d` / `2026-05-20` | No |
| 34 | Thrippunithura | KERALA | ERNAKULAM | Thrippunithura / Thrippunithura APMC / Thrippunithura Market | Thrippunithura Market (`market_tier1b_keralam_51`) | `972d` / `0.7506` / `5d` / `2026-12-21` | hist `810d` / `0.7493` / `5d` / `2026-05-21` | No |
| 35 | Vamanapuram | KERALA | THIRUVANANTHAPURAM | Vamanapuram / Vamanapuram APMC / Vamanapuram Market | Vamanapuram Market (`market_tier1b_keralam_51`) | `835d` / `0.6478` / `13d` / `2026-12-16` | hist `691d` / `0.641` / `13d` / `2026-05-19` | No |
| 36 | Vandiperiyar | KERALA | IDUKKI | Vandiperiyar / Vandiperiyar APMC / Vandiperiyar Market | Vandiperiyar Market (`market_tier1b_keralam_51`) | `1019d` / `0.7869` / `9d` / `2026-12-21` | hist `864d` / `0.8007` / `9d` / `2026-05-19` | No |
| 37 | Pune(Khadiki) | MAHARASHTRA | PUNE | Pune(Khadiki) / Pune(Khadiki) APMC | Pune(Khadiki) APMC (`market_tier1a_independent_1166`) | `1016d` / `0.784` / `8d` / `2026-12-22` | hist `700d` / `0.7946` / `6d` / `2025-11-02` | Yes |
| 38 | Pune(Manjri) | MAHARASHTRA | PUNE | Pune(Manjri) / Pune(Manjri) APMC | Pune(Manjri) APMC (`market_tier1a_independent_1166`) | `1177d` / `0.9082` / `5d` / `2026-12-22` | hist `780d` / `0.8844` / `5d` / `2025-11-03` | Yes |
| 39 | Pune(Moshi) | MAHARASHTRA | PUNE | Pune(Moshi) / Pune(Moshi) APMC | Pune(Moshi) APMC (`market_tier1a_independent_1166`) | `1058d` / `0.8164` / `4d` / `2026-12-22` | hist `720d` / `0.8154` / `4d` / `2025-11-04` | Yes |
| 40 | Rahata | MAHARASHTRA | AHMEDNAGAR | Rahata APMC / Rahata / Rahata APMC | Rahata APMC (`market_tier1a_mh_dep_12`) | `896d` / `0.7561` / `11d` / `2026-09-02` | hist `818d` / `0.7623` / `11d` / `2026-05-13` | No |
| 41 | Bargarh(Barapalli) | ODISHA | BARGARH | Bargarh(Barapalli) / Bargarh(Barapalli) APMC | Bargarh(Barapalli) APMC (`market_tier1a_independent_1166`) | `1027d` / `0.7955` / `18d` / `2026-12-17` | hist `830d` / `0.94` / `4d` / `2025-11-04` | Yes |
| 42 | Garh Shankar(Mahalpur) | PUNJAB | HOSHIARPUR | Garh Shankar(Mahalpur) / Garh Shankar(Mahalpur) APMC | Garh Shankar(Mahalpur) APMC (`market_tier1a_independent_1166`) | `887d` / `0.6844` / `14d` / `2026-12-22` | hist `602d` / `0.681` / `14d` / `2025-11-05` | Yes |
| 43 | Udaipur (F&V) | RAJASTHAN | UDAIPUR | Udaipur (F&V) / Udaipur (F&V) APMC | Udaipur (F&V) APMC (`market_tier1a_independent_1166`) | `593d` / `0.7762` / `14d` / `2026-12-21` | hist `378d` / `0.8164` / `6d` / `2024-09-10` | Yes |
| 44 | Chidambaram(Uzhavar Sandhai ) | TAMIL NADU | CUDDALORE | Chidambaram(Uzhavar Sandhai ) / Chidambaram(Uzhavar Sandhai ) APMC | Chidambaram(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `759d` / `0.8567` / `10d` / `2026-12-22` | ineligible: `293d/297d`, `cov=0.9865`, `gap=3d`, `last=2026-12-22` (`obs_days=293<365`) | Yes |
| 45 | Cuddalore(Uzhavar Sandhai ) | TAMIL NADU | CUDDALORE | Cuddalore(Uzhavar Sandhai ) / Cuddalore(Uzhavar Sandhai ) APMC | Cuddalore(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `868d` / `0.9753` / `3d` / `2026-12-22` | hist `458d` / `0.9602` / `3d` / `2025-11-04` | Yes |
| 46 | Denkanikottai(Uzhavar Sandhai ) | TAMIL NADU | KRISHNAGIRI | Denkanikottai(Uzhavar Sandhai ) / Denkanikottai(Uzhavar Sandhai ) APMC | Denkanikottai(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `866d` / `0.973` / `3d` / `2026-12-22` | hist `457d` / `0.9581` / `3d` / `2025-11-04` | Yes |
| 47 | Devakottai (Uzhavar Sandhai ) | TAMIL NADU | SIVAGANGA | Devakottai (Uzhavar Sandhai ) / Devakottai (Uzhavar Sandhai ) APMC | Devakottai (Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `393d` / `0.9609` / `3d` / `2026-10-12` | ineligible: `225d/226d`, `cov=0.9956`, `gap=2d`, `last=2026-10-12` (`obs_days=225<365`) | Yes |
| 48 | Dindigul(Uzhavar Sandhai ) | TAMIL NADU | DINDIGUL | Dindigul(Uzhavar Sandhai ) / Dindigul(Uzhavar Sandhai ) APMC | Dindigul(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `754d` / `0.8472` / `27d` / `2026-12-22` | hist `408d` / `0.8608` / `9d` / `2025-11-01` | Yes |
| 49 | Gobichettipalayam(Uzhavar Sandhai ) | TAMIL NADU | ERODE | Gobichettipalayam(Uzhavar Sandhai ) / Gobichettipalayam(Uzhavar Sandhai ) APMC | Gobichettipalayam(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `788d` / `0.8854` / `17d` / `2026-12-22` | hist `432d` / `0.9057` / `5d` / `2025-11-04` | Yes |
| 50 | Gudiyatham(Uzhavar Sandhai ) | TAMIL NADU | VELLORE | Gudiyatham(Uzhavar Sandhai ) / Gudiyatham(Uzhavar Sandhai ) APMC | Gudiyatham(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `861d` / `0.9674` / `3d` / `2026-12-22` | hist `457d` / `0.9581` / `3d` / `2025-11-04` | Yes |
| 51 | Hosur(Uzhavar Sandhai ) | TAMIL NADU | KRISHNAGIRI | Hosur(Uzhavar Sandhai ) / Hosur(Uzhavar Sandhai ) APMC | Hosur(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `419d` / `0.8693` / `24d` / `2026-12-22` | ineligible: `294d/297d`, `cov=0.9899`, `gap=3d`, `last=2026-12-22` (`obs_days=294<365`) | Yes |
| 52 | Karaikudi(Uzhavar Sandhai ) | TAMIL NADU | SIVAGANGA | Karaikudi(Uzhavar Sandhai ) / Karaikudi(Uzhavar Sandhai ) APMC | Karaikudi(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `651d` / `0.7949` / `20d` / `2026-10-12` | hist `376d` / `0.7883` / `20d` / `2025-11-04` | Yes |
| 53 | Krishnagiri(Uzhavar Sandhai ) | TAMIL NADU | KRISHNAGIRI | Krishnagiri(Uzhavar Sandhai ) / Krishnagiri(Uzhavar Sandhai ) APMC | Krishnagiri(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `867d` / `0.9742` / `3d` / `2026-12-22` | hist `458d` / `0.9602` / `3d` / `2025-11-04` | Yes |
| 54 | Kumbakonam (Uzhavar Sandhai ) | TAMIL NADU | THANJAVUR | Kumbakonam (Uzhavar Sandhai ) / Kumbakonam (Uzhavar Sandhai ) APMC | Kumbakonam (Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `866d` / `0.973` / `3d` / `2026-12-22` | hist `457d` / `0.9581` / `3d` / `2025-11-04` | Yes |
| 55 | Panruti(Uzhavar Sandhai ) | TAMIL NADU | CUDDALORE | Panruti(Uzhavar Sandhai ) / Panruti(Uzhavar Sandhai ) APMC | Panruti(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `813d` / `0.9135` / `9d` / `2026-12-22` | hist `407d` / `0.8532` / `9d` / `2025-11-04` | Yes |
| 56 | Papanasam(Uzhavar Sandhai ) | TAMIL NADU | THANJAVUR | Papanasam(Uzhavar Sandhai ) / Papanasam(Uzhavar Sandhai ) APMC | Papanasam(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `862d` / `0.9685` / `3d` / `2026-12-22` | hist `458d` / `0.9602` / `3d` / `2025-11-04` | Yes |
| 57 | Pattukottai(Uzhavar Sandhai ) | TAMIL NADU | THANJAVUR | Pattukottai(Uzhavar Sandhai ) / Pattukottai(Uzhavar Sandhai ) APMC | Pattukottai(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `854d` / `0.9596` / `4d` / `2026-12-22` | hist `444d` / `0.9308` / `4d` / `2025-11-04` | Yes |
| 58 | Pennagaram(Uzhavar Sandhai ) | TAMIL NADU | DHARMAPURI | Pennagaram(Uzhavar Sandhai ) / Pennagaram(Uzhavar Sandhai ) APMC | Pennagaram(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `845d` / `0.9494` / `13d` / `2026-12-22` | hist `456d` / `0.956` / `4d` / `2025-11-04` | Yes |
| 59 | Perundurai(Uzhavar Sandhai ) | TAMIL NADU | ERODE | Perundurai(Uzhavar Sandhai ) / Perundurai(Uzhavar Sandhai ) APMC | Perundurai(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `829d` / `0.9315` / `5d` / `2026-12-22` | hist `439d` / `0.9203` / `5d` / `2025-11-04` | Yes |
| 60 | Pollachi(Uzhavar Sandhai ) | TAMIL NADU | COIMBATORE | Pollachi(Uzhavar Sandhai ) / Pollachi(Uzhavar Sandhai ) APMC | Pollachi(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `837d` / `0.9404` / `6d` / `2026-12-22` | hist `428d` / `0.8973` / `6d` / `2025-11-04` | Yes |
| 61 | Ramanathapuram(Uzhavar Sandhai ) | TAMIL NADU | RAMANATHAPURAM | Ramanathapuram(Uzhavar Sandhai ) / Ramanathapuram(Uzhavar Sandhai ) APMC | Ramanathapuram(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `371d` / `0.9071` / `12d` / `2026-12-22` | ineligible: `295d/297d`, `cov=0.9933`, `gap=2d`, `last=2026-12-22` (`obs_days=295<365`) | Yes |
| 62 | Sathur(Uzhavar Sandhai ) | TAMIL NADU | VIRUDHUNAGAR | Sathur(Uzhavar Sandhai ) / Sathur(Uzhavar Sandhai ) APMC | Sathur(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `866d` / `0.973` / `3d` / `2026-12-22` | hist `458d` / `0.9602` / `3d` / `2025-11-04` | Yes |
| 63 | Sirkali(Uzhavar Sandhai ) | TAMIL NADU | NAGAPATTINAM | Sirkali(Uzhavar Sandhai ) / Sirkali(Uzhavar Sandhai ) APMC | Sirkali(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `781d` / `0.9513` / `11d` / `2026-10-14` | hist `439d` / `0.9203` / `11d` / `2025-11-04` | Yes |
| 64 | Sulur(Uzhavar Sandhai ) | TAMIL NADU | COIMBATORE | Sulur(Uzhavar Sandhai ) / Sulur(Uzhavar Sandhai ) APMC | Sulur(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `788d` / `0.8854` / `5d` / `2026-12-22` | hist `423d` / `0.8868` / `5d` / `2025-11-04` | Yes |
| 65 | Thalavadi(Uzhavar Sandhai ) | TAMIL NADU | ERODE | Thalavadi(Uzhavar Sandhai ) / Thalavadi(Uzhavar Sandhai ) APMC | Thalavadi(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `850d` / `0.9551` / `8d` / `2026-12-22` | hist `440d` / `0.9224` / `8d` / `2025-11-04` | Yes |
| 66 | Virudhunagar(Uzhavar Sandhai ) | TAMIL NADU | VIRUDHUNAGAR | Virudhunagar(Uzhavar Sandhai ) / Virudhunagar(Uzhavar Sandhai ) APMC | Virudhunagar(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `812d` / `0.9124` / `4d` / `2026-12-22` | hist `456d` / `0.956` / `3d` / `2025-11-04` | Yes |

---

## 5. Lost Total Potato Markets (`7`), Onion (`87`), and Wheat (`2`)

### 5A. All `7` Lost Total Potato Markets (`4D` vs `2D`)

| # | Market | State | District | Held Alias & Category | `2D` (`obs / cov / gap / last`) | `4D` Latest Regime (`failed rule`) | Recovered by `+137`? |
| ---: | --- | --- | --- | --- | --- | --- | --- |
| 1 | Sonepat(Kharkhoda) | HARYANA | SONIPAT | Sonepat(Kharkhoda) APMC (`market_tier1a_independent_1166`) | `406d` / `0.9144` / `3d` / `2026-08-19` | `141d/157d`, `cov=0.8981`, `gap=3d`, `last=2025-11-05` (`obs_days=141<365`) | Yes |
| 2 | Koduvayoor | KERALA | src-district:palakad | Koduvayoor Market (`market_tier1b_keralam_51`) | `516d` / `0.9231` / `4d` / `2026-12-22` | `327d/343d`, `cov=0.9534`, `gap=4d`, `last=2026-05-20` (`obs_days=327<365`) | No |
| 3 | Kollengode | KERALA | src-district:palakad | Kollengode Market (`market_tier1b_keralam_51`) | `398d` / `0.7133` / `7d` / `2026-12-21` | `243d/344d`, `cov=0.7064`, `gap=6d`, `last=2026-05-21` (`obs_days=243<365`) | No |
| 4 | Chidambaram(Uzhavar Sandhai ) | TAMIL NADU | CUDDALORE | Chidambaram(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `759d` / `0.8567` / `10d` / `2026-12-22` | `293d/297d`, `cov=0.9865`, `gap=3d`, `last=2026-12-22` (`obs_days=293<365`) | Yes |
| 5 | Devakottai (Uzhavar Sandhai ) | TAMIL NADU | SIVAGANGA | Devakottai (Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `393d` / `0.9609` / `3d` / `2026-10-12` | `225d/226d`, `cov=0.9956`, `gap=2d`, `last=2026-10-12` (`obs_days=225<365`) | Yes |
| 6 | Hosur(Uzhavar Sandhai ) | TAMIL NADU | KRISHNAGIRI | Hosur(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `419d` / `0.8693` / `24d` / `2026-12-22` | `294d/297d`, `cov=0.9899`, `gap=3d`, `last=2026-12-22` (`obs_days=294<365`) | Yes |
| 7 | Ramanathapuram(Uzhavar Sandhai ) | TAMIL NADU | RAMANATHAPURAM | Ramanathapuram(Uzhavar Sandhai ) APMC (`market_tier1a_independent_1166`) | `371d` / `0.9071` / `12d` / `2026-12-22` | `295d/297d`, `cov=0.9933`, `gap=2d`, `last=2026-12-22` (`obs_days=295<365`) | Yes |

### 5B. Onion Differences (`304 → 217` Recent; `437 → 373` Total)

| Cause Category | `lost_total` | `fell_back_historical` | Total Recent Lost | Notes |
| --- | ---: | ---: | ---: | --- |
| `market_tier1a_independent_1166` (`+137` exact qualified-yard `APMC`) | `45` | `9` | **`54`** | **100% recovered** by `Stage 4D + 137` (`373 → 418` total, `217 → 271` recent) |
| `market_tier1b_keralam_51` (`Keralam` `Market`) | `17` | `13` | **`30`** | Pending explicit `Keralam -> 32 KERALA` owner confirmation |
| `market_tier1a_mh_dep_12` (MH official district rename) | `2` | `0` | **`2`** | `Kopargaon` (`last2D=2026-09-02`) and `Sangamner` (`last2D=2026-09-02`) under `Ahilyanagar` |
| `market_tier1b_fv_25` (`(F&V)` review) | `0` | `1` | **`1`** | `Kathua` (`last2D=2026-12-21`, `last4D=2024-12-06`) |
| **Total** | **`64`** | **`23`** | **`87`** | **`0` non-alias eligibility failures** |

### 5C. Wheat Differences (`186 → 184` Total & Recent)

| Market | State | District | Held Alias(es) in Stage 4D Register | `lastDate2D` | `lastDate4D` | `+137` Outcome |
| --- | --- | --- | --- | --- | --- | --- |
| `Lasalgaon(Niphad)` | MAHARASHTRA | NASHIK | `Lasalgaon(Niphad) APMC` (`market_tier1a_independent_1166 / hold_recheck_failed`, `sibs=3`) | `2026-12-22` | `null` | **Recovered** (`184 → 185`) |
| `Shevgaon(Bodhegaon)` | MAHARASHTRA | AHMEDNAGAR | `Shevgaon(Bodhegaon) APMC` under `Ahmednagar` (`hold_recheck_failed`, `sibs=2`) **and** `Ahilyanagar` (`hold_pending_mh_rename`) | `2026-12-22` | `null` | Still requires `Ahilyanagar` MH rename (`185` vs `186`) |

---

## 6. Safe Recovery Evaluation (No Auto-Promotion Performed)

| Candidate Group | Count | State Distribution | Identity Safety Evidence | Recommendation |
| --- | ---: | --- | --- | --- |
| **Exact qualified-yard `APMC` strips** (`hold_recheck_failed`) | **`137`** | `MP: 40`, `TN: 37`, `MH: 26`, `RJ: 9`, `GJ: 8`, `PB: 6`, `HR: 4`, `OD: 4`, `UP: 2`, `KA: 1` | **`0` identity failures** (`state=true, dist=true, exact=true, core=true` on all `137/137`). Exact trailing `APMC` strip onto matching yard-qualified canonical markets (e.g. `Indore(F&V) APMC -> Indore(F&V)`, `Jabalpur(F&V) APMC -> Jabalpur(F&V)`, `Chidambaram(Uzhavar Sandhai ) APMC -> Chidambaram(Uzhavar Sandhai )`). Zero sibling merges, zero dual-yard guards touched, `0` new markets (`1,610`), `historical_mandi` unchanged (`735,461`). Recovers **`+32,015` obs**, **`+38` recent Potato**, **`+54` recent Onion**, **`+1` Wheat**. | **Include in final recommended alias set** |
| **`Keralam -> 32 KERALA` + `51` Tier 1B `Market` rows** | `1 + 51` | `Keralam: 51` | All `51` depend on `Keralam -> 32 KERALA` (note: `database/reference/aliases/state-aliases.csv` *already* has `Keralam -> 32` as `resolved` with an "owner to confirm" note). Unlocks `+26` recent Potato & `+30` recent Onion. | **Hold pending explicit owner confirmation** (confirm `Keralam -> 32` or roll it back from active `state-aliases.csv`) |
| **Maharashtra official district renames + `12` MH-dependent `APMC` rows** | `3 + 12` | `Maharashtra: 12` (`Ahilyanagar`) | Covers `Rahata`, `Sangamner`, `Kopargaon`, `Shevgaon(Bodhegaon)`, etc. Unlocks `+1` recent Potato, `+2` Onion, `+1` Wheat. | **Hold for separate MH official-rename sign-off** |
| **Tier 1B `(F&V) APMC` / `(F&V)` rows** | `25` | `MP: 23`, `J&K: 2` | Example: `Kathua (F&V)` maps a yard-qualified label onto unqualified canonical `Kathua`. Risk of conflating yard scope without explicit domain confirmation. | **Hold for separate domain review** |
| **Explicit exclusion guards (`93` dual-yard + `41` `(F&V)`/grain/sub-yard + `54` cross-district/collision)** | `188` | Multi-state | Protects `Indore APMC`, `Mandsaur APMC`, `Ujjain APMC`, `Shajapur APMC`, `Ratlam APMC`, `Rahuri APMC`, `Karera(F&V) APMC`, `Barwala(Hisar)`, etc. | **Keep permanently quarantined** |
| **Deferred `src-district:*` (`14`), `Kanpur` (`1`), `Gao` (`1`)** | `16` | Multi-state | Legacy `district_id = NULL` markets, split-block ambiguity, unverified state label. | **Keep strictly quarantined** |

---

## 7. Recommended Final Alias Set & Next Implementation Sequence

### Recommended Final Alias Set (Initial Activation Scope)

1. **State aliases (`8` core active):** Keep the `8` established state aliases (`Chattisgarh`, `Orissa`, `Tamilnadu`, `Uttrakhand`, `Jammu & Kashmir`, `NCT of Delhi`, `Pondicherry`, `Andaman and Nicobar`). Explicitly decide whether to **confirm** `Keralam -> 32 KERALA` (which would also unlock the `51` Kerala `Market` rows) or mark it `unresolved`. Keep `Gao` quarantined.
2. **District aliases (`19` safe):** Promote the `19` conflict-free spelling/synonym/Punjab-rename district aliases. Keep `3` MH renames separate, `14` `src-district:*` deferred, and `Kanpur` quarantined.
3. **Market aliases (`1,166` independent Tier 1A):** Promote `1,029` unqualified unique `APMC` + **`137`** exact qualified-yard `APMC` strips (`0` identity failures, `0` dual-yard merges). Keep `51` `Keralam`, `12` MH-dependent, `25` `(F&V)`, and all `188` exclusion guards held/quarantined.

**Expected post-backfill baseline (verified in disposable PG `fasalytics_4d_137`):**
- `markets`: **`1,610`** (`0` created)
- `historical_mandi`: **`735,461`** (unchanged)
- `mandi_observations`: **`1,429,123`** (`+693,350` over pre-backfill dev)
- `observation_conflicts`: **`28,108`** (served via unified Stage 3B exact median policy)
- Forecast eligibility (`365d / 60% / 31d`): **Potato `476 / 241` recent**, **Onion `418 / 271` recent**, **Wheat `185 / 185` recent**.

### Recommended Next Implementation Sequence

1. **Owner decision gate:** Approve `1,166` Tier 1A + `19` district scope, and issue separate yes/no on (a) `Keralam -> 32` (`+51` markets), (b) `3` MH official district renames (`+12` markets), and (c) `25` `(F&V)` single-yard markets.
2. **Stage 5A (Active Alias Promotion & Fresh Pre-Backfill Backup):** Copy only the explicitly approved CSV rows into `database/reference/aliases/` (leaving Stage 2D/4D reference folders intact), verify via resolver dry-run and unit tests, and take a fresh pre-backfill dump checksum.
3. **Stage 5B (Controlled Development Backfill):** Run `syncOgdDateRange` (`SECONDARY_OGD_RESOURCE_ID`, `reuseCachedSnapshots: true`, `allowNewMarkets: false`, `Potato`/`Onion`/`Wheat` `2025-06-12..2026-12-22`) against `localhost:5433/fasalytics`, verify `db:verify`, row/digest checks, historical immutability (`735,461`), and idempotency rerun (`0` added).
4. **Stage 5C (Rolling 3-Day Daily Sync & UI/Forecast Smoke):** Configure Secondary OGD rolling 3-day catch-up workflow (dry-run first, schedule separately authorized) and confirm live API + Forecast/Dashboard UI cutoffs.
5. **Future geography phase (separate):** Resolve `14` `src-district:*` legacy markets via a dedicated migration, review `Kanpur` split-block policy, and evaluate `Tomato`/`Rice` independently.

---

## 8. Unchanged State Confirmation

- **Development DB (`localhost:5433/fasalytics`, read-only `db:inspect`):** `serverVersion: 17.11`, `migrationsApplied: 11` (`latestMigrationCreatedAt: 1798052586621`), `tableCount: 30`, `rowCountsDigest: ef4eada40a670155`, `privilegesDigest: 7efd7b285ed94e21`, `activeNonIdleSessions: 0` — **untouched**.
- **Active aliases (`database/reference/aliases/`):** Only `state-aliases.csv` and `district-aliases.csv` present; no active `market-aliases.csv` — **untouched**.
- **Migrations (`database/migrations/`):** `0000`–`0010` — **untouched**.
- **Disposable container (`fasalytics-stage4e-77322b`):** Removed (`teardownConfirmed: true`); confirmed absent in `docker ps -a`.
- **Existing dev containers (`fasalytics-db`, `fasalytics-api`, `fasalytics-intelligence`, `fasalytics-web`):** All running healthy — **not restarted or rebuilt**.
- **Production, backups, snapshots, and Git:** Untouched (no commits, pushes, merges, or deletions).

**STOPPING for owner review.** No aliases have been activated and no development database writes have been executed.
