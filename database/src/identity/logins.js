import { randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, rmSync, statSync, writeSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { APPROVER_FUNCTIONS, REVIEWER_FUNCTIONS } from './privileges.js';

/**
 * Provisioning and revocation of the personal logins of human reviewers and approvers (Milestone 2.4, Stage 3c).
 *
 * One person, one login, one group. The login name is built from a fixed prefix and the person's identifier, so
 * the audit log (which records `session_user`) names the person. Nothing here is run by the product: an
 * administrator runs it with an explicit administrator connection after the authorization gate for real logins.
 * It creates no password policy beyond a random 192-bit password written to an owner-only file by the command line.
 *
 * Each login:
 *   - can log in, with CONNECTION LIMIT 2 and a VALID UNTIL (the credential expires by itself);
 *   - has no superuser, create-role, create-database, replication or bypass-RLS attribute;
 *   - is a member of exactly ONE of fasalytics_reviewer / fasalytics_approver, granted WITH INHERIT TRUE and
 *     SET FALSE (it uses the group's EXECUTE and SELECT, but cannot SET ROLE into the group or any other role);
 *   - holds nothing else: no write privilege on any table, no function outside its group.
 */

export const GROUPS = Object.freeze({
  reviewer: { group: 'fasalytics_reviewer', prefix: 'fasalytics_rv_' },
  approver: { group: 'fasalytics_approver', prefix: 'fasalytics_ap_' },
});
export const CREDENTIAL_ENV_VARS = Object.freeze({
  reviewer: 'DATABASE_REVIEW_URL',
  approver: 'DATABASE_APPROVER_URL',
});
export const MAX_VALID_DAYS = 90;
export const DEFAULT_STATEMENT_TIMEOUT = '30s';
export const EXPECTED_DEV_DATABASE = 'fasalytics';
export const EXPECTED_DEV_SYSTEM_IDENTIFIER = '7697971194938445858';
export const MIGRATION_0008_HASH =
  '8acf91bbf64c03f038b16c0225838ebffc0d94626ad00307c2291389583c8937';
export const REQUIRED_MIN_MIGRATIONS = 9;
const PERSON = /^[a-z][a-z0-9]{1,24}$/;
const INTEGER_DAYS = /^[0-9]+$/;
const STATEMENT_TIMEOUT_VALUE = /^([1-9]\d{0,5})(ms|s|min|h|d)$/;
const STATEMENT_TIMEOUT_MS = Object.freeze({
  ms: 1,
  s: 1_000,
  min: 60_000,
  h: 3_600_000,
  d: 86_400_000,
});
const MAX_STATEMENT_TIMEOUT_MS = 2_147_483_647;
const MIN_DISPOSABLE_TOKEN_LENGTH = 24;
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

/**
 * @param {string} kind
 * @returns {'DATABASE_REVIEW_URL' | 'DATABASE_APPROVER_URL'}
 */
export function credentialEnvVar(kind) {
  if (kind !== 'reviewer' && kind !== 'approver') {
    throw new Error('the group is reviewer or approver');
  }
  return CREDENTIAL_ENV_VARS[kind];
}

/**
 * Strictly parses an integer validity window in days (1..90).
 * @param {string | number} raw
 * @returns {number}
 */
export function parseValidDays(raw) {
  let days;
  if (typeof raw === 'number') {
    days = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!INTEGER_DAYS.test(trimmed)) {
      throw new Error(
        `--valid-days must be an integer between 1 and ${MAX_VALID_DAYS} (got "${raw}")`,
      );
    }
    days = Number(trimmed);
  } else {
    throw new Error(`--valid-days must be an integer between 1 and ${MAX_VALID_DAYS}`);
  }
  if (!Number.isInteger(days) || days < 1 || days > MAX_VALID_DAYS) {
    throw new Error(
      `--valid-days must be an integer between 1 and ${MAX_VALID_DAYS} (got ${String(raw)})`,
    );
  }
  return days;
}

/**
 * Normalizes an optional per-login PostgreSQL statement_timeout setting.
 * @param {string | boolean | null | undefined} value
 * @returns {string | null}
 */
