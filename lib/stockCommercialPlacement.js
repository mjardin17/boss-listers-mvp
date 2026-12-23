"use strict";
// lib/stockCommercialPlacement.js
// Step 2 of JOB-STOCK-COMMERCIALS: drop a real item (photo, title, price,
// tracked link) into a rendered-once stock background and get a finished
// vertical commercial's render props — plus a quick preview still (upgrade b).
//
// Rules honoured here:
// - The photo is the item's real photo, shown whole (contain) inside the
//   background safe area. It is never redrawn, generated or edited.
// - Title and price come from the listing data only; nothing is invented.
// - The "Ships fast" style line is built only from listing shipping data.
// - The grade/price badge (upgrade a) appears only when that data exists,
//   and only on trading-card commercials.
// - Stock intro/outro copy stays generic (assertStockTextClean). The item's
//   own real name may appear as its on-screen title.
// - The blocked-item guard (lib/listingGuards.js) runs for every item:
//   the Base Set 2 Charizard 4/130 can never enter a stock commercial.

const fs = require("fs");
const path = require("path");
const {
  getBackground,
  findBackground,
  defaultBackgroundForCategory,
  detectCategory,
  tiltForCategory,
  assertStockTextClean,
  validateSafeArea,
  backgroundThemeSpec,
  buildBannerLayer,
} = require("./stockCommercials");
const { assertListable } = require("./listingGuards");
const { templateCopy } = require("./ads4now/copywriter");
const registry = require("./stockCommercialRegistry");

const INTRO_SECONDS = 1.5;
const OUTRO_SECONDS = 1.5;
const SINGLE_SEGMENT_SECONDS = 6;
const ROUNDUP_SEGMENT_SECONDS = 3;
const ROUNDUP_MIN = 3;
const ROUNDUP_MAX = 6;
const MAX_TITLE_CHARS = 90;
const MAX_SHIPPING_LINE_CHARS = 60;

function moneyText(price) {
  if (price === null || price === undefined || price === "") return null;
  const n = Number(price);
  if (!Number.isFinite(n) || n <= 0) return null;
  return `$${n.toFixed(2)}`;
}

function cleanText(value, max) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) return null;
  return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
}

// "Ships fast" style line from the listing data only — never invented.
function shippingLineFor(item) {
  const explicit = cleanText(
    item?.shippingLine || item?.shipping_line || item?.shippingNote || item?.shipping_note || item?.shippingMessage,
    MAX_SHIPPING_LINE_CHARS
  );
  if (explicit) return explicit;
  if (item?.fastShipping === true || item?.shipsFast === true || item?.fast_shipping === true) return "Ships fast";
  return null;
}

const GRADE_COMPANIES = ["PSA", "BGS", "CGC", "SGC", "GMA", "CSG"];

// Upgrade (a): grade badge, cards only, only when grade data exists.
// Accepts flat fields (grade/gradingCompany) or Card Brain style fields.
function badgeTextFor(item, category) {
  if (category !== "cards") return null;
  const fields = item?.cardFields && typeof item.cardFields === "object" ? item.cardFields : item || {};
  const rawGrade = fields.grade ?? item?.grade ?? null;
  const rawCompany = String(fields.gradingCompany || fields.grader || item?.gradingCompany || item?.grader || "").trim();
  const grade = rawGrade === null || rawGrade === undefined ? "" : String(rawGrade).trim();
  const gradedFlag = fields.graded === true || item?.graded === true;
  if (grade && /^\d{1,2}(\.\d)?$/.test(grade) && (gradedFlag || rawCompany)) {
    const company = rawCompany.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 6);
    const name = GRADE_COMPANIES.includes(company) ? company : company || null;
    return name ? `${name} ${grade}` : `Grade ${grade}`;
  }
  const explicit = cleanText(item?.badgeText || item?.priceBadge, 24);
  return explicit;
}

function photoUrlFor(item) {
  const candidates = [item?.imageUrl, item?.photoUrl, item?.image_url, item?.image, item?.frontImage];
  for (const candidate of candidates) {
    const value = String(candidate || "").trim();
    if (!value) continue;
    if (/^https?:\/\//i.test(value)) return value;
    if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(value)) return value;
    if (value.startsWith("/") && !value.startsWith("//")) return value;
    // A bare relative path is resolved by the renderers under public/.
    if (/^[a-z0-9._\-/]+$/i.test(value) && /\.(jpe?g|png|webp|gif)$/i.test(value)) return value;
  }
  return null;
}

