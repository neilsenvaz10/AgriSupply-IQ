import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { grantIdentityPrivileges } from '../identity/privileges.js';
import {
  assertTargetDatabaseIdentity,
  listReviewLogins,
  loginName,
  provisionReviewLogin,
  provisionReviewLoginWithCredentialFile,
  revokeAllReviewLogins,
  revokeReviewLogin,
  reviewLoginProblems,
  verifyLoginAccess,
} from '../identity/logins.js';
import { ownerOnlyProblem, restrictToOwner } from '../reference/devLoad/secureFile.js';
import { describeIntegration } from '../test/db.js';
import { assertDisposable, guardedUrl } from '../test/disposable.js';
import { suffix } from '../test/fixtures.js';
import { createGeoDatabase } from '../test/geoDatabase.js';
import { pilotWorld } from '../test/geoFixtures.js';
import { createLogins, urlFor } from '../test/roles.js';
import { analyse } from './analysis.js';
import { selectPilot } from './pilot.js';
import { buildProposals } from './proposals.js';
import { runRehearsal } from './rehearsal.js';
import { readSnapshot } from './snapshot.js';

/**
 * Stage 3c: the personal reviewer and approver logins, and the complete review workflow rehearsed end to end on a
 * verified DISPOSABLE server, in a database of its own, with SYNTHETIC people. The logins are made by the real
 * provisioning code (the one an administrator will use after the authorization gate) and dropped at the end.
 * Nothing here can touch the development database.
 */

const SUBMIT = fileURLToPath(new URL('../../scripts/geo-submit.js', import.meta.url));
const LOGIN_CLI = fileURLToPath(new URL('../../scripts/review-logins.js', import.meta.url));
const tag = suffix()
  .toLowerCase()
  .replace(/[^a-z0-9]/g, '');
const DB = `s3a_rev_${tag}`.slice(0, 40);
const KEYS = /** @type {const} */ (['revA', 'revB', 'revC', 'app1', 'app2', 'app3']);
/** @type {Record<string, 'reviewer' | 'approver'>} */
const KIND = {
  revA: 'reviewer',
  revB: 'reviewer',
  revC: 'reviewer',
  app1: 'approver',
  app2: 'approver',
  app3: 'approver',
};

