import pg from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { inspectDatabase } from './inspect.js';
import { describeIntegration } from './test/db.js';
import { assertDisposable, guardedUrl } from './test/disposable.js';

/** The read-only inspection used for the development database, exercised on a disposable one. */

describeIntegration('db:inspect (disposable database)', () => {
  /** @type {pg.Client} */ let client;
  /** @type {string[]} */ const statements = [];

  beforeAll(async () => {
    await assertDisposable();
    client = new pg.Client({ connectionString: await guardedUrl('DATABASE_MIGRATION_URL') });
    client.on('error', () => undefined);
    await client.connect();
    const original = client.query.bind(client);
    // record the SQL text of every statement for the assertions below
    client.query = /** @type {any} */ (
      (/** @type {any} */ text, /** @type {any[]} */ ...rest) => {
        statements.push(typeof text === 'string' ? text : String(text?.text ?? ''));
        return /** @type {any} */ (original)(text, ...rest);
      }
    );
  });
  afterAll(async () => {
    await client?.end();
  });

  it('reports counts and digests, and prints no row, password or connection string', async () => {
    const report = await inspectDatabase(client);
    expect(report).toMatchObject({
      migrationsApplied: expect.any(Number),
      tableCount: expect.any(Number),
      rowCountsDigest: expect.stringMatching(/^[0-9a-f]{16}$/),
      privilegesDigest: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
    expect(Number(report['migrationsApplied'])).toBeGreaterThanOrEqual(10);
    expect(JSON.stringify(report)).not.toMatch(/postgres(ql)?:\/\/|password/i);
  });

  it('issues only catalog reads and counts inside one READ ONLY transaction, and ends it', async () => {
    statements.length = 0;
    await inspectDatabase(client);
    expect(statements[0]).toBe('BEGIN READ ONLY');
    expect(statements.at(-1)).toBe('ROLLBACK');
    for (const text of statements.slice(1, -1)) expect(text.trim()).toMatch(/^(SELECT|SHOW)\b/i);
    expect(statements.join('\n')).not.toMatch(
      /\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE|GRANT|REVOKE)\b/i,
    );
  });

  it('is stable: two runs on an idle database give the same digests', async () => {
    const a = await inspectDatabase(client);
    const b = await inspectDatabase(client);
    expect(b['rowCountsDigest']).toBe(a['rowCountsDigest']);
    expect(b['privilegesDigest']).toBe(a['privilegesDigest']);
  });

  it('lists the profile tables and exactly one non-owner grantee on them', async () => {
    const report = await inspectDatabase(client);
    expect(report['farmerProfileTables']).toEqual(['farmer_profile', 'farmer_profile_commodity']);
    const grants = /** @type {string[]} */ (report['farmerProfileGrants']);
    expect(grants).toHaveLength(2);
    expect(new Set(grants.map((g) => g.split(': ')[1]?.split(' ')[0])).size).toBe(1);
  });
});
