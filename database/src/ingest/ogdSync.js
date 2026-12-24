import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
import {
  DEFAULT_OGD_RESOURCE_ID,
  MAX_OGD_LIMIT,
  OgdConfigurationError,
  OgdFetchError,
  SECONDARY_OGD_RESOURCE_ID,
  cleanOgdEndpointReference,
  computeSchemaFingerprint,
  fetchOgdMandiRecords,
  formatIsoToOgdDate,
  getOgdResourceFilterSchema,
  iterateIsoDateRange,
  parseCliDateToIso,
  readOgdApiKey,
} from './ogdClient.js';
import { readReferenceSet } from './registry/lgd.js';
import { resolverFromReference } from './registry/memory.js';
import { parseOgdDate, sanitizeMessage, sha256 } from './util.js';

const DEFAULT_DATABASE_DIR = fileURLToPath(new URL('../..', import.meta.url));
export const DEFAULT_OGD_SNAPSHOT_ROOT = join(
  DEFAULT_DATABASE_DIR,
  '..',
  '..',
  'AgriSupply-IQ-ogd-snapshots',
);
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const OGD_SOURCE_CODE = 'ogd_mandi_daily_prices_api';
const OGD_SOURCE_NAME =
  'data.gov.in Current Daily Price of Various Commodities from Various Markets (Mandi)';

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

/** @param {string} text @param {string | null} apiKey */
function assertNoSecretLeak(text, apiKey) {
  if (/api[-_]?key=/i.test(text) || (apiKey && apiKey.trim() && text.includes(apiKey.trim()))) {
    throw new OgdConfigurationError(
      'Refusing to persist snapshot/manifest containing an API secret.',
    );
  }
}

/**
 * Writes an immutable file exclusively (`wx`). If the exact content-addressed file already exists,
 * verifies its SHA-256 matches rather than overwriting; throws if content differs.
 *
 * @param {string} filePath
 * @param {string} content
 * @param {string} expectedSha
 */
function writeImmutableTextFile(filePath, content, expectedSha) {
  if (existsSync(filePath)) {
    const existingSha = createHash('sha256').update(readFileSync(filePath, 'utf8')).digest('hex');
    if (existingSha !== expectedSha) {
      throw new Error(`Immutable file collision at ${filePath}: existing SHA-256 differs.`);
    }
    return false;
  }
  writeFileSync(filePath, content, { encoding: 'utf8', flag: 'wx' });
  return true;
}

