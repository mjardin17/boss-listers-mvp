// Confirmed eBay-only variation listing actions. The existing read-only preview is the
// source of truth for posting; pull-back and option edits use their own local checks.
import { getItem, updateItem, type IntakeItem } from "./store";
import { getGroupDraft, getGroupDraftByKey, updateGroupDraft, type GroupDraft } from "./groupDrafts";
import { dryRunEbayVariationDraft, variationHash, variationOptions, variationPreviewGate, variationPreviewOf, variationGroupKey, type EbayReads, type VariationEbayPayload, type VariationPreviewInput, type VariationPreviewOption } from "./ebayDraft";

const { createDraftsDb, loadDraft } = require("../variationDrafts");
const stockDb = require("../supabaseInventory");
const { EbayInventoryGroupClient } = require("../channels/ebayInventoryGroup");
const { findBlockedListing } = require("../listingGuards");
const { checkBlockedItem } = require("../blockedItems");

export type VariationTarget = { groupId?: string; parentSku?: string };
export type VariationOperation = "post" | "pullBack" | "editOption" | "linkStock";
export type VariationAction = VariationTarget & { operation?: VariationOperation; check?: string; confirm?: string | boolean; confirmed?: boolean; confirmLive?: string; platforms?: unknown; platform?: unknown; itemId?: string; sku?: string; price?: unknown; quantity?: unknown };
export type VariationListing = { id: string; url?: string; listedAt?: string; groupKey?: string; offerIds?: Record<string, string>; endedAt?: string; inStock?: boolean; stockError?: string | null; check?: string };
type StockStore = { get: (tenant: string, sku: string) => Promise<any>; insert: (row: any) => Promise<any>; update: (tenant: string, sku: string, changes: any, expected?: string) => Promise<any> };
type Client = {
  post: (tenant: string, payload: VariationEbayPayload) => Promise<{ listingId: string; offerIds?: Record<string, string>; reused?: boolean }>;
  withdraw: (tenant: string, groupKey: string, skus: string[], listingId: string) => Promise<{ ended: boolean }>;
  edit: (tenant: string, groupKey: string, listingId: string, sku: string, changes: { price?: string; quantity?: number }) => Promise<any>;
};
export type VariationDeps = { ebayReads?: EbayReads; ebay?: Client; stock?: StockStore; loadStock?: (tenant: string, sku: string) => Promise<any>; group?: (tenant: string, id: string) => GroupDraft | null; item?: (tenant: string, id: string) => IntakeItem | null; saveGroup?: (tenant: string, id: string, change: (g: GroupDraft) => Partial<GroupDraft>) => GroupDraft | null; saveItem?: (tenant: string, id: string, change: (i: IntakeItem) => Partial<IntakeItem>) => IntakeItem | null; now?: () => Date };
type Result = { status: number; posted?: boolean; body: { ok: boolean; error?: string; message?: string; listing?: VariationListing; options?: any[]; title?: string; live?: boolean; manageable?: boolean; preview?: ReturnType<typeof variationPreviewOf>; alreadyListed?: boolean; warning?: string } };

const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
const failure = (status: number, error: string, rest: Record<string, unknown> = {}): Result => ({ status, body: { ok: false, error, ...rest } });
const now = (deps: VariationDeps) => (deps.now || (() => new Date()))().toISOString();
const stockStore = (deps: VariationDeps): StockStore => deps.stock || { get: stockDb.getStockItem, insert: stockDb.insertStockItem, update: stockDb.updateStockItem };
const clientOf = (deps: VariationDeps): Client => deps.ebay || new EbayInventoryGroupClient();
const groupOf = (tenant: string, id: string, deps: VariationDeps): GroupDraft | null => deps.group ? deps.group(tenant, id) : getGroupDraft(tenant, id) || getGroupDraftByKey(tenant, id);
const itemOf = (tenant: string, id: string, deps: VariationDeps): IntakeItem | null => deps.item ? deps.item(tenant, id) : getItem(tenant, id);
const saveGroup = (tenant: string, id: string, change: (g: GroupDraft) => Partial<GroupDraft>, deps: VariationDeps) => (deps.saveGroup || updateGroupDraft)(tenant, id, change);
const getStock = (tenant: string, sku: string, deps: VariationDeps) => (deps.loadStock || ((t, s) => loadDraft(createDraftsDb(t), s)))(tenant, sku);

