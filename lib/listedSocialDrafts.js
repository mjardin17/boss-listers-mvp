"use strict";
const { itemPostCaption, itemProductUrl } = require("./socialMediaPosters");

function publicPhoto(product) {
  const choices = [product?.image_url, ...(Array.isArray(product?.image_urls) ? product.image_urls : [])];
  return choices.find((value) => /^https:\/\//i.test(String(value || ""))) || null;
}

/** Don't advance the listing watermark past a failed content-draft step. */
function lastSuccessfulContentRunTimestamp(reports = []) {
  const previous = reports.find((row) => Array.isArray(row?.report?.steps) && row.report.steps.some((step) => step?.id === "new_listing_content" && step.status === "done"));
  const step = previous?.report?.steps?.find((candidate) => candidate?.id === "new_listing_content" && candidate.status === "done");
  // The query-start watermark avoids losing listings created while the step is running.
  const timestamp = step?.scanStartedAt || previous?.report?.startedAt || previous?.created_at;
  return Number.isFinite(Date.parse(timestamp || "")) ? new Date(timestamp).toISOString() : null;
}

/** Returns one eligible, newly-listed product per product id; never treats an edit/update as a new listing. */
function findNewlyListedProducts({ listings = [], products = [], since, now = Date.now() } = {}) {
  const sinceTime = Date.parse(since || "");
  if (!Number.isFinite(sinceTime)) return { items: [], skipped: { missingProduct: 0, notCurrent: 0, noPhoto: 0, noPrice: 0, outsideWindow: 0 } };
  const byId = new Map(products.map((product) => [String(product.id), product]));
  const seen = new Set();
  const skipped = { missingProduct: 0, notCurrent: 0, noPhoto: 0, noPrice: 0, outsideWindow: 0 };
  const items = [];
  const ordered = [...listings].sort((a, b) => Date.parse(b.posted_at || b.created_at || "") - Date.parse(a.posted_at || a.created_at || ""));
  for (const listing of ordered) {
    const productId = String(listing.product_id || "");
    if (!productId || seen.has(productId)) continue;
    const listingTime = Math.max(Date.parse(listing.posted_at || "") || 0, Date.parse(listing.created_at || "") || 0);
    if (!listingTime || listingTime <= sinceTime || listingTime > now) { skipped.outsideWindow++; continue; }
    if (listing.status !== "active" && listing.status !== "posted") { skipped.notCurrent++; continue; }
    const product = byId.get(productId);
    if (!product) { skipped.missingProduct++; continue; }
    if (product.status !== "active" || product.published !== true || Number(product.quantity) <= 0) { skipped.notCurrent++; seen.add(productId); continue; }
    if (!publicPhoto(product)) { skipped.noPhoto++; seen.add(productId); continue; }
    const price = Number(product.price);
    if (!Number.isFinite(price) || price <= 0) { skipped.noPrice++; seen.add(productId); continue; }
    seen.add(productId);
    items.push({ product, imageUrl: publicPhoto(product), listedAt: new Date(listingTime).toISOString() });
  }
  return { items, skipped };
}

function draftListedSocialContent(item, { storeUrl = "https://jardinsoutpost.pages.dev", campaign = "new-listing" } = {}) {
  const product = item?.product || item;
  const imageUrl = item?.imageUrl || publicPhoto(product);
  if (!product || !imageUrl || !(Number(product.price) > 0)) return null;
  const productForCaption = { ...product, image_url: imageUrl };
  const facebookInstagram = {
    facebook: itemPostCaption(productForCaption, storeUrl, { source: "facebook", campaign }),
    instagram: itemPostCaption(productForCaption, storeUrl, { source: "instagram", campaign }),
  };
  const pinterest = {
    title: String(product.title || product.sku || "New item").slice(0, 120),
    description: itemPostCaption(productForCaption, storeUrl, { source: "pinterest", campaign }).slice(0, 1000),
    imageUrl,
    link: itemProductUrl(productForCaption, storeUrl, { source: "pinterest", campaign }),
  };
  return { facebookInstagram, pinterest };
}

module.exports = { publicPhoto, lastSuccessfulContentRunTimestamp, findNewlyListedProducts, draftListedSocialContent };
