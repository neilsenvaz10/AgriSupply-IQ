import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runMigrations } from './migrate.js';
import { describeIntegration } from './test/db.js';
import { assertDisposable, guardedUrl } from './test/disposable.js';
import { createGeoDatabase } from './test/geoDatabase.js';
import { expectViolation, one, seedBasics, withRollback } from './test/fixtures.js';

/**
 * Farmer profile tables (Milestone 13.1, migration 0009) on a verified DISPOSABLE database: privileges of the
 * application role, constraints, the location guard, and a rehearsal of the rollback script in a throwaway
 * database of its own (so that no other suite ever sees a missing table). Synthetic rows only; constraint tests
 * run in transactions that are rolled back.
 */

const DOWN_SQL = fileURLToPath(
  new URL('../rollback/0009_farmer_profiles.down.sql', import.meta.url),
);
const PROFILE_TABLES = ['farmer_profile', 'farmer_profile_commodity'];

describeIntegration('farmer profile tables (disposable database)', () => {
  /** @type {pg.Pool} */ let owner;
  /** @type {pg.Pool} */ let app;
  const tx = (/** @type {(c: pg.PoolClient) => Promise<unknown>} */ work) =>
    withRollback(owner, work);

  beforeAll(async () => {
    await assertDisposable();
    owner = new pg.Pool({ connectionString: await guardedUrl('DATABASE_MIGRATION_URL'), max: 3 });
    app = new pg.Pool({ connectionString: await guardedUrl('DATABASE_URL'), max: 2 });
    owner.on('error', () => undefined);
    app.on('error', () => undefined);
  });
  afterAll(async () => {
    await owner?.end();
    await app?.end();
  });

  it('owns both tables as the migrator and records migration 0009', async () => {
    const owners = await owner.query(
      `SELECT relname, pg_get_userbyid(relowner) AS owner FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1) ORDER BY 1`,
      [PROFILE_TABLES],
    );
    expect(owners.rows.map((r) => r.relname)).toEqual(PROFILE_TABLES);
    const migrator = new URL(process.env['DATABASE_MIGRATION_URL'] ?? '').username;
    for (const row of owners.rows) expect(row.owner).toBe(migrator);
  });

  it('gives the application role exactly the privileges the API needs, and no TRUNCATE', async () => {
    const privilege = async (/** @type {string} */ table) =>
      (
        await app.query(
          `SELECT has_table_privilege(current_user, $1, 'SELECT') AS s,
                  has_table_privilege(current_user, $1, 'INSERT') AS i,
                  has_table_privilege(current_user, $1, 'UPDATE') AS u,
                  has_table_privilege(current_user, $1, 'DELETE') AS d,
                  has_table_privilege(current_user, $1, 'TRUNCATE') AS t,
                  has_table_privilege(current_user, $1, 'REFERENCES') AS r,
                  has_table_privilege(current_user, $1, 'TRIGGER') AS g`,
          [`public.${table}`],
        )
      ).rows[0];
    expect(await privilege('farmer_profile')).toEqual({
      s: true,
      i: true,
      u: true,
      d: false,
      t: false,
      r: false,
      g: false,
    });
    expect(await privilege('farmer_profile_commodity')).toEqual({
      s: true,
      i: true,
      u: false,
      d: true,
      t: false,
      r: false,
      g: false,
    });
  });

  it('keeps every other canonical table read-only for the application role', async () => {
    const writable = await app.query(
      `SELECT c.relname FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v')
          AND c.relname <> ALL($1) AND c.relname <> 'system_metadata'
          AND (has_table_privilege(current_user, c.oid, 'INSERT')
            OR has_table_privilege(current_user, c.oid, 'UPDATE')
            OR has_table_privilege(current_user, c.oid, 'DELETE'))`,
      [PROFILE_TABLES],
    );
    expect(writable.rows).toEqual([]);
  });

  it('the guard function does not run with elevated rights and pins its search_path', async () => {
    const fn = await owner.query(
      `SELECT prosecdef, proconfig FROM pg_proc WHERE proname = 'farmer_profile_location_guard'`,
    );
    expect(fn.rows).toHaveLength(1);
    expect(fn.rows[0].prosecdef).toBe(false);
    expect(fn.rows[0].proconfig).toEqual(['search_path=pg_catalog, pg_temp']);
  });

  it('enforces uid, uniqueness, location and crop-list constraints', async () => {
    await tx(async (c) => {
      const b = await seedBasics(c);
      const insert = (/** @type {string} */ uid, state = null, district = null, market = null) =>
        c.query(
          `INSERT INTO farmer_profile (firebase_uid, preferred_state_id, preferred_district_id, preferred_market_id)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [uid, state, district, market],
        );
      const good = await insert('uid-1', b.stateId, b.districtId, b.marketId);
      const profileId = good.rows[0].id;
      await c.query('SAVEPOINT s');
      await expectViolation(c, 'INSERT INTO farmer_profile (firebase_uid) VALUES ($1)', ['uid-1']);
      await c.query('ROLLBACK TO s');
      await expectViolation(c, 'INSERT INTO farmer_profile (firebase_uid) VALUES ($1)', ['']);
      await c.query('ROLLBACK TO s');
      await expectViolation(
        c,
        'INSERT INTO farmer_profile (firebase_uid, preferred_district_id) VALUES ($1, $2)',
        ['uid-2', b.districtId],
      );
      await c.query('ROLLBACK TO s');
      await c.query(
        'INSERT INTO farmer_profile_commodity (profile_id, commodity_id) VALUES ($1, $2)',
        [profileId, b.commodityId],
      );
      await expectViolation(
        c,
        'INSERT INTO farmer_profile_commodity (profile_id, commodity_id) VALUES ($1, $2)',
        [profileId, b.commodityId],
      );
      await c.query('ROLLBACK TO s');
      await expectViolation(
        c,
        'INSERT INTO farmer_profile_commodity (profile_id, commodity_id) VALUES ($1, gen_random_uuid())',
        [profileId],
      );
    });
  });

  it('refuses a district of another state and a mandi outside the chosen place, and maintains updated_at', async () => {
    await tx(async (c) => {
      const b = await seedBasics(c);
      const otherDistrict = await one(
        c,
        'INSERT INTO districts (state_id, name) VALUES ($1, $2) RETURNING id',
        [b.otherStateId, `Other ${b.tag}`],
      );
      await c.query('SAVEPOINT s');
      await expectViolation(
        c,
        'INSERT INTO farmer_profile (firebase_uid, preferred_state_id, preferred_district_id) VALUES ($1, $2, $3)',
        ['g1', b.stateId, otherDistrict.id],
      );
      await c.query('ROLLBACK TO s');
      await expectViolation(
        c,
        'INSERT INTO farmer_profile (firebase_uid, preferred_state_id, preferred_market_id) VALUES ($1, $2, $3)',
        ['g2', b.otherStateId, b.marketId],
      );
      await c.query('ROLLBACK TO s');
      const saved = await one(
        c,
        `INSERT INTO farmer_profile (firebase_uid, preferred_state_id) VALUES ('g3', $1)
         RETURNING id, updated_at`,
        [b.stateId],
      );
      // `updated_at` is maintained by the database: a value supplied by a writer is overridden on UPDATE.
      const changed = await one(
        c,
        `UPDATE farmer_profile SET updated_at = '2000-01-01T00:00:00Z' WHERE id = $1 RETURNING updated_at`,
        [saved.id],
      );
      expect(new Date(changed.updated_at).getFullYear()).toBeGreaterThan(2000);
      expect(new Date(changed.updated_at).getTime()).toBeGreaterThanOrEqual(
        new Date(saved.updated_at).getTime(),
      );
    });
  });

  it('rehearses the rollback script: tables go, nothing else changes, and the migration applies again', async () => {
    const database = `fp_rollback_${randomBytes(4).toString('hex')}`;
    const migrationUrl = await guardedUrl('DATABASE_MIGRATION_URL');
    const db = await createGeoDatabase({
      adminUrl: await guardedUrl('DATABASE_ADMIN_URL'),
      migrationUrl,
      database,
    });
    try {
      const counts = async () =>
        (
          await db.owner.query(
            `SELECT (SELECT count(*)::int FROM states) AS states, (SELECT count(*)::int FROM districts) AS districts,
                    (SELECT count(*)::int FROM markets) AS markets, (SELECT count(*)::int FROM drizzle.__drizzle_migrations) AS journal`,
          )
        ).rows[0];
      const before = await counts();
      const state = (await db.owner.query('SELECT id FROM states LIMIT 1')).rows[0].id;
      await db.owner.query(
        'INSERT INTO farmer_profile (firebase_uid, preferred_state_id) VALUES ($1, $2)',
        ['rollback-uid', state],
      );
      await db.owner.query(readFileSync(DOWN_SQL, 'utf8'));
      const gone = await db.owner.query(
        `SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1)`,
        [PROFILE_TABLES],
      );
      expect(gone.rows[0].n).toBe(0);
      const fn = await db.owner.query(
        `SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'farmer_profile_location_guard'`,
      );
      expect(fn.rows[0].n).toBe(0);
      const after = await counts();
      expect(after).toEqual({ ...before, journal: before.journal - 1 });
      // The migration can be applied again, and the tables come back empty.
      const url = new URL(migrationUrl);
      url.pathname = `/${database}`;
      const again = await runMigrations(url.toString());
      expect(again.applied).toBe(1);
      const back = await db.owner.query('SELECT count(*)::int AS n FROM farmer_profile');
      expect(back.rows[0].n).toBe(0);
      // The rollback refuses to run unless 0009 is the newest migration.
      await db.owner.query(
        `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('later-migration', 1798008999520)`,
      );
      await expect(db.owner.query(readFileSync(DOWN_SQL, 'utf8'))).rejects.toThrow(
        /newest applied/,
      );
      const still = await db.owner.query(`SELECT to_regclass('public.farmer_profile') AS t`);
      expect(still.rows[0].t).not.toBeNull();
    } finally {
      await db.drop().catch(() => undefined);
    }
  }, 120_000);
});
