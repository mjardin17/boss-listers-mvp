// lib/setupGuide/service.js
// Coordinates the Setup Guide: gathers real facts, runs the checks, saves
// progress memory, and answers help questions. API routes only call this file
// (AGENTS.md: API routes coordinate, domain helpers own the rules).

const { SETUP_STEPS, getStep } = require("./steps");
const { evaluateSteps, reconcileProgress } = require("./checks");
const { probeAllSites, SITE_DEFS } = require("./siteProbe");
const { defaultStore } = require("./setupStore");
const { answerHelpQuestion } = require("./helpChat");
const { runEbayInventorySync } = require("../inventorySyncService");
const { assertTrialAvailable, recordTrialAction } = require("../trial/trialGate");

function resolveDeps(deps = {}) {
  return {
    env: deps.env || process.env,
    store: deps.store || defaultStore,
    probeSites: deps.probeSites || ((session, env) => probeAllSites(session, { env })),
    fetchImpl: deps.fetchImpl,
    trialStore: deps.trialStore,
    runSync: deps.runSync || runEbayInventorySync,
    now: deps.now || (() => new Date().toISOString()),
  };
}

/** Facts from the real systems. Every read is tenant-scoped. */
async function gatherFacts(session, deps) {
  const { env, store, probeSites, now } = resolveDeps(deps);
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
  const facts = {
    signedIn: Boolean(userId && tenantId),
    sites,
    autoSync: { enabled: autoSyncEnabled, lastSuccessfulSyncAt: lastSyncAt || null },
    listings: { hasManualProduct: hasManual, hasLivePublish: hasPublish },
    orders: { hasOrders },
    visits: { ordersViewedAt: (progress.see_sales && progress.see_sales.viewedAt) || null },
  };
  return { facts, progress, now: now() };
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
      const err = new Error("Connect eBay first. Stock sync works with eBay today.");
      err.statusCode = 409;
      throw err;
    }
  }
  await resolved.store.setAutoSyncEnabled(resolved.env, session.tenantId, enabled);
  return getGuideState(session, resolved);
}

/**
 * "Sync now" from the guide's auto-sync step. Refuses unless eBay is really
 * connected (live probe), then runs the same sync engine as the inventory
 * page. The trial is checked first and charged only after the sync succeeds.
 */
async function runFirstSync(session, deps) {
  const resolved = resolveDeps(deps);
  const sites = await resolved.probeSites(session, resolved.env);
  const ebay = sites.find((s) => s.id === "ebay");
  if (!ebay || ebay.status !== "connected") {
    const err = new Error("Connect eBay first, then run the first sync.");
    err.statusCode = 409;
    throw err;
  }
  // The trial has its own store (plan and action count), passed separately.
  const trialDeps = { env: resolved.env, store: resolved.trialStore };
  await assertTrialAvailable(session, "sync", trialDeps);
  const run = await resolved.runSync({
    tenantId: session.tenantId,
    userId: session.userId,
    trigger: "manual",
    dryRun: false,
  });
  const trial = await recordTrialAction(session, "sync", "ebay", trialDeps);
  const { syncResult } = run;
  const guide = await getGuideState(session, resolved);
  return {
    message: `Synced ${syncResult.created} new and updated ${syncResult.updated} existing products`,
    itemsSeen: run.itemsSeen,
    created: syncResult.created,
    updated: syncResult.updated,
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
