import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  describeTarget,
  loadDatabaseEnvFile,
  readDatabaseConfig,
  redactSecrets,
} from './config.js';

/**
 * Read-only inspection of a database, for the DEVELOPMENT database (Milestone 13.3).
 *
 *   npm run db:inspect
 *
 * `db:verify` refuses anything that is not a disposable database, so this is how the development database is checked
 * after a migration: one connection, one `BEGIN READ ONLY` transaction (the server refuses any write, whatever the SQL),
 * catalog reads and `count(*)` only. It prints digests and counts, never a row, a password or a connection string.
 * Compare two runs (before and after a change) or a run and a restored copy.
 *
 * It deliberately reads `database/.env` (that is the point: it inspects the configured development database) and takes
 * `DATABASE_MIGRATION_URL`, which can read the migration journal.
 */

const digest = (/** @type {string[]} */ parts) =>
  createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);

/**
 * @param {import('pg').ClientBase} client An open connection. The transaction is started and ended here.
 * @returns {Promise<Record<string, unknown>>}
 */
export async function inspectDatabase(client) {
  await client.query('BEGIN READ ONLY');
  try {
    const one = async (/** @type {string} */ text, /** @type {unknown[]} */ values = []) =>
      (await client.query(text, values)).rows;
    const version = (await one('SHOW server_version'))[0].server_version;
    const journal = (
      await one(
        'SELECT count(*)::int AS n, max(created_at)::text AS latest FROM drizzle.__drizzle_migrations',
      )
    )[0];
    const tables = (
      await one(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1",
      )
    ).map((r) => r.table_name);
    const counts = [];
    for (const name of tables) {
      const n = (
        await one(`SELECT count(*)::text AS n FROM public.${client.escapeIdentifier(name)}`)
      )[0].n;
      counts.push(`${name}=${n}`);
    }
    const acl = await one(
      `SELECT c.relname, pg_get_userbyid(c.relowner) AS owner, coalesce(c.relacl::text, '') AS acl
         FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'S') ORDER BY 1`,
    );
    const profileTables = tables.filter((t) => t.startsWith('farmer_profile'));
    const profileGrantees = profileTables.length
      ? (
          await one(
            `SELECT c.relname, pg_get_userbyid(a.grantee) AS grantee, string_agg(a.privilege_type, ',' ORDER BY a.privilege_type) AS privileges
               FROM pg_class c, LATERAL aclexplode(c.relacl) a
              WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1) AND a.grantee <> c.relowner
              GROUP BY 1, 2 ORDER BY 1, 2`,
            [profileTables],
          )
        ).map((r) => `${r.relname}: ${r.grantee} ${r.privileges}`)
      : [];
    const sessions = (
      await one(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND state <> 'idle'",
      )
    )[0].n;
    return {
      serverVersion: version,
      migrationsApplied: journal.n,
      latestMigrationCreatedAt: journal.latest,
      tableCount: tables.length,
      farmerProfileTables: profileTables,
      farmerProfileGrants: profileGrantees,
      rowCountsDigest: digest(counts),
      privilegesDigest: digest(acl.map((r) => `${r.relname}|${r.owner}|${r.acl}`)),
      activeNonIdleSessions: sessions,
    };
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
  }
}

async function main() {
  loadDatabaseEnvFile();
  try {
    const { migrationUrl } = readDatabaseConfig(process.env, { require: ['migrationUrl'] });
    if (migrationUrl === null) return;
    console.log(`Inspecting ${describeTarget(migrationUrl)} (read-only)\n`);
    const client = new pg.Client({
      connectionString: migrationUrl,
      connectionTimeoutMillis: 10_000,
      options: '-c default_transaction_read_only=on',
    });
    client.on('error', () => undefined);
    await client.connect();
    try {
      const report = await inspectDatabase(client);
      for (const [key, value] of Object.entries(report)) {
        console.log(
          `${key}: ${Array.isArray(value) ? (value.length ? `\n  ${value.join('\n  ')}` : '(none)') : value}`,
        );
      }
    } finally {
      await client.end().catch(() => undefined);
    }
  } catch (error) {
    console.error(
      `Inspection failed: ${redactSecrets(error instanceof Error ? error.message : String(error))}`,
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
