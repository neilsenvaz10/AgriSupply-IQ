import { Router } from 'express';
import {
  findForecastCommodity,
  getForecastInputs,
  getForecastObservations,
  listForecastCandidateMarkets,
} from '../forecast/repository.js';
import { memoize } from '../market/cache.js';
import { readOnly } from '../market/db.js';
import { encodeCursor, invalid, parseQuery, rule } from '../market/params.js';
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
 * Read-only Express gateway endpoints for mandi price forecasting:
 *   - `GET /api/v1/forecasts/mandi`
 *   - `GET /api/v1/forecasts/eligible-markets`
 *
 * Historical observations stay read-only in PostgreSQL and are forwarded to the Python
 * intelligence service (`POST /v1/forecast/mandi-modal`); historical market endpoints stay untouched.
 */

const ALLOWED_HORIZONS = new Set([1, 3, 7]);
const DEFAULT_HORIZONS = [1, 3, 7];
const CACHE_TTL_MS = 10 * 60 * 1000;
const CANDIDATE_QUERY_TIMEOUT_MS = 20_000;
const VERIFY_CONCURRENCY = 6;
const ELIGIBLE_MARKETS_MAX_LIMIT = 24;
const ELIGIBLE_MARKETS_DEFAULT_LIMIT = 24;
// Commodities with enough continuous daily mandi history to be forecast. The intelligence service
// holds the same list (SUPPORTED_COMMODITIES) and re-checks it; per-market eligibility, backtests and
// interval calibration are still evaluated for every request.
const SUPPORTED_COMMODITY_NAMES = ['Potato', 'Onion', 'Wheat'];
const SUPPORTED_COMMODITY_LABEL = 'Potato, Onion and Wheat';

/**
 * @param {readonly [string, string, string]} a
 * @param {readonly string[]} b
 */
