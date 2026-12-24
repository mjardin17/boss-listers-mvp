// lib/ebayPublishInputs.js
// What eBay needs before an offer can be created, resolved server-side from the
// seller's own account: a category id for the title and the first business
// policy of each kind plus the inventory location. Mirrors what pages/capture.js
// does in the browser (category-suggest + policies routes) so that the
// multi-platform poster can publish to eBay without a browser round trip.
// Never guesses: anything it cannot read throws with a message naming it.

function apiBase() {
  return process.env.EBAY_ENVIRONMENT === "sandbox" ? "https://api.sandbox.ebay.com" : "https://api.ebay.com";
}

async function getJson(url, headers, label) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(`eBay ${label} failed (HTTP ${res.status})`), { statusCode: res.status });
  return body;
}

// The Taxonomy and Metadata APIs are public reference data and want eBay's application
// (client_credentials) token, not the seller's user token.
async function appHeaders(fetchImpl = fetch) {
  const { EBAY_CLIENT_ID, EBAY_CLIENT_SECRET } = process.env;
  if (!EBAY_CLIENT_ID || !EBAY_CLIENT_SECRET) throw new Error("eBay app credentials are not configured");
  const base = apiBase();
  const basic = Buffer.from(`${EBAY_CLIENT_ID}:${EBAY_CLIENT_SECRET}`).toString("base64");
  const tokenRes = await fetchImpl(`${base}/identity/v1/oauth2/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${basic}` },
    body: new URLSearchParams({ grant_type: "client_credentials", scope: "https://api.ebay.com/oauth/api_scope" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!tokenRes.ok) throw new Error(`eBay application token failed (HTTP ${tokenRes.status})`);
  const { access_token: appToken } = await tokenRes.json();
  return { Authorization: `Bearer ${appToken}` };
}

async function suggestCategoryId(title, fetchImpl = fetch) {
  const base = apiBase();
  const headers = await appHeaders(fetchImpl);

  const { categoryTreeId } = await getJson(`${base}/commerce/taxonomy/v1/get_default_category_tree_id?marketplace_id=EBAY_US`, headers, "category tree lookup");
  const suggestions = await getJson(
    `${base}/commerce/taxonomy/v1/category_tree/${categoryTreeId}/get_category_suggestions?q=${encodeURIComponent(title)}`,
    headers,
    "category suggestion"
  );
  const best = suggestions?.categorySuggestions?.[0]?.category;
  if (!best?.categoryId) throw new Error("eBay could not suggest a category for this title");
  return { categoryId: String(best.categoryId), categoryName: best.categoryName };
}

const RULES_TTL_MS = 6 * 60 * 60 * 1000;
const rulesCache = new Map(); // category id -> { at, rules }

/**
 * What eBay asks of a listing in one category: the item details (Taxonomy API
 * getItemAspectsForCategory) and the conditions it accepts (Metadata API
 * getItemConditionPolicies). Both are free and read with the application token.
 * @returns {Promise<{ aspects: {name:string, required:boolean, multi:boolean, listOnly:boolean, values:string[]}[],
 *                     conditions: {id:string, name:string, needs:{id:string, name:string, values:{id:string, name:string}[]}[]}[] }>}
 */
async function categoryRules(categoryId) {
  const id = String(categoryId);
  const saved = rulesCache.get(id);
  if (saved && Date.now() - saved.at < RULES_TTL_MS) return saved.rules;

  const base = apiBase();
  const headers = await appHeaders();
  const { categoryTreeId } = await getJson(`${base}/commerce/taxonomy/v1/get_default_category_tree_id?marketplace_id=EBAY_US`, headers, "category tree lookup");
  const [details, policies] = await Promise.all([
    getJson(`${base}/commerce/taxonomy/v1/category_tree/${categoryTreeId}/get_item_aspects_for_category?category_id=${encodeURIComponent(id)}`, headers, "item details lookup"),
    getJson(`${base}/sell/metadata/v1/marketplace/EBAY_US/get_item_condition_policies?filter=${encodeURIComponent(`categoryIds:{${id}}`)}`, headers, "condition lookup"),
  ]);
  const policy = (policies?.itemConditionPolicies || []).find((p) => String(p.categoryId) === id);
  const rules = {
    aspects: (details?.aspects || []).map((a) => ({
      name: a.localizedAspectName,
      required: a.aspectConstraint?.aspectRequired === true,
      multi: a.aspectConstraint?.itemToAspectCardinality === "MULTI",
      listOnly: a.aspectConstraint?.aspectMode === "SELECTION_ONLY",
      ...(typeof a.aspectConstraint?.aspectEnabledForVariations === "boolean" ? { variation: a.aspectConstraint.aspectEnabledForVariations } : {}),
      values: (a.aspectValues || []).map((v) => v.localizedValue),
    })),
    conditions: (policy?.itemConditions || []).map((c) => ({
      id: String(c.conditionId),
      name: c.conditionDescription,
      // eBay only returns `usage` on a descriptor that is required (e.g. "Card Condition" on trading cards).
      needs: (c.conditionDescriptors || [])
        .filter((d) => d.conditionDescriptorConstraint?.usage === "REQUIRED")
        .map((d) => ({
          id: String(d.conditionDescriptorId),
          name: d.conditionDescriptorName,
          values: (d.conditionDescriptorValues || []).map((v) => ({ id: String(v.conditionDescriptorValueId), name: v.conditionDescriptorValueName })),
        })),
    })),
  };
  rulesCache.set(id, { at: Date.now(), rules });
  return rules;
}

/**
 * The seller's default shipping policy: the one eBay marks as default, else the first one eBay
 * returns. eBay has retired that mark and may send none, so `why` says which of the two it was.
 */
function defaultShippingPolicy(list) {
  const marked = list.find((p) => (p.categoryTypes || []).some((c) => c.default === true && c.name === "ALL_EXCLUDING_MOTORS_VEHICLES"));
  return { policy: marked || list[0], why: marked ? "default" : list.length > 1 ? "first" : "only" };
}

const chargesByWeight = (policy) => (policy?.shippingOptions || []).some((o) => o.costType === "CALCULATED");

// userAccessToken: the seller's own eBay access token (EbayConnector._getAccessToken(tenantId)).
// useDefaultShipping: pick the shipping policy and say how it was picked: the seller's saved choice
// (savedShippingId) wins, else defaultShippingPolicy(). A saved choice that eBay no longer has comes
// back as why "gone" with no policy, never as a different one.
// Without it the first policy is used, as the existing posting paths always have.
async function resolvePolicies(userAccessToken, { useDefaultShipping = false, savedShippingId = null } = {}) {
  const base = apiBase();
  const headers = { Authorization: `Bearer ${userAccessToken}`, "Content-Language": "en-US" };
  const [fulfillment, payment, ret, locations] = await Promise.all([
    getJson(`${base}/sell/account/v1/fulfillment_policy?marketplace_id=EBAY_US`, headers, "shipping policies"),
    getJson(`${base}/sell/account/v1/payment_policy?marketplace_id=EBAY_US`, headers, "payment policies"),
    getJson(`${base}/sell/account/v1/return_policy?marketplace_id=EBAY_US`, headers, "return policies"),
    getJson(`${base}/sell/inventory/v1/location`, headers, "inventory locations"),
  ]);
  const shippingPolicies = fulfillment?.fulfillmentPolicies || [];
  let picked = { policy: shippingPolicies[0] };
  if (useDefaultShipping && savedShippingId && shippingPolicies.length) {
    const saved = shippingPolicies.find((p) => p.fulfillmentPolicyId === savedShippingId);
    picked = { policy: saved, why: saved ? "saved" : "gone" };
  } else if (useDefaultShipping) {
    picked = defaultShippingPolicy(shippingPolicies);
  }
  const shipping = picked.policy;
  const policies = {
    fulfillment_policy_id: shipping?.fulfillmentPolicyId,
    payment_policy_id: payment?.paymentPolicies?.[0]?.paymentPolicyId,
    return_policy_id: ret?.returnPolicies?.[0]?.returnPolicyId,
    merchant_location_key: locations?.locations?.[0]?.merchantLocationKey,
  };
  const missing = Object.entries(policies).filter(([k, v]) => !v && !(k === "fulfillment_policy_id" && picked.why === "gone")).map(([k]) => k);
  if (missing.length) throw new Error(`eBay account is missing: ${missing.join(", ")}`);
  // Which policies those ids are, so a preview can say so in words.
  return {
    ...policies,
    names: { shipping: shipping?.name || "", payment: payment.paymentPolicies[0].name, returns: ret.returnPolicies[0].name },
    needs_weight: chargesByWeight(shipping),
    ...(useDefaultShipping ? { shipping_choice: { why: picked.why, options: shippingPolicies.map((p) => ({ id: p.fulfillmentPolicyId, name: p.name, by_weight: chargesByWeight(p) })) } } : {}),
  };
}

module.exports = { suggestCategoryId, categoryRules, resolvePolicies };
