// lib/dropship/sources.js
// One search per supplier. Official APIs run first. A source with no
// credentials is "not connected". A source that errors or returns a block
// is "failed". An empty item list is never filled with made-up products.

const crypto = require("crypto");
const ali = require("../research/aliexpress");
const { genericQuery } = require("../research/keywords");

const EBAY_API = "https://api.ebay.com/buy/browse/v1/item_summary/search";
const EBAY_TOKEN = "https://api.ebay.com/identity/v1/oauth2/token";
const ALI_API = "https://api-sg.aliexpress.com/sync";
const AMAZON_HOST = "webservices.amazon.com";
const WALMART_AFFILIATE_SEARCH = "https://developer.api.walmart.com/api-proxy/service/affil/product/v2/search";

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};

function sourceResult(source, status, detail, items, extra = {}) {
  return { source, status, detail, items: items || [], ...extra };
}

function ebayTokenConfigured(env) {
  if (env.EBAY_APP_TOKEN) return { ok: true };
  if (env.EBAY_ENVIRONMENT === "sandbox") return { ok: false, reason: "EBAY_ENVIRONMENT is sandbox. Browse search needs the production application." };
  if (!env.EBAY_CLIENT_ID || !env.EBAY_CLIENT_SECRET) return { ok: false, reason: "EBAY_APP_TOKEN is not set, and EBAY_CLIENT_ID / EBAY_CLIENT_SECRET are not both set." };
  return { ok: true, mint: true };
}

async function mintEbayToken(env, fetchImpl) {
  const basic = Buffer.from(`${env.EBAY_CLIENT_ID}:${env.EBAY_CLIENT_SECRET}`).toString("base64");
  const res = await fetchImpl(EBAY_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${basic}` },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope" }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) return { token: null, reason: `eBay token request returned HTTP ${res.status}` };
  const body = await res.json();
  if (!body.access_token) return { token: null, reason: "eBay token response had no access_token" };
  return { token: body.access_token };
}

function ebayHitsFromBrowse(data) {
  const rows = Array.isArray(data && data.itemSummaries) ? data.itemSummaries : [];
  const items = [];
  for (const row of rows) {
    const title = String(row.title || "").replace(/\s+/g, " ").trim();
    if (!title || !row.itemWebUrl) continue;
    const currency = row.price && row.price.currency;
    const price = currency === "USD" || !currency ? num(row.price && row.price.value) : null;
    const ship = Array.isArray(row.shippingOptions) ? row.shippingOptions[0] : null;
    const shipType = ship && String(ship.shippingCostType || "");
    const shipCost = ship && ship.shippingCost ? num(ship.shippingCost.value) : null;
    const qty = row.estimatedAvailabilities && row.estimatedAvailabilities[0] && Number(row.estimatedAvailabilities[0].estimatedAvailableQuantity);
    items.push({
      source: "eBay",
      id: row.itemId ? String(row.itemId) : null,
      legacyId: row.legacyItemId ? String(row.legacyItemId) : null,
      title,
      url: String(row.itemWebUrl).split("?")[0],
      price,
      currency: currency || null,
      image: row.image && /^https:\/\//.test(row.image.imageUrl || "") ? row.image.imageUrl : null,
      sold: null,
      soldText: null,
      freeShipping: shipType.toUpperCase() === "FREE" ? true : (shipCost === 0 ? true : ship ? false : null),
      shippingCost: shipType.toUpperCase() === "FREE" ? 0 : shipCost,
      singleUnit: Number.isFinite(qty) ? qty >= 1 : null,
      kind: "supplier",
    });
  }
  return items;
}

async function searchEbay(query, { env, fetchImpl = fetch, token } = {}) {
  const configured = ebayTokenConfigured(env || {});
  let access = token || null;
  if (!access && !configured.ok) return sourceResult("eBay Browse", "not connected", configured.reason, []);
  if (!access && configured.mint) {
    try {
      const minted = await mintEbayToken(env, fetchImpl);
      if (!minted.token) return sourceResult("eBay Browse", "failed", minted.reason, []);
      access = minted.token;
    } catch (err) {
      return sourceResult("eBay Browse", "failed", `eBay token request failed: ${err.message}`, []);
    }
  }
  if (!access && env.EBAY_APP_TOKEN) access = env.EBAY_APP_TOKEN;
  if (!access) return sourceResult("eBay Browse", "not connected", configured.reason || "No eBay application token.", []);
  const marketplace = env.EBAY_MARKETPLACE_ID || "EBAY_US";
  const url = `${EBAY_API}?q=${encodeURIComponent(query)}&limit=20`;
  let res;
  try {
    res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${access}`, "X-EBAY-C-MARKETPLACE-ID": marketplace, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    return sourceResult("eBay Browse", "failed", `eBay request failed: ${err.message}`, []);
  }
  if (res.status === 401 || res.status === 403) return sourceResult("eBay Browse", "failed", `eBay returned HTTP ${res.status}`, []);
  if (!res.ok) return sourceResult("eBay Browse", "failed", `eBay returned HTTP ${res.status}`, []);
  let data;
  try { data = await res.json(); } catch { return sourceResult("eBay Browse", "failed", "eBay answer could not be read", []); }
  const items = ebayHitsFromBrowse(data);
  return sourceResult("eBay Browse", items.length ? "ok" : "failed", items.length ? `${items.length} active listings` : "eBay returned no priced listings for that search", items);
}

