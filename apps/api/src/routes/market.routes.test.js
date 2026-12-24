import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { decodeCursor } from '../market/params.js';
import { testConfig } from '../test/helpers.js';
import { document, validate } from '../test/openapi.js';

/**
 * Route tests with a FAKE database pool.
 *
 * Every row below is a SYNTHETIC FIXTURE shaped like the repository's SQL output; none of it is
 * imported data. They prove validation, pagination, read-only SQL, error mapping and the OpenAPI
 * contract without a database. The real-data checks are in
 * src/integration/market.integration.test.js, which runs against the development database.
 */

const ID = (/** @type {number} */ n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PROV = {
  source_code: 'synthetic_source',
  source_file_id: ID(900),
  ingestion_run_id: ID(901),
  source_row_number: 7,
  is_historical_snapshot: true,
  is_synthetic: false,
  quality_status: 'accepted',
  quality_flags: [],
};

/**
 * A synthetic row shaped like the mandi SELECT.
 *
 * @param {number} n
 * @param {string} name
 * @param {string} date
 */
function mandiFixtureRow(n, name, date) {
  return {
    id: ID(n),
    observed_date: date,
    market_id: ID(n + 100),
    market_name: name,
    market_status: 'unverified',
    district_id: null,
    disambiguator: 'src-district:synthetic',
    state_id: ID(1),
    state_name: 'KERALA',
    district_name: null,
    commodity_id: ID(3),
    commodity_name: 'Wheat',
    variety_id: null,
    variety_label: null,
    grade: 'FAQ',
    min_price: '2000.0000',
    max_price: '2500.0000',
    modal_price: '2300.0000',
    price_currency: 'INR',
    price_unit: 'quintal',
    source_price_unit_label: null,
    unit_basis: 'assumed_from_documentation',
    source_state_label: 'Kerala',
    source_district_label: 'synthetic',
    source_market_label: name,
    source_commodity_label: 'Wheat',
    ...PROV,
  };
}

/** @type {Record<string, (text?: string, values?: unknown[]) => any[]>} */
const FIXTURES = {
  // Latest-per-mandi page (SYNTHETIC): two mandis, one with two rows on its latest date.
  'WITH page AS MATERIALIZED': () => [
    {
      ...mandiFixtureRow(60, 'Synthetic Mandi Alpha', '2024-03-10'),
      observations_on_latest_date: 1,
    },
    {
      ...mandiFixtureRow(61, 'Synthetic Mandi Beta', '2024-02-01'),
      observations_on_latest_date: 2,
    },
  ],
  'max(o.observed_date)::text AS reference_date': () => [{ reference_date: '2024-03-10' }],
  'FROM states s': () => [
    {
      id: ID(1),
      name: 'KERALA',
      kind: 'state',
      lgd_code: '32',
      source_labels: [
        {
          source_code: 'state_daily',
          source_label: 'Keralam',
          resolution_status: 'resolved',
          note: 'reviewed decision: x',
        },
      ],
    },
  ],
  'FROM districts d': () => [
    { id: ID(2), name: 'IDUKKI', lgd_code: '1', state_id: ID(1), state_name: 'KERALA' },
  ],
  'FROM commodities c': () => [{ id: ID(3), name: 'Wheat', commodity_group: null }],
  'FROM markets m': () => [
    {
      id: ID(4),
      name: 'Synthetic Mandi',
      disambiguator: 'src-district:synthetic',
      status: 'unverified',
      government_market_code: null,
      classification: null,
      state_id: ID(1),
      state_name: 'KERALA',
      district_id: null,
      district_name: null,
    },
  ],
  'FROM mandi_observations o': () => [
    {
      id: ID(5),
      observed_date: '2024-01-02',
      market_id: ID(4),
      market_name: 'Synthetic Mandi',
      market_status: 'unverified',
      district_id: null,
      disambiguator: 'src-district:synthetic',
      state_id: ID(1),
      state_name: 'KERALA',
      district_name: null,
      commodity_id: ID(3),
      commodity_name: 'Wheat',
      variety_id: null,
      variety_label: null,
      grade: 'FAQ',
      min_price: '2000.0000',
      max_price: '2500.0000',
      modal_price: '2300.0000',
      price_currency: 'INR',
      price_unit: 'quintal',
      source_price_unit_label: null,
      unit_basis: 'assumed_from_documentation',
      source_state_label: 'Kerala',
      source_district_label: 'synthetic',
      source_market_label: 'Synthetic Mandi',
      source_commodity_label: 'Wheat',
      ...PROV,
    },
  ],
  'FROM state_observations o': () => [
    {
      id: ID(6),
      observed_date: '2024-01-02',
      state_id: ID(1),
      state_name: 'KERALA',
      commodity_id: ID(3),
      commodity_name: 'Wheat',
      modal_price: '3100.0000',
      min_price: null,
      max_price: null,
      price_currency: 'INR',
      price_unit: 'bundle',
      source_price_unit_label: 'Rs./Bundle',
      arrival_quantity: '12.000',
      arrival_unit: 'bundle',
      source_arrival_unit_label: 'Bundle',
      arrival_dimension: 'count',
      price_dimension: 'count',
      unit_basis: 'source_stated',
      source_state_label: 'Keralam',
      source_commodity_label: 'Wheat',
      source_commodity_group_label: null,
      source_report_label: 'synthetic report',
      ...PROV,
    },
  ],
  'FROM national_monthly_prices o': () => [
    {
      id: ID(7),
      period_month: '2024-01-01',
      country_code: 'IN',
      commodity_id: ID(3),
      commodity_name: 'Wheat',
      avg_min_price: '1000.0000',
      avg_max_price: '1200.0000',
      avg_modal_price: '1100.0000',
      price_currency: 'INR',
      price_unit: 'quintal',
      source_price_unit_label: null,
      unit_basis: 'assumed_from_documentation',
      source_reported_change: '1.5000',
      source_calculation_type: 'Monthly',
      source_commodity_label: 'Wheat',
      ...PROV,
    },
  ],
  'FROM wpi_series ws': () => [
    {
      id: ID(8),
      item_label: 'Synthetic item',
      commodity_id: null,
      base_description: null,
      first_month: '2012-04-01',
      last_month: '2024-12-01',
      observations: 2,
    },
  ],
  'FROM wpi_observations o': () => [
    { id: ID(9), period_month: '2012-04-01', index_value: '107.7000', ...PROV },
  ],
};

/**
 * @param {{ onQuery?: (text: string, values: unknown[]) => any, connectError?: unknown }} [options]
 */
function fakePool(options = {}) {
  /** @type {Array<{ text: string, values: unknown[] }>} */
  const statements = [];
  const client = {
    query: vi.fn(async (/** @type {string} */ text, /** @type {unknown[]} */ values = []) => {
      statements.push({ text, values });
      if (options.onQuery) {
        const custom = options.onQuery(text, values);
        if (custom !== undefined) return custom;
      }
      if (/^(BEGIN|ROLLBACK|SET LOCAL)/.test(text)) return { rows: [] };
      if (text.includes('FROM wpi_series WHERE id'))
        return { rows: [{ id: ID(8), item_label: 'Synthetic item' }] };
      if (text.includes('WHERE m.id = $1')) return { rows: FIXTURES['FROM markets m']() };
      if (text.includes('count(*)::int AS n, min(observed_date)')) {
        return { rows: [{ n: 0, first: null, last: null, commodities: 0 }] };
      }
      const key = Object.keys(FIXTURES).find((k) => text.includes(k));
      return { rows: key ? FIXTURES[key](text, values) : [] };
    }),
    release: vi.fn(),
  };
  const pool = {
    connect: vi.fn(async () => {
      if (options.connectError) throw options.connectError;
      return client;
    }),
    end: vi.fn(),
    on: vi.fn(),
  };
  return { pool, client, statements };
}

/** @param {any} pool */
const appWith = (pool) => createApp(testConfig({ databaseUrl: 'postgresql://x:y@db/f' }), { pool });

const GOOD = {
  uuid: ID(11),
};

describe('read-only historical market API (synthetic fixtures)', () => {
  describe('input validation', () => {
    it.each([
      ['unknown parameter', '/api/v1/states?colour=red'],
      ['limit above the maximum', '/api/v1/states?limit=501'],
      ['limit zero', '/api/v1/states?limit=0'],
      ['limit not a number', '/api/v1/states?limit=ten'],
      ['repeated parameter', '/api/v1/states?kind=state&kind=union_territory'],
      ['bad enum', '/api/v1/states?kind=country'],
      ['bad cursor', '/api/v1/states?cursor=not-a-cursor'],
      ['bad uuid', '/api/v1/districts?state_id=123'],
      ['mandi without any entity filter', '/api/v1/mandi-prices?from=2024-01-01&to=2024-01-31'],
      ['mandi without a window', `/api/v1/mandi-prices?market_id=${GOOD.uuid}`],
      [
        'mandi with invalid district_status',
        `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31&district_status=verified`,
      ],
      [
        'summary without commodity_id',
        '/api/v1/mandi-prices/summary?from=2024-01-01&to=2024-01-31',
      ],
      ['summary without window', `/api/v1/mandi-prices/summary?commodity_id=${GOOD.uuid}`],
      [
        'summary with invalid district_status',
        `/api/v1/mandi-prices/summary?commodity_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31&district_status=other`,
      ],
      [
        'summary with reversed window',
        `/api/v1/mandi-prices/summary?commodity_id=${GOOD.uuid}&from=2024-03-01&to=2024-02-01`,
      ],
      [
        'summary with window over 366 days',
        `/api/v1/mandi-prices/summary?commodity_id=${GOOD.uuid}&from=2023-01-01&to=2024-12-31`,
      ],
      [
        'not a real date',
        `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2024-02-30&to=2024-03-01`,
      ],
      [
        'reversed window',
        `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2024-03-01&to=2024-02-01`,
      ],
      [
        'window over 366 days',
        `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2023-01-01&to=2024-12-31`,
      ],
      [
        'state prices without state or commodity',
        '/api/v1/state-prices?from=2024-01-01&to=2024-01-31',
      ],
      ['bad month', '/api/v1/national-prices?from=2024-13'],
      ['reversed months', '/api/v1/national-prices?from=2024-06&to=2024-01'],
      ['wpi observations without series', '/api/v1/wpi/observations'],
      ['bad id in path', '/api/v1/markets/xyz'],
      ['unexpected parameter on a detail route', `/api/v1/markets/${GOOD.uuid}?limit=3`],
    ])('rejects %s with 400 INVALID_PARAMETER and never queries the database', async (_n, url) => {
      const { pool, client } = fakePool();
      const res = await request(appWith(pool)).get(url);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_PARAMETER');
      expect(validate({ $ref: '#/components/schemas/ErrorResponse' }, res.body)).toEqual([]);
      expect(client.query).not.toHaveBeenCalled();
    });

    it('does not echo submitted values in error messages', async () => {
      const { pool } = fakePool();
      const res = await request(appWith(pool)).get('/api/v1/districts?state_id=SECRET-VALUE-123');
      expect(JSON.stringify(res.body)).not.toContain('SECRET-VALUE-123');
    });

    it('accepts a window of exactly 366 days', async () => {
      const { pool } = fakePool();
      const res = await request(appWith(pool)).get(
        `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2024-01-01&to=2024-12-31`,
      );
      expect(res.status).toBe(200);
    });
  });

  describe('read-only SQL', () => {
    const urls = [
      '/api/v1/states',
      '/api/v1/districts',
      '/api/v1/geography/unresolved',
      '/api/v1/commodities',
      `/api/v1/commodities/${GOOD.uuid}`,
      '/api/v1/markets',
      `/api/v1/markets/${GOOD.uuid}`,
      `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
      `/api/v1/mandi-prices?commodity_id=${GOOD.uuid}&district_status=resolved&from=2024-01-01&to=2024-01-31`,
      `/api/v1/mandi-prices/summary?commodity_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
      `/api/v1/state-prices?state_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
      '/api/v1/national-prices',
      '/api/v1/wpi/series',
      `/api/v1/wpi/observations?series_id=${GOOD.uuid}`,
      '/api/v1/sources',
      '/api/v1/coverage',
    ];
    it.each(urls)('GET %s runs only SELECTs inside a READ ONLY transaction', async (url) => {
      const { pool, statements, client } = fakePool();
      await request(appWith(pool)).get(url);
      expect(statements.length).toBeGreaterThan(2);
      // Cached aggregates run in their own transaction, so check every transaction in the list.
      expect(statements[0]?.text).toBe('BEGIN READ ONLY');
      expect(statements.at(-1)?.text).toBe('ROLLBACK');
      const begins = statements.filter((s) => s.text.startsWith('BEGIN')).length;
      expect(statements.filter((s) => s.text === 'BEGIN READ ONLY')).toHaveLength(begins);
      expect(statements.filter((s) => s.text === 'ROLLBACK')).toHaveLength(begins);
      expect(statements.some((s) => /^\s*COMMIT/i.test(s.text))).toBe(false);
      for (const { text } of statements) {
        expect(text).toMatch(
          /^\s*(SELECT|WITH|BEGIN READ ONLY|ROLLBACK|SET LOCAL statement_timeout = \d+)/,
        );
        expect(text).not.toMatch(
          /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|COPY)\b/i,
        );
      }
      expect(client.release).toHaveBeenCalled();
    });

    it('binds user text as a parameter and never concatenates it into SQL', async () => {
      const payload = "x'; DROP TABLE states; --";
      const { pool, statements } = fakePool();
      const res = await request(appWith(pool)).get(
        `/api/v1/states?q=${encodeURIComponent(payload)}`,
      );
      expect(res.status).toBe(200);
      const query = statements.find((s) => s.text.includes('FROM states s'));
      expect(query?.text).not.toContain('DROP TABLE');
      expect(query?.values.join('|')).toContain('drop table states');
    });

    it('escapes LIKE wildcards so "%" and "_" are matched literally', async () => {
      const { pool, statements } = fakePool();
      await request(appWith(pool)).get('/api/v1/commodities?q=100%25_x');
      const query = statements.find((s) => s.text.includes('FROM commodities c'));
      expect(query?.values).toContain('%100\\%\\_x%');
    });

    it('rejects every non-GET method with 405 and does not touch the database', async () => {
      const { pool, client } = fakePool();
      const app = appWith(pool);
      for (const method of ['post', 'put', 'patch', 'delete'] /** @type {const} */) {
        const res = await request(app)[method]('/api/v1/mandi-prices').send({});
        expect(res.status).toBe(405);
        expect(res.headers['allow']).toContain('GET');
      }
      expect(client.query).not.toHaveBeenCalled();
    });
  });

  describe('pagination', () => {
    it('returns has_more and a cursor when more rows exist, and resumes after it', async () => {
      const row = FIXTURES['FROM mandi_observations o']()[0];
      const rows = [row, { ...row, id: ID(50) }, { ...row, id: ID(51) }];
      const { pool, statements } = fakePool({
        onQuery: (text) => (text.includes('FROM mandi_observations o') ? { rows } : undefined),
      });
      const app = appWith(pool);
      const base = `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31&limit=2`;
      const first = await request(app).get(base);
      expect(first.status).toBe(200);
      expect(first.body.data).toHaveLength(2);
      expect(first.body.pagination).toMatchObject({ limit: 2, has_more: true });
      expect(decodeCursor(first.body.pagination.next_cursor)).toEqual(['2024-01-02', ID(50)]);

      await request(app).get(`${base}&cursor=${first.body.pagination.next_cursor}`);
      const resumed = statements.filter((s) => s.text.includes('FROM mandi_observations o')).at(-1);
      expect(resumed?.text).toContain('(o.observed_date, o.id) >');
      expect(resumed?.values).toEqual(expect.arrayContaining(['2024-01-02', ID(50)]));
      // limit + 1 rows are fetched to detect a further page, and the order is total.
      expect(resumed?.values.at(-1)).toBe(3);
      expect(resumed?.text).toMatch(/ORDER BY o\.observed_date, o\.id LIMIT/);
    });

    it('returns an empty page with has_more false and no cursor', async () => {
      const { pool } = fakePool({
        onQuery: (text) => (text.includes('FROM mandi_observations o') ? { rows: [] } : undefined),
      });
      const res = await request(appWith(pool)).get(
        `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
      );
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
      expect(res.body.pagination).toEqual({ limit: 100, has_more: false, next_cursor: null });
    });
  });

  describe('database failures', () => {
    it('answers 503 DEPENDENCY_UNREACHABLE when no pool is configured', async () => {
      const res = await request(createApp(testConfig())).get('/api/v1/states');
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('DEPENDENCY_UNREACHABLE');
    });

    it('answers 503 DEPENDENCY_UNREACHABLE when the connection is refused', async () => {
      const { pool } = fakePool({
        connectError: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }),
      });
      const res = await request(appWith(pool)).get('/api/v1/states');
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('DEPENDENCY_UNREACHABLE');
    });

    it('answers 503 DEPENDENCY_TIMEOUT on a statement timeout (57014)', async () => {
      const { pool } = fakePool({
        onQuery: (text) => {
          if (text.includes('FROM states s'))
            throw Object.assign(new Error('canceling statement'), { code: '57014' });
          return undefined;
        },
      });
      const res = await request(appWith(pool)).get('/api/v1/states');
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('DEPENDENCY_TIMEOUT');
    });

    it('answers 500 INTERNAL_ERROR without leaking the database message', async () => {
      const { pool } = fakePool({
        onQuery: (text) => {
          if (text.includes('FROM states s')) {
            throw Object.assign(new Error('relation "secret_table" password=hunter2'), {
              code: '42P01',
            });
          }
          return undefined;
        },
      });
      const res = await request(appWith(pool)).get('/api/v1/states');
      expect(res.status).toBe(500);
      expect(res.body.error.code).toBe('INTERNAL_ERROR');
      expect(JSON.stringify(res.body)).not.toMatch(/secret_table|hunter2/);
    });

    it('rolls back and releases the connection even when a query fails', async () => {
      const { pool, statements, client } = fakePool({
        onQuery: (text) => {
          if (text.includes('FROM states s'))
            throw Object.assign(new Error('boom'), { code: '42P01' });
          return undefined;
        },
      });
      await request(appWith(pool)).get('/api/v1/states');
      expect(statements.at(-1)?.text).toBe('ROLLBACK');
      expect(client.release).toHaveBeenCalledTimes(1);
    });

    it('returns 404 for an unknown market, commodity and WPI series', async () => {
      const { pool } = fakePool({
        onQuery: (text) =>
          text.includes('WHERE m.id = $1') ||
          text.includes('WHERE id = $1') ||
          text.includes('FROM wpi_series WHERE id')
            ? { rows: [] }
            : undefined,
      });
      const app = appWith(pool);
      for (const url of [
        `/api/v1/markets/${GOOD.uuid}`,
        `/api/v1/commodities/${GOOD.uuid}`,
        `/api/v1/wpi/observations?series_id=${GOOD.uuid}`,
      ]) {
        const res = await request(app).get(url);
        expect(res.status, url).toBe(404);
        expect(res.body.error.code).toBe('NOT_FOUND');
      }
    });
  });

  describe('data integrity and the OpenAPI contract', () => {
    /** @type {Array<[string, string, string]>} [url, openapi path, label] */
    const endpoints = [
      ['/api/v1/states', '/api/v1/states', 'states'],
      ['/api/v1/districts', '/api/v1/districts', 'districts'],
      ['/api/v1/commodities', '/api/v1/commodities', 'commodities'],
      ['/api/v1/markets', '/api/v1/markets', 'markets'],
      [`/api/v1/markets/${GOOD.uuid}`, '/api/v1/markets/{id}', 'market'],
      [
        `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
        '/api/v1/mandi-prices',
        'mandi prices',
      ],
      [
        `/api/v1/state-prices?state_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
        '/api/v1/state-prices',
        'state prices',
      ],
      ['/api/v1/national-prices', '/api/v1/national-prices', 'national prices'],
      ['/api/v1/wpi/series', '/api/v1/wpi/series', 'wpi series'],
      [`/api/v1/wpi/observations?series_id=${GOOD.uuid}`, '/api/v1/wpi/observations', 'wpi obs'],
    ];

    it.each(endpoints)(
      'GET %s matches its documented schema and says it is not live',
      async (url, path) => {
        const { pool } = fakePool();
        const res = await request(appWith(pool)).get(url);
        expect(res.status).toBe(200);
        const schema = document.paths[path].get.responses['200'].content['application/json'].schema;
        expect(validate(schema, res.body)).toEqual([]);
        expect(res.body.meta).toMatchObject({ data_status: 'historical_snapshot', is_live: false });
        expect(res.headers['cache-control']).toBe('private, max-age=60');
      },
    );

    it('keeps the four granularities apart: each response carries only its own fields', async () => {
      const { pool } = fakePool();
      const app = appWith(pool);
      const mandi = (
        await request(app).get(
          `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
        )
      ).body.data[0];
      const state = (
        await request(app).get(
          `/api/v1/state-prices?state_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
        )
      ).body.data[0];
      const national = (await request(app).get('/api/v1/national-prices')).body.data[0];
      const wpi = (await request(app).get(`/api/v1/wpi/observations?series_id=${GOOD.uuid}`)).body
        .data[0];
      expect(mandi.granularity).toBe('mandi_daily');
      expect(mandi).toHaveProperty('market');
      expect(mandi).not.toHaveProperty('arrival_quantity');
      expect(state.granularity).toBe('state_daily');
      expect(state).not.toHaveProperty('market');
      expect(state).not.toHaveProperty('district');
      expect(national.granularity).toBe('national_monthly');
      expect(national).not.toHaveProperty('state');
      expect(national).not.toHaveProperty('market');
      expect(wpi.granularity).toBe('wpi_monthly_index');
      for (const key of ['price_currency', 'price_unit', 'modal_price']) {
        expect(wpi).not.toHaveProperty(key);
      }
    });

    it('states unit assumptions and keeps count units unconverted', async () => {
      const { pool } = fakePool();
      const app = appWith(pool);
      const mandi = await request(app).get(
        `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
      );
      expect(mandi.body.data[0]).toMatchObject({
        price_currency: 'INR',
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
        source_price_unit_label: null,
      });
      expect(mandi.body.meta.unit_note).toMatch(/assumed to be INR per quintal/);
      const state = await request(app).get(
        `/api/v1/state-prices?state_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
      );
      expect(state.body.data[0]).toMatchObject({
        price_unit: 'bundle',
        price_unit_dimension: 'count',
        arrival_unit: 'bundle',
        arrival_unit_dimension: 'count',
        unit_basis: 'source_stated',
      });
      expect(state.body.meta.unit_note).toMatch(/Count units are never converted/);
      const national = await request(app).get('/api/v1/national-prices');
      expect(national.body.data[0].source_reported_change_status).toBe(
        'unconfirmed_not_for_modelling',
      );
    });

    it('preserves source labels and flags the provisional Keralam mapping', async () => {
      const { pool } = fakePool();
      const app = appWith(pool);
      const state = await request(app).get(
        `/api/v1/state-prices?state_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
      );
      expect(state.body.data[0].state).toMatchObject({ mapping_status: 'provisional' });
      expect(state.body.data[0].source_labels.state).toBe('Keralam');
      const mandi = await request(app).get(
        `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
      );
      expect(mandi.body.data[0].state.mapping_status).toBe('resolved'); // label "Kerala"
      const states = await request(app).get('/api/v1/states');
      expect(states.body.data[0].source_labels[0]).toMatchObject({
        source_label: 'Keralam',
        mapping_status: 'provisional',
        mapping_basis: 'reviewed_decision',
      });
    });

    it('shows market verification and district status, with the source district label', async () => {
      const { pool } = fakePool();
      const res = await request(appWith(pool)).get('/api/v1/markets');
      expect(res.body.data[0]).toMatchObject({
        verification_status: 'unverified',
        district: null,
        district_status: 'unresolved',
        source_district_label: 'synthetic',
      });
      expect(res.body.meta.market_verification).toMatch(/unverified/);
    });

    it('exposes provenance on every observation', async () => {
      const { pool } = fakePool();
      const res = await request(appWith(pool)).get(
        `/api/v1/mandi-prices?market_id=${GOOD.uuid}&from=2024-01-01&to=2024-01-31`,
      );
      expect(res.body.data[0].provenance).toMatchObject({
        source_code: 'synthetic_source',
        source_row_number: 7,
        is_historical_snapshot: true,
        is_synthetic: false,
      });
      expect(res.body.data[0].provenance.ingestion_run_id).toBeTruthy();
    });
  });
});

