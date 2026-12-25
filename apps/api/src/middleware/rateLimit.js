import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { HttpError } from '../utils/httpError.js';

/**
 * Per-client request limits (Milestone 13.3).
 *
 * Purpose: keep anonymous callers from overloading the expensive parts (the forecast gateway, the dependency probes,
 * Firebase token verification, profile writes), NOT to police ordinary browsing. Limits are generous because many
 * farmers share one address behind a mobile carrier's NAT.
 *
 *   publicApi    every /api/v1 request, per client address
 *   forecast     /api/v1/forecasts/*  (a database read plus a call to the intelligence service), per client address
 *   probes       /ready and /health/dependencies (they probe PostgreSQL and the intelligence service), per client address
 *                (liveness `/health` is never limited: container health checks and orchestrators call it)
 *   profileIp    /api/v1/me before authentication, per client address (protects token verification)
 *   authFailures counts ONLY rejected tokens (401) per client address; successful requests do not count
 *   profileRead / profileWrite   per signed-in farmer (the verified uid), so one farmer cannot exhaust another's allowance
 *
 * The client address is the socket address unless `API_TRUST_PROXY` says a number of reverse proxies are trusted, in which
 * case the matching entry of `X-Forwarded-For` is used (an untrusted header is ignored, so it cannot be used to dodge a
 * limit). Counters live in this process's memory: each API instance counts separately and a restart resets them. That is
 * adequate for one instance; several instances need a shared store (see docs/security/AUTHENTICATION.md).
 *
 * A limited request gets `429 RATE_LIMITED` in the standard error body, `Retry-After` (seconds) and the
 * `RateLimit` / `RateLimit-Policy` headers. Nothing is logged with a client address, uid, token or phone number.
 */

const NOOP = /** @type {import('express').RequestHandler} */ ((_req, _res, next) => next());

/**
 * @param {import('../config/env.js').AppConfig} config
 * @param {import('../utils/logger.js').Logger} [logger]
 */
export function createRateLimiters(config, logger) {
  const settings = config.rateLimit;
  if (!settings.enabled) {
    return {
      publicApi: NOOP,
      forecast: NOOP,
      copilot: NOOP,
      probes: NOOP,
      profileIp: NOOP,
      authFailures: NOOP,
      profileRead: NOOP,
      profileWrite: NOOP,
      voice: NOOP,
    };
  }
  /** One warning per limiter per window: an attack must not also flood the log. */
  const lastWarned = new Map();

  /**
   * @param {string} name
   * @param {number} limit
   * @param {Partial<import('express-rate-limit').Options>} [extra]
   */
  const limiter = (name, limit, extra = {}) =>
    rateLimit({
      windowMs: settings.windowMs,
      limit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      // With no trusted proxy the X-Forwarded-For header is ignored on purpose; the library's warning about it is noise.
      validate: config.trustProxy === 0 ? { xForwardedForHeader: false } : true,
      handler: (req, res, next) => {
        const now = Date.now();
        if (now - (lastWarned.get(name) ?? 0) > settings.windowMs) {
          lastWarned.set(name, now);
          logger?.warn('rate limit reached', {
            limiter: name,
            path: req.originalUrl.split('?')[0],
          });
        }
        res.setHeader('Cache-Control', 'no-store');
        const retryAfter = res.getHeader('Retry-After');
        next(
          new HttpError(
            429,
            'RATE_LIMITED',
            'Too many requests. Please wait a moment and try again.',
            retryAfter === undefined ? undefined : { 'Retry-After': String(retryAfter) },
          ),
        );
      },
      ...extra,
    });

  /** Keyed by the verified farmer, set by `requireAuth`; falls back to the client address. */
  const byFarmer = (
    /** @type {import('express').Request} */ req,
    /** @type {import('express').Response} */ res,
  ) => (res.locals['auth']?.uid ? `uid:${res.locals['auth'].uid}` : ipKeyGenerator(req.ip ?? ''));

  return {
    publicApi: limiter('public', settings.public),
    forecast: limiter('forecast', settings.forecast),
    copilot: limiter('copilot', settings.copilot),
    probes: limiter('probes', settings.probes),
    profileIp: limiter('profile-ip', settings.profileIp),
    authFailures: limiter('auth-failures', settings.authFailures, {
      windowMs: settings.authFailureWindowMs,
      skipSuccessfulRequests: true,
      requestWasSuccessful: (_req, res) => res.statusCode !== 401,
    }),
    profileRead: limiter('profile-read', settings.profileRead, { keyGenerator: byFarmer }),
    profileWrite: limiter('profile-write', settings.profileWrite, { keyGenerator: byFarmer }),
    voice: limiter('voice', settings.profileWrite, { keyGenerator: byFarmer }),
  };
}
