import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { InvalidTokenError } from '../auth/firebaseVerifier.js';
import { createApp } from '../app.js';
import { MAX_COMMODITIES } from '../profile/repository.js';
import { testConfig } from '../test/helpers.js';
import { document } from '../test/openapi.js';
import { createSchemaValidator } from '../test/openapiSchema.js';
import { parseProfileBody } from './me.routes.js';

/**
 * Authentication and authorization of the personal /api/v1/me routes, with a fake token verifier and a fake
 * PostgreSQL pool (no network, no database). The real-database behaviour is covered by
 * integration/profile.disposable.integration.test.js.
 */

const STATE = '10000000-0000-4000-8000-000000000001';
const DISTRICT = '20000000-0000-4000-8000-000000000001';
const MARKET = '30000000-0000-4000-8000-000000000001';
const CROP_A = '40000000-0000-4000-8000-000000000001';
const CROP_B = '40000000-0000-4000-8000-000000000002';
const validator = createSchemaValidator();
const TOKENS = { alice: 'alice.token.value', bob: 'bob.token.value' };
const UIDS = { [TOKENS.alice]: 'uid-alice', [TOKENS.bob]: 'uid-bob' };

/** Verifier: knows two farmers; anything else is an invalid token. */
const verifyToken = vi.fn(async (token) => {
  const uid = UIDS[token];
  if (!uid) throw new InvalidTokenError();
  return { uid };
});

