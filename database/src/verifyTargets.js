import { checkDisposable } from './test/disposable.js';

/**
 * Where `npm run db:verify` is allowed to point (Milestone 13.3).
 *
 * `db:verify` attempts forbidden statements and rolled-back writes as several database roles (application, migrator,
 * optionally ingestion). It must therefore only ever run against a throwaway PostgreSQL. Earlier it read
 * `database/.env` as a fallback for any URL that was not set, so a run that overrode two URLs silently ran its
 * ingestion-role part against the development database. This module removes that hazard:
 *
 *   1. Nothing is read from any file. Every URL comes from the process environment, explicitly.
 *   2. The application and migrator URLs are required; the ingestion URL is optional but its absence is REPORTED
 *      ("skipped"), never papered over, and `VERIFY_REQUIRE_INGEST=1` makes it mandatory.
 *   3. All URLs must name the SAME server and database (a mixed configuration is refused).
 *   4. The development database is refused by identity: the published development port, the in-network host name,
 *      and, above all, the lack of the disposable token that only throwaway databases carry (checked for EVERY
 *      connection string in the environment by `checkDisposable`).
 *
 * Messages name variables, never values: no password and no connection string is ever printed.
 */

/** Host ports on which the development database is published (compose.yaml: 127.0.0.1:5433). */
export const DEVELOPMENT_PORTS = Object.freeze(['5433']);
/** Host names under which the development database is reached from inside the Compose network. */
export const DEVELOPMENT_HOSTS = Object.freeze(['db', 'fasalytics-db']);

/** Raised when verification must not run. `issues` name variables and rules, never values. */
export class VerifyTargetError extends Error {
  /** @param {readonly string[]} issues */
  constructor(issues) {
    super(`db:verify refused to run:\n${issues.map((i) => `  - ${i}`).join('\n')}`);
    this.name = 'VerifyTargetError';
    /** @type {readonly string[]} */
    this.issues = issues;
  }
}

/**
 * @typedef {object} VerificationTargets
 * @property {string} appUrl
 * @property {string} migrationUrl
 * @property {string | null} ingestUrl
 * @property {string[]} notes Things the run must say out loud (for example a skipped role).
 */

/**
 * @param {string | undefined} value
 * @returns {URL | null}
 */
function parsePostgresUrl(value) {
  try {
    const url = new URL(String(value));
    return url.protocol === 'postgres:' || url.protocol === 'postgresql:' ? url : null;
  } catch {
    return null;
  }
}

/** @param {URL} url */
const serverOf = (url) => `${url.hostname.toLowerCase()}:${url.port === '' ? '5432' : url.port}`;

/**
 * Pure validation of the environment. No file, no network.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {VerificationTargets}
 * @throws {VerifyTargetError}
 */
export function resolveVerificationTargets(env) {
  /** @type {string[]} */
  const issues = [];
  /** @type {string[]} */
  const notes = [];
  /** @type {Array<[string, URL]>} */
  const parsed = [];

  /**
   * @param {string} name
   * @param {boolean} required
   * @returns {string | null}
   */
  const read = (name, required) => {
    const raw = (env[name] ?? '').trim();
    if (raw === '') {
      if (required)
        issues.push(
          `${name} is not set (db:verify reads no file; every URL must be given explicitly).`,
        );
      return null;
    }
    const url = parsePostgresUrl(raw);
    if (!url) {
      issues.push(`${name} is not a postgres:// URL.`);
      return null;
    }
    parsed.push([name, url]);
    return raw;
  };

  const appUrl = read('DATABASE_URL', true);
  const migrationUrl = read('DATABASE_MIGRATION_URL', true);
  const ingestUrl = read('DATABASE_INGEST_URL', env['VERIFY_REQUIRE_INGEST'] === '1');
  if (ingestUrl === null && (env['DATABASE_INGEST_URL'] ?? '').trim() === '') {
    notes.push(
      'ingestion role checks SKIPPED: DATABASE_INGEST_URL is not set (set VERIFY_REQUIRE_INGEST=1 to make it mandatory)',
    );
  }

  for (const [name, url] of parsed) {
    if (DEVELOPMENT_PORTS.includes(url.port)) {
      issues.push(
        `${name} points at port ${url.port}, where the development database is published: refused.`,
      );
    }
    if (DEVELOPMENT_HOSTS.includes(url.hostname.toLowerCase())) {
      issues.push(`${name} points at the development database host name: refused.`);
    }
  }
  const servers = new Set(parsed.map(([, url]) => `${serverOf(url)}${url.pathname}`));
  if (servers.size > 1) {
    issues.push(
      `${parsed.map(([name]) => name).join(', ')} must all name the same server and database (mixed configuration).`,
    );
  }

  if (issues.length > 0) throw new VerifyTargetError(issues);
  return {
    appUrl: /** @type {string} */ (appUrl),
    migrationUrl: /** @type {string} */ (migrationUrl),
    ingestUrl,
    notes,
  };
}

/**
 * Full gate: valid explicit configuration AND proof that every connection string in the environment reaches a
 * disposable database (the token that `ALTER DATABASE ... SET fasalytics.disposable_token` stamps on throwaway
 * databases only).
 *
 * @param {Record<string, string | undefined>} env
 * @param {(url: string) => Promise<string | null>} [readToken] injectable for tests
 * @returns {Promise<VerificationTargets>}
 * @throws {VerifyTargetError}
 */
export async function assertVerifiableTargets(env, readToken) {
  const targets = resolveVerificationTargets(env);
  const proof = await (readToken ? checkDisposable(env, readToken) : checkDisposable(env));
  if (!proof.ok) {
    throw new VerifyTargetError([
      `the target is not a verified disposable database: ${proof.reason}.`,
      'db:verify only runs against a throwaway PostgreSQL (use `npm run test:disposable`, or CI).',
    ]);
  }
  return targets;
}
