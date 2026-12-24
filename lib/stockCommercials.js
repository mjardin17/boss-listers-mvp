"use strict";
// lib/stockCommercials.js
// Stock commercial backgrounds: the reusable, category-flavoured backdrops that
// are rendered ONCE and then reused for every item (the whole point of
// JOB-STOCK-COMMERCIALS: 100 items are 100 fast drops, not 100 separate renders).
//
// TRADEMARK RULE: everything in this file is generic and original. No brand
// names, logos, characters or art from any franchise appear in a background id,
// label, intro/outro text or theme. Only generic category words are used
// ("trading cards", "comics", "die-cast", "action figures"). An individual
// item's own real name may still appear as on-screen text for that item only
// (see lib/stockCommercialPlacement.js) — never inside the stock background.
//
// This module is pure and isomorphic (no fs, no Node-only APIs) so the browser
// picker, the Remotion compositions, the draft builder and the generators can
// all share the same catalogue and safe-area math. File/registry IO lives in
// lib/stockCommercialRegistry.js (server-only).

const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------
const CATEGORIES = Object.freeze({
  cards: Object.freeze({
    id: "cards",
    label: "Trading cards",
    introText: "Trading card drop",
    outroText: "New cards every week",
    defaultSafeArea: Object.freeze({ x: 210, y: 390, width: 660, height: 950 }),
  }),
  comics: Object.freeze({
    id: "comics",
    label: "Comics",
    introText: "Comic finds",
    outroText: "Fresh comics weekly",
    defaultSafeArea: Object.freeze({ x: 170, y: 380, width: 740, height: 1000 }),
  }),
  diecast: Object.freeze({
    id: "diecast",
    label: "Die-cast cars",
    introText: "Die-cast drop",
    outroText: "More die-cast weekly",
    defaultSafeArea: Object.freeze({ x: 100, y: 500, width: 880, height: 800 }),
  }),
  figures: Object.freeze({
    id: "figures",
    label: "Action figures",
    introText: "Action figures & robots",
    outroText: "New figures weekly",
    defaultSafeArea: Object.freeze({ x: 190, y: 370, width: 700, height: 1020 }),
  }),
  other: Object.freeze({
    id: "other",
    label: "Other finds",
    introText: "This week's drop",
    outroText: "More finds weekly",
    defaultSafeArea: Object.freeze({ x: 170, y: 400, width: 740, height: 980 }),
  }),
});
const CATEGORY_IDS = Object.freeze(Object.keys(CATEGORIES));

// Words that must never appear in stock background text/labels. These are
// checked against the *stock* copy only; an item's own listing title is not
// stock copy and is handled by the placement builder.
const TRADEMARK_WORDS = Object.freeze([
  "pokemon",
  "pokémon",
  "pikachu",
  "charizard",
  "hot wheels",
  "hotwheels",
  "mattel",
  "matchbox",
  "marvel",
  "hasbro",
  "transformers",
  "optimus prime",
  "dc comics",
  "batman",
  "superman",
  "spider-man",
  "spiderman",
  "disney",
  "nintendo",
  "lego",
]);

function trademarkHitsInText(text) {
  const haystack = String(text || "").toLowerCase();
  return TRADEMARK_WORDS.filter((word) => haystack.includes(word));
}

