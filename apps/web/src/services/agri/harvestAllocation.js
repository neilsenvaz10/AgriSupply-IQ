/**
 * Pure client-side engine for Harvest Allocation MVP (Step 2).
 *
 * Strictly transparent, deterministic arithmetic using:
 *  - Verified causal daily medians from `GET /api/v1/mandi-prices/compare`
 *  - Optional validated AI forecasts from `GET /api/v1/forecasts/mandi` (Potato, Onion, Wheat only)
 *  - Optional farmer-entered per-mandi costs (blank by default)
 *
 * Never invents transport distances, freight rates, mandi fees, capacities, spoilage rates, or
 * crash-risk scores, and never promises guaranteed returns.
 */

import {
  STALE_OBSERVATION_DAYS,
  computeObservedAgeDays,
  parseOptionalCost,
  parseQuantityQuintals,
} from './whatIfSimulator';

export const MIN_ALLOCATION_MARKETS = 2;
export const MAX_ALLOCATION_MARKETS = 5;
export const DATE_MISMATCH_DAYS = 3;
export const HIGH_SPREAD_PCT = 20;
export { STALE_OBSERVATION_DAYS };

/** @type {readonly ['conservative', 'balanced', 'aggressive']} */
export const ALLOCATION_STRATEGIES = Object.freeze(['conservative', 'balanced', 'aggressive']);

const STRATEGY_CAPS = Object.freeze({
  conservative: 50,
  balanced: 65,
  aggressive: 100,
});

const round2 = (/** @type {number} */ v) => Math.round(v * 100) / 100;
const round4 = (/** @type {number} */ v) => Math.round(v * 10_000) / 10_000;

/**
 * Distributes integer percentage points summing to EXACTLY `targetSum` (default 100) using the
 * largest-remainder method while respecting an optional per-entry upper cap.
 *
 * @param {Array<{ id: string, score: number }>} entries
 * @param {{ targetSum?: number, cap?: number }} [options]
 * @returns {Record<string, number>}
 */
export function distributePercentages(entries, { targetSum = 100, cap = 100 } = {}) {
  /** @type {Record<string, number>} */
  const out = {};
  if (entries.length === 0) return out;
  for (const e of entries) out[e.id] = 0;

  // If total capacity cannot reach targetSum (e.g., 1 entry capped at 50%), relax cap proportionally.
  const effectiveCap = cap * entries.length < targetSum ? targetSum : cap;

  let remaining = targetSum;
  /** @type {Array<{ id: string, score: number }>} */
  let active = entries.map((e) => ({ id: e.id, score: Math.max(0, e.score) }));

  for (
    let guard = 0;
    guard < entries.length + 2 && remaining > 0 && active.length > 0;
    guard += 1
  ) {
    const scoreSum = active.reduce((acc, e) => acc + e.score, 0);
    const weights =
      scoreSum > 0
        ? active.map((e) => ({ ...e, exact: (e.score / scoreSum) * remaining }))
        : active.map((e) => ({ ...e, exact: remaining / active.length }));

    const capped = weights.filter((w) => out[w.id] + w.exact > effectiveCap + 1e-9);
    if (capped.length > 0) {
      for (const w of capped) {
        const room = Math.max(0, effectiveCap - out[w.id]);
        out[w.id] += room;
        remaining -= room;
      }
      const cappedIds = new Set(capped.map((c) => c.id));
      active = active.filter((a) => !cappedIds.has(a.id));
      continue;
    }

    const floors = weights.map((w) => ({
      id: w.id,
      floor: Math.floor(w.exact),
      frac: w.exact - Math.floor(w.exact),
    }));
    let assigned = 0;
    for (const f of floors) {
      out[f.id] += f.floor;
      assigned += f.floor;
    }
    let leftover = remaining - assigned;
    floors.sort((a, b) => (b.frac !== a.frac ? b.frac - a.frac : a.id.localeCompare(b.id)));
    for (const f of floors) {
      if (leftover <= 0) break;
      if (out[f.id] < effectiveCap) {
        out[f.id] += 1;
        leftover -= 1;
      }
    }
    remaining = leftover;
    break;
  }

  return out;
}

