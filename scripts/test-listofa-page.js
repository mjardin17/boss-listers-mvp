const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const page = fs.readFileSync(path.join(root, "pages/listofa.js"), "utf8");
const stock = fs.readFileSync(path.join(root, "pages/stock.js"), "utf8");
const storefronts = fs.readFileSync(path.join(root, "pages/storefronts.js"), "utf8");
const inventory = fs.readFileSync(path.join(root, "pages/inventory/index.js"), "utf8");

test("the Listofa page is signed-in, calls only the Listofa tools route, and never posts or buys", () => {
  assert.ok(page.includes("requireSession") && page.includes("authedFetch"));
  assert.ok(page.includes('"/api/listofa/tools"') && page.includes('method: "POST"'));
  assert.ok(!/\/api\/(?!listofa\/tools)/.test(page.replace(/\/api\/listofa\/tools/g, "")));
  assert.ok(page.includes("Nothing is posted or bought") || page.includes("nothing is posted or bought"));
  assert.ok(!/publishToInventory|multiPlatformPoster|postSavedProduct|ebayPublish|createOffer|placeOrder|buy now/i.test(page));
  assert.ok(!/process\.env|OPENAI_API_KEY|ANTHROPIC_API_KEY|EMPIRE_SHARED_KEY/.test(page));
});

test("the page has every Listofa tool section and a download for the pin graphic", () => {
  for (const label of ["Profit calculator", "Sold comps", "Listing writer", "VeRO checker", "Arbitrage scorer", "Temu calculator", "Alibaba calculator", "Boxem ungating notes", "Pin graphics"]) {
    assert.ok(page.includes(label), label);
  }
  for (const tool of ["profit", "max-buy", "comps", "listing", "listing-ai", "vero", "vero-ai", "arbitrage", "arbitrage-ai", "temu", "alibaba", "boxem", "fba", "pin-copy", "pin-copy-ai", "pin-svg"]) {
    assert.ok(page.includes(`"${tool}"`) || page.includes(`"${tool}",`), tool);
  }
  assert.ok(page.includes("Download SVG") && page.includes("listofa-pin.svg"));
  assert.ok(page.includes("Research and drafts only"));
});

test("Stock, Storefronts and Inventory link to /listofa, and Listofa links back", () => {
  assert.ok(stock.includes('href="/listofa"') && storefronts.includes('href="/listofa"') && inventory.includes('href="/listofa"'));
  assert.ok(page.includes('href="/stock"') && page.includes('href="/storefronts"'));
});