function aliAffiliateConfigured(env) {
  if (env.ALIEXPRESS_APP_KEY && env.ALIEXPRESS_APP_SECRET && env.ALIEXPRESS_TRACKING_ID) return { ok: true };
  return { ok: false, reason: "AliExpress affiliate API is not connected (ALIEXPRESS_APP_KEY, ALIEXPRESS_APP_SECRET, ALIEXPRESS_TRACKING_ID)." };
}

function aliSign(params, secret) {
  const base = Object.keys(params).filter((k) => k !== "sign").sort().map((k) => `${k}${params[k]}`).join("");
  return crypto.createHmac("sha256", secret).update(base, "utf8").digest("hex").toUpperCase();
}

function aliHitsFromAffiliate(body) {
  const list = body && body.aliexpress_affiliate_product_query_response && body.aliexpress_affiliate_product_query_response.resp_result && body.aliexpress_affiliate_product_query_response.resp_result.result && body.aliexpress_affiliate_product_query_response.resp_result.result.products && body.aliexpress_affiliate_product_query_response.resp_result.result.products.product;
  const rows = Array.isArray(list) ? list : list ? [list] : [];
  const items = [];
  for (const row of rows) {
    const title = String(row.product_title || "").replace(/\s+/g, " ").trim();
    const id = row.product_id ? String(row.product_id) : null;
    if (!title || !id) continue;
    const price = num(row.target_sale_price || row.sale_price || row.target_app_sale_price);
    items.push({
      source: "AliExpress",
      id,
      title,
      url: row.product_detail_url || `https://www.aliexpress.com/item/${id}.html`,
      price,
      currency: row.target_sale_price_currency || null,
      image: typeof row.product_main_image_url === "string" && row.product_main_image_url.startsWith("https://") ? row.product_main_image_url : null,
      sold: Number.isFinite(Number(row.lastest_volume)) ? Number(row.lastest_volume) : null,
      soldText: row.lastest_volume != null ? `${row.lastest_volume} sold` : null,
      freeShipping: null,
      shippingCost: null,
      singleUnit: null,
      kind: "supplier",
    });
  }
  return items;
}

async function searchAliAffiliate(query, { env, fetchImpl }) {
  const params = {
    app_key: env.ALIEXPRESS_APP_KEY,
    timestamp: String(Date.now()),
    sign_method: "sha256",
    method: "aliexpress.affiliate.product.query",
    keywords: query,
    tracking_id: env.ALIEXPRESS_TRACKING_ID,
    target_currency: "USD",
    target_language: "EN",
    page_size: "20",
  };
  params.sign = aliSign(params, env.ALIEXPRESS_APP_SECRET);
  const res = await fetchImpl(ALI_API, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) return sourceResult("AliExpress affiliate", "failed", `AliExpress affiliate API returned HTTP ${res.status}`, []);
  const body = await res.json();
  const items = aliHitsFromAffiliate(body);
  if (!items.length) return sourceResult("AliExpress affiliate", "failed", "AliExpress affiliate API returned no products", []);
  return sourceResult("AliExpress affiliate", "ok", `${items.length} products`, items);
}

