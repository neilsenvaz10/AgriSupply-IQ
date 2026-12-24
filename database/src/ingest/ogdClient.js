import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { parseDayFirstDate, parseIsoDate, sanitizeMessage } from './util.js';

export const DEFAULT_OGD_ORIGIN = 'https://api.data.gov.in';
export const DEFAULT_OGD_RESOURCE_ID = '9ef84268-d588-465a-a308-a864a43d0070';
export const SECONDARY_OGD_RESOURCE_ID = '35985678-0d79-46b4-9ed6-6f13308a1d24';
export const DEFAULT_OGD_LIMIT = 500;
export const MAX_OGD_LIMIT = 1000;
export const DEFAULT_OGD_MAX_PAGES = 20;
export const DEFAULT_OGD_TIMEOUT_MS = 15_000;
export const DEFAULT_OGD_MAX_RETRIES = 2;
export const DEFAULT_OGD_PAGE_DELAY_MS = 250;

const RESOURCE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Verified resource-specific filter parameter schemas on api.data.gov.in.
 * Primary (9ef84268) serves current daily snapshots and ignores arrival_date filters;
 * Secondary (35985678) uses Title-Case keys and supports historical Arrival_Date filtering.
 */
export const RESOURCE_FILTER_SCHEMAS = Object.freeze({
  [DEFAULT_OGD_RESOURCE_ID]: Object.freeze({
    resourceId: DEFAULT_OGD_RESOURCE_ID,
    sourceTitle: 'Current Daily Price of Various Commodities from Various Markets (Mandi)',
    supportsArrivalDateFilter: false,
    fields: Object.freeze({
      state: 'state',
      district: 'district',
      market: 'market',
      commodity: 'commodity',
      arrivalDate: 'arrival_date',
    }),
  }),
  [SECONDARY_OGD_RESOURCE_ID]: Object.freeze({
    resourceId: SECONDARY_OGD_RESOURCE_ID,
    sourceTitle: 'Variety-wise Daily Market Prices Data of Commodity',
    supportsArrivalDateFilter: true,
    fields: Object.freeze({
      state: 'State',
      district: 'District',
      market: 'Market',
      commodity: 'Commodity',
      arrivalDate: 'Arrival_Date',
    }),
  }),
});

export class OgdConfigurationError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(sanitizeMessage(message));
    this.name = 'OgdConfigurationError';
  }
}

export class OgdFetchError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, retryable?: boolean, truncated?: boolean, overlappingPage?: boolean }} [meta]
   */
  constructor(message, meta = {}) {
    super(sanitizeMessage(message));
    this.name = 'OgdFetchError';
    this.status = meta.status ?? null;
    this.retryable = meta.retryable ?? false;
    this.truncated = meta.truncated ?? false;
    this.overlappingPage = meta.overlappingPage ?? false;
  }
}

/**
 * Strips any occurrence of the secret key before logging or throwing an error.
 *
 * @param {string} text
 * @param {string | null | undefined} apiKey
 */
export function redactOgdSecrets(text, apiKey = null) {
  let clean = sanitizeMessage(text, 1000);
  if (apiKey && apiKey.trim()) {
    clean = clean.split(apiKey.trim()).join('[redacted]');
  }
  return clean;
}

/**
 * Validates and formats the canonical credential-free `endpoint_reference` persisted in PostgreSQL
 * `data_sources` (never includes `api-key` or query parameters).
 *
 * @param {string} [resourceId]
 * @param {string} [origin]
 * @returns {string}
 */
export function cleanOgdEndpointReference(
  resourceId = DEFAULT_OGD_RESOURCE_ID,
  origin = DEFAULT_OGD_ORIGIN,
) {
  const id = String(resourceId ?? '')
    .trim()
    .toLowerCase();
  if (!RESOURCE_UUID.test(id)) {
    throw new OgdConfigurationError('OGD resourceId must be a valid UUID.');
  }
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    throw new OgdConfigurationError('OGD origin must be a valid URL.');
  }
  if (parsed.username || parsed.password) {
    throw new OgdConfigurationError('OGD origin must not embed credentials.');
  }
  if (parsed.protocol !== 'https:' && !LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new OgdConfigurationError('OGD origin must use HTTPS.');
  }
  return `${parsed.origin}/resource/${id}`;
}

/**
 * Returns the verified filter schema for an OGD resource ID.
 *
 * @param {string} [resourceId]
 * @param {{ filterCase?: 'lower' | 'title', supportsArrivalDateFilter?: boolean }} [override]
 */
