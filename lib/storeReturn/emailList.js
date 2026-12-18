const { normalizedEmail, digest, randomToken, tenantId, db, escapeHtml, storeOrigin } = require("./shared");
const { sendMail } = require("./mailer");
const { unsubscribeTokenHash } = require("./mailer");
const { signupAttribution } = require("./attribution");

const CONSENT_COPY = "Yes, email me Jardins Outpost new arrivals and occasional buyer offers. I can unsubscribe at any time.";

async function subscribe({ email, consent, source = {} }, { tenant = tenantId(), env = process.env, sendMailImpl = sendMail } = {}) {
  if (consent !== true) throw new Error("Email consent is required; no subscription was created.");
  const address = normalizedEmail(email);
  const tracked = signupAttribution(source);
  const emailHash = digest(`email:${address}`, env);
  const confirmToken = randomToken(32);
  const unsubToken = require("./mailer").unsubscribeTokenFor(emailHash, env);
  const confirmHash = digest(`confirm:${confirmToken}`, env);
  const unsubHash = unsubscribeTokenHash(unsubToken, env);
  const existing = await db("GET", `/store_return_signups?tenant_id=eq.${encodeURIComponent(tenant)}&email_hash=eq.${emailHash}&select=id,state&limit=1`, null, null, env);
  if (existing?.[0]?.state === "confirmed") return { ok: true, alreadyConfirmed: true };
  const rows = await db("POST", "/store_return_signups?on_conflict=tenant_id,email_hash", {
    tenant_id: tenant,
    email: address,
    email_hash: emailHash,
    state: "pending",
    consent_text: CONSENT_COPY,
    consented_at: new Date().toISOString(),
    confirm_token_hash: confirmHash,
    unsubscribe_token_hash: unsubHash,
    source_site: tracked.site || null,
    source_card: tracked.card || null,
    source_code: tracked.code ? digest(`coupon:${tracked.code}`, env) : null,
    source_social: tracked.social || null,
    favorite_categories: Array.isArray(source.favoriteCategories) ? source.favoriteCategories.map((x) => String(x).slice(0, 80)).slice(0, 12) : [],
    updated_at: new Date().toISOString(),
  }, { Prefer: "resolution=merge-duplicates,return=representation" }, env);
  const signup = Array.isArray(rows) ? rows[0] : rows;
  if (!signup?.id) throw new Error("Could not save the pending signup.");
  const confirmUrl = `${new URL(env.APP_URL || env.NEXT_PUBLIC_BASE_URL || "https://nextjs-boilerplate-massgains1731-3174s-projects.vercel.app").origin}/api/store-return/confirm?token=${encodeURIComponent(confirmToken)}`;
  const confirmation = await sendMailImpl({
    to: address,
    subject: "Confirm Jardins Outpost email updates",
    html: `<p>Thanks for asking to receive Jardins Outpost new-arrival updates and occasional offers.</p><p><a href="${escapeHtml(confirmUrl)}">Confirm my email subscription</a></p><p>This link expires in 24 hours. You are not subscribed until you confirm.</p>`,
    text: `Confirm your email subscription: ${confirmUrl}\nThis link expires in 24 hours. You are not subscribed until you confirm.`,
    type: "double_opt_in",
    idempotencyKey: `confirm:${signup.id}:${confirmHash}`,
    signupId: signup.id,
    unsubscribeToken: unsubToken,
  }, { tenant, env });
  if (!confirmation.sent && confirmation.reason === "daily_limit") throw new Error("Email signup reached today's sending limit. Please try again tomorrow.");
  return { ok: true, pending: true, confirmationSent: Boolean(confirmation.sent) };
}

async function confirmSignup(token, { tenant = tenantId(), env = process.env } = {}) {
  if (!token || String(token).length > 256) return { ok: false, reason: "invalid_token" };
  const tokenHash = digest(`confirm:${token}`, env);
  const rows = await db("GET", `/store_return_signups?tenant_id=eq.${encodeURIComponent(tenant)}&confirm_token_hash=eq.${tokenHash}&state=eq.pending&select=id,updated_at&limit=1`, null, null, env);
  if (!rows?.length) return { ok: false, reason: "invalid_or_used" };
  const signup = rows[0];
  if (Date.now() - Date.parse(signup.updated_at) > 24 * 60 * 60 * 1000) {
    await db("PATCH", `/store_return_signups?id=eq.${encodeURIComponent(signup.id)}`, { confirm_token_hash: null }, { Prefer: "return=minimal" }, env);
    return { ok: false, reason: "expired" };
  }
  await db("PATCH", `/store_return_signups?id=eq.${encodeURIComponent(signup.id)}`, { state: "confirmed", confirmed_at: new Date().toISOString(), confirm_token_hash: null, updated_at: new Date().toISOString() }, { Prefer: "return=minimal" }, env);
  await db("POST", "/store_return_inbox", { tenant_id: tenant, kind: "email_signup", title: "A buyer confirmed email updates", detail: "Double opt-in completed.", related_id: signup.id }, { Prefer: "return=minimal" }, env);
  return { ok: true };
}

async function unsubscribe(token, { tenant = tenantId(), env = process.env } = {}) {
  if (!token || String(token).length > 256) return { ok: false, reason: "invalid_token" };
  const tokenHash = unsubscribeTokenHash(token, env);
  const rows = await db("GET", `/store_return_signups?tenant_id=eq.${encodeURIComponent(tenant)}&unsubscribe_token_hash=eq.${tokenHash}&select=id,state&limit=1`, null, null, env);
  if (!rows?.length) return { ok: false, reason: "invalid_token" };
  if (rows[0].state === "unsubscribed") return { ok: true, alreadyUnsubscribed: true };
  await db("PATCH", `/store_return_signups?id=eq.${encodeURIComponent(rows[0].id)}`, { state: "unsubscribed", unsubscribed_at: new Date().toISOString(), confirm_token_hash: null, updated_at: new Date().toISOString() }, { Prefer: "return=minimal" }, env);
  return { ok: true };
}

async function confirmedSignups({ tenant = tenantId(), env = process.env, category = null, limit = 500 } = {}) {
  let rows = await db("GET", `/store_return_signups?tenant_id=eq.${encodeURIComponent(tenant)}&state=eq.confirmed&select=*&order=created_at.asc&limit=${Math.min(1000, Math.max(1, Number(limit)||500))}`, null, null, env);
  if (category) rows = rows.filter((row) => (row.favorite_categories || []).includes(category));
  return rows;
}

async function sendNewArrival({ product, tenant = tenantId(), env = process.env }) {
  if (!product?.sku || !product?.category) return { sent: 0, reason: "category_required" };
  const recipients = await confirmedSignups({ tenant, env, category: product.category });
  const link = new URL(`/products/${encodeURIComponent(product.sku)}`, storeOrigin(env)).toString();
  let sent = 0;
  for (const signup of recipients) {
    const result = await require("./mailer").sendToConfirmed({ signup, subject: `New in ${product.category}: ${product.title}`, html: `<p>A new item in a category you follow just arrived.</p><h2>${escapeHtml(product.title)}</h2><p>${escapeHtml(product.description || "")}</p><p><a href="${escapeHtml(link)}">View new arrival</a></p>`, text: `New arrival: ${product.title}\n${link}`, type: "favorite_category_new_arrival", idempotencyKey: `arrival:${product.sku}:${signup.id}` }, { tenant, env });
    if (result.sent) sent++;
  }
  return { sent };
}

module.exports = { CONSENT_COPY, subscribe, confirmSignup, unsubscribe, confirmedSignups, sendNewArrival };
