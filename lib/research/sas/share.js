// lib/research/sas/share.js
// How many of the product's monthly sales could be Josh's? Monthly sales are split across the sellers on the listing, weighted
// toward Amazon itself, FBA sellers and whoever holds the Buy Box now. The weights (settings.share) are ILLUSTRATIVE: Amazon does
// not publish how the Buy Box is shared, so this is a plain, adjustable rule of thumb, not a measurement.

// Existing sellers from the offers list when we have it, otherwise from the product page's Buy Box + "New (N)" count.
function sellerMix({ offers, listing }) {
  if (offers && offers.ok && offers.counts && offers.counts.newOffers > 0) {
    const c = offers.counts;
    const missing = offers.totalOffers && !offers.complete ? Math.max(0, offers.totalOffers - offers.offers.length) : 0;
    return {
      fba: c.fba, fbm: c.fbm, amazon: c.amazon, unknown: c.unknown,
      total: c.newOffers, estimated: false, floor: !offers.complete,
      note: offers.complete ? null : `Amazon lists more offers than were read (${offers.totalOffers}); seller counts are a floor.${missing ? "" : ""}`,
      buyBoxFulfillment: (offers.offers.find((o) => o.buyBox) || {}).fulfillment || (listing && listing.buyBox && listing.buyBox.fulfillment) || null,
    };
  }
  const bb = listing && listing.buyBox ? listing.buyBox : {};
  const n = listing && listing.newOfferCount != null ? listing.newOfferCount : (bb.fulfillment ? 1 : 0);
  const mix = { fba: 0, fbm: 0, amazon: 0, unknown: 0 };
  if (bb.fulfillment === "AMAZON") mix.amazon = 1;
  else if (bb.fulfillment === "FBA") mix.fba = 1;
  else if (bb.fulfillment === "FBM") mix.fbm = 1;
  const others = Math.max(0, n - (bb.fulfillment ? 1 : 0));
  mix.unknown = others;
  return {
    ...mix, total: n, estimated: true, floor: false,
    note: others ? `The seller list could not be read, so ${others} other seller(s) are counted as FBA sellers (the cautious choice).` : null,
    buyBoxFulfillment: bb.fulfillment || null,
  };
}

const weightOf = (kind, w) => (kind === "AMAZON" ? w.amazonWeight : kind === "FBA" ? w.fbaWeight : kind === "FBM" ? w.fbmWeight : w.fbaWeight);

function shareFor({ mix, weights, joshKind }) {
  let total = mix.amazon * weights.amazonWeight + mix.fba * weights.fbaWeight + mix.fbm * weights.fbmWeight + mix.unknown * weights.fbaWeight;
  const holder = mix.buyBoxFulfillment;
  if (holder && total > 0) total += (weights.buyBoxHolderMultiplier - 1) * weightOf(holder, weights);
  const mine = weightOf(joshKind, weights);
  return mine / (total + mine);
}

module.exports = { sellerMix, shareFor };
