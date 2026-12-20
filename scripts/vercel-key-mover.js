#!/usr/bin/env node
/**
 * Vercel key mover: copies the settings in .env.local into the
 * boss-listers-mvp Vercel project (Production), without printing any value.
 *
 * Run it yourself with scripts/vercel-key-mover.cmd (double-click).
 * Values go from the file straight to the Vercel CLI over stdin; only
 * setting names and results are shown or logged.
 */
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const dotenv = require("dotenv");

const ROOT = path.resolve(__dirname, "..");
const ENV_FILE = path.join(ROOT, ".env.local");
const LOG_FILE = path.join(ROOT, "logs", "vercel-key-mover.log");
const PROJECT = process.env.VERCEL_PROJECT || "boss-listers-mvp";
const SCOPE_ARGS = process.env.VERCEL_SCOPE ? ["--scope", process.env.VERCEL_SCOPE] : [];
const PUBLIC_URL = process.env.VERCEL_PUBLIC_URL || "https://boss-listers-mvp.vercel.app";
const LOCAL_URL = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i;

// Settings Vercel sets itself, or that only make sense on the PC.
const SKIP_NAMES = new Set(["NODE_ENV", "PORT", "SEARXNG_URL"]);
const SKIP_PREFIXES = ["VERCEL_", "VERCEL"];

const isWin = process.platform === "win32";

function vercel(args, input) {
  return spawnSync(isWin ? "vercel.cmd" : "vercel", args, {
    cwd: ROOT,
    input,
    encoding: "utf8",
    shell: isWin,
    stdio: input === undefined ? "inherit" : ["pipe", "pipe", "pipe"],
  });
}

function shouldSkip(name) {
  if (SKIP_NAMES.has(name)) return "only used on the PC";
  if (SKIP_PREFIXES.some((p) => name.startsWith(p))) return "Vercel sets this itself";
  return null;
}

function prepareValue(name, value) {
  if (LOCAL_URL.test(value)) {
    return { value: value.replace(LOCAL_URL, PUBLIC_URL), note: "PC address changed to the Vercel address" };
  }
  return { value, note: "" };
}

function firstSafeLine(text, secret) {
  const line = String(text || "").split(/\r?\n/).find((l) => l.trim()) || "";
  return secret && line.includes(secret) ? "(error text hidden)" : line.slice(0, 160);
}

function main() {
  if (!fs.existsSync(ENV_FILE)) {
    console.error("No .env.local found at " + ENV_FILE);
    process.exit(1);
  }
  const settings = dotenv.parse(fs.readFileSync(ENV_FILE));
  const names = Object.keys(settings);
  console.log(`Found ${names.length} settings in .env.local.`);

  const who = vercel(["whoami"], "");
  if (who.status !== 0) {
    console.log("\nSign in to Vercel: a Vercel page will open, click Approve.\n");
    if (vercel(["login"]).status !== 0) {
      console.error("Vercel sign-in did not finish. Run me again.");
      process.exit(1);
    }
  }

  console.log(`\nLinking this folder to Vercel project ${PROJECT}...`);
  if (vercel(["link", "--yes", "--project", PROJECT, ...SCOPE_ARGS]).status !== 0) {
    console.error("Could not link to the Vercel project.");
    process.exit(1);
  }

  const results = [];
  for (const name of names) {
    const skip = shouldSkip(name);
    if (skip) {
      results.push({ name, status: "skipped", note: skip });
      continue;
    }
    const raw = settings[name];
    if (raw === "") {
      results.push({ name, status: "skipped", note: "empty" });
      continue;
    }
    const { value, note } = prepareValue(name, raw);
    const sensitivity = name.startsWith("NEXT_PUBLIC_") ? "--no-sensitive" : "--sensitive";
    const run = vercel(
      ["env", "add", name, "production", "--force", "--yes", sensitivity, ...SCOPE_ARGS],
      value
    );
    const ok = run.status === 0;
    results.push({
      name,
      status: ok ? "sent" : "failed",
      note: ok ? note : firstSafeLine(run.stderr || run.stdout, raw),
    });
    process.stdout.write(ok ? "." : "x");
  }

  const sent = results.filter((r) => r.status === "sent").length;
  const failed = results.filter((r) => r.status === "failed");
  const skipped = results.filter((r) => r.status === "skipped");
  const lines = [
    `Vercel key mover ${new Date().toISOString()} project=${PROJECT}`,
    `sent=${sent} failed=${failed.length} skipped=${skipped.length}`,
    ...results.map((r) => `${r.status.padEnd(7)} ${r.name}${r.note ? " - " + r.note : ""}`),
  ];
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  fs.writeFileSync(LOG_FILE, lines.join("\n") + "\n");

  console.log(`\n\nSent ${sent}, failed ${failed.length}, skipped ${skipped.length}.`);
  failed.forEach((r) => console.log(`  FAILED ${r.name}: ${r.note}`));
  console.log(`Names only were logged to ${LOG_FILE}. No values were shown or saved.`);
  process.exit(failed.length ? 2 : 0);
}

main();
