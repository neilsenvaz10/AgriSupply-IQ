import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import pg from 'pg';
import {
  OGD_SNAPSHOT_COLUMNS,
  createOgdMandiAdapter,
  ogdRecordToSnapshotRow,
} from './adapters/ogdMandi.js';
import { loadResolver, runIngestion } from './framework.js';
import { DEFAULT_OGD_RESOURCE_ID, fetchOgdMandiRecords } from './ogdClient.js';
import { readReferenceSet } from './registry/lgd.js';
import { resolverFromReference } from './registry/memory.js';
import { parseOgdDate, sanitizeMessage, sha256 } from './util.js';

const DEFAULT_DATABASE_DIR = fileURLToPath(new URL('../..', import.meta.url));
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

/** @param {string} url */
function targetSummary(url) {
  const u = new URL(url);
  return {
    host: u.hostname,
    port: u.port || '5432',
    database: u.pathname.replace(/^\//, ''),
    role: decodeURIComponent(u.username),
  };
}

/**
 * Resolves a read-only PostgreSQL URL from environment variables or git-ignored `database/.env`.
 * Returns `null` when unavailable so dry runs can fail safe to offline reference resolution.
 *
 * @param {{ env?: Record<string, string | undefined>, databaseDir?: string, urlEnv?: string }} [options]
 * @returns {string | null}
 */
export function resolveReadOnlyDryRunUrl(options = {}) {
  const env = options.env ?? process.env;
  if (options.urlEnv) {
    const val = env[options.urlEnv];
    return typeof val === 'string' && val.trim() ? val.trim() : null;
  }
  const direct = env['DATABASE_URL'];
  if (typeof direct === 'string' && direct.trim()) return direct.trim();
  const envFile = join(options.databaseDir ?? DEFAULT_DATABASE_DIR, '.env');
  if (!existsSync(envFile)) return null;
  const parsed = parseEnv(readFileSync(envFile, 'utf8'));
  const fileUrl = parsed['DATABASE_URL'];
  return typeof fileUrl === 'string' && fileUrl.trim() ? fileUrl.trim() : null;
}

/**
 * Loads the existing registry (`states`, `districts`, `commodities`, `markets`, `varieties`, and
 * reviewed/source aliases) inside a strictly `BEGIN READ ONLY` ... `ROLLBACK` transaction using the
 * read-only `fasalytics_app` connection. Falls back to LGD CSV reference data only when no DB
 * configuration is present, with an explicit limitation notice.
 *
 * @param {{
 *   url?: string | null,
 *   env?: Record<string, string | undefined>,
 *   databaseDir?: string,
 *   urlEnv?: string,
 *   referenceDir?: string,
 *   decisions: Map<string, any>,
 *   sourceCode?: string,
 *   pgModule?: typeof pg,
 * }} options
 */
export async function loadOgdDryRunResolver(options) {
  const databaseDir = options.databaseDir ?? DEFAULT_DATABASE_DIR;
  const referenceDir = options.referenceDir ?? join(databaseDir, 'reference', 'lgd');
  const sourceCode = options.sourceCode ?? 'ogd_mandi_daily_prices_api';
  const resolvedUrl =
    options.url ??
    resolveReadOnlyDryRunUrl({
      ...(options.env ? { env: options.env } : {}),
      databaseDir,
      ...(options.urlEnv ? { urlEnv: options.urlEnv } : {}),
    });

  if (!resolvedUrl) {
    const ref = await readReferenceSet(referenceDir);
    return {
      resolver: resolverFromReference(ref, options.decisions),
      mode: /** @type {const} */ ('reference_only'),
      target: null,
      counts: {
        states: ref.states.length,
        districts: ref.districts.length,
        commodities: 0,
        markets: 0,
      },
      warning:
        'Read-only PostgreSQL configuration (DATABASE_URL) is unavailable; falling back to LGD CSV reference only. Limitations: registered commodities and existing markets are empty offline, so OGD entity matching cannot succeed without database access.',
    };
  }

  const target = targetSummary(resolvedUrl);
  const pgMod = options.pgModule ?? pg;
  const client = new pgMod.Client({
    connectionString: resolvedUrl,
    connectionTimeoutMillis: 10_000,
  });
  client.on('error', () => undefined);
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    try {
      const src = await client.query('SELECT id FROM data_sources WHERE code = $1', [sourceCode]);
      const sourceId = src.rows[0]?.id ?? ZERO_UUID;
      const resolver = await loadResolver(
        /** @type {import('pg').PoolClient} */ (/** @type {unknown} */ (client)),
        sourceId,
        'dry-run',
        options.decisions,
      );
      const districtCount = [...resolver.districtsByState.values()].reduce(
        (total, map) => total + map.size,
        0,
      );
      return {
        resolver,
        mode: /** @type {const} */ ('database_read_only'),
        target,
        counts: {
          states: resolver.statesByNorm.size,
          districts: districtCount,
          commodities: resolver.commodities.size,
          markets: resolver.markets.size,
        },
        warning: null,
      };
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
    }
  } catch (error) {
    const cleanDetail = sanitizeMessage(error instanceof Error ? error.message : String(error));
    throw new Error(
      `Read-only dry-run resolver failed on ${target.host}:${target.port}/${target.database}: ${cleanDetail}`,
      { cause: error },
    );
  } finally {
    await client.end().catch(() => undefined);
  }
}