export function normalizeStatementTimeout(value) {
  if (value === undefined || value === null || value === false || value === '') return null;
  if (value === true) return DEFAULT_STATEMENT_TIMEOUT;
  if (typeof value !== 'string') {
    throw new Error('statementTimeout must be a duration string such as "30s"');
  }
  const trimmed = value.trim();
  const match = STATEMENT_TIMEOUT_VALUE.exec(trimmed);
  if (!match) {
    throw new Error(
      `invalid statementTimeout "${value}": expected a positive PostgreSQL duration such as "30s"`,
    );
  }
  const amount = Number(match[1]);
  const unit = /** @type {'ms' | 's' | 'min' | 'h' | 'd'} */ (match[2]);
  const durationMs = amount * STATEMENT_TIMEOUT_MS[unit];
  if (
    !Number.isSafeInteger(durationMs) ||
    durationMs < 1 ||
    durationMs > MAX_STATEMENT_TIMEOUT_MS
  ) {
    throw new Error(`statementTimeout "${value}" exceeds PostgreSQL maximum (2147483647ms)`);
  }
  return trimmed;
}

/**
 * Verifies that the actual live `client` connection carries the active disposable database token.
 * Prevents libpq keyword DSNs or mismatched admin URLs from using disposable identity overrides.
 *
 * @param {{ query: Function }} client
 * @param {Record<string, string | undefined>} [env]
 */
export async function assertDisposableClient(client, env = process.env) {
  if (env.FASALYTICS_DISPOSABLE_DB !== '1') {
    throw new Error('FASALYTICS_DISPOSABLE_DB=1 is required on the target client');
  }
  const expectedToken = env.FASALYTICS_DISPOSABLE_TOKEN ?? '';
  if (expectedToken.length < MIN_DISPOSABLE_TOKEN_LENGTH) {
    throw new Error('FASALYTICS_DISPOSABLE_TOKEN is missing or too short');
  }
  const row = (
    await client.query("SELECT current_setting('fasalytics.disposable_token', true) AS token")
  ).rows[0];
  const actualToken = typeof row?.token === 'string' && row.token !== '' ? row.token : null;
  if (actualToken === null) {
    throw new Error('target database connection does not carry fasalytics.disposable_token');
  }
  const expectedBuf = Buffer.from(expectedToken);
  const actualBuf = Buffer.from(actualToken);
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    throw new Error('target database disposable token does not match FASALYTICS_DISPOSABLE_TOKEN');
  }
}

/**
 * Fail-closed database identity guard for administrative login provisioning and revocation.
 *
 * @param {{ query: Function }} admin
 * @param {{ database?: string, systemIdentifier?: string, minMigrations?: number, migrationHash?: string }} [expected]
 */
export async function assertTargetDatabaseIdentity(admin, expected = {}) {
  const database = expected.database ?? EXPECTED_DEV_DATABASE;
  const systemIdentifier = expected.systemIdentifier ?? EXPECTED_DEV_SYSTEM_IDENTIFIER;
  const minMigrations = expected.minMigrations ?? REQUIRED_MIN_MIGRATIONS;
  const migrationHash = expected.migrationHash ?? MIGRATION_0008_HASH;

  const infoRow = (
    await admin.query(
      'SELECT current_database() AS db, pg_is_in_recovery() AS in_recovery, (SELECT system_identifier::text FROM pg_control_system()) AS sysid',
    )
  ).rows[0];
  if (!infoRow) {
    throw new Error('refusing operation: could not read database identity');
  }
  if (infoRow.db !== database) {
    throw new Error(`refusing target database "${infoRow.db}": expected "${database}"`);
  }
  if (infoRow.in_recovery !== false) {
    throw new Error(`refusing operation: database "${infoRow.db}" is in recovery`);
  }
  if (String(infoRow.sysid) !== String(systemIdentifier)) {
    throw new Error(
      `refusing PostgreSQL system identifier "${infoRow.sysid}": expected "${systemIdentifier}"`,
    );
  }

  const objRow = (
    await admin.query(
      "SELECT to_regclass('drizzle.__drizzle_migrations') AS journal, to_regprocedure('public.mapping_set_snapshot_hash(uuid)') AS fn0008",
    )
  ).rows[0];
  if (!objRow?.journal) {
    throw new Error(
      'refusing operation: migration journal drizzle.__drizzle_migrations does not exist',
    );
  }
  if (!objRow.fn0008) {
    throw new Error(
      'refusing operation: migration 0008 object mapping_set_snapshot_hash(uuid) is missing',
    );
  }

  const migRow = (
    await admin.query(
      'SELECT count(*)::int AS total, COALESCE(bool_or(hash = $1), false) AS has_0008 FROM drizzle.__drizzle_migrations',
      [migrationHash],
    )
  ).rows[0];
  if (!migRow || migRow.total < minMigrations || !migRow.has_0008) {
    throw new Error(
      `refusing operation: migration level does not include 0008 (found ${migRow?.total ?? 0} migrations)`,
    );
  }
  return {
    database: infoRow.db,
    systemIdentifier: String(infoRow.sysid),
    inRecovery: false,
    migrations: migRow.total,
    has0008: true,
  };
}

