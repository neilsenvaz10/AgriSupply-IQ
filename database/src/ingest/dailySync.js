/**
 * Building blocks for the rolling OGD daily synchronisation (`ogd:sync --days N`).
 *
 * The daily job re-reads the most recent N calendar days (default 3) of the secondary OGD resource
 * for Potato, Onion and Wheat. The overlap is deliberate: the source publishes late and revises, and
 * ingestion is idempotent (exact duplicates are skipped, differing quotes are kept as conflicts), so
 * re-reading a day can only add what is new.
 *
 * Everything here is pure or touches only the lock and report files it is given. Nothing here talks
 * to the network or to PostgreSQL, so every rule is unit-tested without either.
 */

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { OgdConfigurationError, redactOgdSecrets } from './ogdClient.js';

/** Commodities the daily job covers. Tomato and Rice are not part of the approved daily scope. */
export const DAILY_SYNC_COMMODITIES = Object.freeze(['Potato', 'Onion', 'Wheat']);
export const DEFAULT_DAILY_SYNC_DAYS = 3;
export const MAX_DAILY_SYNC_DAYS = 7;
/** A lock older than this is treated as left behind by a crashed run. */
export const DEFAULT_LOCK_STALE_MS = 3 * 60 * 60 * 1000;
/** Default thresholds for stale-feed and missed-run detection. */
export const DEFAULT_MAX_RUN_AGE_HOURS = 36;
export const DEFAULT_MAX_SOURCE_LAG_DAYS = 2;

/** Process exit codes of a daily run. The scheduler alerts on anything but 0. */
export const DAILY_EXIT = Object.freeze({
  OK: 0,
  FAILED: 1,
  INCOMPLETE: 3,
  NO_DATA: 4,
  LOCKED: 5,
});

/**
 * The current calendar date in India (UTC+5:30, no daylight saving), as `YYYY-MM-DD`. The source
 * publishes by Indian date, so a machine set to another time zone still asks for the right days.
 *
 * @param {Date} [now]
 */
export function todayInIndia(now = new Date()) {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/**
 * The rolling window: `days` calendar days ending on `endDate` (inclusive).
 *
 * @param {{ days?: number, endDate?: string | null, now?: Date }} [options]
 * @returns {{ fromDate: string, toDate: string, days: number }}
 */
export function computeRollingWindow({ days = DEFAULT_DAILY_SYNC_DAYS, endDate = null, now } = {}) {
  if (!Number.isInteger(days) || days < 1 || days > MAX_DAILY_SYNC_DAYS) {
    throw new OgdConfigurationError(
      `--days must be a whole number from 1 to ${MAX_DAILY_SYNC_DAYS} (the daily job is a short rolling window, not a backfill).`,
    );
  }
  const toDate = endDate ?? todayInIndia(now);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(toDate) || Number.isNaN(Date.parse(`${toDate}T00:00:00Z`))) {
    throw new OgdConfigurationError('--end-date must be a valid date written YYYY-MM-DD.');
  }
  if (new Date(`${toDate}T00:00:00Z`).toISOString().slice(0, 10) !== toDate) {
    throw new OgdConfigurationError('--end-date is not a real calendar date.');
  }
  const fromDate = new Date(Date.parse(`${toDate}T00:00:00Z`) - (days - 1) * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return { fromDate, toDate, days };
}

/**
 * Takes the lock that keeps two daily runs from overlapping (the file is created exclusively, so
 * only one process can win). A lock older than `staleMs` is replaced: it was left by a crash.
 *
 * @param {string} lockPath
 * @param {{ staleMs?: number, now?: Date, pid?: number }} [options]
 * @returns {{ acquired: true, release: () => void } | { acquired: false, heldSince: string | null }}
 */
export function acquireLock(
  lockPath,
  { staleMs = DEFAULT_LOCK_STALE_MS, now = new Date(), pid } = {},
) {
  mkdirSync(dirname(lockPath), { recursive: true });
  const body = JSON.stringify({ pid: pid ?? process.pid, acquiredAt: now.toISOString() });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = openSync(lockPath, 'wx');
      writeFileSync(fd, body);
      closeSync(fd);
      return {
        acquired: true,
        release: () => {
          try {
            unlinkSync(lockPath);
          } catch {
            // already gone: nothing to release
          }
        },
      };
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error;
      let heldSince = null;
      try {
        heldSince = JSON.parse(readFileSync(lockPath, 'utf8')).acquiredAt ?? null;
      } catch {
        // unreadable lock: judged by its age below
      }
      const ageMs =
        now.getTime() - (heldSince ? Date.parse(heldSince) : statSync(lockPath).mtimeMs);
      if (ageMs < staleMs) return { acquired: false, heldSince };
      unlinkSync(lockPath); // stale: remove and try once more
    }
  }
  return { acquired: false, heldSince: null };
}