function compareTuples(a, b) {
  for (let i = 0; i < 3; i += 1) {
    const av = a[i] ?? '';
    const bv = b[i] ?? '';
    if (av !== bv) return av < bv ? -1 : 1;
  }
  return 0;
}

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
  const supportedCommodity = SUPPORTED_COMMODITY_NAMES.some(
    (name) => name.toLowerCase() === String(commodity.name).trim().toLowerCase(),
  );
  const reasons = [];
  if (!supportedCommodity) {
    reasons.push(
      `commodity_not_supported: forecasts currently cover eligible ${SUPPORTED_COMMODITY_LABEL} mandis only.`,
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
 * @param {{ config?: Pick<import('../config/env.js').AppConfig, 'mlServiceUrl' | 'mlServiceTimeoutMs'>, fetchImpl?: typeof fetch, now?: () => number }} [options]
 */
export function createForecastRouter(pool, options = {}) {
  const router = Router();
  const mlConfig = options.config ?? { mlServiceUrl: null, mlServiceTimeoutMs: 5000 };
  const now = options.now ?? Date.now;

  /** @type {Map<string, ReturnType<typeof memoize<any[]>>>} */
  const candidateMemos = new Map();
  /** @type {Map<string, { at: number, value: any }>} */
  const verifiedMarketCache = new Map();

  /** @param {string} commodityId */
  const getCandidatesFor = (commodityId) => {
    let memo = candidateMemos.get(commodityId);
    if (!memo) {
      memo = memoize(
        () =>
          readOnly(pool, (c) => listForecastCandidateMarkets(c, commodityId), {
            timeoutMs: CANDIDATE_QUERY_TIMEOUT_MS,
          }),
        { ttlMs: CACHE_TTL_MS, now },
      );
      candidateMemos.set(commodityId, memo);
    }
    return memo.get();
  };

  /**
   * @param {{ id: string, name: string }} commodity
   * @param {any} candidate
   * @param {string | undefined} requestId
   */
  const verifyCandidateEligibility = async (commodity, candidate, requestId) => {
    const cacheKey = `${commodity.id}:${candidate.market.id}`;
    const hit = verifiedMarketCache.get(cacheKey);
    if (hit && now() - hit.at < CACHE_TTL_MS) {
      return hit.value;
    }
    const observations = await readOnly(pool, (c) =>
      getForecastObservations(c, { commodity_id: commodity.id, market_id: candidate.market.id }),
    );
    if (observations.length === 0) {
      const value = { eligible: false, item: null };
      verifiedMarketCache.set(cacheKey, { at: now(), value });
      return value;
    }
    const mlResult = await requestMandiModalForecast(
      mlConfig,
      {
        commodity,
        market: {
          id: candidate.market.id,
          name: candidate.market.name,
          state_name: candidate.market.state.name,
          verification_status: candidate.market.verification_status,
          district_status: candidate.market.district_status,
        },
        observations,
        horizons: DEFAULT_HORIZONS,
        window_days: 7,
      },
      {
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(requestId ? { requestId } : {}),
      },
    );
    const eligible = mlResult.status === 'available' && mlResult.forecast !== null;
    const item = eligible
      ? {
          commodity,
          market: candidate.market,
          eligibility: {
            observed_days: Number(mlResult.eligibility?.observed_days ?? candidate.observed_days),
            coverage_ratio: Number(
              mlResult.eligibility?.coverage_ratio ?? candidate.coverage_ratio,
            ),
            max_gap_days: Number(mlResult.eligibility?.max_gap_days ?? candidate.max_gap_days),
            first_observed_date:
              mlResult.actuals?.first_observed_date ?? candidate.first_observed_date,
            last_observed_date:
              mlResult.actuals?.last_observed_date ?? candidate.last_observed_date,
            cutoff_date: mlResult.forecast.cutoff_date,
            ...(mlResult.forecast.regime ? { regime: mlResult.forecast.regime } : {}),
          },
          selected_model: mlResult.forecast.selected_model,
        }
      : null;
    const value = { eligible, item };
    verifiedMarketCache.set(cacheKey, { at: now(), value });
    return value;
  };

  router
    .route('/forecasts/eligible-markets')
    .get(async (req, res) => {
      res.setHeader('Cache-Control', 'private, max-age=60');
      const p = parseQuery(req.query, {
        commodity_id: rule.uuid(),
        state_id: rule.uuid(),
        district_id: rule.uuid(),
        q: rule.text(80),
        limit: rule.int({
          min: 1,
          max: ELIGIBLE_MARKETS_MAX_LIMIT,
          default: ELIGIBLE_MARKETS_DEFAULT_LIMIT,
        }),
        cursor: rule.cursor(),
      });
      if (p['cursor'] && p['cursor'].length !== 3) {
        throw invalid('"cursor" is not valid. Use the next_cursor value of a previous response.');
      }
      if (mlConfig.mlServiceUrl === null) {
        throw new HttpError(
          503,
          'DEPENDENCY_UNREACHABLE',
          'The forecasting service is not configured.',
        );
      }

      const commodity = await readOnly(pool, (c) => findForecastCommodity(c, p['commodity_id']));
      if (!commodity) {
        if (p['commodity_id']) {
          throw new HttpError(404, 'NOT_FOUND', 'No such commodity.');
        }
        res.json({
          data: [],
          pagination: { limit: p['limit'], has_more: false, next_cursor: null },
          meta: {
            ...DATA_STATUS,
            is_live: false,
            notice:
              'Historical snapshot only; no supported forecast commodities were found in the database.',
            granularity: GRANULARITY.MANDI,
            endpoint: 'eligible_forecast_markets',
            unit_note: UNIT_NOTES.mandi_daily,
            geography_reference: GEOGRAPHY_REFERENCE,
            market_verification: MARKET_VERIFICATION_NOTE,
            supported_commodities: SUPPORTED_COMMODITY_NAMES,
            candidate_states: [],
            filters: {
              commodity_id: null,
              state_id: p['state_id'] ?? null,
              district_id: p['district_id'] ?? null,
              q: p['q'] ?? null,
            },
          },
        });
        return;
      }

      const isSupported = SUPPORTED_COMMODITY_NAMES.some(
        (name) => name.toLowerCase() === String(commodity.name).trim().toLowerCase(),
      );
      if (!isSupported) {
        res.json({
          data: [],
          pagination: { limit: p['limit'], has_more: false, next_cursor: null },
          meta: {
            ...DATA_STATUS,
            is_live: false,
            notice: `Forecasts are currently available for eligible ${SUPPORTED_COMMODITY_LABEL} mandis passing continuity and backtest checks.`,
            granularity: GRANULARITY.MANDI,
            endpoint: 'eligible_forecast_markets',
            unit_note: UNIT_NOTES.mandi_daily,
            geography_reference: GEOGRAPHY_REFERENCE,
            market_verification: MARKET_VERIFICATION_NOTE,
            supported_commodities: SUPPORTED_COMMODITY_NAMES,
            candidate_states: [],
            filters: {
              commodity_id: commodity.id,
              state_id: p['state_id'] ?? null,
              district_id: p['district_id'] ?? null,
              q: p['q'] ?? null,
            },
          },
        });
        return;
      }

      const candidates = await getCandidatesFor(commodity.id);

      /** @type {Map<string, { id: string, name: string, candidate_count: number }>} */
      const stateCounts = new Map();
      for (const c of candidates) {
        const hit = verifiedMarketCache.get(`${commodity.id}:${c.market.id}`);
        if (hit && now() - hit.at < CACHE_TTL_MS && !hit.value.eligible) continue;
        const entry = stateCounts.get(c.market.state.id) ?? {
          id: c.market.state.id,
          name: c.market.state.name,
          candidate_count: 0,
        };
        entry.candidate_count += 1;
        stateCounts.set(c.market.state.id, entry);
      }
      const candidateStates = [...stateCounts.values()].sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      );

      const qNorm = p['q'] ? String(p['q']).trim().toLowerCase() : null;
      const filtered = candidates.filter((c) => {
        if (p['state_id'] && c.market.state.id !== p['state_id']) return false;
        if (p['district_id'] && c.market.district?.id !== p['district_id']) return false;
        if (qNorm) {
          const hay =
            `${c.market.name} ${c.market.district?.name ?? ''} ${c.market.state.name}`.toLowerCase();
          if (!hay.includes(qNorm)) return false;
        }
        if (p['cursor']) {
          const cmp = compareTuples([c.market.state.name, c.market.name, c.market.id], p['cursor']);
          if (cmp <= 0) return false;
        }
        return true;
      });

      const requestId =
        typeof res.locals['requestId'] === 'string' ? res.locals['requestId'] : undefined;
      const limit = p['limit'];
      const verified = [];
      let offset = 0;
      while (offset < filtered.length && verified.length < limit + 1) {
        const remaining = limit + 1 - verified.length;
        const batchSize = Math.min(filtered.length - offset, remaining, VERIFY_CONCURRENCY);
        const slice = filtered.slice(offset, offset + batchSize);
        offset += batchSize;
        const results = await Promise.all(
          slice.map((candidate) => verifyCandidateEligibility(commodity, candidate, requestId)),
        );
        for (const r of results) {
          if (r.eligible && r.item) {
            verified.push(r.item);
          }
        }
      }

      const hasMore = verified.length > limit;
      const page = hasMore ? verified.slice(0, limit) : verified;
      const last = page[page.length - 1];
      const nextCursor =
        hasMore && last
          ? encodeCursor([last.market.state.name, last.market.name, last.market.id])
          : null;

      res.json({
        data: page,
        pagination: {
          limit,
          has_more: hasMore,
          next_cursor: nextCursor,
        },
        meta: {
          ...DATA_STATUS,
          is_live: false,
          notice:
            'Mandis meeting historical continuity (>=365 days, >=60% span coverage, <=31d max gap, INR/quintal) and verified through chronological backtesting.',
          granularity: GRANULARITY.MANDI,
          endpoint: 'eligible_forecast_markets',
          unit_note: UNIT_NOTES.mandi_daily,
          geography_reference: GEOGRAPHY_REFERENCE,
          market_verification: MARKET_VERIFICATION_NOTE,
          supported_commodities: SUPPORTED_COMMODITY_NAMES,
          candidate_states: candidateStates,
          filters: {
            commodity_id: commodity.id,
            state_id: p['state_id'] ?? null,
            district_id: p['district_id'] ?? null,
            q: p['q'] ?? null,
          },
        },
      });
    })
    .all(methodNotAllowed(['GET']));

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
