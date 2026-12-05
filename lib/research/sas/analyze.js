// lib/research/sas/analyze.js
// One Amazon product, start to finish, from data already read (listing + offers). Pure: no network. lookup.js reads the pages,
// then calls this. The page can call it again with a different cost price without asking Amazon again.
const { estimateMonthlySales } = require("./bsr");
const { buildChannels, pickWinner } = require("./profit");
const { buildAlerts } = require("./alerts");
const { getSettings } = require("./settings");

function analyzeListing({ listing, offers = null, cost = null, settings = {}, sellability = null, date = new Date(), ebayMonthlyUnits = null, overrides = {} }) {
  if (!listing || !Number.isFinite(Number(listing.price)) || Number(listing.price) <= 0) {
    return { ok: false, error: "The page did not show a price, so there is nothing to work out. The item may be unavailable. Open it on Amazon and check." };
  }
  const L = { ...listing };
  // Josh can correct what the page did not show (package size, weight, rank) without a new Amazon request.
  if (overrides.dims) L.dims = overrides.dims;
  if (overrides.weightOz) L.weightOz = overrides.weightOz;
  if (overrides.price) L.price = overrides.price;
  const S = getSettings(settings);
  const rank = overrides.rank || L.mainRank;
  const category = overrides.category || L.mainCategory;
  const sales = estimateMonthlySales({ rank, category, boughtPastMonth: L.boughtPastMonth });
  const costNum = cost === null || cost === undefined || cost === "" || !Number.isFinite(Number(cost)) || Number(cost) < 0 ? null : Number(cost);
  const built = buildChannels({ listing: L, offers, sales, settings: S, cost: costNum, date, ebayMonthlyUnits });
  const winner = pickWinner(built.channels, { hasCost: costNum != null });
  const alerts = buildAlerts({ listing: L, offers, mix: built.mix, size: built.size, sales, channels: built.channels, sellability, settings: S });
  return {
    ok: true,
    listing: L,
    cost: costNum,
    sales,
    sellers: { fba: built.mix.fba, fbm: built.mix.fbm, amazon: built.mix.amazon, unknown: built.mix.unknown, total: built.mix.total, estimated: built.mix.estimated, floor: built.mix.floor, note: built.mix.note, buyBox: built.mix.buyBoxFulfillment, amazonSells: built.mix.amazon > 0 || (L.buyBox && L.buyBox.fulfillment === "AMAZON") },
    fees: {
      referral: built.referral, fbaFulfillment: built.fbaFee, storage: built.storage, placement: built.placement, size: built.size, ship: built.ship, peak: built.peak,
    },
    channels: built.channels,
    winner,
    alerts,
    notes: built.notes,
    settings: S,
    sellability: sellability || null,
  };
}

module.exports = { analyzeListing };
