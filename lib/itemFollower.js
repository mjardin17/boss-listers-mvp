const { withRetry, isTransientError } = require("./retry");

const STORES = Object.freeze([
  ["ebay", "eBay"], ["etsy", "Etsy"], ["amazon", "Amazon"],
  ["tiktok", "TikTok Shop"], ["bonanza", "Bonanza"], ["shopify", "Shopify"], ["whatnot", "Whatnot"],
]);
const SOCIALS = Object.freeze([
  ["facebook", "Facebook Page"], ["instagram", "Instagram"], ["youtube", "YouTube Shorts"],
  ["tiktok", "TikTok video"], ["pinterest", "Pinterest"], ["threads", "Threads"], ["twitter", "X"],
]);
const TERMINAL_STEP_STATES = new Set(["done", "not_connected"]);
const MAX_ATTEMPTS = 3;
const LIVE_CONFIRM = "PUBLISH_LIVE";

function step(key, label, group, connected) {
  return { key, label, group, status: connected ? "waiting" : "not_connected", attempts: 0, detail: connected ? "Waiting for the approved follower pass." : "No connected account was found.", url: null, updatedAt: new Date().toISOString() };
}
function initialSteps() {
  return [
    ...STORES.map(([key, label]) => step(`store:${key}`, label, "store", false)),
    step("commercial", "Commercial video", "video", true),
    ...SOCIALS.map(([key, label]) => step(`social:${key}`, label, "social", false)),
    step("shopping_feed", "Google Shopping feed", "feed", true),
  ];
}
function isSold(product, records = []) {
  return Number(product?.quantity) <= 0 || ["sold", "sold_out"].includes(String(product?.status || "").toLowerCase()) || records.some((record) => record.status === "sold");
}
function followerState(steps) {
  return (steps || []).every((entry) => TERMINAL_STEP_STATES.has(entry.status)) ? "complete" : "active";
}
function copyStepResult(current, outcome) {
  const status = ["done", "waiting", "failed", "not_connected"].includes(outcome?.status) ? outcome.status : "failed";
  return {
    ...current,
    status,
    detail: String(outcome?.detail || (status === "done" ? "Verified." : "The step did not complete.")),
    url: typeof outcome?.url === "string" ? outcome.url : current.url || null,
    remoteId: typeof outcome?.remoteId === "string" ? outcome.remoteId : current.remoteId || null,
    updatedAt: new Date().toISOString(),
  };
}
function isOwnerApproval(value) { return value === LIVE_CONFIRM; }
function publicFollower(row) {
  if (!row) return null;
  const { tenant_id, approved_by, product_id, products, ...visible } = row;
  return { ...visible, title: products?.title || row.title || row.sku, product: products ? {
    title: products.title, price: products.price, quantity: products.quantity, status: products.status,
    image_url: products.image_url || null,
  } : undefined };
}

async function configureConnections(follower, deps) {
  const [storeConnections, socialConnections] = await Promise.all([
    deps.listStoreConnections(follower.tenant_id),
    deps.listSocialConnections(follower.owner_user_id || follower.approved_by, follower.tenant_id),
  ]);
  const storeSet = new Set((storeConnections || []).filter((x) => x.status === "connected").map((x) => x.marketplace));
  const socialSet = new Set((socialConnections || []).map((x) => x.platform));
  return (follower.steps || initialSteps()).map((entry) => {
    if (entry.key.startsWith("store:")) {
      const platform = entry.key.slice(6);
      if (entry.status === "done") return entry;
      const recordExists = (follower.records || []).some((r) => r.marketplace === platform);
      if (storeSet.has(platform) || recordExists) return { ...entry, status: "waiting", detail: entry.detail || "Connected; waiting for verification." };
      return copyStepResult(entry, { status: "not_connected", detail: "This store is not connected for this workspace." });
    }
    if (entry.key.startsWith("social:")) {
      const platform = entry.key.slice(7);
      if (entry.status === "done") return entry;
      if (socialSet.has(platform)) return { ...entry, status: "waiting", detail: "Connected; waiting for the approved social post." };
      return copyStepResult(entry, { status: "not_connected", detail: "This social account is not connected." });
    }
    return entry;
  });
}

/**
 * Processes one durable follower. All publishing work is reachable only from
 * a row created after confirmLive=PUBLISH_LIVE. The existing retry helper is
 * used for up to three attempts; failed rows then wait for one explicit retry.
 */
