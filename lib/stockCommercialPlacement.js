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
//
// No disk access here: the Make video screen runs this same builder in the
// browser for its live preview. Files are written by the registry.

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
  normalizeLook,
  defaultIntroText,
  introFontSize,
  FONT_SIZES,
  SPEEDS,
} = require("./stockCommercials");
const { assertListable } = require("./listingGuards");
const { templateCopy } = require("./ads4now/copywriter");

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
 * look: optional { introText, outroText, bannerText, fontSize, speed }, such as
 *   a saved style. Anything missing keeps the category's usual words and timing.
 */
function buildStockCommercialProps({ items, backgroundId, mode, banner, look, captions } = {}) {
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

  const chosen = normalizeLook(look);
  const introText = chosen.introText || defaultIntroText(category, resolvedMode);
  const outroText = chosen.outroText || background.outroText;
  assertStockTextClean({ introText, outroText }, "stock commercial intro/outro");

  const fontScale = FONT_SIZES[chosen.fontSize].scale;
  const speed = SPEEDS[chosen.speed];
  const segmentSeconds = Math.round((resolvedMode === "roundup" ? ROUNDUP_SEGMENT_SECONDS : SINGLE_SEGMENT_SECONDS) * speed.hold);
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
  const bannerWords = chosen.bannerText ? { ...banner?.texts, [category]: chosen.bannerText } : banner?.texts;
  const bannerLayer = banner ? buildBannerLayer({ ...banner, texts: bannerWords }, category, totalSeconds, fontScale) : null;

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
    fontScale,
    introSize: introFontSize(introText, fontScale),
    motion: speed.motion,
    segmentSeconds,
    totalSeconds,
    segments,
    backgroundSpec: backgroundThemeSpec(background),
    ...(bannerLayer ? { banner: bannerLayer } : {}),
    ...(captions && Array.isArray(captions.cues) && captions.cues.length ? { captions } : {}),
  };
}

// ---------------------------------------------------------------------------
// Upgrade (b): quick preview frame (still image) before the full render.
// A dependency-free SVG still showing exactly how the item sits in the
// background's safe area: photo (contain), frame, intro or outro line, title
// and price line, shipping line, banner and any badge.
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
    `<linearGradient id="stockBannerFill" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="${accent2}"/><stop offset="50%" stop-color="#ffffff"/><stop offset="100%" stop-color="${accent}"/></linearGradient>`,
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#0b0b12"/>`,
    `<rect x="${x}" y="${y}" width="${width}" height="${banner.ribbonHeight}" fill="url(#stockBannerFill)"/>`,
    text(banner.text, y + banner.ribbonHeight / 2, banner.textSize, "#14100a"),
    banner.contactLine ? text(banner.contactLine, y + (banner.ribbonHeight + height) / 2, banner.contactSize, "#ffffff") : "",
    `</g>`,
  ].join("");
}

function captionsSvg(captions, atEnd) {
  if (!captions || !Array.isArray(captions.cues) || captions.cues.length === 0) return "";
  const cue = atEnd ? captions.cues[captions.cues.length - 1] : captions.cues[0];
  const lines = Array.isArray(cue?.lines) && cue.lines.length ? cue.lines : [String(cue?.text || "")].filter(Boolean);
  if (!lines.length) return "";
  const style = captions.style || {};
  const fontSize = Math.max(36, Math.min(84, Number(style.fontSize) || 64));
  const yCenter = Math.max(180, Math.min(1760, Number(style.yCenter) || 1320));
  const fill = escapeXml(style.fill || "#ffffff");
  const stroke = escapeXml(style.stroke || "#000000");
  const lineH = Math.round(fontSize * 1.2);
  const maxChars = Math.max(...lines.map((l) => l.length), 1);
  const boxW = Math.min(980, Math.max(320, Math.round(maxChars * fontSize * 0.62) + 72));
  const boxH = lines.length * lineH + 36;
  const boxX = Math.round((1080 - boxW) / 2);
  const boxY = Math.round(yCenter - boxH / 2);
  const textEls = lines
    .map((line, i) => {
      const ty = Math.round(boxY + 20 + fontSize * 0.92 + i * lineH);
      return `<text x="540" y="${ty}" font-family="Arial, sans-serif" font-size="${fontSize}" font-weight="900" fill="${fill}" stroke="${stroke}" stroke-width="5" paint-order="stroke" text-anchor="middle">${escapeXml(line)}</text>`;
    })
    .join("");
  return `<g data-layer="captions"><rect x="${boxX}" y="${boxY}" width="${boxW}" height="${boxH}" rx="22" fill="#080a12" fill-opacity="0.82"/>${textEls}</g>`;
}

