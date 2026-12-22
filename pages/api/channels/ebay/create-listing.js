// POST /api/channels/ebay/create-listing
// body: { product, policies, dryRun?, confirm?, sandbox? }              — one product, as before
// body: { group, policies, dryRun?, confirm? }                          — a GROUP listing (new)
//
// Single product: proxies to EbayConnector.createListing() (Sell Inventory API), exactly as
// before. This route holds no eBay listing logic of its own.
//
// Group: several inventory items become ONE eBay listing — each item a buyer-selectable
// choice with its own photo, price and stock count ("choices"), or everything together as
// one lot at one price ("lot"). The payload and the eBay calls live in
// lib/channels/ebayGroupListing.js, driven by the same connector, the same tenant token
// and the same gates.
//
//   dryRun (default true)  → builds the full preview locally. Nothing is posted, nothing
//                            is written; only the members' current stock is READ so the
//                            preview shows real quantities and which old listings would go.
//   confirm "PUBLISH_LIVE" → required for anything real, in addition to dryRun:false.
//
// After a live post the products are linked to the new listing id (and given their eBay
// baseline) BEFORE the members' old listings are ended — so a failed link can never leave
// stock pointing at a listing that is already gone. If the shared-id write is rejected
// (migration 202612010001_group_listings.sql not applied yet), the new listing is ended
// again and the error says exactly that: nothing is left half-done.

const { EbayConnector } = require("../../../../lib/channels/apiConnectors");
const groupListing = require("../../../../lib/channels/ebayGroupListing");
const { MultiPlatformPoster } = require("../../../../lib/multiPlatformPoster");
const { requireSession } = require("../../../../lib/requireSession");
const { assertListable } = require("../../../../lib/listingGuards");
const { gateTrialAction, recordTrialAction } = require("../../../../lib/trial/trialGate");
const { ensurePublicUrl } = require("../../../../lib/supabaseStorage");

const connector = new EbayConnector();

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

function supabaseHeaders() {
  return {
    apikey: SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
    "Content-Type": "application/json",
  };
}

