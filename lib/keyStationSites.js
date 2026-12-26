"use strict";
// lib/keyStationSites.js
// Client-safe (no server imports) catalog for the Key Station screen:
// which sites the password/key assistant can open in Buddy's browser, how
// each connect finishes, and the plain words for sites that use a different
// door (pasted keys on Connections, or marked Not used). Imported by
// pages/key-station.js, lib/keyStation.js (the server conductor), the Buddy
// key_station tool and the one-tap Reconnect alert links, so the words stay
// identical everywhere. No secret VALUE belongs in this file — URLs only.

// kind:
//   ebay-oauth    — Buddy browser opens the proven eBay authorize flow
//                   (lib/buddy/browser.js start/reconnect-ebay), Josh signs
//                   in + approves himself, callback finishes the connect.
//   social-oauth  — Buddy browser opens the same social OAuth authorize
//                   URL the Connections Reconnect button uses
//                   (/api/oauth/authorize?platform=…); after Josh signs in
//                   and consents himself, the station finishes exactly like
//                   pages/api/oauth/[platform]/callback.js does and stores
//                   the tokens in the vault.
//   guided        — no OAuth finish exists to reuse (plain web sign-in):
//                   the station opens the login/sign-up page, helps with
//                   non-secret fields, and after Josh is signed in it says
//                   plainly which Connections button finishes the link.
//   paste-key     — Whatnot / Bonanza / Facebook Marketplace take a pasted
//                   key or token on Connections (existing flow); the Station
//                   never asks for those in the browser.
//   not-used      — shown as "Not used" (standing rule), never broken.
const KEY_STATION_SITES = [
  {
    id: "ebay",
    label: "eBay",
    kind: "ebay-oauth",
    loginUrl: "https://signin.ebay.com/",
    signupUrl: "https://www.ebay.com/",
    note: "Opens eBay's secure connect page in Buddy's browser. You sign in and tap Approve yourself — Buddy never clicks approval.",
  },
  {
    id: "shopify",
    label: "Shopify",
    kind: "guided",
    loginUrl: "https://accounts.shopify.com/store-login",
    signupUrl: "https://www.shopify.com/signup",
    note: "Opens Shopify's sign-in in Buddy's browser. After you are signed in, tap Reconnect on Connections and enter your store address to finish.",
  },
  {
    id: "pinterest",
    label: "Pinterest",
    kind: "guided",
    loginUrl: "https://www.pinterest.com/login/",
    signupUrl: "https://www.pinterest.com/join/",
    note: "Opens Pinterest's sign-in in Buddy's browser. After you are signed in, tap Reconnect on Connections to finish and pick your board.",
  },
  {
    id: "social-youtube",
    label: "YouTube",
    kind: "social-oauth",
    oauthPlatform: "youtube",
    loginUrl: "https://accounts.google.com/",
    signupUrl: "https://accounts.google.com/signup",
    note: "Opens YouTube's Google sign-in in Buddy's browser, then finishes the same secure connect as the Connections Reconnect button.",
  },
  {
    id: "social-facebook",
    label: "Facebook",
    kind: "social-oauth",
    oauthPlatform: "facebook",
    loginUrl: "https://www.facebook.com/login/",
    signupUrl: "https://www.facebook.com/",
    note: "Opens Facebook's sign-in in Buddy's browser, then finishes the same secure connect as the Connections Reconnect button.",
  },
  {
    id: "social-instagram",
    label: "Instagram",
    kind: "social-oauth",
    oauthPlatform: "instagram",
    loginUrl: "https://www.instagram.com/accounts/login/",
    signupUrl: "https://www.instagram.com/accounts/emailsignup/",
    note: "Opens Instagram's sign-in in Buddy's browser, then finishes the same secure connect as the Connections Reconnect button.",
  },
  {
    id: "social-tiktok",
    label: "TikTok",
    kind: "social-oauth",
    oauthPlatform: "tiktok",
    loginUrl: "https://www.tiktok.com/login",
    signupUrl: "https://www.tiktok.com/signup",
    note: "Opens TikTok's sign-in in Buddy's browser, then finishes the same secure connect as the Connections Reconnect button.",
  },
  {
    id: "social-twitter",
    label: "X",
    kind: "social-oauth",
    oauthPlatform: "twitter",
    loginUrl: "https://x.com/i/flow/login",
    signupUrl: "https://x.com/i/flow/signup",
    note: "Opens X's sign-in in Buddy's browser, then finishes the same secure connect as the Connections Reconnect button.",
  },
  {
    id: "social-threads",
    label: "Threads",
    kind: "social-oauth",
    oauthPlatform: "threads",
    loginUrl: "https://www.threads.net/login",
    signupUrl: "https://www.threads.net/",
    note: "Opens Threads' sign-in in Buddy's browser, then finishes the same secure connect as the Connections Reconnect button.",
  },
  {
    id: "social-linkedin",
    label: "LinkedIn",
    kind: "social-oauth",
    oauthPlatform: "linkedin",
    loginUrl: "https://www.linkedin.com/login",
    signupUrl: "https://www.linkedin.com/signup",
    note: "Opens LinkedIn's sign-in in Buddy's browser, then finishes the same secure connect as the Connections Reconnect button.",
  },
  {
    id: "whatnot",
    label: "Whatnot",
    kind: "paste-key",
    note: "Whatnot uses a pasted personal access token on Connections — tap Open Connections below and use Add key there. The Station never asks for that token in a browser window.",
  },
  {
    id: "facebook",
    label: "Facebook Marketplace",
    kind: "paste-key",
    note: "Facebook Marketplace uses a pasted Page token on Connections — tap Open Connections below and use Add key there. The Station never asks for that token in a browser window.",
  },
  {
    id: "bonanza",
    label: "Bonanza",
    kind: "paste-key",
    note: "Bonanza uses pasted Developer/Cert keys on Connections — tap Open Connections below and use Add key there. The Station never asks for those keys in a browser window.",
  },
  { id: "etsy", label: "Etsy", kind: "not-used", note: "Not used for this workspace — nothing to connect." },
  { id: "amazon", label: "Amazon Seller Central", kind: "not-used", note: "Not used for this workspace — nothing to connect." },
  { id: "tiktok-shop", label: "TikTok Shop", kind: "not-used", note: "Not used for this workspace — nothing to connect." },
];