export function getOgdResourceFilterSchema(resourceId = DEFAULT_OGD_RESOURCE_ID, override = {}) {
  const id = String(resourceId ?? DEFAULT_OGD_RESOURCE_ID)
    .trim()
    .toLowerCase();
  const known = RESOURCE_FILTER_SCHEMAS[/** @type {keyof typeof RESOURCE_FILTER_SCHEMAS} */ (id)];
  if (known) {
    return {
      ...known,
      ...(override.supportsArrivalDateFilter !== undefined
        ? { supportsArrivalDateFilter: override.supportsArrivalDateFilter }
        : {}),
    };
  }
  const useTitle = override.filterCase === 'title';
  return {
    resourceId: id,
    sourceTitle: null,
    supportsArrivalDateFilter: override.supportsArrivalDateFilter ?? true,
    fields: useTitle
      ? {
          state: 'State',
          district: 'District',
          market: 'Market',
          commodity: 'Commodity',
          arrivalDate: 'Arrival_Date',
        }
      : {
          state: 'state',
          district: 'district',
          market: 'market',
          commodity: 'commodity',
          arrivalDate: 'arrival_date',
        },
  };
}

/**
 * Parses `YYYY-MM-DD` or `DD/MM/YYYY` into canonical `YYYY-MM-DD`, failing closed on impossible dates
 * (e.g., 2025-02-29).
 *
 * @param {string} value
 * @returns {string}
 */
export function parseCliDateToIso(value) {
  const trimmed = String(value ?? '').trim();
  const iso = parseIsoDate(trimmed) ?? parseDayFirstDate(trimmed);
  if (!iso) {
    throw new OgdConfigurationError(
      `Invalid OGD date "${trimmed}" (expected YYYY-MM-DD or DD/MM/YYYY).`,
    );
  }
  return iso;
}

/**
 * Converts `YYYY-MM-DD` to OGD's required `DD/MM/YYYY` query filter format.
 *
 * @param {string} isoDate
 * @returns {string}
 */
export function formatIsoToOgdDate(isoDate) {
  const iso = parseIsoDate(isoDate);
  if (!iso) {
    throw new OgdConfigurationError(`Invalid ISO calendar date "${isoDate}".`);
  }
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/**
 * Generates an inclusive, deterministic list of `YYYY-MM-DD` strings across month/year boundaries
 * and leap years using UTC calendar math.
 *
 * @param {string} fromInput
 * @param {string} toInput
 * @param {{ maxDays?: number }} [options]
 * @returns {string[]}
 */
export function iterateIsoDateRange(fromInput, toInput, options = {}) {
  const fromIso = parseCliDateToIso(fromInput);
  const toIso = parseCliDateToIso(toInput);
  if (fromIso > toIso) {
    throw new OgdConfigurationError(
      `--from-date (${fromIso}) must not be after --to-date (${toIso}).`,
    );
  }
  const maxDays = options.maxDays ?? 2000;
  const startMs = Date.parse(`${fromIso}T00:00:00Z`);
  const endMs = Date.parse(`${toIso}T00:00:00Z`);
  const totalDays = Math.round((endMs - startMs) / 86_400_000) + 1;
  if (totalDays > maxDays) {
    throw new OgdConfigurationError(`Date range (${totalDays} days) exceeds limit of ${maxDays}.`);
  }
  /** @type {string[]} */
  const dates = [];
  for (let i = 0; i < totalDays; i += 1) {
    dates.push(new Date(startMs + i * 86_400_000).toISOString().slice(0, 10));
  }
  return dates;
}

/**
 * Builds query `filters[...]` pairs matching the resource schema and normalizes OGD `DD/MM/YYYY`
 * arrival dates. Throws when arrivalDate filtering is attempted on the primary resource unless
 * explicitly allowed.
 *
 * @param {string} resourceId
 * @param {{ state?: string, district?: string, market?: string, commodity?: string, arrivalDate?: string }} [filters]
 * @param {{ allowUnsupportedDateFilter?: boolean, filterCase?: 'lower' | 'title' }} [options]
 */
export function buildOgdFilterParams(resourceId, filters = {}, options = {}) {
  const schema = getOgdResourceFilterSchema(resourceId, options);
  if (
    filters.arrivalDate &&
    !schema.supportsArrivalDateFilter &&
    !options.allowUnsupportedDateFilter
  ) {
    throw new OgdConfigurationError(
      `Primary OGD resource ${schema.resourceId} ignores historical arrival_date filters; use secondary resource ${SECONDARY_OGD_RESOURCE_ID} for date-filtered requests.`,
    );
  }
  /** @type {Array<[string, string]>} */
  const pairs = [];
  if (filters.state) pairs.push([`filters[${schema.fields.state}]`, String(filters.state).trim()]);
  if (filters.district)
    pairs.push([`filters[${schema.fields.district}]`, String(filters.district).trim()]);
  if (filters.market)
    pairs.push([`filters[${schema.fields.market}]`, String(filters.market).trim()]);
  if (filters.commodity)
    pairs.push([`filters[${schema.fields.commodity}]`, String(filters.commodity).trim()]);
  if (filters.arrivalDate) {
    const iso = parseCliDateToIso(filters.arrivalDate);
    pairs.push([`filters[${schema.fields.arrivalDate}]`, formatIsoToOgdDate(iso)]);
  }
  return { schema, pairs };
}

/**
 * Reads `DATA_GOV_IN_API_KEY` from local environment configuration. Fails closed without making
 * network calls or inventing credentials if absent.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function readOgdApiKey(env = process.env) {
  const raw = env['DATA_GOV_IN_API_KEY'];
  const key = typeof raw === 'string' ? raw.trim() : '';
  if (!key) {
    throw new OgdConfigurationError(
      'DATA_GOV_IN_API_KEY is not configured in local environment. Live data.gov.in validation and ingestion remain blocked until the owner supplies a key.',
    );
  }
  if (/[\s\r\n]/.test(key)) {
    throw new OgdConfigurationError('DATA_GOV_IN_API_KEY contains invalid whitespace.');
  }
  return key;
}

/**
 * Normalizes epoch timestamps (seconds or milliseconds) or ISO timestamps returned by data.gov.in
 * into UTC ISO-8601 strings.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
export function normalizeOgdTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const text = String(value).trim();
  if (/^\d{10,13}$/.test(text)) {
    const n = Number(text);
    const ms = text.length >= 13 ? n : n * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}

/** @param {string | null} header @param {number} fallbackMs */
function parseRetryAfterMs(header, fallbackMs) {
  if (!header) return fallbackMs;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(Math.round(seconds * 1000), 15_000);
  }
  return fallbackMs;
}

