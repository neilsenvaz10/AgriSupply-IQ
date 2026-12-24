import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { testConfig } from '../test/helpers.js';
import { document, validate } from '../test/openapi.js';

/**
 * Unit and contract tests for `GET /api/v1/forecasts/mandi` with fake PostgreSQL pools and
 * injected `fetchImpl` stubs (never contacts a real DB or external URL).
 */

const COMMODITY_ID = '00000000-0000-4000-8000-000000000001';
const MARKET_ID = '00000000-0000-4000-8000-000000000101';
const ONION_ID = '00000000-0000-4000-8000-000000000002';

function makeFakePool({
  commodity = { id: COMMODITY_ID, name: 'Potato' },
  market = {
    id: MARKET_ID,
    name: 'Kalipur',
    verification_status: 'unverified',
    district_status: 'resolved',
    state_name: 'WEST BENGAL',
  },
  observations = [
    {
      observed_date: '2025-06-11',
      modal_price: '1260.0000',
      min_price: '1220.0000',
      max_price: '1300.0000',
      price_currency: 'INR',
      price_unit: 'quintal',
      unit_basis: 'assumed_from_documentation',
      variety_label: 'Jyoti',
      grade: 'FAQ',
      quality_status: 'accepted',
      quality_flags: [],
    },
    {
      observed_date: '2025-06-10',
      modal_price: '1250.0000',
      min_price: '1200.0000',
      max_price: '1290.0000',
      price_currency: 'INR',
      price_unit: 'quintal',
      unit_basis: 'assumed_from_documentation',
      variety_label: 'Jyoti',
      grade: 'FAQ',
      quality_status: 'accepted',
      quality_flags: [],
    },
  ],
} = {}) {
  /** @type {{ sql: string, values: unknown[] }[]} */
  const queries = [];
  const client = {
    query: vi.fn(async (sql, values = []) => {
      queries.push({ sql, values });
      if (sql === 'BEGIN READ ONLY' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('FROM commodities')) return { rows: commodity ? [commodity] : [] };
      if (sql.includes('FROM markets m')) return { rows: market ? [market] : [] };
      if (sql.includes('FROM mandi_observations o')) return { rows: observations };
      return { rows: [] };
    }),
    release: vi.fn(),
  };
  return {
    queries,
    pool: /** @type {any} */ ({
      connect: vi.fn(async () => client),
      end: vi.fn(),
      on: vi.fn(),
    }),
  };
}

