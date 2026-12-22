"use strict";
// lib/buddy/healthPass.js
// The Morning Run health pass: the same steps, guaranteed read-only.
//
// noWriteDb wraps the Supabase client so every write terminal (upsert,
// insert, update, delete, rpc) resolves with an empty success instead of
// touching the database, while reads pass through untouched. Chained writes
// (update(...).select(...)) keep working — the stub absorbs the rest of the
// chain. runHealthPass then executes each step with a per-step timeout and
// reports exactly one line per step: ran OK, skipped with reason, or crashed
// with the error.
const { STEP_ORDER } = require("../morningRun");

const WRITE_METHODS = new Set(["upsert", "insert", "update", "delete", "rpc"]);

/** A self-chaining, resolving stub standing in for a write. */
function writeStub() {
  const stub = Promise.resolve({ data: [], error: null });
  const stubProxy = new Proxy(stub, {
    get(target, prop) {
      if (prop === "then" || prop === "catch" || prop === "finally") return target[prop].bind(target);
      return () => stubProxy;
    },
  });
  return stubProxy;
}

/** Every write becomes a no-op; reads are untouched. */
function noWriteDb(db) {
  return new Proxy(db, {
    get(target, prop) {
      if (prop === "rpc") return () => writeStub();
      if (prop !== "from") {
        const value = target[prop];
        return typeof value === "function" ? value.bind(target) : value;
      }
      return (table) => {
        const builder = target.from(table);
        return new Proxy(builder, {
          get(source, key) {
            if (WRITE_METHODS.has(key)) return () => writeStub();
            const value = source[key];
            return typeof value === "function" ? value.bind(source) : value;
          },
        });
      };
    },
  });
}

function withTimeout(promise, timeoutMs, message) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
}

/**
 * Runs each step once, in order. A step that reports {status:"skipped"} is a
 * skip; anything thrown is a crash. One result per step, never a hang.
 */
async function runHealthPass({
  steps,
  order = STEP_ORDER,
  label = "Morning Run dry run",
  timeoutMs = 120000,
} = {}) {
  const results = [];
  for (const id of order) {
    const execute = steps && steps[id];
    if (typeof execute !== "function") {
      results.push({ id, outcome: "skipped", reason: "Step is not configured." });
      continue;
    }
    try {
      const result = await withTimeout(
        Promise.resolve(execute({})),
        timeoutMs,
        `${id} timed out after ${Math.round(timeoutMs / 1000)}s`,
      );
      if (result && result.status === "skipped")
        results.push({ id, outcome: "skipped", reason: String(result.detail || "skipped").slice(0, 240) });
      else results.push({ id, outcome: "ok", detail: String(result?.detail || "").slice(0, 240) });
    } catch (error) {
      results.push({ id, outcome: "crashed", error: String(error?.message || error).slice(0, 240) });
    }
  }
  return {
    label,
    steps: results,
    counts: {
      ok: results.filter((r) => r.outcome === "ok").length,
      skipped: results.filter((r) => r.outcome === "skipped").length,
      crashed: results.filter((r) => r.outcome === "crashed").length,
    },
  };
}

/** One plain line per step, exactly the shapes the health pass promises. */
function healthPassLines(report) {
  const lines = (report.steps || []).map((step) => {
    if (step.outcome === "ok") return `ran OK  ${step.id} — ${step.detail || "no detail"}`;
    if (step.outcome === "skipped") return `skipped ${step.id} — ${step.reason}`;
    return `CRASHED ${step.id} — ${step.error}`;
  });
  const { ok = 0, skipped = 0, crashed = 0 } = report.counts || {};
  lines.unshift(`${report.label}: ${ok} ran OK, ${skipped} skipped, ${crashed} crashed`);
  return lines;
}

/** Config the pass cannot run without, each with the plain why. */
const REQUIRED_ENV = [
  {
    key: "SUPABASE_URL",
    why: "the database address — every step reads stock, orders and reports through it",
  },
  {
    key: "SUPABASE_SERVICE_ROLE_KEY",
    why: "the server-side database key — without it nothing can read the tenant's data",
  },
  {
    key: "PLATFORM_OWNER_TENANT_ID",
    why: "identifies the owner tenant — every step reads that tenant's rows",
  },
];

module.exports = { REQUIRED_ENV, healthPassLines, noWriteDb, runHealthPass, withTimeout };
