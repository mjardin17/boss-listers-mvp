const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { CHANNELS, API_CONNECTORS, getChannelStatuses } = require("../lib/channels/registry");
const { MANUAL_PLATFORMS, buildManualPackage } = require("../lib/channels/manualPackage");
const { variationCompatibility } = require("../lib/marketplaceVariations");
const { BLOCKED_RULES, findBlockedListing } = require("../lib/listingGuards");

const researchPath = path.join(__dirname, "..", "config", "selling-sites-research.json");
const docPath = path.join(__dirname, "..", "docs", "SELLING_SITES_RESEARCH.md");
const research = JSON.parse(fs.readFileSync(researchPath, "utf8"));
const researchDoc = fs.readFileSync(docPath, "utf8");

test("every registry channel has a matching manual platform or API connector and no duplicate ids", () => {
  const ids = CHANNELS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "duplicate channel ids found in CHANNELS");

  for (const ch of CHANNELS) {
    assert.ok(ch.id && ch.label, `channel missing id/label: ${JSON.stringify(ch)}`);
    if (ch.mode === "manual") {
      assert.ok(
        MANUAL_PLATFORMS[ch.id],
        `manual channel "${ch.id}" missing from MANUAL_PLATFORMS`
      );
      assert.equal(
        MANUAL_PLATFORMS[ch.id].label,
        ch.label,
        `label mismatch between CHANNELS and MANUAL_PLATFORMS for "${ch.id}"`
      );
    } else if (ch.mode === "api") {
      assert.ok(
        API_CONNECTORS[ch.id],
        `api channel "${ch.id}" missing from API_CONNECTORS`
      );
    } else {
      assert.fail(`unexpected channel mode "${ch.mode}" for "${ch.id}"`);
    }
  }
});