/** @param {string | null | undefined} value */
function slug(value) {
  const cleaned = String(value ?? 'all')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'all';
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
 * Loads the existing registry inside a strictly `BEGIN READ ONLY` ... `ROLLBACK` transaction.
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
  const sourceCode = options.sourceCode ?? OGD_SOURCE_CODE;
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
 * Persists an immutable raw OGD JSON payload, its normalized CSV snapshot, and a verified manifest
 * JSON file inside `snapshotDir`. Never overwrites existing snapshots and never writes secrets.
 *
 * @param {{
 *   snapshotDir: string,
 *   fetchResult: {
 *     resourceId: string,
 *     endpointReference?: string,
 *     fetchedAtUtc?: string,
 *     requestedFilters?: Record<string, string>,
 *     pagesFetched: number,
 *     totalReported: number | null,
 *     sourceTitle?: string | null,
 *     sourceCreatedAt?: string | null,
 *     sourceUpdatedAt?: string | null,
 *     truncated: boolean,
 *     duplicateRecordsInFetch?: number,
 *     schemaFingerprint?: string,
 *     records: Array<Record<string, unknown>>,
 *   },
 *   csvSnapshot?: { content: string, sha256Hex: string, reportedPeriodStart: string | null, reportedPeriodEnd: string | null },
 *   commodity?: string | null,
 *   requestedDate?: string | null,
 *   requestedRange?: { fromDate: string | null, toDate: string | null } | null,
 *   apiKey?: string | null,
 * }} params
 */
export function persistImmutableOgdBatch({
  snapshotDir,
  fetchResult,
  csvSnapshot = serializeOgdBatchSnapshot(fetchResult.records, fetchResult.sourceUpdatedAt ?? null),
  commodity = null,
  requestedDate = null,
  requestedRange = null,
  apiKey = null,
}) {
  const resourceId = (fetchResult.resourceId || DEFAULT_OGD_RESOURCE_ID).toLowerCase();
  const resourceShort = resourceId.slice(0, 8);
  const schema = getOgdResourceFilterSchema(resourceId);
  const sourceName = fetchResult.sourceTitle ?? schema.sourceTitle ?? OGD_SOURCE_NAME;
  const dateFolder = requestedDate ?? csvSnapshot.reportedPeriodEnd ?? 'current';
  const targetDir = join(snapshotDir, resourceShort, dateFolder);
  mkdirSync(targetDir, { recursive: true });

  const rawObj = {
    resourceId,
    endpointReference: fetchResult.endpointReference ?? cleanOgdEndpointReference(resourceId),
    fetchedAtUtc: fetchResult.fetchedAtUtc ?? new Date().toISOString(),
    requestedFilters: fetchResult.requestedFilters ?? {},
    pagesFetched: fetchResult.pagesFetched,
    totalReported: fetchResult.totalReported,
    sourceTitle: sourceName,
    sourceCreatedAt: fetchResult.sourceCreatedAt ?? null,
    sourceUpdatedAt: fetchResult.sourceUpdatedAt ?? null,
    truncated: Boolean(fetchResult.truncated),
    records: fetchResult.records,
  };
  const rawJsonContent = `${JSON.stringify(rawObj, null, 2)}\n`;
  assertNoSecretLeak(rawJsonContent, apiKey);
  const rawJsonSha256 = sha256(rawJsonContent);

  const tag = `${slug(commodity)}-${dateFolder}-${rawJsonSha256.slice(0, 12)}`;
  const rawJsonFileName = `ogd-${resourceShort}-${tag}.raw.json`;
  const csvFileName = `ogd-${resourceShort}-${csvSnapshot.sha256Hex.slice(0, 12)}.csv`;
  const manifestFileName = `ogd-${resourceShort}-${tag}.manifest.json`;

  const rawJsonPath = join(targetDir, rawJsonFileName);
  const csvPath = join(targetDir, csvFileName);
  const manifestPath = join(targetDir, manifestFileName);

  const apiSchemaFingerprint =
    fetchResult.schemaFingerprint ?? computeSchemaFingerprint({}, fetchResult.records);
  const completionStatus = fetchResult.truncated ? 'incomplete' : 'complete';

  const manifest = {
    resourceId,
    sourceCode: OGD_SOURCE_CODE,
    sourceName,
    commodity: commodity ?? null,
    requestedDate: requestedDate ?? null,
    requestedRange: requestedRange ?? null,
    fetchedAtUtc: rawObj.fetchedAtUtc,
    pagesFetched: fetchResult.pagesFetched,
    rowCount: fetchResult.records.length,
    totalReported: fetchResult.totalReported,
    duplicateRecordsInFetch: fetchResult.duplicateRecordsInFetch ?? 0,
    sha256: rawJsonSha256,
    rawJsonSha256,
    snapshotCsvSha256: csvSnapshot.sha256Hex,
    reportedPeriodStart: csvSnapshot.reportedPeriodStart,
    reportedPeriodEnd: csvSnapshot.reportedPeriodEnd,
    completionStatus,
    truncated: Boolean(fetchResult.truncated),
    apiSchemaFingerprint,
    rawJsonFileName,
    snapshotCsvFileName: csvFileName,
  };
  const manifestContent = `${JSON.stringify(manifest, null, 2)}\n`;
  assertNoSecretLeak(manifestContent, apiKey);
  assertNoSecretLeak(csvSnapshot.content, apiKey);

  writeImmutableTextFile(rawJsonPath, rawJsonContent, rawJsonSha256);
  writeImmutableTextFile(csvPath, csvSnapshot.content, csvSnapshot.sha256Hex);
  const manifestSha = sha256(manifestContent);
  if (existsSync(manifestPath)) {
    const existing = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (
      existing.rawJsonSha256 !== rawJsonSha256 ||
      existing.snapshotCsvSha256 !== csvSnapshot.sha256Hex
    ) {
      throw new Error(`Immutable manifest collision at ${manifestPath}.`);
    }
  } else {
    writeImmutableTextFile(manifestPath, manifestContent, manifestSha);
  }

  return {
    targetDir,
    rawJsonPath,
    csvPath,
    manifestPath,
    manifest,
  };
}

const STRICT_UTC_ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

/**
 * Parses a strict ISO-8601 UTC timestamp string into epoch milliseconds, or throws fail-closed.
 *
 * @param {unknown} value
 * @param {string} label
 */
function parseManifestTimestampMs(value, label) {
  if (typeof value !== 'string' || !STRICT_UTC_ISO_RE.test(value)) {
    throw new Error(`Invalid immutable OGD manifest timestamp in ${label}: expected UTC ISO-8601.`);
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new Error(`Unparseable immutable OGD manifest timestamp in ${label}.`);
  }
  return ms;
}

/**
 * Loads the newest complete, non-truncated immutable OGD batch from `snapshotDir` ordered by
 * validated `fetchedAtUtc` (never filename order), after verifying SHA-256 checksums of both the
 * raw JSON file and CSV snapshot. Fails closed on invalid/ambiguous manifests, missing referenced
 * files, or checksum mismatches — never falling back to an older snapshot.
 *
 * @param {{ snapshotDir: string, resourceId: string, commodity: string, isoDate: string }} params
 */
export function loadVerifiedOgdSnapshot({ snapshotDir, resourceId, commodity, isoDate }) {
  const resourceLower = resourceId.toLowerCase();
  const resourceShort = resourceLower.slice(0, 8);
  const dir = join(snapshotDir, resourceShort, isoDate);
  if (!existsSync(dir)) return null;
  const prefix = `ogd-${resourceShort}-${slug(commodity)}-${isoDate}-`;
  const manifestFiles = readdirSync(dir)
    .filter((f) => f.startsWith(prefix) && f.endsWith('.manifest.json'))
    .sort();
  if (manifestFiles.length === 0) return null;

  /** @type {Array<{ manifestFile: string, manifestPath: string, manifest: any, fetchedAtMs: number }>} */
  const candidates = [];
  for (const manifestFile of manifestFiles) {
    const manifestPath = join(dir, manifestFile);
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    } catch {
      throw new Error(`Invalid JSON in immutable OGD manifest ${manifestFile} (${dir}).`);
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new Error(`Malformed immutable OGD manifest ${manifestFile} (${dir}).`);
    }
    if (manifest.resourceId !== resourceLower || manifest.commodity !== commodity) continue;
    if (manifest.completionStatus !== 'complete' || manifest.truncated) continue;
    const fetchedAtMs = parseManifestTimestampMs(manifest.fetchedAtUtc, manifestFile);
    if (
      typeof manifest.rawJsonFileName !== 'string' ||
      !manifest.rawJsonFileName.trim() ||
      typeof manifest.snapshotCsvFileName !== 'string' ||
      !manifest.snapshotCsvFileName.trim() ||
      typeof manifest.rawJsonSha256 !== 'string' ||
      !manifest.rawJsonSha256.trim() ||
      typeof manifest.snapshotCsvSha256 !== 'string' ||
      !manifest.snapshotCsvSha256.trim()
    ) {
      throw new Error(`Incomplete immutable OGD manifest metadata in ${manifestFile} (${dir}).`);
    }
    candidates.push({ manifestFile, manifestPath, manifest, fetchedAtMs });
  }
  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (b.fetchedAtMs !== a.fetchedAtMs) return b.fetchedAtMs - a.fetchedAtMs;
    return b.manifestFile.localeCompare(a.manifestFile);
  });

  const newest = candidates[0];
  const tiedAtNewest = candidates.filter((c) => c.fetchedAtMs === newest.fetchedAtMs);
  if (tiedAtNewest.length > 1) {
    const distinctDigests = new Set(
      tiedAtNewest.map((c) => `${c.manifest.rawJsonSha256}|${c.manifest.snapshotCsvSha256}`),
    );
    if (distinctDigests.size > 1) {
      throw new Error(
        `Ambiguous immutable OGD manifests in ${dir}: multiple distinct manifests share fetchedAtUtc ${newest.manifest.fetchedAtUtc}.`,
      );
    }
  }

  const { manifestPath, manifest } = newest;
  const rawPath = join(dir, manifest.rawJsonFileName);
  const csvPath = join(dir, manifest.snapshotCsvFileName);
  if (!existsSync(rawPath) || !existsSync(csvPath)) {
    throw new Error(
      `Missing immutable OGD snapshot file(s) referenced by newest manifest ${newest.manifestFile} (${dir}).`,
    );
  }

  const rawSha = sha256(readFileSync(rawPath, 'utf8'));
  const csvSha = sha256(readFileSync(csvPath, 'utf8'));
  if (rawSha !== manifest.rawJsonSha256 || csvSha !== manifest.snapshotCsvSha256) {
    throw new Error(`Corrupted immutable OGD snapshot detected in ${dir}: SHA-256 mismatch.`);
  }

  const rawPayload = JSON.parse(readFileSync(rawPath, 'utf8'));
  return {
    manifestPath,
    manifest,
    fetchResult: {
      resourceId: rawPayload.resourceId,
      endpointReference: rawPayload.endpointReference,
      fetchedAtUtc: rawPayload.fetchedAtUtc,
      requestedFilters: rawPayload.requestedFilters,
      pagesFetched: rawPayload.pagesFetched,
      totalReported: rawPayload.totalReported,
      sourceTitle: rawPayload.sourceTitle,
      sourceCreatedAt: rawPayload.sourceCreatedAt,
      sourceUpdatedAt: rawPayload.sourceUpdatedAt,
      truncated: false,
      duplicateRecordsInFetch: manifest.duplicateRecordsInFetch ?? 0,
      schemaFingerprint: manifest.apiSchemaFingerprint,
      records: rawPayload.records,
    },
  };
}

