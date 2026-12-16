"use strict";
const { ROUTE_ENTRIES: GENERATED_ROUTES } = require("./routes.generated");
const { LOCKED_DOORS } = require("./lockedDoors");
const { freeReadEntries } = require("./freeReads");
const LOCKED_BY_ID = new Map(LOCKED_DOORS.map(row=>[row.id,row]));
const PREAUTH_WORK = new Map([
  ["route:/api/health", "Public liveness handler may create DATA_DIR before returning (pages/api/health.js:17); do not probe it as read-only."],
  ["route:/api/empire/health", "Public health handler ensures DATA_DIR exists before returning (pages/api/empire/health.js:13); Checker uses HEAD only for the separate reachability probe."],
  ["route:/api/channels/ebay/account-deletion", "POST reaches an unverified deletion of tenant_marketplace_connections using request-supplied username (pages/api/channels/ebay/account-deletion.js:67-88); never probe."],
  ["route:/api/outpost/checkout", "Public guest POST may create a Stripe Checkout Session after origin and product validation (pages/api/outpost/checkout.js:18-59); never probe or create a session."],
]);
const ROUTE_EXCLUSIONS = [
  ...["/api/channels/shopify/callback","/api/channels/shopify/disconnect","/api/channels/shopify/status","/api/inventory/sync-shopify-outbound","/api/inventory/sync-shopify","/channels/shopify-callback"].map(path => ({ id:`${path.startsWith("/api/")?"route:":"page:"}${path}`, reason:"Retired Shopify capability, excluded by owner request." })),
];
const EXCLUDED_ROUTE_IDS = new Set(ROUTE_EXCLUSIONS.map(x=>x.id));
const ROUTE_ENTRIES = GENERATED_ROUTES.map(route=>{
  const lock=LOCKED_BY_ID.get(route.id);
  if(lock)return {...route,checkType:"locked_door",proof:lock.proof,path:lock.path,method:lock.method,sourceFile:lock.sourceFile,guardLine:lock.guardLine};
  const preAuthReason=PREAUTH_WORK.get(route.id);
  return preAuthReason ? {...route,checkType:"cannot_check",reason:preAuthReason} : route;
}).filter(x=>!EXCLUDED_ROUTE_IDS.has(x.id));
const ACTIVE_ROUTE_ENTRIES = ROUTE_ENTRIES;
const { STEP_ORDER } = require("../morningRun");
const { CHANNELS } = require("../channels/registry");
const EXCLUDED_CHANNELS = new Set(["shopify", "woocommerce"]); // retired from Checker by owner request.
const LIVE_CHANNELS = new Set(["ebay", "etsy", "amazon", "tiktok-shop", "whatnot"]);
const channelEntries = CHANNELS.filter((channel) => !EXCLUDED_CHANNELS.has(channel.id)).map((channel) => ({
  id: `channel:${channel.id}`,
  name: channel.label,
  group: "Selling channels",
  proof: channel.mode === "manual" ? "Manual listing workflow is available; no marketplace connection is implied." : `Read-only live account probe for ${channel.label}.`,
  checkType: channel.mode === "manual" || !LIVE_CHANNELS.has(channel.id) ? "cannot_check" : "live_read",
  ...((channel.mode === "manual" || !LIVE_CHANNELS.has(channel.id)) ? { reason: channel.mode === "manual" ? "Manual channel has no authenticated read-only account probe." : "No existing authenticated read-only tenant probe is available for this channel." } : {}),
  channelId: channel.id,
}));
const UNSAFE_MORNING_STEPS = {
  connection_keeper:"Refreshes credentials and writes a Connection Keeper snapshot; excluded from the no-write pass.",
  cross_post:"May call assistant generation to prepare listing drafts; excluded to avoid AI work and draft side effects.",
  sourcing_finder:"Calls external sourcing/trend discovery services; excluded from the low-call daily check.",
  new_listing_content:"Prepares content drafts and may use text generation; excluded to guarantee no paid AI calls.",
  buyer_replies:"Can use AI and persist local buyer-reply drafts; Checker never creates or sends these.",
  repeat_buyers:"Can create buyer-targeted drafts outside the no-write DB wrapper; Checker never runs it.",
  ads:"May use a text-generation provider; excluded to guarantee no paid AI calls.",
  morning_message:"May use a text-generation provider; excluded to guarantee no paid AI calls.",
};
const morningEntries = STEP_ORDER.map((step) => ({
  id: `morning:${step}`,
  name: `Morning Run — ${step.replace(/_/g, " ")}`,
  group: "Morning Run",
  proof: "Existing Morning Run health pass, with database writes suppressed and per-step timeout.",
  checkType: UNSAFE_MORNING_STEPS[step] ? "cannot_check" : "dry_run",
  ...(UNSAFE_MORNING_STEPS[step] ? {reason:UNSAFE_MORNING_STEPS[step]} : {}),
  step,
}));
const socialAuth = require("../socialMediaAuth");
const socialEntries = Object.entries(socialAuth.OAUTH_CONFIGS || {}).map(([platform, config]) => ({
  id:`social:${platform}`, name:`${config.name || platform} social account`, group:"Social connections",
  proof:"Existing Connection Keeper refresh and read-only profile probe; credentials alone do not prove access.", checkType:"live_read", platform,
}));
const SPECIAL = [
  { id:"connection:owner", name:"Owner marketplace and social connections", group:"Connections", proof:"Connection Keeper tenant probes; saved credentials are not treated as proof.", checkType:"live_read" },
  { id:"checker:storage", name:"Checker result storage", group:"Storage", proof:"Read/write checker snapshot table using service role.", checkType:"live_read" },
];
const REGISTRY = [...ACTIVE_ROUTE_ENTRIES, ...channelEntries, ...socialEntries, ...morningEntries, ...freeReadEntries(), ...SPECIAL];
const byId = new Map(REGISTRY.map((item) => [item.id,item]));
module.exports = { REGISTRY, byId, ROUTE_ENTRIES:ACTIVE_ROUTE_ENTRIES, ROUTE_EXCLUSIONS, channelEntries, morningEntries, EXCLUDED_CHANNELS };
