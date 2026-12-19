/**
 * Personal logins of human reviewers and approvers (Milestone 2.4, Stage 3c). NOT run by the product, and NOT run
 * until the authorization gate for real logins has been passed (docs/geography/STAGE_3C_OPERATOR_RUNBOOK.md).
 *
 *   node scripts/review-logins.js provision --person <id> --kind reviewer|approver --valid-days <1-90> --credential-file <path> [--enable-statement-timeout | --statement-timeout 30s]
 *   node scripts/review-logins.js verify-login [--kind reviewer|approver]
 *   node scripts/review-logins.js revoke --person <id> --kind reviewer|approver
 *   node scripts/review-logins.js revoke-all           (emergency: every review login at once)
 *   node scripts/review-logins.js list
 *
 * An ADMINISTRATOR runs provision/revoke/revoke-all/list with DATABASE_ADMIN_URL in the environment; verify-login
 * uses DATABASE_REVIEW_URL or DATABASE_APPROVER_URL. This script reads no .env file. Passwords are written only
 * to the credential file (outside Git, owner-only) and never printed. The person receives the file by a channel
 * outside this repository and the administrator deletes the original.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import {
  DEFAULT_STATEMENT_TIMEOUT,
  assertDisposableClient,
  assertTargetDatabaseIdentity,
  credentialEnvVar,
  listReviewLogins,
  loginName,
  provisionReviewLoginWithCredentialFile,
  revokeAllReviewLogins,
  revokeReviewLogin,
  verifyLoginAccess,
} from '../src/identity/logins.js';
import { restrictToOwner } from '../src/reference/devLoad/secureFile.js';
import { checkDisposable } from '../src/test/disposable.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const [action, ...rest] = process.argv.slice(2);
const { values } = parseArgs({
  args: rest,
  options: {
    person: { type: 'string' },
    kind: { type: 'string' },
    'valid-days': { type: 'string', default: '30' },
    'credential-file': { type: 'string' },
    'statement-timeout': { type: 'string' },
    'enable-statement-timeout': { type: 'boolean', default: false },
    'expected-db': { type: 'string' },
    'expected-sysid': { type: 'string' },
  },
});

/**
 * Resolves optional database identity overrides strictly inside a verified disposable environment.
 * Verifies BOTH the live client connection (`fasalytics.disposable_token`) and the process environment.
 *
 * @param {import('pg').Client} client
 */