/**
 * Rebalances percentages when a farmer moves one mandi's slider to `newPct` (0..100).
 * Keeps total across `pricedIds` equal to EXACTLY 100%.
 *
 * @param {Record<string, number>} current
 * @param {string} changedId
 * @param {number} newPct
 * @param {readonly string[]} pricedIds
 * @returns {Record<string, number>}
 */
export function rebalancePercentages(current, changedId, newPct, pricedIds) {
  if (!pricedIds.includes(changedId)) return { ...current };
  if (pricedIds.length === 1) return { [changedId]: 100 };

  const clamped = Math.max(0, Math.min(100, Math.round(newPct)));
  const remainder = 100 - clamped;
  const others = pricedIds.filter((id) => id !== changedId);
  const otherEntries = others.map((id) => ({ id, score: Math.max(0, current[id] ?? 0) }));
  const redistributed = distributePercentages(otherEntries, { targetSum: remainder, cap: 100 });
  return { ...redistributed, [changedId]: clamped };
}

/**
 * Computes transparent suggested percentages for the chosen strategy.
 *
 * @param {Array<{
 *   marketId: string,
 *   netPricePerQtl: number | null,
 *   conservativeScore: number | null,
 *   spreadPct: number | null,
 *   ageDays: number | null,
 * }>} candidates
 * @param {'conservative' | 'balanced' | 'aggressive'} strategy
 * @returns {{ pctById: Record<string, number>, allNonPositive: boolean }}
 */
export function computeAllocationWeights(candidates, strategy) {
  const priced = candidates.filter((c) => c.netPricePerQtl !== null);
  /** @type {Record<string, number>} */
  const pctById = {};
  for (const c of candidates) pctById[c.marketId] = 0;
  if (priced.length === 0) return { pctById, allNonPositive: false };

  const allNonPositive = priced.every((c) => (c.netPricePerQtl ?? 0) <= 0);
  if (allNonPositive) {
    const equal = distributePercentages(
      priced.map((c) => ({ id: c.marketId, score: 1 })),
      { targetSum: 100, cap: strategy === 'conservative' ? 50 : 100 },
    );
    return { pctById: { ...pctById, ...equal }, allNonPositive: true };
  }

  if (strategy === 'aggressive') {
    const ranked = [...priced].sort((a, b) => {
      const diff = (b.netPricePerQtl ?? -Infinity) - (a.netPricePerQtl ?? -Infinity);
      if (diff !== 0) return diff;
      return a.marketId.localeCompare(b.marketId);
    });
    pctById[ranked[0].marketId] = 100;
    return { pctById, allNonPositive: false };
  }

  const cap = STRATEGY_CAPS[strategy];
  const scored = priced.map((c) => {
    const base =
      strategy === 'conservative'
        ? Math.max(0, c.conservativeScore ?? c.netPricePerQtl ?? 0)
        : Math.max(0, c.netPricePerQtl ?? 0);
    const spread = Math.max(0, c.spreadPct ?? 0);
    const spreadFactor =
      strategy === 'conservative' ? 1 / (1 + spread / 100) : 1 / (1 + spread / 200);
    const freshnessFactor =
      strategy === 'conservative' && c.ageDays !== null && c.ageDays > STALE_OBSERVATION_DAYS
        ? 0.75
        : 1;
    return { id: c.marketId, score: base * spreadFactor * freshnessFactor };
  });

  const distributed = distributePercentages(scored, { targetSum: 100, cap });
  return { pctById: { ...pctById, ...distributed }, allNonPositive: false };
}

/**
 * Extracts one validated forecast horizon point (if present) from a `/forecasts/mandi` response.
 *
 * @param {any} forecastResult
 * @param {number} horizonDays
 */
export function extractForecastHorizon(forecastResult, horizonDays) {
  if (
    !forecastResult ||
    forecastResult.status !== 'available' ||
    !forecastResult.forecast ||
    !Array.isArray(forecastResult.forecast.points)
  ) {
    return null;
  }
  const pt = forecastResult.forecast.points.find((p) => Number(p.horizon_days) === horizonDays);
  if (!pt) return null;
  const point = Number(pt.point_price);
  const lower = Number(pt.lower_price);
  const upper = Number(pt.upper_price);
  if (!Number.isFinite(point) || !Number.isFinite(lower) || !Number.isFinite(upper)) return null;
  return {
    horizonDays,
    cutoffDate: String(forecastResult.forecast.cutoff_date ?? ''),
    targetDate: pt.target_date ? String(pt.target_date) : null,
    pointPrice: point,
    lowerPrice: lower,
    upperPrice: upper,
  };
}

