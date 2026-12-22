"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { missingCostProducts, parseCostCsv, matchCostCsv, suggestCostFor } = require("../lib/costs");

const product = (over) => ({
  sku: "SKU-1", title: "Widget One", price: 20, cost: null, quantity: 1, status: "active", ...over,
});

test("missingCostProducts lists only products with no cost, cheapest first", () => {
  const products = [
    product({ sku: "A", title: "A", price: 10, cost: null }),
    product({ sku: "B", title: "B", price: 5, cost: 0 }),
    product({ sku: "C", title: "C", price: 30, cost: "" }),
    product({ sku: "D", title: "D", price: 15, cost: 4 }),
    product({ sku: "E", title: "E", price: 1, cost: null }),
    product({ sku: "F", title: "F", price: 99, cost: undefined }),
  ];
  const out = missingCostProducts(products);
  assert.deepEqual(out.map((p) => p.sku), ["E", "A", "C", "F"]);
  assert.ok(out.every((p) => p.cost == null || p.cost === ""));
});

test("missingCostProducts leaves products that already have a cost alone", () => {
  const out = missingCostProducts([product({ cost: 3 }), product({ cost: 0 })]);
  assert.deepEqual(out, []);
});

test("parseCostCsv needs a sku,cost header", () => {
  assert.deepEqual(parseCostCsv(""), { ok: false, error: "The CSV is empty." });
  assert.deepEqual(parseCostCsv("name,price\nX,1"), { ok: false, error: 'The CSV needs a header row: sku,cost' });
  assert.deepEqual(parseCostCsv("SKU,Cost\nA,5\nB,6").ok, true);
});

test("parseCostCsv parses rows and rejects bad costs or blank SKUs", () => {
  const out = parseCostCsv("sku,cost\nA,4.50\n,3\nC,-1\nD,abc\nE,0\n");
  assert.equal(out.ok, true);
  assert.deepEqual(out.rows, [
    { line: 2, sku: "A", cost: 4.5, ok: true, error: null },
    { line: 3, sku: "", cost: null, ok: false, error: "SKU is blank" },
    { line: 4, sku: "C", cost: null, ok: false, error: "What you paid must be a number, 0 or more" },
    { line: 5, sku: "D", cost: null, ok: false, error: "What you paid must be a number, 0 or more" },
    { line: 6, sku: "E", cost: 0, ok: true, error: null },
  ]);
});

test("matchCostCsv joins rows to products by SKU, case-insensitive", () => {
  const products = [product({ sku: "card-1", title: "Card" }), product({ sku: "mug-2", title: "Mug", cost: 1 })];
  const rows = [
    { line: 2, sku: "CARD-1", cost: 4.5, ok: true, error: null },
    { line: 3, sku: "ghost", cost: 2, ok: true, error: null },
    { line: 4, sku: "", cost: null, ok: false, error: "SKU is blank" },
  ];
  const { matched, unmatched } = matchCostCsv(rows, products);
  assert.equal(matched.length, 1);
  assert.equal(matched[0].sku, "card-1");
  assert.equal(matched[0].product.title, "Card");
  assert.equal(matched[0].previousCost, null);
  assert.equal(unmatched.length, 2);
  assert.match(unmatched[0].reason, /No product with SKU "ghost"/);
  assert.match(unmatched[1].reason, /SKU is blank/);
});

test("suggestCostFor matches by SKU then title and picks the cheaper known price", () => {
  const product = { sku: "CARD-1", title: "Oddish Card" };
  const buyList = [
    { title: "Oddish Card", source: "Trend candidate", price: 8 },
    { title: "Oddish Card", source: "Temu", price: 5 },
    { title: "Other thing", source: "eBay", price: 1 },
  ];
  const out = suggestCostFor(product, buyList);
  assert.deepEqual(out, { cost: 5, source: "Temu" });

  const bySku = suggestCostFor({ sku: "CARD-1", title: "Something else" }, [{ sku: "card-1", title: "ignore", price: 3 }]);
  assert.deepEqual(bySku, { cost: 3, source: "sourcing record" });

  assert.equal(suggestCostFor(product, []), null);
  assert.equal(suggestCostFor(product, [{ title: "No price", source: "x" }]), null);
  assert.equal(suggestCostFor(product, [{ title: "Oddish Card", source: "x", price: -2 }]), null);
});