/**
 * @param {string} person
 * @param {'reviewer' | 'approver'} kind
 */
export const loginName = (person, kind) => {
  if (!PERSON.test(person))
    throw new Error(
      'the person identifier is 2-25 lower-case letters and digits, starting with a letter',
    );
  if (!GROUPS[kind]) throw new Error('the group is reviewer or approver');
  return `${GROUPS[kind].prefix}${person}`;
};

/** @param {string} name */
const personOf = (name) => name.replace(/^fasalytics_(rv|ap)_/, '');

/**
 * @param {import('pg').Client} admin A superuser connection to the database the logins will use.
 * @param {{ person: string, kind: 'reviewer' | 'approver', validUntil: Date, statementTimeout?: string | boolean | null }} options
 * @returns {Promise<{ role: string, password: string, statementTimeout: string | null }>} The password is for the credential file, never for a log.
 */
export async function provisionReviewLogin(
  admin,
  { person, kind, validUntil, statementTimeout = null },
) {
  const role = loginName(person, kind);
  const timeout = normalizeStatementTimeout(statementTimeout);
  const days = (validUntil.getTime() - Date.now()) / 86_400_000;
  if (!(days > 0) || days > MAX_VALID_DAYS)
    throw new Error(`a login is valid for more than 0 and at most ${MAX_VALID_DAYS} days`);
  for (const k of /** @type {const} */ (['reviewer', 'approver'])) {
    const other = loginName(person, k);
    const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [other]);
    if ((exists.rowCount ?? 0) > 0)
      throw new Error(`${other} exists: one person has one login in one group`);
  }
  for (const g of Object.values(GROUPS)) {
    const found = await admin.query('SELECT rolcanlogin FROM pg_roles WHERE rolname = $1', [
      g.group,
    ]);
    if (found.rowCount === 0) throw new Error(`the group role ${g.group} does not exist`);
    if (found.rows[0].rolcanlogin)
      throw new Error(`the group role ${g.group} must not be able to log in`);
  }
  const database = (await admin.query('SELECT current_database() AS d')).rows[0].d;
  const password = randomBytes(24).toString('hex');
  const id = admin.escapeIdentifier(role);
  await admin.query('BEGIN');
  try {
    await admin.query(
      `CREATE ROLE ${id} LOGIN PASSWORD ${admin.escapeLiteral(password)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 2 VALID UNTIL ${admin.escapeLiteral(validUntil.toISOString())}`,
    );
    await admin.query(`GRANT CONNECT ON DATABASE ${admin.escapeIdentifier(database)} TO ${id}`);
    await admin.query(
      `GRANT ${admin.escapeIdentifier(GROUPS[kind].group)} TO ${id} WITH INHERIT TRUE, SET FALSE`,
    );
    if (timeout !== null) {
      await admin.query(`ALTER ROLE ${id} SET statement_timeout = ${admin.escapeLiteral(timeout)}`);
    }
    await admin.query('COMMIT');
  } catch (error) {
    await admin.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
  return { role, password, statementTimeout: timeout };
}

