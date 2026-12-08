// lib/research/sas/profit.js
// Profit per sale AND per month for three ways to sell one product: Amazon FBA, Amazon FBM (Josh ships from New Bedford) and eBay.
// Picks the winner by monthly profit and shows ROI, cash tied up in stock, days to sell the stock, and a flag when stock is likely
// to sit past 90 days. Everything is a pure function of the lookup and the settings.
const { ebayProfit } = require("../../listofa/profitCalculator");
const fees = require("./fees");
const { uspsGroundAdvantage } = require("./shipping");
const { sellerMix, shareFor } = require("./share");

const money = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const { resolveEbay } = require("./ebayData");
const pct = (n) => Math.round(n * 10) / 10;

function velocity(unitsPerMonth, stockUnits) {
  const u = Number(unitsPerMonth);
  if (!Number.isFinite(u) || u <= 0) return { daysToSell: null, turnsPerYear: null };
  const days = (stockUnits / u) * 30;
  return { daysToSell: Math.round(days * 10) / 10, turnsPerYear: Math.round((365 / days) * 10) / 10 };
}

// Finishes one channel: money per sale, per month, ROI and cash tied up.
function finishChannel({ id, label, price, cost, perUnitCosts, upfront, units, stockUnits, extra, sitDays }) {
  const hasCost = cost != null;
  const feeTotal = perUnitCosts.reduce((s, x) => s + x.amount, 0);
  const profit0 = price - feeTotal;                      // profit if the item cost nothing: the most you could pay for break-even
  const out = {
    id, label, price: money(price),
    perUnit: perUnitCosts.map((x) => ({ ...x, amount: money(x.amount) })),
    breakEvenCost: money(Math.max(0, profit0)),
    upfrontPerUnit: money(upfront),
    monthlyUnits: units == null ? null : Math.round(units * 10) / 10,
    ...extra,
  };
  const vel = velocity(units, stockUnits);
  out.daysToSell = vel.daysToSell; out.turnsPerYear = vel.turnsPerYear;
  if (!hasCost) { out.needsCost = true; return out; }
  const profit = profit0 - cost;
  const cash = cost + upfront;
  out.profit = money(profit);
  out.marginPercent = price > 0 ? pct((profit / price) * 100) : 0;
  out.roiPercent = cash > 0 ? pct((profit / cash) * 100) : 0;
  out.cashTied = money(cash * stockUnits);
  out.monthlyProfit = units == null ? null : money(profit * units);
  out.monthlyReturnPercent = units != null && out.cashTied > 0 ? pct((out.monthlyProfit / out.cashTied) * 100) : null;
  out.sitsLong = vel.daysToSell == null ? true : vel.daysToSell > sitDays;
  return out;
}

