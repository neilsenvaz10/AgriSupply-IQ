import { ApiError } from '../api/errors';

/**
 * The signed-in farmer's saved preferences: `GET` / `PUT /api/v1/me` (Milestone 13.1).
 *
 * These are the only requests that carry a credential. The identity is the Firebase ID token; the body never names
 * a person. Responses are validated before use, and a response that does not match is an error, never a guess.
 */

export const PROFILE_PATH = '/api/v1/me';
/** The most commodities one farmer can follow (the API enforces the same limit). */
export const MAX_FOLLOWED_COMMODITIES = 20;

/**
 * @typedef {{ id: string, name: string }} Named
 * @typedef {{ state: Named | null, district: Named | null, market: Named | null, commodities: Named[], updated_at: string | null }} Profile
 * @typedef {{ stateId: string, districtId: string, marketId: string, commodityIds: string[] }} ProfileForm
 */

/** @param {unknown} value @returns {value is Named} */
const isNamed = (value) =>
  typeof value === 'object' &&
  value !== null &&
  typeof (/** @type {any} */ (value).id) === 'string' &&
  typeof (/** @type {any} */ (value).name) === 'string';

/**
 * @param {unknown} body
 * @returns {Profile}
 */
export function parseProfile(body) {
  const data = /** @type {any} */ (body)?.data;
  const place = (/** @type {unknown} */ v) => v === null || isNamed(v);
  if (
    typeof data !== 'object' ||
    data === null ||
    !place(data.state) ||
    !place(data.district) ||
    !place(data.market) ||
    !Array.isArray(data.commodities) ||
    !data.commodities.every(isNamed) ||
    !(data.updated_at === null || typeof data.updated_at === 'string')
  ) {
    throw new Error('the profile response is not in the expected format');
  }
  return {
    state: data.state,
    district: data.district,
    market: data.market,
    commodities: data.commodities,
    updated_at: data.updated_at,
  };
}

/** The editable form for a saved profile. */
/** @param {Profile} profile @returns {ProfileForm} */
export function formFromProfile(profile) {
  return {
    stateId: profile.state?.id ?? '',
    districtId: profile.district?.id ?? '',
    marketId: profile.market?.id ?? '',
    commodityIds: profile.commodities.map((c) => c.id),
  };
}

/** @param {ProfileForm} form */
export function bodyFromForm(form) {
  return {
    state_id: form.stateId || null,
    district_id: form.stateId ? form.districtId || null : null,
    market_id: form.stateId ? form.marketId || null : null,
    commodity_ids: form.commodityIds,
  };
}

/**
 * @param {ProfileForm} a
 * @param {ProfileForm} b
 */
export function sameForm(a, b) {
  return (
    a.stateId === b.stateId &&
    a.districtId === b.districtId &&
    a.marketId === b.marketId &&
    a.commodityIds.length === b.commodityIds.length &&
    [...a.commodityIds].sort().join(',') === [...b.commodityIds].sort().join(',')
  );
}

export const profileApi = {
  /**
   * @param {import('../api/client').ApiClient} client
   * @param {string} token
   * @param {AbortSignal} [signal]
   */
  get: (client, token, signal) =>
    client.get(PROFILE_PATH, { parse: parseProfile, token, ...(signal ? { signal } : {}) }),
  /**
   * @param {import('../api/client').ApiClient} client
   * @param {string} token
   * @param {ProfileForm} form
   */
  save: (client, token, form) =>
    client.put(PROFILE_PATH, { parse: parseProfile, token, body: bodyFromForm(form) }),
};

/** What the farmer is told when a request fails. Never the server's wording, never a token. */
/** @param {unknown} error */
export function describeProfileError(error) {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'Your sign-in has expired. Please sign in again.';
    if (error.status === 429) return 'Too many requests. Please wait a moment and try again.';
    if (error.status === 503 || error.kind === 'network' || error.kind === 'timeout') {
      return 'Your profile could not be reached. Check your connection and try again.';
    }
    if (error.status === 400) {
      return 'One of your choices is not valid any more. Please re-select your place and crops.';
    }
  }
  return 'Your profile could not be saved. Please try again.';
}
