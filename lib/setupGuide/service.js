// lib/setupGuide/service.js
// Coordinates the Setup Guide: gathers real facts, runs the checks, saves
// progress memory, and answers help questions. API routes only call this file
// (AGENTS.md: API routes coordinate, domain helpers own the rules).

const { SETUP_STEPS, getStep } = require("./steps");
const { evaluateSteps, reconcileProgress } = require("./checks");
const { probeAllSites, SITE_DEFS } = require("./siteProbe");
const { defaultStore } = require("./setupStore");
const { answerHelpQuestion } = require("./helpChat");
const { readEmpireSetupChecks } = require("./empireChecks");
const { STOCK_SYNC_RUNNERS } = require("../stockSyncScheduler");
const { assertTrialAvailable, recordTrialAction } = require("../trial/trialGate");

function resolveDeps(deps = {}) {
  return {
    env: deps.env || process.env,
    store: deps.store || defaultStore,
    probeSites: deps.probeSites || ((session, env) => probeAllSites(session, { env })),
    readSetupChecks: deps.readSetupChecks || readEmpireSetupChecks,
    fetchImpl: deps.fetchImpl,
    trialStore: deps.trialStore,
    syncRunners: deps.syncRunners || STOCK_SYNC_RUNNERS,
    now: deps.now || (() => new Date().toISOString()),
  };
}

/** Facts from the real systems. Every read is tenant-scoped. */
async function gatherFacts(session, deps) {
  const { env, store, probeSites, readSetupChecks, now } = resolveDeps(deps);
  const tenantId = session.tenantId;
  const userId = session.userId;
  const [sites, autoSyncEnabled, lastSyncAt, hasManual, hasPublish, hasOrders, progress] = await Promise.all([
    probeSites(session, env),
    store.getAutoSyncEnabled(env, tenantId),
    store.getLastSuccessfulSyncAt(env, tenantId),
    store.hasManualProduct(env, tenantId),
    store.hasLivePublish(env, tenantId),
    store.hasOrders(env, tenantId),
    store.loadProgress(env, tenantId, userId),
  ]);
  const checkedAt = now();
  const setupChecks = await readSetupChecks(session, sites, { env, fetchImpl: deps?.fetchImpl, now: Date.parse(checkedAt) });
  const facts = {
    signedIn: Boolean(userId && tenantId),
    sites,
    setupChecks,
    autoSync: { enabled: autoSyncEnabled, lastSuccessfulSyncAt: lastSyncAt || null },
    listings: { hasManualProduct: hasManual, hasLivePublish: hasPublish },
    orders: { hasOrders },
    visits: { ordersViewedAt: (progress.see_sales && progress.see_sales.viewedAt) || null },
  };
  return { facts, progress, now: checkedAt };
}

function shapeStep(result) {
  const step = getStep(result.id);
  return {
    id: step.id,
    order: step.order,
    title: step.title,
    what: step.what,
    where: step.where,
    tap: step.tap,
    status: result.status,
    done: result.done,
    blockers: result.blockers,
    note: result.note,
    ...(result.checks ? { checks: result.checks } : {}),
  };
}

/**
 * The full guide state for the signed-in customer. Saves progress memory for
 * any step that just passed its check. Never marks a step done otherwise.
 */
async function getGuideState(session, deps) {
  const resolved = resolveDeps(deps);
  const { facts, progress, now } = await gatherFacts(session, resolved);
  const evaluated = evaluateSteps(facts);
  const changes = reconcileProgress(progress, evaluated, now);
  if (changes.length) {
    await resolved.store.saveProgress(resolved.env, session.tenantId, session.userId, changes);
  }
  return {
    steps: evaluated.steps.map((r) => shapeStep(r)),
    currentStepId: evaluated.currentStepId,
    completed: evaluated.completed,
    total: evaluated.total,
    sites: facts.sites.map((s) => ({
      id: s.id,
      label: s.label,
      status: s.status,
      detail: s.detail,
      syncCapable: Boolean(s.syncCapable),
    })),
    autoSync: facts.autoSync,
    helpAvailable: Boolean(resolved.env.OPENROUTER_API_KEY && String(resolved.env.OPENROUTER_API_KEY).trim()),
    serverTime: now,
  };
}

