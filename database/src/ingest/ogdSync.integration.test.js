import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATASETS } from './adapters/index.js';
import { runIngestion } from './framework.js';
import { DEFAULT_OGD_RESOURCE_ID, OgdConfigurationError } from './ogdClient.js';
import { ingestOgdBatch, loadOgdDryRunResolver, syncOgdMandiPrices } from './ogdSync.js';
import { decisionsForSource, loadDecisions } from './registry/decisions.js';
import { readReferenceSet } from './registry/lgd.js';
import { loadReferenceSet } from './registry/load.js';
import { resolverFromReference } from './registry/memory.js';
import { databaseAvailable } from '../test/db.js';
import { assertDisposable, guardedUrl } from '../test/disposable.js';

/**
 * OGD daily mandi ingestion integration tests (disposable PostgreSQL, ingestion role).
 * Proves historical archive isolation, fresh batch provenance, exact identity enforcement,
 * quarantine, idempotency, conflict capture, and fail-closed missing-key handling.
 */
const enabled =
  databaseAvailable &&
  process.env.FASALYTICS_DISPOSABLE_DB === '1' &&
  !!process.env.DATABASE_INGEST_URL &&
  !!process.env.DATABASE_MIGRATION_URL;

if (!enabled) {
  console.warn('OGD sync integration tests are SKIPPED: run via `npm run test:disposable`.');
}

const ALIASES = fileURLToPath(new URL('../../reference/aliases', import.meta.url));
const REFERENCE = fileURLToPath(new URL('../../reference/lgd', import.meta.url));

const A_HEADER = [
  'STATE',
  'District Name',
  'Market Name',
  'Commodity',
  'Variety',
  'Grade',
  'Min_Price',
  'Max_Price',
  'Modal_Price',
  'Price Date',
];
const quote = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const toCsv = (header, rows) =>
  [header, ...rows].map((r) => r.map(quote).join(',')).join('\n') + '\n';

