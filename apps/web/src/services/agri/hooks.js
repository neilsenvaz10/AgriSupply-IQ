import { historical } from './historical';
import { useApiQuery, usePagedQuery } from './useApiQuery';

/**
 * Screen-level data hooks over the historical market endpoints. Each one returns the standard
 * DataState (`status`, `data`, `reason`, `retry`) or, for paged lists, the pager object from
 * `usePagedQuery`. Nothing here supplies data itself.
 */

export const MARKET_PAGE_SIZE = 50;
export const OBSERVATION_PAGE_SIZE = 50;

export const STATE_OBSERVATION_PAGE_SIZE = 50;
export const LATEST_PAGE_SIZE = 50;
export const ELIGIBLE_MARKET_PAGE_SIZE = 24;

/** Dataset coverage, date ranges and geography verification counts. */
export function useCoverage() {
  return useApiQuery('coverage', async (client, signal) => {
    const { data, meta } = await historical.coverage(client, signal);
    return { coverage: data, meta };
  });
}

/** All states and union territories (36 in the provisional reference). */
export function useStates() {
  return useApiQuery('states', async (client, signal) => {
    const page = await historical.states(client, { limit: 100 }, signal);
    return { items: page.data, hasMore: page.pagination.has_more };
  });
}

/**
 * Districts of one state. Disabled until a state is chosen, so the district filter depends on it.
 *
 * @param {string} stateId
 */
export function useDistricts(stateId) {
  return useApiQuery(
    `districts:${stateId}`,
    async (client, signal) => {
      const page = await historical.districts(client, { state_id: stateId, limit: 500 }, signal);
      return { items: page.data, hasMore: page.pagination.has_more };
    },
    { enabled: Boolean(stateId), unavailableReason: 'Choose a state first.' },
  );
}

/** The commodity catalogue with observed coverage per granularity (all commodities, one page). */
export function useCommodityCatalogue() {
  return useApiQuery('commodities', async (client, signal) => {
    const page = await historical.commodities(client, { limit: 500 }, signal);
    return { items: page.data, truncated: page.pagination.has_more, meta: page.meta };
  });
}

/**
 * The market directory, server-side paginated and filtered.
 *
 * @param {{ stateId?: string, districtId?: string, districtStatus?: string, q?: string }} [filters]
 * @param {{ enabled?: boolean, pageSize?: number }} [options]
 */
export function useMarketDirectory(
  { stateId = '', districtId = '', districtStatus = '', q = '' } = {},
  { enabled = true, pageSize = MARKET_PAGE_SIZE } = {},
) {
  const params = { state_id: stateId, district_id: districtId, district_status: districtStatus, q };
  return usePagedQuery(
    JSON.stringify(['markets', params, pageSize]),
    (client, cursor, signal) =>
      historical.markets(client, { ...params, limit: pageSize, cursor }, signal),
    { enabled },
  );
}

/**
 * One market with its mandi-price coverage.
 *
 * @param {string} marketId
 */
export function useMarketDetail(marketId) {
  return useApiQuery(
    `market:${marketId}`,
    async (client, signal) => (await historical.market(client, marketId, signal)).data,
    { enabled: Boolean(marketId), unavailableReason: 'Choose a market first.' },
  );
}

/**
 * Historical MANDI-level observations, server-side paginated. Only mandi rows: a missing mandi
 * price is never replaced by a state or national value. Disabled until the request is valid
 * (a window of at most 366 days and one of market, commodity, state, or district).
 *
 * @param {{ marketId?: string, commodityId?: string, stateId?: string, districtId?: string, districtStatus?: string, from?: string, to?: string }} filters
 * @param {{ enabled?: boolean, unavailableReason?: string, pageSize?: number }} [options]
 */