function makeAvailableMlResponse(commodityName = 'Potato') {
  return {
    status: 'available',
    reason: null,
    commodity: { id: COMMODITY_ID, name: commodityName },
    market: {
      id: MARKET_ID,
      name: 'Kalipur',
      state_name: 'WEST BENGAL',
      verification_status: 'unverified',
      district_status: 'resolved',
    },
    unit: {
      price_currency: 'INR',
      price_unit: 'quintal',
      unit_basis: 'assumed_from_documentation',
      unit_note:
        "Prices are assumed to be INR per quintal (unit_basis 'assumed_from_documentation').",
    },
    eligibility: {
      eligible: true,
      supported_commodity: true,
      unit_consistent: true,
      observed_days: 735,
      min_observed_days_required: 365,
      span_days: 737,
      coverage_ratio: 0.9973,
      min_coverage_ratio_required: 0.6,
      max_gap_days: 2,
      max_gap_days_allowed: 31,
      total_input_rows: 754,
      valid_rows: 754,
      excluded_non_positive_rows: 0,
      screened_unit_anomaly_rows: 0,
      reasons: [],
    },
    actuals: {
      aggregation: 'daily_median_modal_price',
      first_observed_date: '2023-06-06',
      last_observed_date: '2025-06-11',
      observed_days_count: 735,
      series: [{ observed_date: '2025-06-11', modal_price: 1260.0, raw_row_count: 1 }],
    },
    forecast: {
      cutoff_date: '2025-06-11',
      is_live_forecast: false,
      dataset_last_observed_date: '2025-06-11',
      selected_model: 'persistence',
      selection_reason: 'Selected persistence based on chronological backtest MAE.',
      model_version: 'm12.1-baseline-1.0.0',
      generated_at: '2026-12-21T06:00:00Z',
      interval_level: 0.8,
      interval_method: 'causal_empirical_conformal_residuals',
      points: [1, 3, 7].map((h) => ({
        horizon_days: h,
        target_date: `2025-06-${11 + h}`,
        point_price: 1260.0,
        lower_price: 1220.0,
        upper_price: 1300.0,
        interval_half_width: 40.0,
        selected_model: 'persistence',
        backtest: {
          model_id: 'persistence',
          evaluated_count: 547,
          target_availability_pct: 98.5,
          mae: 19.24,
          rmse: 40.07,
          wape_pct: 1.03,
          pi80_evaluated_count: 517,
          pi80_coverage_pct: 86.0,
          pi80_mean_width: 69.37,
        },
      })),
      backtest_summary: {
        warmup_days: 180,
        calibration_window: 180,
        horizons: [
          {
            horizon_days: 1,
            selected_model: 'persistence',
            persistence: {
              model_id: 'persistence',
              evaluated_count: 553,
              target_availability_pct: 99.6,
              mae: 19.24,
              rmse: 40.07,
              wape_pct: 1.03,
              pi80_evaluated_count: 523,
              pi80_coverage_pct: 86.0,
              pi80_mean_width: 69.37,
            },
            rolling_7d_median: {
              model_id: 'rolling_7d_median',
              evaluated_count: 553,
              target_availability_pct: 99.6,
              mae: 60.5,
              rmse: 94.2,
              wape_pct: 3.21,
              pi80_evaluated_count: 523,
              pi80_coverage_pct: 84.1,
              pi80_mean_width: 140.2,
            },
          },
        ],
      },
    },
    disclosures: [
      'Projections are anchored to the historical cutoff date, not live market feeds.',
      'Forecast cutoff date: 2025-06-11.',
    ],
    meta: {
      data_status: 'historical_snapshot',
      is_live: false,
      notice:
        'Historical snapshot cutoff at 2025-06-11: actuals and model projections are kept strictly separate and are not live prices.',
    },
  };
}

function makeUnavailableMlResponse() {
  return {
    status: 'unavailable',
    reason:
      'commodity_not_supported: Milestone 12.1 currently enables eligible Potato mandis only.',
    commodity: { id: ONION_ID, name: 'Onion' },
    market: {
      id: MARKET_ID,
      name: 'Pune(Manjri)',
      state_name: 'MAHARASHTRA',
      verification_status: 'unverified',
      district_status: 'resolved',
    },
    unit: {
      price_currency: 'INR',
      price_unit: 'quintal',
      unit_basis: 'assumed_from_documentation',
      unit_note: 'Assumed INR/quintal.',
    },
    eligibility: {
      eligible: false,
      supported_commodity: false,
      unit_consistent: true,
      observed_days: 574,
      min_observed_days_required: 365,
      span_days: 737,
      coverage_ratio: 0.7788,
      min_coverage_ratio_required: 0.6,
      max_gap_days: 62,
      max_gap_days_allowed: 31,
      total_input_rows: 574,
      valid_rows: 574,
      excluded_non_positive_rows: 0,
      screened_unit_anomaly_rows: 0,
      reasons: [
        'commodity_not_supported: Milestone 12.1 currently enables eligible Potato mandis only.',
        'excessive_gap: maximum gap is 62 days (> 31 days allowed).',
      ],
    },
    actuals: {
      aggregation: 'daily_median_modal_price',
      first_observed_date: '2023-06-06',
      last_observed_date: '2025-06-11',
      observed_days_count: 574,
      series: [],
    },
    forecast: null,
    disclosures: ['Projections are anchored to the historical cutoff date, not live market feeds.'],
    meta: {
      data_status: 'historical_snapshot',
      is_live: false,
      notice: 'Historical snapshot cutoff at 2025-06-11: not live prices.',
    },
  };
}

function responseSchema(status) {
  return document.paths['/api/v1/forecasts/mandi'].get.responses[status].content['application/json']
    .schema;
}

