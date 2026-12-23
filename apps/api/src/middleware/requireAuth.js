import { InvalidTokenError } from '../auth/firebaseVerifier.js';
import { HttpError } from '../utils/httpError.js';

/** Longest ID token accepted. Real Firebase tokens are about 1 KB; anything huge is refused unread. */
export const MAX_TOKEN_LENGTH = 4096;

const BEARER = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/;

/**
 * Requires a valid Firebase ID token in `Authorization: Bearer <token>` and records the verified identity in
 * `res.locals.auth = { uid }`. Apply it to personal routes ONLY; public routes never use it.
 *
 *  - no, malformed or oversized credentials: 401 UNAUTHENTICATED (with `WWW-Authenticate: Bearer`);
 *  - a token that does not verify: 401 UNAUTHENTICATED, same message (no oracle for why);
 *  - sign-in not configured on this server: 503 AUTH_UNAVAILABLE (never "allow anyway").
 * The token and the uid are never logged by this middleware.
 *
 * @param {import('../auth/firebaseVerifier.js').TokenVerifier | undefined} verifyToken
 * @param {import('../utils/logger.js').Logger} [logger] Told (code only, never the token) when verification itself fails.
 * @returns {import('express').RequestHandler}
 */
export function requireAuth(verifyToken, logger) {
  const challenge = { 'WWW-Authenticate': 'Bearer' };
  const unauthenticated = () =>
    new HttpError(401, 'UNAUTHENTICATED', 'Sign in to use this feature.', challenge);
  return async (req, res, next) => {
    try {
      if (!verifyToken) {
        throw new HttpError(503, 'AUTH_UNAVAILABLE', 'Sign-in is not available on this server.');
      }
      const header = req.header('authorization');
      const match = typeof header === 'string' ? BEARER.exec(header.trim()) : null;
      if (!match || /** @type {string} */ (match[1]).length > MAX_TOKEN_LENGTH) {
        throw unauthenticated();
      }
      let identity;
      try {
        identity = await verifyToken(/** @type {string} */ (match[1]));
      } catch (error) {
        if (error instanceof InvalidTokenError) throw unauthenticated();
        // Firebase or the verifier is failing, not the farmer's credential. Say so once per request, with the error's own
        // code at most (a message could contain the token).
        const cause = /** @type {{ cause?: { code?: unknown } }} */ (error ?? {}).cause;
        logger?.warn('token verification unavailable', {
          code: typeof cause?.code === 'string' ? cause.code : 'unknown',
        });
        throw new HttpError(503, 'AUTH_UNAVAILABLE', 'Sign-in is not available on this server.');
      }
      res.locals['auth'] = { uid: identity.uid };
      next();
    } catch (error) {
      next(error);
    }
  };
}
