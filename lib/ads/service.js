"use strict";
const { createClient } = require("@supabase/supabase-js");
const { isDeepStrictEqual } = require("node:util");
const { refreshCatalog } = require("../metaCatalogRefresh");
const { FacebookConnector } = require("../channels/apiConnectors");
const { postPhotoByUrl, PUBLISH_CONFIRM } = require("../socialMediaPosters");
const { PinterestShopConnector } = require("../channels/PinterestShopConnector");
const {
  catalog,
  day,
  rank,
  creative,
  organic,
  platforms,
  totals,
  stopReason,
  link,
  code,
} = require("./brain");
const { execute, compile, pause, send } = require("./platforms");
const { eventRow, fromOrder, relay, seeds } = require("./tracking");
const { feedback } = require("./learning");
const { libraryCounts, hook } = require("./research");
const env = process.env;
const limits = () => ({
  cap: Number(env.ADS_DAILY_CAP || 0),
  target: Number(env.ADS_MAX_CPA || 0),
  channels: env.ADS_CHANNELS?.split(",") || platforms,
});
async function result(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}
async function pages(make) {
  const rows = [];
  for (;;) {
    const batch = await result(make().range(rows.length, rows.length + 499));
    rows.push(...batch);
    if (batch.length < 500) return rows;
  }
}
function summary(rows, events, history) {
  const campaigns = rows.map(({ id, plan, status, day, reason, lesson, remote_id, remote_ads }) => {
    const matches = events.filter((e) => e.campaign_id === id);
    const ads = plan.ads.map((a) => ({
      ...a,
      remoteId: remote_ads?.[a.ref],
      ...totals(matches.filter((e) => e.ref === a.ref)),
    }));
    // Never expose provider setup (account, audience or video IDs) to Shelfline.
    const { preview, ...publicPlan } = plan;
    return {
      id,
      day,
      status,
      reason,
      lesson,
      remoteId: remote_id,
      plan: { ...publicPlan, ...(preview ? { preview: { missing: preview.missing } } : {}), ads },
      ...totals(matches),
    };
  });
  const ads = campaigns.flatMap((c) => c.plan.ads.map((a) => ({ ...a, campaignId: c.id })));
  return {
    ...totals(events),
    campaigns,
    ads,
    reasons: history,
    referenceCodes: [...campaigns.map((c) => c.plan.ref), ...ads.map((a) => a.ref)],
    pendingProposals: campaigns.filter((c) => c.status === "pending" && c.day === day()),
  };
}
function service(
  owner = env.PLATFORM_OWNER_TENANT_ID,
  db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY),
) {
  if (!owner || owner !== env.PLATFORM_OWNER_TENANT_ID) throw Error("Owner required");
  const read = (table) => db.from(table).select("*").eq("tenant_id", owner);
  const pinterestLogin = async () => {
    try { return await require("../pinterestTenant").resolvePinterestCredentials(owner, { env }); }
    catch { return null; }
  };
  const update = (id, patch) =>
    result(db.from("ads_campaigns").update(patch).eq("tenant_id", owner).eq("id", id).select("id").single());
  const insert = async (slot, plan, status = "pending") => {
    const { error, data } = await db
      .from("ads_campaigns")
      .insert({
        tenant_id: owner,
        day: day(),
        slot,
        plan,
        refs: [plan.ref, ...plan.ads.map((a) => a.ref)],
        status,
        reason: plan.reason,
      })
      .select("id")
      .single();
    if (error?.code === "23505") return null;
    if (error) throw error;
    return data.id;
  };
  const inventory = async () => {
    const products = await pages(() => read("products").eq("status", "active").order("sku"));
    const offers = await pages(() => read("ads_offers").order("sku"));
    return { products, items: catalog(products, offers, Number(env.ADS_FEE_RATE)) };
  };
  async function snapshot() {
    const [rows, events, history] = await Promise.all(
      ["ads_campaigns", "ads_events", "ads_history"].map((table) =>
        pages(() =>
          read(table)
            .order("created_at")
            .order(table === "ads_campaigns" ? "id" : table === "ads_events" ? "event_key" : "campaign_id"),
        ),
      ),
    );
    return { rows, events, feed: summary(rows, events, history) };
  }
  async function decide(id, action) {
    if (!["approve", "decline"].includes(action)) throw Error("Invalid decision");
    const c = await result(read("ads_campaigns").eq("id", id).eq("status", "pending").single());
    const p = c.plan;
    if (action === "decline")
      return result(
        db
          .from("ads_campaigns")
          .update({ status: "declined", reason: `Owner declined $${p.budget} for ${p.platform}.` })
          .eq("tenant_id", owner)
          .eq("id", id)
          .eq("status", "pending")
          .select("status")
          .single(),
      );
    const { cap, target, channels } = limits();
    if (
      env.ADS_LIVE !== "YES" ||
      !env.ADS_WEBHOOK_SECRET ||
      env.ADS_WEBHOOK_SECRET.length < 32 ||
      !channels.includes(p.platform) ||
      !(Number.isFinite(cap) && cap > 0 && target === p.target) ||
      c.day !== day() ||
      Date.now() > Date.parse(c.day + "T23:49Z")
    )
      throw Error("Live launch disabled, limits changed or proposal expired");
    const current = (await inventory()).items.find((i) => i.sku === p.item.sku);
    if (!isDeepStrictEqual(current, p.item) || !(current?.margin > 0)) throw Error("Listing changed");
    const preview = compile(p, c.day, env, p.platform === "pinterest" ? await pinterestLogin() : undefined);
    if (preview.missing.length || !isDeepStrictEqual(preview, p.preview))
      throw Error("Review a fresh dry run");
    const claimed = await result(db.rpc("ads_claim", { owner_id: owner, proposal: id, cap }));
    if (!claimed) throw Error("Already handled or cap reached");
    let remote;
    try {
      const ids = await execute(p.platform, preview, async (remote_id) => {
        remote = remote_id;
        await update(id, { remote_id });
      }, env, fetch, owner);
      await update(id, {
        status: "active",
        remote_ads: Object.fromEntries(p.ads.map((a, i) => [a.ref, ids[`ad${i}`]])),
        reason: `Approved launch: $${p.budget} until 23:59 UTC, stop above $${target} per sale.`,
      });
      return { status: "active" };
    } catch {
      let status = "failed";
      if (remote) {
        try {
          await pause(p.platform, remote);
        } catch {
          status = "needs_review";
        }
      }
      await update(id, {
        status,
        reason: `Launch not confirmed. $${p.budget} remains reserved; verify ${p.platform} before retrying.`,
      });
      throw Error("Check provider");
    }
  }
  async function monitor(c, events) {
    if (!["active", "needs_review", "launching"].includes(c.status) || !c.remote_id) return;
    if (c.status === "launching" && c.day === day()) return;
    const { cap, target } = limits();
    const reason =
      c.status === "needs_review"
        ? "Retry safety pause"
        : c.day < day()
          ? "UTC day ended"
          : !(target > 0 && cap >= c.plan.budget && env.ADS_LIVE === "YES")
            ? "Live permission or spending limit withdrawn"
            : stopReason(c, events, target);
    if (!reason) return;
    try {
      await pause(c.plan.platform, c.remote_id);
    } catch {
      await update(c.id, {
        status: "needs_review",
        reason: `Pause unconfirmed: ${reason} Budget $${c.plan.budget}.`,
      });
      throw Error("Pause not confirmed");
    }
    await update(c.id, { status: "paused", reason: `${reason} Budget $${c.plan.budget}.` });
    if (reason.startsWith("Fatigue")) {
      const fresh = creative(c.plan, "Explore the listing");
      fresh.ads[1].headline = `See the details: ${fresh.item.title}`.slice(0, 90);
      fresh.ads[1].caption = `See more of ${fresh.item.title} · $${fresh.item.price}`.slice(0, 100);
      fresh.reason = `${reason} Replace with fresh copy for $${fresh.budget}; requires new approval.`;
      fresh.preview = compile(fresh, day(), env, fresh.platform === "pinterest" ? await pinterestLogin() : undefined);
      await insert("rotation:" + c.id, fresh);
    }
  }
  async function ingest(event, known) {
    if (!/^[a-f0-9]{20}$/.test(event.ref)) return false;
    const rows = known || (await result(read("ads_campaigns").contains("refs", [event.ref])));
    const c = rows.find((c) => c.plan.ref === event.ref || c.plan.ads.some((a) => a.ref === event.ref));
    if (!c || ["pending", "declined"].includes(c.status)) return false;
    const row = eventRow(event, c);
    if (!row) return false;
    const { error } = await db.from("ads_events").insert({ ...row, tenant_id: owner });
    if (error && error.code !== "23505") throw error;
    if (!known)
      await monitor(
        c,
        await pages(() => read("ads_events").eq("campaign_id", c.id).order("created_at").order("event_key")),
      );
    if (event.type === "sale" && event.consent === true) {
      const forEvent = (q) => q.eq("tenant_id", owner).eq("campaign_id", c.id).eq("event_key", row.event_key);
      const stored = await result(forEvent(db.from("ads_events").select("relayed")).maybeSingle());
      if (stored && !stored.relayed && (await relay(event, c.plan))) {
        await result(forEvent(db.from("ads_events").update({ relayed: true })));
      }
    }
    return true;
  }
  async function promotion(kind, sku, post) {
    const { data, error } = await db
      .from("store_promotion_runs")
      .insert({ tenant_id: owner, kind, sku, run_date: day(), status: "processing" })
      .select("id")
      .single();
    if (error?.code === "23505") return { status: "duplicate" };
    if (error) throw error;
    let outcome = { status: "failed", results: {} };
    try {
      outcome = await post();
      return outcome;
    } finally {
      await result(db.from("store_promotion_runs").update(outcome).eq("tenant_id", owner).eq("id", data.id));
    }
  }
  async function postDaily(p) {
    return promotion("daily_social", p.sku, async () => {
      const plan = organic(p, catalog([p], [], Number(env.ADS_FEE_RATE))[0]);
      const id = await insert("social", plan, "posting");
      if (!id) throw Error("Already posted");
      const results = {};
      for (const { platform, caption, image, headline, url, ref } of plan.ads) {
        try {
          let response;
          if (platform === "pinterest") {
            const connector = new PinterestShopConnector();
            response = await connector.createListing({
              title: headline,
              description: caption,
              url,
              image_url: image,
            }, { tenantId: owner, env });
          } else
            response = await postPhotoByUrl(
              platform,
              { caption, imageUrl: image },
              { live: true, confirm: PUBLISH_CONFIRM },
            );
          results[platform] = { success: Boolean(response.success || response.id), ref, url };
        } catch {
          results[platform] = { success: false, ref, url };
        }
      }
      const posted = Object.keys(results).filter((k) => results[k].success);
      const status = posted.length === 3 ? "success" : posted.length ? "partial" : "failed";
      await update(id, {
        status,
        reason: `${posted.length}/3 free posts confirmed: ${posted.join(", ") || "none"}.`,
      });
      return { status, results };
    });
  }
  async function daily(products, items) {
    const eligible = products.filter(
      (p) => p.published === true && items.some((i) => i.sku === p.sku && i.image && i.url),
    );
    const preview = await refreshCatalog(eligible, { dryRun: true });
    const detail = [
      `${preview.included} Meta-ready; Shopping feed https://jardinsoutpost.pages.dev/feed.csv.`,
    ];
    if (
      eligible.length &&
      env.ADS_ORGANIC !== "OFF" &&
      (env.FB_ACCESS_TOKEN || env.IG_ACCESS_TOKEN || (await pinterestLogin())?.accessToken)
    ) {
      const p = eligible[Math.floor(Date.now() / 86400000) % eligible.length];
      detail.push(`Daily social: ${(await postDaily(p)).status}.`);
    }
    if (preview.included && env.ADS_ORGANIC !== "OFF" && env.FB_ACCESS_TOKEN && env.FB_PAGE_ID) {
      const run = await promotion("meta_catalog", null, async () => {
        // The existing connector sends one request per SKU. Bound the scheduled
        // batch, leaving the full manual refresh available for initial imports.
        const start = (Math.floor(Date.now() / 86400000) * 10) % preview.included;
        const batch = new Set(
          [...preview.items.slice(start), ...preview.items.slice(0, start)].slice(0, 10).map((i) => i.sku),
        );
        const pushed = await refreshCatalog(
          eligible.filter((p) => batch.has(p.sku)),
          {
            dryRun: false,
            createListing: (item, options) => new FacebookConnector().createListing(item, options),
          },
        );
        const published = pushed.results.filter((r) => r.published).length;
        return {
          status: published === batch.size ? "success" : published ? "partial" : "failed",
          results: { published, attempted: batch.size },
        };
      });
      detail.push(`Meta catalog: ${run.status}.`);
    }
    return detail.join(" ");
  }
  async function morning(orders, generate, saveLesson, { dryRun = false } = {}) {
    const rows = await pages(() => read("ads_campaigns").order("id"));
    let relayFailed = false;
    if (!dryRun)
      for (const o of orders) {
        const event = fromOrder(o, rows);
        if (event)
          try {
            await ingest(event, rows);
          } catch {
            relayFailed = true;
          }
      }
    const current = await snapshot();
    const events = current.events;
    if (!dryRun)
      for (const c of rows) {
        const matches = events.filter((e) => e.campaign_id === c.id);
        await monitor(c, matches);
      }
    const now = new Date();
    const { lessons } = feedback(current.feed.campaigns, now);
    for (const { id, text } of lessons) {
      if (!dryRun) {
        await saveLesson({ kind: "note", text });
        await update(id, { lesson: text });
      }
    }
    const { products, items } = await inventory();
    const ranked = rank(items, orders, current.feed.campaigns, { ...limits(), now });
    const pinterest = ranked.some((option) => option.platform === "pinterest") ? await pinterestLogin() : null;
    // Prefer a configured arm; still show a dry run if setup is incomplete.
    const pick = ranked.find((option) => !compile(creative(option), day(), env, option.platform === "pinterest" ? pinterest : undefined).missing.length) || ranked[0];
    let detail = "No eligible paid test or limits not set.";
    if (pick) {
      const counts = await libraryCounts(pick.item.category);
      const plan = creative(pick, await hook(pick.item, counts, generate));
      plan.angleCounts = counts;
      plan.preview = compile(plan, day(), env, plan.platform === "pinterest" ? pinterest : undefined);
      if (!dryRun) await insert("test", plan);
      detail = dryRun
        ? "Dry run: the paid test plan would be queued in Buddy Live; nothing was written."
        : "Paid dry run ready in Buddy Live.";
    }
    const free = dryRun ? "Dry run: no daily posts and no catalog pushes." : await daily(products, items);
    if (!dryRun && env.META_REPEAT_SEED_ID) {
      const data = seeds(orders);
      if (data.length)
        await send("meta", `${env.META_REPEAT_SEED_ID}/users`, { payload: { schema: ["EMAIL"], data } });
    }
    if (relayFailed)
      throw Error("Some sale events could not be recorded or relayed. Check conversion settings.");
    const pending = await result(read("ads_campaigns").eq("day", day()).eq("status", "pending"));
    return {
      detail: `${detail} ${free} ${lessons.length} new profit lessons.`,
      approvals: pending.map(({ plan }) => ({
        type: "ads_decision",
        title: plan.item.title,
        summary: `${plan.platform}: $${plan.budget} today. Estimated profit $${plan.expectedReturn}. Review current status in Ads.`,
        href: "/buddy-live#ads",
      })),
    };
  }
  async function influencer(sku, name) {
    const item = (await inventory()).items.find((i) => i.sku === sku && i.url);
    if (!item || typeof name !== "string" || !/^[-\w]{1,50}$/.test(name))
      throw Error("Choose an offer and handle");
    const ref = code(),
      url = link(item.url, name, "influencer", ref, ref);
    await insert(
      ref,
      {
        item,
        platform: name,
        budget: 0,
        ref,
        url,
        ads: [],
        reason: `$0 tracked referral for ${name} at $${item.price}.`,
      },
      "referral",
    );
    return { ref, url };
  }
  return { inventory, snapshot, decide, ingest, morning, influencer, postDaily };
}
module.exports = { service, summary };
