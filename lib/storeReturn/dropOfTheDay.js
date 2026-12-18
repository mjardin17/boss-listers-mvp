const { tenantId, db, escapeHtml, storeOrigin, validateItem, digest } = require("./shared");
const { settingsFor } = require("./codes");
const { confirmedSignups, sendNewArrival } = require("./emailList");
const { sendToConfirmed } = require("./mailer");
const inventory = require("../supabaseInventory");

function isoDay(date) { return new Date(date).toISOString().slice(0, 10); }
function publicItem(item, env) {
  validateItem(item);
  const image = item.image_url || "";
  const link = item.link || item.store_url || "";
  if (!item.sku || !item.title || !/^https:\/\//i.test(image) || !/^https:\/\//i.test(link) || Number(item.quantity) <= 0 || Number(item.price) <= 0) return null;
  return { sku: String(item.sku), title: String(item.title), description: String(item.description || "").slice(0, 800), category: item.category || "Uncategorized", price: Number(item.price), imageUrl: image, url: link, createdAt: item.created_at || null };
}

function rankNewItems(products, loyalty, now = Date.now(), env = process.env) {
  const categoryBuyerCounts = new Map();
  for (const account of loyalty || []) {
    for (const category of account.favorite_categories || []) categoryBuyerCounts.set(category, (categoryBuyerCounts.get(category) || 0) + 1);
  }
  const maxAge = 45 * 86400000;
  return (products || []).flatMap((raw) => {
    try {
      const item = publicItem(raw, env);
      if (!item || !item.createdAt) return [];
      const age = now - Date.parse(item.createdAt);
      if (!Number.isFinite(age) || age < 0 || age > maxAge) return [];
      const matchCount = categoryBuyerCounts.get(item.category) || 0;
      const ageBoost = Math.max(0, 45 - Math.floor(age / 86400000));
      return [{ ...item, repeatBuyerMatches: matchCount, rankScore: matchCount * 100 + ageBoost }];
    } catch { return []; }
  }).sort((a, b) => b.rankScore - a.rankScore || a.price - b.price).slice(0, 3);
}

function draftText(items, date) {
  const lines = items.map((item, i) => `${i + 1}. ${item.title} — $${item.price.toFixed(2)} (${item.category})\n${item.url}`).join("\n\n");
  return `Fresh finds for ${date}. We matched the top picks to categories Jardins Outpost buyers have chosen before.\n\n${lines}`;
}

async function reminders(tenant, env, now, send = sendToConfirmed) {
  const recipients = await confirmedSignups({ tenant, env, limit: 1000 });
  const byBuyerHash = new Map(recipients.map((signup) => [digest(`buyer:${signup.email}`, env), signup]));
  let expiringCodes = 0; let inactive = 0; let arrivals = 0;
  const soon = new Date(now + 3 * 86400000).toISOString();
  const nowIso = new Date(now).toISOString();
  const codes = await db("GET", `/store_return_codes?tenant_id=eq.${encodeURIComponent(tenant)}&use_count=eq.0&revoked_at=is.null&expires_at=gt.${encodeURIComponent(nowIso)}&expires_at=lt.${encodeURIComponent(soon)}&select=id,buyer_hash,encrypted_code,expires_at&limit=500`, null, null, env);
  for (const code of codes || []) {
    const signup = byBuyerHash.get(code.buyer_hash);
    if (!signup) continue;
    const coupon = require("./shared").decryptJson(code.encrypted_code, env).code;
    const result = await send({ signup, subject: "Your Jardins Outpost code expires soon", html: `<p>Your personal next-purchase code expires soon:</p><p style="font-size:24px;font-weight:bold">${escapeHtml(coupon)}</p><p>Use it before ${escapeHtml(new Date(code.expires_at).toLocaleDateString("en-US", { timeZone: "UTC" }))}.</p>`, text: `Your code ${coupon} expires on ${code.expires_at}.`, type: "code_expiry", idempotencyKey: `code-expiry:${code.id}:${signup.id}` }, { tenant, env });
    if (result.sent) expiringCodes++;
  }
  const staleBefore = new Date(now - 60 * 86400000).toISOString();
  const accounts = await db("GET", `/store_return_loyalty?tenant_id=eq.${encodeURIComponent(tenant)}&last_order_at=lt.${encodeURIComponent(staleBefore)}&select=buyer_hash,last_order_at&limit=500`, null, null, env);
  for (const account of accounts || []) {
    const signup = byBuyerHash.get(account.buyer_hash);
    if (!signup) continue;
    const result = await send({ signup, subject: "A little hello from Jardins Outpost", html: `<p>It has been a while since your last Jardins Outpost order. New items are added regularly—browse if anything catches your eye.</p><p><a href="${escapeHtml(storeOrigin(env))}">Visit Jardins Outpost</a></p>`, text: `We have new arrivals at ${storeOrigin(env)}.`, type: "we_miss_you", idempotencyKey: `miss-you:${signup.id}:${account.last_order_at}` }, { tenant, env });
    if (result.sent) inactive++;
  }
  const productRows = await inventory.listShoppingFeedProducts(tenant).catch(() => []);
  for (const item of productRows || []) {
    if (!item.category || !item.created_at || now - Date.parse(item.created_at) > 86400000 || now < Date.parse(item.created_at)) continue;
    const result = await sendNewArrival({ product: item, tenant, env });
    arrivals += Number(result.sent) || 0;
  }
  return { expiringCodes, inactive, arrivals };
}

async function sendApprovedDrop(drop, tenant, env, send = sendToConfirmed) {
  const recipients = await confirmedSignups({ tenant, env, limit: 1000 });
  let sent = 0;
  let limitReached = false;
  const items = Array.isArray(drop.payload?.items) ? drop.payload.items : [];
  const store = storeOrigin(env);
  const itemHtml = items.map((item) => `<li style="margin:16px 0"><a href="${escapeHtml(item.url)}"><img src="${escapeHtml(item.imageUrl)}" alt="${escapeHtml(item.title)}" width="160" style="display:block;border:0;max-width:100%"></a><p><strong>${escapeHtml(item.title)}</strong> · $${Number(item.price).toFixed(2)} · ${escapeHtml(item.category)}</p><p><a href="${escapeHtml(item.url)}">See this item</a></p></li>`).join("");
  const html = `<h1>Drop of the Day</h1><p>New finds picked for Jardins Outpost repeat buyers.</p><ul>${itemHtml}</ul><p><a href="${escapeHtml(store)}">Browse Jardins Outpost</a></p>`;
  for (const signup of recipients) {
    const result = await send({ signup, subject: drop.subject, html, text: drop.body, type: "drop_of_the_day", idempotencyKey: `drop:${drop.drop_date}:${signup.id}` }, { tenant, env });
    if (result.sent) sent++;
    if (result.reason === "daily_limit") { limitReached = true; break; }
  }
  if (!limitReached) await db("PATCH", `/store_return_drops?id=eq.${encodeURIComponent(drop.id)}`, { state: "sent", sent_at: new Date().toISOString() }, { Prefer: "return=minimal" }, env);
  return { sent, complete: !limitReached };
}

async function runDropOfTheDay(options = {}) {
  const env = options.env || process.env;
  const tenant = options.tenantId || options.tenant || tenantId(env);
  const now = options.now instanceof Date ? options.now.getTime() : Number(options.now || Date.now());
  const date = isoDay(now);
  const read = options.db || db;
  const products = options.products || await (options.inventory || inventory).listShoppingFeedProducts(tenant);
  const loyalty = options.loyalty || await read("GET", `/store_return_loyalty?tenant_id=eq.${encodeURIComponent(tenant)}&select=buyer_hash,favorite_categories,paid_orders&limit=5000`, null, null, env);
  let drops = await read("GET", `/store_return_drops?tenant_id=eq.${encodeURIComponent(tenant)}&drop_date=eq.${date}&select=*&limit=1`, null, null, env);
  let drop = drops?.[0] || null;
  if (!drop) {
    const items = rankNewItems(products, loyalty, now, env);
    const settings = options.settings || await settingsFor(tenant, env);
    const minimum = Number(settings.drop_minimum_match_score) || 0;
    const eligible = items.filter((item) => item.rankScore >= minimum);
    const subject = `Jardins Outpost Drop of the Day · ${date}`;
    const body = eligible.length ? draftText(eligible, date) : `No eligible new items were found for ${date}. No email was drafted.`;
    const created = await read("POST", "/store_return_drops?on_conflict=tenant_id,drop_date", {
      tenant_id: tenant, drop_date: date, subject, body, item_skus: eligible.map((item) => item.sku), payload: { items: eligible, rankedForRepeatBuyersFirst: true }, state: "draft",
    }, { Prefer: "resolution=ignore-duplicates,return=representation" }, env);
    drop = Array.isArray(created) ? created[0] : created;
    if (!drop) {
      drops = await read("GET", `/store_return_drops?tenant_id=eq.${encodeURIComponent(tenant)}&drop_date=eq.${date}&select=*&limit=1`, null, null, env);
      drop = drops?.[0] || null;
    }
  }
  let delivered = 0;
  const approvedDrops = await read("GET", `/store_return_drops?tenant_id=eq.${encodeURIComponent(tenant)}&state=eq.approved&select=*&order=drop_date.asc&limit=30`, null, null, env);
  for (const approved of approvedDrops || []) {
    if (!Array.isArray(approved.payload?.items) || !approved.payload.items.length) continue;
    const result = await sendApprovedDrop(approved, tenant, env, options.sendToConfirmed || sendToConfirmed);
    delivered += result.sent;
    if (!result.complete) break;
  }
  const reminderCounts = options.sendReminders === false ? { expiringCodes: 0, inactive: 0, arrivals: 0 } : await reminders(tenant, env, now, options.sendToConfirmed || sendToConfirmed);
  return { date, drop: drop ? { id: drop.id, state: drop.state, itemSkus: drop.item_skus || [] } : null, sent: delivered, reminders: reminderCounts };
}

async function approveDrop(dropId, ownerUserId, { tenant, env = process.env } = {}) {
  if (!tenant || !ownerUserId) throw new Error("Owner and tenant are required to approve a Drop of the Day.");
  const rows = await db("PATCH", `/store_return_drops?id=eq.${encodeURIComponent(dropId)}&tenant_id=eq.${encodeURIComponent(tenant)}&state=eq.draft`, { state: "approved", approved_by: ownerUserId, approved_at: new Date().toISOString() }, { Prefer: "return=representation" }, env);
  const drop = Array.isArray(rows) ? rows[0] : rows;
  if (!drop) throw new Error("Only a draft can be approved; it may already have been approved or sent.");
  return drop;
}

module.exports = { rankNewItems, draftText, reminders, sendApprovedDrop, runDropOfTheDay, approveDrop };
