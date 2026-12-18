// Owner-only printable 4x6 insert card; code is decrypted server-side only.
const QRCode = require("qrcode");
const { requireSession } = require("../../../lib/requireSession");
const { tenantId, db, decryptJson, escapeHtml } = require("../../../lib/storeReturn/shared");
const { ruleForSite, normalizeSite } = require("../../../lib/storeReturn/siteRules");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).send("Method not allowed"); }
  const session = await requireSession(req, res);
  if (!session) return;
  if (session.role !== "owner") return res.status(403).send("Owner access required");
  try {
    const orderId = String(req.query.orderId || "");
    const tid = session.tenantId || tenantId();
    const rows = await db("GET", `/store_return_cards?tenant_id=eq.${encodeURIComponent(tid)}&order_id=eq.${encodeURIComponent(orderId)}&select=*&limit=1`);
    const orderRows = await db("GET", `/store_return_orders?tenant_id=eq.${encodeURIComponent(tid)}&id=eq.${encodeURIComponent(orderId)}&select=id,source_site,item_title,item_sku,item_data&limit=1`);
    if (!rows?.[0] || !orderRows?.[0]) return res.status(404).send("Order card not found");
    const card = rows[0]; const order = orderRows[0]; const site = normalizeSite(order.source_site);
    const rule = ruleForSite(site); const offers = decryptJson(card.encrypted_code);
    const item = order.item_data || {};
    const qr = rule.signupQr && card.qr_signup_url ? await QRCode.toDataURL(card.qr_signup_url, { errorCorrectionLevel: "M", margin: 1, width: 300 }) : null;
    let contents = "";
    if (rule.card === "store_invite") {
      contents = `<h1>Thank you!</h1><p>Find more at <strong>Jardins Outpost</strong>.</p><p class="url">${escapeHtml(process.env.JARDINS_OUTPOST_STORE_URL || "https://jardinsoutpost.pages.dev")}</p><h2>Your next-purchase code</h2><p class="code">${escapeHtml(offers.nextPurchaseCode || "")}</p><p>Valid until ${escapeHtml(new Date((await db("GET", `/store_return_codes?tenant_id=eq.${encodeURIComponent(tid)}&source_order_id=eq.${encodeURIComponent(orderId)}&purpose=eq.next_purchase&select=expires_at&limit=1`))?.[0]?.expires_at || Date.now()).toLocaleDateString("en-US"))}</p>${qr ? `<img class="qr" src="${qr}" alt="QR code to join Jardins Outpost email updates"><p>Scan to get new-arrival notes and occasional offers. Email is optional; signup asks for your consent.</p>` : ""}`;
    } else if (rule.card === "social_only") {
      const handles = [process.env.JARDINS_INSTAGRAM_HANDLE, process.env.JARDINS_TIKTOK_HANDLE, process.env.JARDINS_FACEBOOK_HANDLE, process.env.JARDINS_YOUTUBE_HANDLE].filter(Boolean).map(escapeHtml);
      contents = handles.map((handle) => `<p class="handle">${handle}</p>`).join("");
    } else if (rule.card === "same_site_repeat") {
      const siteCoupon = offers.sameSiteCode || "";
      const matching = await db("GET", `/store_return_codes?tenant_id=eq.${encodeURIComponent(tid)}&source_order_id=eq.${encodeURIComponent(orderId)}&purpose=eq.same_site_repeat&select=discount_value,expires_at,site_coupon_state&limit=1`);
      if (matching?.[0]?.site_coupon_state !== "active") return res.status(409).send("The marketplace coupon has not been confirmed active. Create the promotion at the source site and activate it in Store Return before printing this card.");
      const amount = Number(matching?.[0]?.discount_value || 0);
      contents = `<h1>Thanks for your order!</h1><p>Enjoy ${amount}% off your next ${escapeHtml(site.replaceAll("-", " "))} purchase with this code:</p><p class="code">${escapeHtml(siteCoupon)}</p>`;
    } else {
      contents = "<h1>Thank you!</h1>";
    }
    const title = item.title || order.item_title || order.item_sku || "";
    const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Order insert</title><style>@page{size:4in 6in;margin:0}*{box-sizing:border-box}body{margin:0;background:#eee;color:#18221d;font-family:Arial,sans-serif}.card{width:4in;height:6in;margin:18px auto;padding:.32in;overflow:hidden;background:#fff;text-align:center;display:flex;flex-direction:column;justify-content:center;align-items:center}.card h1{font-size:22pt;margin:0 0 12px}.card h2{font-size:12pt;margin:14px 0 0}.card p{font-size:11pt;line-height:1.35;margin:7px 0}.url{font-size:10pt!important;overflow-wrap:anywhere}.code{font-size:18pt!important;font-weight:bold;letter-spacing:1px;border:1px dashed #57685d;padding:8px 12px}.qr{width:1.15in;height:1.15in;margin:7px}.handle{font-size:17pt!important;font-weight:bold;margin:10px!important}@media print{body{background:#fff}.card{margin:0;box-shadow:none}.print{display:none}}</style></head><body><main class="card">${contents}${title && rule.card !== "social_only" ? `<footer style="position:absolute;bottom:.25in;font-size:8pt;color:#667">${escapeHtml(title)}</footer>` : ""}</main><button class="print" onclick="window.print()">Print 4 × 6 card</button></body></html>`;
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).send(html);
  } catch (error) {
    console.error("[store-return/card]", error.message);
    return res.status(500).send("Could not render that order card.");
  }
}
