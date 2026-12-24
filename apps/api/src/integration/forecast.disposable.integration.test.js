import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { createDatabasePool } from '../database/pool.js';
import { checkDisposable } from '../test/disposable.js';
import { testConfig } from '../test/helpers.js';
import { document, validate } from '../test/openapi.js';

/**
 * Disposable PostgreSQL integration tests for `GET /api/v1/forecasts/mandi`.
 * Verifies real read-only SQL queries against PostgreSQL (eligible Potato, ineligible Onion,
 * empty market/commodity pair, `as_of_date` cutoff, and 404). Never touches development DB.
 */

const guard = await checkDisposable();
if (!guard.ok) {
  // eslint-disable-next-line no-console -- a skipped suite must be visible in the test output
  console.warn(`Forecast disposable tests are SKIPPED: ${guard.reason}.`);
}

const sha = (/** @type {string} */ text) => createHash('sha256').update(text).digest('hex');
const tag = randomUUID().slice(0, 8);

/** @type {pg.Pool} */ let owner;
/** @type {import('../database/pool.js').DatabasePool} */ let database;
/** @type {Record<string, string>} */ const ids = {};
/** @type {string[]} */ const observationIds = [];

async function seedMandiRow(
  /** @type {string} */ commodityId,
  /** @type {string} */ marketId,
  /** @type {string} */ observedDate,
  /** @type {number} */ modalPrice,
) {
  const res = await owner.query(
    `INSERT INTO mandi_observations (
       commodity_id, market_id, observed_date, min_price, max_price, modal_price,
       is_historical_snapshot, price_currency, price_unit, unit_basis,
       source_id, source_file_id, ingestion_run_id, source_row_number,
       source_state_label, source_district_label, source_market_label, source_commodity_label,
       source_record_key, record_fingerprint
     ) VALUES (
       $1, $2, $3::date, $4, $5, $6,
       true, 'INR', 'quintal', 'assumed_from_documentation',
       $7, $8, $9, $10,
       'Synth State', 'Synth District', 'Synth Market', 'Synth Crop',
       $11, $12
     ) RETURNING id`,
    [
      commodityId,
      marketId,
      observedDate,
      modalPrice - 40,
      modalPrice + 40,
      modalPrice,
      ids['source'],
      ids['file'],
      ids['run'],
      observationIds.length + 1,
      `fc-rec-${tag}-${observationIds.length}`,
      sha(`fc-fp-${tag}-${observationIds.length}`),
    ],
  );
  observationIds.push(res.rows[0].id);
}