export function variationTarget(input: VariationTarget): { groupId: string; parentSku: string; error?: string } {
  const groupId = text(input?.groupId), parentSku = text(input?.parentSku);
  if (Boolean(groupId) === Boolean(parentSku)) return { groupId, parentSku, error: "Pick one variation draft: groupId or parentSku." };
  return { groupId, parentSku };
}

function eBayOnly(input: VariationAction): boolean {
  if (input.platform !== undefined && input.platform !== "ebay") return false;
  return input.platforms === undefined || (Array.isArray(input.platforms) && input.platforms.length > 0 && input.platforms.every((v) => v === "ebay"));
}

function confirmed(input: VariationAction): boolean {
  return input.confirm === "CONFIRM" || input.confirm === true || input.confirmed === true || input.confirmLive === "PUBLISH_LIVE" || (input.operation === "post" && input.confirm === "PUBLISH_LIVE");
}

async function target(tenant: string, input: VariationTarget, deps: VariationDeps): Promise<{ input: VariationPreviewInput; kind: "group" | "stock"; id: string; listing?: VariationListing | null; title: string } | null> {
  const selected = variationTarget(input);
  if (selected.error) return null;
  if (selected.groupId) {
    const group = groupOf(tenant, selected.groupId, deps);
    if (!group) return null;
    const items = group.variations.map((v) => itemOf(tenant, v.itemId, deps)).filter((i): i is IntakeItem => Boolean(i));
    return { input: { group, items, tenantId: tenant }, kind: "group", id: group.id, listing: group.ebayListing || null, title: group.title };
  }
  const stock = await getStock(tenant, selected.parentSku, deps);
  if (!stock) return null;
  const parent = stock.parent || {};
  const listing = parent.ebayListing || parent.listing_config?.ebayListing || (parent.listing_config?.published?.listingId ? { id: parent.listing_config.published.listingId } : parent.ebay_listing_id ? { id: String(parent.ebay_listing_id) } : null);
  return { input: { stock, tenantId: tenant }, kind: "stock", id: selected.parentSku, listing, title: parent.title || selected.parentSku };
}

function optionConfig(t: NonNullable<Awaited<ReturnType<typeof target>>>, row: any, listing: VariationListing): Record<string, any> | null {
  if (t.kind !== "group") return row?.listing_config || null;
  return { ...(row?.listing_config || {}), variationGroup: { groupId: t.id, groupKey: listing.groupKey } };
}

function optionFor(options: VariationPreviewOption[], input: VariationAction): VariationPreviewOption | null {
  const sku = text(input.sku), itemId = text(input.itemId);
  if (Boolean(sku) === Boolean(itemId)) return null;
  return options.find((o) => sku ? o.sku === sku : o.itemId === itemId) || null;
}

export function variationChanges(input: VariationAction): { changes: { price?: string; quantity?: number }; error?: string } {
  const changes: { price?: string; quantity?: number } = {};
  if (input.price !== undefined) {
    const raw = String(input.price ?? "").trim();
    if (!/^\d+(?:\.\d{1,2})?$/.test(raw) || !Number.isFinite(Number(raw)) || !(Number(raw) > 0)) return { changes, error: "Give the exact price: more than 0, with at most 2 decimal places." };
    changes.price = Number(raw).toFixed(2);
  }
  if (input.quantity !== undefined) {
    const raw = typeof input.quantity === "string" ? input.quantity.trim() : input.quantity;
    if ((typeof raw !== "number" && (typeof raw !== "string" || !/^\d+$/.test(raw))) || !Number.isSafeInteger(Number(raw)) || Number(raw) < 0) return { changes, error: "Give a whole quantity of 0 or more." };
    changes.quantity = Number(raw);
  }
  if (!Object.keys(changes).length) return { changes, error: "Give an option price or quantity to change." };
  return { changes };
}

export function variationOptionCheck(listing: VariationListing | null | undefined, option: VariationPreviewOption): string | null {
  if (!listing?.id || listing.endedAt || !option.sku) return null;
  return variationHash({ operation: "editOption", listing: listing.id, sku: option.sku, price: option.price, quantity: option.quantity });
}

export function variationPullbackCheck(listing: VariationListing | null | undefined): string | null {
  if (!listing?.id || !listing.groupKey || listing.endedAt) return null;
  return variationHash({ operation: "pullBack", listing: listing.id, groupKey: listing.groupKey });
}