/**
 * Collects what each (date, commodity) task did, from the sync's own progress callbacks.
 *
 * @returns {{
 *   onStep: (step: Record<string, any>) => void,
 *   tasks: () => Array<Record<string, any>>,
 * }}
 */
export function createTaskRecorder() {
  /** @type {Map<string, Record<string, any>>} */
  const byKey = new Map();
  return {
    onStep(step) {
      const key = `${step.isoDate}|${step.commodity}`;
      const task = byKey.get(key) ?? { date: step.isoDate, commodity: step.commodity };
      if (step.phase === 'fetch' || step.phase === 'reuse') {
        task.source = step.phase === 'fetch' ? 'api' : 'snapshot';
        task.apiRows = step.rows;
      } else if (step.phase === 'ingest') {
        task.loaded = step.loaded;
        task.duplicate = step.duplicate;
        task.conflicting = step.conflicting ?? 0;
        task.rejected = step.rejected;
        task.ingested = true;
      }
      byKey.set(key, task);
    },
    tasks: () =>
      [...byKey.values()].sort((a, b) =>
        `${a.date}${a.commodity}`.localeCompare(`${b.date}${b.commodity}`),
      ),
  };
}

/**
 * Judges a finished run. A run is only "ok" when every task completed AND the source returned data;
 * an empty answer for the whole window is never reported as success (it usually means an outage or
 * an unpublished day, and a silent zero would hide it).
 *
 * @param {{ totalTasks: number, completedTasks: number, totalApiRecords: number, truncatedCount?: number }} totals
 * @param {{ fetchOnly?: boolean }} [options]
 * @returns {{ status: 'ok' | 'incomplete' | 'no_data', exitCode: number, reason: string | null }}
 */
export function classifyRun(totals, { fetchOnly = false } = {}) {
  if ((totals.truncatedCount ?? 0) > 0 || totals.completedTasks < totals.totalTasks) {
    return {
      status: 'incomplete',
      exitCode: DAILY_EXIT.INCOMPLETE,
      reason: `${totals.completedTasks} of ${totals.totalTasks} tasks completed${(totals.truncatedCount ?? 0) > 0 ? '; the source answer was truncated' : ''}`,
    };
  }
  if (totals.totalApiRecords === 0) {
    return {
      status: 'no_data',
      exitCode: DAILY_EXIT.NO_DATA,
      reason: fetchOnly
        ? 'the source returned no rows for any day or commodity in the window'
        : 'the source returned no rows for any day or commodity in the window; nothing was loaded',
    };
  }
  return { status: 'ok', exitCode: DAILY_EXIT.OK, reason: null };
}

/**
 * The run record written for every attempt (success or failure). It holds counts and dates only:
 * no credentials, no connection strings, no request URLs.
 *
 * @param {{
 *   startedAt: Date,
 *   finishedAt: Date,
 *   mode: 'dry-run' | 'write' | 'fetch-only',
 *   resourceId: string,
 *   window: { fromDate: string, toDate: string, days: number },
 *   commodities: readonly string[],
 *   allowNewMarkets: boolean,
 *   concurrency: number,
 *   tasks: Array<Record<string, any>>,
 *   totals: Record<string, any> | null,
 *   outcome: { status: string, exitCode: number, reason: string | null },
 *   error?: unknown,
 *   apiKey?: string | null,
 * }} input
 */
