const fs = require("fs"),
  path = require("path");
const { requireSession } = require("../../../lib/requireSession");
const { safeSlug } = require("../../../tools/app-customizer");
const PLANS = { starter: "CUSTOMIZER_STARTER_PRICE_ID", pro: "CUSTOMIZER_PRO_PRICE_ID" };
module.exports = async function (req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const secret = process.env.STRIPE_SECRET_KEY,
    priceEnv = PLANS[req.body?.plan];
  if (!secret || !secret.startsWith("sk_test_"))
    return res.status(503).json({ ok: false, error: "Stripe test-mode key is not configured." });
  const price = process.env[priceEnv];
  if (!price) return res.status(503).json({ ok: false, error: "The selected test price is not configured." });
  let copySlug;
  try {
    copySlug = safeSlug(req.body?.copySlug);
    const copyPath = path.join(process.cwd(), "customizer-output", copySlug, "copy.json");
    if (!fs.existsSync(copyPath)) throw new Error();
  } catch {
    return res.status(400).json({ ok: false, error: "Choose an existing customized copy." });
  }
  const params = new URLSearchParams({
    mode: "subscription",
    "line_items[0][price]": price,
    "line_items[0][quantity]": "1",
    "subscription_data[trial_period_days]": "14",
    success_url: `${process.env.APP_BASE_URL || "http://localhost:3001"}/app-customizer?checkout=success`,
    cancel_url: `${process.env.APP_BASE_URL || "http://localhost:3001"}/app-customizer?checkout=cancelled`,
    client_reference_id: copySlug,
    "metadata[copy_slug]": copySlug,
    "subscription_data[metadata][copy_slug]": copySlug,
  });
  if (
    !require("../../../lib/ads/tracking").checkout(
      params,
      req.body,
      JSON.parse(process.env.ADS_STRIPE_CODES || "{}"),
    )
  )
    return res.status(400).json({ ok: false, error: "Invalid discount or referral code." });
  try {
    const r = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: params,
    });
    const data = await r.json();
    if (!r.ok)
      return res.status(502).json({ ok: false, error: "Stripe test checkout could not be created." });
    return res.status(200).json({ ok: true, url: data.url });
  } catch {
    return res.status(502).json({ ok: false, error: "Stripe is not reachable." });
  }
};
