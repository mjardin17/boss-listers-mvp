// lib/postChecker/service.js
// Post checker orchestration: check what was posted, build the one-page report,
// and retry a dropped or rejected post, but only with the owner's explicit OK.
//
// Persistence, posting and trial accounting are injected (see routes), so the
// rules here are testable without a database or a live store.
//
// Hard rules:
//   * A scheduled run only checks. It never posts.
//   * A retry posts only for a store that is missing or failed, and only after
//     a fresh check, so a listing that is already there is never duplicated.
//   * A retry needs confirm === "PUBLISH_LIVE" (the owner's OK).
//   * Blocked items (listingGuards) and zero-price items never post.

const {
  STATES,
  STORES,
  FACEBOOK_MARKETPLACE,
  STORE_BY_PLATFORM,
  checkRecord,
  expectedVideoFor,
} = require("./checks");

const LIVE_CONFIRM = "PUBLISH_LIVE";
const RETRYABLE = new Set([STATES.MISSING, STATES.FAILED]);

class PostCheckError extends Error {
  constructor(statusCode, message, extra = {}) {
    super(message);
    this.statusCode = statusCode;
    Object.assign(this, extra);
  }
}

function rowFor(store, verdict, extra = {}) {
  return {
    store: store.id,
    label: store.label,
    state: verdict.state,
    detail: verdict.detail,
    videoState: verdict.videoState,
    ...extra,
  };
}

/** Saves one check and returns the report row for the store. */
async function checkAndSave(record, ctx, deps) {
  const verdict = await checkRecord(record, ctx);
  const checkedAt = new Date().toISOString();
  await deps.saveCheck({
    tenantId: ctx.tenantId,
    id: record.id,
    state: verdict.state,
    detail: verdict.detail,
    videoState: verdict.videoState,
    attempts: verdict.attempts || 0,
    checkedAt,
  });
  if (verdict.connectionIssue && deps.markHealth) {
    await deps.markHealth({ tenantId: ctx.tenantId, platform: record.marketplace, status: verdict.connectionIssue, code: "read_refused" });
  }
  if (verdict.state === STATES.UNVERIFIED && (verdict.attempts || 0) > 1) {
    console.warn(`[post-check] ${record.marketplace} still unverified after ${verdict.attempts} tries`);
  }
  return { verdict, checkedAt };
}

/**
 * Builds one SKU's report: a row for each of the eight stores (not_sent when
 * the product never went there) plus the Facebook Marketplace note.
 */
function buildSkuReport(sku, title, records, verdictsById) {
  const rows = STORES.map((store) => {
    const record = records.find((r) => r.marketplace === store.platform);
    if (!record) {
      return rowFor(store, { state: STATES.NOT_SENT, detail: "Not sent to this store.", videoState: "none_sent" });
    }
    const verdict = verdictsById.get(record.id) || {
      state: STATES.UNVERIFIED,
      detail: "Not checked yet.",
      videoState: "not_verifiable",
    };
    const retryable = RETRYABLE.has(verdict.state) && (store.checkable || verdict.state === STATES.FAILED);
    return rowFor(store, verdict, {
      listingUrl: record.listing_url || null,
      postedAt: record.posted_at || null,
      proofUrl: record.listing_url || null,
      canRetry: retryable,
      retryHint: retryable
        ? verdict.state === STATES.MISSING
          ? "This listing dropped off the store. A repost needs your OK."
          : "The store rejected this post. A repost needs your OK."
        : null,
    });
  });
  return {
    sku,
    title: title || null,
    stores: rows,
    facebookMarketplace: { store: FACEBOOK_MARKETPLACE.id, label: FACEBOOK_MARKETPLACE.label, state: STATES.NOT_CHECKABLE, detail: FACEBOOK_MARKETPLACE.reason },
  };
}

/** Checks every recorded post for the tenant (optionally one SKU) and reports. */
async function runPostCheck({ tenantId, sku }, deps) {
  const records = await deps.listRecords(tenantId, { sku });
  const ctx = { tenantId, fetch: deps.fetch, token: deps.token, connection: deps.connection, env: deps.env, sleep: deps.sleep };
  const verdictsById = new Map();
  for (const record of records) {
    const { verdict } = await checkAndSave(record, ctx, deps);
    verdictsById.set(record.id, verdict);
  }
  const bySku = new Map();
  for (const record of records) {
    if (!bySku.has(record.sku)) bySku.set(record.sku, { title: record.title, records: [] });
    bySku.get(record.sku).records.push(record);
  }
  const items = [];
  for (const [skuKey, group] of bySku.entries()) {
    const report = buildSkuReport(skuKey, group.title, group.records, verdictsById);
    if (deps.getFollower) {
      const follower = await deps.getFollower(tenantId, skuKey).catch(() => null);
      report.follower = follower ? { id: follower.id, state: follower.state, failedSteps: (follower.steps || []).filter((step) => step.status === "failed").length } : null;
    } else report.follower = null;
    items.push(report);
  }
  return { checkedAt: new Date().toISOString(), items };
}

