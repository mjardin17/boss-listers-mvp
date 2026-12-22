// Listing drafts for a card the owner marked for sale. Built only from confirmed card facts, with no
// AI writing, so a draft cannot claim anything that was not checked. A draft is text waiting for
// approval: nothing in this file, or in anything that calls it, can post.

const SITES = {
  ebay: { label: "eBay", titleMax: 80 },
  facebook: { label: "Facebook Marketplace", titleMax: 100 },
  tiktok: { label: "TikTok Shop", titleMax: 255 },
  store: { label: "My store", titleMax: 120 },
};
const MAX_DESCRIPTION = 4000;

/** Keep whole words, dropping the least important part first. */
function fitTitle(parts, max) {
  const kept = parts.filter(Boolean);
  while (kept.length > 1 && kept.join(" ").length > max) kept.pop();
  return kept.join(" ").slice(0, max).trim();
}

function missingFor(card) {
  const { fields = {} } = card;
  return [
    fields.conditionNotes ? null : "condition",
    card.price > 0 ? null : "price",
    card.frontImage ? null : "photo",
  ].filter(Boolean);
}

function factLines(fields) {
  return [
    ["Card", fields.player], ["Set", fields.set], ["Card number", fields.cardNumber], ["Rarity", fields.rarity],
    ["Version", fields.variant], ["Condition", fields.conditionNotes],
  ].filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`);
}

function descriptionFor(site, fields, quantity) {
  const facts = factLines(fields);
  const count = quantity > 1 ? `You get 1 card. ${quantity} available.` : "You get the exact card in the photos.";
  if (site === "facebook") return [`${fields.player} Pokémon card from ${fields.set}.`, ...facts.slice(2), count].join("\n");
  if (site === "tiktok") return [`${fields.player}, ${fields.set}, ${fields.cardNumber}`, "", ...facts, "", count].join("\n");
  return [`Pokémon trading card: ${fields.player}, ${fields.set}, number ${fields.cardNumber}.`, "", ...facts, "", count,
    "Please look at the photos closely before buying. They are part of the description."].join("\n");
}

function titleFor(site, fields) {
  const { titleMax } = SITES[site];
  const name = fields.player;
  // A plain "Normal" finish is not a selling point and buyers do not search for it.
  const version = fields.variant && fields.variant !== "Normal" ? fields.variant.replace(/,/g, "") : null;
  if (site === "facebook") return fitTitle([name, fields.cardNumber, "Pokémon Card", fields.set, version], titleMax);
  if (site === "store") return fitTitle([name, fields.cardNumber, fields.set, version], titleMax);
  return fitTitle([name, fields.cardNumber, "Pokémon", fields.set, version, "TCG Card"], titleMax);
}

/** @returns {Record<string, object>} one waiting draft per site */
function buildDrafts(card) {
  const { fields = {} } = card;
  if (!fields.player || !fields.set || !fields.cardNumber) throw Object.assign(new Error("Confirm the card before drafting a listing."), { status: 400 });
  const quantity = Math.max(1, Number(card.onHand) || 1);
  return Object.fromEntries(Object.keys(SITES).map((site) => [site, {
    site, label: SITES[site].label, title: titleFor(site, fields), description: descriptionFor(site, fields, quantity),
    price: card.price > 0 ? card.price : null, quantity, missing: missingFor(card), status: "waiting", approvedAt: null, edited: false,
  }]));
}

/** Facts changed: rewrite what the owner did not edit, and ask for approval again. */
function refreshDrafts(card, drafts, before) {
  const fresh = buildDrafts(card);
  return Object.fromEntries(Object.entries(fresh).map(([site, draft]) => {
    const old = drafts?.[site];
    return [site, old?.edited ? { ...draft, title: old.title, description: old.description, edited: true, outdated: old.outdated || fresh[site].description !== buildDrafts(before)[site].description } : draft];
  }));
}

function draftFor(drafts, site) {
  if (!drafts || !Object.hasOwn(SITES, site) || !Object.hasOwn(drafts, site)) throw Object.assign(new Error("There is no draft for that site."), { status: 404 });
  return drafts[site];
}

function editDraft(drafts, { site, title, description }) {
  const draft = draftFor(drafts, site);
  const nextTitle = typeof title === "string" ? title.trim() : draft.title;
  const nextDescription = typeof description === "string" ? description.trim() : draft.description;
  if (!nextTitle || nextTitle.length > SITES[site].titleMax) throw Object.assign(new Error(`${SITES[site].label} titles need 1 to ${SITES[site].titleMax} letters.`), { status: 400 });
  if (!nextDescription || nextDescription.length > MAX_DESCRIPTION) throw Object.assign(new Error("The description is empty or too long."), { status: 400 });
  return { ...drafts, [site]: { ...draft, title: nextTitle, description: nextDescription, edited: true, outdated: false, status: "waiting", approvedAt: null } };
}

function approveDraft(drafts, site, now = new Date()) {
  const draft = draftFor(drafts, site);
  if (draft.missing.length) throw Object.assign(new Error(`Add the ${draft.missing.join(" and ")} first.`), { status: 400 });
  return { ...drafts, [site]: { ...draft, status: "approved", approvedAt: now.toISOString() } };
}

module.exports = { SITES, buildDrafts, refreshDrafts, editDraft, approveDraft };