async function resolveExpectedIdentity(client) {
  if (!values['expected-db'] && !values['expected-sysid']) {
    return {};
  }
  try {
    await assertDisposableClient(client, process.env);
  } catch (error) {
    throw new Error(
      `refusing --expected-db/--expected-sysid outside a verified disposable database: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const disp = await checkDisposable(process.env);
  if (!disp.ok) {
    throw new Error(
      `refusing --expected-db/--expected-sysid outside a verified disposable database: ${disp.reason}`,
    );
  }
  return {
    ...(values['expected-db'] ? { database: values['expected-db'] } : {}),
    ...(values['expected-sysid'] ? { systemIdentifier: values['expected-sysid'] } : {}),
  };
}

/**
 * Selects the login credential env var for verify-login without falling back across roles or printing secrets.
 * @param {string | undefined} rawKind
 */
function resolveVerifyUrl(rawKind) {
  if (rawKind !== undefined) {
    const envName = credentialEnvVar(rawKind);
    const url = process.env[envName];
    if (!url) throw new Error(`${envName} is not set`);
    return { kind: /** @type {'reviewer' | 'approver'} */ (rawKind), envName, url };
  }
  const reviewUrl = process.env.DATABASE_REVIEW_URL;
  const approverUrl = process.env.DATABASE_APPROVER_URL;
  if (reviewUrl && approverUrl) {
    throw new Error(
      'specify --kind reviewer|approver when both DATABASE_REVIEW_URL and DATABASE_APPROVER_URL are set',
    );
  }
  if (reviewUrl) {
    return {
      kind: /** @type {'reviewer'} */ ('reviewer'),
      envName: 'DATABASE_REVIEW_URL',
      url: reviewUrl,
    };
  }
  if (approverUrl) {
    return {
      kind: /** @type {'approver'} */ ('approver'),
      envName: 'DATABASE_APPROVER_URL',
      url: approverUrl,
    };
  }
  throw new Error(
    'set DATABASE_REVIEW_URL or DATABASE_APPROVER_URL (or pass --kind reviewer|approver)',
  );
}

/**
 * Rejects non-URI connection strings (such as libpq keyword DSNs) before connecting, without printing secrets.
 * @param {string} rawUrl
 * @param {string} label
 */
function assertPostgresUri(rawUrl, label) {
  const trimmed = rawUrl.trim();
  if (!/^postgres(?:ql)?:\/\//i.test(trimmed)) {
    throw new Error(`${label} must be a valid postgres:// or postgresql:// URI`);
  }
  try {
    return new URL(trimmed).toString();
  } catch {
    throw new Error(`${label} must be a valid postgres:// or postgresql:// URI`);
  }
}

try {
  if (action === 'verify-login') {
    const { kind, envName, url } = resolveVerifyUrl(values.kind);
    const client = new pg.Client({
      connectionString: assertPostgresUri(url, envName),
      connectionTimeoutMillis: 10_000,
    });
    client.on('error', () => undefined);
    await client.connect();
    try {
      const verified = await verifyLoginAccess(client, kind);
      console.log(
        `login ${verified.role} verified (${verified.kind}, env=${envName}), valid_until=${verified.validUntil}, limit=${verified.connectionLimit}, statement_timeout=${verified.statementTimeout ?? 'default'}, public_denied=${verified.publicDenied}, cross_role_denied=${verified.crossRoleDenied}`,
      );
    } finally {
      await client.end();
    }
  } else {
    const rawUrl = process.env.DATABASE_ADMIN_URL;
    if (!rawUrl) throw new Error('DATABASE_ADMIN_URL is not set');
    const url = assertPostgresUri(rawUrl, 'DATABASE_ADMIN_URL');
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
    client.on('error', () => undefined);
    await client.connect();
    try {
      const kind = /** @type {'reviewer' | 'approver'} */ (values.kind);
      if (action === 'provision') {
        if (!values.person || !values.kind) throw new Error('--person and --kind are required');
        if (values['statement-timeout'] !== undefined && values['enable-statement-timeout']) {
          throw new Error('cannot specify both --enable-statement-timeout and --statement-timeout');
        }
        if (
          values['statement-timeout'] !== undefined &&
          values['statement-timeout'].trim() === ''
        ) {
          throw new Error('--statement-timeout cannot be empty');
        }
        const statementTimeout =
          values['statement-timeout'] ??
          (values['enable-statement-timeout'] ? DEFAULT_STATEMENT_TIMEOUT : null);
        const file = values['credential-file'];
        if (!file) throw new Error('--credential-file is required');
        await assertTargetDatabaseIdentity(client, await resolveExpectedIdentity(client));
        const result = await provisionReviewLoginWithCredentialFile(client, {
          adminUrl: url,
          person: values.person,
          kind,
          validDays: values['valid-days'],
          statementTimeout,
          credentialFile: file,
          repoRoot: REPO_ROOT,
          restrictToOwnerFn: restrictToOwner,
        });
        console.log(
          `login ${result.role} created (${result.kind}, env=${result.envVar}), valid ${result.days} days, statement_timeout=${result.statementTimeout ?? 'default'}; credential written to ${result.credentialFile}`,
        );
      } else if (action === 'revoke') {
        if (!values.person || !values.kind) throw new Error('--person and --kind are required');
        await assertTargetDatabaseIdentity(client, await resolveExpectedIdentity(client));
        const result = await revokeReviewLogin(client, loginName(values.person, kind));
        console.log(result.dropped ? 'login revoked and dropped' : 'no such login');
      } else if (action === 'revoke-all') {
        await assertTargetDatabaseIdentity(client, await resolveExpectedIdentity(client));
        const done = await revokeAllReviewLogins(client);
        console.log(`${done.length} review login(s) revoked: ${done.join(', ') || 'none'}`);
      } else if (action === 'list') {
        for (const r of await listReviewLogins(client)) {
          const timeoutEntry = (r.config ?? []).find((entry) =>
            entry.startsWith('statement_timeout='),
          );
          console.log(
            `${r.role}  group=${r.group}  login=${r.can_login}  valid_until=${r.valid_until}  limit=${r.connection_limit}  statement_timeout=${timeoutEntry ? timeoutEntry.slice('statement_timeout='.length) : 'default'}`,
          );
        }
      } else {
        console.error(
          'usage: review-logins.js <provision|verify-login|revoke|revoke-all|list> [options]',
        );
        process.exitCode = 2;
      }
    } finally {
      await client.end();
    }
  }
} catch (error) {
  const cleanupErrors =
    error && typeof error === 'object' && Array.isArray(/** @type {any} */ (error).cleanupErrors)
      ? /** @type {string[]} */ (/** @type {any} */ (error).cleanupErrors)
      : [];
  for (const cleanupError of cleanupErrors) {
    console.error(`CLEANUP FAILED: ${cleanupError}`);
  }
  console.error(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