// Throws when any stock-copy field names a trademark. Used by the catalogue
// self-check, the generators and the placement builder.
function assertStockTextClean(fields, where = "stock copy") {
  const hits = [];
  for (const [field, value] of Object.entries(fields || {})) {
    if (typeof value !== "string") continue;
    for (const word of trademarkHitsInText(value)) hits.push({ field, word });
  }
  if (hits.length) {
    const err = new Error(
      `Stock ${where} must stay generic; trademark word(s) found: ${hits.map((h) => h.word).join(", ")}`
    );
    err.code = "STOCK_TRADEMARK";
    err.hits = hits;
    throw err;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Background catalogue: 3 per category, 8-12s looping vertical.
const BACKGROUND_DEFS = [
  // ---- Trading cards: holographic foil sweep and sparkle -------------------
  {
    id: "cards-holo-sweep-1",
    category: "cards",
    label: "Holo sweep",
    pattern: "holo-sweep",
    seconds: 10,
    palette: { deep: "#0b0620", mid: "#2a1160", accent: "#7df9ff", accent2: "#ff6ec7" },
    safeArea: { x: 210, y: 390, width: 660, height: 950 },
  },
  {
    id: "cards-sparkle-burst-1",
    category: "cards",
    label: "Sparkle burst",
    pattern: "sparkle-burst",
    seconds: 9,
    palette: { deep: "#12082e", mid: "#3b1470", accent: "#ffd700", accent2: "#8be9fd" },
    safeArea: { x: 190, y: 410, width: 700, height: 920 },
  },
  {
    id: "cards-prism-shine-1",
    category: "cards",
    label: "Prism shine",
    pattern: "prism-shine",
    seconds: 12,
    palette: { deep: "#06121f", mid: "#0f2f52", accent: "#6ee7ff", accent2: "#c084fc" },
    safeArea: { x: 230, y: 370, width: 620, height: 990 },
  },
  // ---- Comics: halftone pop and burst panels -------------------------------
  {
    id: "comics-halftone-burst-1",
    category: "comics",
    label: "Halftone burst",
    pattern: "halftone-burst",
    seconds: 10,
    palette: { deep: "#20104d", mid: "#ff5964", accent: "#ffe74c", accent2: "#35a7ff" },
    safeArea: { x: 170, y: 380, width: 740, height: 1000 },
  },
  {
    id: "comics-pop-panels-1",
    category: "comics",
    label: "Pop panels",
    pattern: "pop-panels",
    seconds: 9,
    palette: { deep: "#160b36", mid: "#4a148c", accent: "#ffcc00", accent2: "#ff5964" },
    safeArea: { x: 150, y: 400, width: 780, height: 960 },
  },
  {
    id: "comics-burst-lines-1",
    category: "comics",
    label: "Burst lines",
    pattern: "burst-lines",
    seconds: 11,
    palette: { deep: "#0d1b4c", mid: "#274690", accent: "#ffe74c", accent2: "#8ac6ff" },
    safeArea: { x: 190, y: 360, width: 700, height: 1030 },
  },
  // ---- Die-cast: speed lines and track lights ----------------------------
  {
    id: "diecast-speed-lines-1",
    category: "diecast",
    label: "Speed lines",
    pattern: "speed-lines",
    seconds: 10,
    palette: { deep: "#050914", mid: "#12294d", accent: "#00e5ff", accent2: "#ff9f1c" },
    safeArea: { x: 100, y: 500, width: 880, height: 800 },
  },
  {
    id: "diecast-track-lights-1",
    category: "diecast",
    label: "Track lights",
    pattern: "track-lights",
    seconds: 12,
    palette: { deep: "#070b14", mid: "#1b2a4a", accent: "#ff5d8f", accent2: "#00e5ff" },
    safeArea: { x: 120, y: 480, width: 840, height: 840 },
  },
  {
    id: "diecast-night-drive-1",
    category: "diecast",
    label: "Night drive",
    pattern: "night-drive",
    seconds: 9,
    palette: { deep: "#04060f", mid: "#0e1a33", accent: "#39ff88", accent2: "#00cfff" },
    safeArea: { x: 90, y: 520, width: 900, height: 760 },
  },
  // ---- Figures & robots: metallic shine and spotlight sweep ---------------
  {
    id: "figures-spotlight-sweep-1",
    category: "figures",
    label: "Spotlight sweep",
    pattern: "spotlight-sweep",
    seconds: 11,
    palette: { deep: "#0a0a12", mid: "#232336", accent: "#f5d76e", accent2: "#e8e8f0" },
    safeArea: { x: 190, y: 370, width: 700, height: 1020 },
  },
  {
    id: "figures-metallic-shine-1",
    category: "figures",
    label: "Metallic shine",
    pattern: "metallic-shine",
    seconds: 10,
    palette: { deep: "#10131c", mid: "#2c3448", accent: "#c0d6ff", accent2: "#8fa3c8" },
    safeArea: { x: 210, y: 390, width: 660, height: 980 },
  },
  {
    id: "figures-stage-lights-1",
    category: "figures",
    label: "Stage lights",
    pattern: "stage-lights",
    seconds: 12,
    palette: { deep: "#120a24", mid: "#2e1a56", accent: "#ffd166", accent2: "#7bf1a8" },
    safeArea: { x: 170, y: 350, width: 740, height: 1050 },
  },
  // ---- Other: gentle generic shine -----------------------------------------
  {
    id: "other-soft-shine-1",
    category: "other",
    label: "Soft shine",
    pattern: "soft-shine",
    seconds: 10,
    palette: { deep: "#0d1420", mid: "#1d2f4a", accent: "#9be7ff", accent2: "#ffd6a5" },
    safeArea: { x: 170, y: 400, width: 740, height: 980 },
  },
  {
    id: "other-confetti-drop-1",
    category: "other",
    label: "Sparkle drop",
    pattern: "confetti-drop",
    seconds: 9,
    palette: { deep: "#14092b", mid: "#31135c", accent: "#ff8fab", accent2: "#8be9fd" },
    safeArea: { x: 150, y: 420, width: 780, height: 940 },
  },
  {
    id: "other-spotlight-soft-1",
    category: "other",
    label: "Soft spotlight",
    pattern: "spotlight-soft",
    seconds: 12,
    palette: { deep: "#0b1020", mid: "#1f2a44", accent: "#ffe9a8", accent2: "#a8dadc" },
    safeArea: { x: 190, y: 380, width: 700, height: 1010 },
  },
];

const PATTERNS = Object.freeze([...new Set(BACKGROUND_DEFS.map((d) => d.pattern))]);

function freezeBackground(def) {
  const category = CATEGORIES[def.category];
  if (!category) throw new Error(`Unknown stock background category: ${def.category}`);
  const bg = {
    id: def.id,
    category: def.category,
    categoryLabel: category.label,
    label: def.label,
    pattern: def.pattern,
    width: WIDTH,
    height: HEIGHT,
    fps: FPS,
    seconds: def.seconds,
    durationInFrames: def.seconds * FPS,
    palette: Object.freeze({ ...def.palette }),
    safeArea: Object.freeze({ ...def.safeArea }),
    introText: category.introText,
    outroText: category.outroText,
  };
  // The stock copy of every background must pass the trademark rule.
  assertStockTextClean(
    { id: bg.id, label: bg.label, categoryLabel: bg.categoryLabel, introText: bg.introText, outroText: bg.outroText, pattern: bg.pattern },
    "background catalogue entry"
  );
  return Object.freeze(bg);
}

const BACKGROUNDS = Object.freeze(BACKGROUND_DEFS.map(freezeBackground));
const BACKGROUND_BY_ID = new Map(BACKGROUNDS.map((b) => [b.id, b]));

function listBackgrounds(category) {
  if (!category) return [...BACKGROUNDS];
  return BACKGROUNDS.filter((b) => b.category === category);
}

function getBackground(id) {
  const bg = BACKGROUND_BY_ID.get(String(id || ""));
  if (!bg) throw new Error(`Unknown stock background: ${id || "(none)"}`);
  return bg;
}

function findBackground(id) {
  return BACKGROUND_BY_ID.get(String(id || "")) || null;
}

function defaultBackgroundForCategory(category) {
  const list = listBackgrounds(CATEGORIES[category] ? category : "other");
  return list[0] || BACKGROUNDS[0];
}

// ---------------------------------------------------------------------------
// Category detection from a real item (generic words + explicit fields).
// Internal matching may look at an item's own marketplace words (that is the
// item's text, never stock copy); the result is only a generic category id.
// ---------------------------------------------------------------------------
function normalizeCategoryValue(value) {
  const raw = String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!raw) return null;
  if (["cards", "card", "trading_cards", "trading_card", "pokemon", "pokémon", "tcg", "sports_cards", "other_cards"].includes(raw)) return "cards";
  if (["comics", "comic", "graphic_novels", "graphic_novel", "manga"].includes(raw)) return "comics";
  if (["diecast", "die_cast", "diecast_cars", "die_cast_cars", "hot_wheels", "hotwheels", "toy_cars", "toy_car"].includes(raw)) return "diecast";
  if (["figures", "figure", "action_figures", "action_figure", "robots", "robot"].includes(raw)) return "figures";
  if (["other", "general", "misc"].includes(raw)) return "other";
  return null;
}

function detectCategory(item) {
  if (!item || typeof item !== "object") return "other";
  for (const field of ["stockCategory", "category", "lane", "niche"]) {
    const hit = normalizeCategoryValue(item[field]);
    if (hit) return hit;
  }
  const title = String(item.title || item.name || "").toLowerCase();
  if (/\b(comic|comics|graphic novel|manga)\b/.test(title)) return "comics";
  if (/\b(diecast|die-cast|die cast|toy car|model car|1:64|1:24|1:18)\b/.test(title)) return "diecast";
  if (/\b(action figure|action figures|robot|robots)\b/.test(title)) return "figures";
  if (/\b(trading card|trading cards|tcg|sportscard|sportscards|baseball card|basketball card|football card|hockey card|pokemon|pokémon|psa|bgs|cgc)\b/.test(title)) return "cards";
  if (/\b(card|cards)\b/.test(title)) return "cards";
  return "other";
}

// Deterministic small tilt (degrees) for the showcase frame, by category.
const CATEGORY_TILT = Object.freeze({ cards: -2, comics: 2, diecast: 0, figures: -1, other: 0 });
function tiltForCategory(category) {
  return CATEGORY_TILT[category] || 0;
}

// ---------------------------------------------------------------------------
// Safe-area math. The item photo is CONTAIN-fitted (never cropped) centred in
// the background's safe area. All inputs/outputs are integer pixels in the
// 1080x1920 frame. `padding` shrinks the usable box (frame thickness etc.).
// ---------------------------------------------------------------------------
function validateSafeArea(safeArea) {
  if (!safeArea || typeof safeArea !== "object") throw new Error("A stock background safe area is required.");
  const { x, y, width, height } = safeArea;
  for (const [name, value] of [["x", x], ["y", y], ["width", width], ["height", height]]) {
    if (!Number.isFinite(value)) throw new Error(`Safe area ${name} must be a number.`);
  }
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > WIDTH || y + height > HEIGHT) {
    throw new Error(`Safe area ${JSON.stringify(safeArea)} must sit inside the ${WIDTH}x${HEIGHT} frame.`);
  }
  return safeArea;
}

