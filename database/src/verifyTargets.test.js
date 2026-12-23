import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  VerifyTargetError,
  assertVerifiableTargets,
  resolveVerificationTargets,
} from './verifyTargets.js';

/**
 * db:verify must only ever run against a disposable database, with every URL given explicitly. No database is needed
 * here: the token read is injected, and the CLI cases fail before any connection is attempted.
 */

const PASSWORD = 'pw-never-print-me-9f3a';
const url = (user, port = 49001, db = 'fasalytics', host = '127.0.0.1') =>
  `postgresql://${user}:${PASSWORD}@${host}:${port}/${db}`;
const GOOD = {
  DATABASE_URL: url('fasalytics_app'),
  DATABASE_MIGRATION_URL: url('fasalytics_migrator'),
  DATABASE_INGEST_URL: url('fasalytics_ingest'),
};
const TOKEN = 'a'.repeat(48);
const DISPOSABLE = { FASALYTICS_DISPOSABLE_DB: '1', FASALYTICS_DISPOSABLE_TOKEN: TOKEN };

/** @param {() => unknown} fn */
function refusal(fn) {
  try {
    fn();
  } catch (error) {
    if (error instanceof VerifyTargetError) return error;
    throw error;
  }
  throw new Error('expected the configuration to be refused');
}

describe('resolveVerificationTargets', () => {
  it('accepts explicit application, migrator and ingestion URLs for one disposable server', () => {
    expect(resolveVerificationTargets(GOOD)).toEqual({
      appUrl: GOOD.DATABASE_URL,
      migrationUrl: GOOD.DATABASE_MIGRATION_URL,
      ingestUrl: GOOD.DATABASE_INGEST_URL,
      notes: [],
    });
  });

  it.each(['DATABASE_URL', 'DATABASE_MIGRATION_URL'])('refuses a missing %s, naming it', (name) => {
    const env = { ...GOOD, [name]: undefined };
    const error = refusal(() => resolveVerificationTargets(env));
    expect(error.issues.join(' ')).toContain(`${name} is not set`);
    expect(error.issues.join(' ')).toContain('reads no file');
  });

  it('treats an empty value as missing, not as a fallback', () => {
    const error = refusal(() => resolveVerificationTargets({ ...GOOD, DATABASE_URL: '   ' }));
    expect(error.issues.join(' ')).toContain('DATABASE_URL is not set');
  });

  it('refuses a value that is not a postgres URL, without echoing it', () => {
    const error = refusal(() =>
      resolveVerificationTargets({ ...GOOD, DATABASE_URL: `mysql://u:${PASSWORD}@h/db` }),
    );
    expect(error.message).toContain('DATABASE_URL is not a postgres:// URL');
    expect(error.message).not.toContain(PASSWORD);
  });

  it('reports a skipped ingestion role out loud instead of silently', () => {
    const { ingestUrl, notes } = resolveVerificationTargets({
      ...GOOD,
      DATABASE_INGEST_URL: undefined,
    });
    expect(ingestUrl).toBeNull();
    expect(notes.join(' ')).toMatch(/ingestion role checks SKIPPED/);
  });

  it('makes the ingestion URL mandatory on request', () => {
    const error = refusal(() =>
      resolveVerificationTargets({
        ...GOOD,
        DATABASE_INGEST_URL: undefined,
        VERIFY_REQUIRE_INGEST: '1',
      }),
    );
    expect(error.issues.join(' ')).toContain('DATABASE_INGEST_URL is not set');
  });

  it.each([
    ['another port', { DATABASE_INGEST_URL: url('fasalytics_ingest', 49002) }],
    [
      'another host',
      { DATABASE_INGEST_URL: url('fasalytics_ingest', 49001, 'fasalytics', 'localhost') },
    ],
    ['another database', { DATABASE_INGEST_URL: url('fasalytics_ingest', 49001, 'other') }],
    ['an application URL elsewhere', { DATABASE_URL: url('fasalytics_app', 49003) }],
  ])('refuses a mixed configuration: %s', (_name, change) => {
    const error = refusal(() => resolveVerificationTargets({ ...GOOD, ...change }));
    expect(error.issues.join(' ')).toMatch(/same server and database/);
    expect(error.message).not.toContain(PASSWORD);
  });

  it.each(['DATABASE_URL', 'DATABASE_MIGRATION_URL', 'DATABASE_INGEST_URL'])(
    'refuses a development target in %s (port 5433)',
    (name) => {
      const dev = {
        DATABASE_URL: url('fasalytics_app', 5433),
        DATABASE_MIGRATION_URL: url('fasalytics_migrator', 5433),
        DATABASE_INGEST_URL: url('fasalytics_ingest', 5433),
      };
      const error = refusal(() => resolveVerificationTargets({ ...GOOD, ...dev }));
      expect(error.issues.join(' ')).toContain(`${name} points at port 5433`);
      expect(error.message).not.toContain(PASSWORD);
    },
  );

  it.each(['db', 'fasalytics-db', 'DB'])(
    'refuses the in-network development host name "%s"',
    (host) => {
      const env = {
        DATABASE_URL: url('fasalytics_app', 5432, 'fasalytics', host),
        DATABASE_MIGRATION_URL: url('fasalytics_migrator', 5432, 'fasalytics', host),
      };
      expect(refusal(() => resolveVerificationTargets(env)).message).toContain(
        'development database host name',
      );
    },
  );

  it('collects every problem at once and never prints a URL or password', () => {
    const error = refusal(() =>
      resolveVerificationTargets({
        DATABASE_URL: url('fasalytics_app', 5433),
        DATABASE_INGEST_URL: url('fasalytics_ingest', 49001),
      }),
    );
    expect(error.issues.length).toBeGreaterThanOrEqual(3);
    expect(error.message).not.toContain(PASSWORD);
    expect(error.message).not.toContain('postgresql://');
  });
});

