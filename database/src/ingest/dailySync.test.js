import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from './cli.js';
import {
  DAILY_EXIT,
  DAILY_SYNC_COMMODITIES,
  acquireLock,
  buildRunReport,
  classifyRun,
  computeRollingWindow,
  createTaskRecorder,
  evaluateSyncHealth,
  inspectLockStatus,
  loadRunReports,
  todayInIndia,
  writeRunReport,
} from './dailySync.js';
import { OgdConfigurationError } from './ogdClient.js';

const TEST_KEY = 'unit-test-key-0123456789abcdef';

describe('rolling window', () => {
  it('is the last N calendar days ending on the end date, inclusive', () => {
    expect(computeRollingWindow({ days: 3, endDate: '2026-12-22' })).toEqual({
      fromDate: '2026-12-20',
      toDate: '2026-12-22',
      days: 3,
    });
    expect(computeRollingWindow({ days: 1, endDate: '2026-12-22' }).fromDate).toBe('2026-12-22');
  });

  it('crosses month, year and leap-day boundaries', () => {
    expect(computeRollingWindow({ days: 3, endDate: '2026-03-01' }).fromDate).toBe('2026-02-27');
    expect(computeRollingWindow({ days: 3, endDate: '2028-03-01' }).fromDate).toBe('2028-02-28');
    expect(computeRollingWindow({ days: 3, endDate: '2027-01-01' }).fromDate).toBe('2026-12-30');
  });

  it('uses the Indian calendar date, whatever the machine time zone', () => {
    expect(todayInIndia(new Date('2026-12-23T18:29:00Z'))).toBe('2026-12-23');
    expect(todayInIndia(new Date('2026-12-23T18:31:00Z'))).toBe('2026-12-24');
    expect(computeRollingWindow({ days: 3, now: new Date('2026-12-23T19:00:00Z') })).toMatchObject({
      fromDate: '2026-12-22',
      toDate: '2026-12-24',
    });
  });

  it.each([[0], [8], [2.5], [-1], [Number.NaN]])(
    'refuses %s days (a backfill is not a daily job)',
    (days) => {
      expect(() => computeRollingWindow({ days, endDate: '2026-12-22' })).toThrow(
        OgdConfigurationError,
      );
    },
  );

  it.each([['2026-13-01'], ['2026-02-30'], ['22/12/2026'], ['yesterday']])(
    'refuses end date %s',
    (endDate) => {
      expect(() => computeRollingWindow({ days: 3, endDate })).toThrow(OgdConfigurationError);
    },
  );

  it('covers only the approved crops', () => {
    expect([...DAILY_SYNC_COMMODITIES]).toEqual(['Potato', 'Onion', 'Wheat']);
  });
});

describe('lock', () => {
  /** @type {string} */
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fasalytics-lock-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('lets only one run hold it and frees it on release', () => {
    const path = join(dir, 'x', 'daily.lock');
    const first = acquireLock(path);
    expect(first.acquired).toBe(true);
    const second = acquireLock(path);
    expect(second.acquired).toBe(false);
    if (first.acquired) first.release();
    expect(existsSync(path)).toBe(false);
    expect(acquireLock(path).acquired).toBe(true);
  });

  it('replaces a lock left behind by a crashed run, but not a fresh one', () => {
    const path = join(dir, 'daily.lock');
    writeFileSync(path, JSON.stringify({ pid: 1, acquiredAt: '2026-12-20T00:00:00.000Z' }));
    expect(
      acquireLock(path, { now: new Date('2026-12-20T01:00:00Z'), staleMs: 3 * 3600_000 }).acquired,
    ).toBe(false);
    expect(
      acquireLock(path, { now: new Date('2026-12-20T04:00:00Z'), staleMs: 3 * 3600_000 }).acquired,
    ).toBe(true);
  });

  it('treats an unreadable lock by its file age instead of failing', () => {
    const path = join(dir, 'daily.lock');
    writeFileSync(path, 'not json');
    expect(
      acquireLock(path, { now: new Date(Date.now() + 10 * 3600_000), staleMs: 3600_000 }).acquired,
    ).toBe(true);
  });
});

describe('classifyRun', () => {
  const ok = { totalTasks: 9, completedTasks: 9, totalApiRecords: 1200 };
  it('is ok only when every task completed and data came back', () => {
    expect(classifyRun(ok)).toEqual({ status: 'ok', exitCode: DAILY_EXIT.OK, reason: null });
  });
  it('never reports success for an incomplete run', () => {
    expect(classifyRun({ ...ok, completedTasks: 7 })).toMatchObject({
      status: 'incomplete',
      exitCode: DAILY_EXIT.INCOMPLETE,
    });
    expect(classifyRun({ ...ok, truncatedCount: 1 })).toMatchObject({ status: 'incomplete' });
  });
  it('never reports success when the source returned nothing at all', () => {
    expect(classifyRun({ ...ok, totalApiRecords: 0 })).toMatchObject({
      status: 'no_data',
      exitCode: DAILY_EXIT.NO_DATA,
    });
  });
});