/**
 * Formats compact human-readable breakdown lines for OGD identity matches and rejections.
 *
 * @param {{
 *   matchedCount: number,
 *   matchedSamples: Array<{ commodity: string, state: string, district: string, market: string, observedDate: string }>,
 *   rejections: Record<string, { count: number, samples: Array<{ label: string, count: number }> }>,
 * }} diagnostics
 * @returns {string[]}
 */
export function formatOgdDiagnostics(diagnostics) {
  /** @type {string[]} */
  const lines = [];
  if (diagnostics.matchedSamples.length) {
    const sampleText = diagnostics.matchedSamples
      .slice(0, 5)
      .map(
        (m) =>
          `${m.commodity} @ ${m.market} (${m.district ? `${m.district}, ` : ''}${m.state}, ${m.observedDate})`,
      )
      .join('; ');
    lines.push(`  matched sample(s) [${diagnostics.matchedCount} total]: ${sampleText}`);
  }
  const labels = /** @type {Array<[string, string]>} */ ([
    ['unsupported_commodity', 'unsupported commodities'],
    ['unmapped_commodity', 'unmapped commodities'],
    ['ambiguous_commodity', 'ambiguous commodities'],
    ['unmapped_state', 'unmapped states'],
    ['ambiguous_state', 'ambiguous states'],
    ['unmapped_market', 'unmapped markets'],
    ['ambiguous_market', 'ambiguous markets'],
    ['invalid_date', 'invalid/out-of-window dates'],
    ['unsupported_unit', 'unsupported units'],
    ['other', 'other/price/structural rejections'],
  ]);
  for (const [key, title] of labels) {
    const bucket = diagnostics.rejections?.[key];
    if (!bucket || bucket.count === 0) continue;
    const samples = bucket.samples.map((s) => `"${s.label}" (${s.count})`).join(', ');
    lines.push(`  ${title}: ${bucket.count}${samples ? ` — ${samples}` : ''}`);
  }
  return lines;
}

