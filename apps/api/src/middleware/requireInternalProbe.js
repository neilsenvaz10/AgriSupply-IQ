import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../utils/httpError.js';

/**
 * Protects internal operational endpoints (`/ready`, `/health/dependencies`) when
 * `INTERNAL_HEALTH_TOKEN` is configured (required in `NODE_ENV=production`).
 *
 * Accepts either:
 *   - `Authorization: Bearer <token>`
 *   - `X-Internal-Probe-Token: <token>`
 *
 * Compares SHA-256 digests with `timingSafeEqual` so neither length nor prefix leaks timing.
 * Never logs or echoes the supplied token or expected token.
 * Public liveness (`/health`) is intentionally NOT wrapped by this middleware.
 *
 * @param {string | null} expectedToken
 * @returns {import('express').RequestHandler}
 */
export function requireInternalProbe(expectedToken) {
  if (!expectedToken) {
    return (_req, _res, next) => next();
  }
  const expectedDigest = createHash('sha256').update(expectedToken, 'utf8').digest();

  return (req, res, next) => {
    const headerToken = extractProbeToken(req);
    if (headerToken === null) {
      res.setHeader('Cache-Control', 'no-store');
      next(new HttpError(403, 'FORBIDDEN', 'This operational endpoint is restricted.'));
      return;
    }
    const providedDigest = createHash('sha256').update(headerToken, 'utf8').digest();
    if (!timingSafeEqual(providedDigest, expectedDigest)) {
      res.setHeader('Cache-Control', 'no-store');
      next(new HttpError(403, 'FORBIDDEN', 'This operational endpoint is restricted.'));
      return;
    }
    next();
  };
}

/**
 * @param {import('express').Request} req
 * @returns {string | null}
 */
function extractProbeToken(req) {
  const direct = req.header('x-internal-probe-token');
  if (typeof direct === 'string' && direct.trim() !== '') {
    return direct.trim();
  }
  const auth = req.header('authorization');
  if (typeof auth === 'string') {
    const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (match?.[1]) return match[1];
  }
  return null;
}