export async function variationStatus(tenant: string, input: VariationTarget, deps: VariationDeps = {}): Promise<Result> {
  const selected = variationTarget(input);
  if (selected.error) return failure(400, selected.error);
  const t = await target(tenant, input, deps);
  if (!t) return failure(404, "No such variation draft.");
  const options = variationOptions(t.input).options.filter((o) => o.active);
  const listing = t.listing ? { ...t.listing, ...(t.listing.groupKey ? { check: variationPullbackCheck(t.listing) || undefined } : {}) } : undefined;
  return { status: 200, body: { ok: true, title: t.title, live: Boolean(listing?.id && !listing.endedAt), manageable: Boolean(listing?.id && listing.groupKey && !listing.endedAt), listing, options: options.map((o) => ({ ...o, check: listing?.groupKey ? variationOptionCheck(listing, o) : null })) } };
}

function existingConflict(row: any, listingId?: string): boolean {
  return Boolean(row?.ebay_listing_id && String(row.ebay_listing_id) !== String(listingId || ""));
}

async function preflightStock(tenant: string, t: NonNullable<Awaited<ReturnType<typeof target>>>, options: VariationPreviewOption[], deps: VariationDeps): Promise<string | null> {
  const store = stockStore(deps);
  for (const o of options) {
    const row = await store.get(tenant, o.sku!);
    const sameGroup = row?.ebay_listing_id && (t.kind === "group" ? row.listing_config?.variationGroup?.groupId === t.id && row.listing_config?.variationGroup?.groupKey === variationGroupKey(tenant, `group:${t.id}`) : row.parent_sku === t.id);
    if (existingConflict(row) && !sameGroup) return `${o.name}: this stock item is already tied to another eBay listing. Nothing was posted.`;
    if (row && Number.isInteger(Number(row.quantity)) && Number(row.quantity) < Number(o.quantity)) return `${o.name}: only ${row.quantity} in stock; the draft says ${o.quantity}. Fix the quantity before posting.`;
  }
  return null;
}

async function saveListing(tenant: string, t: NonNullable<Awaited<ReturnType<typeof target>>>, listing: VariationListing, deps: VariationDeps): Promise<void> {
  if (t.kind === "group") {
    const skus = new Map(variationOptions(t.input).options.filter((o) => o.active && o.itemId && o.sku).map((o) => [o.itemId, o.sku]));
    if (!saveGroup(tenant, t.id, (cur) => ({ ebayListing: listing, status: "approved", variations: cur.variations.map((v) => v.sku || !skus.get(v.itemId) ? v : { ...v, sku: skus.get(v.itemId)! }) }), deps)) throw new Error("Could not save the group listing.");
    return;
  }
  const store = stockStore(deps);
  const row = await store.get(tenant, t.id);
  if (!row) throw new Error("Could not find the variation parent in stock.");
  const config = { ...(row.listing_config || {}), ebayListing: listing, published: { listingId: listing.id, at: listing.listedAt || now(deps) }, updated_at: now(deps) };
  if (!await store.update(tenant, t.id, { status: listing.endedAt ? "ended" : "active", listing_config: config }, row.updated_at)) throw new Error("The variation parent changed while saving.");
}

async function linkOptions(tenant: string, t: NonNullable<Awaited<ReturnType<typeof target>>>, listing: VariationListing, options: VariationPreviewOption[], deps: VariationDeps): Promise<string | null> {
  const store = stockStore(deps);
  const errors: string[] = [];
  for (const o of options) {
    try {
      const row = await store.get(tenant, o.sku!);
      if (existingConflict(row, listing.id)) throw new Error("already tied to another eBay listing");
      const config = optionConfig(t, row, listing);
      const needsConfig = t.kind === "group" && (row?.listing_config?.variationGroup?.groupId !== t.id || row?.listing_config?.variationGroup?.groupKey !== listing.groupKey);
      const expectedStatus = Number(row?.quantity) > 0 ? "active" : Number.isInteger(Number(row?.quantity)) && row?.quantity != null ? "out_of_stock" : o.quantity === 0 ? "out_of_stock" : "active";
      if (row?.ebay_listing_id && String(row.ebay_listing_id) === listing.id && Number(row.last_ebay_quantity) === o.quantity && row.status === expectedStatus && !needsConfig) continue;
      const link = { ebay_listing_id: listing.id, last_ebay_quantity: o.quantity, ...(config ? { listing_config: config } : {}) };
      if (!row) {
        const item = t.input.group ? itemOf(tenant, o.itemId || "", deps) : null;
        const inserted = await store.insert({ tenant_id: tenant, sku: o.sku, title: item?.draft?.title || o.name, description: item?.draft?.description || t.input.group?.description || o.name, price: Number(o.price), quantity: o.quantity, image_url: o.photoUrl, image_urls: o.photos, condition: item?.draft?.condition || t.input.group?.condition || null, status: o.quantity === 0 ? "out_of_stock" : "active", source: "manual", published: false, ...link });
        if (!inserted) throw new Error("the stock row did not save");
      } else {
        const quantity = Number.isInteger(Number(row.quantity)) ? Number(row.quantity) : o.quantity!;
        const saved = await store.update(tenant, o.sku!, { ...link, status: quantity > 0 ? "active" : "out_of_stock" }, row.updated_at);
        if (!saved) throw new Error("the stock row changed at the same time");
      }
    } catch (error: any) { errors.push(`${o.name}: ${String(error?.message || "could not link it").slice(0, 140)}`); }
  }
  return errors.length ? errors.join("; ") : null;
}

