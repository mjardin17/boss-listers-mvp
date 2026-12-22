"use strict";
// Only counts leave this boundary. Never pass library copy to creative or AI.
const angles = {
  gift: "A gift idea",
  collect: "For your collection",
  detail: "Look at the details",
  discover: "Discover something different",
};
async function research(category, token, request = fetch) {
  if (!token || !category) return {};
  const url = new URL("https://graph.facebook.com/v24.0/ads_archive");
  url.search = new URLSearchParams({
    search_terms: String(category).slice(0, 70),
    ad_type: "ALL",
    ad_reached_countries: '["IE"]',
    ad_active_status: "ACTIVE",
    fields: "ad_creative_bodies,ad_delivery_start_time",
    limit: "100",
  });
  const r = await request(url, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw Error("Ad Library unavailable");
  const counts = {};
  for (const row of (await r.json()).data || []) {
    if (!(Date.parse(row.ad_delivery_start_time) > Date.now() - 30 * 86400000)) continue;
    const text = (row.ad_creative_bodies || []).join(" ").toLowerCase();
    for (const key of Object.keys(angles)) if (text.includes(key)) counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}
// Query only identifiers, separately per angle, never download TikTok media.
async function libraryCounts(category, env = process.env, request = fetch) {
  const counts = await research(category, env.META_LIBRARY_TOKEN, request).catch(() => ({}));
  if (!env.TIKTOK_LIBRARY_TOKEN || !category) return counts;
  const date = (days) =>
    Number(new Date(Date.now() - days * 86400000).toISOString().slice(0, 10).replaceAll("-", ""));
  await Promise.allSettled(
    Object.keys(angles).map(async (key) => {
      const response = await request("https://open.tiktokapis.com/v2/research/adlib/ad/query/?fields=ad.id", {
        method: "POST",
        headers: { Authorization: `Bearer ${env.TIKTOK_LIBRARY_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          filters: { ad_published_date_range: { min: date(30), max: date(1) }, country_code: "IE" },
          search_term: `${String(category).slice(0, 40)} ${key}`,
          max_count: 50,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) return;
      const ads = (await response.json()).data?.ads;
      if (Array.isArray(ads) && ads.length) counts[key] = (counts[key] || 0) + ads.length;
    }),
  );
  return counts;
}
async function hook(item, counts, generate) {
  const fallback = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || "detail";
  if (!generate) return angles[fallback];
  try {
    const result = await generate(
      {
        system: "Choose one angle key: gift, collect, detail or discover. Return only the key.",
        prompt: JSON.stringify({ category: item.category, counts }),
        maxTokens: 10,
      },
      { allowPaid: false },
    );
    const key = result.text.trim();
    return Object.hasOwn(angles, key) ? angles[key] : angles[fallback];
  } catch {
    return angles[fallback];
  }
}
module.exports = { research, libraryCounts, hook };
