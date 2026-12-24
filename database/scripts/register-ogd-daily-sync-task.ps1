<#
.SYNOPSIS
  Shows (or, with -Register, creates) the Windows Task Scheduler task for the OGD daily sync.

.DESCRIPTION
  By default this only PRINTS what it would register and changes nothing. The task it creates runs
  ogd-daily-sync.ps1 as a DRY RUN (no database writes). Turning it into a writing job is a separate
  decision of the project owner (see docs/operations/OGD_DAILY_SYNC_RUNBOOK.md): add -Write and
  -AllowDevelopmentTarget to -SyncArguments only after that decision.

.EXAMPLE
  .\register-ogd-daily-sync-task.ps1                    # preview only
.EXAMPLE
  .\register-ogd-daily-sync-task.ps1 -Register -At 07:30   # create the dry-run task
.EXAMPLE
  Unregister-ScheduledTask -TaskName 'FASALYTICS OGD daily sync' -Confirm:$false   # remove it
#>
[CmdletBinding()]
param(
  [switch]$Register,
  [string]$At = '07:30',
  [string]$TaskName = 'FASALYTICS OGD daily sync',
  [string]$SyncArguments = ''
)

$ErrorActionPreference = 'Stop'
$script = (Resolve-Path (Join-Path $PSScriptRoot 'ogd-daily-sync.ps1')).Path
$argument = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$script`" $SyncArguments".Trim()

Write-Output "Task name : $TaskName"
Write-Output "Runs daily: $At (this computer's time zone), only when the computer is on"
Write-Output "Command   : powershell.exe $argument"
if ($SyncArguments -match '-Write') {
  Write-Warning 'This task WRITES to the database. Register it only with the project owner''s approval.'
}

if (-not $Register) {
  Write-Output 'Preview only. Nothing was registered. Add -Register to create the task.'
  exit 0
}

$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument $argument
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit (New-TimeSpan -Hours 2) `
  -MultipleInstances IgnoreNew -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 15)
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings `
  -Description 'FASALYTICS rolling 3-day OGD sync (dry run unless -Write is passed)' | Out-Null
Write-Output "Registered '$TaskName'."
