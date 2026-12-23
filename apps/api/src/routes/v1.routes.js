import { Router } from 'express';
import { methodNotAllowed } from '../middleware/methodNotAllowed.js';
import { createForecastRouter } from './forecast.routes.js';
import { createMarketRouter } from './market.routes.js';
import { createMeRouter } from './me.routes.js';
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
 * @param {{ config?: Pick<import('../config/env.js').AppConfig, 'mlServiceUrl' | 'mlServiceTimeoutMs'>, fetchImpl?: typeof fetch, verifyToken?: import('../auth/firebaseVerifier.js').TokenVerifier }} [options]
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
  router.use(createForecastRouter(pool, options));
  router.use(createMeRouter(pool, options.verifyToken ? { verifyToken: options.verifyToken } : {}));
  return router;
}
