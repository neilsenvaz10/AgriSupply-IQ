# OGD daily sync runbook (Potato, Onion, Wheat)

Status: **prepared, not switched on.** Nothing in this repository runs the sync automatically, and the
scheduler scripts default to a dry run. Turning on unattended writes to the development (or any)
database is a decision of the project owner (section 6).

## 1. What the daily job does

Every day it re-reads the **last 3 calendar days** (India date) of the secondary OGD resource
(`35985678-0d79-46b4-9ed6-6f13308a1d24`) for **Potato, Onion and Wheat** and loads what is new.

| Rule | How it is enforced |
|---|---|
| Rolling window, never a backfill | `--days N`, 1 to 7 (default 3). A longer window is refused. |
| Re-reads the window every run | Cached snapshots are bypassed (`reuseCachedSnapshots: false`). The source publishes late and revises, and a day fetched too early would otherwise never be corrected. |
| Idempotent | Ingestion skips exact duplicates and keeps differing quotes as conflicts with provenance. Re-reading a day can only add what is new. Evidence: the Stage 5B idempotency rerun of 20 to 22 Dec 2026 added 0 observations and 0 conflicts. (A dry run cannot show duplicates, because it writes nothing.) |
| Never creates markets | `allowNewMarkets` is forced to `false`; `--allow-new-markets` and `--all-commodities` are refused in daily mode. Rows for markets without an active alias are quarantined in `ingestion_rejections`, exactly as in the backfill. |
| Only approved crops | Potato, Onion, Wheat. Tomato and Rice are not part of the daily scope. |
| Bounded and polite | Concurrency 1 (maximum 2), 250 ms pause between requests, retries with back-off on 429, 5xx and timeouts, at most 50 pages of 1,000 rows per task. |
| No silent truncation | A truncated answer fails the task (`failOnTruncation`). |
| No false success | Exit code is 0 **only** when every task completed and the source returned rows. A failure, an incomplete run, or an all-empty answer each have their own non-zero code (section 4). |
| One run at a time | A lock file is created exclusively. A second run exits with code 5 and does nothing. A lock older than 3 hours is treated as left by a crash and replaced. |
| Resumable | Every verified day is stored as an immutable snapshot (raw JSON, CSV, manifest with SHA-256). A failed run is simply run again. |
| Task-level record | Every attempt writes a JSON report with the window, mode, per-task source and counts, totals, status and exit code. It never contains credentials or request URLs. |
| Dry run by default | Without `--write` nothing is written to PostgreSQL. |
| Development database protected | `--write` against the development host and port is refused unless `--allow-development-target` is also given, and a write also needs `--yes` (or a typed confirmation). |

Why 3 days: today's data is not published yet when the job runs in the morning (a real check at 12:47 IST on
24 Dec 2026 returned 0 rows for 24 Dec but 1,738 rows for 23 Dec and 2,237 for 22 Dec), and the source adds
late rows. Two spare days cover a missed run.

## 2. Commands

From the `database` folder (the key and the ingestion role URL come from the git-ignored `database/.env`):

```powershell
# Dry run: last 3 days, nothing written to PostgreSQL
node --env-file=.env src/ingest/cli.js ogd:sync --days 3

# Same, with a fixed end date (useful for tests and for catching up one day)
node --env-file=.env src/ingest/cli.js ogd:sync --days 3 --end-date 2026-12-23

# Only fetch and store snapshots (no database at all)
node --env-file=.env src/ingest/cli.js ogd:sync --days 3 --fetch-only

# A real load (needs the owner's decision; see section 6)
node --env-file=.env src/ingest/cli.js ogd:sync --days 3 --write --allow-development-target
```

Or through the Windows wrapper, which also keeps a log per run (the newest 30 are kept):

```powershell
.\database\scripts\ogd-daily-sync.ps1                       # dry run
.\database\scripts\ogd-daily-sync.ps1 -Write -AllowDevelopmentTarget   # real load (owner approval)
```

Where things go (all outside the repository, so none of it can be committed by mistake):

| Item | Location |
|---|---|
| Immutable snapshots | `C:\Users\DELL\Desktop\AgriSupply-IQ-ogd-snapshots\<resource>\<date>\` |
| Run reports (JSON) | `...\AgriSupply-IQ-ogd-snapshots\_daily-sync\reports\ogd-daily-sync_<time>_<status>.json` |
| Lock file | `...\_daily-sync\daily-sync.lock` |
| Wrapper logs | `%LOCALAPPDATA%\FASALYTICS\ogd-sync-logs\` |

## 3. What a healthy run looks like

A real dry run (24 Dec 2026, 12:47 IST, nothing written):

```
DRY RUN: no database writes (read-only lookup ... 1610 existing markets)
  [fetch] 2026-12-22 Potato: 763 rows   ... (9 tasks)
