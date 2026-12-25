import { Router } from 'express';
import { methodNotAllowed } from '../middleware/methodNotAllowed.js';
import { createCopilotRouter } from './copilot.routes.js';
import { createForecastRouter } from './forecast.routes.js';
import { createMarketRouter } from './market.routes.js';
import { createMeRouter } from './me.routes.js';
import { createVoiceRouter } from './voice.routes.js';
import { SERVICE_NAME } from '../version.js';

/**
 * Versioned API surface, mounted at /api/v1.
 *
 * Hosts the read-only HISTORICAL market endpoints (Milestone 2.3A) and the Express-to-Python
 * historical-cutoff mandi forecast gateway (`/forecasts/mandi`, Milestone 12.2). Every one of those is
 * PUBLIC. The only authenticated routes are the personal `/me` endpoints (Milestone 13.1), the only
 * database writes of the API.
 *
 * @param {import('../database/pool.js').PoolLike} [pool] The read-only application pool.
 * @param {{ config?: Pick<import('../config/env.js').AppConfig, 'mlServiceUrl' | 'mlServiceTimeoutMs'> & Partial<Pick<import('../config/env.js').AppConfig, 'copilot' | 'sarvamApiKey'>>, fetchImpl?: typeof fetch, verifyToken?: import('../auth/firebaseVerifier.js').TokenVerifier, limiters?: ReturnType<typeof import('../middleware/rateLimit.js').createRateLimiters>, logger?: import('../utils/logger.js').Logger }} [options]
 */
export function createV1Router(pool, options = {}) {
  const router = Router();
  router
    .route('/health')
    .get((_req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ status: 'ok', service: SERVICE_NAME, apiVersion: 'v1' });
    })
    .all(methodNotAllowed(['GET']));
  router.use(createMarketRouter(pool));
  if (options.limiters) router.use('/forecasts', options.limiters.forecast);
  router.use(createForecastRouter(pool, options));
  if (options.limiters) router.use('/copilot', options.limiters.copilot);
  router.use(createCopilotRouter(pool, options));
  router.use(
    createVoiceRouter({
      ...(options.config ? { config: options.config } : {}),
      ...(options.verifyToken ? { verifyToken: options.verifyToken } : {}),
      ...(options.limiters ? { limiters: options.limiters } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
    }),
  );
  router.use(
    createMeRouter(pool, {
      ...(options.verifyToken ? { verifyToken: options.verifyToken } : {}),
      ...(options.limiters ? { limiters: options.limiters } : {}),
      ...(options.logger ? { logger: options.logger } : {}),
    }),
  );
  return router;
}
