const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  CARD_SHOWCASE_FORMAT,
} = require("../lib/video-studio/cardShowcase");
const { createCardShowcaseReel } = require("../lib/cardShowcaseReel");

const customerId = "11111111-2222-4333-8444-555555555555";
const identifiedCard = {
  id: "card-oddish-lost-origin-test",
  frontImage: `${customerId}/cards/card-oddish-lost-origin-test/front.png`,
  fields: {
    player: "Oddish",
    set: "Sword & Shield—Lost Origin",
    year: "2022",
    cardNumber: "001/196",
    identificationStatus: "confirmed",
  },
  needsReview: false,
};

function responseDependencies(card = identifiedCard, overrides = {}) {
  const calls = {
    downloaded: [],
    removed: [],
    normalized: [],
    rendered: [],
    uploads: [],
    signed: [],
    updated: [],
    deleted: [],
  };
  const adapters = {
    getCard: async (_vault, id) => id === card.id ? card : null,
    downloadVaultObject: async (_vault, storagePath) => {
      calls.downloaded.push(storagePath);
      return Buffer.from("source-photo");
    },
    removeBackground: async (buffer) => {
      calls.removed.push(buffer.toString());
      return { transparent: Buffer.from("normalized-transparent-png") };
    },
    normalizeCutout: async (buffer) => {
      calls.normalized.push(buffer.toString());
      return { transparent: Buffer.from("normalized-stored-cutout") };
    },
    uploadVaultObject: async (_vault, storagePath, buffer, contentType) => {
      calls.uploads.push({ storagePath, buffer: Buffer.from(buffer), contentType });
      return storagePath;
    },
    createVaultSignedReadUrl: async (_vault, storagePath, expiresIn, downloadName) => {
      calls.signed.push({ storagePath, expiresIn, downloadName });
      return "https://storage.example/signed/card-showcase.mp4";
    },
    updateCard: async (_vault, id, patch) => {
      calls.updated.push({ id, patch });
      return { ...card, ...patch };
    },
    deleteVaultObject: async (_vault, storagePath) => {
      calls.deleted.push(storagePath);
    },
    ...overrides,
  };
  return { calls, adapters };
}

function renderer(calls, override) {
  return async ({ card, props, photoDataUrl }) => {
    calls.rendered.push({ card, props, photoDataUrl });
    if (override) return override({ card, props, photoDataUrl });
    return {
      videoBuffer: Buffer.from("synthetic mp4 bytes"),
      composition: { ...CARD_SHOWCASE_FORMAT },
    };
  };
}

async function makeReel(card, overrides = {}) {
  const { calls, adapters } = responseDependencies(card, overrides.adapters);
  const result = await createCardShowcaseReel({
    vault: { driver: "test" },
    session: { userId: customerId },
    cardId: card.id,
    adapters,
    renderCardShowcase: renderer(calls, overrides.render),
  });
  return { result, calls };
}

test("renders from confirmed vault facts and returns the privately stored reel path", async () => {
  const { result, calls } = await makeReel(identifiedCard);

  assert.deepEqual(calls.downloaded, [identifiedCard.frontImage]);
  assert.deepEqual(calls.removed, ["source-photo"]);
  assert.deepEqual(calls.normalized, []);
  assert.equal(calls.rendered.length, 1);
  assert.equal(calls.rendered[0].props.cardName, "Oddish");
  assert.equal(calls.rendered[0].props.setName, "Sword & Shield—Lost Origin");
  assert.match(calls.rendered[0].photoDataUrl, /^data:image\/png;base64,/);
  assert.equal(calls.uploads.length, 1);
  assert.equal(calls.uploads[0].contentType, "video/mp4");
  assert.equal(calls.uploads[0].buffer.toString(), "synthetic mp4 bytes");
  assert.match(calls.uploads[0].storagePath, new RegExp(`^${customerId}/cards/${identifiedCard.id}/reels/.+\\.mp4$`));
  assert.deepEqual(calls.signed, [{
    storagePath: calls.uploads[0].storagePath,
    expiresIn: 3600,
    downloadName: `${identifiedCard.id}-showcase.mp4`,
  }]);
  assert.deepEqual(calls.updated, [{
    id: identifiedCard.id,
    patch: { showcaseReelPath: calls.uploads[0].storagePath },
  }]);
  assert.deepEqual(calls.deleted, []);
  assert.equal(result.reelPath, calls.uploads[0].storagePath, "the response retains the path after persistence");
  assert.equal(result.downloadUrl, "https://storage.example/signed/card-showcase.mp4");
  assert.deepEqual(result.format, CARD_SHOWCASE_FORMAT);
  assert.equal(result.priceShown, false, "no estimate is invented or copied into the reel");
  assert.match(result.message, /privately/i);
  assert.match(result.message, /not posted or listed/i);
});

test("uses the stored customer-entered price only when one exists", async () => {
  const { result, calls } = await makeReel({ ...identifiedCard, price: 8.25 });
  assert.equal(calls.rendered[0].props.customerPrice, 8.25);
  assert.equal(result.priceShown, true);
});

test("uses the stored transparent cutout when present and leaves the original untouched", async () => {
  const card = {
    ...identifiedCard,
    frontCutout: `${customerId}/cards/${identifiedCard.id}/front-cutout.png`,
  };
  const { calls } = await makeReel(card);
  assert.deepEqual(calls.downloaded, [card.frontCutout]);
  assert.deepEqual(calls.normalized, ["source-photo"]);
  assert.deepEqual(calls.removed, []);
});

test("refuses cards needing review or missing confirmed facts before provider/render work", async () => {
  for (const card of [
    { ...identifiedCard, needsReview: true },
    { ...identifiedCard, fields: { player: "Oddish" } },
  ]) {
    const { calls, adapters } = responseDependencies(card);
    await assert.rejects(
      createCardShowcaseReel({
        vault: {},
        session: { userId: customerId },
        cardId: card.id,
        adapters,
        renderCardShowcase: renderer(calls),
      }),
      (error) => error.status === 400,
    );
    assert.deepEqual(calls.downloaded, []);
    assert.deepEqual(calls.removed, []);
    assert.deepEqual(calls.rendered, []);
    assert.deepEqual(calls.uploads, []);
  }
});

test("cleans up a rendered object if the card row cannot be updated", async () => {
  const { calls, adapters } = responseDependencies(identifiedCard, {
    updateCard: async (_vault, id, patch) => {
      calls.updated.push({ id, patch });
      return null;
    },
  });
  await assert.rejects(
    createCardShowcaseReel({
      vault: {},
      session: { userId: customerId },
      cardId: identifiedCard.id,
      adapters,
      renderCardShowcase: renderer(calls),
    }),
    (error) => error.status === 404,
  );
  assert.equal(calls.uploads.length, 1);
  assert.deepEqual(calls.deleted, [calls.uploads[0].storagePath]);
});

test("does not upload output from a composition that breaks the 12-second contract", async () => {
  const { calls, adapters } = responseDependencies(identifiedCard);
  await assert.rejects(
    createCardShowcaseReel({
      vault: {},
      session: { userId: customerId },
      cardId: identifiedCard.id,
      adapters,
      renderCardShowcase: renderer(calls, () => ({
        videoBuffer: Buffer.from("not-contract-format"),
        composition: { ...CARD_SHOWCASE_FORMAT, durationInFrames: 361 },
      })),
    }),
    /12-second vertical contract/,
  );
});
