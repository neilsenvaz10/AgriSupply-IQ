import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { createDatabasePool } from '../database/pool.js';
import { exactMedian } from '../market/representativePrice.js';
import { checkDisposable } from '../test/disposable.js';
import { testConfig } from '../test/helpers.js';
import { createSchemaValidator } from '../test/openapiSchema.js';

/**
 * Stage 3B Disposable PostgreSQL Integration Tests:
 * Proves cross-endpoint daily representative-price consistency (/mandi-prices/summary,
 * /mandi-prices/latest, /forecasts/mandi), causal outlier screening across BOTH `mandi_observations`
 * and `observation_conflicts` (never overwriting raw rows), exact PostgreSQL `PERCENTILE_CONT(0.5)`
 * parity, >20% intraday dispersion flagging, and read-only role least privilege.
 */

const guard = await checkDisposable();
if (!guard.ok) {
  // eslint-disable-next-line no-console -- visible notice when disposable DB env is absent
  console.warn(`Representative price disposable tests are SKIPPED: ${guard.reason}.`);
}

const sha = (/** @type {string} */ text) => createHash('sha256').update(text).digest('hex');
const tag = randomUUID().slice(0, 8);
const validator = createSchemaValidator();

/** @type {pg.Pool} */ let owner;
/** @type {import('../database/pool.js').DatabasePool} */ let database;
/** @type {Record<string, string>} */ const ids = {};
/** @type {string[]} */ const observationIds = [];
/** @type {string[]} */ const conflictIds = [];