// Words broken over lines, using a rough letter width (there is no canvas here).
function svgTextLines(value, size, maxWidth, maxLines) {
  const perLine = Math.max(1, Math.floor(maxWidth / (size * 0.56)));
  const lines = [""];
  for (const word of String(value || "").split(/\s+/).filter(Boolean)) {
    const current = lines[lines.length - 1];
    if (!current) lines[lines.length - 1] = word;
    else if (current.length + 1 + word.length <= perLine) lines[lines.length - 1] = `${current} ${word}`;
    else lines.push(word);
  }
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] += "…";
  }
  return lines;
}

function svgText(value, y, size, fill) {
  return `<text x="540" y="${Math.round(y)}" font-family="Arial, sans-serif" font-size="${size}" font-weight="bold" fill="${fill}" text-anchor="middle">${escapeXml(value)}</text>`;
}

// A still of each background's moving pattern, so the picked one is easy to tell apart.
function patternSvg(pattern, accent, accent2) {
  const many = (count, draw) => Array.from({ length: count }, (_, i) => draw(i)).join("");
  const tint = (i) => (i % 2 ? accent : accent2);
  const band = (x, width, fill, opacity, angle) =>
    `<rect x="${x}" y="-240" width="${width}" height="2400" fill="${fill}" opacity="${opacity}" transform="rotate(${angle} 540 960)"/>`;
  const rays = (count, cy, width, opacity) =>
    many(count, (i) => {
      const angle = (i * Math.PI * 2) / count;
      return `<line x1="540" y1="${cy}" x2="${(540 + Math.cos(angle) * 1300).toFixed(1)}" y2="${(cy + Math.sin(angle) * 1300).toFixed(1)}" stroke="${tint(i)}" stroke-width="${width}" opacity="${opacity}"/>`;
    });
  const cone = (top, base, fill, opacity) =>
    `<polygon points="${top},-40 ${base - 330},1980 ${base + 330},1980" fill="${fill}" opacity="${opacity}"/>`;
  switch (pattern) {
    case "holo-sweep":
      return band(20, 520, accent, 0.42, 18) + band(300, 180, "#ffffff", 0.52, 18) + band(530, 70, accent2, 0.44, 18);
    case "prism-shine":
      return many(6, (i) => band(i * 190 - 60, 110, tint(i), 0.16, 14)) + band(420, 220, "#ffffff", 0.2, 14);
    case "metallic-shine":
      return many(46, (i) => band(i * 26 - 40, 7, i % 2 ? "#ffffff" : accent2, 0.06, 24)) + band(300, 170, "#ffffff", 0.22, 24) + band(500, 60, accent, 0.25, 24);
    case "sparkle-burst":
      return `${rays(18, 883, 8, 0.18)}<circle cx="540" cy="883" r="520" fill="none" stroke="${accent2}" stroke-width="3" opacity="0.3"/>`;
    case "halftone-burst":
      return many(31 * 18, (i) => {
        const row = Math.floor(i / 18);
        const cx = (i % 18) * 62 + (row % 2 ? 31 : 0);
        const r = Math.max(1.5, (1 - Math.hypot(cx - 540, row * 62 - 845) / 1920) * 14);
        return `<circle cx="${cx}" cy="${row * 62}" r="${r.toFixed(1)}" fill="${row % 3 ? accent : accent2}" opacity="0.34"/>`;
      });
    case "pop-panels":
      return [[-140, 60, 420, 300, -8], [780, 120, 440, 320, 7], [-180, 1420, 460, 340, 6], [760, 1500, 470, 330, -7]]
        .map(([x, y, w, h, turn], i) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="18" fill="none" stroke="${tint(i)}" stroke-width="10" opacity="0.6" transform="rotate(${turn} ${x + w / 2} ${y + h / 2})"/>`)
        .join("");
    case "burst-lines":
    case "speed-lines":
    case "track-lights":
    case "night-drive":
      return (
        many(46, (i) => `<rect x="${((i * 397) % 1500) - 300}" y="${(i * 271) % 1920}" width="${120 + ((i * 89) % 420)}" height="${5 + (i % 9)}" rx="5" fill="${i % 3 ? accent : "#ffffff"}" opacity="0.5"/>`) +
        (pattern === "track-lights" ? `<path d="M -60 1660 C 300 1500, 700 1800, 1140 1620" fill="none" stroke="${accent}" stroke-width="14" stroke-dasharray="46 30" opacity="0.5"/>` : "") +
        (pattern === "night-drive" ? `<rect x="-80" y="1500" width="1240" height="136" rx="45" fill="${accent}" opacity="0.28"/>` : "")
      );
    case "spotlight-soft":
      return `${cone(540, 540, accent, 0.16)}<ellipse cx="540" cy="1750" rx="380" ry="80" fill="${accent2}" opacity="0.18"/>`;
    case "spotlight-sweep":
    case "stage-lights":
      return cone(90, 330, accent, 0.18) + cone(990, 750, accent2, 0.18) + (pattern === "stage-lights" ? cone(540, 540, "#ffffff", 0.12) : "");
    case "confetti-drop":
      return many(70, (i) => {
        const x = (i * 331) % 1080;
        const y = (i * 197) % 1920;
        return `<rect x="${x}" y="${y}" width="${9 + (i % 12)}" height="${5 + (i % 8)}" fill="${i % 3 ? tint(i) : "#ffffff"}" opacity="0.7" transform="rotate(${(i * 47) % 180} ${x} ${y})"/>`;
      });
    default:
      return `<ellipse cx="324" cy="576" rx="430" ry="560" fill="${accent}" opacity="0.13"/><ellipse cx="799" cy="1306" rx="460" ry="580" fill="${accent2}" opacity="0.12"/>${band(380, 300, "#ffffff", 0.1, 16)}`;
  }
}

