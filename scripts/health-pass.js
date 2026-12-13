"use strict";
// scripts/health-pass.js
// The full-system health pass before the 6:05 a.m. Morning Run: run every
// scheduled step against the REAL database in dry-run mode — reads are real,
// writes are blocked, nothing posts, nothing sends, nothing spends, no label
// is bought — and print one line per step:
//   ran OK <step> — <detail>
//   skipped <step> — <reason>
//   CRASHED <step> — <error>
// Usage: node scripts/health-pass.js
// Exit code 0 when nothing crashed, 1 otherwise.
// Load .env.local by itself the way the other scripts in scripts/ do, so
// plain `node scripts/health-pass.js` works with no extra flags.
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd());

const { runHealthPass, healthPassLines, noWriteDb, REQUIRED_ENV } = require("../lib/buddy/healthPass");
const { loadTsModule } = require("./helpers/load-ts");
const { localDateKey } = require("../lib/readOnlyFeed");

async function main() {
  const env = process.env;
  const missing = REQUIRED_ENV.filter(({ key }) => !String(env[key] || "").trim());
  for (const { key, why } of missing) console.log(`needs ${key} — ${why}`);
  if (missing.length) {
    console.log("Health pass stopped: set the missing settings first. Nothing was run.");
    process.exitCode = 1;
    return;
  }
  const { createClient } = require("@supabase/supabase-js");
  const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
  const route = loadTsModule("pages/api/cron/morning-run.ts");
  const tenantId = env.PLATFORM_OWNER_TENANT_ID;
  const timezone = env.MORNING_RUN_TIMEZONE || "America/New_York";
  const runDate = localDateKey(new Date(), timezone);
  const { steps } = route.buildMorningSteps({
    db: noWriteDb(db),
    tenantId,
    runDate,
    timezone,
    dryRun: true,
    deps: require("../lib/buddy/server").depsForTenant(tenantId),
    recordLesson: async () => ({ added: null }),
  });
  const report = await runHealthPass({
    steps,
    label: `Morning Run health pass (dry run) for ${runDate}`,
    timeoutMs: Number(env.HEALTH_PASS_STEP_TIMEOUT_MS) || 120000,
  });
  for (const line of healthPassLines(report)) console.log(line);
  if (report.counts.crashed) console.log("Fix the crashed steps before tomorrow's 6:05 a.m. run.");
  else console.log("Every step can run tomorrow. Nothing was written, sent, spent or bought.");
  process.exitCode = report.counts.crashed ? 1 : 0;
}

main().catch((error) => {
  console.log(`CRASHED health-pass — ${String(error?.message || error).slice(0, 240)}`);
  process.exitCode = 1;
});