/**
 * Deterministic canonical signature for one raw OGD record to detect duplicate rows and
 * overlapping pages across offset pagination.
 *
 * @param {Record<string, unknown>} record
 * @returns {string}
 */
export function canonicalOgdRecordSignature(record) {
  const entries = Object.entries(record)
    .map(([k, v]) => [
      k.trim().toLowerCase(),
      v === null || v === undefined ? '' : String(v).trim(),
    ])
    .sort((a, b) => a[0].localeCompare(b[0]));
  return JSON.stringify(entries);
}

/**
 * Computes a deterministic SHA-256 fingerprint of the API field schema returned by data.gov.in.
 *
 * @param {Record<string, unknown>} payload
 * @param {Record<string, unknown>[]} records
 */
export function computeSchemaFingerprint(payload, records) {
  /** @type {string[]} */
  let descriptors = [];
  if (Array.isArray(payload['field']) && payload['field'].length > 0) {
    descriptors = payload['field']
      .map((f) => {
        if (!f || typeof f !== 'object') return String(f);
        const rec = /** @type {Record<string, unknown>} */ (f);
        return `${String(rec['id'] ?? '').trim()}:${String(rec['type'] ?? '').trim()}`;
      })
      .sort();
  } else if (records.length > 0) {
    descriptors = Object.keys(records[0]).sort();
  }
  return createHash('sha256').update(JSON.stringify(descriptors)).digest('hex');
}

/**
 * Fetches one or more pages from an official data.gov.in resource endpoint cleanly using bounded
 * timeouts, manual redirect blocking, resource-aware filter schemas, overlap detection,
 * truncation fail-closed checks, polite pacing, and bounded retries on 429 / 5xx / timeout errors.
 *
 * @param {{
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
 *   filterCase?: 'lower' | 'title',
 *   filters?: { state?: string, district?: string, market?: string, commodity?: string, arrivalDate?: string },
 *   fetchImpl?: typeof fetch,
 *   signal?: AbortSignal,
 * }} [options]
 */
