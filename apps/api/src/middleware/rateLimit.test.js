import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { InvalidTokenError } from '../auth/firebaseVerifier.js';
import { testConfig } from '../test/helpers.js';
import { createSchemaValidator } from '../test/openapiSchema.js';

/**
 * Rate limiting (Milestone 13.3), against the real app with tiny limits. No database and no network: the limited
 * requests are ones that fail validation or never reach a dependency, and the token verifier is a fake.
 */

const validator = createSchemaValidator();
const verifyToken = vi.fn(async (/** @type {string} */ token) => {
  if (token === 'alice.token') return { uid: 'uid-alice' };
  if (token === 'bob.token') return { uid: 'uid-bob' };
  throw new InvalidTokenError();
});

/**
 * @param {Partial<import('../config/env.js').RateLimitConfig>} limits
 * @param {{ trustProxy?: number, logger?: any }} [extra]
 */
function appWith(limits, extra = {}) {
  const base = testConfig();
  const config = testConfig({
    rateLimit: { ...base.rateLimit, ...limits },
    trustProxy: extra.trustProxy ?? 0,
  });
  return createApp(config, { verifyToken, ...(extra.logger ? { logger: extra.logger } : {}) });
}
const as = (/** @type {'alice' | 'bob'} */ who) => ({ Authorization: `Bearer ${who}.token` });
const badBody = { nonsense: true }; // always a 400 before any database access

describe('the 429 response', () => {
  it('uses the standard error body, Retry-After, RateLimit headers and is never cached', async () => {
    const app = appWith({ public: 3 });
    for (let i = 0; i < 3; i += 1)
      expect((await request(app).get('/api/v1/health')).status).toBe(200);
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(429);
    expect(res.body.error).toMatchObject({
      code: 'RATE_LIMITED',
      message: 'Too many requests. Please wait a moment and try again.',
    });
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
    expect(res.headers['retry-after']).toMatch(/^\d+$/);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(res.headers['retry-after'])).toBeLessThanOrEqual(60);
    expect(res.headers['ratelimit']).toBeTruthy();
    expect(res.headers['ratelimit-policy']).toBeTruthy();
    expect(res.headers['cache-control']).toBe('no-store');
    expect(validator.check('ErrorResponse', res.body)).toEqual({ valid: true, errors: [] });
  });

  it('is readable by the web app across origins (CORS exposes the headers)', async () => {
    const app = appWith({ public: 1 });
    const origin = 'http://localhost:5173';
    await request(app).get('/api/v1/health').set('Origin', origin);
    const res = await request(app).get('/api/v1/health').set('Origin', origin);
    expect(res.status).toBe(429);
    expect(res.headers['access-control-allow-origin']).toBe(origin);
    expect(res.headers['access-control-expose-headers']).toMatch(/Retry-After/);
    expect(res.headers['access-control-expose-headers']).toMatch(/RateLimit/);
  });

  it('does not count CORS preflight requests', async () => {
    const app = appWith({ public: 1 });
    for (let i = 0; i < 5; i += 1) {
      const pre = await request(app)
        .options('/api/v1/me')
        .set('Origin', 'http://localhost:5173')
        .set('Access-Control-Request-Method', 'PUT')
        .set('Access-Control-Request-Headers', 'authorization,content-type');
      expect(pre.status).toBe(204);
    }
    expect((await request(app).get('/api/v1/health')).status).toBe(200);
  });
});

describe('what is never limited', () => {
  it('liveness /health, even under a tiny public limit', async () => {
    const app = appWith({ public: 1, probes: 1 });
    for (let i = 0; i < 25; i += 1) expect((await request(app).get('/health')).status).toBe(200);
  });

  it('the limiters are all off when disabled (development and tests only)', async () => {
    const app = appWith({
      enabled: false,
      public: 1,
      forecast: 1,
      probes: 1,
      profileWrite: 1,
      authFailures: 1,
    });
    for (let i = 0; i < 6; i += 1) {
      expect((await request(app).get('/api/v1/health')).status).toBe(200);
      expect((await request(app).get('/api/v1/forecasts/mandi')).status).not.toBe(429);
      expect((await request(app).get('/ready')).status).not.toBe(429);
    }
  });
});

