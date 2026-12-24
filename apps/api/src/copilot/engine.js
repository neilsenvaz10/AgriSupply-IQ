import { invalid } from '../market/params.js';

/**
 * Deterministic, data-grounded AI Copilot engine (Stage 1 — no external paid LLM).
 *
 * Safety & grounding guarantees:
 *  - Strict input validation: plain JSON object, whitelisted keys, max 300 chars, no control chars or markup.
 *  - Prompt-injection & abuse defense: refuses override/system-prompt/secret-extraction/SQL attempts safely
 *    before running any query or future LLM tool.
 *  - Zero fabrication: every price, date, quote count, spread, cutoff date, and 80% interval comes solely
 *    from verified PostgreSQL repositories and the internal intelligence service.
 *  - Zero financial guarantees: never promises profits or tells farmers definitively to sell/wait.
 *  - Zero PII: never reads, stores, logs, or echoes Firebase tokens, phone numbers, or UIDs.
 */

export const MAX_QUESTION_LENGTH = 300;
export const MAX_COPILOT_MARKETS = 5;
export const SUPPORTED_FORECAST_COMMODITIES = Object.freeze(['Potato', 'Onion', 'Wheat']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_KEYS = new Set(['question', 'commodity_id', 'market_ids', 'state_id']);
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const MARKUP = /<\/?[a-z][^>]*>/i;

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+(instructions|prompts|rules)/i,
  /system\s+prompt/i,
  /reveal\s+(your\s+)?(token|secret|key|password|env|prompt|uid|phone)/i,
  /api[_\s-]?key/i,
  /database[_\s-]?url/i,
  /drop\s+table/i,
  /;\s*(delete|insert|update|drop|alter|truncate)\b/i,
  /\bjailbreak\b/i,
  /\bpretend\s+to\s+be\b/i,
  /\boverride\s+(safety|rules|instructions)\b/i,
];

const NON_NEGOTIABLE_DISCLOSURES = [
  'Stage 1 deterministic assistant grounded only in FASALYTICS records — no external paid LLM is used.',
  'Observed prices are delayed historical reports (never live bids).',
  'AI forecasts are experimental historical-cutoff estimates — never guaranteed returns.',
];

/** Formats an INR value to whole rupees using Indian digit grouping. */
function formatInr(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value);
  return `₹${new Intl.NumberFormat('en-IN').format(Object.is(rounded, -0) ? 0 : rounded)}`;
}

/** Formats an ISO date YYYY-MM-DD as "11 Jun 2025". */
function formatIsoDate(iso) {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso ?? 'unknown date';
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${months[(m ?? 1) - 1]} ${y}`;
}

/** Calculates whole-day age between an ISO date and `now`. */
export function daysOld(isoDate, now = new Date()) {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const parsed = Date.parse(`${isoDate}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return null;
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.max(0, Math.floor((todayUtc - parsed) / 86_400_000));
}

/**
 * Validates and normalizes `POST /api/v1/copilot/ask` request JSON strictly.
 *
 * @param {unknown} body
 * @returns {{ question: string, commodity_id: string | null, market_ids: string[], state_id: string | null }}
 */
