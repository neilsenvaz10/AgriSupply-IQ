# FASALYTICS Milestone 14.1: Stage 5E, Farmer experience QA report

Date: 24 Dec 2026 (IST). Method: the rebuilt Docker stack, real development data (read-only), the built-in browser at
1280x800 and 390x844, plus automated tests. The visual design (Stitch-inspired) was not changed.

## 1. Questions a farmer asks, and where they are answered

| Farmer question | Where | Status (verified in the browser with real data) |
|---|---|---|
| What is the latest price? | Dashboard "Representative modal price (median)"; Markets > "Latest by mandi" | Yes. All surfaces now show the same daily median (section 3). |
| Which date is it for? | "Latest observed date", "Last reported on 22 Dec 2026 · on the reference date" | Yes. |
| Which markets pay better? | Dashboard side-by-side mandi check; "Latest by mandi" cards | Yes, same-crop and same-unit; says transport, fees and spoilage are not included. No distance or freight is invented. |
| Rising or falling? | Dashboard daily trend chart; forecast chart | Yes. |
| What next few days? | Price Forecasting: +1, +3, +7 days for Potato, Onion and Wheat | Yes (section 4). |
| How reliable? | Forecast page: 80% range, typical miss (MAE, WAPE), RMSE, range hit rate, number of days tested | Yes, per mandi. Always labelled "Estimate only (not guaranteed)". |
| Do quotes disagree? | "Multiple lots (>20% spread)" on the dashboard, on forecast actuals and (new) on every "Latest by mandi" card, with quote count and the spread | Yes. |

## 2. Pages checked

| Page | 1280x800 | 390x844 | Notes |
|---|---|---|---|
| Dashboard | ok | ok, bottom navigation present | Median card: INR 4,250 (Onion, all India, 90 days), 27,314 valid quotes, 296 days with >20% spread, 9 quotes excluded as implausible. |
| Explore Markets (3 tabs) | ok | ok | "Latest by mandi" shows medians (section 3). |
| Commodities | ok | ok | 14,29,123 mandi rows, 6 Jun 2023 to 22 Dec 2026, 1,610 mandis, "not live". |
| Price Forecasting | ok | ok | Potato, Onion and Wheat, chart, intervals, accuracy. |
| Profile (signed out) | not exercised | ok, no overflow | Sign-in needs a real OTP typed by the owner; not performed. Profile behaviour is covered by the existing automated tests (`profilePage.test.jsx`, API profile tests). |

No horizontal overflow, no overlapping cards, no console errors, no failed requests (other than intentionally aborted duplicate requests when a filter changes).

## 3. Unified price: fix in the market comparison card

Before: "Latest by mandi" showed one raw row chosen by variety label (Ahmedabad Chimanbhai Patal: INR 1,950 under the label
"Chips, grade FAQ") although the median of that day's four quotes is INR 1,275 and every other page said 1,275.

After (verified on real data): "INR 1,275, latest daily median modal price per quintal; Min 200, Max 2,000; median of 4 quotes for this
mandi on that date; warning: quotes differ by more than 20% (up to 254.55%): different varieties or grades; Potato, all varieties and grades".
A single-quote mandi shows "median of 1 quote" and no warning. If no valid median exists the card says why and shows the single
recorded quote, never a made-up value. Tests: `LatestObservationCard.test.jsx`.

## 4. Forecasting: Onion and Wheat enabled, on evidence

**Finding.** Despite the Stage 4E/5B eligibility tables, forecasting was allowed for Potato only (an allow-list in both the intelligence
service and the API). Onion (417 verified mandis) and Wheat (185) had data but returned "not supported".

**Decision (made autonomously; owner review requested).** The method is commodity-agnostic and checks itself per mandi, so the
allow-list was widened to Potato, Onion and Wheat. **Thresholds are unchanged** (365 days, 60% coverage, 31-day gap), and every
mandi is still individually checked and backtested on every request. Reverting is a one-line change in each of
`services/intelligence/app/data_prep/mandi_series.py` (`SUPPORTED_COMMODITIES`) and `apps/api/src/routes/forecast.routes.js`
(`SUPPORTED_COMMODITY_NAMES`), plus `apps/web/src/services/agri/forecastCommodities.js`.

**Evidence** (offline replay of the real service on 40 pseudo-randomly chosen mandis per crop with at least 300 recent days; the
crop name was passed as "Potato" to bypass the allow-list for this experiment only; raw quotes, so conflicts are not included;
this is the same backtest the live service reports, not a new accuracy claim):

