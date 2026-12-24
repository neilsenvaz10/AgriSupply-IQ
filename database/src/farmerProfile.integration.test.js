import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runMigrations } from './migrate.js';
import { grantIngestPrivileges } from './ingest/privileges.js';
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

  it('gives no role other than the owner and the application role any privilege on the profile tables', async () => {
    // Covers the ingestion role (development hands it SELECT and INSERT on new tables by default privilege) and the
    // reviewer and approver groups, whichever of them exist in this cluster.
    const appUser = new URL(process.env['DATABASE_URL'] ?? '').username;
    const others = await owner.query(
      `SELECT c.relname, pg_get_userbyid(a.grantee) AS grantee, a.privilege_type
         FROM pg_class c, LATERAL aclexplode(c.relacl) a
        WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1)
          AND a.grantee <> c.relowner AND pg_get_userbyid(a.grantee) <> $2
        ORDER BY 1, 2, 3`,
      [PROFILE_TABLES, appUser],
    );
    expect(others.rows).toEqual([]);
    for (const role of ['fasalytics_ingest', 'fasalytics_reviewer', 'fasalytics_approver']) {
      const exists = await owner.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
      if (exists.rowCount === 0) continue; // the ingestion role is optional in a cluster
      const held = await owner.query(
        `SELECT c.relname, p FROM pg_class c CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
          WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1)
            AND has_table_privilege($2, c.oid, p)`,
        [PROFILE_TABLES, role],
      );
      expect(held.rows, role).toEqual([]);
    }
  });

  it('revokes what development default privileges hand to the ingestion, review and any other role, and nothing else', async () => {
    // Reproduces development: before the migration runs, default privileges give the application role full DML and
    // give the ingestion role, a stray role and the review groups SELECT and INSERT on every new table.
    const suffixHex = randomBytes(4).toString('hex');
    const database = `fp_harden_${suffixHex}`;
    const stray = `fp_stray_${suffixHex}`;
    const adminUrl = await guardedUrl('DATABASE_ADMIN_URL');
    const migrationUrl = await guardedUrl('DATABASE_MIGRATION_URL');
    const appUser = new URL(await guardedUrl('DATABASE_URL')).username;
    const migrator = new URL(migrationUrl).username;
    const urlFor = (/** @type {string} */ base) => {
      const url = new URL(base);
      url.pathname = `/${database}`;
      return url.toString();
    };
    const admin = new pg.Pool({ connectionString: adminUrl, max: 2 });
    admin.on('error', () => undefined);
    /** @type {pg.Pool | undefined} */ let inDb;
    try {
      const ingestExists =
        (await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'fasalytics_ingest'"))
          .rowCount ?? 0;
      await admin.query(`CREATE ROLE ${stray} NOLOGIN`);
      await admin.query(`CREATE DATABASE ${database} OWNER ${migrator}`);
      await admin.query(
        `ALTER DATABASE ${database} SET fasalytics.disposable_token = '${process.env['FASALYTICS_DISPOSABLE_TOKEN']}'`,
      );
      const extras = [stray, 'fasalytics_reviewer', 'fasalytics_approver'];
      if (ingestExists > 0) extras.push('fasalytics_ingest');
      const setup = new pg.Pool({ connectionString: urlFor(migrationUrl), max: 1 });
      setup.on('error', () => undefined);
      try {
        await setup.query(
          `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${appUser}`,
        );
        for (const role of extras)
          await setup.query(
            `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT ON TABLES TO ${role}`,
          );
      } finally {
        await setup.end();
      }
      await runMigrations(urlFor(migrationUrl));
      // The ingestion grant script runs AFTER the migrations and hands out blanket SELECT and INSERT grants; it must
      // not reach the profile tables either. (The short-lived reference-loader login is deliberately not covered: its
      // own check requires SELECT on every table.)
      if (ingestExists > 0) await grantIngestPrivileges(urlFor(migrationUrl), 'fasalytics_ingest');
      const db = (inDb = new pg.Pool({ connectionString: urlFor(adminUrl), max: 2 }));
      db.on('error', () => undefined);
      const can = async (/** @type {string} */ role, /** @type {string} */ table) =>
        (
          await db.query(
            `SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
              WHERE has_table_privilege($1, $2, p) ORDER BY 1`,
            [role, `public.${table}`],
          )
        ).rows.map((r) => r.p);
      // The application role keeps exactly what it needs ...
      expect(await can(appUser, 'farmer_profile')).toEqual(['INSERT', 'SELECT', 'UPDATE']);
      expect(await can(appUser, 'farmer_profile_commodity')).toEqual([
        'DELETE',
        'INSERT',
        'SELECT',
      ]);
      // ... and every other role holds nothing on either table ...
      for (const role of extras)
        for (const table of PROFILE_TABLES)
          expect(await can(role, table), `${role} on ${table}`).toEqual([]);
      // ... while their access to everything else is untouched.
      for (const role of extras)
        expect(await can(role, 'states'), `${role} on states`).toEqual(['INSERT', 'SELECT']);
      expect(await can(appUser, 'system_metadata')).toEqual([
        'DELETE',
        'INSERT',
        'SELECT',
        'UPDATE',
      ]);
      expect(await can(appUser, 'states')).toEqual(['SELECT']);
    } finally {
      await inDb?.end().catch(() => undefined);
      await admin.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`).catch(() => undefined);
      await admin.query(`DROP ROLE IF EXISTS ${stray}`).catch(() => undefined);
      await admin.end().catch(() => undefined);
    }
  }, 120_000);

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
      // The rollback runs only when 0009 is the newest migration, so every later migration is undone
      // first, newest first. Today that is 0010 (an index only). Extend this when one is added.
      const journal = JSON.parse(
        readFileSync(new URL('../migrations/meta/_journal.json', import.meta.url), 'utf8'),
      );
      const at0009 = journal.entries.findIndex((e) => e.tag.startsWith('0009_'));
      const later = journal.entries.slice(at0009 + 1);
      expect(
        later.map((e) => e.tag),
        'a newer migration exists: add its undo statements to this rehearsal',
      ).toEqual(['0010_obs_conflicts_mandi_active_idx']);
      await db.owner.query('DROP INDEX public.obs_conflicts_mandi_active_idx');
      await db.owner.query('DELETE FROM drizzle.__drizzle_migrations WHERE created_at = $1', [
        later[0].when,
      ]);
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
      expect(after).toEqual({ ...before, journal: before.journal - 1 - later.length });
      // The migrations can be applied again (0009, then the later ones), and the tables come back empty.
      const url = new URL(migrationUrl);
      url.pathname = `/${database}`;
      const again = await runMigrations(url.toString());
      expect(again.applied).toBe(1 + later.length);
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
