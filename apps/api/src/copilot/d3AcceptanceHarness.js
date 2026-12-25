import { asksForSuppliedContext } from './contextPrefetch.js';
import {
  findUngroundedNumbers,
  findUnsafeAgronomicAdvice,
  hasWrongPriceUnit,
} from './grounding.js';

/**
 * Compact D3 live acceptance harness (Milestone 17.11).
 *
 * Pure planning and scoring functions — makes ZERO network calls itself, so Groq quota is never
 * spent unless an operator explicitly runs a separate live script when quota is available.
 *
 * Outcomes are strictly separated into four mutually exclusive buckets:
 *   A_fluent_accepted  Groq prose passed date/year, number, unit, selected-name, context & safety checks.
 *   B_groq_rejected    Groq prose was rejected by grounding, safety, truncation, or asked-for-context guard.
 *   C_cards_fallback   Safe verified cards shown via fallback (rate_limited, timeout, provider_error, etc.)
 *                      — NEVER counted as a fluent answer.
 *   D_tool_data_issue  HTTP error, missing expected verified facts, or wrong commodity/market data.
 */

export const D3_MAX_LIVE_CASES = 8;

/** @typedef {'A_fluent_accepted' | 'B_groq_rejected' | 'C_cards_fallback' | 'D_tool_data_issue'} D3Outcome */

/**
 * @typedef {object} D3Case
 * @property {string} id
 * @property {'potato' | 'onion'} commodity
 * @property {'compare' | 'latest' | 'forecast'} kind
 * @property {'en' | 'hi' | 'mr'} language
 * @property {number} marketCount Number of pre-selected mandis (1 or 2).
 * @property {string} question
 * @property {boolean} expectCards
 */

/**
 * Exactly 8 compact live cases covering two Potato mandis, two Onion mandis, EN/HI/MR,
 * single-mandi latest price, and single-mandi forecast. One Groq request per case, no retries.
 *
 * @type {readonly D3Case[]}
 */
export const D3_LIVE_CASES = Object.freeze([
  {
    id: 'potato_compare_en',
    commodity: 'potato',
    kind: 'compare',
    language: 'en',
    marketCount: 2,
    question: 'Compare the latest Potato prices between these two mandis.',
    expectCards: true,
  },
  {
    id: 'potato_compare_hi',
    commodity: 'potato',
    kind: 'compare',
    language: 'hi',
    marketCount: 2,
    question: 'इन दोनों मंडियों में आलू के ताज़ा भाव की तुलना करें।',
    expectCards: true,
  },
  {
    id: 'potato_compare_mr',
    commodity: 'potato',
    kind: 'compare',
    language: 'mr',
    marketCount: 2,
    question: 'या दोन्ही मंड्यांमधील बटाट्याचे ताजे भाव तुलना करा.',
    expectCards: true,
  },
  {
    id: 'onion_compare_en',
    commodity: 'onion',
    kind: 'compare',
    language: 'en',
    marketCount: 2,
    question: 'Compare the latest Onion prices between these two selected mandis.',
    expectCards: true,
  },
  {
    id: 'onion_compare_hi',
    commodity: 'onion',
    kind: 'compare',
    language: 'hi',
    marketCount: 2,
    question: 'चुनी हुई दोनों मंडियों में प्याज़ का ताज़ा भाव कहाँ ज़्यादा है?',
    expectCards: true,
  },
  {
    id: 'onion_compare_mr',
    commodity: 'onion',
    kind: 'compare',
    language: 'mr',
    marketCount: 2,
    question: 'निवडलेल्या दोन्ही मंड्यांत कांद्याचा ताजा भाव कुठे जास्त आहे?',
    expectCards: true,
  },
  {
    id: 'potato_single_latest_hi',
    commodity: 'potato',
    kind: 'latest',
    language: 'hi',
    marketCount: 1,
    question: 'इस मंडी में आलू का ताज़ा भाव और रिपोर्ट तारीख क्या है?',
    expectCards: true,
  },
  {
    id: 'onion_single_forecast_en',
    commodity: 'onion',
    kind: 'forecast',
    language: 'en',
    marketCount: 1,
    question: 'What is the AI forecast for Onion at this mandi for the next 7 days?',
    expectCards: true,
  },
]);