export async function fetchOgdMandiRecords(options = {}) {
  const apiKey = readOgdApiKey(options.env ?? process.env);
  const resourceId = (options.resourceId ?? DEFAULT_OGD_RESOURCE_ID).trim().toLowerCase();
  const endpointReference = cleanOgdEndpointReference(
    resourceId,
    options.origin ?? DEFAULT_OGD_ORIGIN,
  );
  const { schema, pairs: filterPairs } = buildOgdFilterParams(resourceId, options.filters, {
    ...(options.allowUnsupportedDateFilter !== undefined
      ? { allowUnsupportedDateFilter: options.allowUnsupportedDateFilter }
      : {}),
    ...(options.filterCase ? { filterCase: options.filterCase } : {}),
  });

  const limit = options.limit ?? DEFAULT_OGD_LIMIT;
  const startOffset = options.offset ?? 0;
  const maxPages = options.maxPages ?? DEFAULT_OGD_MAX_PAGES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_OGD_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? DEFAULT_OGD_MAX_RETRIES;
  const retryDelayMs = options.retryDelayMs ?? 300;
  const pageDelayMs = options.pageDelayMs ?? (options.fetchImpl ? 0 : DEFAULT_OGD_PAGE_DELAY_MS);
  const failOnTruncation = options.failOnTruncation ?? true;
  const strictRecords = options.strictRecords ?? false;
  const doFetch = options.fetchImpl ?? globalThis.fetch;

  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_OGD_LIMIT) {
    throw new OgdConfigurationError(
      `OGD page limit must be an integer between 1 and ${MAX_OGD_LIMIT}.`,
    );
  }
  if (!Number.isInteger(startOffset) || startOffset < 0) {
    throw new OgdConfigurationError('OGD offset must be a non-negative integer.');
  }
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 500) {
    throw new OgdConfigurationError('OGD maxPages must be an integer between 1 and 500.');
  }

  /** @type {Array<Record<string, unknown>>} */
  const records = [];
  const seenSignatures = new Set();
  let duplicateRecordsInFetch = 0;
  let overlappingPagesDetected = 0;
  let offset = startOffset;
  let pagesFetched = 0;
  /** @type {number | null} */
  let totalReported = null;
  /** @type {string | null} */
  let sourceUpdatedAt = null;
  /** @type {string | null} */
  let sourceCreatedAt = null;
  /** @type {string | null} */
  let sourceTitle = schema.sourceTitle;
  /** @type {string | null} */
  let schemaFingerprint = null;
  let truncated = false;
  const fetchedAtUtc = new Date().toISOString();

  while (pagesFetched < maxPages) {
    if (pagesFetched > 0 && pageDelayMs > 0) {
      await delay(pageDelayMs, undefined, options.signal ? { signal: options.signal } : undefined);
    }

    const url = new URL(endpointReference);
    url.searchParams.set('api-key', apiKey);
    url.searchParams.set('format', 'json');
    url.searchParams.set('offset', String(offset));
    url.searchParams.set('limit', String(limit));
    for (const [k, v] of filterPairs) {
      url.searchParams.set(k, v);
    }

    const payload = await fetchPageWithRetry(doFetch, url.toString(), {
      apiKey,
      timeoutMs,
      maxRetries,
      retryDelayMs,
      ...(options.signal ? { signal: options.signal } : {}),
    });

    pagesFetched += 1;
    if (
      totalReported === null &&
      typeof payload['total'] === 'number' &&
      Number.isFinite(payload['total'])
    ) {
      totalReported = payload['total'];
    }
    if (!sourceUpdatedAt) {
      sourceUpdatedAt =
        normalizeOgdTimestamp(payload['updated_date'] ?? payload['updated']) ?? null;
    }
    if (!sourceCreatedAt) {
      sourceCreatedAt =
        normalizeOgdTimestamp(payload['created_date'] ?? payload['created']) ?? null;
    }
    if (typeof payload['title'] === 'string' && payload['title'].trim()) {
      sourceTitle = payload['title'].trim();
    }

    const pageRecords = payload['records'];
    if (!Array.isArray(pageRecords)) {
      throw new OgdFetchError('OGD response payload does not contain a records array.');
    }

    if (pageRecords.length === 0) {
      if (totalReported !== null && offset < totalReported) {
        throw new OgdFetchError(
          `OGD endpoint returned an empty page at offset=${offset} while total=${totalReported} records remain.`,
        );
      }
      break;
    }

    let newInPage = 0;
    for (const item of pageRecords) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        if (strictRecords) {
          throw new OgdFetchError(`OGD endpoint returned a non-object record at offset=${offset}.`);
        }
        records.push({ __malformed_record: String(item) });
        newInPage += 1;
        continue;
      }
      const obj = /** @type {Record<string, unknown>} */ (item);
      const sig = canonicalOgdRecordSignature(obj);
      if (seenSignatures.has(sig)) {
        duplicateRecordsInFetch += 1;
      } else {
        seenSignatures.add(sig);
        newInPage += 1;
        records.push(obj);
      }
    }

    if (!schemaFingerprint) {
      schemaFingerprint = computeSchemaFingerprint(payload, records);
    }

    const isFinalTailSlice =
      pageRecords.length < limit &&
      totalReported !== null &&
      offset + pageRecords.length >= totalReported;
    if (pagesFetched > 1 && newInPage === 0 && !isFinalTailSlice) {
      throw new OgdFetchError(
        `OGD pagination returned a completely overlapping page at offset=${offset} (possible offset drift).`,
        { overlappingPage: true },
      );
    }

    offset += pageRecords.length;
    if (totalReported !== null && offset >= totalReported) break;
    if (pageRecords.length < limit) break;
    if (pagesFetched >= maxPages) {
      truncated = true;
      break;
    }
  }

  if (!schemaFingerprint) {
    schemaFingerprint = computeSchemaFingerprint({}, []);
  }

  if (truncated && failOnTruncation) {
    throw new OgdFetchError(
      `OGD fetch truncated at maxPages=${maxPages} (${records.length} of ${totalReported ?? 'unknown'} records fetched). Refusing incomplete sync.`,
      { truncated: true },
    );
  }

  return {
    resourceId,
    endpointReference,
    fetchedAtUtc,
    requestedFilters: Object.fromEntries(filterPairs),
    pagesFetched,
    totalReported,
    sourceTitle,
    sourceCreatedAt,
    sourceUpdatedAt,
    truncated,
    duplicateRecordsInFetch,
    overlappingPagesDetected,
    schemaFingerprint,
    records,
  };
}

