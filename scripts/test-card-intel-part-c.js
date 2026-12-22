"use strict";

// Tests for Part C: Multi-source price check, graded cards, slab scan,
// owner-only collection access, and additive migration verification.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  buildTcgplayerSlot,
  buildCardmarketSlot,
  buildTypedSlot,
  comparePriceSources,
  checkCardPrices,
} = require("../lib/cardIntel/priceCheck");
const {
  GRADED_COMPANIES,
  officialCertUrl,
  auditSlab,
  verifySlabCert,
  buildGradedPriceMatrix,
  exactGradedQuotes,
  readSlabLabel,
} = require("../lib/cardIntel/slab");
const { createIntelStore } = require("../lib/cardIntel/store");

const NOW = Date.parse("2026-12-16T18:00:00Z");

test("same TCGplayer number through TCGCSV and TCGdex counts as ONE source, not two", () => {
  const slot = buildTcgplayerSlot({
    tcgcsv: { marketPrice: 45.0, updatedAt: "2026-12-16T06:00:00Z", productId: 5001 },
    tcgdex: { marketPrice: 45.0, updatedAt: "2026-12-16T05:00:00Z", productId: 5001 },
  });
  assert.equal(slot.id, "tcgplayer_market");
  assert.equal(slot.cents, 4500);
  assert.equal(slot.feeds.length, 2);

  const cmp = comparePriceSources([slot], { nowMs: NOW });
  assert.equal(cmp.usableUsdCount, 1);
  assert.equal(cmp.agreement, "only_one_source");
  assert.equal(cmp.trustedOfferCents, 4500);
  assert.equal(cmp.blendedAverageCents, null);
});

test("eBay asking price can lower an offer, NEVER raise it, and asking alone does not set an offer", () => {
  const tcg = buildTcgplayerSlot({ tcgcsv: { marketPrice: 20.0, updatedAt: "2026-12-16T06:00:00Z" } });
  const higherAsk = {
    id: "ebay_asking",
    label: "eBay asking prices (NOT sold)",
    status: "ok",
    kind: "asking",
    currency: "USD",
    cents: 2800,
    updatedAt: "2026-12-16T12:00:00Z",
    listingsCount: 4,
  };
  const lowerAsk = { ...higherAsk, cents: 1600 };

  const withHigher = comparePriceSources([tcg, higherAsk], { nowMs: NOW });
  assert.equal(withHigher.trustedOfferCents, 2000, "higher asking must never raise offer");
  assert.equal(withHigher.selectedSource.id, "tcgplayer_market");
  assert.equal(withHigher.askingIgnoredHigher, true);
  assert.equal(withHigher.askingLowered, false);

  const withLower = comparePriceSources([tcg, lowerAsk], { nowMs: NOW });
  assert.equal(withLower.trustedOfferCents, 1600, "lower asking lowers offer");
  assert.equal(withLower.selectedSource.id, "ebay_asking");
  assert.equal(withLower.askingLowered, true);

  const askOnly = comparePriceSources([higherAsk], { nowMs: NOW });
  assert.equal(askOnly.trustedOfferCents, null);
  assert.equal(askOnly.askingOnly, true);
  assert.equal(askOnly.blocksOffer, true);
});

test("euro Cardmarket price is never mixed with USD unless a dated official FX rate is given", () => {
  const tcg = buildTcgplayerSlot({ tcgcsv: { marketPrice: 50.0, updatedAt: "2026-12-16T06:00:00Z" } });
  const cmNoFx = buildCardmarketSlot({ cardmarket: { trend: 30.0, updated: "2026-12-16" } });
  assert.equal(cmNoFx.currency, "EUR");
  assert.equal(cmNoFx.eurCents, 3000);
  assert.equal(cmNoFx.cents, null);

  const cmpNoFx = comparePriceSources([tcg, cmNoFx], { nowMs: NOW });
  assert.equal(cmpNoFx.usableUsdCount, 1, "EUR price must not enter USD math without FX rate");
  assert.equal(cmpNoFx.trustedOfferCents, 5000);

  const cmWithFx = buildCardmarketSlot({
    cardmarket: { trend: 30.0, updated: "2026-12-16" },
    eurUsdRate: { rate: 1.1, date: "2026-12-16", source: "ECB" },
  });
  assert.equal(cmWithFx.currency, "USD");
  assert.equal(cmWithFx.cents, 3300);
  assert.equal(cmWithFx.fx.source, "ECB");

  const cmpWithFx = comparePriceSources([tcg, cmWithFx], { nowMs: NOW });
  assert.equal(cmpWithFx.usableUsdCount, 2);
  assert.equal(cmpWithFx.trustedOfferCents, 3300);
});

