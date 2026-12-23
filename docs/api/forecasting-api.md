# Forecasting API Contract (Milestones 12.1–12.2)

Forecasting spans two coordinated layers:

1. **Public Express gateway (`apps/api`)**: `GET /api/v1/forecasts/mandi` ([express.openapi.json](./express.openapi.json)). Reads historical mandi observations read-only from PostgreSQL (`fasalytics_app` inside `BEGIN READ ONLY ... ROLLBACK`), validates parameters, and calls the internal intelligence service.
2. **Internal Python FastAPI intelligence service (`services/intelligence`)**: `POST /v1/forecast/mandi-modal` ([intelligence.openapi.json](./intelligence.openapi.json)). Computes causal 1-, 3-, and 7-day baseline forecasts and 80% conformal intervals over the supplied historical observations.

> **Historical-cutoff projections, not live quotes.** Currently the archive ends on `2025-06-11`.
> Every response preserves `meta.data_status = "historical_snapshot"`, `meta.is_live = false`, and
> `forecast.is_live_forecast = false`. Actuals and predictions remain strictly separated, missing days
> are never interpolated, and 80% uncertainty bands are causal historical error bounds (not guaranteed
> selling prices).

## Express Gateway Endpoint (Milestone 12.2)

`GET /api/v1/forecasts/mandi`

Historical endpoints (`/api/v1/mandi-prices`, `/api/v1/mandi-prices/summary`, etc.) remain completely unchanged.

### Query Parameters

| Parameter | Required | Rules |
|---|---|---|
| `commodity_id` | Yes | Valid UUID of a commodity (`404 NOT_FOUND` if unknown). Currently only `Potato` returns `status: "available"`. |
| `market_id` | Yes | Valid UUID of a market (`404 NOT_FOUND` if unknown). |
| `horizons` | No | Comma-separated subset of `1,3,7` (default `1,3,7`). Any other value (such as `30`) returns `400 INVALID_PARAMETER`. |
| `as_of_date` | No | Optional cutoff date (`YYYY-MM-DD`). Filters PostgreSQL observations to `observed_date <= as_of_date`. |
| `window_days` | No | Trailing calendar days (`7..366`, default `90`) returned in `data.actuals.series`. |

### Gateway Error Handling

- `400 INVALID_PARAMETER`: missing required parameter, malformed UUID/date, unsupported horizon (`30`), unknown or repeated parameter.
- `404 NOT_FOUND`: unknown `commodity_id` or `market_id`.
- `405 METHOD_NOT_ALLOWED`: non-`GET` methods (`Allow: GET`).
- `503 DEPENDENCY_TIMEOUT` / `DEPENDENCY_UNREACHABLE`: database or Python service unreachable, timed out (`ML_SERVICE_TIMEOUT_MS`), unconfigured, or returned an invalid/unsafe payload. Never exposes internal URLs, credentials, or stack traces.

## Internal Intelligence Endpoint (Milestone 12.1)

`POST /v1/forecast/mandi-modal`

Replaces nothing in the Express historical API ([historical-market-api.md](./historical-market-api.md)). Browsers must never call the intelligence service directly.

### Request contract (`MandiModalForecastRequest`)

| Field | Type | Rules / Notes |
|---|---|---|
| `commodity` | `{ id?, name }` | Milestone 12.1 supports `"Potato"` (`supported_commodity`). Other commodities return `200` with `status: "unavailable"`. |
| `market` | `{ id?, name, state_name?, verification_status?, district_status? }` | `verification_status` defaults to `"unverified"`; `district_status` defaults to `"unresolved"`. |
| `observations` | `MandiObservationInput[]` (`1..5000`) | Historical mandi rows (`observed_date`, `modal_price`, optional `min_price`/`max_price`, `price_currency`, `price_unit`, `unit_basis`, `variety_label`, `grade`). |
| `horizons` | `(1 \| 3 \| 7)[]` | Default `[1, 3, 7]`. Normalized & deduplicated. Any unsupported horizon (such as `30`) fails with `422 VALIDATION_ERROR` without echoing submitted values. |
| `as_of_date` | `YYYY-MM-DD \| null` | Optional cutoff filter. Observations with `observed_date > as_of_date` are excluded to prevent leakage. |
| `window_days` | `int (7..366)` | Default `90`. Number of trailing calendar days echoed in `actuals.series`. |

Payload size exceeding `ML_MAX_BODY_BYTES` returns `413 PAYLOAD_TOO_LARGE` (both declared `Content-Length` and chunked/undeclared streams).

### Eligibility & data-preparation rules

1. **Commodity scope**: Only `Potato` is enabled in Milestone 12.1 (`Onion`, `Wheat`, `Tomato`, `Rice` return `status: "unavailable"`).
2. **Unit validation**: All valid positive observations must share one `(price_currency, price_unit, unit_basis)` tuple matching `INR/quintal`. Mixed currencies/units return `status: "unavailable"` (`reason: "mixed_units"`).
3. **Causal unit-scale anomaly screening**: Rows outside `[100, 15000]` INR/quintal or outside `[0.2x, 5.0x]` of the trailing 30 clean daily medians (when `>= 7` prior clean days exist) are screened out causally and counted in `eligibility.screened_unit_anomaly_rows`.
4. **Daily canonicalization**: Multiple clean rows on the same date (varieties/grades) collapse to their daily median (`actuals.aggregation = "daily_median_modal_price"`, `raw_row_count`). Missing dates remain absent.
5. **Continuity thresholds**:
   - `observed_days >= 365`
   - `coverage_ratio = observed_days / span_days >= 0.60`
   - `max_gap_days <= 31`
   - Cutoff staleness `(cutoff_date - last_observed_date) <= 31` days
   - Chronological backtest minimum (`warmup = 180` days, `>= 30` non-interpolated evaluation targets per horizon, and `>= 30` realized historical residuals for causal interval calibration).

### Modeling, backtesting & uncertainty

- **Candidate baselines** (computed strictly using prices `<= origin_date`):
  1. `persistence`: last observed clean daily median (`y_t`).
  2. `rolling_7d_median`: median of actual clean daily prices observed in `[t - 6d, t]`.
- **Chronological backtest**: After the first `180` clean observed days, every subsequent origin `t` and horizon `h in {1, 3, 7}` is evaluated only when `t + h` exists in the actual series (never interpolated). Reports `mae`, `rmse`, `wape_pct`, `evaluated_count`, and `target_availability_pct` per baseline per horizon.
- **Per-horizon selection**: Selects `rolling_7d_median` where its chronological `mae` (tie-broken by `rmse`) beats `persistence`; otherwise uses `persistence`.
- **Causal 80% prediction intervals**: Computed from trailing up-to-`180` strictly past out-of-sample residuals `(actual - pred)` whose `target_date <= origin_date` via symmetric finite-sample conformal quantiles (`q_{0.80}(|residual|)` around `point_price`, floored at `>= 0`).