/**
 * Provisions a review/approver login and writes its owner-only credential file outside Git.
 * Pre-validates destination/ACL prerequisites before creating the role, exclusively opens the target,
 * applies owner-only ACLs to the empty file before writing credentials, handles partial writes safely,
 * closes descriptors on all paths, and revokes ONLY the newly created role if file operations fail.
 *
 * @param {import('pg').Client} admin
 * @param {{
 *   adminUrl: string,
 *   person: string,
 *   kind: 'reviewer' | 'approver',
 *   validDays: string | number,
 *   statementTimeout?: string | boolean | null,
 *   credentialFile: string,
 *   repoRoot: string,
 *   restrictToOwnerFn: (path: string) => void,
 *   env?: Record<string, string | undefined>,
 *   platform?: NodeJS.Platform,
 *   fsOps?: {
 *     existsSync?: typeof existsSync,
 *     mkdirSync?: typeof mkdirSync,
 *     rmSync?: typeof rmSync,
 *     statSync?: typeof statSync,
 *     openSync?: typeof openSync,
 *     writeSync?: (fd: number, buffer: Uint8Array, offset?: number, length?: number) => number,
 *     closeSync?: typeof closeSync,
 *   },
 * }} options
 */
export async function provisionReviewLoginWithCredentialFile(
  admin,
  {
    adminUrl,
    person,
    kind,
    validDays,
    statementTimeout = null,
    credentialFile,
    repoRoot,
    restrictToOwnerFn,
    env = process.env,
    platform = process.platform,
    fsOps = {},
  },
) {
  const envVar = credentialEnvVar(kind);
  const days = parseValidDays(validDays);
  const timeout = normalizeStatementTimeout(statementTimeout);
  const loginUrl = new URL(adminUrl);
  if (!credentialFile) throw new Error('--credential-file is required');

  const checkExists = fsOps.existsSync ?? existsSync;
  const makeDir = fsOps.mkdirSync ?? mkdirSync;
  const removeFile = fsOps.rmSync ?? rmSync;
  const statPath = fsOps.statSync ?? statSync;
  const openExclusive = fsOps.openSync ?? openSync;
  const writeFdSync =
    fsOps.writeSync ?? ((fd, buffer, offset, length) => writeSync(fd, buffer, offset, length));
  const closeFdSync = fsOps.closeSync ?? closeSync;

  const resolvedRoot = resolve(repoRoot);
  const targetPath = resolve(credentialFile);
  const rel = relative(resolvedRoot, targetPath);
  const isOutsideRepo = rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
  if (!isOutsideRepo) {
    throw new Error('the credential file must be outside the Git working tree');
  }
  if (checkExists(targetPath)) {
    throw new Error(`credential file already exists: ${targetPath} (EEXIST)`);
  }
  const parent = dirname(targetPath);
  if (checkExists(parent) && !statPath(parent).isDirectory()) {
    throw new Error(`credential parent path is not a directory: ${parent}`);
  }
  makeDir(parent, { recursive: true });
  if (platform === 'win32' && !env.USERNAME) {
    throw new Error('USERNAME is not set: cannot restrict the credential file to its owner');
  }

  const {
    role,
    password,
    statementTimeout: appliedTimeout,
  } = await provisionReviewLogin(admin, {
    person,
    kind,
    validUntil: new Date(Date.now() + days * 86_400_000),
    statementTimeout: timeout,
  });

  loginUrl.username = role;
  loginUrl.password = password;
  const payload = Buffer.from(`${envVar}=${loginUrl.toString()}\n`, 'utf8');

  /** @type {number | null} */
  let fd = null;
  let createdByUs = false;
  try {
    // 1. Exclusively create empty file first so createdByUs is true only when this call owns creation.
    fd = openExclusive(targetPath, 'wx', 0o600);
    createdByUs = true;

    // 2. Harden ACLs immediately on the empty file before writing credential bytes.
    restrictToOwnerFn(targetPath);

    // 3. Write every byte through the exclusively opened descriptor (handling short writes).
    let offset = 0;
    while (offset < payload.length) {
      const written = writeFdSync(fd, payload, offset, payload.length - offset);
      if (!Number.isInteger(written) || written <= 0) {
        throw new Error('short write while writing credential file');
      }
      offset += written;
    }

    // Mark closed only after closeSync succeeds so a failing close still enters catch-block cleanup.
    closeFdSync(fd);
    fd = null;
  } catch (error) {
    /** @type {string[]} */
    const cleanupErrors = [];
    if (fd !== null) {
      try {
        closeFdSync(fd);
      } catch (closeError) {
        cleanupErrors.push(
          `descriptor close failed: ${closeError instanceof Error ? closeError.message : String(closeError)}`,
        );
      }
    }
    if (createdByUs) {
      try {
        removeFile(targetPath, { force: true });
      } catch (rmError) {
        cleanupErrors.push(
          `file removal failed: ${rmError instanceof Error ? rmError.message : String(rmError)}`,
        );
      }
    }
    try {
      await revokeReviewLogin(admin, role);
    } catch (revokeError) {
      cleanupErrors.push(
        `role revocation failed (${role}): ${revokeError instanceof Error ? revokeError.message : String(revokeError)}`,
      );
    }
    if (cleanupErrors.length > 0 && error && typeof error === 'object') {
      /** @type {{ cleanupErrors?: string[] }} */ (error).cleanupErrors = cleanupErrors;
    }
    throw error;
  }

  return {
    role,
    kind,
    envVar,
    days,
    statementTimeout: appliedTimeout,
    credentialFile: targetPath,
  };
}