/** @param {string} cell */
function escapeCsv(cell) {
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/**
 * Serializes fetched OGD JSON records to a deterministic RFC-4180 snapshot CSV containing NO
 * credentials, while computing the observed period bounds for `source_files` provenance.
 *
 * @param {Array<Record<string, unknown>>} records
 * @param {string | null} sourceUpdatedAt
 */
export function serializeOgdBatchSnapshot(records, sourceUpdatedAt = null) {
  const lines = [OGD_SNAPSHOT_COLUMNS.join(',')];
  /** @type {string | null} */
  let periodStart = null;
  /** @type {string | null} */
  let periodEnd = null;
  const arrivalIndex = OGD_SNAPSHOT_COLUMNS.indexOf('arrival_date');

  for (const record of records) {
    const row = ogdRecordToSnapshotRow(record, sourceUpdatedAt);
    lines.push(row.map(escapeCsv).join(','));
    const parsedDate = parseOgdDate(row[arrivalIndex]);
    if (parsedDate) {
      if (!periodStart || parsedDate < periodStart) periodStart = parsedDate;
      if (!periodEnd || parsedDate > periodEnd) periodEnd = parsedDate;
    }
  }

  const content = `${lines.join('\n')}\n`;
  return {
    content,
    sha256Hex: sha256(content),
    reportedPeriodStart: periodStart,
    reportedPeriodEnd: periodEnd,
  };
}

/**
 * Fetches daily mandi price records from data.gov.in (or fails closed when `DATA_GOV_IN_API_KEY`
 * is absent) and runs them through `runIngestion` with full batch provenance, exact identity
 * guards, quarantine, duplicate detection, and conflict capture.
 *
 * @param {{
 *   mode?: 'dry-run' | 'write',
 *   pool?: import('pg').Pool,
 *   dryRunResolver?: () => import('./resolver.js').Resolver,
 *   decisions?: Map<string, any>,
 *   env?: Record<string, string | undefined>,
 *   resourceId?: string,
 *   origin?: string,
 *   limit?: number,
 *   offset?: number,
 *   maxPages?: number,
 *   timeoutMs?: number,
 *   maxRetries?: number,
 *   retryDelayMs?: number,
 *   filters?: { state?: string, district?: string, market?: string, commodity?: string, arrivalDate?: string },
 *   supportedCommodities?: Iterable<string> | null,
 *   allowNewMarkets?: boolean,
 *   maxObservedDate?: string,
 *   snapshotDir?: string,
 *   batchSize?: number,
 *   fetchImpl?: typeof fetch,
 *   onProgress?: (progress: Record<string, unknown>) => void,
 * }} [options]
 */
export async function syncOgdMandiPrices(options = {}) {
  const fetchResult = await fetchOgdMandiRecords({
    ...(options.env ? { env: options.env } : {}),
    ...(options.resourceId ? { resourceId: options.resourceId } : {}),
    ...(options.origin ? { origin: options.origin } : {}),
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
    ...(options.offset !== undefined ? { offset: options.offset } : {}),
    ...(options.maxPages !== undefined ? { maxPages: options.maxPages } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
    ...(options.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
    ...(options.filters ? { filters: options.filters } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  return ingestOgdBatch(fetchResult, options);
}

/**
 * Ingests an already-fetched OGD payload through the canonical framework. Useful both after
 * `fetchOgdMandiRecords` and in offline deterministic tests.
 *
 * @param {{
 *   resourceId: string,
 *   endpointReference: string,
 *   pagesFetched: number,
 *   totalReported: number | null,
 *   sourceTitle: string | null,
 *   sourceCreatedAt: string | null,
 *   sourceUpdatedAt: string | null,
 *   truncated: boolean,
 *   records: Array<Record<string, unknown>>,
 * }} fetchResult
 * @param {{
 *   mode?: 'dry-run' | 'write',
 *   pool?: import('pg').Pool,
 *   dryRunResolver?: () => import('./resolver.js').Resolver,
 *   decisions?: Map<string, any>,
 *   supportedCommodities?: Iterable<string> | null,
 *   allowNewMarkets?: boolean,
 *   maxObservedDate?: string,
 *   snapshotDir?: string,
 *   batchSize?: number,
 *   onProgress?: (progress: Record<string, unknown>) => void,
 * }} [options]
 */
export async function ingestOgdBatch(fetchResult, options = {}) {
  const snapshot = serializeOgdBatchSnapshot(fetchResult.records, fetchResult.sourceUpdatedAt);
  const resourceShort = (fetchResult.resourceId || DEFAULT_OGD_RESOURCE_ID).slice(0, 8);
  const persistSnapshot = Boolean(options.snapshotDir);
  const dir =
    options.snapshotDir ?? join(tmpdir(), `fasalytics-ogd-${snapshot.sha256Hex.slice(0, 8)}`);
  mkdirSync(dir, { recursive: true });
  const fileName = `ogd-${resourceShort}-${snapshot.sha256Hex.slice(0, 12)}.csv`;
  const filePath = join(dir, fileName);
  writeFileSync(filePath, snapshot.content, 'utf8');

  const datasetVersion =
    fetchResult.sourceUpdatedAt ??
    fetchResult.sourceCreatedAt ??
    `batch:${snapshot.sha256Hex.slice(0, 12)}`;

  try {
    const adapter = createOgdMandiAdapter({
      resourceId: fetchResult.resourceId,
      ...(options.supportedCommodities !== undefined
        ? { supportedCommodities: options.supportedCommodities }
        : {}),
      ...(options.allowNewMarkets !== undefined
        ? { allowNewMarkets: options.allowNewMarkets }
        : {}),
      ...(options.maxObservedDate !== undefined
        ? { maxObservedDate: options.maxObservedDate }
        : {}),
      fileMetadata: {
        datasetVersion,
        reportedPeriodStart: snapshot.reportedPeriodStart,
        reportedPeriodEnd: snapshot.reportedPeriodEnd,
      },
    });

    const ingestResult = await runIngestion({
      adapter,
      filePath,
      mode: options.mode ?? 'dry-run',
      ...(options.pool ? { pool: options.pool } : {}),
      ...(options.dryRunResolver ? { dryRunResolver: options.dryRunResolver } : {}),
      ...(options.decisions ? { decisions: options.decisions } : {}),
      batchSize: options.batchSize ?? 500,
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    });

    return {
      ...ingestResult,
      ogd: {
        resourceId: fetchResult.resourceId,
        endpointReference: fetchResult.endpointReference,
        pagesFetched: fetchResult.pagesFetched,
        totalReported: fetchResult.totalReported,
        sourceCreatedAt: fetchResult.sourceCreatedAt,
        sourceUpdatedAt: fetchResult.sourceUpdatedAt,
        truncated: fetchResult.truncated,
        snapshotSha256: snapshot.sha256Hex,
        snapshotFileName: fileName,
        snapshotPersisted: persistSnapshot,
        reportedPeriodStart: snapshot.reportedPeriodStart,
        reportedPeriodEnd: snapshot.reportedPeriodEnd,
        diagnostics: adapter.getDiagnostics(),
      },
    };
  } finally {
    if (!persistSnapshot) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