async function searchAliPublic(query, { polite }) {
  const slug = String(query || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!slug) return sourceResult("AliExpress public search", "failed", "empty query", []);
  const url = `https://www.aliexpress.com/w/wholesale-${slug}.html`;
  const page = await polite.fetch(url);
  if (!page.ok) return sourceResult("AliExpress public search", "failed", page.reason, []);
  const parsed = ali.parseSearch(page.text).map((hit) => ({
    source: "AliExpress",
    id: hit.id,
    title: hit.title,
    url: hit.url,
    price: num(hit.price),
    currency: null,
    image: typeof hit.image === "string" && hit.image.startsWith("https://") ? hit.image : null,
    sold: Number.isFinite(hit.sold) ? hit.sold : null,
    soldText: hit.soldText || null,
    freeShipping: hit.freeShipping === true ? true : null,
    shippingCost: null,
    singleUnit: null,
    kind: "supplier",
  }));
  if (!parsed.length) return sourceResult("AliExpress public search", "failed", "AliExpress page had no products", []);
  return sourceResult("AliExpress public search", "ok", `${parsed.length} products`, parsed);
}

async function searchAliExpress(query, deps) {
  const reports = [];
  const affiliate = aliAffiliateConfigured(deps.env || {});
  if (!affiliate.ok) reports.push(sourceResult("AliExpress affiliate", "not connected", affiliate.reason, []));
  else {
    try { reports.push(await searchAliAffiliate(query, deps)); }
    catch (err) { reports.push(sourceResult("AliExpress affiliate", "failed", `AliExpress affiliate API failed: ${err.message}`, [])); }
  }
  if (!reports.some((row) => row.status === "ok")) reports.push(await searchAliPublic(query, deps));
  return reports;
}

function walmartConfigured(env) {
  if (env.WALMART_SEARCH_ENDPOINT && env.WALMART_API_KEY) return { ok: true, mode: "endpoint" };
  if (env.WALMART_CONSUMER_ID && env.WALMART_PRIVATE_KEY) return { ok: true, mode: "affiliate" };
  if (env.WALMART_API_KEY || env.WALMART_CONSUMER_ID) {
    return { ok: false, reason: "A Walmart key name is set, but there is no signed affiliate key (WALMART_CONSUMER_ID + WALMART_PRIVATE_KEY) and no WALMART_SEARCH_ENDPOINT. Walmart has no keyless product search." };
  }
  return { ok: false, reason: "Walmart is not connected. There is no keyless Walmart product API. Set WALMART_CONSUMER_ID and WALMART_PRIVATE_KEY, or WALMART_API_KEY with WALMART_SEARCH_ENDPOINT." };
}

function walmartHits(body) {
  const rows = (body && (body.items || body.products || (body.data && body.data.items))) || [];
  const list = Array.isArray(rows) ? rows : [];
  const items = [];
  for (const row of list) {
    const title = String(row.name || row.title || "").replace(/\s+/g, " ").trim();
    const id = row.itemId || row.item_id || row.usItemId;
    if (!title || !id) continue;
    const price = num(row.salePrice || row.price || (row.priceInfo && row.priceInfo.currentPrice && row.priceInfo.currentPrice.price));
    const image = row.largeImage || row.thumbnailImage || (row.imageInfo && row.imageInfo.thumbnailUrl) || null;
    items.push({
      source: "Walmart",
      id: String(id),
      title,
      url: row.productUrl || row.productTrackingUrl || row.canonicalUrl || `https://www.walmart.com/ip/${id}`,
      price,
      currency: "USD",
      image: typeof image === "string" && image.startsWith("https://") ? image : null,
      sold: null,
      freeShipping: row.standardShipRate === 0 ? true : null,
      shippingCost: num(row.standardShipRate),
      singleUnit: null,
      kind: "supplier",
    });
  }
  return items;
}

