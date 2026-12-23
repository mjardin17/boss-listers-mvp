// lib/whereToPost/recommender.js
// Per-product "where to post" recommender. Rules first: a destination whose
// rules forbid the post type is never a target. New users (Joshua has joined
// nothing) get "start here: join these 3" as the first screen, not a list of
// post targets. Cadence limits are respected with real dates, posts are
// staggered (never the same ad in many groups on one day), captions rotate
// through the existing caption builder, and badges come only from recorded
// results. Nothing posts by itself — every entry carries a Post-here
// checklist for Joshua to run by hand.

const { buildCaption } = require("../channels/socialMediaConnector");
const { DEFAULT_CATEGORY_MAPPING } = require("../channelVideos");
const { classifyDestination, filterForPosting, TARGET_LABEL } = require("./rules");
const { needsMembership, warmupSteps, joinFirstPlan, isJoinFirstUser } = require("./warmup");
const { rankByResults } = require("./results");
const { PRODUCT_TYPES, tiktokHashtags, postingWindows, safeWeeklyPlan } = require("./seed");

const PLATFORM_LABEL = {
  facebook: "Facebook groups",
  reddit: "Reddit",
  tiktok: "TikTok",
  instagram: "Instagram",
  youtube: "YouTube",
  pinterest: "Pinterest",
  discord: "Discord",
  whatnot: "Whatnot",
  other: "Other",
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const productLabel = (type) =>
  (PRODUCT_TYPES.find((p) => p.id === type) || { label: type }).label;

/** Matches the product type (empty product_types = fits every type). */
function matchesType(dest, productType) {
  const types = Array.isArray(dest.product_types) ? dest.product_types : [];
  return types.length === 0 || types.includes(productType);
}

/** Why this destination fits the item — audience note plus type match. */
function whyLine(dest, item) {
  const bits = [];
  if (dest.audience_note) bits.push(dest.audience_note);
  const types = Array.isArray(dest.product_types) ? dest.product_types : [];
  if (types.includes(item?.type)) bits.push(`Lists ${productLabel(item.type)} as a fit.`);
  if (item?.title && dest.name && dest.name.toLowerCase().includes(String(item.title).toLowerCase().slice(0, 12))) {
    bits.push("Name matches your item.");
  }
  return bits.join(" ") || "Matches this product type.";
}

/**
 * Cadence check: last post + cadence_days. Returns blocked/wait info with a
 * real date — e.g. "posted 3 days ago, wait until 2026-12-25".
 */
function cadenceCheck(dest, now) {
  const days = dest.cadence_days;
  const last = dest.last_posted_at ? new Date(dest.last_posted_at) : null;
  if (!days || !last || Number.isNaN(last.getTime())) {
    return { blocked: false, waitUntil: null, message: dest.cadence_limit && dest.cadence_limit !== "unknown" ? `Limit: ${dest.cadence_limit}` : "No recorded cadence limit." };
  }
  const waitUntil = new Date(last.getTime() + days * DAY_MS);
  if (now < waitUntil) {
    const postedDays = Math.max(0, Math.floor((now - last) / DAY_MS));
    const fmt = waitUntil.toISOString().slice(0, 10);
    return {
      blocked: true,
      waitUntil: waitUntil.toISOString(),
      message: `posted ${postedDays} day${postedDays === 1 ? "" : "s"} ago, wait until ${fmt} (${dest.cadence_limit})`,
    };
  }
  return { blocked: false, waitUntil: null, message: `Cadence ok — limit: ${dest.cadence_limit}` };
}

/**
 * Stagger plan: never the same ad to many groups on the same day. One
 * community post per day at the platform's suggested window, staggered by
 * `staggerHours` between different-platform posts on a shared day is NOT
 * used — days are spaced instead, each slot at/after the cadence wait date.
 * Caption variant index rotates so no two groups get identical text.
 */
function staggerPlan(entries, { now, plan = safeWeeklyPlan() } = {}) {
  const staggerDays = plan && plan.staggerHours ? Math.max(1, Math.round(Number(plan.staggerHours) / 24) || 1) : 1;
  const used = new Map(); // destination id -> slot
  let dayOffset = 0;
  return entries.map((e, i) => {
    const base = new Date(now.getTime() + dayOffset * DAY_MS);
    const earliest = e.cadence && e.cadence.waitUntil ? new Date(e.cadence.waitUntil) : null;
    let slot = base;
    if (earliest && slot < earliest) {
      slot = new Date(earliest.getTime());
      slot.setHours(slot.getHours() + 1); // after the wait, not on its minute
    }
    // Never two community posts on one calendar day.
    const dayKey = slot.toISOString().slice(0, 10);
    if ([...used.values()].some((d) => d.toISOString().slice(0, 10) === dayKey)) {
      dayOffset += staggerDays || 1;
      slot = new Date(now.getTime() + dayOffset * DAY_MS);
      if (earliest && slot < earliest) slot = new Date(earliest.getTime() + HOUR_MS);
    }
    used.set(e.id, slot);
    dayOffset += staggerDays || 1;
    return {
      ...e,
      suggestedAt: slot.toISOString(),
      captionVariant: i % 3, // rotate through caption builder variants
    };
  });
}

/**
 * Three rotating captions built with the existing caption builder so no two
 * destinations on different days get the identical text.
 */
function captionVariants(item, platform) {
  const product = {
    title: item?.title || productLabel(item?.type) + " — see photos",
    description: item?.description || "",
    price: item?.price != null ? item.price : "",
    keyFeatures: (item?.keywords || []).length ? item.keywords : [productLabel(item?.type)],
  };
  const variants = [];
  for (let i = 0; i < 3; i++) {
    const rotated = { ...product, keyFeatures: rotate(product.keyFeatures, i) };
    variants.push(buildCaption(rotated, platform));
  }
  return variants;
}
function rotate(arr, n) {
  const a = Array.isArray(arr) ? arr.slice() : [];
  if (a.length <= 1) return a;
  const k = n % a.length;
  return [...a.slice(k), ...a.slice(0, k)];
}

/** YouTube channel group from JOB-CHANNEL-VIDEOS mapping (Cards, Diecast, Main). */
function youtubeChannelGroup(productType) {
  const catKey = { pokemon_card: "pokemon", sports_card: "sports_cards", hot_wheels: "hot_wheels" }[productType] || productType;
  return DEFAULT_CATEGORY_MAPPING[catKey] || "Main";
}

/** Pinterest board ideas are Joshua's own boards — no external claims. */
function pinterestBoardIdea(productType) {
  const label = productLabel(productType);
  return [`My ${label} collection`, `${label} finds`, `${label} grails`];
}

/** Instagram: verified research says no hashtag/account data — say so. */
function instagramIdeas() {
  return {
    hashtags: "No verified Instagram hashtag data yet — record what works in results and this fills in.",
    collabs: "No verified collab accounts yet — none will be suggested until real data exists.",
    windows: postingWindows("instagram"),
  };
}

/** TikTok: verified policy + Joshua's tags (labeled unverified) + windows. */
function tiktokIdeas(productType) {
  return {
    hashtags: tiktokHashtags(productType).map((t) => `#${t}`),
    hashtagsLabel: "Named by Joshua — size-unverified",
    windows: postingWindows("tiktok"),
    disclosure: "Turn on commercial content disclosure and label the video 'Promotional content'. For TikTok Shop: never write 'link in bio to buy'.",
  };
}

/**
 * Main entry. Pure: same inputs → same output (all IO happens outside).
 *
 * @param {object} args
 * @param {{type:string,title?:string,keywords?:string[],description?:string,price?:number}} args.item
 * @param {Array} args.destinations  registry destinations (merged seed)
 * @param {Array} [args.finderCandidates] saved finder results for this type
 * @param {Date} [args.now]
 * @returns {object} recommendations
 */
function recommend({ item = {}, destinations = [], finderCandidates = [], now = new Date() } = {}) {
  const productType = item.type || "other";
  const relevant = destinations.filter((d) => matchesType(d, productType));
  const joinFirst = isJoinFirstUser(destinations);

  const startHere = joinFirstPlan({
    productType,
    destinations,
    finderCandidates,
    limit: 3,
  });

  // Rules first: split targets from forbidden.
  const { targets: allowed, blocked } = filterForPosting(relevant, { forSale: true });

  // Only destinations he has joined (or that need no membership) are post
  // targets. Not-yet-joined communities stay in the join-first list only.
  const postTargets = allowed.filter((d) => !needsMembership(d) || d.joined === true);
  const notJoined = allowed.filter((d) => needsMembership(d) && d.joined !== true);

  const ranked = rankByResults(postTargets, { productType });

  const byPlatform = new Map();
  for (const { destination: dest, badge } of ranked) {
    const cls = classifyDestination(dest);
    const cadence = cadenceCheck(dest, now);
    const entry = {
      id: dest.id,
      name: dest.name,
      url: dest.url,
      platform: dest.platform,
      why: whyLine(dest, item),
      rulesSentence: cls.sentence,
      label: TARGET_LABEL[cls.postTarget],
      checkRulesFirst: cls.postTarget === "unknown",
      threadOnly: cls.postTarget === "thread_only",
      joined: dest.joined === true,
      needsMembership: needsMembership(dest),
      warmup: needsMembership(dest) && dest.joined !== true ? warmupSteps(dest, { now }) : [],
      cadence,
      badge: badge.badge,
      badgeEvidence: badge.evidence,
      lastPostedAt: dest.last_posted_at || null,
      bestPostType: dest.best_post_type,
      source: dest.source,
    };
    if (!byPlatform.has(dest.platform)) byPlatform.set(dest.platform, []);
    byPlatform.get(dest.platform).push(entry);
  }

  // Stagger + rotating captions per platform bucket (global day spacing).
  const flat = [];
  for (const rows of byPlatform.values()) flat.push(...rows);
  const staggered = staggerPlan(flat, { now });
  const staggeredById = new Map(staggered.map((s) => [s.id, s]));
  const platforms = [];
  for (const [platform, rows] of byPlatform.entries()) {
    const entries = rows
      .map((r) => {
        const s = staggeredById.get(r.id) || r;
        const captions = captionVariants(item, platform === "facebook" ? "facebook" : platform);
        const caption = captions[s.captionVariant % captions.length];
        return {
          ...r,
          suggestedAt: s.suggestedAt,
          captionVariant: s.captionVariant,
          checklist: {
            caption,
            allCaptionVariants: captions,
            hashtags: platform === "tiktok" ? tiktokIdeas(productType).hashtags : [],
            videoNote: "Attach your commercial video file or its public link — BossListers never uploads for you here.",
            openUrl: r.url,
            openLabel: `Open ${r.name}`,
            confirm: "Post it yourself, then tap “I posted it”.",
          },
        };
      })
      .sort((a, b) => (a.suggestedAt || "").localeCompare(b.suggestedAt || ""));
    platforms.push({
      platform,
      label: PLATFORM_LABEL[platform] || platform,
      entries,
      blockedHere: blocked.filter((b) => b.platform === platform).map((b) => ({
        id: b.id,
        name: b.name,
        url: b.url,
        reason: b.blockedReason,
        rulesSentence: b.classification.sentence,
      })),
    });
  }
  platforms.sort((a, b) => b.entries.length - a.entries.length);

  const notJoinedList = notJoined.map((d) => {
    const cls = classifyDestination(d);
    return {
      id: d.id,
      name: d.name,
      url: d.url,
      platform: d.platform,
      why: whyLine(d, item),
      rulesSentence: cls.sentence,
      label: TARGET_LABEL[cls.postTarget],
      warmup: warmupSteps(d, { now }),
    };
  });

  return {
    productType,
    productLabel: productLabel(productType),
    mode: joinFirst ? "join_first" : "ready",
    startHereNote: joinFirst
      ? "New here: you haven't joined any community yet. Start with these 3 — join yourself, warm up, then post."
      : "",
    startHere,
    platforms,
    notJoined: notJoinedList,
    blockedTargets: blocked.map((b) => ({
      id: b.id,
      name: b.name,
      url: b.url,
      reason: b.blockedReason,
      rulesSentence: b.classification.sentence,
    })),
    ideas: {
      tiktok: tiktokIdeas(productType),
      instagram: instagramIdeas(),
      youtube: { channelGroup: youtubeChannelGroup(productType), note: "Post your Short to this channel group from JOB-CHANNEL-VIDEOS settings." },
      pinterest: { boards: pinterestBoardIdea(productType), note: "Your own boards — create and name them yourself." },
    },
    plan: {
      safeWeeklyPlan: safeWeeklyPlan(),
      rule: "Never the same ad to many groups on one day; captions rotate; no automation.",
    },
    nothingAutoPosts: true,
  };
}

module.exports = {
  recommend,
  cadenceCheck,
  staggerPlan,
  captionVariants,
  youtubeChannelGroup,
  pinterestBoardIdea,
  matchesType,
  whyLine,
  PLATFORM_LABEL,
};
