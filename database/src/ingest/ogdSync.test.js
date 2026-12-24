import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  formatOgdDiagnostics,
  ingestOgdBatch,
  loadOgdDryRunResolver,
  loadVerifiedOgdSnapshot,
  persistImmutableOgdBatch,
  syncOgdDateRange,
} from './ogdSync.js';
import {
  DEFAULT_OGD_RESOURCE_ID,
  OgdConfigurationError,
  OgdFetchError,
  SECONDARY_OGD_RESOURCE_ID,
} from './ogdClient.js';

const REFERENCE = fileURLToPath(new URL('../../reference/lgd', import.meta.url));
const tempDir = mkdtempSync(join(tmpdir(), 'fasalytics-ogd-dryrun-unit-'));
afterAll(() => rmSync(tempDir, { recursive: true, force: true }));

describe('loadOgdDryRunResolver', () => {
  it('falls back to reference-only with explicit limitation warning when no DATABASE_URL exists', async () => {
    const res = await loadOgdDryRunResolver({
      env: {},
      databaseDir: tempDir,
      referenceDir: REFERENCE,
      decisions: new Map(),
    });
    expect(res.mode).toBe('reference_only');
    expect(res.target).toBeNull();
    expect(res.counts.commodities).toBe(0);
    expect(res.counts.markets).toBe(0);
    expect(res.counts.states).toBeGreaterThan(0);
    expect(res.warning).toMatch(/empty offline/i);
  });

  it('enforces BEGIN READ ONLY and ROLLBACK, uses only SELECTs, and never leaks credentials', async () => {
    /** @type {string[]} */
    const queries = [];
    const endMock = vi.fn(async () => undefined);
    class FakeClient {
      on() {}
      async connect() {}
      async query(/** @type {string} */ sql) {
        queries.push(sql);
        if (sql.includes('FROM data_sources')) return { rows: [] };
        if (sql.includes('FROM states')) {
          return { rows: [{ id: 's1', name: 'MAHARASHTRA', lgd_code: '27', kind: 'state' }] };
        }
        if (sql.includes('FROM commodities')) {
          return { rows: [{ id: 'c1', normalized_name: 'potato' }] };
        }
        if (sql.includes('FROM markets')) {
          return {
            rows: [
              {
                id: 'm1',
                state_id: 's1',
                district_id: null,
                normalized_name: 'lasalgaon',
                disambiguator: 'src-district:nashik',
              },
            ],
          };
        }
        return { rows: [] };
      }
      end = endMock;
    }

    const secretPw = 'super-secret-db-pw';
    const res = await loadOgdDryRunResolver({
      url: `postgresql://fasalytics_app:${secretPw}@127.0.0.1:5433/fasalytics`,
      decisions: new Map(),
      referenceDir: REFERENCE,
      pgModule: /** @type {any} */ ({ Client: FakeClient }),
    });

    expect(res.mode).toBe('database_read_only');
    expect(res.warning).toBeNull();
    expect(res.target).toEqual({
      host: '127.0.0.1',
      port: '5433',
      database: 'fasalytics',
      role: 'fasalytics_app',
    });
    expect(JSON.stringify(res.target)).not.toContain(secretPw);
    expect(res.counts).toMatchObject({ states: 1, commodities: 1, markets: 1 });
    expect(queries[0]).toBe('BEGIN READ ONLY');
    expect(queries.at(-1)).toBe('ROLLBACK');
    for (const q of queries) {
      expect(q).not.toMatch(/\b(INSERT|UPDATE|DELETE|COMMIT|CREATE|ALTER|DROP|TRUNCATE)\b/i);
    }
    expect(endMock).toHaveBeenCalledTimes(1);
  });

  it('still issues ROLLBACK and redacts secrets if a read-only query fails', async () => {
    /** @type {string[]} */
    const queries = [];
    const endMock = vi.fn(async () => undefined);
    class FailingClient {
      on() {}
      async connect() {}
      async query(/** @type {string} */ sql) {
        queries.push(sql);
        if (sql.includes('FROM states')) {
          throw new Error(
            'relation broken postgresql://fasalytics_app:verysecret@127.0.0.1:5433/x',
          );
        }
        return { rows: [] };
      }
      end = endMock;
    }

    let caught = null;
    try {
      await loadOgdDryRunResolver({
        url: 'postgresql://fasalytics_app:verysecret@127.0.0.1:5433/fasalytics',
        decisions: new Map(),
        referenceDir: REFERENCE,
        pgModule: /** @type {any} */ ({ Client: FailingClient }),
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(/** @type {Error} */ (caught).message).not.toContain('verysecret');
    expect(queries[0]).toBe('BEGIN READ ONLY');
    expect(queries.at(-1)).toBe('ROLLBACK');
    expect(endMock).toHaveBeenCalledTimes(1);
  });
});

describe('OGD diagnostics & dry-run rejection breakdowns', () => {
  it('breaks down unsupported commodities, unmapped commodities, states, markets, and matched samples', async () => {
    const fakeResolver = await loadOgdDryRunResolver({
      url: 'postgresql://fasalytics_app:pw@127.0.0.1:5433/fasalytics',
      decisions: new Map(),
      referenceDir: REFERENCE,
      pgModule: /** @type {any} */ ({
        Client: class {
          on() {}
          async connect() {}
          async query(/** @type {string} */ sql) {
            if (sql.includes('FROM states')) {
              return { rows: [{ id: 's1', name: 'MAHARASHTRA', lgd_code: '27', kind: 'state' }] };
            }
            if (sql.includes('FROM districts')) {
              return { rows: [{ id: 'd1', state_id: 's1', name: 'NASHIK', lgd_code: '521' }] };
            }
            if (sql.includes('FROM commodities')) {
              return { rows: [{ id: 'c1', normalized_name: 'potato' }] };
            }
            if (sql.includes('FROM markets')) {
              return {
                rows: [
                  {
                    id: 'm1',
                    state_id: 's1',
                    district_id: 'd1',
                    normalized_name: 'lasalgaon',
                    disambiguator: '',
                  },
                ],
              };
            }
            return { rows: [] };
          }
          async end() {}
        },
      }),
    });

    const result = await ingestOgdBatch(
      {
        resourceId: DEFAULT_OGD_RESOURCE_ID,
        endpointReference: `https://api.data.gov.in/resource/${DEFAULT_OGD_RESOURCE_ID}`,
        pagesFetched: 1,
        totalReported: 5,
        sourceTitle: 'Current Daily Price',
        sourceCreatedAt: null,
        sourceUpdatedAt: '2026-12-22T06:00:00.000Z',
        truncated: false,
        records: [
          {
            state: 'Maharashtra',
            district: 'Nashik',
            market: 'Lasalgaon',
            commodity: 'Potato',
            variety: 'Other',
            grade: 'FAQ',
            arrival_date: '22/12/2026',
            min_price: '1200',
            max_price: '1500',
            modal_price: '1350',
          },
          {
            state: 'Maharashtra',
            district: 'Nashik',
            market: 'Lasalgaon',
            commodity: 'Apple',
            arrival_date: '22/12/2026',
            min_price: '3000',
            max_price: '4000',
            modal_price: '3500',
          },
          {
            state: 'Gao',
            district: 'North Goa',
            market: 'Mapusa',
            commodity: 'Potato',
            arrival_date: '22/12/2026',
            min_price: '1200',
            max_price: '1500',
            modal_price: '1350',
          },
          {
            state: 'Maharashtra',
            district: 'Nashik',
            market: 'Unseen Yard',
            commodity: 'Potato',
            arrival_date: '22/12/2026',
            min_price: '1200',
            max_price: '1500',
            modal_price: '1350',
          },
        ],
      },
      {
        mode: 'dry-run',
        dryRunResolver: () => fakeResolver.resolver,
        supportedCommodities: ['Potato', 'Onion', 'Wheat', 'Tomato', 'Rice'],
        maxObservedDate: '2026-12-22',
      },
    );

    expect(result.wouldLoad).toBe(1);
    expect(result.rejected).toBe(3);
    expect(result.ogd.diagnostics.matchedCount).toBe(1);
    expect(result.ogd.diagnostics.rejections.unsupported_commodity.count).toBe(1);
    expect(result.ogd.diagnostics.rejections.unmapped_state.count).toBe(1);
    expect(result.ogd.diagnostics.rejections.unmapped_market.count).toBe(1);

    const lines = formatOgdDiagnostics(result.ogd.diagnostics).join('\n');
    expect(lines).toContain(
      'matched sample(s) [1 total]: Potato @ Lasalgaon (Nashik, Maharashtra, 2026-12-22)',
    );
    expect(lines).toContain('unsupported commodities: 1 — "Apple" (1)');
    expect(lines).toContain('unmapped states: 1 — "Gao" (1)');
    expect(lines).toContain('unmapped markets: 1 — "Maharashtra | Nashik | Unseen Yard" (1)');
  });

  it('refuses to ingest truncated batches', async () => {
    const fakeResolver = await loadOgdDryRunResolver({
      env: {},
      databaseDir: tempDir,
      referenceDir: REFERENCE,
      decisions: new Map(),
    });
    await expect(
      ingestOgdBatch(
        {
          resourceId: SECONDARY_OGD_RESOURCE_ID,
          endpointReference: `https://api.data.gov.in/resource/${SECONDARY_OGD_RESOURCE_ID}`,
          pagesFetched: 1,
          totalReported: 100,
          sourceCreatedAt: null,
          sourceUpdatedAt: null,
          truncated: true,
          records: [],
        },
        {
          mode: 'dry-run',
          dryRunResolver: () => fakeResolver.resolver,
        },
      ),
    ).rejects.toThrow(OgdFetchError);
  });

  it('persists immutable verified snapshots + manifests, refuses secret leaks, and blocks overwrites', () => {
    const snapRoot = mkdtempSync(join(tmpdir(), 'fasalytics-snap-test-'));
    try {
      const secret = 'ogd-secret-never-write';
      expect(() =>
        persistImmutableOgdBatch({
          snapshotDir: snapRoot,
          fetchResult: {
            resourceId: SECONDARY_OGD_RESOURCE_ID,
            pagesFetched: 1,
            totalReported: 1,
            truncated: false,
            records: [{ Commodity: 'Potato', Market: 'Agra', Note: `api-key=${secret}` }],
          },
          commodity: 'Potato',
          requestedDate: '2025-06-12',
          apiKey: secret,
        }),
      ).toThrow(OgdConfigurationError);

      const persisted = persistImmutableOgdBatch({
        snapshotDir: snapRoot,
        fetchResult: {
          resourceId: SECONDARY_OGD_RESOURCE_ID,
          pagesFetched: 1,
          totalReported: 1,
          truncated: false,
          sourceTitle: 'Variety-wise Daily Market Prices Data of Commodity',
          schemaFingerprint: 'abcd1234',
          records: [
            {
              State: 'Uttar Pradesh',
              District: 'Agra',
              Market: 'Agra',
              Commodity: 'Potato',
              Arrival_Date: '12/06/2025',
              Min_Price: '1100',
              Max_Price: '1300',
              Modal_Price: '1200',
            },
          ],
        },
        commodity: 'Potato',
        requestedDate: '2025-06-12',
        requestedRange: { fromDate: '2025-06-12', toDate: '2025-06-12' },
        apiKey: secret,
      });

      expect(existsSync(persisted.manifestPath)).toBe(true);
      expect(existsSync(persisted.csvPath)).toBe(true);
      expect(existsSync(persisted.rawJsonPath)).toBe(true);
      expect(persisted.manifest.completionStatus).toBe('complete');
      expect(persisted.manifest.truncated).toBe(false);
      expect(persisted.manifest.rowCount).toBe(1);
      expect(persisted.manifest.snapshotCsvSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(persisted.manifest.apiSchemaFingerprint).toBe('abcd1234');
      expect(readFileSync(persisted.manifestPath, 'utf8')).not.toContain(secret);

      const loaded = loadVerifiedOgdSnapshot({
        snapshotDir: snapRoot,
        resourceId: SECONDARY_OGD_RESOURCE_ID,
        commodity: 'Potato',
        isoDate: '2025-06-12',
      });
      expect(loaded?.fetchResult.records).toHaveLength(1);

      // Tampering with the CSV makes a verified load fail closed LOUDLY (it throws; it never quietly
      // re-fetches over a damaged snapshot) and the collision check throws too.
      writeFileSync(persisted.csvPath, 'tampered\n', 'utf8');
      expect(() =>
        loadVerifiedOgdSnapshot({
          snapshotDir: snapRoot,
          resourceId: SECONDARY_OGD_RESOURCE_ID,
          commodity: 'Potato',
          isoDate: '2025-06-12',
        }),
      ).toThrow(/Corrupted immutable OGD snapshot/);
      expect(() =>
        persistImmutableOgdBatch({
          snapshotDir: snapRoot,
          fetchResult: {
            resourceId: SECONDARY_OGD_RESOURCE_ID,
            pagesFetched: 1,
            totalReported: 1,
            truncated: false,
            records: [
              {
                State: 'Uttar Pradesh',
                District: 'Agra',
                Market: 'Agra',
                Commodity: 'Potato',
                Arrival_Date: '12/06/2025',
                Min_Price: '1100',
                Max_Price: '1300',
                Modal_Price: '1200',
              },
            ],
          },
          commodity: 'Potato',
          requestedDate: '2025-06-12',
        }),
      ).toThrow(/collision|differs/i);
    } finally {
      rmSync(snapRoot, { recursive: true, force: true });
    }
  });

  it('orchestrates secondary date-range backfill, reuses verified snapshots, and rejects primary resource ranges', async () => {
    const snapRoot = mkdtempSync(join(tmpdir(), 'fasalytics-range-test-'));
    try {
      const fakeResolver = await loadOgdDryRunResolver({
        env: {},
        databaseDir: tempDir,
        referenceDir: REFERENCE,
        decisions: new Map(),
      });

      await expect(
        syncOgdDateRange({
          mode: 'dry-run',
          dryRunResolver: () => fakeResolver.resolver,
          env: { DATA_GOV_IN_API_KEY: 'range-test-key' },
          resourceId: DEFAULT_OGD_RESOURCE_ID,
          fromDate: '2025-06-12',
          toDate: '2025-06-13',
          commodities: ['Potato'],
          snapshotDir: snapRoot,
        }),
      ).rejects.toThrow(OgdConfigurationError);

      const fetchImpl = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              total: 1,
              title: 'Variety-wise Daily Market Prices Data of Commodity',
              records: [
                {
                  State: 'Uttar Pradesh',
                  District: 'Agra',
                  Market: 'Agra',
                  Commodity: 'Potato',
                  Arrival_Date: '12/06/2025',
                  Min_Price: '1100',
                  Max_Price: '1300',
                  Modal_Price: '1200',
                },
              ],
            }),
            { status: 200 },
          ),
      );

      const first = await syncOgdDateRange({
        mode: 'dry-run',
        dryRunResolver: () => fakeResolver.resolver,
        env: { DATA_GOV_IN_API_KEY: 'range-test-key' },
        resourceId: SECONDARY_OGD_RESOURCE_ID,
        fromDate: '2025-06-12',
        toDate: '2025-06-13',
        commodities: ['Potato'],
        snapshotDir: snapRoot,
        pageDelayMs: 0,
        fetchImpl: /** @type {any} */ (fetchImpl),
      });
      expect(first.totalTasks).toBe(2);
      expect(first.fetchedFromApi).toBe(2);
      expect(first.reusedFromSnapshot).toBe(0);
      expect(fetchImpl).toHaveBeenCalledTimes(2);

      const second = await syncOgdDateRange({
        mode: 'dry-run',
        dryRunResolver: () => fakeResolver.resolver,
        env: { DATA_GOV_IN_API_KEY: 'range-test-key' },
        resourceId: SECONDARY_OGD_RESOURCE_ID,
        fromDate: '2025-06-12',
        toDate: '2025-06-13',
        commodities: ['Potato'],
        snapshotDir: snapRoot,
        pageDelayMs: 0,
        fetchImpl: /** @type {any} */ (fetchImpl),
      });
      expect(second.fetchedFromApi).toBe(0);
      expect(second.reusedFromSnapshot).toBe(2);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      rmSync(snapRoot, { recursive: true, force: true });
    }
  });
});
