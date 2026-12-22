// lib/dropship/load.js
// Loads one supplier product for import or a price check. eBay is read
// through the Browse API. Other suppliers use their API when credentials
// exist, then one polite page fetch. A missing name is a failure.

const { createPoliteMonitor } = require("./polite");
const { productFromHtml } = require("./htmlProduct");
const { readEbayItem, amazonConfigured } = require("./sources");
const crypto = require("crypto");

const AMAZON_HOST = "webservices.amazon.com";

function refUrl(ref) {
  if (ref.url) return ref.url;
  if (!ref.id) return null;
  if (ref.supplier === "AliExpress") return `https://www.aliexpress.com/item/${ref.id}.html`;
  if (ref.supplier === "Amazon") return `https://www.amazon.com/dp/${ref.id}`;
  if (ref.supplier === "Walmart") return `https://www.walmart.com/ip/${ref.id}`;
  if (ref.supplier === "eBay") return `https://www.ebay.com/itm/${ref.id}`;
  if (ref.supplier === "TikTok Shop") return `https://shop.tiktok.com/view/product/${ref.id}`;
  return null;
}

function offerFromParsed(ref, parsed) {
  return {
    supplier: ref.supplier,
    id: ref.id || parsed.sku || null,
    title: parsed.title,
    url: ref.url || parsed.url || refUrl(ref),
    price: parsed.price,
    currency: parsed.currency,
    images: parsed.images || [],
    image: (parsed.images && parsed.images[0]) || null,
    variants: parsed.variants || [],
    stockState: parsed.stockState || null,
    singleUnit: parsed.singleUnit,
    freeShipping: parsed.freeShipping,
    shippingCost: parsed.shippingCost,
  };
}

async function readAmazonItem(asin, { env, fetchImpl, now = () => new Date() }) {
  const configured = amazonConfigured(env || {});
  if (!configured.ok) return { ok: false, status: "not connected", reason: configured.reason };
  const path = "/paapi5/getitems";
  const target = "com.amazon.paapi5.v1.ProductAdvertisingAPIv1.GetItems";
  const payload = JSON.stringify({
    ItemIds: [asin],
    Resources: [
      "ItemInfo.Title",
      "Images.Primary.Large",
      "Images.Variants.Large",
      "Offers.Listings.Price",
      "Offers.Listings.DeliveryInfo.IsFreeShippingEligible",
      "Offers.Listings.Availability.Type",
      "Offers.Listings.Availability.MinOrderQuantity",
    ],
    PartnerTag: configured.tag,
    PartnerType: "Associates",
    Marketplace: "www.amazon.com",
  });
  const amzDate = now().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const dateStamp = amzDate.slice(0, 8);
  const canonicalHeaders = `content-encoding:amz-1.0\ncontent-type:application/json; charset=utf-8\nhost:${AMAZON_HOST}\nx-amz-date:${amzDate}\nx-amz-target:${target}\n`;
  const signedHeaders = "content-encoding;content-type;host;x-amz-date;x-amz-target";
  const payloadHash = crypto.createHash("sha256").update(payload, "utf8").digest("hex");
  const canonical = ["POST", path, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const scope = `${dateStamp}/us-east-1/ProductAdvertisingAPI/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, crypto.createHash("sha256").update(canonical, "utf8").digest("hex")].join("\n");
  const hmac = (key, data) => crypto.createHmac("sha256", key).update(data, "utf8").digest();
  const signing = hmac(hmac(hmac(hmac(`AWS4${configured.secret}`, dateStamp), "us-east-1"), "ProductAdvertisingAPI"), "aws4_request");
  const signature = crypto.createHmac("sha256", signing).update(stringToSign, "utf8").digest("hex");
  const res = await fetchImpl(`https://${AMAZON_HOST}${path}`, {
    method: "POST",
    headers: {
      "content-encoding": "amz-1.0",
      "content-type": "application/json; charset=utf-8",
      host: AMAZON_HOST,
      "x-amz-date": amzDate,
      "x-amz-target": target,
      Authorization: `AWS4-HMAC-SHA256 Credential=${env.AMAZON_ACCESS_KEY_ID}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body: payload,
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) return { ok: false, status: "failed", reason: `Amazon PA-API returned HTTP ${res.status}` };
  const body = await res.json();
  const row = body && body.ItemsResult && Array.isArray(body.ItemsResult.Items) ? body.ItemsResult.Items[0] : null;
  const title = row && row.ItemInfo && row.ItemInfo.Title && row.ItemInfo.Title.DisplayValue;
  if (!row || !title) return { ok: false, status: "failed", reason: "Amazon PA-API returned no product name" };
  const listing = row.Offers && row.Offers.Listings && row.Offers.Listings[0];
  const amount = listing && listing.Price ? Number(listing.Price.Amount) : null;
  const images = [];
  const primary = row.Images && row.Images.Primary && row.Images.Primary.Large && row.Images.Primary.Large.URL;
  if (typeof primary === "string" && primary.startsWith("https://")) images.push(primary);
  for (const variant of (row.Images && row.Images.Variants) || []) {
    const url = variant && variant.Large && variant.Large.URL;
    if (typeof url === "string" && url.startsWith("https://") && !images.includes(url)) images.push(url);
  }
  const minQty = listing && listing.Availability ? Number(listing.Availability.MinOrderQuantity) : null;
  const availability = listing && listing.Availability && listing.Availability.Type;
  return {
    ok: true,
    status: "ok",
    offer: {
      supplier: "Amazon",
      id: row.ASIN || asin,
      title: String(title).replace(/\s+/g, " ").trim(),
      url: row.DetailPageURL || `https://www.amazon.com/dp/${asin}`,
      price: Number.isFinite(amount) && amount > 0 ? Math.round(amount * 100) / 100 : null,
      currency: listing && listing.Price ? listing.Price.Currency : null,
      images,
      variants: [],
      stockState: /OUT_OF_STOCK/i.test(String(availability || "")) ? "out_of_stock" : (/IN_STOCK|NOW/i.test(String(availability || "")) ? "in_stock" : null),
      singleUnit: Number.isFinite(minQty) ? minQty <= 1 : null,
      freeShipping: listing && listing.DeliveryInfo && typeof listing.DeliveryInfo.IsFreeShippingEligible === "boolean" ? listing.DeliveryInfo.IsFreeShippingEligible : null,
    },
  };
}