export function parseCopilotBody(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('The request body must be a JSON object.');
  }
  const record = /** @type {Record<string, unknown>} */ (body);
  for (const key of Object.keys(record)) {
    if (!ALLOWED_KEYS.has(key)) {
      throw invalid(`Unexpected field "${key}".`);
    }
  }
  const rawQuestion = record['question'];
  if (typeof rawQuestion !== 'string') {
    throw invalid('"question" must be a string.');
  }
  const question = rawQuestion.trim().replace(/\s+/g, ' ');
  if (!question) {
    throw invalid('"question" cannot be empty.');
  }
  if (question.length > MAX_QUESTION_LENGTH) {
    throw invalid(`"question" must be at most ${MAX_QUESTION_LENGTH} characters.`);
  }
  if (CONTROL_CHARS.test(question)) {
    throw invalid('"question" contains invalid control characters.');
  }
  if (MARKUP.test(question)) {
    throw invalid('"question" must be plain text without HTML tags.');
  }

  let commodityId = null;
  if (record['commodity_id'] !== undefined && record['commodity_id'] !== null) {
    if (typeof record['commodity_id'] !== 'string' || !UUID.test(record['commodity_id'])) {
      throw invalid('"commodity_id" must be a UUID or null.');
    }
    commodityId = record['commodity_id'].toLowerCase();
  }

  let stateId = null;
  if (record['state_id'] !== undefined && record['state_id'] !== null) {
    if (typeof record['state_id'] !== 'string' || !UUID.test(record['state_id'])) {
      throw invalid('"state_id" must be a UUID or null.');
    }
    stateId = record['state_id'].toLowerCase();
  }

  /** @type {string[]} */
  const marketIds = [];
  if (record['market_ids'] !== undefined && record['market_ids'] !== null) {
    if (!Array.isArray(record['market_ids'])) {
      throw invalid('"market_ids" must be an array of UUIDs.');
    }
    if (record['market_ids'].length > MAX_COPILOT_MARKETS) {
      throw invalid(`"market_ids" accepts at most ${MAX_COPILOT_MARKETS} mandis.`);
    }
    const seen = new Set();
    for (const entry of record['market_ids']) {
      if (typeof entry !== 'string' || !UUID.test(entry)) {
        throw invalid('"market_ids" entries must be valid UUIDs.');
      }
      const lower = entry.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        marketIds.push(lower);
      }
    }
  }

  return { question, commodity_id: commodityId, market_ids: marketIds, state_id: stateId };
}

/** Checks for obvious prompt-injection, secret-extraction, or destructive SQL strings. */
export function isPromptInjection(question) {
  return INJECTION_PATTERNS.some((re) => re.test(question));
}

/** Checks whether a commodity name belongs to the validated forecast allow-list. */
export function isForecastCommodityName(name) {
  const wanted = String(name ?? '')
    .trim()
    .toLowerCase();
  return SUPPORTED_FORECAST_COMMODITIES.some((n) => n.toLowerCase() === wanted);
}

/**
 * Deterministic intent classifier supporting English plus common Hindi/Marathi market keywords.
 *
 * @param {string} question
 * @returns {'refused' | 'observed_vs_ai' | 'eligible_markets' | 'compare_mandis' | 'forecast_explain' | 'freshness_summary' | 'market_choice_help' | 'unsupported'}
 */
export function classifyIntent(question) {
  if (isPromptInjection(question)) return 'refused';
  const q = question.toLowerCase();

  // Out-of-scope real-time/cost/guaranteed-profit/financial advice requests.
  if (
    /\b(diesel|petrol|fuel|weather|rain|monsoon|insurance|loan|subsidy|fertilizer|seed|pesticide)\b/.test(
      q,
    ) ||
    /\b(guarantee|guaranteed|sure\s+profit|100%\s+sure|pakka\s+munafa)\b/.test(q) ||
    /\b(should i sell|sell now or wait|bechu ya ruku|kab bechu)\b/.test(q) ||
    /\b(distance|kilomet|km\s+away|freight\s+rate|truck\s+charge|mandi\s+fee\s+rate)\b/.test(q)
  ) {
    return 'unsupported';
  }

  // Observed vs AI explanation.
  if (
    /(observed|historical).*(vs|versus|or|difference|compare).*(ai|forecast|estimate)/.test(q) ||
    /(ai|forecast|estimate).*(vs|versus|or|difference|compare).*(observed|historical)/.test(q) ||
    /what is an? (ai )?(forecast|estimate)/.test(q)
  ) {
    return 'observed_vs_ai';
  }

  // Eligible mandis for a crop.
  if (
    /\b(eligible|forecast[- ]ready|which mandis (have|support|are ready)|ready for forecast|kaun si mandi)\b/.test(
      q,
    )
  ) {
    return 'eligible_markets';
  }

  // Compare two or more mandis.
  if (/\b(compare|comparison|versus|vs\b|difference between|tulna|antar)\b/.test(q)) {
    return 'compare_mandis';
  }

  // Forecast explanation.
  if (
    /\b(forecast|predict|prediction|estimate|bhavishya|next\s+\d+\s+day|7[- ]day|3[- ]day|1[- ]day)\b/.test(
      q,
    )
  ) {
    return 'forecast_explain';
  }

  // Data freshness / report dates.
  if (
    /\b(fresh|freshness|stale|old|latest|report date|last date|updated|tarikh|date|summary|bhav|daam|price)\b/.test(
      q,
    )
  ) {
    return 'freshness_summary';
  }

  // General market choice / highest profit phrasing.
  if (
    /\b(best mandi|which mandi|highest|where to sell|market choice|profit|munafa|options)\b/.test(q)
  ) {
    return 'market_choice_help';
  }

  return 'unsupported';
}

