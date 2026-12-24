<#
.SYNOPSIS
  Rolling OGD daily sync (Potato, Onion, Wheat) for Windows. A DRY RUN unless -Write is given.

.DESCRIPTION
  Runs `node src/ingest/cli.js ogd:sync --days N` from the database folder with the local, git-ignored
  database/.env loaded (DATA_GOV_IN_API_KEY and DATABASE_INGEST_URL). Nothing is printed from that
  file. Output goes to one log file per run; the run report (JSON) is written by the CLI.

  Safe by default:
    * Without -Write nothing is written to PostgreSQL (it reads the database only to resolve
      markets, and writes verified snapshots to the snapshot folder outside the repository).
    * With -Write the CLI still refuses the DEVELOPMENT database unless -AllowDevelopmentTarget is
      also given. That flag is the owner's approval for unattended writes: do not add it to a
      scheduled task unless the owner has decided to.
    * The window is at most 7 days, markets are never created, only Potato/Onion/Wheat are read, and
      two runs can never overlap (the second exits with code 5).

  Exit codes (the scheduler should alert on anything but 0):
    0 ok   1 failed   3 incomplete (not every task finished)   4 no data returned   5 already running

.EXAMPLE
  .\ogd-daily-sync.ps1                       # dry run, last 3 days
.EXAMPLE
  .\ogd-daily-sync.ps1 -Write -AllowDevelopmentTarget   # real load into the dev database (owner approval)
#>
[CmdletBinding()]
param(
  [ValidateRange(1, 7)][int]$Days = 3,
  [switch]$Write,
  [switch]$AllowDevelopmentTarget,
  [string]$LogDir = (Join-Path $env:LOCALAPPDATA 'FASALYTICS\ogd-sync-logs'),
  [ValidateRange(1, 365)][int]$KeepLogs = 30
)

$ErrorActionPreference = 'Stop'
$database = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$envFile = Join-Path $database '.env'
if (-not (Test-Path -LiteralPath $envFile)) {
  Write-Error "database\.env was not found. Create it from .env.example first."
  exit 2
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error 'node was not found on PATH.'
  exit 2
}

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
$stamp = (Get-Date).ToString('yyyyMMddTHHmmss')
$log = Join-Path $LogDir "ogd-daily-sync_$stamp.log"
$errLog = "$log.err"

$cliArgs = @('--env-file', $envFile, 'src/ingest/cli.js', 'ogd:sync', '--days', "$Days")
if ($Write) {
  $cliArgs += @('--write', '--yes')
  if ($AllowDevelopmentTarget) { $cliArgs += '--allow-development-target' }
}
$mode = if ($Write) { 'WRITE' } else { 'DRY RUN' }
"[$((Get-Date).ToString('s'))] ogd-daily-sync starting: $mode, last $Days day(s)" | Out-File -FilePath $log -Encoding utf8

$p = Start-Process -FilePath 'node' -ArgumentList $cliArgs -WorkingDirectory $database `
  -NoNewWindow -Wait -PassThru -RedirectStandardOutput "$log.out" -RedirectStandardError $errLog
$code = $p.ExitCode

Get-Content -LiteralPath "$log.out", $errLog -ErrorAction SilentlyContinue | Out-File -FilePath $log -Append -Encoding utf8
Remove-Item -LiteralPath "$log.out", $errLog -Force -ErrorAction SilentlyContinue
"[$((Get-Date).ToString('s'))] ogd-daily-sync finished with exit code $code" | Out-File -FilePath $log -Append -Encoding utf8

# Keep the newest $KeepLogs logs.
Get-ChildItem -LiteralPath $LogDir -Filter 'ogd-daily-sync_*.log' |
  Sort-Object LastWriteTime -Descending | Select-Object -Skip $KeepLogs |
  Remove-Item -Force -ErrorAction SilentlyContinue

Write-Output "ogd-daily-sync [$mode] exit code $code. Log: $log"
exit $code
