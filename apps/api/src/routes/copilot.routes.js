import { Router } from 'express';
import {
  buildAgronomyReferralResponse,
  buildSelectionResultsResponse,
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
  isPromptInjection,
  parseCopilotBody,
  resolveResponseLanguage,
} from '../copilot/engine.js';
import { DailyTokenBudget, runGroqCopilotTurn } from '../copilot/groqClient.js';
import { planContextPrefetch } from '../copilot/contextPrefetch.js';
import { describeSelectedContext, executeCopilotTool } from '../copilot/tools.js';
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

/** Default deterministic-mode copilot config when tests call `createCopilotRouter` without `config.copilot`. */
const DEFAULT_COPILOT_CONFIG = Object.freeze({
  provider: /** @type {'deterministic'} */ ('deterministic'),
  groqApiKey: null,
  groqModel: 'openai/gpt-oss-120b',
  groqTimeoutMs: 8000,
  groqMaxCompletionTokens: 500,
  groqMaxToolRounds: 2,
  groqReasoningEffort: /** @type {'low'} */ ('low'),
  groqDailyTokenBudget: 150000,
});

/**
 * AI Copilot route (`POST /api/v1/copilot/ask`), supporting:
 *  - Stage 1 deterministic grounded mode (default: `COPILOT_PROVIDER=deterministic`).
 *  - Milestone 16 Phase 2A Groq Cloud tool-grounded mode (`COPILOT_PROVIDER=groq`) with
 *    automatic fallback to the deterministic engine on any provider error, timeout, 429,
 *    missing key, invalid output, or exhausted process-local daily token budget.
 *
 * Mounted behind `limiters.copilot` and an 8 KB JSON body limit. Never reads, logs, stores,
 * or forwards Authorization tokens, Firebase UIDs, or phone numbers to Groq.
 *
 * @param {import('../database/pool.js').PoolLike | undefined} pool
 * @param {{
 *   config?: Pick<import('../config/env.js').AppConfig, 'mlServiceUrl' | 'mlServiceTimeoutMs'> & Partial<Pick<import('../config/env.js').AppConfig, 'copilot'>>,
 *   fetchImpl?: typeof fetch,
 *   groqFetchImpl?: typeof fetch,
 *   logger?: import('../utils/logger.js').Logger,
 *   now?: () => number,
 * }} [options]
 */