/** An in-memory profile table behind the SQL the repository sends. */
function fakePool() {
  /** @type {Map<string, { state: string | null, district: string | null, market: string | null, crops: string[] }>} */
  const profiles = new Map();
  /** @type {{ sql: string, values: unknown[] }[]} */
  const queries = [];
  const names = {
    [STATE]: 'Test State',
    [DISTRICT]: 'Test District',
    [MARKET]: 'Test Mandi',
    [CROP_A]: 'Apple',
    [CROP_B]: 'Barley',
  };
  const client = {
    query: vi.fn(async (sql, values = []) => {
      queries.push({ sql, values });
      const text = String(sql);
      if (['BEGIN', 'BEGIN READ ONLY', 'COMMIT', 'ROLLBACK'].includes(text)) return { rows: [] };
      if (text.includes('FROM states WHERE'))
        return values[0] === STATE ? { rows: [{}], rowCount: 1 } : { rows: [], rowCount: 0 };
      if (text.includes('FROM districts WHERE'))
        return values[0] === DISTRICT
          ? { rows: [{ state_id: STATE }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      if (text.includes('FROM markets WHERE'))
        return values[0] === MARKET
          ? { rows: [{ state_id: STATE, district_id: DISTRICT }], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      if (text.includes('FROM commodities WHERE id = ANY'))
        return { rows: [{ n: values[0].filter((id) => names[id]).length }] };
      if (text.startsWith('INSERT INTO farmer_profile (')) {
        const [uid, state, district, market] = values;
        const previous = profiles.get(uid);
        profiles.set(uid, { state, district, market, crops: previous?.crops ?? [] });
        return { rows: [{ id: `profile-of-${uid}` }] };
      }
      if (text.startsWith('DELETE FROM farmer_profile_commodity')) {
        const uid = String(values[0]).replace('profile-of-', '');
        /** @type {any} */ (profiles.get(uid)).crops = [];
        return { rows: [] };
      }
      if (text.startsWith('INSERT INTO farmer_profile_commodity')) {
        const uid = String(values[0]).replace('profile-of-', '');
        /** @type {any} */ (profiles.get(uid)).crops = values[1];
        return { rows: [] };
      }
      if (text.includes('FROM farmer_profile p')) {
        const row = profiles.get(values[0]);
        if (!row) return { rows: [] };
        return {
          rows: [
            {
              id: `profile-of-${values[0]}`,
              updated_at: new Date('2026-12-23T10:00:00Z'),
              state_id: row.state,
              state_name: row.state && names[row.state],
              district_id: row.district,
              district_name: row.district && names[row.district],
              market_id: row.market,
              market_name: row.market && names[row.market],
            },
          ],
        };
      }
      if (text.includes('FROM farmer_profile_commodity fc')) {
        const uid = String(values[0]).replace('profile-of-', '');
        return { rows: (profiles.get(uid)?.crops ?? []).map((id) => ({ id, name: names[id] })) };
      }
      throw new Error(`unexpected SQL in fake pool: ${text.slice(0, 60)}`);
    }),
    release: vi.fn(),
  };
  return {
    profiles,
    queries,
    pool: /** @type {any} */ ({ connect: vi.fn(async () => client), end: vi.fn(), on: vi.fn() }),
  };
}

const appWith = (overrides = {}, deps = {}) => {
  const db = fakePool();
  const app = createApp(testConfig(), { pool: db.pool, verifyToken, ...deps });
  return { app, db, ...overrides };
};
const as = (who) => ({ Authorization: `Bearer ${TOKENS[who]}` });
const body = (extra = {}) => ({
  state_id: STATE,
  district_id: DISTRICT,
  market_id: MARKET,
  commodity_ids: [CROP_A, CROP_B],
  ...extra,
});

describe('GET /api/v1/me and PUT /api/v1/me: authentication', () => {
  it.each([['get'], ['put']])(
    '%s without a token is 401 and never touches the database',
    async (method) => {
      const { app, db } = appWith();
      const res = await request(app)
        [method]('/api/v1/me')
        .send(method === 'put' ? body() : undefined);
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHENTICATED');
      expect(db.pool.connect).not.toHaveBeenCalled();
    },
  );

  it('rejects a token the verifier does not accept', async () => {
    const { app } = appWith();
    const res = await request(app).get('/api/v1/me').set('Authorization', 'Bearer not.a.farmer');
    expect(res.status).toBe(401);
  });

  it('is 503 AUTH_UNAVAILABLE when sign-in is not configured, never an open door', async () => {
    const db = fakePool();
    const app = createApp(testConfig(), { pool: db.pool });
    const res = await request(app).get('/api/v1/me').set(as('alice'));
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AUTH_UNAVAILABLE');
    expect(db.pool.connect).not.toHaveBeenCalled();
  });

  it('rejects other methods with 405 and an Allow header', async () => {
    const { app } = appWith();
    const res = await request(app).delete('/api/v1/me').set(as('alice'));
    expect(res.status).toBe(405);
    expect(res.headers['allow']).toMatch(/GET/);
    expect(res.headers['allow']).toMatch(/PUT/);
  });
});

describe('public endpoints stay public', () => {
  it('serves /api/v1/health and the public data endpoints without any token', async () => {
    const { app } = appWith();
    expect((await request(app).get('/api/v1/health')).status).toBe(200);
    const states = await request(app).get('/api/v1/states');
    expect(states.status).not.toBe(401);
    for (const path of [
      '/api/v1/commodities',
      '/api/v1/markets',
      '/api/v1/coverage',
      '/api/v1/forecasts/mandi',
    ]) {
      const res = await request(app).get(path);
      expect(res.status, path).not.toBe(401);
      expect(res.body?.error?.code, path).not.toBe('UNAUTHENTICATED');
    }
  });

  it('serves them even when sign-in is not configured at all', async () => {
    const app = createApp(testConfig(), { pool: fakePool().pool });
    const res = await request(app).get('/api/v1/states');
    expect(res.body?.error?.code).not.toBe('AUTH_UNAVAILABLE');
    expect(res.body?.error?.code).not.toBe('UNAUTHENTICATED');
  });
});

describe('GET /api/v1/me', () => {
  it('returns an empty profile for a farmer who saved nothing, never cached, and matches the contract', async () => {
    const { app } = appWith();
    const res = await request(app).get('/api/v1/me').set(as('alice'));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      state: null,
      district: null,
      market: null,
      commodities: [],
      updated_at: null,
    });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(validator.check('FarmerProfileResponse', res.body)).toEqual({ valid: true, errors: [] });
  });
});

describe('PUT /api/v1/me: ownership comes from the verified token only', () => {
  it('saves the profile for the token holder and returns it without any identifier of the person', async () => {
    const { app, db } = appWith();
    const res = await request(app).put('/api/v1/me').set(as('alice')).send(body());
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({
      state: { id: STATE, name: 'Test State' },
      district: { id: DISTRICT, name: 'Test District' },
      market: { id: MARKET, name: 'Test Mandi' },
      commodities: [
        { id: CROP_A, name: 'Apple' },
        { id: CROP_B, name: 'Barley' },
      ],
    });
    expect(JSON.stringify(res.body)).not.toMatch(/uid|alice|token|phone/i);
    expect(validator.check('FarmerProfileResponse', res.body)).toEqual({ valid: true, errors: [] });
    expect(db.profiles.has('uid-alice')).toBe(true);
    expect(db.profiles.size).toBe(1);
  });

  it('keeps farmers apart: each token reads and writes only its own profile', async () => {
    const { app, db } = appWith();
    await request(app).put('/api/v1/me').set(as('alice')).send(body());
    const bob = await request(app).get('/api/v1/me').set(as('bob'));
    expect(bob.body.data.state).toBeNull();
    expect(bob.body.data.commodities).toEqual([]);
    await request(app)
      .put('/api/v1/me')
      .set(as('bob'))
      .send(body({ market_id: null, district_id: null, commodity_ids: [CROP_B] }));
    const alice = await request(app).get('/api/v1/me').set(as('alice'));
    expect(alice.body.data.commodities.map((c) => c.id)).toEqual([CROP_A, CROP_B]);
    expect(db.profiles.get('uid-alice')?.crops).toEqual([CROP_A, CROP_B]);
    expect(db.profiles.get('uid-bob')?.crops).toEqual([CROP_B]);
  });

  it.each(['uid', 'firebase_uid', 'user_id', 'id', 'profile_id', 'phone'])(
    'rejects a client-supplied "%s" instead of using it',
    async (field) => {
      const { app, db } = appWith();
      const res = await request(app)
        .put('/api/v1/me')
        .set(as('alice'))
        .send(body({ [field]: 'uid-bob' }));
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_PARAMETER');
      expect(db.profiles.size).toBe(0);
    },
  );

  it('ignores a uid in the query string and header: identity is the token', async () => {
    const { app, db } = appWith();
    const res = await request(app)
      .put('/api/v1/me?uid=uid-bob&firebase_uid=uid-bob')
      .set({ ...as('alice'), 'X-Firebase-Uid': 'uid-bob', 'X-User-Id': 'uid-bob' })
      .send(body());
    expect(res.status).toBe(200);
    expect([...db.profiles.keys()]).toEqual(['uid-alice']);
  });

  it('replaces the previous crop list and allows clearing everything', async () => {
    const { app } = appWith();
    await request(app).put('/api/v1/me').set(as('alice')).send(body());
    const cleared = await request(app)
      .put('/api/v1/me')
      .set(as('alice'))
      .send({ state_id: null, district_id: null, market_id: null, commodity_ids: [] });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data).toMatchObject({ state: null, commodities: [] });
  });
});

