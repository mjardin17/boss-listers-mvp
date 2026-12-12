"use strict";

function photoCount(item) {
  const urls = Array.isArray(item?.image_urls) ? item.image_urls.filter((url) => typeof url === "string" && url.trim()) : [];
  if (urls.length) return urls.length;
  return typeof item?.image_url === "string" && item.image_url.trim() ? 1 : 0;
}

function findBrokenListings(products) {
  if (!Array.isArray(products)) return [];
  return products
    .filter((item) => item && item.status === "active")
    .map((item) => {
      const price = Number(item.price);
      const badPrice = item.price !== null && item.price !== undefined && item.price !== "" && Number.isFinite(price) && price >= 0 && price <= 0.01;
      const photos = photoCount(item);
      return { item, badPrice, photos, noPhotos: photos === 0 };
    })
    .filter((entry) => entry.badPrice || entry.noPhotos)
    .map(({ item, badPrice, photos, noPhotos }) => ({
      sku: String(item.sku || ""),
      title: String(item.title || item.sku || "Untitled listing"),
      price: Number(item.price),
      ebayListingId: String(item.ebay_listing_id || ""),
      badPrice,
      photoCount: photos,
      noPhotos,
    }));
}

function usableMedian(comps) {
  const count = Number(comps?.soldCount ?? comps?.count ?? 0);
  const median = Number(comps?.medianSold ?? comps?.median ?? 0);
  if (!Number.isFinite(count) || count < 1 || !Number.isFinite(median) || median <= 0) return null;
  return { count, median: Math.round(median * 100) / 100, source: String(comps?.source || comps?.provider || "verified sold comps") };
}

async function buildBrokenListingRepairs(products, priceCheck) {
  const broken = findBrokenListings(products);
  const actions = [];
  const notes = [];
  // Avoid making a large batch of third-party comp lookups during a chat turn.
  const allPriceCandidates = broken.filter((item) => item.badPrice);
  const priceCandidates = allPriceCandidates.slice(0, 10);
  if (allPriceCandidates.length > priceCandidates.length) notes.push(`Sold comps were checked for the first ${priceCandidates.length} low-price listings only; ask again for the rest.`);
  const compResults = await Promise.all(priceCandidates.map(async (item) => {
    try { return { item, comps: typeof priceCheck === "function" ? usableMedian(await priceCheck(item.title)) : null }; }
    catch { return { item, comps: null }; }
  }));

  for (const { item, comps } of compResults) {
    if (!comps) {
      notes.push(`${item.title} (${item.sku}): no verified sold comps returned, so no price was suggested.`);
      continue;
    }
    actions.push({
      type: "set_price",
      source: "sold_comp_repair",
      sku: item.sku,
      title: item.title,
      from: item.price,
      to: comps.median,
      summary: `After you confirm, set the saved price for “${item.title}” to $${comps.median.toFixed(2)} (median of ${comps.count} ${comps.source}). This saves inventory only; it does not revise the marketplace listing.`
    });
  }

  const allPhotoCandidates = broken.filter((entry) => entry.noPhotos);
  const photoCandidates = allPhotoCandidates.slice(0, 10);
  if (allPhotoCandidates.length > photoCandidates.length) notes.push(`Photo links were prepared for the first ${photoCandidates.length} photo-less listings only; ask again for the rest.`);
  for (const item of photoCandidates) {
    if (/^\d{6,20}$/.test(item.ebayListingId)) {
      actions.push({
        type: "open_listing_photo",
        sku: item.sku,
        summary: `After you confirm, open “${item.title}” on eBay. Use Revise listing → Photos to add the missing pictures; Buddy will not change or publish anything.`
      });
    } else {
      notes.push(`${item.title} (${item.sku}): no photo and no usable eBay listing ID was saved, so I could not create a safe one-tap link.`);
    }
  }

  const itemLines = broken.slice(0, 20).map((item) => {
    const issues = [item.badPrice ? `price $${Number.isFinite(item.price) ? item.price.toFixed(2) : "unavailable"}` : "", item.noPhotos ? "no photos" : ""].filter(Boolean).join("; ");
    return `${item.title} (${item.sku}) — ${issues}`;
  });
  const summary = broken.length
    ? `Found ${broken.length} active listing${broken.length === 1 ? "" : "s"} to review:\n${itemLines.join("\n")}${broken.length > itemLines.length ? `\n…and ${broken.length - itemLines.length} more.` : ""}${notes.length ? `\n${notes.join("\n")}` : ""}`
    : "I checked the active inventory returned by the existing stock listing code. No $0.01-or-less prices or listings with zero photos were found.";
  return { broken, actions, notes, summary };
}

module.exports = { photoCount, findBrokenListings, usableMedian, buildBrokenListingRepairs };