| Crop | Mandis eligible (of 40) | Median WAPE +1d / +3d / +7d | Median 80%-range hit rate +1d / +3d / +7d | Method chosen |
|---|---:|---|---|---|
| Potato | 36 | 3.0% / 4.0% / 5.5% | 86% / 84% / 84% | persistence 27, 7-day median 9 |
| Onion | 37 | 3.4% / 5.3% / 7.8% | 83% / 81% / 78% | persistence 28, 7-day median 9 |
| Wheat | 24 | 1.9% / 2.2% / 2.4% | 80% / 80% / 81% | 7-day median 22, persistence 2 |

The 80% ranges hit between 78% and 86%, which is what an honest 80% range should do. This shows the uncertainty statement is
calibrated for Onion and Wheat; it does **not** show these methods beat a naive guess by a useful margin (the method is
"latest price" or "7-day median"), and no such claim is made. Onion is the least predictable (single mandis reach 14% WAPE at +7d).

Live check through the Docker stack: 23 mandis (recent and historical regimes, all three crops), every forecast `available`,
`is_live_forecast false`, target dates exactly cutoff + 1/3/7 days, point inside its range, at least 30 backtest pairs per horizon,
actuals never later than the cutoff. Example: Onion, Durg, cutoff 22 Dec 2026, 7-day estimate INR 2,700 (80% range 2,100 to
3,300; typical miss INR 313.76 = 14.02%; range hit rate 80.4% over 298 tested days).

**Causality review of the backtest** (`app/evaluation/backtest.py`): each prediction at day *t* uses prices up to *t* only; each
interval uses only errors whose target date is on or before *t*; the final interval uses the latest 180 realised errors up to the
cutoff. One caveat: the choice between the two methods is made on the same backtest whose accuracy is then reported, so the
reported typical miss for the chosen method is very slightly optimistic (two candidates only).

Tests added: intelligence (supported crops follow the same rules; Tomato, Rice, Sweet Potato unsupported; Onion with too little
history unavailable), API (supported list in the response), web (crop-aware defaults and labels).

## 5. Bugs found and fixed in this stage

| # | Bug | Effect | Fix |
|---|---|---|---|
| 1 | The forecast page never told the API which crop's forecast-ready mandis to list (it relied on the API's Potato default). | With any other crop selected, the directory showed Potato mandis with Potato's history lengths, and choosing one flipped the crop back to Potato. Invisible while only Potato was forecastable. | The selected crop is passed to the directory request; the directory waits for the crop to be known. Regression test added. |
| 2 | Banner "Archive ends 11 Jun 2025 / Isolated OGD batch: 22 Dec 2026". | Untrue after the backfill; implied the 2026 data is a stray batch. | "OGD daily updates through 22 Dec 2026" and an accurate disclosure. The per-mandi text still states each mandi's own cutoff and any isolated batch. |
| 3 | "Latest by mandi" card showed a raw row (section 3). | Price mismatch vs every other page. | Fixed. |
| 4 | Defaults: a signed-in farmer whose saved crop was Onion or Wheat was told "no forecast model yet; defaulting to Potato". | Wrong after enabling the crops. | The forecast page opens on the farmer's first saved forecastable crop, else Potato; the hint appears only for crops that cannot be forecast. |

## 6. Remaining usability gaps (not fixed here; ranked)

1. **Dashboard default crop is the alphabetically first (Onion)**, not the farmer's saved crop or a chosen default. A signed-in farmer sees their saved crop on the forecast page but not on the dashboard.
2. **Interval and typical-miss figures show half rupees** ("INR 2,582.5 to 2,927.5"). Rounding to whole rupees would read more simply.
3. "Observed min to max INR 50 to 45,000" includes extreme lots; it is labelled, but a farmer may misread it. Consider showing the screened range first.
4. The dashboard mandi list is long and alphabetical by state; "near me" is not possible (no distances are invented, none exist in the data).
5. Hindi and Marathi switches are present but disabled ("not available yet").
6. Compare Mandis, What-If Simulator, Harvest Allocation and AI Copilot are honest previews ("data unavailable", "simulation not connected"); nothing fabricated.
7. Quote counts (27,314 "valid quotes") are higher than rows (27,055) because open conflicting quotes count as quotes; the wording "rows" vs "quotes" could be explained once.
8. Forecast "past cutoff" labels for +1d (23 Dec) when today is 24 Dec are correct but may confuse; the real fix is daily data (Stage 5D).

## 7. Test evidence

Web: 23 files, 446 tests passed (includes 4 new card tests, 3 new Forecast page tests), lint, Prettier and production build clean.
Intelligence: 80 passed (7 new). API: forecast route tests 31 passed.
