const nodemailer = require("nodemailer");
const { db, rpc, digest, tenantId, escapeHtml, storeOrigin } = require("./shared");
const { settingsFor } = require("./codes");

function smtpTransport(env = process.env) {
  const host = env.SMTP_HOST;
  const user = env.SMTP_USER;
  const pass = env.SMTP_PASS;
  const from = env.SMTP_FROM;
  if (!host || !user || !pass || !from) throw new Error("SMTP requires SMTP_HOST, SMTP_USER, SMTP_PASS, and SMTP_FROM; no email was sent.");
  const port = Number(env.SMTP_PORT || 587);
  return { transporter: nodemailer.createTransport({ host, port, secure: String(env.SMTP_SECURE || "").toLowerCase() === "true" || port === 465, auth: { user, pass } }), from };
}

function unsubscribeTokenFor(emailHash, env = process.env) { return digest(`unsubscribe:${emailHash}`, env); }
function unsubscribeTokenHash(token, env = process.env) { return digest(`unsubscribe-token:${token}`, env); }

function unsubscribeUrl(token, env = process.env) {
  const base = env.APP_URL || env.NEXT_PUBLIC_BASE_URL || "https://nextjs-boilerplate-massgains1731-3174s-projects.vercel.app";
  return `${new URL(base).origin}/api/store-return/unsubscribe?token=${encodeURIComponent(token)}`;
}

function withUnsubscribe(html, token, env = process.env) {
  const url = unsubscribeUrl(token, env);
  return `${html}<hr><p style="font:12px Arial,sans-serif;color:#666">You received this email because you requested confirmation or opted in to Jardins Outpost email updates. <a href="${escapeHtml(url)}">Unsubscribe</a>.</p>`;
}

async function sendMail({ to, subject, html, text, type, idempotencyKey, signupId = null, unsubscribeToken }, { tenant = tenantId(), env = process.env } = {}) {
  const recipient = String(to || "").trim().toLowerCase();
  if (!recipient) throw new Error("A message recipient is required.");
  const settings = await settingsFor(tenant, env);
  const emailHash = digest(`email:${recipient}`, env);
  const claimed = await rpc("store_return_claim_email", {
    p_tenant_id: tenant,
    p_signup_id: signupId,
    p_recipient_hash: emailHash,
    p_email_type: type,
    p_idempotency_key: idempotencyKey,
    p_subject: subject,
    p_daily_limit: Number(settings.email_daily_limit) || 100,
  }, env);
  if (!claimed?.ok) return { sent: false, reason: claimed?.reason || "claim_failed" };
  if (!claimed.claimed) return { sent: false, reason: "already_sent", state: claimed.state };
  let messageId = claimed.email_id;
  try {
    const { transporter, from } = smtpTransport(env);
    const htmlBody = withUnsubscribe(html, unsubscribeToken, env);
    const result = await transporter.sendMail({
      from,
      to: recipient,
      subject,
      html: htmlBody,
      text: `${text || ""}\n\nUnsubscribe: ${unsubscribeUrl(unsubscribeToken, env)}`,
      headers: {
        "List-Unsubscribe": `<${unsubscribeUrl(unsubscribeToken, env)}>` ,
        "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
      },
    });
    await db("PATCH", `/store_return_emails?id=eq.${encodeURIComponent(messageId)}`, { state: "sent", sent_at: new Date().toISOString() }, { Prefer: "return=minimal" }, env);
    return { sent: true, messageId: result.messageId || null };
  } catch (error) {
    await db("PATCH", `/store_return_emails?id=eq.${encodeURIComponent(messageId)}`, { state: "failed", error_code: String(error.code || "smtp_failure").slice(0, 80) }, { Prefer: "return=minimal" }, env).catch(() => {});
    throw error;
  }
}

async function sendToConfirmed({ signup, subject, html, text, type, idempotencyKey }, options = {}) {
  if (!signup || signup.state !== "confirmed") return { sent: false, reason: "consent_required" };
  const env = options.env || process.env;
  return sendMail({ to: signup.email, subject, html, text, type, idempotencyKey, signupId: signup.id, unsubscribeToken: unsubscribeTokenFor(signup.email_hash, env) }, options);
}

function safeLink(url, env = process.env) {
  try { const parsed = new URL(url, storeOrigin(env)); return parsed.protocol === "https:" ? parsed.toString() : storeOrigin(env); }
  catch { return storeOrigin(env); }
}

module.exports = { smtpTransport, unsubscribeTokenFor, unsubscribeTokenHash, unsubscribeUrl, withUnsubscribe, sendMail, sendToConfirmed, safeLink };
