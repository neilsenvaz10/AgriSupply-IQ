/**
 * Commodities the forecasting service can forecast (the API and the intelligence service keep the
 * same allow-list). Being on this list does NOT make a market forecastable: every market is still
 * checked for 365 clean days, 60% coverage and a 31-day maximum gap, and backtested.
 */
export const FORECAST_COMMODITY_NAMES = Object.freeze(['Potato', 'Onion', 'Wheat']);

/** "Potato, Onion and Wheat" */
export const FORECAST_COMMODITY_LABEL = 'Potato, Onion and Wheat';

/**
 * @param {string | null | undefined} name
 * @returns {boolean}
 */
export function isForecastCommodity(name) {
  const wanted = String(name ?? '')
    .trim()
    .toLowerCase();
  return FORECAST_COMMODITY_NAMES.some((n) => n.toLowerCase() === wanted);
}