// moment: "start" shows the intro line, "end" shows the outro line on the last item.
function buildPreviewSvg(props, { moment = "start" } = {}) {
  if (!props || !Array.isArray(props.segments) || props.segments.length === 0) {
    throw new Error("A stock commercial preview needs at least one segment.");
  }
  const atEnd = moment === "end";
  const segmentIndex = atEnd ? props.segments.length - 1 : 0;
  const segment = props.segments[segmentIndex];
  const palette = props.palette || {};
  const deep = escapeXml(palette.deep || "#0b0620");
  const mid = escapeXml(palette.mid || "#2a1160");
  const accent = escapeXml(palette.accent || "#7df9ff");
  const accent2 = escapeXml(palette.accent2 || "#ff6ec7");
  const scale = props.fontScale || 1;
  const sized = (size) => Math.round(size * scale);
  const sa = segment.safeArea || props.safeArea;
  validateSafeArea(sa);
  const stars = seededSparkles(props.seedText || props.backgroundId)
    .map((s) => `<polygon points="${starPoints(s.x, s.y, s.r)}" fill="${s.accent ? accent : accent2}" opacity="0.8"/>`)
    .join("");

  const introText = String(props.introText || "").toUpperCase();
  const introSize = props.introSize || 46;
  const introWidth = Math.min(1040, Math.round(introText.length * introSize * 0.76) + 84);
  const introHeight = Math.round(introSize * 1.15) + 32;

  const titleSize = sized(54);
  const titleLines = svgTextLines(segment.title, titleSize, 960, 2);
  const priceY = 1530 + titleSize * 1.12 * titleLines.length + 18 + sized(44);
  const priceLine = [segment.priceText, segment.shippingLine].filter(Boolean).join("  ·  ");
  const countText = props.mode === "roundup" && props.segments.length > 1 ? `Item ${segmentIndex + 1} of ${props.segments.length}` : null;

  const badgeSize = sized(30);
  const badgeWidth = Math.round(String(segment.badgeText || "").length * badgeSize * 0.62) + 44;

  const outroSize = sized(52);
  const outroLines = svgTextLines(props.outroText, outroSize, 840, 3);
  const outroHeight = Math.round(outroLines.length * outroSize * 1.2) + 68;
  const outroWidth = Math.min(960, Math.round(Math.max(...outroLines.map((line) => line.length)) * outroSize * 0.6) + 108);

  const svg = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920" role="img" aria-label="${escapeXml("Preview: " + segment.title)}">`,
    `<defs>`,
    `<linearGradient id="stockBg" x1="0%" y1="0%" x2="100%" y2="100%">`,
    `<stop offset="0%" stop-color="${mid}"/>`,
    `<stop offset="55%" stop-color="${deep}"/>`,
    `<stop offset="100%" stop-color="${mid}" stop-opacity="0.6"/>`,
    `</linearGradient>`,
    `<linearGradient id="stockFrame" x1="0%" y1="0%" x2="100%" y2="100%">`,
    `<stop offset="0%" stop-color="${accent}"/>`,
    `<stop offset="45%" stop-color="#ffffff"/>`,
    `<stop offset="100%" stop-color="${accent2}"/>`,
    `</linearGradient>`,
    `<clipPath id="stockPhotoClip"><rect x="${sa.x}" y="${sa.y}" width="${sa.width}" height="${sa.height}" rx="18"/></clipPath>`,
    `</defs>`,
    `<rect x="0" y="0" width="1080" height="1920" fill="${deep}"/>`,
    `<rect x="0" y="0" width="1080" height="1920" fill="url(#stockBg)"/>`,
    // The rendered background still replaces the drawn pattern when there is one.
    props.backgroundUrl
      ? `<image href="${escapeXml(props.backgroundUrl)}" x="0" y="0" width="1080" height="1920" preserveAspectRatio="xMidYMid slice"/>`
      : patternSvg(props.pattern, accent, accent2) + stars,
    `<rect x="${sa.x}" y="${sa.y}" width="${sa.width}" height="${sa.height}" rx="26" fill="#ffffff"/>`,
    `<image href="${escapeXml(segment.photoUrl)}" x="${sa.x + 10}" y="${sa.y + 10}" width="${sa.width - 20}" height="${sa.height - 20}" preserveAspectRatio="xMidYMid meet" clip-path="url(#stockPhotoClip)"/>`,
    `<rect x="${sa.x}" y="${sa.y}" width="${sa.width}" height="${sa.height}" rx="26" fill="none" stroke="url(#stockFrame)" stroke-width="12"/>`,
    segment.badgeText
      ? `<g transform="translate(${sa.x + sa.width + 18 - badgeWidth} ${sa.y - 26})"><rect width="${badgeWidth}" height="${badgeSize + 26}" rx="28" fill="${accent2}"/><text x="${badgeWidth / 2}" y="${Math.round(13 + badgeSize * 0.86)}" font-family="Arial, sans-serif" font-size="${badgeSize}" font-weight="bold" fill="#14100a" text-anchor="middle">${escapeXml(segment.badgeText)}</text></g>`
      : "",
    introText && !atEnd
      ? `<g><rect x="${540 - introWidth / 2}" y="150" width="${introWidth}" height="${introHeight}" rx="${introHeight / 2}" fill="${accent}"/>${svgText(introText, 150 + introHeight / 2 + introSize * 0.36, introSize, "#14100a")}</g>`
      : "",
    titleLines.map((line, i) => svgText(line, 1530 + titleSize * (0.95 + i * 1.12), titleSize, "#ffffff")).join(""),
    priceLine ? svgText(priceLine, priceY, sized(38), accent2) : "",
    countText ? svgText(countText, priceY + sized(56), 30, "#ffffff") : "",
    props.outroText && atEnd
      ? `<g><rect x="${540 - outroWidth / 2}" y="${960 - outroHeight / 2}" width="${outroWidth}" height="${outroHeight}" rx="28" fill="#080810" fill-opacity="0.72" stroke="${accent}" stroke-width="4"/>${outroLines
          .map((line, i) => svgText(line, 960 + outroSize * ((i - (outroLines.length - 1) / 2) * 1.2 + 0.36), outroSize, "#ffffff"))
          .join("")}</g>`
      : "",
    bannerSvg(props.banner, accent, accent2),
    captionsSvg(props.captions, atEnd),
    `</svg>`,
  ].join("\n");
  return svg;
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
  findBackground,
};