describe('PUT /api/v1/me: validation', () => {
  it.each([
    ['a missing field', { state_id: STATE, district_id: null, market_id: null }],
    ['a non-UUID state', body({ state_id: 'not-a-uuid' })],
    ['a numeric district', body({ district_id: 7 })],
    ['commodity_ids not an array', body({ commodity_ids: CROP_A })],
    ['a non-UUID commodity', body({ commodity_ids: ['x'] })],
    ['a repeated commodity', body({ commodity_ids: [CROP_A, CROP_A] })],
    [
      `more than ${MAX_COMMODITIES} commodities`,
      body({
        commodity_ids: Array.from(
          { length: MAX_COMMODITIES + 1 },
          (_, i) => `40000000-0000-4000-8000-${String(i + 100).padStart(12, '0')}`,
        ),
      }),
    ],
    ['a district without a state', body({ state_id: null, market_id: null })],
    ['a market without a state', body({ state_id: null, district_id: null })],
    ['an array body', [body()]],
  ])('rejects %s with 400 INVALID_PARAMETER and writes nothing', async (_name, payload) => {
    const { app, db } = appWith();
    const res = await request(app).put('/api/v1/me').set(as('alice')).send(payload);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_PARAMETER');
    expect(db.profiles.size).toBe(0);
  });

  it('rejects unknown registry ids and rolls back', async () => {
    const { app, db } = appWith();
    const unknown = '99999999-9999-4999-8999-999999999999';
    for (const payload of [
      body({ state_id: unknown }),
      body({ district_id: unknown }),
      body({ market_id: unknown }),
      body({ commodity_ids: [CROP_A, unknown] }),
    ]) {
      const res = await request(app).put('/api/v1/me').set(as('alice')).send(payload);
      expect(res.status).toBe(400);
    }
    expect(db.profiles.size).toBe(0);
    expect(db.queries.map((q) => q.sql)).toContain('ROLLBACK');
  });

  it('rejects a body that is not JSON content', async () => {
    const { app } = appWith();
    const res = await request(app)
      .put('/api/v1/me')
      .set({ ...as('alice'), 'Content-Type': 'text/plain' })
      .send('state_id=1');
    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');
  });

  it('rejects malformed JSON', async () => {
    const { app } = appWith();
    const res = await request(app)
      .put('/api/v1/me')
      .set({ ...as('alice'), 'Content-Type': 'application/json' })
      .send('{"state_id":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('INVALID_JSON');
  });

  it('never echoes a submitted value in an error message', async () => {
    const { app } = appWith();
    const res = await request(app)
      .put('/api/v1/me')
      .set(as('alice'))
      .send(body({ state_id: 'secret-looking-value-123' }));
    expect(JSON.stringify(res.body)).not.toContain('secret-looking-value-123');
  });
});

describe('logging', () => {
  it('never writes tokens, uids or phone numbers to the logs', async () => {
    const lines = [];
    const logger = {
      error: (m, f) => lines.push(JSON.stringify([m, f])),
      warn: (m, f) => lines.push(JSON.stringify([m, f])),
      info: (m, f) => lines.push(JSON.stringify([m, f])),
      debug: (m, f) => lines.push(JSON.stringify([m, f])),
    };
    const db = fakePool();
    const app = createApp(testConfig(), { pool: db.pool, verifyToken, logger });
    await request(app).put('/api/v1/me?phone=%2B919999999999').set(as('alice')).send(body());
    await request(app).get('/api/v1/me').set('Authorization', 'Bearer not.a.farmer');
    const log = lines.join('\n');
    expect(log).toContain('request');
    expect(log).not.toContain(TOKENS.alice);
    expect(log).not.toContain('not.a.farmer');
    expect(log).not.toContain('uid-alice');
    expect(log).not.toContain('9999999999');
  });
});

describe('parseProfileBody', () => {
  it('normalises UUIDs to lower case', () => {
    expect(parseProfileBody(body({ state_id: STATE.toUpperCase() })).stateId).toBe(STATE);
  });
});

describe('OpenAPI document', () => {
  it('declares /me as the authenticated, never-cached profile resource', () => {
    const me = document.paths['/api/v1/me'];
    expect(Object.keys(me).sort()).toEqual(['get', 'put']);
    expect(me.get.security).toEqual([{ FirebaseIdToken: [] }]);
    expect(me.put.security).toEqual([{ FirebaseIdToken: [] }]);
    for (const path of Object.keys(document.paths).filter((p) => p !== '/api/v1/me')) {
      for (const operation of Object.values(document.paths[path])) {
        expect(operation.security, path).toBeUndefined();
      }
    }
  });
});

describe('no way around authentication or caching (Milestone 13.3 review)', () => {
  it.each([
    ['HEAD /api/v1/me', (app) => request(app).head('/api/v1/me')],
    ['GET /api/v1/me/', (app) => request(app).get('/api/v1/me/')],
    ['GET /api/v1/ME (other case)', (app) => request(app).get('/api/v1/ME')],
    ['PUT /api/v1/me/', (app) => request(app).put('/api/v1/me/').send(body())],
    ['DELETE /api/v1/me', (app) => request(app).delete('/api/v1/me')],
    ['POST /api/v1/me', (app) => request(app).post('/api/v1/me').send(body())],
    ['PATCH /api/v1/me', (app) => request(app).patch('/api/v1/me').send(body())],
  ])('%s without a token never reaches the database and is never cached', async (_name, send) => {
    const { app, db } = appWith();
    const res = await send(app);
    expect([401, 404]).toContain(res.status); // 401 on the route (any case or slash), never a success
    expect(res.status).not.toBe(200);
    expect(db.pool.connect).not.toHaveBeenCalled();
    if (res.status === 401) expect(res.headers['cache-control']).toBe('no-store');
  });

  it('marks every response of the route no-store: success, validation error, 401, 405', async () => {
    const { app } = appWith();
    const responses = [
      await request(app).get('/api/v1/me').set(as('alice')),
      await request(app).put('/api/v1/me').set(as('alice')).send({ nonsense: true }),
      await request(app).get('/api/v1/me'),
      await request(app).delete('/api/v1/me').set(as('alice')),
    ];
    expect(responses.map((r) => r.status)).toEqual([200, 400, 401, 405]);
    for (const res of responses) expect(res.headers['cache-control']).toBe('no-store');
  });

  it('does not let a token meant for another Firebase provider act as a farmer (phone only)', async () => {
    const { app } = appWith(
      {},
      {
        verifyToken: async () => {
          throw new InvalidTokenError();
        },
      },
    );
    const res = await request(app).get('/api/v1/me').set('Authorization', 'Bearer anonymous.token');
    expect(res.status).toBe(401);
  });

  it('answers 503, with the same cache rule, when the token verifier itself fails', async () => {
    const lines = [];
    const logger = {
      error: () => undefined,
      warn: (m, f) => lines.push(JSON.stringify([m, f])),
      info: () => undefined,
      debug: () => undefined,
    };
    const failing = async () => {
      throw new Error('firebase unavailable', {
        cause: Object.assign(new Error('secret-token-text'), { code: 'app/network-error' }),
      });
    };
    const { app } = appWith({}, { verifyToken: failing, logger });
    const res = await request(app)
      .get('/api/v1/me')
      .set('Authorization', 'Bearer some.token.value');
    expect(res.status).toBe(503);
    expect(res.body.error.code).toBe('AUTH_UNAVAILABLE');
    expect(res.headers['cache-control']).toBe('no-store');
    const log = lines.join('\n');
    expect(log).toContain('token verification unavailable');
    expect(log).toContain('app/network-error');
    expect(log).not.toMatch(/secret-token-text|some\.token\.value/);
  });
});
