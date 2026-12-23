import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { classifyMandiFreshness, daysSinceIsoDate } from './policy.js';
import { testConfig } from '../test/helpers.js';
import { document, validate } from '../test/openapi.js';

describe('classifyMandiFreshness', () => {
  const fixedNow = new Date('2026-12-22T10:00:00Z');

  it('computes calendar day age cleanly and rejects invalid dates', () => {
    expect(daysSinceIsoDate('2026-12-20', fixedNow)).toBe(2);
    expect(daysSinceIsoDate('2026-12-22', fixedNow)).toBe(0);
    expect(daysSinceIsoDate('not-a-date', fixedNow)).toBeNull();
  });

  it('reports historical_archive_only when no verified API batches are loaded', () => {
    const f = classifyMandiFreshness({
      hasApiUpdates: false,
      latestHistoricalDate: '2025-06-11',
      latestApiDate: null,
      lastApiImportAt: null,
      now: fixedNow,
    });
    expect(f).toMatchObject({
      tier: 'historical_archive_only',
      is_live: false,
      has_verified_api_updates: false,
      has_fresh_updates: false,
      historical_last_date: '2025-06-11',
      api_last_date: null,
      api_age_days: null,
      last_api_import_at: null,
    });
  });

  it('reports fresh_api_updates (still is_live: false) when verified OGD batch is within threshold', () => {
    const f = classifyMandiFreshness({
      hasApiUpdates: true,
      latestHistoricalDate: '2025-06-11',
      latestApiDate: '2026-12-21',
      lastApiImportAt: '2026-12-22T06:00:00.000Z',
      now: fixedNow,
      staleAfterDays: 7,
    });
    expect(f).toMatchObject({
      tier: 'fresh_api_updates',
      is_live: false,
      has_verified_api_updates: true,
      has_fresh_updates: true,
      historical_last_date: '2025-06-11',
      api_last_date: '2026-12-21',
      api_age_days: 1,
      last_api_import_at: '2026-12-22T06:00:00.000Z',
    });
  });

  it('reports stale_api_updates and refuses has_fresh_updates when API records are old', () => {
    const f = classifyMandiFreshness({
      hasApiUpdates: true,
      latestHistoricalDate: '2025-06-11',
      latestApiDate: '2026-12-01',
      lastApiImportAt: '2026-12-02T06:00:00.000Z',
      now: fixedNow,
      staleAfterDays: 7,
    });
    expect(f).toMatchObject({
      tier: 'stale_api_updates',
      is_live: false,
      has_verified_api_updates: true,
      has_fresh_updates: false,
      api_age_days: 21,
    });
  });
});

