// lib/postEverything.js
// Shared core for POST /api/post-everything and the Buddy actions
// post_everything_preview (dryRun) and post_everything_live (confirm card only).
//
// Without live=true NOTHING is posted: every marketplace is reported as
// skipped (dry run). With live=true each marketplace is attempted for real
// and reported strictly from what the platform actually returned. A live job
// writes the product to tenant inventory first (draft), only flips it to
// published after at least one site accepts the live post, and charges the
// trial only when a site accepted (or for the draft write, which dry runs
// never do).

const { MultiPlatformPoster, RETIRED_PLATFORMS, splitRetiredPlatforms } = require("./multiPlatformPoster");
const { publishToInventory, setProductPublished, recordPostOutcome } = require("./supabaseInventory");
const { assertListable } = require("./listingGuards");
const { assertTrialAvailable, recordTrialAction, getTrialStatus } = require("./trial/trialGate");
const { ensurePublicBucketExists, uploadPublicImage } = require("./supabaseStorage");
const { PLATFORM_FOR, planPostEverything, LIVE_CONFIRM } = require("./postEverythingPlan");
const { expectedVideoFor } = require("./postChecker/checks");

const poster = new MultiPlatformPoster();
const MAX_MARKETPLACES = 30;

function displayName(marketplace) {
  return String(marketplace).replace(/_/g, " ");
}

async function hostPhoto(dataUrl) {
  const match = /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || "");
  if (!match) return null;
  const buffer = Buffer.from(match[2], "base64");
  const ext = match[1].split("/")[1].replace("jpeg", "jpg");
  await ensurePublicBucketExists();
  return uploadPublicImage(buffer, `post-${Date.now()}.${ext}`, match[1]);
}

function toProgressItem(marketplace, result) {
  const base = { id: `${marketplace}-${Date.now()}`, type: "marketplace", name: displayName(marketplace) };
  if (!result && RETIRED_PLATFORMS[marketplace]) return { ...base, status: "skipped", error: RETIRED_PLATFORMS[marketplace] };
  if (!result) return { ...base, status: "skipped", error: "No direct integration for this marketplace yet. Use its manual listing package." };
  if (result.success) {
    return { ...base, status: "success", result: { listingId: result.listingId, url: result.url, postedAt: new Date().toISOString() } };
  }
  if (result.dryRun) return { ...base, status: "skipped", error: result.note };
  return { ...base, status: "error", error: result.error || result.note || "The platform did not accept the listing." };
}

/**
 * @param {{ session: { tenantId?: string, userId?: string }, productInfo: any, marketplaces: string[], photo?: string, live?: boolean }} input
 * @returns {Promise<{ status: number, json: any }>}
 * @throws {TrialExhaustedError} when the tenant is out of free actions (caller maps to 402)
 */
async function runPostEverything({ session, productInfo, marketplaces, photo, live = false }) {
  const plan = planPostEverything({ confirmLive: live ? LIVE_CONFIRM : undefined });
  const price = Number(productInfo?.price);

  // Blocked items never reach a marketplace, live or test run.
  assertListable({ ...productInfo, sku: productInfo?.id });

  // One request is one job. The trial check happens before any work; a failed
  // publish therefore costs the customer nothing.
  await assertTrialAvailable(session, live ? "publish" : "draft");

  const imageUrl = plan.hostPhoto
    ? await hostPhoto(photo).catch((err) => {
        console.error("[postEverything] photo hosting failed:", err.message);
        return null;
      })
    : null;
  const sku = /^[A-Za-z0-9._-]{3,60}$/.test(String(productInfo?.id || "")) ? String(productInfo.id) : `BL-${Date.now().toString(36).toUpperCase()}`;
  const product = {
    sku,
    title: String(productInfo.title).slice(0, 200),
    description: String(productInfo.description || ""),
    price: Number.isFinite(price) ? price : 0,
    quantity: 1,
    condition: productInfo.condition || null,
    image_url: imageUrl,
  };

  // Written as a draft first. It only becomes published after a live post
  // is confirmed by at least one site below.
  if (plan.writeInventory) {
    await publishToInventory({ ...product, imageUrl }, session.tenantId, { published: false });
  }

  const requested = [...new Set(marketplaces.map((m) => PLATFORM_FOR[m]).filter(Boolean))];
  const { active, retired } = splitRetiredPlatforms(requested);
  // Shopify stays previewable. A live call is refused because the storefront is retired.
  const toRun = live ? active : requested;
  const posted = toRun.length ? await poster.postToAllPlatforms(session.tenantId, product, toRun, { live }) : {};
  if (live) {
    for (const platform of retired) {
      posted[platform] = { success: false, retired: true, error: RETIRED_PLATFORMS[platform] };
    }
  }

  // Live outcomes are recorded so the post checker can verify them later.
  // Drafts and dry runs are not recorded: nothing was posted.
  let recorded = null;
  if (live) {
    recorded = true;
    const media = poster.collectMedia(product);
    for (const platform of Object.keys(posted)) {
      if (!posted[platform]) continue;
      try {
        await recordPostOutcome({
          tenantId: session.tenantId,
          sku,
          marketplace: platform,
          result: posted[platform],
          videoUrl: expectedVideoFor(platform, media),
        });
      } catch (recErr) {
        recorded = false;
        console.error("[postEverything] could not record post outcome:", recErr.message);
      }
    }
  }

  const results = marketplaces.map((m) => toProgressItem(m, PLATFORM_FOR[m] ? posted[PLATFORM_FOR[m]] : null));
  const anyLiveSuccess = live && results.some((r) => r.status === "success");
  if (anyLiveSuccess) {
    await setProductPublished(session.tenantId, sku, true);
  }
  // Charge only real work: a live post that at least one site accepted.
  // A test run writes nothing here (plan.writeInventory is false), so it is free.
  const chargeable = live ? anyLiveSuccess : plan.writeInventory;
  const trial = chargeable
    ? await recordTrialAction(session, live ? "publish" : "draft", sku)
    : await getTrialStatus(session);

  return {
    status: 200,
    json: {
      success: results.every((r) => r.status === "success"),
      live,
      persisted: plan.writeInventory,
      dryRun: !live,
      sku,
      results,
      trial,
      timestamp: new Date().toISOString(),
      recorded,
    },
  };
}

module.exports = { runPostEverything, MAX_MARKETPLACES, LIVE_CONFIRM };