function usableBox(safeArea, padding = 0) {
  validateSafeArea(safeArea);
  const pad = Math.max(0, Math.floor(Number(padding) || 0));
  const width = Math.max(1, safeArea.width - pad * 2);
  const height = Math.max(1, safeArea.height - pad * 2);
  return {
    x: safeArea.x + pad,
    y: safeArea.y + pad,
    width,
    height,
  };
}

function fitItemInSafeArea(photoWidth, photoHeight, safeArea, { padding = 0 } = {}) {
  const pw = Number(photoWidth);
  const ph = Number(photoHeight);
  if (!Number.isFinite(pw) || !Number.isFinite(ph) || pw <= 0 || ph <= 0) {
    throw new Error("Photo dimensions are required to place the item in the safe area.");
  }
  const box = usableBox(safeArea, padding);
  const scale = Math.min(box.width / pw, box.height / ph);
  const width = Math.max(1, Math.round(pw * scale));
  const height = Math.max(1, Math.round(ph * scale));
  const x = box.x + Math.round((box.width - width) / 2);
  const y = box.y + Math.round((box.height - height) / 2);
  return { x, y, width, height, scale };
}

// The bottom text band (title/price) lives below every safe area; assert a
// catalogue entry keeps clear of it so on-screen text never covers the item.
const TEXT_BAND_TOP = 1500;
function assertSafeAreaClearOfTextBand(safeArea) {
  validateSafeArea(safeArea);
  if (safeArea.y + safeArea.height > TEXT_BAND_TOP) {
    throw new Error(`Safe area bottom ${safeArea.y + safeArea.height} overlaps the text band at ${TEXT_BAND_TOP}.`);
  }
  return true;
}