async function readHtmlOffer(ref, polite) {
  const url = refUrl(ref);
  if (!url) return { ok: false, status: "failed", reason: "That reference has no product URL" };
  if (ref.supplier === "eBay") return { ok: false, status: "not connected", reason: "eBay pages are not scraped. Connect the eBay Browse API." };
  const page = await polite.fetch(url);
  if (!page.ok) return { ok: false, status: page.status || "failed", reason: page.reason || "The supplier page could not be read" };
  const parsed = productFromHtml(page.text, page.finalUrl || url);
  if (!parsed.ok) return { ok: false, status: "failed", reason: parsed.reason };
  return { ok: true, status: "ok", offer: offerFromParsed(ref, parsed) };
}

async function loadSupplierOffer(ref, { env = process.env, fetchImpl = fetch, polite } = {}) {
  const monitor = polite || createPoliteMonitor();
  if (ref.supplier === "eBay") {
    if (!ref.id) return { ok: false, status: "failed", reason: "That eBay link has no item id" };
    const read = await readEbayItem(ref.id, { env, fetchImpl });
    if (!read.ok) return read;
    return { ok: true, status: "ok", offer: { ...read.offer, supplier: "eBay", images: read.offer.image ? [read.offer.image] : [], variants: [] } };
  }
  if (ref.supplier === "Amazon" && ref.id && amazonConfigured(env).ok) {
    try {
      const read = await readAmazonItem(ref.id, { env, fetchImpl });
      if (read.ok) return read;
      const page = await readHtmlOffer(ref, monitor);
      if (page.ok) return page;
      return read;
    } catch (err) {
      return { ok: false, status: "failed", reason: `Amazon request failed: ${err.message}` };
    }
  }
  return readHtmlOffer(ref, monitor);
}

module.exports = { loadSupplierOffer, refUrl, readAmazonItem };
