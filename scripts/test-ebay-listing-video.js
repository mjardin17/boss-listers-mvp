"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { EbayConnector } = require("../lib/channels/apiConnectors");
const groupListing = require("../lib/channels/ebayGroupListing");
const { checkBlockedItem } = require("../lib/blockedItems");
const { prepareVideoForEbay, evaluateVideoForEbay, sha256File, MAX_FILE_SIZE_BYTES } = require("../lib/ebayVideoPrep");
const {
  SEND_VIDEO_CONFIRM,
  makeListingKey,
  listVideosForListing,
  compareListingSnapshots,
  createVideoJobStore,
  previewListingVideo,
  sendVideoToEbayListing,
  pollEbayListingVideoJob,
} = require("../lib/ebayListingVideo");
const statusFile = require("../config/ebay-video-status.json");

function makeTempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bl-ebay-video-"));
  const commercialsDir = path.join(dir, "commercials");
  const uploadsDir = path.join(commercialsDir, "uploads");
  const readyDir = path.join(commercialsDir, "ebay-ready");
  const jobsFile = path.join(dir, "jobs.json");
  fs.mkdirSync(uploadsDir, { recursive: true });
  fs.mkdirSync(readyDir, { recursive: true });
  return { dir, commercialsDir, uploadsDir, readyDir, jobsFile };
}

function writeVideoFile(filePath, content = "fake-mp4-bytes-for-unit-test") {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(content, "utf8"));
  return filePath;
}

const compliantProbe = (filePath) => async () => ({
  filePath,
  bytes: fs.statSync(filePath).size,
  ext: ".mp4",
  container: "mov,mp4,m4a,3gp,3g2,mj2",
  videoCodec: "h264",
  pixFmt: "yuv420p",
  audioCodec: "aac",
  hasAudio: true,
  width: 1080,
  height: 1920,
  durationSeconds: 18.5,
});

function fakeConnector() {
  const c = new EbayConnector();
  c._getAccessToken = async () => "test-access-token";
  return c;
}

function jsonResp(status, body, headers = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => lower[String(name).toLowerCase()] || null },
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function xmlResp(status, xml) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => "text/xml" },
    text: async () => xml,
    json: async () => {
      throw new Error("not json");
    },
  };
}

