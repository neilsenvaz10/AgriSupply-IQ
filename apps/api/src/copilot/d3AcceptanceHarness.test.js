import { describe, expect, it } from 'vitest';
import {
  D3_LIVE_CASES,
  D3_MAX_LIVE_CASES,
  buildD3RequestPayload,
  evaluateD3Response,
  summarizeD3Run,
} from './d3AcceptanceHarness.js';

const POTATO_ID = '45aa0bb6-8f5a-472f-bddd-a44c3a2d74b6';
const ONION_ID = 'e6650c5c-bccf-405a-ac48-f394f2d26746';
const M1 = '279b4ec1-a97e-4660-8c0b-5296dac30ed6';
const M2 = '59fd9495-1bb6-41e6-8a46-794690fb1012';

const SEL_TWO = {
  commodityId: POTATO_ID,
  marketIds: [M1, M2],
  marketNames: ['Ahmedabad(Chimanbhai Patal Market Vasana)', 'Aarah'],
};

const COMPARE_FACTS = [
  {
    kind: 'observed',
    label: 'Ahmedabad(Chimanbhai Patal Market Vasana)',
    value: '₹1,200/qtl',
    meta: '2026-12-24',
  },
  {
    kind: 'observed',
    label: 'Aarah',
    value: '₹1,100/qtl',
    meta: '2026-12-24',
  },
];