describe('GET /api/v1/forecasts/mandi', () => {
  it('forwards validated Potato observations in chronological order and preserves cutoff disclosures', async () => {
    const fake = makeFakePool();
    /** @type {{ url: string, headers: Record<string, string>, body: any }[]} */
    const forwarded = [];
    const fetchImpl = vi.fn(async (url, init) => {
      forwarded.push({
        url: String(url),
        headers: /** @type {Record<string, string>} */ (init?.headers ?? {}),
        body: JSON.parse(String(init?.body ?? '{}')),
      });
      return new Response(JSON.stringify(makeAvailableMlResponse()), { status: 200 });
    });

    const app = createApp(
      testConfig({
        mlServiceUrl: 'http://intelligence:8000',
        mlServiceTimeoutMs: 4000,
      }),
      { pool: fake.pool, fetchImpl: /** @type {any} */ (fetchImpl) },
    );

    const res = await request(app)
      .get(
        `/api/v1/forecasts/mandi?commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}&horizons=7,1,3&as_of_date=2025-06-11&window_days=60`,
      )
      .set('X-Request-Id', 'req-forecast-001');

    expect(res.status).toBe(200);
    expect(validate(responseSchema('200'), res.body)).toEqual([]);
    expect(res.body.meta.is_live).toBe(false);
    expect(res.body.meta.data_status).toBe('historical_snapshot');
    expect(res.body.meta.notice).toContain('2025-06-11');
    expect(res.body.data.status).toBe('available');
    expect(res.body.data.forecast.is_live_forecast).toBe(false);
    expect(res.body.data.forecast.cutoff_date).toBe('2025-06-11');
    // Actuals and predictions remain separate objects.
    expect(res.body.data.actuals.series).toHaveLength(1);
    expect(res.body.data.forecast.points).toHaveLength(3);

    expect(forwarded).toHaveLength(1);
    expect(forwarded[0].url).toBe('http://intelligence:8000/v1/forecast/mandi-modal');
    expect(forwarded[0].headers['X-Request-Id']).toBe('req-forecast-001');
    expect(forwarded[0].body.horizons).toEqual([1, 3, 7]);
    expect(forwarded[0].body.as_of_date).toBe('2025-06-11');
    expect(forwarded[0].body.window_days).toBe(60);
    // DB query ordered DESC for bounded LIMIT, reversed to ASC before sending to Python.
    expect(forwarded[0].body.observations.map((o) => o.observed_date)).toEqual([
      '2025-06-10',
      '2025-06-11',
    ]);
    // Read-only transaction guard applied.
    expect(fake.queries[0].sql).toBe('BEGIN READ ONLY');
    expect(fake.queries[fake.queries.length - 1].sql).toBe('ROLLBACK');
  });

  it('preserves Python unavailable responses and reasons for ineligible commodities/markets', async () => {
    const fake = makeFakePool({
      commodity: { id: ONION_ID, name: 'Onion' },
    });
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify(makeUnavailableMlResponse()), { status: 200 }),
    );
    const app = createApp(testConfig({ mlServiceUrl: 'http://intelligence:8000' }), {
      pool: fake.pool,
      fetchImpl: /** @type {any} */ (fetchImpl),
    });

    const res = await request(app).get(
      `/api/v1/forecasts/mandi?commodity_id=${ONION_ID}&market_id=${MARKET_ID}`,
    );

    expect(res.status).toBe(200);
    expect(validate(responseSchema('200'), res.body)).toEqual([]);
    expect(res.body.data.status).toBe('unavailable');
    expect(res.body.data.forecast).toBeNull();
    expect(res.body.data.reason).toContain('commodity_not_supported');
    expect(res.body.meta.is_live).toBe(false);
  });

  it('returns truthful unavailable status without calling Python when zero observations exist', async () => {
    const fake = makeFakePool({ observations: [] });
    const fetchImpl = vi.fn();
    const app = createApp(testConfig({ mlServiceUrl: 'http://intelligence:8000' }), {
      pool: fake.pool,
      fetchImpl: /** @type {any} */ (fetchImpl),
    });

    const res = await request(app).get(
      `/api/v1/forecasts/mandi?commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}`,
    );

    expect(res.status).toBe(200);
    expect(validate(responseSchema('200'), res.body)).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(res.body.data.status).toBe('unavailable');
    expect(res.body.data.forecast).toBeNull();
    expect(res.body.data.reason).toContain('insufficient_history');
  });

  it('returns 404 when commodity_id or market_id does not exist', async () => {
    const missingCommodity = makeFakePool({ commodity: /** @type {any} */ (null) });
    const missingMarket = makeFakePool({ market: /** @type {any} */ (null) });
    const cfg = testConfig({ mlServiceUrl: 'http://intelligence:8000' });

    const r1 = await request(createApp(cfg, { pool: missingCommodity.pool })).get(
      `/api/v1/forecasts/mandi?commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}`,
    );
    expect(r1.status).toBe(404);
    expect(r1.body.error.code).toBe('NOT_FOUND');

    const r2 = await request(createApp(cfg, { pool: missingMarket.pool })).get(
      `/api/v1/forecasts/mandi?commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}`,
    );
    expect(r2.status).toBe(404);
    expect(r2.body.error.code).toBe('NOT_FOUND');
  });

  it.each([
    ['missing commodity_id', `market_id=${MARKET_ID}`],
    ['missing market_id', `commodity_id=${COMMODITY_ID}`],
    ['bad commodity UUID', `commodity_id=potato&market_id=${MARKET_ID}`],
    ['bad market UUID', `commodity_id=${COMMODITY_ID}&market_id=kalipur`],
    ['30-day horizon rejected', `commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}&horizons=30`],
    [
      'mixed invalid horizon',
      `commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}&horizons=1,7,30`,
    ],
    ['bad horizon token', `commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}&horizons=abc`],
    ['bad as_of_date', `commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}&as_of_date=2025-02-30`],
    ['window_days too small', `commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}&window_days=3`],
    [
      'window_days too large',
      `commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}&window_days=400`,
    ],
    ['unknown query param', `commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}&live=true`],
  ])('rejects malformed parameters (%s) with 400 INVALID_PARAMETER', async (_label, query) => {
    const fake = makeFakePool();
    const app = createApp(testConfig({ mlServiceUrl: 'http://intelligence:8000' }), {
      pool: fake.pool,
    });

    const res = await request(app).get(`/api/v1/forecasts/mandi?${query}`);

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_PARAMETER');
    expect(validate({ $ref: '#/components/schemas/ErrorResponse' }, res.body)).toEqual([]);
  });

  it('rejects non-GET requests with 405 METHOD_NOT_ALLOWED', async () => {
    const app = createApp(testConfig());
    const res = await request(app).post('/api/v1/forecasts/mandi').send({});
    expect(res.status).toBe(405);
    expect(res.headers['allow']).toBe('GET, HEAD, OPTIONS');
  });

  it('returns 503 DEPENDENCY_UNREACHABLE without leaking URLs when ML_SERVICE_URL is unconfigured', async () => {
    const fake = makeFakePool();
    const app = createApp(testConfig({ mlServiceUrl: null }), { pool: fake.pool });

    const res = await request(app).get(
      `/api/v1/forecasts/mandi?commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}`,
    );

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('DEPENDENCY_UNREACHABLE');
    expect(validate({ $ref: '#/components/schemas/ErrorResponse' }, res.body)).toEqual([]);
  });

  it('maps Python timeouts to 503 DEPENDENCY_TIMEOUT without exposing internal URLs', async () => {
    const fake = makeFakePool();
    const fetchImpl = vi.fn(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
          });
        }),
    );
    const app = createApp(
      testConfig({
        mlServiceUrl: 'http://secret-intelligence-host.internal:8000',
        mlServiceTimeoutMs: 100,
      }),
      { pool: fake.pool, fetchImpl: /** @type {any} */ (fetchImpl) },
    );

    const res = await request(app).get(
      `/api/v1/forecasts/mandi?commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}`,
    );

    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('DEPENDENCY_TIMEOUT');
    expect(res.text).not.toContain('secret-intelligence-host');
    expect(res.text).not.toContain('8000');
  });

  it('maps Python errors, network failures, and contract violations (is_live_forecast=true) safely to 503', async () => {
    const fake = makeFakePool();
    const secretUrl = 'http://internal-ml.private:8000';
    const tampered = makeAvailableMlResponse();
    tampered.forecast.is_live_forecast = /** @type {any} */ (true);

    const badCases = [
      () => Promise.reject(new Error(`connect ECONNREFUSED ${secretUrl}`)),
      () => Promise.resolve(new Response('internal traceback secret', { status: 500 })),
      () => Promise.resolve(new Response('not-json', { status: 200 })),
      () => Promise.resolve(new Response(JSON.stringify(tampered), { status: 200 })),
    ];

    for (const impl of badCases) {
      const app = createApp(testConfig({ mlServiceUrl: secretUrl }), {
        pool: fake.pool,
        fetchImpl: /** @type {any} */ (vi.fn(impl)),
      });
      const res = await request(app).get(
        `/api/v1/forecasts/mandi?commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}`,
      );
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('DEPENDENCY_UNREACHABLE');
      expect(res.text).not.toContain('internal-ml');
      expect(res.text).not.toContain('traceback');
      expect(res.text).not.toContain('ECONNREFUSED');
    }
  });
});

