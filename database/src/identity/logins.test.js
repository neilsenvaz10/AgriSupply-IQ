import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STATEMENT_TIMEOUT,
  EXPECTED_DEV_DATABASE,
  EXPECTED_DEV_SYSTEM_IDENTIFIER,
  MIGRATION_0008_HASH,
  assertDisposableClient,
  assertTargetDatabaseIdentity,
  credentialEnvVar,
  normalizeStatementTimeout,
  parseValidDays,
  provisionReviewLoginWithCredentialFile,
  verifyLoginAccess,
} from './logins.js';
import { APPROVER_FUNCTIONS, REVIEWER_FUNCTIONS } from './privileges.js';

/**
 * Creates a minimal fake pg client returning canned rows by SQL fragment.
 * @param {{
 *   db?: string,
 *   inRecovery?: boolean,
 *   sysid?: string,
 *   journal?: string | null,
 *   fn0008?: string | null,
 *   total?: number,
 *   has0008?: boolean,
 * }} [overrides]
 */
function fakeAdmin(overrides = {}) {
  const state = {
    db: EXPECTED_DEV_DATABASE,
    inRecovery: false,
    sysid: EXPECTED_DEV_SYSTEM_IDENTIFIER,
    journal: 'drizzle.__drizzle_migrations',
    fn0008: 'mapping_set_snapshot_hash',
    total: 9,
    has0008: true,
    ...overrides,
  };
  return {
    /** @param {string} sql @param {unknown[]} [params] */
    async query(sql, params) {
      if (sql.includes('pg_control_system')) {
        return { rows: [{ db: state.db, in_recovery: state.inRecovery, sysid: state.sysid }] };
      }
      if (sql.includes('to_regclass')) {
        return { rows: [{ journal: state.journal, fn0008: state.fn0008 }] };
      }
      if (sql.includes('FROM drizzle.__drizzle_migrations')) {
        const expectedHash = params?.[0];
        return {
          rows: [
            { total: state.total, has_0008: state.has0008 && expectedHash === MIGRATION_0008_HASH },
          ],
        };
      }
      throw new Error(`unexpected query in test: ${sql}`);
    },
  };
}

describe('parseValidDays', () => {
  it('accepts integers from 1 to 90 (number or trimmed base-10 integer string)', () => {
    expect(parseValidDays(1)).toBe(1);
    expect(parseValidDays('1')).toBe(1);
    expect(parseValidDays('30')).toBe(30);
    expect(parseValidDays(' 45 ')).toBe(45);
    expect(parseValidDays(90)).toBe(90);
    expect(parseValidDays('90')).toBe(90);
  });

  it.each([
    0,
    -1,
    91,
    30.5,
    NaN,
    Infinity,
    -Infinity,
    '0',
    '-5',
    '91',
    '30.5',
    '30.0',
    '1e1',
    '0x1e',
    'NaN',
    'Infinity',
    '',
    'abc',
    null,
    undefined,
  ])('rejects invalid day input %p', (bad) => {
    expect(() => parseValidDays(/** @type {any} */ (bad))).toThrow();
  });
});

describe('credentialEnvVar', () => {
  it('maps reviewer to DATABASE_REVIEW_URL and approver to DATABASE_APPROVER_URL', () => {
    expect(credentialEnvVar('reviewer')).toBe('DATABASE_REVIEW_URL');
    expect(credentialEnvVar('approver')).toBe('DATABASE_APPROVER_URL');
  });

  it('rejects unknown login kinds', () => {
    expect(() => credentialEnvVar(/** @type {any} */ ('admin'))).toThrow(/reviewer or approver/);
  });
});