async function clearOptions(tenant: string, t: NonNullable<Awaited<ReturnType<typeof target>>>, listing: VariationListing, options: VariationPreviewOption[], deps: VariationDeps): Promise<string | null> {
  const store = stockStore(deps);
  const errors: string[] = [];
  for (const o of options) {
    try {
      const row = await store.get(tenant, o.sku!);
      if (!row || !row.ebay_listing_id || String(row.ebay_listing_id) !== listing.id) continue;
      const config = t.kind === "group" && row.listing_config?.variationGroup?.groupId === t.id ? { ...row.listing_config } : null;
      if (config) delete config.variationGroup;
      const saved = await store.update(tenant, o.sku!, { ebay_listing_id: null, last_ebay_quantity: null, status: Number(row.quantity) > 0 ? "draft" : "out_of_stock", ...(config ? { listing_config: config } : {}) }, row.updated_at);
      if (!saved) throw new Error("the stock row changed at the same time");
    } catch (error: any) { errors.push(`${o.name}: ${String(error?.message || "could not clear it").slice(0, 140)}`); }
  }
  return errors.length ? errors.join("; ") : null;
}

async function saveOption(tenant: string, t: NonNullable<Awaited<ReturnType<typeof target>>>, o: VariationPreviewOption, changes: { price?: string; quantity?: number }, deps: VariationDeps): Promise<string | null> {
  const errors: string[] = [];
  if (t.kind === "group") {
    try {
      if (!saveGroup(tenant, t.id, (cur) => ({ variations: cur.variations.map((v) => v.itemId === o.itemId ? { ...v, ...(changes.price !== undefined ? { priceSuggested: Number(changes.price), priceBasis: "none", priceSource: "owner" } : {}), ...(changes.quantity !== undefined ? { quantity: changes.quantity } : {}) } : v) }), deps)) throw new Error("the group changed at the same time");
      if (o.itemId) {
        const save = deps.saveItem || (deps.item ? null : updateItem);
        if (save && !save(tenant, o.itemId, () => ({ ...(changes.price !== undefined ? { manualPrice: Number(changes.price) } : {}), ...(changes.quantity !== undefined ? { quantity: changes.quantity } : {}) }))) throw new Error("the intake item could not be saved");
      }
    } catch (error: any) { errors.push(String(error?.message || "could not save the group").slice(0, 140)); }
  }
  try {
    const store = stockStore(deps);
    let current = await store.get(tenant, o.sku!);
    if (current?.ebay_listing_id && String(current.ebay_listing_id) !== t.listing!.id) throw new Error("already tied to another eBay listing");
    if (!current?.ebay_listing_id) {
      const linked = await linkOptions(tenant, t, t.listing!, [{ ...o, ...(changes.price !== undefined ? { price: changes.price } : {}), ...(changes.quantity !== undefined ? { quantity: changes.quantity } : {}) }], deps);
      if (linked) throw new Error(linked);
      current = await store.get(tenant, o.sku!);
    }
    if (current) {
      const config = optionConfig(t, current, t.listing!);
      const patch = { ...(changes.price !== undefined ? { price: Number(changes.price) } : {}), ...(changes.quantity !== undefined ? { quantity: changes.quantity, last_ebay_quantity: changes.quantity, status: changes.quantity ? "active" : "out_of_stock" } : {}), ...(config && t.kind === "group" ? { listing_config: config } : {}) };
      if (!await store.update(tenant, o.sku!, patch, current.updated_at)) throw new Error("the stock row changed at the same time");
    } else throw new Error("the stock row did not save");
  } catch (error: any) { errors.push(String(error?.message || "could not save the stock row").slice(0, 140)); }
  return errors.length ? errors.join("; ") : null;
}

