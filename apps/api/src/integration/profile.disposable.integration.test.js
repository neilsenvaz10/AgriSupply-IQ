import { randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp } from '../app.js';
import { InvalidTokenError } from '../auth/firebaseVerifier.js';
import { createDatabasePool } from '../database/pool.js';
import { checkDisposable } from '../test/disposable.js';
import { testConfig } from '../test/helpers.js';

/**
 * The personal /api/v1/me routes against a DISPOSABLE PostgreSQL database with SYNTHETIC registry rows.
 *
 * It writes (registry rows as the schema owner; profiles through the real read-mostly application role) and
 * removes everything it created, so it runs only when the database proves it is disposable (see
 * ../test/disposable.js). Without that it is reported as skipped and writes nothing; the development database
 * can never satisfy the guard. The token verifier is a fake: Firebase is never contacted.
 */

const guard = await checkDisposable();
if (!guard.ok) {
  // eslint-disable-next-line no-console -- a skipped suite must be visible in the test output
  console.warn(`Profile disposable tests are SKIPPED: ${guard.reason}.`);
}

const tag = randomUUID().slice(0, 8);
const UID_A = `test-uid-a-${tag}`;
const UID_B = `test-uid-b-${tag}`;
const TOKENS = { a: `token.a.${tag}`, b: `token.b.${tag}` };
const verifyToken = vi.fn(async (token) => {
  if (token === TOKENS.a) return { uid: UID_A };
  if (token === TOKENS.b) return { uid: UID_B };
  throw new InvalidTokenError();
});

/** @type {pg.Pool} */ let owner;
/** @type {import('../database/pool.js').DatabasePool} */ let database;
/** @type {import('express').Express} */ let app;
/** @type {Record<string, string>} */ const ids = {};

const as = (/** @type {'a' | 'b'} */ who) => ({ Authorization: `Bearer ${TOKENS[who]}` });
const save = (/** @type {'a' | 'b'} */ who, /** @type {object} */ body) =>
  request(app).put('/api/v1/me').set(as(who)).send(body);
const profileBody = (extra = {}) => ({
  state_id: ids['S1'],
  district_id: ids['D1'],
  market_id: ids['M1'],
  commodity_ids: [ids['C1'], ids['C2']],
  ...extra,
});
const ownerRows = async (/** @type {string} */ sql, /** @type {unknown[]} */ values = []) =>
  (await owner.query(sql, values)).rows;
const appCan = async (/** @type {string} */ sql, /** @type {unknown[]} */ values = []) => {
  const client = await database.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(sql, values);
    return { allowed: true, code: '' };
  } catch (error) {
    return { allowed: false, code: /** @type {{ code?: string }} */ (error).code ?? '' };
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
};

