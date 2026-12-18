const { normalizedEmail, digest, tenantId, db, rpc, encryptJson, signupUrlBase } = require("./shared");
const { ruleForSite, normalizeSite } = require("./siteRules");
const { settingsFor, createBuyerCode, issueReferralReward } = require("./codes");

async function recordRealOrder(order, options = {}) {
  const env = options.env || process.env;
  const tid = options.tenant || tenantId(env);
  const site = normalizeSite(order?.sourceSite || order?.marketplace);
  const orderKey = String(order?.sourceOrderId || order?.orderId || "").trim();
  const rawEmail = order?.buyerEmail || order?.email;
  const email = rawEmail ? normalizedEmail(rawEmail) : null;
  const buyerId = String(order?.buyerId || "").trim().slice(0, 240);
  if (!email && !buyerId) throw new Error("A real buyer email or stable marketplace buyer ID is required.");
  const buyerHash = email ? digest(`buyer:${email}`, env) : digest(`buyerid:${site}:${buyerId}`, env);
  const item = order?.item || {};
  // Fail closed on the protected card; never mint coupons or cards for it.
  const { validateItem } = require("./shared");
  validateItem({ ...item, title: item.title || order?.itemTitle, sku: item.sku || order?.itemSku });
  if (!site || !orderKey || orderKey.length > 200) throw new Error("A real marketplace site and order ID are required.");
  const total = Number(order?.total);
  if (!Number.isFinite(total) || total < 0) throw new Error("A valid paid order total is required.");
  const itemData = {
    sku: item.sku || order?.itemSku || null,
    title: item.title || order?.itemTitle || null,
    category: item.category || order?.category || null,
    imageUrl: item.imageUrl || item.image_url || null,
    storeUrl: item.storeUrl || item.store_url || item.link || null,
  };
  const applied = await rpc("store_return_apply_order", {
    p_tenant_id: tid,
    p_source_site: site,
    p_source_order_id: orderKey,
    p_buyer_hash: buyerHash,
    p_buyer_email: email,
    p_currency: String(order.currency || "USD").toUpperCase(),
    p_total: total,
    p_item_sku: itemData.sku,
    p_item_title: itemData.title,
    p_category: itemData.category,
    p_item_data: itemData,
    p_source_event_id: order.sourceEventId ? String(order.sourceEventId) : null,
    p_paid_at: order.paidAt || new Date().toISOString(),
  }, env);
  if (!applied?.ok) throw new Error(`Could not record the order${applied?.reason ? `: ${applied.reason}` : ""}.`);
  const repeatNumber = Math.max(1, Number(applied.paid_orders) || 1);
  const rule = ruleForSite(site);
  const config = await settingsFor(tid, env);
  async function existingCode(purpose) {
    const rows = await db("GET", `/store_return_codes?tenant_id=eq.${encodeURIComponent(tid)}&source_order_id=eq.${encodeURIComponent(applied.order_id)}&buyer_hash=eq.${encodeURIComponent(buyerHash)}&purpose=eq.${purpose}&select=id,encrypted_code,expires_at,discount_type,discount_value,gift_sku,site_coupon_state,external_coupon_id&limit=1`, null, null, env);
    if (!rows?.[0]) return null;
    const value = require("./shared").decryptJson(rows[0].encrypted_code, env);
    return { id: rows[0].id, code: value.code, purpose, discountType: rows[0].discount_type, discountValue: Number(rows[0].discount_value), giftSku: rows[0].gift_sku, siteCouponState: rows[0].site_coupon_state, externalCouponId: rows[0].external_coupon_id, expiresAt: rows[0].expires_at };
  }
  const nextCode = await existingCode("next_purchase") || await createBuyerCode({ email, buyerHash, sourceSite: site, sourceOrderId: applied.order_id, repeatNumber }, { tenant: tid, env });
  let sameSiteCode = null;
  if (rule.card === "same_site_repeat") sameSiteCode = await existingCode("same_site_repeat") || await createBuyerCode({ email, buyerHash, sourceSite: site, sourceOrderId: applied.order_id, purpose: "same_site_repeat", value: Number(config.next_purchase_discount_pct) }, { tenant: tid, env });

  const loyaltyRewards = [];
  const rewardRows = await db("GET", `/store_return_codes?tenant_id=eq.${encodeURIComponent(tid)}&source_order_id=eq.${encodeURIComponent(applied.order_id)}&buyer_hash=eq.${encodeURIComponent(buyerHash)}&purpose=eq.loyalty&select=id,encrypted_code,expires_at,discount_value&limit=10`, null, null, env);
  for (const row of rewardRows || []) loyaltyRewards.push({ id: row.id, code: require("./shared").decryptJson(row.encrypted_code, env).code, discountType: "fixed", discountValue: Number(row.discount_value), expiresAt: row.expires_at });
  const rewardTarget = Math.min(10, Number(applied.rewards_due) || 0);
  while (loyaltyRewards.length < rewardTarget) loyaltyRewards.push(await createBuyerCode({ email, buyerHash, sourceSite: site, sourceOrderId: applied.order_id, purpose: "loyalty", type: "fixed", value: Number(config.loyalty_reward_amount), repeatNumber }, { tenant: tid, env }));

  let freeGift = null;
  if (applied.gift_due && config.free_gift_enabled && config.free_gift_sku) {
    freeGift = await existingCode("free_gift") || await createBuyerCode({ email, buyerHash, sourceSite: site, sourceOrderId: applied.order_id, purpose: "free_gift", type: "gift", value: 0, giftSku: config.free_gift_sku, repeatNumber }, { tenant: tid, env });
  }

  const storeUrl = require("./shared").storeOrigin(env);
  const signupUrl = rule.signupQr
    ? `${signupUrlBase(env)}?${new URLSearchParams({ site, card: applied.order_id, code: nextCode.code }).toString()}`
    : null;
  await db("POST", "/store_return_cards?on_conflict=order_id", {
    tenant_id: tid,
    order_id: applied.order_id,
    source_site: site,
    encrypted_code: require("./shared").encryptJson({ nextPurchaseCode: nextCode.code, sameSiteCode: sameSiteCode?.code || null, loyaltyCodes: loyaltyRewards.map((c) => c.code), freeGiftCode: freeGift?.code || null, item: itemData, orderId: applied.order_id }, env),
    qr_signup_url: signupUrl,
  }, { Prefer: "resolution=ignore-duplicates,return=representation" }, env);

  const loyaltyRows = await db("GET", `/store_return_loyalty?tenant_id=eq.${encodeURIComponent(tid)}&buyer_hash=eq.${encodeURIComponent(buyerHash)}&select=points&limit=1`, null, null, env);
  return {
    ok: true,
    duplicate: !applied.inserted,
    orderId: applied.order_id,
    buyerHash,
    sourceSite: site,
    nextPurchaseCode: nextCode.code,
    nextPurchaseExpiresAt: nextCode.expiresAt,
    nextPurchaseDiscount: { type: nextCode.discountType, value: nextCode.discountValue },
    sameSiteDiscount: sameSiteCode ? { code: sameSiteCode.code, state: sameSiteCode.siteCouponState || "pending", platformCouponId: sameSiteCode.externalCouponId || null } : null,
    loyaltyPointsEarned: Number(applied.points_earned) || 0,
    loyaltyPoints: Number(applied.points ?? loyaltyRows?.[0]?.points) || 0,
    loyaltyRewards,
    freeGift,
    card: { url: `${new URL(signupUrlBase(env)).origin}/api/store-return/card?orderId=${encodeURIComponent(applied.order_id)}`, rule: rule.card },
    signupUrl,
  };
}

