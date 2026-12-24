/**
 * Pure calculation module for the What-If Market Simulator (Milestone 14.6).
 *
 * Strictly read-only, client-side arithmetic using farmer-entered quantities, blank-by-default
 * hypothetical costs, optional observed daily median baselines, and optional AI forecast
 * scenarios (Potato, Onion, Wheat only). Never invents distances, freight rates, fees, market
 * capacity, or arrival quantities, and never promises guaranteed prices or returns.
 */

export const MAX_QUANTITY_QTL = 100_000;
export const MAX_COST_PER_QTL = 5_000;
export const MIN_PRICE_SHIFT_PCT = -20;
export const MAX_PRICE_SHIFT_PCT = 20;
export const MIN_STORAGE_LOSS_PCT = 0;
export const MAX_STORAGE_LOSS_PCT = 10;
export const STALE_OBSERVATION_DAYS = 60;

/**
 * Computes age in whole UTC calendar days between an observed ISO date (`YYYY-MM-DD`) and `now`.
 * Returns `null` when the date cannot be parsed or lies in the future relative to `now`.
 *
 * @param {string | null | undefined} observedDate
 * @param {Date} [now]
 * @returns {number | null}
 */
export function computeObservedAgeDays(observedDate, now = new Date()) {
  if (typeof observedDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(observedDate)) {
    return null;
  }
  const obsMs = Date.parse(`${observedDate}T00:00:00Z`);
  if (!Number.isFinite(obsMs)) return null;
  const todayIso = now.toISOString().slice(0, 10);
  const todayMs = Date.parse(`${todayIso}T00:00:00Z`);
  const diffDays = Math.floor((todayMs - obsMs) / 86_400_000);
  return diffDays >= 0 ? diffDays : null;
}

const round2 = (/** @type {number} */ value) => Math.round(value * 100) / 100;
const round4 = (/** @type {number} */ value) => Math.round(value * 10_000) / 10_000;

/**
 * Parses an optional non-negative INR/quintal cost input. Blank means omitted (0, entered=false).
 *
 * @param {string | undefined} raw
 * @param {string} label
 * @returns {{ value: number, entered: boolean, error: string | null }}
 */
export function parseOptionalCost(raw, label) {
  const text = String(raw ?? '').trim();
  if (!text) return { value: 0, entered: false, error: null };
  const n = Number(text);
  if (!Number.isFinite(n)) {
    return { value: 0, entered: true, error: `${label} must be a valid number.` };
  }
  if (n < 0) {
    return { value: 0, entered: true, error: `${label} cannot be negative.` };
  }
  if (n > MAX_COST_PER_QTL) {
    return {
      value: 0,
      entered: true,
      error: `${label} must be at most ₹${MAX_COST_PER_QTL.toLocaleString('en-IN')}/qtl.`,
    };
  }
  return { value: round2(n), entered: true, error: null };
}

/**
 * Parses the farmer-entered harvest quantity in quintals (strictly positive).
 *
 * @param {string | undefined} raw
 * @returns {{ value: number | null, error: string | null }}
 */
export function parseQuantityQuintals(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return { value: null, error: 'Enter a harvest quantity in quintals.' };
  const n = Number(text);
  if (!Number.isFinite(n)) {
    return { value: null, error: 'Quantity must be a valid number.' };
  }
  if (n <= 0) {
    return { value: null, error: 'Quantity must be greater than 0 quintals.' };
  }
  if (n > MAX_QUANTITY_QTL) {
    return {
      value: null,
      error: `Quantity must be at most ${MAX_QUANTITY_QTL.toLocaleString('en-IN')} quintals.`,
    };
  }
  return { value: round4(n), error: null };
}

/**
 * Builds selectable AI forecast scenario entries from a verified `/api/v1/forecasts/mandi`
 * response. Returns an empty array when the forecast is unavailable or unsupported (e.g., Tomato
 * or Rice).
 *
 * @param {any} forecastResult
 * @returns {Array<{
 *   id: string,
 *   kind: 'forecast_point' | 'forecast_lower' | 'forecast_upper',
 *   horizonDays: number,
 *   label: string,
 *   pricePerQtl: number,
 *   cutoffDate: string,
 *   targetDate: string | null,
 *   lowerPrice: number,
 *   upperPrice: number,
 * }>}
 */