describe('D3 live acceptance harness (zero Groq calls)', () => {
  it('defines at most 8 compact cases covering Potato/Onion pairs and EN/HI/MR', () => {
    expect(D3_LIVE_CASES.length).toBeLessThanOrEqual(D3_MAX_LIVE_CASES);
    expect(D3_LIVE_CASES).toHaveLength(8);
    expect(D3_LIVE_CASES.some((c) => c.commodity === 'potato' && c.marketCount === 2)).toBe(true);
    expect(D3_LIVE_CASES.some((c) => c.commodity === 'onion' && c.marketCount === 2)).toBe(true);
    expect(new Set(D3_LIVE_CASES.map((c) => c.language))).toEqual(new Set(['en', 'hi', 'mr']));
    expect(D3_LIVE_CASES.some((c) => c.kind === 'forecast')).toBe(true);
    expect(D3_LIVE_CASES.some((c) => c.kind === 'latest')).toBe(true);
  });

  it('builds exact request payloads without extra markets or invented IDs', () => {
    const compareCase = /** @type {import('./d3AcceptanceHarness.js').D3Case} */ (D3_LIVE_CASES[0]);
    expect(buildD3RequestPayload(compareCase, SEL_TWO)).toEqual({
      question: compareCase.question,
      commodity_id: POTATO_ID,
      market_ids: [M1, M2],
      language: 'en',
    });
    const singleCase = /** @type {import('./d3AcceptanceHarness.js').D3Case} */ (D3_LIVE_CASES[6]);
    expect(buildD3RequestPayload(singleCase, SEL_TWO).market_ids).toEqual([M1]);
    expect(() =>
      buildD3RequestPayload(compareCase, { commodityId: ONION_ID, marketIds: [M1] }),
    ).toThrow(/requires 2 market IDs/);
  });

  it('classifies fluent, grounded Groq prose as A_fluent_accepted', () => {
    const res = evaluateD3Response({
      testCase: /** @type {import('./d3AcceptanceHarness.js').D3Case} */ (D3_LIVE_CASES[0]),
      selected: SEL_TWO,
      httpStatus: 200,
      latencyMs: 910,
      data: {
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
        mode: 'groq_tool_grounded',
        external_llm_used: true,
        fallback_used: false,
        answer: 'On 2026-12-24, Ahmedabad was ₹1,200 per quintal and Aarah was ₹1,100 per quintal.',
        facts: COMPARE_FACTS,
        data_sources: [{ endpoint: '/api/v1/mandi-prices/compare', latest_date: '2026-12-24' }],
      },
    });
    expect(res.outcome).toBe('A_fluent_accepted');
    expect(res.exactDateMismatches).toEqual([]);
    expect(res.exactNumberMismatches).toEqual([]);
    expect(res.missingSelectedNames).toEqual([]);
    expect(res.wrongUnit).toBe(false);
    expect(res.askedForContext).toBe(false);
  });

  it('catches the M17.10 year typo (2026 -> 2024), wrong unit, and repeated mandi question as B_groq_rejected', () => {
    const testCase = /** @type {import('./d3AcceptanceHarness.js').D3Case} */ (D3_LIVE_CASES[0]);
    const yearTypo = evaluateD3Response({
      testCase,
      selected: SEL_TWO,
      httpStatus: 200,
      latencyMs: 800,
      data: {
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
        external_llm_used: true,
        fallback_used: false,
        answer: 'On 2024-12-24, Ahmedabad was ₹1,200 per quintal and Aarah was ₹1,100 per quintal.',
        facts: COMPARE_FACTS,
        data_sources: [{ endpoint: '/api/v1/mandi-prices/compare', latest_date: '2026-12-24' }],
      },
    });
    expect(yearTypo.outcome).toBe('B_groq_rejected');
    expect(yearTypo.exactDateMismatches).toEqual(
      expect.arrayContaining(['2024-12-24', 'year:2024']),
    );

    const askedAgain = evaluateD3Response({
      testCase,
      selected: SEL_TWO,
      httpStatus: 200,
      latencyMs: 600,
      data: {
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
        external_llm_used: true,
        fallback_used: false,
        answer: 'Which two mandis would you like to compare?',
        facts: COMPARE_FACTS,
        data_sources: [],
      },
    });
    expect(askedAgain.outcome).toBe('B_groq_rejected');
    expect(askedAgain.askedForContext).toBe(true);

    const serverRejected = evaluateD3Response({
      testCase,
      selected: SEL_TWO,
      httpStatus: 200,
      latencyMs: 700,
      data: {
        provider: 'deterministic',
        model: null,
        external_llm_used: false,
        fallback_used: true,
        fallback_reason: 'ungrounded_answer',
        answer: 'Verified cards below.',
        facts: COMPARE_FACTS,
      },
    });
    expect(serverRejected.outcome).toBe('B_groq_rejected');
    expect(serverRejected.verifiedCardsShown).toBe(true);
  });

  it('keeps card fallback separate from fluent success (C_cards_fallback) and flags missing data (D_tool_data_issue)', () => {
    const testCase = /** @type {import('./d3AcceptanceHarness.js').D3Case} */ (D3_LIVE_CASES[0]);
    const rateFallback = evaluateD3Response({
      testCase,
      selected: SEL_TWO,
      httpStatus: 200,
      latencyMs: 42,
      data: {
        provider: 'deterministic',
        model: null,
        external_llm_used: false,
        fallback_used: true,
        fallback_reason: 'rate_limited',
        answer: 'Verified results for your selected mandis.',
        facts: COMPARE_FACTS,
      },
    });
    expect(rateFallback.outcome).toBe('C_cards_fallback');
    expect(rateFallback.verifiedCardsShown).toBe(true);

    const missingData = evaluateD3Response({
      testCase,
      selected: SEL_TWO,
      httpStatus: 200,
      latencyMs: 500,
      data: {
        provider: 'groq',
        model: 'openai/gpt-oss-120b',
        external_llm_used: true,
        fallback_used: false,
        answer: 'Ahmedabad and Aarah prices are unavailable.',
        facts: [],
        data_sources: [],
      },
    });
    expect(missingData.outcome).toBe('D_tool_data_issue');

    const summary = summarizeD3Run([rateFallback, missingData]);
    expect(summary).toEqual({
      total: 2,
      A_fluent_accepted: 0,
      B_groq_rejected: 0,
      C_cards_fallback: 1,
      D_tool_data_issue: 1,
      verifiedCardsShownCount: 1,
      fluentSuccessRatePct: 0,
    });
  });
});
