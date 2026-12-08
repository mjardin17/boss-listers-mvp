// lib/research/sas/analyze.js
// One Amazon product, start to finish, from data already read (listing + offers). Pure: no network. lookup.js reads the pages,
// then calls this. The page can call it again with a different cost price without asking Amazon again.
const { estimateMonthlySales } = require("./bsr");
const { buildChannels, pickWinner } = require("./profit");
const { buildAlerts } = require("./alerts");
const { getSettings } = require("./settings");

function analyzeListing({ listing, offers = null, cost = null, settings = {}, sellability = null, date = new Date(), ebayMonthlyUnits = null, overrides = {}, ebay = null }) {
  if (!listing) return { ok: false, error: "No page to read." };
  const L = { ...listing };
  // Josh can correct what the page did not show (price, package size, weight, rank) without a new Amazon request.
  if (overrides.dims) { L.dims = overrides.dims; L.sizeSource = "typed by you"; }
  if (overrides.weightOz) L.weightOz = overrides.weightOz;
  if (overrides.price) { L.price = overrides.price; L.priceSource = "typed by you"; }
  if (!Number.isFinite(Number(L.price)) || Number(L.price) <= 0) {
    return { ok: false, needsPrice: true, listing: L, error: L.priceHidden ? "Amazon did not show the price to this lookup (it hides it from visitors with no delivery location). Type the price you see on Amazon to work out the profit." : "The page did not show a price. The item may be unavailable. Type the price you see on Amazon to work out the profit." };
  }
  const S = getSettings(settings);
  const rank = overrides.rank || L.mainRank;
  const category = overrides.category || L.mainCategory;
  const sales = estimateMonthlySales({ rank, category, boughtPastMonth: L.boughtPastMonth });
  const costNum = cost === null || cost === undefined || cost === "" || !Number.isFinite(Number(cost)) || Number(cost) < 0 ? null : Number(cost);
  const built = buildChannels({ listing: L, offers, sales, settings: S, cost: costNum, date, ebayMonthlyUnits, ebay: ebay || null });
  const winner = pickWinner(built.channels, { hasCost: costNum != null });
  const alerts = buildAlerts({ listing: L, offers, mix: built.mix, size: built.size, sales, channels: built.channels, sellability, settings: S, ebay: built.ebay });
  return {
    ok: true,
    listing: L,
    cost: costNum,
    sales,
    sellers: { fba: built.mix.fba, fbm: built.mix.fbm, amazon: built.mix.amazon, unknown: built.mix.unknown, total: built.mix.estimated && !built.mix.total ? null : built.mix.total, estimated: built.mix.estimated, floor: built.mix.floor, note: built.mix.note, buyBox: built.mix.buyBoxFulfillment, amazonSells: built.mix.amazon > 0 || (L.buyBox && L.buyBox.fulfillment === "AMAZON") },
    fees: {
      referral: built.referral, fbaFulfillment: built.fbaFee, storage: built.storage, placement: built.placement, size: built.size, ship: built.ship, peak: built.peak,
    },
    channels: built.channels,
    ebay: built.ebay,
    winner,
    alerts,
    notes: built.notes,
    settings: S,
    sellability: sellability || null,
  };
}

module.exports = { analyzeListing };
