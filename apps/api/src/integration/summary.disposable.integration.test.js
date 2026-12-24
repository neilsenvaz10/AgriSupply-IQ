import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { createDatabasePool } from '../database/pool.js';
import { checkDisposable } from '../test/disposable.js';
import { testConfig } from '../test/helpers.js';
import { document, validate } from '../test/openapi.js';

/**
 * GET /api/v1/mandi-prices/summary and district_status filtering against a DISPOSABLE PostgreSQL
 * database seeded with SYNTHETIC rows. Never runs against development PostgreSQL.
 */

const guard = await checkDisposable();
if (!guard.ok) {
  // eslint-disable-next-line no-console -- a skipped suite must be visible in the test output
  console.warn(`Mandi summary disposable tests are SKIPPED: ${guard.reason}.`);
}

const sha = (/** @type {string} */ text) => createHash('sha256').update(text).digest('hex');
const tag = randomUUID().slice(0, 8);

/** @type {pg.Pool} */ let owner;
/** @type {import('../database/pool.js').DatabasePool} */ let database;
/** @type {import('express').Express} */ let app;
/** @type {Record<string, string>} */ const ids = {};
/** @type {string[]} */ const observationIds = [];
/** @type {string[]} */ const stateObservationIds = [];

const summary = (/** @type {string} */ query) =>
  request(app).get(`/api/v1/mandi-prices/summary?${query}`);
const prices = (/** @type {string} */ query) => request(app).get(`/api/v1/mandi-prices?${query}`);

/** Inserts one synthetic mandi observation as the owner and remembers its id. */
async function mandi(/** @type {Record<string, unknown>} */ row) {
  const full = {
    commodity_id: ids['C1'],
    variety_id: null,
    variety_label: null,
    grade: 'FAQ',
    min_price: 180,
    max_price: 220,
    modal_price: 200,
    is_historical_snapshot: true,
    price_currency: 'INR',
    price_unit: 'quintal',
    source_price_unit_label: null,
    unit_basis: 'assumed_from_documentation',
    source_id: ids['source'],
    source_file_id: ids['file'],
    ingestion_run_id: ids['run'],
    source_row_number: observationIds.length + 1,
    source_state_label: 'Synthetic State',
    source_district_label: 'synthetic district',
    source_market_label: 'Synthetic market',
    source_commodity_label: 'Synthetic crop',
    ...row,
  };
  full['source_record_key'] = `sum-rec-${tag}-${observationIds.length}`;
  full['record_fingerprint'] = sha(`sum-fp-${tag}-${observationIds.length}`);
  const columns = Object.keys(full);
  const result = await owner.query(
    `INSERT INTO mandi_observations (${columns.map((c) => `"${c}"`).join(', ')})
     VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`,
    columns.map((c) => full[c]),
  );
  observationIds.push(result.rows[0].id);
  return result.rows[0].id;
}

/** @param {string} sql @param {unknown[]} [values] */
async function one(sql, values = []) {
  return (await owner.query(sql, values)).rows[0];
}