export function buildForecastScenarios(forecastResult) {
  if (
    !forecastResult ||
    forecastResult.status !== 'available' ||
    !forecastResult.forecast ||
    !Array.isArray(forecastResult.forecast.points)
  ) {
    return [];
  }
  const cutoffDate = String(forecastResult.forecast.cutoff_date ?? '');
  /** @type {ReturnType<typeof buildForecastScenarios>} */
  const out = [];
  for (const pt of forecastResult.forecast.points) {
    const h = Number(pt.horizon_days);
    if (!Number.isFinite(h)) continue;
    const point = Number(pt.point_price);
    const lower = Number(pt.lower_price);
    const upper = Number(pt.upper_price);
    if (!Number.isFinite(point) || !Number.isFinite(lower) || !Number.isFinite(upper)) continue;
    const targetDate = pt.target_date ? String(pt.target_date) : null;
    out.push(
      {
        id: `forecast_${h}d_point`,
        kind: 'forecast_point',
        horizonDays: h,
        label: `+${h}d point estimate`,
        pricePerQtl: point,
        cutoffDate,
        targetDate,
        lowerPrice: lower,
        upperPrice: upper,
      },
      {
        id: `forecast_${h}d_lower`,
        kind: 'forecast_lower',
        horizonDays: h,
        label: `+${h}d 80% lower estimate`,
        pricePerQtl: lower,
        cutoffDate,
        targetDate,
        lowerPrice: lower,
        upperPrice: upper,
      },
      {
        id: `forecast_${h}d_upper`,
        kind: 'forecast_upper',
        horizonDays: h,
        label: `+${h}d 80% upper estimate`,
        pricePerQtl: upper,
        cutoffDate,
        targetDate,
        lowerPrice: lower,
        upperPrice: upper,
      },
    );
  }
  return out;
}

/**
 * Computes transparent gross and estimated net proceeds for a hypothetical what-if scenario.
 *
 * @param {{
 *   observedPricePerQtl: number | null,
 *   scenarioPricePerQtl: number | null,
 *   quantityText: string,
 *   transportText?: string,
 *   handlingText?: string,
 *   otherFeesText?: string,
 *   priceShiftPct?: number,
 *   storageLossPct?: number,
 * }} input
 */