// ---------------------------------------------------------------------------
// Buy banner: an optional ribbon over a finished stock commercial. Off unless
// it is turned on. The words and the contact line come from the saved settings
// (lib/stockBannerSettings.js); this public file holds generic words only.
// ---------------------------------------------------------------------------
const BANNER_MODES = Object.freeze(["off", "start-end", "whole"]);
const BANNER_EDGE_SECONDS = 2;
const BANNER_TEXT_MAX = 28;
const BANNER_CONTACT_MAX = 48;
// Sits between the lowest photo safe area and the title band.
const BANNER_BOX = Object.freeze({ x: 0, y: 1404, width: 1080, height: 116 });
const DEFAULT_BANNER_TEXTS = Object.freeze({
  cards: "WE BUY CARDS",
  comics: "WE BUY COMICS",
  diecast: "WE BUY DIE-CAST",
  figures: "WE BUY FIGURES",
  other: "WE BUY COLLECTIBLES",
});

// One line of on-screen words: trimmed, short enough to fit, no brand names.
function stockLine(value, max, label) {
  // eslint-disable-next-line no-control-regex
  const text = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (text.length > max) throw new Error(`${label} is too long. Keep it to ${max} characters.`);
  const brands = trademarkHitsInText(text);
  if (brands.length) throw new Error(`${label} must stay generic. Take out: ${brands.join(", ")}.`);
  return text;
}