function ebayError(error: any): string {
  const messages = (error?.ebayBody?.errors || []).map((e: any) => String(e.longMessage || e.message || "").trim()).filter(Boolean);
  return messages.length && Number(error.statusCode) < 500 ? `eBay did not take it: ${[...new Set(messages)].join(" ").slice(0, 400)}` : String(error?.message || "eBay did not give a clear answer.").slice(0, 400);
}

async function run(tenant: string, input: VariationAction, deps: VariationDeps): Promise<Result> {
  const selected = variationTarget(input);
  if (selected.error) return failure(400, selected.error);
  if (!eBayOnly(input)) return failure(400, "This action is eBay only. No other site is allowed.");
  const operation = input.operation || "post";
  if (!["post", "pullBack", "editOption", "linkStock"].includes(operation)) return failure(400, "Choose post, pull back, edit option, or retry stock.");
  if (!confirmed({ ...input, operation })) return failure(400, "Nothing changed. Tap Confirm to continue.");
  const t = await target(tenant, input, deps);
  if (!t) return failure(404, "No such variation draft.");
  const options = variationOptions(t.input).options.filter((o) => o.active);
  const check = text(input.check);
  if (operation === "post") {
    if (t.listing?.id) return failure(409, "This variation draft is already listed on eBay. Nothing else was posted.", { alreadyListed: true, listing: t.listing });
    const gate = variationPreviewGate(t.input);
    if (gate) return failure(gate.status, gate.error);
    const dry = await dryRunEbayVariationDraft(t.input, deps.ebayReads);
    const preview = variationPreviewOf(dry);
    if (!dry.ok || !dry.send || !preview.check) return failure(409, "Not posted. Fix the problems listed first.", { preview });
    if (!check || preview.check !== check) return failure(409, "Not posted. Something changed since you looked. Check it again, then post.", { preview });
    let stockProblem: string | null;
    try { stockProblem = await preflightStock(tenant, t, options, deps); }
    catch (error: any) { return failure(error?.statusCode === 503 ? 503 : 502, "Could not read the option stock rows. Nothing was posted."); }
    if (stockProblem) return failure(409, stockProblem);
    let made: Awaited<ReturnType<Client["post"]>>;
    try { made = await clientOf(deps).post(tenant, dry.send); }
    catch (error: any) { const status = [403, 409].includes(Number(error?.statusCode)) ? Number(error.statusCode) : 502; return failure(status, ebayError(error)); }
    if (!made?.listingId) return failure(502, "eBay did not give a listing ID. Check eBay before trying again.");
    const listing: VariationListing = { id: String(made.listingId), url: `https://www.ebay.com/itm/${made.listingId}`, listedAt: now(deps), groupKey: dry.send.groupKey, ...(made.offerIds ? { offerIds: made.offerIds } : {}), check: preview.check };
    let referenceError = "";
    try { await saveListing(tenant, t, { ...listing, inStock: false, stockError: "Stock linkage has not finished yet." }, deps); }
    catch (error: any) { referenceError = String(error?.message || "unknown problem").slice(0, 140); }
    const stockError = await linkOptions(tenant, t, listing, options, deps);
    const saved = { ...listing, inStock: !stockError, stockError };
    try { await saveListing(tenant, t, saved, deps); referenceError = ""; }
    catch (error: any) { referenceError = referenceError || String(error?.message || "unknown problem").slice(0, 140); }
    const warnings = [referenceError ? `Live on eBay, but the listing reference could not be saved: ${referenceError}. Check eBay before trying again.` : "", stockError ? `Live on eBay, but not all stock rows were linked: ${stockError}` : ""].filter(Boolean);
    return { status: 200, posted: !made.reused, body: { ok: true, listing: saved, ...(warnings.length ? { warning: warnings.join(" ") } : { message: made.reused ? "Already listed on eBay only; all option stock rows are linked." : "Listed on eBay only. Each option is linked to its own stock count." }) } };
  }
  if (!t.listing?.id || t.listing.endedAt) return failure(409, t.listing?.endedAt ? "This eBay listing has already ended." : "This variation draft is not live on eBay.");
  if (!t.listing.groupKey) return failure(409, "This listing has no Inventory API group key. Nothing was changed.");
  if (operation === "linkStock") {
    if (t.listing.inStock !== false) return failure(409, "The option stock rows are already linked or this listing has no stock retry to do.");
    if (!check || check !== variationPullbackCheck(t.listing)) return failure(409, "This listing changed since you looked. Open it again before retrying stock.");
    const stockError = await linkOptions(tenant, t, t.listing, options, deps);
    const listing = { ...t.listing, inStock: !stockError, stockError };
    try { await saveListing(tenant, t, listing, deps); }
    catch (error: any) { return { status: 200, body: { ok: true, listing, warning: `Stock retry finished, but could not save that here: ${String(error?.message || "unknown problem").slice(0, 140)}` } }; }
    return { status: 200, body: { ok: true, listing, ...(stockError ? { warning: `Live on eBay, but not all stock rows were linked: ${stockError}` } : { message: "All option stock rows are linked to the eBay listing." }) } };
  }
  if (operation === "pullBack") {
    if (!check || check !== variationPullbackCheck(t.listing)) return failure(409, "This listing changed since you looked. Open it again before pulling it back.");
    try { await clientOf(deps).withdraw(tenant, t.listing.groupKey, options.map((o) => o.sku!), t.listing.id); }
    catch (error: any) { return failure(502, ebayError(error)); }
    const listing = { ...t.listing, endedAt: now(deps) };
    const stockError = await clearOptions(tenant, t, listing, options, deps);
    try { await saveListing(tenant, t, listing, deps); }
    catch (error: any) { return { status: 200, body: { ok: true, listing, warning: `Ended on eBay, but could not save that here: ${String(error?.message || "unknown problem").slice(0, 140)}` } }; }
    return { status: 200, body: { ok: true, listing, ...(stockError ? { warning: `Ended on eBay, but stock cleanup failed: ${stockError}` } : { message: "Ended the eBay listing. No other site was changed." }) } };
  }
  const o = optionFor(options, input);
  if (!o) return failure(400, "Pick one active option by itemId or SKU.");
  if (findBlockedListing({ title: o.name, sku: o.sku }) || checkBlockedItem({ title: o.name, sku: o.sku }).blocked) return failure(403, "This item can't be listed or posted from Boss Listers.");
  const parsed = variationChanges(input);
  if (parsed.error) return failure(400, parsed.error);
  if (!check || check !== variationOptionCheck(t.listing, o)) return failure(409, "That option changed since you looked. Open it again before editing.");
  try { await clientOf(deps).edit(tenant, t.listing.groupKey, t.listing.id, o.sku!, parsed.changes); }
  catch (error: any) { return failure([403, 409].includes(Number(error?.statusCode)) ? Number(error.statusCode) : 502, ebayError(error)); }
  const stockError = await saveOption(tenant, t, o, parsed.changes, deps);
  return { status: 200, body: { ok: true, listing: t.listing, ...(stockError ? { warning: `Changed on eBay, but could not save that here: ${stockError}` } : { message: `Changed ${o.name} on eBay only.` }) } };
}