export function simulateWhatIf(input) {
  const qty = parseQuantityQuintals(input.quantityText);
  const transport = parseOptionalCost(input.transportText, 'Transport cost');
  const handling = parseOptionalCost(input.handlingText, 'Handling cost');
  const otherFees = parseOptionalCost(input.otherFeesText, 'Other fees');

  const rawShift = Number(input.priceShiftPct ?? 0);
  const rawLoss = Number(input.storageLossPct ?? 0);

  /** @type {string[]} */
  const errors = [];
  if (qty.error) errors.push(qty.error);
  if (transport.error) errors.push(transport.error);
  if (handling.error) errors.push(handling.error);
  if (otherFees.error) errors.push(otherFees.error);
  if (
    !Number.isFinite(rawShift) ||
    rawShift < MIN_PRICE_SHIFT_PCT ||
    rawShift > MAX_PRICE_SHIFT_PCT
  ) {
    errors.push(
      `Price shift must be between ${MIN_PRICE_SHIFT_PCT}% and +${MAX_PRICE_SHIFT_PCT}%.`,
    );
  }
  if (
    !Number.isFinite(rawLoss) ||
    rawLoss < MIN_STORAGE_LOSS_PCT ||
    rawLoss > MAX_STORAGE_LOSS_PCT
  ) {
    errors.push(
      `Storage loss must be between ${MIN_STORAGE_LOSS_PCT}% and ${MAX_STORAGE_LOSS_PCT}%.`,
    );
  }

  const baseObserved =
    input.observedPricePerQtl !== null &&
    input.observedPricePerQtl !== undefined &&
    Number.isFinite(Number(input.observedPricePerQtl)) &&
    Number(input.observedPricePerQtl) > 0
      ? Number(input.observedPricePerQtl)
      : null;

  const baseScenario =
    input.scenarioPricePerQtl !== null &&
    input.scenarioPricePerQtl !== undefined &&
    Number.isFinite(Number(input.scenarioPricePerQtl)) &&
    Number(input.scenarioPricePerQtl) > 0
      ? Number(input.scenarioPricePerQtl)
      : null;

  const hasEnteredCosts = transport.entered || handling.entered || otherFees.entered;
  const enteredCostErrors = {
    transport: transport.error,
    handling: handling.error,
    otherFees: otherFees.error,
    quantity: qty.error,
  };

  if (errors.length > 0 || qty.value === null || baseScenario === null) {
    return {
      ok: /** @type {const} */ (false),
      missingBaseline: baseScenario === null,
      errors,
      fieldErrors: enteredCostErrors,
      hasEnteredCosts,
      result: null,
    };
  }

  const quantityQtl = qty.value;
  const effectiveQuantityQtl = round4(quantityQtl * (1 - rawLoss / 100));
  const lostQuantityQtl = round4(quantityQtl - effectiveQuantityQtl);
  const effectivePricePerQtl = round2(baseScenario * (1 + rawShift / 100));

  const unadjustedGrossRevenueInr = round2(quantityQtl * effectivePricePerQtl);
  const grossRevenueInr = round2(effectiveQuantityQtl * effectivePricePerQtl);
  const storageLossValueInr = round2(unadjustedGrossRevenueInr - grossRevenueInr);

  // Per-quintal costs apply to entered harvest quantity (clearly disclosed in the UI).
  const transportCostInr = round2(quantityQtl * transport.value);
  const handlingCostInr = round2(quantityQtl * handling.value);
  const otherFeesCostInr = round2(quantityQtl * otherFees.value);
  const totalCostsInr = round2(transportCostInr + handlingCostInr + otherFeesCostInr);

  const estimatedNetProceedsInr = round2(grossRevenueInr - totalCostsInr);
  const estimatedNetPerQtlInr = round2(estimatedNetProceedsInr / quantityQtl);

  const baselineGrossRevenueInr = baseObserved !== null ? round2(quantityQtl * baseObserved) : null;
  const deltaFromBaselineInr =
    baselineGrossRevenueInr !== null
      ? round2(estimatedNetProceedsInr - baselineGrossRevenueInr)
      : null;
  const deltaFromBaselinePct =
    baselineGrossRevenueInr !== null && baselineGrossRevenueInr > 0 && deltaFromBaselineInr !== null
      ? round2((deltaFromBaselineInr / baselineGrossRevenueInr) * 100)
      : null;

  return {
    ok: /** @type {const} */ (true),
    missingBaseline: false,
    errors: [],
    fieldErrors: enteredCostErrors,
    hasEnteredCosts,
    result: {
      quantityQtl,
      effectiveQuantityQtl,
      lostQuantityQtl,
      priceShiftPct: rawShift,
      storageLossPct: rawLoss,
      baselineObservedPricePerQtl: baseObserved,
      baseScenarioPricePerQtl: baseScenario,
      effectivePricePerQtl,
      unadjustedGrossRevenueInr,
      storageLossValueInr,
      grossRevenueInr,
      costs: {
        transportPerQtl: transport.value,
        handlingPerQtl: handling.value,
        otherFeesPerQtl: otherFees.value,
        transportCostInr,
        handlingCostInr,
        otherFeesCostInr,
        totalCostsInr,
      },
      estimatedNetProceedsInr,
      estimatedNetPerQtlInr,
      baselineGrossRevenueInr,
      deltaFromBaselineInr,
      deltaFromBaselinePct,
    },
  };
}