export function useMandiObservations(
  {
    marketId = '',
    commodityId = '',
    stateId = '',
    districtId = '',
    districtStatus = '',
    from = '',
    to = '',
  },
  {
    enabled = true,
    unavailableReason = 'Choose filters first.',
    pageSize = OBSERVATION_PAGE_SIZE,
  } = {},
) {
  const params = {
    market_id: marketId,
    commodity_id: commodityId,
    state_id: stateId,
    district_id: districtId,
    district_status: districtStatus,
    from,
    to,
  };
  const ready =
    enabled && Boolean(from && to && (marketId || commodityId || stateId || districtId));
  return usePagedQuery(
    JSON.stringify(['mandi-prices', params, pageSize]),
    (client, cursor, signal) =>
      historical.mandiPrices(client, { ...params, limit: pageSize, cursor }, signal),
    { enabled: ready, unavailableReason },
  );
}

/**
 * Aggregated historical MANDI price summary and daily modal series for one commodity in a date
 * window of up to 366 days. Missing days remain absent (never interpolated).
 *
 * @param {{ commodityId?: string, stateId?: string, districtId?: string, marketId?: string, districtStatus?: string, from?: string, to?: string }} filters
 * @param {{ enabled?: boolean, unavailableReason?: string }} [options]
 */
export function useMandiSummary(
  {
    commodityId = '',
    stateId = '',
    districtId = '',
    marketId = '',
    districtStatus = '',
    from = '',
    to = '',
  },
  { enabled = true, unavailableReason = 'Choose a commodity and date window first.' } = {},
) {
  const params = {
    commodity_id: commodityId,
    state_id: stateId,
    district_id: districtId,
    market_id: marketId,
    district_status: districtStatus,
    from,
    to,
  };
  const ready = enabled && Boolean(commodityId && from && to);
  return useApiQuery(
    JSON.stringify(['mandi-price-summary', params]),
    async (client, signal) => {
      const { data, meta } = await historical.mandiPriceSummary(client, params, signal);
      return { summary: data.summary, series: data.series, meta };
    },
    { enabled: ready, unavailableReason },
  );
}

/**
 * Causal 1-, 3-, and 7-day mandi price forecast (`GET /api/v1/forecasts/mandi`). Disabled until
 * both a commodity and a market are chosen. Historical actuals and model estimates stay separated.
 *
 * @param {{ commodityId?: string, marketId?: string, horizons?: string, asOfDate?: string, windowDays?: number }} filters
 * @param {{ enabled?: boolean, unavailableReason?: string }} [options]
 */
export function useMandiForecast(
  { commodityId = '', marketId = '', horizons = '1,3,7', asOfDate = '', windowDays = 90 },
  { enabled = true, unavailableReason = 'Choose a commodity and mandi first.' } = {},
) {
  const params = {
    commodity_id: commodityId,
    market_id: marketId,
    horizons,
    as_of_date: asOfDate,
    window_days: windowDays,
  };
  const ready = enabled && Boolean(commodityId && marketId);
  return useApiQuery(
    JSON.stringify(['mandi-forecast', params]),
    async (client, signal) => {
      const { data, meta } = await historical.mandiForecast(client, params, signal);
      return { result: data, meta };
    },
    { enabled: ready, unavailableReason },
  );
}

/**
 * Markets verified against the continuity & backtest eligibility criteria
 * (`GET /api/v1/forecasts/eligible-markets`).
 *
 * @param {{ commodityId?: string, stateId?: string, districtId?: string, q?: string }} [filters]
 * @param {{ enabled?: boolean, pageSize?: number }} [options]
 */
export function useEligibleForecastMarkets(
  { commodityId = '', stateId = '', districtId = '', q = '' } = {},
  { enabled = true, pageSize = ELIGIBLE_MARKET_PAGE_SIZE } = {},
) {
  const params = {
    commodity_id: commodityId,
    state_id: stateId,
    district_id: districtId,
    q,
  };
  return usePagedQuery(
    JSON.stringify(['eligible-forecast-markets', params, pageSize]),
    (client, cursor, signal) =>
      historical.eligibleForecastMarkets(client, { ...params, limit: pageSize, cursor }, signal),
    { enabled, unavailableReason: 'Loading forecast-ready mandis.' },
  );
}

