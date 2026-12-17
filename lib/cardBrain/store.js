"use strict";

// Owner-scoped storage for CARD BRAIN.
// Mirrors lib/cardIntel/store.js and lib/cardVault.js:
// - Uses Supabase PostgREST with the authenticated owner's JWT so RLS (user_id = auth.uid())
//   prevents any other user from reading or modifying a memory.
// - When the additive migration (202612170003_card_brain.sql) is not applied yet, returns a
//   clear `{ migrationRequired: true, message }` and falls back cleanly to an owner-scoped
//   local JSON file on this PC (data/card-brain/owners/<sha256(userId)>/brain.json) so local
//   work stays private to that signed-in owner and never leaks across users.
// - Supports an in-memory owner-scoped store (`memory`) for fast unit tests.

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const MIGRATION_FILE = "supabase/migrations/202612170003_card_brain.sql";
const MIGRATION_MESSAGE = `Card Brain database tables are not set up yet. Apply ${MIGRATION_FILE} in Supabase when you are ready for cloud sync.`;

function supabaseConfig(env = process.env) {
  const url = String(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const anonKey = env.SUPABASE_ANON_KEY || env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

function isMissingTableError(status, bodyText) {
  const txt = String(bodyText || "");
  return status === 404 || /42P01|PGRST205|does not exist|schema cache/i.test(txt);
}

function emptyOwnerBucket() {
  return {
    corrections: [],
    confidencePolicy: null,
    watchlist: [],
    priceHistory: [],
    results: [],
    ruleSuggestions: [],
    evalRuns: [],
    setCheck: null,
  };
}

function ownerLocalPath(userId, localRoot = path.join(process.cwd(), "data", "card-brain", "owners")) {
  const hash = crypto.createHash("sha256").update(String(userId)).digest("hex").slice(0, 32);
  return path.join(localRoot, hash, "brain.json");
}

function readLocalOwnerFile(filePath, ownerId) {
  try {
    if (!fs.existsSync(filePath)) return emptyOwnerBucket();
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!raw || raw.ownerId !== ownerId) return emptyOwnerBucket();
    return { ...emptyOwnerBucket(), ...raw.data };
  } catch {
    return emptyOwnerBucket();
  }
}

function writeLocalOwnerFile(filePath, ownerId, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ownerId, updatedAt: new Date().toISOString(), data }, null, 2), "utf8");
  fs.renameSync(tmp, filePath);
}

