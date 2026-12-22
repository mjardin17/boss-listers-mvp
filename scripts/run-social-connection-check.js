#!/usr/bin/env node
// Scheduler/Windows task trigger for the read-only scheduled social connection check.
const { loadEnvConfig } = require('@next/env');
loadEnvConfig(process.cwd());

async function main(env = process.env, fetchImpl = fetch) {
  const target = env.SOCIAL_CONNECTION_CHECK_URL;
  const secret = env.SOCIAL_CONNECTION_CRON_SECRET;
  if (!target || !secret) throw new Error('Social connection schedule is not configured.');
  const url = new URL(target);
  if (url.protocol !== 'https:') throw new Error('Social connection schedule target must use HTTPS.');
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'x-cron-secret': secret, 'Content-Type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(90_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.ok !== true) throw new Error('Scheduled social connection check did not complete successfully.');
  return { checked: Number(result.checked) || 0, red: Number(result.red) || 0 };
}

if (require.main === module) main().then(({ checked, red }) => {
  console.log(`Social connection check completed: ${checked} platform(s), ${red} need attention.`);
}).catch((error) => {
  console.error(error.message || 'Social connection check failed.');
  process.exitCode = 1;
});
module.exports = { main };