describe.runIf(guard.ok)(
  'mandi price summary & district_status (disposable database, synthetic data)',
  () => {
    beforeAll(async () => {
      owner = new pg.Pool({ connectionString: process.env['DATABASE_MIGRATION_URL'], max: 2 });
      database = createDatabasePool(
        testConfig({
          databaseUrl: process.env['TEST_DATABASE_URL'] ?? null,
          databasePool: {
            max: 3,
            connectionTimeoutMs: 3000,
            idleTimeoutMs: 5000,
            queryTimeoutMs: 8000,
            healthTimeoutMs: 2000,
          },
        }),
      );
      app = createApp(testConfig({ databaseUrl: process.env['TEST_DATABASE_URL'] ?? null }), {
        pool: database.pool,
      });

      ids['S1'] = (
        await one(`INSERT INTO states (name, kind) VALUES ($1, 'state') RETURNING id`, [
          `ZZ Sum State One ${tag}`,
        ])
      ).id;
      ids['S2'] = (
        await one(`INSERT INTO states (name, kind) VALUES ($1, 'state') RETURNING id`, [
          `ZZ Sum State Two ${tag}`,
        ])
      ).id;
      ids['D1'] = (
        await one(`INSERT INTO districts (state_id, name) VALUES ($1, $2) RETURNING id`, [
          ids['S1'],
          `Sum District ${tag}`,
        ])
      ).id;

      const market = async (
        /** @type {string} */ key,
        /** @type {string} */ name,
        /** @type {string} */ state,
        /** @type {string | null} */ district,
      ) => {
        ids[key] = (
          await one(
            `INSERT INTO markets (state_id, district_id, name, disambiguator, status) VALUES ($1, $2, $3, $4, 'unverified') RETURNING id`,
            [state, district, `${name} ${tag}`, district ? '' : 'src-district:unresolved'],
          )
        ).id;
      };
      await market('M1', 'ZZ Sum Mkt Resolved', ids['S1'], ids['D1']);
      await market('M2', 'ZZ Sum Mkt Unresolved', ids['S1'], null);
      await market('M3', 'ZZ Sum Mkt Other State', ids['S2'], null);

      ids['C1'] = (
        await one(`INSERT INTO commodities (name) VALUES ($1) RETURNING id`, [`ZZ Sum Crop ${tag}`])
      ).id;
      ids['C2'] = (
        await one(`INSERT INTO commodities (name) VALUES ($1) RETURNING id`, [
          `ZZ Mixed Unit Crop ${tag}`,
        ])
      ).id;
      ids['C3'] = (
        await one(`INSERT INTO commodities (name) VALUES ($1) RETURNING id`, [
          `ZZ State Only Crop ${tag}`,
        ])
      ).id;
      ids['C4'] = (
        await one(`INSERT INTO commodities (name) VALUES ($1) RETURNING id`, [
          `ZZ Null Price Crop ${tag}`,
        ])
      ).id;

      ids['source'] = (
        await one(
          `INSERT INTO data_sources (code, name, source_type) VALUES ($1, $2, 'historical_file') RETURNING id`,
          [`zz_sum_${tag}`, `ZZ Summary Source ${tag}`],
        )
      ).id;
      ids['file'] = (
        await one(
          `INSERT INTO source_files (source_id, file_name, file_sha256, size_bytes) VALUES ($1, $2, $3, 1) RETURNING id`,
          [ids['source'], `zz-sum-${tag}.csv`, sha(`sum-file-${tag}`)],
        )
      ).id;
      ids['run'] = (
        await one(
          `INSERT INTO ingestion_runs (source_id, source_file_id, importer_name, importer_version) VALUES ($1, $2, 'test', '0.0.0') RETURNING id`,
          [ids['source'], ids['file']],
        )
      ).id;

      // C1 uniform unit observations (missing 2024-01-03 and 2024-01-04 intentionally)
      await mandi({
        market_id: ids['M1'],
        observed_date: '2024-01-02',
        min_price: 100,
        modal_price: 150,
        max_price: 200,
      });
      await mandi({
        market_id: ids['M2'],
        observed_date: '2024-01-02',
        min_price: 200,
        modal_price: 250,
        max_price: 300,
      });
      await mandi({
        market_id: ids['M1'],
        observed_date: '2024-01-05',
        min_price: 300,
        modal_price: 350,
        max_price: 450,
      });
      await mandi({
        market_id: ids['M3'],
        observed_date: '2024-01-06',
        min_price: 400,
        modal_price: 450,
        max_price: 500,
      });

      // C2 mixed unit bases/units
      await mandi({
        commodity_id: ids['C2'],
        market_id: ids['M1'],
        observed_date: '2024-02-01',
        min_price: 100,
        modal_price: 120,
        max_price: 140,
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
      });
      await mandi({
        commodity_id: ids['C2'],
        market_id: ids['M1'],
        observed_date: '2024-02-02',
        min_price: 50,
        modal_price: 60,
        max_price: 70,
        price_unit: 'unit',
        source_price_unit_label: 'Rs./Unit',
        unit_basis: 'source_stated',
      });

      // C4 rows where one day has only NULL prices (arrival-only) and another has NULL modal + priced row
      await mandi({
        commodity_id: ids['C4'],
        market_id: ids['M1'],
        observed_date: '2024-03-01',
        min_price: null,
        modal_price: null,
        max_price: null,
        arrival_quantity: 10,
        arrival_unit: 'tonne',
      });
      await mandi({
        commodity_id: ids['C4'],
        market_id: ids['M2'],
        observed_date: '2024-03-02',
        min_price: 350,
        modal_price: null,
        max_price: 450,
      });
      await mandi({
        commodity_id: ids['C4'],
        market_id: ids['M1'],
        observed_date: '2024-03-02',
        min_price: 400,
        modal_price: 500,
        max_price: 600,
      });

      // C3 state-level only (never returned in mandi summary)
      const st = await one(
        `INSERT INTO state_observations (state_id, commodity_id, observed_date, modal_price, price_currency, price_unit,
           source_price_unit_label, arrival_quantity, arrival_unit, source_id, source_file_id, ingestion_run_id,
           source_record_key, record_fingerprint)
         VALUES ($1, $2, '2024-01-04', 999, 'INR', 'quintal', 'Rs./Quintal', 1, 'tonne', $3, $4, $5, $6, $7) RETURNING id`,
        [
          ids['S1'],
          ids['C3'],
          ids['source'],
          ids['file'],
          ids['run'],
          `sum-state-${tag}`,
          sha(`sum-state-${tag}`),
        ],
      );
      stateObservationIds.push(st.id);
    }, 60_000);

    afterAll(async () => {
      if (owner) {
        await owner
          .query('DELETE FROM state_observations WHERE id = ANY($1::uuid[])', [stateObservationIds])
          .catch(() => undefined);
        await owner
          .query('DELETE FROM mandi_observations WHERE id = ANY($1::uuid[])', [observationIds])
          .catch(() => undefined);
        await owner
          .query('DELETE FROM ingestion_runs WHERE id = $1', [ids['run']])
          .catch(() => undefined);
        await owner
          .query('DELETE FROM source_files WHERE id = $1', [ids['file']])
          .catch(() => undefined);
        await owner
          .query('DELETE FROM data_sources WHERE id = $1', [ids['source']])
          .catch(() => undefined);
        await owner
          .query('DELETE FROM markets WHERE id = ANY($1::uuid[])', [
            [ids['M1'], ids['M2'], ids['M3']],
          ])
          .catch(() => undefined);
        await owner
          .query('DELETE FROM commodities WHERE id = ANY($1::uuid[])', [
            [ids['C1'], ids['C2'], ids['C3'], ids['C4']],
          ])
          .catch(() => undefined);
        await owner
          .query('DELETE FROM districts WHERE id = ANY($1::uuid[])', [[ids['D1']]])
          .catch(() => undefined);
        await owner
          .query('DELETE FROM states WHERE id = ANY($1::uuid[])', [[ids['S1'], ids['S2']]])
          .catch(() => undefined);
      }
      await database?.close();
      await owner?.end();
    }, 60_000);

    it('computes daily and overall SQL aggregates, preserves missing days, and conforms to OpenAPI', async () => {
      const res = await summary(`commodity_id=${ids['C1']}&from=2024-01-01&to=2024-01-10`);
      expect(res.status).toBe(200);
      const schema =
        document.paths['/api/v1/mandi-prices/summary'].get.responses['200'].content[
          'application/json'
        ].schema;
      expect(validate(schema, res.body)).toEqual([]);
      expect(res.body.meta.is_live).toBe(false);
      expect(res.body.data.summary).toMatchObject({
        observation_count: 4,
        market_count: 3,
        avg_modal_price: 300,
        min_price: 100,
        max_price: 500,
        representative_modal_price: 300,
        representative_min_price: 100,
        representative_max_price: 500,
        quote_count: 4,
        screened_outlier_count: 0,
        high_dispersion_days: 0,
        max_intraday_spread_pct: 0,
        high_intraday_dispersion: false,
        first_observed_date: '2024-01-02',
        last_observed_date: '2024-01-06',
        price_currency: 'INR',
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
        mixed_units: false,
        sources: [{ code: `zz_sum_${tag}`, name: `ZZ Summary Source ${tag}` }],
      });
      // Only dates with observations appear (2024-01-03 and 2024-01-04 are omitted, not interpolated)
      expect(res.body.data.series).toEqual([
        {
          observed_date: '2024-01-02',
          avg_modal_price: 200,
          min_price: 100,
          max_price: 300,
          observation_count: 2,
          market_count: 2,
          representative_modal_price: 200,
          quote_count: 2,
          screened_outlier_count: 0,
          spread_pct: 0,
          high_intraday_dispersion: false,
        },
        {
          observed_date: '2024-01-05',
          avg_modal_price: 350,
          min_price: 300,
          max_price: 450,
          observation_count: 1,
          market_count: 1,
          representative_modal_price: 350,
          quote_count: 1,
          screened_outlier_count: 0,
          spread_pct: 0,
          high_intraday_dispersion: false,
        },
        {
          observed_date: '2024-01-06',
          avg_modal_price: 450,
          min_price: 400,
          max_price: 500,
          observation_count: 1,
          market_count: 1,
          representative_modal_price: 450,
          quote_count: 1,
          screened_outlier_count: 0,
          spread_pct: 0,
          high_intraday_dispersion: false,
        },
      ]);
    });

    it('filters by state_id, market_id, and district_status on both /summary and /mandi-prices', async () => {
      const resolvedSum = await summary(
        `commodity_id=${ids['C1']}&state_id=${ids['S1']}&district_status=resolved&from=2024-01-01&to=2024-01-10`,
      );
      expect(resolvedSum.status).toBe(200);
      expect(resolvedSum.body.data.summary).toMatchObject({
        observation_count: 2,
        market_count: 1,
        avg_modal_price: 250,
        min_price: 100,
        max_price: 450,
      });

      const unresolvedSum = await summary(
        `commodity_id=${ids['C1']}&state_id=${ids['S1']}&district_status=unresolved&from=2024-01-01&to=2024-01-10`,
      );
      expect(unresolvedSum.status).toBe(200);
      expect(unresolvedSum.body.data.summary).toMatchObject({
        observation_count: 1,
        market_count: 1,
        avg_modal_price: 250,
        min_price: 200,
        max_price: 300,
      });

      const marketSum = await summary(
        `commodity_id=${ids['C1']}&market_id=${ids['M3']}&from=2024-01-01&to=2024-01-10`,
      );
      expect(marketSum.status).toBe(200);
      expect(marketSum.body.data.summary.observation_count).toBe(1);

      const resolvedRows = await prices(
        `commodity_id=${ids['C1']}&state_id=${ids['S1']}&district_status=resolved&from=2024-01-01&to=2024-01-10`,
      );
      expect(resolvedRows.status).toBe(200);
      expect(resolvedRows.body.data).toHaveLength(2);
      expect(resolvedRows.body.data.every((r) => r.market.district_status === 'resolved')).toBe(
        true,
      );

      const unresolvedRows = await prices(
        `commodity_id=${ids['C1']}&district_status=unresolved&from=2024-01-01&to=2024-01-10`,
      );
      expect(unresolvedRows.status).toBe(200);
      expect(unresolvedRows.body.data).toHaveLength(2);
      expect(unresolvedRows.body.data.every((r) => r.market.district_status === 'unresolved')).toBe(
        true,
      );
    });

    it('returns an explicit empty response for state-only commodities or empty windows', async () => {
      const stateOnly = await summary(`commodity_id=${ids['C3']}&from=2024-01-01&to=2024-01-10`);
      expect(stateOnly.status).toBe(200);
      expect(stateOnly.body.data.summary).toEqual({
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
      expect(stateOnly.body.data.series).toEqual([]);
    });

    it('refuses numeric aggregation when matching rows span multiple units or bases', async () => {
      const mixed = await summary(`commodity_id=${ids['C2']}&from=2024-02-01&to=2024-02-10`);
      expect(mixed.status).toBe(200);
      expect(mixed.body.data.summary).toMatchObject({
        observation_count: 2,
        market_count: 1,
        avg_modal_price: null,
        min_price: null,
        max_price: null,
        price_currency: null,
        price_unit: null,
        unit_basis: 'mixed',
        mixed_units: true,
      });
      expect(mixed.body.data.series).toHaveLength(2);
      expect(
        mixed.body.data.series.every(
          (p) => p.avg_modal_price === null && p.min_price === null && p.max_price === null,
        ),
      ).toBe(true);
    });

    it('excludes null prices from averages and min/max without distorting observation_count or coercing to zero', async () => {
      const res = await summary(`commodity_id=${ids['C4']}&from=2024-03-01&to=2024-03-05`);
      expect(res.status).toBe(200);
      expect(res.body.data.summary).toMatchObject({
        observation_count: 3,
        market_count: 2,
        avg_modal_price: 500,
        min_price: 350,
        max_price: 600,
        representative_modal_price: 500,
        representative_min_price: 400,
        representative_max_price: 600,
        quote_count: 1,
        screened_outlier_count: 0,
        high_dispersion_days: 0,
        max_intraday_spread_pct: 0,
        high_intraday_dispersion: false,
        price_currency: 'INR',
        price_unit: 'quintal',
        unit_basis: 'assumed_from_documentation',
        mixed_units: false,
      });
      expect(res.body.data.series).toEqual([
        {
          observed_date: '2024-03-01',
          avg_modal_price: null,
          min_price: null,
          max_price: null,
          observation_count: 1,
          market_count: 1,
          representative_modal_price: null,
          quote_count: 0,
          screened_outlier_count: 0,
          spread_pct: null,
          high_intraday_dispersion: false,
        },
        {
          observed_date: '2024-03-02',
          avg_modal_price: 500,
          min_price: 350,
          max_price: 600,
          observation_count: 2,
          market_count: 2,
          representative_modal_price: 500,
          quote_count: 1,
          screened_outlier_count: 0,
          spread_pct: 0,
          high_intraday_dispersion: false,
        },
      ]);
    });
  },
);
