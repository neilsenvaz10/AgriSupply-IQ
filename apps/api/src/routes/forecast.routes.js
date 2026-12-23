import { Router } from 'express';
import { getForecastInputs } from '../forecast/repository.js';
import { readOnly } from '../market/db.js';
import { invalid, parseQuery, rule } from '../market/params.js';
import {
  DATA_STATUS,
  GEOGRAPHY_REFERENCE,
  GRANULARITY,
  MARKET_VERIFICATION_NOTE,
  UNIT_NOTES,
} from '../market/policy.js';
import { methodNotAllowed } from '../middleware/methodNotAllowed.js';
import { requestMandiModalForecast } from '../services/intelligenceForecast.js';
import { HttpError } from '../utils/httpError.js';

/**
 * Read-only Express gateway endpoint for mandi price forecasting (`GET /api/v1/forecasts/mandi`).
 * Historical observations stay read-only in PostgreSQL and are forwarded to the Python
 * intelligence service (`POST /v1/forecast/mandi-modal`); historical market endpoints stay untouched.
 */

const ALLOWED_HORIZONS = new Set([1, 3, 7]);
const DEFAULT_HORIZONS = [1, 3, 7];

/**
 * Parses comma-separated horizon days restricted strictly to `{1, 3, 7}`.
 *
 * @returns {import('../market/params.js').Rule}
 */
function horizonsRule() {
  return {
    parse: (v, name) => {
      const trimmed = v.trim();
      if (!trimmed) throw invalid(`"${name}" must list one or more of 1, 3, 7.`);
      const parts = trimmed.split(',');
      /** @type {Set<number>} */
      const unique = new Set();
      for (const part of parts) {
        const token = part.trim();
        if (!/^\d+$/.test(token)) {
          throw invalid(`"${name}" must be a comma-separated list of 1, 3, 7.`);
        }
        const n = Number(token);
        if (!ALLOWED_HORIZONS.has(n)) {
          throw invalid(`"${name}" supports only horizons 1, 3, 7.`);
        }
        unique.add(n);
      }
      return [...unique].sort((a, b) => a - b);
    },
  };
}

/**
 * Builds an explicit unavailable envelope when zero observations exist for a valid pair, so
 * missing series are reported truthfully without calling Python or inventing data.
 *
 * @param {any} commodity
 * @param {any} market
 */
function buildEmptyObservationsUnavailable(commodity, market) {
  const supportedCommodity = String(commodity.name).trim().toLowerCase() === 'potato';
  const reasons = [];
  if (!supportedCommodity) {
    reasons.push(
      'commodity_not_supported: Milestone 12.1 currently enables eligible Potato mandis only.',
    );
  }
  reasons.push(
    'insufficient_history: no historical observations found for this commodity and market.',
  );
  return {
    status: 'unavailable',
    reason: reasons.join('; '),
    commodity,
    market,
    unit: {
      price_currency: null,
      price_unit: null,
      unit_basis: 'unavailable',
      unit_note: 'No valid positive observations available to determine unit.',
    },
    eligibility: {
      eligible: false,
      supported_commodity: supportedCommodity,
      unit_consistent: false,
      observed_days: 0,
      min_observed_days_required: 365,
      span_days: 0,
      coverage_ratio: 0,
      min_coverage_ratio_required: 0.6,
      max_gap_days: 0,
      max_gap_days_allowed: 31,
      total_input_rows: 0,
      valid_rows: 0,
      excluded_non_positive_rows: 0,
      screened_unit_anomaly_rows: 0,
      reasons,
    },
    actuals: {
      aggregation: 'daily_median_modal_price',
      first_observed_date: null,
      last_observed_date: null,
      observed_days_count: 0,
      series: [],
    },
    forecast: null,
    disclosures: [
      'Projections are anchored to the historical cutoff date, not live market feeds.',
      'Missing market days are never interpolated or filled with state or national prices.',
      'Market identity is unverified (created from historical source labels without an authoritative market list).',
    ],
    meta: {
      data_status: 'historical_snapshot',
      is_live: false,
      notice: 'Historical snapshot input only; not a live market price.',
    },
  };
}

/**
 * @param {import('../database/pool.js').PoolLike | undefined} pool
 * @param {{ config?: Pick<import('../config/env.js').AppConfig, 'mlServiceUrl' | 'mlServiceTimeoutMs'>, fetchImpl?: typeof fetch }} [options]
 */
export function createForecastRouter(pool, options = {}) {
  const router = Router();
  const mlConfig = options.config ?? { mlServiceUrl: null, mlServiceTimeoutMs: 5000 };

  router
    .route('/forecasts/mandi')
    .get(async (req, res) => {
      res.setHeader('Cache-Control', 'private, max-age=60');
      const p = parseQuery(req.query, {
        commodity_id: { ...rule.uuid(), required: true },
        market_id: { ...rule.uuid(), required: true },
        horizons: horizonsRule(),
        as_of_date: rule.date(),
        window_days: rule.int({ min: 7, max: 366, default: 90 }),
      });
      /** @type {number[]} */
      const horizons = p['horizons'] ?? DEFAULT_HORIZONS;

      const inputs = await readOnly(pool, (c) =>
        getForecastInputs(c, {
          commodity_id: p['commodity_id'],
          market_id: p['market_id'],
          as_of_date: p['as_of_date'],
        }),
      );
      if (!inputs.commodity) throw new HttpError(404, 'NOT_FOUND', 'No such commodity.');
      if (!inputs.market) throw new HttpError(404, 'NOT_FOUND', 'No such market.');

      const mlResult =
        inputs.observations.length > 0
          ? await requestMandiModalForecast(
              mlConfig,
              {
                commodity: inputs.commodity,
                market: inputs.market,
                observations: inputs.observations,
                horizons,
                ...(p['as_of_date'] ? { as_of_date: p['as_of_date'] } : {}),
                window_days: p['window_days'],
              },
              {
                ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
                ...(typeof res.locals['requestId'] === 'string'
                  ? { requestId: res.locals['requestId'] }
                  : {}),
              },
            )
          : buildEmptyObservationsUnavailable(inputs.commodity, inputs.market);

      const { meta: mlMeta, ...data } = mlResult;

      res.json({
        data,
        meta: {
          ...DATA_STATUS,
          is_live: false,
          notice: typeof mlMeta?.['notice'] === 'string' ? mlMeta['notice'] : DATA_STATUS.notice,
          granularity: GRANULARITY.MANDI,
          endpoint: 'mandi_modal_forecast',
          unit_note: UNIT_NOTES.mandi_daily,
          geography_reference: GEOGRAPHY_REFERENCE,
          market_verification: MARKET_VERIFICATION_NOTE,
          filters: {
            commodity_id: p['commodity_id'],
            market_id: p['market_id'],
            horizons,
            as_of_date: p['as_of_date'] ?? null,
            window_days: p['window_days'],
          },
        },
      });
    })
    .all(methodNotAllowed(['GET']));

  return router;
}