const REJECTION_REASONS = new Set([
  'ungrounded_answer',
  'asked_for_supplied_context',
  'truncated_response',
  'invalid_response',
  'tool_call_invalid',
  'max_tool_rounds',
]);

const ISO_DATE_RE = /\b(20\d{2})-(\d{2})-(\d{2})\b/g;
const YEAR_RE = /\b(20\d{2})\b/g;

/**
 * Extracts ISO dates (`YYYY-MM-DD`) and standalone 4-digit years (`20xx`) from text.
 * @param {string} text
 */
function extractDatesAndYears(text) {
  const isoDates = new Set();
  const years = new Set();
  for (const m of String(text ?? '').matchAll(ISO_DATE_RE)) {
    isoDates.add(m[0]);
    years.add(m[1]);
  }
  for (const m of String(text ?? '').matchAll(YEAR_RE)) {
    years.add(m[1]);
  }
  return { isoDates, years };
}

/**
 * Builds the concrete API request payload for a D3 case using caller-supplied real canonical IDs.
 *
 * @param {D3Case} testCase
 * @param {{ commodityId: string, marketIds: string[] }} selection
 */
export function buildD3RequestPayload(testCase, selection) {
  const marketIds = selection.marketIds.slice(0, testCase.marketCount);
  if (marketIds.length < testCase.marketCount) {
    throw new Error(`Case "${testCase.id}" requires ${testCase.marketCount} market IDs.`);
  }
  return {
    question: testCase.question,
    commodity_id: selection.commodityId,
    market_ids: marketIds,
    language: testCase.language,
  };
}

/**
 * Evaluates a single D3 response strictly and returns an auditable record without counting safe
 * card fallbacks as successful fluent answers.
 *
 * @param {{
 *   testCase: D3Case,
 *   selected: { commodityId: string, marketIds: string[], marketNames: string[] },
 *   httpStatus: number,
 *   latencyMs: number,
 *   data: Record<string, any> | null,
 * }} args
 */