function tradingGetItemXml(overrides = {}) {
  const fields = {
    ItemID: "198500001111",
    SKU: "ebay-198500001111",
    Title: "Vintage Brass Compass",
    Description: "Clean brass compass in original box.",
    ListingType: "FixedPriceItem",
    Site: "US",
    Currency: "USD",
    StartPrice: "45.00",
    Quantity: "3",
    QuantitySold: "1",
    ListingStatus: "Active",
    ConditionID: "3000",
    PictureURLs: ["https://i.ebayimg.com/images/g/a/s-l1600.jpg", "https://i.ebayimg.com/images/g/b/s-l1600.jpg"],
    ShippingProfileID: "ship-1",
    PaymentProfileID: "pay-1",
    ReturnProfileID: "ret-1",
    PostalCode: "10001",
    VideoID: null,
    VariationsXml: "",
    ...overrides,
  };
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<GetItemResponse xmlns="urn:ebay:apis:eBLBaseComponents">` +
    `<Ack>Success</Ack>` +
    `<Item>` +
    `<ItemID>${fields.ItemID}</ItemID>` +
    `<SKU>${fields.SKU}</SKU>` +
    `<Title>${fields.Title}</Title>` +
    `<Description>${fields.Description}</Description>` +
    `<ListingType>${fields.ListingType}</ListingType>` +
    `<Site>${fields.Site}</Site>` +
    `<Currency>${fields.Currency}</Currency>` +
    `<StartPrice currencyID="${fields.Currency}">${fields.StartPrice}</StartPrice>` +
    `<Quantity>${fields.Quantity}</Quantity>` +
    `<ConditionID>${fields.ConditionID}</ConditionID>` +
    `<PostalCode>${fields.PostalCode}</PostalCode>` +
    `<SellingStatus><ListingStatus>${fields.ListingStatus}</ListingStatus><QuantitySold>${fields.QuantitySold}</QuantitySold><CurrentPrice currencyID="${fields.Currency}">${fields.StartPrice}</CurrentPrice></SellingStatus>` +
    `<PictureDetails>${fields.PictureURLs.map((u) => `<PictureURL>${u}</PictureURL>`).join("")}</PictureDetails>` +
    `<SellerProfiles>` +
    `<SellerShippingProfile><ShippingProfileID>${fields.ShippingProfileID}</ShippingProfileID></SellerShippingProfile>` +
    `<SellerPaymentProfile><PaymentProfileID>${fields.PaymentProfileID}</PaymentProfileID></SellerPaymentProfile>` +
    `<SellerReturnProfile><ReturnProfileID>${fields.ReturnProfileID}</ReturnProfileID></SellerReturnProfile>` +
    `</SellerProfiles>` +
    (fields.VideoID ? `<VideoDetails><VideoID>${fields.VideoID}</VideoID></VideoDetails>` : "") +
    fields.VariationsXml +
    `</Item>` +
    `</GetItemResponse>`
  );
}

async function makeApproval(listing, videoPath, overrides = {}) {
  const sha = await sha256File(videoPath);
  return {
    approved: true,
    confirm: SEND_VIDEO_CONFIRM,
    approvedBy: "owner-josh",
    approvedAt: new Date().toISOString(),
    approvedListingKey: makeListingKey(listing),
    approvedVideoSha256: sha,
    ...overrides,
  };
}

// ── 1. Official Media API + Inventory API listing end-to-end ─────────────

test("Inventory API listing: Media API create -> upload -> poll LIVE -> createOrReplaceInventoryItem -> before/after verified", async () => {
  const ws = makeTempWorkspace();
  try {
    const videoFile = writeVideoFile(path.join(ws.commercialsDir, "SKU-100_reel_9_16.mp4"), "inventory-video-payload-123456");
    const expectedBytes = fs.statSync(videoFile).size;
    const listing = { sku: "SKU-100", offerId: "offer-100", listingId: "333000100", title: "Vintage Lamp" };

    let inventoryItem = {
      sku: "SKU-100",
      condition: "USED_EXCELLENT",
      availability: { shipToLocationAvailability: { quantity: 2 } },
      product: {
        title: "Vintage Lamp",
        description: "Tested working vintage brass lamp.",
        imageUrls: ["https://i.ebayimg.com/images/g/lamp1/s-l1600.jpg"],
        aspects: { Brand: ["Vintage"] },
      },
    };
    const offer = {
      offerId: "offer-100",
      sku: "SKU-100",
      marketplaceId: "EBAY_US",
      format: "FIXED_PRICE",
      status: "PUBLISHED",
      availableQuantity: 2,
      listingDescription: "Tested working vintage brass lamp.",
      pricingSummary: { price: { value: "59.99", currency: "USD" } },
      listingPolicies: { fulfillmentPolicyId: "f1", paymentPolicyId: "p1", returnPolicyId: "r1" },
      merchantLocationKey: "loc-1",
      listing: { listingId: "333000100", listingStatus: "ACTIVE" },
    };

    const calls = [];
    let pollCount = 0;
    const fetchImpl = async (url, opts = {}) => {
      const target = String(url);
      calls.push({ url: target, method: opts.method || "GET", headers: opts.headers || {}, body: opts.body });
      if (target.endsWith("/sell/inventory/v1/inventory_item/SKU-100") && (opts.method || "GET") === "GET") {
        return jsonResp(200, JSON.parse(JSON.stringify(inventoryItem)));
      }
      if (target.endsWith("/sell/inventory/v1/offer/offer-100") && (opts.method || "GET") === "GET") {
        return jsonResp(200, offer);
      }
      if (target.endsWith("/commerce/media/v1_beta/video") && opts.method === "POST") {
        const body = JSON.parse(opts.body);
        assert.equal(body.size, expectedBytes);
        assert.equal(body.classification, "ITEM");
        return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|111|0" });
      }
      if (target.includes("/commerce/media/v1_beta/video/") && target.endsWith("/upload") && opts.method === "POST") {
        assert.equal(opts.headers["Content-Type"], "application/octet-stream");
        assert.equal(Number(opts.headers["Content-Length"]), expectedBytes);
        assert.equal(Buffer.isBuffer(opts.body), true);
        assert.equal(opts.body.length, expectedBytes);
        return jsonResp(200, {});
      }
      if (target.includes("/commerce/media/v1_beta/video/") && (opts.method || "GET") === "GET") {
        pollCount += 1;
        return jsonResp(200, { videoId: "v1|111|0", status: pollCount === 1 ? "PROCESSING" : "LIVE" });
      }
      if (target.endsWith("/sell/inventory/v1/inventory_item/SKU-100") && opts.method === "PUT") {
        inventoryItem = JSON.parse(opts.body);
        return jsonResp(204, null);
      }
      throw new Error(`Unexpected endpoint: ${opts.method} ${target}`);
    };

    const result = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing,
      videoPath: videoFile,
      approval: await makeApproval(listing, videoFile),
      connector: fakeConnector(),
      fetchImpl,
      store: createVideoJobStore({ filePath: ws.jobsFile }),
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
      maxPollAttempts: 3,
    });

    assert.equal(result.ok, true);
    assert.equal(result.status, "live");
    assert.equal(result.verified, true);
    assert.equal(result.listingApi, "inventory");
    assert.equal(result.videoId, "v1|111|0");
    assert.deepEqual(inventoryItem.product.videoIds, ["v1|111|0"]);
    assert.equal(inventoryItem.product.title, "Vintage Lamp");
    assert.deepEqual(inventoryItem.product.aspects, { Brand: ["Vintage"] });
    // Never called Trading API for an Inventory API listing.
    assert.equal(calls.some((c) => c.url.includes("/ws/api.dll")), false);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 2. Official Media API + Trading API listing end-to-end ───────────────

test("Trading API listing: Media API -> ReviseFixedPriceItem sends ONLY VideoDetails.VideoID -> GetItem before/after verified", async () => {
  const ws = makeTempWorkspace();
  try {
    const videoFile = writeVideoFile(path.join(ws.commercialsDir, "compass.mp4"), "trading-video-bytes-999");
    const listing = { listingId: "198500001111", sku: "ebay-198500001111", title: "Vintage Brass Compass", listedOnEbay: true };

    let attachedVideoId = null;
    const tradingCalls = [];
    const fetchImpl = async (url, opts = {}) => {
      const target = String(url);
      if (target.includes("/ws/api.dll")) {
        const callName = opts.headers["X-EBAY-API-CALL-NAME"];
        tradingCalls.push({ callName, body: opts.body });
        if (callName === "GetItem") {
          return xmlResp(200, tradingGetItemXml({ VideoID: attachedVideoId }));
        }
        if (callName === "ReviseFixedPriceItem") {
          // Verify ONLY ItemID and VideoDetails.VideoID are sent — never title, price, quantity, photos, description, policies!
          assert.match(opts.body, /<ItemID>198500001111<\/ItemID>/);
          assert.match(opts.body, /<VideoDetails><VideoID>v1\|222\|0<\/VideoID><\/VideoDetails>/);
          assert.doesNotMatch(opts.body, /<Title>|<StartPrice>|<Quantity>|<PictureDetails>|<Description>|<SellerProfiles>/);
          attachedVideoId = "v1|222|0";
          return xmlResp(200, `<?xml version="1.0"?><ReviseFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><ItemID>198500001111</ItemID></ReviseFixedPriceItemResponse>`);
        }
      }
      if (target.endsWith("/commerce/media/v1_beta/video") && opts.method === "POST") {
        return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|222|0" });
      }
      if (target.endsWith("/upload") && opts.method === "POST") {
        return jsonResp(200, {});
      }
      if (target.includes("/commerce/media/v1_beta/video/") && (opts.method || "GET") === "GET") {
        return jsonResp(200, { videoId: "v1|222|0", status: "LIVE" });
      }
      throw new Error(`Unexpected endpoint: ${opts.method} ${target}`);
    };

    const result = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing,
      videoPath: videoFile,
      approval: await makeApproval(listing, videoFile),
      connector: fakeConnector(),
      fetchImpl,
      store: createVideoJobStore({ filePath: ws.jobsFile }),
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
    });

    assert.equal(result.ok, true);
    assert.equal(result.status, "live");
    assert.equal(result.verified, true);
    assert.equal(result.listingApi, "trading");
    assert.deepEqual(tradingCalls.map((c) => c.callName), ["GetItem", "GetItem", "ReviseFixedPriceItem", "GetItem"]);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 3. Before/after comparison catches ANY unexpected field change ───────

test("before/after listing comparison fails loudly if title, price, quantity, photos, description, or policies change", async () => {
  const base = {
    title: "Brass Compass",
    description: "Original text",
    itemDescription: "Original text",
    price: { value: "45.00", currency: "USD" },
    quantity: 2,
    photos: ["https://i.ebayimg.com/1.jpg"],
    condition: "3000",
    policies: { fulfillmentPolicyId: "f1", paymentPolicyId: "p1", returnPolicyId: "r1", merchantLocationKey: "10001" },
    videoIds: [],
  };
  const cleanAfter = { ...base, videoIds: ["v1|99|0"] };
  assert.equal(compareListingSnapshots(base, cleanAfter, "v1|99|0").ok, true);

  const mutations = [
    ["title", { ...cleanAfter, title: "Changed Title" }],
    ["price", { ...cleanAfter, price: { value: "44.00", currency: "USD" } }],
    ["quantity", { ...cleanAfter, quantity: 1 }],
    ["photos", { ...cleanAfter, photos: ["https://i.ebayimg.com/other.jpg"] }],
    ["description", { ...cleanAfter, description: "Edited text" }],
    ["policies", { ...cleanAfter, policies: { ...base.policies, fulfillmentPolicyId: "f2" } }],
  ];
  for (const [field, mutated] of mutations) {
    const diff = compareListingSnapshots(base, mutated, "v1|99|0");
    assert.equal(diff.ok, false, `must fail when ${field} changes`);
    assert.ok(diff.unexpectedChanges.some((c) => c.field === field), `must report ${field}`);
  }

  // Also test full pipeline failing if eBay returns a mutated price on post-read.
  const ws = makeTempWorkspace();
  try {
    const videoFile = writeVideoFile(path.join(ws.commercialsDir, "diff.mp4"), "diff-video-bytes");
    const listing = { listingId: "198500001111", sku: "ebay-198500001111", listedOnEbay: true };
    let revised = false;
    const fetchImpl = async (url, opts = {}) => {
      const target = String(url);
      if (target.includes("/ws/api.dll")) {
        const callName = opts.headers["X-EBAY-API-CALL-NAME"];
        if (callName === "GetItem") {
          return xmlResp(200, tradingGetItemXml({ VideoID: revised ? "v1|diff|0" : null, StartPrice: revised ? "19.00" : "45.00" }));
        }
        if (callName === "ReviseFixedPriceItem") {
          revised = true;
          return xmlResp(200, `<ReviseFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></ReviseFixedPriceItemResponse>`);
        }
      }
      if (target.endsWith("/video")) return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|diff|0" });
      if (target.endsWith("/upload")) return jsonResp(200, {});
      if (target.includes("/video/")) return jsonResp(200, { videoId: "v1|diff|0", status: "LIVE" });
      throw new Error("unexpected " + target);
    };
    const res = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing,
      videoPath: videoFile,
      approval: await makeApproval(listing, videoFile),
      connector: fakeConnector(),
      fetchImpl,
      store: createVideoJobStore({ filePath: ws.jobsFile }),
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, "listing_diff_mismatch");
    assert.match(res.error, /price/i);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 4. Unsafe listing types & sold/ended listings refused before upload ──

test("refuses multi-variation, auction, classified, non-US, and sold/ended listings with ZERO Media API uploads", async () => {
  const cases = [
    ["multi-variation", { VariationsXml: "<Variations><Variation><SKU>A</SKU></Variation></Variations>" }, /multi-variation/i],
    ["auction", { ListingType: "Chinese" }, /auction|fixed-price/i],
    ["classified", { ListingType: "AdType" }, /fixed-price/i],
    ["non-US site", { Site: "UK" }, /not confirmed/i],
    ["ended", { ListingStatus: "Ended" }, /ended|sold/i],
    ["completed", { ListingStatus: "Completed" }, /completed|sold|ended/i],
    ["sold out (0 remaining)", { Quantity: "2", QuantitySold: "2" }, /0 available|sold/i],
  ];

  for (const [label, overrides, expected] of cases) {
    const ws = makeTempWorkspace();
    try {
      const videoFile = writeVideoFile(path.join(ws.commercialsDir, "v.mp4"), `bytes-${label}`);
      const listing = { listingId: "198500001111", sku: "ebay-198500001111", listedOnEbay: true };
      let mediaCalls = 0;
      const fetchImpl = async (url, opts = {}) => {
        if (String(url).includes("/commerce/media/")) mediaCalls += 1;
        if (String(url).includes("/ws/api.dll") && opts.headers["X-EBAY-API-CALL-NAME"] === "GetItem") {
          return xmlResp(200, tradingGetItemXml(overrides));
        }
        throw new Error(`Unexpected call for ${label}: ${url}`);
      };
      const res = await sendVideoToEbayListing({
        tenantId: "tenant-1",
        listing,
        videoPath: videoFile,
        approval: await makeApproval(listing, videoFile),
        connector: fakeConnector(),
        fetchImpl,
        store: createVideoJobStore({ filePath: ws.jobsFile }),
        allowedRoots: [ws.commercialsDir],
        outputDir: ws.readyDir,
        probeImpl: compliantProbe(videoFile),
      });
      assert.equal(res.ok, false, `${label} must be refused`);
      assert.match(res.error, expected, label);
      assert.equal(mediaCalls, 0, `${label} must make ZERO Media API calls`);
    } finally {
      fs.rmSync(ws.dir, { recursive: true, force: true });
    }
  }
});

// ── 5. Explicit approval bound to exact video and exact listing ──────────

test("nothing goes to eBay without Josh's yes bound to that exact video SHA-256 and that exact listing", async () => {
  const ws = makeTempWorkspace();
  try {
    const videoA = writeVideoFile(path.join(ws.commercialsDir, "a.mp4"), "video-A-exact-bytes");
    const videoB = writeVideoFile(path.join(ws.commercialsDir, "b.mp4"), "video-B-different-bytes");
    const listing = { listingId: "198500001111", sku: "SKU-A" };
    let networkCalls = 0;
    const fetchImpl = async () => {
      networkCalls += 1;
      throw new Error("should never call network");
    };

    const badApprovals = [
      null,
      await makeApproval(listing, videoA, { approved: false }),
      await makeApproval(listing, videoA, { confirm: "WRONG" }),
      await makeApproval(listing, videoA, { approvedListingKey: "listing:999999" }),
      await makeApproval(listing, videoB), // approved for video B, sending video A!
      await makeApproval(listing, videoA, { approvedAt: "not-a-date" }),
    ];

    for (const approval of badApprovals) {
      const res = await sendVideoToEbayListing({
        tenantId: "tenant-1",
        listing,
        videoPath: videoA,
        approval,
        connector: fakeConnector(),
        fetchImpl,
        store: createVideoJobStore({ filePath: ws.jobsFile }),
        allowedRoots: [ws.commercialsDir],
        outputDir: ws.readyDir,
        probeImpl: compliantProbe(videoA),
      });
      assert.equal(res.ok, false);
      assert.equal(res.code, "approval_required");
    }
    assert.equal(networkCalls, 0);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 6. Timeout / restart never uploads twice or leaves two jobs running ──

test("timeout or server restart after upload never calls createVideo or uploadVideo twice, and resumes to LIVE", async () => {
  const ws = makeTempWorkspace();
  try {
    const videoFile = writeVideoFile(path.join(ws.commercialsDir, "resume.mp4"), "resume-bytes-exact");
    const listing = { listingId: "198500001111", sku: "ebay-198500001111", listedOnEbay: true };
    const approval = await makeApproval(listing, videoFile);
    const store = createVideoJobStore({ filePath: ws.jobsFile });

    let createCount = 0;
    let uploadCount = 0;
    let attachedVideoId = null;
    let simulateTimeoutOnUpload = true;
    let remoteStatus = "PENDING_UPLOAD";

    const fetchImpl = async (url, opts = {}) => {
      const target = String(url);
      if (target.includes("/ws/api.dll")) {
        const callName = opts.headers["X-EBAY-API-CALL-NAME"];
        if (callName === "GetItem") return xmlResp(200, tradingGetItemXml({ VideoID: attachedVideoId }));
        if (callName === "ReviseFixedPriceItem") {
          attachedVideoId = "v1|resume|0";
          return xmlResp(200, `<ReviseFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></ReviseFixedPriceItemResponse>`);
        }
      }
      if (target.endsWith("/video") && opts.method === "POST") {
        createCount += 1;
        return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|resume|0" });
      }
      if (target.endsWith("/upload") && opts.method === "POST") {
        uploadCount += 1;
        // Bytes actually reached eBay, then the HTTP response timed out before reaching BossListers!
        remoteStatus = "PROCESSING";
        if (simulateTimeoutOnUpload) {
          simulateTimeoutOnUpload = false;
          throw new Error("socket hang up (timeout)");
        }
        return jsonResp(200, {});
      }
      if (target.includes("/video/") && (opts.method || "GET") === "GET") {
        return jsonResp(200, { videoId: "v1|resume|0", status: remoteStatus });
      }
      throw new Error("unexpected " + target);
    };

    // Run 1: times out mid-upload response.
    const first = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing,
      videoPath: videoFile,
      approval,
      connector: fakeConnector(),
      fetchImpl,
      store,
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
      runnerId: "runner-before-restart",
    });
    assert.equal(first.ok, false);
    assert.equal(createCount, 1);
    assert.equal(uploadCount, 1);
    assert.equal(first.job.ebayVideoId, "v1|resume|0");

    // Attempting to start a DIFFERENT video on the same listing while the first job is active is refused!
    const otherVideo = writeVideoFile(path.join(ws.commercialsDir, "other.mp4"), "other-video-bytes");
    const conflict = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing,
      videoPath: otherVideo,
      approval: await makeApproval(listing, otherVideo),
      connector: fakeConnector(),
      fetchImpl,
      store,
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(otherVideo),
      runnerId: "runner-2",
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.code, "job_already_running");

    // Run 2 (after restart): checks getVideo first, sees PROCESSING, NEVER calls createVideo or uploadVideo again!
    const second = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing,
      videoPath: videoFile,
      approval,
      connector: fakeConnector(),
      fetchImpl,
      store,
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
      runnerId: "runner-after-restart",
      maxPollAttempts: 1,
    });
    assert.equal(second.ok, true);
    assert.equal(second.status, "checking");
    assert.equal(createCount, 1);
    assert.equal(uploadCount, 1);

    // Run 3: eBay finishes checking -> LIVE -> poll attaches once & verifies!
    remoteStatus = "LIVE";
    const polled = await pollEbayListingVideoJob({
      tenantId: "tenant-1",
      listing,
      idempotencyKey: second.job.idempotencyKey,
      connector: fakeConnector(),
      fetchImpl,
      store,
    });
    assert.equal(polled.ok, true);
    assert.equal(polled.status, "live");
    assert.equal(polled.verified, true);
    assert.equal(createCount, 1);
    assert.equal(uploadCount, 1);

    // Run 4: re-sending already-live video reuses result with ZERO new uploads.
    const repeat = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing,
      videoPath: videoFile,
      approval,
      connector: fakeConnector(),
      fetchImpl: async () => {
        throw new Error("already live should not call eBay again");
      },
      store,
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
    });
    assert.equal(repeat.ok, true);
    assert.equal(repeat.reused, true);
    assert.equal(repeat.status, "live");
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 7. Missing permission names exact scope and NEVER retries ────────────

test("missing permission reports the exact scope and does NOT retry", async () => {
  const ws = makeTempWorkspace();
  try {
    const videoFile = writeVideoFile(path.join(ws.commercialsDir, "perm.mp4"), "perm-video-bytes");
    const listing = { listingId: "198500001111", sku: "ebay-198500001111", listedOnEbay: true };
    const approval = await makeApproval(listing, videoFile);
    const store = createVideoJobStore({ filePath: ws.jobsFile });

    let createCalls = 0;
    const fetchImpl = async (url, opts = {}) => {
      const target = String(url);
      if (target.includes("/ws/api.dll")) {
        return xmlResp(200, tradingGetItemXml());
      }
      if (target.endsWith("/video") && opts.method === "POST") {
        createCalls += 1;
        return jsonResp(403, { errors: [{ errorId: 1100, message: "Access denied: insufficient_scope" }] });
      }
      throw new Error("unexpected " + target);
    };

    const first = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing,
      videoPath: videoFile,
      approval,
      connector: fakeConnector(),
      fetchImpl,
      store,
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
    });
    assert.equal(first.ok, false);
    assert.equal(first.code, "missing_permission");
    assert.equal(first.retryable, false);
    assert.equal(first.missingPermission, "https://api.ebay.com/oauth/api_scope/sell.inventory");
    assert.match(first.error, /sell\.inventory/);
    assert.equal(createCalls, 1);

    // Calling send or poll again MUST NOT retry against eBay!
    const retry = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing,
      videoPath: videoFile,
      approval,
      connector: fakeConnector(),
      fetchImpl,
      store,
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
    });
    assert.equal(retry.ok, false);
    assert.equal(retry.code, "missing_permission");
    assert.equal(retry.retryable, false);
    assert.equal(createCalls, 1);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 8. eBay BLOCKED / PROCESSING_FAILED shows eBay's real reason ─────────

test("eBay BLOCKED video shows the real eBay statusMessage and NEVER attaches to the listing", async () => {
  const ws = makeTempWorkspace();
  try {
    const videoFile = writeVideoFile(path.join(ws.commercialsDir, "blocked.mp4"), "blocked-video-bytes");
    const listing = { listingId: "198500001111", sku: "ebay-198500001111", listedOnEbay: true };
    let revised = false;
    const fetchImpl = async (url, opts = {}) => {
      const target = String(url);
      if (target.includes("/ws/api.dll")) {
        if (opts.headers["X-EBAY-API-CALL-NAME"] === "ReviseFixedPriceItem") revised = true;
        return xmlResp(200, tradingGetItemXml());
      }
      if (target.endsWith("/video")) return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|blk|0" });
      if (target.endsWith("/upload")) return jsonResp(200, {});
      if (target.includes("/video/")) {
        return jsonResp(200, {
          videoId: "v1|blk|0",
          status: "BLOCKED",
          statusMessage: "Video contains a prohibited external website URL.",
        });
      }
      throw new Error("unexpected " + target);
    };

    const res = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing,
      videoPath: videoFile,
      approval: await makeApproval(listing, videoFile),
      connector: fakeConnector(),
      fetchImpl,
      store: createVideoJobStore({ filePath: ws.jobsFile }),
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, "ebay_video_rejected");
    assert.match(res.error, /prohibited external website URL/);
    assert.equal(res.job.ebayStatusMessage, "Video contains a prohibited external website URL.");
    assert.equal(revised, false);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 9. FFmpeg conversion keeps original intact; compliant video skips ────

test("wrong type, resolution (>1080p), or size (>150 MB) converts via ffmpeg into a separate file and keeps original untouched", async () => {
  const ws = makeTempWorkspace();
  try {
    const origContent = "original-4k-webm-bytes-must-stay-untouched";
    const src = writeVideoFile(path.join(ws.uploadsDir, "my-4k-clip.webm"), origContent);
    const origShaBefore = await sha256File(src);

    const ffmpegCalls = [];
    const execFileImpl = async (bin, args) => {
      ffmpegCalls.push({ bin, args });
      const outPath = args[args.length - 1];
      fs.writeFileSync(outPath, Buffer.from("converted-h264-mp4-bytes"));
      return { stdout: "", stderr: "" };
    };

    const prep = await prepareVideoForEbay(src, {
      outputDir: ws.readyDir,
      execFileImpl,
      probeImpl: async () => ({
        filePath: src,
        bytes: MAX_FILE_SIZE_BYTES + 10_000_000, // >150 MB
        ext: ".webm",
        container: "matroska,webm",
        videoCodec: "vp9",
        pixFmt: "yuv420p",
        audioCodec: "opus",
        hasAudio: true,
        width: 3840,
        height: 2160,
        durationSeconds: 30,
      }),
    });

    assert.equal(prep.ok, true);
    assert.equal(prep.converted, true);
    assert.notEqual(path.resolve(prep.preparedPath), path.resolve(src));
    assert.equal(fs.readFileSync(src, "utf8"), origContent);
    assert.equal(await sha256File(src), origShaBefore);
    assert.equal(ffmpegCalls.length, 1);
    assert.ok(ffmpegCalls[0].args.includes("libx264"));
    assert.ok(ffmpegCalls[0].args.includes("aac"));
    assert.ok(ffmpegCalls[0].args.includes("-b:v"), "oversize file gets bitrate cap");

    // Compliant video skips ffmpeg completely.
    const goodSrc = writeVideoFile(path.join(ws.commercialsDir, "good.mp4"), "compliant-mp4");
    let calledForGood = 0;
    const goodPrep = await prepareVideoForEbay(goodSrc, {
      outputDir: ws.readyDir,
      execFileImpl: async () => {
        calledForGood += 1;
        return { stdout: "", stderr: "" };
      },
      probeImpl: compliantProbe(goodSrc),
    });
    assert.equal(goodPrep.ok, true);
    assert.equal(goodPrep.converted, false);
    assert.equal(goodPrep.preparedPath, path.resolve(goodSrc));
    assert.equal(calledForGood, 0);

    // Video > 60s is refused cleanly.
    const tooLong = evaluateVideoForEbay({
      bytes: 1000,
      ext: ".mp4",
      container: "mp4",
      videoCodec: "h264",
      pixFmt: "yuv420p",
      audioCodec: "aac",
      hasAudio: true,
      width: 1080,
      height: 1920,
      durationSeconds: 75,
    });
    assert.equal(tooLong.eligible, false);
    assert.match(tooLong.blocker, /60 seconds/);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 10. Base Set 2 Charizard 4/130 hard block everywhere ─────────────────

test("Base Set 2 Charizard 4/130 is NEVER listed, changed, or given a video (local OR live eBay title)", async () => {
  // Structured + free-text variants blocked.
  assert.equal(checkBlockedItem({ name: "Charizard", set: "Base Set 2", number: "4/130" }).blocked, true);
  assert.equal(checkBlockedItem({ title: "Pokemon Base Set 2 Charizard Holo #004/130 LP" }).blocked, true);
  assert.equal(checkBlockedItem({ title: "Charizard BS2 4 / 130" }).blocked, true);
  // Other Charizard cards are NOT falsely blocked.
  assert.equal(checkBlockedItem({ name: "Charizard", set: "Base Set", number: "4/102" }).blocked, false);
  assert.equal(checkBlockedItem({ title: "Charizard ex 125/197 Obsidian Flames" }).blocked, false);

  // Blocked in EbayConnector.createListing.
  const conn = fakeConnector();
  await assert.rejects(
    () => conn.createListing({ sku: "ZARD-BS2", title: "Base Set 2 Charizard 4/130 Holo", price: 250 }, {}, { dryRun: true }),
    /blocked/i
  );

  // Blocked in EbayConnector.createOrReplaceInventoryItem.
  await assert.rejects(
    () => conn.createOrReplaceInventoryItem("ZARD-BS2", { product: { title: "Charizard Base Set 2 4/130" } }, { fetchImpl: async () => { throw new Error("no network"); } }),
    /blocked/i
  );

  // Blocked in group listings.
  const groupCheck = groupListing.validateGroup({
    mode: "lot",
    title: "Pokemon Lot",
    description: "Includes Base Set 2 Charizard 4/130",
    condition: "used",
    category_id: "183455",
    lot_price: 500,
    items: [
      { sku: "A", title: "Card A", quantity: 1, image_url: "https://example.test/a.jpg" },
      { sku: "B", title: "Card B", quantity: 1, image_url: "https://example.test/b.jpg" },
    ],
  });
  assert.equal(groupCheck.ok, false);
  assert.ok(groupCheck.errors.some((e) => /blocked/i.test(e)));

  // Blocked in previewListingVideo AND sendVideoToEbayListing even when ONLY eBay's live GetItem title reveals it!
  const ws = makeTempWorkspace();
  try {
    const videoFile = writeVideoFile(path.join(ws.commercialsDir, "mystery.mp4"), "mystery-bytes");
    const disguisedListing = { listingId: "198500009999", sku: "ebay-198500009999", title: "Vintage Holo Card", listedOnEbay: true };
    let mediaCalls = 0;
    const fetchImpl = async (url, opts = {}) => {
      if (String(url).includes("/commerce/media/")) mediaCalls += 1;
      if (String(url).includes("/ws/api.dll") && opts.headers["X-EBAY-API-CALL-NAME"] === "GetItem") {
        return xmlResp(200, tradingGetItemXml({ ItemID: "198500009999", Title: "Pokemon Base Set 2 Charizard Holo 4/130" }));
      }
      throw new Error("should not proceed after blocked check: " + url);
    };
    const res = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing: disguisedListing,
      videoPath: videoFile,
      approval: await makeApproval(disguisedListing, videoFile),
      connector: fakeConnector(),
      fetchImpl,
      store: createVideoJobStore({ filePath: ws.jobsFile }),
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, "blocked_item");
    assert.equal(mediaCalls, 0);

    const previewBlocked = await previewListingVideo({
      listing: { listingId: "198500009999", title: "Base Set 2 Charizard 4/130" },
      videoPath: videoFile,
      tenantId: "tenant-1",
      allowedRoots: [ws.commercialsDir],
      probeImpl: compliantProbe(videoFile),
    });
    assert.equal(previewBlocked.ok, false);
    assert.equal(previewBlocked.code, "blocked_item");
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 11. Commercial matching, status file, migration & hygiene checks ─────

test("commercials made for an item sort first, status file marks unconfirmed rules honestly, and migration is additive-only", () => {
  const ws = makeTempWorkspace();
  try {
    writeVideoFile(path.join(ws.commercialsDir, "other-item_reel_9_16.mp4"), "aaa");
    writeVideoFile(path.join(ws.commercialsDir, "SKU-55_reel_9_16.mp4"), "bbb");
    writeVideoFile(path.join(ws.uploadsDir, "SKU-55-custom_1234567890.mov"), "ccc");

    const found = listVideosForListing({ sku: "SKU-55", title: "Widget" }, { commercialsDir: ws.commercialsDir, uploadsDir: ws.uploadsDir });
    assert.equal(found.forThisItem.length, 2);
    assert.equal(found.otherVideos.length, 1);
    assert.equal(found.all[0].forThisItem, true);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }

  // Status file verifies confirmed vs not_confirmed rules without guessing.
  assert.equal(statusFile.rules.maxFileSizeBytes.status, "confirmed");
  assert.equal(statusFile.rules.maxFileSizeBytes.value, 157286400);
  assert.equal(statusFile.rules.videosPerListing.status, "confirmed");
  assert.equal(statusFile.rules.videosPerListing.value, 1);
  assert.equal(statusFile.rules.mediaApiEndpoints.status, "not_confirmed");
  assert.equal(statusFile.rules.maxDurationSeconds.status, "not_confirmed");
  assert.equal(statusFile.rules.supportedSites.status, "not_confirmed");
  assert.equal(statusFile.rules.oauthScopes.status, "not_confirmed");

  // Additive-only migration check.
  const sql = fs.readFileSync(path.join(__dirname, "..", "supabase", "migrations", "202612170001_ebay_listing_videos.sql"), "utf8");
  assert.match(sql, /create table if not exists public\.ebay_listing_video_jobs/i);
  assert.doesNotMatch(sql, /\bdrop\s+table|\btruncate\b|\bdelete\s+from|\balter\s+table\s+.*\bdrop\b/i);

  // Routes enforce owner session & never hardcode secrets, emails, phone numbers, or sample data.
  const filesToInspect = [
    "config/ebay-video-status.json",
    "lib/blockedItems.js",
    "lib/ebayVideoPrep.js",
    "lib/ebayListingVideo.js",
    "pages/api/channels/ebay/listing-video.js",
    "pages/api/channels/ebay/listing-video-upload.js",
    "components/EbayListingVideoPanel.js",
  ];
  for (const rel of filesToInspect) {
    const content = fs.readFileSync(path.join(__dirname, "..", rel), "utf8");
    assert.doesNotMatch(content, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, `${rel} must not contain email addresses`);
    assert.doesNotMatch(content, /\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/, `${rel} must not contain phone numbers`);
    assert.doesNotMatch(content, /readFileSync\([^)]*\.env/i, `${rel} must not read .env files directly`);
  }
  const routeSrc = fs.readFileSync(path.join(__dirname, "..", "pages/api/channels/ebay/listing-video.js"), "utf8");
  const uploadSrc = fs.readFileSync(path.join(__dirname, "..", "pages/api/channels/ebay/listing-video-upload.js"), "utf8");
  assert.match(routeSrc, /requireOwnerSession/);
  assert.match(uploadSrc, /requireOwnerSession/);
});
