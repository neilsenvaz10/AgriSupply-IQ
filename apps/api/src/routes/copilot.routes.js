import { Router } from 'express';
import {
  buildComparisonResponse,
  buildEligibleMarketsResponse,
  buildForecastResponse,
  buildFreshnessSummaryResponse,
  buildObservedVsAiResponse,
  buildRefusedResponse,
  buildResponseEnvelope,
  buildUnsupportedResponse,
  classifyIntent,
  isForecastCommodityName,
  parseCopilotBody,
} from '../copilot/engine.js';
import {
  findForecastCommodity,
  getForecastObservations,
  listForecastCandidateMarkets,
} from '../forecast/repository.js';
import { readOnly, rows } from '../market/db.js';
import * as marketRepo from '../market/repository.js';
import { methodNotAllowed } from '../middleware/methodNotAllowed.js';
import { requestMandiModalForecast } from '../services/intelligenceForecast.js';
import { HttpError } from '../utils/httpError.js';

/**
 * Deterministic, read-only AI Copilot route (Stage 1 — zero external paid LLM).
 *
 * Mounted at `/api/v1/copilot/ask` behind `limiters.copilot` and a 4 KB JSON body limit.
 * Never reads or forwards Authorization tokens, phone numbers, or Firebase UIDs.
 *
 * @param {import('../database/pool.js').PoolLike | undefined} pool
 * @param {{
 *   config?: Pick<import('../config/env.js').AppConfig, 'mlServiceUrl' | 'mlServiceTimeoutMs'>,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 * }} [options]
 */
