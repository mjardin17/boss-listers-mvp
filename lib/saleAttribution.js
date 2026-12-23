"use strict";
const DAY = 86400000;

function orderUtm(order) {
  const raw = order?.raw_data || {};
  const source =
    order?.utm_source ||
    raw.utm_source ||
    raw.source ||
    raw.custom_fields?.utm_source ||
    raw.checkout?.utm_source ||
    null;
  const medium =
    order?.utm_medium ||
    raw.utm_medium ||
    raw.custom_fields?.utm_medium ||
    raw.checkout?.utm_medium ||
    null;
  const campaign =
    order?.utm_campaign ||
    raw.utm_campaign ||
    raw.custom_fields?.utm_campaign ||
    raw.checkout?.utm_campaign ||
    null;
  if (!source && !campaign) return null;
  return {
    source: source ? String(source) : null,
    medium: medium ? String(medium) : null,
    campaign: campaign ? String(campaign) : null,
  };
}

function orderRef(order) {
  const raw = order?.raw_data || {};
  const candidate =
    order?.ads_ref ||
    order?.video_ref ||
    raw.ref ||
    raw.video_ref ||
    raw.custom_fields?.ref ||
    raw.checkout?.ref ||
    null;
  return candidate ? String(candidate).trim() : null;
}

function isVideoDraftRecord(entry) {
  if (!entry || typeof entry !== "object") return false;
  return Boolean(entry.trackedLink || entry.format || Array.isArray(entry.items));
}

function normText(v) {
  return String(v || "").trim().toLowerCase();
}

function draftTimestamp(draft) {
  return draft?.publishedAt || draft?.postedAt || draft?.createdAt || null;
}

function matchVideoDraftByTracked(explicit, ref, drafts) {
  if (!drafts.length) return null;
  const campaign = explicit?.campaign ? String(explicit.campaign).trim() : "";
  const cleanRef = ref ? String(ref).trim() : "";
  for (const draft of drafts) {
    if (!draft?.id) continue;
    if (campaign && draft.id === campaign) return draft;
    const linkRef = draft.trackedLink?.ref || draft.trackedLink?.code || "";
    if (cleanRef && linkRef && cleanRef === linkRef) return draft;
  }
  return null;
}

function matchVideoDraftItems(draft, orderItems) {
  const draftItems = Array.isArray(draft?.items) ? draft.items : [];
  if (!draftItems.length || !orderItems.length) return null;
  const orderSkus = new Set(orderItems.map((i) => normText(i.sku || i.product_sku)).filter(Boolean));
  const orderIds = new Set(orderItems.map((i) => normText(i.product_id || i.item_id || i.id)).filter(Boolean));
  const orderTitles = new Set(orderItems.map((i) => normText(i.title || i.product_title)).filter(Boolean));
  for (const it of draftItems) {
    const sku = normText(it?.sku);
    if (sku && orderSkus.has(sku)) return { sku: it.sku, itemId: it.id || null };
    const id = normText(it?.id);
    if (id && (orderIds.has(id) || orderSkus.has(id))) return { sku: it.sku || it.id, itemId: it.id };
    const title = normText(it?.title);
    if (title && title.length >= 4 && orderTitles.has(title)) return { sku: it.sku || null, itemId: it.id || null, title: it.title };
  }
  return null;
}

/**
 * Attribute a sale to a video draft or social promotion.
 * 1. Explicit UTM or video ref matching a draft (or explicit video UTM) -> confidence: "tracked".
 * 2. Legacy explicit UTM -> confidence: "tracked" (backwards-compatible shape).
 * 3. Same item + sold within 7 days after posting -> confidence: "inferred".
 */