// Clean settings, with defaults for anything missing. Throws a user-facing
// error for an unknown mode, a line that will not fit, or a brand name.
function normalizeBannerSettings(input) {
  const raw = input && typeof input === "object" ? input : {};
  const mode = raw.mode || "off";
  if (!BANNER_MODES.includes(mode)) throw new Error("Pick start and end, whole video, or off for the banner.");
  const texts = {};
  for (const id of CATEGORY_IDS) {
    texts[id] = stockLine(raw.texts?.[id], BANNER_TEXT_MAX, "Banner text") || DEFAULT_BANNER_TEXTS[id];
  }
  return { mode, texts, contactLine: stockLine(raw.contactLine, BANNER_CONTACT_MAX, "Contact line") };
}

function bannerWindows(mode, totalSeconds) {
  if (mode === "whole") return [{ start: 0, end: totalSeconds }];
  if (mode === "start-end") {
    return [
      { start: 0, end: BANNER_EDGE_SECONDS },
      { start: Math.max(BANNER_EDGE_SECONDS, totalSeconds - BANNER_EDGE_SECONDS), end: totalSeconds },
    ];
  }
  return [];
}

// The banner layer all three renderers draw (Remotion, Python, preview still),
// or null when it is off. Font sizes are chosen so the longest line still fits.
function buildBannerLayer(settings, category, totalSeconds, fontScale = 1) {
  const { mode, texts, contactLine } = normalizeBannerSettings(settings);
  if (mode === "off") return null;
  const text = (texts[category] || texts.other).toUpperCase();
  const ribbonHeight = contactLine ? 66 : BANNER_BOX.height;
  const fit = (chars, em, size, room) =>
    Math.min(Math.round(size * fontScale), Math.floor(room * 0.9), Math.floor(980 / (chars * em)));
  return {
    mode,
    text,
    contactLine: contactLine || null,
    windows: bannerWindows(mode, totalSeconds),
    box: { ...BANNER_BOX },
    ribbonHeight,
    textSize: fit(text.length, 0.82, contactLine ? 56 : 76, ribbonHeight),
    contactSize: contactLine ? fit(contactLine.length, 0.66, 40, BANNER_BOX.height - ribbonHeight) : 0,
  };
}

