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
 * GET /api/v1/sources against a DISPOSABLE PostgreSQL database seeded with SYNTHETIC provenance rows
 * (cold query, empty source, multiple runs, and credential non-exposure). Never runs against dev.
 */

const guard = await checkDisposable();
if (!guard.ok) {
  // eslint-disable-next-line no-console -- a skipped suite must be visible in the test output
  console.warn(`Sources disposable tests are SKIPPED: ${guard.reason}.`);
}

const sha = (/** @type {string} */ text) => createHash('sha256').update(text).digest('hex');
const tag = randomUUID().slice(0, 8);

/** @type {pg.Pool} */ let owner;
/** @type {import('../database/pool.js').DatabasePool} */ let database;
/** @type {import('express').Express} */ let app;
/** @type {Record<string, string>} */ const ids = {};

describe.runIf(guard.ok)(
  '/api/v1/sources provenance & timeout readiness (disposable database)',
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
            // Deliberately keep default 5000ms pool queryTimeoutMs to verify AGGREGATE_TIMEOUT_MS
            // overrides both server statement_timeout and pg client query_timeout safely.
            queryTimeoutMs: 5000,
            healthTimeoutMs: 2000,
          },
        }),
      );
      app = createApp(testConfig({ databaseUrl: process.env['TEST_DATABASE_URL'] ?? null }), {
        pool: database.pool,
      });

      ids['S'] = (
        await owner.query(`INSERT INTO states (name, kind) VALUES ($1, 'state') RETURNING id`, [
          `ZZ Src State ${tag}`,
        ])
      ).rows[0].id;
      ids['C'] = (
        await owner.query(`INSERT INTO commodities (name) VALUES ($1) RETURNING id`, [
          `ZZ Src Crop ${tag}`,
        ])
      ).rows[0].id;
      ids['M'] = (
        await owner.query(
          `INSERT INTO markets (state_id, district_id, name, disambiguator, status) VALUES ($1, NULL, $2, 'src-district:synthetic', 'unverified') RETURNING id`,
          [ids['S'], `ZZ Src Market ${tag}`],
        )
      ).rows[0].id;

      ids['srcPopulated'] = (
        await owner.query(
          `INSERT INTO data_sources (code, name, source_type, publisher, endpoint_reference)
           VALUES ($1, $2, 'government_api', 'MoAFW', 'https://api.data.gov.in/resource/9ef84268-d588-465a-a308-a864a43d0070')
           RETURNING id`,
          [`zz_src_populated_${tag}`, `ZZ Populated Source ${tag}`],
        )
      ).rows[0].id;
      ids['srcEmpty'] = (
        await owner.query(
          `INSERT INTO data_sources (code, name, source_type, publisher)
           VALUES ($1, $2, 'government_api', 'MoAFW') RETURNING id`,
          [`zz_src_empty_${tag}`, `ZZ Empty Source ${tag}`],
        )
      ).rows[0].id;

      ids['file'] = (
        await owner.query(
          `INSERT INTO source_files (source_id, file_name, file_sha256, size_bytes) VALUES ($1, $2, $3, 512) RETURNING id`,
          [ids['srcPopulated'], `zz-src-${tag}.json`, sha(`src-file-${tag}`)],
        )
      ).rows[0].id;

      ids['run1'] = (
        await owner.query(
          `INSERT INTO ingestion_runs (source_id, source_file_id, status, importer_name, importer_version, started_at, finished_at, rows_read, rows_loaded, rows_exact_duplicate, rows_conflicting, rows_rejected)
           VALUES ($1, $2, 'failed', 'test-importer', '1.0.0', '2026-10-01T10:00:00Z', '2026-10-01T10:01:00Z', 1, 1, 0, 0, 0) RETURNING id`,
          [ids['srcPopulated'], ids['file']],
        )
      ).rows[0].id;
      ids['run2'] = (
        await owner.query(
          `INSERT INTO ingestion_runs (source_id, source_file_id, status, importer_name, importer_version, started_at, finished_at, rows_read, rows_loaded, rows_exact_duplicate, rows_conflicting, rows_rejected)
           VALUES ($1, $2, 'succeeded_with_rejections', 'test-importer', '1.0.0', '2026-10-01T10:02:00Z', '2026-10-01T10:03:00Z', 2, 1, 0, 0, 1) RETURNING id`,
          [ids['srcPopulated'], ids['file']],
        )
      ).rows[0].id;
      ids['run3'] = (
        await owner.query(
          `INSERT INTO ingestion_runs (source_id, source_file_id, status, importer_name, importer_version, started_at, finished_at, rows_read, rows_loaded, rows_exact_duplicate, rows_conflicting, rows_rejected)
           VALUES ($1, $2, 'succeeded', 'test-importer', '1.0.0', '2026-10-02T10:00:00Z', '2026-10-02T10:01:00Z', 2, 0, 2, 0, 0) RETURNING id`,
          [ids['srcPopulated'], ids['file']],
        )
      ).rows[0].id;

      await owner.query(
        `INSERT INTO mandi_observations (market_id, commodity_id, observed_date, min_price, max_price, modal_price, price_currency, price_unit, unit_basis,
           source_id, source_file_id, ingestion_run_id, source_record_key, source_row_number, record_fingerprint, is_historical_snapshot)
         VALUES
           ($1, $2, '2024-05-01', 1000, 1200, 1100, 'INR', 'quintal', 'assumed_from_documentation', $3, $4, $5, $6, 1, $7, false),
           ($1, $2, '2024-05-03', 1050, 1250, 1150, 'INR', 'quintal', 'assumed_from_documentation', $3, $4, $8, $9, 2, $10, false)`,
        [
          ids['M'],
          ids['C'],
          ids['srcPopulated'],
          ids['file'],
          ids['run1'],
          `k1-${tag}`,
          sha(`fp1-${tag}`),
          ids['run2'],
          `k2-${tag}`,
          sha(`fp2-${tag}`),
        ],
      );
    }, 60_000);

    afterAll(async () => {
      if (owner) {
        await owner
          .query('DELETE FROM mandi_observations WHERE source_id = $1', [ids['srcPopulated']])
          .catch(() => undefined);
        await owner
          .query('DELETE FROM ingestion_runs WHERE source_id = $1', [ids['srcPopulated']])
          .catch(() => undefined);
        await owner
          .query('DELETE FROM source_files WHERE id = $1', [ids['file']])
          .catch(() => undefined);
        await owner
          .query('DELETE FROM data_sources WHERE id = ANY($1::uuid[])', [
            [ids['srcPopulated'], ids['srcEmpty']],
          ])
          .catch(() => undefined);
        await owner.query('DELETE FROM markets WHERE id = $1', [ids['M']]).catch(() => undefined);
        await owner
          .query('DELETE FROM commodities WHERE id = $1', [ids['C']])
          .catch(() => undefined);
        await owner.query('DELETE FROM states WHERE id = $1', [ids['S']]).catch(() => undefined);
      }
      await database?.close();
      await owner?.end();
    }, 60_000);

    it('returns cold sources provenance with multi-run initial_load, empty source shape, OpenAPI compliance, and zero secrets', async () => {
      const res = await request(app).get('/api/v1/sources');
      expect(res.status).toBe(200);
      const schema =
        document.paths['/api/v1/sources'].get.responses['200'].content['application/json'].schema;
      expect(validate(schema, res.body)).toEqual([]);

      const byCode = Object.fromEntries(res.body.data.map((/** @type {any} */ s) => [s.code, s]));
      expect(byCode[`zz_src_populated_${tag}`]).toMatchObject({
        granularity: 'mandi_daily',
        runs_total: 3,
        last_completed_run_at: '2026-10-02T10:01:00.000Z',
        initial_load: {
          rows_read: 3,
          accepted: 2,
          quarantined: 1,
        },
        observations: {
          count: 2,
          first_date: '2024-05-01',
          last_date: '2024-05-03',
        },
      });
      expect(byCode[`zz_src_empty_${tag}`]).toMatchObject({
        granularity: null,
        files: [],
        initial_load: null,
        runs_total: 0,
        last_completed_run_at: null,
        observations: null,
        assumptions: [],
      });
      expect(res.body.meta.is_live).toBe(false);
      expect(res.body.meta.freshness.tier).toBe('stale_api_updates');
      expect(res.body.meta.freshness.has_fresh_updates).toBe(false);
      expect(JSON.stringify(res.body)).not.toMatch(/api-key=|password=|postgresql:\/\//i);
    });
  },
);
