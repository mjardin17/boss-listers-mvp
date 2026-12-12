const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const studio = require('../tools/app-customizer/style-studio');
const scanner = require('../tools/app-customizer/style-scan');
const customizer = require('../tools/app-customizer');

test('style scan extracts design traits only, never page copy, logo URLs or brand identity', () => {
  const html = `<!doctype html><html><head><title>Harpoon Hobbie Co — handcrafted goods</title><style>
    :root{--primary:#17324a;--accent:#d48636} body{background:#f5f1e9;color:#17212b;font-family:'Playfair Display', Georgia, serif;padding:20px}
    nav{display:flex;gap:16px} .hero{padding:32px;background:#fff} .product-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px}
    .product-card{border-radius:14px;box-shadow:0 3px 8px #777} .badge{border-radius:999px}
  </style></head><body><nav>BRAND NAV TEXT</nav><section class="hero"><h1>Brand slogan and copied words</h1><img src="https://brand.test/private-logo.png"></section><div class="product-grid"><article class="product-card"><span class="badge">SALE TEXT</span></article></div></body></html>`;
  const traits = studio.extractStyleTraits(html);
  assert.deepEqual(traits.layout, { nav: 'top-nav', hero: 'hero', grid: 'product-grid' });
  assert.equal(traits.palette.primary, '#17324A');
  assert.equal(traits.fonts.heading, 'Playfair Display');
  assert.equal(traits.spacing, 'comfortable');
  assert.equal(traits.card, 'soft-rounded');
  assert.equal(traits.badges, 'pill-badges');
  const serialized = JSON.stringify(traits);
  for (const forbidden of ['Harpoon Hobbie', 'handcrafted goods', 'BRAND NAV TEXT', 'copied words', 'private-logo.png', 'SALE TEXT']) assert.equal(serialized.includes(forbidden), false);
});

test('style theme builder allows only safe palette, font and layout tokens', () => {
  const theme = studio.normalizeTheme({ palette: { primary: '#abc', accent: 'url(javascript:alert(1))', background: '#eeeeee' }, fonts: { heading: 'Comic Sans MS', body: 'Inter' }, spacing: 'huge', layout: { nav: 'copy-brand', hero: 'hero', grid: 'product-grid' }, card: 'calc(1px)', badges: 'pill-badges' }, 'Clean preset');
  assert.equal(theme.colors.primary, '#AABBCC');
  assert.equal(theme.colors.accent, studio.DEFAULT_THEME.colors.accent);
  assert.equal(theme.fonts.heading, studio.DEFAULT_THEME.fonts.heading);
  assert.equal(theme.fonts.body, 'Inter');
  assert.equal(theme.spacing, 'comfortable');
  assert.equal(theme.layout.nav, 'top-nav');
  assert.equal(theme.layout.hero, 'hero');
  assert.equal(theme.card, 'rounded');
  assert.match(studio.cssForTheme(theme), /--studio-primary:#AABBCC/);
  assert.doesNotMatch(studio.cssForTheme(theme), /javascript|copy-brand|calc/);
});

test('only public HTTPS store URLs are accepted; redirects are manually revalidated', async () => {
  assert.equal(scanner.normalizePublicUrl('harpoonhobbieco.com'), 'https://harpoonhobbieco.com/');
  assert.equal(scanner.isPublicAddress('93.184.216.34'), true);
  assert.equal(scanner.isPublicAddress('10.2.3.4'), false);
  assert.equal(scanner.isPublicAddress('::1'), false);
  for (const url of ['http://example.com', 'https://localhost', 'https://127.0.0.1', 'https://private.local', 'https://user:pass@shop.example.com']) assert.equal(scanner.normalizePublicUrl(url), null);
  let requests = 0;
  const blocked = await scanner.fetchPublicHtml('https://public.example.com', { env: {}, firecrawl: async () => '', lookup: async () => [{ address: '93.184.216.34', family: 4 }], fetchImpl: async () => { requests++; return { status: 302, ok: false, headers: { get: () => 'http://127.0.0.1/admin' } }; } });
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /not allowed/);
  assert.equal(requests, 1);
});