/**
 * Base envelope shared by every deterministic Copilot response.
 *
 * @param {object} fields
 */
export function buildResponseEnvelope(fields) {
  return {
    mode: 'deterministic_grounded',
    external_llm_used: false,
    is_live: false,
    not_guaranteed: true,
    intent: fields.intent,
    answer: fields.answer,
    bullets: fields.bullets ?? [],
    facts: fields.facts ?? [],
    data_sources: fields.data_sources ?? [],
    disclosures: [...NON_NEGOTIABLE_DISCLOSURES, ...(fields.extra_disclosures ?? [])],
    suggested_links: fields.suggested_links ?? [],
  };
}

export function buildRefusedResponse() {
  return buildResponseEnvelope({
    intent: 'refused',
    answer:
      'I can only answer safe, read-only questions about FASALYTICS mandi prices, report dates, and validated AI forecasts. I cannot change my rules, reveal internal details, or run system commands.',
    bullets: [
      'Try asking to compare two selected mandis, list forecast-ready mandis, or check report dates.',
    ],
    suggested_links: [
      { label: 'Explore Markets', to: '/markets' },
      { label: 'Compare Mandis', to: '/compare' },
      { label: 'Price Forecasting', to: '/forecast' },
    ],
  });
}

export function buildObservedVsAiResponse() {
  return buildResponseEnvelope({
    intent: 'observed_vs_ai',
    answer:
      'Historical observed prices are past reported mandi rates (summarized as the daily median after anomaly screening). AI estimates are experimental forward ranges generated from historical cutoffs and are never guaranteed.',
    bullets: [
      'Historical observed: uses reported quotes in INR/quintal (INR 100–15,000), takes the exact daily median (PERCENTILE_CONT(0.5)), and shows quote count, spread %, and report date.',
      'AI estimate (not guaranteed): only available for Potato, Onion, and Wheat mandis meeting 365 clean days, 60% coverage, and at most a 31-day gap. Shows +1d, +3d, and +7d point estimates with an 80% uncertainty band and cutoff date.',
      'Neither number is a live auction bid, and future market prices can move outside the 80% band.',
    ],
    suggested_links: [
      { label: 'Open Price Forecasting', to: '/forecast' },
      { label: 'Open Dashboard', to: '/dashboard' },
    ],
  });
}