describe('assertVerifiableTargets (proof of a disposable database)', () => {
  const stamped = async () => TOKEN;

  it('passes when every connection string in the environment reaches a stamped database', async () => {
    const targets = await assertVerifiableTargets({ ...GOOD, ...DISPOSABLE }, stamped);
    expect(targets.appUrl).toBe(GOOD.DATABASE_URL);
  });

  it('refuses when a database does not carry the token, naming the variable but not the URL', async () => {
    const readToken = async (/** @type {string} */ u) =>
      u.includes('fasalytics_ingest') ? null : TOKEN;
    const error = await assertVerifiableTargets({ ...GOOD, ...DISPOSABLE }, readToken).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(VerifyTargetError);
    expect(error.message).toContain('DATABASE_INGEST_URL');
    expect(error.message).toContain('not a verified disposable database');
    expect(error.message).not.toContain(PASSWORD);
  });

  it('also checks unrelated connection strings in the environment (mixed fallback configuration)', async () => {
    const stray = { ...GOOD, ...DISPOSABLE, SOME_OTHER_DB: url('fasalytics_admin', 49009) };
    const readToken = async (/** @type {string} */ u) =>
      u.includes(':49009/') ? 'x'.repeat(48) : TOKEN;
    const error = await assertVerifiableTargets(stray, readToken).catch((e) => e);
    expect(error).toBeInstanceOf(VerifyTargetError);
    expect(error.message).toContain('SOME_OTHER_DB');
  });

  it('refuses without the disposable flag and token, so a plain run can never verify a real database', async () => {
    const error = await assertVerifiableTargets({ ...GOOD }, stamped).catch((e) => e);
    expect(error).toBeInstanceOf(VerifyTargetError);
    expect(error.message).toMatch(/FASALYTICS_DISPOSABLE_DB=1 is not set/);
  });

  it('refuses a database whose token differs from this run\u2019s token', async () => {
    const error = await assertVerifiableTargets({ ...GOOD, ...DISPOSABLE }, async () =>
      'b'.repeat(48),
    ).catch((e) => e);
    expect(error).toBeInstanceOf(VerifyTargetError);
  });

  it('refuses a development target before any database is contacted', async () => {
    let contacted = false;
    const readToken = async () => {
      contacted = true;
      return TOKEN;
    };
    const env = {
      ...GOOD,
      ...DISPOSABLE,
      DATABASE_URL: url('fasalytics_app', 5433),
      DATABASE_MIGRATION_URL: url('fasalytics_migrator', 5433),
      DATABASE_INGEST_URL: url('fasalytics_ingest', 5433),
    };
    await expect(assertVerifiableTargets(env, readToken)).rejects.toBeInstanceOf(VerifyTargetError);
    expect(contacted).toBe(false);
  });
});

describe('the db:verify command line', () => {
  const DATABASE_DIR = fileURLToPath(new URL('..', import.meta.url));
  /** Runs `node src/verify.js` from the database folder (where a development .env may exist) with ONLY this env. */
  const run = (/** @type {Record<string, string>} */ env) =>
    spawnSync(process.execPath, ['src/verify.js'], {
      cwd: DATABASE_DIR,
      env: { PATH: process.env['PATH'] ?? '', SystemRoot: process.env['SystemRoot'] ?? '', ...env },
      encoding: 'utf8',
      timeout: 20_000,
    });

  it('does not fall back to database/.env: with nothing set it refuses and names the variables', () => {
    const result = run({});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('DATABASE_URL is not set');
    expect(result.stderr).toContain('DATABASE_MIGRATION_URL is not set');
    expect(result.stdout).not.toContain('Verifying');
  });

  it('does not fall back to database/.env for the ingestion URL either: partial overrides never reach it', () => {
    const result = run({
      DATABASE_URL: GOOD.DATABASE_URL,
      DATABASE_MIGRATION_URL: GOOD.DATABASE_MIGRATION_URL,
      ...DISPOSABLE,
    });
    // Refused for lack of a reachable stamped database (nothing listens), never because an ingest URL appeared from a file.
    expect(result.status).toBe(1);
    expect(`${result.stdout}${result.stderr}`).not.toMatch(/fasalytics_ingest/);
  });

  it('refuses the development port and prints neither the password nor a connection string', () => {
    const result = run({
      DATABASE_URL: url('fasalytics_app', 5433),
      DATABASE_MIGRATION_URL: url('fasalytics_migrator', 5433),
      ...DISPOSABLE,
    });
    const output = `${result.stdout}${result.stderr}`;
    expect(result.status).toBe(1);
    expect(output).toContain('points at port 5433');
    expect(output).not.toContain(PASSWORD);
    expect(output).not.toContain('postgresql://');
  });

  it('refuses a non-development URL when no disposable identity is configured, without connecting', () => {
    const result = run({
      DATABASE_URL: GOOD.DATABASE_URL,
      DATABASE_MIGRATION_URL: GOOD.DATABASE_MIGRATION_URL,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('FASALYTICS_DISPOSABLE_DB=1 is not set');
    expect(result.stderr).not.toContain(PASSWORD);
  });

  it('the source reads no environment file and does not use the file-based config loader', () => {
    const source = readFileSync(new URL('./verify.js', import.meta.url), 'utf8');
    expect(source).not.toMatch(/loadDatabaseEnvFile|readDatabaseConfig|loadEnvFile|dotenv/);
  });
});
