import {
  buildComparisonResponse,
  daysOld,
  buildEligibleMarketsResponse,
  buildForecastResponse,
  buildFreshnessSummaryResponse,
  isForecastCommodityName,
} from './engine.js';
import {
  findForecastCommodity,
  getForecastObservations,
  listForecastCandidateMarkets,
} from '../forecast/repository.js';
import { readOnly, rows } from '../market/db.js';
import * as marketRepo from '../market/repository.js';
import { requestMandiModalForecast } from '../services/intelligenceForecast.js';
import { matchAllWords, resolveCropAlias } from './nameMatching.js';

/**
 * Strict read-only allow-listed tool registry for Groq Cloud tool calling (Milestone 16 Phase 2A).
 *
 * Guarantees:
 *  - Zero arbitrary SQL, zero write operations, zero external URLs.
 *  - Every tool validates its arguments strictly (UUIDs, array bounds, whitelisted keys).
 *  - Every tool returns BOTH a compact JSON payload for the model AND verified server-built
 *    UI cards (`facts`, `data_sources`, `disclosures`, `suggested_links`) so displayed prices,
 *    dates, and forecast intervals never depend on LLM text generation.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const ALLOWED_TOOL_NAMES = Object.freeze([
  'resolve_entities',
  'get_latest_mandi_price',
  'get_mandi_summary',
  'compare_mandis',
  'list_eligible_forecast_markets',
  'get_mandi_forecast',
]);

/**
 * OpenAI-compatible tool definitions sent to Groq Cloud.
 *
 * Deliberately NO `minimum`/`maximum`/`minItems`/`maxItems`/`additionalProperties:false`: Groq
 * validates the model's call against this schema BEFORE returning it and answers a bare 400
 * `tool_use_failed` when the model drifts (observed live: `window_days: 1` vs `minimum: 7`),
 * which made the whole turn fall back. Ranges are stated in the descriptions and enforced by
 * `executeCopilotTool` (clamping or rejecting), which is where the trust boundary belongs.
 */