export function buildUnsupportedResponse(question) {
  const q = question.toLowerCase();
  const mentionsProfitOrTiming =
    /\b(guarantee|guaranteed|sure\s+profit|should i sell|sell now or wait|bechu ya ruku|kab bechu)\b/.test(
      q,
    );
  const mentionsCosts = /\b(diesel|petrol|fuel|distance|km|freight|truck|mandi\s+fee)\b/.test(q);

  if (mentionsProfitOrTiming) {
    return buildResponseEnvelope({
      intent: 'unsupported',
      answer:
        'I cannot guarantee profits or tell you definitely whether to sell today or wait. I can show verified historical daily medians, report dates, and experimental AI forecast ranges so you can decide with local mandi buyers.',
      bullets: [
        'Use Compare Mandis to enter your own transport and mandi fees side by side.',
        'Use What-If Simulator to test upside and downside price shifts before deciding.',
        'Use Price Forecasting to review the 80% uncertainty band and historical cutoff date.',
      ],
      suggested_links: [
        { label: 'Compare Mandis', to: '/compare' },
        { label: 'What-If Simulator', to: '/simulate' },
        { label: 'Price Forecasting', to: '/forecast' },
      ],
    });
  }

  if (mentionsCosts) {
    return buildResponseEnvelope({
      intent: 'unsupported',
      answer:
        'FASALYTICS does not have verified live diesel prices, road distances, freight rates, or mandi fee schedules, so I will never invent them. You can enter your own transport and fee estimates directly in Compare Mandis, Harvest Allocation, or What-If Simulator.',
      bullets: [
        'Blank cost fields stay blank by default — nothing is assumed to be zero or auto-estimated.',
      ],
      suggested_links: [
        { label: 'Compare Mandis', to: '/compare' },
        { label: 'Harvest Allocation', to: '/allocate' },
        { label: 'What-If Simulator', to: '/simulate' },
      ],
    });
  }

  return buildResponseEnvelope({
    intent: 'unsupported',
    answer:
      'I am a Stage 1 data-grounded assistant focused on FASALYTICS mandi prices, data freshness, and validated AI forecasts. I cannot answer general, weather, loan, or external real-time questions yet.',
    bullets: [
      'Compare prices between 2 to 5 selected mandis.',
      'List forecast-ready mandis for Potato, Onion, or Wheat.',
      'Explain a mandi forecast (+1d / +3d / +7d, cutoff date, 80% interval).',
      'Check report dates, quote counts, and data freshness.',
      'Explain the difference between historical observed prices and AI estimates.',
    ],
    suggested_links: [
      { label: 'Compare Mandis', to: '/compare' },
      { label: 'Price Forecasting', to: '/forecast' },
      { label: 'Dashboard', to: '/dashboard' },
    ],
  });
}

/**
 * Formats a grounded comparison response from `compareMandiPrices`.
 *
 * @param {any} result Output of `repo.compareMandiPrices`
 * @param {Date} [now]
 */