function attributeSale(order, promotions = [], options = {}) {
  const list = Array.isArray(promotions) ? promotions : [];
  const drafts = [
    ...(Array.isArray(options?.drafts) ? options.drafts : []),
    ...list.filter(isVideoDraftRecord),
  ];
  const explicit = orderUtm(order);
  const ref = orderRef(order);

  // 1. Tracked match against an exact video draft (by utm_campaign = draft.id or video ref)
  const matchedDraft = matchVideoDraftByTracked(explicit, ref, drafts);
  if (matchedDraft) {
    return {
      type: "video_tracked",
      source: explicit?.source || matchedDraft.channel?.name || matchedDraft.trackedLink?.utm?.source || "video",
      medium: explicit?.medium || "video",
      campaign: matchedDraft.id,
      draftId: matchedDraft.id,
      channel: matchedDraft.channel?.name || explicit?.source || null,
      ref: ref || matchedDraft.trackedLink?.ref || null,
      postedAt: draftTimestamp(matchedDraft),
      confidence: "tracked",
    };
  }

  // 2. Explicit video UTM even when the draft object wasn't passed in
  if (explicit && normText(explicit.medium) === "video" && explicit.campaign) {
    return {
      type: "video_tracked",
      source: explicit.source || "video",
      medium: "video",
      campaign: explicit.campaign,
      draftId: explicit.campaign,
      channel: explicit.source || null,
      ...(ref ? { ref } : {}),
      confidence: "tracked",
    };
  }

  // 3. Explicit non-video UTM (existing behavior preserved, with confidence: "tracked")
  if (explicit && explicit.source) {
    const legacyRef = order?.ads_ref || order?.raw_data?.ref;
    return {
      type: "utm",
      ...explicit,
      ...(/^[a-f0-9]{20}$/i.test(legacyRef) ? { ref: legacyRef } : {}),
      confidence: "tracked",
    };
  }

  // 4. Inferred item + 7-day window match
  const items = order?.order_items || [];
  const skuSet = new Set(items.map((i) => normText(i.sku || i.product_sku)).filter(Boolean));
  const soldAt = Date.parse(order?.sold_at || "");
  if (!Number.isFinite(soldAt)) return null;

  const promoCandidates = list
    .filter((p) => !isVideoDraftRecord(p))
    .filter((p) => p.status === "success" || p.status === "partial")
    .filter((p) => p.sku && skuSet.has(normText(p.sku)))
    .map((p) => ({
      kind: "promo",
      postedMs: Date.parse(p.created_at || p.run_date || ""),
      record: p,
    }))
    .filter((c) => Number.isFinite(c.postedMs) && soldAt >= c.postedMs && soldAt - c.postedMs <= 7 * DAY);

  const draftCandidates = drafts
    .filter((d) => d.status !== "failed")
    .map((d) => {
      const matched = matchVideoDraftItems(d, items);
      if (!matched) return null;
      const postedAt = draftTimestamp(d);
      const postedMs = Date.parse(postedAt || "");
      if (!Number.isFinite(postedMs) || soldAt < postedMs || soldAt - postedMs > 7 * DAY) return null;
      return { kind: "draft", postedMs, postedAt, record: d, matched };
    })
    .filter(Boolean);

  const allCandidates = [...promoCandidates, ...draftCandidates].sort((a, b) => b.postedMs - a.postedMs);
  if (!allCandidates.length) return null;

  const best = allCandidates[0];
  if (best.kind === "draft") {
    const d = best.record;
    return {
      type: "video_item_time_match",
      source: d.channel?.name || "video",
      medium: "video",
      campaign: d.id,
      draftId: d.id,
      channel: d.channel?.name || null,
      sku: best.matched.sku || null,
      postId: d.id,
      postedAt: best.postedAt,
      confidence: "inferred",
    };
  }

  const p = best.record;
  return {
    type: "sku_time_match",
    source: p.kind === "tiktok_short" ? "tiktok" : "social",
    campaign: p.kind,
    sku: p.sku,
    postId: p.id,
    postedAt: p.created_at || p.run_date,
    confidence: "inferred",
  };
}

module.exports = { attributeSale, orderUtm, orderRef };

