# FASALYTICS Milestone 14.1: Stage 5D, Automated OGD daily sync preparation report

Date: 24 Dec 2026 (IST). **Preparation only.** No recurring job exists, nothing was written to PostgreSQL, no historical
backfill was run, no alias or migration was touched. Operating instructions are in
`docs/operations/OGD_DAILY_SYNC_RUNBOOK.md`.

## 1. What existed (Antigravity's Stage 5B tooling, reviewed)

`ogd:sync --from-date --to-date` already provided: the secondary resource, per-(day, crop) immutable snapshots with SHA-256
manifests, resumable reuse of verified snapshots, bounded concurrency (max 6), retries with back-off on 429/5xx/timeouts,
fail-closed truncation, polite pacing (250 ms), `allowNewMarkets: false` support, per-batch transactional ingestion, secret-leak
guards on every file it writes, and a refusal to write to the development database without `--allow-development-target`.

Gaps for a *daily* job:

| Gap | Risk |
|---|---|
| No rolling window | Someone would have to compute dates by hand. |
| Cached snapshots are reused by default | A day fetched before the source finished publishing would be reused forever, silently missing late rows. (`loadVerifiedOgdSnapshot` also picks the alphabetically last of several snapshot versions, not the newest.) |
| CLI returned 0 whenever the call did not throw | An all-empty answer, or a run where tasks did not complete, looked like success. |
| No overlap protection | Two overlapping runs. |
| No per-run record | Nothing to alert on or audit. |
| No scheduler artefacts | n/a |

## 2. What was added

| File | Purpose |
|---|---|
| `database/src/ingest/dailySync.js` (new) | Window maths (India date; month, year and leap-day safe; 1 to 7 days), exclusive lock with stale-lock recovery, task recorder, run classifier, secret-free run report writer. Pure; no network or database. |
| `database/src/ingest/cli.js` | `ogd:sync --days N [--end-date YYYY-MM-DD] [--report-dir] [--lock-file]`. Daily mode forces: no cache reuse, `allowNewMarkets: false`, Potato/Onion/Wheat unless `--commodities` narrows it, concurrency at most 2, a lock, a report for every attempt, and exit codes 0/1/3/4/5. It refuses `--allow-new-markets`, `--all-commodities`, `--days` with `--from-date/--to-date`, and a window over 7 days. Fixed a cosmetic bug (ingest lines printed "undefined rows"). |
| `database/src/ingest/dailySync.test.js` (new, 31 tests) | See section 4. |
| `database/scripts/ogd-daily-sync.ps1` (new) | Windows wrapper: loads `database/.env` via `node --env-file`, dry run unless `-Write`, per-run log, keeps the newest 30, passes the exit code through. `-Write` still needs `-AllowDevelopmentTarget` for the development database. |
| `database/scripts/register-ogd-daily-sync-task.ps1` (new) | Prints, or with `-Register` creates, a daily Task Scheduler task that runs the **dry-run** wrapper. Not registered. |
| `docs/operations/OGD_DAILY_SYNC_RUNBOOK.md` (new) | Commands, exit codes, scheduler comparison, troubleshooting, owner decisions. |
| `database/src/ingest/ogdSync.test.js` | One expectation changed: a tampered snapshot throws `Corrupted immutable OGD snapshot` (what the code does, and stricter than the `null` the test expected). |

## 3. Live validation (one real dry run, nothing written)

Run through the wrapper at 12:47 IST. Source: data.gov.in secondary resource, key read from `database/.env` and never printed.
Database access: a read-only lookup (`fasalytics_app`, 36 states, 763 districts, 434 commodities, 1,610 markets) to resolve markets.

| Day | Potato | Onion | Wheat |
|---|---:|---:|---:|
| 22 Dec 2026 | 763 | 754 | 720 |
| 23 Dec 2026 | 601 | 583 | 554 |
| 24 Dec 2026 | 0 (not yet published) | 0 | 0 |

9 of 9 tasks completed, 3,975 rows read, `would_load` 2,065, `rejected` 1,910 (48%, the held alias groups), `loaded` 0 (dry run),
duration 10 s, report status `ok`, exit code 0. The log and the JSON report contain no key or connection string.
Findings from it: **23 Dec 2026 is on the source but not in the development database** (latest loaded 22 Dec), and an
empty "today" is normal, which is why the window is 3 days.

Side effects of that run (all outside the repository): 9 immutable snapshot folders under
`C:\Users\DELL\Desktop\AgriSupply-IQ-ogd-snapshots\`, one report under `...\_daily-sync\reports\`, one log under the session scratch folder.
`db:inspect` afterwards: `rowCountsDigest 516bea8f9df18c66`, `privilegesDigest 7efd7b285ed94e21` (unchanged).

## 4. Tests (mock source, no database, no network)

`dailySync.test.js`, 31 tests, all passing:

* Window: 3 days ending 22 Dec is 20 to 22 Dec; month, leap-day (2028) and year boundaries; India date at 18:29 and 18:31 UTC; 0, 8, 2.5, -1 and NaN days refused; invalid and impossible end dates refused.
* Lock: only one holder, freed on release, a 3-hour-old lock replaced, a fresh lock respected, an unreadable lock judged by file age.
* Classification: ok only when all tasks completed and rows came back; incomplete and no-data never exit 0.
* Report: tasks merge their fetch and ingest steps; an error message containing the key is redacted.
* End to end through `main()` with a mocked `fetch`: exactly 9 requests for 3 days x 3 crops; ok report; lock freed; **a second run fetches again (18 total)**; a 403 source gives a `failed` report and a rejection; an empty source gives exit 4; a held lock gives exit 5 with zero requests; `--allow-new-markets`, `--all-commodities`, mixed range flags and a 30-day window are refused; `--write` is refused before any request or connection.

Related suites still passing: `ogdSync.test.js` (7), `ogdClient.test.js`; full database run 617 passed, 16 skipped.

## 5. Scheduler recommendation

**Windows Task Scheduler** for this development environment (details and the rejected alternatives in the runbook). Production should
use an external scheduler with the ingestion role and alerting on any non-zero exit.

## 6. Not done, by design

* No scheduled task is registered. No write was made. `--yes` and `--allow-development-target` appear nowhere in the shipped scripts' defaults.
* No catch-up load of 23 Dec 2026.
* No change to Tomato/Rice scope, alias files, or `allowNewMarkets`.

## 7. Open points for the owner

1. Approve (or decline) unattended writes and name the target. 2. Approve a one-off catch-up of 23 Dec 2026 after a fresh backup.
3. Say who gets alerted on a non-zero exit. 4. Decide on Tomato and Rice. 5. Consider reviewing the held alias groups: they are why
about half the daily rows are quarantined.

## 8. Known limits

* `loadVerifiedOgdSnapshot` chooses among several snapshot versions of one day by file name, not by fetch time. Daily mode never reuses snapshots, so it is unaffected; the backfill path (which does reuse) was run before any day had two versions.
* The lock protects one machine only.
* Dry-run counts for `duplicate` and `conflicting` are 0 by construction (nothing is compared to the database); only a real run shows them.
