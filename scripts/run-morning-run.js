// Calls the local Morning Run endpoint. Started daily at 6am by the Windows task "BossListers Morning Run".
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env.local') });
const secret = process.env.MORNING_RUN_SECRET || process.env.CRON_SECRET;
if (!secret) { console.error('MORNING_RUN_SECRET is missing in .env.local'); process.exit(1); }
const base = process.env.MORNING_RUN_BASE_URL || 'http://localhost:3001';
fetch(`${base}/api/cron/morning-run`, { method: 'POST', headers: { Authorization: `Bearer ${secret}` } })
  .then(async (r) => { const body = await r.text(); console.log(new Date().toISOString(), r.status, body.slice(0, 2000)); process.exit(r.ok ? 0 : 1); })
  .catch((e) => { console.error(new Date().toISOString(), 'Morning Run call failed:', e.message); process.exit(1); });