/**
 * Ends a person's access: terminates their sessions, drops their login. The audit log keeps their name as text.
 * @param {import('pg').Client} admin
 * @param {string} role
 */
export async function revokeReviewLogin(admin, role) {
  if (!/^fasalytics_(rv|ap)_[a-z][a-z0-9]{1,24}$/.test(role))
    throw new Error('not a review login name');
  const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [role]);
  if ((exists.rowCount ?? 0) === 0) return { dropped: false };
  const id = admin.escapeIdentifier(role);
  await admin.query(
    'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = $1 AND pid <> pg_backend_pid()',
    [role],
  );
  await admin.query(`DROP OWNED BY ${id}`);
  await admin.query(`DROP ROLE ${id}`);
  return { dropped: true };
}

/**
 * The review logins that exist, with their group and expiry.
 * @param {import('pg').Client} admin
 */
export async function listReviewLogins(admin) {
  const rows = (
    await admin.query(
      `SELECT r.rolname AS role, g.rolname AS "group", r.rolcanlogin AS can_login, r.rolvaliduntil::text AS valid_until,
              r.rolconnlimit AS connection_limit, r.rolconfig AS config, m.inherit_option, m.set_option
         FROM pg_roles r
         LEFT JOIN pg_auth_members m ON m.member = r.oid
         LEFT JOIN pg_roles g ON g.oid = m.roleid AND g.rolname IN ('fasalytics_reviewer', 'fasalytics_approver')
        WHERE r.rolname ~ '^fasalytics_(rv|ap)_' ORDER BY r.rolname`,
    )
  ).rows;
  return rows.map((r) => ({ ...r, person: personOf(r.role) }));
}

/**
 * Emergency revocation: every review login at once.
 * @param {import('pg').Client} admin
 */
export async function revokeAllReviewLogins(admin) {
  const done = [];
  for (const { role } of await listReviewLogins(admin))
    if ((await revokeReviewLogin(admin, role)).dropped) done.push(role);
  return done;
}

/**
 * Deviations of the connected login from the access design (an empty list means it conforms).
 * @param {import('pg').Client} client Connected as the review login.
 */
