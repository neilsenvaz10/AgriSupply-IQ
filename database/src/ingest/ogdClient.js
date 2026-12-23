import { setTimeout as delay } from 'node:timers/promises';
import { sanitizeMessage } from './util.js';

export const DEFAULT_OGD_ORIGIN = 'https://api.data.gov.in';
export const DEFAULT_OGD_RESOURCE_ID = '9ef84268-d588-465a-a308-a864a43d0070';
export const SECONDARY_OGD_RESOURCE_ID = '35985678-0d79-46b4-9ed6-6f13308a1d24';
export const DEFAULT_OGD_LIMIT = 500;
export const MAX_OGD_LIMIT = 1000;
export const DEFAULT_OGD_MAX_PAGES = 20;
export const DEFAULT_OGD_TIMEOUT_MS = 15_000;
export const DEFAULT_OGD_MAX_RETRIES = 2;

const RESOURCE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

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
   * @param {{ status?: number, retryable?: boolean }} [meta]
   */
  constructor(message, meta = {}) {
    super(sanitizeMessage(message));
    this.name = 'OgdFetchError';
    this.status = meta.status ?? null;
    this.retryable = meta.retryable ?? false;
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
    return Math.min(Math.round(seconds * 1000), 5000);
  }
  return fallbackMs;
}

/**
 * Fetches one or more pages from an official data.gov.in resource endpoint cleanly using bounded
 * timeouts, manual redirect blocking, and bounded retries on 429 / 5xx errors.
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
 *   filters?: { state?: string, district?: string, market?: string, commodity?: string, arrivalDate?: string },
 *   fetchImpl?: typeof fetch,
 *   signal?: AbortSignal,
 * }} [options]
 */
export async function fetchOgdMandiRecords(options = {}) {
  const apiKey = readOgdApiKey(options.env ?? process.env);
  const resourceId = options.resourceId ?? DEFAULT_OGD_RESOURCE_ID;
  const endpointReference = cleanOgdEndpointReference(
    resourceId,
    options.origin ?? DEFAULT_OGD_ORIGIN,
  );
  const limit = options.limit ?? DEFAULT_OGD_LIMIT;
  const startOffset = options.offset ?? 0;
  const maxPages = options.maxPages ?? DEFAULT_OGD_MAX_PAGES;
  const timeoutMs = options.timeoutMs ?? DEFAULT_OGD_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? DEFAULT_OGD_MAX_RETRIES;
  const retryDelayMs = options.retryDelayMs ?? 300;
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
  let offset = startOffset;
  let pagesFetched = 0;
  /** @type {number | null} */
  let totalReported = null;
  /** @type {string | null} */
  let sourceUpdatedAt = null;
  /** @type {string | null} */
  let sourceCreatedAt = null;
  /** @type {string | null} */
  let sourceTitle = null;
  let truncated = false;

  while (pagesFetched < maxPages) {
    const url = new URL(endpointReference);
    url.searchParams.set('api-key', apiKey);
    url.searchParams.set('format', 'json');
    url.searchParams.set('offset', String(offset));
    url.searchParams.set('limit', String(limit));
    const f = options.filters ?? {};
    if (f.state) url.searchParams.set('filters[state]', f.state);
    if (f.district) url.searchParams.set('filters[district]', f.district);
    if (f.market) url.searchParams.set('filters[market]', f.market);
    if (f.commodity) url.searchParams.set('filters[commodity]', f.commodity);
    if (f.arrivalDate) url.searchParams.set('filters[arrival_date]', f.arrivalDate);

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
    if (!sourceTitle && typeof payload['title'] === 'string' && payload['title'].trim()) {
      sourceTitle = payload['title'].trim();
    }

    const pageRecords = payload['records'];
    if (!Array.isArray(pageRecords)) {
      throw new OgdFetchError('OGD response payload does not contain a records array.');
    }
    for (const item of pageRecords) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        records.push(/** @type {Record<string, unknown>} */ (item));
      } else {
        records.push({ __malformed_record: String(item) });
      }
    }

    if (pageRecords.length === 0 || pageRecords.length < limit) break;
    offset += pageRecords.length;
    if (totalReported !== null && offset >= totalReported) break;
    if (pagesFetched >= maxPages) {
      truncated = true;
      break;
    }
  }

  return {
    resourceId,
    endpointReference,
    pagesFetched,
    totalReported,
    sourceTitle,
    sourceCreatedAt,
    sourceUpdatedAt,
    truncated,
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
            cfg.retryDelayMs * attempt,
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
          cfg.retryDelayMs * attempt,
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