describe('normalizeStatementTimeout', () => {
  it('keeps disabled values as null and enables default 30s only when explicitly requested', () => {
    expect(normalizeStatementTimeout(undefined)).toBeNull();
    expect(normalizeStatementTimeout(null)).toBeNull();
    expect(normalizeStatementTimeout(false)).toBeNull();
    expect(normalizeStatementTimeout('')).toBeNull();
    expect(normalizeStatementTimeout(true)).toBe(DEFAULT_STATEMENT_TIMEOUT);
    expect(normalizeStatementTimeout('30s')).toBe('30s');
    expect(normalizeStatementTimeout('5000ms')).toBe('5000ms');
    expect(normalizeStatementTimeout('2min')).toBe('2min');
    expect(normalizeStatementTimeout('24d')).toBe('24d');
  });

  it.each(['0s', '00s', '-30s', '30', '30s; DROP ROLE x', '25d', '999999d', 30])(
    'rejects invalid statementTimeout %p',
    (bad) => {
      expect(() => normalizeStatementTimeout(/** @type {any} */ (bad))).toThrow();
    },
  );
});

describe('assertTargetDatabaseIdentity', () => {
  it('passes when database name, system_identifier, recovery state, and migration 0008 all match', async () => {
    await expect(assertTargetDatabaseIdentity(fakeAdmin())).resolves.toEqual({
      database: EXPECTED_DEV_DATABASE,
      systemIdentifier: EXPECTED_DEV_SYSTEM_IDENTIFIER,
      inRecovery: false,
      migrations: 9,
      has0008: true,
    });
  });

  it('refuses an unexpected database name', async () => {
    await expect(assertTargetDatabaseIdentity(fakeAdmin({ db: 'other_db' }))).rejects.toThrow(
      /refusing target database "other_db"/,
    );
  });

  it('refuses a database in recovery', async () => {
    await expect(assertTargetDatabaseIdentity(fakeAdmin({ inRecovery: true }))).rejects.toThrow(
      /is in recovery/,
    );
  });

  it('refuses an unexpected PostgreSQL system identifier', async () => {
    await expect(
      assertTargetDatabaseIdentity(fakeAdmin({ sysid: '1111111111111111111' })),
    ).rejects.toThrow(/refusing PostgreSQL system identifier/);
  });

  it('refuses a database without migration journal or migration 0008', async () => {
    await expect(assertTargetDatabaseIdentity(fakeAdmin({ journal: null }))).rejects.toThrow(
      /migration journal/,
    );
    await expect(assertTargetDatabaseIdentity(fakeAdmin({ fn0008: null }))).rejects.toThrow(
      /migration 0008 object/,
    );
    await expect(
      assertTargetDatabaseIdentity(fakeAdmin({ total: 8, has0008: false })),
    ).rejects.toThrow(/does not include 0008/);
  });
});

describe('assertDisposableClient', () => {
  const VALID_TOKEN = '0123456789abcdef0123456789abcdef';
  const clientWithToken = (/** @type {string | null} */ token) => ({
    async query() {
      return { rows: [{ token }] };
    },
  });

  it('rejects missing flag, missing/short env token, null DB token, and mismatched DB token', async () => {
    await expect(
      assertDisposableClient(clientWithToken(VALID_TOKEN), {
        FASALYTICS_DISPOSABLE_DB: '0',
        FASALYTICS_DISPOSABLE_TOKEN: VALID_TOKEN,
      }),
    ).rejects.toThrow(/FASALYTICS_DISPOSABLE_DB=1/);
    await expect(
      assertDisposableClient(clientWithToken(VALID_TOKEN), {
        FASALYTICS_DISPOSABLE_DB: '1',
        FASALYTICS_DISPOSABLE_TOKEN: '',
      }),
    ).rejects.toThrow(/missing or too short/);
    await expect(
      assertDisposableClient(clientWithToken(null), {
        FASALYTICS_DISPOSABLE_DB: '1',
        FASALYTICS_DISPOSABLE_TOKEN: VALID_TOKEN,
      }),
    ).rejects.toThrow(/does not carry fasalytics.disposable_token/);
    await expect(
      assertDisposableClient(clientWithToken('fedcba9876543210fedcba9876543210'), {
        FASALYTICS_DISPOSABLE_DB: '1',
        FASALYTICS_DISPOSABLE_TOKEN: VALID_TOKEN,
      }),
    ).rejects.toThrow(/does not match/);
  });

  it('passes when FASALYTICS_DISPOSABLE_DB=1 and live client token matches', async () => {
    await expect(
      assertDisposableClient(clientWithToken(VALID_TOKEN), {
        FASALYTICS_DISPOSABLE_DB: '1',
        FASALYTICS_DISPOSABLE_TOKEN: VALID_TOKEN,
      }),
    ).resolves.toBeUndefined();
  });
});

