"use strict";

// Owner-scoped storage for Set Intelligence & Buy Offer.
// Uses Supabase PostgREST with the authenticated owner's JWT (identical pattern to
// lib/cardVault.js) so RLS enforces that no other user can read or edit a collection.
// When the additive migration (202612170002_card_intel.sql) has not been applied yet,
// returns a clear `{ migrationRequired: true }` flag instead of crashing.

const crypto = require("node:crypto");

const MIGRATION_FILE = "supabase/migrations/202612170002_card_intel.sql";
const MIGRATION_MESSAGE = `Database tables for Set Intelligence & Buy Offer are not set up yet. Apply ${MIGRATION_FILE} in Supabase when you are ready for cloud save.`;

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

function createIntelStore({ userId, accessToken, fetchImpl = fetch, env = process.env, memory = null } = {}) {
  if (!userId || typeof userId !== "string") throw new Error("An authenticated owner userId is required.");
  const ownerId = String(userId);

  // In-memory owner-scoped store for unit tests (strictly checks userId on every read/write).
  if (memory) {
    memory.rules = memory.rules || new Map();
    memory.offers = memory.offers || new Map();
    memory.pullRates = memory.pullRates || new Map();
    memory.manualPrices = memory.manualPrices || new Map();
    memory.sealedHistory = memory.sealedHistory || new Map();

    const ownOffer = (id) => {
      const row = memory.offers.get(String(id));
      if (!row || row.user_id !== ownerId) return null;
      return structuredClone(row);
    };

    return {
      driver: "memory",
      userId: ownerId,
      async getRules() {
        const saved = memory.rules.get(ownerId) || null;
        return { ok: true, migrationRequired: false, rules: saved ? structuredClone(saved.rules) : {}, gradingFees: saved ? structuredClone(saved.grading_fees) : {} };
      },
      async saveRules({ rules = {}, gradingFees = {} }) {
        const record = { user_id: ownerId, rules: structuredClone(rules), grading_fees: structuredClone(gradingFees), updated_at: new Date().toISOString() };
        memory.rules.set(ownerId, record);
        return { ok: true, migrationRequired: false, rules: structuredClone(record.rules), gradingFees: structuredClone(record.grading_fees) };
      },
      async listOffers() {
        const rows = [...memory.offers.values()].filter((r) => r.user_id === ownerId).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
        return { ok: true, migrationRequired: false, offers: rows.map((r) => structuredClone(r)) };
      },
      async getOffer(id) {
        const row = ownOffer(id);
        return { ok: true, migrationRequired: false, offer: row };
      },
      async createOffer(input = {}) {
        const now = new Date().toISOString();
        const row = {
          id: input.id || `offer-${crypto.randomUUID()}`,
          user_id: ownerId,
          title: String(input.title || "Untitled collection").slice(0, 140),
          status: input.status || "draft",
          seller_asking_cents: input.sellerAskingCents ?? null,
          actual_paid_cents: input.actualPaidCents ?? null,
          valid_days: input.validDays ?? 3,
          items: Array.isArray(input.items) ? structuredClone(input.items) : [],
          intake_batches: Array.isArray(input.intakeBatches) ? structuredClone(input.intakeBatches) : [],
          rules_snapshot: input.rulesSnapshot ? structuredClone(input.rulesSnapshot) : {},
          private_snapshot: input.privateSnapshot ? structuredClone(input.privateSnapshot) : null,
          seller_sheet: input.sellerSheet ? structuredClone(input.sellerSheet) : null,
          realized_sales: Array.isArray(input.realizedSales) ? structuredClone(input.realizedSales) : [],
          bought_at: input.boughtAt || null,
          created_at: now,
          updated_at: now,
        };
        memory.offers.set(row.id, row);
        return { ok: true, migrationRequired: false, offer: structuredClone(row) };
      },
      async updateOffer(id, patch = {}) {
        const existing = memory.offers.get(String(id));
        if (!existing || existing.user_id !== ownerId) return { ok: false, notFound: true, offer: null };
        const updated = {
          ...existing,
          ...(patch.title !== undefined ? { title: String(patch.title).slice(0, 140) } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.sellerAskingCents !== undefined ? { seller_asking_cents: patch.sellerAskingCents } : {}),
          ...(patch.actualPaidCents !== undefined ? { actual_paid_cents: patch.actualPaidCents } : {}),
          ...(patch.validDays !== undefined ? { valid_days: patch.validDays } : {}),
          ...(patch.items !== undefined ? { items: structuredClone(patch.items) } : {}),
          ...(patch.intakeBatches !== undefined ? { intake_batches: structuredClone(patch.intakeBatches) } : {}),
          ...(patch.rulesSnapshot !== undefined ? { rules_snapshot: structuredClone(patch.rulesSnapshot) } : {}),
          ...(patch.privateSnapshot !== undefined ? { private_snapshot: structuredClone(patch.privateSnapshot) } : {}),
          ...(patch.sellerSheet !== undefined ? { seller_sheet: structuredClone(patch.sellerSheet) } : {}),
          ...(patch.realizedSales !== undefined ? { realized_sales: structuredClone(patch.realizedSales) } : {}),
          ...(patch.boughtAt !== undefined ? { bought_at: patch.boughtAt } : {}),
          updated_at: new Date().toISOString(),
        };
        memory.offers.set(existing.id, updated);
        return { ok: true, migrationRequired: false, offer: structuredClone(updated) };
      },
      async deleteOffer(id) {
        const existing = memory.offers.get(String(id));
        if (!existing || existing.user_id !== ownerId) return { ok: false, notFound: true };
        memory.offers.delete(existing.id);
        return { ok: true, migrationRequired: false };
      },
      async listPullRates() {
        const rows = [...memory.pullRates.values()].filter((r) => r.user_id === ownerId);
        return { ok: true, migrationRequired: false, pullRates: rows.map((r) => structuredClone(r)) };
      },
      async savePullRate(entry) {
        const key = `${ownerId}:${entry.setKey}`;
        const row = { user_id: ownerId, ...structuredClone(entry), updated_at: new Date().toISOString() };
        memory.pullRates.set(key, row);
        return { ok: true, migrationRequired: false, pullRate: structuredClone(row) };
      },
      async getSealedHistory(productId) {
        const rows = [...memory.sealedHistory.values()]
          .filter((r) => r.user_id === ownerId && String(r.product_id) === String(productId))
          .sort((a, b) => String(a.observed_date).localeCompare(String(b.observed_date)));
        return { ok: true, migrationRequired: false, history: rows.map((r) => structuredClone(r)) };
      },
      async recordSealedObservation(entry) {
        const key = `${ownerId}:${entry.productId}:${entry.observedDate}`;
        const row = {
          user_id: ownerId,
          product_id: Number(entry.productId),
          observed_date: entry.observedDate,
          market_cents: entry.marketCents ?? null,
          low_cents: entry.lowCents ?? null,
          source: entry.source,
          source_updated: entry.sourceUpdated || null,
          captured_at: new Date().toISOString(),
        };
        memory.sealedHistory.set(key, row);
        return { ok: true, migrationRequired: false, observation: structuredClone(row) };
      },
      async listManualPrices(cardKey = null) {
        const rows = [...memory.manualPrices.values()].filter(
          (r) => r.user_id === ownerId && (!cardKey || r.card_key === String(cardKey))
        );
        return { ok: true, migrationRequired: false, manualPrices: rows.map((r) => structuredClone(r)) };
      },
      async saveManualPrice(entry) {
        const row = {
          id: entry.id || `mp-${crypto.randomUUID()}`,
          user_id: ownerId,
          card_key: String(entry.cardKey),
          price_kind: entry.priceKind || "typed",
          company: entry.company || null,
          grade: entry.grade || null,
          label: entry.label || null,
          cents: entry.cents ?? null,
          currency: entry.currency || "USD",
          population: entry.population ?? null,
          source_link: String(entry.sourceLink || ""),
          source_date: String(entry.sourceDate || ""),
          notes: entry.notes || null,
          created_at: new Date().toISOString(),
        };
        memory.manualPrices.set(row.id, row);
        return { ok: true, migrationRequired: false, manualPrice: structuredClone(row) };
      },
    };
  }

  const config = supabaseConfig(env);
  if (!config || !accessToken) {
    const unavailable = { ok: true, migrationRequired: true, message: MIGRATION_MESSAGE };
    return {
      driver: "unconfigured",
      userId: ownerId,
      getRules: async () => ({ ...unavailable, rules: {}, gradingFees: {} }),
      saveRules: async () => ({ ok: false, migrationRequired: true, message: MIGRATION_MESSAGE }),
      listOffers: async () => ({ ...unavailable, offers: [] }),
      getOffer: async () => ({ ...unavailable, offer: null }),
      createOffer: async () => ({ ok: false, migrationRequired: true, message: MIGRATION_MESSAGE }),
      updateOffer: async () => ({ ok: false, migrationRequired: true, message: MIGRATION_MESSAGE }),
      deleteOffer: async () => ({ ok: false, migrationRequired: true, message: MIGRATION_MESSAGE }),
      listPullRates: async () => ({ ...unavailable, pullRates: [] }),
      savePullRate: async () => ({ ok: false, migrationRequired: true, message: MIGRATION_MESSAGE }),
      getSealedHistory: async () => ({ ...unavailable, history: [] }),
      recordSealedObservation: async () => ({ ok: false, migrationRequired: true, message: MIGRATION_MESSAGE }),
      listManualPrices: async () => ({ ...unavailable, manualPrices: [] }),
      saveManualPrice: async () => ({ ok: false, migrationRequired: true, message: MIGRATION_MESSAGE }),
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
      const err = new Error(`Database request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    return { ok: true, migrationRequired: false, data: text ? JSON.parse(text) : null };
  }

  return {
    driver: "supabase",
    userId: ownerId,
    async getRules() {
      const q = new URLSearchParams({ select: "*", user_id: `eq.${ownerId}`, limit: "1" }).toString();
      const res = await request("card_intel_rules", "GET", q);
      if (res.migrationRequired) return { ok: true, migrationRequired: true, message: res.message, rules: {}, gradingFees: {} };
      const row = Array.isArray(res.data) ? res.data[0] : null;
      return { ok: true, migrationRequired: false, rules: row?.rules || {}, gradingFees: row?.grading_fees || {} };
    },
    async saveRules({ rules = {}, gradingFees = {} }) {
      const row = { user_id: ownerId, rules, grading_fees: gradingFees, updated_at: new Date().toISOString() };
      const res = await request("card_intel_rules", "POST", "on_conflict=user_id", row, "resolution=merge-duplicates,return=representation");
      if (res.migrationRequired) return res;
      const saved = Array.isArray(res.data) ? res.data[0] : row;
      return { ok: true, migrationRequired: false, rules: saved?.rules || rules, gradingFees: saved?.grading_fees || gradingFees };
    },
    async listOffers() {
      const q = new URLSearchParams({ select: "*", user_id: `eq.${ownerId}`, order: "updated_at.desc" }).toString();
      const res = await request("card_buy_offers", "GET", q);
      if (res.migrationRequired) return { ok: true, migrationRequired: true, message: res.message, offers: [] };
      return { ok: true, migrationRequired: false, offers: Array.isArray(res.data) ? res.data : [] };
    },
    async getOffer(id) {
      const q = new URLSearchParams({ select: "*", id: `eq.${String(id)}`, user_id: `eq.${ownerId}`, limit: "1" }).toString();
      const res = await request("card_buy_offers", "GET", q);
      if (res.migrationRequired) return { ok: true, migrationRequired: true, message: res.message, offer: null };
      const row = Array.isArray(res.data) ? res.data[0] || null : null;
      return { ok: true, migrationRequired: false, offer: row };
    },
    async createOffer(input = {}) {
      const now = new Date().toISOString();
      const row = {
        id: input.id || `offer-${crypto.randomUUID()}`,
        user_id: ownerId,
        title: String(input.title || "Untitled collection").slice(0, 140),
        status: input.status || "draft",
        seller_asking_cents: input.sellerAskingCents ?? null,
        actual_paid_cents: input.actualPaidCents ?? null,
        valid_days: input.validDays ?? 3,
        items: Array.isArray(input.items) ? input.items : [],
        intake_batches: Array.isArray(input.intakeBatches) ? input.intakeBatches : [],
        rules_snapshot: input.rulesSnapshot || {},
        private_snapshot: input.privateSnapshot || null,
        seller_sheet: input.sellerSheet || null,
        realized_sales: Array.isArray(input.realizedSales) ? input.realizedSales : [],
        bought_at: input.boughtAt || null,
        created_at: now,
        updated_at: now,
      };
      const res = await request("card_buy_offers", "POST", "", row, "return=representation");
      if (res.migrationRequired) return res;
      return { ok: true, migrationRequired: false, offer: Array.isArray(res.data) ? res.data[0] : row };
    },
    async updateOffer(id, patch = {}) {
      const dbPatch = { updated_at: new Date().toISOString() };
      if (patch.title !== undefined) dbPatch.title = String(patch.title).slice(0, 140);
      if (patch.status !== undefined) dbPatch.status = patch.status;
      if (patch.sellerAskingCents !== undefined) dbPatch.seller_asking_cents = patch.sellerAskingCents;
      if (patch.actualPaidCents !== undefined) dbPatch.actual_paid_cents = patch.actualPaidCents;
      if (patch.validDays !== undefined) dbPatch.valid_days = patch.validDays;
      if (patch.items !== undefined) dbPatch.items = patch.items;
      if (patch.intakeBatches !== undefined) dbPatch.intake_batches = patch.intakeBatches;
      if (patch.rulesSnapshot !== undefined) dbPatch.rules_snapshot = patch.rulesSnapshot;
      if (patch.privateSnapshot !== undefined) dbPatch.private_snapshot = patch.privateSnapshot;
      if (patch.sellerSheet !== undefined) dbPatch.seller_sheet = patch.sellerSheet;
      if (patch.realizedSales !== undefined) dbPatch.realized_sales = patch.realizedSales;
      if (patch.boughtAt !== undefined) dbPatch.bought_at = patch.boughtAt;
      const q = new URLSearchParams({ id: `eq.${String(id)}`, user_id: `eq.${ownerId}` }).toString();
      const res = await request("card_buy_offers", "PATCH", q, dbPatch, "return=representation");
      if (res.migrationRequired) return res;
      const updated = Array.isArray(res.data) ? res.data[0] || null : null;
      if (!updated) return { ok: false, notFound: true, offer: null };
      return { ok: true, migrationRequired: false, offer: updated };
    },
    async deleteOffer(id) {
      const q = new URLSearchParams({ id: `eq.${String(id)}`, user_id: `eq.${ownerId}` }).toString();
      const res = await request("card_buy_offers", "DELETE", q);
      if (res.migrationRequired) return res;
      return { ok: true, migrationRequired: false };
    },
    async listPullRates() {
      const q = new URLSearchParams({ select: "*", user_id: `eq.${ownerId}` }).toString();
      const res = await request("card_intel_pull_rates", "GET", q);
      if (res.migrationRequired) return { ok: true, migrationRequired: true, message: res.message, pullRates: [] };
      return { ok: true, migrationRequired: false, pullRates: Array.isArray(res.data) ? res.data : [] };
    },
    async savePullRate(entry) {
      const row = {
        user_id: ownerId,
        set_key: entry.setKey,
        set_name: entry.setName,
        group_id: entry.groupId ?? null,
        source_name: entry.sourceName,
        source_url: entry.sourceUrl,
        packs_counted: entry.packsCounted,
        updated_date: entry.updatedDate,
        slots: entry.slots || [],
        notes: entry.notes || null,
        updated_at: new Date().toISOString(),
      };
      const res = await request("card_intel_pull_rates", "POST", "on_conflict=user_id,set_key", row, "resolution=merge-duplicates,return=representation");
      if (res.migrationRequired) return res;
      return { ok: true, migrationRequired: false, pullRate: Array.isArray(res.data) ? res.data[0] : row };
    },
    async getSealedHistory(productId) {
      const q = new URLSearchParams({ select: "*", user_id: `eq.${ownerId}`, product_id: `eq.${Number(productId)}`, order: "observed_date.asc" }).toString();
      const res = await request("card_sealed_history", "GET", q);
      if (res.migrationRequired) return { ok: true, migrationRequired: true, message: res.message, history: [] };
      return { ok: true, migrationRequired: false, history: Array.isArray(res.data) ? res.data : [] };
    },
    async recordSealedObservation(entry) {
      const row = {
        user_id: ownerId,
        product_id: Number(entry.productId),
        observed_date: entry.observedDate,
        market_cents: entry.marketCents ?? null,
        low_cents: entry.lowCents ?? null,
        source: entry.source,
        source_updated: entry.sourceUpdated || null,
        captured_at: new Date().toISOString(),
      };
      const res = await request("card_sealed_history", "POST", "on_conflict=user_id,product_id,observed_date", row, "resolution=merge-duplicates,return=representation");
      if (res.migrationRequired) return res;
      return { ok: true, migrationRequired: false, observation: Array.isArray(res.data) ? res.data[0] : row };
    },
    async listManualPrices(cardKey = null) {
      const params = { select: "*", user_id: `eq.${ownerId}`, order: "created_at.desc" };
      if (cardKey) params.card_key = `eq.${String(cardKey)}`;
      const q = new URLSearchParams(params).toString();
      const res = await request("card_intel_manual_prices", "GET", q);
      if (res.migrationRequired) return { ok: true, migrationRequired: true, message: res.message, manualPrices: [] };
      return { ok: true, migrationRequired: false, manualPrices: Array.isArray(res.data) ? res.data : [] };
    },
    async saveManualPrice(entry) {
      const row = {
        id: entry.id || `mp-${crypto.randomUUID()}`,
        user_id: ownerId,
        card_key: String(entry.cardKey),
        price_kind: entry.priceKind || "typed",
        company: entry.company || null,
        grade: entry.grade || null,
        label: entry.label || null,
        cents: entry.cents ?? null,
        currency: entry.currency || "USD",
        population: entry.population ?? null,
        source_link: String(entry.sourceLink || ""),
        source_date: String(entry.sourceDate || ""),
        notes: entry.notes || null,
      };
      const res = await request("card_intel_manual_prices", "POST", "", row, "return=representation");
      if (res.migrationRequired) return res;
      return { ok: true, migrationRequired: false, manualPrice: Array.isArray(res.data) ? res.data[0] : row };
    },
  };
}

module.exports = {
  MIGRATION_FILE,
  MIGRATION_MESSAGE,
  createIntelStore,
};
