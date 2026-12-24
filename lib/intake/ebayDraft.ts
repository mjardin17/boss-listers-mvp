// lib/intake/ebayDraft.ts
// DRY RUN: turns one approved Lounge draft into the exact inventory item + offer eBay would
// receive, plus everything standing in the way, in plain words. Sends nothing to eBay.
//
// The payload itself is built by EbayConnector.createListing({ dryRun: true }), the same code
// that posts from stock, so what is shown here is what would be sent. The payload is only
// returned when there are no problems, so a half-finished listing can never be posted from it.

import crypto from "node:crypto";
import type { IntakeDraft, IntakeItem } from "./store";
import type { GroupDraft } from "./groupDrafts";

const { EbayConnector } = require("../channels/apiConnectors");
const { variationBrand, isHandGrouped, variationOptionProblems } = require("../variationDrafts");
const { tradingConditionId, money } = require("../channels/ebayGroupListing");
const { conditionFromId } = require("../ebayCondition");
const { findBlockedListing } = require("../listingGuards");
const { checkBlockedItem } = require("../blockedItems");
const { bannedWords } = require("../listofa/vero");
const { savedShippingPolicyId } = require("../ebaySettings");
const { categoryRules, resolvePolicies } = require("../ebayPublishInputs");
const { TITLE_MAX_CHARS, MAX_PICTURES_PER_LISTING, MIN_GROUP_ITEMS, MAX_VARIATIONS_PER_LISTING, CHOICE_VALUE_MAX_CHARS } = require("./ebayLimits");

export type EbayProblem = {
  /** Which part of the draft to fix. */
  field: "approval" | "blocked" | "words" | "photos" | "title" | "description" | "price" | "category" | "condition" | "details" | "shipping" | "ebay" | "group" | "brand" | "options" | "quantity" | "aspect" | "listed";
  /** The one item detail this is about, e.g. "Brand". */
  detail?: string;
  option?: string;
  text: string;
};

type Option = { id: string; name: string };
export type EbayRules = {
  aspects: { name: string; required: boolean; multi: boolean; listOnly: boolean; values: string[]; variation?: boolean; variationEnabled?: boolean }[];
  conditions: { id: string; name: string; needs: { id: string; name: string; values: Option[] }[] }[];
};
export type EbayPolicies = {
  fulfillment_policy_id: string; payment_policy_id: string; return_policy_id: string; merchant_location_key: string;
  names?: { shipping: string; payment: string; returns: string };
  needs_weight?: boolean;
  /** How the shipping policy was picked, and every one eBay returned. "gone": the saved one no longer exists. */
  shipping_choice?: { why: "saved" | "gone" | "only" | "default" | "first"; options: { id: string; name: string; by_weight: boolean }[] };
};

/** What EbayConnector.createListing() is given. It builds `payload` from exactly this. */
export type EbaySend = { product: Record<string, unknown>; policies: EbayPolicies };

export type EbayDryRun = {
  ok: boolean;
  problems: EbayProblem[];
  /** Things that do not stop the listing but that Joshua should know. */
  notes: string[];
  /** What the buyer would see, filled in as far as the draft goes. */
  show: {
    title: string; description: string; price: string | null; quantity: 1; photos: string[];
    categoryId: string | null; categoryName: string | null; condition: string | null;
    details: { name: string; value: string }[];
    policies: { shipping: string; payment: string; returns: string } | null;
    /** Plain words about the shipping policy: why this one, and whether it charges by weight. */
    shippingNotes: string[];
    /** The shipping policies on the eBay account, the one used now, and whether Joshua picked it. */
    shipping: { options: { id: string; name: string; by_weight: boolean }[]; id: string | null; saved: boolean };
  };
  /** The exact eBay request bodies. Null until every problem is fixed. */
  payload: { inventory_item: Record<string, unknown>; offer: Record<string, unknown> } | null;
  /** Null until every problem is fixed, like the payload. */
  send: EbaySend | null;
};

// eBay Inventory API limits.
const DESCRIPTION_MAX = 4000;
const DETAIL_NAME_MAX = 40;
const DETAIL_VALUE_MAX = 50;
const DETAIL_VALUES_MAX = 30;

// eBay condition number -> the word the Inventory API wants. 3000 is plain "Used".
const CONDITION_ENUM: Record<string, string> = {
  1000: "NEW", 1500: "NEW_OTHER", 1750: "NEW_WITH_DEFECTS", 2000: "CERTIFIED_REFURBISHED",
  2010: "EXCELLENT_REFURBISHED", 2020: "VERY_GOOD_REFURBISHED", 2030: "GOOD_REFURBISHED", 2500: "SELLER_REFURBISHED",
  2750: "LIKE_NEW", 2990: "PRE_OWNED_EXCELLENT", 3000: "USED_EXCELLENT", 3010: "PRE_OWNED_FAIR",
  4000: "USED_VERY_GOOD", 5000: "USED_GOOD", 6000: "USED_ACCEPTABLE", 7000: "FOR_PARTS_OR_NOT_WORKING",
};
// In trading card categories eBay reuses these two numbers for Graded and Ungraded.
const GRADED = "2750";
const UNGRADED = "4000";

const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();
const norm = (v: unknown) => clean(v).toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim();
const same = (a: unknown, b: unknown) => norm(a) === norm(b);
const some = (list: string[], max = 6) => `${list.slice(0, max).join(", ")}${list.length > max ? ", ..." : ""}`;