describe('provisionReviewLoginWithCredentialFile', () => {
  const makeMockAdmin = ({ failRevoke = false } = {}) => {
    /** @type {string[]} */
    const sqlLog = [];
    return {
      sqlLog,
      escapeIdentifier: (/** @type {string} */ s) => `"${s}"`,
      escapeLiteral: (/** @type {string} */ s) => `'${s}'`,
      async query(/** @type {string} */ sql, /** @type {unknown[]} */ params = []) {
        sqlLog.push(sql);
        if (sql.includes('pg_roles WHERE rolname')) {
          if (sql.includes('rolcanlogin')) return { rowCount: 1, rows: [{ rolcanlogin: false }] };
          if (sql.includes('SELECT 1')) {
            const role = String(params[0] ?? '');
            const exists = sqlLog.some((q) => q.includes(`CREATE ROLE "${role}"`));
            return { rowCount: exists ? 1 : 0, rows: exists ? [{ '?column?': 1 }] : [] };
          }
        }
        if (sql.includes('SELECT current_database()')) return { rows: [{ d: 'fasalytics' }] };
        if (sql.startsWith('DROP ROLE') && failRevoke) {
          throw new Error('drop role failure');
        }
        return { rowCount: 0, rows: [] };
      },
    };
  };

  it('refuses existing credential file (EEXIST), repo root, inside-repo paths, and ..name paths before running any role SQL', async () => {
    const admin = makeMockAdmin();
    await expect(
      provisionReviewLoginWithCredentialFile(/** @type {any} */ (admin), {
        adminUrl: 'postgres://admin:pw@127.0.0.1:5433/fasalytics',
        person: 'alice',
        kind: 'reviewer',
        validDays: '30',
        credentialFile: '/outside/existing.env',
        repoRoot: '/repo',
        restrictToOwnerFn: () => undefined,
        platform: 'linux',
        fsOps: { existsSync: () => true },
      }),
    ).rejects.toThrow(/already exists/);
    expect(admin.sqlLog).toEqual([]);

    for (const badPath of [
      '/repo',
      '/repo/creds.env',
      '/repo/..creds.env',
      '/repo/..dir/creds.env',
    ]) {
      await expect(
        provisionReviewLoginWithCredentialFile(/** @type {any} */ (admin), {
          adminUrl: 'postgres://admin:pw@127.0.0.1:5433/fasalytics',
          person: 'alice',
          kind: 'reviewer',
          validDays: '30',
          credentialFile: badPath,
          repoRoot: '/repo',
          restrictToOwnerFn: () => undefined,
          platform: 'linux',
          fsOps: { existsSync: () => false },
        }),
        badPath,
      ).rejects.toThrow(/outside the Git working tree/);
      expect(admin.sqlLog).toEqual([]);
    }
  });

  it('exclusively opens, hardens ACLs on empty file before writing bytes, handles chunked short writes, and closes descriptor', async () => {
    const admin = makeMockAdmin();
    /** @type {string[]} */
    const events = [];
    const chunks = [];
    const result = await provisionReviewLoginWithCredentialFile(/** @type {any} */ (admin), {
      adminUrl: 'postgres://admin:pw@127.0.0.1:5433/fasalytics',
      person: 'alice',
      kind: 'reviewer',
      validDays: '30',
      credentialFile: '/outside/alice.env',
      repoRoot: '/repo',
      restrictToOwnerFn: () => {
        events.push('restrict');
      },
      platform: 'linux',
      fsOps: {
        existsSync: (p) => String(p).endsWith('outside'),
        statSync: () => /** @type {any} */ ({ isDirectory: () => true }),
        mkdirSync: () => undefined,
        openSync: () => {
          events.push('open');
          return 77;
        },
        writeSync: (fd, buf, off = 0, len = buf.length) => {
          expect(fd).toBe(77);
          events.push('write');
          const step = Math.min(len, 11);
          chunks.push(Buffer.from(buf.subarray(off, off + step)).toString('utf8'));
          return step;
        },
        closeSync: (fd) => {
          events.push(`close:${fd}`);
        },
      },
    });
    expect(result.role).toBe('fasalytics_rv_alice');
    expect(events[0]).toBe('open');
    expect(events[1]).toBe('restrict');
    expect(events[2]).toBe('write');
    expect(events.at(-1)).toBe('close:77');
    expect(chunks.join('')).toMatch(/^DATABASE_REVIEW_URL=postgres:\/\/fasalytics_rv_alice:/);
  });

  it('closes descriptor, removes empty file, and revokes ONLY newly created role on ACL failure', async () => {
    const admin = makeMockAdmin();
    /** @type {string[]} */
    const removed = [];
    /** @type {number[]} */
    const closed = [];
    let writeCalled = false;
    await expect(
      provisionReviewLoginWithCredentialFile(/** @type {any} */ (admin), {
        adminUrl: 'postgres://admin:pw@127.0.0.1:5433/fasalytics',
        person: 'alice',
        kind: 'reviewer',
        validDays: '30',
        credentialFile: '/outside/alice.env',
        repoRoot: '/repo',
        restrictToOwnerFn: () => {
          throw new Error('acl failure');
        },
        platform: 'linux',
        fsOps: {
          existsSync: (p) => String(p).endsWith('outside'),
          statSync: () => /** @type {any} */ ({ isDirectory: () => true }),
          mkdirSync: () => undefined,
          openSync: () => 88,
          writeSync: () => {
            writeCalled = true;
            return 1;
          },
          closeSync: (fd) => closed.push(fd),
          rmSync: (p) => removed.push(String(p)),
        },
      }),
    ).rejects.toThrow('acl failure');
    expect(writeCalled).toBe(false);
    expect(closed).toEqual([88]);
    expect(removed).toHaveLength(1);
    expect(admin.sqlLog.filter((q) => q.startsWith('DROP ROLE'))).toEqual([
      'DROP ROLE "fasalytics_rv_alice"',
    ]);
  });

  it('closes descriptor, deletes partial file, and revokes ONLY new role when write throws after partial write', async () => {
    const admin = makeMockAdmin();
    /** @type {string[]} */
    const removed = [];
    /** @type {number[]} */
    const closed = [];
    let calls = 0;
    await expect(
      provisionReviewLoginWithCredentialFile(/** @type {any} */ (admin), {
        adminUrl: 'postgres://admin:pw@127.0.0.1:5433/fasalytics',
        person: 'carol',
        kind: 'reviewer',
        validDays: '30',
        credentialFile: '/outside/carol.env',
        repoRoot: '/repo',
        restrictToOwnerFn: () => undefined,
        platform: 'linux',
        fsOps: {
          existsSync: (p) => String(p).endsWith('outside'),
          statSync: () => /** @type {any} */ ({ isDirectory: () => true }),
          mkdirSync: () => undefined,
          openSync: () => 99,
          writeSync: () => {
            calls += 1;
            if (calls === 1) return 12;
            const err = new Error('ENOSPC: no space left on device');
            /** @type {any} */ (err).code = 'ENOSPC';
            throw err;
          },
          closeSync: (fd) => closed.push(fd),
          rmSync: (p) => removed.push(String(p)),
        },
      }),
    ).rejects.toThrow(/ENOSPC/);
    expect(calls).toBe(2);
    expect(closed).toEqual([99]);
    expect(removed).toHaveLength(1);
    expect(admin.sqlLog.filter((q) => q.startsWith('DROP ROLE'))).toEqual([
      'DROP ROLE "fasalytics_rv_carol"',
    ]);
  });

  it('retains open fd state on closeSync error, attempts best-effort cleanup, removes file, revokes new role, and preserves original close error', async () => {
    const admin = makeMockAdmin();
    /** @type {string[]} */
    const removed = [];
    let closeCalls = 0;
    let caught = /** @type {any} */ (null);
    try {
      await provisionReviewLoginWithCredentialFile(/** @type {any} */ (admin), {
        adminUrl: 'postgres://admin:pw@127.0.0.1:5433/fasalytics',
        person: 'dana',
        kind: 'reviewer',
        validDays: '30',
        credentialFile: '/outside/dana.env',
        repoRoot: '/repo',
        restrictToOwnerFn: () => undefined,
        platform: 'linux',
        fsOps: {
          existsSync: (p) => String(p).endsWith('outside'),
          statSync: () => /** @type {any} */ ({ isDirectory: () => true }),
          mkdirSync: () => undefined,
          openSync: () => 55,
          writeSync: (_fd, buf, off = 0, len = buf.length) => len - off,
          closeSync: () => {
            closeCalls += 1;
            throw new Error(`EIO: close failed on attempt ${closeCalls}`);
          },
          rmSync: (p) => removed.push(String(p)),
        },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught?.message).toBe('EIO: close failed on attempt 1');
    expect(closeCalls).toBe(2);
    expect(caught?.cleanupErrors).toEqual([
      'descriptor close failed: EIO: close failed on attempt 2',
    ]);
    expect(removed).toHaveLength(1);
    expect(admin.sqlLog.filter((q) => q.startsWith('DROP ROLE'))).toEqual([
      'DROP ROLE "fasalytics_rv_dana"',
    ]);

    // If retry close succeeds in catch after initial transient failure, cleanupErrors stays empty and original error is preserved
    const adminRetry = makeMockAdmin();
    /** @type {string[]} */
    const removedRetry = [];
    let retryCloseCalls = 0;
    let caughtRetry = /** @type {any} */ (null);
    try {
      await provisionReviewLoginWithCredentialFile(/** @type {any} */ (adminRetry), {
        adminUrl: 'postgres://admin:pw@127.0.0.1:5433/fasalytics',
        person: 'erin',
        kind: 'approver',
        validDays: '30',
        credentialFile: '/outside/erin.env',
        repoRoot: '/repo',
        restrictToOwnerFn: () => undefined,
        platform: 'linux',
        fsOps: {
          existsSync: (p) => String(p).endsWith('outside'),
          statSync: () => /** @type {any} */ ({ isDirectory: () => true }),
          mkdirSync: () => undefined,
          openSync: () => 56,
          writeSync: (_fd, buf, off = 0, len = buf.length) => len - off,
          closeSync: () => {
            retryCloseCalls += 1;
            if (retryCloseCalls === 1) throw new Error('EINTR: transient close failure');
          },
          rmSync: (p) => removedRetry.push(String(p)),
        },
      });
    } catch (error) {
      caughtRetry = error;
    }
    expect(caughtRetry?.message).toBe('EINTR: transient close failure');
    expect(retryCloseCalls).toBe(2);
    expect(caughtRetry?.cleanupErrors).toBeUndefined();
    expect(removedRetry).toHaveLength(1);
    expect(adminRetry.sqlLog.filter((q) => q.startsWith('DROP ROLE'))).toEqual([
      'DROP ROLE "fasalytics_ap_erin"',
    ]);
  });

  it('never deletes pre-existing file or closes unopened descriptor on EEXIST race in openSync, and attaches cleanupErrors separately', async () => {
    const admin = makeMockAdmin({ failRevoke: true });
    /** @type {string[]} */
    const removed = [];
    /** @type {number[]} */
    const closed = [];
    let caught = /** @type {any} */ (null);
    try {
      await provisionReviewLoginWithCredentialFile(/** @type {any} */ (admin), {
        adminUrl: 'postgres://admin:pw@127.0.0.1:5433/fasalytics',
        person: 'bob',
        kind: 'approver',
        validDays: '30',
        credentialFile: '/outside/bob.env',
        repoRoot: '/repo',
        restrictToOwnerFn: () => undefined,
        platform: 'linux',
        fsOps: {
          existsSync: (p) => String(p).endsWith('outside'),
          statSync: () => /** @type {any} */ ({ isDirectory: () => true }),
          mkdirSync: () => undefined,
          openSync: () => {
            const err = new Error('EEXIST: file exists');
            /** @type {any} */ (err).code = 'EEXIST';
            throw err;
          },
          closeSync: (fd) => closed.push(fd),
          rmSync: (p) => removed.push(String(p)),
        },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught?.message).toBe('EEXIST: file exists');
    expect(caught?.cleanupErrors).toHaveLength(1);
    expect(caught?.cleanupErrors[0]).toMatch(/role revocation failed \(fasalytics_ap_bob\)/);
    expect(closed).toEqual([]);
    expect(removed).toEqual([]);
  });
});

describe('verifyLoginAccess session and privilege checks', () => {
  const makeVerifyClient = ({
    sessionRole = 'fasalytics_rv_alice',
    publicFn = '',
    extraCallerFn = '',
  } = {}) => ({
    async query(/** @type {string} */ sql) {
      if (sql.includes('writes_decisions')) {
        return {
          rows: [
            {
              rolsuper: false,
              rolcreaterole: false,
              rolcreatedb: false,
              rolreplication: false,
              rolbypassrls: false,
              writes_decisions: false,
              writes_audit: false,
              writes_mapping_sets: false,
              writes_reference_sets: false,
              writes_admin_units: false,
              writes_markets: false,
              writes_observations: false,
              valid: true,
              memberships: 1,
              good_memberships: 1,
            },
          ],
        };
      }
      if (sql.includes('session_user AS session_role')) {
        return {
          rows: [
            {
              role: 'fasalytics_rv_alice',
              session_role: sessionRole,
              is_reviewer: true,
              is_approver: false,
              valid_until: '2030-01-01',
              connection_limit: 2,
              statement_timeout: '30s',
            },
          ],
        };
      }
      if (sql.includes('has_function_privilege')) {
        const all = [...REVIEWER_FUNCTIONS, ...APPROVER_FUNCTIONS];
        return {
          rows: all.map((fn) => ({
            fn,
            public_exec: fn === publicFn,
            caller_exec: REVIEWER_FUNCTIONS.includes(fn) || fn === extraCallerFn,
          })),
        };
      }
      return { rows: [] };
    },
  });

  it('rejects session mismatch, PUBLIC execute, and cross-role function privileges', async () => {
    await expect(
      verifyLoginAccess(/** @type {any} */ (makeVerifyClient({ sessionRole: 'postgres' }))),
    ).rejects.toThrow(/session identity mismatch/);
    await expect(
      verifyLoginAccess(/** @type {any} */ (makeVerifyClient({ publicFn: APPROVER_FUNCTIONS[6] }))),
    ).rejects.toThrow(/PUBLIC unexpectedly holds EXECUTE/);
    await expect(
      verifyLoginAccess(
        /** @type {any} */ (makeVerifyClient({ extraCallerFn: APPROVER_FUNCTIONS[6] })),
      ),
    ).rejects.toThrow(/cross-role EXECUTE privilege granted/);
  });
});