describe('GET /api/v1/mandi-prices/latest (synthetic fixtures)', () => {
  const C = ID(3);
  const url = `/api/v1/mandi-prices/latest?commodity_id=${C}`;

  it.each([
    ['a missing commodity', '/api/v1/mandi-prices/latest'],
    ['a malformed commodity id', '/api/v1/mandi-prices/latest?commodity_id=nope'],
    ['a malformed state id', `${url}&state_id=1`],
    ['a malformed district id', `${url}&district_id=1`],
    ['an unknown parameter', `${url}&market_id=${ID(5)}`],
    ['the date-window parameters of the other endpoint', `${url}&from=2024-01-01&to=2024-01-31`],
    ['a limit of 0', `${url}&limit=0`],
    ['a limit above 500', `${url}&limit=501`],
    ['a malformed cursor', `${url}&cursor=zzz`],
    ['a repeated commodity', `${url}&commodity_id=${C}`],
  ])('rejects %s with 400 INVALID_PARAMETER and never queries the database', async (_n, path) => {
    const { pool, client } = fakePool();
    const res = await request(appWith(pool)).get(path);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_PARAMETER');
    expect(client.query).not.toHaveBeenCalled();
  });

  it('returns one row per mandi in the mandi row shape, plus the latest-date fields', async () => {
    const { pool } = fakePool();
    const res = await request(appWith(pool)).get(url);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    const [alpha, beta] = res.body.data;
    expect(alpha).toMatchObject({
      granularity: 'mandi_daily',
      observed_date: '2024-03-10',
      latest_observation_date: '2024-03-10',
      observations_on_latest_date: 1,
      price_unit: 'quintal',
      unit_basis: 'assumed_from_documentation',
    });
    expect(beta).toMatchObject({
      latest_observation_date: '2024-02-01',
      observations_on_latest_date: 2,
    });
    expect(alpha.market).toMatchObject({
      name: 'Synthetic Mandi Alpha',
      verification_status: 'unverified',
      district_status: 'unresolved',
    });
    expect(alpha.provenance).toMatchObject({
      source_code: 'synthetic_source',
      is_synthetic: false,
    });
    // Each mandi keeps its own date: the dates differ.
    expect(alpha.latest_observation_date).not.toBe(beta.latest_observation_date);
  });

  it('is historical-only and separates the observation date from the request date', async () => {
    const { pool } = fakePool();
    const before = Date.now();
    const res = await request(appWith(pool)).get(url);
    expect(res.body.meta).toMatchObject({
      is_live: false,
      data_status: 'historical_snapshot',
      granularity: 'mandi_daily',
      endpoint: 'latest_observation_per_mandi',
      reference_date: '2024-03-10',
      filters: { commodity_id: C, state_id: null, district_id: null },
    });
    expect(res.body.meta.date_semantics).toMatch(
      /observed_date .*is the date in the source file\. requested_at is when this request was served/,
    );
    expect(res.body.meta.ordering).toMatch(/not a ranking/);
    expect(res.body.meta.scope).toMatch(/nothing is taken from state-level or national data/);
    const requestedAt = Date.parse(res.body.meta.requested_at);
    expect(requestedAt).toBeGreaterThanOrEqual(before - 1000);
    expect(requestedAt).toBeLessThanOrEqual(Date.now() + 1000);
    // The observation dates are far from the request date: the two are never conflated.
    expect(Date.parse(res.body.data[0].observed_date)).toBeLessThan(requestedAt - 86_400_000);
  });

  it('matches the OpenAPI contract', async () => {
    const { pool } = fakePool();
    const res = await request(appWith(pool)).get(url);
    const schema =
      document.paths['/api/v1/mandi-prices/latest'].get.responses['200'].content['application/json']
        .schema;
    expect(validate(schema, res.body)).toEqual([]);
  });

  it.each([
    ['another commodity', `/api/v1/mandi-prices/latest?commodity_id=${ID(999)}`],
    ['an added state', `${url}&state_id=${ID(998)}`],
    ['an added district', `${url}&district_id=${ID(997)}`],
  ])('refuses a cursor reused with %s, and a cursor with no filter binding', async (_l, other) => {
    const { pool, statements } = fakePool();
    const first = await request(appWith(pool)).get(`${url}&limit=1`);
    const cursor = first.body.pagination.next_cursor;
    const queries = () => statements.filter((s) => s.text.includes('WITH page AS')).length;
    const before = queries();
    const res = await request(appWith(pool)).get(`${other}&limit=1&cursor=${cursor}`);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_PARAMETER');
    expect(res.body.error.message).toMatch(/different commodity, state or district/);
    expect(queries()).toBe(before); // rejected before the data query ran
    const bare = Buffer.from(JSON.stringify(['Synthetic Mandi Alpha', ID(160)])).toString(
      'base64url',
    );
    expect((await request(appWith(pool)).get(`${url}&limit=1&cursor=${bare}`)).status).toBe(400);
  });

  it('pages with a keyset cursor over (mandi name, id) and sends nothing but bound parameters', async () => {
    const { pool, statements } = fakePool();
    const first = await request(appWith(pool)).get(`${url}&limit=1`);
    expect(first.body.data).toHaveLength(1);
    expect(first.body.pagination).toMatchObject({ limit: 1, has_more: true });
    expect(decodeCursor(first.body.pagination.next_cursor).slice(0, 2)).toEqual([
      'Synthetic Mandi Alpha',
      ID(160),
    ]);
    await request(appWith(pool)).get(`${url}&limit=1&cursor=${first.body.pagination.next_cursor}`);
    const query = statements.filter((s) => s.text.includes('WITH page AS MATERIALIZED')).at(-1);
    expect(query?.text).toContain('(m.name, m.id) >');
    expect(query?.text).toMatch(/ORDER BY m\.name, m\.id/);
    expect(query?.values).toEqual(expect.arrayContaining([C, 'Synthetic Mandi Alpha', ID(160)]));
    expect(query?.values.at(-1)).toBe(2); // limit + 1
    expect(query?.text).not.toContain(C); // the commodity is a parameter, never concatenated
  });

  it('passes the state and district filters as parameters and keeps the commodity first', async () => {
    const { pool, statements } = fakePool();
    await request(appWith(pool)).get(`${url}&state_id=${ID(21)}&district_id=${ID(22)}`);
    const query = statements.find((s) => s.text.includes('WITH page AS MATERIALIZED'));
    expect(query?.values.slice(0, 3)).toEqual([C, ID(21), ID(22)]);
    expect(query?.text).toContain('m.state_id = $2');
    expect(query?.text).toContain('m.district_id = $3');
    const reference = statements.find((s) => s.text.includes('reference_date'));
    expect(reference?.text).toContain('JOIN markets m');
  });

  it('does not join the markets table for the reference date when no geographic filter is given', async () => {
    const { pool, statements } = fakePool();
    await request(appWith(pool)).get(url);
    expect(statements.find((s) => s.text.includes('reference_date'))?.text).not.toContain(
      'JOIN markets',
    );
  });

  it('returns an empty page, a null reference date and no cursor when nothing matches', async () => {
    const { pool } = fakePool({
      onQuery: (text) => {
        if (text.includes('WITH page AS MATERIALIZED')) return { rows: [] };
        if (text.includes('reference_date')) return { rows: [{ reference_date: null }] };
        return undefined;
      },
    });
    const res = await request(appWith(pool)).get(url);
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.pagination).toEqual({ limit: 100, has_more: false, next_cursor: null });
    expect(res.body.meta.reference_date).toBeNull();
    expect(res.body.meta.is_live).toBe(false);
  });

  it('runs only SELECTs inside a READ ONLY transaction', async () => {
    const { pool, statements } = fakePool();
    await request(appWith(pool)).get(url);
    expect(statements[0]?.text).toBe('BEGIN READ ONLY');
    expect(statements.at(-1)?.text).toBe('ROLLBACK');
    for (const { text } of statements) {
      expect(text).toMatch(/^\s*(SELECT|WITH|BEGIN READ ONLY|ROLLBACK)/);
      expect(text).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|COPY)\b/i);
    }
  });

  it('never touches state-level or national tables', async () => {
    const { pool, statements } = fakePool();
    await request(appWith(pool)).get(url);
    for (const { text } of statements) {
      expect(text).not.toMatch(/state_observations|national_monthly_prices|wpi_observations/);
    }
  });

  it('maps database failures like the other endpoints and only allows GET', async () => {
    const down = fakePool({
      connectError: Object.assign(new Error('x'), { code: 'ECONNREFUSED' }),
    });
    const res = await request(appWith(down.pool)).get(url);
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('DEPENDENCY_UNREACHABLE');
    const { pool, client } = fakePool();
    for (const method of /** @type {const} */ (['post', 'put', 'patch', 'delete'])) {
      const r = await request(appWith(pool))[method]('/api/v1/mandi-prices/latest').send({});
      expect(r.status).toBe(405);
    }
    expect(client.query).not.toHaveBeenCalled();
  });
});

