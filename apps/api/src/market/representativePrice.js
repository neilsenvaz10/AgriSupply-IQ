/**
 * Unified, causal, leakage-free daily representative mandi price calculation.
 *
 * Mirrors `services/intelligence/app/data_prep/mandi_series.py` so PostgreSQL
 * endpoints (`/mandi-prices/summary`, `/mandi-prices/latest`), Express forecast
 * observations (`/forecasts/mandi`), and Python FastAPI agree deterministically.
 */

export const MIN_PLAUSIBLE_QUINTAL_INR = 100;
export const MAX_PLAUSIBLE_QUINTAL_INR = 15_000;
export const MIN_CAUSAL_RATIO = 0.2;
export const MAX_CAUSAL_RATIO = 5.0;
export const CAUSAL_SCALE_WINDOW = 30;
export const MIN_CAUSAL_SCALE_HISTORY = 7;
export const MAX_REGIME_GAP_DAYS = 31;
export const HIGH_INTRADAY_DISPERSION_PCT = 20;

const SUPPORTED_CURRENCY = 'INR';
const SUPPORTED_UNIT = 'quintal';

/**
 * Parses a finite numeric value into exact decimal `(num, scale)` using `BigInt` to avoid
 * IEEE-754 binary64 `.xx5` rounding ambiguity (matches PostgreSQL `numeric` and Python `Decimal`).
 *
 * @param {number} value
 * @returns {{ num: bigint, scale: number }}
 */
function toExactDecimal(value) {
  const str = String(value);
  const match = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(str);
  if (!match) {
    throw new TypeError(`Cannot convert non-decimal value to exact decimal: ${str}`);
  }
  const sign = match[1] === '-' ? -1n : 1n;
  const intPart = match[2];
  const fracPart = match[3] ?? '';
  const exp = match[4] ? Number(match[4]) : 0;
  const digits = `${intPart}${fracPart}`;
  const rawScale = fracPart.length - exp;
  if (rawScale >= 0) {
    return { num: sign * BigInt(digits), scale: rawScale };
  }
  return { num: sign * BigInt(digits) * 10n ** BigInt(-rawScale), scale: 0 };
}

/**
 * Rounds an exact rational `num / (10^scale * divisor)` to 2 decimal places using
 * `ROUND_HALF_UP` (half away from zero), matching PostgreSQL `round(numeric, 2)` and
 * Python `Decimal.quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)`.
 *
 * @param {bigint} num
 * @param {number} scale
 * @param {bigint} [divisor]
 * @returns {number}
 */
function roundRationalHalfUp2(num, scale, divisor = 1n) {
  const neg = num < 0n;
  const absNum = neg ? -num : num;
  const scaledNum = absNum * 100n;
  const denom = 10n ** BigInt(scale) * divisor;
  const q = scaledNum / denom;
  const rem = scaledNum % denom;
  const rounded = rem * 2n >= denom ? q + 1n : q;
  const signed = neg ? -rounded : rounded;
  return Number(signed) / 100;
}

/**
 * Rounds finite numbers to 2 decimal places using exact decimal `ROUND_HALF_UP` (half away from
 * zero) to eliminate binary floating-point `.xx5` rounding drift across JS, SQL, and Python.
 *
 * @param {number} value
 * @returns {number}
 */
export function round2(value) {
  const d = toExactDecimal(value);
  return roundRationalHalfUp2(d.num, d.scale);
}

/**
 * Exact interpolated median equivalent to PostgreSQL `PERCENTILE_CONT(0.5)` and Python
 * `statistics.median` over `Decimal`, rounded with `ROUND_HALF_UP` to 2 decimals. Returns `null`
 * when empty.
 *
 * @param {readonly number[]} values
 * @returns {number | null}
 */
export function exactMedian(values) {
  if (!values || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return round2(sorted[mid]);
  }
  const left = toExactDecimal(sorted[mid - 1]);
  const right = toExactDecimal(sorted[mid]);
  const commonScale = Math.max(left.scale, right.scale);
  const sum =
    left.num * 10n ** BigInt(commonScale - left.scale) +
    right.num * 10n ** BigInt(commonScale - right.scale);
  return roundRationalHalfUp2(sum, commonScale, 2n);
}

/**
 * Percentage spread `((max - min) / min) * 100` across valid modal prices on one date, using
 * exact decimal `ROUND_HALF_UP` to 2 decimal places. Returns `null` when empty, `0` when a single
 * valid quote exists.
 *
 * @param {readonly number[]} validModalPrices
 * @returns {number | null}
 */