test("sources far apart stop the offer until owner checks", () => {
  const tcg = buildTcgplayerSlot({ tcgcsv: { marketPrice: 100.0, updatedAt: "2026-12-16T06:00:00Z" } });
  const typed = buildTypedSlot({ amount: 60.0, link: "https://example.com/comp", date: "2026-12-16" });

  const cmp = comparePriceSources([tcg, typed], { maxGapPercent: 25, nowMs: NOW });
  assert.equal(cmp.agreement, "differ");
  assert.ok(cmp.gapPercent > 60);
  assert.equal(cmp.needsCheck, true);
  assert.equal(cmp.blocksOffer, true);
  assert.match(cmp.blockReason, /Sources differ/i);
});

test("graded companies, grades, and labels (Black Label / Pristine) are never swapped", () => {
  const entries = [
    { company: "PSA", grade: "10", label: null, cents: 40000, source: "Typed", updatedAt: "2026-12-16" },
    { company: "BGS", grade: "10", label: "Black Label", cents: 180000, source: "Typed", updatedAt: "2026-12-16" },
    { company: "CGC", grade: "10", label: "Pristine", cents: 65000, source: "Typed", updatedAt: "2026-12-16" },
  ];

  assert.deepEqual(GRADED_COMPANIES, ["PSA", "BGS", "CGC", "SGC", "TAG", "Other"]);
  assert.equal(exactGradedQuotes(entries, { company: "PSA", grade: "10" }).length, 1);
  assert.equal(exactGradedQuotes(entries, { company: "BGS", grade: "10", label: null }).length, 0, "Black Label must not match plain BGS 10");
  assert.equal(exactGradedQuotes(entries, { company: "BGS", grade: "10", label: "Black Label" })[0].cents, 180000);
  assert.equal(exactGradedQuotes(entries, { company: "CGC", grade: "10", label: null }).length, 0, "Pristine must not match plain CGC 10");
  assert.equal(exactGradedQuotes(entries, { company: "SGC", grade: "10" }).length, 0, "PSA 10 never substituted for SGC 10");
  assert.equal(exactGradedQuotes(entries, { company: "PSA", grade: "9" }).length, 0, "PSA 10 never converted to PSA 9");

  const matrix = buildGradedPriceMatrix(entries);
  const psaRow = matrix.rows.find((r) => r.company === "PSA");
  const sgcRow = matrix.rows.find((r) => r.company === "SGC");
  assert.equal(psaRow.cells["10"].available, true);
  assert.equal(psaRow.cells["9"].available, false);
  assert.equal(sgcRow.cells["10"].available, false);

  // Graded card cannot use a raw price slot.
  const rawSlot = buildTcgplayerSlot({ tcgcsv: { marketPrice: 25.0, updatedAt: "2026-12-16T06:00:00Z" } });
  const gradedCmp = comparePriceSources([rawSlot], { graded: { company: "PSA", grade: "10" }, nowMs: NOW });
  assert.equal(gradedCmp.trustedOfferCents, null);
});