const inFilter = (column, values) =>
  `${column}=${encodeURIComponent(`in.(${values.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")})`)}`;

/** The members' real inventory rows, one query. Unknown SKUs are a 404, never silently skipped. */
async function loadMembers(tenantId, skus) {
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/products?${inFilter("sku", skus)}&${inFilter("tenant_id", [tenantId])}&select=id,sku,quantity,status,ebay_listing_id,listing_config&limit=500`,
    { headers: supabaseHeaders() }
  );
  if (!res.ok) {
    const detail = await res.text();
    throw Object.assign(new Error(`inventory lookup failed (${res.status}): ${detail.slice(0, 160)}`), { statusCode: 502, code: "inventory_unavailable" });
  }
  const rows = await res.json();
  const bySku = new Map(rows.map((r) => [r.sku, r]));
  const missing = skus.filter((sku) => !bySku.has(sku));
  if (missing.length) {
    throw Object.assign(new Error(`unknown SKU${missing.length > 1 ? "s" : ""}: ${missing.join(", ")}`), { statusCode: 404, code: "unknown_sku" });
  }
  return bySku;
}

/** Writes one column patch for every member. `sql` is the query part after /rest/v1/products. */
async function patchProducts(query, body) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/products?${query}`, {
    method: "PATCH",
    headers: { ...supabaseHeaders(), Prefer: "return=minimal" },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw Object.assign(new Error(detail.slice(0, 300)), { status: res.status });
  }
}

async function handleGroup(req, res, dryRun, confirm) {
  // A group preview reads the members' real stock, so a session is required even for a
  // dry run: every query is tenant-scoped and the tenant comes from the session only.
  const session = await requireSession(req, res);
  if (!session) return;
  if (!SUPABASE_URL || !SERVICE_ROLE_KEY) {
    return res.status(503).json({ ok: false, error: "Supabase not configured" });
  }

  const { group, policies } = req.body || {};
  const skus = Array.isArray(group?.items) ? group.items.map((i) => String(i?.sku || "").trim()).filter(Boolean) : [];
  if (!group || skus.length !== (group.items || []).length || !skus.length) {
    return res.status(400).json({ ok: false, code: "missing_fields", error: "group.items with one SKU per item is required." });
  }

  // Which sites take this group. eBay is always part of the flow (its group listing is the
  // master the stock engine counts against); the others go through MultiPlatformPoster, which
  // follows the support table: ONE listing with the options on Etsy/TikTok Shop/Whatnot, one
  // listing per option on Depop/Bonanza/Amazon/Facebook/Instagram/WooCommerce.
  const platforms = Array.isArray(req.body.platforms) && req.body.platforms.length
    ? [...new Set(req.body.platforms.map(String))]
    : ["ebay"];
  const extraPlatforms = platforms.filter((p) => p !== "ebay");
  const platformResults = {}; // per-site result, same shape in preview and live
  const platformRefs = {}; // sku -> {platform: {listing_id}} recorded on the rows when live

  try {
    const members = await loadMembers(session.tenantId, skus);
    const items = await Promise.all(
      group.items.map(async (item) => {
        const row = members.get(String(item.sku).trim());
        return {
          ...item,
          sku: String(item.sku).trim(),
          image_url: item.image_url ? await ensurePublicUrl(String(item.image_url)) : "",
          image_urls: Array.isArray(item.image_urls) ? await Promise.all(item.image_urls.map((url) => ensurePublicUrl(String(url)))) : (item.image_url ? [await ensurePublicUrl(String(item.image_url))] : []),
          existing_quantity: row.quantity,
          existing_status: row.status,
          existing_listing_id: row.ebay_listing_id || null,
        };
      })
    );
    // A member that ALREADY sits in another group listing (its listing id shared with other
    // products) is refused by the validator. One cheap read of the candidates tells us which.
    const candidateIds = [...new Set(items.map((i) => i.existing_listing_id).filter(Boolean))];
    if (candidateIds.length) {
      const shared = await fetch(
        `${SUPABASE_URL}/rest/v1/products?${inFilter("ebay_listing_id", candidateIds)}&${inFilter("tenant_id", [session.tenantId])}&select=sku,ebay_listing_id&limit=500`,
        { headers: supabaseHeaders() }
      );
      if (shared.ok) {
        const rows = await shared.json();
        const membersPerListing = new Map();
        for (const r of rows) {
          const id = String(r.ebay_listing_id);
          membersPerListing.set(id, (membersPerListing.get(id) || 0) + 1);
        }
        for (const i of items) {
          const id = i.existing_listing_id ? String(i.existing_listing_id) : null;
          if (id && (membersPerListing.get(id) || 0) > 1) i.existing_group_mode = "in-group";
        }
      }
    }

    const groupWithStock = { ...group, items };
    const check = groupListing.validateGroup(groupWithStock);
    if (!check.ok) {
      return res.status(400).json({ ok: false, code: "invalid_group", error: check.errors.join("; "), errors: check.errors });
    }

    const result = await connector.createGroupListing(groupWithStock, policies || {}, {
      dryRun,
      confirm,
      tenantId: session.tenantId,
    });
    if (dryRun || !result.published) {
      // Preview every other selected site too — zero network per connector, same OK gate.
      if (extraPlatforms.length) {
        const poster = new MultiPlatformPoster();
        Object.assign(platformResults, await poster.postGroupToPlatforms(session.tenantId, groupWithStock, extraPlatforms, { live: false }));
        platformResults.ebay = {
          success: false,
          dryRun: true,
          note: "eBay dry run — the group was planned, nothing was posted.",
          plan: result.plan,
        };
        return res.status(200).json({ ...result, platforms: platformResults });
      }
      return res.status(200).json(result);
    }

    // ── Live: link first, end old listings last ──────────────────────────
    const listingId = String(result.listingId);
    const skusInGroup = check.normalized.items.map((i) => i.sku);
    const linked = [];
    const linkErrors = [];
    try {
      // One statement for every member: either all of them point at the new listing or
      // none does. Rejected while the shared-id migration is missing, ending the new
      // listing again so nothing is left half-linked.
      await patchProducts(`${inFilter("sku", skusInGroup)}&${inFilter("tenant_id", [session.tenantId])}`, { ebay_listing_id: listingId });
      linked.push(...skusInGroup);
    } catch (err) {
      let endedAnyway = false;
      try {
        await connector.endListing(session.tenantId, listingId);
        endedAnyway = true;
      } catch { /* reported below either way */ }
      const migration = /duplicate key|unique/i.test(err.message || "");
      return res.status(409).json({
        ok: false,
        code: "link_failed",
        error:
          `The listing was created but could not be saved against your products (${String(err.message).slice(0, 200)}). ` +
          (migration ? "Apply supabase/migrations/202612010001_group_listings.sql first, then try again. " : "") +
          (endedAnyway ? "The new listing was ended again — nothing was changed." : `IMPORTANT: the new listing ${listingId} is LIVE but unlinked — end it on eBay or apply the migration and tell us to relink.`),
        listing_id: endedAnyway ? null : listingId,
      });
    }

    // Baselines: what the stock sync compares each member's eBay count against next run.
    for (const p of groupListing.linkPatches(check.normalized, listingId)) {
      const row = members.get(p.sku);
      try {
        await patchProducts(`id=eq.${encodeURIComponent(row.id)}&${inFilter("tenant_id", [session.tenantId])}`, { last_ebay_quantity: p.patch.last_ebay_quantity });
      } catch (err) {
        linkErrors.push({ sku: p.sku, step: "baseline", error: String(err.message).slice(0, 200) });
      }
    }

    // Only now, with every member safely linked, take the old single-item listings down.
    const endedOld = [];
    const endFailed = [];
    for (const old of groupListing.wouldEnd(check.normalized)) {
      try {
        await connector.endListing(session.tenantId, old.listing_id);
        endedOld.push(old);
      } catch (err) {
        endFailed.push({ ...old, error: String(err.message).slice(0, 200) });
      }
    }

    // The other selected sites, now that eBay is safely linked and the old listings are
    // down. Same confirm as eBay (we only get here live). Each success records its
    // listing id against the member rows so the automatic sync can push quantities back.
    platformResults.ebay = { success: true, listingId, url: result.url, mode: "native" };
    if (extraPlatforms.length) {
      const poster = new MultiPlatformPoster();
      const posted = await poster.postGroupToPlatforms(session.tenantId, groupWithStock, extraPlatforms, { live: true });
      const at = new Date().toISOString();
      for (const [platform, r] of Object.entries(posted)) {
        platformResults[platform] = r;
        if (!r || !r.success) continue;
        if (r.mode === "native" && r.listingId) {
          const ref = check.mode === "lot"
            ? { listing_id: r.listingId, lot: true, sku: (group && group.parent_sku) || check.normalized.items[0].sku, at }
            : { listing_id: r.listingId, at };
          for (const it of check.normalized.items) {
            platformRefs[it.sku] = { ...(platformRefs[it.sku] || {}), [platform]: ref };
          }
        } else if (r.mode === "separate-listings" && Array.isArray(r.options)) {
          for (const o of r.options) {
            if (o && o.success && o.listingId) {
              platformRefs[o.sku] = { ...(platformRefs[o.sku] || {}), [platform]: { listing_id: o.listingId, at } };
            }
          }
        }
      }
    }

    // Everything that was still a draft just went live: flip it. Variation parents and
    // their options arrive as drafts (so can anything listed straight from "List this"),
    // and only rows still in draft flip — published members are untouched. A variation
    // parent shell keeps NO listing id: the stock engine counts each option, never the
    // shell — but its listing_config records the published listing.
    const parentSku = (group && group.parent_sku) || null;
    let parent_activated = false;
    {
      const flipSkus = parentSku ? [parentSku, ...skusInGroup] : skusInGroup;
      try {
        await patchProducts(
          `${inFilter("sku", flipSkus)}&${inFilter("tenant_id", [session.tenantId])}&status=eq.draft`,
          { status: "active" }
        );
        // The other sites' listing ids, recorded against each member row — this is
        // what the automatic sync reads to push quantities back to Etsy/TikTok/…
        for (const [sku, refs] of Object.entries(platformRefs)) {
          const row = members.get(sku);
          if (!row) continue;
          const existing = row.listing_config || {};
          const merged = { ...existing, platforms: { ...(existing.platforms || {}), ...refs }, updated_at: new Date().toISOString() };
          await patchProducts(`${inFilter("sku", [sku])}&${inFilter("tenant_id", [session.tenantId])}`, { listing_config: merged });
          row.listing_config = merged;
        }
        if (parentSku) {
          const shellRes = await fetch(
            `${SUPABASE_URL}/rest/v1/products?${inFilter("sku", [parentSku])}&${inFilter("tenant_id", [session.tenantId])}&select=listing_config&limit=1`,
            { headers: supabaseHeaders() }
          );
          const shellRows = shellRes.ok ? await shellRes.json() : [];
          const config = (shellRows[0] && shellRows[0].listing_config) || {};
          await patchProducts(`${inFilter("sku", [parentSku])}&${inFilter("tenant_id", [session.tenantId])}`, {
            listing_config: { ...config, published: { listingId, at: new Date().toISOString() }, updated_at: new Date().toISOString() },
          });
          parent_activated = true;
        }
      } catch (err) {
        linkErrors.push({ sku: parentSku || "members", step: "activate_rows", error: String(err.message).slice(0, 200) });
      }
    }

    const platformFailures = Object.entries(platformResults).filter(([, r]) => r && r.success === false).map(([p]) => p);
    return res.status(200).json({
      ok: true,
      published: true,
      listingId,
      url: result.url,
      linked,
      link_errors: linkErrors,
      ended_old_listings: endedOld,
      end_failed: endFailed,
      plan: result.plan,
      parent_activated: parent_activated,
      platforms: platformResults,
      ...(linkErrors.length || endFailed.length || platformFailures.length
        ? { warning: `Posted, but some follow-up steps failed — see link_errors / end_failed${platformFailures.length ? `, and the platforms map (${platformFailures.join(", ")})` : ""}.` }
        : {}),
    });
  } catch (err) {
    console.error("[api/channels/ebay/create-listing group]", err.code || "error", err.message);
    return res.status(err.statusCode || 500).json({
      ok: false,
      code: err.code || "internal_error",
      error: err.message,
      step: err.step,
    });
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  const { product, group, policies, dryRun = true, confirm, sandbox = false, listingServiceToken } = req.body || {};

  // A dry run of a single product only builds a payload locally (no credentials, no tenant
  // data, no network), so it stays open for tooling; anything that can go live needs a real
  // session. Group requests always need the session — even a preview reads real stock.
  if (group) return handleGroup(req, res, dryRun, confirm);

  let session = null;
  if (dryRun !== true) {
    session = await requireSession(req, res);
    if (!session) return;
    if (confirm === "PUBLISH_LIVE" && session.role !== "owner") {
      return res.status(403).json({ ok: false, error: "Only the workspace owner can approve a live eBay listing." });
    }
  }

  if (!product || !policies) {
    return res.status(400).json({
      ok: false,
      code: "missing_fields",
      error: "Both `product` and `policies` are required in the request body.",
    });
  }

  // Blocked items never reach eBay, not even as a draft offer.
  try {
    assertListable(product);
  } catch (err) {
    return res.status(err.statusCode || 403).json({ ok: false, code: "blocked_item", error: err.message });
  }

  // Only a real (non-preview) call is a job. Check the trial before it runs.
  if (session) {
    const gate = await gateTrialAction(session, res, "publish");
    if (!gate) return;
  }

  // Resolve any localhost/relative image URLs to public Supabase HTTPS URLs
  // before the connector builds the eBay payload. eBay's servers pull
  // product images by URL — they can't see localhost.
  if (session && Array.isArray(product.image_urls)) {
    product.image_urls = await Promise.all(product.image_urls.map(ensurePublicUrl));
  }

  try {
    const result = await connector.createListing(product, policies, {
      dryRun, confirm, sandbox, tenantId: session && session.tenantId, serviceToken: listingServiceToken,
    });
    // A real offer created = a draft job; a real live listing = a publish job.
    // Previews (dry_run true) are free.
    if (session && result && result.dry_run === false) {
      const trial = await recordTrialAction(session, result.published ? "publish" : "draft", product.sku);
      return res.status(200).json({ ...result, trial });
    }
    return res.status(200).json(result);
  } catch (err) {
    // Only .message is logged — never the token, never ebayBody (which
    // could echo request context back), matching the existing convention
    // in pages/api/channels/test.js.
    console.error("[api/channels/ebay/create-listing]", err.code || "error", err.message);
    return res.status(err.statusCode || 500).json({
      ok: false,
      code: err.code || "internal_error",
      error: err.message,
      step: err.step,
      offerId: err.offerId,
    });
  }
}
