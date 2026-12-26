"use strict";

// Where Buddy can take Josh, and how his plain words are matched to a page.
//
// Two rules live here:
//   1. When Josh clearly says to go somewhere, Buddy goes there at once.
//   2. Nothing else may move him. A page Buddy only suggests becomes a button.
//
// No model is involved, so this works while the AI is offline or slow.

// The installed BossListers app opens this page first (start_url in
// public/manifest.json), so "main page", "home" and "start" all mean this one.
const HOME_PATH = "/command";

// path, name shown to Josh, other words he may use for it.
const PAGE_LIST = [
  { path: HOME_PATH, label: "main screen", aliases: ["home", "main", "main menu", "start", "front", "dashboard", "command", "command center", "lounge", "buddy lounge", "beginning", "app home"] },
  { path: "/home", label: "Joshua's Outpost", aliases: ["outpost", "joshuas outpost", "projects", "my projects"] },
  { path: "/buddy-live", label: "Buddy Live", aliases: ["buddy live", "live", "alerts", "ai builders", "builder chats"] },
  { path: "/buddy-memory", label: "Buddy's Memory", aliases: ["memory", "buddy memory", "buddys memory"] },
  { path: "/stock", label: "Stock", aliases: ["stock", "stock sync", "stock list", "in house stock"] },
  { path: "/inventory", label: "Inventory", aliases: ["inventory", "items", "products"] },
  { path: "/orders", label: "Orders", aliases: ["orders", "sales", "sold", "shipping"] },
  { path: "/inbox", label: "Inbox", aliases: ["inbox", "messages", "buyer messages", "mail"] },
  { path: "/channels/create-listing", label: "Listings and drafts", aliases: ["create listing", "create a listing", "new listing", "drafts", "saved drafts", "listing drafts", "saved listings", "listings", "variation"] },
  { path: "/capture", label: "Add item", aliases: ["capture", "add item", "add an item", "add items", "new item", "camera"] },
  { path: "/post", label: "Post", aliases: ["post", "posting"] },
  { path: "/storefronts", label: "Storefronts", aliases: ["storefronts", "stores", "shops", "marketplaces", "commercials", "commercial maker"] },
  { path: "/storefronts-all", label: "All storefronts", aliases: ["storefronts all", "all storefronts", "all stores", "all shops"] },
  { path: "/channels", label: "Channels", aliases: ["channels", "sales channels"] },
  { path: "/tcgplayer-upload", label: "TCGplayer upload file", aliases: ["tcgplayer file", "tcgplayer upload", "tcgplayer upload file", "tcgplayer csv", "upload to tcgplayer", "tcgplayer"] },
  { path: "/connected-accounts", label: "Connected accounts", aliases: ["accounts", "connected accounts", "connections", "connection", "connector", "connectors", "connector page", "connect", "marketplace accounts", "sign ins", "logins"] },
  { path: "/key-station", label: "Key Station", aliases: ["key station", "password assistant", "key assistant", "sign in browser", "browser sign in", "make an account", "new account", "sign up help"] },
  { path: "/signin", label: "Sign-in checklist", aliases: ["signin", "sign in hub", "sign in checklist", "signin checklist", "sign in once"] },
  { path: "/social", label: "Social and videos", aliases: ["social", "social media", "social connections", "social connectors", "video", "video maker", "reels", "shorts", "tiktok"] },
  { path: "/video-drafts", label: "Video Drafts", aliases: ["video drafts", "channel videos"] },
  { path: "/video-scoreboard", label: "What sold from video", aliases: ["video results", "what sold", "video scoreboard", "what sold from video", "video stats", "how are my videos doing"] },
  { path: "/video-calendar", label: "Weekly Video Calendar", aliases: ["video calendar", "weekly calendar", "content calendar", "build my week"] },
  { path: "/mission", label: "Weekly Mission", aliases: ["mission", "weekly mission", "this weeks mission", "this week mission", "weeks mission", "mission page"] },
  { path: "/sourcing", label: "Sourcing Finder", aliases: ["sourcing", "sourcing finder", "finder"] },
  { path: "/research", label: "Research", aliases: ["research"] },
  { path: "/dropship", label: "Dropship", aliases: ["dropship", "dropshipping"] },
  { path: "/history", label: "History", aliases: ["history"] },
  { path: "/costs", label: "Costs", aliases: ["costs", "expenses"] },
  { path: "/cards", label: "Cards", aliases: ["cards", "trading cards"] },
  { path: "/card-vault", label: "Card Vault", aliases: ["card vault", "vault", "my vault"] },
  { path: "/card-scan", label: "Card Scan", aliases: ["card scan", "card scanner", "scan a card", "scanner"] },
  { path: "/my-store", label: "My Store", aliases: ["my store", "store manager", "website"] },
  { path: "/gift-cards", label: "Gift Card Deals", aliases: ["gift cards", "gift card deals"] },
  { path: "/assistant", label: "Jardins Assistant", aliases: ["assistant", "jardins assistant"] },
  { path: "/ai-settings", label: "AI settings", aliases: ["settings", "ai settings"] },
  { path: "/checker", label: "Checker", aliases: ["checker"] },
  { path: "/setup-guide", label: "Setup guide", aliases: ["setup", "setup guide", "help"] },
];

// Shown as buttons when Josh asks for a page that does not exist.
const COMMON_PATHS = [HOME_PATH, "/stock", "/orders", "/channels/create-listing", "/storefronts", "/inbox", "/capture", "/buddy-live"];

const FILLER = /\b(?:the|my|our|your|a|an|to|page|pages|screen|screens|tab|section|view|area|app|bosslisters|boss listers|please|now|back)\b/g;