export function buildRunReport(input) {
  const t = input.totals;
  return {
    kind: 'ogd-daily-sync-run',
    startedAt: input.startedAt.toISOString(),
    finishedAt: input.finishedAt.toISOString(),
    durationSeconds: Math.round((input.finishedAt.getTime() - input.startedAt.getTime()) / 1000),
    mode: input.mode,
    resourceId: input.resourceId,
    window: input.window,
    commodities: [...input.commodities],
    allowNewMarkets: input.allowNewMarkets,
    concurrency: input.concurrency,
    status: input.outcome.status,
    exitCode: input.outcome.exitCode,
    reason: input.outcome.reason,
    error:
      input.error === undefined
        ? null
        : redactOgdSecrets(
            input.error instanceof Error ? input.error.message : String(input.error),
            input.apiKey ?? null,
          ),
    totals: t
      ? {
          totalTasks: t.totalTasks,
          completedTasks: t.completedTasks,
          fetchedFromApi: t.fetchedFromApi,
          reusedFromSnapshot: t.reusedFromSnapshot,
          apiRows: t.totalApiRecords,
          read: t.read,
          loaded: t.loaded,
          wouldLoad: t.wouldLoad,
          duplicate: t.duplicate,
          conflicting: t.conflicting,
          rejected: t.rejected,
        }
      : null,
    tasks: input.tasks,
  };
}

/**
 * Writes the report atomically (temporary file, then rename) and returns its path.
 *
 * @param {string} dir
 * @param {ReturnType<typeof buildRunReport>} report
 */
