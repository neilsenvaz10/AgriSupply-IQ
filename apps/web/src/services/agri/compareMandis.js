/**
 * Pure client-side calculation helpers for Compare Mandis (Milestone 14.4).
 *
 * Guarantees:
 *  - Uses exact decimal math (scaled to paise / integers) so farmer-entered costs never drift.
 *  - Never invents distances, freight, or mandi fees: blank inputs stay `null` (not assumed 0).
 *  - Never merges incompatible units or turns missing prices into 0.
 */

export const MAX_COST_INR_PER_QUINTAL = 5000;
export const MIN_COMPARE_MARKETS = 2;
export const MAX_COMPARE_MARKETS = 5;

/**
 * Parses an optional non-negative INR/quintal cost input entered by the farmer.
 *
 * @param {string | undefined} raw
 * @returns {{ value: number | null, error: string | null }}
 */
export function parseCostInput(raw) {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return { value: null, error: null };
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(trimmed)) {
    return { value: null, error: 'Enter a valid amount (up to 2 decimal places).' };
  }
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) {
    return { value: null, error: 'Cost cannot be negative.' };
  }
  if (n > MAX_COST_INR_PER_QUINTAL) {
    return { value: null, error: `Cost cannot exceed ₹${MAX_COST_INR_PER_QUINTAL}/qtl.` };
  }
  return { value: n, error: null };
}

/** @param {number} n */
const toPaise = (n) => Math.round(n * 100);

/**
 * Computes indicative net price after subtracting ONLY farmer-entered transport and market fees.
 *
 * @param {any} item API entry from `/api/v1/mandi-prices/compare`
 * @param {{ transport?: string, marketFee?: string }} inputs
 */
export function computeComparisonRow(item, inputs = {}) {
  const transport = parseCostInput(inputs.transport);
  const fee = parseCostInput(inputs.marketFee);
  const lp = item?.latest_price ?? null;
  const grossPrice =
    lp &&
    typeof lp.representative_modal_price === 'number' &&
    Number.isFinite(lp.representative_modal_price)
      ? lp.representative_modal_price
      : null;

  const hasEnteredCosts = transport.value !== null || fee.value !== null;
  const costError = transport.error ?? fee.error;
  const totalEnteredCosts =
    !costError && hasEnteredCosts
      ? (toPaise(transport.value ?? 0) + toPaise(fee.value ?? 0)) / 100
      : null;
  const netPrice =
    grossPrice !== null && !costError
      ? totalEnteredCosts !== null
        ? (toPaise(grossPrice) - toPaise(totalEnteredCosts)) / 100
        : grossPrice
      : null;

  return {
    item,
    marketId: item.market.id,
    marketName: item.market.name,
    grossPrice,
    transport,
    fee,
    hasEnteredCosts,
    costError,
    totalEnteredCosts,
    netPrice,
  };
}

/**
 * Deterministic sorting for comparison rows; unpriced mandis always sort last.
 *
 * @param {Array<ReturnType<typeof computeComparisonRow>>} rows
 * @param {'gross' | 'net' | 'newest' | 'spread'} sortBy
 */
export function sortComparisonRows(rows, sortBy) {
  return [...rows].sort((a, b) => {
    const aHas = a.grossPrice !== null;
    const bHas = b.grossPrice !== null;
    if (aHas !== bHas) return aHas ? -1 : 1;

    if (sortBy === 'net') {
      const av = a.netPrice;
      const bv = b.netPrice;
      if (av === null && bv !== null) return 1;
      if (av !== null && bv === null) return -1;
      if (av !== null && bv !== null && av !== bv) return bv - av;
    } else if (sortBy === 'newest') {
      const ad = a.item.latest_price?.observed_date ?? '';
      const bd = b.item.latest_price?.observed_date ?? '';
      if (ad !== bd) return bd.localeCompare(ad);
    } else if (sortBy === 'spread') {
      const as = a.item.latest_price?.spread_pct ?? Number.POSITIVE_INFINITY;
      const bs = b.item.latest_price?.spread_pct ?? Number.POSITIVE_INFINITY;
      if (as !== bs) return as - bs;
    } else if (a.grossPrice !== null && b.grossPrice !== null && a.grossPrice !== b.grossPrice) {
      return b.grossPrice - a.grossPrice;
    }

    return a.marketName.localeCompare(b.marketName);
  });
}