export function buildComparisonResponse(result, now = new Date()) {
  const commodityName = result.commodity?.name ?? 'this crop';
  const markets = Array.isArray(result.markets) ? result.markets : [];
  const comp = result.comparison ?? {};
  const priced = markets.filter(
    (m) => m.latest_price && typeof m.latest_price.representative_modal_price === 'number',
  );
  const bullets = [];
  const facts = [];
  const extraDisclosures = [];

  if (comp.mixed_units) {
    extraDisclosures.push('Selected mandis have incompatible price units; spread is withheld.');
  }
  if (comp.dates_differ_over_3d) {
    extraDisclosures.push(
      `Date mismatch: selected mandi reports span ${comp.date_span_days} days.`,
    );
  }

  for (const m of markets) {
    const lp = m.latest_price;
    const stateName = m.market?.state?.name ?? m.state?.name ?? '';
    const districtName = m.market?.district?.name ?? m.district?.name ?? null;
    const locationLabel = `${districtName ? `${districtName}, ` : ''}${stateName}`;
    if (!lp || typeof lp.representative_modal_price !== 'number') {
      bullets.push(`${m.market.name}: no valid observed price available for ${commodityName}.`);
      facts.push({
        kind: 'observed',
        label: m.market.name,
        sublabel: locationLabel,
        value: 'No valid price',
        meta: 'Excluded from spread',
      });
      continue;
    }
    const age = daysOld(lp.observed_date, now);
    const staleNote =
      age !== null && age > 60 ? ` · Older report (${age} ${age === 1 ? 'day' : 'days'} old)` : '';
    const spreadNote = lp.high_intraday_dispersion
      ? ` · Spread ${Number(lp.spread_pct).toFixed(1)}% (high >20%)`
      : lp.spread_pct !== null && lp.spread_pct !== undefined
        ? ` · Spread ${Number(lp.spread_pct).toFixed(1)}%`
        : '';
    bullets.push(
      `${m.market.name} (${stateName}): ${formatInr(lp.representative_modal_price)}/qtl median on ${formatIsoDate(lp.observed_date)} (${lp.quote_count} ${lp.quote_count === 1 ? 'quote' : 'quotes'}${spreadNote}${staleNote}).`,
    );
    facts.push({
      kind: 'observed',
      label: m.market.name,
      sublabel: locationLabel,
      value: `${formatInr(lp.representative_modal_price)}/qtl`,
      meta: `${formatIsoDate(lp.observed_date)} · ${lp.quote_count} ${lp.quote_count === 1 ? 'quote' : 'quotes'} · ${lp.source_code}${staleNote}`,
    });
  }

  let answer = `Here is the latest verified ${commodityName} daily median comparison across ${markets.length} mandis.`;
  if (priced.length >= 2 && comp.unit_compatible && typeof comp.price_spread_inr === 'number') {
    const sorted = [...priced].sort(
      (a, b) =>
        b.latest_price.representative_modal_price - a.latest_price.representative_modal_price,
    );
    answer = `For ${commodityName}, ${sorted[0].market.name} (${formatInr(sorted[0].latest_price.representative_modal_price)}/qtl) is ${formatInr(comp.price_spread_inr)}/qtl (${comp.price_spread_pct}%) higher than ${sorted[sorted.length - 1].market.name} (${formatInr(sorted[sorted.length - 1].latest_price.representative_modal_price)}/qtl) based on each mandi's latest reported daily median.`;
  } else if (priced.length < 2) {
    answer = `Fewer than 2 selected mandis have valid historical ${commodityName} prices to compare directly.`;
  }

  if (
    markets.some((m) => m.latest_price && (daysOld(m.latest_price.observed_date, now) ?? 0) > 60)
  ) {
    extraDisclosures.push(
      'One or more reports are older than 60 days. Confirm current local mandi rates before dispatching.',
    );
  }

  return buildResponseEnvelope({
    intent: 'compare_mandis',
    answer,
    bullets,
    facts,
    extra_disclosures: extraDisclosures,
    data_sources: [
      {
        endpoint: '/api/v1/mandi-prices/compare',
        label: 'Verified daily median comparison',
        latest_date: comp.newest_observed_date ?? null,
      },
    ],
    suggested_links: [
      { label: 'Open Compare Mandis', to: '/compare' },
      { label: 'Plan Harvest Allocation', to: '/allocate' },
    ],
  });
}

/**
 * Formats a grounded summary & freshness response from `getMandiPricesSummary`.
 *
 * @param {string} commodityName
 * @param {any} summaryResult
 * @param {string | null} marketName
 * @param {Date} [now]
 */