describe.runIf(guard.ok)('farmer profile (disposable database, synthetic data)', () => {
  beforeAll(async () => {
    owner = new pg.Pool({ connectionString: process.env['DATABASE_MIGRATION_URL'], max: 2 });
    database = createDatabasePool(
      testConfig({
        databaseUrl: process.env['TEST_DATABASE_URL'] ?? null,
        databasePool: {
          max: 6,
          connectionTimeoutMs: 3000,
          idleTimeoutMs: 5000,
          queryTimeoutMs: 8000,
          healthTimeoutMs: 2000,
        },
      }),
    );
    app = createApp(testConfig(), { pool: database.pool, verifyToken });
    const one = async (/** @type {string} */ sql, /** @type {unknown[]} */ values) =>
      (await owner.query(sql, values)).rows[0].id;
    ids['S1'] = await one(`INSERT INTO states (name, kind) VALUES ($1, 'state') RETURNING id`, [
      `ZZ Profile State One ${tag}`,
    ]);
    ids['S2'] = await one(`INSERT INTO states (name, kind) VALUES ($1, 'state') RETURNING id`, [
      `ZZ Profile State Two ${tag}`,
    ]);
    ids['D1'] = await one(`INSERT INTO districts (state_id, name) VALUES ($1, $2) RETURNING id`, [
      ids['S1'],
      `District One ${tag}`,
    ]);
    ids['D1b'] = await one(`INSERT INTO districts (state_id, name) VALUES ($1, $2) RETURNING id`, [
      ids['S1'],
      `District OneB ${tag}`,
    ]);
    ids['D2'] = await one(`INSERT INTO districts (state_id, name) VALUES ($1, $2) RETURNING id`, [
      ids['S2'],
      `District Two ${tag}`,
    ]);
    const market = (
      /** @type {string} */ name,
      /** @type {string} */ state,
      /** @type {string | null} */ district,
    ) =>
      one(
        `INSERT INTO markets (state_id, district_id, name, disambiguator, status) VALUES ($1, $2, $3, $4, 'unverified') RETURNING id`,
        [state, district, `${name} ${tag}`, district ? '' : 'src-district:odd label'],
      );
    ids['M1'] = await market('ZZ Mandi A', ids['S1'], ids['D1']);
    ids['M2'] = await market('ZZ Mandi B', ids['S1'], null); // unresolved district
    ids['M3'] = await market('ZZ Mandi C', ids['S2'], ids['D2']);
    ids['C1'] = await one(`INSERT INTO commodities (name) VALUES ($1) RETURNING id`, [
      `ZZ Crop A ${tag}`,
    ]);
    ids['C2'] = await one(`INSERT INTO commodities (name) VALUES ($1) RETURNING id`, [
      `ZZ Crop B ${tag}`,
    ]);
  });

  afterAll(async () => {
    await owner?.query('DELETE FROM farmer_profile WHERE firebase_uid LIKE $1', [
      `test-uid-%-${tag}`,
    ]);
    await owner?.query('DELETE FROM markets WHERE name LIKE $1', [`ZZ Mandi % ${tag}`]);
    await owner?.query('DELETE FROM commodities WHERE name LIKE $1', [`ZZ Crop % ${tag}`]);
    await owner?.query('DELETE FROM districts WHERE name LIKE $1', [`District % ${tag}`]);
    await owner?.query('DELETE FROM states WHERE name LIKE $1', [`ZZ Profile State % ${tag}`]);
    await database?.close();
    await owner?.end();
  });

  it('starts with an empty profile and refuses anonymous access', async () => {
    const anonymous = await request(app).get('/api/v1/me');
    expect(anonymous.status).toBe(401);
    const empty = await request(app).get('/api/v1/me').set(as('a'));
    expect(empty.status).toBe(200);
    expect(empty.body.data).toMatchObject({ state: null, commodities: [], updated_at: null });
  });

  it('saves, reads back and stores only the verified uid and registry references', async () => {
    const res = await save('a', profileBody());
    expect(res.status).toBe(200);
    expect(res.body.data.state).toEqual({ id: ids['S1'], name: `ZZ Profile State One ${tag}` });
    expect(res.body.data.commodities.map((c) => c.id).sort()).toEqual(
      [ids['C1'], ids['C2']].sort(),
    );
    const again = await request(app).get('/api/v1/me').set(as('a'));
    expect(again.body.data).toEqual(res.body.data);
    const rows = await ownerRows('SELECT * FROM farmer_profile WHERE firebase_uid = $1', [UID_A]);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(
      [
        'created_at',
        'firebase_uid',
        'id',
        'preferred_district_id',
        'preferred_market_id',
        'preferred_state_id',
        'updated_at',
      ].sort(),
    );
  });

  it('keeps two farmers apart in the real database', async () => {
    await save('a', profileBody());
    expect(
      (await save('b', profileBody({ commodity_ids: [ids['C2']], market_id: null }))).status,
    ).toBe(200);
    const a = await request(app).get('/api/v1/me').set(as('a'));
    const b = await request(app).get('/api/v1/me').set(as('b'));
    expect(a.body.data.commodities).toHaveLength(2);
    expect(b.body.data.commodities.map((c) => c.id)).toEqual([ids['C2']]);
    expect(b.body.data.market).toBeNull();
    const count = await ownerRows(
      'SELECT count(*)::int AS n FROM farmer_profile WHERE firebase_uid = ANY($1)',
      [[UID_A, UID_B]],
    );
    expect(count[0].n).toBe(2);
  });

  it('cannot be pointed at another farmer by any request field', async () => {
    const res = await save('a', profileBody({ firebase_uid: UID_B }));
    expect(res.status).toBe(400);
    const spoof = await request(app)
      .put(`/api/v1/me?uid=${UID_B}`)
      .set({ ...as('a'), 'X-Firebase-Uid': UID_B })
      .send(profileBody({ commodity_ids: [] }));
    expect(spoof.status).toBe(200);
    const b = await request(app).get('/api/v1/me').set(as('b'));
    expect(b.body.data.commodities.map((c) => c.id)).toEqual([ids['C2']]);
    const a = await request(app).get('/api/v1/me').set(as('a'));
    expect(a.body.data.commodities).toEqual([]);
  });

  it('replaces the crop list and moves updated_at forward', async () => {
    await save('a', profileBody());
    const before = (await request(app).get('/api/v1/me').set(as('a'))).body.data.updated_at;
    await new Promise((r) => setTimeout(r, 20));
    const res = await save('a', profileBody({ commodity_ids: [ids['C1']] }));
    expect(res.body.data.commodities.map((c) => c.id)).toEqual([ids['C1']]);
    expect(Date.parse(res.body.data.updated_at)).toBeGreaterThan(Date.parse(before));
  });

  it('accepts a mandi whose district is unresolved, and a state-only profile', async () => {
    expect((await save('a', profileBody({ market_id: ids['M2'] }))).status).toBe(200);
    const stateOnly = await save('a', {
      state_id: ids['S1'],
      district_id: null,
      market_id: null,
      commodity_ids: [],
    });
    expect(stateOnly.status).toBe(200);
    expect(stateOnly.body.data.district).toBeNull();
  });

  it('rejects an inconsistent location and leaves the saved profile untouched', async () => {
    await save('a', profileBody());
    const bad = [
      profileBody({ district_id: ids['D2'] }), // a district of another state
      profileBody({ market_id: ids['M3'] }), // a mandi of another state
      profileBody({ district_id: ids['D1b'] }), // M1 belongs to D1, not D1b
    ];
    for (const payload of bad) {
      const res = await save('a', payload);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_PARAMETER');
    }
    const kept = await request(app).get('/api/v1/me').set(as('a'));
    expect(kept.body.data.district.id).toBe(ids['D1']);
    expect(kept.body.data.commodities).toHaveLength(2);
  });

  it('survives many simultaneous first saves by one farmer: one row, no error', async () => {
    await owner.query('DELETE FROM farmer_profile WHERE firebase_uid = $1', [UID_A]);
    const results = await Promise.all(Array.from({ length: 6 }, () => save('a', profileBody())));
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(200));
    const rows = await ownerRows(
      'SELECT count(*)::int AS n FROM farmer_profile WHERE firebase_uid = $1',
      [UID_A],
    );
    expect(rows[0].n).toBe(1);
    const crops = await ownerRows(
      `SELECT count(*)::int AS n FROM farmer_profile_commodity fc
         JOIN farmer_profile p ON p.id = fc.profile_id WHERE p.firebase_uid = $1`,
      [UID_A],
    );
    expect(crops[0].n).toBe(2);
  });

  describe('database privileges and guards', () => {
    it('the application role may read and write profiles but never delete one or touch other data', async () => {
      expect((await appCan('SELECT count(*) FROM farmer_profile')).allowed).toBe(true);
      expect((await appCan('DELETE FROM farmer_profile')).code).toBe('42501');
      expect((await appCan('TRUNCATE farmer_profile')).code).toBe('42501');
      expect((await appCan('UPDATE farmer_profile_commodity SET created_at = now()')).code).toBe(
        '42501',
      );
      expect((await appCan('TRUNCATE farmer_profile_commodity')).code).toBe('42501');
      expect((await appCan("UPDATE states SET is_active = false WHERE name = 'x'")).code).toBe(
        '42501',
      );
      expect((await appCan("INSERT INTO commodities (name) VALUES ('x')")).code).toBe('42501');
      expect((await appCan('DELETE FROM mandi_observations')).code).toBe('42501');
    });

    it('the location guard refuses an inconsistent row even from the schema owner', async () => {
      const refused = await owner
        .query(
          `INSERT INTO farmer_profile (firebase_uid, preferred_state_id, preferred_district_id)
           VALUES ($1, $2, $3)`,
          [`test-uid-guard-${tag}`, ids['S1'], ids['D2']],
        )
        .catch((e) => e);
      expect(refused.code).toBe('23514');
      expect(refused.constraint).toBe('farmer_profile_district_state');
      const refusedMarket = await owner
        .query(
          `INSERT INTO farmer_profile (firebase_uid, preferred_state_id, preferred_market_id)
           VALUES ($1, $2, $3)`,
          [`test-uid-guard2-${tag}`, ids['S1'], ids['M3']],
        )
        .catch((e) => e);
      expect(refusedMarket.constraint).toBe('farmer_profile_market_location');
    });

    it('rejects an empty uid, an over-long uid, a district without a state and a duplicate uid', async () => {
      const insert = (uid, state, district) =>
        owner
          .query(
            'INSERT INTO farmer_profile (firebase_uid, preferred_state_id, preferred_district_id) VALUES ($1, $2, $3)',
            [uid, state, district],
          )
          .catch((e) => e);
      expect((await insert('   ', null, null)).constraint).toBe('farmer_profile_uid_ck');
      expect((await insert('x'.repeat(129), null, null)).constraint).toBe('farmer_profile_uid_ck');
      const noState = await insert(`test-uid-nostate-${tag}`, null, ids['D1']);
      expect(noState.code).toBe('23514'); // refused by the guard trigger or the table check, whichever runs first
      expect((await insert(UID_A, null, null)).constraint).toBe('farmer_profile_firebase_uid_uq');
    });

    it('removes a farmer’s followed crops together with the profile', async () => {
      await save('b', profileBody());
      await owner.query('DELETE FROM farmer_profile WHERE firebase_uid = $1', [UID_B]);
      const left = await ownerRows(
        `SELECT count(*)::int AS n FROM farmer_profile_commodity fc
           LEFT JOIN farmer_profile p ON p.id = fc.profile_id WHERE p.id IS NULL`,
      );
      expect(left[0].n).toBe(0);
    });
  });
});