export function createCopilotRouter(pool, options = {}) {
  const router = Router();
  const mlConfig = options.config ?? { mlServiceUrl: null, mlServiceTimeoutMs: 5000 };
  const nowFn = options.now ?? Date.now;

  /** Resolves commodity either by explicit UUID or unambiguous mention in question (default Potato). */
  async function resolveCommodity(client, requestedId, question) {
    if (requestedId) {
      return findForecastCommodity(client, requestedId);
    }
    const q = question.toLowerCase();
    const list = await rows(
      client,
      `SELECT id, name FROM commodities ORDER BY CASE WHEN lower(name) = 'potato' THEN 0 ELSE 1 END, name ASC LIMIT 100`,
      [],
    );
    const hit = list.find((c) =>
      new RegExp(`\\b${String(c.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(q),
    );
    return hit ?? list.find((c) => String(c.name).toLowerCase() === 'potato') ?? list[0] ?? null;
  }

  router
    .route('/copilot/ask')
    .post(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const input = parseCopilotBody(req.body);
      const intent = classifyIntent(input.question);
      const now = new Date(nowFn());

      if (intent === 'refused') {
        res.json({ data: buildRefusedResponse() });
        return;
      }
      if (intent === 'observed_vs_ai') {
        res.json({ data: buildObservedVsAiResponse() });
        return;
      }
      if (intent === 'unsupported') {
        res.json({ data: buildUnsupportedResponse(input.question) });
        return;
      }

      if (!pool) {
        throw new HttpError(
          503,
          'DEPENDENCY_UNREACHABLE',
          'Database is not configured for grounded copilot queries.',
        );
      }

      const commodity = await readOnly(pool, (c) =>
        resolveCommodity(c, input.commodity_id, input.question),
      );
      if (!commodity) {
        throw new HttpError(404, 'NOT_FOUND', 'No matching commodity was found.');
      }

      // 1. Compare 2–5 selected mandis.
      if (intent === 'compare_mandis') {
        if (input.market_ids.length < 2) {
          res.json({
            data: buildResponseEnvelope({
              intent: 'compare_mandis',
              answer: `Select at least 2 mandis in the context panel above (or open Compare Mandis) to compare verified ${commodity.name} prices side by side.`,
              bullets: [
                'I never guess or pick random mandis to compare.',
                'Once 2 to 5 mandis are selected, I compare each mandi’s latest causal daily median, quote count, spread %, and report date.',
              ],
              suggested_links: [{ label: 'Open Compare Mandis', to: '/compare' }],
            }),
          });
          return;
        }
        const todayIso = now.toISOString().slice(0, 10);
        const compared = await readOnly(pool, (c) =>
          marketRepo.compareMandiPrices(c, {
            commodity_id: commodity.id,
            market_ids: input.market_ids,
            today_iso: todayIso,
          }),
        );
        if (!compared.markets) {
          throw new HttpError(404, 'NOT_FOUND', 'One or more selected markets do not exist.');
        }
        res.json({ data: buildComparisonResponse(compared, now) });
        return;
      }

      // 2. List verified forecast-ready mandis (bounded check, max 6 candidates).
      if (intent === 'eligible_markets') {
        if (!isForecastCommodityName(commodity.name)) {
          res.json({ data: buildEligibleMarketsResponse(commodity.name, [], 0) });
          return;
        }
        const candidates = await readOnly(pool, (c) =>
          listForecastCandidateMarkets(c, commodity.id),
        );
        const filtered = input.state_id
          ? candidates.filter((c) => c.market?.state?.id === input.state_id)
          : candidates;
        const sample = filtered.slice(0, 6);
        const verified = [];
        for (const cand of sample) {
          const observations = await readOnly(pool, (c) =>
            getForecastObservations(c, {
              commodity_id: commodity.id,
              market_id: cand.market.id,
            }),
          );
          if (observations.length === 0) continue;
          const mlResult = await requestMandiModalForecast(
            mlConfig,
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
              ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
              ...(res.locals['requestId'] ? { requestId: String(res.locals['requestId']) } : {}),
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
        res.json({ data: buildEligibleMarketsResponse(commodity.name, verified, sample.length) });
        return;
      }

      // 3. Explain validated AI forecast for one selected mandi.
      if (intent === 'forecast_explain') {
        if (input.market_ids.length === 0) {
          res.json({
            data: buildResponseEnvelope({
              intent: 'forecast_explain',
              answer: `Choose a mandi in the context panel above to inspect its validated ${commodity.name} AI forecast (+1d, +3d, +7d, cutoff date, and 80% uncertainty band).`,
              bullets: [
                'AI forecasting currently covers eligible Potato, Onion, and Wheat mandis only.',
              ],
              suggested_links: [{ label: 'Open Price Forecasting', to: '/forecast' }],
            }),
          });
          return;
        }
        const marketId = input.market_ids[0];
        const market = await readOnly(pool, (c) => marketRepo.getMarket(c, marketId));
        if (!market) throw new HttpError(404, 'NOT_FOUND', 'Selected market does not exist.');
        const observations = await readOnly(pool, (c) =>
          getForecastObservations(c, { commodity_id: commodity.id, market_id: marketId }),
        );
        if (observations.length === 0) {
          res.json({
            data: buildForecastResponse(
              commodity.name,
              market.name,
              market.id,
              commodity.id,
              { status: 'unavailable', reason: 'No historical observations found for this pair.' },
              now,
            ),
          });
          return;
        }
        const mlResult = await requestMandiModalForecast(
          mlConfig,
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
            ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
            ...(res.locals['requestId'] ? { requestId: String(res.locals['requestId']) } : {}),
          },
        );
        res.json({
          data: buildForecastResponse(
            commodity.name,
            market.name,
            market.id,
            commodity.id,
            mlResult,
            now,
          ),
        });
        return;
      }

      // 4. Freshness summary or general market-choice guidance.
      if (intent === 'market_choice_help' && input.market_ids.length >= 2) {
        const todayIso = now.toISOString().slice(0, 10);
        const compared = await readOnly(pool, (c) =>
          marketRepo.compareMandiPrices(c, {
            commodity_id: commodity.id,
            market_ids: input.market_ids,
            today_iso: todayIso,
          }),
        );
        if (compared.markets) {
          const resp = buildComparisonResponse(compared, now);
          res.json({
            data: {
              ...resp,
              intent: 'market_choice_help',
              bullets: [
                ...resp.bullets,
                'Add your own transport, handling, and mandi fees in Compare Mandis or Harvest Allocation before choosing where to sell.',
              ],
            },
          });
          return;
        }
      }

      const toDate = now.toISOString().slice(0, 10);
      const fromDate = new Date(Date.parse(`${toDate}T00:00:00Z`) - 365 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const targetMarketId = input.market_ids[0] ?? null;
      const summary = await readOnly(pool, (c) =>
        marketRepo.getMandiPricesSummary(c, {
          commodity_id: commodity.id,
          state_id: targetMarketId ? null : input.state_id,
          district_id: null,
          market_id: targetMarketId,
          district_status: null,
          from: fromDate,
          to: toDate,
        }),
      );
      const targetMarket = targetMarketId
        ? await readOnly(pool, (c) => marketRepo.getMarket(c, targetMarketId))
        : null;
      res.json({
        data: buildFreshnessSummaryResponse(
          commodity.name,
          summary,
          targetMarket?.name ?? null,
          now,
        ),
      });
    })
    .all(methodNotAllowed(['POST']));

  return router;
}
