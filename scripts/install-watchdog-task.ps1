# Installs the Windows scheduled task "BossListers Watchdog" so the self-healing
# watchdog starts on boot and logon, runs with no window, and restarts if it crashes.
# Does not touch "BossListers App" or any other scheduled task.
# Run once from the repository:
#   powershell -ExecutionPolicy Bypass -File scripts\install-watchdog-task.ps1
# Run in an elevated (Administrator) PowerShell if you also need the before-logon boot trigger.
# Remove:
#   Unregister-ScheduledTask -TaskName "BossListers Watchdog" -Confirm:$false

$name = "BossListers Watchdog"
$launcher = Join-Path $PSScriptRoot "run-watchdog.vbs"
if (-not (Test-Path $launcher)) { Write-Output "Launcher not found: $launcher"; exit 1 }

$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$launcher`""
$atStartup = New-ScheduledTaskTrigger -AtStartup
$atLogon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
$keepAlive = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew `
  -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -RestartInterval (New-TimeSpan -Minutes 1) `
  -RestartCount 999
$about = "Self-healing watchdog for BossListers (port 3001) and Tailscale HTTPS 8443. Checks health every minute, restarts only port 3001 on 2 consecutive failures, backs off and alerts after 3 failed restarts, and restores Tailscale 8443 if dropped."

$hasBootTrigger = $false
try {
  Register-ScheduledTask -TaskName $name -Action $action -Trigger @($atStartup, $atLogon, $keepAlive) -Settings $settings `
    -Description $about -Force -ErrorAction Stop | Out-Null
  $hasBootTrigger = $true
} catch {
  $bootErr = $_.Exception.Message
  try {
    Register-ScheduledTask -TaskName $name -Action $action -Trigger @($atLogon, $keepAlive) -Settings $settings `
      -Description $about -Force -ErrorAction Stop | Out-Null
    Write-Output "Note: Boot trigger (-AtStartup) requires Administrator privileges ($bootErr). Installed with Logon + 5-minute keep-alive triggers and crash auto-restart; re-run this script as Administrator to add the before-logon boot trigger."
  } catch {
    Write-Output "Could not install the task: $($_.Exception.Message)"
    exit 1
  }
}

try {
  $task = Get-ScheduledTask -TaskName $name -ErrorAction Stop
  if ($task.State -ne "Running") {
    Start-ScheduledTask -TaskName $name -ErrorAction Stop
    Start-Sleep -Seconds 2
    $task = Get-ScheduledTask -TaskName $name -ErrorAction Stop
  }
  $mode = if ($hasBootTrigger) { "boot, logon, and 5-minute keep-alive" } else { "logon and 5-minute keep-alive" }
  Write-Output "Installed: $name ($($task.State)). Triggers: $mode. Auto-restart on crash: every 1 minute (up to 999 times)."
} catch {
  Write-Output "Installed $name, but could not start it immediately: $($_.Exception.Message)"
  exit 1
}