// ---------------------------------------------------------------------------
// My styles: the pieces Joshua sets by hand on the Make video screen (words,
// banner, font size, speed), saved under a name and reused with one tap.
// Saved styles live in a gitignored file (lib/stockStyleSettings.js); this
// public file only holds the generic ready-made ones.
// ---------------------------------------------------------------------------
const FONT_SIZES = Object.freeze({
  small: Object.freeze({ label: "Small", scale: 0.8 }),
  medium: Object.freeze({ label: "Medium", scale: 1 }),
  big: Object.freeze({ label: "Big", scale: 1.25 }),
});
// hold: how long each item stays up. motion: how fast things move.
const SPEEDS = Object.freeze({
  calm: Object.freeze({ label: "Calm", hold: 4 / 3, motion: 0.75 }),
  normal: Object.freeze({ label: "Normal", hold: 1, motion: 1 }),
  fast: Object.freeze({ label: "Fast", hold: 2 / 3, motion: 1.25 }),
});
// Free local voices (Kokoro Apache 2.0 on CPU, with Windows SAPI fallback).
const VOICES = Object.freeze({
  michael: Object.freeze({
    id: "michael",
    label: "Michael (Warm)",
    kokoroVoice: "am_michael",
    sapiGender: "Male",
    sapiHint: "David",
  }),
  bella: Object.freeze({
    id: "bella",
    label: "Bella (Clear)",
    kokoroVoice: "af_bella",
    sapiGender: "Female",
    sapiHint: "Zira",
  }),
  adam: Object.freeze({
    id: "adam",
    label: "Adam (Deep)",
    kokoroVoice: "am_adam",
    sapiGender: "Male",
    sapiHint: "Mark",
  }),
});
const VOICE_IDS = Object.freeze(Object.keys(VOICES));
const DEFAULT_VOICE_ID = "michael";
// Burned-in phone-readable caption style choices saved in My Styles.
const CAPTION_SIZES = Object.freeze({
  medium: Object.freeze({ id: "medium", label: "Medium", fontSize: 52 }),
  big: Object.freeze({ id: "big", label: "Big", fontSize: 64 }),
  extra: Object.freeze({ id: "extra", label: "Extra big", fontSize: 76 }),
});
const CAPTION_POSITIONS = Object.freeze({
  lower: Object.freeze({ id: "lower", label: "Lower third", yCenter: 1320 }),
  middle: Object.freeze({ id: "middle", label: "Middle", yCenter: 1080 }),
  top: Object.freeze({ id: "top", label: "Upper", yCenter: 320 }),
});
const CAPTION_COLORS = Object.freeze({
  white: Object.freeze({ id: "white", label: "White", fill: "#ffffff", stroke: "#000000", box: "rgba(8,10,18,0.82)" }),
  yellow: Object.freeze({ id: "yellow", label: "Yellow", fill: "#ffe44d", stroke: "#000000", box: "rgba(8,10,18,0.84)" }),
  cyan: Object.freeze({ id: "cyan", label: "Cyan", fill: "#7df9ff", stroke: "#000000", box: "rgba(8,10,18,0.84)" }),
});
const CAPTION_SIZE_IDS = Object.freeze(Object.keys(CAPTION_SIZES));
const CAPTION_POSITION_IDS = Object.freeze(Object.keys(CAPTION_POSITIONS));
const CAPTION_COLOR_IDS = Object.freeze(Object.keys(CAPTION_COLORS));
const DEFAULT_CAPTION_STYLE = Object.freeze({ size: "big", position: "lower", color: "white" });
const FONT_SIZE_IDS = Object.freeze(Object.keys(FONT_SIZES));
const SPEED_IDS = Object.freeze(Object.keys(SPEEDS));
const INTRO_TEXT_MAX = 32;
const OUTRO_TEXT_MAX = 48;
const STYLE_NAME_MAX = 40;
const ROUNDUP_INTRO_TEXT = "This week's drop";

function normalizeVoiceId(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  if (!raw) return DEFAULT_VOICE_ID;
  if (VOICE_IDS.includes(raw)) return raw;
  const byKokoro = VOICE_IDS.find((id) => VOICES[id].kokoroVoice === raw);
  if (byKokoro) return byKokoro;
  throw new Error(`Pick ${VOICE_IDS.join(", ")} for the voice.`);
}

function voiceForStyle(style) {
  return style && style.voice ? normalizeVoiceId(style.voice) : DEFAULT_VOICE_ID;
}

function normalizeCaptionStyle(input) {
  const raw = input && typeof input === "object" ? input : {};
  const size = String(raw.size ?? raw.captionSize ?? DEFAULT_CAPTION_STYLE.size).trim().toLowerCase() || DEFAULT_CAPTION_STYLE.size;
  const position = String(raw.position ?? raw.captionPosition ?? DEFAULT_CAPTION_STYLE.position).trim().toLowerCase() || DEFAULT_CAPTION_STYLE.position;
  const color = String(raw.color ?? raw.colour ?? raw.captionColor ?? DEFAULT_CAPTION_STYLE.color).trim().toLowerCase() || DEFAULT_CAPTION_STYLE.color;
  if (!CAPTION_SIZE_IDS.includes(size)) throw new Error(`Pick ${CAPTION_SIZE_IDS.join(", ")} for caption size.`);
  if (!CAPTION_POSITION_IDS.includes(position)) throw new Error(`Pick ${CAPTION_POSITION_IDS.join(", ")} for caption position.`);
  if (!CAPTION_COLOR_IDS.includes(color)) throw new Error(`Pick ${CAPTION_COLOR_IDS.join(", ")} for caption color.`);
  return { size, position, color };
}

function captionStyleForStyle(style) {
  if (!style || typeof style !== "object") return { ...DEFAULT_CAPTION_STYLE };
  if (style.captionStyle && typeof style.captionStyle === "object") {
    return normalizeCaptionStyle(style.captionStyle);
  }
  if (style.captionSize || style.captionPosition || style.captionColor) {
    return normalizeCaptionStyle({
      size: style.captionSize,
      position: style.captionPosition,
      color: style.captionColor,
    });
  }
  return { ...DEFAULT_CAPTION_STYLE };
}