describe('GET /api/v1/mandi-prices district_status and /summary (synthetic fixtures)', () => {
  const C = ID(3);
  const summaryUrl = `/api/v1/mandi-prices/summary?commodity_id=${C}&from=2024-01-01&to=2024-01-31`;

  /** @param {{ units?: any[], agg?: Record<string, any>, sources?: any[], series?: any[] }} [options] */
  function summaryPool({
    units = [
      { price_currency: 'INR', price_unit: 'quintal', unit_basis: 'assumed_from_documentation' },
    ],
    agg = {
      observation_count: 3,
      market_count: 2,
      avg_modal_price: '2300.00',
      min_price: '2000.0000',
      max_price: '2600.0000',
      first_observed_date: '2024-01-02',
      last_observed_date: '2024-01-05',
    },
    sources = [{ code: 'synthetic_mandi', name: 'Synthetic Mandi File' }],
    series = [
      {
        observed_date: '2024-01-02',
        avg_modal_price: '2200.00',
        min_price: '2000.0000',
        max_price: '2400.0000',
        observation_count: 2,
        market_count: 2,
      },
      {
        observed_date: '2024-01-05',
        avg_modal_price: '2500.00',
        min_price: '2400.0000',
        max_price: '2600.0000',
        observation_count: 1,
        market_count: 1,
      },
    ],
  } = {}) {
    return fakePool({
      onQuery: (text) => {
        if (text.includes('SELECT DISTINCT o.price_currency, o.price_unit, o.unit_basis')) {
          return { rows: units };
        }
        if (text.includes('GROUP BY o.observed_date')) {
          return { rows: series };
        }
        if (text.includes('count(*)::int AS observation_count')) {
          return { rows: [agg] };
        }
        if (text.includes('SELECT DISTINCT src.code, src.name')) {
          return { rows: sources };
        }
        return undefined;
      },
    });
  }

  it('adds district_status and district_id SQL predicates on GET /api/v1/mandi-prices', async () => {
    const resolved = fakePool();
    const res1 = await request(appWith(resolved.pool)).get(
      `/api/v1/mandi-prices?commodity_id=${C}&from=2024-01-01&to=2024-01-31&district_status=resolved`,
    );
    expect(res1.status).toBe(200);
    const q1 = resolved.statements.find((s) => s.text.includes('FROM mandi_observations o'));
    expect(q1?.text).toContain('m.district_id IS NOT NULL');

    const unresolved = fakePool();
    const res2 = await request(appWith(unresolved.pool)).get(
      `/api/v1/mandi-prices?commodity_id=${C}&from=2024-01-01&to=2024-01-31&district_status=unresolved`,
    );
    expect(res2.status).toBe(200);
    const q2 = unresolved.statements.find((s) => s.text.includes('FROM mandi_observations o'));
    expect(q2?.text).toContain('m.district_id IS NULL');

    const byDistrict = fakePool();
    const res3 = await request(appWith(byDistrict.pool)).get(
      `/api/v1/mandi-prices?district_id=${ID(2)}&from=2024-01-01&to=2024-01-31`,
    );
    expect(res3.status).toBe(200);
    const q3 = byDistrict.statements.find((s) => s.text.includes('FROM mandi_observations o'));
    expect(q3?.text).toContain('m.district_id = $3');
    expect(q3?.values).toEqual(['2024-01-01', '2024-01-31', ID(2), 101]);
  });

  it('rejects invalid district_id UUIDs with 400 INVALID_PARAMETER on mandi endpoints', async () => {
    const { pool, client } = fakePool();
    for (const url of [
      '/api/v1/mandi-prices?district_id=not-a-uuid&from=2024-01-01&to=2024-01-31',
      `/api/v1/mandi-prices/summary?commodity_id=${C}&district_id=not-a-uuid&from=2024-01-01&to=2024-01-31`,
    ]) {
      const res = await request(appWith(pool)).get(url);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_PARAMETER');
    }
    expect(client.query).not.toHaveBeenCalled();
  });

  it('validates the OpenAPI schema for /mandi-prices/summary and binds filters including district_id as parameters', async () => {
    const { pool, statements } = summaryPool();
    const res = await request(appWith(pool)).get(
      `${summaryUrl}&state_id=${ID(1)}&district_id=${ID(2)}&market_id=${ID(4)}&district_status=resolved`,
    );
    expect(res.status).toBe(200);
    expect(
      validate(
        document.paths['/api/v1/mandi-prices/summary'].get.responses['200'].content[
          'application/json'
        ].schema,
        res.body,
      ),
    ).toEqual([]);
    expect(res.body.meta.is_live).toBe(false);
    expect(res.body.meta.granularity).toBe('mandi_daily');
    expect(res.body.meta.filters).toEqual({
      commodity_id: C,
      state_id: ID(1),
      district_id: ID(2),
      market_id: ID(4),
      district_status: 'resolved',
    });
    expect(res.body.data.summary).toMatchObject({
      observation_count: 3,
      market_count: 2,
      avg_modal_price: 2300,
      min_price: 2000,
      max_price: 2600,
      first_observed_date: '2024-01-02',
      last_observed_date: '2024-01-05',
      price_currency: 'INR',
      price_unit: 'quintal',
      unit_basis: 'assumed_from_documentation',
      mixed_units: false,
      sources: [{ code: 'synthetic_mandi', name: 'Synthetic Mandi File' }],
    });
    // Preserves only observed days (2024-01-02 and 2024-01-05); missing days are omitted
    expect(res.body.data.series.map((p) => p.observed_date)).toEqual(['2024-01-02', '2024-01-05']);

    const seriesQuery = statements.find((s) => s.text.includes('GROUP BY o.observed_date'));
    expect(seriesQuery?.values).toEqual([C, '2024-01-01', '2024-01-31', ID(1), ID(2), ID(4)]);
    expect(seriesQuery?.text).toContain('m.district_id = $5');
    expect(seriesQuery?.text).toContain('m.district_id IS NOT NULL');
    expect(seriesQuery?.text).not.toContain(C);
  });

  it('returns an explicit zero-count empty summary with null aggregates when no rows match', async () => {
    const { pool } = summaryPool({
      units: [],
      agg: {
        observation_count: 0,
        market_count: 0,
        avg_modal_price: null,
        min_price: null,
        max_price: null,
        first_observed_date: null,
        last_observed_date: null,
      },
      sources: [],
      series: [],
    });
    const res = await request(appWith(pool)).get(summaryUrl);
    expect(res.status).toBe(200);
    expect(
      validate(
        document.paths['/api/v1/mandi-prices/summary'].get.responses['200'].content[
          'application/json'
        ].schema,
        res.body,
      ),
    ).toEqual([]);
    expect(res.body.data.summary).toEqual({
      observation_count: 0,
      market_count: 0,
      avg_modal_price: null,
      min_price: null,
      max_price: null,
      representative_modal_price: null,
      representative_min_price: null,
      representative_max_price: null,
      quote_count: 0,
      screened_outlier_count: 0,
      high_dispersion_days: 0,
      max_intraday_spread_pct: null,
      high_intraday_dispersion: false,
      first_observed_date: null,
      last_observed_date: null,
      price_currency: null,
      price_unit: null,
      unit_basis: null,
      mixed_units: false,
      sources: [],
    });
    expect(res.body.data.series).toEqual([]);
    expect(res.body.meta.is_live).toBe(false);
  });

  it('refuses numeric aggregation when matching rows span multiple units or unit bases', async () => {
    const { pool } = summaryPool({
      units: [
        { price_currency: 'INR', price_unit: 'quintal', unit_basis: 'assumed_from_documentation' },
        { price_currency: 'INR', price_unit: 'quintal', unit_basis: 'source_stated' },
      ],
    });
    const res = await request(appWith(pool)).get(summaryUrl);
    expect(res.status).toBe(200);
    expect(
      validate(
        document.paths['/api/v1/mandi-prices/summary'].get.responses['200'].content[
          'application/json'
        ].schema,
        res.body,
      ),
    ).toEqual([]);
    expect(res.body.data.summary).toMatchObject({
      observation_count: 3,
      market_count: 2,
      avg_modal_price: null,
      min_price: null,
      max_price: null,
      price_currency: null,
      price_unit: null,
      unit_basis: 'mixed',
      mixed_units: true,
    });
    expect(
      res.body.data.series.every(
        (p) => p.avg_modal_price === null && p.min_price === null && p.max_price === null,
      ),
    ).toBe(true);
  });

  it('runs only read-only SELECTs, never queries state/national tables, and rejects non-GET', async () => {
    const { pool, statements, client } = summaryPool();
    await request(appWith(pool)).get(summaryUrl);
    expect(statements[0]?.text).toBe('BEGIN READ ONLY');
    expect(statements.at(-1)?.text).toBe('ROLLBACK');
    for (const { text } of statements) {
      expect(text).not.toMatch(/state_observations|national_monthly_prices|wpi_observations/);
      expect(text).not.toMatch(/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|COPY)\b/i);
    }
    for (const method of /** @type {const} */ (['post', 'put', 'patch', 'delete'])) {
      const r = await request(appWith(pool))[method]('/api/v1/mandi-prices/summary').send({});
      expect(r.status).toBe(405);
    }
    expect(client.query).not.toHaveBeenCalledWith(expect.stringMatching(/INSERT|UPDATE|DELETE/));
  });

  it('computes representative_modal_price and >20% dispersion flag from unified SQL candidates', async () => {
    const { pool } = fakePool({
      onQuery: (text) => {
        if (text.includes('SELECT DISTINCT o.price_currency, o.price_unit, o.unit_basis')) {
          return {
            rows: [
              {
                price_currency: 'INR',
                price_unit: 'quintal',
                unit_basis: 'assumed_from_documentation',
              },
            ],
          };
        }
        if (text.includes('WITH rep_candidates AS')) {
          return {
            rows: [
              {
                market_id: ID(4),
                observed_date: '2024-01-05',
                price_currency: 'INR',
                price_unit: 'quintal',
                unit_basis: 'assumed_from_documentation',
                modals: [1240, 2240],
                mins: [1180, 2180],
                maxs: [1300, 2300],
                sql_daily_median: 1740,
              },
            ],
          };
        }
        if (text.includes('GROUP BY o.observed_date')) {
          return {
            rows: [
              {
                observed_date: '2024-01-05',
                avg_modal_price: '2240.00',
                min_price: '2180.0000',
                max_price: '2300.0000',
                observation_count: 1,
                market_count: 1,
              },
            ],
          };
        }
        if (text.includes('count(*)::int AS observation_count')) {
          return {
            rows: [
              {
                observation_count: 1,
                market_count: 1,
                avg_modal_price: '2240.00',
                min_price: '2180.0000',
                max_price: '2300.0000',
                first_observed_date: '2024-01-05',
                last_observed_date: '2024-01-05',
              },
            ],
          };
        }
        if (text.includes('SELECT DISTINCT src.code, src.name')) {
          return { rows: [{ code: 'synthetic_mandi', name: 'Synthetic Mandi File' }] };
        }
        return undefined;
      },
    });
    const res = await request(appWith(pool)).get(summaryUrl);
    expect(res.status).toBe(200);
    expect(
      validate(
        document.paths['/api/v1/mandi-prices/summary'].get.responses['200'].content[
          'application/json'
        ].schema,
        res.body,
      ),
    ).toEqual([]);
    expect(res.body.data.summary).toMatchObject({
      representative_modal_price: 1740,
      representative_min_price: 1180,
      representative_max_price: 2300,
      quote_count: 2,
      high_dispersion_days: 1,
      max_intraday_spread_pct: 80.65,
      high_intraday_dispersion: true,
    });
    expect(res.body.data.series[0]).toMatchObject({
      observed_date: '2024-01-05',
      representative_modal_price: 1740,
      quote_count: 2,
      spread_pct: 80.65,
      high_intraday_dispersion: true,
    });
  });

  it('attaches representative_price using PERCENTILE_CONT(0.5) candidates on /mandi-prices/latest', async () => {
    const { pool } = fakePool({
      onQuery: (text) => {
        if (text.includes('rep_latest_quotes AS')) {
          return {
            rows: [
              {
                market_id: ID(160),
                observed_date: '2024-03-10',
                price_currency: 'INR',
                price_unit: 'quintal',
                unit_basis: 'assumed_from_documentation',
                modals: [1200, 1600],
                mins: [1100, 1500],
                maxs: [1300, 1750],
                sql_daily_median: 1400,
              },
            ],
          };
        }
        return undefined;
      },
    });
    const res = await request(appWith(pool)).get(`/api/v1/mandi-prices/latest?commodity_id=${C}`);
    expect(res.status).toBe(200);
    expect(
      validate(
        document.paths['/api/v1/mandi-prices/latest'].get.responses['200'].content[
          'application/json'
        ].schema,
        res.body,
      ),
    ).toEqual([]);
    expect(res.body.data[0].representative_price).toEqual({
      modal_price: 1400,
      min_price: 1100,
      max_price: 1750,
      quote_count: 2,
      total_raw_quotes: 2,
      screened_outlier_count: 0,
      spread_pct: 33.33,
      high_intraday_dispersion: true,
      method: 'causal_screened_daily_median',
      unavailable_reason: null,
    });
  });
});