/**
 * Fetches daily mandi price records from data.gov.in and runs them through `runIngestion` with
 * fail-closed truncation/key checks, immutable snapshots/manifests, and provenance.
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
 *   pageDelayMs?: number,
 *   failOnTruncation?: boolean,
 *   strictRecords?: boolean,
 *   allowUnsupportedDateFilter?: boolean,
 *   filters?: { state?: string, district?: string, market?: string, commodity?: string, arrivalDate?: string },
 *   supportedCommodities?: Iterable<string> | null,
 *   allowNewMarkets?: boolean,
 *   maxObservedDate?: string,
 *   snapshotDir?: string,
 *   requestedDate?: string | null,
 *   requestedRange?: { fromDate: string | null, toDate: string | null } | null,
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
    ...(options.pageDelayMs !== undefined ? { pageDelayMs: options.pageDelayMs } : {}),
    ...(options.failOnTruncation !== undefined
      ? { failOnTruncation: options.failOnTruncation }
      : { failOnTruncation: true }),
    ...(options.strictRecords !== undefined ? { strictRecords: options.strictRecords } : {}),
    ...(options.allowUnsupportedDateFilter !== undefined
      ? { allowUnsupportedDateFilter: options.allowUnsupportedDateFilter }
      : {}),
    ...(options.filters ? { filters: options.filters } : {}),
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  return ingestOgdBatch(fetchResult, options);
}

/**
 * Orchestrates historical date-range backfill or filtered multi-commodity sync against the secondary
 * OGD resource (`35985678`) or daily primary resource (`9ef84268`), using verified immutable
 * snapshots, resumable manifest reuse, and per-batch transactional ingestion.
 *
 * @param {{
 *   mode?: 'dry-run' | 'write',
 *   pool?: import('pg').Pool,
 *   dryRunResolver?: () => import('./resolver.js').Resolver,
 *   decisions?: Map<string, any>,
 *   env?: Record<string, string | undefined>,
 *   resourceId?: string,
 *   origin?: string,
 *   fromDate: string,
 *   toDate: string,
 *   commodities: string[],
 *   supportedCommodities?: Iterable<string> | null,
 *   allowNewMarkets?: boolean,
 *   maxObservedDate?: string,
 *   snapshotDir: string,
 *   limit?: number,
 *   maxPages?: number,
 *   pageDelayMs?: number,
 *   taskDelayMs?: number,
 *   maxRetries?: number,
 *   retryDelayMs?: number,
 *   concurrency?: number,
 *   fetchOnly?: boolean,
 *   reuseCachedSnapshots?: boolean,
 *   fetchImpl?: typeof fetch,
 *   onStep?: (step: Record<string, unknown>) => void,
 * }} options
 */