test('public page fetch follows only revalidated HTTPS redirects with inline HTML fixtures', async () => {
  const calls = [];
  const result = await scanner.fetchPublicHtml('https://shop.example.com/start', {
    env: {}, firecrawl: async () => '', lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    fetchImpl: async (url, options) => {
      calls.push({ url, redirect: options.redirect });
      if (calls.length === 1) return { status: 301, ok: false, headers: { get: () => '/home' } };
      if (calls.length === 2) return { status: 200, ok: true, headers: { get: () => null }, text: async () => '<html><link rel="stylesheet" href="https://cdn.shop.example.com/theme.css"><nav></nav></html>' };
      return { status: 200, ok: true, headers: { get: () => null }, text: async () => 'body{background:#fafafa;color:#123456}' };
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.method, 'Public page fetch');
  assert.equal(calls.length, 3);
  assert.equal(calls[0].redirect, 'manual');
  assert.equal(calls[1].url, 'https://shop.example.com/home');
  assert.match(result.html, /background:#fafafa/);
});

test('Firecrawl scrape adapter receives a public URL and returns only its HTML fixture', async () => {
  let request;
  const html = await scanner.scrapeWithFirecrawl('https://shop.example.com', { env: { FIRECRAWL_API_KEY: 'fixture-key' }, fetchImpl: async (url, options) => { request = { url, options }; return { ok: true, json: async () => ({ data: { html: `<html><style>nav{display:flex}</style><body>${'x'.repeat(120)}</body></html>` } }) };  } });
  assert.equal(request.url, 'https://api.firecrawl.dev/v1/scrape');
  assert.equal(request.options.headers.Authorization, 'Bearer fixture-key');
  assert.equal(JSON.parse(request.options.body).url, 'https://shop.example.com');
  assert.match(html, /<style>/);
});

test('style scan supports URL lists and trending-store discoveries without returning source identities', async () => {
  const result = await scanner.scanStoreUrls(['https://one.store', 'https://two.store'], {
    env: {},
    fetchHtml: async (_url) => ({ ok: true, html: '<style>.hero{background:#345678}</style><section class="hero"></section>' }),
  });
  assert.equal(result.scannedCount, 2);
  assert.equal(result.presets[0].name, 'Style study 1');
  assert.equal(JSON.stringify(result).includes('one.store'), false);
  assert.equal(JSON.stringify(result).includes('two.store'), false);
  let searched = false;
  const discovered = await scanner.scanStoreUrls(['__discover_trending__'], {
    env: {},
    discover: async () => { searched = true; return ['https://trending.store']; },
    fetchHtml: async () => ({ ok: true, html: '<nav></nav>' }),
  });
  assert.equal(searched, true);
  assert.equal(discovered.scannedCount, 1);
  assert.equal(JSON.stringify(discovered).includes('trending.store'), false);
});

test('saved presets persist only traits and custom copies retain unique names, layouts, and CSS variables', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'style-studio-'));
  try {
    const presetFile = path.join(dir, 'presets.json');
    const saved = studio.savePreset({ name: 'Coastal clean', traits: { palette: { primary: '#214A63', accent: '#C7753D' }, layout: { nav: 'drawer-nav', hero: 'hero', grid: 'masonry-grid' }, spacing: 'airy', card: 'soft-rounded', badges: 'label-badges' } }, { file: presetFile, now: () => new Date('2026-12-12T00:00:00Z') });
    assert.equal(studio.readPresets(presetFile)[0].id, saved.id);
    assert.equal(JSON.stringify(saved).includes('harpoonhobbieco'), false);
    const first = customizer.writeCopy({ businessName: 'Harbor Copy', features: ['inventory'], stylePreset: saved }, { outputDir: path.join(dir, 'copies') });
    const second = customizer.writeCopy({ businessName: 'Harbor Copy', features: ['storefronts'], stylePreset: { ...saved, name: 'Second look', theme: { ...saved.theme, colors: { ...saved.theme.colors, primary: '#654321' } } } }, { outputDir: path.join(dir, 'copies') });
    assert.notEqual(first.slug, second.slug);
    const config1 = JSON.parse(fs.readFileSync(path.join(first.path, 'copy.json')));
    const theme1 = JSON.parse(fs.readFileSync(path.join(first.path, 'theme.json')));
    const page1 = fs.readFileSync(path.join(first.path, 'pages/index.html'), 'utf8');
    const config2 = JSON.parse(fs.readFileSync(path.join(second.path, 'copy.json')));
    assert.equal(config1.brand.name, 'Harbor Copy');
    assert.equal(config1.theme.layout.nav, 'drawer-nav');
    assert.equal(config2.theme.colors.primary, '#654321');
    const updateCopies = require('../tools/app-customizer/update-copies').updateCopies;
    assert.deepEqual(updateCopies(path.join(dir, 'copies')), []);
    assert.equal(theme1.colors.primary, '#214A63');
    assert.match(page1, /--studio-primary:#214A63/);
    assert.match(page1, /href="\/theme.css"/);
    assert.match(fs.readFileSync(path.join(first.path, 'public/theme.css'), 'utf8'), /--studio-layout-grid:masonry-grid/);
    assert.match(page1, /data-grid="masonry-grid"/);
    assert.doesNotMatch(page1, /harpoonhobbieco|handcrafted goods|private-logo/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