describe('GET /api/v1/sources provenance, timeout, and aggregate query behaviour', () => {
  const S1 = ID(701);
  const S2 = ID(702);
  const F1 = ID(711);

  it('temporarily raises client query_timeout alongside statement_timeout, handles multiple runs and empty sources, and satisfies OpenAPI', async () => {
    /** @type {number[]} */
    const seenQueryTimeouts = [];
    const { pool, client } = fakePool({
      onQuery(text) {
        if (text.includes('FROM ingestion_runs') || text.includes('FROM mandi_observations')) {
          seenQueryTimeouts.push(/** @type {any} */ (client).connectionParameters.query_timeout);
        }
        if (text.includes('FROM data_sources ORDER BY code')) {
          return {
            rows: [
              {
                id: S1,
                code: 'synthetic_mandi_src',
                name: 'Synthetic Mandi Source',
                source_type: 'historical_file',
                publisher: null,
                description: 'Synthetic source with multiple runs',
              },
              {
                id: S2,
                code: 'synthetic_empty_src',
                name: 'Synthetic Empty Source',
                source_type: 'government_api',
                publisher: 'MoAFW',
                description: 'No files or observations loaded yet',
              },
            ],
          };
        }
        if (text.includes('FROM source_files')) {
          return {
            rows: [
              {
                id: F1,
                source_id: S1,
                file_name: 'synthetic.csv',
                file_sha256: 'a'.repeat(64),
                size_bytes: '2048',
                registered_at: '2026-10-19T17:13:00.000Z',
              },
            ],
          };
        }
        if (text.includes('FROM ingestion_runs')) {
          return {
            rows: [
              {
                id: ID(801),
                source_id: S1,
                source_file_id: F1,
                status: 'failed',
                importer_name: 'fasalytics-historical-importer',
                importer_version: '2.2.1',
                started_at: '2026-10-19T17:10:00.000Z',
                finished_at: '2026-10-19T17:11:00.000Z',
                rows_read: '50',
                rows_loaded: '40',
                rows_exact_duplicate: '0',
                rows_conflicting: '0',
                rows_rejected: '1',
              },
              {
                id: ID(802),
                source_id: S1,
                source_file_id: F1,
                status: 'succeeded_with_rejections',
                importer_name: 'fasalytics-historical-importer',
                importer_version: '2.2.1',
                started_at: '2026-10-19T17:12:00.000Z',
                finished_at: '2026-10-19T17:14:00.000Z',
                rows_read: '60',
                rows_loaded: '55',
                rows_exact_duplicate: '2',
                rows_conflicting: '1',
                rows_rejected: '2',
              },
              {
                id: ID(803),
                source_id: S1,
                source_file_id: F1,
                status: 'succeeded',
                importer_name: 'fasalytics-historical-importer',
                importer_version: '2.2.1',
                started_at: '2026-10-19T17:19:00.000Z',
                finished_at: '2026-10-19T17:20:00.000Z',
                rows_read: '110',
                rows_loaded: '0',
                rows_exact_duplicate: '95',
                rows_conflicting: '0',
                rows_rejected: '0',
              },
            ],
          };
        }
        if (text.includes('FROM source_assumptions')) {
          return {
            rows: [
              {
                source_id: S1,
                assumption_code: 'price_unit_inr_per_quintal',
                statement: 'INR per quintal assumed.',
                evidence_reference: 'docs/data-sources/DATASET_COVERAGE.md',
              },
            ],
          };
        }
        if (text.includes('FROM mandi_observations GROUP BY source_id')) {
          return {
            rows: [
              {
                source_id: S1,
                granularity: 'mandi_daily',
                n: 95,
                first: '2024-01-01',
                last: '2024-03-31',
              },
            ],
          };
        }
        return undefined;
      },
    });
    /** @type {any} */ (client).connectionParameters = { query_timeout: 5000 };

    const res = await request(appWith(pool)).get('/api/v1/sources');
    expect(res.status).toBe(200);
    // Client-side query_timeout was raised to 20000 inside readOnly and restored to 5000 afterward.
    expect(seenQueryTimeouts).toEqual([20000, 20000]);
    expect(/** @type {any} */ (client).connectionParameters.query_timeout).toBe(5000);

    const schema =
      document.paths['/api/v1/sources'].get.responses['200'].content['application/json'].schema;
    expect(validate(schema, res.body)).toEqual([]);

    const byCode = Object.fromEntries(res.body.data.map((/** @type {any} */ s) => [s.code, s]));
    expect(byCode.synthetic_mandi_src).toMatchObject({
      granularity: 'mandi_daily',
      runs_total: 3,
      last_completed_run_at: '2026-10-19T17:20:00.000Z',
      initial_load: {
        importer_version: '2.2.1',
        rows_read: 110,
        accepted: 95,
        exact_duplicates: 2,
        conflicts: 1,
        quarantined: 3,
      },
      observations: { count: 95, first_date: '2024-01-01', last_date: '2024-03-31' },
    });
    expect(byCode.synthetic_empty_src).toMatchObject({
      granularity: null,
      files: [],
      initial_load: null,
      runs_total: 0,
      last_completed_run_at: null,
      observations: null,
      assumptions: [],
    });
  });

  it('returns an empty list cleanly when no data_sources exist', async () => {
    const { pool } = fakePool({ onQuery: () => ({ rows: [] }) });
    const res = await request(appWith(pool)).get('/api/v1/sources');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });

  it('maps client Query read timeout and PostgreSQL 57014 to 503 DEPENDENCY_TIMEOUT without leaking secrets', async () => {
    for (const err of [
      new Error('Query read timeout postgresql://user:secret_pw@db:5432/fasalytics'),
      Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }),
    ]) {
      const { pool, client } = fakePool({
        onQuery(text) {
          if (text.includes('FROM data_sources')) throw err;
          return undefined;
        },
      });
      /** @type {any} */ (client).connectionParameters = { query_timeout: 5000 };
      const res = await request(appWith(pool)).get('/api/v1/sources');
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('DEPENDENCY_TIMEOUT');
      expect(JSON.stringify(res.body)).not.toMatch(/secret_pw|postgresql:\/\//);
      expect(/** @type {any} */ (client).connectionParameters.query_timeout).toBe(5000);
    }
  });

  it('restores query_timeout and issues ROLLBACK if SET LOCAL statement_timeout fails, and isolates concurrent clients', async () => {
    const failing = fakePool({
      onQuery(text) {
        if (text.startsWith('SET LOCAL statement_timeout')) {
          throw Object.assign(new Error('set failed'), { code: '57014' });
        }
        return undefined;
      },
    });
    /** @type {any} */ (failing.client).connectionParameters = { query_timeout: 5000 };
    const failedRes = await request(appWith(failing.pool)).get('/api/v1/sources');
    expect(failedRes.status).toBe(503);
    expect(failing.statements.map((s) => s.text)).toContain('ROLLBACK');
    expect(/** @type {any} */ (failing.client).connectionParameters.query_timeout).toBe(5000);
    expect(failing.client.release).toHaveBeenCalledTimes(1);

    // Concurrent /sources (20s timeout) and /states (default 5s timeout) use independent client instances.
    /** @type {Array<{ query_timeout: number }>} */
    const clients = [];
    /** @type {number[]} */
    const statesTimeouts = [];
    /** @type {number[]} */
    const sourcesTimeouts = [];
    /** @type {(() => void) | undefined} */
    let releaseSources;
    const sourcesGate = new Promise((r) => {
      releaseSources = () => r(undefined);
    });
    const concurrentPool = {
      connect: vi.fn(async () => {
        const connectionParameters = { query_timeout: 5000 };
        clients.push(connectionParameters);
        const c = {
          connectionParameters,
          query: vi.fn(async (/** @type {string} */ text) => {
            if (text.includes('FROM states s')) {
              statesTimeouts.push(connectionParameters.query_timeout);
              return { rows: FIXTURES['FROM states s']() };
            }
            if (text.includes('FROM data_sources')) {
              sourcesTimeouts.push(connectionParameters.query_timeout);
              await sourcesGate;
              return { rows: [] };
            }
            return { rows: [] };
          }),
          release: vi.fn(),
        };
        return c;
      }),
      end: vi.fn(),
      on: vi.fn(),
    };
    const app = appWith(concurrentPool);
    const pSources = request(app)
      .get('/api/v1/sources')
      .then((r) => r);
    await vi.waitFor(() => expect(sourcesTimeouts).toEqual([20000]));
    const statesRes = await request(app).get('/api/v1/states');
    expect(statesRes.status).toBe(200);
    expect(statesTimeouts).toEqual([5000]);
    releaseSources?.();
    const sourcesRes = await pSources;
    expect(sourcesRes.status).toBe(200);
    expect(clients.every((c) => c.query_timeout === 5000)).toBe(true);
  });
});