async function searchWalmart(query, { env, fetchImpl = fetch }) {
  const configured = walmartConfigured(env || {});
  if (!configured.ok) return sourceResult("Walmart", "not connected", configured.reason, []);
  try {
    let res;
    if (configured.mode === "endpoint") {
      const url = new URL(env.WALMART_SEARCH_ENDPOINT);
      if (!url.searchParams.get("query") && !url.searchParams.get("q")) url.searchParams.set("query", query);
      res = await fetchImpl(url.toString(), {
        headers: { Accept: "application/json", "WM_SEC.KEY": env.WALMART_API_KEY },
        signal: AbortSignal.timeout(15000),
      });
    } else {
      const timestamp = String(Date.now());
      const keyVersion = env.WALMART_KEY_VERSION || "1";
      const signed = `${env.WALMART_CONSUMER_ID}\n${timestamp}\n${keyVersion}\n`;
      const privateKey = String(env.WALMART_PRIVATE_KEY).replace(/\\n/g, "\n");
      const signature = crypto.createSign("RSA-SHA256").update(signed).sign(privateKey, "base64");
      const url = `${WALMART_AFFILIATE_SEARCH}?query=${encodeURIComponent(query)}`;
      res = await fetchImpl(url, {
        headers: {
          Accept: "application/json",
          "WM_CONSUMER.ID": env.WALMART_CONSUMER_ID,
          "WM_CONSUMER.INTIMESTAMP": timestamp,
          "WM_SEC.KEY_VERSION": keyVersion,
          "WM_SEC.AUTH_SIGNATURE": signature,
          "WM_QOS.CORRELATION_ID": crypto.randomUUID(),
        },
        signal: AbortSignal.timeout(15000),
      });
    }
    if (!res.ok) return sourceResult("Walmart", "failed", `Walmart returned HTTP ${res.status}`, []);
    const items = walmartHits(await res.json());
    return sourceResult("Walmart", items.length ? "ok" : "failed", items.length ? `${items.length} products` : "Walmart returned no products", items);
  } catch (err) {
    return sourceResult("Walmart", "failed", `Walmart request failed: ${err.message}`, []);
  }
}

function amazonConfigured(env) {
  const secret = env.AMAZON_SECRET_ACCESS_KEY || env.AMAZON_SECRET_KEY;
  const tag = env.AMAZON_PARTNER_TAG || env.AMAZON_ASSOCIATE_TAG;
  if (env.AMAZON_ACCESS_KEY_ID && secret && tag) return { ok: true, secret, tag };
  return { ok: false, reason: "Amazon PA-API is not connected. It runs only when AMAZON_ACCESS_KEY_ID, AMAZON_SECRET_ACCESS_KEY, and AMAZON_PARTNER_TAG are all set." };
}

function paapiSign({ accessKey, secret, amzDate, payload, target, path = "/paapi5/searchitems" }) {
  const dateStamp = amzDate.slice(0, 8);
  const region = "us-east-1";
  const service = "ProductAdvertisingAPI";
  const canonicalHeaders = `content-encoding:amz-1.0\ncontent-type:application/json; charset=utf-8\nhost:${AMAZON_HOST}\nx-amz-date:${amzDate}\nx-amz-target:${target}\n`;
  const signedHeaders = "content-encoding;content-type;host;x-amz-date;x-amz-target";
  const payloadHash = crypto.createHash("sha256").update(payload, "utf8").digest("hex");
  const canonical = ["POST", path, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, crypto.createHash("sha256").update(canonical, "utf8").digest("hex")].join("\n");
  const hmac = (key, data) => crypto.createHmac("sha256", key).update(data, "utf8").digest();
  const signing = hmac(hmac(hmac(hmac(`AWS4${secret}`, dateStamp), region), service), "aws4_request");
  const signature = crypto.createHmac("sha256", signing).update(stringToSign, "utf8").digest("hex");
  return `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
}

function amazonHits(body) {
  const rows = body && body.SearchResult && Array.isArray(body.SearchResult.Items) ? body.SearchResult.Items : [];
  const items = [];
  for (const row of rows) {
    const title = row.ItemInfo && row.ItemInfo.Title && row.ItemInfo.Title.DisplayValue;
    if (!title || !row.ASIN) continue;
    const listing = row.Offers && row.Offers.Listings && row.Offers.Listings[0];
    const price = listing && listing.Price ? num(listing.Price.Amount) : null;
    const minQty = listing && listing.Availability && Number(listing.Availability.MinOrderQuantity);
    const image = row.Images && row.Images.Primary && row.Images.Primary.Large && row.Images.Primary.Large.URL;
    items.push({
      source: "Amazon",
      id: String(row.ASIN),
      title: String(title).replace(/\s+/g, " ").trim(),
      url: row.DetailPageURL || `https://www.amazon.com/dp/${row.ASIN}`,
      price,
      currency: listing && listing.Price ? listing.Price.Currency : null,
      image: typeof image === "string" && image.startsWith("https://") ? image : null,
      sold: null,
      freeShipping: null,
      shippingNote: listing && listing.DeliveryInfo && listing.DeliveryInfo.IsFreeShippingEligible === true ? "Free-shipping eligible; exact shipping depends on checkout and is unknown." : "Exact shipping was not returned by the API.",
      shippingCost: null,
      singleUnit: Number.isFinite(minQty) ? minQty <= 1 : null,
      kind: "supplier",
    });
  }
  return items;
}