const inFlight = new Map<string, { signature: string; promise: Promise<Result> }>();
export function actOnEbayVariation(tenant: string, input: VariationAction, deps: VariationDeps = {}): Promise<Result> {
  const op = input.operation || "post";
  const selected = variationTarget(input);
  if (!confirmed({ ...input, operation: op }) || !eBayOnly(input) || !text(input.check) || selected.error) return run(tenant, input, deps);
  const group = selected.groupId ? groupOf(tenant, selected.groupId, deps) : null;
  const groupId = group?.id || selected.groupId;
  const itemId = text(input.itemId);
  const variant = group?.variations.find((v) => v.itemId === itemId);
  const optionSku = text(input.sku) || variant?.sku || (itemId && group ? itemOf(tenant, itemId, deps)?.sku || `IN-${itemId.slice(0, 8).toUpperCase()}` : itemId);
  const key = JSON.stringify([tenant, groupId, selected.parentSku, op, op === "editOption" ? optionSku : ""]);
  const parsed = op === "editOption" ? variationChanges(input) : null;
  const signature = JSON.stringify([text(input.check), op === "editOption" ? (parsed?.error ? [input.price, input.quantity] : [parsed?.changes.price, parsed?.changes.quantity]) : []]);
  const existing = inFlight.get(key);
  if (existing) return existing.signature === signature ? existing.promise.then((r) => ({ ...r, posted: false })) : Promise.resolve(failure(409, "Another change to this variation is still running. Open it again before trying."));
  const promise = run(tenant, input, deps).finally(() => { if (inFlight.get(key)?.promise === promise) inFlight.delete(key); });
  inFlight.set(key, { signature, promise });
  return promise;
}
