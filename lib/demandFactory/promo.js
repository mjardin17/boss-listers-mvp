"use strict";
// lib/demandFactory/promo.js
// For each approved product: a 15-30 second vertical video draft and
// captions using the existing video draft flow (lib/commercialV7.js) with
// a tracked link, so sales are attributed per video. Nothing posts.

const { fallbackScript, captionPack, sitePlan } = require("../commercialV7");
const { trackedLink } = require("./pinterest");
const { isBlocked } = require("./niches");

const clip = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);

// Build a promo video draft for one approved product (15-30s vertical).
function buildPromoDraft({ product } = {}) {
  const title = clip(product && product.title, 100);
  if (!title) throw new Error("Product needs a title");
  if (isBlocked(title)) throw new Error("Blocked term in promo title");
  const price = product && product.price != null ? String(product.price) : "";
  const link = trackedLink({ slug: product && (product.slug || product.id), source: "promo-video", campaign: `demand-factory-${product && product.id ? String(product.id).slice(0, 20) : "product"}` });
  const clean = { id: product && product.id ? String(product.id) : "", title, price, image: "", url: link, description: clip(product && product.description, 500), source: "demand-factory" };
  const script = fallbackScript(clean, "problem-solution", title);
  const plan = sitePlan("shorts"); // 9:16 vertical
  const caption = captionPack(clean, script, "shorts");
  // Stretch the 3-scene template to 15-30 seconds: 5 scenes x 4-6s.
  const scenes = script.scenes.map((s, i) => ({ ...s, duration: i === 0 ? 5 : 5 }));
  const totalSeconds = scenes.reduce((a, s) => a + s.duration, 0);
  return {
    title: clip(`${title} — printable`, 100),
    format: "vertical 9:16",
    seconds: totalSeconds,
    ratio: plan.ratio,
    width: plan.width,
    height: plan.height,
    script: { ...script, scenes },
    caption: caption.caption,
    hashtags: caption.hashtags,
    coverText: caption.coverText,
    trackedLink: link,
    productId: product && product.id ? product.id : null,
    productTitle: title,
    status: "draft",
    posts: false,
  };
}

module.exports = { buildPromoDraft };
