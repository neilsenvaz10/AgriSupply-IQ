# FASALYTICS — Compare Mandis Implementation Plan

**Status:** Plan only (`Preview` badge remains on `/compare` until end-to-end tests pass). Builds directly on the existing unified daily representative-price logic ([`representativePrice.js`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/api/src/market/representativePrice.js)) and the narrow two-mandi comparison already working on [`DashboardPage.jsx`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/apps/web/src/pages/DashboardPage.jsx).

---

## 1. Product Goal & Strict Honesty Rules

Help farmers compare **2 to 5 real mandis** for a single commodity using verified, comparable prices and observation dates — **without inventing distances, travel times, transport charges, market fees, or live prices**.

- **Same commodity & compatible unit only** (`INR/quintal`; mixed units/bases are refused transparently).
- **Unified price basis:** Every mandi uses the exact same causal daily median (`representative_modal_price`), quote count, `min`/`max`, and `>20%` dispersion flag served by `/mandi-prices/summary` and `/mandi-prices/latest`.
- **Optional farmer-entered costs only:** Farmers may enter optional `Transport cost (INR/qtl)` and `Market / handling fees (INR/qtl)` per mandi (empty by default — never pre-filled with guesses). Display `"Estimated gross minus entered costs (fees/spoilage not included unless entered)"`.
- **Date & freshness transparency:** Show each mandi's **own** observation date, days behind the newest selected mandi, and a visible caution banner when dates differ by **more than 3 days** (`"These prices are from different reporting days"`). Mandis with no quote in the last 60 days show `"No recent price"`, never `₹0`.
- **Historical vs. forecast separation:** Historical daily medians are clearly labeled `"Historical government daily report (not live)"`. Any optional 1/3/7-day forecast badge appears in a **separate column/section** labeled as a statistical estimate with its **whole-INR 80% uncertainty range** and cutoff date — never blended into gross price or net ranking.

---

## 2. API Work (`apps/api`)

1. **Endpoint:** Add `GET /api/v1/mandi-prices/compare` (read-only `fasalytics_app`, reusing existing `representativePrice.js` SQL helpers — **no database migration required**).
   - Query params: `commodity_id` (required UUID), `market_ids` (comma-separated, `2..5` unique UUIDs), optional `as_of_date`.
   - Response per mandi:
     - `market` (`id`, `name`, `state`, `district`, `district_status`, `verification_status`)
     - `latest_price` (`observed_date`, `representative_modal_price`, `min_price`, `max_price`, `quote_count`, `spread_pct`, `high_intraday_dispersion`, `price_currency`, `price_unit`, `unit_basis`, `days_behind_newest`, `stale_over_60d`)
     - `freshness` (`is_live: false`, `source_code`, `is_historical_snapshot`)
     - `forecast_summary` (optional `available` / `unavailable`, `cutoff_date`, `horizon_days: 7`, `point_price`, `lower_price`, `upper_price`, `reason` — kept strictly separate from historical `latest_price`)
   - Top-level `comparison`: `unit_compatible`, `date_span_days`, `dates_differ_over_3d`, `price_spread_inr`, `price_spread_pct`.
2. **Security & Contract:**
   - Reuse existing public rate limiter (`300/min`), strict UUID/count validation (`400 INVALID_PARAMETER`), `Cache-Control: private, max-age=60`, uniform `{ error: { code, message, requestId } }`.
   - Update [`docs/api/express.openapi.json`](file:///c:/Users/DELL/Desktop/AgriSupply-IQ/docs/api/express.openapi.json) and contract tests.
   - Zero new DB permissions or tables.

---

## 3. UI Work (`apps/web/src/pages/ComparePage.jsx`)

1. **Keep Google Stitch design & responsive layout (`1280×800` desktop + `390×844` mobile):**
   - Commodity selector (defaults to farmer's saved mandi crop → `Potato` → first available).
   - Mandi picker supporting **2 to 5 mandis** via existing State → District → Mandi cascading search plus quick `"Add from forecast-ready mandis"`.
   - Per-mandi optional cost inputs: `Transport (INR/qtl)` and `Market / handling fees (INR/qtl)` — client-side only (no server writes), validated as finite non-negative numbers `<= ₹5,000/qtl`.
   - Pure helper `apps/web/src/services/agri/compareMandis.js`: computes gross-minus-entered-costs in **exact decimal arithmetic** (whole-INR display), price spread across comparable mandis, and deterministic sorting (`Gross price`, `After entered costs`, `Newest report`, `Lowest spread`).
2. **Views:**
   - **Desktop:** Side-by-side comparison table (gross median, date & freshness delta, quote count / `>20%` spread badge, entered costs, net after entered costs, separate forecast column with 80% band).
   - **Mobile (`390×844`):** Stacked comparison cards with zero horizontal overflow and large touch-friendly inputs.
   - **Keep unimplemented actions disabled:** `"Lock rate and route"` and `"Split allocation"` remain `UnavailableAction` until booking / Harvest Allocation milestones exist.
   - **Preview badge rule:** Retain `PreviewBadge` on `/compare` until all tests below pass end-to-end against real data.

---

## 4. Test Plan

| Layer | Tests Required |
| --- | --- |
| API unit & OpenAPI (`apps/api`) | Reject `<2` / `>5` / duplicate / invalid UUIDs; mixed-unit refusal; `dates_differ_over_3d` flag; `days_behind_newest`; rate-limit header presence; OpenAPI contract validation. |
| API disposable integration | Parity check proving `/mandi-prices/compare` returns the exact same daily median, `quote_count`, `min`/`max`, and `spread_pct` as `/mandi-prices/summary` and `/mandi-prices/latest` for single- and multi-quote days (including active conflicts and screened outliers). |
| Web unit (`compareMandis.test.js`) | Exact cost subtraction, empty costs leave net = gross with clear label, negative/non-numeric cost rejection, ranking flip when farmer enters transport cost, zero invented distances/charges. |
| Web page (`ComparePage.test.jsx`) | Select 2–5 mandis, identical vs >3-day date warning, missing/`>60d` mandi (`"No recent price"`), high-spread badge, forecast kept separate with whole-INR 80% range, mobile & desktop accessibility. |
| Browser QA | `1280×800` and `390×844` live checks against rebuilt containers before removing `Preview`. |

---

## 5. Estimated Effort & Dependencies

- **Estimated effort:** ~3–4 working days (`1d` API + contract/parity tests, `1.5d` UI + pure calc module, `1d` tests + live browser QA).
- **Zero schema/migration blockers:** Works directly on existing `mandi_observations`, `observation_conflicts`, and Migration `0010` partial index.
- **After Compare Mandis:** Reuse `compareMandis.js` cost math directly for **Milestone B: What-If Simulator** (`/simulate`).