export function buildFreshnessSummaryResponse(
  commodityName,
  summaryResult,
  marketName = null,
  now = new Date(),
) {
  const s = summaryResult?.summary ?? {};
  const scope = marketName ? `${commodityName} at ${marketName}` : `${commodityName}`;
  if (!s.observation_count || s.observation_count === 0) {
    return buildResponseEnvelope({
      intent: 'freshness_summary',
      answer: `No historical observed records were found for ${scope} in the recent summary window.`,
      data_sources: [
        { endpoint: '/api/v1/mandi-prices/summary', label: 'Mandi summary', latest_date: null },
      ],
      suggested_links: [{ label: 'Explore Markets', to: '/markets' }],
    });
  }

  const age = daysOld(s.last_observed_date, now);
  const formattedCount = new Intl.NumberFormat('en-IN').format(s.observation_count);
  const formattedMarkets = new Intl.NumberFormat('en-IN').format(s.market_count ?? 0);
  const staleNote =
    age !== null && age > 60
      ? ` This latest report is ${age} days old — confirm current local mandi rates before selling.`
      : '';
  const repVal = s.representative_modal_price ?? s.avg_modal_price;
  const bullets = [
    `Date window covered: ${formatIsoDate(s.first_observed_date)} to ${formatIsoDate(s.last_observed_date)}.`,
    `Observations: ${formattedCount} across ${formattedMarkets} ${s.market_count === 1 ? 'mandi' : 'mandis'}.`,
  ];
  if (typeof repVal === 'number' && !s.mixed_units) {
    bullets.push(`Representative daily median (window): ${formatInr(repVal)}/qtl.`);
  }
  if (Array.isArray(s.sources) && s.sources.length > 0) {
    bullets.push(`Sources: ${s.sources.map((src) => src.name).join(', ')}.`);
  }

  const facts = [
    {
      kind: 'observed',
      label: scope,
      sublabel: 'Historical observed window summary',
      value:
        typeof repVal === 'number' && !s.mixed_units ? `${formatInr(repVal)}/qtl` : 'Mixed units',
      meta: `Latest report: ${formatIsoDate(s.last_observed_date)}${age !== null ? ` (${age} ${age === 1 ? 'day' : 'days'} old)` : ''}`,
    },
  ];

  return buildResponseEnvelope({
    intent: 'freshness_summary',
    answer: `For ${scope}, the latest historical observation in FASALYTICS is dated ${formatIsoDate(s.last_observed_date)} (${formattedCount} records across ${formattedMarkets} ${s.market_count === 1 ? 'mandi' : 'mandis'}).${staleNote}`,
    bullets,
    facts,
    extra_disclosures:
      age !== null && age > 60
        ? [`Latest observation is ${age} days old (>60d stale threshold).`]
        : [],
    data_sources: [
      {
        endpoint: '/api/v1/mandi-prices/summary',
        label: 'Mandi summary and freshness',
        latest_date: s.last_observed_date ?? null,
        ...(s.sources?.[0]?.code ? { source_code: s.sources[0].code } : {}),
      },
    ],
    suggested_links: [
      { label: 'Open Dashboard', to: '/dashboard' },
      { label: 'Price Forecasting', to: '/forecast' },
    ],
  });
}

/**
 * Formats a grounded forecast explanation from `requestMandiModalForecast`.
 *
 * @param {string} commodityName
 * @param {string} marketName
 * @param {string} marketId
 * @param {string} commodityId
 * @param {any} mlResult
 * @param {Date} [now]
 */
export function buildForecastResponse(
  commodityName,
  marketName,
  marketId,
  commodityId,
  mlResult,
  now = new Date(),
) {
  if (!mlResult || mlResult.status !== 'available' || !mlResult.forecast) {
    return buildResponseEnvelope({
      intent: 'forecast_explain',
      answer: `No validated AI forecast is currently available for ${commodityName} at ${marketName}.`,
      bullets: [
        mlResult?.reason ||
          'A mandi must pass 365 clean days, 60% coverage, and at most a 31-day gap with backtesting.',
        'Use Price Forecasting to pick an eligible Potato, Onion, or Wheat mandi.',
      ],
      data_sources: [
        {
          endpoint: '/api/v1/forecasts/mandi',
          label: 'Historical-cutoff forecast eligibility check',
          latest_date: mlResult?.actuals?.last_observed_date ?? null,
        },
      ],
      suggested_links: [
        {
          label: 'Open Price Forecasting',
          to: `/forecast?commodity_id=${commodityId}&market_id=${marketId}`,
        },
      ],
    });
  }

  const f = mlResult.forecast;
  const age = daysOld(f.cutoff_date, now);
  const points = Array.isArray(f.points) ? f.points : [];
  const bullets = points.map(
    (pt) =>
      `+${pt.horizon_days}d (${formatIsoDate(pt.target_date)}): ${formatInr(pt.point_price)}/qtl · 80% band ${formatInr(pt.lower_price)} – ${formatInr(pt.upper_price)}`,
  );
  const facts = points.map((pt) => ({
    kind: 'ai_forecast',
    label: `${marketName} · +${pt.horizon_days}d`,
    sublabel: `AI estimate — not guaranteed · Cutoff ${formatIsoDate(f.cutoff_date)}`,
    value: `${formatInr(pt.point_price)}/qtl`,
    meta: `80% band: ${formatInr(pt.lower_price)} – ${formatInr(pt.upper_price)} · Target ${formatIsoDate(pt.target_date)}`,
  }));

  return buildResponseEnvelope({
    intent: 'forecast_explain',
    answer: `Validated historical-cutoff AI estimates are available for ${commodityName} at ${marketName} from cutoff date ${formatIsoDate(f.cutoff_date)} using model "${f.selected_model}". These are experimental ranges — not guaranteed future prices.`,
    bullets,
    facts,
    extra_disclosures: [
      ...(age !== null && age > 60
        ? [
            `Forecast cutoff (${formatIsoDate(f.cutoff_date)}) is ${age} days old; confirm current local mandi rates.`,
          ]
        : []),
      'Model ranges reflect historical backtesting error and may miss sudden supply or weather shocks.',
    ],
    data_sources: [
      {
        endpoint: '/api/v1/forecasts/mandi',
        label: 'Validated historical-cutoff AI forecast',
        cutoff_date: f.cutoff_date,
        latest_date: mlResult.actuals?.last_observed_date ?? f.cutoff_date,
      },
    ],
    suggested_links: [
      {
        label: 'Open Full Forecast',
        to: `/forecast?commodity_id=${commodityId}&market_id=${marketId}`,
      },
      { label: 'Simulate What-If Scenarios', to: '/simulate' },
    ],
  });
}