async function runItemFollower(followerId, deps, { onlyStep = null, retryApproval = null } = {}) {
  let follower = await deps.getFollower(followerId);
  if (!follower) return null;
  if (follower.state === "stopped" || follower.state === "complete") return publicFollower(follower);
  if (follower.approval_scope !== "all_connected" || !follower.approved_at) throw new Error("Follower has no saved owner approval; no posting was attempted.");
  const product = await deps.getProduct(follower.tenant_id, follower.sku);
  const records = await deps.listRecords(follower.tenant_id, follower.sku);
  if (!product) return publicFollower(await deps.saveFollower(follower.id, { state: "stopped", stop_reason: "item_missing", last_checked_at: new Date().toISOString() }));
  if (isSold(product, records)) return publicFollower(await deps.saveFollower(follower.id, { state: "stopped", stop_reason: "item_sold", last_checked_at: new Date().toISOString() }));

  follower.records = records;
  let steps = await configureConnections(follower, deps);
  const alertAlreadySent = Boolean(follower.alert_sent_at);
  let alertSentAt = follower.alert_sent_at || null;
  const candidates = steps.filter((entry) => (!onlyStep || entry.key === onlyStep) && (entry.status === "waiting" || (onlyStep && entry.status === "posting")) && (entry.key !== "social:pinterest" || entry.boardId));
  for (const current of candidates) {
    let outcome;
    let attempts = 0;
    try {
      outcome = await withRetry(async (attempt) => {
        attempts = attempt;
        const result = await deps.processStep({ follower, product, records, step: current, attempt });
        if (result?.status === "done" || result?.status === "not_connected") return result;
        const err = new Error(result?.detail || "Step is not complete yet.");
        err.statusCode = result?.statusCode;
        throw err;
      }, { sleep: deps.sleep, attempts: MAX_ATTEMPTS, onRetry: deps.onRetry, shouldRetry: isTransientError });
      steps = steps.map((entry) => entry.key === current.key ? { ...copyStepResult(entry, outcome), attempts: entry.attempts + attempts } : entry);
    } catch (error) {
      const retryCount = Number(error?.attempts || attempts || MAX_ATTEMPTS);
      steps = steps.map((entry) => entry.key === current.key ? { ...copyStepResult(entry, { status: "failed", detail: error?.message || "Step failed after three attempts." }), attempts: entry.attempts + retryCount } : entry);
      if (!alertSentAt) alertSentAt = new Date().toISOString();
    }
    // Commit each result immediately so a later unrelated step failure does
    // not replay an already-published social post or store listing.
    follower = await deps.saveFollower(follower.id, {
      steps,
      state: followerState(steps),
      alert_sent_at: alertSentAt,
      last_checked_at: new Date().toISOString(),
    });
  }
  const nextState = followerState(steps);
  follower = await deps.saveFollower(follower.id, {
    steps,
    state: nextState,
    stop_reason: null,
    alert_sent_at: alertSentAt,
    last_checked_at: new Date().toISOString(),
  });
  return { ...publicFollower(follower), alert: alertSentAt && !alertAlreadySent ? {
    title: "One plain Item Follower alert",
    message: "One or more approved steps failed after three attempts. Review the exact error and tap Retry to approve another run.",
  } : null };
}

async function runItemFollowers(deps, { limit = 50 } = {}) {
  const followers = await deps.listActiveFollowers(limit);
  const counts = { checked: 0, complete: 0, stopped: 0, failed: 0, alerts: 0 };
  for (const row of followers || []) {
    try {
      const result = await runItemFollower(row.id, deps);
      counts.checked += 1;
      if (result?.state === "complete") counts.complete += 1;
      if (result?.state === "stopped") counts.stopped += 1;
      if ((result?.steps || []).some((entry) => entry.status === "failed")) counts.failed += 1;
      if (result?.alert) counts.alerts += 1;
    } catch (error) {
      counts.failed += 1;
      if (deps.onFollowerError) deps.onFollowerError(row.id, error);
    }
  }
  return counts;
}

async function stopSoldFollowers(deps, { limit = 200 } = {}) {
  const followers = await deps.listActiveFollowers(limit);
  let stopped = 0;
  for (const follower of followers || []) {
    const [product, records] = await Promise.all([
      deps.getProduct(follower.tenant_id, follower.sku),
      deps.listRecords(follower.tenant_id, follower.sku),
    ]);
    const reason = !product ? "item_missing" : isSold(product, records) ? "item_sold" : null;
    if (!reason) continue;
    await deps.saveFollower(follower.id, { state: "stopped", stop_reason: reason, last_checked_at: new Date().toISOString() });
    stopped += 1;
  }
  return { checked: (followers || []).length, stopped };
}

async function retryFollowerStep({ followerId, stepKey, confirm, requestUserId }, deps) {
  if (!isOwnerApproval(confirm)) throw Object.assign(new Error("The owner's approval is required. Nothing was posted."), { statusCode: 400 });
  const follower = await deps.getFollower(followerId);
  if (!follower) throw Object.assign(new Error("Follower not found."), { statusCode: 404 });
  if (!follower.approved_at || follower.approval_scope !== "all_connected" || String(follower.approved_by) !== String(requestUserId || "")) throw Object.assign(new Error("Only the owner who approved this follower can retry it."), { statusCode: 403 });
  const target = (follower.steps || []).find((entry) => entry.key === stepKey);
  if (!target || target.status !== "failed") throw Object.assign(new Error("Only a failed step can be retried."), { statusCode: 409 });
  if (follower.state === "stopped") throw Object.assign(new Error("This item has sold or stopped; no retry is allowed."), { statusCode: 409 });
  const steps = follower.steps.map((entry) => entry.key === stepKey ? { ...entry, status: "waiting", attempts: 0, detail: "Owner approved a retry. Checking again before any publish." } : entry);
  await deps.saveFollower(followerId, { steps, state: "active", alert_sent_at: null, stop_reason: null });
  return runItemFollower(followerId, deps, { onlyStep: stepKey, retryApproval: confirm });
}

module.exports = { STORES, SOCIALS, MAX_ATTEMPTS, LIVE_CONFIRM, initialSteps, isSold, followerState, copyStepResult, isOwnerApproval, publicFollower, runItemFollower, runItemFollowers, stopSoldFollowers, retryFollowerStep };
