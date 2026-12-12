const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PRESET_FILE = path.join(process.cwd(), 'customizer-output', 'style-presets.json');
const DEFAULT_THEME = {
  colors: { primary: '#15324B', accent: '#E6A84A', background: '#F6F3EC', surface: '#FFFFFF', text: '#17324A' },
  fonts: { heading: 'Arial', body: 'Arial' },
  spacing: 'comfortable',
  layout: { nav: 'top-nav', hero: 'hero', grid: 'product-grid' },
  card: 'rounded',
  badges: 'pill',
};
const COLOR_RE = /#[0-9a-f]{3,8}\b|rgba?\([^)]{1,80}\)|hsla?\([^)]{1,80}\)/gi;
const SAFE_FONTS = new Set(['Arial','Helvetica','Georgia','Verdana','Tahoma','Trebuchet MS','Times New Roman','Courier New','system-ui','Inter','Roboto','Open Sans','Lato','Montserrat','Poppins','Playfair Display','Merriweather','DM Sans','Work Sans','Source Sans 3','Nunito','Oswald','sans-serif','serif','monospace']);

function colorHex(value) {
  const s = String(value || '').trim();
  let m = s.match(/^#([\da-f]{3}|[\da-f]{6})$/i);
  if (m) return m[1].length === 3 ? `#${m[1].split('').map((x) => x + x).join('')}`.toUpperCase() : `#${m[1]}`.toUpperCase();
  m = s.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0(?:\.\d+)?|1(?:\.0+)?))?\s*\)$/i);
  if (!m || (m[4] !== undefined && Number(m[4]) === 0)) return null;
  const values = m.slice(1, 4).map(Number);
  if (values.some((x) => x < 0 || x > 255)) return null;
  return `#${values.map((x) => x.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

function attrsFor(html, tag) {
  return [...String(html || '').matchAll(new RegExp(`<${tag}\\b([^>]*)>`, 'gi'))].map((m) => m[1] || '').join(' ');
}
function cssDeclarations(html) {
  const source = `${[...String(html || '').matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join('\n')}\n${[...String(html || '').matchAll(/\bstyle\s*=\s*(["'])(.*?)\1/gi)].map((m) => m[2]).join('\n')}`;
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ');
}
function extractPalette(css) {
  const counts = new Map();
  for (const found of css.matchAll(COLOR_RE)) {
    const hex = colorHex(found[0]);
    if (!hex) continue;
    counts.set(hex, (counts.get(hex) || 0) + 1);
  }
  const allColors = [...counts].sort((a, b) => b[1] - a[1]).map(([color]) => color);
  const colors = allColors.filter((c) => !['#000000','#FFFFFF'].includes(c));
  const light = allColors.slice().sort((a,b)=>luminance(b)-luminance(a));
  const dark = allColors.slice().sort((a,b)=>luminance(a)-luminance(b));
  const background = light.find((c)=>luminance(c)>.72) || DEFAULT_THEME.colors.background;
  const text = dark.find((c)=>luminance(c)<.35) || DEFAULT_THEME.colors.text;
  const primary = colors.find((c)=>luminance(c)<.68) || dark.find((c)=>luminance(c)<.68) || DEFAULT_THEME.colors.primary;
  const accent = colors.find((c)=>c!==primary&&c!==background&&c!==text) || primary;
  return { primary, accent, background, surface: light.find((c)=>luminance(c)>.9) || '#FFFFFF', text };
}
function luminance(hex) {
  const [r, g, b] = hex.slice(1).match(/../g).map((x) => parseInt(x, 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function fontNames(css) {
  const found = [];
  for (const match of css.matchAll(/font-family\s*:\s*([^;}]+)/gi)) {
    for (const raw of match[1].split(',')) {
      const name = raw.replace(/["']/g, '').trim().replace(/\s+/g, ' ').slice(0, 40);
      const safe = [...SAFE_FONTS].find((f) => f.toLowerCase() === name.toLowerCase());
      if (safe && !['sans-serif','serif','monospace','system-ui'].includes(safe.toLowerCase()) && !found.includes(safe)) found.push(safe);
    }
  }
  return { heading: found[0] || DEFAULT_THEME.fonts.heading, body: found[1] || found[0] || DEFAULT_THEME.fonts.body };
}
function spacingStyle(css) {
  const values = [];
  for (const match of css.matchAll(/(?:gap|padding|margin)(?:-[a-z]+)?\s*:\s*([^;}]+)/gi)) {
    for (const unit of match[1].matchAll(/(\d+(?:\.\d+)?)(px|rem)\b/gi)) values.push(Number(unit[1]) * (unit[2].toLowerCase() === 'rem' ? 16 : 1));
  }
  if (!values.length) return 'comfortable';
  const median = values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  return median < 12 ? 'compact' : median > 24 ? 'airy' : 'comfortable';
}
function radiusStyle(css) {
  const radii = [...css.matchAll(/border-radius\s*:\s*(\d+(?:\.\d+)?)(px|rem|%)?/gi)].map((m) => Number(m[1]) * (m[2] === 'rem' ? 16 : 1)).filter((n) => n < 100);
  const max = Math.max(0, ...radii);
  const hasShadow = /box-shadow\s*:\s*(?!none)/i.test(css);
  return max >= 12 ? (hasShadow ? 'soft-rounded' : 'rounded') : (hasShadow ? 'soft-square' : 'square');
}

/** Derives design vocabulary only; no page copy, media, source URL, or identity is returned. */
function extractStyleTraits(html) {
  const source = String(html || '').slice(0, 1_000_000);
  const css = cssDeclarations(source);
  const attrs = `${attrsFor(source, 'nav')} ${attrsFor(source, 'header')} ${attrsFor(source, 'section')} ${attrsFor(source, 'div')} ${attrsFor(source, 'span')}`;
  const hasNav = /<nav\b/i.test(source) || /(?:class|id)\s*=\s*["'][^"']*(?:navigation|navbar|menu)[^"']*["']/i.test(source);
  const hasHero = /(?:hero|banner|carousel|masthead)/i.test(attrs) || /<main\b[^>]*>[\s\S]{0,3000}<h1\b/i.test(source);
  const hasGrid = /grid-template-columns|display\s*:\s*grid|product-grid|collection-grid|product-card/i.test(`${css} ${attrs}`);
  const hasColumns = /column-count\s*:/i.test(css);
  const card = radiusStyle(css);
  const badgeEvidence = /badge|pill|chip|tag|label/i.test(attrs) || /\.(?:badge|pill|chip|tag|label)\b/i.test(css);
  const pillBadges = /pill|chip/i.test(attrs) || /\.(?:badge|pill|chip)[^{]*\{[^}]*border-radius\s*:\s*(?:9\d{2,}|50%|999px)/i.test(css);
  return {
    layout: { nav: hasNav ? (/hamburger|drawer|mobile-menu/i.test(attrs) ? 'drawer-nav' : 'top-nav') : 'minimal-nav', hero: hasHero ? 'hero' : 'no-hero', grid: hasGrid ? (hasColumns ? 'masonry-grid' : 'product-grid') : 'simple-grid' },
    palette: extractPalette(css),
    fonts: fontNames(css),
    spacing: spacingStyle(css),
    card,
    badges: badgeEvidence ? (pillBadges ? 'pill-badges' : 'label-badges') : 'no-badges',
  };
}

function normalizeTheme(input = {}, name = 'Studio preset') {
  const traits = input.traits || input;
  const paletteInput = traits.palette || input.colors || {};
  const colors = {};
  for (const key of Object.keys(DEFAULT_THEME.colors)) colors[key] = colorHex(paletteInput[key]) || DEFAULT_THEME.colors[key];
  const fontInput = traits.fonts || input.fonts || {};
  const safeFont = (value, fallback) => [...SAFE_FONTS].find((f) => f.toLowerCase() === String(value || '').trim().replace(/["']/g, '').toLowerCase()) || fallback;
  const fonts = { heading: safeFont(fontInput.heading, DEFAULT_THEME.fonts.heading), body: safeFont(fontInput.body, DEFAULT_THEME.fonts.body) };
  const layouts = traits.layout || {};
  const pick = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;
  const theme = {
    name: String(name || input.name || 'Studio preset').trim().replace(/[<>\r\n]/g, '').slice(0, 60) || 'Studio preset',
    colors,
    fonts,
    spacing: pick(traits.spacing, ['compact','comfortable','airy'], DEFAULT_THEME.spacing),
    layout: {
      nav: pick(layouts.nav, ['top-nav','drawer-nav','minimal-nav'], DEFAULT_THEME.layout.nav),
      hero: pick(layouts.hero, ['hero','no-hero'], DEFAULT_THEME.layout.hero),
      grid: pick(layouts.grid, ['product-grid','masonry-grid','simple-grid'], DEFAULT_THEME.layout.grid),
    },
    card: pick(traits.card, ['square','rounded','soft-rounded','soft-square','pill'], DEFAULT_THEME.card),
    badges: pick(traits.badges, ['pill-badges','label-badges','no-badges'], DEFAULT_THEME.badges),
  };
  theme.cssVariables = themeToCssVariables(theme);
  return theme;
}
function themeToCssVariables(theme) {
  const t = theme || normalizeTheme();
  const spacing = { compact: '8px', comfortable: '16px', airy: '24px' }[t.spacing] || '16px';
  const radius = { square: '2px', 'soft-square': '4px', rounded: '10px', 'soft-rounded': '16px', pill: '999px' }[t.card] || '10px';
  return {
    '--studio-primary': t.colors.primary,
    '--studio-accent': t.colors.accent,
    '--studio-background': t.colors.background,
    '--studio-surface': t.colors.surface,
    '--studio-text': t.colors.text,
    '--studio-font-heading': `"${t.fonts.heading}", system-ui, sans-serif`,
    '--studio-font-body': `"${t.fonts.body}", system-ui, sans-serif`,
    '--studio-space': spacing,
    '--studio-card-radius': radius,
  };
}
function cssForTheme(theme) { return Object.entries(themeToCssVariables(theme)).map(([key, value]) => `${key}:${value}`).join(';'); }

function storeFile(file = PRESET_FILE) { fs.mkdirSync(path.dirname(file), { recursive: true }); return file; }
function readPresets(file = PRESET_FILE) {
  try { const data = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(data) ? data.filter((x) => x && x.theme && x.traits).slice(0, 100) : []; }
  catch { return []; }
}
function savePreset({ name, traits }, { file = PRESET_FILE, now = () => new Date() } = {}) {
  const safeName = String(name || '').trim().replace(/[<>\r\n]/g, '').slice(0, 60);
  if (safeName.length < 2) throw new Error('Name this style preset (2–60 characters).');
  const theme = normalizeTheme(traits, safeName);
  const all = readPresets(file);
  const preset = { id: crypto.randomUUID(), name: safeName, traits: { layout: theme.layout, palette: theme.colors, fonts: theme.fonts, spacing: theme.spacing, card: theme.card, badges: theme.badges }, theme, createdAt: now().toISOString() };
  const next = [preset, ...all].slice(0, 100);
  const target = storeFile(file);
  const temp = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
  fs.renameSync(temp, target);
  return preset;
}

module.exports = { DEFAULT_THEME, colorHex, extractStyleTraits, normalizeTheme, themeToCssVariables, cssForTheme, readPresets, savePreset };