const KEY_STATION_SITE_BY_ID = new Map(KEY_STATION_SITES.map((site) => [site.id, site]));

// Friendly names people type or say ("youtube", "fb", "x") -> station row id.
const KEY_STATION_ALIASES = Object.freeze({
  ebay: "ebay",
  shopify: "shopify",
  pinterest: "pinterest",
  "social-pinterest": "pinterest",
  youtube: "social-youtube",
  yt: "social-youtube",
  "social-youtube": "social-youtube",
  facebook: "social-facebook",
  fb: "social-facebook",
  "social-facebook": "social-facebook",
  "facebook marketplace": "facebook",
  "fb marketplace": "facebook",
  facebookmarketplace: "facebook",
  instagram: "social-instagram",
  ig: "social-instagram",
  "social-instagram": "social-instagram",
  tiktok: "social-tiktok",
  "social-tiktok": "social-tiktok",
  x: "social-twitter",
  twitter: "social-twitter",
  "social-twitter": "social-twitter",
  threads: "social-threads",
  "social-threads": "social-threads",
  linkedin: "social-linkedin",
  "social-linkedin": "social-linkedin",
  whatnot: "whatnot",
  bonanza: "bonanza",
  etsy: "etsy",
  amazon: "amazon",
  "amazon seller central": "amazon",
  "tiktok shop": "tiktok-shop",
  "tiktok-shop": "tiktok-shop",
});

function getKeyStationSite(id) {
  const clean = String(id || "").trim().toLowerCase();
  if (KEY_STATION_SITE_BY_ID.has(clean)) return KEY_STATION_SITE_BY_ID.get(clean);
  const alias = KEY_STATION_ALIASES[clean];
  return alias ? KEY_STATION_SITE_BY_ID.get(alias) || null : null;
}

// Public rows for the screen (labels, plain notes, kind — never anything else).
function publicKeyStationSites() {
  return KEY_STATION_SITES.map(({ id, label, kind, note }) => ({ id, label, kind, note }));
}

const KEY_STATION_MODES = Object.freeze(["signin", "signup", "reconnect"]);

function normalizeKeyStationMode(mode) {
  const clean = String(mode || "").trim().toLowerCase().replace(/[^a-z]/g, "");
  if (["signup", "create", "createaccount", "new", "register"].includes(clean)) return "signup";
  if (["reconnect", "connect", "oauth"].includes(clean)) return "reconnect";
  return "signin";
}

// The one-tap alert link: opens the Station already on that site's job.
// Browser-capable sites go straight to the Station; everything else keeps
// the existing Connections deep link.
function keyStationPathFor(id, mode = "reconnect") {
  const site = getKeyStationSite(id);
  if (!site || ["paste-key", "not-used"].includes(site.kind)) return "/connected-accounts";
  return `/key-station?site=${encodeURIComponent(site.id)}&mode=${normalizeKeyStationMode(mode)}`;
}

module.exports = {
  KEY_STATION_SITES,
  KEY_STATION_ALIASES,
  KEY_STATION_MODES,
  getKeyStationSite,
  publicKeyStationSites,
  normalizeKeyStationMode,
  keyStationPathFor,
};
