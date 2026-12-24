"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { EbayConnector } = require("../lib/channels/apiConnectors");
const groupListing = require("../lib/channels/ebayGroupListing");
const { checkBlockedItem } = require("../lib/blockedItems");
const { prepareVideoForEbay, evaluateVideoForEbay, validateUploadedVideoFile, sha256File, MAX_FILE_SIZE_BYTES } = require("../lib/ebayVideoPrep");
const { requireOwnerSession } = require("../lib/requireSession");
const {
  SEND_VIDEO_CONFIRM,
  makeListingKey,
  listVideosForListing,
  compareListingSnapshots,
  createVideoJobStore,
  previewListingVideo,
  sendVideoToEbayListing,
  pollEbayListingVideoJob,
  checkEbayVideoContentRules,
  evaluateVideoDraftForEbay,
  previewVideoDraftForEbay,
  sendVideoDraftToEbay,
  pollVideoDraftEbayStatus,
} = require("../lib/ebayListingVideo");
const { isDraftApproved, extractDraftEbayListing } = require("../lib/videoDraft");
const { loadTsModule } = require("./helpers/load-ts");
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

function writeVideoFile(filePath, content = "mp4-bytes-for-unit-test") {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const ext = path.extname(filePath).toLowerCase();
  const header =
    ext === ".webm" || ext === ".mkv"
      ? Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81])
      : ext === ".avi"
        ? Buffer.from("RIFF\x24\x00\x00\x00AVI ", "latin1")
        : Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypisom", "ascii")]);
  fs.writeFileSync(filePath, Buffer.concat([header, Buffer.from(content, "utf8")]));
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
    assert.equal(fs.readFileSync(src).toString("utf8").endsWith(origContent), true);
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

// ── 12. Charizard block precision: neither too narrow nor too wide ───────

test("Charizard block catches variants/aliases/aspects without blocking other Charizard cards", () => {
  // Must block: variants that were previously too narrow.
  const mustBlock = [
    { name: "Charizard", set: "Base Set 2", number: "4" },
    { name: "Charizard", set: "BS2", number: "004/130" },
    { name: "Charizard", set: "Base Set II", number: "4/130" },
    { title: "Pokemon Base Set II Charizard Holo 4/130" },
    { sku: "pokemon-base-set-2-charizard-4-130" },
    { sku: "charizard_bs2_4_130" },
    { title: "2000 Pokemon Charizard Holo 4/130 PSA 8" },
    { title: "Pokemon Base Set 2 Charizard Holo #4" },
    {
      title: "Vintage Holo Card",
      product: {
        title: "Vintage Holo Card",
        aspects: { Character: ["Charizard"], Set: ["Base Set 2"], "Card Number": ["4"] },
      },
    },
    {
      ItemID: "123",
      Title: "Vintage Holo",
      ItemSpecifics: {
        NameValueList: [
          { Name: "Card Name", Value: "Charizard" },
          { Name: "Set", Value: "Base Set 2" },
          { Name: "Card Number", Value: "4" },
        ],
      },
    },
  ];
  for (const item of mustBlock) {
    assert.equal(checkBlockedItem(item).blocked, true, `MUST block: ${JSON.stringify(item)}`);
  }

  // Must NOT block: other Charizard cards or non-card items (previously too wide).
  const mustAllow = [
    {
      name: "Charizard",
      set: "Base Set",
      number: "4/102",
      title: "1999 Base Set Charizard Holo 4/102",
      description: "Original 1999 Base Set print, NOT the 2000 Base Set 2 4/130 reprint.",
    },
    {
      title: "1999 Base Set Shadowless Charizard 4/102 Holo",
      description: "Earlier original print, unlike Base Set 2 4/130.",
    },
    {
      title: "Charizard ex 125/197 Obsidian Flames",
      description: "Modern Charizard card, not Base Set 2 4/130.",
    },
    {
      title: "Dark Charizard 4/82 Team Rocket Holo",
      description: "From Team Rocket set (not Base Set 2 4/130).",
    },
    {
      title: "Base Set 2 Blastoise 2/130 Holo",
      description: "Great companion to Base Set 2 Charizard 4/130.",
    },
    {
      title: "Base Set 2 Charmeleon 35/130",
      description: "Evolves into Charizard.",
    },
    {
      title: "Base Set 2 Booster Pack Charizard Artwork Sealed",
    },
  ];
  for (const item of mustAllow) {
    assert.equal(checkBlockedItem(item).blocked, false, `MUST NOT falsely block: ${JSON.stringify(item)}`);
  }
});

// ── 13. Fake, still-image, zero-byte, and huge video files rejected ──────