/** The one option this value means ("PSA", "Near Mint"), or null when none or several fit. */
function chooseOption(value: unknown, options: Option[]): Option | null {
  const v = norm(value);
  if (!v) return null;
  const exact = options.find((o) => norm(o.name) === v);
  if (exact) return exact;
  const close = options.filter((o) => norm(o.name).startsWith(`${v} `) || norm(o.name).split(" ").includes(v));
  return close.length === 1 ? close[0] : null;
}

function specific(draft: IntakeDraft, name: string): string {
  const hit = Object.entries(draft.specifics || {}).find(([k]) => same(k, name));
  return hit ? clean(hit[1]) : "";
}

function isBlocked(item: IntakeItem, sku: string): boolean {
  const { title, description, condition, brand, category, card, specifics } = item.draft;
  return Boolean(findBlockedListing({ title, sku, description, condition, metadata: { brand, category, card, specifics } }))
    || checkBlockedItem({ title, sku, description, aspects: specifics, ...(card ? { name: card.name, set: card.set, number: card.number } : {}) }).blocked;
}

/** The draft's condition word as one of the conditions this category really accepts. Never a guess upwards. */
function pickCondition(draft: IntakeDraft, rules: EbayRules | null, problems: EbayProblem[], notes: string[]) {
  const none = { id: null as string | null, name: null as string | null, descriptors: [] as { name: string; values: string[] }[], used: [] as string[] };
  const accepted = rules?.conditions || [];
  const word = clean(draft.condition);
  const options = accepted.map((c) => c.name);
  let picked = accepted.find((c) => same(c.name, word)) || null;

  const isCardCategory = [GRADED, UNGRADED].every((id) => accepted.some((c) => c.id === id && c.needs.length));
  if (!picked && isCardCategory) {
    const graded = /^(yes|true)$/i.test(specific(draft, "Graded")) || /\b(psa|bgs|cgc|sgc)\s*\d/i.test(draft.title || "");
    picked = accepted.find((c) => c.id === (graded ? GRADED : UNGRADED)) || null;
  }
  if (!picked) {
    if (!word) {
      problems.push({ field: "condition", text: `No condition yet.${options.length ? ` eBay takes: ${some(options, 8)}.` : ""}` });
      return none;
    }
    const mapped = tradingConditionId(word);
    // "New without tags" and "New (open box)" are eBay's "New other", not brand new.
    const id = mapped === 1000 && /without|open|other/i.test(word) ? "1500" : mapped ? String(mapped) : null;
    if (id && !accepted.length) return { ...none, id, name: conditionFromId(id) as string };
    picked = accepted.find((c) => c.id === id) || null;
    if (!picked && id === "2750") {
      picked = accepted.find((c) => c.id === "3000") || null;
      if (picked) notes.push(`This category has no "like new", so eBay will say "${picked.name}".`);
    }
    if (!picked) {
      problems.push({ field: "condition", text: `eBay does not take "${word}" in this category.${options.length ? ` It takes: ${some(options, 8)}.` : ""}` });
      return none;
    }
  }

  const descriptors: { name: string; values: string[] }[] = [];
  for (const need of picked.needs) {
    const have = specific(draft, need.name);
    const option = chooseOption(have, need.values);
    if (option) descriptors.push({ name: need.id, values: [option.id] });
    else problems.push({ field: "condition", detail: need.name, text: `eBay needs "${need.name}" for this item${have ? `, and does not know "${have}"` : ""}. Pick one: ${some(need.values.map((v) => v.name))}.` });
  }
  return { id: picked.id, name: picked.name, descriptors, used: picked.needs.map((n) => n.name) };
}

/** The draft's specifics as eBay item details, using eBay's own spelling where it has one. */
function pickDetails(draft: IntakeDraft, rules: EbayRules | null, usedByCondition: string[], problems: EbayProblem[], notes: string[]) {
  const known = rules?.aspects || [];
  const ruleFor = (name: string) => known.find((a) => same(a.name, name));
  const have: [string, string][] = Object.entries(draft.specifics || {}).map(([k, v]) => [clean(k), clean(v)]);
  // What the identify step read off the item itself, only where this category asks for it.
  const own: [string, string | null | undefined][] = [
    ["Brand", draft.brand], ["Card Name", draft.card?.name], ["Set", draft.card?.set],
    ["Card Number", draft.card?.number], ["Year Manufactured", draft.card?.year],
  ];
  for (const [name, value] of own) {
    if (clean(value) && ruleFor(name) && !have.some(([k, v]) => v && same(k, name))) have.push([name, clean(value)]);
  }

  const aspects: Record<string, string[]> = {};
  const refused = new Map<string, string>();
  for (const [rawName, value] of have) {
    const rule = ruleFor(rawName);
    const name = rule?.name || rawName;
    if (!name || !value || (!rule && usedByCondition.some((u) => same(u, name)))) continue;
    if (/^certification number$/i.test(name)) {
      notes.push("Left out the certification number: it belongs to one exact slab, and this one was copied.");
      continue;
    }
    const spelled = (v: string) => rule?.values.find((k) => same(k, v));
    const parts = value.split(",").map(clean).filter(Boolean);
    const list = rule?.multi && !spelled(value) && parts.length > 1 && parts.every(spelled) ? parts : [value];
    const values = [...new Set(list.map((v) => spelled(v) || v))].slice(0, DETAIL_VALUES_MAX);
    if ((rule?.listOnly && !values.every(spelled)) || name.length > DETAIL_NAME_MAX || values.some((v) => v.length > DETAIL_VALUE_MAX)) {
      refused.set(name, value);
      if (!rule?.required) notes.push(`Left out "${name}": eBay does not take "${value.slice(0, 60)}" there.`);
      continue;
    }
    aspects[name] = values;
  }

  for (const rule of known.filter((a) => a.required && !aspects[a.name])) {
    const bad = refused.get(rule.name);
    const hint = rule.values.length ? ` ${rule.listOnly ? "Pick one" : "For example"}: ${some(rule.values)}.` : "";
    problems.push({ field: "details", detail: rule.name, text: `eBay needs "${rule.name}" in this category${bad ? `, and does not take "${bad.slice(0, 60)}"` : ""}.${hint}` });
  }
  return aspects;
}