export async function syncOgdDateRange(options) {
  const env = options.env ?? process.env;
  const apiKey = options.reuseCachedSnapshots
    ? (env['DATA_GOV_IN_API_KEY'] ?? null)
    : readOgdApiKey(env);
  const resourceId = (options.resourceId ?? SECONDARY_OGD_RESOURCE_ID).trim().toLowerCase();
  const schema = getOgdResourceFilterSchema(resourceId);
  if (!schema.supportsArrivalDateFilter) {
    throw new OgdConfigurationError(
      `Resource ${resourceId} does not support historical --from-date/--to-date filtering; use ${SECONDARY_OGD_RESOURCE_ID}.`,
    );
  }
  const fromIso = parseCliDateToIso(options.fromDate);
  const toIso = parseCliDateToIso(options.toDate);
  const dates = iterateIsoDateRange(fromIso, toIso);
  const commodities = options.commodities.map((c) => c.trim()).filter(Boolean);
  if (commodities.length === 0) {
    throw new OgdConfigurationError('At least one commodity is required for OGD date-range sync.');
  }

  /** @type {Array<{ isoDate: string, commodity: string }>} */
  const workItems = [];
  for (const isoDate of dates) {
    for (const commodity of commodities) {
      workItems.push({ isoDate, commodity });
    }
  }

  const concurrency = Math.max(1, Math.min(options.concurrency ?? 1, 6));
  const totals = {
    resourceId,
    fromDate: fromIso,
    toDate: toIso,
    totalTasks: workItems.length,
    completedTasks: 0,
    reusedFromSnapshot: 0,
    fetchedFromApi: 0,
    totalApiRecords: 0,
    pagesFetched: 0,
    read: 0,
    loaded: 0,
    wouldLoad: 0,
    duplicate: 0,
    conflicting: 0,
    rejected: 0,
    truncatedCount: 0,
    manifests: /** @type {any[]} */ ([]),
  };

  // Phase 1: Acquire and verify immutable snapshots (bounded concurrency, resumable)
  /** @type {Map<string, any>} */
  const readyBatches = new Map();
  let nextIdx = 0;
  async function fetchWorker() {
    for (;;) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= workItems.length) return;
      const { isoDate, commodity } = workItems[idx];
      const key = `${isoDate}|${commodity}`;
      const cached =
        options.reuseCachedSnapshots !== false
          ? loadVerifiedOgdSnapshot({
              snapshotDir: options.snapshotDir,
              resourceId,
              commodity,
              isoDate,
            })
          : null;
      if (cached) {
        totals.reusedFromSnapshot += 1;
        totals.totalApiRecords += cached.fetchResult.records.length;
        totals.pagesFetched += cached.fetchResult.pagesFetched;
        totals.manifests.push(cached.manifest);
        readyBatches.set(key, cached.fetchResult);
        options.onStep?.({
          phase: 'reuse',
          isoDate,
          commodity,
          rows: cached.fetchResult.records.length,
        });
        continue;
      }

      if (!apiKey) {
        readOgdApiKey(env);
      }

      const taskDelayMs = options.taskDelayMs ?? (options.fetchImpl ? 0 : 250);
      if (totals.fetchedFromApi > 0 && taskDelayMs > 0) {
        await new Promise((r) => setTimeout(r, taskDelayMs));
      }

      const fetchResult = await fetchOgdMandiRecords({
        env,
        resourceId,
        ...(options.origin ? { origin: options.origin } : {}),
        limit: options.limit ?? MAX_OGD_LIMIT,
        maxPages: options.maxPages ?? 50,
        ...(options.pageDelayMs !== undefined ? { pageDelayMs: options.pageDelayMs } : {}),
        maxRetries: options.maxRetries ?? 4,
        retryDelayMs: options.retryDelayMs ?? 2000,
        failOnTruncation: true,
        filters: { commodity, arrivalDate: formatIsoToOgdDate(isoDate) },
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
      });
      const persisted = persistImmutableOgdBatch({
        snapshotDir: options.snapshotDir,
        fetchResult,
        commodity,
        requestedDate: isoDate,
        requestedRange: { fromDate: fromIso, toDate: toIso },
        apiKey,
      });
      totals.fetchedFromApi += 1;
      totals.totalApiRecords += fetchResult.records.length;
      totals.pagesFetched += fetchResult.pagesFetched;
      totals.manifests.push(persisted.manifest);
      readyBatches.set(key, fetchResult);
      options.onStep?.({ phase: 'fetch', isoDate, commodity, rows: fetchResult.records.length });
    }
  }

  await Promise.all(Array.from({ length: concurrency }, () => fetchWorker()));

  if (options.fetchOnly) {
    totals.completedTasks = workItems.length;
    return totals;
  }

  // Phase 2: Ingest deterministically in chronological (date, commodity) order
  for (const { isoDate, commodity } of workItems) {
    const fetchResult = readyBatches.get(`${isoDate}|${commodity}`);
    const ingestRes = await ingestOgdBatch(fetchResult, {
      mode: options.mode ?? 'dry-run',
      ...(options.pool ? { pool: options.pool } : {}),
      ...(options.dryRunResolver ? { dryRunResolver: options.dryRunResolver } : {}),
      ...(options.decisions ? { decisions: options.decisions } : {}),
      supportedCommodities: options.supportedCommodities ?? commodities,
      allowNewMarkets: Boolean(options.allowNewMarkets),
      maxObservedDate: options.maxObservedDate ?? toIso,
      snapshotDir: join(options.snapshotDir, resourceId.slice(0, 8), isoDate),
      commodity,
      requestedDate: isoDate,
      requestedRange: { fromDate: fromIso, toDate: toIso },
      skipPersistIfExists: true,
    });
    totals.completedTasks += 1;
    totals.read += ingestRes.read ?? 0;
    totals.loaded += ingestRes.loaded ?? 0;
    totals.wouldLoad += ingestRes.wouldLoad ?? 0;
    totals.duplicate += ingestRes.duplicate ?? 0;
    totals.conflicting += ingestRes.conflicting ?? 0;
    totals.rejected += ingestRes.rejected ?? 0;
    options.onStep?.({
      phase: 'ingest',
      isoDate,
      commodity,
      loaded: ingestRes.loaded ?? ingestRes.wouldLoad ?? 0,
      duplicate: ingestRes.duplicate ?? 0,
      conflicting: ingestRes.conflicting ?? 0,
      rejected: ingestRes.rejected ?? 0,
    });
  }

  return totals;
}