export const COPILOT_TOOLS = Object.freeze([
  {
    type: 'function',
    function: {
      name: 'resolve_entities',
      description:
        'Look up canonical FASALYTICS UUIDs for a crop (commodity), state, or up to 5 mandi names. Call this before price/forecast tools when UUIDs are not already in context.',
      parameters: {
        type: 'object',
        properties: {
          commodity_name: { type: 'string', description: 'Crop name, e.g. Potato, Onion, Wheat.' },
          state_name: { type: 'string', description: 'Optional state name.' },
          market_names: {
            type: 'array',
            items: { type: 'string' },
            description: 'Optional list of up to 5 mandi names (extras are ignored).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_latest_mandi_price',
      description:
        "Get ONE mandi's latest reported daily median price (INR per quintal), its report date, quote count and spread. Use this for questions like 'what is the price at X mandi'.",
      parameters: {
        type: 'object',
        required: ['commodity_id', 'market_id'],
        properties: {
          commodity_id: { type: 'string', description: 'Canonical commodity UUID.' },
          market_id: { type: 'string', description: 'Canonical market UUID.' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_mandi_summary',
      description:
        "Fetch a MEDIAN OVER A DATE WINDOW (not the latest day's price) plus first/last report dates, record counts and freshness for a commodity, optionally for one mandi or state. Never present its median as today's price.",
      parameters: {
        type: 'object',
        required: ['commodity_id'],
        properties: {
          commodity_id: { type: 'string', description: 'Canonical commodity UUID.' },
          market_id: { type: 'string', description: 'Optional canonical market UUID.' },
          state_id: { type: 'string', description: 'Optional canonical state UUID.' },
          window_days: {
            type: 'integer',
            description:
              'Lookback window in days, 7 to 365 (default 365; out-of-range values are clamped).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'compare_mandis',
      description:
        'Compare latest causal anomaly-screened daily median prices across 2 to 5 selected mandis for one commodity.',
      parameters: {
        type: 'object',
        required: ['commodity_id', 'market_ids'],
        properties: {
          commodity_id: { type: 'string', description: 'Canonical commodity UUID.' },
          market_ids: {
            type: 'array',
            items: { type: 'string' },
            description: '2 to 5 canonical market UUIDs (at least 2 required).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_eligible_forecast_markets',
      description:
        'List verified forecast-ready mandis (365 clean days, 60% coverage, <=31-day gap) for Potato, Onion, or Wheat.',
      parameters: {
        type: 'object',
        required: ['commodity_id'],
        properties: {
          commodity_id: { type: 'string', description: 'Canonical commodity UUID.' },
          state_id: { type: 'string', description: 'Optional state UUID filter.' },
          limit: {
            type: 'integer',
            description: 'Maximum candidate mandis to verify, 1 to 6 (default 5; clamped).',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_mandi_forecast',
      description:
        'Fetch validated historical-cutoff AI forecast (+1d, +3d, +7d, cutoff date, 80% uncertainty band) for one commodity and mandi.',
      parameters: {
        type: 'object',
        required: ['commodity_id', 'market_id'],
        properties: {
          commodity_id: { type: 'string', description: 'Canonical commodity UUID.' },
          market_id: { type: 'string', description: 'Canonical market UUID.' },
        },
      },
    },
  },
]);

/**
 * Canonical names for the crop / state / mandis the farmer selected in the context panel, so the model can be
 * told "the selected mandis are Aarah, BIHAR and ...", not just opaque UUIDs. Fixed parameterized read-only
 * queries; unknown ids are simply left out. Never throws (an unavailable database yields no names).
 *
 * @param {import('../database/pool.js').PoolLike | undefined} pool
 * @param {{ commodity_id: string | null, state_id: string | null, market_ids: string[] }} input
 * @returns {Promise<{
 *   commodity: { id: string, name: string } | null,
 *   state: { id: string, name: string } | null,
 *   markets: Array<{ id: string, name: string, state_name: string }>,
 * }>}
 */
export async function describeSelectedContext(pool, input) {
  const empty = { commodity: null, state: null, markets: [] };
  if (!pool) return empty;
  try {
    return await readOnly(pool, async (c) => {
      let commodity = null;
      if (input.commodity_id) {
        const r = await rows(c, `SELECT id, name FROM commodities WHERE id = $1::uuid`, [
          input.commodity_id,
        ]);
        commodity = r[0] ? { id: r[0].id, name: r[0].name } : null;
      }
      let state = null;
      if (input.state_id) {
        const r = await rows(c, `SELECT id, name FROM states WHERE id = $1::uuid`, [
          input.state_id,
        ]);
        state = r[0] ? { id: r[0].id, name: r[0].name } : null;
      }
      let markets = [];
      if (input.market_ids.length > 0) {
        const r = await rows(
          c,
          `SELECT m.id, m.name, s.name AS state_name
             FROM markets m JOIN states s ON s.id = m.state_id
            WHERE m.id = ANY($1::uuid[])`,
          [input.market_ids],
        );
        const byId = new Map(r.map((m) => [m.id, m]));
        // Keep the farmer's own order; ignore ids that do not exist.
        markets = input.market_ids
          .map((id) => byId.get(id))
          .filter(Boolean)
          .map((m) => ({ id: m.id, name: m.name, state_name: m.state_name }));
      }
      return { commodity, state, markets };
    });
  } catch {
    return empty;
  }
}

/** Labels summary cards distinctly for single-day vs multi-day window medians (never as "latest day" for a window). */
export function windowLabelled(facts, summary) {
  const from = summary?.first_observed_date;
  const to = summary?.last_observed_date;
  if (!from || !to) return facts;
  const isSingleDay = from === to;
  return facts.map((f) => ({
    ...f,
    sublabel: isSingleDay
      ? `Observed daily median (${from})`
      : `Window median (${from} to ${to}) — not latest day`,
  }));
}

function checkUuid(value, name) {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new Error(`Invalid UUID for "${name}".`);
  }
  return value.toLowerCase();
}

function checkAllowedKeys(obj, allowed) {
  for (const key of Object.keys(obj)) {
    if (!allowed.includes(key)) {
      throw new Error(`Unexpected tool argument "${key}".`);
    }
  }
}

/**
 * Executes one strictly allow-listed read-only tool and returns verified server facts.
 *
 * @param {string} name
 * @param {unknown} rawArgs
 * @param {{
 *   pool: import('../database/pool.js').PoolLike | undefined,
 *   mlConfig: { mlServiceUrl: string | null, mlServiceTimeoutMs: number },
 *   fetchImpl?: typeof fetch,
 *   requestId?: string,
 *   now: Date,
 * }} ctx
 */
export async function executeCopilotTool(name, rawArgs, ctx) {
  if (!ALLOWED_TOOL_NAMES.includes(/** @type {any} */ (name))) {
    throw new Error(`Disallowed tool "${name}".`);
  }
  if (!ctx.pool) {
    return {
      modelPayload: { error: 'database_unavailable' },
      facts: [],
      data_sources: [],
      extra_disclosures: ['Database is currently unavailable for live grounded lookups.'],
      suggested_links: [],
      intentHint: null,
    };
  }
  const args =
    typeof rawArgs === 'object' && rawArgs !== null && !Array.isArray(rawArgs)
      ? /** @type {Record<string, unknown>} */ (rawArgs)
      : {};

  // 1. resolve_entities
  if (name === 'resolve_entities') {
    checkAllowedKeys(args, ['commodity_name', 'state_name', 'market_names']);
    const out = await readOnly(ctx.pool, async (c) => {
      /** @type {{ commodity: any, state: any, markets: any[], market_candidates?: any[] }} */
      const resolved = { commodity: null, state: null, markets: [] };
      if (typeof args['commodity_name'] === 'string' && args['commodity_name'].trim()) {
        // Fixed alias table only (e.g. "aloo", "आलू" -> Potato); otherwise the exact typed name.
        const typed = args['commodity_name'].trim().slice(0, 80);
        const wanted = (resolveCropAlias(typed) ?? typed).toLowerCase();
        const hit = await rows(
          c,
          `SELECT id, name FROM commodities WHERE lower(name) = $1 LIMIT 1`,
          [wanted],
        );
        resolved.commodity = hit[0] ?? null;
      }
      if (typeof args['state_name'] === 'string' && args['state_name'].trim()) {
        const wanted = args['state_name'].trim().slice(0, 80).toLowerCase();
        const hit = await rows(c, `SELECT id, name FROM states WHERE lower(name) = $1 LIMIT 1`, [
          wanted,
        ]);
        resolved.state = hit[0] ?? null;
      }
      if (Array.isArray(args['market_names'])) {
        const names = args['market_names']
          .filter((x) => typeof x === 'string' && x.trim())
          .slice(0, 5)
          .map((x) => String(x).trim().slice(0, 80).toLowerCase());
        if (names.length > 0) {
          resolved.markets = await rows(
            c,
            `SELECT m.id, m.name, s.name AS state_name
               FROM markets m JOIN states s ON s.id = m.state_id
              WHERE lower(m.name) = ANY($1::text[])
              ORDER BY m.name ASC
              LIMIT 10`,
            [names],
          );
          // For names with no exact match, offer candidates whose name contains every typed word. These are
          // suggestions only: several distinct mandis are never merged or auto-selected.
          const exact = new Set(resolved.markets.map((m) => String(m.name).toLowerCase()));
          const unmatched = names.filter((n) => !exact.has(n));
          if (unmatched.length > 0) {
            const all = await rows(
              c,
              `SELECT m.id, m.name, s.name AS state_name
                 FROM markets m JOIN states s ON s.id = m.state_id
                ORDER BY m.name ASC
                LIMIT 5000`,
              [],
            );
            resolved.market_candidates = unmatched
              .map((query) => {
                const candidates = matchAllWords(query, all);
                return {
                  query,
                  ambiguous: candidates.length > 1,
                  match: 'contains_all_words',
                  candidates: candidates.map((m) => ({
                    id: m.id,
                    name: m.name,
                    state_name: m.state_name,
                  })),
                };
              })
              .filter((q) => q.candidates.length > 0);
          }
        }
      }
      return resolved;
    });
    return {
      modelPayload: out,
      facts: [],
      data_sources: [],
      extra_disclosures: [],
      suggested_links: [],
      intentHint: null,
    };
  }

  // 1b. get_latest_mandi_price
  if (name === 'get_latest_mandi_price') {
    checkAllowedKeys(args, ['commodity_id', 'market_id']);
    const commodityId = checkUuid(args['commodity_id'], 'commodity_id');
    const marketId = checkUuid(args['market_id'], 'market_id');
    const compared = await readOnly(ctx.pool, (c) =>
      marketRepo.compareMandiPrices(c, {
        commodity_id: commodityId,
        market_ids: [marketId],
        today_iso: ctx.now.toISOString().slice(0, 10),
      }),
    );
    if (!compared.markets || compared.markets.length === 0) {
      return {
        modelPayload: { error: 'commodity_or_market_not_found' },
        facts: [],
        data_sources: [],
        extra_disclosures: [],
        suggested_links: [],
        intentHint: 'freshness_summary',
      };
    }
    const built = buildComparisonResponse(compared, ctx.now);
    const only = compared.markets[0];
    const lp = only.latest_price;
    return {
      modelPayload: {
        commodity: compared.commodity?.name ?? null,
        market: only.market.name,
        state: only.market.state?.name ?? null,
        latest_price: lp
          ? {
              report_date: lp.observed_date,
              median_modal_price_inr_per_quintal: lp.representative_modal_price,
              min_price: lp.min_price,
              max_price: lp.max_price,
              quote_count: lp.quote_count,
              spread_pct: lp.spread_pct,
              high_intraday_dispersion: lp.high_intraday_dispersion,
              days_behind_newest: lp.days_behind_newest,
              report_age_days: daysOld(lp.observed_date, ctx.now),
              stale_over_60d: lp.stale_over_60d,
            }
          : null,
        data_status: 'historical_observed_delayed',
      },
      facts: built.facts,
      data_sources: built.data_sources,
      extra_disclosures: built.disclosures.slice(3),
      suggested_links: built.suggested_links.filter((l) => l.to !== '/compare'),
      intentHint: 'freshness_summary',
    };
  }

  // 2. get_mandi_summary
  if (name === 'get_mandi_summary') {
    checkAllowedKeys(args, ['commodity_id', 'market_id', 'state_id', 'window_days']);
    const commodityId = checkUuid(args['commodity_id'], 'commodity_id');
    const marketId = args['market_id'] ? checkUuid(args['market_id'], 'market_id') : null;
    const stateId = !marketId && args['state_id'] ? checkUuid(args['state_id'], 'state_id') : null;
    const rawDays = Number(args['window_days'] ?? 365);
    const windowDays = Number.isInteger(rawDays) ? Math.max(7, Math.min(365, rawDays)) : 365;
    const toDate = ctx.now.toISOString().slice(0, 10);
    const fromDate = new Date(Date.parse(`${toDate}T00:00:00Z`) - windowDays * 86_400_000)
      .toISOString()
      .slice(0, 10);

    const commodity = await readOnly(ctx.pool, (c) => findForecastCommodity(c, commodityId));
    if (!commodity) {
      return {
        modelPayload: { error: 'commodity_not_found' },
        facts: [],
        data_sources: [],
        extra_disclosures: [],
        suggested_links: [],
        intentHint: 'freshness_summary',
      };
    }
    const summary = await readOnly(ctx.pool, (c) =>
      marketRepo.getMandiPricesSummary(c, {
        commodity_id: commodityId,
        state_id: stateId,
        district_id: null,
        market_id: marketId,
        district_status: null,
        from: fromDate,
        to: toDate,
      }),
    );
    const market = marketId
      ? await readOnly(ctx.pool, (c) => marketRepo.getMarket(c, marketId))
      : null;
    const built = buildFreshnessSummaryResponse(
      commodity.name,
      summary,
      market?.name ?? null,
      ctx.now,
    );
    return {
      modelPayload: {
        commodity: commodity.name,
        market: market?.name ?? null,
        // Explicit semantics: distinguish single-day observed median from multi-day window median.
        window_summary: {
          kind:
            summary.summary?.first_observed_date &&
            summary.summary.first_observed_date === summary.summary.last_observed_date
              ? 'single_day_observed_median'
              : 'median_over_window_not_latest_day',
          window_from: summary.summary?.first_observed_date ?? null,
          window_to: summary.summary?.last_observed_date ?? null,
          median_modal_price_inr_per_quintal: summary.summary?.representative_modal_price ?? null,
          min_price: summary.summary?.representative_min_price ?? null,
          max_price: summary.summary?.representative_max_price ?? null,
          quote_count: summary.summary?.quote_count ?? null,
          mandi_count: summary.summary?.market_count ?? null,
        },
        data_status: 'historical_observed_delayed',
      },
      facts: windowLabelled(built.facts, summary.summary),
      data_sources: built.data_sources,
      extra_disclosures: built.disclosures.slice(3),
      suggested_links: built.suggested_links,
      intentHint: 'freshness_summary',
    };
  }

  // 3. compare_mandis
  if (name === 'compare_mandis') {
    checkAllowedKeys(args, ['commodity_id', 'market_ids']);
    const commodityId = checkUuid(args['commodity_id'], 'commodity_id');
    if (!Array.isArray(args['market_ids']) || args['market_ids'].length < 2) {
      throw new Error('"market_ids" must contain 2 to 5 UUIDs.');
    }
    const marketIds = [
      ...new Set(args['market_ids'].slice(0, 5).map((m) => checkUuid(m, 'market_ids'))),
    ];
    if (marketIds.length < 2) throw new Error('"market_ids" must contain at least 2 unique UUIDs.');

    const compared = await readOnly(ctx.pool, (c) =>
      marketRepo.compareMandiPrices(c, {
        commodity_id: commodityId,
        market_ids: marketIds,
        today_iso: ctx.now.toISOString().slice(0, 10),
      }),
    );
    if (!compared.markets) {
      return {
        modelPayload: { error: 'commodity_or_market_not_found' },
        facts: [],
        data_sources: [],
        extra_disclosures: [],
        suggested_links: [{ label: 'Open Compare Mandis', to: '/compare' }],
        intentHint: 'compare_mandis',
      };
    }
    const built = buildComparisonResponse(compared, ctx.now);
    return {
      modelPayload: {
        commodity: compared.commodity,
        comparison: compared.comparison,
        markets: compared.markets.map((m) => ({
          name: m.market.name,
          state: m.market.state.name,
          district: m.market.district?.name ?? null,
          latest_price: m.latest_price,
        })),
        data_status: 'historical_observed_delayed',
      },
      facts: built.facts,
      data_sources: built.data_sources,
      extra_disclosures: built.disclosures.slice(3),
      suggested_links: built.suggested_links,
      intentHint: 'compare_mandis',
    };
  }

  // 4. list_eligible_forecast_markets
  if (name === 'list_eligible_forecast_markets') {
    checkAllowedKeys(args, ['commodity_id', 'state_id', 'limit']);
    const commodityId = checkUuid(args['commodity_id'], 'commodity_id');
    const stateId = args['state_id'] ? checkUuid(args['state_id'], 'state_id') : null;
    const rawLimit = Number(args['limit'] ?? 5);
    const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(6, rawLimit)) : 5;

    const commodity = await readOnly(ctx.pool, (c) => findForecastCommodity(c, commodityId));
    if (!commodity) {
      return {
        modelPayload: { error: 'commodity_not_found' },
        facts: [],
        data_sources: [],
        extra_disclosures: [],
        suggested_links: [],
        intentHint: 'eligible_markets',
      };
    }
    if (!isForecastCommodityName(commodity.name)) {
      const built = buildEligibleMarketsResponse(commodity.name, [], 0);
      return {
        modelPayload: { commodity: commodity.name, supported: false, eligible: [] },
        facts: built.facts,
        data_sources: built.data_sources,
        extra_disclosures: [],
        suggested_links: built.suggested_links,
        intentHint: 'eligible_markets',
      };
    }

    const candidates = await readOnly(ctx.pool, (c) =>
      listForecastCandidateMarkets(c, commodity.id),
    );
    const filtered = stateId
      ? candidates.filter((cand) => cand.market?.state?.id === stateId)
      : candidates;
    const sample = filtered.slice(0, limit);
    const verified = [];
    for (const cand of sample) {
      const observations = await readOnly(ctx.pool, (c) =>
        getForecastObservations(c, { commodity_id: commodity.id, market_id: cand.market.id }),
      );
      if (observations.length === 0) continue;
      const mlResult = await requestMandiModalForecast(
        ctx.mlConfig,
        {
          commodity,
          market: {
            id: cand.market.id,
            name: cand.market.name,
            state_name: cand.market.state.name,
            verification_status: cand.market.verification_status,
            district_status: cand.market.district_status,
          },
          observations,
          horizons: [1, 3, 7],
          window_days: 7,
        },
        {
          ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
          ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
        },
      );
      if (mlResult.status === 'available' && mlResult.forecast) {
        verified.push({
          marketName: cand.market.name,
          stateName: cand.market.state.name,
          cutoffDate: mlResult.forecast.cutoff_date,
          observedDays: Number(mlResult.eligibility?.observed_days ?? cand.observed_days),
          selectedModel: mlResult.forecast.selected_model,
        });
      }
    }
    const built = buildEligibleMarketsResponse(commodity.name, verified, sample.length);
    return {
      modelPayload: {
        commodity: commodity.name,
        checked_count: sample.length,
        eligible: verified,
      },
      facts: built.facts,
      data_sources: built.data_sources,
      extra_disclosures: [],
      suggested_links: built.suggested_links,
      intentHint: 'eligible_markets',
    };
  }

  // 5. get_mandi_forecast
  checkAllowedKeys(args, ['commodity_id', 'market_id']);
  const commodityId = checkUuid(args['commodity_id'], 'commodity_id');
  const marketId = checkUuid(args['market_id'], 'market_id');
  const commodity = await readOnly(ctx.pool, (c) => findForecastCommodity(c, commodityId));
  const market = await readOnly(ctx.pool, (c) => marketRepo.getMarket(c, marketId));
  if (!commodity || !market) {
    return {
      modelPayload: { error: 'commodity_or_market_not_found' },
      facts: [],
      data_sources: [],
      extra_disclosures: [],
      suggested_links: [{ label: 'Open Price Forecasting', to: '/forecast' }],
      intentHint: 'forecast_explain',
    };
  }
  const observations = await readOnly(ctx.pool, (c) =>
    getForecastObservations(c, { commodity_id: commodity.id, market_id: market.id }),
  );
  const mlResult =
    observations.length === 0
      ? { status: 'unavailable', reason: 'No historical observations found for this pair.' }
      : await requestMandiModalForecast(
          ctx.mlConfig,
          {
            commodity,
            market: {
              id: market.id,
              name: market.name,
              state_name: market.state.name,
              verification_status: market.verification_status,
              district_status: market.district_status,
            },
            observations,
            horizons: [1, 3, 7],
            window_days: 7,
          },
          {
            ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
            ...(ctx.requestId ? { requestId: ctx.requestId } : {}),
          },
        );
  const built = buildForecastResponse(
    commodity.name,
    market.name,
    market.id,
    commodity.id,
    mlResult,
    ctx.now,
  );
  return {
    modelPayload: {
      commodity: commodity.name,
      market: market.name,
      status: mlResult.status,
      reason: mlResult.reason ?? null,
      // Compact view only (cutoff, model, +1/+3/+7 day points with 80% band); never the full
      // history/backtest arrays, which would be costly tokens and are not needed for the answer.
      forecast: mlResult.forecast
        ? {
            cutoff_date: mlResult.forecast.cutoff_date,
            selected_model: mlResult.forecast.selected_model,
            interval_level: '80%',
            points: (Array.isArray(mlResult.forecast.points) ? mlResult.forecast.points : []).map(
              (pt) => ({
                horizon_days: pt.horizon_days,
                target_date: pt.target_date,
                point_price: pt.point_price,
                lower_price: pt.lower_price,
                upper_price: pt.upper_price,
              }),
            ),
          }
        : null,
      is_live_forecast: false,
      not_guaranteed: true,
    },
    facts: built.facts,
    data_sources: built.data_sources,
    extra_disclosures: built.disclosures.slice(3),
    suggested_links: built.suggested_links,
    intentHint: 'forecast_explain',
  };
}