describe('public browsing and forecasting stay available', () => {
  it('limits forecasts on their own, without touching other public endpoints', async () => {
    const app = appWith({ forecast: 2 });
    expect((await request(app).get('/api/v1/forecasts/mandi')).status).toBe(400);
    expect((await request(app).get('/api/v1/forecasts/mandi')).status).toBe(400);
    const limited = await request(app).get('/api/v1/forecasts/mandi');
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    // other public endpoints answer normally (here 503: no database is configured in this test, never 429 or 401)
    for (const path of [
      '/api/v1/states',
      '/api/v1/commodities',
      '/api/v1/markets',
      '/api/v1/health',
    ]) {
      const res = await request(app).get(path);
      expect(res.status, path).not.toBe(429);
      expect(res.status, path).not.toBe(401);
    }
  });

  it('the public per-address limit is reached only by a flood, not by browsing a dashboard', async () => {
    const defaults = testConfig().rateLimit;
    expect(defaults.enabled).toBe(true);
    const { loadConfig } = await import('../config/env.js');
    const real = loadConfig({}).rateLimit;
    expect(real.public).toBeGreaterThanOrEqual(300);
    expect(real.forecast).toBeGreaterThanOrEqual(60);
    expect(real.profileWrite).toBeGreaterThanOrEqual(20);
    expect(real.enabled).toBe(true);
  });

  it('limits the dependency probes without limiting liveness', async () => {
    const app = appWith({ probes: 2 });
    expect((await request(app).get('/ready')).status).toBe(200);
    expect((await request(app).get('/health/dependencies')).status).toBe(200);
    expect((await request(app).get('/ready')).status).toBe(429);
    expect((await request(app).get('/health/dependencies')).status).toBe(429);
    expect((await request(app).get('/health')).status).toBe(200);
  });
});

describe('personal endpoints', () => {
  it('limits writes per farmer: one farmer cannot use up another farmer\u2019s allowance', async () => {
    const app = appWith({ profileWrite: 2 });
    for (let i = 0; i < 2; i += 1) {
      expect((await request(app).put('/api/v1/me').set(as('alice')).send(badBody)).status).toBe(
        400,
      );
    }
    const limited = await request(app).put('/api/v1/me').set(as('alice')).send(badBody);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    // bob, same address, is not affected; neither are alice's reads
    expect((await request(app).put('/api/v1/me').set(as('bob')).send(badBody)).status).toBe(400);
    expect((await request(app).get('/api/v1/me').set(as('alice'))).status).not.toBe(429);
  });

  it('limits reads per farmer, separately from writes', async () => {
    const app = appWith({ profileRead: 2 });
    // no database here: a read that passes the limiter ends 503, never 429
    for (let i = 0; i < 2; i += 1) {
      expect((await request(app).get('/api/v1/me').set(as('alice'))).status).not.toBe(429);
    }
    expect((await request(app).get('/api/v1/me').set(as('alice'))).status).toBe(429);
    expect((await request(app).get('/api/v1/me').set(as('bob'))).status).not.toBe(429);
    expect((await request(app).put('/api/v1/me').set(as('alice')).send(badBody)).status).toBe(400);
  });

  it('limits unauthenticated attempts per address before any token is checked', async () => {
    verifyToken.mockClear();
    const app = appWith({ profileIp: 2 });
    expect((await request(app).get('/api/v1/me')).status).toBe(401);
    expect((await request(app).get('/api/v1/me')).status).toBe(401);
    expect((await request(app).get('/api/v1/me').set(as('alice'))).status).toBe(429);
    expect(verifyToken).not.toHaveBeenCalled();
  });

  it('counts only REJECTED tokens against the failure limit; valid requests never use it up', async () => {
    const app = appWith({ authFailures: 3 });
    for (let i = 0; i < 10; i += 1) {
      expect((await request(app).put('/api/v1/me').set(as('alice')).send(badBody)).status).toBe(
        400,
      );
    }
    const bad = { Authorization: 'Bearer not.a.farmer' };
    for (let i = 0; i < 3; i += 1)
      expect((await request(app).get('/api/v1/me').set(bad)).status).toBe(401);
    const blocked = await request(app).get('/api/v1/me').set(bad);
    expect(blocked.status).toBe(429);
    expect(blocked.body.error.code).toBe('RATE_LIMITED');
  });

  it('keeps a farmer\u2019s writes limited by uid even if the address changes (trusted proxy)', async () => {
    const app = appWith({ profileWrite: 1 }, { trustProxy: 1 });
    const send = (/** @type {string} */ ip) =>
      request(app).put('/api/v1/me').set(as('alice')).set('X-Forwarded-For', ip).send(badBody);
    expect((await send('10.0.0.1')).status).toBe(400);
    expect((await send('10.0.0.2')).status).toBe(429);
  });
});

