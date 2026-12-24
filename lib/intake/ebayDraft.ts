// lib/intake/ebayDraft.ts
// DRY RUN: turns one approved Lounge draft into the exact inventory item + offer eBay would
// receive, plus everything standing in the way, in plain words. Sends nothing to eBay.
//
// The payload itself is built by EbayConnector.createListing({ dryRun: true }), the same code
// that posts from stock, so what is shown here is what would be sent. The payload is only
// returned when there are no problems, so a half-finished listing can never be posted from it.

import crypto from "node:crypto";
import type { IntakeDraft, IntakeItem } from "./store";

const { EbayConnector } = require("../channels/apiConnectors");
const { tradingConditionId } = require("../channels/ebayGroupListing");
const { conditionFromId } = require("../ebayCondition");
const { findBlockedListing } = require("../listingGuards");
const { checkBlockedItem } = require("../blockedItems");
const { bannedWords } = require("../listofa/vero");
const { savedShippingPolicyId } = require("../ebaySettings");
const { categoryRules, resolvePolicies } = require("../ebayPublishInputs");
const { TITLE_MAX_CHARS, MAX_PICTURES_PER_LISTING } = require("./ebayLimits");

export type EbayProblem = {
  /** Which part of the draft to fix. */
  field: "approval" | "blocked" | "words" | "photos" | "title" | "description" | "price" | "category" | "condition" | "details" | "shipping" | "ebay";
  /** The one item detail this is about, e.g. "Brand". */
  detail?: string;
  text: string;
};

type Option = { id: string; name: string };
export type EbayRules = {
  aspects: { name: string; required: boolean; multi: boolean; listOnly: boolean; values: string[] }[];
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