test("slab scan: wrong cert format, duplicate cert, label/card mismatch, and unverified slab are flagged", async () => {
  assert.equal(officialCertUrl("PSA", "12345678"), "https://www.psacard.com/cert/12345678");
  assert.match(officialCertUrl("BGS", "0012345678"), /beckett\.com/);
  assert.match(officialCertUrl("CGC", "42315678001"), /cgccards\.com/);
  assert.match(officialCertUrl("SGC", "9876543"), /gosgc\.com/);
  assert.match(officialCertUrl("TAG", "TAG123456"), /taggrading\.com/);

  // Wrong cert format + label mismatch + duplicate cert
  const badAudit = auditSlab({
    slab: {
      company: "PSA",
      grade: "10",
      certNumber: "123", // too short for PSA
      certStatus: "read_not_verified",
      labelCardName: "Charizard ex",
      labelCardNumber: "125/197",
    },
    cardSeen: { name: "Pikachu", number: "25/197" },
    existingCerts: [{ company: "PSA", certNumber: "123" }],
  });
  const codes = badAudit.flags.map((f) => f.code);
  assert.ok(codes.includes("cert_invalid_format"));
  assert.ok(codes.includes("duplicate_cert"));
  assert.ok(codes.includes("label_card_mismatch"));
  assert.ok(codes.includes("slab_unverified"));
  assert.equal(badAudit.blocksGradedOffer, true);

  // Unverified valid cert still blocks graded offer until verified
  const unverified = auditSlab({
    slab: { company: "PSA", grade: "10", certNumber: "88441122", certStatus: "read_not_verified", labelCardName: "Charizard ex", labelCardNumber: "125/197" },
    cardSeen: { name: "Charizard ex", number: "125/197" },
    existingCerts: [],
  });
  assert.equal(unverified.blocksGradedOffer, true);
  assert.deepEqual(unverified.flags.map((f) => f.code), ["slab_unverified"]);

  // Verified valid cert clears blockers
  const verified = auditSlab({
    slab: { company: "PSA", grade: "10", certNumber: "88441122", certStatus: "verified", labelCardName: "Charizard ex", labelCardNumber: "125/197" },
    cardSeen: { name: "Charizard ex", number: "125/197" },
    existingCerts: [],
  });
  assert.equal(verified.blocksGradedOffer, false);
  assert.equal(verified.flags.length, 0);

  // Cert API provider slot returns not_connected by default, never scrapes
  const noApi = await verifySlabCert({ company: "PSA", certNumber: "88441122" });
  assert.equal(noApi.status, "not_connected");
  assert.equal(noApi.verified, false);

  // Photo slab reader always starts certStatus as read_not_verified
  const readRes = await readSlabLabel({
    photo: Buffer.from("fake-jpeg"),
    generateText: async () => ({
      model: "gemini-2.5-flash",
      text: JSON.stringify({
        isSlab: true,
        company: "PSA",
        grade: "10",
        label: "Gem Mint",
        certNumber: "88441122",
        labelCardName: "Charizard ex",
        labelCardNumber: "125/197",
        cardSeenName: "Charizard ex",
        cardSeenNumber: "125/197",
      }),
    }),
  });
  assert.equal(readRes.slab.certStatus, "read_not_verified");
  assert.equal(readRes.audit.blocksGradedOffer, true);
});

test("one source failing does not stop the rest, and sold slot stays empty", async () => {
  const result = await checkCardPrices({
    fields: { player: "Charizard ex", set: "Obsidian Flames", cardNumber: "125/197" },
    tcgcsv: { marketPrice: 12.5, updatedAt: "2026-12-16T06:00:00Z" },
    ebayToken: "test-token",
    ebayClient: async () => { throw new Error("eBay 503 outage"); },
    priceChartingToken: null,
    nowMs: NOW,
  });

  assert.equal(result.trustedOfferCents, 1250);
  const ebaySlot = result.sources.find((s) => s.id === "ebay_asking");
  assert.equal(ebaySlot.status, "error");
  assert.equal(result.soldSlot.status, "not_connected");
  assert.equal(result.soldSlot.reason, "Sold prices: not connected");
});

test("owner-only store blocks another user from opening or editing a collection", async () => {
  const sharedMemory = {};
  const ownerA = createIntelStore({ userId: "11111111-1111-4111-8111-111111111111", memory: sharedMemory });
  const ownerB = createIntelStore({ userId: "22222222-2222-4222-8222-222222222222", memory: sharedMemory });

  const created = await ownerA.createOffer({ title: "Private binder buy" });
  assert.equal(created.ok, true);

  const readByA = await ownerA.getOffer(created.offer.id);
  assert.equal(readByA.offer.title, "Private binder buy");

  const readByB = await ownerB.getOffer(created.offer.id);
  assert.equal(readByB.offer, null, "another user must not open owner A's collection");

  const listByB = await ownerB.listOffers();
  assert.equal(listByB.offers.length, 0);

  const patchByB = await ownerB.updateOffer(created.offer.id, { title: "Stolen" });
  assert.equal(patchByB.ok, false);
  assert.equal(patchByB.notFound, true);
});

test("additive migration enforces RLS with user_id = auth.uid() and never modifies card_vault", () => {
  const sql = fs.readFileSync(path.join(__dirname, "..", "supabase", "migrations", "202612170002_card_intel.sql"), "utf8");
  for (const table of ["card_intel_rules", "card_buy_offers", "card_intel_pull_rates", "card_intel_manual_prices", "card_sealed_history"]) {
    assert.match(sql, new RegExp(`create table if not exists public\\.${table}`, "i"));
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`, "i"));
    assert.match(sql, new RegExp(`revoke all on public\\.${table} from anon`, "i"));
  }
  assert.match(sql, /user_id = auth\.uid\(\)/i);
  assert.doesNotMatch(sql, /alter table public\.card_vault/i);
});