function eligibleResponseSchema(status) {
  return document.paths['/api/v1/forecasts/eligible-markets'].get.responses[status].content[
    'application/json'
  ].schema;
}

describe('GET /api/v1/forecasts/eligible-markets', () => {
  const STATE_WB = '00000000-0000-4000-8000-000000000201';
  const STATE_KA = '00000000-0000-4000-8000-000000000202';
  const DIST_HOOGHLY = '00000000-0000-4000-8000-000000000301';
  const DIST_SHIMOGA = '00000000-0000-4000-8000-000000000302';
  const MKT_KALIPUR = MARKET_ID;
  const MKT_SHIMOGA = '00000000-0000-4000-8000-000000000102';
  const MKT_TARAKESWAR = '00000000-0000-4000-8000-000000000103';

  const CANDIDATE_ROWS = [
    {
      market_id: MKT_SHIMOGA,
      market_name: 'Shimoga',
      verification_status: 'unverified',
      district_status: 'resolved',
      state_id: STATE_KA,
      state_name: 'KARNATAKA',
      district_id: DIST_SHIMOGA,
      district_name: 'SHIMOGA',
      observed_days: 455,
      span_days: 736,
      first_observed_date: '2023-06-06',
      last_observed_date: '2025-06-11',
      max_gap_days: 17,
      coverage_ratio: 0.618,
    },
    {
      market_id: MKT_KALIPUR,
      market_name: 'Kalipur',
      verification_status: 'unverified',
      district_status: 'resolved',
      state_id: STATE_WB,
      state_name: 'WEST BENGAL',
      district_id: DIST_HOOGHLY,
      district_name: 'HOOGHLY',
      observed_days: 735,
      span_days: 737,
      first_observed_date: '2023-06-06',
      last_observed_date: '2025-06-11',
      max_gap_days: 2,
      coverage_ratio: 0.9973,
    },
    {
      market_id: MKT_TARAKESWAR,
      market_name: 'Tarakeswar',
      verification_status: 'unverified',
      district_status: 'resolved',
      state_id: STATE_WB,
      state_name: 'WEST BENGAL',
      district_id: DIST_HOOGHLY,
      district_name: 'HOOGHLY',
      observed_days: 700,
      span_days: 737,
      first_observed_date: '2023-06-06',
      last_observed_date: '2025-06-11',
      max_gap_days: 3,
      coverage_ratio: 0.9498,
    },
  ];

  function makeCandidatesPool({
    commodity = { id: COMMODITY_ID, name: 'Potato' },
    candidates = CANDIDATE_ROWS,
  } = {}) {
    /** @type {{ sql: string, values: unknown[] }[]} */
    const queries = [];
    const client = {
      query: vi.fn(async (sql, values = []) => {
        queries.push({ sql, values });
        if (sql === 'BEGIN READ ONLY' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('FROM commodities')) return { rows: commodity ? [commodity] : [] };
        if (sql.includes('WITH per_day AS')) return { rows: candidates };
        if (sql.includes('FROM mandi_observations o')) {
          return {
            rows: [
              {
                observed_date: '2025-06-11',
                modal_price: '1260.0000',
                min_price: '1220.0000',
                max_price: '1300.0000',
                price_currency: 'INR',
                price_unit: 'quintal',
                unit_basis: 'assumed_from_documentation',
                variety_label: 'Jyoti',
                grade: 'FAQ',
                quality_status: 'accepted',
                quality_flags: [],
              },
            ],
          };
        }
        return { rows: [] };
      }),
      release: vi.fn(),
    };
    return {
      queries,
      pool: /** @type {any} */ ({
        connect: vi.fn(async () => client),
        end: vi.fn(),
        on: vi.fn(),
      }),
    };
  }

  it('verifies candidates through intelligence service, excludes ineligible markets, and validates OpenAPI', async () => {
    const fake = makeCandidatesPool();
    const mlCalls = [];
    const fetchImpl = vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      mlCalls.push(body.market.id);
      if (body.market.id === MKT_SHIMOGA) {
        const unavail = makeUnavailableMlResponse();
        unavail.commodity = { id: COMMODITY_ID, name: 'Potato' };
        unavail.market = body.market;
        return new Response(JSON.stringify(unavail), { status: 200 });
      }
      const avail = makeAvailableMlResponse();
      avail.market = body.market;
      return new Response(JSON.stringify(avail), { status: 200 });
    });

    const app = createApp(testConfig({ mlServiceUrl: 'http://intelligence:8000' }), {
      pool: fake.pool,
      fetchImpl: /** @type {any} */ (fetchImpl),
    });

    const res = await request(app).get('/api/v1/forecasts/eligible-markets');
    expect(res.status).toBe(200);
    expect(validate(eligibleResponseSchema('200'), res.body)).toEqual([]);
    expect(res.body.meta.is_live).toBe(false);
    expect(res.body.data.map((item) => item.market.name)).toEqual(['Kalipur', 'Tarakeswar']);
    expect(mlCalls).toEqual([MKT_SHIMOGA, MKT_KALIPUR, MKT_TARAKESWAR]);
    expect(fake.queries[0].sql).toBe('BEGIN READ ONLY');
    expect(fake.queries.every((q) => !/\b(INSERT|UPDATE|DELETE)\b/i.test(q.sql))).toBe(true);

    // Repeat call hits memoized verification cache without re-invoking Python.
    const cached = await request(app).get('/api/v1/forecasts/eligible-markets');
    expect(cached.status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('supports keyset cursor pagination and state/district/search filtering', async () => {
    const fake = makeCandidatesPool();
    const fetchImpl = vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}'));
      if (body.market.id === MKT_SHIMOGA) {
        const unavail = makeUnavailableMlResponse();
        unavail.commodity = { id: COMMODITY_ID, name: 'Potato' };
        unavail.market = body.market;
        return new Response(JSON.stringify(unavail), { status: 200 });
      }
      const avail = makeAvailableMlResponse();
      avail.market = body.market;
      return new Response(JSON.stringify(avail), { status: 200 });
    });

    const app = createApp(testConfig({ mlServiceUrl: 'http://intelligence:8000' }), {
      pool: fake.pool,
      fetchImpl: /** @type {any} */ (fetchImpl),
    });

    const p1 = await request(app).get(
      `/api/v1/forecasts/eligible-markets?state_id=${STATE_WB}&district_id=${DIST_HOOGHLY}&limit=1`,
    );
    expect(p1.status).toBe(200);
    expect(p1.body.data).toHaveLength(1);
    expect(p1.body.data[0].market.name).toBe('Kalipur');
    expect(p1.body.pagination.has_more).toBe(true);
    expect(p1.body.pagination.next_cursor).toBeTruthy();

    const p2 = await request(app).get(
      `/api/v1/forecasts/eligible-markets?state_id=${STATE_WB}&district_id=${DIST_HOOGHLY}&limit=1&cursor=${p1.body.pagination.next_cursor}`,
    );
    expect(p2.status).toBe(200);
    expect(p2.body.data).toHaveLength(1);
    expect(p2.body.data[0].market.name).toBe('Tarakeswar');
    expect(p2.body.pagination.has_more).toBe(false);

    const search = await request(app).get('/api/v1/forecasts/eligible-markets?q=tarak');
    expect(search.status).toBe(200);
    expect(search.body.data.map((item) => item.market.name)).toEqual(['Tarakeswar']);
  });

  it('returns an empty list for unsupported commodities (with the supported list) and 404 for unknown commodity UUID', async () => {
    const nonPotato = makeCandidatesPool({ commodity: { id: ONION_ID, name: 'Tomato' } });
    const fetchImpl = vi.fn();
    const res1 = await request(
      createApp(testConfig({ mlServiceUrl: 'http://intelligence:8000' }), {
        pool: nonPotato.pool,
        fetchImpl: /** @type {any} */ (fetchImpl),
      }),
    ).get(`/api/v1/forecasts/eligible-markets?commodity_id=${ONION_ID}`);
    expect(res1.status).toBe(200);
    expect(validate(eligibleResponseSchema('200'), res1.body)).toEqual([]);
    expect(res1.body.data).toEqual([]);
    expect(res1.body.meta.supported_commodities).toEqual(['Potato', 'Onion', 'Wheat']);
    expect(fetchImpl).not.toHaveBeenCalled();

    const missing = makeCandidatesPool({ commodity: /** @type {any} */ (null) });
    const res2 = await request(
      createApp(testConfig({ mlServiceUrl: 'http://intelligence:8000' }), {
        pool: missing.pool,
      }),
    ).get(`/api/v1/forecasts/eligible-markets?commodity_id=${ONION_ID}`);
    expect(res2.status).toBe(404);
    expect(res2.body.error.code).toBe('NOT_FOUND');
  });

  it.each([
    ['bad commodity_id', 'commodity_id=potato'],
    ['bad state_id', 'state_id=wb'],
    ['bad district_id', 'district_id=hooghly'],
    ['limit above 24', 'limit=25'],
    ['limit 100 rejected', 'limit=100'],
    ['limit zero', 'limit=0'],
    ['negative limit', 'limit=-1'],
    ['non-numeric limit', 'limit=abc'],
    ['decimal limit', 'limit=1.5'],
    ['empty limit', 'limit='],
    ['short cursor', `cursor=${Buffer.from('["a"]').toString('base64url')}`],
    ['unknown param', 'foo=bar'],
  ])('rejects invalid query (%s) with 400 INVALID_PARAMETER', async (_label, query) => {
    const fake = makeCandidatesPool();
    const fetchImpl = vi.fn();
    const app = createApp(testConfig({ mlServiceUrl: 'http://intelligence:8000' }), {
      pool: fake.pool,
      fetchImpl: /** @type {any} */ (fetchImpl),
    });
    const res = await request(app).get(`/api/v1/forecasts/eligible-markets?${query}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_PARAMETER');
    expect(validate({ $ref: '#/components/schemas/ErrorResponse' }, res.body)).toEqual([]);
    // Must reject before hitting PostgreSQL or the Python forecasting service.
    expect(fake.queries).toHaveLength(0);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('defaults limit to 24 and accepts limit=12 and limit=24 while keeping Potato, Onion and Wheat eligible', async () => {
    for (const [commodityName, commodityId] of [
      ['Potato', COMMODITY_ID],
      ['Onion', ONION_ID],
      ['Wheat', '00000000-0000-4000-8000-000000000053'],
    ]) {
      const fake = makeCandidatesPool({ commodity: { id: commodityId, name: commodityName } });
      const fetchImpl = vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        const avail = makeAvailableMlResponse();
        avail.commodity = { id: commodityId, name: commodityName };
        avail.market = body.market;
        return new Response(JSON.stringify(avail), { status: 200 });
      });
      const app = createApp(testConfig({ mlServiceUrl: 'http://intelligence:8000' }), {
        pool: fake.pool,
        fetchImpl: /** @type {any} */ (fetchImpl),
      });

      const defRes = await request(app).get(
        `/api/v1/forecasts/eligible-markets?commodity_id=${commodityId}`,
      );
      expect(defRes.status).toBe(200);
      expect(defRes.body.pagination.limit).toBe(24);
      expect(defRes.body.data.length).toBeGreaterThan(0);
      expect(validate(eligibleResponseSchema('200'), defRes.body)).toEqual([]);

      const r12 = await request(app).get(
        `/api/v1/forecasts/eligible-markets?commodity_id=${commodityId}&limit=12`,
      );
      expect(r12.status).toBe(200);
      expect(r12.body.pagination.limit).toBe(12);

      const r24 = await request(app).get(
        `/api/v1/forecasts/eligible-markets?commodity_id=${commodityId}&limit=24`,
      );
      expect(r24.status).toBe(200);
      expect(r24.body.pagination.limit).toBe(24);
    }
  });

  it('rejects non-GET and returns 503 safely when ML_SERVICE_URL is unconfigured or fails', async () => {
    const appNoMl = createApp(testConfig({ mlServiceUrl: null }), {
      pool: makeCandidatesPool().pool,
    });
    const postRes = await request(appNoMl).post('/api/v1/forecasts/eligible-markets').send({});
    expect(postRes.status).toBe(405);

    const noMlRes = await request(appNoMl).get('/api/v1/forecasts/eligible-markets');
    expect(noMlRes.status).toBe(503);
    expect(noMlRes.body.error.code).toBe('DEPENDENCY_UNREACHABLE');

    const secretUrl = 'http://internal-ml.secret:8000';
    const appFail = createApp(testConfig({ mlServiceUrl: secretUrl }), {
      pool: makeCandidatesPool().pool,
      fetchImpl: /** @type {any} */ (
        vi.fn(async () => Promise.reject(new Error(`ECONNREFUSED ${secretUrl}`)))
      ),
    });
    const failRes = await request(appFail).get('/api/v1/forecasts/eligible-markets');
    expect(failRes.status).toBe(503);
    expect(failRes.body.error.code).toBe('DEPENDENCY_UNREACHABLE');
    expect(failRes.text).not.toContain('internal-ml.secret');
  });

  it('forwards is_historical_snapshot and validates regime + separated recent metadata against OpenAPI', async () => {
    const mlBody = makeAvailableMlResponse();
    mlBody.eligibility.contiguous_regimes_count = 2;
    mlBody.eligibility.active_regime = 'historical';
    mlBody.forecast.regime = 'historical';
    mlBody.forecast.regime_start_date = '2023-06-06';
    mlBody.forecast.regime_end_date = '2025-06-11';
    mlBody.forecast.dataset_last_observed_date = '2026-12-22';
    mlBody.forecast.separated_recent_observed_days = 1;

    const fake = makeFakePool({
      observations: [
        {
          observed_date: '2025-06-11',
          modal_price: '1260.0000',
          min_price: '1220.0000',
          max_price: '1300.0000',
          price_currency: 'INR',
          price_unit: 'quintal',
          unit_basis: 'assumed_from_documentation',
          variety_label: 'Jyoti',
          grade: 'FAQ',
          quality_status: 'accepted',
          quality_flags: [],
          is_historical_snapshot: true,
        },
      ],
    });
    const fetchMock = vi.fn(async (_url, init) => {
      const forwarded = JSON.parse(String(init?.body ?? '{}'));
      expect(forwarded.observations[0].is_historical_snapshot).toBe(true);
      return new Response(JSON.stringify(mlBody), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    const app = createApp(testConfig({ mlServiceUrl: 'http://intelligence:8000' }), {
      pool: fake.pool,
      fetchImpl: /** @type {any} */ (fetchMock),
    });
    const res = await request(app).get(
      `/api/v1/forecasts/mandi?commodity_id=${COMMODITY_ID}&market_id=${MARKET_ID}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.data.forecast.regime).toBe('historical');
    expect(res.body.data.forecast.separated_recent_observed_days).toBe(1);
    expect(validate({ $ref: '#/components/schemas/MandiForecastResponse' }, res.body)).toEqual([]);
  });
});
