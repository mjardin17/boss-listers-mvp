const { normalizedEmail, digest, newCoupon, tenantId, db, rpc, encryptJson, decryptJson } = require("./shared");
const { ruleForSite, normalizeSite } = require("./siteRules");

async function settingsFor(tid, env = process.env) {
  await db("POST", "/store_return_settings?on_conflict=tenant_id", { tenant_id: tid }, { Prefer: "resolution=ignore-duplicates" }, env);
  const rows = await db("GET", `/store_return_settings?tenant_id=eq.${encodeURIComponent(tid)}&select=*&limit=1`, null, null, env);
  if (!rows?.[0]) throw new Error("Store-return settings could not be loaded.");
  return rows[0];
}

async function createBuyerCode({ email, buyerHash, sourceSite, sourceOrderId = null, purpose = "next_purchase", type = "percent", value, giftSku = null, repeatNumber = 1, referralCodeId = null }, { tenant = tenantId(), env = process.env } = {}) {
  const emailAddress = email ? normalizedEmail(email) : null;
  const subjectHash = buyerHash || (emailAddress && digest(`buyer:${emailAddress}`, env));
  if (!subjectHash) throw new Error("Buyer identity is required to issue a personal code.");
  const site = normalizeSite(sourceSite || "unknown");
  const config = await settingsFor(tenant, env);
  let discount = Number(value);
  if (!Number.isFinite(discount)) {
    const repeatStep = Math.max(0, Number(config.repeat_discount_step_pct) || 0);
    discount = Math.min(Number(config.max_discount_pct) || 25, (Number(config.next_purchase_discount_pct) || 10) + Math.max(0, Number(repeatNumber) - 1) * repeatStep);
  }
  if (type === "percent") discount = Math.max(0, Math.min(90, discount));
  if (type === "fixed") discount = Math.max(0, Math.min(100000, discount));
  if (type === "gift" && !giftSku) throw new Error("A free-gift code requires an owner-configured gift SKU.");
  const coupon = newCoupon();
  const couponHash = digest(`coupon:${coupon}`, env);
  const expiresAt = new Date(Date.now() + Math.max(1, Number(config.code_valid_days) || 60) * 86400000).toISOString();
  const inserted = await db("POST", "/store_return_codes", {
    tenant_id: tenant,
    code_hash: couponHash,
    code_last4: coupon.slice(-4),
    encrypted_code: encryptJson({ code: coupon }, env),
    buyer_hash: subjectHash,
    source_site: site,
    purpose,
    discount_type: type,
    discount_value: discount,
    gift_sku: giftSku,
    site_coupon_state: purpose === "same_site_repeat" ? "pending" : "not_required",
    source_order_id: sourceOrderId,
    repeat_number: Math.max(1, Number(repeatNumber) || 1),
    max_uses: 1,
    expires_at: expiresAt,
  }, { Prefer: "return=representation" }, env);
  const row = Array.isArray(inserted) ? inserted[0] : inserted;
  if (!row?.id) throw new Error("The personal code could not be created.");
  if (referralCodeId) {
    await db("POST", "/store_return_referrals", {
      tenant_id: tenant, referral_code_id: referralCodeId, referrer_hash: subjectHash, state: "open",
    }, { Prefer: "return=minimal" }, env);
  }
  return { id: row.id, code: coupon, sourceSite: site, purpose, discountType: type, discountValue: discount, expiresAt };
}

async function codeFromCard(orderId, { tenant = tenantId(), env = process.env } = {}) {
  const rows = await db("GET", `/store_return_cards?tenant_id=eq.${encodeURIComponent(tenant)}&order_id=eq.${encodeURIComponent(orderId)}&select=encrypted_code&limit=1`, null, null, env);
  return rows?.[0]?.encrypted_code ? decryptJson(rows[0].encrypted_code, env) : null;
}

async function validateAndRedeem({ code, buyerEmail, checkoutRef, currency = "USD", cartItems }, { tenant = tenantId(), env = process.env } = {}) {
  if (!Array.isArray(cartItems) || cartItems.length === 0 || cartItems.length > 100) throw new Error("Checkout must include the real cart items to validate this offer.");
  for (const item of cartItems) require("./shared").validateItem(item);
  const normalizedCode = String(code || "").trim().toUpperCase();
  if (!/^JARD-[A-F0-9]{20}$/.test(normalizedCode)) return { ok: false, reason: "invalid_or_expired" };
  const buyer = normalizedEmail(buyerEmail);
  const result = await rpc("store_return_reserve_code", {
    p_tenant_id: tenant,
    p_code_hash: digest(`coupon:${normalizedCode}`, env),
    p_buyer_hash: digest(`buyer:${buyer}`, env),
    p_checkout_ref: String(checkoutRef || ""),
    p_currency: String(currency || "USD").toUpperCase(),
  }, env);
  if (!result?.ok) return { ok: false, reason: result?.reason || "invalid_or_expired" };
  if (result.discount_type === "gift") return { ok: true, redemptionId: result.redemption_id, codeId: result.code_id, discountType: "gift", giftSku: result.gift_sku, purpose: result.purpose, sourceSite: result.source_site };
  return {
    ok: true,
    redemptionId: result.redemption_id,
    codeId: result.code_id,
    discountType: result.discount_type,
    discountValue: Number(result.discount_value),
    currency: String(currency || "USD").toUpperCase(),
    expiresAt: result.expires_at || null,
    purpose: result.purpose,
    sourceSite: result.source_site,
  };
}