describe('task recorder and report', () => {
  it('records each task once, merging its fetch and ingest steps, in date order', () => {
    const r = createTaskRecorder();
    r.onStep({ phase: 'fetch', isoDate: '2026-12-21', commodity: 'Wheat', rows: 10 });
    r.onStep({ phase: 'fetch', isoDate: '2026-12-20', commodity: 'Potato', rows: 20 });
    r.onStep({
      phase: 'ingest',
      isoDate: '2026-12-20',
      commodity: 'Potato',
      loaded: 5,
      duplicate: 14,
      conflicting: 2,
      rejected: 1,
    });
    expect(r.tasks()).toEqual([
      {
        date: '2026-12-20',
        commodity: 'Potato',
        source: 'api',
        apiRows: 20,
        loaded: 5,
        duplicate: 14,
        conflicting: 2,
        rejected: 1,
        ingested: true,
      },
      { date: '2026-12-21', commodity: 'Wheat', source: 'api', apiRows: 10 },
    ]);
  });

  it('never carries a credential, even from an error message that contains one', () => {
    const report = buildRunReport({
      startedAt: new Date('2026-12-24T01:00:00Z'),
      finishedAt: new Date('2026-12-24T01:00:30Z'),
      mode: 'dry-run',
      resourceId: '35985678-0d79-46b4-9ed6-6f13308a1d24',
      window: { fromDate: '2026-12-22', toDate: '2026-12-24', days: 3 },
      commodities: ['Potato'],
      allowNewMarkets: false,
      concurrency: 1,
      tasks: [],
      totals: null,
      outcome: { status: 'failed', exitCode: 1, reason: 'the sync stopped with an error' },
      error: new Error(`request to https://api.data.gov.in/x?api-key=${TEST_KEY} failed`),
      apiKey: TEST_KEY,
    });
    expect(JSON.stringify(report)).not.toContain(TEST_KEY);
    expect(report.durationSeconds).toBe(30);
    expect(report.allowNewMarkets).toBe(false);
  });
});

/** An OGD answer with `n` Potato quotes on `date` (DD/MM/YYYY), enough for the sync pipeline. */
function ogdAnswer(commodity, date, n = 2) {
  return new Response(
    JSON.stringify({
      total: n,
      title: 'Variety-wise Daily Market Prices Data of Commodity',
      records: Array.from({ length: n }, (_, i) => ({
        State: 'Uttar Pradesh',
        District: 'Agra',
        Market: `Agra ${i}`,
        Commodity: commodity,
        Variety: 'Local',
        Grade: 'FAQ',
        Arrival_Date: date,
        Min_Price: '1100',
        Max_Price: '1300',
        Modal_Price: String(1200 + i),
      })),
    }),
    { status: 200 },
  );
}