function buildChannels({ listing, offers, sales, settings, cost, date = new Date(), ebayMonthlyUnits = null, ebay = null }) {
  const E = ebay || resolveEbay({ manual: { monthlyUnits: ebayMonthlyUnits } });
  const price = Number(listing.price);
  const S = settings;
  const c = cost == null || cost === "" ? null : Number(cost);
  const stock = S.stockUnits;
  const mix = sellerMix({ offers, listing });
  const totalUnits = sales && sales.ok ? sales.monthly : null;

  const size = fees.sizeTier({ dims: listing.dims, weightOz: listing.weightOz });
  const ref = fees.referralFee({ category: listing.mainCategory, breadcrumbs: listing.breadcrumbs, title: listing.title, price });
  const notes = [];
  if (!size.ok) notes.push(`FBA fee not priced: ${size.reason}. Enter the package size and weight to price FBA.`);

  const peak = fees.isPeak(date, S.fba.peak);
  const fbaFee = size.ok ? fees.fbaFulfillmentFee({ size, price, peak, surchargePercent: S.fba.surchargePercent }) : { ok: false };
  const storage = size.ok ? fees.monthlyStoragePerUnit({ size, date }) : { ok: false };
  const placement = size.ok ? fees.inboundPlacementFee({ size, mode: S.fba.inboundPlacement }) : { ok: false };

  const shareFba = shareFor({ mix, weights: S.share, joshKind: "FBA" });
  const shareFbm = shareFor({ mix, weights: S.share, joshKind: "FBM" });
  const cap = S.capacity.maxUnitsPerMonth;
  const capIt = (u) => (u == null ? { units: null, capped: false } : u > cap ? { units: cap, capped: true } : { units: u, capped: false });
  const fbaCap = capIt(totalUnits == null ? null : totalUnits * shareFba), fbmCap = capIt(totalUnits == null ? null : totalUnits * shareFbm);
  const fbaUnits = fbaCap.units, fbmUnits = fbmCap.units;
  const capNote = (c) => (c.capped ? `Capped at ${cap} a month, the most you set that you would buy and send (the share maths gave more).` : null);
  let ebayUnits = null; let ebayBasis = null;
  if (E.monthlyUnits != null) { ebayUnits = E.monthlyUnits; ebayBasis = E.unitsBasis; }
  else if (totalUnits != null) { const c2 = capIt(totalUnits * S.ebay.shareOfAmazonUnits); ebayUnits = c2.units; ebayBasis = (c2.capped ? `Capped at ${cap} a month. ` : "") + `ASSUMPTION: ${Math.round(S.ebay.shareOfAmazonUnits * 100)}% of Amazon's units; load your Seller Hub / Terapeak data or type your own`; }

  // postage for a parcel Josh posts himself
  const parcelOz = (listing.weightOz || 0) + S.usps.packagingOz;
  const ship = listing.weightOz ? uspsGroundAdvantage({ weightOz: parcelOz, zone: S.usps.zone }) : { ok: false, reason: "no weight" };
  if (!ship.ok) notes.push(`FBM and eBay postage not priced: ${ship.reason}.`);

  const channels = [];

  // ---- FBA ----
  if (ref.ok && fbaFee.ok) {
    const velFba = velocity(fbaUnits, stock);
    const heldMonths = ((S.fba.transitDays + (velFba.daysToSell == null ? 180 : velFba.daysToSell) / 2) / 30);
    const storageFee = storage.ok ? storage.perMonth * heldMonths : 0;
    const per = [
      { key: "referral", label: "Amazon referral fee", amount: ref.fee },
      { key: "fulfillment", label: `FBA fulfillment fee${peak ? " (holiday peak)" : ""}`, amount: fbaFee.fee },
      { key: "storage", label: `Storage (about ${heldMonths.toFixed(1)} months on the shelf)`, amount: storageFee },
      { key: "placement", label: "Inbound placement fee", amount: placement.ok ? placement.fee : 0 },
      { key: "inbound", label: "Your shipping to Amazon", amount: S.fba.inboundShipPerUnit },
      { key: "prep", label: "Your prep (labels, bags)", amount: S.fba.prepPerUnit },
    ];
    channels.push(finishChannel({
      id: "fba", label: "Amazon FBA", price, cost: c, perUnitCosts: per, upfront: S.fba.inboundShipPerUnit + S.fba.prepPerUnit,
      units: fbaUnits, stockUnits: stock, sitDays: S.alerts.sitDays,
      extra: { unitsNote: capNote(fbaCap), sharePercent: pct(shareFba * 100), storagePerMonth: storage.ok ? money(storage.perMonth) : null, heldMonths: Math.round(heldMonths * 10) / 10 },
    }));
  } else {
    channels.push({ id: "fba", label: "Amazon FBA", unavailable: true, reason: !ref.ok ? "no price" : (size.reason || "no size or weight") });
  }

  // ---- FBM ----
  if (ref.ok && ship.ok) {
    const per = [
      { key: "referral", label: "Amazon referral fee", amount: ref.fee },
      { key: "postage", label: `USPS Ground Advantage, zone ${ship.zone}`, amount: ship.price },
      { key: "packaging", label: "Box / mailer", amount: S.usps.packagingCost },
    ];
    channels.push(finishChannel({
      id: "fbm", label: "Amazon FBM (you ship from " + S.shipFrom.label + ")", price, cost: c, perUnitCosts: per, upfront: S.usps.packagingCost,
      units: fbmUnits, stockUnits: stock, sitDays: S.alerts.sitDays,
      extra: { unitsNote: capNote(fbmCap), sharePercent: pct(shareFbm * 100) },
    }));
  } else channels.push({ id: "fbm", label: "Amazon FBM", unavailable: true, reason: !ref.ok ? "no price" : ship.reason });

  // ---- eBay (existing Listofa fee maths) ----
  if (ship.ok) {
    const ePrice = E.price != null ? money(E.price) : money(price * S.ebay.priceFactor);
    const shipPaid = E.shippingCharged != null ? E.shippingCharged : 0;
    const e = ebayProfit({ listPrice: ePrice, shippingCharged: shipPaid, actualPostage: ship.price + S.usps.packagingCost, cogs: 0, promotedRate: S.ebay.promotedRate });
    const per = [
      { key: "ebayFee", label: "eBay final value fee (13.25% + $0.30)", amount: e.finalValueFee },
      { key: "promoted", label: `eBay promoted listing (${S.ebay.promotedRate}%)`, amount: e.promotedAdFee },
      ...(shipPaid ? [{ key: "shipPaid", label: "Shipping the buyer pays you", amount: -money(shipPaid) }] : []),
      { key: "postage", label: `USPS Ground Advantage, zone ${ship.zone}`, amount: ship.price },
      { key: "packaging", label: "Box / mailer", amount: S.usps.packagingCost },
    ];
    channels.push(finishChannel({
      id: "ebay", label: "eBay", price: ePrice, cost: c, perUnitCosts: per, upfront: S.usps.packagingCost,
      units: ebayUnits, stockUnits: stock, sitDays: S.alerts.sitDays,
      extra: { priceBasis: E.price != null ? E.priceBasis : `ASSUMPTION: ${Math.round(S.ebay.priceFactor * 100)}% of the Amazon price (no eBay sold data loaded)`, unitsBasis: ebayBasis, real: { price: E.priceKind, units: E.monthlyUnits != null ? E.unitsKind : "assumed" } },
    }));
  } else channels.push({ id: "ebay", label: "eBay", unavailable: true, reason: ship.reason });

  return { channels, mix, size, referral: ref, fbaFee, storage, placement, ship, peak, totalUnits, notes, ebay: E };
}

function pickWinner(channels, { hasCost }) {
  const live = channels.filter((x) => !x.unavailable);
  if (!hasCost) return { id: null, basis: "needs-cost", message: "Type what you would pay for one unit to see profit and the winner. The break-even cost is shown for each way to sell." };
  const withMonthly = live.filter((x) => x.monthlyProfit != null);
  const pool = withMonthly.length ? withMonthly : live;
  const basis = withMonthly.length ? "monthly-profit" : "profit-per-sale";
  const key = (x) => (basis === "monthly-profit" ? x.monthlyProfit : x.profit);
  const ranked = pool.slice().sort((a, b) => key(b) - key(a) || (b.roiPercent || 0) - (a.roiPercent || 0));
  const top = ranked[0];
  if (!top || key(top) <= 0) return { id: null, basis, message: "None of the three makes money at this cost." };
  return { id: top.id, basis, message: basis === "monthly-profit" ? `${top.label} makes the most per month.` : `${top.label} makes the most per sale (monthly sales could not be estimated).` };
}

module.exports = { buildChannels, pickWinner, velocity };