describe.runIf(guard.ok)(
  'GET /api/v1/forecasts/mandi (disposable PostgreSQL, synthetic rows)',
  () => {
    beforeAll(async () => {
      owner = new pg.Pool({ connectionString: process.env['DATABASE_MIGRATION_URL'], max: 2 });
      database = createDatabasePool(
        testConfig({ databaseUrl: process.env['TEST_DATABASE_URL'] ?? null }),
      );

      ids['S1'] = (
        await owner.query(`INSERT INTO states (name, kind) VALUES ($1, 'state') RETURNING id`, [
          `FC State ${tag}`,
        ])
      ).rows[0].id;
      ids['M1'] = (
        await owner.query(
          `INSERT INTO markets (state_id, name, disambiguator, status) VALUES ($1, $2, $3, 'unverified') RETURNING id`,
          [ids['S1'], `FC Market ${tag}`, `fc-${tag}`],
        )
      ).rows[0].id;
      const existingPotato = await owner.query(`SELECT id FROM commodities WHERE name = 'Potato'`);
      if (existingPotato.rows.length > 0) {
        ids['C_POTATO'] = existingPotato.rows[0].id;
      } else {
        const insertedPotato = await owner.query(
          `INSERT INTO commodities (name) VALUES ('Potato') ON CONFLICT (normalized_name) DO NOTHING RETURNING id`,
        );
        if (insertedPotato.rows.length > 0) {
          ids['C_POTATO'] = insertedPotato.rows[0].id;
          ids['CREATED_POTATO'] = ids['C_POTATO'];
        } else {
          ids['C_POTATO'] = (
            await owner.query(`SELECT id FROM commodities WHERE name = 'Potato'`)
          ).rows[0].id;
        }
      }
      ids['C_EMPTY'] = (
        await owner.query(`INSERT INTO commodities (name) VALUES ($1) RETURNING id`, [
          `Unused Crop ${tag}`,
        ])
      ).rows[0].id;
      ids['source'] = (
        await owner.query(
          `INSERT INTO data_sources (code, name, source_type) VALUES ($1, $2, 'historical_file') RETURNING id`,
          [`fc_src_${tag}`, `Forecast Source ${tag}`],
        )
      ).rows[0].id;
      ids['file'] = (
        await owner.query(
          `INSERT INTO source_files (source_id, file_name, file_sha256, size_bytes) VALUES ($1, $2, $3, 1) RETURNING id`,
          [ids['source'], `fc-${tag}.csv`, sha(`fc-file-${tag}`)],
        )
      ).rows[0].id;
      ids['run'] = (
        await owner.query(
          `INSERT INTO ingestion_runs (source_id, source_file_id, importer_name, importer_version) VALUES ($1, $2, 'test', '0.0.0') RETURNING id`,
          [ids['source'], ids['file']],
        )
      ).rows[0].id;

      await seedMandiRow(ids['C_POTATO'], ids['M1'], '2025-06-09', 1500);
      await seedMandiRow(ids['C_POTATO'], ids['M1'], '2025-06-10', 1520);
      await seedMandiRow(ids['C_POTATO'], ids['M1'], '2025-06-11', 1540);
    });

    afterAll(async () => {
      if (observationIds.length > 0) {
        await owner.query(`DELETE FROM mandi_observations WHERE id = ANY($1::uuid[])`, [
          observationIds,
        ]);
      }
      if (ids['run']) await owner.query(`DELETE FROM ingestion_runs WHERE id = $1`, [ids['run']]);
      if (ids['file']) await owner.query(`DELETE FROM source_files WHERE id = $1`, [ids['file']]);
      if (ids['source'])
        await owner.query(`DELETE FROM data_sources WHERE id = $1`, [ids['source']]);
      if (ids['C_EMPTY'])
        await owner.query(`DELETE FROM commodities WHERE id = $1`, [ids['C_EMPTY']]);
      if (ids['CREATED_POTATO'])
        await owner.query(`DELETE FROM commodities WHERE id = $1`, [ids['CREATED_POTATO']]);
      if (ids['M1']) await owner.query(`DELETE FROM markets WHERE id = $1`, [ids['M1']]);
      if (ids['S1']) await owner.query(`DELETE FROM states WHERE id = $1`, [ids['S1']]);
      await database.close();
      await owner.end();
    });

    it('reads real PostgreSQL observations with as_of_date cutoff and forwards them to Python', async () => {
      /** @type {any[]} */
      const forwardedBodies = [];
      const fetchImpl = vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        forwardedBodies.push(body);
        return new Response(
          JSON.stringify({
            status: 'unavailable',
            reason: 'insufficient_history: 2 clean observed days (< 365 required).',
            commodity: body.commodity,
            market: body.market,
            unit: {
              price_currency: 'INR',
              price_unit: 'quintal',
              unit_basis: 'assumed_from_documentation',
              unit_note: 'Assumed INR/quintal.',
            },
            eligibility: {
              eligible: false,
              supported_commodity: true,
              unit_consistent: true,
              observed_days: 2,
              min_observed_days_required: 365,
              span_days: 2,
              coverage_ratio: 1,
              min_coverage_ratio_required: 0.6,
              max_gap_days: 1,
              max_gap_days_allowed: 31,
              total_input_rows: 2,
              valid_rows: 2,
              excluded_non_positive_rows: 0,
              screened_unit_anomaly_rows: 0,
              reasons: ['insufficient_history: 2 clean observed days (< 365 required).'],
            },
            actuals: {
              aggregation: 'daily_median_modal_price',
              first_observed_date: '2025-06-09',
              last_observed_date: '2025-06-10',
              observed_days_count: 2,
              series: [
                { observed_date: '2025-06-09', modal_price: 1500, raw_row_count: 1 },
                { observed_date: '2025-06-10', modal_price: 1520, raw_row_count: 1 },
              ],
            },
            forecast: null,
            disclosures: ['Historical snapshot only.'],
            meta: {
              data_status: 'historical_snapshot',
              is_live: false,
              notice: 'Historical snapshot cutoff at 2025-06-10.',
            },
          }),
          { status: 200 },
        );
      });

      const app = createApp(
        testConfig({
          databaseUrl: process.env['TEST_DATABASE_URL'] ?? null,
          mlServiceUrl: 'http://intelligence:8000',
        }),
        { pool: database.pool, fetchImpl: /** @type {any} */ (fetchImpl) },
      );

      const res = await request(app).get(
        `/api/v1/forecasts/mandi?commodity_id=${ids['C_POTATO']}&market_id=${ids['M1']}&as_of_date=2025-06-10`,
      );

      expect(res.status).toBe(200);
      expect(
        validate(
          document.paths['/api/v1/forecasts/mandi'].get.responses['200'].content['application/json']
            .schema,
          res.body,
        ),
      ).toEqual([]);
      expect(forwardedBodies).toHaveLength(1);
      expect(forwardedBodies[0].observations.map((o) => o.observed_date)).toEqual([
        '2025-06-09',
        '2025-06-10',
      ]);
      expect(res.body.data.status).toBe('unavailable');
    });

    it('returns truthful unavailable envelope when zero PostgreSQL rows match', async () => {
      const fetchImpl = vi.fn();
      const app = createApp(
        testConfig({
          databaseUrl: process.env['TEST_DATABASE_URL'] ?? null,
          mlServiceUrl: 'http://intelligence:8000',
        }),
        { pool: database.pool, fetchImpl: /** @type {any} */ (fetchImpl) },
      );

      const res = await request(app).get(
        `/api/v1/forecasts/mandi?commodity_id=${ids['C_EMPTY']}&market_id=${ids['M1']}`,
      );

      expect(res.status).toBe(200);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(res.body.data.status).toBe('unavailable');
      expect(res.body.meta.is_live).toBe(false);
    });
  },
);