describe('ogd:sync --days (mock source, no database, no network)', () => {
  /** @type {string} */
  let dir;
  /** @type {import('vitest').Mock} */
  let fetchMock;
  const args = (extra = []) => [
    'ogd:sync',
    '--days',
    '3',
    '--end-date',
    '2026-12-22',
    '--fetch-only',
    '--snapshot-dir',
    join(dir, 'snaps'),
    '--report-dir',
    join(dir, 'reports'),
    '--lock-file',
    join(dir, 'daily.lock'),
    ...extra,
  ];
  const reports = () => readdirSync(join(dir, 'reports')).filter((f) => f.endsWith('.json'));
  const readReport = () => JSON.parse(readFileSync(join(dir, 'reports', reports()[0]), 'utf8'));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fasalytics-daily-'));
    vi.stubEnv('DATA_GOV_IN_API_KEY', TEST_KEY);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    fetchMock = vi.fn(async (/** @type {any} */ url) => {
      const u = new URL(String(url));
      return ogdAnswer(
        u.searchParams.get('filters[commodity]') ?? 'Potato',
        u.searchParams.get('filters[Arrival_Date]') ?? '22/12/2026',
      );
    });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('asks for exactly 3 days x 3 crops, writes an ok report, and frees the lock', async () => {
    const code = await main(args(['--json']));
    expect(code).toBe(DAILY_EXIT.OK);
    expect(fetchMock).toHaveBeenCalledTimes(9);
    const report = readReport();
    expect(report).toMatchObject({
      status: 'ok',
      exitCode: 0,
      mode: 'fetch-only',
      allowNewMarkets: false,
      window: { fromDate: '2026-12-20', toDate: '2026-12-22', days: 3 },
      commodities: ['Potato', 'Onion', 'Wheat'],
    });
    expect(report.tasks).toHaveLength(9);
    expect(report.totals).toMatchObject({
      totalTasks: 9,
      completedTasks: 9,
      fetchedFromApi: 9,
      reusedFromSnapshot: 0,
    });
    expect(JSON.stringify(report)).not.toContain(TEST_KEY);
    expect(existsSync(join(dir, 'daily.lock'))).toBe(false);
  }, 60_000);

  it('re-reads the window on every run instead of trusting yesterday’s cached snapshot', async () => {
    await main(args(['--json']));
    await main(args(['--json']));
    expect(fetchMock).toHaveBeenCalledTimes(18);
    expect(reports()).toHaveLength(2);
  }, 120_000);

  it('does not claim success when the source is unavailable: failed report, exit through an error, lock freed', async () => {
    fetchMock.mockImplementation(async () => new Response('{}', { status: 403 }));
    await expect(main(args(['--json']))).rejects.toThrow();
    const report = readReport();
    expect(report).toMatchObject({ status: 'failed', exitCode: DAILY_EXIT.FAILED });
    expect(JSON.stringify(report)).not.toContain(TEST_KEY);
    expect(existsSync(join(dir, 'daily.lock'))).toBe(false);
  }, 60_000);

  it('does not claim success when the source answers with no rows at all', async () => {
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ total: 0, records: [] }), { status: 200 }),
    );
    const code = await main(args(['--json']));
    expect(code).toBe(DAILY_EXIT.NO_DATA);
    expect(readReport()).toMatchObject({ status: 'no_data', exitCode: DAILY_EXIT.NO_DATA });
  }, 60_000);

  it('refuses to run twice at once and fetches nothing', async () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'daily.lock'),
      JSON.stringify({ pid: 1, acquiredAt: new Date().toISOString() }),
    );
    const code = await main(args(['--json']));
    expect(code).toBe(DAILY_EXIT.LOCKED);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(existsSync(join(dir, 'daily.lock'))).toBe(true);
  });

  it.each([
    [['--allow-new-markets'], /never creates markets/],
    [['--all-commodities'], /never creates markets|never widens/],
    [['--from-date', '2026-01-01', '--to-date', '2026-01-02'], /either --days/],
  ])('refuses %j', async (extra, message) => {
    await expect(main(args(extra))).rejects.toThrow(message);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a window longer than a week', async () => {
    await expect(
      main(['ogd:sync', '--days', '30', '--fetch-only', '--snapshot-dir', join(dir, 'snaps')]),
    ).rejects.toThrow(/--days must be/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses to write without confirmation, before any request or connection', async () => {
    vi.stubEnv('DATABASE_INGEST_URL', 'postgresql://nobody:nothing@localhost:5433/fasalytics');
    await expect(
      main(args(['--write'].concat(['--json'])).filter((a) => a !== '--fetch-only')),
    ).rejects.toThrow(/DEVELOPMENT database|needs --yes|Confirmation/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails closed with a failed report and frees the lock on malformed JSON payloads', async () => {
    fetchMock.mockImplementation(async () => new Response('<<<not-json>>>', { status: 200 }));
    await expect(main(args(['--json']))).rejects.toThrow();
    const report = readReport();
    expect(report).toMatchObject({ status: 'failed', exitCode: DAILY_EXIT.FAILED });
    expect(existsSync(join(dir, 'daily.lock'))).toBe(false);
  }, 60_000);

  it('fails closed with a failed report and frees the lock on truncated pagination', async () => {
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            total: 5000,
            records: [
              {
                State: 'Uttar Pradesh',
                District: 'Agra',
                Market: 'Agra',
                Commodity: 'Potato',
                Variety: 'Local',
                Grade: 'FAQ',
                Arrival_Date: '22/12/2026',
                Min_Price: '1100',
                Max_Price: '1300',
                Modal_Price: '1200',
              },
            ],
          }),
          { status: 200 },
        ),
    );
    await expect(main(args(['--limit', '1', '--max-pages', '1', '--json']))).rejects.toThrow(
      /truncated/i,
    );
    const report = readReport();
    expect(report).toMatchObject({ status: 'failed', exitCode: DAILY_EXIT.FAILED });
    expect(existsSync(join(dir, 'daily.lock'))).toBe(false);
  }, 60_000);
});

