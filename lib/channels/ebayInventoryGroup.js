"use strict";
// eBay-only Inventory API multi-variation listing. The Trading group poster is deliberately
// not used: this creates inventory items, one inventory item group, option offers, then
// publishes that group once. Pull-back and option edits also use Inventory API only.
const { EbayConnector } = require("./apiConnectors");
const { findBlockedListing } = require("../listingGuards");

const MARKETPLACE = "EBAY_US";
const noOffer = (status, body) => status === 404 && (body?.errors || []).some((e) => Number(e.errorId) === 25713);
const listingIdOf = (offer) => String(offer?.listing?.listingId || offer?.listingId || "");
const published = (offer) => Boolean(listingIdOf(offer)) && ["", "PUBLISHED"].includes(String(offer?.status || "").toUpperCase());
const ended = (offer) => ["UNPUBLISHED", "ENDED", "WITHDRAWN", "OUT_OF_STOCK", "INACTIVE"].includes(String(offer?.status || "").toUpperCase());

function failure(message, statusCode = 502, body = null) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.ebayBody = body;
  return error;
}

async function limited(values, fn) {
  const out = [];
  for (let i = 0; i < values.length; i += 8) out.push(...await Promise.all(values.slice(i, i + 8).map(fn)));
  return out;
}

class EbayInventoryGroupClient {
  constructor({ token, fetchImpl = fetch, connector = new EbayConnector(), base = EbayConnector.apiBase() } = {}) {
    this.token = token || ((tenantId) => connector._getAccessToken(tenantId));
    this.fetch = fetchImpl;
    this.base = base;
  }