async function activateSameSiteCoupon(codeId, externalCouponId, { tenant = tenantId(), env = process.env } = {}) {
  const couponRef = String(externalCouponId || "").trim().slice(0, 240);
  if (!couponRef) throw new Error("The source-site coupon ID is required to activate this card code.");
  const rows = await db("GET", `/store_return_codes?tenant_id=eq.${encodeURIComponent(tenant)}&id=eq.${encodeURIComponent(codeId)}&purpose=eq.same_site_repeat&select=id,source_site,site_coupon_state&limit=1`, null, null, env);
  if (!rows?.length) throw new Error("Same-site repeat code not found in this workspace.");
  await db("PATCH", `/store_return_codes?id=eq.${encodeURIComponent(codeId)}&tenant_id=eq.${encodeURIComponent(tenant)}`, { site_coupon_state: "active", external_coupon_id: couponRef }, { Prefer: "return=minimal" }, env);
  return { codeId, sourceSite: rows[0].source_site, siteCouponState: "active", externalCouponId: couponRef };
}

async function issueReferralReward({ referralId, sourceOrderId, referrerHash, amount }, { tenant = tenantId(), env = process.env } = {}) {
  const config = await settingsFor(tenant, env);
  const coupon = newCoupon();
  const inserted = await rpc("store_return_issue_referral_reward", {
    p_tenant_id: tenant,
    p_referral_id: referralId,
    p_source_order_id: sourceOrderId,
    p_buyer_hash: referrerHash,
    p_code_hash: digest(`coupon:${coupon}`, env),
    p_code_last4: coupon.slice(-4),
    p_encrypted_code: encryptJson({ code: coupon }, env),
    p_discount_value: Number(amount) || 0,
    p_expires_at: new Date(Date.now() + Math.max(1, Number(config.code_valid_days) || 60) * 86400000).toISOString(),
  }, env);
  if (!inserted?.ok) throw new Error(`Could not issue referral reward: ${inserted?.reason || "unknown"}.`);
  return { id: inserted.id, code: decryptJson(inserted.encrypted_code, env).code, discountValue: Number(inserted.discount_value), expiresAt: inserted.expires_at, issued: inserted.issued === true };
}

async function createReferralLink({ email }, { tenant = tenantId(), env = process.env } = {}) {
  const buyerEmail = normalizedEmail(email);
  const buyerHash = digest(`buyer:${buyerEmail}`, env);
  const config = await settingsFor(tenant, env);
  const existing = await db("GET", `/store_return_loyalty?tenant_id=eq.${encodeURIComponent(tenant)}&buyer_hash=eq.${buyerHash}&select=referral_code_id&limit=1`, null, null, env);
  if (existing?.[0]?.referral_code_id) {
    const codeRows = await db("GET", `/store_return_codes?id=eq.${encodeURIComponent(existing[0].referral_code_id)}&select=id,code_last4,encrypted_code,expires_at&limit=1`, null, null, env);
    if (codeRows?.[0]) return { referralCode: decryptJson(codeRows[0].encrypted_code, env).code, give: Number(config.referral_give_amount), get: Number(config.referral_get_amount), codeId: codeRows[0].id, expiresAt: codeRows[0].expires_at };
  }
  const coupon = await createBuyerCode({ email: buyerEmail, buyerHash, sourceSite: "jardins-outpost", purpose: "referral_give", type: "fixed", value: Number(config.referral_get_amount), repeatNumber: 1 }, { tenant, env });
  await db("POST", "/store_return_loyalty?on_conflict=tenant_id,buyer_hash", { tenant_id: tenant, buyer_hash: buyerHash, referral_code_id: coupon.id }, { Prefer: "resolution=merge-duplicates" }, env);
  await db("POST", "/store_return_referrals", { tenant_id: tenant, referral_code_id: coupon.id, referrer_hash: buyerHash, state: "open" }, { Prefer: "resolution=ignore-duplicates" }, env);
  return { referralCode: coupon.code, give: Number(config.referral_give_amount), get: Number(config.referral_get_amount), expiresAt: coupon.expiresAt };
}

module.exports = { settingsFor, createBuyerCode, codeFromCard, validateAndRedeem, activateSameSiteCoupon, issueReferralReward, createReferralLink };
