#!/usr/bin/env node
// Amazon sourcing check from the command line (also the PC fallback when Amazon blocks the cloud server).
// Reads public Amazon pages only: no login, no cookies, one page at a time. Nothing is posted, bought or listed.
//   node scripts/sas-lookup.js "silicone spatula set" --cost 8
//   node scripts/sas-lookup.js B0C1234567 --cost 6.5 --zone 3
//   node scripts/sas-lookup.js 036000291452 --cost 4            (UPC / EAN barcode)
//   node scripts/sas-lookup.js https://www.amazon.com/dp/B0C1234567 --cost 6.5
//   node scripts/sas-lookup.js --photo shelf.jpg --cost 5       (barcode in the photo, else the vision model if one is set up)
//   node scripts/sas-lookup.js --page saved.html [--offers offers.html] --cost 5   (a page saved from your browser: no Amazon request)
// --save-pages [dir] keeps the raw pages Amazon returned (to build test fixtures from real pages).
// --price 5.99 --weight 8 (ounces) --dims 6x4x2 (inches) type what the page did not show (Amazon hides the price from visitors with no delivery location).
// eBay numbers: --ebay-csv sold.csv --ebay-days 30 --ebay-match "water beads" (Seller Hub > Research > Product research, or your Orders
//   report), or --ebay-price 11.50 --ebay-units 20 (your own). With EBAY_APP_TOKEN set in the environment the eBay Browse API adds
//   ASKING prices of active listings (not sold prices). Without any of these the eBay numbers are assumptions and the result says so.
// Options: --cost, --zone, --stock, --ebay-units, --out file. Writes research-output/sas-latest.json (git-ignored), which the
// /research page loads with "Load a PC lookup" so the numbers can be changed there without asking Amazon again.
const fs = require("fs");
const path = require("path");
const { lookupProduct, lookupFromPhoto } = require("../lib/research/sas/lookup");
const { toText } = require("../lib/research/sas/report");

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) { const k = argv[i].slice(2); o[k] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true; } else o._.push(argv[i]);
  }
  return o;
}

(async () => {
  const a = args(process.argv.slice(2));
  const cost = a.cost !== undefined && Number.isFinite(Number(a.cost)) ? Number(a.cost) : null;
  const settings = {};
  if (a.zone) settings.usps = { zone: Number(a.zone) };
  if (a.stock) settings.stockUnits = Number(a.stock);
  let saved = 0;
  const saveDir = a["save-pages"] ? (a["save-pages"] === true ? path.join(__dirname, "..", "research-output", "sas-pages") : a["save-pages"]) : null;
  const onPage = saveDir ? (url, text, status) => {
    fs.mkdirSync(saveDir, { recursive: true });
    const kind = /\/gp\/aod\//.test(url) ? "offers" : /\/s\?k=/.test(url) ? "search" : "product";
    const id = (/asin=([A-Z0-9]{10})/.exec(url) || /\/dp\/([A-Z0-9]{10})/.exec(url) || [])[1] || "query";
    const file = path.join(saveDir, `${kind}-${id}.html`);
    fs.writeFileSync(file, text);
    saved++; console.log(`saved ${file} (${text.length} bytes, HTTP ${status || "?"})`);
  } : undefined;
  const overrides = {};
  if (a.price) overrides.price = Number(a.price);
  if (a.weight) overrides.weightOz = Number(a.weight);
  if (a.dims) { const d = String(a.dims).split(/[x,]/).map(Number); if (d.length === 3 && d.every((v) => v > 0)) overrides.dims = { lengthIn: d[0], widthIn: d[1], heightIn: d[2] }; }
  const ebayInput = {};
  if (a["ebay-csv"]) ebayInput.csv = fs.readFileSync(a["ebay-csv"], "utf8");
  if (a["ebay-days"]) ebayInput.days = Number(a["ebay-days"]);
  if (a["ebay-match"] && a["ebay-match"] !== true) ebayInput.match = String(a["ebay-match"]);
  if (a["ebay-price"]) ebayInput.soldPrice = Number(a["ebay-price"]);
  if (a["ebay-units"]) ebayInput.monthlyUnits = Number(a["ebay-units"]);
  const opts = { ebayInput, onPage, overrides, cost, settings };
  let r;
  if (a.photo) {
    const buf = fs.readFileSync(a.photo);
    const mime = /\.png$/i.test(a.photo) ? "image/png" : /\.webp$/i.test(a.photo) ? "image/webp" : "image/jpeg";
    r = await lookupFromPhoto(buf, mime, opts);
  } else if (a.page) {
    r = await lookupProduct("saved page", { ...opts, pageHtml: fs.readFileSync(a.page, "utf8"), offersHtml: a.offers ? fs.readFileSync(a.offers, "utf8") : "" });
  } else {
    const q = a._.join(" ").trim();
    if (!q) { console.error("Give a product name, Amazon link, ASIN or barcode (or --photo / --page). See the top of this file."); process.exit(1); }
    r = await lookupProduct(q, opts);
  }
  if (r.photo) for (const n of r.photo.notes || []) console.log("photo: " + n);
  console.log(toText(r));
  if (r.ok || r.snapshot) {
    const out = a.out || path.join(__dirname, "..", "research-output", "sas-latest.json");
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, JSON.stringify(r, null, 2));
    console.log(`\nSaved: ${path.relative(process.cwd(), out)}`);
  }
  if (!r.ok) process.exitCode = r.blocked ? 2 : 1;
})().catch((e) => { console.error(e.message); process.exit(1); });