describeIntegration(
  'Stage 3c review workflow (disposable server, own database, synthetic people)',
  () => {
    /** @type {Awaited<ReturnType<typeof createGeoDatabase>>} */ let db;
    /** @type {Record<string, pg.Pool>} */ const pools = {};
    /** @type {Record<string, string>} */ const names = {};
    /** @type {Awaited<ReturnType<typeof createLogins>> | undefined} */ let readerLogin;
    /** @type {pg.Pool} */ let reader;
    let pilot = /** @type {any[]} */ ([]);
    let spare = /** @type {any} */ (null);
    let allProposals = /** @type {any[]} */ ([]);
    /** @type {Record<string, string>} */ const urls = {};
    const admin = async (work) => {
      const c = await db.adminDb.connect();
      try {
        return await work(c);
      } finally {
        c.release();
      }
    };

    beforeAll(async () => {
      await assertDisposable();
      db = await createGeoDatabase({
        adminUrl: await guardedUrl('DATABASE_ADMIN_URL'),
        migrationUrl: await guardedUrl('DATABASE_MIGRATION_URL'),
        database: DB,
        world: pilotWorld(),
      });
      await grantIdentityPrivileges(db.ownerUrl);
      for (const key of KEYS) {
        const made = await admin((c) =>
          provisionReviewLogin(c, {
            person: `${key.toLowerCase()}${tag}`.slice(0, 25),
            kind: KIND[key],
            validUntil: new Date(Date.now() + 7 * 86_400_000),
          }),
        );
        names[key] = made.role;
        urls[key] = urlFor(db.ownerUrl, made.role, made.password);
        pools[key] = new pg.Pool({
          connectionString: urlFor(db.ownerUrl, made.role, made.password),
          max: 3,
        });
        pools[key].on('error', () => undefined); // idle sessions of a revoked login are terminated by design
      }
      readerLogin = await createLogins(db.adminDb, tag, { reader: null });
      await db.adminDb.query(
        `GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${readerLogin.logins.reader.name}`,
      );
      reader = readerLogin.poolFor(db.ownerUrl, 'reader');
      reader.on('error', () => undefined);
      const client = await db.owner.connect();
      try {
        allProposals = buildProposals(analyse(await readSnapshot(client)));
        const chosen = selectPilot(allProposals);
        pilot = chosen.selected;
        spare = allProposals.find((p) => p.sourceKey === chosen.eligibleNotSelected[0]);
      } finally {
        client.release();
      }
    }, 180_000);

    afterAll(async () => {
      for (const p of Object.values(pools)) await p.end().catch(() => undefined);
      await reader?.end().catch(() => undefined);
      await readerLogin?.drop().catch(() => undefined);
      if (db) await admin((c) => revokeAllReviewLogins(c)).catch(() => undefined);
      await db?.drop().catch(() => undefined);
    });

    it('names logins from the person and the group, and refuses anything else', () => {
      expect(loginName('alice', 'reviewer')).toBe('fasalytics_rv_alice');
      expect(loginName('bob2', 'approver')).toBe('fasalytics_ap_bob2');
      for (const bad of ['', 'A', 'Alice', '1abc', 'a b', 'a;drop', 'x'.repeat(26), 'al-ice'])
        expect(() => loginName(bad, 'reviewer'), bad).toThrow();
      expect(() => loginName('alice', /** @type {any} */ ('admin'))).toThrow();
    });

    it('provisions personal logins that conform to the access design: one group, no SET ROLE, no write, expiring', async () => {
      for (const key of KEYS) {
        const c = await pools[key].connect();
        try {
          expect(await reviewLoginProblems(/** @type {any} */ (c)), key).toEqual([]);
          for (const sql of [
            'SET ROLE fasalytics_reviewer',
            'SET ROLE fasalytics_approver',
            'CREATE TABLE s3a_x (id int)',
            'CREATE ROLE s3a_escalated',
            'GRANT fasalytics_approver TO CURRENT_USER',
            "INSERT INTO identity_decision (decision_kind) VALUES ('map_label')",
            'UPDATE identity_review_event SET note = $$x$$',
            'DELETE FROM markets',
            'TRUNCATE mandi_observations',
          ]) {
            let code = 'ALLOWED';
            try {
              await c.query(sql);
            } catch (error) {
              code = /** @type {any} */ (error).code;
            }
            expect(code, `${key}: ${sql}`).toBe('42501');
          }
        } finally {
          c.release();
        }
      }
      const listed = await admin((c) => listReviewLogins(c));
      const own = new Set(Object.values(names));
      const mine = listed.filter((l) => own.has(l.role));
      expect(mine.map((l) => l.role).sort()).toEqual(Object.values(names).sort());
      for (const l of mine) {
        expect(l).toMatchObject({
          can_login: true,
          connection_limit: 2,
          inherit_option: true,
          set_option: false,
        });
        expect(Date.parse(l.valid_until)).toBeGreaterThan(Date.now());
      }
    });

    it('refuses a second login for the same person, an over-long life, and a missing group', async () => {
      await admin(async (c) => {
        const person = `revA${tag}`.toLowerCase().slice(0, 25);
        await expect(
          provisionReviewLogin(c, {
            person,
            kind: 'approver',
            validUntil: new Date(Date.now() + 86_400_000),
          }),
        ).rejects.toThrow(/one person has one login/);
        await expect(
          provisionReviewLogin(c, {
            person: `new${tag}`.slice(0, 25),
            kind: 'reviewer',
            validUntil: new Date(Date.now() + 200 * 86_400_000),
          }),
        ).rejects.toThrow(/at most 90 days/);
        await expect(
          provisionReviewLogin(c, {
            person: `old${tag}`.slice(0, 25),
            kind: 'reviewer',
            validUntil: new Date(Date.now() - 1000),
          }),
        ).rejects.toThrow(/at most 90 days/);
      });
    });

    it('enforces the database identity guard on live disposable PostgreSQL', async () => {
      const sysid = (
        await db.owner.query('SELECT system_identifier::text AS id FROM pg_control_system()')
      ).rows[0].id;
      await expect(
        assertTargetDatabaseIdentity(db.owner, { database: DB, systemIdentifier: sysid }),
      ).resolves.toMatchObject({ database: DB, systemIdentifier: sysid, has0008: true });

      // Default expected identity (development fasalytics + pinned sysid) fails closed on disposable DB
      await expect(assertTargetDatabaseIdentity(db.owner)).rejects.toThrow(/refusing/);
      // Unexpected migration hash fails closed
      await expect(
        assertTargetDatabaseIdentity(db.owner, {
          database: DB,
          systemIdentifier: sysid,
          migrationHash: 'not_0008',
        }),
      ).rejects.toThrow(/does not include 0008/);

      // A database missing migration 0008 fails closed
      const pre8 = `s3a_pre8_${tag}`.slice(0, 40);
      await admin((c) => c.query(`CREATE DATABASE ${pre8}`));
      const pre8Url = new URL(await guardedUrl('DATABASE_ADMIN_URL'));
      pre8Url.pathname = `/${pre8}`;
      const pre8Client = new pg.Client({ connectionString: pre8Url.toString() });
      pre8Client.on('error', () => undefined);
      await pre8Client.connect();
      try {
        await pre8Client.query(
          'CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)',
        );
        for (let i = 0; i < 8; i += 1) {
          await pre8Client.query(
            'INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)',
            [`hash_${i}`, i],
          );
        }
        await expect(
          assertTargetDatabaseIdentity(pre8Client, { database: pre8, systemIdentifier: sysid }),
        ).rejects.toThrow(/migration 0008 object/);
      } finally {
        await pre8Client.end().catch(() => undefined);
        await admin((c) => c.query(`DROP DATABASE IF EXISTS ${pre8}`));
      }
    });

    it('verifies reviewer and approver logins, rejects cross-role access, and keeps optional statement_timeout isolated', async () => {
      const revClient = await pools.revA.connect();
      const appClient = await pools.app1.connect();
      try {
        const revRes = await verifyLoginAccess(revClient, 'reviewer');
        expect(revRes).toMatchObject({
          role: names.revA,
          kind: 'reviewer',
          publicDenied: true,
          checkedPrivileges: 11,
          crossRoleProbed: 8,
          crossRoleDenied: true,
        });
        const appRes = await verifyLoginAccess(appClient, 'approver');
        expect(appRes).toMatchObject({
          role: names.app1,
          kind: 'approver',
          publicDenied: true,
          checkedPrivileges: 11,
          crossRoleProbed: 3,
          crossRoleDenied: true,
        });
        await expect(verifyLoginAccess(revClient, 'approver')).rejects.toThrow(
          /expected a approver login/,
        );
        await expect(verifyLoginAccess(appClient, 'reviewer')).rejects.toThrow(
          /expected a reviewer login/,
        );
      } finally {
        revClient.release();
        appClient.release();
      }

      // Existing accounts remain without per-role statement_timeout; new account gets 30s only when enabled
      const timeoutPerson = `to${tag}`.toLowerCase().slice(0, 24);
      const made = await admin((c) =>
        provisionReviewLogin(c, {
          person: timeoutPerson,
          kind: 'approver',
          validUntil: new Date(Date.now() + 7 * 86_400_000),
          statementTimeout: '30s',
        }),
      );
      const timeoutClient = new pg.Client({
        connectionString: urlFor(db.ownerUrl, made.role, made.password),
      });
      timeoutClient.on('error', () => undefined);
      await timeoutClient.connect();
      try {
        expect(made.statementTimeout).toBe('30s');
        const verified = await verifyLoginAccess(timeoutClient, 'approver');
        expect(verified.statementTimeout).toBe('30s');
        const listed = await admin((c) => listReviewLogins(c));
        const existingRev = listed.find((l) => l.role === names.revA);
        const withTimeout = listed.find((l) => l.role === made.role);
        expect(existingRev?.config ?? null).toBeNull();
        expect(withTimeout?.config).toEqual(['statement_timeout=30s']);
      } finally {
        await timeoutClient.end().catch(() => undefined);
        await admin((c) => revokeReviewLogin(c, made.role));
      }
    });

    it('runs review-logins.js CLI safely: identity guard, env var selection, strict valid-days, verify-login, and secret redaction', async () => {
      const baseAdmin = new URL(await guardedUrl('DATABASE_ADMIN_URL'));
      baseAdmin.pathname = `/${DB}`;
      const adminDbUrl = baseAdmin.toString();
      const sysid = (
        await db.owner.query('SELECT system_identifier::text AS id FROM pg_control_system()')
      ).rows[0].id;
      const tempDir = mkdtempSync(join(tmpdir(), 'agrisupply-login-cli-'));
      const runCli = (args, extraEnv = {}) =>
        spawnSync(process.execPath, [LOGIN_CLI, ...args], {
          env: {
            ...process.env,
            DATABASE_ADMIN_URL: adminDbUrl,
            DATABASE_REVIEW_URL: '',
            DATABASE_APPROVER_URL: '',
            ...extraEnv,
          },
          encoding: 'utf8',
        });

      const revPerson = `crv${tag}`.toLowerCase().slice(0, 24);
      const appPerson = `cap${tag}`.toLowerCase().slice(0, 24);
      const nonDispDb = `s3a_nd_${tag}`.slice(0, 40);
      try {
        // Fails closed without explicit disposable identity match
        const blocked = runCli([
          'provision',
          '--person',
          revPerson,
          '--kind',
          'reviewer',
          '--valid-days',
          '30',
          '--credential-file',
          join(tempDir, 'blocked.env'),
        ]);
        expect(blocked.status).toBe(1);
        expect(blocked.stderr).toMatch(/refusing/);

        // Fails closed when disposable token is missing or incorrect even with --expected-db/--expected-sysid
        const noFlag = runCli(
          [
            'provision',
            '--person',
            revPerson,
            '--kind',
            'reviewer',
            '--valid-days',
            '30',
            '--credential-file',
            join(tempDir, 'noflag.env'),
            '--expected-db',
            DB,
            '--expected-sysid',
            sysid,
          ],
          { FASALYTICS_DISPOSABLE_DB: '', FASALYTICS_DISPOSABLE_TOKEN: '' },
        );
        expect(noFlag.status).toBe(1);
        expect(noFlag.stderr).toMatch(/refusing --expected-db\/--expected-sysid/);

        const wrongToken = runCli(
          [
            'provision',
            '--person',
            revPerson,
            '--kind',
            'reviewer',
            '--valid-days',
            '30',
            '--credential-file',
            join(tempDir, 'wrongtok.env'),
            '--expected-db',
            DB,
            '--expected-sysid',
            sysid,
          ],
          { FASALYTICS_DISPOSABLE_TOKEN: 'wrong_token_0123456789abcdef012345' },
        );
        expect(wrongToken.status).toBe(1);
        expect(wrongToken.stderr).toMatch(/does not match/);

        // Libpq keyword DSNs and targets lacking fasalytics.disposable_token cannot bypass revoke identity guard
        await admin((c) => c.query(`CREATE DATABASE ${nonDispDb}`));
        const keywordDsn = `host=${baseAdmin.hostname} port=${baseAdmin.port} dbname=${nonDispDb} user=${decodeURIComponent(baseAdmin.username)} password=${decodeURIComponent(baseAdmin.password)}`;
        const keywordBypass = runCli(
          [
            'revoke',
            '--person',
            revPerson,
            '--kind',
            'reviewer',
            '--expected-db',
            nonDispDb,
            '--expected-sysid',
            sysid,
          ],
          { DATABASE_ADMIN_URL: keywordDsn },
        );
        expect(keywordBypass.status).toBe(1);
        expect(keywordBypass.stderr).toMatch(
          /must be a valid postgres:\/\/ or postgresql:\/\/ URI/,
        );

        const nonDispUrl = new URL(adminDbUrl);
        nonDispUrl.pathname = `/${nonDispDb}`;
        const nonDispOverride = runCli(
          [
            'revoke',
            '--person',
            revPerson,
            '--kind',
            'reviewer',
            '--expected-db',
            nonDispDb,
            '--expected-sysid',
            sysid,
          ],
          { DATABASE_ADMIN_URL: nonDispUrl.toString() },
        );
        expect(nonDispOverride.status).toBe(1);
        expect(nonDispOverride.stderr).toMatch(/does not carry fasalytics\.disposable_token/);

        // revoke and revoke-all refuse unexpected database identity and leave existing logins intact
        const revokeBlocked = runCli(['revoke', '--person', 'revA', '--kind', 'reviewer']);
        expect(revokeBlocked.status).toBe(1);
        expect(revokeBlocked.stderr).toMatch(/refusing/);
        const revokeAllBlocked = runCli(['revoke-all']);
        expect(revokeAllBlocked.status).toBe(1);
        expect(revokeAllBlocked.stderr).toMatch(/refusing/);
        const revAExists = await admin((c) =>
          c.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1', [names.revA]),
        );
        expect(revAExists.rows[0].n).toBe(1);

        // Statement timeout validation rejects empty string, conflicting flags, and out-of-range bounds
        const emptyTimeout = runCli([
          'provision',
          '--person',
          revPerson,
          '--kind',
          'reviewer',
          '--valid-days',
          '30',
          '--statement-timeout',
          '',
          '--credential-file',
          join(tempDir, 'empty-to.env'),
          '--expected-db',
          DB,
          '--expected-sysid',
          sysid,
        ]);
        expect(emptyTimeout.status).toBe(1);
        expect(emptyTimeout.stderr).toMatch(/--statement-timeout cannot be empty/);

        const bothTimeout = runCli([
          'provision',
          '--person',
          revPerson,
          '--kind',
          'reviewer',
          '--valid-days',
          '30',
          '--enable-statement-timeout',
          '--statement-timeout',
          '15s',
          '--credential-file',
          join(tempDir, 'both-to.env'),
          '--expected-db',
          DB,
          '--expected-sysid',
          sysid,
        ]);
        expect(bothTimeout.status).toBe(1);
        expect(bothTimeout.stderr).toMatch(/cannot specify both/);

        const hugeTimeout = runCli([
          'provision',
          '--person',
          revPerson,
          '--kind',
          'reviewer',
          '--valid-days',
          '30',
          '--statement-timeout',
          '25d',
          '--credential-file',
          join(tempDir, 'huge-to.env'),
          '--expected-db',
          DB,
          '--expected-sysid',
          sysid,
        ]);
        expect(hugeTimeout.status).toBe(1);
        expect(hugeTimeout.stderr).toMatch(/exceeds PostgreSQL maximum/);

        // Existing credential file (EEXIST) fails before creating the role in PostgreSQL
        const existingFile = join(tempDir, 'already.env');
        writeFileSync(existingFile, 'preexisting=1\n');
        const eexistRes = runCli([
          'provision',
          '--person',
          revPerson,
          '--kind',
          'reviewer',
          '--valid-days',
          '30',
          '--credential-file',
          existingFile,
          '--expected-db',
          DB,
          '--expected-sysid',
          sysid,
        ]);
        expect(eexistRes.status).toBe(1);
        expect(eexistRes.stderr).toMatch(/already exists/);
        const afterEexist = await admin((c) =>
          c.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1', [
            loginName(revPerson, 'reviewer'),
          ]),
        );
        expect(afterEexist.rows[0].n).toBe(0);

        // Live PostgreSQL ACL failure cleanup removes half-written file and revokes ONLY the new role
        const aclFailFile = join(tempDir, 'acl-fail.env');
        const aclFailPerson = `af${tag}`.toLowerCase().slice(0, 24);
        await admin(async (c) => {
          await expect(
            provisionReviewLoginWithCredentialFile(c, {
              adminUrl: adminDbUrl,
              person: aclFailPerson,
              kind: 'reviewer',
              validDays: '30',
              credentialFile: aclFailFile,
              repoRoot: fileURLToPath(new URL('../../..', import.meta.url)),
              restrictToOwnerFn: () => {
                throw new Error('simulated icacls failure');
              },
            }),
          ).rejects.toThrow(/simulated icacls failure/);
        });
        expect(existsSync(aclFailFile)).toBe(false);
        const droppedNewRole = await admin((c) =>
          c.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1', [
            loginName(aclFailPerson, 'reviewer'),
          ]),
        );
        expect(droppedNewRole.rows[0].n).toBe(0);
        const keptExistingRole = await admin((c) =>
          c.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1', [names.revA]),
        );
        expect(keptExistingRole.rows[0].n).toBe(1);

        // Live partial-write failure after exclusive open + ACL closes fd, removes partial file, and revokes ONLY the new role
        const partialFile = join(tempDir, 'partial-fail.env');
        const partialPerson = `pf${tag}`.toLowerCase().slice(0, 24);
        let writeCount = 0;
        await admin(async (c) => {
          await expect(
            provisionReviewLoginWithCredentialFile(c, {
              adminUrl: adminDbUrl,
              person: partialPerson,
              kind: 'reviewer',
              validDays: '30',
              credentialFile: partialFile,
              repoRoot: fileURLToPath(new URL('../../..', import.meta.url)),
              restrictToOwnerFn: restrictToOwner,
              fsOps: {
                writeSync: (fd, buf, off = 0) => {
                  writeCount += 1;
                  if (writeCount === 1) {
                    return writeSync(fd, buf, off, Math.min(buf.length - off, 10));
                  }
                  const err = new Error('ENOSPC: simulated partial write error');
                  /** @type {any} */ (err).code = 'ENOSPC';
                  throw err;
                },
              },
            }),
          ).rejects.toThrow(/ENOSPC/);
        });
        expect(writeCount).toBe(2);
        expect(existsSync(partialFile)).toBe(false);
        const partialRole = await admin((c) =>
          c.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1', [
            loginName(partialPerson, 'reviewer'),
          ]),
        );
        expect(partialRole.rows[0].n).toBe(0);
        const keptRevA = await admin((c) =>
          c.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1', [names.revA]),
        );
        expect(keptRevA.rows[0].n).toBe(1);

        // Reject ..name path inside repository root
        const dotDotName = runCli([
          'provision',
          '--person',
          revPerson,
          '--kind',
          'reviewer',
          '--valid-days',
          '30',
          '--credential-file',
          fileURLToPath(new URL('../../../..notoutside.env', import.meta.url)),
          '--expected-db',
          DB,
          '--expected-sysid',
          sysid,
        ]);
        expect(dotDotName.status).toBe(1);
        expect(dotDotName.stderr).toMatch(/outside the Git working tree/);

        // Strict integer --valid-days rejects decimals, NaN, and >90
        for (const badDays of ['30.5', 'NaN', 'Infinity', '0', '91']) {
          const bad = runCli([
            'provision',
            '--person',
            revPerson,
            '--kind',
            'reviewer',
            '--valid-days',
            badDays,
            '--credential-file',
            join(tempDir, `bad-${badDays}.env`),
            '--expected-db',
            DB,
            '--expected-sysid',
            sysid,
          ]);
          expect(bad.status, badDays).toBe(1);
          expect(bad.stderr, badDays).toMatch(/integer between 1 and 90/);
        }

        // Provision reviewer (writes DATABASE_REVIEW_URL) with default timeout disabled
        const revFile = join(tempDir, 'reviewer.env');
        const provRev = runCli([
          'provision',
          '--person',
          revPerson,
          '--kind',
          'reviewer',
          '--valid-days',
          '30',
          '--credential-file',
          revFile,
          '--expected-db',
          DB,
          '--expected-sysid',
          sysid,
        ]);
        expect(provRev.status, provRev.stderr).toBe(0);
        expect(ownerOnlyProblem(revFile)).toBeNull();
        const revCred = readFileSync(revFile, 'utf8').trim();
        expect(revCred.startsWith('DATABASE_REVIEW_URL=')).toBe(true);
        const revUrl = revCred.slice('DATABASE_REVIEW_URL='.length);
        const revSecret = new URL(revUrl).password;
        expect(revSecret.length).toBeGreaterThanOrEqual(32);
        expect(provRev.stdout + provRev.stderr).not.toContain(revSecret);
        expect(provRev.stdout).toContain('statement_timeout=default');

        // Provision approver (writes DATABASE_APPROVER_URL) with --enable-statement-timeout (30s)
        const appFile = join(tempDir, 'approver.env');
        const provApp = runCli([
          'provision',
          '--person',
          appPerson,
          '--kind',
          'approver',
          '--valid-days',
          '30',
          '--enable-statement-timeout',
          '--credential-file',
          appFile,
          '--expected-db',
          DB,
          '--expected-sysid',
          sysid,
        ]);
        expect(provApp.status, provApp.stderr).toBe(0);
        expect(ownerOnlyProblem(appFile)).toBeNull();
        const appCred = readFileSync(appFile, 'utf8').trim();
        expect(appCred.startsWith('DATABASE_APPROVER_URL=')).toBe(true);
        const appUrl = appCred.slice('DATABASE_APPROVER_URL='.length);
        const appSecret = new URL(appUrl).password;
        expect(provApp.stdout + provApp.stderr).not.toContain(appSecret);
        expect(provApp.stdout).toContain('statement_timeout=30s');

        // verify-login uses role-matched env vars without secrets in output
        const verRev = runCli(['verify-login', '--kind', 'reviewer'], {
          DATABASE_ADMIN_URL: '',
          DATABASE_REVIEW_URL: revUrl,
        });
        expect(verRev.status, verRev.stderr).toBe(0);
        expect(verRev.stdout).toContain('public_denied=true');
        expect(verRev.stdout).toContain('cross_role_denied=true');
        expect(verRev.stdout + verRev.stderr).not.toContain(revSecret);

        const verApp = runCli(['verify-login', '--kind', 'approver'], {
          DATABASE_ADMIN_URL: '',
          DATABASE_APPROVER_URL: appUrl,
        });
        expect(verApp.status, verApp.stderr).toBe(0);
        expect(verApp.stdout).toContain('statement_timeout=30s');
        expect(verApp.stdout).toContain('public_denied=true');
        expect(verApp.stdout).toContain('cross_role_denied=true');
        expect(verApp.stdout + verApp.stderr).not.toContain(appSecret);

        // Wrong kind, wrong env var, or ambiguous dual env vars fail
        const mismatch = runCli(['verify-login', '--kind', 'approver'], {
          DATABASE_ADMIN_URL: '',
          DATABASE_APPROVER_URL: revUrl,
        });
        expect(mismatch.status).toBe(1);
        expect(mismatch.stderr).toMatch(/expected a approver login/);

        const ambiguous = runCli(['verify-login'], {
          DATABASE_ADMIN_URL: '',
          DATABASE_REVIEW_URL: revUrl,
          DATABASE_APPROVER_URL: appUrl,
        });
        expect(ambiguous.status).toBe(1);
        expect(ambiguous.stderr).toMatch(/specify --kind reviewer\|approver/);

        const missingEnv = runCli(['verify-login'], {
          DATABASE_ADMIN_URL: '',
        });
        expect(missingEnv.status).toBe(1);
        expect(missingEnv.stderr).toMatch(/set DATABASE_REVIEW_URL or DATABASE_APPROVER_URL/);
      } finally {
        await admin((c) => revokeReviewLogin(c, loginName(revPerson, 'reviewer'))).catch(
          () => undefined,
        );
        await admin((c) => revokeReviewLogin(c, loginName(appPerson, 'approver'))).catch(
          () => undefined,
        );
        await admin((c) => c.query(`DROP DATABASE IF EXISTS ${nonDispDb}`)).catch(() => undefined);
        rmSync(tempDir, { recursive: true, force: true });
      }
    });

    it('selects a pilot of five low-risk proposals from the synthetic geography', () => {
      expect(pilot).toHaveLength(5);
      for (const p of pilot)
        expect(p).toMatchObject({
          evidenceClass: 'exact_official_name',
          decisionKind: 'map_label',
          decisionClass: 'S',
          requiresTwoReviewers: false,
        });
    });

    it('submits a chosen pilot item from the command line as a reviewer: dry run first, then once, never twice, and refuses what is not pilot-grade', async () => {
      const run = (args, env = {}) =>
        spawnSync(process.execPath, [SUBMIT, ...args], {
          env: {
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
            DATABASE_URL: urlFor(
              db.ownerUrl,
              readerLogin?.logins.reader.name ?? '',
              readerLogin?.logins.reader.password ?? '',
            ),
            ...env,
          },
          encoding: 'utf8',
          timeout: 120_000,
        });
      const count = async () =>
        (
          await db.owner.query(
            "SELECT count(*)::int AS n FROM identity_decision WHERE evidence->>'proposalKey' = $1",
            [spare.proposalKey],
          )
        ).rows[0].n;
      const dry = run(['--keys', spare.proposalKey]);
      expect(dry.status, dry.stderr).toBe(0);
      expect(dry.stdout).toMatch(/would submit/);
      expect(dry.stdout).toMatch(/dry run: nothing was written/);
      expect(await count()).toBe(0);
      const done = run(['--keys', spare.proposalKey, '--execute'], {
        DATABASE_REVIEW_URL: urls.revA,
      });
      expect(done.status, done.stderr).toBe(0);
      expect(done.stdout).toMatch(new RegExp(`submitting as ${names.revA}`));
      expect(done.stdout).toMatch(/submitted/);
      expect(await count()).toBe(1);
      const again = run(['--keys', spare.proposalKey, '--execute'], {
        DATABASE_REVIEW_URL: urls.revC,
      });
      expect(again.status, again.stderr).toBe(0);
      expect(again.stdout).toMatch(/already_proposed/);
      expect(await count()).toBe(1);
      // what it refuses
      const rename = allProposals.find((p) => p.evidenceClass === 'documented_rename');
      const ambiguous = allProposals.find((p) => p.evidenceClass === 'ambiguous');
      for (const key of [rename.proposalKey, ambiguous.proposalKey]) {
        const r = run(['--keys', key]);
        expect(r.status).toBe(1);
        expect(r.stderr).toMatch(/is not a pilot item/);
      }
      expect(run(['--keys', 'does-not-exist']).stderr).toMatch(/no proposal has the key/);
      expect(run([]).stderr).toMatch(/--keys is required/);
      expect(run(['--keys', 'a,b,c,d,e,f']).stderr).toMatch(/at most 5/);
      expect(run(['--keys', `${spare.proposalKey},${spare.proposalKey}`]).stderr).toMatch(
        /listed twice/,
      );
      const asApprover = run(['--keys', pilot[0].proposalKey, '--execute'], {
        DATABASE_REVIEW_URL: urls.app1,
      });
      expect(asApprover.status).toBe(1);
      expect(asApprover.stderr).toMatch(/must be a reviewer login/);
      const asOwner = run(['--keys', pilot[0].proposalKey], { DATABASE_URL: db.ownerUrl });
      expect(asOwner.status).toBe(1);
      expect(asOwner.stderr).toMatch(/more than read access/);
      expect(
        (await db.owner.query('SELECT count(*)::int AS n FROM identity_decision')).rows[0].n,
      ).toBe(1); // nothing else was written
    }, 180_000);

    it('rehearses the complete workflow: propose, review, approve, reject, defer, duplicate, supersede, reverse, concurrency, privileges, audit and read-only interpretation', async () => {
      const result = await runRehearsal({
        owner: db.owner,
        pools: /** @type {any} */ (pools),
        reader,
        names: /** @type {any} */ (names),
        proposals: pilot,
        tag,
      });
      const failed = result.checks.filter((c) => !c.ok);
      expect(failed, JSON.stringify(failed)).toEqual([]);
      expect(result.checks.length).toBeGreaterThanOrEqual(36);
      expect(result.summary.otherTablesChanged).toEqual([]);
    }, 180_000);

    it('ends a person’s access at once, keeps their name in the audit log, and revokes everyone in an emergency', async () => {
      // Revocation terminates sessions on purpose. Close every pooled login connection FIRST, so that no pooled
      // client (idle or checked out) is left to receive the termination and raise an unhandled error.
      await Promise.all(Object.values(pools).map((p) => p.end().catch(() => undefined)));
      // The one session that must be seen terminated is a standalone client with its own error handler.
      const held = new pg.Client({ connectionString: urls.revB });
      held.on('error', () => undefined); // the session is terminated on purpose: its error must reach this handler
      await held.connect();
      await held.query('SELECT 1');
      const before = (
        await db.owner.query(
          'SELECT count(*)::int AS n FROM identity_review_event WHERE actor = $1',
          [names.revB],
        )
      ).rows[0].n;
      expect(before).toBeGreaterThan(0);
      await admin((c) => revokeReviewLogin(c, names.revB));
      await expect(held.query('SELECT 1')).rejects.toBeDefined(); // the session was terminated
      await held.end().catch(() => undefined);
      expect(
        (
          await db.owner.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = $1', [
            names.revB,
          ])
        ).rows[0].n,
      ).toBe(0);
      expect(
        (
          await db.owner.query(
            'SELECT count(*)::int AS n FROM identity_review_event WHERE actor = $1',
            [names.revB],
          )
        ).rows[0].n,
      ).toBe(before);
      const gone = new pg.Pool({ connectionString: urlFor(db.ownerUrl, names.revB, 'x'), max: 1 });
      gone.on('error', () => undefined);
      await expect(gone.query('SELECT 1')).rejects.toBeDefined();
      await gone.end().catch(() => undefined);
      const done = await admin((c) => revokeAllReviewLogins(c));
      // the emergency switch removes every review login of the cluster, this test's included
      expect(done.filter((n) => Object.values(names).includes(n)).sort()).toEqual(
        Object.values(names)
          .filter((n) => n !== names.revB)
          .sort(),
      );
      expect(await admin((c) => listReviewLogins(c))).toEqual([]);
      // the decisions and their audit trail outlive the logins
      expect(
        (await db.owner.query('SELECT count(*)::int AS n FROM identity_decision')).rows[0].n,
      ).toBeGreaterThanOrEqual(7);
    });
  },
  Boolean(process.env.DATABASE_ADMIN_URL),
);