function createMemoryBackedOps(getBucket, saveBucket, ownerId, extraFlags = {}) {
  const ok = (payload) => ({ ok: true, migrationRequired: false, ...extraFlags, ...payload });
  const ownOnly = (rows) => (Array.isArray(rows) ? rows.filter((r) => r && r.user_id === ownerId) : []);

  return {
    async listCorrections({ includeUndone = false } = {}) {
      const b = getBucket();
      const rows = ownOnly(b.corrections)
        .filter((r) => includeUndone || !r.undone_at)
        .sort((a, bRow) => String(bRow.created_at).localeCompare(String(a.created_at)));
      return ok({ corrections: structuredClone(rows) });
    },
    async saveCorrection(entry) {
      if (!entry || entry.source !== "owner_confirmed") {
        throw new Error("Only owner-confirmed answers can be saved to Card Brain.");
      }
      const b = getBucket();
      const row = {
        id: entry.id || `cbr-${crypto.randomUUID()}`,
        user_id: ownerId,
        card_id: entry.cardId ?? entry.card_id ?? null,
        catalog_id: entry.catalogId ?? entry.catalog_id ?? null,
        source: "owner_confirmed",
        was_right: Boolean(entry.wasRight ?? entry.was_right),
        reader_used: entry.readerUsed ?? entry.reader_used ?? null,
        initial_confidence: entry.initialConfidence ?? entry.initial_confidence ?? null,
        set_age_bucket: entry.setAgeBucket ?? entry.set_age_bucket ?? null,
        finish: entry.finish ?? null,
        photo_quality: entry.photoQuality ?? entry.photo_quality ?? null,
        read_snapshot: structuredClone(entry.readSnapshot ?? entry.read_snapshot ?? {}),
        confirmed_snapshot: structuredClone(entry.confirmedSnapshot ?? entry.confirmed_snapshot ?? {}),
        wrong_fields: Array.isArray(entry.wrongFields ?? entry.wrong_fields) ? [...(entry.wrongFields ?? entry.wrong_fields)] : [],
        photo_fingerprint: Array.isArray(entry.photoFingerprint ?? entry.photo_fingerprint) ? [...(entry.photoFingerprint ?? entry.photo_fingerprint)] : null,
        photo_sha256: entry.photoSha256 ?? entry.photo_sha256 ?? null,
        split: entry.split === "eval" ? "eval" : "train",
        undone_at: entry.undoneAt ?? entry.undone_at ?? null,
        created_at: entry.createdAt ?? entry.created_at ?? new Date().toISOString(),
      };
      b.corrections = [row, ...b.corrections.filter((r) => !(r.user_id === ownerId && r.id === row.id))];
      saveBucket(b);
      return ok({ correction: structuredClone(row) });
    },
    async undoCorrection(id, undoneAt = new Date().toISOString()) {
      const b = getBucket();
      const idx = b.corrections.findIndex((r) => r.user_id === ownerId && r.id === String(id));
      if (idx < 0) return { ok: false, notFound: true, correction: null };
      b.corrections[idx] = { ...b.corrections[idx], undone_at: undoneAt };
      saveBucket(b);
      return ok({ correction: structuredClone(b.corrections[idx]) });
    },
    async deleteCorrection(id) {
      const b = getBucket();
      const before = b.corrections.length;
      b.corrections = b.corrections.filter((r) => !(r.user_id === ownerId && r.id === String(id)));
      if (b.corrections.length === before) return { ok: false, notFound: true };
      saveBucket(b);
      return ok({ deleted: true });
    },

    async getConfidencePolicy() {
      const b = getBucket();
      const rec = b.confidencePolicy && b.confidencePolicy.user_id === ownerId ? b.confidencePolicy : null;
      return ok({
        policy: rec ? structuredClone(rec.policy) : null,
        pendingLoosen: rec ? structuredClone(rec.pending_loosen || null) : null,
        updatedAt: rec?.updated_at || null,
      });
    },
    async saveConfidencePolicy({ policy, pendingLoosen = null }) {
      const b = getBucket();
      b.confidencePolicy = {
        user_id: ownerId,
        policy: structuredClone(policy || {}),
        pending_loosen: pendingLoosen ? structuredClone(pendingLoosen) : null,
        updated_at: new Date().toISOString(),
      };
      saveBucket(b);
      return ok({
        policy: structuredClone(b.confidencePolicy.policy),
        pendingLoosen: structuredClone(b.confidencePolicy.pending_loosen),
      });
    },

    async listWatchlist() {
      const b = getBucket();
      return ok({ watchlist: structuredClone(ownOnly(b.watchlist)) });
    },
    async addWatchlistItem(item) {
      const b = getBucket();
      const cardKey = String(item.cardKey || item.card_key || "").trim();
      if (!cardKey) throw new Error("A card key is required for the watch list.");
      const row = {
        id: item.id || `cbw-${crypto.randomUUID()}`,
        user_id: ownerId,
        card_key: cardKey,
        product_id: item.productId ?? item.product_id ?? null,
        sub_type_name: item.subTypeName ?? item.sub_type_name ?? null,
        name: String(item.name || cardKey).slice(0, 160),
        set_name: item.setName ?? item.set_name ?? null,
        card_number: item.cardNumber ?? item.card_number ?? null,
        created_at: item.createdAt ?? new Date().toISOString(),
      };
      b.watchlist = [row, ...b.watchlist.filter((r) => !(r.user_id === ownerId && r.card_key === cardKey))];
      saveBucket(b);
      return ok({ item: structuredClone(row) });
    },
    async removeWatchlistItem(cardKey) {
      const b = getBucket();
      b.watchlist = b.watchlist.filter((r) => !(r.user_id === ownerId && r.card_key === String(cardKey)));
      saveBucket(b);
      return ok({ removed: true });
    },

    async listPriceHistory({ cardKey = null, sinceDate = null } = {}) {
      const b = getBucket();
      const rows = ownOnly(b.priceHistory)
        .filter((r) => (!cardKey || r.card_key === String(cardKey)) && (!sinceDate || String(r.snapshot_date) >= String(sinceDate)))
        .sort((a, bRow) => String(a.snapshot_date).localeCompare(String(bRow.snapshot_date)));
      return ok({ rows: structuredClone(rows) });
    },
    async upsertPriceHistory(records = []) {
      const b = getBucket();
      const byKey = new Map(b.priceHistory.map((r) => [`${r.user_id}\u0000${r.card_key}\u0000${r.snapshot_date}`, r]));
      for (const rec of records) {
        const cardKey = String(rec.cardKey ?? rec.card_key ?? "").trim();
        const day = String(rec.snapshotDate ?? rec.snapshot_date ?? "").slice(0, 10);
        if (!cardKey || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
        const row = {
          user_id: ownerId,
          card_key: cardKey,
          snapshot_date: day,
          product_id: rec.productId ?? rec.product_id ?? null,
          sub_type_name: rec.subTypeName ?? rec.sub_type_name ?? null,
          market_price: rec.marketPrice === undefined ? (rec.market_price ?? null) : rec.marketPrice,
          low_price: rec.lowPrice === undefined ? (rec.low_price ?? null) : rec.lowPrice,
          source: String(rec.source || "tcgcsv"),
          captured_at: rec.capturedAt ?? rec.captured_at ?? new Date().toISOString(),
        };
        byKey.set(`${ownerId}\u0000${cardKey}\u0000${day}`, row);
      }
      b.priceHistory = [...byKey.values()];
      saveBucket(b);
      return ok({ count: records.length });
    },

    async listResults() {
      const b = getBucket();
      const rows = ownOnly(b.results).sort((a, bRow) => String(bRow.created_at).localeCompare(String(a.created_at)));
      return ok({ results: structuredClone(rows) });
    },
    async saveResult(entry) {
      const b = getBucket();
      const now = new Date().toISOString();
      const row = {
        id: entry.id || `cbres-${crypto.randomUUID()}`,
        user_id: ownerId,
        offer_id: entry.offerId ?? entry.offer_id ?? null,
        card_key: String(entry.cardKey ?? entry.card_key ?? ""),
        card_title: entry.cardTitle ?? entry.card_title ?? null,
        condition: entry.condition ?? null,
        offer_status: entry.offerStatus ?? entry.offer_status ?? "offered",
        offered_cents: entry.offeredCents ?? entry.offered_cents ?? null,
        actual_paid_cents: entry.actualPaidCents ?? entry.actual_paid_cents ?? null,
        expected_sale_cents: entry.expectedSaleCents ?? entry.expected_sale_cents ?? null,
        expected_net_cents: entry.expectedNetCents ?? entry.expected_net_cents ?? null,
        actual_sold_cents: entry.actualSoldCents ?? entry.actual_sold_cents ?? null,
        actual_fees_cents: entry.actualFeesCents ?? entry.actual_fees_cents ?? null,
        shipping_cents: entry.shippingCents ?? entry.shipping_cents ?? null,
        days_to_sell: entry.daysToSell ?? entry.days_to_sell ?? null,
        ebay_item_id: entry.ebayItemId ?? entry.ebay_item_id ?? null,
        sold_at: entry.soldAt ?? entry.sold_at ?? null,
        bought_at: entry.boughtAt ?? entry.bought_at ?? null,
        source: entry.source === "owner_real_sale" ? "owner_real_sale" : "owner_offer",
        created_at: entry.createdAt ?? entry.created_at ?? now,
        updated_at: now,
      };
      b.results = [row, ...b.results.filter((r) => !(r.user_id === ownerId && r.id === row.id))];
      saveBucket(b);
      return ok({ result: structuredClone(row) });
    },

    async listRuleSuggestions() {
      const b = getBucket();
      const rows = ownOnly(b.ruleSuggestions).sort((a, bRow) => String(bRow.created_at).localeCompare(String(a.created_at)));
      return ok({ suggestions: structuredClone(rows) });
    },
    async saveRuleSuggestion(entry) {
      if (Number(entry.saleCount ?? entry.sale_count) < 10) {
        throw new Error("A buying rule suggestion requires at least 10 real sales.");
      }
      const b = getBucket();
      const row = {
        id: entry.id || `cbsug-${crypto.randomUUID()}`,
        user_id: ownerId,
        rule_key: String(entry.ruleKey ?? entry.rule_key),
        summary: String(entry.summary || ""),
        current_value: entry.currentValue ?? entry.current_value ?? null,
        suggested_value: entry.suggestedValue ?? entry.suggested_value ?? null,
        sale_count: Number(entry.saleCount ?? entry.sale_count),
        evidence_sales: structuredClone(entry.evidenceSales ?? entry.evidence_sales ?? []),
        status: entry.status || "pending",
        decided_at: entry.decidedAt ?? entry.decided_at ?? null,
        created_at: entry.createdAt ?? entry.created_at ?? new Date().toISOString(),
      };
      b.ruleSuggestions = [row, ...b.ruleSuggestions.filter((r) => !(r.user_id === ownerId && r.id === row.id))];
      saveBucket(b);
      return ok({ suggestion: structuredClone(row) });
    },
    async updateRuleSuggestionStatus(id, status) {
      if (!["pending", "approved", "dismissed"].includes(status)) throw new Error("Invalid suggestion status.");
      const b = getBucket();
      const idx = b.ruleSuggestions.findIndex((r) => r.user_id === ownerId && r.id === String(id));
      if (idx < 0) return { ok: false, notFound: true, suggestion: null };
      b.ruleSuggestions[idx] = { ...b.ruleSuggestions[idx], status, decided_at: new Date().toISOString() };
      saveBucket(b);
      return ok({ suggestion: structuredClone(b.ruleSuggestions[idx]) });
    },

    async listEvalRuns() {
      const b = getBucket();
      const rows = ownOnly(b.evalRuns).sort((a, bRow) => String(bRow.created_at).localeCompare(String(a.created_at)));
      return ok({ evalRuns: structuredClone(rows) });
    },
    async saveEvalRun(entry) {
      const b = getBucket();
      const row = {
        id: entry.id || `cbeval-${crypto.randomUUID()}`,
        user_id: ownerId,
        baseline_version: String(entry.baselineVersion ?? entry.baseline_version ?? "v1"),
        candidate_version: String(entry.candidateVersion ?? entry.candidate_version ?? "v2"),
        eval_count: Number(entry.evalCount ?? entry.eval_count ?? 0),
        baseline_accuracy: entry.baselineAccuracy ?? entry.baseline_accuracy ?? null,
        candidate_accuracy: entry.candidateAccuracy ?? entry.candidate_accuracy ?? null,
        accepted: Boolean(entry.accepted),
        kept_version: String(entry.keptVersion ?? entry.kept_version ?? "v1"),
        reason: String(entry.reason || ""),
        details: structuredClone(entry.details || {}),
        created_at: entry.createdAt ?? entry.created_at ?? new Date().toISOString(),
      };
      b.evalRuns = [row, ...b.evalRuns];
      saveBucket(b);
      return ok({ evalRun: structuredClone(row) });
    },

    async getSetCheck() {
      const b = getBucket();
      const rec = b.setCheck && b.setCheck.user_id === ownerId ? b.setCheck : null;
      return ok({ setCheck: rec ? structuredClone(rec) : null });
    },
    async saveSetCheck(entry) {
      const b = getBucket();
      const row = {
        user_id: ownerId,
        checked_at: entry.checkedAt ?? entry.checked_at ?? new Date().toISOString(),
        known_set_ids: Array.isArray(entry.knownSetIds ?? entry.known_set_ids) ? [...(entry.knownSetIds ?? entry.known_set_ids)] : [],
        new_sets: structuredClone(entry.newSets ?? entry.new_sets ?? []),
        approved_set_ids: Array.isArray(entry.approvedSetIds ?? entry.approved_set_ids) ? [...(entry.approvedSetIds ?? entry.approved_set_ids)] : [],
      };
      b.setCheck = row;
      saveBucket(b);
      return ok({ setCheck: structuredClone(row) });
    },
  };
}

function createBrainStore({
  userId,
  accessToken = null,
  fetchImpl = fetch,
  env = process.env,
  memory = null,
  localRoot = path.join(process.cwd(), "data", "card-brain", "owners"),
} = {}) {
  if (!userId || typeof userId !== "string" || !userId.trim()) {
    throw new Error("An authenticated owner userId is required.");
  }
  const ownerId = String(userId).trim();

  // 1. In-memory owner-scoped store for unit tests (shared Map container, strictly isolated per ownerId).
  if (memory) {
    memory.byOwner = memory.byOwner || new Map();
    const getBucket = () => {
      if (!memory.byOwner.has(ownerId)) memory.byOwner.set(ownerId, emptyOwnerBucket());
      return memory.byOwner.get(ownerId);
    };
    const saveBucket = (b) => {
      memory.byOwner.set(ownerId, b);
    };
    return {
      driver: "memory",
      userId: ownerId,
      ...createMemoryBackedOps(getBucket, saveBucket, ownerId),
    };
  }

  // Local owner-scoped fallback (private on this PC, isolated by ownerId hash + ownerId check).
  const filePath = ownerLocalPath(ownerId, localRoot);
  const localOps = createMemoryBackedOps(
    () => readLocalOwnerFile(filePath, ownerId),
    (b) => writeLocalOwnerFile(filePath, ownerId, b),
    ownerId,
    { migrationRequired: true, message: MIGRATION_MESSAGE, storage: "local_private" }
  );

  const config = supabaseConfig(env);
  if (!config || !accessToken) {
    return {
      driver: "local_private",
      userId: ownerId,
      ...localOps,
    };
  }

  async function request(table, method, query = "", body = undefined, prefer = null) {
    const url = `${config.url}/rest/v1/${table}${query ? `?${query}` : ""}`;
    const headers = {
      apikey: config.anonKey,
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
    };
    const res = await fetchImpl(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    if (!res.ok) {
      if (isMissingTableError(res.status, text)) {
        return { ok: false, migrationRequired: true, message: MIGRATION_MESSAGE, status: res.status };
      }
      const err = new Error(`Card Brain database request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return { ok: true, migrationRequired: false, data: text ? JSON.parse(text) : null };
  }

  return {
    driver: "supabase",
    userId: ownerId,
    async listCorrections({ includeUndone = false } = {}) {
      const params = { select: "*", user_id: `eq.${ownerId}`, order: "created_at.desc" };
      if (!includeUndone) params.undone_at = "is.null";
      const res = await request("card_brain_corrections", "GET", new URLSearchParams(params).toString());
      if (res.migrationRequired) return localOps.listCorrections({ includeUndone });
      return { ok: true, migrationRequired: false, corrections: Array.isArray(res.data) ? res.data : [] };
    },
    async saveCorrection(entry) {
      if (!entry || entry.source !== "owner_confirmed") {
        throw new Error("Only owner-confirmed answers can be saved to Card Brain.");
      }
      const row = {
        id: entry.id || `cbr-${crypto.randomUUID()}`,
        user_id: ownerId,
        card_id: entry.cardId ?? entry.card_id ?? null,
        catalog_id: entry.catalogId ?? entry.catalog_id ?? null,
        source: "owner_confirmed",
        was_right: Boolean(entry.wasRight ?? entry.was_right),
        reader_used: entry.readerUsed ?? entry.reader_used ?? null,
        initial_confidence: entry.initialConfidence ?? entry.initial_confidence ?? null,
        set_age_bucket: entry.setAgeBucket ?? entry.set_age_bucket ?? null,
        finish: entry.finish ?? null,
        photo_quality: entry.photoQuality ?? entry.photo_quality ?? null,
        read_snapshot: entry.readSnapshot ?? entry.read_snapshot ?? {},
        confirmed_snapshot: entry.confirmedSnapshot ?? entry.confirmed_snapshot ?? {},
        wrong_fields: Array.isArray(entry.wrongFields ?? entry.wrong_fields) ? (entry.wrongFields ?? entry.wrong_fields) : [],
        photo_fingerprint: Array.isArray(entry.photoFingerprint ?? entry.photo_fingerprint) ? (entry.photoFingerprint ?? entry.photo_fingerprint) : null,
        photo_sha256: entry.photoSha256 ?? entry.photo_sha256 ?? null,
        split: entry.split === "eval" ? "eval" : "train",
        undone_at: entry.undoneAt ?? entry.undone_at ?? null,
      };
      const res = await request("card_brain_corrections", "POST", "", row, "return=representation");
      if (res.migrationRequired) return localOps.saveCorrection(entry);
      return { ok: true, migrationRequired: false, correction: Array.isArray(res.data) ? res.data[0] : row };
    },
    async undoCorrection(id, undoneAt = new Date().toISOString()) {
      const q = new URLSearchParams({ id: `eq.${String(id)}`, user_id: `eq.${ownerId}` }).toString();
      const res = await request("card_brain_corrections", "PATCH", q, { undone_at: undoneAt }, "return=representation");
      if (res.migrationRequired) return localOps.undoCorrection(id, undoneAt);
      const updated = Array.isArray(res.data) ? res.data[0] || null : null;
      if (!updated) return { ok: false, notFound: true, correction: null };
      return { ok: true, migrationRequired: false, correction: updated };
    },
    async deleteCorrection(id) {
      const q = new URLSearchParams({ id: `eq.${String(id)}`, user_id: `eq.${ownerId}` }).toString();
      const res = await request("card_brain_corrections", "DELETE", q);
      if (res.migrationRequired) return localOps.deleteCorrection(id);
      return { ok: true, migrationRequired: false, deleted: true };
    },
    async getConfidencePolicy() {
      const q = new URLSearchParams({ select: "*", user_id: `eq.${ownerId}`, limit: "1" }).toString();
      const res = await request("card_brain_confidence_policy", "GET", q);
      if (res.migrationRequired) return localOps.getConfidencePolicy();
      const row = Array.isArray(res.data) ? res.data[0] || null : null;
      return { ok: true, migrationRequired: false, policy: row?.policy || null, pendingLoosen: row?.pending_loosen || null, updatedAt: row?.updated_at || null };
    },
    async saveConfidencePolicy({ policy, pendingLoosen = null }) {
      const row = { user_id: ownerId, policy: policy || {}, pending_loosen: pendingLoosen, updated_at: new Date().toISOString() };
      const res = await request("card_brain_confidence_policy", "POST", "on_conflict=user_id", row, "resolution=merge-duplicates,return=representation");
      if (res.migrationRequired) return localOps.saveConfidencePolicy({ policy, pendingLoosen });
      const saved = Array.isArray(res.data) ? res.data[0] : row;
      return { ok: true, migrationRequired: false, policy: saved?.policy || policy, pendingLoosen: saved?.pending_loosen || pendingLoosen };
    },
    async listWatchlist() {
      const q = new URLSearchParams({ select: "*", user_id: `eq.${ownerId}`, order: "created_at.desc" }).toString();
      const res = await request("card_brain_watchlist", "GET", q);
      if (res.migrationRequired) return localOps.listWatchlist();
      return { ok: true, migrationRequired: false, watchlist: Array.isArray(res.data) ? res.data : [] };
    },
    async addWatchlistItem(item) {
      const row = {
        id: item.id || `cbw-${crypto.randomUUID()}`,
        user_id: ownerId,
        card_key: String(item.cardKey || item.card_key || "").trim(),
        product_id: item.productId ?? item.product_id ?? null,
        sub_type_name: item.subTypeName ?? item.sub_type_name ?? null,
        name: String(item.name || item.cardKey || "").slice(0, 160),
        set_name: item.setName ?? item.set_name ?? null,
        card_number: item.cardNumber ?? item.card_number ?? null,
      };
      const res = await request("card_brain_watchlist", "POST", "on_conflict=user_id,card_key", row, "resolution=merge-duplicates,return=representation");
      if (res.migrationRequired) return localOps.addWatchlistItem(item);
      return { ok: true, migrationRequired: false, item: Array.isArray(res.data) ? res.data[0] : row };
    },
    async removeWatchlistItem(cardKey) {
      const q = new URLSearchParams({ user_id: `eq.${ownerId}`, card_key: `eq.${String(cardKey)}` }).toString();
      const res = await request("card_brain_watchlist", "DELETE", q);
      if (res.migrationRequired) return localOps.removeWatchlistItem(cardKey);
      return { ok: true, migrationRequired: false, removed: true };
    },
    async listPriceHistory({ cardKey = null, sinceDate = null } = {}) {
      const params = { select: "*", user_id: `eq.${ownerId}`, order: "snapshot_date.asc" };
      if (cardKey) params.card_key = `eq.${String(cardKey)}`;
      if (sinceDate) params.snapshot_date = `gte.${String(sinceDate)}`;
      const res = await request("card_brain_price_history", "GET", new URLSearchParams(params).toString());
      if (res.migrationRequired) return localOps.listPriceHistory({ cardKey, sinceDate });
      return { ok: true, migrationRequired: false, rows: Array.isArray(res.data) ? res.data : [] };
    },
    async upsertPriceHistory(records = []) {
      const rows = records.map((rec) => ({
        user_id: ownerId,
        card_key: String(rec.cardKey ?? rec.card_key),
        snapshot_date: String(rec.snapshotDate ?? rec.snapshot_date).slice(0, 10),
        product_id: rec.productId ?? rec.product_id ?? null,
        sub_type_name: rec.subTypeName ?? rec.sub_type_name ?? null,
        market_price: rec.marketPrice === undefined ? (rec.market_price ?? null) : rec.marketPrice,
        low_price: rec.lowPrice === undefined ? (rec.low_price ?? null) : rec.lowPrice,
        source: String(rec.source || "tcgcsv"),
        captured_at: rec.capturedAt ?? rec.captured_at ?? new Date().toISOString(),
      }));
      const res = await request("card_brain_price_history", "POST", "on_conflict=user_id,card_key,snapshot_date", rows, "resolution=merge-duplicates");
      if (res.migrationRequired) return localOps.upsertPriceHistory(records);
      return { ok: true, migrationRequired: false, count: rows.length };
    },
    async listResults() {
      const q = new URLSearchParams({ select: "*", user_id: `eq.${ownerId}`, order: "created_at.desc" }).toString();
      const res = await request("card_brain_results", "GET", q);
      if (res.migrationRequired) return localOps.listResults();
      return { ok: true, migrationRequired: false, results: Array.isArray(res.data) ? res.data : [] };
    },
    async saveResult(entry) {
      const row = {
        id: entry.id || `cbres-${crypto.randomUUID()}`,
        user_id: ownerId,
        offer_id: entry.offerId ?? entry.offer_id ?? null,
        card_key: String(entry.cardKey ?? entry.card_key ?? ""),
        card_title: entry.cardTitle ?? entry.card_title ?? null,
        condition: entry.condition ?? null,
        offer_status: entry.offerStatus ?? entry.offer_status ?? "offered",
        offered_cents: entry.offeredCents ?? entry.offered_cents ?? null,
        actual_paid_cents: entry.actualPaidCents ?? entry.actual_paid_cents ?? null,
        expected_sale_cents: entry.expectedSaleCents ?? entry.expected_sale_cents ?? null,
        expected_net_cents: entry.expectedNetCents ?? entry.expected_net_cents ?? null,
        actual_sold_cents: entry.actualSoldCents ?? entry.actual_sold_cents ?? null,
        actual_fees_cents: entry.actualFeesCents ?? entry.actual_fees_cents ?? null,
        shipping_cents: entry.shippingCents ?? entry.shipping_cents ?? null,
        days_to_sell: entry.daysToSell ?? entry.days_to_sell ?? null,
        ebay_item_id: entry.ebayItemId ?? entry.ebay_item_id ?? null,
        sold_at: entry.soldAt ?? entry.sold_at ?? null,
        bought_at: entry.boughtAt ?? entry.bought_at ?? null,
        source: entry.source === "owner_real_sale" ? "owner_real_sale" : "owner_offer",
        updated_at: new Date().toISOString(),
      };
      const res = await request("card_brain_results", "POST", "on_conflict=id", row, "resolution=merge-duplicates,return=representation");
      if (res.migrationRequired) return localOps.saveResult(entry);
      return { ok: true, migrationRequired: false, result: Array.isArray(res.data) ? res.data[0] : row };
    },
    async listRuleSuggestions() {
      const q = new URLSearchParams({ select: "*", user_id: `eq.${ownerId}`, order: "created_at.desc" }).toString();
      const res = await request("card_brain_rule_suggestions", "GET", q);
      if (res.migrationRequired) return localOps.listRuleSuggestions();
      return { ok: true, migrationRequired: false, suggestions: Array.isArray(res.data) ? res.data : [] };
    },
    async saveRuleSuggestion(entry) {
      if (Number(entry.saleCount ?? entry.sale_count) < 10) {
        throw new Error("A buying rule suggestion requires at least 10 real sales.");
      }
      const row = {
        id: entry.id || `cbsug-${crypto.randomUUID()}`,
        user_id: ownerId,
        rule_key: String(entry.ruleKey ?? entry.rule_key),
        summary: String(entry.summary || ""),
        current_value: entry.currentValue ?? entry.current_value ?? null,
        suggested_value: entry.suggestedValue ?? entry.suggested_value ?? null,
        sale_count: Number(entry.saleCount ?? entry.sale_count),
        evidence_sales: entry.evidenceSales ?? entry.evidence_sales ?? [],
        status: entry.status || "pending",
        decided_at: entry.decidedAt ?? entry.decided_at ?? null,
      };
      const res = await request("card_brain_rule_suggestions", "POST", "on_conflict=id", row, "resolution=merge-duplicates,return=representation");
      if (res.migrationRequired) return localOps.saveRuleSuggestion(entry);
      return { ok: true, migrationRequired: false, suggestion: Array.isArray(res.data) ? res.data[0] : row };
    },
    async updateRuleSuggestionStatus(id, status) {
      const q = new URLSearchParams({ id: `eq.${String(id)}`, user_id: `eq.${ownerId}` }).toString();
      const res = await request("card_brain_rule_suggestions", "PATCH", q, { status, decided_at: new Date().toISOString() }, "return=representation");
      if (res.migrationRequired) return localOps.updateRuleSuggestionStatus(id, status);
      const updated = Array.isArray(res.data) ? res.data[0] || null : null;
      if (!updated) return { ok: false, notFound: true, suggestion: null };
      return { ok: true, migrationRequired: false, suggestion: updated };
    },
    async listEvalRuns() {
      const q = new URLSearchParams({ select: "*", user_id: `eq.${ownerId}`, order: "created_at.desc" }).toString();
      const res = await request("card_brain_eval_runs", "GET", q);
      if (res.migrationRequired) return localOps.listEvalRuns();
      return { ok: true, migrationRequired: false, evalRuns: Array.isArray(res.data) ? res.data : [] };
    },
    async saveEvalRun(entry) {
      const row = {
        id: entry.id || `cbeval-${crypto.randomUUID()}`,
        user_id: ownerId,
        baseline_version: String(entry.baselineVersion ?? entry.baseline_version ?? "v1"),
        candidate_version: String(entry.candidateVersion ?? entry.candidate_version ?? "v2"),
        eval_count: Number(entry.evalCount ?? entry.eval_count ?? 0),
        baseline_accuracy: entry.baselineAccuracy ?? entry.baseline_accuracy ?? null,
        candidate_accuracy: entry.candidateAccuracy ?? entry.candidate_accuracy ?? null,
        accepted: Boolean(entry.accepted),
        kept_version: String(entry.keptVersion ?? entry.kept_version ?? "v1"),
        reason: String(entry.reason || ""),
        details: entry.details || {},
      };
      const res = await request("card_brain_eval_runs", "POST", "", row, "return=representation");
      if (res.migrationRequired) return localOps.saveEvalRun(entry);
      return { ok: true, migrationRequired: false, evalRun: Array.isArray(res.data) ? res.data[0] : row };
    },
    async getSetCheck() {
      const q = new URLSearchParams({ select: "*", user_id: `eq.${ownerId}`, limit: "1" }).toString();
      const res = await request("card_brain_set_checks", "GET", q);
      if (res.migrationRequired) return localOps.getSetCheck();
      const row = Array.isArray(res.data) ? res.data[0] || null : null;
      return { ok: true, migrationRequired: false, setCheck: row };
    },
    async saveSetCheck(entry) {
      const row = {
        user_id: ownerId,
        checked_at: entry.checkedAt ?? entry.checked_at ?? new Date().toISOString(),
        known_set_ids: Array.isArray(entry.knownSetIds ?? entry.known_set_ids) ? (entry.knownSetIds ?? entry.known_set_ids) : [],
        new_sets: entry.newSets ?? entry.new_sets ?? [],
        approved_set_ids: Array.isArray(entry.approvedSetIds ?? entry.approved_set_ids) ? (entry.approvedSetIds ?? entry.approved_set_ids) : [],
      };
      const res = await request("card_brain_set_checks", "POST", "on_conflict=user_id", row, "resolution=merge-duplicates,return=representation");
      if (res.migrationRequired) return localOps.saveSetCheck(entry);
      return { ok: true, migrationRequired: false, setCheck: Array.isArray(res.data) ? res.data[0] : row };
    },
  };
}

module.exports = {
  MIGRATION_FILE,
  MIGRATION_MESSAGE,
  ownerLocalPath,
  createBrainStore,
};