/**
 * Scheduled pass: check only, never post. Returns counts, no tenant ids and
 * no store error text, so the cron response cannot leak anything.
 */
async function runScheduledChecks({ tenantIds }, deps) {
  const counts = { tenants: 0, checked: 0, byState: {}, followerPasses: 0 };
  for (const tenantId of tenantIds) {
    const report = await runPostCheck({ tenantId }, deps);
    counts.tenants += 1;
    if (deps.runFollowers) {
      try { await deps.runFollowers(tenantId); counts.followerPasses += 1; }
      catch (error) { console.error("[item-follower] scheduled pass failed:", error.message); }
    }
    for (const item of report.items) {
      for (const row of item.stores) {
        if (row.state === STATES.NOT_SENT) continue;
        counts.checked += 1;
        counts.byState[row.state] = (counts.byState[row.state] || 0) + 1;
      }
    }
  }
  return counts;
}

/**
 * One-tap retry for one store. Returns a row for the store after the repost
 * and a fresh check. Throws PostCheckError for every refusal.
 */
async function retryStore({ session, sku, storeId, confirm }, deps) {
  const store = STORES.find((s) => s.id === storeId);
  if (!store) throw new PostCheckError(400, "Unknown store.");
  if (confirm !== LIVE_CONFIRM) {
    throw new PostCheckError(400, "Reposting needs the owner's OK. Nothing was posted.");
  }
  const tenantId = session.tenantId;
  const records = await deps.listRecords(tenantId, { sku });
  const record = records.find((r) => r.marketplace === store.platform);
  if (!record) {
    throw new PostCheckError(409, `Nothing was recorded for ${store.label} on this item, so there is nothing to repost.`);
  }

  // Fresh check first: a listing that is already there must never be reposted.
  const ctx = { tenantId, fetch: deps.fetch, token: deps.token, connection: deps.connection, env: deps.env, sleep: deps.sleep };
  const { verdict } = await checkAndSave(record, ctx, deps);
  let state = verdict.state;
  if (!store.checkable) {
    // No read path: the only evidence we have is the last post attempt.
    state = record.status === "error" ? STATES.FAILED : STATES.NOT_CHECKABLE;
  }
  if (state === STATES.LANDED || state === STATES.DRAFT) {
    throw new PostCheckError(409, `${store.label} already has this item (${state}). Nothing was reposted.`, { state });
  }
  if (!RETRYABLE.has(state)) {
    throw new PostCheckError(
      409,
      `${store.label} could not be confirmed as missing or failed, so a repost could duplicate the listing. Nothing was reposted.`,
      { state }
    );
  }

  const product = await deps.getProduct(tenantId, sku);
  if (!product) throw new PostCheckError(404, "That item was not found.");
  try {
    deps.assertListable({ ...product, sku });
  } catch (err) {
    throw new PostCheckError(err.statusCode || 403, err.message);
  }
  if (!(Number(product.price) > 0)) {
    throw new PostCheckError(400, "Set a price greater than 0 before reposting live.");
  }

  // Trial check comes before the post so an exhausted trial posts nothing.
  await deps.trial.assertAvailable(session);

  const posted = await deps.poster.postToAllPlatforms(tenantId, product, [store.platform], { live: true });
  const result = posted[store.platform] || { success: false, error: "The store was not reached." };
  const videoUrl = expectedVideoFor(store.platform, deps.poster.collectMedia(product));
  const saved = await deps.recordOutcome({ tenantId, sku, marketplace: store.platform, result, videoUrl });
  const recordId = (saved && saved.id) || record.id;

  let trial = null;
  if (result.success) {
    trial = await deps.trial.record(session, sku);
    const fresh = { ...record, id: recordId, listing_id: result.listingId || null, listing_url: result.url || null, status: "posted", video_url: videoUrl, sku };
    const after = await checkAndSave(fresh, ctx, deps);
    return { ...rowFor(store, after.verdict), trial, reposted: true };
  }
  return {
    ...rowFor(store, { state: STATES.FAILED, detail: result.error || result.note || "The store did not accept the repost.", videoState: "not_verifiable" }),
    trial,
    reposted: false,
  };
}

module.exports = {
  LIVE_CONFIRM,
  checkAndSave,
  PostCheckError,
  buildSkuReport,
  runPostCheck,
  runScheduledChecks,
  retryStore,
  STORE_BY_PLATFORM,
};