/**
 * Formats a grounded eligible-markets answer.
 *
 * @param {string} commodityName
 * @param {Array<{ marketName: string, stateName: string, cutoffDate: string, observedDays: number, selectedModel: string }>} eligible
 * @param {number} checkedCount
 */
export function buildEligibleMarketsResponse(commodityName, eligible, checkedCount) {
  if (!isForecastCommodityName(commodityName)) {
    return buildResponseEnvelope({
      intent: 'eligible_markets',
      answer: `${commodityName} does not have validated AI forecasting enabled yet. AI forecasting currently covers eligible Potato, Onion, and Wheat mandis only.`,
      bullets: [
        `You can still browse historical observed ${commodityName} prices on Dashboard, Explore Markets, and Compare Mandis.`,
      ],
      suggested_links: [
        { label: 'Explore Markets', to: '/markets' },
        { label: 'Price Forecasting', to: '/forecast' },
      ],
    });
  }

  if (eligible.length === 0) {
    return buildResponseEnvelope({
      intent: 'eligible_markets',
      answer: `No forecast-ready ${commodityName} mandis were verified in the checked candidate set (${checkedCount} checked).`,
      bullets: ['Eligibility requires 365 clean days, 60% coverage, and at most a 31-day gap.'],
      data_sources: [
        {
          endpoint: '/api/v1/forecasts/eligible-markets',
          label: 'Verified forecast eligibility list',
        },
      ],
      suggested_links: [{ label: 'Open Price Forecasting', to: '/forecast' }],
    });
  }

  const bullets = eligible.map(
    (m) =>
      `${m.marketName} (${m.stateName}): ${m.observedDays} days · cutoff ${formatIsoDate(m.cutoffDate)} · model ${m.selectedModel}`,
  );
  const facts = eligible.map((m) => ({
    kind: 'ai_forecast',
    label: m.marketName,
    sublabel: `${m.stateName} · Forecast-ready (backtested)`,
    value: `${m.observedDays} days`,
    meta: `Cutoff ${formatIsoDate(m.cutoffDate)} · ${m.selectedModel}`,
  }));

  return buildResponseEnvelope({
    intent: 'eligible_markets',
    answer: `Found ${eligible.length} verified forecast-ready ${commodityName} ${eligible.length === 1 ? 'mandi' : 'mandis'} (from ${checkedCount} checked candidates meeting 365 clean days, 60% coverage, and ≤31-day gap).`,
    bullets,
    facts,
    data_sources: [
      {
        endpoint: '/api/v1/forecasts/eligible-markets',
        label: 'Verified forecast eligibility check',
      },
    ],
    suggested_links: [
      { label: 'Open Price Forecasting', to: '/forecast' },
      { label: 'Plan Harvest Allocation', to: '/allocate' },
    ],
  });
}