function priceFor(item) {
  for (const field of ["priceMedian", "price", "listingPrice", "priceSuggested"]) {
    const text = moneyText(item?.[field]);
    if (text) return text;
  }
  const explicit = cleanText(item?.priceText, 20);
  return explicit;
}

function normalizeItemForPlacement(item, index = 0) {
  if (!item || typeof item !== "object") throw new Error(`Item ${index + 1} is missing.`);
  assertListable(item);
  const title = cleanText(item.title || item.name, MAX_TITLE_CHARS);
  if (!title) throw new Error(`Item ${index + 1} has no title, so it cannot be placed in a stock commercial.`);
  const photoUrl = photoUrlFor(item);
  if (!photoUrl) {
    throw new Error(`"${title}" has no real photo, so it cannot be placed in a stock commercial. Add the item photo first.`);
  }
  const category = detectCategory(item);
  return {
    itemId: item.id || item.sku || null,
    title,
    photoUrl,
    priceText: priceFor(item),
    shippingLine: shippingLineFor(item),
    badgeText: badgeTextFor(item, category),
    category,
  };
}

// Caption hook from the existing copywriter (local template path: no network,
// no paid calls). The tracked link itself is added by the draft builder.
function captionHookFor(segment) {
  const copy = templateCopy(segment.title, "", segment.priceText || "");
  const hook = Array.isArray(copy?.hooks) ? copy.hooks[0] : null;
  return hook ? cleanText(hook, 140) : null;
}

/**
 * Build the render props for one stock commercial (single item or roundup).
 * mode: "single" = exactly 1 item; "roundup" = 3-6 items of one category.
 * Throws clear errors for blocked items, missing photo/title, bad counts,
 * mixed roundup categories, or a background from a different category.
 * banner: optional { mode, texts, contactLine }. Missing or off adds nothing.
 */
function buildStockCommercialProps({ items, backgroundId, mode, banner } = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error("A stock commercial needs at least one item.");
  }
  const resolvedMode = mode || (items.length === 1 ? "single" : "roundup");
  if (resolvedMode !== "single" && resolvedMode !== "roundup") {
    throw new Error(`Unknown stock commercial mode: ${resolvedMode}`);
  }
  if (resolvedMode === "single" && items.length !== 1) {
    throw new Error("A single stock commercial takes exactly one item. Pick 3 to 6 items of one category for a roundup, or one item for a single commercial.");
  }
  if (resolvedMode === "roundup" && (items.length < ROUNDUP_MIN || items.length > ROUNDUP_MAX)) {
    throw new Error(`A roundup stock commercial shows ${ROUNDUP_MIN} to ${ROUNDUP_MAX} items. You picked ${items.length}.`);
  }

  const normalized = items.map((item, i) => normalizeItemForPlacement(item, i));
  const category = normalized[0].category;
  if (resolvedMode === "roundup") {
    const mixed = [...new Set(normalized.map((s) => s.category))];
    if (mixed.length > 1) {
      throw new Error(`A roundup mixes categories (${mixed.join(", ")}). Pick items from one category.`);
    }
  }

  let background;
  if (backgroundId) {
    background = getBackground(backgroundId);
    if (background.category !== category) {
      throw new Error(`"${background.label}" is a ${background.categoryLabel} background, but this item is ${category}. Pick a background for its category.`);
    }
  } else {
    background = defaultBackgroundForCategory(category);
  }

  const introText = resolvedMode === "roundup" ? "This week's drop" : background.introText;
  const outroText = background.outroText;
  assertStockTextClean({ introText, outroText }, "stock commercial intro/outro");

  const segmentSeconds = resolvedMode === "roundup" ? ROUNDUP_SEGMENT_SECONDS : SINGLE_SEGMENT_SECONDS;
  const tilt = tiltForCategory(category);
  const segments = normalized.map((seg, i) => ({
    ...seg,
    safeArea: { ...background.safeArea },
    tiltDegrees: tilt,
    startSecond: INTRO_SECONDS + i * segmentSeconds,
    durationSecond: segmentSeconds,
    captionHook: captionHookFor(seg),
  }));

  const totalSeconds = INTRO_SECONDS + segments.length * segmentSeconds + OUTRO_SECONDS;
  const bannerLayer = banner ? buildBannerLayer(banner, category, totalSeconds) : null;

  return {
    mode: resolvedMode,
    category,
    backgroundId: background.id,
    backgroundLabel: background.label,
    pattern: background.pattern,
    palette: { ...background.palette },
    seconds: background.seconds,
    seedText: background.id,
    safeArea: { ...background.safeArea },
    introText,
    outroText,
    segmentSeconds,
    totalSeconds,
    segments,
    backgroundSpec: backgroundThemeSpec(background),
    ...(bannerLayer ? { banner: bannerLayer } : {}),
  };
}