OGD daily sync [dry-run] 2026-12-22..2026-12-24: OK
  tasks=9/9, api_rows=3975, would_load=2065, duplicate=0, conflicting=0, rejected=1910
```

About 48% of rows are quarantined as `unmapped_entity` or `ambiguous_entity`. That is expected: the held alias groups
(Keralam, Maharashtra renames, `(F&V)` yards, dual-yard mandis, Kanpur, Gao) are deliberately not active, and the
quarantine rate matches the Stage 5B backfill (438,002 of 1,159,758 rows). A sudden jump in that share, or in
`conflicting`, is the signal to look at the report.

## 4. Exit codes and what to do

| Code | Status in report | Meaning | Action |
|---:|---|---|---|
| 0 | `ok` | Every task completed and rows were returned. | None. |
| 1 | `failed` | The sync stopped with an error (network, key rejected, source error, database error). The report holds the redacted message. | Read the report, fix, run again. |
| 3 | `incomplete` | Not every task finished, or an answer was truncated. | Run again. |
| 4 | `no_data` | The source returned no rows for any day or crop in the window. | Usually an outage or an unpublished window. Check data.gov.in, run again later. Never treat as success. |
| 5 | (none) | Another run holds the lock. | Wait; if no run is active, delete a lock older than 3 hours. |

## 5. Choosing the scheduler

| Option | Verdict | Why |
|---|---|---|
| **Windows Task Scheduler** running `ogd-daily-sync.ps1` | **Recommended for development** | The job is a short Node command that needs the Docker database port, the key in `database/.env` and Windows time. Task Scheduler has retries, "run when available" after a missed start, per-run logs and exit codes, and needs nothing new installed. Limit: it runs only while this computer is on. |
| Docker-based scheduler (a cron container) | Not recommended now | Needs a new image, the key and the ingestion credentials inside a container, the compose network to reach the database, and its own restart and alerting story, to reproduce what one Task Scheduler entry does. Makes sense in production, not in this development stack. |
| Scheduler inside the API process | Rejected | The API's database role is read-only by design (and must stay so), a second API instance would run the job twice, and a slow sync would compete with farmers' requests. |

For production use an external scheduler (cloud scheduler or a cron job runner) calling the same CLI with the
ingestion role, plus alerting on any exit code other than 0.

Registering the task (preview first; it only prints unless `-Register` is given, and it creates a **dry-run** task):

```powershell
.\database\scripts\register-ogd-daily-sync-task.ps1                 # preview
.\database\scripts\register-ogd-daily-sync-task.ps1 -Register -At 07:30
Unregister-ScheduledTask -TaskName 'FASALYTICS OGD daily sync' -Confirm:$false   # remove
```

## 6. Owner decisions needed before it writes unattended

1. **Approve unattended writes** to the development database (or name the target). Until then the scheduled task is a dry run that only proves the source is reachable.
2. **Catch up 23 Dec 2026**: the development database ends on 22 Dec; 23 Dec is on the source now. A one-off `--days 3 --write --allow-development-target --yes` is a small, idempotent load, but it is a write and needs approval and, per the project rule, a fresh backup first.
3. **Alerting**: decide who is told when the exit code is not 0 (the report folder can be watched; there is no email or chat integration).
4. **Tomato and Rice**: not covered by the daily job or the backfill; confirm whether they should be.
5. **Held aliases** (Keralam, Maharashtra renames, `(F&V)`): they are why about half of the daily rows are quarantined. Activating them is a separate, reviewed change.

## 7. Troubleshooting

| Symptom | Likely cause |
|---|---|
| `DATA_GOV_IN_API_KEY is not configured` | `database/.env` missing the key, or the wrapper could not find it. Never paste the key into chat or logs. |
| Exit 1 with `403`/`401` in the report | The key was rejected or expired. |
| Exit 4 every day | The source resource changed or is down. Run `--fetch-only --days 1 --end-date <known good date>` to test. |
| `Refusing to write: ... is the DEVELOPMENT database` | Working as designed; add `--allow-development-target` only with the owner's approval. |
| `Another daily sync is already running` | A run is active, or a crash left a lock (older than 3 hours is cleared automatically). |
| `SHA-256 mismatch` / `Corrupted immutable OGD snapshot` | A snapshot file was edited or damaged. The sync stops on purpose. Move that day's folder aside and run again (daily mode re-fetches anyway). |
