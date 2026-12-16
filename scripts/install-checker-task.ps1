# Installs the hourly read-only Checker task using the existing Windows Task Scheduler pattern.
# Each hourly run also checks the eBay deadline and no-scan warnings (open/48/24/6 hours left,
# and shipped orders with no carrier scan at 24/72 hours) and emails each one at most once.
# Run once from the repository: powershell -ExecutionPolicy Bypass -File scripts\install-checker-task.ps1
# Remove:    Unregister-ScheduledTask -TaskName "BossListers Checker" -Confirm:$false
# Owner email alerts also require CHECKER_ALERT_EMAIL, RESEND_API_KEY, and STOCK_ALERT_FROM_EMAIL in .env.local.

$name = "BossListers Checker"
$launcher = Join-Path $PSScriptRoot "run-checker.vbs"
if (-not (Test-Path $launcher)) { Write-Output "Launcher not found: $launcher"; exit 1 }

$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$launcher`""
$hourly = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Hours 1)
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 20)
$about = "Runs the read-only Checker hourly and at sign-in, including the eBay deadline and no-scan warnings. Missed runs start when available; overlapping runs are ignored."

try {
  Register-ScheduledTask -TaskName $name -Action $action -Trigger @($hourly, $atLogon) -Settings $settings `
    -Description $about -Force -ErrorAction Stop | Out-Null
  $task = Get-ScheduledTask -TaskName $name
  Write-Output "Installed: $name ($($task.State)). First run in about one minute, then hourly and at sign-in."
} catch {
  Write-Output "Could not install the task: $($_.Exception.Message)"
  exit 1
}