export async function reviewLoginProblems(client) {
  const problems = [];
  const me = (
    await client.query(
      `SELECT r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls, r.rolcanlogin,
              (r.rolvaliduntil IS NOT NULL AND r.rolvaliduntil > now()) AS valid,
              (SELECT count(*)::int FROM pg_auth_members m WHERE m.member = r.oid) AS memberships,
              (SELECT count(*)::int FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid
                WHERE m.member = r.oid AND g.rolname IN ('fasalytics_reviewer', 'fasalytics_approver') AND m.inherit_option AND NOT m.set_option) AS good_memberships,
              has_table_privilege(current_user, 'public.identity_decision', 'INSERT, UPDATE, DELETE, TRUNCATE') AS writes_decisions,
              has_table_privilege(current_user, 'public.identity_review_event', 'INSERT, UPDATE, DELETE, TRUNCATE') AS writes_audit,
              has_table_privilege(current_user, 'public.mapping_set', 'INSERT, UPDATE, DELETE, TRUNCATE') AS writes_mapping_sets,
              has_table_privilege(current_user, 'public.geo_reference_set', 'INSERT, UPDATE, DELETE, TRUNCATE') AS writes_reference_sets,
              has_table_privilege(current_user, 'public.admin_unit_version', 'INSERT, UPDATE, DELETE, TRUNCATE') AS writes_admin_units,
              has_table_privilege(current_user, 'public.markets', 'INSERT, UPDATE, DELETE, TRUNCATE') AS writes_markets,
              has_table_privilege(current_user, 'public.mandi_observations', 'INSERT, UPDATE, DELETE, TRUNCATE') AS writes_observations
         FROM pg_roles r WHERE r.rolname = current_user`,
    )
  ).rows[0];
  for (const k of [
    'rolsuper',
    'rolcreaterole',
    'rolcreatedb',
    'rolreplication',
    'rolbypassrls',
    'writes_decisions',
    'writes_audit',
    'writes_mapping_sets',
    'writes_reference_sets',
    'writes_admin_units',
    'writes_markets',
    'writes_observations',
  ])
    if (me[k]) problems.push(k);
  if (!me.valid) problems.push('no future expiry');
  if (me.memberships !== 1 || me.good_memberships !== 1)
    problems.push('not a member of exactly one group with INHERIT and no SET');
  return problems;
}

/**
 * Verifies a connected reviewer or approver login: least-privilege conformance via
 * `reviewLoginProblems`, exact group attribution, and cross-role function denial (SQLSTATE 42501).
 *
 * @param {import('pg').Client} client
 * @param {'reviewer' | 'approver' | null} [expectedKind]
 */
