import { Router } from 'express';
import { methodNotAllowed } from '../middleware/methodNotAllowed.js';
import { createForecastRouter } from './forecast.routes.js';
import { createMarketRouter } from './market.routes.js';
import { SERVICE_NAME } from '../version.js';

/**
 * Versioned API surface, mounted at /api/v1.
 *
 * Hosts the read-only HISTORICAL market endpoints (Milestone 2.3A) and the Express-to-Python
 * historical-cutoff mandi forecast gateway (`/forecasts/mandi`, Milestone 12.2). No live market
 * prices or database write operations exist.
 *
 * @param {import('../database/pool.js').PoolLike} [pool] The read-only application pool.
 * @param {{ config?: Pick<import('../config/env.js').AppConfig, 'mlServiceUrl' | 'mlServiceTimeoutMs'>, fetchImpl?: typeof fetch }} [options]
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
  return router;
}
