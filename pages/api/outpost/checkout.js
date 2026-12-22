const { createClient } = require("@supabase/supabase-js");
const { enforceCustomerRateLimit } = require("../../../lib/customerRateLimit");
const { sessionParams } = require("../../../lib/ads/outpost");
const { STORE_URL } = require("../../../lib/myStore");

export const config = { api: { bodyParser: { sizeLimit: "8kb" } } };
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  const env = process.env,
    owner = env.PLATFORM_OWNER_TENANT_ID,
    key = env.OUTPOST_STRIPE_SECRET_KEY;
  if (
    !owner ||
    !key?.startsWith(env.OUTPOST_LIVE === "YES" ? "sk_live_" : "sk_test_") ||
    !env.OUTPOST_STRIPE_WEBHOOK_SECRET
  )
    return res.status(503).send("Checkout is unavailable.");
  if (req.headers.origin !== (env.OUTPOST_ORIGIN || STORE_URL)) return res.status(403).end();
  const id = req.body?.productId;
  if (typeof id !== "string" || !/^[a-f0-9-]{36}$/i.test(id))
    return res.status(400).send("Choose a product.");
  if (
    !(await enforceCustomerRateLimit({ tenantId: owner }, res, "outpost-checkout", {
      max: 120,
      windowSeconds: 60,
    }))
  )
    return;
  try {
    const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
    const { data, error } = await db
      .from("products")
      .select(
        "sku,title,price,quantity,reserved_quantity,published,status,image_url,slug,shipping_type,shipping_cost",
      )
      .eq("tenant_id", owner)
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    const params = await sessionParams(data, req.body, async (ref) => {
      const result = await db
        .from("ads_campaigns")
        .select("plan,status")
        .eq("tenant_id", owner)
        .contains("refs", [ref])
        .maybeSingle();
      if (result.error) throw result.error;
      return result.data;
    });
    if (!params)
      return res
        .status(422)
        .send("Check the product, availability, shipping and promotion code. Nothing was charged.");
    const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: params,
      signal: AbortSignal.timeout(12000),
    });
    const result = await response.json();
    if (!response.ok || !result.url)
      return res.status(422).send("Stripe could not accept this checkout. Check the code and try again.");
    return res.redirect(303, result.url);
  } catch {
    return res.status(503).send("Could not start checkout. Please try again.");
  }
}
