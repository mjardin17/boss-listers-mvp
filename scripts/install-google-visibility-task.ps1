# Creates the Windows scheduled task "BossListers Google Check".
# Every 3 hours it checks 10 live listings on Google (Google limits how fast we can ask).
# Run once:  powershell -ExecutionPolicy Bypass -File scripts\install-google-visibility-task.ps1
# Remove:    Unregister-ScheduledTask -TaskName "BossListers Google Check" -Confirm:$false

$name = "BossListers Google Check"
$launcher = Join-Path $PSScriptRoot "run-google-visibility.vbs"
if (-not (Test-Path $launcher)) { Write-Output "Launcher not found: $launcher"; exit 1 }

$action = New-ScheduledTaskAction -Execute "wscript.exe" -Argument "`"$launcher`""
$daily = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Hours 3)
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
$about = "Every 3 hours: checks how live listings show on Google Search and Google Images. Read-only."

try {
  Register-ScheduledTask -TaskName $name -Action $action -Trigger @($daily) -Settings $settings `
    -Description $about -Force -ErrorAction Stop | Out-Null
  Write-Output "Installed: $name. Runs every 3 hours."
} catch {
  Write-Output "Could not install the task: $($_.Exception.Message)"
  exit 1
}
