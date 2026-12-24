const SECRET_CHECKS: { id: string; label: string; keys: string[]; anyKeys?: string[]; unused?: boolean }[] = [
  { id: "ebay-app", label: "eBay app", keys: ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET", "NEXT_PUBLIC_EBAY_RUNAME"] },
  // Etsy and Amazon are not used for this workspace: never checked, never flagged.
  { id: "etsy-app", label: "Etsy app", keys: ["ETSY_KEYSTRING", "ETSY_SHARED_SECRET", "ETSY_REDIRECT_URI"], unused: true },
  { id: "amazon-app", label: "Amazon Seller Central app", keys: ["AMAZON_CLIENT_ID", "AMAZON_CLIENT_SECRET"], unused: true },
  { id: "facebook", label: "Facebook Marketplace", keys: ["FB_ACCESS_TOKEN", "FB_PAGE_ID"] },
  { id: "facebook-oauth", label: "Facebook OAuth app", keys: ["FACEBOOK_APP_ID", "FACEBOOK_APP_SECRET"] },
  { id: "instagram", label: "Instagram", keys: ["IG_USER_ID"], anyKeys: ["IG_ACCESS_TOKEN", "INSTAGRAM_ACCESS_TOKEN"] },
  { id: "instagram-oauth", label: "Instagram OAuth app", keys: ["INSTAGRAM_CLIENT_ID", "INSTAGRAM_CLIENT_SECRET"] },
  { id: "tiktok", label: "TikTok Shop", keys: ["TIKTOK_SHOP_APP_KEY", "TIKTOK_SHOP_APP_SECRET"], anyKeys: ["TIKTOK_SHOP_SERVICE_ID", "NEXT_PUBLIC_TIKTOK_SHOP_SERVICE_ID"], unused: true },
  { id: "tiktok-social-app", label: "TikTok social app", keys: ["TIKTOK_CLIENT_SECRET"], anyKeys: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_ID"] },
  // The saved Pinterest login in the credential store is the real connection;
  // the env fallback accepts the old name too, and the board is picked in the app.
  { id: "pinterest", label: "Pinterest", keys: [], anyKeys: ["PINTEREST_ACCESS_TOKEN", "PINTEREST_TOKEN"] },
  { id: "whatnot", label: "Whatnot", keys: ["WHATNOT_API_TOKEN"] },
  { id: "woocommerce", label: "WooCommerce", keys: ["WOOCOMMERCE_STORE_URL", "WOOCOMMERCE_CONSUMER_KEY", "WOOCOMMERCE_CONSUMER_SECRET"] },
  { id: "bonanza", label: "Bonanza", keys: ["BONANZA_DEV_ID", "BONANZA_CERT_ID", "BONANZA_ACCESS_TOKEN"] },
  { id: "supabase", label: "Supabase service connection", keys: ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"] },
  { id: "stripe", label: "Stripe", keys: ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET"] },
  { id: "payhip", label: "Payhip", keys: ["PAYHIP_API_KEY"] },
];

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return Response.json({ ok: false, error: "Method not allowed" }, { status: 405 });
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !serviceKey) return Response.json({ ok: false, error: "Health snapshot storage is not configured" }, { status: 503 });

  const checkedAt = new Date().toISOString();
  const checks = SECRET_CHECKS.filter((check) => !check.unused).map(({ id, label, keys, anyKeys = [] }) => {
    const missing = keys.filter((key) => !Deno.env.get(key)?.trim());
    if (anyKeys.length && !anyKeys.some((key) => Deno.env.get(key)?.trim())) missing.push(anyKeys.join(" or "));
    return {
      id,
      label,
      status: missing.length ? "missing_key" : "ok",
      detail: missing.length ? `Add ${missing.join(" and ")} in the server's secret settings.` : "Required credentials are configured.",
      checked_at: checkedAt,
    };
  });

  const response = await fetch(`${url}/rest/v1/connection_keeper_status?on_conflict=id`, {
    method: "POST",
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify(checks),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return Response.json({ ok: false, error: `Health snapshot write failed (HTTP ${response.status})` }, { status: 502 });
  return Response.json({ ok: true, checkedAt, checks });
});
