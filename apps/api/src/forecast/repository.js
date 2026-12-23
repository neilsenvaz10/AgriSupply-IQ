import { rows } from '../market/db.js';
import { num } from '../market/policy.js';

/**
 * Parameterized, read-only SQL inputs for mandi price forecasting.
 * Never joins state/national tables and never interpolates missing dates.
 *
 * @typedef {import('../market/db.js').Client} Client
 */

export const MAX_FORECAST_OBSERVATIONS = 5000;
export const MIN_ELIGIBLE_OBSERVED_DAYS = 365;
export const MIN_ELIGIBLE_COVERAGE_RATIO = 0.6;
export const MAX_ELIGIBLE_GAP_DAYS = 31;

/**
 * Looks up a commodity by UUID, or defaults to the canonical `Potato` commodity when omitted.
 *
 * @param {Client} client
 * @param {string | null} commodityId
 */
export async function findForecastCommodity(client, commodityId) {
  if (commodityId) {
    const [commodity] = await rows(client, `SELECT id, name FROM commodities WHERE id = $1`, [
      commodityId,
    ]);
    return commodity ? { id: commodity.id, name: commodity.name } : null;
  }
  const [commodity] = await rows(
    client,
    `SELECT id, name FROM commodities WHERE lower(trim(name)) = 'potato' ORDER BY id LIMIT 1`,
  );
  return commodity ? { id: commodity.id, name: commodity.name } : null;
}

/**
 * Fetches up to MAX_FORECAST_OBSERVATIONS chronological historical mandi rows for one
 * `(commodity_id, market_id)` pair.
 *
 * @param {Client} client
 * @param {{ commodity_id: string, market_id: string, as_of_date?: string | null }} params
 */
export async function getForecastObservations(client, params) {
  /** @type {unknown[]} */
  const values = [params.commodity_id, params.market_id];
  let dateClause = '';
  if (params.as_of_date) {
    values.push(params.as_of_date);
    dateClause = `AND o.observed_date <= $3::date`;
  }
  values.push(MAX_FORECAST_OBSERVATIONS);

  const fetched = await rows(
    client,
    `SELECT o.observed_date::text AS observed_date,
            o.modal_price, o.min_price, o.max_price,
            o.price_currency, o.price_unit, o.unit_basis,
            o.variety_label, o.grade, o.quality_status, o.quality_flags
       FROM mandi_observations o
      WHERE o.commodity_id = $1
        AND o.market_id = $2
        ${dateClause}
      ORDER BY o.observed_date DESC, o.id DESC
      LIMIT $${values.length}`,
    values,
  );

  // Reverse so FastAPI receives strictly ascending chronological order.
  return fetched.reverse().map((r) => ({
    observed_date: r.observed_date,
    modal_price: num(r.modal_price),
    min_price: num(r.min_price),
    max_price: num(r.max_price),
    price_currency: r.price_currency,
    price_unit: r.price_unit,
    unit_basis: r.unit_basis,
    variety_label: r.variety_label,
    grade: r.grade,
    quality_status: r.quality_status,
    quality_flags: Array.isArray(r.quality_flags) ? r.quality_flags : [],
  }));
}

/**
 * Looks up commodity metadata, market metadata, and up to MAX_FORECAST_OBSERVATIONS recent
 * historical mandi rows for the requested `(commodity_id, market_id)` pair.
 *
 * @param {Client} client
 * @param {{ commodity_id: string, market_id: string, as_of_date: string | null }} params
 */
export async function getForecastInputs(client, params) {
  const commodity = await findForecastCommodity(client, params.commodity_id);
  if (!commodity) return { commodity: null, market: null, observations: [] };

  const [market] = await rows(
    client,
    `SELECT m.id, m.name, m.status AS verification_status,
            CASE WHEN m.district_id IS NOT NULL THEN 'resolved' ELSE 'unresolved' END AS district_status,
            s.name AS state_name
       FROM markets m
       JOIN states s ON s.id = m.state_id
      WHERE m.id = $1`,
    [params.market_id],
  );
  if (!market) return { commodity, market: null, observations: [] };

  const observations = await getForecastObservations(client, params);

  return {
    commodity,
    market: {
      id: market.id,
      name: market.name,
      state_name: market.state_name,
      verification_status: market.verification_status,
      district_status: market.district_status,
    },
    observations,
  };
}