export function computeSpreadPct(validModalPrices) {
  if (!validModalPrices || validModalPrices.length === 0) return null;
  if (validModalPrices.length === 1) return 0;
  let minVal = validModalPrices[0];
  let maxVal = validModalPrices[0];
  for (let i = 1; i < validModalPrices.length; i += 1) {
    const v = validModalPrices[i];
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }
  if (minVal <= 0) return 0;
  const minDec = toExactDecimal(minVal);
  const maxDec = toExactDecimal(maxVal);
  const commonScale = Math.max(minDec.scale, maxDec.scale);
  const minScaled = minDec.num * 10n ** BigInt(commonScale - minDec.scale);
  const maxScaled = maxDec.num * 10n ** BigInt(commonScale - maxDec.scale);
  return roundRationalHalfUp2((maxScaled - minScaled) * 100n, 0, minScaled);
}

/**
 * Parses a positive finite numeric value, returning `null` otherwise.
 *
 * @param {unknown} value
 * @returns {number | null}
 */
function positiveNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Computes whole UTC calendar days between two `YYYY-MM-DD` dates (`b - a`).
 *
 * @param {string} isoA
 * @param {string} isoB
 * @returns {number}
 */
function calendarDayDiff(isoA, isoB) {
  const msA = Date.parse(`${isoA}T00:00:00Z`);
  const msB = Date.parse(`${isoB}T00:00:00Z`);
  return Math.round((msB - msA) / 86_400_000);
}

/**
 * Checks whether a price passes plausible `[100, 15000]` INR/quintal bounds and causal trailing
 * `0.20x..5.0x` scale ratio against `priorCleanMedians` (zero future leakage).
 *
 * @param {number} price
 * @param {readonly number[]} priorCleanMedians
 * @returns {boolean}
 */
