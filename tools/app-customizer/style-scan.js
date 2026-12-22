const net = require('node:net');
const dns = require('node:dns').promises;
const { HEADERS, fetchPage } = require('../../lib/research/http');
const { searchSearx } = require('../../lib/sourcingService');
const { searchItem } = require('../../lib/firecrawlLookup');
const { extractStyleTraits, normalizeTheme } = require('./style-studio');

function normalizePublicUrl(input) {
  let raw = String(input || '').trim();
  if (!raw) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  try {
    const url = new URL(raw);
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443') return null;
    if (!host.includes('.') || host === 'localhost' || /\.(?:localhost|local|internal|test|invalid)$/.test(host) || net.isIP(host)) return null;
    if (host.endsWith('.example') || host === 'example.com' || host === 'example.net' || host === 'example.org') return null;
    url.hash = '';
    url.search = '';
    return url.toString();
  } catch { return null; }
}

function isPublicAddress(address) {
  const version = net.isIP(address);
  if (version === 4) {
    const p = address.split('.').map(Number), [a,b] = p;
    return !(a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 192 && b === 0 || a === 192 && b === 2 || a === 198 && (b === 18 || b === 19 || b === 51) || a === 203 && b === 0 && p[2] === 113 || a === 100 && b >= 64 && b <= 127);
  }
  if (version === 6) {
    const normalized = address.toLowerCase();
    if (normalized.startsWith('::ffff:')) return isPublicAddress(normalized.slice(7));
    return !(normalized === '::' || normalized === '::1' || normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb') || normalized.startsWith('ff') || normalized.startsWith('2001:db8:'));
  }
  return false;
}

async function hostResolvesPublicly(url, lookup = dns.lookup) {
  let timer;
  try {
    const records = await Promise.race([
      lookup(new URL(url).hostname, { all: true, verbatim: true }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('DNS timeout')), 2500); if (timer.unref) timer.unref(); }),
    ]);
    return Array.isArray(records) && records.length > 0 && records.every((record) => isPublicAddress(record.address));
  } catch { return false; }
  finally { if (timer) clearTimeout(timer); }
}

async function scrapeWithFirecrawl(url, { env = process.env, fetchImpl = fetch } = {}) {
  const attempts = [];
  if (env.SCRAPER_URL) attempts.push({ base: env.SCRAPER_URL, key: env.SCRAPER_API_KEY || '' });
  if (env.FIRECRAWL_API_KEY) attempts.push({ base: 'https://api.firecrawl.dev', key: env.FIRECRAWL_API_KEY });
  for (const attempt of attempts) {
    try {
      const response = await fetchImpl(`${String(attempt.base).replace(/\/+$/, '')}/v1/scrape`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(attempt.key ? { Authorization: `Bearer ${attempt.key}` } : {}) },
        body: JSON.stringify({ url, formats: ['html'] }),
        signal: AbortSignal.timeout(12000),
      });
      if (!response.ok) continue;
      const data = await response.json();
      const html = data?.data?.html || data?.html || data?.data?.content || '';
      if (typeof html === 'string' && html.length > 100) return html.slice(0, 1_000_000);
    } catch { /* Try the other configured Firecrawl-compatible endpoint. */ }
  }
  return '';
}

async function fetchTextPublic(startUrl, { fetchImpl = fetch, lookup = dns.lookup, maxRedirects = 4 } = {}) {
  let current = normalizePublicUrl(startUrl);
  if (!current) return '';
  for (let redirects = 0; redirects <= maxRedirects; redirects++) {
    if (!await hostResolvesPublicly(current, lookup)) return '';
    const page = await fetchPage(current, { fetchImpl, timeoutMs: 12000, headers: { ...HEADERS }, redirect: 'manual' });
    if (page.status >= 300 && page.status < 400 && page.redirectUrl) {
      current = normalizePublicUrl(page.redirectUrl);
      if (!current) return '';
      continue;
    }
    return page.ok ? page.text.slice(0, 300_000) : '';
  }
  return '';
}