  async request(tenantId, method, route, data) {
    const token = await this.token(tenantId);
    const headers = { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Language": "en-US" };
    if (data !== undefined) headers["Content-Type"] = "application/json";
    const res = await this.fetch(`${this.base}/sell/inventory/v1/${route}`, { method, headers, ...(data === undefined ? {} : { body: JSON.stringify(data) }), signal: AbortSignal.timeout(15_000) });
    const body = res.status === 204 ? null : await res.json().catch(() => null);
    return { status: res.status, body, location: res.headers?.get?.("location") || res.headers?.get?.("Location") || null };
  }

  async checked(tenantId, method, route, data) {
    const res = await this.request(tenantId, method, route, data);
    if (res.status < 200 || res.status >= 300) throw failure(`eBay ${method} ${route.split("?")[0]} failed (HTTP ${res.status}).`, res.status, res.body);
    return res;
  }

  async offers(tenantId, sku) {
    const query = new URLSearchParams({ sku, marketplace_id: MARKETPLACE });
    const res = await this.request(tenantId, "GET", `offer?${query}`);
    if (noOffer(res.status, res.body)) return [];
    if (res.status < 200 || res.status >= 300) throw failure(`Could not check eBay offers for ${sku} (HTTP ${res.status}).`, res.status, res.body);
    if (!Array.isArray(res.body?.offers)) throw failure(`eBay did not return a complete offer list for ${sku}.`);
    return res.body.offers;
  }

  async group(tenantId, key) {
    const res = await this.request(tenantId, "GET", `inventory_item_group/${encodeURIComponent(key)}`);
    if (res.status === 404) return null;
    if (res.status < 200 || res.status >= 300) throw failure(`Could not check the eBay inventory item group (HTTP ${res.status}).`, res.status, res.body);
    return res.body || {};
  }

  async findPublished(tenantId, payload) {
    const skus = payload.inventoryItems.map((o) => o.sku);
    const pairs = await limited(skus, async (sku) => [sku, await this.offers(tenantId, sku)]);
    const offersBySku = Object.fromEntries(pairs);
    for (const [sku, rows] of pairs) if (rows.some((o) => String(o?.status || "").toUpperCase() === "PUBLISHED" && !listingIdOf(o))) throw failure(`eBay says ${sku} is published but did not return its listing ID. Nothing was changed.`, 502);
    const live = pairs.flatMap(([sku, rows]) => rows.filter(published).map((o) => ({ sku, id: listingIdOf(o), offerId: o.offerId })));
    if (!live.length) return { offersBySku };
    const ids = [...new Set(live.map((o) => o.id))];
    const bySku = new Map();
    for (const o of live) if (!bySku.has(o.sku)) bySku.set(o.sku, o);
    if (ids.length !== 1 || bySku.size !== skus.length) throw failure("Some options already have another eBay listing. Nothing was posted or changed.", 409);
    const group = await this.group(tenantId, payload.groupKey);
    const variants = group?.variantSKUs;
    if (!group || (group.inventoryItemGroupKey && String(group.inventoryItemGroupKey) !== payload.groupKey) || (!Array.isArray(variants) && !group.inventoryItemGroupKey) || (Array.isArray(variants) && (variants.length !== skus.length || skus.some((sku) => !variants.includes(sku))))) {
      throw failure("These options already belong to a different eBay listing. Nothing was posted or changed.", 409);
    }
    return { listingId: ids[0], offerIds: Object.fromEntries([...bySku.values()].filter((o) => o.offerId).map((o) => [o.sku, String(o.offerId)])), offersBySku, reused: true };
  }

  async post(tenantId, payload) {
    if (payload?.marketplaceId !== MARKETPLACE) throw failure("Variations can only be posted on eBay US.", 400);
    const blocked = findBlockedListing({ title: payload.group?.title, description: payload.group?.description, metadata: payload.group?.aspects }) || payload.inventoryItems.some((o) => findBlockedListing({ sku: o.sku, title: o.body?.product?.title, description: o.body?.product?.description, metadata: o.body?.product?.aspects }));
    if (blocked) throw failure("This item can't be listed or posted from Boss Listers.", 403);
    const found = await this.findPublished(tenantId, payload);
    if (found.listingId) return found;
    await limited(payload.inventoryItems, (o) => this.checked(tenantId, "PUT", `inventory_item/${encodeURIComponent(o.sku)}`, o.body));
    await this.checked(tenantId, "PUT", `inventory_item_group/${encodeURIComponent(payload.groupKey)}`, payload.group);
    const offers = await limited(payload.offers, async (offer) => {
      const previous = (found.offersBySku[offer.sku] || []).find((o) => o.offerId && !published(o));
      const { sku: _sku, marketplaceId: _marketplace, format: _format, ...offerUpdate } = offer;
      const res = previous
        ? await this.checked(tenantId, "PUT", `offer/${encodeURIComponent(previous.offerId)}`, offerUpdate)
        : await this.checked(tenantId, "POST", "offer", offer);
      const offerId = previous?.offerId || res.body?.offerId || (res.location || "").split("/").filter(Boolean).pop();
      if (!offerId) throw failure(`eBay did not return an offer ID for ${offer.sku}.`);
      return [offer.sku, String(offerId)];
    });
    let listingId;
    try {
      const res = await this.checked(tenantId, "POST", "offer/publish_by_inventory_item_group", { inventoryItemGroupKey: payload.groupKey, marketplaceId: MARKETPLACE });
      listingId = String(res.body?.listingId || "");
      if (!listingId) throw failure("eBay did not return a listing ID for the inventory item group.");
    } catch (error) {
      if (Number(error.statusCode) >= 500 || Number(error.statusCode) === 408 || Number(error.statusCode) === 429) {
        const again = await this.findPublished(tenantId, payload).catch(() => null);
        if (again?.listingId) return again;
      }
      throw error;
    }
    return { listingId, offerIds: Object.fromEntries(offers), reused: false };
  }

  async withdraw(tenantId, key, skus = [], listingId = "") {
    try {
      await this.checked(tenantId, "POST", "offer/withdraw_by_inventory_item_group", { inventoryItemGroupKey: key, marketplaceId: MARKETPLACE });
      return { ended: true };
    } catch (error) {
      if ([400, 404].includes(Number(error.statusCode)) && skus.length) {
        const offers = await limited(skus, (sku) => this.offers(tenantId, sku));
        if (offers.every((rows) => !rows.length || rows.every((o) => ended(o) || (listingId && listingIdOf(o) && listingIdOf(o) !== listingId)))) return { ended: true, reused: true };
      }
      throw error;
    }
  }

  async edit(tenantId, key, listingId, sku, changes) {
    const offers = await this.offers(tenantId, sku);
    const offer = offers.find((o) => published(o) && listingIdOf(o) === String(listingId) && o.offerId);
    if (!offer) throw failure("That option is not live on this eBay listing. Nothing was changed.", 409);
    const update = { sku, offers: [{ offerId: offer.offerId, ...(changes.price !== undefined ? { price: { value: changes.price, currency: "USD" } } : {}), ...(changes.quantity !== undefined ? { availableQuantity: changes.quantity } : {}) }] };
    if (changes.quantity !== undefined) update.shipToLocationAvailability = { quantity: changes.quantity };
    const res = await this.checked(tenantId, "POST", "bulk_update_price_quantity", { requests: [update] });
    const responses = res.body?.responses;
    const result = Array.isArray(responses) ? responses.find((r) => String(r.sku || "") === sku || String(r.offerId || "") === String(offer.offerId)) : null;
    if (!Array.isArray(responses) || !result) throw failure("eBay did not confirm that option's change.", 502, res.body);
    if (result.errors?.length || (result.statusCode != null && (Number(result.statusCode) < 200 || Number(result.statusCode) >= 300)) || (result.statusCode == null && result.warnings?.length)) throw failure("eBay did not take that option's change.", 502, result);
    return { updated: true, offerId: String(offer.offerId) };
  }
}

module.exports = { EbayInventoryGroupClient };
