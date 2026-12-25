import express from 'express';
import helmet from 'helmet';
import { corsAllowlist } from './middleware/cors.js';
import { createRateLimiters } from './middleware/rateLimit.js';
import { requireInternalProbe } from './middleware/requireInternalProbe.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFound } from './middleware/notFound.js';
import { requestId } from './middleware/requestId.js';
import { requestLogger } from './middleware/requestLogger.js';
import { requestTimeout } from './middleware/requestTimeout.js';
import { createHealthRouter } from './routes/health.routes.js';
import { createReadyRouter } from './routes/ready.routes.js';
import { createV1Router } from './routes/v1.routes.js';
import { silentLogger } from './utils/logger.js';

/** Largest body `PUT /api/v1/me` accepts (a profile is well under 2 KB). */
export const PROFILE_BODY_LIMIT = '8kb';
/** Largest body `POST /api/v1/copilot/ask` accepts (question <= 300 chars plus bounded history & UUIDs). */
export const COPILOT_BODY_LIMIT = '8kb';
/** Largest JSON body `POST /api/v1/copilot/voice/tts` accepts (up to 2,400 UTF-8 Devanagari chars). */
export const VOICE_TTS_BODY_LIMIT = '16kb';

/**
 * @typedef {object} AppDependencies
 * @property {import('./utils/logger.js').Logger} [logger]
 * @property {typeof fetch} [fetchImpl] Injectable for tests so no real network call is made by
 *   the dependency probes.
 * @property {import('./database/pool.js').PoolLike} [pool] The application connection pool used
 *   by the PostgreSQL health probe. `createApp` never creates a pool itself.
 * @property {import('./auth/firebaseVerifier.js').TokenVerifier} [verifyToken] Verifies a Firebase ID
 *   token for the personal `/api/v1/me` routes. Absent means sign-in is not configured (503 there).
 */

/**
 * Builds the Express application WITHOUT binding a port, so tests can drive it in-process.
 * Binding and lifecycle live in `lifecycle.js` / `server.js`.
 *
 * Middleware order matters:
 *   request id -> logging -> security headers -> CORS allowlist -> rate limits -> timeout -> body parsing
 *   -> routes -> 404 -> centralised error handler
 *
 * Rate limiting sits before body parsing so a flood is refused before any body is read. `/health` (liveness) is
 * never limited.
 *
 * @param {import('./config/env.js').AppConfig} config
 * @param {AppDependencies} [deps]
 * @returns {import('express').Express}
 */
export function createApp(config, deps = {}) {
  const logger = deps.logger ?? silentLogger;
  const app = express();
  app.disable('x-powered-by');
  // 0 = no proxy: the socket address identifies the client and X-Forwarded-For is ignored (see middleware/rateLimit.js).
  app.set('trust proxy', config.trustProxy);
  app.set('etag', false);
  app.use(requestId);
  app.use(requestLogger(logger));
  app.use(helmet());
  app.use(corsAllowlist(config.corsOrigins));
  const limiters = createRateLimiters(config, logger);
  app.use('/api/v1', limiters.publicApi);
  app.use(['/ready', '/health/dependencies'], limiters.probes);
  app.use(['/ready', '/health/dependencies'], requireInternalProbe(config.internalHealthToken));
  app.use(requestTimeout(config.requestTimeoutMs));
  // The personal endpoint takes a few hundred bytes: refuse anything larger before the general parser sees it.
  app.use('/api/v1/me', express.json({ limit: PROFILE_BODY_LIMIT }));
  app.use('/api/v1/copilot/voice/tts', express.json({ limit: VOICE_TTS_BODY_LIMIT }));
  app.use('/api/v1/copilot', express.json({ limit: COPILOT_BODY_LIMIT }));
  app.use(express.json({ limit: config.bodyLimit }));
  app.use(express.urlencoded({ extended: false, limit: config.bodyLimit }));
  const probe = {
    ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
    ...(deps.pool ? { pool: deps.pool } : {}),
  };
  app.use('/health', createHealthRouter(config, probe));
  app.use('/ready', createReadyRouter(config, probe));
  app.use(
    '/api/v1',
    createV1Router(deps.pool, {
      config,
      ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
      ...(deps.verifyToken ? { verifyToken: deps.verifyToken } : {}),
      limiters,
      logger,
    }),
  );
  app.use(notFound);
  app.use(errorHandler(logger));
  return app;
}
