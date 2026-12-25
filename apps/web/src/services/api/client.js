import { ApiError } from './errors';

/**
 * Turns an unknown JSON value into `T`, or throws. Keeps response handling typed and honest.
 *
 * @template T
 * @callback ResponseParser
 * @param {unknown} data
 * @returns {T}
 */

/**
 * @typedef {object} ApiClientOptions
 * @property {string | null} baseUrl Base URL of the Express API gateway. `null` means "not
 *   configured".
 * @property {number} timeoutMs Request timeout in milliseconds.
 * @property {typeof fetch} [fetchImpl] Injectable for tests. Defaults to the global `fetch`.
 */

/**
 * @template T
 * @typedef {object} GetOptions
 * @property {ResponseParser<T>} parse Validates and types the JSON body.
 * @property {AbortSignal} [signal] Caller-supplied cancellation (for example on unmount).
 * @property {string} [token] A Firebase ID token, sent as `Authorization: Bearer`. Only personal endpoints
 *   (`/api/v1/me`) take one; public requests never carry credentials.
 * @property {number} [timeoutMs] Optional per-request timeout override in milliseconds.
 */

/**
 * @template T
 * @typedef {GetOptions<T> & { body: unknown }} PutOptions
 */

/**
 * @typedef {object} ApiClient
 * @property {string | null} baseUrl
 * @property {number} timeoutMs
 * @property {<T>(path: string, options: GetOptions<T>) => Promise<T>} get Resolves with the
 *   parsed body, or rejects with an `ApiError`. Never resolves with fabricated data.
 * @property {<T>(path: string, options: PutOptions<T>) => Promise<T>} put Sends a JSON body; same guarantees.
 * @property {<T>(path: string, options: PutOptions<T>) => Promise<T>} post Sends a JSON body via POST; same guarantees.
 */

/**
 * @param {string} baseUrl
 * @param {string} path
 * @returns {string}
 */
function joinUrl(baseUrl, path) {
  return `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
}

/**
 * Minimal typed fetch wrapper.
 * Guarantees: configurable base URL, request timeout, one error type (`ApiError`),
 * and no fabricated data: every failure rejects.
 *
 * @param {ApiClientOptions} options
 * @returns {ApiClient}
 */
export function createApiClient(options) {
  const { baseUrl, timeoutMs } = options;
  /**
   * @template T
   * @param {'GET' | 'PUT' | 'POST'} method
   * @param {string} path
   * @param {GetOptions<T> & { body?: unknown }} options
   * @returns {Promise<T>}
   */
  async function send(
    method,
    path,
    { parse, signal, token, body: payload, timeoutMs: overrideTimeoutMs },
  ) {
    if (baseUrl === null) {
      throw new ApiError('config', 'API base URL is not configured (VITE_API_BASE_URL).');
    }
    const url = joinUrl(baseUrl, path);
    const effectiveTimeoutMs =
      typeof overrideTimeoutMs === 'number' &&
      Number.isFinite(overrideTimeoutMs) &&
      overrideTimeoutMs > 0
        ? overrideTimeoutMs
        : timeoutMs;
    const doFetch = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeoutMs);
    const onCallerAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onCallerAbort, { once: true });
    }
    try {
      let response;
      try {
        response = await doFetch(url, {
          method,
          headers: {
            Accept: 'application/json',
            ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
          signal: controller.signal,
        });
      } catch (cause) {
        if (timedOut) {
          throw new ApiError(
            'timeout',
            `No response from ${url} within ${effectiveTimeoutMs} ms.`,
            {
              url,
              cause,
            },
          );
        }
        if (controller.signal.aborted) {
          throw new ApiError('aborted', 'The request was cancelled.', { url, cause });
        }
        throw new ApiError('network', `Could not reach ${url}.`, { url, cause });
      }
      if (!response.ok) {
        throw new ApiError('http', `The API responded with HTTP ${response.status}.`, {
          status: response.status,
          url,
        });
      }
      let body;
      try {
        body = await response.json();
      } catch (cause) {
        throw new ApiError('parse', 'The API response was not valid JSON.', {
          status: response.status,
          url,
          cause,
        });
      }
      try {
        return parse(body);
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : 'unexpected shape';
        throw new ApiError('parse', `The API response was not in the expected format: ${detail}`, {
          status: response.status,
          url,
          cause,
        });
      }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onCallerAbort);
    }
  }
  return {
    baseUrl,
    timeoutMs,
    get: (path, options) => send('GET', path, options),
    put: (path, options) => send('PUT', path, options),
    post: (path, options) => send('POST', path, options),
  };
}