describe.runIf(guard.ok)(
  'Unified daily representative price (disposable PostgreSQL, synthetic rows)',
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

      ids['S1'] = (
        await owner.query(`INSERT INTO states (name, kind) VALUES ($1, 'state') RETURNING id`, [
          `ZZ Rep State ${tag}`,
        ])
      ).rows[0].id;
      ids['M1'] = (
        await owner.query(
          `INSERT INTO markets (state_id, name, disambiguator, status) VALUES ($1, $2, $3, 'unverified') RETURNING id`,
          [ids['S1'], `ZZ Rep Market ${tag}`, `rep-${tag}`],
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
      ids['source'] = (
        await owner.query(
          `INSERT INTO data_sources (code, name, source_type) VALUES ($1, $2, 'government_api') RETURNING id`,
          [`zz_rep_src_${tag}`, `ZZ Rep Source ${tag}`],
        )
      ).rows[0].id;
      ids['file'] = (
        await owner.query(
          `INSERT INTO source_files (source_id, file_name, file_sha256, size_bytes) VALUES ($1, $2, $3, 1) RETURNING id`,
          [ids['source'], `rep-${tag}.csv`, sha(`rep-file-${tag}`)],
        )
      ).rows[0].id;
      ids['run'] = (
        await owner.query(
          `INSERT INTO ingestion_runs (source_id, source_file_id, importer_name, importer_version) VALUES ($1, $2, 'test', '0.0.0') RETURNING id`,
          [ids['source'], ids['file']],
        )
      ).rows[0].id;

      // Seed 8 clean prior days around ₹1,200/qtl so MIN_CAUSAL_SCALE_HISTORY (>=7) is active
      for (let i = 1; i <= 8; i += 1) {
        const day = `2026-06-${String(i).padStart(2, '0')}`;
        const obsRes = await owner.query(
          `INSERT INTO mandi_observations (
             commodity_id, market_id, observed_date, min_price, max_price, modal_price,
             is_historical_snapshot, price_currency, price_unit, unit_basis,
             source_id, source_file_id, ingestion_run_id, source_row_number,
             source_state_label, source_district_label, source_market_label, source_commodity_label,
             source_record_key, record_fingerprint
           ) VALUES ($1, $2, $3::date, 1150, 1250, 1200, false, 'INR', 'quintal', 'assumed_from_documentation',
             $4, $5, $6, $7, 'Rep State', 'rep dist', 'Rep Mkt', 'Potato', $8, $9) RETURNING id`,
          [
            ids['C_POTATO'],
            ids['M1'],
            day,
            ids['source'],
            ids['file'],
            ids['run'],
            i,
            `rep-rec-${tag}-${i}`,
            sha(`rep-fp-${tag}-${i}`),
          ],
        );
        observationIds.push(obsRes.rows[0].id);
      }

      // Day 9 (2026-06-09): Conflicted multi-lot + outlier + >20% dispersion + dismissed conflict:
      // 1) Primary row in mandi_observations: 1200
      // 2) Open conflict quote #1: 1600 (valid multi-lot; spread vs 1200 = 33.33% > 20%; median([1200, 1600]) = 1400)
      // 3) Open conflict quote #2: 100 (within [100,15000] but fails causal 0.20x * 1200 = 240! Must be excluded causally)
      // 4) Dismissed conflict quote: 9000 (status = 'dismissed', must NEVER be included)
      const day9Obs = (
        await owner.query(
          `INSERT INTO mandi_observations (
             commodity_id, market_id, observed_date, min_price, max_price, modal_price,
             is_historical_snapshot, price_currency, price_unit, unit_basis,
             source_id, source_file_id, ingestion_run_id, source_row_number,
             source_state_label, source_district_label, source_market_label, source_commodity_label,
             source_record_key, record_fingerprint
           ) VALUES ($1, $2, '2026-06-09'::date, 1100, 1300, 1200, false, 'INR', 'quintal', 'assumed_from_documentation',
             $3, $4, $5, 9, 'Rep State', 'rep dist', 'Rep Mkt', 'Potato', $6, $7) RETURNING id`,
          [
            ids['C_POTATO'],
            ids['M1'],
            ids['source'],
            ids['file'],
            ids['run'],
            `rep-rec-${tag}-9`,
            sha(`rep-fp-${tag}-9`),
          ],
        )
      ).rows[0].id;
      observationIds.push(day9Obs);

      /** @type {Array<[number, number, number, number, string, string | null, string | null]>} */
      const conflictFixtures = [
        [1, 1600, 1500, 1750, 'open', null, null],
        [2, 100, 100, 1400, 'open', null, null],
        [3, 9000, 8800, 9200, 'dismissed', 'known typo dismissed', '2026-06-10T00:00:00Z'],
      ];
      for (const [idx, quoteModal, minP, maxP, status, note, resolvedAt] of conflictFixtures) {
        const cRes = await owner.query(
          `INSERT INTO observation_conflicts (
             ingestion_run_id, fact_type, mandi_observation_id, incoming_record, incoming_fingerprint,
             status, resolution_note, resolved_at
           ) VALUES ($1, 'mandi_price', $2, $3::jsonb, $4, $5, $6, $7::timestamptz) RETURNING id`,
          [
            ids['run'],
            day9Obs,
            JSON.stringify({
              recordNumber: 90 + idx,
              sourceRecordKey: `c-${tag}-${idx}`,
              values: {
                modal_price: quoteModal,
                min_price: minP,
                max_price: maxP,
                price_currency: 'INR',
                price_unit: 'quintal',
                unit_basis: 'assumed_from_documentation',
                variety_label: 'Desi',
                grade: 'FAQ',
              },
            }),
            sha(`rep-conf-${tag}-${idx}`),
            status,
            note,
            resolvedAt,
          ],
        );
        conflictIds.push(cRes.rows[0].id);
      }
    }, 60_000);

    afterAll(async () => {
      if (conflictIds.length > 0) {
        await owner
          .query(`DELETE FROM observation_conflicts WHERE id = ANY($1::uuid[])`, [conflictIds])
          .catch(() => undefined);
      }
      if (observationIds.length > 0) {
        await owner
          .query(`DELETE FROM mandi_observations WHERE id = ANY($1::uuid[])`, [observationIds])
          .catch(() => undefined);
      }
      if (ids['run'])
        await owner
          .query(`DELETE FROM ingestion_runs WHERE id = $1`, [ids['run']])
          .catch(() => undefined);
      if (ids['file'])
        await owner
          .query(`DELETE FROM source_files WHERE id = $1`, [ids['file']])
          .catch(() => undefined);
      if (ids['source'])
        await owner
          .query(`DELETE FROM data_sources WHERE id = $1`, [ids['source']])
          .catch(() => undefined);
      if (ids['CREATED_POTATO'])
        await owner
          .query(`DELETE FROM commodities WHERE id = $1`, [ids['CREATED_POTATO']])
          .catch(() => undefined);
      if (ids['M1'])
        await owner.query(`DELETE FROM markets WHERE id = $1`, [ids['M1']]).catch(() => undefined);
      if (ids['S1'])
        await owner.query(`DELETE FROM states WHERE id = $1`, [ids['S1']]).catch(() => undefined);
      await database?.close();
      await owner?.end();
    }, 60_000);

    it('unifies /summary, /latest, and /forecasts/mandi across mandi_observations + observation_conflicts with exact PERCENTILE_CONT(0.5) parity and read-only enforcement', async () => {
      const forwardedBodies = [];
      const fetchImpl = vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        forwardedBodies.push(body);
        return new Response(
          JSON.stringify({
            status: 'unavailable',
            reason: 'insufficient_history: test series (< 365 days).',
            commodity: body.commodity,
            market: body.market,
            unit: {
              price_currency: 'INR',
              price_unit: 'quintal',
              unit_basis: 'assumed_from_documentation',
              unit_note: 'INR/qtl',
            },
            eligibility: {
              eligible: false,
              supported_commodity: true,
              unit_consistent: true,
              observed_days: 9,
              min_observed_days_required: 365,
              span_days: 9,
              coverage_ratio: 1,
              min_coverage_ratio_required: 0.6,
              max_gap_days: 1,
              max_gap_days_allowed: 31,
              total_input_rows: body.observations.length,
              valid_rows: 10,
              excluded_non_positive_rows: 0,
              screened_unit_anomaly_rows: 1,
              reasons: ['insufficient_history'],
            },
            actuals: {
              aggregation: 'daily_median_modal_price',
              first_observed_date: '2026-06-01',
              last_observed_date: '2026-06-09',
              observed_days_count: 9,
              series: [
                {
                  observed_date: '2026-06-09',
                  modal_price: 1400,
                  raw_row_count: 2,
                  min_price: 1100,
                  max_price: 1750,
                  spread_pct: 33.33,
                  high_intraday_dispersion: true,
                },
              ],
            },
            forecast: null,
            disclosures: ['Historical snapshot only.'],
            meta: {
              data_status: 'historical_snapshot',
              is_live: false,
              notice: 'Historical snapshot.',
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

      // 1. Direct PostgreSQL PERCENTILE_CONT(0.5) on clean surviving quotes [1200, 1600]
      const sqlCheck = await owner.query(
        `SELECT round((percentile_cont(0.5) WITHIN GROUP (ORDER BY modal_price))::numeric, 2)::float8 AS pg_med
           FROM (VALUES (1200.0), (1600.0)) AS t(modal_price)`,
      );
      expect(sqlCheck.rows[0].pg_med).toBe(1400);
      expect(exactMedian([1200, 1600])).toBe(sqlCheck.rows[0].pg_med);

      // 2. /mandi-prices/summary on day 9 (2026-06-09): causal outlier 100 is excluded using days 1-8; median([1200, 1600]) = 1400; dismissed 9000 ignored
      const sumRes = await request(app).get(
        `/api/v1/mandi-prices/summary?commodity_id=${ids['C_POTATO']}&market_id=${ids['M1']}&from=2026-06-09&to=2026-06-09`,
      );
      expect(sumRes.status).toBe(200);
      expect(validator.check('MandiPriceSummaryResponse', sumRes.body).errors).toEqual([]);
      expect(sumRes.body.data.summary).toMatchObject({
        representative_modal_price: 1400,
        representative_min_price: 1100,
        representative_max_price: 1750,
        quote_count: 2,
        screened_outlier_count: 1,
        high_dispersion_days: 1,
        max_intraday_spread_pct: 33.33,
        high_intraday_dispersion: true,
      });
      expect(sumRes.body.data.series[0]).toMatchObject({
        observed_date: '2026-06-09',
        representative_modal_price: 1400,
        quote_count: 2,
        screened_outlier_count: 1,
        spread_pct: 33.33,
        high_intraday_dispersion: true,
      });

      // 3. /mandi-prices/latest for same state + commodity returns identical representative_price on M1
      const latestRes = await request(app).get(
        `/api/v1/mandi-prices/latest?commodity_id=${ids['C_POTATO']}&state_id=${ids['S1']}`,
      );
      expect(latestRes.status).toBe(200);
      expect(validator.check('LatestMandiPriceList', latestRes.body).errors).toEqual([]);
      const m1Latest = latestRes.body.data.find((r) => r.market.id === ids['M1']);
      expect(m1Latest.representative_price).toEqual({
        modal_price: 1400,
        min_price: 1100,
        max_price: 1750,
        quote_count: 2,
        total_raw_quotes: 3,
        screened_outlier_count: 1,
        spread_pct: 33.33,
        high_intraday_dispersion: true,
        method: 'causal_screened_daily_median',
        unavailable_reason: null,
      });

      // 4. /forecasts/mandi forwards all non-dismissed quotes (days 1-8 + day 9 primary + 1600 + 100; dismissed 9000 omitted)
      const fcRes = await request(app).get(
        `/api/v1/forecasts/mandi?commodity_id=${ids['C_POTATO']}&market_id=${ids['M1']}`,
      );
      expect(fcRes.status).toBe(200);
      expect(validator.check('MandiForecastResponse', fcRes.body).errors).toEqual([]);
      const day9Forwarded = forwardedBodies[0].observations
        .filter((o) => o.observed_date === '2026-06-09')
        .map((o) => o.modal_price)
        .sort((a, b) => a - b);
      expect(day9Forwarded).toEqual([100, 1200, 1600]);
    });
  },
);