/**
 * Historical STATE-level observations (a state as a whole, never a mandi), server-side paginated.
 * Disabled until the request is valid: a window of at most 366 days and a state or a commodity.
 *
 * @param {{ stateId?: string, commodityId?: string, from?: string, to?: string }} filters
 * @param {{ enabled?: boolean, unavailableReason?: string, pageSize?: number }} [options]
 */
export function useStateObservations(
  { stateId = '', commodityId = '', from = '', to = '' },
  {
    enabled = true,
    unavailableReason = 'Choose a state or a commodity to see historical state-level prices.',
    pageSize = STATE_OBSERVATION_PAGE_SIZE,
  } = {},
) {
  const params = { state_id: stateId, commodity_id: commodityId, from, to };
  const ready = enabled && Boolean(from && to && (stateId || commodityId));
  return usePagedQuery(
    JSON.stringify(['state-prices', params, pageSize]),
    (client, cursor, signal) =>
      historical.statePrices(client, { ...params, limit: pageSize, cursor }, signal),
    { enabled: ready, unavailableReason },
  );
}

/**
 * Sources, files, load counters and recorded assumptions. Loaded only when `enabled`.
 *
 * @param {boolean} [enabled]
 */
export function useSources(enabled = true) {
  return useApiQuery(
    'sources',
    async (client, signal) => (await historical.sources(client, signal)).data,
    { enabled, unavailableReason: 'Not requested yet.' },
  );
}

/**
 * Geographic labels the sources used that could not be mapped. Loaded only when `enabled`.
 *
 * @param {boolean} [enabled]
 */
export function useUnresolvedGeography(enabled = true) {
  return useApiQuery(
    'unresolved',
    async (client, signal) => (await historical.unresolved(client, signal)).data,
    { enabled, unavailableReason: 'Not requested yet.' },
  );
}

/**
 * Compares 2 to 5 canonical mandis for one commodity using each mandi's latest causal daily
 * median (`GET /api/v1/mandi-prices/compare`). Disabled until commodity + 2..5 markets are chosen.
 *
 * @param {{ commodityId?: string, marketIds?: string[], asOfDate?: string }} filters
 * @param {{ enabled?: boolean }} [options]
 */
export function useCompareMandiPrices(
  { commodityId = '', marketIds = [], asOfDate = '' } = {},
  { enabled = true } = {},
) {
  const uniqueIds = [...new Set(marketIds.filter(Boolean))];
  const ready = enabled && Boolean(commodityId) && uniqueIds.length >= 2 && uniqueIds.length <= 5;
  const params = {
    commodity_id: commodityId,
    market_ids: uniqueIds.join(','),
    ...(asOfDate ? { as_of_date: asOfDate } : {}),
  };
  return useApiQuery(
    JSON.stringify(['compare-mandis', params]),
    (client, signal) => historical.compareMandiPrices(client, params, signal),
    {
      enabled: ready,
      unavailableReason:
        'Select a commodity and 2 to 5 mandis to compare their latest daily prices.',
    },
  );
}

/**
 * Each mandi's latest available observation of ONE commodity (`/mandi-prices/latest`), server-side
 * paginated. Disabled until a commodity is chosen. The page's `meta` carries the reference date and
 * the request time.
 *
 * @param {{ commodityId?: string, stateId?: string, districtId?: string }} filters
 * @param {{ pageSize?: number }} [options]
 */
export function useLatestMandiObservations(
  { commodityId = '', stateId = '', districtId = '' },
  { pageSize = LATEST_PAGE_SIZE } = {},
) {
  const params = { commodity_id: commodityId, state_id: stateId, district_id: districtId };
  return usePagedQuery(
    JSON.stringify(['latest', params, pageSize]),
    (client, cursor, signal) =>
      historical.latestMandiPrices(client, { ...params, limit: pageSize, cursor }, signal),
    { enabled: Boolean(commodityId), unavailableReason: 'Choose a commodity first.' },
  );
}