function defaultIntroText(category, mode) {
  return mode === "roundup" ? ROUNDUP_INTRO_TEXT : CATEGORIES[category].introText;
}

// The intro line sits on one line above the photo, so long words get smaller.
function introFontSize(text, fontScale = 1) {
  return Math.min(Math.round(46 * fontScale), Math.floor(956 / (Math.max(1, text.length) * 0.76)));
}

// Clean words, font size and speed. An empty line means "use the usual words".
function normalizeLook(input) {
  const raw = input && typeof input === "object" ? input : {};
  const fontSize = raw.fontSize || "medium";
  const speed = raw.speed || "normal";
  if (!FONT_SIZE_IDS.includes(fontSize)) throw new Error("Pick small, medium or big for the font size.");
  if (!SPEED_IDS.includes(speed)) throw new Error("Pick calm, normal or fast for the speed.");
  return {
    introText: stockLine(raw.introText, INTRO_TEXT_MAX, "Intro line"),
    outroText: stockLine(raw.outroText, OUTRO_TEXT_MAX, "Outro line"),
    bannerText: stockLine(raw.bannerText, BANNER_TEXT_MAX, "Banner text"),
    fontSize,
    speed,
  };
}

// A whole setup under one name. The background decides the category. The
// contact line is not part of a style: it stays in the banner settings, so
// changing it once changes it for every style.
function normalizeStyle(input) {
  const raw = input && typeof input === "object" ? input : {};
  const name = stockLine(raw.name, STYLE_NAME_MAX, "Style name");
  if (!name) throw new Error("Give the style a name first.");
  const background = findBackground(raw.backgroundId);
  if (!background) throw new Error("Pick a background for the style.");
  const { category } = background;
  const look = normalizeLook(raw);
  const voice = raw.voice === undefined || raw.voice === null || raw.voice === "" ? null : normalizeVoiceId(raw.voice);
  const hasCaptionStyle =
    (raw.captionStyle && typeof raw.captionStyle === "object") ||
    raw.captionSize !== undefined ||
    raw.captionPosition !== undefined ||
    raw.captionColor !== undefined;
  const captionStyle = hasCaptionStyle
    ? normalizeCaptionStyle(
        raw.captionStyle && typeof raw.captionStyle === "object"
          ? raw.captionStyle
          : { size: raw.captionSize, position: raw.captionPosition, color: raw.captionColor },
      )
    : null;
  return {
    name,
    category,
    backgroundId: background.id,
    introText: look.introText || defaultIntroText(category),
    outroText: look.outroText || background.outroText,
    fontSize: look.fontSize,
    speed: look.speed,
    bannerMode: normalizeBannerSettings({ mode: raw.bannerMode }).mode,
    bannerText: look.bannerText || DEFAULT_BANNER_TEXTS[category],
    ...(voice ? { voice } : {}),
    ...(captionStyle ? { captionStyle } : {}),
  };
}

// One per category, so the list is never empty.
const READY_STYLES = Object.freeze(
  [
    { id: "ready-cards", name: "Card spotlight", backgroundId: "cards-prism-shine-1", introText: "Card spotlight", outroText: "New cards every week", fontSize: "big", speed: "calm", voice: "michael", captionStyle: { size: "big", position: "lower", color: "yellow" } },
    { id: "ready-comics", name: "Comic pop", backgroundId: "comics-pop-panels-1", introText: "Comic finds", outroText: "Fresh comics weekly", fontSize: "big", speed: "fast", voice: "bella", captionStyle: { size: "big", position: "lower", color: "white" } },
    { id: "ready-diecast", name: "Fast lane", backgroundId: "diecast-track-lights-1", introText: "Die-cast drop", outroText: "More die-cast weekly", fontSize: "medium", speed: "fast", voice: "adam", captionStyle: { size: "big", position: "lower", color: "cyan" } },
    { id: "ready-figures", name: "Center stage", backgroundId: "figures-stage-lights-1", introText: "Figure showcase", outroText: "New figures weekly", fontSize: "medium", speed: "calm", voice: "michael", captionStyle: { size: "big", position: "lower", color: "white" } },
    { id: "ready-other", name: "Simple and clean", backgroundId: "other-soft-shine-1", introText: "Worth a look", outroText: "More finds weekly", fontSize: "medium", speed: "normal", voice: "bella", captionStyle: { size: "medium", position: "lower", color: "white" } },
  ].map(({ id, ...style }) => Object.freeze({ id, ready: true, ...normalizeStyle(style) }))
);