const POLICY_WORDS: Record<string, string> = {
  fulfillment_policy_id: "a shipping policy", payment_policy_id: "a payment policy",
  return_policy_id: "a return policy", merchant_location_key: "an address to ship from",
};
const POLICY_KEYS = Object.keys(POLICY_WORDS) as (keyof EbayPolicies)[];

/** Never lets a shipping policy be picked quietly: says why this one, and what it left out. */
function aboutShipping(policies: EbayPolicies | null): string[] {
  if (!policies) return [];
  const { why, options = [] } = policies.shipping_choice || {};
  const others = options.filter((o) => o.id !== policies.fulfillment_policy_id).map((o) => o.name);
  if (why === "gone") return ["The one you picked is no longer on your eBay account."];
  return [
    why === "saved" ? "You picked it for all drafts." : "",
    why === "only" ? "It is the only shipping policy on your eBay account." : "",
    why === "default" ? "It is the one eBay marks as your default." : "",
    why === "first" ? "eBay did not mark a default, so this is the first one it returned." : "",
    others.length ? `Not used: ${others.join(", ")}.` : "",
    policies.needs_weight ? "It charges by weight. This draft has no weight, so the shipping cost can't be worked out." : "",
  ].filter(Boolean);
}

/** Builds the listing from facts already read. No network. */
export async function buildEbayDryRun(
  item: IntakeItem,
  facts: { rules?: EbayRules | null; rulesError?: any; policies?: EbayPolicies | null; policiesError?: any } = {},
  withPayload = true,
): Promise<EbayDryRun> {
  const { draft } = item;
  const problems: EbayProblem[] = [];
  const notes: string[] = [];
  const sku = item.sku || `IN-${item.id.slice(0, 8).toUpperCase()}`; // same SKU as the saved draft product (lib/intake/server.ts)
  const title = clean(draft.title);
  const description = String(draft.description || "").trim();
  const amount = Number(item.manualPrice ?? item.price?.suggested ?? 0);
  const price = Number.isFinite(amount) && amount > 0 ? amount.toFixed(2) : null;
  const photos = [...new Set(item.photos || [])].filter((u) => /^https:\/\//i.test(u)).slice(0, MAX_PICTURES_PER_LISTING);
  const categoryId = clean(draft.ebayCategoryId) || null;
  const rules = facts.rules || null;
  const show: EbayDryRun["show"] = {
    title, description, price, quantity: 1, photos, categoryId, categoryName: clean(draft.category) || null,
    condition: null, details: [], policies: facts.policies?.names || null, shippingNotes: aboutShipping(facts.policies || null),
    shipping: {
      options: facts.policies?.shipping_choice?.options || [], id: facts.policies?.fulfillment_policy_id || null,
      saved: facts.policies?.shipping_choice?.why === "saved",
    },
  };

  if (isBlocked(item, sku)) {
    return { ok: false, problems: [{ field: "blocked", text: "This item is on your never-list. It can't be posted." }], notes, show, payload: null, send: null };
  }
  if (item.status !== "approved") problems.push({ field: "approval", text: "You have not approved this draft yet." });
  const banned = bannedWords([title, description, draft.brand, ...Object.values(draft.specifics || {})].join(" | "));
  if (banned.length) problems.push({ field: "words", text: `Take out ${banned.map((w: string) => `"${w}"`).join(", ")}. eBay removes listings that use ${banned.length > 1 ? "these words" : "this word"}.` });
  if (!photos.length) problems.push({ field: "photos", text: "No photo. eBay needs at least one." });
  if (!title) problems.push({ field: "title", text: "No title yet." });
  else if (title.length > TITLE_MAX_CHARS) problems.push({ field: "title", text: `The title is ${title.length} letters. eBay allows ${TITLE_MAX_CHARS}.` });
  if (!description) problems.push({ field: "description", text: "No description yet." });
  else if (description.length > DESCRIPTION_MAX) problems.push({ field: "description", text: `The description is ${description.length} letters. eBay allows ${DESCRIPTION_MAX}.` });
  if (!price) problems.push({ field: "price", text: "No price yet." });

  if (!categoryId) {
    problems.push({ field: "category", text: 'No eBay category yet. Tap "Sell one like this" on a matching eBay listing to fill it in.' });
  } else if ([400, 404].includes(facts.rulesError?.statusCode)) {
    problems.push({ field: "category", text: `eBay does not take listings in category ${categoryId}. Pick a more exact one.` });
  } else if (!rules) {
    problems.push({ field: "ebay", text: `Could not read eBay's rules for this category, so nothing was checked. Try again in a minute. (${clean(facts.rulesError?.message) || "no answer"})` });
  }

  const condition = pickCondition(draft, rules, problems, notes);
  const aspects = pickDetails(draft, rules, condition.used, problems, notes);
  show.condition = condition.name;
  show.details = Object.entries(aspects).map(([name, values]) => ({ name, value: values.join(", ") }));

  const policies = facts.policies || null;
  if (!policies) {
    const message = clean(facts.policiesError?.message) || "no answer";
    const missing = POLICY_KEYS.filter((k) => message.includes(k)).map((k) => POLICY_WORDS[k]);
    problems.push({ field: "shipping", text: missing.length ? `Your eBay account still needs ${missing.join(" and ")}.` : `Could not read your eBay shipping and return settings. (${message})` });
  } else if (policies.shipping_choice?.why === "gone") {
    problems.push({ field: "shipping", text: "The shipping policy you picked for all drafts is no longer on your eBay account. Pick another one." });
  } else if (policies.needs_weight) {
    problems.push({ field: "shipping", text: `Your eBay shipping policy "${policies.names?.shipping}" charges by weight, and this draft has no weight. Use a flat or free shipping policy.` });
  }

  if (problems.length) return { ok: false, problems, notes, show, payload: null, send: null };
  if (!withPayload) return { ok: true, problems, notes, show, payload: null, send: null };
  const product = {
    sku, title, description, price, quantity: 1, category_id: categoryId, image_urls: photos, aspects,
    condition: CONDITION_ENUM[condition.id as string], condition_descriptors: condition.descriptors,
  };
  const run = await new EbayConnector().createListing(product, policies, { dryRun: true });
  if (!run.ready_for_live) {
    const missing = POLICY_KEYS.filter((k) => run.missing.includes(`policies.${k}`)).map((k) => POLICY_WORDS[k]);
    return { ok: false, problems: [{ field: "shipping", text: `Your eBay account still needs ${missing.join(" and ")}.` }], notes, show, payload: null, send: null };
  }
  return { ok: true, problems, notes, show, payload: run.payloads, send: { product, policies: policies as EbayPolicies } };
}

/**
 * What the screen gets. `check` is a fingerprint of the exact eBay request: posting sends it back,
 * so what goes live is what was shown, or nothing.
 */
export function previewOf({ ok: ready, problems, notes, show, payload }: EbayDryRun) {
  const check = payload ? crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex") : null;
  return { ready, problems, notes, show, check };
}

/** The two things this reads from eBay. There is nothing here that can create or change a listing. */
export type EbayReads = { rules?: (categoryId: string) => Promise<EbayRules>; policies?: (tenantId: string) => Promise<EbayPolicies> };

export const readEbayPolicies = async (tenantId: string): Promise<EbayPolicies> => resolvePolicies(
  await new EbayConnector()._getAccessToken(tenantId),
  { useDefaultShipping: true, savedShippingId: savedShippingPolicyId(tenantId) },
);

/** The dry run Joshua sees: reads eBay's rules and his own policies (free, read-only), then builds. */
export async function dryRunEbayDraft(item: IntakeItem, reads: EbayReads = {}): Promise<EbayDryRun> {
  const categoryId = clean(item.draft.ebayCategoryId);
  const [rules, policies] = await Promise.allSettled([
    categoryId ? (reads.rules || categoryRules)(categoryId) : Promise.resolve(null),
    (reads.policies || readEbayPolicies)(item.tenantId),
  ]);
  return buildEbayDryRun(item, {
    rules: rules.status === "fulfilled" ? rules.value : null,
    rulesError: rules.status === "rejected" ? rules.reason : null,
    policies: policies.status === "fulfilled" ? policies.value : null,
    policiesError: policies.status === "rejected" ? policies.reason : null,
  });
}

export type VariationPreviewInput = { group?: GroupDraft | null; items?: IntakeItem[]; stock?: any; tenantId?: string };
export type VariationPreviewGate = { status: number; field: "approval" | "group" | "listed" | "blocked"; error: string };
export type VariationPreviewOption = {
  itemId: string | null; sku: string | null; name: string; photoUrl: string | null; photos: string[];
  price: string | null; priceSource: "owner" | "suggested" | "none"; quantity: number | null; active: boolean;
};
export type VariationEbayRules = {
  varyingAspect: string; varyingAspects: string[]; minVariations: number; maxVariations: number;
  photosPerOption: number; optionNameMax: number; aspectRule: string; countRule: string; photoRule: string;
};
export type VariationEbayPayload = {
  groupKey: string; marketplaceId: "EBAY_US";
  group: Record<string, unknown>;
  inventoryItems: { sku: string; body: Record<string, unknown> }[];
  offers: Record<string, unknown>[];
};
export type VariationEbayDryRun = {
  ok: boolean; kind: "variation"; problems: EbayProblem[]; notes: string[]; gate?: VariationPreviewGate;
  rules: VariationEbayRules; show: Omit<EbayDryRun["show"], "quantity"> & { quantity: number; brand: string | null; options: VariationPreviewOption[]; variations: VariationPreviewOption[]; inactiveOptions: VariationPreviewOption[]; rules: VariationEbayRules };
  payload: VariationEbayPayload | null; send: VariationEbayPayload | null;
};

/** eBay limits group keys to 50 characters; this is stable across retries and tenant-scoped. */
export function variationGroupKey(tenantId: string, id: string): string {
  return `VG-${crypto.createHash("sha256").update(JSON.stringify([tenantId, id])).digest("hex").slice(0, 32)}`;
}

export function variationHash(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

const GROUP_PHOTOS_MAX = 12; // Inventory API imageUrls limit for group and each option
const photoUrls = (value: unknown): string[] => [...new Set((Array.isArray(value) ? value : []).map((u) => String(u || "").trim()).filter((u) => /^https:\/\/[^\s]+$/i.test(u)))].slice(0, GROUP_PHOTOS_MAX);
const amount = (value: unknown): string | null => {
  if (value == null || value === "" || !Number.isFinite(Number(value)) || !(Number(value) > 0)) return null;
  const rounded = money(value);
  return Number(rounded) > 0 ? rounded : null;
};
const quantityOf = (value: unknown): number | null => value == null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
const fieldOf = (value: any, field: string): string => {
  if (!value || typeof value !== "object") return "";
  const key = Object.keys(value).find((k) => same(k, field));
  return key ? clean(value[key]) : "";
};

function blockedVariation(input: VariationPreviewInput): boolean {
  if (input.group) {
    const g = input.group;
    if (findBlockedListing({ title: g.title, sku: g.id, description: g.description, metadata: { brand: g.brand, category: g.category, specifics: g.specifics } }) || checkBlockedItem({ title: g.title, sku: g.id, description: g.description, aspects: g.specifics }).blocked) return true;
    if (g.variations.some((v) => findBlockedListing({ title: v.name, sku: v.itemId, metadata: v.attributes }) || checkBlockedItem({ title: v.name, sku: v.itemId, aspects: v.attributes }).blocked)) return true;
    if ((input.items || []).some((item) => isBlocked(item, item.sku || item.id))) return true;
  }
  if (input.stock) {
    const p = input.stock.parent || {};
    if (findBlockedListing({ title: p.title, sku: p.sku, description: p.description, condition: p.condition, metadata: { brand: p.brand, category: p.category, specifics: p.specifics } }) || checkBlockedItem({ title: p.title, sku: p.sku, description: p.description, aspects: p.specifics }).blocked) return true;
    if ((input.stock.variations || []).some((v: any) => findBlockedListing({ title: v.name || v.variation_name, sku: v.sku, description: v.description, condition: v.condition, metadata: v.attributes }) || checkBlockedItem({ title: v.name || v.variation_name, sku: v.sku, description: v.description, aspects: v.attributes }).blocked)) return true;
  }
  return false;
}

/** A preview is only for an unpublished, approved, hand-grouped draft. No eBay calls happen for a gate failure. */
export function variationPreviewGate(input: VariationPreviewInput): VariationPreviewGate | null {
  if (blockedVariation(input)) return { status: 403, field: "blocked", error: "This item is on your never-list. It can't be posted." };
  if (input.group) {
    const g = input.group;
    if (g.ebayListing || (input.items || []).some((i) => i.ebayListing)) return { status: 409, field: "listed", error: "This variation draft is already listed on eBay. Nothing else was posted." };
    if (!isHandGrouped(g)) return { status: 409, field: "group", error: "Only items Joshua hand-groups can use this preview. Nothing is grouped automatically." };
    if (!["ready", "approved"].includes(g.status)) return { status: 409, field: "approval", error: "Approve this variation draft first." };
  } else if (input.stock) {
    const p = input.stock.parent || {};
    const rows = input.stock.variations || [];
    if (p.ebay_listing_id || p.ebayListing || p.listing_config?.ebayListing || p.listing_config?.published?.listingId || rows.some((v: any) => v.ebay_listing_id || v.ebayListing) || ["active", "listed", "published"].includes(input.stock.status)) return { status: 409, field: "listed", error: "This variation draft is already listed on eBay. Nothing else was posted." };
    if (!isHandGrouped({ ...p, handGrouped: p.handGrouped ?? input.stock.handGrouped, listing_config: p.listing_config || input.stock.listing_config })) return { status: 409, field: "group", error: "Only items Joshua hand-groups can use this preview. Nothing is grouped automatically." };
    if (!(p.approved_at || p.approved || p.listing_config?.approved || ["ready", "approved"].includes(input.stock.status) || ["ready", "approved"].includes(p.status))) return { status: 409, field: "approval", error: "Approve this variation draft first." };
  } else return { status: 404, field: "group", error: "No such variation draft." };
  return null;
}

export function variationOptions(input: VariationPreviewInput): { options: VariationPreviewOption[]; rows: any[]; products: any[]; missing: string[] } {
  const missing: string[] = [];
  if (input.group) {
    const byId = new Map((input.items || []).map((i) => [i.id, i]));
    const rows = input.group.variations || [];
    const products = rows.map((v) => byId.get(v.itemId) || { title: v.name, brand: input.group?.brand, attributes: v.attributes });
    const options = rows.map((v, index): VariationPreviewOption => {
      const item = byId.get(v.itemId);
      if (!item && !v.splitToSolo && input.items !== undefined) missing.push(`${v.name || `Option ${index + 1}`}: its original draft is missing. Add it back before posting.`);
      const photos = photoUrls([v.photoUrl, ...(v.photos || []), ...(item?.photos || [])]);
      const price = amount(v.priceSuggested);
      const source = v.priceSource || (item?.manualPrice != null ? "owner" : v.priceBasis === "real-data" ? "suggested" : price ? "owner" : "none");
      return { itemId: v.itemId, sku: v.sku || item?.sku || `IN-${v.itemId.slice(0, 8).toUpperCase()}`, name: clean(v.name), photoUrl: photos[0] || null, photos, price, priceSource: source, quantity: quantityOf(v.quantity !== undefined ? v.quantity : item?.quantity ?? item?.draft?.quantity ?? 1), active: !v.splitToSolo };
    });
    return { options, rows: rows.map((v, i) => ({ ...v, ...options[i], image_urls: options[i].photos, attributes: v.attributes, description: byId.get(v.itemId)?.draft?.description, condition: byId.get(v.itemId)?.draft?.condition, categoryId: byId.get(v.itemId)?.draft?.ebayCategoryId, category: byId.get(v.itemId)?.draft?.category, specifics: byId.get(v.itemId)?.draft?.specifics })), products, missing };
  }
  const rows = input.stock?.variations || [];
  const options = rows.map((v: any): VariationPreviewOption => {
    const photos = photoUrls([v.photoUrl, v.image_url, ...(v.image_urls || v.photos || [])]);
    const price = amount(v.price);
    return { itemId: v.itemId || null, sku: clean(v.sku) || null, name: clean(v.name || v.variation_name), photoUrl: photos[0] || null, photos, price, priceSource: price ? (v.priceSource || "owner") : "none", quantity: quantityOf(v.quantity), active: v.active !== false && !v.splitToSolo };
  });
  return { options, rows: rows.map((v: any, i: number) => ({ ...v, ...options[i], image_urls: options[i].photos, attributes: v.attributes || v.variation_attributes || {} })), products: rows, missing };
}

function distinct(values: unknown[]): string[] {
  return [...new Set(values.map(clean).filter(Boolean).map((v) => v.toLowerCase()))];
}

function sharedValue(rows: any[], key: string, explicit?: unknown): { value: string; conflict: boolean } {
  const values = rows.filter((v) => v.active !== false && !v.splitToSolo).map((v) => clean(v[key]));
  const unique = distinct(values);
  return { value: clean(explicit) || values.find(Boolean) || "", conflict: unique.length > 1 };
}

function commonSpecifics(rows: any[], brand: string): Record<string, string> {
  const active = rows.filter((v) => v.active !== false && !v.splitToSolo);
  const first = active.find((v) => v.specifics && Object.keys(v.specifics).length)?.specifics || {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(first)) {
    if (same(key, "Brand") || !clean(value)) continue;
    if (active.every((v) => !v.specifics || !Object.keys(v.specifics).length || same(fieldOf(v.specifics, key), value))) out[key] = clean(value);
  }
  if (brand) out.Brand = brand;
  return out;
}

function variationAspect(rules: EbayRules | null, explicit: unknown, rows: any[]): { name: string; problem?: EbayProblem } {
  const aspects = rules?.aspects || [];
  const explicitList = Array.isArray(explicit) ? explicit.map(clean).filter(Boolean) : clean(explicit) ? [clean(explicit)] : [];
  if (explicitList.length > 1) return { name: explicitList[0], problem: { field: "aspect", text: "eBay allows only one varying aspect. Pick one, such as Type or Style." } };
  const enabled = (a: any) => a.variation === true || a.variationEnabled === true;
  const disabled = (a: any) => a.variation === false || a.variationEnabled === false;
  const find = (name: string) => aspects.find((a) => same(a.name, name));
  const type = find("Type"); const style = find("Style");
  const axes = new Map<string, Set<string>>();
  for (const row of rows.filter((v) => v.active !== false && !v.splitToSolo)) {
    for (const [key, value] of Object.entries(row.attributes || {})) {
      if (same(key, "Brand") || !clean(key)) continue;
      if (!axes.has(clean(key))) axes.set(clean(key), new Set());
      axes.get(clean(key))!.add(clean(value).toLowerCase());
    }
  }
  for (const row of rows.filter((v) => v.active !== false && !v.splitToSolo)) for (const [key, values] of axes) if (!fieldOf(row.attributes, key)) values.add("");
  const varying = [...axes].filter(([, values]) => values.size > 1).map(([key]) => key);
  const optionAxis = varying.length === 1 ? find(varying[0]) : null;
  const chosen = explicitList[0] || (optionAxis && !disabled(optionAxis) ? optionAxis.name : type && enabled(type) ? type.name : style && enabled(style) ? style.name : aspects.find(enabled)?.name || (type && !disabled(type) ? type.name : style && !disabled(style) ? style.name : "Type"));
  const rule = find(chosen);
  if (rule && disabled(rule)) return { name: chosen, problem: { field: "aspect", text: `eBay does not let "${rule.name}" vary in this category. Pick one varying aspect eBay allows, such as Type or Style.` } };
  if (!explicitList.length && type && style && disabled(type) && disabled(style) && !aspects.some(enabled)) return { name: chosen, problem: { field: "aspect", text: "eBay did not allow Type or Style to vary in this category. Pick one varying aspect eBay allows." } };
  if (varying.length > 1) return { name: chosen, problem: { field: "aspect", text: `The options vary by ${varying.join(" and ")}. eBay allows only one varying aspect; use one, such as Type or Style.` } };
  if (explicitList.length && varying.length === 1 && !same(explicitList[0], varying[0])) return { name: chosen, problem: { field: "aspect", text: `The options vary by "${varying[0]}", but the draft says "${chosen}". eBay allows only one varying aspect; pick the same one for every option.` } };
  return { name: chosen };
}

function variationRules(aspect: string): VariationEbayRules {
  return { varyingAspect: aspect, varyingAspects: [aspect], minVariations: MIN_GROUP_ITEMS, maxVariations: MAX_VARIATIONS_PER_LISTING, photosPerOption: 1, optionNameMax: CHOICE_VALUE_MAX_CHARS, aspectRule: "Use one varying aspect, such as Type or Style.", countRule: `${MIN_GROUP_ITEMS} to ${MAX_VARIATIONS_PER_LISTING} options in one eBay listing.`, photoRule: "At least one photo for each option." };
}

function variationDescription(rows: any[], explicit?: unknown): string {
  if (clean(explicit)) return clean(explicit);
  const descriptions = rows.filter((v) => v.active !== false && !v.splitToSolo).map((v) => clean(v.description));
  const known = [...new Set(descriptions.filter(Boolean))];
  if (known.length === 1) return known[0];
  if (!known.length) return "";
  return `Choose one option below. ${rows.filter((v) => v.active !== false && !v.splitToSolo && clean(v.description)).map((v) => `${clean(v.name) || "Option"}: ${clean(v.description)}`).join("\n")}`;
}

/** The exact Inventory API bodies, built locally only after every preview problem is fixed. */
function variationPayload(input: VariationPreviewInput, active: VariationPreviewOption[], aspect: string, inspected: EbayDryRun, policies: EbayPolicies, condition: ReturnType<typeof pickCondition>, details: Record<string, string[]>): VariationEbayPayload {
  const parent = input.group || input.stock?.parent || {};
  const groupKey = variationGroupKey(input.tenantId || parent.tenantId || "", input.group ? `group:${input.group.id}` : `stock:${parent.sku}`);
  const marketplaceId = "EBAY_US" as const;
  const categoryId = inspected.show.categoryId!;
  const common = Object.fromEntries(Object.entries(details).filter(([name]) => !same(name, aspect)));
  const group = {
    inventoryItemGroupKey: groupKey,
    title: inspected.show.title, description: inspected.show.description, imageUrls: [...new Set([...active.map((o) => o.photoUrl), ...active.flatMap((o) => o.photos)])].filter(Boolean).slice(0, GROUP_PHOTOS_MAX),
    ...(Object.keys(common).length ? { aspects: common } : {}),
    variantSKUs: active.map((o) => o.sku),
    variesBy: { specifications: [{ name: aspect, values: active.map((o) => o.name) }], aspectsImageVariesBy: [aspect] },
  };
  const inventoryItems = active.map((o) => ({ sku: o.sku!, body: {
    condition: CONDITION_ENUM[condition.id as string],
    ...(condition.descriptors.length ? { conditionDescriptors: condition.descriptors } : {}),
    product: { title: o.name, description: inspected.show.description, imageUrls: o.photos, aspects: { ...common, [aspect]: [o.name] } },
    availability: { shipToLocationAvailability: { quantity: o.quantity } },
  } }));
  const offers = active.map((o) => ({
    sku: o.sku, marketplaceId, format: "FIXED_PRICE", listingDuration: "GTC", availableQuantity: o.quantity,
    categoryId, listingDescription: inspected.show.description,
    listingPolicies: { fulfillmentPolicyId: policies.fulfillment_policy_id, paymentPolicyId: policies.payment_policy_id, returnPolicyId: policies.return_policy_id },
    pricingSummary: { price: { value: o.price, currency: "USD" } }, merchantLocationKey: policies.merchant_location_key,
  }));
  return { groupKey, marketplaceId, group, inventoryItems, offers };
}

/** Read-only preview of a hand-grouped variation draft. It never calls a posting connector. */
export async function dryRunEbayVariationDraft(input: VariationPreviewInput, reads: EbayReads = {}): Promise<VariationEbayDryRun> {
  const group = input.group || null;
  const stock = input.stock || null;
  const parent = group || stock?.parent || {};
  const { options, rows, products, missing } = variationOptions(input);
  const active = options.filter((o) => o.active);
  const brand = variationBrand(products.filter((_, i) => rows[i]?.active !== false && !rows[i]?.splitToSolo), parent);
  const category = sharedValue(rows, "categoryId", group?.categoryId || (group as any)?.ebayCategoryId || parent.category_id);
  const categoryName = sharedValue(rows, "category", parent.category);
  const condition = sharedValue(rows, "condition", parent.condition);
  const description = variationDescription(rows, parent.description);
  const gallery = [...new Set([...active.map((o) => o.photoUrl), ...active.flatMap((o) => o.photos)])].filter(Boolean).slice(0, GROUP_PHOTOS_MAX) as string[];
  const minPrice = active.map((o) => o.price).filter(Boolean).map(Number).sort((a, b) => a - b)[0];
  const title = clean(parent.title);
  const rules = variationRules(variationAspect(null, parent.variationAspect || (parent as any).variationAspects, rows).name);
  const baseShow: VariationEbayDryRun["show"] = { title, description, price: minPrice != null ? minPrice.toFixed(2) : null, quantity: active.reduce((n, o) => n + (Number.isInteger(o.quantity) ? Number(o.quantity) : 0), 0), photos: gallery, categoryId: category.value || null, categoryName: categoryName.value || null, condition: condition.value || null, details: brand.brand ? [{ name: "Brand", value: brand.brand }] : [], policies: null, shippingNotes: [], shipping: { options: [], id: null, saved: false }, brand: brand.brand || null, options: active, variations: options, inactiveOptions: options.filter((o) => !o.active), rules };
  const gate = variationPreviewGate(input);
  if (gate) return { ok: false, kind: "variation", problems: [{ field: gate.field, text: gate.error }], notes: [], gate, rules, show: baseShow, payload: null, send: null };

  const [categoryRead, policiesRead] = await Promise.allSettled([
    category.value ? (reads.rules || categoryRules)(category.value) : Promise.resolve(null),
    (reads.policies || readEbayPolicies)(input.tenantId || group?.tenantId || ""),
  ]);
  const facts = { rules: categoryRead.status === "fulfilled" ? categoryRead.value : null, rulesError: categoryRead.status === "rejected" ? categoryRead.reason : null, policies: policiesRead.status === "fulfilled" ? policiesRead.value : null, policiesError: policiesRead.status === "rejected" ? policiesRead.reason : null };
  const aspect = variationAspect(facts.rules, parent.variationAspect || (parent as any).variationAspects, rows);
  const ebayRules = variationRules(aspect.name);
  const specifics = { ...commonSpecifics(rows, brand.brand), ...(parent.specifics || {}), ...(brand.brand ? { Brand: brand.brand } : {}) };
  const synthetic: IntakeItem = { id: group?.id || parent.sku || "variation", tenantId: input.tenantId || group?.tenantId || "", photos: gallery, stage: "review", status: "approved", draft: { title, description, condition: condition.value, brand: brand.brand, category: categoryName.value, ebayCategoryId: category.value, specifics }, price: minPrice != null ? { suggested: minPrice, basis: "none", note: "Lowest option price; each option has its own price." } : null, sku: parent.sku || group?.id || null, log: [], error: null, createdAt: "", updatedAt: "" };
  const inspected = await buildEbayDryRun(synthetic, facts, false);
  const conditionResult = pickCondition(synthetic.draft, facts.rules, [], []);
  const details = pickDetails(synthetic.draft, facts.rules, conditionResult.used, [], []);
  const problems: EbayProblem[] = [];
  for (const text of missing) problems.push({ field: "options", text });
  for (const option of active) if (!option.sku || !/^[A-Za-z0-9._-]{1,50}$/.test(option.sku)) problems.push({ field: "options", option: option.name, text: `${option.name || "Option"}: eBay needs a SKU of 1 to 50 letters, numbers, dots, dashes or underscores.` });
  if (facts.policies) {
    const absent = POLICY_KEYS.filter((k) => !facts.policies?.[k]);
    if (absent.length) problems.push({ field: "shipping", text: `Your eBay account still needs ${absent.map((k) => POLICY_WORDS[k]).join(" and ")}.` });
  }
  if (!brand.ok) problems.push({ field: "brand", text: brand.reason === "different" ? "A variation listing can only contain products of the same brand. Pick items from one brand." : "Add the brand to these items. A variation listing can only contain products of the same brand." });
  if (category.conflict) problems.push({ field: "category", text: "The options have different eBay categories. Pick items that belong in one category." });
  if (condition.conflict) problems.push({ field: "condition", text: "The options have different conditions. eBay needs one condition for the whole variation listing." });
  if (aspect.problem) problems.push(aspect.problem);
  problems.push(...variationOptionProblems(rows));
  problems.push(...inspected.problems.filter((p) => !["photos", "price", "approval"].includes(p.field) && !(p.field === "details" && same(p.detail, aspect.name) && active.length && active.every((o) => o.name))).map((p) => p.field === "category" && !category.value ? { ...p, text: "No eBay category yet. Pick one eBay category for the whole variation listing." } : p));
  const unique = [...new Map(problems.map((p) => [`${p.field}:${p.option || ""}:${p.text}`, p])).values()];
  const notes = [...inspected.notes];
  if (options.some((o) => !o.active)) notes.push(`${options.length - active.length} option${options.length - active.length === 1 ? " is" : "s are"} switched off or split to solo and will not be shown to buyers.`);
  if (active.some((o) => o.priceSource === "suggested")) notes.push("Prices marked suggested are asking-price suggestions, not prices set by Buddy.");
  const payload = unique.length ? null : variationPayload(input, active, aspect.name, inspected, facts.policies!, conditionResult, details);
  return { ok: !unique.length, kind: "variation", problems: unique, notes, rules: ebayRules, show: { ...inspected.show, details: inspected.show.details.filter((d) => !same(d.name, aspect.name)), price: baseShow.price, quantity: baseShow.quantity, photos: gallery, brand: brand.brand || null, options: active, variations: options, inactiveOptions: baseShow.inactiveOptions, rules: ebayRules }, payload, send: payload };
}

/** The read-only screen gets a fingerprint, never the raw eBay payload. */
export function variationPreviewOf({ ok, kind, problems, notes, rules, show, payload }: VariationEbayDryRun) {
  return { kind, ready: ok, problems, notes, rules, options: show.options, show, check: payload ? variationHash(payload) : null };
}