describe('stale-feed and failed-run detection', () => {
  /** @type {string} */
  let dir;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'fasalytics-status-'));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  const makeReport = (startedAt, status, dataDate, apiRows = 100) =>
    buildRunReport({
      startedAt: new Date(startedAt),
      finishedAt: new Date(Date.parse(startedAt) + 15_000),
      mode: 'write',
      resourceId: '35985678-0d79-46b4-9ed6-6f13308a1d24',
      window: { fromDate: '2026-12-22', toDate: '2026-12-24', days: 3 },
      commodities: ['Potato', 'Onion', 'Wheat'],
      allowNewMarkets: false,
      concurrency: 1,
      tasks: [{ date: dataDate, commodity: 'Potato', source: 'api', apiRows }],
      totals: {
        totalTasks: 9,
        completedTasks: status === 'ok' ? 9 : 4,
        fetchedFromApi: 9,
        reusedFromSnapshot: 0,
        totalApiRecords: apiRows,
        read: apiRows,
        loaded: 0,
        wouldLoad: 0,
        duplicate: apiRows,
        conflicting: 0,
        rejected: 0,
      },
      outcome: {
        status,
        exitCode: status === 'ok' ? 0 : 1,
        reason: status === 'ok' ? null : 'simulated failure',
      },
    });

  it('reports unhealthy when no reports exist', () => {
    const h = evaluateSyncHealth([], { now: new Date('2026-12-24T06:00:00Z') });
    expect(h.status).toBe('unhealthy');
    expect(h.exitCode).toBe(1);
    expect(h.issues[0]).toMatch(/No daily sync run reports/);
  });

  it('reports healthy for a recent ok run with fresh source data', () => {
    const h = evaluateSyncHealth([makeReport('2026-12-24T02:00:00Z', 'ok', '2026-12-23')], {
      now: new Date('2026-12-24T06:00:00Z'),
      lock: { held: false, stale: false, heldSince: null, ageMs: null },
    });
    expect(h.status).toBe('healthy');
    expect(h.exitCode).toBe(0);
    expect(h.latestDataDate).toBe('2026-12-23');
    expect(h.sourceLagDays).toBe(1);
    expect(h.issues).toEqual([]);
  });

  it('reports unhealthy when the latest run failed even if an earlier run succeeded', () => {
    const h = evaluateSyncHealth(
      [
        makeReport('2026-12-23T02:00:00Z', 'ok', '2026-12-22'),
        makeReport('2026-12-24T02:00:00Z', 'failed', '2026-12-23', 0),
      ],
      { now: new Date('2026-12-24T06:00:00Z') },
    );
    expect(h.status).toBe('unhealthy');
    expect(h.exitCode).toBe(1);
    expect(h.issues.some((i) => i.includes('status "failed"'))).toBe(true);
  });

  it('reports unhealthy when the last ok run exceeds maxRunAgeHours', () => {
    const h = evaluateSyncHealth([makeReport('2026-12-22T02:00:00Z', 'ok', '2026-12-23')], {
      now: new Date('2026-12-24T06:00:00Z'),
      maxRunAgeHours: 36,
    });
    expect(h.status).toBe('unhealthy');
    expect(h.issues.some((i) => i.includes('missed or failing schedule'))).toBe(true);
  });

  it('reports warning when the source feed lags beyond maxSourceLagDays or lock is stale', () => {
    const h = evaluateSyncHealth([makeReport('2026-12-24T02:00:00Z', 'ok', '2026-12-20')], {
      now: new Date('2026-12-24T06:00:00Z'),
      maxSourceLagDays: 2,
      lock: { held: true, stale: true, heldSince: '2026-12-24T00:00:00Z', ageMs: 6 * 3600_000 },
    });
    expect(h.status).toBe('warning');
    expect(h.exitCode).toBe(2);
    expect(h.sourceLagDays).toBe(4);
    expect(h.issues.some((i) => i.includes('Source feed is stale'))).toBe(true);
    expect(h.issues.some((i) => i.includes('Stale sync lock'))).toBe(true);
  });

  it('loads valid reports, counts corrupt files, and exposes ogd:status exit codes', async () => {
    const reportDir = join(dir, 'reports');
    const lockFile = join(dir, 'daily.lock');
    writeRunReport(reportDir, makeReport(new Date().toISOString(), 'ok', todayInIndia()));
    writeFileSync(join(reportDir, 'ogd-daily-sync_bad_failed.json'), '{bad json');
    const loaded = loadRunReports(reportDir);
    expect(loaded.reports).toHaveLength(1);
    expect(loaded.corruptReportCount).toBe(1);
    expect(inspectLockStatus(lockFile).held).toBe(false);

    const code = await main([
      'ogd:status',
      '--report-dir',
      reportDir,
      '--lock-file',
      lockFile,
      '--json',
    ]);
    expect(code).toBe(2); // warning because of corrupt report file
  });
});