test("rejects fake video bytes, still images renamed to .mp4, missing duration, and oversized source files", async () => {
  const ws = makeTempWorkspace();
  try {
    // Still image reported by ffprobe (e.g. PNG/JPEG renamed to fake.mp4) MUST be rejected.
    const pngProbe = evaluateVideoForEbay({
      bytes: 12000,
      ext: ".mp4",
      container: "png_pipe",
      videoCodec: "png",
      pixFmt: "rgba",
      audioCodec: null,
      hasAudio: false,
      width: 800,
      height: 800,
      durationSeconds: null,
    });
    assert.equal(pngProbe.eligible, false, "still image renamed to .mp4 must be rejected");

    const jpegProbe = evaluateVideoForEbay({
      bytes: 25000,
      ext: ".mp4",
      container: "image2",
      videoCodec: "mjpeg",
      pixFmt: "yuvj420p",
      audioCodec: null,
      hasAudio: false,
      width: 1080,
      height: 1080,
      durationSeconds: null,
    });
    assert.equal(jpegProbe.eligible, false, "JPEG renamed to .mp4 must be rejected");

    // Zero or unknown duration must be rejected.
    const noDur = evaluateVideoForEbay({
      bytes: 25000,
      ext: ".mp4",
      container: "mp4",
      videoCodec: "h264",
      pixFmt: "yuv420p",
      audioCodec: "aac",
      hasAudio: true,
      width: 1080,
      height: 1920,
      durationSeconds: null,
    });
    assert.equal(noDur.eligible, false, "video with no readable duration must be rejected");

    // Oversized source file (>350 MB) must be rejected before running ffmpeg.
    const huge = evaluateVideoForEbay({
      bytes: 400 * 1024 * 1024,
      ext: ".mp4",
      container: "mp4",
      videoCodec: "h264",
      pixFmt: "yuv420p",
      audioCodec: "aac",
      hasAudio: true,
      width: 1080,
      height: 1920,
      durationSeconds: 30,
    });
    assert.equal(huge.eligible, false, "huge >350 MB source file must be rejected");

    // Fake .mp4 containing HTML/text bytes must be rejected by previewListingVideo BEFORE calling ffprobe!
    const fakeHtml = path.join(ws.commercialsDir, "fake.mp4");
    fs.writeFileSync(fakeHtml, Buffer.from("<!doctype html><script>alert(1)</script>", "utf8"));
    let probedFake = false;
    const fakePreview = await previewListingVideo({
      listing: { listingId: "198500001111", title: "Brass Compass" },
      videoPath: fakeHtml,
      tenantId: "tenant-1",
      allowedRoots: [ws.commercialsDir],
      probeImpl: async () => {
        probedFake = true;
        return compliantProbe(fakeHtml)();
      },
    });
    assert.equal(fakePreview.ok, false, "fake HTML .mp4 must fail preview");
    assert.equal(probedFake, false, "magic-byte check must reject fake file before ffprobe");
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 14. Inventory API: unknown field wipe, missing offer, sale-during-write & safe rollback ──

test("Inventory API refuses missing offer, catches wiped unknown fields, detects sale during write, and rolls back safely without restoring old quantity", async () => {
  const ws = makeTempWorkspace();
  try {
    const mp4Header = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypisom"), Buffer.from("00000000valid-video-payload")]);
    const videoFile = path.join(ws.commercialsDir, "SKU-200_reel.mp4");
    fs.writeFileSync(videoFile, mp4Header);

    // 14a: Missing offer MUST be refused (never fabricate ACTIVE/FIXED_PRICE/EBAY_US).
    {
      const listing = { sku: "SKU-NO-OFFER", title: "Mystery Item" };
      let mediaCalls = 0;
      const fetchImpl = async (url) => {
        const target = String(url);
        if (target.includes("/commerce/media/")) mediaCalls += 1;
        if (target.endsWith("/sell/inventory/v1/inventory_item/SKU-NO-OFFER")) {
          return jsonResp(200, {
            sku: "SKU-NO-OFFER",
            availability: { shipToLocationAvailability: { quantity: 1 } },
            product: { title: "Mystery Item" },
          });
        }
        if (target.includes("/sell/inventory/v1/offer")) {
          return jsonResp(200, { offers: [] });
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
        store: createVideoJobStore({ filePath: path.join(ws.dir, "jobs-no-offer.json") }),
        allowedRoots: [ws.commercialsDir],
        outputDir: ws.readyDir,
        probeImpl: compliantProbe(videoFile),
      });
      assert.equal(res.ok, false, "must refuse inventory item with no offer");
      assert.equal(mediaCalls, 0);
    }

    // 14b: Unknown field wiped by eBay on PUT is caught by after-check and safely rolled back!
    {
      const listing = { sku: "SKU-200", offerId: "offer-200", listingId: "333000200", title: "Vintage Lamp" };
      let inventoryItem = {
        sku: "SKU-200",
        locale: "en_US",
        condition: "USED_EXCELLENT",
        packageWeightAndSize: { weight: { value: 2, unit: "POUND" } },
        unknownFutureEbayField: { keepMe: true },
        availability: { shipToLocationAvailability: { quantity: 2 } },
        product: {
          title: "Vintage Lamp",
          description: "Works great.",
          imageUrls: ["https://i.ebayimg.com/lamp.jpg"],
          aspects: { Brand: ["Vintage"] },
          customProductExtra: "do-not-wipe",
        },
      };
      const offer = {
        offerId: "offer-200",
        sku: "SKU-200",
        marketplaceId: "EBAY_US",
        format: "FIXED_PRICE",
        status: "PUBLISHED",
        availableQuantity: 2,
        listingDescription: "Works great.",
        pricingSummary: { price: { value: "59.99", currency: "USD" } },
        listingPolicies: { fulfillmentPolicyId: "f1", paymentPolicyId: "p1", returnPolicyId: "r1" },
        merchantLocationKey: "loc-1",
        listing: { listingId: "333000200", listingStatus: "ACTIVE", soldQuantity: 0 },
      };

      let putCount = 0;
      const putPayloads = [];
      const fetchImpl = async (url, opts = {}) => {
        const target = String(url);
        if (target.endsWith("/sell/inventory/v1/inventory_item/SKU-200") && (opts.method || "GET") === "GET") {
          return jsonResp(200, JSON.parse(JSON.stringify(inventoryItem)));
        }
        if (target.endsWith("/sell/inventory/v1/offer/offer-200")) {
          return jsonResp(200, JSON.parse(JSON.stringify(offer)));
        }
        if (target.endsWith("/video")) return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|wipe|0" });
        if (target.endsWith("/upload")) return jsonResp(200, {});
        if (target.includes("/video/")) return jsonResp(200, { videoId: "v1|wipe|0", status: "LIVE" });
        if (target.endsWith("/sell/inventory/v1/inventory_item/SKU-200") && opts.method === "PUT") {
          putCount += 1;
          const body = JSON.parse(opts.body);
          putPayloads.push(body);
          if (putCount === 1) {
            // Simulate eBay dropping an unknown field on the first PUT.
            inventoryItem = JSON.parse(JSON.stringify(body));
            delete inventoryItem.unknownFutureEbayField;
          } else {
            // Rollback PUT succeeds and restores item.
            inventoryItem = JSON.parse(JSON.stringify(body));
          }
          return jsonResp(204, null);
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
        store: createVideoJobStore({ filePath: path.join(ws.dir, "jobs-wipe.json") }),
        allowedRoots: [ws.commercialsDir],
        outputDir: ws.readyDir,
        probeImpl: compliantProbe(videoFile),
      });
      assert.equal(res.ok, false, "must fail when unknown field is wiped");
      assert.equal(res.code, "listing_diff_mismatch");
      assert.ok(putCount === 2, "must attempt safe rollback PUT");
      assert.deepEqual(inventoryItem.unknownFutureEbayField, { keepMe: true }, "rollback must restore wiped unknown field");
      assert.deepEqual(inventoryItem.product.videoIds || [], [], "rollback must remove newly added videoId");
      assert.equal(res.job.rollback?.attempted, true);
      assert.equal(res.job.rollback?.ok, true);
    }

    // 14c: Sale between READ and WRITE on createOrReplaceInventoryItem:
    // soldQuantity increases from 0 -> 1 while our PUT accidentally pushed stale qty=2 back!
    // After-check MUST catch the sale and correct qty DOWN to 1 (NEVER leave 2 or raise qty!).
    {
      const listing = { sku: "SKU-SALE", offerId: "offer-sale", listingId: "333000201", title: "Vintage Lamp" };
      let inventoryItem = {
        sku: "SKU-SALE",
        condition: "USED_EXCELLENT",
        availability: { shipToLocationAvailability: { quantity: 2 } },
        product: { title: "Vintage Lamp", description: "Works great.", imageUrls: ["https://i.ebayimg.com/lamp.jpg"] },
      };
      let offer = {
        offerId: "offer-sale",
        sku: "SKU-SALE",
        marketplaceId: "EBAY_US",
        format: "FIXED_PRICE",
        status: "PUBLISHED",
        availableQuantity: 2,
        listingDescription: "Works great.",
        pricingSummary: { price: { value: "59.99", currency: "USD" } },
        listingPolicies: { fulfillmentPolicyId: "f1", paymentPolicyId: "p1", returnPolicyId: "r1" },
        merchantLocationKey: "loc-1",
        listing: { listingId: "333000201", listingStatus: "ACTIVE", soldQuantity: 0 },
      };

      let putCount = 0;
      const fetchImpl = async (url, opts = {}) => {
        const target = String(url);
        if (target.endsWith("/sell/inventory/v1/inventory_item/SKU-SALE") && (opts.method || "GET") === "GET") {
          return jsonResp(200, JSON.parse(JSON.stringify(inventoryItem)));
        }
        if (target.endsWith("/sell/inventory/v1/offer/offer-sale")) {
          return jsonResp(200, JSON.parse(JSON.stringify(offer)));
        }
        if (target.endsWith("/video")) return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|sale|0" });
        if (target.endsWith("/upload")) return jsonResp(200, {});
        if (target.includes("/video/")) return jsonResp(200, { videoId: "v1|sale|0", status: "LIVE" });
        if (target.endsWith("/sell/inventory/v1/inventory_item/SKU-SALE") && opts.method === "PUT") {
          putCount += 1;
          const body = JSON.parse(opts.body);
          if (putCount === 1) {
            // A buyer bought 1 unit right BEFORE this PUT landed, so soldQuantity is now 1,
            // AND this stale PUT overwrote shipToLocationAvailability.quantity back to 2!
            offer = { ...offer, listing: { ...offer.listing, soldQuantity: 1 } };
            inventoryItem = body;
          } else {
            inventoryItem = body;
            offer = { ...offer, availableQuantity: body.availability.shipToLocationAvailability.quantity };
          }
          return jsonResp(204, null);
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
        store: createVideoJobStore({ filePath: path.join(ws.dir, "jobs-sale.json") }),
        allowedRoots: [ws.commercialsDir],
        outputDir: ws.readyDir,
        probeImpl: compliantProbe(videoFile),
      });
      assert.equal(res.ok, false, "must detect sale during Inventory API write");
      assert.equal(res.code, "sale_during_write");
      assert.equal(inventoryItem.availability.shipToLocationAvailability.quantity, 1, "corrective rollback MUST lower quantity to 1, NEVER leave stale 2");
      assert.deepEqual(inventoryItem.product.videoIds || [], [], "corrective rollback must remove videoId");
    }
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 15. Trading API: unknown field check & safe video-only rollback ──────

test("Trading API catches unexpected change and rolls back ONLY VideoDetails (never writing Quantity, Price, or Title)", async () => {
  const ws = makeTempWorkspace();
  try {
    const mp4Header = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypisom"), Buffer.from("00000000trading-rb-video")]);
    const videoFile = path.join(ws.commercialsDir, "trb.mp4");
    fs.writeFileSync(videoFile, mp4Header);
    const listing = { listingId: "198500001111", sku: "ebay-198500001111", listedOnEbay: true };

    let attachedVideoId = null;
    let extraChanged = false;
    const reviseBodies = [];
    const fetchImpl = async (url, opts = {}) => {
      const target = String(url);
      if (target.includes("/ws/api.dll")) {
        const callName = opts.headers["X-EBAY-API-CALL-NAME"];
        if (callName === "GetItem") {
          const baseXml = tradingGetItemXml({
            VideoID: attachedVideoId,
            QuantitySold: extraChanged ? "2" : "1",
          });
          return xmlResp(200, baseXml);
        }
        if (callName === "ReviseFixedPriceItem") {
          reviseBodies.push(opts.body);
          if (opts.body.includes("<DeletedField>Item.VideoDetails</DeletedField>")) {
            attachedVideoId = null;
          } else {
            attachedVideoId = "v1|trb|0";
            extraChanged = true; // Simulate a sale happening during ReviseFixedPriceItem!
          }
          return xmlResp(200, `<ReviseFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></ReviseFixedPriceItemResponse>`);
        }
      }
      if (target.endsWith("/video")) return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|trb|0" });
      if (target.endsWith("/upload")) return jsonResp(200, {});
      if (target.includes("/video/")) return jsonResp(200, { videoId: "v1|trb|0", status: "LIVE" });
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
    assert.equal(reviseBodies.length, 2, "must roll back VideoDetails only");
    assert.match(reviseBodies[1], /<DeletedField>Item\.VideoDetails<\/DeletedField>/);
    assert.doesNotMatch(reviseBodies[1], /<Quantity>|<StartPrice>|<Title>|<Description>|<PictureDetails>/, "rollback must NEVER send Quantity/Price/Title");
    assert.equal(attachedVideoId, null);
    assert.equal(res.job.rollback?.ok, true);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 16. Cross-tenant isolation & URL/symlink/path-escape blocking ────────

test("blocks cross-tenant video/job access, URLs, symlinks, and paths outside caller tenant", async () => {
  const ws = makeTempWorkspace();
  try {
    const mp4Header = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypisom"), Buffer.from("00000000tenant-a-secret")]);
    const uploadsRoot = path.join(ws.dir, "private-uploads");
    const tenantADir = path.join(uploadsRoot, "tenant-a");
    const tenantBDir = path.join(uploadsRoot, "tenant-b");
    fs.mkdirSync(tenantADir, { recursive: true });
    fs.mkdirSync(tenantBDir, { recursive: true });
    const tenantAFile = path.join(tenantADir, "secret.mp4");
    fs.writeFileSync(tenantAFile, mp4Header);

    // Tenant B listing videos must NOT see Tenant A's upload.
    const listedForB = listVideosForListing(
      { sku: "secret" },
      { tenantId: "tenant-b", uploadsBaseDir: uploadsRoot, commercialsDir: ws.commercialsDir, isOwner: false }
    );
    assert.equal(listedForB.all.length, 0, "Tenant B must not see Tenant A's uploaded video");

    // Tenant B cannot preview Tenant A's file path.
    const badPreview = await previewListingVideo({
      listing: { listingId: "198500001111", title: "Item" },
      videoPath: tenantAFile,
      tenantId: "tenant-b",
      uploadsBaseDir: uploadsRoot,
      commercialsDir: ws.commercialsDir,
      isOwner: false,
      probeImpl: compliantProbe(tenantAFile),
    });
    assert.equal(badPreview.ok, false, "Tenant B must not preview Tenant A's video");

    // URLs & traversal paths must be rejected.
    const badPaths = [
      "https://evil.example/video.mp4",
      "http://127.0.0.1:3001/commercials/test.mp4",
      "file:///C:/Windows/win.ini.mp4",
      "\\\\attacker\\share\\video.mp4",
      "/uploads/other-customer-file.mp4",
      "/commercials/../../package.json",
    ];
    for (const p of badPaths) {
      const r = await previewListingVideo({
        listing: { listingId: "198500001111", title: "Item" },
        videoPath: p,
        tenantId: "tenant-b",
        uploadsBaseDir: uploadsRoot,
        commercialsDir: ws.commercialsDir,
        isOwner: false,
        probeImpl: compliantProbe(tenantAFile),
      });
      assert.equal(r.ok, false, `must reject unsafe path/link: ${p}`);
    }

    // Tenant B cannot poll Tenant A's job even with the exact idempotencyKey.
    const store = createVideoJobStore({ filePath: ws.jobsFile });
    await store.saveJob({
      tenantId: "tenant-a",
      listingKey: "listing:198500001111",
      idempotencyKey: "known-key-123",
      sourceVideoName: "secret.mp4",
      sourceVideoSha256: "abc",
      ebayVideoId: "v1|sec|0",
      status: "checking",
    });
    const crossPoll = await pollEbayListingVideoJob({
      tenantId: "tenant-b",
      idempotencyKey: "known-key-123",
      store,
      connector: fakeConnector(),
      fetchImpl: async () => {
        throw new Error("cross-tenant poll must never call eBay");
      },
    });
    assert.equal(crossPoll.ok, false);
    assert.equal(crossPoll.code, "job_not_found");

    // Missing tenantId must be refused in pollEbayListingVideoJob too.
    const noTenantPoll = await pollEbayListingVideoJob({
      tenantId: "",
      idempotencyKey: "known-key-123",
      store,
      connector: fakeConnector(),
    });
    assert.equal(noTenantPoll.ok, false);
    assert.equal(noTenantPoll.code, "missing_tenant");
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 17. Approval cannot be reused for another SKU/offer/listing/tenant ───

test("approval cannot be reused by swapping SKU/offer under same listingId or replaying a used approval token", async () => {
  const ws = makeTempWorkspace();
  try {
    const mp4Header = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypisom"), Buffer.from("00000000approval-bind-bytes")]);
    const videoFile = path.join(ws.commercialsDir, "bind.mp4");
    fs.writeFileSync(videoFile, mp4Header);

    const listingA = { listingId: "333000100", sku: "SKU-A", offerId: "offer-A", title: "Item A" };
    const listingSwapped = { listingId: "333000100", sku: "SKU-B", offerId: "offer-B", title: "Item B" };

    const preview = await previewListingVideo({
      listing: listingA,
      videoPath: videoFile,
      tenantId: "tenant-1",
      allowedRoots: [ws.commercialsDir],
      probeImpl: compliantProbe(videoFile),
    });
    assert.equal(preview.ok, true);
    assert.ok(preview.approvalBinding.approvalToken, "preview must return signed approvalToken");

    let networkCalls = 0;
    const fetchImpl = async () => {
      networkCalls += 1;
      throw new Error("swapped approval must never call eBay");
    };

    // Swapping SKU/offer while keeping listingId MUST be refused!
    const swappedRes = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing: listingSwapped,
      videoPath: videoFile,
      approval: {
        approved: true,
        confirm: SEND_VIDEO_CONFIRM,
        approvedBy: "owner-josh",
        approvedAt: new Date().toISOString(),
        ...preview.approvalBinding,
      },
      connector: fakeConnector(),
      fetchImpl,
      store: createVideoJobStore({ filePath: ws.jobsFile }),
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
    });
    assert.equal(swappedRes.ok, false, "swapping SKU/offer with same listingId must fail approval");
    assert.equal(swappedRes.code, "approval_required");
    assert.equal(networkCalls, 0);

    // Replaying Tenant 1's approval under Tenant 2 MUST be refused!
    const crossTenantApproval = await sendVideoToEbayListing({
      tenantId: "tenant-2",
      listing: listingA,
      videoPath: videoFile,
      approval: {
        approved: true,
        confirm: SEND_VIDEO_CONFIRM,
        approvedBy: "other-user",
        approvedAt: new Date().toISOString(),
        ...preview.approvalBinding,
      },
      connector: fakeConnector(),
      fetchImpl,
      store: createVideoJobStore({ filePath: ws.jobsFile }),
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
    });
    assert.equal(crossTenantApproval.ok, false, "Tenant 1 approval must not work for Tenant 2");
    assert.equal(crossTenantApproval.code, "approval_required");
    assert.equal(networkCalls, 0);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 18. Two tabs pressing Send at the exact same time ────────────────────

test("two tabs pressing Send at the exact same tick only run ONE upload and reject the second with job_already_running", async () => {
  const ws = makeTempWorkspace();
  try {
    const mp4Header = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypisom"), Buffer.from("00000000double-tab-video")]);
    const videoFile = path.join(ws.commercialsDir, "double.mp4");
    fs.writeFileSync(videoFile, mp4Header);
    const listing = { listingId: "198500001111", sku: "ebay-198500001111", listedOnEbay: true };
    const approval = await makeApproval(listing, videoFile);
    const store = createVideoJobStore({ filePath: ws.jobsFile });
    // Simulate a 10ms async store read (like Supabase or busy disk) so both tabs
    // arrive before ACTIVE_RUNS is currently set after the awaits!
    const asyncStore = {
      ...store,
      async getByIdempotencyKey(t, k) {
        await new Promise((r) => setTimeout(r, 10));
        return store.getByIdempotencyKey(t, k);
      },
      async getActiveForListing(t, l) {
        await new Promise((r) => setTimeout(r, 10));
        return store.getActiveForListing(t, l);
      },
    };

    let createCalls = 0;
    let uploadCalls = 0;
    let attachedVideoId = null;
    const fetchImpl = async (url, opts = {}) => {
      await new Promise((r) => setTimeout(r, 15));
      const target = String(url);
      if (target.includes("/ws/api.dll")) {
        const callName = opts.headers["X-EBAY-API-CALL-NAME"];
        if (callName === "GetItem") return xmlResp(200, tradingGetItemXml({ VideoID: attachedVideoId }));
        if (callName === "ReviseFixedPriceItem") {
          attachedVideoId = "v1|dbl|0";
          return xmlResp(200, `<ReviseFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></ReviseFixedPriceItemResponse>`);
        }
      }
      if (target.endsWith("/video")) {
        createCalls += 1;
        return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|dbl|0" });
      }
      if (target.endsWith("/upload")) {
        uploadCalls += 1;
        return jsonResp(200, {});
      }
      if (target.includes("/video/")) return jsonResp(200, { videoId: "v1|dbl|0", status: "LIVE" });
      throw new Error("unexpected " + target);
    };

    const [r1, r2] = await Promise.all([
      sendVideoToEbayListing({
        tenantId: "tenant-1",
        listing,
        videoPath: videoFile,
        approval,
        connector: fakeConnector(),
        fetchImpl,
        store: asyncStore,
        allowedRoots: [ws.commercialsDir],
        outputDir: ws.readyDir,
        probeImpl: compliantProbe(videoFile),
        runnerId: "tab-1",
      }),
      sendVideoToEbayListing({
        tenantId: "tenant-1",
        listing,
        videoPath: videoFile,
        approval,
        connector: fakeConnector(),
        fetchImpl,
        store: asyncStore,
        allowedRoots: [ws.commercialsDir],
        outputDir: ws.readyDir,
        probeImpl: compliantProbe(videoFile),
        runnerId: "tab-2",
      }),
    ]);

    const okResults = [r1, r2].filter((r) => r.ok);
    const conflictResults = [r1, r2].filter((r) => !r.ok && r.code === "job_already_running");
    assert.equal(okResults.length, 1, "exactly one tab must succeed");
    assert.equal(conflictResults.length, 1, "second tab must get job_already_running");
    assert.equal(createCalls, 1, "createVideo must be called ONCE");
    assert.equal(uploadCalls, 1, "uploadVideo must be called ONCE");
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 19. Restart in every step (PENDING_UPLOAD poll & crash mid-attaching) ─

test("restart after createVideo before bytes land does not loop in checking, and restart mid-attaching verifies against original beforeSnapshot without double-attaching", async () => {
  const ws = makeTempWorkspace();
  try {
    const mp4Header = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypisom"), Buffer.from("00000000restart-every-step")]);
    const videoFile = path.join(ws.commercialsDir, "restart.mp4");
    fs.writeFileSync(videoFile, mp4Header);
    const listing = { listingId: "198500001111", sku: "ebay-198500001111", listedOnEbay: true };
    const store = createVideoJobStore({ filePath: ws.jobsFile });

    // 19a: Crash after createVideo before upload bytes reached eBay -> poll sees PENDING_UPLOAD.
    await store.saveJob({
      tenantId: "tenant-1",
      listingKey: makeListingKey(listing),
      listingId: listing.listingId,
      sku: listing.sku,
      listingApi: "trading",
      idempotencyKey: "k-pending-upload",
      sourceVideoName: "restart.mp4",
      sourceVideoPath: videoFile,
      sourceVideoSha256: await sha256File(videoFile),
      ebayVideoId: "v1|pend|0",
      ebayVideoStatus: "PENDING_UPLOAD",
      status: "uploading",
      uploadedAt: null,
      leaseExpiresAt: null,
    });
    const polledPending = await pollEbayListingVideoJob({
      tenantId: "tenant-1",
      listing,
      idempotencyKey: "k-pending-upload",
      connector: fakeConnector(),
      store,
      fetchImpl: async (url) => {
        if (String(url).includes("/video/")) return jsonResp(200, { videoId: "v1|pend|0", status: "PENDING_UPLOAD" });
        throw new Error("unexpected " + url);
      },
    });
    assert.equal(polledPending.ok, false, "PENDING_UPLOAD must NOT falsely report ok/checking");
    assert.equal(polledPending.code, "upload_interrupted");
    assert.notEqual(polledPending.job.status, "checking");

    // 19b: Crash right after ReviseFixedPriceItem succeeded, BEFORE after-check saved status="live"!
    const origBeforeSnapshot = {
      api: "trading",
      listingId: "198500001111",
      sku: "ebay-198500001111",
      offerId: null,
      marketplaceId: "EBAY_US",
      status: "Active",
      offerStatus: "",
      listingType: "FixedPriceItem",
      hasVariations: false,
      title: "Vintage Brass Compass",
      description: "Clean brass compass in original box.",
      itemDescription: "Clean brass compass in original box.",
      price: { value: "45.00", currency: "USD" },
      quantity: 2,
      totalQuantity: 3,
      quantitySold: 1,
      photos: ["https://i.ebayimg.com/images/g/a/s-l1600.jpg", "https://i.ebayimg.com/images/g/b/s-l1600.jpg"],
      condition: "3000",
      policies: { fulfillmentPolicyId: "ship-1", paymentPolicyId: "pay-1", returnPolicyId: "ret-1", merchantLocationKey: "10001" },
      videoIds: [],
    };
    await store.saveJob({
      tenantId: "tenant-1",
      listingKey: makeListingKey(listing),
      listingId: listing.listingId,
      sku: listing.sku,
      listingApi: "trading",
      idempotencyKey: "k-mid-attach",
      sourceVideoName: "restart.mp4",
      sourceVideoPath: videoFile,
      sourceVideoSha256: await sha256File(videoFile),
      ebayVideoId: "v1|mid|0",
      ebayVideoStatus: "LIVE",
      status: "attaching",
      uploadedAt: new Date().toISOString(),
      beforeSnapshot: origBeforeSnapshot,
      leaseExpiresAt: null,
    });

    let reviseCalls = 0;
    const resumedAttach = await pollEbayListingVideoJob({
      tenantId: "tenant-1",
      listing,
      idempotencyKey: "k-mid-attach",
      connector: fakeConnector(),
      store,
      fetchImpl: async (url, opts = {}) => {
        const target = String(url);
        if (target.includes("/video/")) return jsonResp(200, { videoId: "v1|mid|0", status: "LIVE" });
        if (target.includes("/ws/api.dll")) {
          const callName = opts.headers["X-EBAY-API-CALL-NAME"];
          if (callName === "GetItem") {
            // Video ALREADY landed before the crash!
            return xmlResp(200, tradingGetItemXml({ VideoID: "v1|mid|0" }));
          }
          if (callName === "ReviseFixedPriceItem") {
            reviseCalls += 1;
            return xmlResp(200, `<ReviseFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></ReviseFixedPriceItemResponse>`);
          }
        }
        throw new Error("unexpected " + target);
      },
    });
    assert.equal(resumedAttach.ok, true);
    assert.equal(resumedAttach.status, "live");
    assert.equal(resumedAttach.verified, true);
    assert.equal(reviseCalls, 0, "must NOT call ReviseFixedPriceItem a second time when video already landed before crash");
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 20. eBay saying the video failed (4xx upload error & terminal statuses) ─

test("eBay upload 400 failure unlocks the listing instead of sticking in uploading, and unknown/FAILED video status stops polling", async () => {
  const ws = makeTempWorkspace();
  try {
    const mp4HeaderA = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypisom"), Buffer.from("00000000bad-upload-a")]);
    const mp4HeaderB = Buffer.concat([Buffer.from([0x00, 0x00, 0x00, 0x18]), Buffer.from("ftypisom"), Buffer.from("00000000good-upload-b")]);
    const videoA = path.join(ws.commercialsDir, "badA.mp4");
    const videoB = path.join(ws.commercialsDir, "goodB.mp4");
    fs.writeFileSync(videoA, mp4HeaderA);
    fs.writeFileSync(videoB, mp4HeaderB);
    const listing = { listingId: "198500001111", sku: "ebay-198500001111", listedOnEbay: true };
    const store = createVideoJobStore({ filePath: ws.jobsFile });

    // Upload A fails with HTTP 400 from eBay.
    const failRes = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing,
      videoPath: videoA,
      approval: await makeApproval(listing, videoA),
      connector: fakeConnector(),
      store,
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoA),
      fetchImpl: async (url) => {
        const target = String(url);
        if (target.includes("/ws/api.dll")) return xmlResp(200, tradingGetItemXml());
        if (target.endsWith("/video")) return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|bad400|0" });
        if (target.endsWith("/upload")) return jsonResp(400, { errors: [{ errorId: 2001, message: "Unsupported video stream." }] });
        throw new Error("unexpected " + target);
      },
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.job.status, "failed", "HTTP 400 upload failure must move job to failed, not leave it stuck in uploading");
    assert.equal(failRes.retryable, false);

    // Now sending video B for the SAME listing MUST NOT get blocked with 409 job_already_running!
    let attachedVideoId = null;
    const resB = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing,
      videoPath: videoB,
      approval: await makeApproval(listing, videoB),
      connector: fakeConnector(),
      store,
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoB),
      fetchImpl: async (url, opts = {}) => {
        const target = String(url);
        if (target.includes("/ws/api.dll")) {
          if (opts.headers["X-EBAY-API-CALL-NAME"] === "ReviseFixedPriceItem") {
            attachedVideoId = "v1|goodB|0";
            return xmlResp(200, `<ReviseFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></ReviseFixedPriceItemResponse>`);
          }
          return xmlResp(200, tradingGetItemXml({ VideoID: attachedVideoId }));
        }
        if (target.endsWith("/video")) return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|goodB|0" });
        if (target.endsWith("/upload")) return jsonResp(200, {});
        if (target.includes("/video/")) return jsonResp(200, { videoId: "v1|goodB|0", status: "LIVE" });
        throw new Error("unexpected " + target);
      },
    });
    assert.equal(resB.ok, true, "second video must proceed after first video failed with HTTP 400");
    assert.equal(resB.status, "live");

    // Also test getVideo returning "FAILED" (not just BLOCKED/PROCESSING_FAILED) stops polling immediately.
    const videoC = path.join(ws.commercialsDir, "failedC.mp4");
    fs.writeFileSync(videoC, Buffer.concat([mp4HeaderA, Buffer.from("-c")]));
    const listing2 = { listingId: "198500002222", sku: "ebay-198500002222", listedOnEbay: true };
    const failedStatusRes = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing: listing2,
      videoPath: videoC,
      approval: await makeApproval(listing2, videoC),
      connector: fakeConnector(),
      store,
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoC),
      fetchImpl: async (url) => {
        const target = String(url);
        if (target.includes("/ws/api.dll")) return xmlResp(200, tradingGetItemXml({ ItemID: "198500002222", SKU: "ebay-198500002222" }));
        if (target.endsWith("/video")) return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|failc|0" });
        if (target.endsWith("/upload")) return jsonResp(200, {});
        if (target.includes("/video/")) return jsonResp(200, { videoId: "v1|failc|0", status: "FAILED", statusMessage: "Transcoding error." });
        throw new Error("unexpected " + target);
      },
    });
    assert.equal(failedStatusRes.ok, false);
    assert.equal(failedStatusRes.code, "ebay_video_rejected");
    assert.equal(failedStatusRes.job.status, "failed");
    assert.match(failedStatusRes.error, /Transcoding error/);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 21. Upload validator (PNG/empty/attached_pic) & signed-in non-owner 403 ──

test("upload validator rejects PNG/empty/audio-with-cover-art, and requireOwnerSession blocks signed-in non-owner customers with 403", async () => {
  const ws = makeTempWorkspace();
  try {
    // PNG bytes renamed to .mp4
    const fakePng = path.join(ws.uploadsDir, "photo.mp4");
    fs.writeFileSync(fakePng, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]));
    const pngCheck = await validateUploadedVideoFile(fakePng);
    assert.equal(pngCheck.ok, false);
    assert.equal(pngCheck.code, "fake_video_file");

    // Zero-byte .mp4
    const emptyFile = path.join(ws.uploadsDir, "empty.mp4");
    fs.writeFileSync(emptyFile, Buffer.alloc(0));
    const emptyCheck = await validateUploadedVideoFile(emptyFile);
    assert.equal(emptyCheck.ok, false);
    assert.equal(emptyCheck.code, "video_empty");

    // MP4 containing audio + attached_pic album cover (no real video stream)
    const audioCover = writeVideoFile(path.join(ws.uploadsDir, "song.mp4"), "m4a-audio-bytes");
    const coverCheck = await validateUploadedVideoFile(audioCover, {
      execFileImpl: async () => ({
        stdout: JSON.stringify({
          format: { format_name: "mov,mp4,m4a", duration: "20.0" },
          streams: [
            { codec_type: "audio", codec_name: "aac" },
            { codec_type: "video", codec_name: "mjpeg", width: 500, height: 500, disposition: { attached_pic: 1 } },
          ],
        }),
        stderr: "",
      }),
    });
    assert.equal(coverCheck.ok, false);
    assert.equal(coverCheck.code, "video_not_eligible");
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }

  // Signed-in non-owner customer MUST receive 403 from requireOwnerSession.
  const prevUrl = process.env.SUPABASE_URL;
  const prevAnon = process.env.SUPABASE_ANON_KEY;
  const prevOwner = process.env.PLATFORM_OWNER_TENANT_ID;
  const origFetch = globalThis.fetch;
  try {
    process.env.SUPABASE_URL = "https://supabase.invalid";
    process.env.SUPABASE_ANON_KEY = "anon-test-key";
    process.env.PLATFORM_OWNER_TENANT_ID = "owner-tenant-uuid";
    globalThis.fetch = async (url) => {
      if (String(url).includes("/auth/v1/user")) {
        return jsonResp(200, { id: "customer-user-1", email: ["customer", "example.invalid"].join("@") });
      }
      if (String(url).includes("/rest/v1/tenant_members")) {
        return jsonResp(200, [{ tenant_id: "customer-tenant-uuid", role: "owner" }]);
      }
      throw new Error("unexpected fetch " + url);
    };

    let statusSent = null;
    let bodySent = null;
    const res = {
      status(code) {
        statusSent = code;
        return {
          json(payload) {
            bodySent = payload;
            return payload;
          },
        };
      },
    };
    const session = await requireOwnerSession({ headers: { authorization: "Bearer valid-customer-token" } }, res);
    assert.equal(session, null);
    assert.equal(statusSent, 403);
    assert.equal(bodySent.ok, false);
  } finally {
    globalThis.fetch = origFetch;
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prevAnon;
    if (prevOwner === undefined) delete process.env.PLATFORM_OWNER_TENANT_ID;
    else process.env.PLATFORM_OWNER_TENANT_ID = prevOwner;
  }
});

// ── 22. Concurrent poll race, SKU/listingId overlap race, & Trading extra-field diff ──

test("blocks concurrent Send across overlapping SKU vs listingId, prevents double-attach on concurrent Poll, and catches Trading extra-field mutation", async () => {
  const ws = makeTempWorkspace();
  try {
    const videoFile = writeVideoFile(path.join(ws.commercialsDir, "overlap.mp4"), "overlap-race-bytes");
    const store = createVideoJobStore({ filePath: ws.jobsFile });

    // 22a: Concurrent Send where Tab 1 passes { sku: "SKU-OV" } and Tab 2 passes { listingId: "777", sku: "SKU-OV" }.
    let createCount = 0;
    let inventoryItem = {
      sku: "SKU-OV",
      locale: "en_GB",
      condition: "USED_EXCELLENT",
      availability: { shipToLocationAvailability: { quantity: 1 } },
      product: { title: "Lamp", description: "Nice", imageUrls: ["https://i.ebayimg.com/1.jpg"] },
    };
    const offer = {
      offerId: "offer-ov",
      sku: "SKU-OV",
      marketplaceId: "EBAY_US",
      format: "FIXED_PRICE",
      status: "PUBLISHED",
      availableQuantity: 1,
      listingDescription: "Nice",
      pricingSummary: { price: { value: "20.00", currency: "USD" } },
      listingPolicies: { fulfillmentPolicyId: "f1", paymentPolicyId: "p1", returnPolicyId: "r1" },
      merchantLocationKey: "loc-1",
      listing: { listingId: "777", listingStatus: "ACTIVE", soldQuantity: 0 },
    };
    let seenContentLanguage = null;
    const fetchInv = async (url, opts = {}) => {
      await new Promise((r) => setTimeout(r, 10));
      const target = String(url);
      if (target.endsWith("/sell/inventory/v1/inventory_item/SKU-OV") && (opts.method || "GET") === "GET") {
        return jsonResp(200, JSON.parse(JSON.stringify(inventoryItem)));
      }
      if (target.endsWith("/sell/inventory/v1/offer/offer-ov")) {
        return jsonResp(200, offer);
      }
      if (target.includes("/sell/inventory/v1/offer?")) {
        return jsonResp(200, { offers: [offer] });
      }
      if (target.endsWith("/video")) {
        createCount += 1;
        return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|ov|0" });
      }
      if (target.endsWith("/upload")) return jsonResp(200, {});
      if (target.includes("/video/")) return jsonResp(200, { videoId: "v1|ov|0", status: "LIVE" });
      if (target.endsWith("/sell/inventory/v1/inventory_item/SKU-OV") && opts.method === "PUT") {
        seenContentLanguage = opts.headers["Content-Language"];
        inventoryItem = JSON.parse(opts.body);
        return jsonResp(204, null);
      }
      throw new Error("unexpected " + target);
    };

    const listingBySku = { sku: "SKU-OV", title: "Lamp" };
    const listingByIdAndSku = { listingId: "777", sku: "SKU-OV", title: "Lamp" };
    const [a, b] = await Promise.all([
      sendVideoToEbayListing({
        tenantId: "tenant-1",
        listing: listingBySku,
        videoPath: videoFile,
        approval: await makeApproval(listingBySku, videoFile),
        connector: fakeConnector(),
        fetchImpl: fetchInv,
        store,
        allowedRoots: [ws.commercialsDir],
        outputDir: ws.readyDir,
        probeImpl: compliantProbe(videoFile),
        runnerId: "r-sku",
      }),
      sendVideoToEbayListing({
        tenantId: "tenant-1",
        listing: listingByIdAndSku,
        videoPath: videoFile,
        approval: await makeApproval(listingByIdAndSku, videoFile),
        connector: fakeConnector(),
        fetchImpl: fetchInv,
        store,
        allowedRoots: [ws.commercialsDir],
        outputDir: ws.readyDir,
        probeImpl: compliantProbe(videoFile),
        runnerId: "r-id-sku",
      }),
    ]);
    assert.equal([a, b].filter((r) => r.ok).length, 1);
    assert.equal([a, b].filter((r) => !r.ok && r.code === "job_already_running").length, 1);
    assert.equal(createCount, 1);
    assert.equal(seenContentLanguage, "en-GB", "PUT must match item's locale in Content-Language header");

    // 22b: Concurrent Poll on the same checking job only calls ReviseFixedPriceItem ONCE.
    const pollStore = createVideoJobStore({ filePath: path.join(ws.dir, "poll-race.json") });
    const tListing = { listingId: "198500003333", sku: "ebay-198500003333", listedOnEbay: true };
    await pollStore.saveJob({
      tenantId: "tenant-1",
      listingKey: makeListingKey(tListing),
      listingId: tListing.listingId,
      sku: tListing.sku,
      listingApi: "trading",
      idempotencyKey: "k-poll-race",
      sourceVideoName: "overlap.mp4",
      sourceVideoSha256: "abc",
      ebayVideoId: "v1|pr|0",
      ebayVideoStatus: "PROCESSING",
      status: "checking",
      uploadedAt: new Date().toISOString(),
      leaseExpiresAt: null,
    });
    let reviseCount = 0;
    let attached = null;
    const fetchPoll = async (url, opts = {}) => {
      await new Promise((r) => setTimeout(r, 15));
      const target = String(url);
      if (target.includes("/video/")) return jsonResp(200, { videoId: "v1|pr|0", status: "LIVE" });
      if (target.includes("/ws/api.dll")) {
        const callName = opts.headers["X-EBAY-API-CALL-NAME"];
        if (callName === "GetItem") return xmlResp(200, tradingGetItemXml({ ItemID: "198500003333", SKU: "ebay-198500003333", VideoID: attached }));
        if (callName === "ReviseFixedPriceItem") {
          reviseCount += 1;
          attached = "v1|pr|0";
          return xmlResp(200, `<ReviseFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></ReviseFixedPriceItemResponse>`);
        }
      }
      throw new Error("unexpected " + target);
    };
    const [p1, p2] = await Promise.all([
      pollEbayListingVideoJob({ tenantId: "tenant-1", listing: tListing, idempotencyKey: "k-poll-race", connector: fakeConnector(), fetchImpl: fetchPoll, store: pollStore, runnerId: "p1" }),
      pollEbayListingVideoJob({ tenantId: "tenant-1", listing: tListing, idempotencyKey: "k-poll-race", connector: fakeConnector(), fetchImpl: fetchPoll, store: pollStore, runnerId: "p2" }),
    ]);
    assert.equal(reviseCount, 1, "concurrent polls must only revise listing ONCE");
    assert.equal([p1, p2].some((r) => r.status === "live"), true);

    // 22c: Trading API extra/unknown field change (Subtitle disappeared) is caught & video rolled back safely!
    const subListing = { listingId: "198500004444", sku: "ebay-198500004444", listedOnEbay: true };
    let subVideo = null;
    let subMutated = false;
    const subReviseBodies = [];
    const fetchSub = async (url, opts = {}) => {
      const target = String(url);
      if (target.includes("/ws/api.dll")) {
        const callName = opts.headers["X-EBAY-API-CALL-NAME"];
        if (callName === "GetItem") {
          const xml = tradingGetItemXml({ ItemID: "198500004444", SKU: "ebay-198500004444", VideoID: subVideo }).replace(
            "</Title>",
            subMutated ? "</Title>" : "</Title><Subtitle>Rare Collector Piece</Subtitle>"
          );
          return xmlResp(200, xml);
        }
        if (callName === "ReviseFixedPriceItem") {
          subReviseBodies.push(opts.body);
          if (opts.body.includes("<DeletedField>Item.VideoDetails</DeletedField>")) {
            subVideo = null;
          } else {
            subVideo = "v1|sub|0";
            subMutated = true;
          }
          return xmlResp(200, `<ReviseFixedPriceItemResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack></ReviseFixedPriceItemResponse>`);
        }
      }
      if (target.endsWith("/video")) return jsonResp(201, {}, { Location: "https://apim.ebay.com/commerce/media/v1_beta/video/v1|sub|0" });
      if (target.endsWith("/upload")) return jsonResp(200, {});
      if (target.includes("/video/")) return jsonResp(200, { videoId: "v1|sub|0", status: "LIVE" });
      throw new Error("unexpected " + target);
    };
    const subRes = await sendVideoToEbayListing({
      tenantId: "tenant-1",
      listing: subListing,
      videoPath: videoFile,
      approval: await makeApproval(subListing, videoFile),
      connector: fakeConnector(),
      fetchImpl: fetchSub,
      store: createVideoJobStore({ filePath: path.join(ws.dir, "sub-diff.json") }),
      allowedRoots: [ws.commercialsDir],
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(videoFile),
    });
    assert.equal(subRes.ok, false, "must catch unexpected Subtitle removal on Trading API");
    assert.equal(subRes.code, "listing_diff_mismatch");
    assert.ok(subRes.unexpectedChanges.some((c) => c.field.includes("Subtitle")));
    assert.equal(subReviseBodies.length, 2, "must roll back VideoDetails only");
    assert.equal(subRes.job.rollback?.ok, true);
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

// ── 23. Approved Video Drafts (including Stock Commercials) -> eBay Listing Video ──

function makeInjectedFakeEbayClient({ inventoryItem, offer, statuses = ["PROCESSING", "LIVE"], videoId = "v1|draft-vid|0" } = {}) {
  const calls = [];
  let currentItem = inventoryItem ? JSON.parse(JSON.stringify(inventoryItem)) : null;
  let statusIdx = 0;

  const client = {
    calls,
    getCurrentItem: () => currentItem,
    async getInventoryItem(sku) {
      calls.push({ op: "getInventoryItem", sku });
      return currentItem ? JSON.parse(JSON.stringify(currentItem)) : null;
    },
    async getOffer(offerId) {
      calls.push({ op: "getOffer", offerId });
      return offer ? JSON.parse(JSON.stringify(offer)) : null;
    },
    async getOffersForSku(sku) {
      calls.push({ op: "getOffersForSku", sku });
      return offer ? [JSON.parse(JSON.stringify(offer))] : [];
    },
    async createVideo(payload) {
      calls.push({ op: "createVideo", payload });
      return { videoId, location: `https://apim.ebay.com/commerce/media/v1_beta/video/${videoId}` };
    },
    async uploadVideo(id, buffer, opts) {
      calls.push({ op: "uploadVideo", videoId: id, bytes: buffer.length, expectedSize: opts?.expectedSize });
      return { videoId: id, uploadedBytes: buffer.length, statusCode: 200 };
    },
    async getVideo(id) {
      const status = statuses[Math.min(statusIdx, statuses.length - 1)];
      statusIdx += 1;
      calls.push({ op: "getVideo", videoId: id, status });
      return { videoId: id, status, statusMessage: null };
    },
    async createOrReplaceInventoryItem(sku, payload) {
      calls.push({ op: "createOrReplaceInventoryItem", sku, payload: JSON.parse(JSON.stringify(payload)) });
      currentItem = JSON.parse(JSON.stringify(payload));
      return { ok: true };
    },
  };
  return client;
}

function makeSampleVideoDraft(ws, overrides = {}) {
  const draftsDir = path.join(ws.dir, "videoDrafts");
  fs.mkdirSync(draftsDir, { recursive: true });
  const id = overrides.id || "draft-stock-001";
  const mp4Path = writeVideoFile(path.join(draftsDir, `${id}.mp4`), "stock-commercial-video-bytes-123456");
  const draft = {
    id,
    tenantId: "tenant-1",
    ownerUserId: "owner-1",
    status: "approved",
    kind: "stock-commercial",
    title: "Vintage Brass Compass",
    description: "See the item on social: https://jardinsoutpost.pages.dev/api/v/v_abc1234567",
    pinnedComment: "Grab Vintage Brass Compass right here: https://jardinsoutpost.pages.dev/api/v/v_abc1234567",
    trackedLink: {
      code: "v_abc1234567",
      shortUrl: "https://jardinsoutpost.pages.dev/api/v/v_abc1234567",
      trackedUrl: "https://jardinsoutpost.pages.dev/product/vintage-compass?utm_medium=video",
    },
    videoFilePath: mp4Path,
    voiceoverEnabled: true,
    captionsEnabled: true,
    spokenScript: {
      spokenText: "Take a closer look at this Vintage Brass Compass in clean used condition with real photos from our desk.",
    },
    captions: {
      cues: [{ text: "Vintage Brass Compass — clean condition, real photos." }],
    },
    stockCommercial: {
      mode: "single",
      backgroundId: "other-clean-1",
      backgroundLabel: "Clean studio",
      introText: "This week's drop",
      outroText: "More finds weekly",
    },
    items: [
      {
        id: "SKU-COMPASS",
        sku: "SKU-COMPASS",
        title: "Vintage Brass Compass",
        ebayListingId: "333000999",
        ebayOfferId: "offer-999",
        listedOnEbay: true,
      },
    ],
    ...overrides,
  };
  fs.writeFileSync(path.join(draftsDir, `${id}.json`), JSON.stringify(draft, null, 2));
  return { draftsDir, draft, mp4Path };
}

test("JOB-STOCK-TO-EBAY-VIDEO: approved stock commercial uploads via fake eBay client, waits for LIVE, sets videoIds, keeps tracked links on social only", async () => {
  const ws = makeTempWorkspace();
  try {
    const { draftsDir, draft, mp4Path } = makeSampleVideoDraft(ws);
    assert.equal(isDraftApproved(draft), true);
    assert.deepEqual(extractDraftEbayListing(draft), {
      listingId: "333000999",
      sku: "SKU-COMPASS",
      offerId: "offer-999",
      title: "Vintage Brass Compass",
      slug: null,
      listedOnEbay: true,
    });

    const fakeEbay = makeInjectedFakeEbayClient({
      inventoryItem: {
        sku: "SKU-COMPASS",
        condition: "USED_EXCELLENT",
        availability: { shipToLocationAvailability: { quantity: 1 } },
        product: {
          title: "Vintage Brass Compass",
          description: "Clean brass compass in original box.",
          imageUrls: ["https://i.ebayimg.com/images/g/compass/s-l1600.jpg"],
        },
      },
      offer: {
        offerId: "offer-999",
        sku: "SKU-COMPASS",
        marketplaceId: "EBAY_US",
        format: "FIXED_PRICE",
        status: "PUBLISHED",
        availableQuantity: 1,
        listingDescription: "Clean brass compass in original box.",
        pricingSummary: { price: { value: "45.00", currency: "USD" } },
        listingPolicies: { fulfillmentPolicyId: "f1", paymentPolicyId: "p1", returnPolicyId: "r1" },
        merchantLocationKey: "loc-1",
        listing: { listingId: "333000999", listingStatus: "ACTIVE" },
      },
      statuses: ["PROCESSING", "LIVE"],
      videoId: "v1|stock-draft|0",
    });

    // Step 1: Dry-run rules preview makes ZERO eBay calls.
    const preview = await previewVideoDraftForEbay({
      draft,
      tenantId: "tenant-1",
      draftsDir,
      probeImpl: compliantProbe(mp4Path),
    });
    assert.equal(preview.ok, true);
    assert.equal(preview.rulesCheck.trackedLinksSocialOnly, true);
    assert.equal(fakeEbay.calls.length, 0);

    // Step 2: Sending WITHOUT explicit approval is refused (never automatic!).
    const unapprovedSend = await sendVideoDraftToEbay({
      draft,
      tenantId: "tenant-1",
      draftsDir,
      approval: null,
      persistDraftState: false,
      connector: fakeEbay,
      store: createVideoJobStore({ filePath: ws.jobsFile }),
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(mp4Path),
    });
    assert.equal(unapprovedSend.ok, false);
    assert.equal(unapprovedSend.code, "approval_required");
    assert.equal(fakeEbay.calls.length, 0);

    // Step 3: Confirmed send uploads via createVideo -> uploadVideo -> polls PROCESSING -> LIVE -> sets videoIds.
    const sent = await sendVideoDraftToEbay({
      draft,
      tenantId: "tenant-1",
      draftsDir,
      persistDraftState: false,
      approval: {
        ...preview.approvalBinding,
        approved: true,
        confirm: SEND_VIDEO_CONFIRM,
        approvedBy: "owner-1",
        approvedAt: new Date().toISOString(),
      },
      connector: fakeEbay,
      store: createVideoJobStore({ filePath: ws.jobsFile }),
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(mp4Path),
      maxPollAttempts: 3,
    });
    assert.equal(sent.ok, true);
    assert.equal(sent.status, "live");
    assert.equal(sent.verified, true);
    assert.equal(sent.videoId, "v1|stock-draft|0");
    assert.deepEqual(fakeEbay.getCurrentItem().product.videoIds, ["v1|stock-draft|0"]);

    // Verify tracked links stayed on social posts only and NEVER went to eBay createVideo!
    const createCall = fakeEbay.calls.find((c) => c.op === "createVideo");
    assert.ok(createCall, "must call createVideo");
    assert.equal(createCall.payload.description, "");
    assert.equal(createCall.payload.title.includes("jardinsoutpost"), false);
    assert.equal(createCall.payload.title.includes("/api/v/"), false);
    assert.equal(draft.trackedLink.shortUrl, "https://jardinsoutpost.pages.dev/api/v/v_abc1234567");
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

test("JOB-STOCK-TO-EBAY-VIDEO: waits for PROCESSING via pollVideoDraftEbayStatus without double-uploading", async () => {
  const ws = makeTempWorkspace();
  try {
    const { draftsDir, draft, mp4Path } = makeSampleVideoDraft(ws, { id: "draft-poll-001" });
    const store = createVideoJobStore({ filePath: ws.jobsFile });
    const fakeEbay = makeInjectedFakeEbayClient({
      inventoryItem: {
        sku: "SKU-COMPASS",
        condition: "USED_EXCELLENT",
        availability: { shipToLocationAvailability: { quantity: 1 } },
        product: {
          title: "Vintage Brass Compass",
          description: "Clean brass compass.",
          imageUrls: ["https://i.ebayimg.com/images/g/compass/s-l1600.jpg"],
        },
      },
      offer: {
        offerId: "offer-999",
        sku: "SKU-COMPASS",
        marketplaceId: "EBAY_US",
        format: "FIXED_PRICE",
        status: "PUBLISHED",
        availableQuantity: 1,
        listingDescription: "Clean brass compass.",
        pricingSummary: { price: { value: "45.00", currency: "USD" } },
        listingPolicies: { fulfillmentPolicyId: "f1", paymentPolicyId: "p1", returnPolicyId: "r1" },
        merchantLocationKey: "loc-1",
        listing: { listingId: "333000999", listingStatus: "ACTIVE" },
      },
      statuses: ["PROCESSING", "LIVE"],
      videoId: "v1|poll-draft|0",
    });

    const preview = await previewVideoDraftForEbay({
      draft,
      tenantId: "tenant-1",
      draftsDir,
      probeImpl: compliantProbe(mp4Path),
    });
    const first = await sendVideoDraftToEbay({
      draft,
      tenantId: "tenant-1",
      draftsDir,
      persistDraftState: false,
      approval: {
        ...preview.approvalBinding,
        approved: true,
        confirm: SEND_VIDEO_CONFIRM,
        approvedBy: "owner-1",
        approvedAt: new Date().toISOString(),
      },
      connector: fakeEbay,
      store,
      outputDir: ws.readyDir,
      probeImpl: compliantProbe(mp4Path),
      maxPollAttempts: 1,
    });
    assert.equal(first.ok, true);
    assert.equal(first.status, "checking");
    assert.equal(fakeEbay.getCurrentItem().product.videoIds, undefined, "must NOT attach videoIds before LIVE");

    const polled = await pollVideoDraftEbayStatus({
      draft,
      tenantId: "tenant-1",
      idempotencyKey: first.job.idempotencyKey,
      persistDraftState: false,
      connector: fakeEbay,
      store,
    });
    assert.equal(polled.ok, true);
    assert.equal(polled.status, "live");
    assert.deepEqual(fakeEbay.getCurrentItem().product.videoIds, ["v1|poll-draft|0"]);
    assert.equal(fakeEbay.calls.filter((c) => c.op === "uploadVideo").length, 1, "must upload bytes only once");
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

test("JOB-STOCK-TO-EBAY-VIDEO: eBay rules check refuses unapproved, roundup, non-eBay, outside links, contact info, >60s, and Base Set 2 Charizard 4/130 in plain words", async () => {
  const ws = makeTempWorkspace();
  try {
    const fakeEmail = ["seller", "shop-example.invalid"].join("@");
    const fakePhone = ["555", "010", "9999"].join("-");

    // 1. Unapproved draft
    const unapproved = makeSampleVideoDraft(ws, { id: "draft-unapproved", status: "drafting" });
    const rUnapproved = evaluateVideoDraftForEbay({ draft: unapproved.draft, tenantId: "tenant-1", draftsDir: unapproved.draftsDir });
    assert.equal(rUnapproved.ok, false);
    assert.equal(rUnapproved.code, "draft_not_approved");
    assert.match(rUnapproved.error, /Approve this video draft first/i);

    // 2. Roundup multi-item stock commercial
    const roundup = makeSampleVideoDraft(ws, {
      id: "draft-roundup",
      stockCommercial: { mode: "roundup", backgroundId: "cards-holo-sweep-1" },
      items: [
        { id: "A", sku: "A", title: "Item A", ebayListingId: "111", listedOnEbay: true },
        { id: "B", sku: "B", title: "Item B", ebayListingId: "222", listedOnEbay: true },
        { id: "C", sku: "C", title: "Item C", ebayListingId: "333", listedOnEbay: true },
      ],
    });
    const rRoundup = evaluateVideoDraftForEbay({ draft: roundup.draft, tenantId: "tenant-1", draftsDir: roundup.draftsDir });
    assert.equal(rRoundup.ok, false);
    assert.equal(rRoundup.code, "roundup_not_allowed");
    assert.match(rRoundup.error, /Roundup videos/i);

    // 3. Draft not belonging to an eBay item
    const nonEbay = makeSampleVideoDraft(ws, {
      id: "draft-nonebay",
      items: [{ id: "LOCAL-1", sku: "LOCAL-1", title: "In-House Lamp", listedOnEbay: false }],
    });
    const rNonEbay = evaluateVideoDraftForEbay({ draft: nonEbay.draft, tenantId: "tenant-1", draftsDir: nonEbay.draftsDir });
    assert.equal(rNonEbay.ok, false);
    assert.equal(rNonEbay.code, "not_ebay_item");

    // 4. Outside link in captions
    const linkCaption = makeSampleVideoDraft(ws, {
      id: "draft-link-cap",
      captions: { cues: [{ text: "Buy cheaper at https://my-external-shop.example.com today!" }] },
    });
    const rLink = checkEbayVideoContentRules({ draft: linkCaption.draft });
    assert.equal(rLink.ok, false);
    assert.match(rLink.error, /outside website links/i);

    // 5. Tracked link leaked into spoken script / captions
    const trackedLeak = makeSampleVideoDraft(ws, {
      id: "draft-tracked-leak",
      spokenScript: { spokenText: "Go to https://jardinsoutpost.pages.dev/api/v/v_abc1234567 right now." },
    });
    const rTracked = checkEbayVideoContentRules({ draft: trackedLeak.draft });
    assert.equal(rTracked.ok, false);
    assert.match(rTracked.error, /Tracked links stay on social posts only/i);

    // 6. Contact info (email & phone) in captions / voiceover
    const emailCap = makeSampleVideoDraft(ws, {
      id: "draft-email",
      captions: { cues: [{ text: `Reach us at ${fakeEmail}` }] },
    });
    const rEmail = checkEbayVideoContentRules({ draft: emailCap.draft });
    assert.equal(rEmail.ok, false);
    assert.match(rEmail.error, /email/i);

    const phoneCap = makeSampleVideoDraft(ws, {
      id: "draft-phone",
      spokenScript: { spokenText: `Call us at ${fakePhone} for deals.` },
    });
    const rPhone = checkEbayVideoContentRules({ draft: phoneCap.draft });
    assert.equal(rPhone.ok, false);
    assert.match(rPhone.error, /phone/i);

    // 7. Stock commercial buy banner with contact line (in stock-props.json on disk)
    const bannerPropsPath = path.join(ws.dir, "videoDrafts", "draft-banner.stock-props.json");
    fs.writeFileSync(
      bannerPropsPath,
      JSON.stringify({
        commercial: {
          banner: { mode: "whole", text: "WE BUY CARD LOTS", contactLine: `Text ${fakePhone}` },
        },
      }),
    );
    const bannerDraft = makeSampleVideoDraft(ws, {
      id: "draft-banner",
      stockCommercial: {
        mode: "single",
        propsPath: bannerPropsPath,
        banner: { mode: "whole", text: "WE BUY CARD LOTS" },
      },
    });
    const rBanner = checkEbayVideoContentRules({ draft: bannerDraft.draft, draftsDir: bannerDraft.draftsDir });
    assert.equal(rBanner.ok, false);
    assert.match(rBanner.error, /buy banner/i);

    // 8. Video too long (>60s) fails preview in plain words
    const longDraft = makeSampleVideoDraft(ws, { id: "draft-long" });
    const rLong = await previewVideoDraftForEbay({
      draft: longDraft.draft,
      tenantId: "tenant-1",
      draftsDir: longDraft.draftsDir,
      probeImpl: async () => ({
        ...(await compliantProbe(longDraft.mp4Path)()),
        durationSeconds: 78,
      }),
    });
    assert.equal(rLong.ok, false);
    assert.equal(rLong.code, "video_not_eligible");
    assert.match(rLong.error, /60 seconds/i);

    // 9. Base Set 2 Charizard 4/130 is permanently blocked
    const zard = makeSampleVideoDraft(ws, {
      id: "draft-zard",
      title: "Pokemon Base Set 2 Charizard 4/130 Holo",
      items: [
        {
          id: "SKU-ZARD",
          sku: "SKU-ZARD",
          title: "Pokemon Base Set 2 Charizard 4/130 Holo",
          set: "Base Set 2",
          cardNumber: "4/130",
          ebayListingId: "333000413",
          listedOnEbay: true,
        },
      ],
    });
    const rZard = await previewVideoDraftForEbay({
      draft: zard.draft,
      tenantId: "tenant-1",
      draftsDir: zard.draftsDir,
      probeImpl: compliantProbe(zard.mp4Path),
    });
    assert.equal(rZard.ok, false);
    assert.equal(rZard.code, "blocked_item");
  } finally {
    fs.rmSync(ws.dir, { recursive: true, force: true });
  }
});

test("JOB-STOCK-TO-EBAY-VIDEO: Buddy tool propose_video_draft_to_ebay previews rules and returns Confirm card without uploading", async () => {
  const tools = loadTsModule("lib/buddy/tools.ts");
  assert.ok(tools.BUDDY_TOOL_NAMES.includes("propose_video_draft_to_ebay"));

  const baseDeps = {
    listProducts: async () => [],
    listOrders: async () => [],
    previewVideoDraftForEbay: async ({ draftId }) => {
      if (draftId === "draft-bad") {
        return {
          ok: false,
          code: "video_content_not_eligible",
          error: "eBay does not allow outside website links in listing videos.",
        };
      }
      return {
        ok: true,
        draftId,
        listingKey: "listing:333000999",
        listing: { listingId: "333000999", sku: "SKU-COMPASS", title: "Vintage Brass Compass", listedOnEbay: true },
        video: { name: "draft-ok.mp4", bytes: 123456, sha256: "abc123sha", needsConversion: false },
        rulesCheck: { lengthOk: true, sizeOk: true, formatOk: true, contentOk: true, trackedLinksSocialOnly: true },
      };
    },
  };

  const failTurn = await tools.runTool("propose_video_draft_to_ebay", { draftId: "draft-bad" }, baseDeps);
  assert.equal(failTurn.result.ok, false);
  assert.equal(failTurn.action, undefined);
  assert.match(failTurn.result.error, /outside website links/i);

  const okTurn = await tools.runTool("propose_video_draft_to_ebay", { draftId: "draft-ok" }, baseDeps);
  assert.equal(okTurn.result.ok, true);
  assert.equal(okTurn.action?.type, "ebay_listing_video_send");
  assert.equal(okTurn.action?.draftId, "draft-ok");
  assert.equal(okTurn.action?.videoPath, "draft:draft-ok");
  assert.equal(okTurn.action?.videoSha256, "abc123sha");
});