// ---------------------------------------------------------------------------
// Catalogue self-check (also exercised by tests).
// ---------------------------------------------------------------------------
function validateCatalogue(backgrounds = BACKGROUNDS) {
  const problems = [];
  for (const category of CATEGORY_IDS) {
    const inCategory = backgrounds.filter((b) => b.category === category);
    if (inCategory.length < 2 || inCategory.length > 3) {
      problems.push(`${category}: expected 2-3 backgrounds, found ${inCategory.length}`);
    }
  }
  const ids = new Set();
  for (const bg of backgrounds) {
    if (ids.has(bg.id)) problems.push(`duplicate background id: ${bg.id}`);
    ids.add(bg.id);
    if (bg.width !== WIDTH || bg.height !== HEIGHT) problems.push(`${bg.id}: must be ${WIDTH}x${HEIGHT}`);
    if (!(bg.seconds >= 8 && bg.seconds <= 12)) problems.push(`${bg.id}: duration ${bg.seconds}s outside 8-12s`);
    if (!PATTERNS.includes(bg.pattern)) problems.push(`${bg.id}: unknown pattern ${bg.pattern}`);
    try {
      validateSafeArea(bg.safeArea);
      assertSafeAreaClearOfTextBand(bg.safeArea);
    } catch (err) {
      problems.push(`${bg.id}: ${err.message}`);
    }
    try {
      assertStockTextClean(
        { id: bg.id, label: bg.label, categoryLabel: bg.categoryLabel, introText: bg.introText, outroText: bg.outroText },
        "background catalogue entry"
      );
    } catch (err) {
      problems.push(`${bg.id}: ${err.message}`);
    }
  }
  return { ok: problems.length === 0, problems };
}

// Plain-JSON theme spec consumed by the Python renderer and the generators.
function backgroundThemeSpec(bg) {
  const b = typeof bg === "string" ? getBackground(bg) : bg;
  return {
    id: b.id,
    category: b.category,
    categoryLabel: b.categoryLabel,
    label: b.label,
    pattern: b.pattern,
    width: b.width,
    height: b.height,
    seconds: b.seconds,
    fps: b.fps,
    palette: { ...b.palette },
    safeArea: { ...b.safeArea },
    introText: b.introText,
    outroText: b.outroText,
  };
}

module.exports = {
  WIDTH,
  HEIGHT,
  FPS,
  TEXT_BAND_TOP,
  CATEGORIES,
  CATEGORY_IDS,
  TRADEMARK_WORDS,
  trademarkHitsInText,
  assertStockTextClean,
  PATTERNS,
  BACKGROUNDS,
  listBackgrounds,
  getBackground,
  findBackground,
  defaultBackgroundForCategory,
  normalizeCategoryValue,
  detectCategory,
  tiltForCategory,
  validateSafeArea,
  usableBox,
  fitItemInSafeArea,
  assertSafeAreaClearOfTextBand,
  BANNER_MODES,
  BANNER_EDGE_SECONDS,
  BANNER_TEXT_MAX,
  BANNER_CONTACT_MAX,
  BANNER_BOX,
  DEFAULT_BANNER_TEXTS,
  normalizeBannerSettings,
  bannerWindows,
  buildBannerLayer,
  FONT_SIZES,
  FONT_SIZE_IDS,
  SPEEDS,
  SPEED_IDS,
  VOICES,
  VOICE_IDS,
  DEFAULT_VOICE_ID,
  normalizeVoiceId,
  voiceForStyle,
  CAPTION_SIZES,
  CAPTION_SIZE_IDS,
  CAPTION_POSITIONS,
  CAPTION_POSITION_IDS,
  CAPTION_COLORS,
  CAPTION_COLOR_IDS,
  DEFAULT_CAPTION_STYLE,
  normalizeCaptionStyle,
  captionStyleForStyle,
  INTRO_TEXT_MAX,
  OUTRO_TEXT_MAX,
  STYLE_NAME_MAX,
  ROUNDUP_INTRO_TEXT,
  defaultIntroText,
  introFontSize,
  normalizeLook,
  normalizeStyle,
  READY_STYLES,
  validateCatalogue,
  backgroundThemeSpec,
};