async function searchAmazon(query, { env, fetchImpl = fetch, now = () => new Date() }) {
  const configured = amazonConfigured(env || {});
  if (!configured.ok) return sourceResult("Amazon PA-API", "not connected", configured.reason, []);
  const payload = JSON.stringify({
    Keywords: query,
    Resources: [
      "ItemInfo.Title",
      "Images.Primary.Large",
      "Offers.Listings.Price",
      "Offers.Listings.DeliveryInfo.IsFreeShippingEligible",
      "Offers.Listings.Availability.MinOrderQuantity",
    ],
    PartnerTag: configured.tag,
    PartnerType: "Associates",
    Marketplace: "www.amazon.com",
    ItemCount: 10,
  });
  const amzDate = now().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const target = "com.amazon.paapi5.v1.ProductAdvertisingAPIv1.SearchItems";
  try {
    const res = await fetchImpl(`https://${AMAZON_HOST}/paapi5/searchitems`, {
      method: "POST",
      headers: {
        "content-encoding": "amz-1.0",
        "content-type": "application/json; charset=utf-8",
        host: AMAZON_HOST,
        "x-amz-date": amzDate,
        "x-amz-target": target,
        Authorization: paapiSign({ accessKey: env.AMAZON_ACCESS_KEY_ID, secret: configured.secret, amzDate, payload, target }),
      },
      body: payload,
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return sourceResult("Amazon PA-API", "failed", `Amazon PA-API returned HTTP ${res.status}`, []);
    const items = amazonHits(await res.json());
    return sourceResult("Amazon PA-API", items.length ? "ok" : "failed", items.length ? `${items.length} products` : "Amazon PA-API returned no products", items);
  } catch (err) {
    return sourceResult("Amazon PA-API", "failed", `Amazon PA-API request failed: ${err.message}`, []);
  }
}

function tiktokConfigured(env) {
  if (env.TIKTOK_SHOP_APP_KEY && env.TIKTOK_SHOP_APP_SECRET && (env.TIKTOK_SHOP_ACCESS_TOKEN || env.TIKTOK_SHOP_SELLER_ACCESS_TOKEN) && (env.TIKTOK_SHOP_SHOP_CIPHER || env.TIKTOK_SHOP_CIPHER)) {
    return { ok: true };
  }
  return { ok: false, reason: "TikTok Shop is not connected. Product search needs TIKTOK_SHOP_APP_KEY, TIKTOK_SHOP_APP_SECRET, a seller access token, and a shop cipher." };
}

async function searchTikTok(query, { env, fetchImpl = fetch }) {
  const configured = tiktokConfigured(env || {});
  if (!configured.ok) return sourceResult("TikTok Shop", "not connected", configured.reason, []);
  const { TikTokShopConnector } = require("../channels/TikTokShopConnector");
  const token = env.TIKTOK_SHOP_ACCESS_TOKEN || env.TIKTOK_SHOP_SELLER_ACCESS_TOKEN;
  const cipher = env.TIKTOK_SHOP_SHOP_CIPHER || env.TIKTOK_SHOP_CIPHER;
  const previous = {
    key: process.env.TIKTOK_SHOP_APP_KEY,
    secret: process.env.TIKTOK_SHOP_APP_SECRET,
  };
  process.env.TIKTOK_SHOP_APP_KEY = env.TIKTOK_SHOP_APP_KEY;
  process.env.TIKTOK_SHOP_APP_SECRET = env.TIKTOK_SHOP_APP_SECRET;
  const originalFetch = global.fetch;
  global.fetch = fetchImpl;
  try {
    const data = await TikTokShopConnector._call("POST", "/product/202309/products/search", {
      accessToken: token,
      query: { shop_cipher: cipher, page_size: 10 },
      json: { status: "ALL", page_size: 10 },
      errorCode: "product_search_failed",
    });
    const rows = (data && (data.products || data.product_list)) || [];
    const items = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const title = String(row.title || row.product_name || "").replace(/\s+/g, " ").trim();
      const id = row.id || row.product_id;
      if (!title || !id) continue;
      const sku = Array.isArray(row.skus) ? row.skus[0] : null;
      const price = num(sku && (sku.price && (sku.price.sale_price || sku.price.tax_exclusive_price)));
      items.push({
        source: "TikTok Shop",
        id: String(id),
        title,
        url: `https://shop.tiktok.com/view/product/${id}`,
        price,
        currency: sku && sku.price ? sku.price.currency || null : null,
        image: null,
        sold: null,
        freeShipping: null,
        shippingCost: null,
        singleUnit: null,
        kind: "supplier",
        note: "Product on the connected TikTok Shop. This is not a public supplier catalog.",
      });
    }
    return sourceResult("TikTok Shop", items.length ? "ok" : "failed", items.length ? `${items.length} products on the connected shop` : "TikTok Shop returned no products", items);
  } catch (err) {
    return sourceResult("TikTok Shop", "failed", err.message || "TikTok Shop product search failed", []);
  } finally {
    global.fetch = originalFetch;
    if (previous.key === undefined) delete process.env.TIKTOK_SHOP_APP_KEY;
    else process.env.TIKTOK_SHOP_APP_KEY = previous.key;
    if (previous.secret === undefined) delete process.env.TIKTOK_SHOP_APP_SECRET;
    else process.env.TIKTOK_SHOP_APP_SECRET = previous.secret;
  }
}

async function searchWeb(query, { env, fetchImpl = fetch }) {
  const key = env.FIRECRAWL_API_KEY;
  const attempts = [];
  if (env.SCRAPER_URL) attempts.push({ name: "local scraper", url: env.SCRAPER_URL, key: env.SCRAPER_API_KEY || "" });
  if (key) attempts.push({ name: "Firecrawl", url: "https://api.firecrawl.dev", key });
  if (!attempts.length) return sourceResult("Web search", "not connected", "No FIRECRAWL_API_KEY and no SCRAPER_URL. Web search was not called.", []);
  let last = "no scraper responded";
  for (const attempt of attempts) {
    try {
      const res = await fetchImpl(`${attempt.url.replace(/\/+$/, "")}/v1/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(attempt.key ? { Authorization: `Bearer ${attempt.key}` } : {}) },
        body: JSON.stringify({ query: String(query).slice(0, 200), limit: 5 }),
        signal: AbortSignal.timeout(12000),
      });
      if (!res.ok) { last = `${attempt.name} returned HTTP ${res.status}`; continue; }
      const body = await res.json();
      const web = Array.isArray(body?.data?.web) ? body.data.web : Array.isArray(body?.data) ? body.data : [];
      const items = web.map((row) => ({
        source: "Web",
        id: null,
        title: String(row.title || "").replace(/\s+/g, " ").trim(),
        url: typeof row.url === "string" ? row.url : "",
        price: null,
        image: null,
        sold: null,
        freeShipping: null,
        shippingCost: null,
        singleUnit: null,
        kind: "mention",
      })).filter((row) => row.title && /^https:\/\//.test(row.url));
      if (items.length) return sourceResult("Web search", "ok", `${items.length} pages from ${attempt.name}. Prices are not taken from search snippets.`, items);
      last = `${attempt.name} returned no pages`;
    } catch (err) {
      last = `${attempt.name} failed: ${err.message}`;
    }
  }
  const connected = Boolean(key || env.SCRAPER_URL);
  return sourceResult("Web search", connected ? "failed" : "not connected", last, []);
}

async function searchSoldComps(query, { env, fetchImpl = fetch }) {
  const base = env.SCRAPER_URL;
  if (!base) return { ok: false, status: "not connected", reason: "SCRAPER_URL is not set, so sold comps were not looked up.", count: null, prices: [] };
  try {
    const res = await fetchImpl(`${base.replace(/\/+$/, "")}/v1/price`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(env.SCRAPER_API_KEY ? { Authorization: `Bearer ${env.SCRAPER_API_KEY}` } : {}) },
      body: JSON.stringify({ query: String(query).slice(0, 200) }),
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return { ok: false, status: "failed", reason: `Sold-comp lookup returned HTTP ${res.status}`, count: null, prices: [] };
    const body = await res.json();
    const count = Number(body && body.count);
    const median = num(body && body.median);
    if (!Number.isFinite(count) || count <= 0 || !median) return { ok: false, status: "failed", reason: "Sold-comp lookup returned no prices", count: null, prices: [] };
    return { ok: true, status: "ok", count, prices: [median], reason: `${count} sold comps, median ${median}` };
  } catch (err) {
    return { ok: false, status: "failed", reason: `Sold-comp lookup failed: ${err.message}`, count: null, prices: [] };
  }
}

function searchPhrase(query) {
  const generic = genericQuery(query);
  return (generic.query || String(query || "")).trim();
}

async function ebayAccess(env, fetchImpl, token) {
  if (token) return { token };
  if (env.EBAY_APP_TOKEN) return { token: env.EBAY_APP_TOKEN };
  const configured = ebayTokenConfigured(env || {});
  if (!configured.ok) return { token: null, status: "not connected", reason: configured.reason };
  if (!configured.mint) return { token: null, status: "not connected", reason: configured.reason || "eBay is not connected." };
  try {
    const minted = await mintEbayToken(env, fetchImpl);
    if (!minted.token) return { token: null, status: "failed", reason: minted.reason };
    return { token: minted.token };
  } catch (err) {
    return { token: null, status: "failed", reason: `eBay token request failed: ${err.message}` };
  }
}

/** Official Browse API item. Does not scrape ebay.com. */
async function readEbayItem(legacyId, { env, fetchImpl = fetch, token } = {}) {
  const access = await ebayAccess(env || {}, fetchImpl, token);
  if (!access.token) return { ok: false, status: access.status || "not connected", reason: access.reason || "eBay is not connected." };
  const url = `https://api.ebay.com/buy/browse/v1/item/get_item_by_legacy_id?legacy_item_id=${encodeURIComponent(legacyId)}`;
  let res;
  try {
    res = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${access.token}`, "X-EBAY-C-MARKETPLACE-ID": (env && env.EBAY_MARKETPLACE_ID) || "EBAY_US", Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    return { ok: false, status: "failed", reason: `eBay item request failed: ${err.message}` };
  }
  if (!res.ok) return { ok: false, status: "failed", reason: `eBay item returned HTTP ${res.status}` };
  let data;
  try { data = await res.json(); } catch { return { ok: false, status: "failed", reason: "eBay item answer could not be read" }; }
  const [hit] = ebayHitsFromBrowse({ itemSummaries: [data] });
  if (!hit) return { ok: false, status: "failed", reason: "eBay item had no title" };
  return { ok: true, status: "ok", offer: hit };
}

module.exports = {
  searchEbay,
  searchAliExpress,
  searchWalmart,
  searchAmazon,
  searchTikTok,
  searchWeb,
  searchSoldComps,
  ebayHitsFromBrowse,
  aliHitsFromAffiliate,
  amazonHits,
  walmartHits,
  searchPhrase,
  readEbayItem,
  ebayAccess,
  ebayTokenConfigured,
  walmartConfigured,
  amazonConfigured,
  tiktokConfigured,
  aliAffiliateConfigured,
};