function externalStylesheetUrls(html, baseUrl, limit = 4) {
  const found = [], seen = new Set();
  for (const match of String(html || '').matchAll(/<link\b([^>]*)>/gi)) {
    const attrs = match[1] || '';
    const rel = (attrs.match(/\brel\s*=\s*(["'])(.*?)\1/i) || [])[2] || '';
    const href = (attrs.match(/\bhref\s*=\s*(["'])(.*?)\1/i) || [])[2] || '';
    if (!/stylesheet/i.test(rel) || !href) continue;
    let candidate;
    try { candidate = normalizePublicUrl(new URL(href.replace(/&amp;/g, '&'), baseUrl).toString()); } catch { candidate = null; }
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate); found.push(candidate);
    if (found.length >= limit) break;
  }
  return found;
}

async function appendStylesheets(html, baseUrl, options = {}) {
  const urls = externalStylesheetUrls(html, baseUrl);
  if (!urls.length) return html;
  const css = await Promise.all(urls.map((url) => fetchTextPublic(url, options)));
  return `${html}\n<style>${css.filter(Boolean).join('\n').slice(0, 500_000)}</style>`;
}

async function fetchPublicHtml(startUrl, { env = process.env, fetchImpl = fetch, firecrawl = scrapeWithFirecrawl, lookup = dns.lookup } = {}) {
  const normalized = normalizePublicUrl(startUrl);
  if (!normalized) return { ok: false, error: 'Enter a public HTTPS store URL.' };
  let current = normalized;
  for (let redirects = 0; redirects <= 4; redirects++) {
    if (!await hostResolvesPublicly(current, lookup)) return { ok: false, error: 'The store URL did not resolve to a safe public address.' };
    const scraped = await firecrawl(current, { env, fetchImpl });
    if (scraped) return { ok: true, html: await appendStylesheets(scraped, current, { fetchImpl, lookup }), method: 'Firecrawl' };
    const page = await fetchPage(current, { fetchImpl, timeoutMs: 12000, headers: { ...HEADERS }, redirect: 'manual' });
    if (page.status >= 300 && page.status < 400 && page.redirectUrl) {
      const next = normalizePublicUrl(page.redirectUrl);
      if (!next) return { ok: false, error: 'The store redirected to a URL that is not allowed.' };
      current = next;
      continue;
    }
    if (!page.ok) return { ok: false, error: 'The public page could not be fetched. Try a different URL or configure Firecrawl.' };
    return { ok: true, html: await appendStylesheets(page.text.slice(0, 1_000_000), current, { fetchImpl, lookup }), method: 'Public page fetch' };
  }
  return { ok: false, error: 'The store redirected too many times.' };
}

function uniqueUrls(results, limit = 5) {
  const seen = new Set(), urls = [];
  for (const item of results || []) {
    const url = normalizePublicUrl(item.url || item.link);
    if (!url) continue;
    const host = new URL(url).hostname;
    if (/^(?:www\.)?(?:google|bing|youtube|reddit|instagram|facebook|pinterest|tiktok|wikipedia)\./i.test(host)) continue;
    if (seen.has(host)) continue;
    seen.add(host); urls.push(url);
    if (urls.length >= limit) break;
  }
  return urls;
}

async function discoverStoreUrls({ env = process.env, fetchImpl = fetch, searx = searchSearx, firecrawlSearch = searchItem } = {}) {
  let results = [];
  try { results = await searx('trending independent online stores ecommerce storefront design', { env, fetchImpl }); } catch {}
  let urls = uniqueUrls(results, 5);
  if (urls.length) return urls;
  try { results = await firecrawlSearch('trending independent online stores ecommerce storefront design'); } catch { results = []; }
  return uniqueUrls(results, 5);
}

async function scanStoreUrls(inputs, { env = process.env, fetchImpl = fetch, fetchHtml = fetchPublicHtml, discover = discoverStoreUrls } = {}) {
  const requested = Array.isArray(inputs) ? inputs : [];
  const hasDiscovery = requested.length === 1 && requested[0] === '__discover_trending__';
  const urls = hasDiscovery ? await discover({ env, fetchImpl }) : requested.map(normalizePublicUrl).filter(Boolean);
  const distinct = [...new Set(urls)].slice(0, 5);
  if (!distinct.length) return { ok: false, error: hasDiscovery ? 'No public store pages were found by the configured trend search.' : 'Add one or more public HTTPS store URLs.' };
  const presets = await Promise.all(distinct.map(async (_url, index) => {
    const fetched = await fetchHtml(_url, { env, fetchImpl });
    if (!fetched.ok) return null;
    const traits = extractStyleTraits(fetched.html);
    return { name: `Style study ${index + 1}`, traits, theme: normalizeTheme(traits, `Style study ${index + 1}`) };
  }));
  const usable = presets.filter(Boolean);
  if (!usable.length) return { ok: false, error: 'No public-page style traits could be extracted. No store content or assets were retained.' };
  return { ok: true, presets: usable, scannedCount: usable.length, note: 'Only design traits were extracted. Source copy, images, logos, store names and URLs are discarded.' };
}

module.exports = { normalizePublicUrl, isPublicAddress, hostResolvesPublicly, scrapeWithFirecrawl, fetchTextPublic, externalStylesheetUrls, appendStylesheets, fetchPublicHtml, uniqueUrls, discoverStoreUrls, scanStoreUrls };