/** Turns the switch on or off. On requires a sync-capable site really connected. */
async function setAutoSync(session, enabled, deps) {
  const resolved = resolveDeps(deps);
  if (enabled) {
    const sites = await resolved.probeSites(session, resolved.env);
    const syncSite = sites.find((s) => s.syncCapable && s.status === "connected");
    if (!syncSite) {
      const err = new Error("Connect eBay or Shopify first. Stock sync works with those two today.");
      err.statusCode = 409;
      throw err;
    }
  }
  await resolved.store.setAutoSyncEnabled(resolved.env, session.tenantId, enabled);
  return getGuideState(session, resolved);
}

/**
 * "Run first sync" from the guide's auto-sync step. Runs the stock sync for
 * every connected site that has one (eBay, Shopify). A site counts only after
 * a live probe says it is connected. Each successful site run is one trial
 * action, checked before it starts and recorded after it succeeds. A site that
 * fails is reported and not charged; the others still run.
 */
async function runFirstSync(session, deps) {
  const resolved = resolveDeps(deps);
  const sites = await resolved.probeSites(session, resolved.env);
  const syncSites = sites.filter((s) => s.syncCapable && s.status === "connected");
  if (syncSites.length === 0) {
    const err = new Error("Connect eBay or Shopify first, then run the first sync.");
    err.statusCode = 409;
    throw err;
  }
  // The trial has its own store (plan and action count), passed separately.
  const trialDeps = { env: resolved.env, store: resolved.trialStore };
  const runners = resolved.syncRunners;

  const ranLabels = [];
  const failures = [];
  let created = 0;
  let updated = 0;
  let itemsSeen = 0;
  let trial = null;
  for (const site of syncSites) {
    // Throws TrialExhaustedError (402) when the next run would exceed the trial.
    await assertTrialAvailable(session, "sync", trialDeps);
    const runner = runners[site.id];
    if (!runner) continue;
    try {
      const run = await runner({ tenantId: session.tenantId, userId: session.userId, trigger: "manual", dryRun: false });
      trial = await recordTrialAction(session, "sync", site.id, trialDeps);
      ranLabels.push(site.label);
      created += run.created || 0;
      updated += run.updated || 0;
      itemsSeen += run.itemsSeen || 0;
    } catch (err) {
      failures.push({ site: site.label, error: err.message });
    }
  }

  if (ranLabels.length === 0) {
    const err = new Error(failures[0] ? `${failures[0].site}: ${failures[0].error}` : "The first sync didn't finish.");
    err.statusCode = 502;
    throw err;
  }
  const guide = await getGuideState(session, resolved);
  return {
    message: `Synced ${created} new and updated ${updated} existing products from ${ranLabels.join(" and ")}`,
    itemsSeen,
    created,
    updated,
    failures,
    trial,
    guide,
  };
}

/** Called by the Orders page when a customer opens it from the guide. */
async function recordOrdersViewed(session, deps) {
  const resolved = resolveDeps(deps);
  await resolved.store.recordOrdersViewed(resolved.env, session.tenantId, session.userId, resolved.now());
  return getGuideState(session, resolved);
}

/** Help chat. Context is the step plus its real status. Never secrets. */
async function answerHelp(session, { question, stepId }, deps) {
  const resolved = resolveDeps(deps);
  const state = await getGuideState(session, resolved);
  const step = stepId ? state.steps.find((s) => s.id === stepId) : state.steps.find((s) => s.id === state.currentStepId);
  const stepContext = step
    ? {
        title: step.title,
        what: step.what,
        tap: step.tap,
        where: step.where.label,
        status: step.done ? "done" : step.status === "needs_attention" ? "needs attention" : "not done yet",
        blockers: step.blockers.map((b) => b.message),
      }
    : null;
  return answerHelpQuestion({
    question,
    stepId: step ? step.id : null,
    stepContext,
    env: resolved.env,
    fetchImpl: resolved.fetchImpl,
  });
}

module.exports = {
  SETUP_STEPS,
  SITE_DEFS,
  gatherFacts,
  getGuideState,
  setAutoSync,
  runFirstSync,
  recordOrdersViewed,
  answerHelp,
};
