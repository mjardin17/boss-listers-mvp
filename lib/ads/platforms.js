"use strict";
// Compile a serializable dry run. No credentials in the preview. Campaigns are
// created disabled, linked by symbolic IDs and only enabled as the final call.
const { PinterestShopConnector } = require("../channels/PinterestShopConnector");
function settings(platform, e = process.env) {
  const prefix = platform.toUpperCase();
  const account = e[`${prefix}_ADS_ACCOUNT`];
  const token = e[`${prefix}_ADS_TOKEN`];
  const headers = platform === "tiktok" ? { "Access-Token": token } : { Authorization: `Bearer ${token}` };
  if (platform === "google") headers["developer-token"] = e.GOOGLE_ADS_DEVELOPER_TOKEN;
  const base = {
    meta: `https://graph.facebook.com/${e.META_ADS_VERSION || "v24.0"}/`,
    google: `https://googleads.googleapis.com/${e.GOOGLE_ADS_VERSION || "v23"}/customers/${account}/`,
    pinterest: `https://api.pinterest.com/v5/ad_accounts/${account}/`,
    tiktok: "https://business-api.tiktok.com/open_api/v1.3/",
  }[platform];
  return { base, headers, account, token };
}
async function send(platform, path, body, e = process.env, request = fetch, method = "POST") {
  const { base, headers, token, account } = settings(platform, e);
  if (!base || !account || !token || Object.values(headers).some((v) => !v))
    throw Error("Missing ad credentials");
  const r = await request((path.startsWith(":") ? base.slice(0, -1) : base) + path, {
    method,
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  const j = await r.json();
  if (
    !r.ok ||
    j.success === false ||
    j.error ||
    j.partialFailureError ||
    j.code ||
    j.items?.some((i) => i.exceptions?.length)
  )
    throw Error(`${platform} rejected ${path.split("/").pop()}`);
  return j;
}
function state(platform, id, enabled, e = process.env) {
  const status = enabled ? "ENABLED" : "PAUSED";
  if (platform === "meta") return [id, { status: enabled ? "ACTIVE" : "PAUSED" }];
  if (platform === "google")
    return [
      "campaigns:mutate",
      { operations: [{ update: { resourceName: id, status }, updateMask: "status" }] },
    ];
  if (platform === "pinterest")
    return ["campaigns", [{ id, status: enabled ? "ACTIVE" : "PAUSED" }], "PATCH"];
  return [
    "campaign/status/update/",
    {
      advertiser_id: e.TIKTOK_ADS_ACCOUNT,
      campaign_ids: [id],
      operation_status: enabled ? "ENABLE" : "DISABLE",
    },
  ];
}
function compile(p, date, e = process.env, pinterestLogin = undefined) {
  const { platform, ads, budget, ref, item } = p;
  const pinterest = pinterestLogin === undefined
    ? { accessToken: e.PINTEREST_ACCESS_TOKEN || e.PINTEREST_TOKEN, boardId: e.PINTEREST_BOARD_ID }
    : pinterestLogin;
  const { account, base, token } = settings(platform, e);
  const missing = [],
    steps = [];
  const need = (v, k) => {
    if (!v) missing.push(k);
    return v || `<${k}>`;
  };
  const acct = need(account, "account");
  if (!token) missing.push("ads token");
  if (platform === "google" && !e.GOOGLE_ADS_DEVELOPER_TOKEN) missing.push("developer token");
  if (platform === "pinterest" && !pinterest?.accessToken) missing.push("pin token");
  if (["google", "tiktok"].includes(platform) && e[platform.toUpperCase() + "_ADS_TIMEZONE"] !== "UTC")
    missing.push("UTC account timezone");
  const aud = JSON.parse(e.ADS_AUDIENCES || "{}")[platform] || {};
  const createLookalike = platform === "meta" && !aud.lookalike && e.META_REPEAT_SEED_ID;
  const include = [
      createLookalike ? "@lookalike" : need(aud.lookalike, "repeat lookalike"),
      need(aud.viewers, "viewers"),
    ],
    exclude = [need(aud.recent, "recent buyers")];
  const add = (key, path, body) => steps.push({ key, path, body });
  const name = `BL ${ref}`,
    end = `${date}T23:59:00Z`,
    micros = Math.round(budget * 1e6);
  if (platform === "meta") {
    const path = `act_${acct}/`;
    add("campaign", path + "campaigns", {
      name,
      objective: "OUTCOME_TRAFFIC",
      special_ad_categories: [],
      status: "PAUSED",
      is_adset_budget_sharing_enabled: false,
    });
    if (createLookalike)
      add("lookalike", path + "customaudiences", {
        name: `${name} repeat buyers 1%`,
        subtype: "LOOKALIKE",
        origin_audience_id: e.META_REPEAT_SEED_ID,
        lookalike_spec: { type: "similarity", ratio: 0.01, country: "US" },
      });
    add("group", path + "adsets", {
      name,
      campaign_id: "@campaign",
      lifetime_budget: Math.round(budget * 100),
      end_time: end,
      billing_event: "IMPRESSIONS",
      optimization_goal: "LINK_CLICKS",
      bid_strategy: "LOWEST_COST_WITHOUT_CAP",
      status: "ACTIVE",
      targeting: {
        geo_locations: { countries: ["US"] },
        publisher_platforms: ["facebook", "instagram"],
        custom_audiences: include.map((id) => ({ id })),
        excluded_custom_audiences: exclude.map((id) => ({ id })),
        targeting_automation: { advantage_audience: 0 },
      },
    });
    ads.forEach((a, i) => {
      add(`creative${i}`, path + "adcreatives", {
        name: a.ref,
        object_story_spec: {
          page_id: need(e.FB_PAGE_ID, "page"),
          link_data: { link: a.url, picture: a.image, message: a.caption, name: a.headline },
        },
      });
      add(`ad${i}`, path + "ads", {
        name: a.ref,
        adset_id: "@group",
        creative: { creative_id: `@creative${i}` },
        status: "ACTIVE",
      });
    });
  } else if (platform === "google") {
    const create = (key, type, obj) => add(key, type + ":mutate", { operations: [{ create: obj }] });
    create("budget", "campaignBudgets", {
      name,
      // Search can deliver twice its average daily budget in one day.
      amountMicros: String(Math.floor(micros / 2)),
      explicitlyShared: false,
      deliveryMethod: "STANDARD",
    });
    create("campaign", "campaigns", {
      name,
      status: "PAUSED",
      campaignBudget: "@budget",
      advertisingChannelType: "SEARCH",
      targetSpend: {},
      endDateTime: `${date} 23:59:00`,
      containsEuPoliticalAdvertising: "DOES_NOT_CONTAIN_EU_POLITICAL_ADVERTISING",
      networkSettings: { targetGoogleSearch: true, targetSearchNetwork: false, targetContentNetwork: false },
    });
    create("group", "adGroups", {
      name,
      campaign: "@campaign",
      type: "SEARCH_STANDARD",
      status: "ENABLED",
      targetingSetting: { targetRestrictions: [{ targetingDimension: "AUDIENCE", bidOnly: false }] },
    });
    add("criteria", "adGroupCriteria:mutate", {
      operations: [
        {
          keyword: {
            text: item.title
              .replace(/[^a-zA-Z0-9 ]/g, " ")
              .trim()
              .slice(0, 70),
            matchType: "PHRASE",
          },
        },
        ...[...include, ...exclude].map((id) => ({
          userList: { userList: `customers/${acct}/userLists/${id}` },
          negative: exclude.includes(id),
        })),
      ].map((c) => ({ create: { adGroup: "@group", ...c } })),
    });
    ads.forEach((a, i) =>
      create(`ad${i}`, "adGroupAds", {
        adGroup: "@group",
        status: "ENABLED",
        ad: {
          finalUrls: [a.url],
          responsiveSearchAd: {
            headlines: [a.headline.slice(0, 30), "Explore Jardins Outpost", `Shop for $${item.price}`].map(
              (text) => ({ text }),
            ),
            descriptions: [
              { text: a.caption.slice(0, 90) },
              { text: "See listing photos and details before you buy." },
            ],
          },
        },
      }),
    );
  } else if (platform === "pinterest") {
    need(pinterest?.boardId, "board");
    add("campaign", "campaigns", [
      {
        ad_account_id: acct,
        name,
        objective_type: "CONSIDERATION",
        status: "PAUSED",
        lifetime_spend_cap: micros,
      },
    ]);
    add("group", "ad_groups", [
      {
        campaign_id: "@campaign",
        name,
        status: "ACTIVE",
        budget_in_micro_currency: micros,
        budget_type: "LIFETIME",
        end_time: Date.parse(end) / 1000,
        billable_event: "CLICKTHROUGH",
        bid_strategy_type: "AUTOMATIC_BID",
        targeting_spec: { AUDIENCE_INCLUDE: include, AUDIENCE_EXCLUDE: exclude, LOCATION: ["US"] },
      },
    ]);
    ads.forEach((a, i) => {
      add(`pin${i}`, "pin", { title: a.headline, description: a.caption, image_url: a.image, url: a.url });
      add(`ad${i}`, "ads", [
        {
          name: a.ref,
          ad_group_id: "@group",
          pin_id: `@pin${i}`,
          creative_type: "REGULAR",
          status: "ACTIVE",
        },
      ]);
    });
  } else if (platform === "tiktok") {
    const advertiser_id = acct;
    add("campaign", "campaign/create/", {
      advertiser_id,
      campaign_name: name,
      objective_type: "TRAFFIC",
      budget_mode: "BUDGET_MODE_TOTAL",
      budget,
      operation_status: "DISABLE",
    });
    add("group", "adgroup/create/", {
      advertiser_id,
      campaign_id: "@campaign",
      adgroup_name: name,
      placement_type: "PLACEMENT_TYPE_AUTOMATIC",
      promotion_type: "WEBSITE",
      location_ids: ["6252001"],
      audience_ids: include,
      excluded_audience_ids: exclude,
      budget_mode: "BUDGET_MODE_TOTAL",
      budget,
      schedule_type: "SCHEDULE_START_END",
      schedule_start_time: "@start",
      schedule_end_time: `${date} 23:59:00`,
      optimization_goal: "CLICK",
      billing_event: "CPC",
      bid_type: "BID_TYPE_NO_BID",
      pacing: "PACING_MODE_SMOOTH",
    });
    const video = JSON.parse(e.TIKTOK_ADS_VIDEOS || "{}")[item.sku];
    ads.forEach((a, i) =>
      add(`ad${i}`, "ad/create/", {
        advertiser_id,
        adgroup_id: "@group",
        creatives: [
          {
            ad_name: a.ref,
            ad_format: "SINGLE_VIDEO",
            identity_type: "CUSTOMIZED_USER",
            identity_id: need(e.TIKTOK_ADS_IDENTITY, "identity"),
            video_id: need(video, "video"),
            ad_text: a.caption,
            landing_page_url: a.url,
            call_to_action: "SHOP_NOW",
          },
        ],
      }),
    );
  } else throw Error("Unsupported channel");
  const [path, body, method] = state(platform, "@campaign", true, e);
  steps.push({ key: "enable", path, body, method: method || "POST" });
  return { base, steps, missing: [...new Set(missing)] };
}
async function execute(platform, preview, onCampaign, e = process.env, request = fetch, tenantId = e.PLATFORM_OWNER_TENANT_ID || null) {
  if (preview.missing.length) throw Error("Incomplete preview");
  const ids = { start: new Date(Date.now() + 120000).toISOString().slice(0, 19).replace("T", " ") };
  for (const step of preview.steps) {
    const body = JSON.parse(JSON.stringify(step.body), (k, v) =>
      typeof v === "string" && Object.hasOwn(ids, v.slice(1)) && v.startsWith("@") ? ids[v.slice(1)] : v,
    );
    const path = step.path === "@campaign" ? ids.campaign : step.path;
    const j =
      path === "pin"
        ? await new PinterestShopConnector().createListing(body, { tenantId, env: e, fetchImpl: request })
        : await send(platform, path, body, e, request, step.method);
    if (step.key === "enable") continue;
    const id =
      j.id ||
      j.items?.[0]?.data?.id ||
      j.results?.[0]?.resourceName ||
      j.data?.campaign_id ||
      j.data?.adgroup_id ||
      j.data?.ad_ids?.[0];
    if (!id) throw Error("Missing platform ID");
    ids[step.key] = id;
    if (step.key === "campaign") await onCampaign(id);
  }
  return ids;
}
async function pause(platform, id) {
  const [path, body, method] = state(platform, id, false);
  return send(platform, path, body, process.env, fetch, method);
}
module.exports = { compile, execute, pause, send, settings };