/**
 * Ingests an already-fetched OGD payload through the canonical framework. Useful both after
 * `fetchOgdMandiRecords` and in offline deterministic tests.
 *
 * @param {{
 *   resourceId: string,
 *   endpointReference: string,
 *   fetchedAtUtc?: string,
 *   requestedFilters?: Record<string, string>,
 *   pagesFetched: number,
 *   totalReported: number | null,
 *   sourceTitle?: string | null,
 *   sourceCreatedAt: string | null,
 *   sourceUpdatedAt: string | null,
 *   truncated: boolean,
 *   duplicateRecordsInFetch?: number,
 *   schemaFingerprint?: string,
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
 *   commodity?: string | null,
 *   requestedDate?: string | null,
 *   requestedRange?: { fromDate: string | null, toDate: string | null } | null,
 *   skipPersistIfExists?: boolean,
 *   batchSize?: number,
 *   onProgress?: (progress: Record<string, unknown>) => void,
 * }} [options]
 */
export async function ingestOgdBatch(fetchResult, options = {}) {
  if (fetchResult.truncated) {
    throw new OgdFetchError(
      'Refusing to ingest truncated OGD batch: partial pages cannot be marked complete.',
      { truncated: true },
    );
  }

  const snapshot = serializeOgdBatchSnapshot(fetchResult.records, fetchResult.sourceUpdatedAt);
  const resourceId = (fetchResult.resourceId || DEFAULT_OGD_RESOURCE_ID).toLowerCase();
  const resourceShort = resourceId.slice(0, 8);
  const persistSnapshot = Boolean(options.snapshotDir);
  const ephemDir = options.snapshotDir
    ? null
    : join(tmpdir(), `fasalytics-ogd-${snapshot.sha256Hex.slice(0, 8)}`);

  let filePath;
  let fileName;
  /** @type {Record<string, unknown> | null} */
  let manifest = null;

  if (options.snapshotDir) {
    if (options.skipPersistIfExists) {
      fileName = `ogd-${resourceShort}-${snapshot.sha256Hex.slice(0, 12)}.csv`;
      filePath = join(options.snapshotDir, fileName);
      if (!existsSync(filePath)) {
        const persisted = persistImmutableOgdBatch({
          snapshotDir: options.snapshotDir,
          fetchResult,
          csvSnapshot: snapshot,
          commodity: options.commodity ?? null,
          requestedDate: options.requestedDate ?? null,
          requestedRange: options.requestedRange ?? null,
        });
        filePath = persisted.csvPath;
        fileName = persisted.manifest.snapshotCsvFileName;
        manifest = persisted.manifest;
      }
    } else {
      const persisted = persistImmutableOgdBatch({
        snapshotDir: options.snapshotDir,
        fetchResult,
        csvSnapshot: snapshot,
        commodity: options.commodity ?? null,
        requestedDate: options.requestedDate ?? null,
        requestedRange: options.requestedRange ?? null,
      });
      filePath = persisted.csvPath;
      fileName = persisted.manifest.snapshotCsvFileName;
      manifest = persisted.manifest;
    }
  } else {
    const dir = /** @type {string} */ (ephemDir);
    mkdirSync(dir, { recursive: true });
    fileName = `ogd-${resourceShort}-${snapshot.sha256Hex.slice(0, 12)}.csv`;
    filePath = join(dir, fileName);
    writeFileSync(filePath, snapshot.content, 'utf8');
  }

  const datasetVersion =
    fetchResult.sourceUpdatedAt ??
    fetchResult.sourceCreatedAt ??
    `batch:${snapshot.sha256Hex.slice(0, 12)}`;

  try {
    const adapter = createOgdMandiAdapter({
      resourceId,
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
        resourceId,
        endpointReference: fetchResult.endpointReference,
        pagesFetched: fetchResult.pagesFetched,
        totalReported: fetchResult.totalReported,
        sourceCreatedAt: fetchResult.sourceCreatedAt,
        sourceUpdatedAt: fetchResult.sourceUpdatedAt,
        truncated: fetchResult.truncated,
        duplicateRecordsInFetch: fetchResult.duplicateRecordsInFetch ?? 0,
        snapshotSha256: snapshot.sha256Hex,
        snapshotFileName: fileName,
        snapshotPersisted: persistSnapshot,
        manifest,
        reportedPeriodStart: snapshot.reportedPeriodStart,
        reportedPeriodEnd: snapshot.reportedPeriodEnd,
        diagnostics: adapter.getDiagnostics(),
      },
    };
  } finally {
    if (ephemDir) {
      rmSync(ephemDir, { recursive: true, force: true });
    }
  }
}