export function evaluateD3Response({ testCase, selected, httpStatus, latencyMs, data }) {
  const base = {
    caseId: testCase.id,
    language: testCase.language,
    commodity: testCase.commodity,
    selectedMarketIds: selected.marketIds.slice(0, testCase.marketCount),
    selectedMarketNames: selected.marketNames.slice(0, testCase.marketCount),
    httpStatus,
    latencyMs,
    provider: data?.['provider'] ?? null,
    model: data?.['model'] ?? null,
    mode: data?.['mode'] ?? null,
    fallbackUsed: Boolean(data?.['fallback_used']),
    fallbackReason: data?.['fallback_reason'] ?? null,
    verifiedCardsShown: Array.isArray(data?.['facts']) && data['facts'].length > 0,
    exactDateMismatches: /** @type {string[]} */ ([]),
    exactNumberMismatches: /** @type {number[]} */ ([]),
    missingSelectedNames: /** @type {string[]} */ ([]),
    wrongUnit: false,
    askedForContext: false,
    unsafeAgronomy: /** @type {string[]} */ ([]),
  };

  if (httpStatus !== 200 || !data || typeof data['answer'] !== 'string') {
    return { ...base, outcome: /** @type {D3Outcome} */ ('D_tool_data_issue') };
  }

  const facts = Array.isArray(data['facts']) ? data['facts'] : [];
  const sources = Array.isArray(data['data_sources']) ? data['data_sources'] : [];
  const answer = String(data['answer']);

  if (testCase.expectCards && facts.length === 0) {
    // Missing expected verified data (e.g., wrong/empty tool selection).
    if (base.provider === 'groq' && !base.fallbackUsed) {
      return { ...base, outcome: /** @type {D3Outcome} */ ('D_tool_data_issue') };
    }
  }

  const evidenceTexts = [
    testCase.question,
    JSON.stringify(facts),
    JSON.stringify(sources),
    ...base.selectedMarketNames,
  ];
  const evidenceJoined = evidenceTexts.join(' ');
  const evidenceDates = extractDatesAndYears(evidenceJoined);
  const answerDates = extractDatesAndYears(answer);

  const exactDateMismatches = [];
  for (const iso of answerDates.isoDates) {
    if (!evidenceDates.isoDates.has(iso)) exactDateMismatches.push(iso);
  }
  for (const yr of answerDates.years) {
    if (!evidenceDates.years.has(yr)) exactDateMismatches.push(`year:${yr}`);
  }

  const exactNumberMismatches = findUngroundedNumbers(answer, evidenceTexts);
  const wrongUnit = hasWrongPriceUnit(answer);
  const unsafeAgronomy = findUnsafeAgronomicAdvice(answer);
  const askedForContext = asksForSuppliedContext(answer, {
    commodity_id: selected.commodityId,
    market_ids: base.selectedMarketIds,
  });

  // Require canonical market names to be referenced when fluent prose claims to answer a selection.
  const lowerAnswer = answer.toLowerCase();
  const missingSelectedNames = base.selectedMarketNames.filter((name) => {
    const core = name.split('(')[0]?.trim().toLowerCase() ?? name.toLowerCase();
    return core.length >= 2 && !lowerAnswer.includes(core);
  });

  const checks = {
    ...base,
    exactDateMismatches,
    exactNumberMismatches,
    missingSelectedNames,
    wrongUnit,
    askedForContext,
    unsafeAgronomy,
  };

  if (base.fallbackUsed) {
    if (REJECTION_REASONS.has(String(base.fallbackReason ?? ''))) {
      return { ...checks, outcome: /** @type {D3Outcome} */ ('B_groq_rejected') };
    }
    return {
      ...checks,
      outcome: /** @type {D3Outcome} */ (
        base.verifiedCardsShown || !testCase.expectCards ? 'C_cards_fallback' : 'D_tool_data_issue'
      ),
    };
  }

  if (base.provider !== 'groq' || data['external_llm_used'] !== true) {
    return {
      ...checks,
      outcome: /** @type {D3Outcome} */ (
        base.verifiedCardsShown ? 'C_cards_fallback' : 'D_tool_data_issue'
      ),
    };
  }

  if (
    exactDateMismatches.length > 0 ||
    exactNumberMismatches.length > 0 ||
    wrongUnit ||
    askedForContext ||
    unsafeAgronomy.length > 0 ||
    missingSelectedNames.length > 0
  ) {
    return { ...checks, outcome: /** @type {D3Outcome} */ ('B_groq_rejected') };
  }

  if (testCase.expectCards && !base.verifiedCardsShown) {
    return { ...checks, outcome: /** @type {D3Outcome} */ ('D_tool_data_issue') };
  }

  return { ...checks, outcome: /** @type {D3Outcome} */ ('A_fluent_accepted') };
}

/**
 * Summarizes a D3 suite run into the four separate buckets without conflating fallbacks with wins.
 * @param {Array<{ outcome: D3Outcome, verifiedCardsShown: boolean }>} records
 */
export function summarizeD3Run(records) {
  const counts = {
    total: records.length,
    A_fluent_accepted: 0,
    B_groq_rejected: 0,
    C_cards_fallback: 0,
    D_tool_data_issue: 0,
    verifiedCardsShownCount: 0,
  };
  for (const r of records) {
    counts[r.outcome] += 1;
    if (r.verifiedCardsShown) counts.verifiedCardsShownCount += 1;
  }
  return {
    ...counts,
    fluentSuccessRatePct:
      counts.total > 0 ? Math.round((counts.A_fluent_accepted / counts.total) * 100) : 0,
  };
}
