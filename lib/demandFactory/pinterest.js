"use strict";
// lib/demandFactory/pinterest.js
// For each approved product: 3 to 5 vertical pins (generic mockup images,
// keyword-rich title and description, board suggestion, tracked UTM link)
// as DRAFTS in the existing Pinterest poster flow. Pins are evergreen, so
// they are scheduled a few per product over weeks, never all at once.
// Nothing posts without Approve. Shows "not connected" with a link to the
// sign-in hub when Pinterest is not signed in.

const { createPinterestImagePinPayload } = require("../socialMediaPosters");
const { fallbackPinCopy, renderPinSvg } = require("../listofa/pinGraphic");
const { STORE_URL } = require("../myStore");
const { isBlocked } = require("./niches");

const clip = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);

function pinterestStatus(env = process.env) {
  const hasToken = Boolean(String(env.PINTEREST_ACCESS_TOKEN || env.PINTEREST_TOKEN || "").trim());
  const hasBoard = Boolean(String(env.PINTEREST_BOARD_ID || "").trim());
  const connected = hasToken && hasBoard;
  return {
    channel: "pinterest",
    connected,
    status: connected ? "configured" : "not_connected",
    detail: connected
      ? "A Pinterest token (PINTEREST_ACCESS_TOKEN or PINTEREST_TOKEN) and PINTEREST_BOARD_ID are set."
      : "Not connected. Sign in to Pinterest once in the sign-in hub (or add PINTEREST_ACCESS_TOKEN / PINTEREST_TOKEN and PINTEREST_BOARD_ID).",
    signinHubUrl: "/signin",
  };
}

function trackedLink({ slug, source = "pinterest", campaign = "demand-factory" } = {}) {
  const root = STORE_URL.replace(/\/+$/, "");
  const link = slug ? `${root}/product/${encodeURIComponent(slug)}` : root;
  const u = new URL(link);
  u.searchParams.set("utm_source", String(source).slice(0, 40));
  u.searchParams.set("utm_medium", "social");
  u.searchParams.set("utm_campaign", String(campaign).slice(0, 60));
  return u.toString();
}

const BOARD_SUGGESTIONS = {
  "card-collector": "Collector Organizers",
  "die-cast-garage": "Die-Cast Garage Ideas",
  "hobbies": "Hobby Organizers",
  "pets": "Pet Care Printables",
  "trades": "Trade Job Trackers",
  "fitness": "Fitness Planners",
  "home": "Home Organizers",
  "holidays": "Holiday Planners",
  "parenting": "Parenting Printables",
  "teachers": "Teacher Planners",
  "gaming-accessories": "Gaming Setup Ideas",
};

function boardFor(product) {
  return BOARD_SUGGESTIONS[product && product.nicheId] || "Printable Planners";
}

// Build 3-5 pin drafts for one approved product, spread over weeks.
function buildPinDrafts({ product, count = 4, env = process.env } = {}) {
  const n = Math.max(3, Math.min(5, count));
  const title = clip(product && product.title, 100);
  if (!title) throw new Error("Product needs a title");
  if (isBlocked(title)) throw new Error("Blocked term in pin title");
  const price = Number(product && product.price) || 0;
  const copy = fallbackPinCopy({
    productTitle: title,
    brand: "",
    price,
    comparePrice: 0,
    condition: "Digital",
    category: product && product.nicheLabel ? product.nicheLabel : "Printable",
    keyFeatures: ["Instant download", "Print at home", "Generic utility"],
  });
  const link = trackedLink({ slug: product && (product.slug || product.id), campaign: `demand-factory-${product && product.id ? String(product.id).slice(0, 20) : "product"}` });
  const board = boardFor(product);
  const status = pinterestStatus(env);
  const pins = [];
  for (let i = 0; i < n; i++) {
    const hook = copy.headlineHooks[i % copy.headlineHooks.length] || copy.pinTitle;
    const pinTitle = clip(i === 0 ? copy.pinTitle : `${hook} — ${title}`, 100);
    const pinDescription = clip(`${copy.pinDescription} ${copy.hashtags.map((h) => `#${h}`).join(" ")}`, 800);
    const svg = renderPinSvg({ ...copy, headlineHooks: [hook, ...copy.headlineHooks.slice(1)], pinTitle }, { price, theme: "dark" });
    // Validate against the existing poster flow (needs a public HTTPS image + numeric board).
    // Drafts use a placeholder https image URL for validation only; the real pin needs a public photo.
    let payloadOk = false, payloadError = null;
    try {
      createPinterestImagePinPayload({
        product: { title, price, image_url: "https://jardinsoutpost.pages.dev/mockup.png", slug: product && (product.slug || product.id) },
        imageUrl: "https://jardinsoutpost.pages.dev/mockup.png",
        boardId: String(env.PINTEREST_BOARD_ID || "1234567890"),
        title: pinTitle,
        description: pinDescription,
        link,
      });
      payloadOk = true;
    } catch (err) { payloadError = err.message; }
    pins.push({
      title: pinTitle,
      description: pinDescription,
      boardSuggestion: board,
      link,
      mockupSvg: svg,
      altText: `Printable mockup: ${title}`,
      scheduledWeek: i + 1, // spread over weeks, never all at once
      status: "draft",
      posts: false,
      payloadOk,
      payloadError,
      channelStatus: status,
    });
  }
  return pins;
}

module.exports = { pinterestStatus, trackedLink, boardFor, buildPinDrafts, BOARD_SUGGESTIONS };
