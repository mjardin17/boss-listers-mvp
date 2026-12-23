"use strict";
// tests/videoSiteVariants.test.js — One video, every site (YouTube Short, TikTok, Instagram Reel)
const { test } = require("node:test");
const assert = require("node:assert/strict");

const {
  SIGNIN_HUB_URL,
  sanitizeTikTokCaption,
  isDraftApprovedForVariants,
  buildSiteVariants,
  approveSiteVariant,
  resolveSiteConnections,
  previewSiteVariantPost,
} = require("../lib/videoSiteVariants");

const approvedDraft = {
  id: "draft-multi-1",
  status: "ready_for_review",
  title: "Pokemon Umbreon Holo Spotlight",
  channel: { id: "ch-cards", name: "Cards", niche: "cards", status: "connected" },
  tags: ["#tradingcards", "#pokecards", "#BossListers"],
  pinnedComment: "Grab Pokemon Umbreon Holo Spotlight right here: https://boss.example/api/v/v_abc1234567",
  trackedLink: {
    code: "v_abc1234567",
    ref: "v_abc1234567",
    shortUrl: "https://boss.example/api/v/v_abc1234567",
    trackedUrl: "https://store.example/p/umb?utm_source=Cards&utm_medium=video&utm_campaign=draft-multi-1&ref=v_abc1234567",
  },
  items: [
    {
      id: "item-umb",
      sku: "PKM-UMB",
      title: "Pokemon Umbreon Holo (link in bio to buy)",
      set: "Evolving Skies",
      condition: "Near Mint",
      priceMedian: 65,
    },
  ],
};

test("isDraftApprovedForVariants rejects unapproved drafts and accepts approved/ready drafts", () => {
  assert.equal(isDraftApprovedForVariants({ id: "d1", status: "drafting" }), false);
  assert.equal(isDraftApprovedForVariants({ id: "d2", status: "ready_for_review" }), true);
  assert.equal(isDraftApprovedForVariants({ id: "d3", status: "approved" }), true);
  assert.equal(isDraftApprovedForVariants({ id: "d4", status: "published" }), true);
});

test("sanitizeTikTokCaption strips 'link in bio to buy' and 'link in bio' wording", () => {
  assert.equal(
    sanitizeTikTokCaption("Check out this card! Click the link in bio to buy now."),
    "Check out this card! now."
  );
  assert.doesNotMatch(
    sanitizeTikTokCaption("Grab it via link in my bio today!"),
    /link\s+in\s+(?:my\s+)?bio/i
  );
});

test("buildSiteVariants generates YouTube Short, TikTok, and Instagram Reel draft variants with connection links", () => {
  const variants = buildSiteVariants(approvedDraft, {
    connectionStates: {
      youtube: { connected: true },
      tiktok: { connected: false },
      instagram: { connected: false },
    },
  });

  assert.equal(variants.length, 3);
  assert.ok(variants.every((v) => v.status === "draft" && v.approved === false && v.autoPost === false));

  // YouTube Short
  const yt = variants.find((v) => v.site === "youtube");
  assert.ok(yt);
  assert.ok(yt.title.length > 0 && yt.title.length <= 100);
  assert.ok(yt.description.includes("https://boss.example/api/v/v_abc1234567"));
  assert.ok(Array.isArray(yt.tags) && yt.tags.includes("Shorts"));
  assert.equal(yt.connected, true);
  assert.equal(yt.connectionLabel, "Connected");
  assert.equal(yt.signinHubUrl, null);

  // TikTok: no "link in bio to buy" wording, promotional content labeled, unconnected -> /signin
  const tt = variants.find((v) => v.site === "tiktok");
  assert.ok(tt);
  assert.doesNotMatch(tt.caption, /link\s+in\s+bio/i);
  assert.ok(Array.isArray(tt.hashtags) && tt.hashtags.length > 0);
  assert.equal(tt.promotionalContent.discloseContent, true);
  assert.equal(tt.promotionalContent.yourBrand, true);
  assert.equal(tt.promotionalContent.postInfo.brand_organic_toggle, true);
  assert.match(tt.promotionalContent.label, /Promotional content/i);
  assert.equal(tt.connected, false);
  assert.equal(tt.connectionLabel, "not connected");
  assert.equal(tt.signinHubUrl, SIGNIN_HUB_URL);

  // Instagram Reel: caption, hashtags, unconnected -> /signin
  const ig = variants.find((v) => v.site === "instagram");
  assert.ok(ig);
  assert.ok(ig.caption.length > 0);
  assert.ok(Array.isArray(ig.hashtags) && ig.hashtags.length > 0);
  assert.equal(ig.connected, false);
  assert.equal(ig.connectionLabel, "not connected");
  assert.equal(ig.signinHubUrl, SIGNIN_HUB_URL);
});

test("approveSiteVariant approves only the chosen site and never posts", async () => {
  const variants = buildSiteVariants(approvedDraft, {
    connectionStates: { youtube: { connected: true }, tiktok: { connected: false }, instagram: { connected: false } },
  });
  const { variants: next, approvedVariant } = approveSiteVariant(variants, "tiktok");
  assert.equal(approvedVariant.site, "tiktok");
  assert.equal(approvedVariant.approved, true);
  assert.equal(approvedVariant.status, "approved");
  assert.equal(next.find((v) => v.site === "instagram").approved, false);
  assert.equal(next.find((v) => v.site === "youtube").approved, false);

  // Dry-run preview via existing lib/socialMediaPosters.js never posts live
  const preview = await previewSiteVariantPost(approvedVariant, approvedDraft, {
    videoUrl: "https://cdn.example/video.mp4",
    tiktokAccessToken: "test-token",
  });
  assert.equal(preview.dryRun, true);
  assert.equal(preview.success, false);
});

test("resolveSiteConnections merges social health, sign-in hub, and channel state", async () => {
  const states = await resolveSiteConnections({
    userId: "u-1",
    isOwner: true,
    draft: approvedDraft,
    checkSocialAccountFn: async (site) => ({ keySaved: site === "instagram" }),
    listSitesFn: async () => [
      { id: "tiktok", status: "signed_out" },
      { id: "instagram", status: "never_checked" },
    ],
  });
  assert.equal(states.youtube.connected, true);   // connected via draft.channel.status
  assert.equal(states.instagram.connected, true); // connected via social health
  assert.equal(states.tiktok.connected, false);   // neither connected
});