/**
 * Computes the complete transparent harvest allocation plan for 2..5 selected mandis.
 *
 * @param {{
 *   items: any[],
 *   costsByMarket: Record<string, { transport?: string, handling?: string, otherFees?: string }>,
 *   forecastsByMarket?: Record<string, any>,
 *   quantityText: string,
 *   strategy: 'conservative' | 'balanced' | 'aggressive',
 *   priceBasis: 'observed' | 'forecast_1d' | 'forecast_3d' | 'forecast_7d',
 *   manualPctByMarket?: Record<string, number> | null,
 *   now?: Date,
 * }} input
 */
export function computeAllocationPlan(input) {
  const qty = parseQuantityQuintals(input.quantityText);
  const horizonDays =
    input.priceBasis === 'forecast_1d'
      ? 1
      : input.priceBasis === 'forecast_3d'
        ? 3
        : input.priceBasis === 'forecast_7d'
          ? 7
          : null;

  /** @type {Record<string, { transport: string | null, handling: string | null, otherFees: string | null }>} */
  const costErrorsByMarket = {};
  /** @type {string[]} */
  const errors = [];
  if (qty.error) errors.push(qty.error);

  const candidates = input.items.map((item) => {
    const marketId = String(item.market.id);
    const lp = item?.latest_price ?? null;
    const observedPricePerQtl =
      lp &&
      typeof lp.representative_modal_price === 'number' &&
      Number.isFinite(lp.representative_modal_price) &&
      lp.representative_modal_price > 0
        ? lp.representative_modal_price
        : null;
    const observedDate = lp?.observed_date ? String(lp.observed_date) : null;
    const ageDays = computeObservedAgeDays(observedDate, input.now);
    const isStale = ageDays !== null && ageDays > STALE_OBSERVATION_DAYS;
    const quoteCount =
      lp && typeof lp.quote_count === 'number' && Number.isFinite(lp.quote_count)
        ? lp.quote_count
        : null;
    const spreadPct =
      lp && typeof lp.spread_pct === 'number' && Number.isFinite(lp.spread_pct)
        ? lp.spread_pct
        : null;
    const highDispersion = Boolean(
      lp?.high_intraday_dispersion || (spreadPct !== null && spreadPct > HIGH_SPREAD_PCT),
    );

    const rawCosts = input.costsByMarket[marketId] ?? {};
    const transport = parseOptionalCost(rawCosts.transport, `${item.market.name} transport`);
    const handling = parseOptionalCost(rawCosts.handling, `${item.market.name} handling`);
    const otherFees = parseOptionalCost(rawCosts.otherFees, `${item.market.name} other fees`);
    const hasCostError = Boolean(transport.error || handling.error || otherFees.error);
    costErrorsByMarket[marketId] = {
      transport: transport.error,
      handling: handling.error,
      otherFees: otherFees.error,
    };
    if (transport.error) errors.push(transport.error);
    if (handling.error) errors.push(handling.error);
    if (otherFees.error) errors.push(otherFees.error);

    const totalCostPerQtl = round2(transport.value + handling.value + otherFees.value);
    const hasEnteredCosts = transport.entered || handling.entered || otherFees.entered;

    const forecastResult = input.forecastsByMarket?.[marketId] ?? null;
    const forecastPt =
      horizonDays !== null ? extractForecastHorizon(forecastResult, horizonDays) : null;
    const usingForecast = horizonDays !== null && forecastPt !== null;
    const activePricePerQtl =
      horizonDays !== null && forecastPt !== null ? forecastPt.pointPrice : observedPricePerQtl;
    const priceSource = usingForecast ? 'ai_forecast' : 'historical_observed';

    const netPricePerQtl =
      activePricePerQtl !== null && !hasCostError
        ? round2(activePricePerQtl - totalCostPerQtl)
        : null;
    const conservativePrice =
      horizonDays !== null && forecastPt !== null ? forecastPt.lowerPrice : observedPricePerQtl;
    const conservativeScore =
      conservativePrice !== null && !hasCostError
        ? round2(conservativePrice - totalCostPerQtl)
        : null;

    return {
      item,
      marketId,
      marketName: String(item.market.name),
      stateName: String(item.market.state?.name ?? ''),
      districtName: item.market.district?.name ? String(item.market.district.name) : null,
      observedPricePerQtl,
      observedDate,
      ageDays,
      isStale,
      quoteCount,
      spreadPct,
      highDispersion,
      transport,
      handling,
      otherFees,
      totalCostPerQtl,
      hasEnteredCosts,
      hasCostError,
      forecastPt,
      forecastFallback: Boolean(
        horizonDays !== null && !forecastPt && observedPricePerQtl !== null,
      ),
      usingForecast,
      activePricePerQtl,
      priceSource,
      netPricePerQtl,
      conservativeScore,
    };
  });

  // Date mismatch check across priced mandis (observed dates).
  const obsDates = candidates
    .map((c) => c.observedDate)
    .filter((d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort();
  let dateMismatchDays = 0;
  if (obsDates.length >= 2) {
    const firstMs = Date.parse(`${obsDates[0]}T00:00:00Z`);
    const lastMs = Date.parse(`${obsDates[obsDates.length - 1]}T00:00:00Z`);
    dateMismatchDays = Math.round((lastMs - firstMs) / 86_400_000);
  }
  const hasDateMismatch = dateMismatchDays > DATE_MISMATCH_DAYS;

  const { pctById: suggestedPct, allNonPositive } = computeAllocationWeights(
    candidates,
    input.strategy,
  );
  const pricedIds = candidates.filter((c) => c.netPricePerQtl !== null).map((c) => c.marketId);
  const isManual = Boolean(input.manualPctByMarket);

  /** @type {Record<string, number>} */
  let effectivePct = suggestedPct;
  if (input.manualPctByMarket && pricedIds.length > 0) {
    const manualEntries = pricedIds.map((id) => ({
      id,
      score: Math.max(0, Number(input.manualPctByMarket?.[id] ?? 0)),
    }));
    const manualTotal = manualEntries.reduce((acc, e) => acc + e.score, 0);
    effectivePct = {};
    for (const c of candidates) effectivePct[c.marketId] = 0;
    const normalized =
      manualTotal === 100
        ? Object.fromEntries(manualEntries.map((e) => [e.id, Math.round(e.score)]))
        : distributePercentages(manualEntries, { targetSum: 100, cap: 100 });
    effectivePct = { ...effectivePct, ...normalized };
  }

  const quantityOk = qty.value !== null;
  const totalQty = qty.value ?? 0;

  // Allocate exact quantities using 1/10,000th quintal integer units so totals conserve strictly.
  const scaledTotal = Math.round(totalQty * 10_000);
  /** @type {Record<string, number>} */
  const qtlById = {};
  for (const c of candidates) qtlById[c.marketId] = 0;
  if (quantityOk && pricedIds.length > 0) {
    let assignedScaled = 0;
    let largestId = pricedIds[0];
    let largestPct = -1;
    for (const id of pricedIds) {
      const pct = effectivePct[id] ?? 0;
      const units = Math.floor((scaledTotal * pct) / 100);
      qtlById[id] = units;
      assignedScaled += units;
      if (pct > largestPct) {
        largestPct = pct;
        largestId = id;
      }
    }
    qtlById[largestId] += scaledTotal - assignedScaled;
  }

  const rows = candidates.map((c) => {
    const allocationPct = effectivePct[c.marketId] ?? 0;
    const allocatedQtl = round4((qtlById[c.marketId] ?? 0) / 10_000);
    const grossRevenueInr =
      quantityOk && c.activePricePerQtl !== null
        ? round2(allocatedQtl * c.activePricePerQtl)
        : null;
    const totalCostInr = quantityOk ? round2(allocatedQtl * c.totalCostPerQtl) : null;
    const estimatedNetProceedsInr =
      quantityOk && grossRevenueInr !== null && totalCostInr !== null
        ? round2(grossRevenueInr - totalCostInr)
        : null;
    return {
      ...c,
      allocationPct,
      allocatedQtl,
      grossRevenueInr,
      totalCostInr,
      estimatedNetProceedsInr,
    };
  });

  const pricedRows = rows.filter((r) => r.activePricePerQtl !== null);
  const excludedCount = rows.length - pricedRows.length;
  const totalGrossInr = quantityOk
    ? round2(pricedRows.reduce((acc, r) => acc + (r.grossRevenueInr ?? 0), 0))
    : null;
  const totalCostsInr = quantityOk
    ? round2(pricedRows.reduce((acc, r) => acc + (r.totalCostInr ?? 0), 0))
    : null;
  const totalNetProceedsInr = quantityOk
    ? round2(pricedRows.reduce((acc, r) => acc + (r.estimatedNetProceedsInr ?? 0), 0))
    : null;

  /** @type {{ marketId: string, marketName: string, netProceedsInr: number } | null} */
  let bestSingleMandi = null;
  if (quantityOk && !errors.length && pricedRows.length > 0) {
    for (const r of pricedRows) {
      if (r.netPricePerQtl === null) continue;
      const singleNet = round2(totalQty * r.netPricePerQtl);
      if (!bestSingleMandi || singleNet > bestSingleMandi.netProceedsInr) {
        bestSingleMandi = {
          marketId: r.marketId,
          marketName: r.marketName,
          netProceedsInr: singleNet,
        };
      }
    }
  }
  const deltaVsBestSingleInr =
    totalNetProceedsInr !== null && bestSingleMandi !== null
      ? round2(totalNetProceedsInr - bestSingleMandi.netProceedsInr)
      : null;

  /** @type {string[]} */
  const rationale = [];
  if (isManual) {
    rationale.push('Showing your manually adjusted split (sliders always sum to 100%).');
  } else if (input.strategy === 'conservative') {
    rationale.push(
      'Conservative weights mandis by downside-aware net price (80% lower forecast bound when enabled, else observed median), dampens high intraday spread (>20%) and older reports (>60 days), and caps any single mandi at 50%.',
    );
  } else if (input.strategy === 'balanced') {
    rationale.push(
      'Balanced splits proportionally to estimated net price per quintal with mild dampening for high intraday spread, and caps any single mandi at 65%.',
    );
  } else {
    rationale.push(
      'Aggressive puts 100% into the single highest estimated net-price mandi. Diversifying across 2 or more mandis reduces single-market exposure.',
    );
  }
  if (allNonPositive) {
    rationale.push('Entered costs equal or exceed the reference price at every selected mandi.');
  }
  if (excludedCount > 0) {
    rationale.push(`${excludedCount} selected mandi(s) have no valid price and received 0%.`);
  }
  if (rows.some((r) => r.forecastFallback)) {
    rationale.push(
      'Some selected mandis did not have an eligible AI forecast for this horizon and used their latest historical observed daily median instead.',
    );
  }
  if (hasDateMismatch) {
    rationale.push(
      `Selected mandi reports span ${dateMismatchDays} days. Prices from different days may not be directly comparable.`,
    );
  }
  if (rows.some((r) => r.isStale)) {
    rationale.push(
      'One or more selected mandis have observed reports older than 60 days. Confirm local mandi rates before dispatching.',
    );
  }

  return {
    ok: errors.length === 0 && pricedRows.length > 0,
    quantityQtl: quantityOk ? totalQty : null,
    quantityError: qty.error,
    costErrorsByMarket,
    errors,
    rows,
    pricedIds,
    pricedCount: pricedRows.length,
    excludedCount,
    totalPct: pricedRows.reduce((acc, r) => acc + r.allocationPct, 0),
    totalGrossInr,
    totalCostsInr,
    totalNetProceedsInr,
    bestSingleMandi,
    deltaVsBestSingleInr,
    dateMismatchDays,
    hasDateMismatch,
    allNonPositive,
    isManual,
    suggestedPct,
    rationale,
  };
}
