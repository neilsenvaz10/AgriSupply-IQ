import { Router } from 'express';
import { readOnly } from '../market/db.js';
import { invalid } from '../market/params.js';
import { methodNotAllowed } from '../middleware/methodNotAllowed.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { MAX_COMMODITIES, readProfile, saveProfile } from '../profile/repository.js';
import { HttpError } from '../utils/httpError.js';

/**
 * Personal endpoints, mounted at /api/v1/me (Milestone 13.1). The ONLY authenticated routes of the API.
 *
 *   GET /me   the signed-in farmer's saved preferences (empty when nothing was saved yet)
 *   PUT /me   replace them: state, district, mandi and followed commodities
 *
 * The farmer is the `uid` of the verified Firebase ID token (`requireAuth`). The body is validated strictly:
 * unknown fields (including any attempt to send a `uid`) are rejected, so identity can only come from the token.
 * Responses are never cached and never contain the uid, the phone number or the token.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS = ['state_id', 'district_id', 'market_id', 'commodity_ids'];

/**
 * @param {unknown} value
 * @param {string} name
 * @returns {string | null}
 */
function optionalUuid(value, name) {
  if (value === null) return null;
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw invalid(`"${name}" must be a UUID or null.`);
  }
  return value.toLowerCase();
}

/**
 * @param {unknown} body
 * @returns {import('../profile/repository.js').ProfileInput}
 */
export function parseProfileBody(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('The body must be a JSON object.');
  }
  const record = /** @type {Record<string, unknown>} */ (body);
  for (const key of Object.keys(record)) {
    if (!FIELDS.includes(key)) throw invalid(`Unknown field "${key.slice(0, 40)}".`);
  }
  for (const key of FIELDS) {
    if (!(key in record)) throw invalid(`"${key}" is required (use null or [] to clear it).`);
  }
  const ids = record['commodity_ids'];
  if (!Array.isArray(ids)) throw invalid('"commodity_ids" must be an array.');
  if (ids.length > MAX_COMMODITIES) {
    throw invalid(`"commodity_ids" may hold at most ${MAX_COMMODITIES} commodities.`);
  }
  const commodityIds = ids.map((id) => {
    if (typeof id !== 'string' || !UUID.test(id)) {
      throw invalid('"commodity_ids" must contain only UUIDs.');
    }
    return id.toLowerCase();
  });
  if (new Set(commodityIds).size !== commodityIds.length) {
    throw invalid('"commodity_ids" must not repeat a commodity.');
  }
  return {
    stateId: optionalUuid(record['state_id'], 'state_id'),
    districtId: optionalUuid(record['district_id'], 'district_id'),
    marketId: optionalUuid(record['market_id'], 'market_id'),
    commodityIds,
  };
}

/**
 * @param {import('../database/pool.js').PoolLike | undefined} pool
 * @param {{ verifyToken?: import('../auth/firebaseVerifier.js').TokenVerifier,
 *   limiters?: Pick<ReturnType<typeof import('../middleware/rateLimit.js').createRateLimiters>, 'profileIp' | 'authFailures' | 'profileRead' | 'profileWrite'>,
 *   logger?: import('../utils/logger.js').Logger }} [options]
 */
export function createMeRouter(pool, options = {}) {
  const router = Router();
  const auth = requireAuth(options.verifyToken, options.logger);
  const pass = /** @type {import('express').RequestHandler} */ ((_req, _res, next) => next());
  const {
    profileIp = pass,
    authFailures = pass,
    profileRead = pass,
    profileWrite = pass,
  } = options.limiters ?? {};
  const respond = (/** @type {import('express').Response} */ res, profile) => {
    res.json({
      data: profile,
      meta: { notice: 'Your saved preferences. They are private to your account.' },
    });
  };
  router.use('/me', (_req, res, next) => {
    // Personal data: never stored by a browser cache or a shared proxy.
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router
    .route('/me')
    // Cheapest first: per client address, then rejected-token count, then the (more expensive) token check, and only
    // then the per-farmer limits that need a verified identity.
    .all(profileIp, authFailures, auth)
    .get(profileRead, async (_req, res) => {
      const { uid } = res.locals['auth'];
      respond(res, await readOnly(pool, (c) => readProfile(c, uid)));
    })
    .put(profileWrite, async (req, res) => {
      if (!req.is('application/json')) {
        throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the profile as application/json.');
      }
      const input = parseProfileBody(req.body);
      respond(res, await saveProfile(pool, res.locals['auth'].uid, input));
    })
    .all(methodNotAllowed(['GET', 'PUT']));
  return router;
}