describe('/api/v1/coverage and /api/v1/sources freshness & publication provenance', () => {
  it('exposes dataset_version and period bounds in /sources and freshness in /coverage', async () => {
    const S_HIST = '00000000-0000-4000-8000-000000000010';
    const S_OGD = '00000000-0000-4000-8000-000000000020';
    const F_OGD = '00000000-0000-4000-8000-000000000030';
    const todayIso = new Date().toISOString().slice(0, 10);

    const pool = {
      connect: vi.fn(async () => ({
        query: vi.fn(async (/** @type {string} */ text) => {
          if (/^(BEGIN|ROLLBACK|SET LOCAL)/.test(text)) return { rows: [] };
          if (text.includes('FROM data_sources ORDER BY code')) {
            return {
              rows: [
                {
                  id: S_HIST,
                  code: 'mandi_daily_prices_historical',
                  name: 'Historical CSV',
                  source_type: 'historical_file',
                  publisher: null,
                  description: null,
                },
                {
                  id: S_OGD,
                  code: 'ogd_mandi_daily_prices_api',
                  name: 'OGD Daily Mandi API',
                  source_type: 'government_api',
                  publisher: 'MoAFW',
                  description: 'Official OGD feed',
                },
              ],
            };
          }
          if (text.includes('FROM source_files')) {
            return {
              rows: [
                {
                  id: F_OGD,
                  source_id: S_OGD,
                  file_name: 'ogd-9ef84268-abc.csv',
                  file_sha256: 'b'.repeat(64),
                  size_bytes: '4096',
                  dataset_version: '2026-12-22T06:00:00.000Z',
                  reported_period_start: todayIso,
                  reported_period_end: todayIso,
                  registered_at: '2026-12-22T06:05:00.000Z',
                },
              ],
            };
          }
          if (text.includes('FROM ingestion_runs ORDER BY')) {
            return {
              rows: [
                {
                  id: '00000000-0000-4000-8000-000000000040',
                  source_id: S_OGD,
                  source_file_id: F_OGD,
                  status: 'succeeded',
                  importer_name: 'fasalytics-historical-importer',
                  importer_version: '2.2.1',
                  started_at: '2026-12-22T06:05:00.000Z',
                  finished_at: '2026-12-22T06:06:00.000Z',
                  rows_read: '5',
                  rows_loaded: '5',
                  rows_exact_duplicate: '0',
                  rows_conflicting: '0',
                  rows_rejected: '0',
                },
              ],
            };
          }
          if (text.includes('FROM source_assumptions')) return { rows: [] };
          if (text.includes("UNION ALL SELECT source_id, 'state_daily'")) {
            return {
              rows: [
                {
                  source_id: S_HIST,
                  granularity: 'mandi_daily',
                  n: 100,
                  first: '2023-06-06',
                  last: '2025-06-11',
                },
                {
                  source_id: S_OGD,
                  granularity: 'mandi_daily',
                  n: 5,
                  first: todayIso,
                  last: todayIso,
                },
              ],
            };
          }
          if (text.includes('count(DISTINCT market_id)::int AS markets')) {
            return {
              rows: [
                {
                  n: 105,
                  first: '2023-06-06',
                  last: todayIso,
                  markets: 2,
                  states: 1,
                  commodities: 1,
                },
              ],
            };
          }
          if (text.includes('FROM state_observations')) {
            return { rows: [{ n: 0, first: null, last: null, states: 0, commodities: 0 }] };
          }
          if (text.includes('FROM national_monthly_prices')) {
            return { rows: [{ n: 0, first: null, last: null, commodities: 0 }] };
          }
          if (text.includes('FROM wpi_observations')) {
            return { rows: [{ n: 0, first: null, last: null, series: 0 }] };
          }
          if (text.includes('AS markets_unverified')) {
            return {
              rows: [
                {
                  states: 36,
                  districts: 700,
                  markets: 2,
                  markets_unverified: 2,
                  markets_unresolved_district: 0,
                  unresolved_district_labels: 0,
                  unresolved_state_labels: 0,
                  commodities: 1,
                  varieties: 1,
                  mandi_states: 1,
                },
              ],
            };
          }
          if (text.includes('WHERE district_id IS NULL')) return { rows: [{ n: 0 }] };
          if (text.includes('FROM measurement_units')) return { rows: [] };
          if (text.includes("WHERE source_type = 'government_api'"))
            return { rows: [{ id: S_OGD }] };
          if (text.includes('AND is_historical_snapshot = false')) {
            return { rows: [{ n: 5, first: todayIso, last: todayIso }] };
          }
          if (text.includes('max(finished_at)::text AS last_import_at')) {
            return { rows: [{ last_import_at: '2026-12-22T06:06:00.000Z' }] };
          }
          if (text.includes('AND is_historical_snapshot = true')) {
            return { rows: [{ last: '2025-06-11' }] };
          }
          return { rows: [] };
        }),
        release: vi.fn(),
      })),
      end: vi.fn(),
      on: vi.fn(),
    };

    const app = createApp(testConfig(), { pool: /** @type {any} */ (pool) });
    const covRes = await request(app).get('/api/v1/coverage');
    expect(covRes.status).toBe(200);
    expect(
      validate(
        document.paths['/api/v1/coverage'].get.responses['200'].content['application/json'].schema,
        covRes.body,
      ),
    ).toEqual([]);
    expect(covRes.body.data.freshness).toMatchObject({
      tier: 'fresh_api_updates',
      is_live: false,
      has_verified_api_updates: true,
      has_fresh_updates: true,
      historical_last_date: '2025-06-11',
      api_last_date: todayIso,
      last_api_import_at: '2026-12-22T06:06:00.000Z',
    });
    expect(covRes.body.meta.is_live).toBe(false);

    const srcRes = await request(app).get('/api/v1/sources');
    expect(srcRes.status).toBe(200);
    expect(
      validate(
        document.paths['/api/v1/sources'].get.responses['200'].content['application/json'].schema,
        srcRes.body,
      ),
    ).toEqual([]);
    const ogdSource = srcRes.body.data.find(
      (/** @type {any} */ s) => s.code === 'ogd_mandi_daily_prices_api',
    );
    expect(ogdSource.files[0]).toMatchObject({
      dataset_version: '2026-12-22T06:00:00.000Z',
      reported_period_start: todayIso,
      reported_period_end: todayIso,
    });
    expect(srcRes.body.meta.freshness.tier).toBe('fresh_api_updates');
    expect(srcRes.body.meta.is_live).toBe(false);
  });
});