describe('GET /api/v1/markets search ranking and cursor safety', () => {
  it('ranks exact and prefix search queries via parameterized match_rank_state and validates q cursors', async () => {
    /** @type {Array<{ text: string, values: unknown[] }>} */
    const seen = [];
    const pool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async (/** @type {string} */ text, /** @type {unknown[]} */ values = []) => {
          seen.push({ text, values });
          if (!text.includes('FROM markets')) return { rows: [] };
          return {
            rows: [
              {
                id: ID(10),
                name: 'Agra',
                disambiguator: '',
                status: 'unverified',
                government_market_code: null,
                classification: null,
                state_id: ID(1),
                state_name: 'UTTAR PRADESH',
                district_id: ID(2),
                district_name: 'AGRA',
                match_rank_state: '0:UTTAR PRADESH',
              },
              {
                id: ID(11),
                name: 'Dhragradhra',
                disambiguator: '',
                status: 'unverified',
                government_market_code: null,
                classification: null,
                state_id: ID(3),
                state_name: 'GUJARAT',
                district_id: ID(4),
                district_name: 'SURENDRANAGAR',
                match_rank_state: '2:GUJARAT',
              },
            ],
          };
        }),
        release: vi.fn(),
      })),
      end: vi.fn(),
      on: vi.fn(),
    };
    const app = appWith(pool);
    const first = await request(app).get('/api/v1/markets?q=Agra&limit=1');
    expect(first.status).toBe(200);
    expect(first.body.data[0].name).toBe('Agra');
    expect(first.body.pagination.has_more).toBe(true);
    expect(decodeCursor(first.body.pagination.next_cursor)).toEqual([
      '0:UTTAR PRADESH',
      'Agra',
      ID(10),
    ]);
    const sqlCall = seen.find((s) => s.text.includes('FROM markets'));
    expect(sqlCall?.text).toMatch(/ORDER BY match_rank_state, m\.name, m\.id::text/);
    expect(sqlCall?.values).toEqual(['%agra%', 'agra', 'agra%', 2]);

    // Reject a non-search cursor reused when q is set.
    const badCursor = Buffer.from(JSON.stringify(['GUJARAT', 'Dhragradhra', ID(11)])).toString(
      'base64url',
    );
    const rejected = await request(app).get(`/api/v1/markets?q=Agra&cursor=${badCursor}`);
    expect(rejected.status).toBe(400);
  });
});