describe.runIf(enabled)('OGD mandi daily sync (disposable database)', () => {
  /** @type {pg.Pool} */ let ingest;
  /** @type {pg.Pool} */ let owner;
  let dir = '';
  let decisions;
  let ref;

  beforeAll(async () => {
    await assertDisposable();
    ingest = new pg.Pool({ connectionString: await guardedUrl('DATABASE_INGEST_URL'), max: 4 });
    owner = new pg.Pool({ connectionString: await guardedUrl('DATABASE_MIGRATION_URL'), max: 2 });
    dir = mkdtempSync(join(tmpdir(), 'fasalytics-ogd-int-'));
    decisions = await loadDecisions(ALIASES);
    await loadReferenceSet({ pool: ingest, directory: REFERENCE });
    ref = await readReferenceSet(REFERENCE);
  });

  afterAll(async () => {
    await Promise.all([ingest?.end(), owner?.end()]);
    rmSync(dir, { recursive: true, force: true });
  });

  it('refuses sync before touching PostgreSQL when DATA_GOV_IN_API_KEY is missing', async () => {
    await expect(
      syncOgdMandiPrices({
        mode: 'write',
        pool: ingest,
        env: {},
      }),
    ).rejects.toThrow(OgdConfigurationError);
  });

  it('isolates historical snapshots, enforces exact identities, deduplicates, and captures conflicts', async () => {
    const tag = randomUUID().slice(0, 6);
    const marketName = `OGD Test Mandi ${tag}`;
    const commodityName = `Potato`;

    // Seed one historical Dataset A record so both an existing commodity ("Potato") and an exact
    // existing market exist with `is_historical_snapshot = true`.
    const csvPath = join(dir, `hist-${tag}.csv`);
    writeFileSync(
      csvPath,
      toCsv(A_HEADER, [
        [
          'Maharashtra',
          'Nashik',
          marketName,
          commodityName,
          'Other',
          'FAQ',
          '1200',
          '1500',
          '1350',
          '6/11/2025',
        ],
      ]),
    );
    const histResult = await runIngestion({
      adapter: DATASETS.A.adapter,
      filePath: csvPath,
      mode: 'write',
      pool: ingest,
      decisions: decisionsForSource(decisions, DATASETS.A.adapter.source.code),
    });
    expect(histResult.loaded).toBe(1);

    const histBefore = await owner.query(
      `SELECT id, modal_price::text, is_historical_snapshot FROM mandi_observations WHERE source_market_label = $1`,
      [marketName],
    );
    expect(histBefore.rows).toHaveLength(1);
    expect(histBefore.rows[0].is_historical_snapshot).toBe(true);
    expect(Number(histBefore.rows[0].modal_price)).toBe(1350);

    const basePayload = {
      resourceId: DEFAULT_OGD_RESOURCE_ID,
      endpointReference: `https://api.data.gov.in/resource/${DEFAULT_OGD_RESOURCE_ID}`,
      pagesFetched: 1,
      totalReported: 8,
      sourceTitle: 'Current Daily Price',
      sourceCreatedAt: '2026-12-21T00:00:00.000Z',
      sourceUpdatedAt: '2026-12-22T06:00:00.000Z',
      truncated: false,
      records: [
        // 1. Overlapping historical date (2025-06-11) with different price -> must insert separately under OGD source without touching historical row
        {
          state: 'Maharashtra',
          district: 'Nashik',
          market: marketName,
          commodity: 'potato',
          variety: 'Other',
          grade: 'FAQ',
          arrival_date: '11/06/2025',
          min_price: '1210',
          max_price: '1510',
          modal_price: '1360',
        },
        // 2. Fresh observation for supported commodity & exact existing market
        {
          state: 'Maharashtra',
          district: 'Nashik',
          market: marketName,
          commodity: 'Potato',
          variety: 'Other',
          grade: 'FAQ',
          arrival_date: '21/12/2026',
          min_price: '1400',
          max_price: '1800',
          modal_price: '1600',
        },
        // 3. Unsupported commodity -> must quarantine (never auto-created)
        {
          state: 'Maharashtra',
          district: 'Nashik',
          market: marketName,
          commodity: `Unsupported Crop ${tag}`,
          variety: '',
          grade: '',
          arrival_date: '21/12/2026',
          min_price: '900',
          max_price: '1100',
          modal_price: '1000',
        },
        // 4. Unknown market in strict mode -> must quarantine (never auto-created)
        {
          state: 'Maharashtra',
          district: 'Nashik',
          market: `Unmapped Market ${tag}`,
          commodity: 'Potato',
          variety: '',
          grade: '',
          arrival_date: '21/12/2026',
          min_price: '1400',
          max_price: '1600',
          modal_price: '1500',
        },
        // 5. Unmapped state -> quarantined
        {
          state: `Gao-${tag}`,
          district: 'North',
          market: marketName,
          commodity: 'Potato',
          variety: '',
          grade: '',
          arrival_date: '21/12/2026',
          min_price: '1400',
          max_price: '1600',
          modal_price: '1500',
        },
        // 6. Impossible date -> quarantined
        {
          state: 'Maharashtra',
          district: 'Nashik',
          market: marketName,
          commodity: 'Potato',
          variety: '',
          grade: '',
          arrival_date: '31/02/2026',
          min_price: '1400',
          max_price: '1600',
          modal_price: '1500',
        },
        // 7. Unsupported unit -> quarantined
        {
          state: 'Maharashtra',
          district: 'Nashik',
          market: marketName,
          commodity: 'Potato',
          variety: '',
          grade: '',
          arrival_date: '21/12/2026',
          min_price: '1400',
          max_price: '1600',
          modal_price: '1500',
          price_unit: 'Rs./Bundle',
        },
        // 8. Negative / ordering invalid -> quarantined
        {
          state: 'Maharashtra',
          district: 'Nashik',
          market: marketName,
          commodity: 'Potato',
          variety: '',
          grade: '',
          arrival_date: '21/12/2026',
          min_price: '1900',
          max_price: '1600',
          modal_price: '1700',
        },
      ],
    };

    const dryRun = await ingestOgdBatch(basePayload, {
      mode: 'dry-run',
      dryRunResolver: () => resolverFromReference(ref, decisions),
      supportedCommodities: ['Potato', 'Onion', 'Wheat', 'Tomato', 'Rice'],
      maxObservedDate: '2026-12-22',
    });
    expect(dryRun.rejected).toBeGreaterThanOrEqual(4);

    const run1 = await ingestOgdBatch(basePayload, {
      mode: 'write',
      pool: ingest,
      supportedCommodities: ['Potato', 'Onion', 'Wheat', 'Tomato', 'Rice'],
      maxObservedDate: '2026-12-22',
    });
    expect(run1.loaded).toBe(2);
    expect(run1.rejected).toBe(6);
    expect(run1.reconciled).toBe(true);
    expect(run1.ogd.reportedPeriodStart).toBe('2025-06-11');
    expect(run1.ogd.reportedPeriodEnd).toBe('2026-12-21');

    // Historical observation remains completely untouched!
    const histAfter = await owner.query(
      `SELECT modal_price::text, is_historical_snapshot FROM mandi_observations WHERE id = $1`,
      [histBefore.rows[0].id],
    );
    expect(Number(histAfter.rows[0].modal_price)).toBe(1350);
    expect(histAfter.rows[0].is_historical_snapshot).toBe(true);

    // Unsupported commodity & strict unknown market were NOT inserted into registry tables.
    const badComms = await owner.query(`SELECT 1 FROM commodities WHERE name = $1`, [
      `Unsupported Crop ${tag}`,
    ]);
    expect(badComms.rowCount).toBe(0);
    const badMarkets = await owner.query(`SELECT 1 FROM markets WHERE name = $1`, [
      `Unmapped Market ${tag}`,
    ]);
    expect(badMarkets.rowCount).toBe(0);

    // Provenance metadata saved on source_files & ingestion_runs.
    const sf = await owner.query(
      `SELECT dataset_version, reported_period_start::text, reported_period_end::text
         FROM source_files WHERE file_sha256 = $1`,
      [run1.ogd.snapshotSha256],
    );
    expect(sf.rows[0]).toEqual({
      dataset_version: '2026-12-22T06:00:00.000Z',
      reported_period_start: '2025-06-11',
      reported_period_end: '2026-12-21',
    });

    // Idempotent re-run of exact same batch produces 0 loads and 2 exact duplicates.
    const run2 = await ingestOgdBatch(basePayload, {
      mode: 'write',
      pool: ingest,
      supportedCommodities: ['Potato', 'Onion', 'Wheat', 'Tomato', 'Rice'],
      maxObservedDate: '2026-12-22',
    });
    expect(run2.loaded).toBe(0);
    expect(run2.duplicate).toBe(2);
    expect(run2.conflicting).toBe(0);

    // Conflicting price for the 2026-12-21 OGD record is quarantined into observation_conflicts.
    const conflictPayload = {
      ...basePayload,
      records: [
        {
          ...basePayload.records[1],
          modal_price: '1695',
        },
      ],
    };
    const run3 = await ingestOgdBatch(conflictPayload, {
      mode: 'write',
      pool: ingest,
      supportedCommodities: ['Potato', 'Onion', 'Wheat', 'Tomato', 'Rice'],
      maxObservedDate: '2026-12-22',
    });
    expect(run3.loaded).toBe(0);
    expect(run3.conflicting).toBe(1);

    const apiRow = await owner.query(
      `SELECT o.modal_price::text, o.is_historical_snapshot, ds.source_type
         FROM mandi_observations o
         JOIN data_sources ds ON ds.id = o.source_id
        WHERE o.source_market_label = $1 AND o.observed_date = '2026-12-21' AND ds.code = 'ogd_mandi_daily_prices_api'`,
      [marketName],
    );
    expect(apiRow.rows[0]).toEqual({
      modal_price: '1600.0000',
      is_historical_snapshot: false,
      source_type: 'government_api',
    });
  });

  it('uses existing database identities in dry-run via fasalytics_app without writing to PostgreSQL', async () => {
    const tag = randomUUID().slice(0, 6);
    const marketName = `DryRun Mandi ${tag}`;
    const csvPath = join(dir, `dry-seed-${tag}.csv`);
    writeFileSync(
      csvPath,
      toCsv(A_HEADER, [
        [
          'Maharashtra',
          'Nashik',
          marketName,
          'Potato',
          'Other',
          'FAQ',
          '1100',
          '1400',
          '1250',
          '6/11/2025',
        ],
      ]),
    );
    const seeded = await runIngestion({
      adapter: DATASETS.A.adapter,
      filePath: csvPath,
      mode: 'write',
      pool: ingest,
      decisions: decisionsForSource(decisions, DATASETS.A.adapter.source.code),
    });
    expect(seeded.loaded).toBe(1);

    const beforeCounts = (
      await owner.query(
        `SELECT
           (SELECT count(*)::int FROM mandi_observations) AS obs,
           (SELECT count(*)::int FROM commodities) AS comms,
           (SELECT count(*)::int FROM markets) AS mkts,
           (SELECT count(*)::int FROM ingestion_runs) AS runs,
           (SELECT count(*)::int FROM source_files) AS files,
           (SELECT count(*)::int FROM ingestion_rejections) AS rejs`,
      )
    ).rows[0];

    const appUrl = await guardedUrl('DATABASE_URL');
    const sourceDecisions = decisionsForSource(decisions, 'ogd_mandi_daily_prices_api');
    const loadedDryRun = await loadOgdDryRunResolver({
      url: appUrl,
      decisions: sourceDecisions,
      referenceDir: REFERENCE,
    });
    expect(loadedDryRun.mode).toBe('database_read_only');
    expect(loadedDryRun.counts.commodities).toBeGreaterThanOrEqual(1);
    expect(loadedDryRun.counts.markets).toBeGreaterThanOrEqual(1);

    const dryPayload = {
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
          market: marketName,
          commodity: 'potato',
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
          market: marketName,
          commodity: 'Apple',
          arrival_date: '22/12/2026',
          min_price: '2000',
          max_price: '2500',
          modal_price: '2250',
        },
        {
          state: 'Karnataka',
          district: 'Bengaluru',
          market: marketName,
          commodity: 'Potato',
          arrival_date: '22/12/2026',
          min_price: '1200',
          max_price: '1500',
          modal_price: '1350',
        },
        {
          state: 'Gao',
          district: 'North Goa',
          market: marketName,
          commodity: 'Potato',
          arrival_date: '22/12/2026',
          min_price: '1200',
          max_price: '1500',
          modal_price: '1350',
        },
      ],
    };

    const dryRes = await ingestOgdBatch(dryPayload, {
      mode: 'dry-run',
      dryRunResolver: () => loadedDryRun.resolver,
      decisions: sourceDecisions,
      supportedCommodities: ['Potato', 'Onion', 'Wheat', 'Tomato', 'Rice'],
      maxObservedDate: '2026-12-22',
    });

    expect(dryRes.wouldLoad).toBe(1);
    expect(dryRes.rejected).toBe(3);
    expect(dryRes.ogd.diagnostics.matchedCount).toBe(1);
    expect(dryRes.ogd.diagnostics.rejections.unsupported_commodity.count).toBe(1);
    expect(dryRes.ogd.diagnostics.rejections.unmapped_market.count).toBe(1);
    expect(dryRes.ogd.diagnostics.rejections.unmapped_state.count).toBe(1);

    const afterCounts = (
      await owner.query(
        `SELECT
           (SELECT count(*)::int FROM mandi_observations) AS obs,
           (SELECT count(*)::int FROM commodities) AS comms,
           (SELECT count(*)::int FROM markets) AS mkts,
           (SELECT count(*)::int FROM ingestion_runs) AS runs,
           (SELECT count(*)::int FROM source_files) AS files,
           (SELECT count(*)::int FROM ingestion_rejections) AS rejs`,
      )
    ).rows[0];
    expect(afterCounts).toEqual(beforeCounts);
  });

  it('applies reviewed market-aliases.csv decisions fail-closed against wrong state/district and ambiguous homonyms', async () => {
    const tag = randomUUID().slice(0, 6);
    const seedCsv = join(dir, `wheat-seed-${tag}.csv`);
    const baseMarket = `Tier1Test ${tag}`;
    const otherDistMarket = `OtherDistTest ${tag}`;
    const homonymMarket = `HomonymTest ${tag}`;

    // Seed three canonical markets via historical Dataset A in disposable PostgreSQL:
    //  1) Maharashtra / Nashik / <baseMarket>
    //  2) Maharashtra / Pune / <otherDistMarket>
    //  3) Gujarat / Patan / <homonymMarket>
    writeFileSync(
      seedCsv,
      toCsv(A_HEADER, [
        [
          'Maharashtra',
          'Nashik',
          baseMarket,
          'Wheat',
          'Other',
          'FAQ',
          '2400',
          '2800',
          '2600',
          '2/6/2024',
        ],
        [
          'Maharashtra',
          'Pune',
          otherDistMarket,
          'Wheat',
          'Other',
          'FAQ',
          '2400',
          '2800',
          '2600',
          '2/6/2024',
        ],
        [
          'Gujarat',
          'Patan',
          homonymMarket,
          'Wheat',
          'Other',
          'FAQ',
          '2400',
          '2800',
          '2600',
          '2/6/2024',
        ],
      ]),
    );
    const seedRes = await runIngestion({
      adapter: DATASETS.A.adapter,
      filePath: seedCsv,
      mode: 'write',
      pool: ingest,
      decisions: decisionsForSource(decisions, DATASETS.A.adapter.source.code),
    });
    expect(seedRes.loaded).toBe(3);

    const mRows = (
      await owner.query(
        `SELECT m.id, m.name, s.name AS state, d.name AS district
           FROM markets m
           JOIN states s ON s.id = m.state_id
           LEFT JOIN districts d ON d.id = m.district_id
          WHERE m.name = ANY($1::text[])`,
        [[baseMarket, otherDistMarket, homonymMarket]],
      )
    ).rows;
    const byName = Object.fromEntries(mRows.map((r) => [r.name, r.id]));

    const decDir = join(dir, `market-dec-${tag}`);
    mkdirSync(decDir, { recursive: true });
    writeFileSync(
      join(decDir, 'market-aliases.csv'),
      [
        'source_code,source_label,context,decision,target_code,note',
        `ogd_mandi_daily_prices_api,${baseMarket} APMC,Maharashtra|Nashik,resolved,${byName[baseMarket]},Tier 1 valid suffix APMC`,
        `ogd_mandi_daily_prices_api,WrongState ${tag} APMC,Maharashtra|Nashik,resolved,${byName[homonymMarket]},Bad cross-state target must fail closed`,
        `ogd_mandi_daily_prices_api,WrongDistrict ${tag} APMC,Maharashtra|Nashik,resolved,${byName[otherDistMarket]},Bad same-state wrong-district target must fail closed`,
        `ogd_mandi_daily_prices_api,${homonymMarket} APMC,Gujarat|Patan,resolved,${byName[homonymMarket]},Gujarat homonym resolved only for Gujarat|Patan`,
      ].join('\n') + '\n',
    );
    const loadedWithMarkets = decisionsForSource(
      await loadDecisions(decDir),
      'ogd_mandi_daily_prices_api',
    );

    const ogdRes = await ingestOgdBatch(
      {
        resourceId: DEFAULT_OGD_RESOURCE_ID,
        endpointReference: `https://api.data.gov.in/resource/${DEFAULT_OGD_RESOURCE_ID}`,
        pagesFetched: 1,
        totalReported: 5,
        sourceTitle: 'Current Daily Price',
        sourceCreatedAt: null,
        sourceUpdatedAt: '2026-12-22T13:01:26.000Z',
        truncated: false,
        records: [
          {
            state: 'Maharashtra',
            district: 'Nashik',
            market: `${baseMarket} APMC`,
            commodity: 'Wheat',
            variety: 'Other',
            grade: 'FAQ',
            arrival_date: '22/12/2026',
            min_price: '2600',
            max_price: '2900',
            modal_price: '2750',
          },
          {
            state: 'Maharashtra',
            district: 'Nashik',
            market: `WrongState ${tag} APMC`,
            commodity: 'Wheat',
            variety: 'Other',
            grade: 'FAQ',
            arrival_date: '22/12/2026',
            min_price: '2600',
            max_price: '2900',
            modal_price: '2750',
          },
          {
            state: 'Maharashtra',
            district: 'Nashik',
            market: `WrongDistrict ${tag} APMC`,
            commodity: 'Wheat',
            variety: 'Other',
            grade: 'FAQ',
            arrival_date: '22/12/2026',
            min_price: '2600',
            max_price: '2900',
            modal_price: '2750',
          },
          {
            state: 'Maharashtra',
            district: 'Nashik',
            market: `${homonymMarket} APMC`,
            commodity: 'Wheat',
            variety: 'Other',
            grade: 'FAQ',
            arrival_date: '22/12/2026',
            min_price: '2600',
            max_price: '2900',
            modal_price: '2750',
          },
          {
            state: 'Maharashtra',
            district: 'Nashik',
            market: `Unknown ${tag} APMC`,
            commodity: 'Wheat',
            variety: 'Other',
            grade: 'FAQ',
            arrival_date: '22/12/2026',
            min_price: '2600',
            max_price: '2900',
            modal_price: '2750',
          },
        ],
      },
      {
        mode: 'write',
        pool: ingest,
        decisions: loadedWithMarkets,
        supportedCommodities: ['Potato', 'Onion', 'Wheat', 'Tomato', 'Rice'],
        maxObservedDate: '2026-12-22',
      },
    );

    expect(ogdRes.loaded).toBe(1);
    expect(ogdRes.rejected).toBe(4);
    expect(ogdRes.created.markets).toBe(0);
    expect(ogdRes.ogd.diagnostics.matchedCount).toBe(1);
    expect(ogdRes.ogd.diagnostics.rejections.unmapped_market.count).toBe(4);

    const insertedFact = await owner.query(
      `SELECT o.market_id, o.is_historical_snapshot, o.source_market_label
         FROM mandi_observations o
        WHERE o.observed_date = '2026-12-22' AND o.source_market_label = $1`,
      [`${baseMarket} APMC`],
    );
    expect(insertedFact.rows).toEqual([
      {
        market_id: byName[baseMarket],
        is_historical_snapshot: false,
        source_market_label: `${baseMarket} APMC`,
      },
    ]);
  });

  it('resolves portable canonical state|district|market targets across rebuilt market UUIDs and rolls back aliases on rejected rows', async () => {
    const tag = randomUUID().slice(0, 6);
    const baseMarket = `Portable Base ${tag}`;
    const homonymMarket = `Portable Patan ${tag}`;

    // Seed Build #1 markets (randomly generated UUIDs) + rejected-only district check
    const seedCsv1 = join(dir, `portable-seed1-${tag}.csv`);
    writeFileSync(
      seedCsv1,
      toCsv(A_HEADER, [
        [
          'Maharashtra',
          'Nashik',
          baseMarket,
          'Wheat',
          'Other',
          'FAQ',
          '2400',
          '2800',
          '2600',
          '2/6/2024',
        ],
        [
          'Gujarat',
          'Patan',
          homonymMarket,
          'Wheat',
          'Other',
          'FAQ',
          '2400',
          '2800',
          '2600',
          '2/6/2024',
        ],
      ]),
    );
    const seed1 = await runIngestion({
      adapter: DATASETS.A.adapter,
      filePath: seedCsv1,
      mode: 'write',
      pool: ingest,
      decisions: decisionsForSource(decisions, DATASETS.A.adapter.source.code),
    });
    expect(seed1.loaded).toBe(2);

    const uuid1Row = (await owner.query(`SELECT id FROM markets WHERE name = $1`, [baseMarket]))
      .rows[0];
    expect(uuid1Row?.id).toBeTruthy();

    // Canonical market-aliases.csv uses ZERO hardcoded market UUIDs.
    const portableDir = join(dir, `portable-dec-${tag}`);
    mkdirSync(portableDir, { recursive: true });
    writeFileSync(
      join(portableDir, 'market-aliases.csv'),
      [
        'source_code,source_label,context,decision,target_code,note',
        `ogd_mandi_daily_prices_api,${baseMarket} APMC,Maharashtra|Nashik,resolved,Maharashtra|Nashik|${baseMarket},Portable canonical target`,
        `ogd_mandi_daily_prices_api,${homonymMarket} APMC,Gujarat|Patan,resolved,Gujarat|Patan|${homonymMarket},Portable Patan homonym target`,
      ].join('\n') + '\n',
    );
    const portableDecisions = decisionsForSource(
      await loadDecisions(portableDir),
      'ogd_mandi_daily_prices_api',
    );

    const build1Ogd = await ingestOgdBatch(
      {
        resourceId: DEFAULT_OGD_RESOURCE_ID,
        endpointReference: `https://api.data.gov.in/resource/${DEFAULT_OGD_RESOURCE_ID}`,
        pagesFetched: 1,
        totalReported: 2,
        sourceTitle: 'Current Daily Price',
        sourceCreatedAt: null,
        sourceUpdatedAt: '2026-12-22T14:00:00.000Z',
        truncated: false,
        records: [
          {
            state: 'Maharashtra',
            district: 'Nashik',
            market: `${baseMarket} APMC`,
            commodity: 'Wheat',
            variety: 'Other',
            grade: 'FAQ',
            arrival_date: '22/12/2026',
            min_price: '2600',
            max_price: '2900',
            modal_price: '2750',
          },
          // Rejected market in an unseen district ("Nandurbar") must NOT leave a district_aliases row.
          {
            state: 'Maharashtra',
            district: 'Nandurbar',
            market: `Unmapped ${tag} APMC`,
            commodity: 'Wheat',
            variety: 'Other',
            grade: 'FAQ',
            arrival_date: '22/12/2026',
            min_price: '2600',
            max_price: '2900',
            modal_price: '2750',
          },
        ],
      },
      {
        mode: 'write',
        pool: ingest,
        decisions: portableDecisions,
        supportedCommodities: ['Potato', 'Onion', 'Wheat', 'Tomato', 'Rice'],
        maxObservedDate: '2026-12-22',
      },
    );
    expect(build1Ogd.loaded).toBe(1);
    expect(build1Ogd.rejected).toBe(1);

    const pollutedDistrict = await owner.query(
      `SELECT 1 FROM district_aliases da
        JOIN data_sources ds ON ds.id = da.source_id
       WHERE ds.code = 'ogd_mandi_daily_prices_api' AND da.source_key = 'district|maharashtra|nandurbar'`,
    );
    expect(pollutedDistrict.rowCount).toBe(0);

    // Simulate a fresh database rebuild where baseMarket is created with a brand-new random UUID.
    await owner.query(`DELETE FROM mandi_observations WHERE market_id = $1`, [uuid1Row.id]);
    await owner.query(`DELETE FROM market_aliases WHERE market_id = $1`, [uuid1Row.id]);
    await owner.query(`DELETE FROM markets WHERE id = $1`, [uuid1Row.id]);

    const seedCsv2 = join(dir, `portable-seed2-${tag}.csv`);
    writeFileSync(
      seedCsv2,
      toCsv(A_HEADER, [
        [
          'Maharashtra',
          'Nashik',
          baseMarket,
          'Wheat',
          'Other',
          'FAQ',
          '2450',
          '2850',
          '2650',
          '3/6/2024',
        ],
      ]),
    );
    const seed2 = await runIngestion({
      adapter: DATASETS.A.adapter,
      filePath: seedCsv2,
      mode: 'write',
      pool: ingest,
      decisions: decisionsForSource(decisions, DATASETS.A.adapter.source.code),
    });
    expect(seed2.loaded).toBe(1);

    const uuid2Row = (await owner.query(`SELECT id FROM markets WHERE name = $1`, [baseMarket]))
      .rows[0];
    expect(uuid2Row?.id).toBeTruthy();
    expect(uuid2Row.id).not.toBe(uuid1Row.id);

    // Same untouched canonical market-aliases.csv resolves cleanly to the newly generated market UUID.
    const build2Ogd = await ingestOgdBatch(
      {
        resourceId: DEFAULT_OGD_RESOURCE_ID,
        endpointReference: `https://api.data.gov.in/resource/${DEFAULT_OGD_RESOURCE_ID}`,
        pagesFetched: 1,
        totalReported: 1,
        sourceTitle: 'Current Daily Price',
        sourceCreatedAt: null,
        sourceUpdatedAt: '2026-12-22T15:00:00.000Z',
        truncated: false,
        records: [
          {
            state: 'Maharashtra',
            district: 'Nashik',
            market: `${baseMarket} APMC`,
            commodity: 'Wheat',
            variety: 'Other',
            grade: 'FAQ',
            arrival_date: '22/12/2026',
            min_price: '2620',
            max_price: '2920',
            modal_price: '2780',
          },
        ],
      },
      {
        mode: 'write',
        pool: ingest,
        decisions: portableDecisions,
        supportedCommodities: ['Potato', 'Onion', 'Wheat', 'Tomato', 'Rice'],
        maxObservedDate: '2026-12-22',
      },
    );
    expect(build2Ogd.loaded).toBe(1);
    const rebuiltFact = await owner.query(
      `SELECT market_id FROM mandi_observations
        WHERE observed_date = '2026-12-22' AND source_market_label = $1`,
      [`${baseMarket} APMC`],
    );
    expect(rebuiltFact.rows).toEqual([{ market_id: uuid2Row.id }]);
  });
});
