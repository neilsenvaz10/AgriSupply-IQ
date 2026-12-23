import { rows } from '../market/db.js';
import { num } from '../market/policy.js';

/**
 * Parameterized, read-only SQL inputs for mandi price forecasting.
 * Never joins state/national tables and never interpolates missing dates.
 *
 * @typedef {import('../market/db.js').Client} Client
 */

export const MAX_FORECAST_OBSERVATIONS = 5000;

/**
 * Looks up commodity metadata, market metadata, and up to MAX_FORECAST_OBSERVATIONS recent
 * historical mandi rows for the requested `(commodity_id, market_id)` pair.
 *
 * @param {Client} client
 * @param {{ commodity_id: string, market_id: string, as_of_date: string | null }} params
 */
export async function getForecastInputs(client, params) {
  const [commodity] = await rows(client, `SELECT id, name FROM commodities WHERE id = $1`, [
    params.commodity_id,
  ]);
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
  const observations = fetched.reverse().map((r) => ({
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

  return {
    commodity: { id: commodity.id, name: commodity.name },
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