export async function verifyLoginAccess(client, expectedKind = null) {
  const problems = await reviewLoginProblems(client);
  if (problems.length > 0) {
    throw new Error(`login deviates from the access design: ${problems.join(', ')}`);
  }

  const me = (
    await client.query(
      `SELECT current_user AS role,
              session_user AS session_role,
              pg_has_role(current_user, 'fasalytics_reviewer', 'MEMBER') AS is_reviewer,
              pg_has_role(current_user, 'fasalytics_approver', 'MEMBER') AS is_approver,
              r.rolvaliduntil::text AS valid_until,
              r.rolconnlimit AS connection_limit,
              current_setting('statement_timeout', true) AS statement_timeout
         FROM pg_roles r WHERE r.rolname = current_user`,
    )
  ).rows[0];
  if (!me || me.role !== me.session_role) {
    throw new Error(
      `session identity mismatch: current_user (${me?.role ?? 'unknown'}) != session_user (${me?.session_role ?? 'unknown'})`,
    );
  }
  if (!/^fasalytics_(rv|ap)_[a-z][a-z0-9]{1,24}$/.test(me.role)) {
    throw new Error(`not a personal reviewer or approver login: ${me.role}`);
  }
  if (me.is_reviewer && me.is_approver) {
    throw new Error(`login ${me.role} holds both reviewer and approver roles`);
  }
  if (!me.is_reviewer && !me.is_approver) {
    throw new Error(`login ${me.role} holds neither reviewer nor approver role`);
  }
  /** @type {'reviewer' | 'approver'} */
  const detectedKind = me.is_reviewer ? 'reviewer' : 'approver';
  const expectedPrefix = GROUPS[detectedKind].prefix;
  if (!me.role.startsWith(expectedPrefix)) {
    throw new Error(`login ${me.role} name prefix disagrees with its ${detectedKind} group`);
  }
  if (expectedKind && detectedKind !== expectedKind) {
    throw new Error(`expected a ${expectedKind} login, got ${detectedKind} (${me.role})`);
  }

  const allFunctions = [
    ...REVIEWER_FUNCTIONS.map((fn) => ({ fn, ownerKind: /** @type {const} */ ('reviewer') })),
    ...APPROVER_FUNCTIONS.map((fn) => ({ fn, ownerKind: /** @type {const} */ ('approver') })),
  ];
  const ownerByFn = new Map(allFunctions.map((entry) => [entry.fn, entry.ownerKind]));
  const privRows = (
    await client.query(
      `SELECT t.fn,
              has_function_privilege('public', 'public.' || t.fn, 'EXECUTE') AS public_exec,
              has_function_privilege(current_user, 'public.' || t.fn, 'EXECUTE') AS caller_exec
         FROM UNNEST($1::text[]) AS t(fn)`,
      [allFunctions.map((entry) => entry.fn)],
    )
  ).rows;
  for (const row of privRows) {
    if (row.public_exec) {
      throw new Error(`PUBLIC unexpectedly holds EXECUTE on public.${row.fn}`);
    }
    const ownerKind = ownerByFn.get(row.fn);
    if (ownerKind !== detectedKind && row.caller_exec) {
      throw new Error(
        `cross-role EXECUTE privilege granted on public.${row.fn} for ${detectedKind}`,
      );
    }
    if (ownerKind === detectedKind && !row.caller_exec) {
      throw new Error(`expected EXECUTE privilege missing on public.${row.fn} for ${detectedKind}`);
    }
  }

  const forbidden =
    detectedKind === 'reviewer'
      ? [
          ['identity_accept', 'SELECT public.identity_accept($1::uuid, $1::uuid)', [ZERO_UUID]],
          ['identity_reject', 'SELECT public.identity_reject($1::uuid, $2)', [ZERO_UUID, 'verify']],
          [
            'mapping_set_create',
            'SELECT public.mapping_set_create($1, $2)',
            ['verify_denied', 'verify'],
          ],
          [
            'mapping_set_snapshot_hash',
            'SELECT public.mapping_set_snapshot_hash($1::uuid)',
            [ZERO_UUID],
          ],
          [
            'mapping_set_request_activation',
            'SELECT public.mapping_set_request_activation($1::uuid, $2)',
            [ZERO_UUID, 'verify'],
          ],
          [
            'mapping_set_cancel_activation',
            'SELECT public.mapping_set_cancel_activation($1::uuid, $2)',
            [ZERO_UUID, 'verify'],
          ],
          ['mapping_set_activate', 'SELECT public.mapping_set_activate($1::uuid)', [ZERO_UUID]],
          ['mapping_set_deactivate', 'SELECT public.mapping_set_deactivate($1::uuid)', [ZERO_UUID]],
        ]
      : [
          [
            'identity_propose',
            "SELECT public.identity_propose($1::text, $2::text, $3::uuid, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::text, NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid, NULL::uuid, '{}'::jsonb, '{}'::text[], NULL::date, NULL::date, NULL::uuid)",
            ['map_label', 'verify_denied', ZERO_UUID],
          ],
          [
            'identity_review',
            "SELECT public.identity_review($1::uuid, 'recommend', NULL, '{}'::jsonb)",
            [ZERO_UUID],
          ],
          [
            'identity_withdraw',
            'SELECT public.identity_withdraw($1::uuid, $2)',
            [ZERO_UUID, 'verify'],
          ],
        ];

  for (const [fn, sql, params] of forbidden) {
    await client.query('BEGIN READ ONLY');
    try {
      await client.query(/** @type {string} */ (sql), /** @type {any[]} */ (params));
      throw new Error(`cross-role function ${fn} was unexpectedly allowed for ${detectedKind}`);
    } catch (error) {
      const code = /** @type {{ code?: string }} */ (error).code;
      if (code !== '42501') {
        throw new Error(
          `cross-role function ${fn} failed with ${code ?? 'unknown'} instead of 42501`,
          { cause: error },
        );
      }
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
    }
  }

  return {
    role: me.role,
    kind: detectedKind,
    person: personOf(me.role),
    validUntil: me.valid_until,
    connectionLimit: me.connection_limit,
    statementTimeout: me.statement_timeout ?? null,
    publicDenied: true,
    checkedPrivileges: allFunctions.length,
    crossRoleProbed: forbidden.length,
    crossRoleDenied: true,
  };
}
