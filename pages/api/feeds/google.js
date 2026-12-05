// GET /api/feeds/google
// Google Merchant Center CSV from live inventory. Owner session, or ?token=
// matching CATALOG_FEED_TOKEN. The token is never echoed.
// ?report=1 returns JSON instead of CSV. Nothing is posted or listed.

const crypto = require("crypto");
const { loadEnvConfig } = require("@next/env");
const { requireOwnerSession } = require("../../../lib/requireSession");
const { listCampaignProducts } = require("../../../lib/supabaseInventory");
const { buildGoogleMerchantFeed } = require("../../../lib/googleMerchantFeed");
const { partitionCatalog, storeOrigin, productPageUrl } = require("../../../lib/catalogItems");

const BRAND = "Jardins Outpost";

function tokenOk(given, expected) {
  if (typeof given !== "string" || !expected) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function authorize(req, res) {
  loadEnvConfig(process.cwd());
  const given = typeof req.query.token === "string" ? req.query.token : "";
  if (given) {
    const expected = process.env.CATALOG_FEED_TOKEN;
    if (!expected) {
      res.status(503).json({ ok: false, error: "Feed token is not set on the server" });
      return null;
    }
    if (!tokenOk(given, expected)) {
      res.status(401).json({ ok: false, error: "Unauthorized" });
      return null;
    }
    if (!process.env.PLATFORM_OWNER_TENANT_ID) {
      res.status(503).json({ ok: false, error: "Platform owner is not configured" });
      return null;
    }
    return { tenantId: process.env.PLATFORM_OWNER_TENANT_ID };
  }
  return requireOwnerSession(req, res);
}

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await authorize(req, res);
  if (!session) return;
  try {
    const rows = await listCampaignProducts(session.tenantId);
    const parted = partitionCatalog(rows);
    const origin = storeOrigin();
    const built = buildGoogleMerchantFeed(parted.products, {
      productUrl: (product) => productPageUrl(product, origin),
      brand: BRAND,
    });
    const skipped = [...parted.skipped, ...built.skipped];
    if (req.query.report === "1") {
      return res.status(200).json({
        ok: true,
        feed: "google",
        included: built.included,
        omittedInactive: parted.omittedInactive,
        skipped,
        csv: built.csv,
      });
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Feed-Included", String(built.included));
    res.setHeader("X-Feed-Skipped", String(skipped.length));
    return res.status(200).send(built.csv);
  } catch (err) {
    console.error("[api/feeds/google]", err.message);
    return res.status(err.statusCode || 500).json({ ok: false, error: "The Google feed could not be built" });
  }
}
