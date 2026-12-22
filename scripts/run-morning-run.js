// Calls the local Morning Run endpoint. Started by the Windows task "BossListers Morning Run" at 6:05, or as soon as
// the PC is on when that was missed. It asks for a catch-up, so a late start still runs today's Morning Run, and it
// waits for the app, which takes a few minutes to wake after the PC turns on. The route allows one run per day.
const path = require("path");

const WAIT_STEP_MS = 15_000;
const MAX_WAIT_MS = 15 * 60_000;
const MAX_LOG_CHARS = 2000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** True once the app answers anything at all; false when it never came up. */
async function waitForApp({ base, fetchImpl = fetch, wait = sleep, maxWaitMs = MAX_WAIT_MS }) {
  for (let waited = 0; ; waited += WAIT_STEP_MS) {
    try {
      await fetchImpl(`${base}/api/cron/morning-run`, { method: "HEAD", signal: AbortSignal.timeout(60_000) }); // refused with 405, which proves it is up
      return true;
    } catch {
      if (waited >= maxWaitMs) return false;
      await wait(WAIT_STEP_MS);
    }
  }
}

/** One Morning Run call. Returns { ok, line } for the log; never throws. */
async function callMorningRun({ base, secret, fetchImpl = fetch, wait = sleep, maxWaitMs = MAX_WAIT_MS }) {
  if (!(await waitForApp({ base, fetchImpl, wait, maxWaitMs })))
    return { ok: false, line: `Morning Run not started: BossListers did not answer within ${Math.round(maxWaitMs / 60_000)} minutes` };
  try {
    const res = await fetchImpl(`${base}/api/cron/morning-run?catchUp=1`, { method: "POST", headers: { Authorization: `Bearer ${secret}` } });
    const body = await res.text();
    return { ok: res.ok, line: `${res.status} ${body.slice(0, MAX_LOG_CHARS)}` };
  } catch (error) {
    // Not repeated: the run may have started, and the day is already claimed.
    return { ok: false, line: `Morning Run call failed: ${error.message}` };
  }
}

async function main() {
  require("dotenv").config({ path: path.join(__dirname, "..", ".env.local") });
  const secret = process.env.CRON_SECRET || process.env.MORNING_RUN_SECRET;
  if (!secret) throw new Error("MORNING_RUN_SECRET is missing in .env.local");
  const out = await callMorningRun({ base: process.env.MORNING_RUN_BASE_URL || "http://localhost:3001", secret });
  console.log(new Date().toISOString(), out.line);
  return out.ok;
}

if (require.main === module) {
  main()
    // exitCode, not exit(): leaving while a connection is still closing crashes Node on Windows.
    .then((ok) => {
      process.exitCode = ok ? 0 : 1;
    })
    .catch((error) => {
      console.error(new Date().toISOString(), error.message);
      process.exitCode = 1;
    });
}

module.exports = { callMorningRun };
