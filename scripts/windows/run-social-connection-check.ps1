# Task Scheduler action: powershell.exe -NoProfile -ExecutionPolicy Bypass -File <repo>\scripts\windows\run-social-connection-check.ps1
# Configure SOCIAL_CONNECTION_CHECK_URL and SOCIAL_CONNECTION_CRON_SECRET in the
# task's service-account environment. Run hourly; this endpoint never publishes.
$ErrorActionPreference = 'Stop'
$url = $env:SOCIAL_CONNECTION_CHECK_URL
$secret = $env:SOCIAL_CONNECTION_CRON_SECRET
if ([string]::IsNullOrWhiteSpace($url) -or [string]::IsNullOrWhiteSpace($secret)) {
  Write-Error 'Social connection monitor is not configured.'
  exit 2
}
try {
  $response = Invoke-RestMethod -Method Post -Uri $url -Headers @{ 'x-cron-secret' = $secret } -ContentType 'application/json' -Body '{}' -TimeoutSec 90
  if ($response.ok -ne $true) { Write-Error 'Social connection monitor reported a failure.'; exit 1 }
  Write-Output ("Social connection check completed; checked={0}; red={1}." -f $response.checked, $response.red)
} catch {
  # Do not print exception details: HTTP layers may contain request metadata.
  Write-Error 'Social connection monitor request failed.'
  exit 1
}
