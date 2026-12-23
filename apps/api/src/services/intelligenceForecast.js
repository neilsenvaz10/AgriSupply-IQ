import { HttpError } from '../utils/httpError.js';

/**
 * Bounded Express-to-FastAPI client for ``POST /v1/forecast/mandi-modal``.
 * Mirrors the timeout, response-size, no-redirect, and secret-redaction guarantees of
 * `dependencyHealth.js`. Never exposes `ML_SERVICE_URL` or raw upstream errors.
 */

const MAX_FORECAST_BODY_BYTES = 1024 * 1024;

/**
 * @param {Response} response
 * @param {number} maxBytes
 * @returns {Promise<string | null>}
 */
async function readBoundedText(response, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return await response.text();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Validates that the FastAPI response obeys Milestone 12.1 separation and non-live rules.
 *
 * @param {unknown} data
 * @returns {data is Record<string, any>}
 */
function isValidForecastEnvelope(data) {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return false;
  const d = /** @type {Record<string, any>} */ (data);
  if (d['status'] !== 'available' && d['status'] !== 'unavailable') return false;
  if (typeof d['eligibility'] !== 'object' || d['eligibility'] === null) return false;
  if (typeof d['actuals'] !== 'object' || d['actuals'] === null) return false;
  if (!Array.isArray(d['disclosures'])) return false;
  if (d['meta']?.['data_status'] !== 'historical_snapshot' || d['meta']?.['is_live'] !== false) {
    return false;
  }
  if (d['status'] === 'available') {
    const f = d['forecast'];
    if (typeof f !== 'object' || f === null) return false;
    if (f['is_live_forecast'] !== false) return false;
    if (typeof f['cutoff_date'] !== 'string' || !Array.isArray(f['points'])) return false;
  } else if (d['forecast'] !== null) {
    return false;
  }
  return true;
}

/**
 * Calls FastAPI ``POST {ML_SERVICE_URL}/v1/forecast/mandi-modal`` with strict timeout and
 * safe dependency error mapping.
 *
 * @param {Pick<import('../config/env.js').AppConfig, 'mlServiceUrl' | 'mlServiceTimeoutMs'>} config
 * @param {Record<string, unknown>} payload
 * @param {{ fetchImpl?: typeof fetch, requestId?: string }} [options]
 * @returns {Promise<Record<string, any>>}
 */
export async function requestMandiModalForecast(config, payload, options = {}) {
  if (config.mlServiceUrl === null) {
    throw new HttpError(
      503,
      'DEPENDENCY_UNREACHABLE',
      'The forecasting service is not configured.',
    );
  }

  const doFetch = options.fetchImpl ?? globalThis.fetch;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, config.mlServiceTimeoutMs);

  try {
    const response = await doFetch(`${config.mlServiceUrl}/v1/forecast/mandi-modal`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        ...(options.requestId ? { 'X-Request-Id': options.requestId } : {}),
      },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: controller.signal,
    });

    if (response.status < 200 || response.status >= 300) {
      let upstreamCode = '';
      if (response.status === 503) {
        const errText = await readBoundedText(response, 8192).catch(() => null);
        try {
          upstreamCode = errText ? String(JSON.parse(errText)?.error?.code ?? '') : '';
        } catch {
          upstreamCode = '';
        }
      } else {
        await response.body?.cancel().catch(() => undefined);
      }
      if (upstreamCode === 'REQUEST_TIMEOUT') {
        throw new HttpError(503, 'DEPENDENCY_TIMEOUT', 'The forecasting service timed out.');
      }
      throw new HttpError(
        503,
        'DEPENDENCY_UNREACHABLE',
        'The forecasting service could not process the request.',
      );
    }

    const text = await readBoundedText(response, MAX_FORECAST_BODY_BYTES);
    if (text === null) {
      throw new HttpError(
        503,
        'DEPENDENCY_UNREACHABLE',
        'The forecasting service returned an oversized response.',
      );
    }

    /** @type {unknown} */
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new HttpError(
        503,
        'DEPENDENCY_UNREACHABLE',
        'The forecasting service returned an invalid response.',
      );
    }

    if (!isValidForecastEnvelope(parsed)) {
      throw new HttpError(
        503,
        'DEPENDENCY_UNREACHABLE',
        'The forecasting service returned an unexpected response contract.',
      );
    }

    return parsed;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (timedOut || (error instanceof Error && error.name === 'AbortError')) {
      throw new HttpError(
        503,
        'DEPENDENCY_TIMEOUT',
        'The forecasting service did not answer in time.',
      );
    }
    throw new HttpError(
      503,
      'DEPENDENCY_UNREACHABLE',
      'The forecasting service could not be reached.',
    );
  } finally {
    clearTimeout(timer);
  }
}