export function isCausalPriceAnomaly(price, priorCleanMedians) {
  if (price < MIN_PLAUSIBLE_QUINTAL_INR || price > MAX_PLAUSIBLE_QUINTAL_INR) {
    return true;
  }
  if (priorCleanMedians.length >= MIN_CAUSAL_SCALE_HISTORY) {
    const tail = priorCleanMedians.slice(-CAUSAL_SCALE_WINDOW);
    const ref = exactMedian(tail);
    if (
      ref !== null &&
      ref > 0 &&
      (price < MIN_CAUSAL_RATIO * ref || price > MAX_CAUSAL_RATIO * ref)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * @typedef {{
 *   market_id: string,
 *   observed_date: string,
 *   modal_price: number | string | null,
 *   min_price?: number | string | null,
 *   max_price?: number | string | null,
 *   price_currency?: string | null,
 *   price_unit?: string | null,
 *   unit_basis?: string | null,
 *   sql_daily_median?: number | string | null,
 * }} QuoteCandidateRow
 */

/**
 * @typedef {{
 *   market_id: string,
 *   observed_date: string,
 *   representative_modal_price: number,
 *   min_price: number,
 *   max_price: number,
 *   valid_modal_min: number,
 *   valid_modal_max: number,
 *   quote_count: number,
 *   total_raw_quotes: number,
 *   screened_outlier_count: number,
 *   spread_pct: number,
 *   high_intraday_dispersion: boolean,
 * }} MarketDailyRepresentative
 */

/**
 * Evaluates valid unit metadata across candidate rows with positive modal prices.
 *
 * @param {readonly QuoteCandidateRow[]} candidateRows
 */
function inspectUnits(candidateRows) {
  /** @type {Set<string>} */
  const tuples = new Set();
  for (const r of candidateRows) {
    if (positiveNumber(r.modal_price) === null) continue;
    const cur = String(r.price_currency ?? '')
      .trim()
      .toUpperCase();
    const unit = String(r.price_unit ?? '')
      .trim()
      .toLowerCase();
    const basis = String(r.unit_basis ?? '')
      .trim()
      .toLowerCase();
    if (!cur || !unit) continue;
    tuples.add(`${cur}|${unit}|${basis}`);
  }
  if (tuples.size === 0) return { empty: true, mixedUnits: false, unsupportedUnit: false };
  if (tuples.size > 1) return { empty: false, mixedUnits: true, unsupportedUnit: false };
  const [only] = [...tuples];
  const [cur, unit] = only.split('|');
  const unsupportedUnit = cur !== SUPPORTED_CURRENCY || unit !== SUPPORTED_UNIT;
  return { empty: false, mixedUnits: false, unsupportedUnit };
}

/**
 * Processes all candidate quotes for one `(market_id, ...)` chronologically with regime gap reset
 * (`> 31` days), screening `[100, 15000]` and trailing 30-day `0.20x..5.0x` strictly causally.
 *
 * @param {readonly QuoteCandidateRow[]} marketQuotes
 * @param {string | null} [asOfDate]
 * @returns {MarketDailyRepresentative[]}
 */
export function computeMarketDailySeries(marketQuotes, asOfDate = null) {
  /** @type {Map<string, QuoteCandidateRow[]>} */
  const byDate = new Map();
  let marketId = '';
  for (const q of marketQuotes) {
    if (!marketId && q.market_id) marketId = q.market_id;
    const d = String(q.observed_date);
    if (asOfDate && d > asOfDate) continue;
    const list = byDate.get(d);
    if (list) list.push(q);
    else byDate.set(d, [q]);
  }
  const datesAsc = [...byDate.keys()].sort();
  if (datesAsc.length === 0) return [];

  /** @type {string[][]} */
  const rawGroups = [];
  for (const d of datesAsc) {
    const lastGroup = rawGroups.at(-1);
    if (!lastGroup || calendarDayDiff(lastGroup.at(-1) ?? d, d) > MAX_REGIME_GAP_DAYS) {
      rawGroups.push([d]);
    } else {
      lastGroup.push(d);
    }
  }

  /** @type {MarketDailyRepresentative[]} */
  const out = [];
  for (const group of rawGroups) {
    /** @type {number[]} */
    const priorCleanMedians = [];
    for (const d of group) {
      const dayRows = byDate.get(d) ?? [];
      /** @type {number[]} */
      const validModals = [];
      /** @type {number[]} */
      const validMins = [];
      /** @type {number[]} */
      const validMaxs = [];
      let totalRawPositive = 0;
      let screenedOutliers = 0;

      for (const r of dayRows) {
        const modal = positiveNumber(r.modal_price);
        if (modal === null) continue;
        totalRawPositive += 1;
        if (isCausalPriceAnomaly(modal, priorCleanMedians)) {
          screenedOutliers += 1;
          continue;
        }
        validModals.push(modal);
        const minP = positiveNumber(r.min_price);
        const maxP = positiveNumber(r.max_price);
        validMins.push(
          minP !== null && minP >= MIN_PLAUSIBLE_QUINTAL_INR && minP <= MAX_PLAUSIBLE_QUINTAL_INR
            ? minP
            : modal,
        );
        validMaxs.push(
          maxP !== null && maxP >= MIN_PLAUSIBLE_QUINTAL_INR && maxP <= MAX_PLAUSIBLE_QUINTAL_INR
            ? maxP
            : modal,
        );
      }

      if (validModals.length === 0) continue;
      // Prefer exact SQL `PERCENTILE_CONT(0.5)` when zero quotes were dropped causally relative to SQL bounds
      // and a single market SQL median was supplied; fallback always equals the exact interpolated median.
      const medianVal = exactMedian(validModals);
      if (medianVal === null) continue;

      priorCleanMedians.push(medianVal);

      const spreadPct = computeSpreadPct(validModals) ?? 0;
      const validModalMin = round2(Math.min(...validModals));
      const validModalMax = round2(Math.max(...validModals));
      const dayMin = round2(Math.min(...validMins));
      const dayMax = round2(Math.max(...validMaxs));

      out.push({
        market_id: marketId,
        observed_date: d,
        representative_modal_price: medianVal,
        min_price: dayMin,
        max_price: dayMax,
        valid_modal_min: validModalMin,
        valid_modal_max: validModalMax,
        quote_count: validModals.length,
        total_raw_quotes: totalRawPositive,
        screened_outlier_count: screenedOutliers,
        spread_pct: spreadPct,
        high_intraday_dispersion:
          validModals.length >= 2 && spreadPct > HIGH_INTRADAY_DISPERSION_PCT,
      });
    }
  }
  return out;
}

/**
 * Computes window & daily representative prices for `/api/v1/mandi-prices/summary`.
 * Input rows should include up to ~45 prior days before `from` so causal `0.20x..5.0x`
 * screening near `from` matches full-history backtesting cleanly without future leakage.
 *
 * @param {readonly QuoteCandidateRow[]} candidateRows
 * @param {{ from: string, to: string, forceMixedUnits?: boolean }} options
 */
export function summarizeMandiRepresentativeWindow(candidateRows, options) {
  const unitInfo = inspectUnits(candidateRows);
  const mixedOrUnsupported =
    Boolean(options.forceMixedUnits) || unitInfo.mixedUnits || unitInfo.unsupportedUnit;

  // Count raw excluded/screened rows inside the display window even when mixed/empty.
  /** @type {Map<string, QuoteCandidateRow[]>} */
  const byMarket = new Map();
  let windowRawPositive = 0;
  for (const r of candidateRows) {
    const d = String(r.observed_date);
    if (d <= options.to && d >= options.from && positiveNumber(r.modal_price) !== null) {
      windowRawPositive += 1;
    }
    const list = byMarket.get(r.market_id);
    if (list) list.push(r);
    else byMarket.set(r.market_id, [r]);
  }

  if (mixedOrUnsupported || windowRawPositive === 0) {
    return {
      summary: {
        representative_modal_price: null,
        representative_min_price: null,
        representative_max_price: null,
        quote_count: 0,
        screened_outlier_count: 0,
        high_dispersion_days: 0,
        max_intraday_spread_pct: null,
        high_intraday_dispersion: false,
      },
      byDate:
        /** @type {Map<string, { representative_modal_price: number | null, quote_count: number, screened_outlier_count: number, spread_pct: number | null, high_intraday_dispersion: boolean, min_price: number | null, max_price: number | null }>} */ (
          new Map()
        ),
    };
  }

  /** @type {Map<string, MarketDailyRepresentative[]>} */
  const inWindowByDate = new Map();
  /** @type {number[]} */
  const allWindowMarketMedians = [];
  let totalValidQuotes = 0;
  let totalScreenedOutliers = 0;
  let globalMin = Infinity;
  let globalMax = -Infinity;
  let highDispersionDays = 0;
  /** @type {number | null} */
  let maxSpreadPct = null;

  for (const mktRows of byMarket.values()) {
    const series = computeMarketDailySeries(mktRows, options.to);
    // Compute outlier count inside window across both surviving and fully-dropped market-days:
    let mktValidInWindow = 0;
    for (const pt of series) {
      if (pt.observed_date < options.from || pt.observed_date > options.to) continue;
      mktValidInWindow += pt.total_raw_quotes;
      allWindowMarketMedians.push(pt.representative_modal_price);
      totalValidQuotes += pt.quote_count;
      totalScreenedOutliers += pt.screened_outlier_count;
      if (pt.min_price < globalMin) globalMin = pt.min_price;
      if (pt.max_price > globalMax) globalMax = pt.max_price;
      if (pt.high_intraday_dispersion) highDispersionDays += 1;
      if (pt.quote_count >= 2 && (maxSpreadPct === null || pt.spread_pct > maxSpreadPct)) {
        maxSpreadPct = pt.spread_pct;
      }
      const list = inWindowByDate.get(pt.observed_date);
      if (list) list.push(pt);
      else inWindowByDate.set(pt.observed_date, [pt]);
    }
    // Account for market-days where 100% of quotes in [from, to] were anomalous/screened:
    let rawMarketWindowCount = 0;
    for (const r of mktRows) {
      if (
        r.observed_date >= options.from &&
        r.observed_date <= options.to &&
        positiveNumber(r.modal_price) !== null
      ) {
        rawMarketWindowCount += 1;
      }
    }
    if (rawMarketWindowCount > mktValidInWindow) {
      totalScreenedOutliers += rawMarketWindowCount - mktValidInWindow;
    }
  }

  /** @type {Map<string, { representative_modal_price: number | null, quote_count: number, screened_outlier_count: number, spread_pct: number | null, high_intraday_dispersion: boolean, min_price: number | null, max_price: number | null }>} */
  const byDate = new Map();
  for (const [d, pts] of inWindowByDate) {
    const dayMedians = pts.map((p) => p.representative_modal_price);
    const quoteCount = pts.reduce((a, p) => a + p.quote_count, 0);
    const outliers = pts.reduce((a, p) => a + p.screened_outlier_count, 0);
    const multiQuoteSpreads = pts.filter((p) => p.quote_count >= 2).map((p) => p.spread_pct);
    const spreadPct =
      multiQuoteSpreads.length > 0 ? Math.max(...multiQuoteSpreads) : pts.length >= 1 ? 0 : null;
    byDate.set(d, {
      representative_modal_price: exactMedian(dayMedians),
      quote_count: quoteCount,
      screened_outlier_count: outliers,
      spread_pct: spreadPct,
      high_intraday_dispersion: pts.some((p) => p.high_intraday_dispersion),
      min_price: round2(Math.min(...pts.map((p) => p.min_price))),
      max_price: round2(Math.max(...pts.map((p) => p.max_price))),
    });
  }

  return {
    summary: {
      representative_modal_price: exactMedian(allWindowMarketMedians),
      representative_min_price: Number.isFinite(globalMin) ? round2(globalMin) : null,
      representative_max_price: Number.isFinite(globalMax) ? round2(globalMax) : null,
      quote_count: totalValidQuotes,
      screened_outlier_count: totalScreenedOutliers,
      high_dispersion_days: highDispersionDays,
      max_intraday_spread_pct:
        maxSpreadPct !== null ? maxSpreadPct : totalValidQuotes > 0 ? 0 : null,
      high_intraday_dispersion: highDispersionDays > 0,
    },
    byDate,
  };
}

/**
 * Computes per-market latest-date representative price summary for `/api/v1/mandi-prices/latest`.
 *
 * @param {readonly QuoteCandidateRow[]} candidateRows
 * @param {ReadonlyMap<string, string>} targetDatesByMarket `market_id -> observed_date`
 */
export function computeLatestRepresentativePrices(candidateRows, targetDatesByMarket) {
  /** @type {Map<string, QuoteCandidateRow[]>} */
  const byMarket = new Map();
  for (const r of candidateRows) {
    const list = byMarket.get(r.market_id);
    if (list) list.push(r);
    else byMarket.set(r.market_id, [r]);
  }

  /**
   * @type {Map<string, {
   *   modal_price: number | null,
   *   min_price: number | null,
   *   max_price: number | null,
   *   quote_count: number,
   *   total_raw_quotes: number,
   *   screened_outlier_count: number,
   *   spread_pct: number | null,
   *   high_intraday_dispersion: boolean,
   *   method: 'causal_screened_daily_median',
   *   unavailable_reason: string | null,
   * }>}
   */
  const out = new Map();

  for (const [marketId, targetDate] of targetDatesByMarket) {
    const rows = (byMarket.get(marketId) ?? []).filter(
      (r) => String(r.observed_date) <= targetDate,
    );
    const targetRows = rows.filter((r) => String(r.observed_date) === targetDate);
    const totalRawOnTarget = targetRows.filter(
      (r) => positiveNumber(r.modal_price) !== null,
    ).length;

    const unitInfo = inspectUnits(targetRows.length > 0 ? targetRows : rows);
    if (unitInfo.mixedUnits || unitInfo.unsupportedUnit) {
      out.set(marketId, {
        modal_price: null,
        min_price: null,
        max_price: null,
        quote_count: 0,
        total_raw_quotes: totalRawOnTarget,
        screened_outlier_count: 0,
        spread_pct: null,
        high_intraday_dispersion: false,
        method: 'causal_screened_daily_median',
        unavailable_reason: unitInfo.mixedUnits ? 'mixed_units' : 'unsupported_unit',
      });
      continue;
    }

    const series = computeMarketDailySeries(rows, targetDate);
    const hit = series.find((p) => p.observed_date === targetDate);
    if (!hit) {
      out.set(marketId, {
        modal_price: null,
        min_price: null,
        max_price: null,
        quote_count: 0,
        total_raw_quotes: totalRawOnTarget,
        screened_outlier_count: totalRawOnTarget,
        spread_pct: null,
        high_intraday_dispersion: false,
        method: 'causal_screened_daily_median',
        unavailable_reason: totalRawOnTarget > 0 ? 'screened_as_outlier' : 'no_valid_quotes',
      });
      continue;
    }

    out.set(marketId, {
      modal_price: hit.representative_modal_price,
      min_price: hit.min_price,
      max_price: hit.max_price,
      quote_count: hit.quote_count,
      total_raw_quotes: hit.total_raw_quotes,
      screened_outlier_count: hit.screened_outlier_count,
      spread_pct: hit.spread_pct,
      high_intraday_dispersion: hit.high_intraday_dispersion,
      method: 'causal_screened_daily_median',
      unavailable_reason: null,
    });
  }

  return out;
}