async function recordRedemptionOrder({ checkoutRef, stripeSessionId, paymentIntentId, orderId, tenant = tenantId(), env = process.env }) {
  const redeemed = await rpc("store_return_confirm_redemption", {
    p_tenant_id: tenant,
    p_checkout_ref: String(checkoutRef || ""),
    p_stripe_session_id: stripeSessionId ? String(stripeSessionId) : null,
    p_payment_intent_id: paymentIntentId ? String(paymentIntentId) : null,
    p_store_order_id: String(orderId || ""),
  }, env);
  if (!redeemed?.ok) throw new Error(`Redemption could not be confirmed: ${redeemed?.reason || "unknown"}.`);
  if (redeemed.purpose !== "referral_give" || !redeemed.referrer_hash || redeemed.buyer_hash === redeemed.referrer_hash) return { ...redeemed, rewardsIssued: [] };

  const orderRows = await db("GET", `/store_return_orders?tenant_id=eq.${encodeURIComponent(tenant)}&source_site=eq.jardins-outpost&source_order_id=eq.${encodeURIComponent(orderId)}&select=id&limit=1`, null, null, env);
  if (!orderRows?.length) return { ...redeemed, rewardsIssued: [] };
  const referredOrderId = orderRows[0].id;
  let relationships = await db("GET", `/store_return_referrals?tenant_id=eq.${encodeURIComponent(tenant)}&referred_hash=eq.${encodeURIComponent(redeemed.buyer_hash)}&select=id,state,reward_code_id&limit=1`, null, null, env);
  let relation = relationships?.[0];
  if (!relation) {
    const inserted = await db("POST", "/store_return_referrals?on_conflict=tenant_id,referred_hash", {
      tenant_id: tenant, referral_code_id: redeemed.code_id, referrer_hash: redeemed.referrer_hash,
      referred_hash: redeemed.buyer_hash, state: "qualified", referred_order_id: referredOrderId, qualified_at: new Date().toISOString(),
    }, { Prefer: "resolution=ignore-duplicates,return=representation" }, env);
    relation = Array.isArray(inserted) ? inserted[0] : inserted;
    if (!relation) {
      relationships = await db("GET", `/store_return_referrals?tenant_id=eq.${encodeURIComponent(tenant)}&referred_hash=eq.${encodeURIComponent(redeemed.buyer_hash)}&select=id,state,reward_code_id&limit=1`, null, null, env);
      relation = relationships?.[0];
    }
  }
  if (!relation || relation.state === "rewarded") return { ...redeemed, rewardsIssued: [] };

  const config = await settingsFor(tenant, env);
  const reward = await issueReferralReward({ referralId: relation.id, sourceOrderId: referredOrderId, referrerHash: redeemed.referrer_hash, amount: Number(config.referral_give_amount) }, { tenant, env });
  if (reward.issued) await db("POST", "/store_return_inbox", { tenant_id: tenant, kind: "referral_reward", title: "Referral reward earned", detail: "A referred buyer placed their first paid order.", related_id: reward.id }, { Prefer: "return=minimal" }, env);
  return { ...redeemed, rewardsIssued: reward.issued ? [reward] : [] };
}

module.exports = { recordRealOrder, recordRedemptionOrder };