// ---------------------------------------------------------------------------
// Upgrade (b): quick preview frame (still image) before the full render.
// A dependency-free SVG still showing exactly how the item sits in the
// background's safe area: photo (contain), frame, intros, title/price line,
// shipping line and any badge. Written under the gitignored output folder.
// ---------------------------------------------------------------------------
function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function seededSparkles(seedText, count = 22) {
  let hash = 2166136261;
  const input = String(seedText || "stock");
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  let state = hash >>> 0;
  const rand = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  return Array.from({ length: count }, () => ({
    x: 50 + rand() * 980,
    y: 50 + rand() * 1820,
    r: 6 + rand() * 12,
    accent: rand() > 0.5,
  }));
}

function starPoints(cx, cy, r) {
  const pts = [];
  for (let i = 0; i < 8; i += 1) {
    const ang = (i * Math.PI) / 4;
    const rad = i % 2 === 0 ? r : r * 0.32;
    pts.push(`${(cx + Math.cos(ang) * rad).toFixed(1)},${(cy + Math.sin(ang) * rad).toFixed(1)}`);
  }
  return pts.join(" ");
}

function bannerSvg(banner, accent, accent2) {
  if (!banner) return "";
  const { x, y, width, height } = banner.box;
  const text = (value, centerY, size, fill) =>
    `<text x="${x + width / 2}" y="${Math.round(centerY + size * 0.36)}" font-family="Arial, sans-serif" font-size="${size}" font-weight="bold" fill="${fill}" text-anchor="middle">${escapeXml(value)}</text>`;
  return [
    `<g data-layer="buy-banner">`,
    `<linearGradient id="bannerFill" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="${escapeXml(accent2)}"/><stop offset="50%" stop-color="#ffffff"/><stop offset="100%" stop-color="${escapeXml(accent)}"/></linearGradient>`,
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#0b0b12"/>`,
    `<rect x="${x}" y="${y}" width="${width}" height="${banner.ribbonHeight}" fill="url(#bannerFill)"/>`,
    text(banner.text, y + banner.ribbonHeight / 2, banner.textSize, "#14100a"),
    banner.contactLine ? text(banner.contactLine, y + (banner.ribbonHeight + height) / 2, banner.contactSize, "#ffffff") : "",
    `</g>`,
  ].join("");
}