/**
 * Returns Potato markets meeting base SQL continuity criteria (365+ observed days, >=60% span
 * coverage, <=31d max gap, consistent INR/quintal). Each returned candidate is still verified
 * through the intelligence service for causal anomaly screening and rolling-origin backtesting.
 *
 * @param {Client} client
 * @param {string} commodityId
 */
export async function listForecastCandidateMarkets(client, commodityId) {
  const fetched = await rows(
    client,
    `WITH per_day AS (
       SELECT o.market_id, o.observed_date
         FROM mandi_observations o
        WHERE o.commodity_id = $1
          AND o.modal_price IS NOT NULL
          AND o.modal_price > 0
        GROUP BY o.market_id, o.observed_date
     ),
     gapped AS (
       SELECT market_id,
              observed_date,
              observed_date - LAG(observed_date) OVER (PARTITION BY market_id ORDER BY observed_date) AS gap_days
         FROM per_day
     ),
     units AS (
       SELECT o.market_id,
              count(DISTINCT (upper(trim(o.price_currency)), lower(trim(o.price_unit)), lower(trim(o.unit_basis))))::int AS unit_variants,
              min(upper(trim(o.price_currency))) AS price_currency,
              min(lower(trim(o.price_unit))) AS price_unit
         FROM mandi_observations o
        WHERE o.commodity_id = $1
          AND o.modal_price IS NOT NULL
          AND o.modal_price > 0
        GROUP BY o.market_id
     ),
     agg AS (
       SELECT g.market_id,
              count(*)::int AS observed_days,
              min(g.observed_date)::text AS first_observed_date,
              max(g.observed_date)::text AS last_observed_date,
              ((max(g.observed_date) - min(g.observed_date)) + 1)::int AS span_days,
              COALESCE(max(g.gap_days), 0)::int AS max_gap_days
         FROM gapped g
        GROUP BY g.market_id
     )
     SELECT m.id AS market_id,
            m.name AS market_name,
            m.status AS verification_status,
            CASE WHEN m.district_id IS NOT NULL THEN 'resolved' ELSE 'unresolved' END AS district_status,
            s.id AS state_id,
            s.name AS state_name,
            d.id AS district_id,
            d.name AS district_name,
            a.observed_days,
            a.span_days,
            a.first_observed_date,
            a.last_observed_date,
            a.max_gap_days,
            round(a.observed_days::numeric / NULLIF(a.span_days, 0), 4)::float8 AS coverage_ratio
       FROM agg a
       JOIN units u ON u.market_id = a.market_id
       JOIN markets m ON m.id = a.market_id
       JOIN states s ON s.id = m.state_id
       LEFT JOIN districts d ON d.id = m.district_id
      WHERE u.unit_variants = 1
        AND u.price_currency = 'INR'
        AND u.price_unit = 'quintal'
        AND a.observed_days >= $2
        AND (a.observed_days::numeric / NULLIF(a.span_days, 0)) >= $3
        AND a.max_gap_days <= $4
      ORDER BY s.name, m.name, m.id::text`,
    [commodityId, MIN_ELIGIBLE_OBSERVED_DAYS, MIN_ELIGIBLE_COVERAGE_RATIO, MAX_ELIGIBLE_GAP_DAYS],
  );

  return fetched
    .map((r) => ({
      market: {
        id: r.market_id,
        name: r.market_name,
        state: { id: r.state_id, name: r.state_name },
        district: r.district_id ? { id: r.district_id, name: r.district_name } : null,
        verification_status: r.verification_status,
        district_status: r.district_status,
      },
      observed_days: Number(r.observed_days),
      coverage_ratio: Number(r.coverage_ratio),
      max_gap_days: Number(r.max_gap_days),
      first_observed_date: r.first_observed_date,
      last_observed_date: r.last_observed_date,
    }))
    .sort((a, b) => {
      if (a.market.state.name !== b.market.state.name) {
        return a.market.state.name < b.market.state.name ? -1 : 1;
      }
      if (a.market.name !== b.market.name) {
        return a.market.name < b.market.name ? -1 : 1;
      }
      return a.market.id < b.market.id ? -1 : a.market.id > b.market.id ? 1 : 0;
    });
}