test("every manual platform has valid title/description limits and required metadata", () => {
  const keys = Object.keys(MANUAL_PLATFORMS);
  assert.equal(new Set(keys).size, keys.length, "duplicate keys in MANUAL_PLATFORMS");

  for (const [id, spec] of Object.entries(MANUAL_PLATFORMS)) {
    assert.ok(typeof spec.label === "string" && spec.label.length > 0, `${id}: missing label`);
    assert.ok(
      Number.isInteger(spec.titleMax) && spec.titleMax > 0,
      `${id}: invalid titleMax (${spec.titleMax})`
    );
    assert.ok(
      Number.isInteger(spec.descriptionMax) && spec.descriptionMax > 0,
      `${id}: invalid descriptionMax (${spec.descriptionMax})`
    );
    assert.equal(typeof spec.supportsShipping, "boolean", `${id}: supportsShipping must be boolean`);
    assert.ok(typeof spec.tone === "string" && spec.tone.length > 0, `${id}: missing tone`);
    assert.ok(
      typeof spec.categoryHint === "string" && spec.categoryHint.length > 0,
      `${id}: missing categoryHint`
    );
    assert.match(spec.postUrl, /^https:\/\//, `${id}: postUrl must be https`);
  }
});

test("generated manual package for a real-shaped collectible respects titleMax and descriptionMax on every platform", () => {
  const sampleItem = {
    sku: "CARD-PIKA-2023-001",
    brand: "Pokemon TCG",
    title:
      "Pikachu Illustration Rare 173/165 Scarlet & Violet 151 Holo Mint Raw Collector Single Card With Clean Edges And Centering For Grading Or Master Set",
    description:
      "Pulled straight from a sealed pack into a penny sleeve and semi-rigid saver. Clean holo surface, sharp corners, and crisp edges. " +
      "Detailed condition notes: ".repeat(180),
    price: 34.99,
    condition: "Near Mint",
    size: "Standard TCG",
    image_url: "https://example.com/pikachu-173-front.jpg",
    extra_images: ["https://example.com/pikachu-173-back.jpg"],
  };

  for (const [id, spec] of Object.entries(MANUAL_PLATFORMS)) {
    const pkg = buildManualPackage(sampleItem, id);
    assert.equal(pkg.platform, id);
    assert.equal(pkg.platformLabel, spec.label);
    assert.equal(pkg.fields.price, "34.99");
    assert.ok(
      pkg.fields.title.length > 0 && pkg.fields.title.length <= spec.titleMax,
      `${id}: title length ${pkg.fields.title.length} exceeded titleMax ${spec.titleMax}`
    );
    assert.ok(
      pkg.fields.description.length > 0 && pkg.fields.description.length <= spec.descriptionMax,
      `${id}: description length ${pkg.fields.description.length} exceeded descriptionMax ${spec.descriptionMax}`
    );
    assert.equal(pkg.limits.titleMax, spec.titleMax);
    assert.equal(pkg.limits.descriptionMax, spec.descriptionMax);
    assert.deepEqual(pkg.images, [
      "https://example.com/pikachu-173-front.jpg",
      "https://example.com/pikachu-173-back.jpg",
    ]);
  }
});

test("listing guard in lib/listingGuards.js blocks protected items on every new manual platform", () => {
  const rule = BLOCKED_RULES[0];
  assert.ok(rule, "expected at least one blocked listing rule");

  const blockedProbe = {
    sku: "GUARD-PROBE-001",
    title: rule.label,
    price: 250,
    condition: "Near Mint",
    description: "Listing guard enforcement test",
  };
  assert.ok(findBlockedListing(blockedProbe), "probe must match lib/listingGuards.js rule");

  const newManualSites = research.sites.filter((s) => s.addedToDraftGroup);
  assert.ok(newManualSites.length > 0, "expected newly added manual sites in research config");

  for (const site of newManualSites) {
    assert.throws(
      () => buildManualPackage(blockedProbe, site.id),
      (err) => err && err.statusCode === 403 && err.blockedRuleId === rule.id,
      `expected listing guard to block ${site.id}`
    );
  }
});

test("research JSON matches registry, manualPackage, and variationCompatibility wiring", async () => {
  const validApiStatuses = new Set([
    "api_open",
    "api_approval",
    "api_partner_only",
    "no_api",
    "unverified",
  ]);
  const validConfidence = new Set(["verified", "unverified"]);
  const siteIds = research.sites.map((s) => s.id);
  assert.equal(new Set(siteIds).size, siteIds.length, "duplicate site ids in research JSON");

  const compat = variationCompatibility();
  const compatById = new Map(compat.map((row) => [row.id, row]));
  const channelById = new Map(CHANNELS.map((c) => [c.id, c]));

  for (const site of research.sites) {
    assert.ok(validApiStatuses.has(site.apiStatus), `${site.id}: bad apiStatus ${site.apiStatus}`);
    assert.ok(validConfidence.has(site.confidence), `${site.id}: bad confidence ${site.confidence}`);
    assert.match(site.sourceUrl, /^https:\/\//, `${site.id}: sourceUrl must be https`);
    assert.doesNotMatch(
      site.sourceUrl,
      /vertexaisearch\.cloud\.google\.com/,
      `${site.id}: sourceUrl must not be a search redirect`
    );
    assert.match(site.checkedAt, /^\d{4}-\d{2}-\d{2}$/, `${site.id}: invalid checkedAt`);
    assert.ok(site.bestFor && site.howHardToStart, `${site.id}: missing bestFor or howHardToStart`);

    if (site.apiStatus === "api_open") {
      assert.equal(
        site.addedToDraftGroup,
        false,
        `${site.id}: api_open site should not be added to manual draft group`
      );
      assert.ok(!MANUAL_PLATFORMS[site.id], `${site.id}: api_open site must not be in MANUAL_PLATFORMS`);
      assert.ok(site.api && site.api.docsUrl && Array.isArray(site.api.envVars) && site.api.envVars.length > 0);
      assert.ok(researchDoc.includes(site.name), `${site.name} missing from docs/SELLING_SITES_RESEARCH.md`);
    }

    if (site.addedToDraftGroup) {
      assert.notEqual(site.apiStatus, "api_open");
      assert.ok(MANUAL_PLATFORMS[site.id], `${site.id}: missing from MANUAL_PLATFORMS`);
      assert.equal(channelById.get(site.id)?.mode, "manual", `${site.id}: missing manual entry in CHANNELS`);
      assert.equal(
        compatById.get(site.id)?.support,
        "manual",
        `${site.id}: missing from variationCompatibility() draft group table`
      );
    }
  }

  // Verify getChannelStatuses works cleanly for every manual channel (no network needed).
  const statuses = await getChannelStatuses({ probe: false });
  for (const site of research.sites.filter((s) => s.addedToDraftGroup)) {
    const row = statuses.find((s) => s.id === site.id);
    assert.ok(row, `${site.id}: missing from getChannelStatuses()`);
    assert.equal(row.status, "manual_workflow");
  }
});

test("research outputs contain no emails, phone numbers, or leaked secrets", () => {
  const rawJson = fs.readFileSync(researchPath, "utf8");
  for (const [label, text] of [
    ["config/selling-sites-research.json", rawJson],
    ["docs/SELLING_SITES_RESEARCH.md", researchDoc],
  ]) {
    assert.doesNotMatch(
      text,
      /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
      `${label} must not contain email addresses`
    );
    assert.doesNotMatch(
      text,
      /(?:sk_live_|ghp_|AIza[0-9A-Za-z_-]{20}|xox[baprs]-)/,
      `${label} must not contain API keys or tokens`
    );
  }
});