function buildPreviewSvg(props) {
  if (!props || !Array.isArray(props.segments) || props.segments.length === 0) {
    throw new Error("A stock commercial preview needs at least one segment.");
  }
  const segment = props.segments[0];
  const palette = props.palette || {};
  const deep = palette.deep || "#0b0620";
  const mid = palette.mid || "#2a1160";
  const accent = palette.accent || "#7df9ff";
  const accent2 = palette.accent2 || "#ff6ec7";
  const sa = segment.safeArea || props.safeArea;
  validateSafeArea(sa);
  const stars = seededSparkles(props.seedText || props.backgroundId)
    .map((s) => `<polygon points="${starPoints(s.x, s.y, s.r)}" fill="${s.accent ? accent : accent2}" opacity="0.8"/>`)
    .join("");

  const bandParts = [];
  if (segment.priceText) bandParts.push(escapeXml(segment.priceText));
  if (segment.shippingLine) bandParts.push(escapeXml(segment.shippingLine));
  const moreText =
    props.mode === "roundup" && props.segments.length > 1 ? `Item 1 of ${props.segments.length}` : null;

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920" role="img" aria-label="${escapeXml("Preview: " + segment.title)}">`,
    `<defs>`,
    `<linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">`,
    `<stop offset="0%" stop-color="${escapeXml(mid)}"/>`,
    `<stop offset="55%" stop-color="${escapeXml(deep)}"/>`,
    `<stop offset="100%" stop-color="${escapeXml(mid)}" stop-opacity="0.6"/>`,
    `</linearGradient>`,
    `<linearGradient id="frame" x1="0%" y1="0%" x2="100%" y2="100%">`,
    `<stop offset="0%" stop-color="${escapeXml(accent)}"/>`,
    `<stop offset="45%" stop-color="#ffffff"/>`,
    `<stop offset="100%" stop-color="${escapeXml(accent2)}"/>`,
    `</linearGradient>`,
    `<clipPath id="photoClip"><rect x="${sa.x}" y="${sa.y}" width="${sa.width}" height="${sa.height}" rx="18"/></clipPath>`,
    `</defs>`,
    `<rect x="0" y="0" width="1080" height="1920" fill="url(#bg)"/>`,
    stars,
    // Rendered background loop (when already rendered) sits under the photo.
    props.backgroundUrl ? `<image href="${escapeXml(props.backgroundUrl)}" x="0" y="0" width="1080" height="1920" preserveAspectRatio="xMidYMid slice" opacity="0.55"/>` : "",
    `<rect x="${sa.x}" y="${sa.y}" width="${sa.width}" height="${sa.height}" rx="26" fill="#ffffff"/>`,
    `<image href="${escapeXml(segment.photoUrl)}" x="${sa.x + 10}" y="${sa.y + 10}" width="${sa.width - 20}" height="${sa.height - 20}" preserveAspectRatio="xMidYMid meet" clip-path="url(#photoClip)"/>`,
    `<rect x="${sa.x}" y="${sa.y}" width="${sa.width}" height="${sa.height}" rx="26" fill="none" stroke="url(#frame)" stroke-width="12"/>`,
    segment.badgeText
      ? `<g><rect x="${sa.x + sa.width - 230}" y="${sa.y - 30}" width="250" height="62" rx="31" fill="${escapeXml(accent2)}"/><text x="${sa.x + sa.width - 105}" y="${sa.y + 11}" font-family="Arial, sans-serif" font-size="30" font-weight="bold" fill="#14100a" text-anchor="middle">${escapeXml(segment.badgeText)}</text></g>`
      : "",
    `<g><rect x="230" y="140" width="620" height="106" rx="53" fill="${escapeXml(accent)}"/>`,
    `<text x="540" y="208" font-family="Arial, sans-serif" font-size="44" font-weight="bold" fill="#14100a" text-anchor="middle">${escapeXml(String(props.introText || "").toUpperCase())}</text></g>`,
    `<text x="540" y="1610" font-family="Arial, sans-serif" font-size="54" font-weight="bold" fill="#ffffff" text-anchor="middle">${escapeXml(segment.title)}</text>`,
    bandParts.length
      ? `<text x="540" y="1690" font-family="Arial, sans-serif" font-size="38" font-weight="bold" fill="${escapeXml(accent2)}" text-anchor="middle">${bandParts.join("  ·  ")}</text>`
      : "",
    moreText ? `<text x="540" y="1760" font-family="Arial, sans-serif" font-size="30" font-weight="bold" fill="#ffffff" text-anchor="middle" opacity="0.85">${escapeXml(moreText)}</text>` : "",
    bannerSvg(props.banner, accent, accent2),
    `</svg>`,
  ].join("\n");
  return svg;
}

function writeStockPreview(props, { fileName, outputDir } = {}) {
  const safeName = String(fileName || `stock-preview-${Date.now()}.svg`).replace(/[^a-zA-Z0-9._-]/g, "-");
  const dir = path.join(registry.previewsDir(outputDir || registry.getOutputDir()));
  fs.mkdirSync(dir, { recursive: true });
  const absPath = path.join(dir, safeName);
  fs.writeFileSync(absPath, buildPreviewSvg(props), "utf8");
  return { absPath, fileName: safeName, publicUrl: registry.previewPublicUrl(safeName) };
}

module.exports = {
  INTRO_SECONDS,
  OUTRO_SECONDS,
  SINGLE_SEGMENT_SECONDS,
  ROUNDUP_SEGMENT_SECONDS,
  ROUNDUP_MIN,
  ROUNDUP_MAX,
  moneyText,
  shippingLineFor,
  badgeTextFor,
  photoUrlFor,
  normalizeItemForPlacement,
  captionHookFor,
  buildStockCommercialProps,
  escapeXml,
  buildPreviewSvg,
  writeStockPreview,
  findBackground,
};