export function createCopilotRouter(pool, options = {}) {
  const router = Router();
  const mlConfig = options.config ?? { mlServiceUrl: null, mlServiceTimeoutMs: 5000 };
  const copilotConfig = options.config?.copilot ?? DEFAULT_COPILOT_CONFIG;
  const nowFn = options.now ?? Date.now;
  // Process-local UTC daily token budget (resets at UTC midnight or process restart).
  const budget = new DailyTokenBudget(copilotConfig.groqDailyTokenBudget, nowFn);

  const MULTILINGUAL_COMMODITIES = [
    { re: /(आलू|बटाट)/u, canonical: 'potato' },
    { re: /(प्याज|प्याज़|कांद)/u, canonical: 'onion' },
    { re: /(गेहूं|गेहूँ|गहू)/u, canonical: 'wheat' },
    { re: /(टमाटर|टोमॅटो)/u, canonical: 'tomato' },
    { re: /(चावल|धान|तांदूळ)/u, canonical: 'rice' },
  ];

  /** Resolves commodity either by explicit UUID or unambiguous mention in EN/HI/MR (default Potato). */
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
    const localHit = MULTILINGUAL_COMMODITIES.find((m) => m.re.test(question));
    if (localHit) {
      const matched = list.find((c) => String(c.name).toLowerCase() === localHit.canonical);
      if (matched) return matched;
    }
    const hit = list.find((c) =>
      new RegExp(`\\b${String(c.name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(q),
    );
    return hit ?? list.find((c) => String(c.name).toLowerCase() === 'potato') ?? list[0] ?? null;
  }

  /** Executes the existing deterministic grounded Copilot engine. */
  async function runDeterministic(input, intent, now, requestId, lang = 'en') {
    if (intent === 'observed_vs_ai') {
      return buildObservedVsAiResponse(lang);
    }
    if (intent === 'unsupported') {
      return buildUnsupportedResponse(input.question, lang);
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

    if (intent === 'compare_mandis') {
      if (input.market_ids.length < 2) {
        return buildResponseEnvelope({
          intent: 'compare_mandis',
          answer:
            lang === 'hi'
              ? `${commodity.name} के भाव की तुलना करने के लिए ऊपर से कम से कम 2 मंडियां चुनें (या Compare Mandis खोलें)।`
              : lang === 'mr'
                ? `${commodity.name} च्या भावांची तुलना करण्यासाठी वरून किमान 2 मंड्या निवडा (किंवा Compare Mandis उघडा).`
                : `Select at least 2 mandis in the context panel above (or open Compare Mandis) to compare verified ${commodity.name} prices side by side.`,
          bullets:
            lang === 'hi'
              ? [
                  'मैं अपने मन से कोई मंडी नहीं चुनता।',
                  '2 से 5 मंडियां चुनने पर प्रत्येक मंडी का ताज़ा दैनिक माध्य, रिकॉर्ड संख्या, फैलाव % और रिपोर्ट तारीख दिखाई जाएगी।',
                ]
              : lang === 'mr'
                ? [
                    'मी स्वतःहून कोणत्याही मंड्या निवडत नाही.',
                    '2 ते 5 मंड्या निवडल्यावर प्रत्येक मंडीचा ताजा दैनंदिन मध्यक, नोंदींची संख्या, तफावत % आणि अहवाल तारीख दाखवली जाईल.',
                  ]
                : [
                    'I never guess or pick random mandis to compare.',
                    'Once 2 to 5 mandis are selected, I compare each mandi’s latest causal daily median, quote count, spread %, and report date.',
                  ],
          suggested_links: [{ label: 'Open Compare Mandis', to: '/compare' }],
        });
      }
      const compared = await readOnly(pool, (c) =>
        marketRepo.compareMandiPrices(c, {
          commodity_id: commodity.id,
          market_ids: input.market_ids,
          today_iso: now.toISOString().slice(0, 10),
        }),
      );
      if (!compared.markets) {
        throw new HttpError(404, 'NOT_FOUND', 'One or more selected markets do not exist.');
      }
      return buildComparisonResponse(compared, now, lang);
    }

    if (intent === 'eligible_markets') {
      if (!isForecastCommodityName(commodity.name)) {
        return buildEligibleMarketsResponse(commodity.name, [], 0, lang);
      }
      const candidates = await readOnly(pool, (c) => listForecastCandidateMarkets(c, commodity.id));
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
            ...(requestId ? { requestId } : {}),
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
      return buildEligibleMarketsResponse(commodity.name, verified, sample.length, lang);
    }

    if (intent === 'forecast_explain') {
      if (input.market_ids.length === 0) {
        return buildResponseEnvelope({
          intent: 'forecast_explain',
          answer:
            lang === 'hi'
              ? `${commodity.name} का सत्यापित AI पूर्वानुमान (+1d, +3d, +7d, कटऑफ तारीख और 80% दायरा) देखने के लिए ऊपर एक मंडी चुनें।`
              : lang === 'mr'
                ? `${commodity.name} चा सत्यापित AI अंदाज (+1d, +3d, +7d, कटऑफ तारीख आणि 80% पट्टा) पाहण्यासाठी वर एक मंडी निवडा.`
                : `Choose a mandi in the context panel above to inspect its validated ${commodity.name} AI forecast (+1d, +3d, +7d, cutoff date, and 80% uncertainty band).`,
          bullets:
            lang === 'hi'
              ? ['AI पूर्वानुमान अभी केवल आलू, प्याज़ और गेहूं की पात्र मंडियों के लिए उपलब्ध है।']
              : lang === 'mr'
                ? [
                    'AI अंदाज सध्या फक्त बटाटा, कांदा आणि गहू यांसाठीच पात्र मंड्यांमध्ये उपलब्ध आहे.',
                  ]
                : [
                    'AI forecasting currently covers eligible Potato, Onion, and Wheat mandis only.',
                  ],
          suggested_links: [{ label: 'Open Price Forecasting', to: '/forecast' }],
        });
      }
      const marketId = input.market_ids[0];
      const market = await readOnly(pool, (c) => marketRepo.getMarket(c, marketId));
      if (!market) throw new HttpError(404, 'NOT_FOUND', 'Selected market does not exist.');
      const observations = await readOnly(pool, (c) =>
        getForecastObservations(c, { commodity_id: commodity.id, market_id: marketId }),
      );
      if (observations.length === 0) {
        return buildForecastResponse(
          commodity.name,
          market.name,
          market.id,
          commodity.id,
          { status: 'unavailable', reason: 'No historical observations found for this pair.' },
          now,
          lang,
        );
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
          ...(requestId ? { requestId } : {}),
        },
      );
      return buildForecastResponse(
        commodity.name,
        market.name,
        market.id,
        commodity.id,
        mlResult,
        now,
        lang,
      );
    }

    if (intent === 'market_choice_help' && input.market_ids.length >= 2) {
      const compared = await readOnly(pool, (c) =>
        marketRepo.compareMandiPrices(c, {
          commodity_id: commodity.id,
          market_ids: input.market_ids,
          today_iso: now.toISOString().slice(0, 10),
        }),
      );
      if (compared.markets) {
        const resp = buildComparisonResponse(compared, now, lang);
        return {
          ...resp,
          intent: 'market_choice_help',
          bullets: [
            ...resp.bullets,
            lang === 'hi'
              ? 'मंडी चुनने से पहले Compare Mandis या Harvest Allocation में अपना परिवहन, हम्माली और मंडी खर्च जोड़ें।'
              : lang === 'mr'
                ? 'मंडी निवडण्यापूर्वी Compare Mandis किंवा Harvest Allocation मध्ये तुमचा वाहतूक, हमाली आणि मंडी खर्च टाका.'
                : 'Add your own transport, handling, and mandi fees in Compare Mandis or Harvest Allocation before choosing where to sell.',
          ],
        };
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
    return buildFreshnessSummaryResponse(
      commodity.name,
      summary,
      targetMarket?.name ?? null,
      now,
      lang,
    );
  }

  router
    .route('/copilot/ask')
    .post(async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const input = parseCopilotBody(req.body);
      const intent = classifyIntent(input.question);
      const lang = resolveResponseLanguage(input.question, input.language);
      const now = new Date(nowFn());
      const requestId = res.locals['requestId'] ? String(res.locals['requestId']) : undefined;

      // Always reject prompt injection (current question or ANY prior turn; the client can forge
      // "assistant" turns too) BEFORE calling Groq or touching PostgreSQL.
      if (intent === 'refused' || input.history.some((turn) => isPromptInjection(turn.content))) {
        res.json({ data: buildRefusedResponse(lang) });
        return;
      }

      if (copilotConfig.provider === 'groq') {
        const toolContext = {
          pool,
          mlConfig,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
          ...(requestId ? { requestId } : {}),
          now,
        };
        // D3: tell the model the canonical NAMES of what the farmer selected, and run the verified read-only
        // lookup for that selection ourselves, so the model never has to ask "which mandis?".
        const selected = await describeSelectedContext(pool, input);
        /** @type {Array<{ name: string, args: Record<string, unknown>, result: any }>} */
        const preloaded = [];
        if (pool) {
          for (const step of planContextPrefetch(input)) {
            try {
              const result = await executeCopilotTool(step.name, step.args, toolContext);
              // A "not found / unavailable" payload would only mislead the model.
              if (result.facts.length > 0) preloaded.push({ ...step, result });
            } catch {
              /* the model can still call the tool itself */
            }
          }
        }
        const groqResult = await runGroqCopilotTurn({
          config: copilotConfig,
          budget,
          input: { ...input, today: now.toISOString().slice(0, 10), selected },
          preloaded,
          executeTool: (name, args) => executeCopilotTool(name, args, toolContext),
          fetchImpl: options.groqFetchImpl ?? options.fetchImpl ?? globalThis.fetch,
        });

        if (groqResult.ok) {
          res.json({ data: groqResult.data });
          return;
        }

        // Never log API keys or raw user messages; log only safe reason code.
        options.logger?.warn('copilot groq fallback', {
          reason: groqResult.reason,
          ...(groqResult.detail ? { detail: groqResult.detail } : {}),
          ...(requestId ? { requestId } : {}),
        });
        // A farming answer withheld by the safety guard gets an honest KVK referral, not the
        // misleading "cannot answer general, weather or loan questions" text.
        // When the server already fetched the verified data for the farmer's selection, present exactly that
        // (language-independent; the rule-based classifier only understands English/romanised questions).
        const fallback =
          (groqResult.detail?.unsafe_agronomy?.length ?? 0) > 0
            ? buildAgronomyReferralResponse(lang)
            : preloaded.length > 0
              ? buildSelectionResultsResponse(lang, preloaded)
              : await runDeterministic(input, intent, now, requestId, lang);
        res.json({
          data: {
            ...fallback,
            provider: 'deterministic',
            model: null,
            external_llm_used: false,
            fallback_used: true,
            fallback_reason: groqResult.reason,
          },
        });
        return;
      }

      const data = await runDeterministic(input, intent, now, requestId, lang);
      res.json({ data });
    })
    .all(methodNotAllowed(['POST']));

  return router;
}