/**
 * @param {typeof fetch} doFetch
 * @param {string} url
 * @param {{ apiKey: string, timeoutMs: number, maxRetries: number, retryDelayMs: number, signal?: AbortSignal }} cfg
 * @returns {Promise<Record<string, unknown>>}
 */
async function fetchPageWithRetry(doFetch, url, cfg) {
  let attempt = 0;
  for (;;) {
    const controller = new AbortController();
    let timedOut = false;
    const onParentAbort = () => controller.abort(cfg.signal?.reason);
    if (cfg.signal) {
      if (cfg.signal.aborted) controller.abort(cfg.signal.reason);
      else cfg.signal.addEventListener('abort', onParentAbort, { once: true });
    }
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, cfg.timeoutMs);

    try {
      const response = await doFetch(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'manual',
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        throw new OgdFetchError(
          `OGD endpoint returned unexpected redirect HTTP ${response.status}.`,
          {
            status: response.status,
            retryable: false,
          },
        );
      }

      if (response.status === 429 || response.status >= 500) {
        if (attempt < cfg.maxRetries) {
          attempt += 1;
          const waitMs = parseRetryAfterMs(
            response.headers?.get?.('retry-after') ?? null,
            cfg.retryDelayMs * 2 ** (attempt - 1),
          );
          await delay(waitMs, undefined, cfg.signal ? { signal: cfg.signal } : undefined);
          continue;
        }
        throw new OgdFetchError(`OGD endpoint returned HTTP ${response.status}.`, {
          status: response.status,
          retryable: true,
        });
      }

      if (!response.ok) {
        throw new OgdFetchError(`OGD endpoint returned HTTP ${response.status}.`, {
          status: response.status,
          retryable: false,
        });
      }

      /** @type {unknown} */
      const json = await response.json();
      if (!json || typeof json !== 'object' || Array.isArray(json)) {
        throw new OgdFetchError('OGD endpoint returned a non-object JSON payload.');
      }
      return /** @type {Record<string, unknown>} */ (json);
    } catch (error) {
      if (cfg.signal?.aborted) {
        throw new OgdFetchError('OGD fetch aborted by caller.');
      }
      if (error instanceof OgdFetchError && !error.retryable) {
        throw error;
      }
      const message = timedOut
        ? `OGD request timed out after ${cfg.timeoutMs} ms.`
        : error instanceof Error
          ? error.message
          : String(error);
      if (
        attempt < cfg.maxRetries &&
        (timedOut || !(error instanceof OgdFetchError) || error.retryable)
      ) {
        attempt += 1;
        await delay(
          cfg.retryDelayMs * 2 ** (attempt - 1),
          undefined,
          cfg.signal ? { signal: cfg.signal } : undefined,
        );
        continue;
      }
      throw new OgdFetchError(redactOgdSecrets(message, cfg.apiKey), {
        status: error instanceof OgdFetchError ? (error.status ?? undefined) : undefined,
        retryable: true,
      });
    } finally {
      clearTimeout(timer);
      cfg.signal?.removeEventListener('abort', onParentAbort);
    }
  }
}