describe('client address handling', () => {
  it('ignores X-Forwarded-For when no proxy is trusted, so the header cannot be used to dodge a limit', async () => {
    const app = appWith({ public: 2 });
    const get = (/** @type {string} */ ip) =>
      request(app).get('/api/v1/health').set('X-Forwarded-For', ip);
    expect((await get('1.1.1.1')).status).toBe(200);
    expect((await get('2.2.2.2')).status).toBe(200);
    expect((await get('3.3.3.3')).status).toBe(429);
  });

  it('uses the forwarded address when exactly one proxy is trusted, so users behind it do not share a limit', async () => {
    const app = appWith({ public: 2 }, { trustProxy: 1 });
    const get = (/** @type {string} */ ip) =>
      request(app).get('/api/v1/health').set('X-Forwarded-For', ip);
    expect((await get('1.1.1.1')).status).toBe(200);
    expect((await get('1.1.1.1')).status).toBe(200);
    expect((await get('1.1.1.1')).status).toBe(429);
    expect((await get('2.2.2.2')).status).toBe(200);
  });

  it('counts an IPv6 client by its network, not by address, so rotating addresses does not help', async () => {
    const app = appWith({ public: 2 }, { trustProxy: 1 });
    const get = (/** @type {string} */ ip) =>
      request(app).get('/api/v1/health').set('X-Forwarded-For', ip);
    expect((await get('2001:db8:aaaa:bbbb::1')).status).toBe(200);
    expect((await get('2001:db8:aaaa:bbbb::2')).status).toBe(200);
    expect((await get('2001:db8:aaaa:bbbb::3')).status).toBe(429);
  });
});

describe('body limits on the personal endpoint', () => {
  it('refuses an oversized profile body before parsing it, even without a token', async () => {
    const app = appWith({});
    const res = await request(app)
      .put('/api/v1/me')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ pad: 'x'.repeat(9000) }));
    expect(res.status).toBe(413);
    expect(res.body.error.code).toBe('PAYLOAD_TOO_LARGE');
  });

  it('still accepts a normal profile-sized body into validation', async () => {
    const app = appWith({});
    const res = await request(app)
      .put('/api/v1/me')
      .set(as('alice'))
      .send({ ...badBody, pad: 'x'.repeat(5000) });
    expect(res.status).toBe(400);
  });
});

describe('logging', () => {
  it('records a limit being reached once per window with the limiter and path only', async () => {
    const lines = /** @type {string[]} */ ([]);
    const logger = {
      error: () => undefined,
      warn: (/** @type {string} */ m, /** @type {unknown} */ f) =>
        lines.push(JSON.stringify([m, f])),
      info: () => undefined,
      debug: () => undefined,
    };
    const app = appWith({ profileWrite: 1 }, { logger });
    for (let i = 0; i < 5; i += 1) {
      await request(app).put('/api/v1/me?phone=%2B919999999999').set(as('alice')).send(badBody);
    }
    const log = lines.join('\n');
    expect(lines.filter((l) => l.includes('rate limit reached'))).toHaveLength(1);
    expect(log).toContain('profile-write');
    expect(log).toContain('/api/v1/me');
    expect(log).not.toMatch(/uid-alice|alice\.token|9999999999|127\.0\.0\.1|::1|::ffff/);
  });
});