describe('GET /api/v1/mandi-prices/compare (Milestone 14.4)', () => {
  const C_POTATO = ID(50);
  const M1 = ID(201);
  const M2 = ID(202);
  const M3 = ID(203);

  /**
   * @param {{ commodity?: { id: string, name: string, commodity_group: string } | null, markets?: any[], latestRows?: any[], repSqlRows?: any[] }} [opts]
   */
  function comparePool({
    commodity = { id: C_POTATO, name: 'Potato', commodity_group: 'Vegetables' },
    markets = [
      {
        id: M1,
        name: 'Mandi One',
        market_status: 'unverified',
        disambiguator: '',
        state_id: ID(1),
        state_name: 'STATE A',
        district_id: ID(11),
        district_name: 'DIST A',
      },
      {
        id: M2,
        name: 'Mandi Two',
        market_status: 'unverified',
        disambiguator: '',
        state_id: ID(1),
        state_name: 'STATE A',
        district_id: ID(11),
        district_name: 'DIST A',
      },
    ],
    latestRows = [
      {
        market_id: M1,
        observed_date: '2026-12-23',
        price_currency: 'INR',
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
        is_historical_snapshot: false,
        source_code: 'ogd_mandi_daily_prices_api',
        observations_on_latest_date: 2,
      },
      {
        market_id: M2,
        observed_date: '2026-12-18',
        price_currency: 'INR',
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
        is_historical_snapshot: true,
        source_code: 'archive',
        observations_on_latest_date: 1,
      },
    ],
    repSqlRows = [
      {
        market_id: M1,
        observed_date: '2026-12-23',
        price_currency: 'INR',
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
        modals: [1800, 2200],
        mins: [1700, 2100],
        maxs: [1900, 2300],
        sql_daily_median: 2000,
      },
      {
        market_id: M2,
        observed_date: '2026-12-18',
        price_currency: 'INR',
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
        modals: [1800],
        mins: [1750],
        maxs: [1850],
        sql_daily_median: 1800,
      },
    ],
  } = {}) {
    return {
      connect: vi.fn(async () => ({
        query: vi.fn(async (sql) => {
          const text = String(sql);
          if (text.includes('FROM commodities')) return { rows: commodity ? [commodity] : [] };
          if (text.includes('FROM markets m')) return { rows: markets };
          if (text.includes('FROM unnest($2::uuid[]) AS u(market_id)')) return { rows: latestRows };
          if (text.includes('rep_latest_quotes')) return { rows: repSqlRows };
          return { rows: [] };
        }),
        release: vi.fn(),
      })),
      end: vi.fn(),
      on: vi.fn(),
    };
  }

  it('rejects <2, >5, duplicate, or invalid market UUIDs with 400 INVALID_PARAMETER', async () => {
    const app = appWith(comparePool());
    for (const q of [
      `commodity_id=${C_POTATO}&market_ids=${M1}`,
      `commodity_id=${C_POTATO}&market_ids=${M1},${M1}`,
      `commodity_id=${C_POTATO}&market_ids=not-a-uuid,${M2}`,
      `commodity_id=${C_POTATO}&market_ids=${M1},${M2},${M3},${ID(204)},${ID(205)},${ID(206)}`,
    ]) {
      const res = await request(app).get(`/api/v1/mandi-prices/compare?${q}`);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_PARAMETER');
    }
  });

  it('returns 404 when commodity or any market UUID does not exist', async () => {
    const appNoCrop = appWith(comparePool({ commodity: null }));
    expect(
      (
        await request(appNoCrop).get(
          `/api/v1/mandi-prices/compare?commodity_id=${C_POTATO}&market_ids=${M1},${M2}`,
        )
      ).status,
    ).toBe(404);

    const appMissingMkt = appWith(comparePool({ markets: [] }));
    expect(
      (
        await request(appMissingMkt).get(
          `/api/v1/mandi-prices/compare?commodity_id=${C_POTATO}&market_ids=${M1},${M2}`,
        )
      ).status,
    ).toBe(404);
  });

  it('returns unified medians, date mismatch >3d, >60d staleness, spread, and satisfies OpenAPI schema', async () => {
    const app = appWith(comparePool());
    const res = await request(app).get(
      `/api/v1/mandi-prices/compare?commodity_id=${C_POTATO}&market_ids=${M1},${M2}&as_of_date=2026-12-23`,
    );
    expect(res.status).toBe(200);
    expect(res.body.meta.is_live).toBe(false);
    expect(res.body.data.comparison.unit_compatible).toBe(true);
    expect(res.body.data.comparison.dates_differ_over_3d).toBe(true);
    expect(res.body.data.comparison.date_span_days).toBe(5);
    expect(res.body.data.comparison.price_spread_inr).toBe(200);
    expect(res.body.data.markets[0].latest_price.representative_modal_price).toBe(2000);
    expect(res.body.data.markets[0].latest_price.high_intraday_dispersion).toBe(true);
    expect(res.body.data.markets[1].latest_price.days_behind_newest).toBe(5);
    expect(
      validate(
        document.paths['/api/v1/mandi-prices/compare'].get.responses['200'].content[
          'application/json'
        ].schema,
        res.body,
      ),
    ).toEqual([]);
  });

  it('refuses cross-mandi spread calculation when units differ', async () => {
    const app = appWith(
      comparePool({
        latestRows: [
          {
            market_id: M1,
            observed_date: '2026-12-23',
            price_currency: 'INR',
            price_unit: 'quintal',
            unit_basis: 'source_stated',
            is_historical_snapshot: false,
            source_code: 's',
            observations_on_latest_date: 1,
          },
          {
            market_id: M2,
            observed_date: '2026-12-23',
            price_currency: 'INR',
            price_unit: 'kg',
            unit_basis: 'source_stated',
            is_historical_snapshot: false,
            source_code: 's',
            observations_on_latest_date: 1,
          },
        ],
        repSqlRows: [
          {
            market_id: M1,
            observed_date: '2026-12-23',
            price_currency: 'INR',
            price_unit: 'quintal',
            unit_basis: 'source_stated',
            modals: [2000],
            mins: [1900],
            maxs: [2100],
            sql_daily_median: 2000,
          },
          {
            market_id: M2,
            observed_date: '2026-12-23',
            price_currency: 'INR',
            price_unit: 'kg',
            unit_basis: 'source_stated',
            modals: [250],
            mins: [200],
            maxs: [300],
            sql_daily_median: 250,
          },
        ],
      }),
    );
    const res = await request(app).get(
      `/api/v1/mandi-prices/compare?commodity_id=${C_POTATO}&market_ids=${M1},${M2}`,
    );
    expect(res.status).toBe(200);
    expect(res.body.data.comparison.unit_compatible).toBe(false);
    expect(res.body.data.comparison.mixed_units).toBe(true);
    expect(res.body.data.comparison.price_spread_inr).toBeNull();
  });
});