/** Lower case, no punctuation, no "the ... page", singular. */
function simplify(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(FILLER, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .map((word) => (word.length > 3 && /(?:x|ch|sh|ss)es$/.test(word) ? word.slice(0, -2) : word.length > 3 && /[^s]s$/.test(word) ? word.slice(0, -1) : word))
    .join(" ");
}

const EXACT = new Map();
const INDEX = new Map();
for (const page of PAGE_LIST) {
  for (const name of [page.label, page.path.replace(/^\/(?:.*\/)?/, ""), ...page.aliases]) {
    const exact = String(name).toLowerCase();
    if (!EXACT.has(exact)) EXACT.set(exact, page);
    const key = simplify(name);
    if (key && !INDEX.has(key)) INDEX.set(key, page);
  }
}

/** The page Josh means, or null. Only pages in PAGE_LIST, never a typed URL. */
function resolvePage(name) {
  const raw = String(name || "").trim();
  if (!raw || /:\/\/|^\/\//.test(raw)) return null;
  const direct = PAGE_LIST.find((page) => page.path === raw.toLowerCase());
  if (direct) return direct;
  const exact = EXACT.get(raw.toLowerCase().replace(/^the\s+/, ""));
  if (exact) return exact;
  const key = simplify(raw);
  if (key) return INDEX.get(key) || null;
  // Everything was filler: "the page", "the app". "my app" means the main screen.
  return /\bapp\b/i.test(raw) ? PAGE_LIST[0] : null;
}

const link = (page) => ({ label: `Open ${page.label}`, path: page.path });
const commonLinks = () => COMMON_PATHS.map((path) => link(PAGE_LIST.find((page) => page.path === path)));

/** A readable name for any in-app path, for "took you back to ...". */
function pageName(path) {
  const clean = String(path || "").split(/[?#]/)[0];
  if (clean === HOME_PATH) return "the main screen";
  return PAGE_LIST.find((page) => page.path === clean)?.label || clean;
}

/** A same-site path without query or hash, or "" when it is not one. */
function cleanPath(value) {
  const raw = String(value || "").split(/[?#]/)[0];
  return /^\/[A-Za-z0-9/_-]{0,120}$/.test(raw) && !raw.startsWith("//") ? raw : "";
}

const POLITE = /^(?:(?:hey|hi|ok|okay|yo|buddy|please|now|just|can you|could you|would you|will you|i want to|i wanna|i need to|i would like to|id like to|lets|let us)[\s,]+)+/i;
const BACK = /^(?:go|take me|bring me|get me|send me)\s+back(?:\s+(?:a|one)\s+(?:page|screen))?$|^back$|^(?:go|take me|return)\s+(?:back\s+)?to\s+(?:the\s+)?(?:last|previous)\s+(?:page|screen)$|^(?:the\s+)?(?:last|previous)\s+(?:page|screen)$/i;
const GO = /^(?:go|take me|bring me|get me|send me|head|jump|switch|navigate|return)\s+(?:back\s+)?(?:over\s+)?to\s+(.+)$/i;
const GO_HOME = /^(?:go|take me|bring me|get me|send me|head)\s+(?:back\s+)?(home)$/i;
const OPEN = /^(?:open(?:\s+up)?|pull\s+up|bring\s+up|visit|launch|back\s+to)\s+(.+)$/i;
const SHOW_PAGE = /^(?:show|give)\s+me\s+(.+\s(?:page|screen|tab))$/i;
const BARE = /^(?:(?:back\s+)?home|main menu|(?:the\s+)?[a-z' -]{3,30}\s+(?:page|screen))$/i;

/**
 * Reads one message. Returns null unless Josh clearly told Buddy to go
 * somewhere:
 *   { kind: "go", page, rest }     take him there; `rest` is anything he added
 *   { kind: "back" }               the page he was on before
 *   { kind: "unknown", wanted }    a page that does not exist
 */
function parseNavigation(text) {
  const full = String(text || "").replace(/[’]/g, "'").replace(/\s+/g, " ").trim();
  if (!full || full.length > 300) return null;
  const said = full.replace(/\bi'd\b/i, "id").replace(/\blet's\b/i, "lets").replace(POLITE, "").replace(/[.!?]+$/, "").replace(/[\s,]+(?:please|now|for me|thanks|thank you|right now|again|buddy)$/i, "").trim();
  if (/\?\s*$/.test(full) && !/^(?:can|could|would|will) you\b/i.test(full)) return null;
  if (BACK.test(said)) return { kind: "back" };

  // "open stock and tell me what sold": go first, then deal with the rest.
  const split = /^(.+?)(?:,?\s+(?:and then|and|then)\s+|[,;.]\s+)(.+)$/i.exec(said);
  for (const [head, rest] of split ? [[said, ""], [split[1].trim(), split[2].trim()]] : [[said, ""]]) {
    if (BACK.test(head)) return { kind: "back" };
    for (const target of [GO.exec(head), GO_HOME.exec(head), SHOW_PAGE.exec(head), OPEN.exec(head), BARE.test(head) ? [head, head] : null]) {
      const page = target ? resolvePage(target[1]) : null;
      if (page) return { kind: "go", page, rest };
    }
  }

  // A place he named that is not a page. Prices, items and listings are not places.
  const target = GO.exec(said) || SHOW_PAGE.exec(said) || (/\b(?:page|screen|tab)$/i.test(said) ? OPEN.exec(said) : null);
  if (!target || /[$\d]|\b(?:and|then|for|with|on)\b/i.test(target[1]) || target[1].split(" ").length > 4) return null;
  return { kind: "unknown", wanted: target[1].trim() };
}

module.exports = { POLITE, HOME_PATH, PAGE_LIST, resolvePage, parseNavigation, pageName, cleanPath, link, commonLinks, simplify };