export function writeRunReport(dir, report) {
  mkdirSync(dir, { recursive: true });
  const stamp = report.startedAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const path = join(dir, `ogd-daily-sync_${stamp}_${report.status}.json`);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(report, null, 2)}\n`);
  renameSync(tmp, path);
  return path;
}

/** @param {string} path */
export const lockExists = (path) => existsSync(path);

/**
 * Reads the current lock file state without modifying it.
 *
 * @param {string} lockPath
 * @param {{ now?: Date, staleMs?: number }} [options]
 */
export function inspectLockStatus(
  lockPath,
  { now = new Date(), staleMs = DEFAULT_LOCK_STALE_MS } = {},
) {
  if (!existsSync(lockPath)) {
    return { held: false, stale: false, heldSince: null, ageMs: null };
  }
  /** @type {string | null} */
  let heldSince = null;
  try {
    heldSince = JSON.parse(readFileSync(lockPath, 'utf8')).acquiredAt ?? null;
  } catch {
    // unreadable lock: judge by file modification time
  }
  const refMs = heldSince ? Date.parse(heldSince) : statSync(lockPath).mtimeMs;
  const ageMs = Number.isFinite(refMs) ? Math.max(0, now.getTime() - refMs) : null;
  return {
    held: true,
    stale: ageMs !== null ? ageMs >= staleMs : false,
    heldSince,
    ageMs,
  };
}

/**
 * Reads all JSON run reports from `dir`, sorted newest-first by `startedAt`. Corrupt or unreadable
 * files are counted rather than silently dropped.
 *
 * @param {string} dir
 * @returns {{ reports: Array<Record<string, any>>, corruptReportCount: number }}
 */
export function loadRunReports(dir) {
  if (!existsSync(dir)) return { reports: [], corruptReportCount: 0 };
  const files = readdirSync(dir).filter(
    (f) => f.startsWith('ogd-daily-sync_') && f.endsWith('.json'),
  );
  /** @type {Array<Record<string, any>>} */
  const reports = [];
  let corruptReportCount = 0;
  for (const file of files) {
    try {
      const parsed = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      if (
        parsed &&
        typeof parsed === 'object' &&
        parsed.kind === 'ogd-daily-sync-run' &&
        typeof parsed.startedAt === 'string' &&
        Number.isFinite(Date.parse(parsed.startedAt))
      ) {
        reports.push(parsed);
      } else {
        corruptReportCount += 1;
      }
    } catch {
      corruptReportCount += 1;
    }
  }
  reports.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  return { reports, corruptReportCount };
}

/**
 * Evaluates daily sync health for stale-feed and failed-run monitoring.
 *
 * @param {Array<Record<string, any>>} reports
 * @param {{
 *   now?: Date,
 *   maxRunAgeHours?: number,
 *   maxSourceLagDays?: number,
 *   corruptReportCount?: number,
 *   lock?: { held: boolean, stale: boolean, heldSince: string | null, ageMs: number | null } | null,
 * }} [options]
 */
export function evaluateSyncHealth(
  reports,
  {
    now = new Date(),
    maxRunAgeHours = DEFAULT_MAX_RUN_AGE_HOURS,
    maxSourceLagDays = DEFAULT_MAX_SOURCE_LAG_DAYS,
    corruptReportCount = 0,
    lock = null,
  } = {},
) {
  /** @type {string[]} */
  const issues = [];
  let severity = 0; // 0 = healthy, 1 = warning, 2 = unhealthy
  const flag = (level, msg) => {
    severity = Math.max(severity, level);
    issues.push(msg);
  };

  if (corruptReportCount > 0) {
    flag(1, `${corruptReportCount} unreadable or malformed sync report file(s) found.`);
  }
  if (lock?.held && lock.stale) {
    flag(1, `Stale sync lock present (held since ${lock.heldSince ?? 'unknown'}).`);
  }

  const ordered = [...reports].sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
  const latestRun = ordered[0] ?? null;
  if (!latestRun) {
    flag(2, 'No daily sync run reports found.');
    return {
      status: /** @type {const} */ ('unhealthy'),
      exitCode: 1,
      issues,
      latestRun: null,
      latestOkRun: null,
      latestDataDate: null,
      sourceLagDays: null,
      runAgeHours: null,
      lock,
    };
  }

  if (latestRun.status !== 'ok') {
    flag(
      2,
      `Latest run (${latestRun.startedAt}) ended with status "${latestRun.status}"${latestRun.reason ? `: ${latestRun.reason}` : ''}.`,
    );
  }

  const latestOkRun = ordered.find((r) => r.status === 'ok') ?? null;
  /** @type {number | null} */
  let runAgeHours = null;
  if (!latestOkRun) {
    flag(2, 'No successful ("ok") daily sync run has been recorded.');
  } else {
    const finishedMs = Date.parse(latestOkRun.finishedAt ?? latestOkRun.startedAt);
    runAgeHours = Math.round(((now.getTime() - finishedMs) / 3_600_000) * 10) / 10;
    if (runAgeHours > maxRunAgeHours) {
      flag(
        2,
        `Last successful run is ${runAgeHours}h old (threshold: ${maxRunAgeHours}h) — missed or failing schedule.`,
      );
    }
  }

  /** @type {string | null} */
  let latestDataDate = null;
  for (const r of ordered) {
    for (const task of Array.isArray(r.tasks) ? r.tasks : []) {
      if (Number(task?.apiRows ?? 0) > 0 && typeof task?.date === 'string') {
        if (!latestDataDate || task.date > latestDataDate) {
          latestDataDate = task.date;
        }
      }
    }
  }
  const today = todayInIndia(now);
  /** @type {number | null} */
  let sourceLagDays = null;
  if (!latestDataDate) {
    flag(2, 'No non-empty source arrival date found in sync reports.');
  } else {
    sourceLagDays = Math.round(
      (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${latestDataDate}T00:00:00Z`)) / 86_400_000,
    );
    if (sourceLagDays > maxSourceLagDays) {
      flag(
        1,
        `Source feed is stale: latest non-empty date is ${latestDataDate} (${sourceLagDays} day(s) behind ${today}; threshold: ${maxSourceLagDays} day(s)).`,
      );
    }
  }

  const status = severity >= 2 ? 'unhealthy' : severity === 1 ? 'warning' : 'healthy';
  const exitCode = severity >= 2 ? 1 : severity === 1 ? 2 : 0;
  return {
    status: /** @type {'healthy' | 'warning' | 'unhealthy'} */ (status),
    exitCode,
    issues,
    latestRun: {
      startedAt: latestRun.startedAt,
      finishedAt: latestRun.finishedAt ?? null,
      mode: latestRun.mode ?? null,
      status: latestRun.status,
      exitCode: latestRun.exitCode ?? null,
      totals: latestRun.totals ?? null,
    },
    latestOkRun: latestOkRun
      ? {
          startedAt: latestOkRun.startedAt,
          finishedAt: latestOkRun.finishedAt ?? null,
          mode: latestOkRun.mode ?? null,
          totals: latestOkRun.totals ?? null,
        }
      : null,
    latestDataDate,
    sourceLagDays,
    runAgeHours,
    lock,
  };
}
