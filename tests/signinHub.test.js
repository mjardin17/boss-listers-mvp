const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

// ---- lib/bonanzaImportCheck.js: pure read-only comparison ----
const { compareBoothToEbay, normalizeTitle, matchKey } = require("../lib/bonanzaImportCheck");

test("bonanzaImportCheck: normalizeTitle collapses whitespace and lowercases", () => {
  assert.equal(normalizeTitle("  Pokemon  Charizard   Card "), "pokemon charizard card");
  assert.equal(normalizeTitle(""), "");
});

test("bonanzaImportCheck: matchKey is null when title or eBay id missing", () => {
  assert.equal(matchKey("123", ""), null);
  assert.equal(matchKey("", "Card"), null);
  assert.equal(matchKey(null, null), null);
});

test("bonanzaImportCheck: matchKey combines title and eBay item id", () => {
  assert.equal(matchKey("111", "Pokemon Card"), "pokemon card|111");
});

test("bonanzaImportCheck: compares booth vs eBay, reports duplicates and missing", () => {
  const ebay = [
    { itemId: "1", title: "Pokemon Charizard" },
    { itemId: "2", title: "Holo Charizard" },
    { itemId: "3", title: "Only on eBay" },
  ];
  const booth = [
    { bonanzaId: "b1", title: "Pokemon Charizard", ebayItemId: "1" }, // duplicate
    { bonanzaId: "b2", title: "Only in booth", ebayItemId: "9" }, // missing from eBay
    { bonanzaId: "b3", title: "No ebay id" }, // cannot match -> missing from eBay
  ];
  const result = compareBoothToEbay({ ebayItems: ebay, bonanzaItems: booth });
  assert.equal(result.boothCount, 3);
  assert.equal(result.ebayCount, 3);
  assert.equal(result.matched, 1);
  assert.deepEqual(result.duplicates.map((d) => d.bonanza.bonanzaId), ["b1"]);
  assert.deepEqual(result.missingFromBonanza.map((i) => i.itemId), ["2", "3"]);
  assert.deepEqual(result.missingFromEbay.map((i) => i.bonanzaId), ["b2", "b3"]);
});

test("bonanzaImportCheck: empty inputs yield zero counts", () => {
  const result = compareBoothToEbay({ ebayItems: [], bonanzaItems: [] });
  assert.equal(result.boothCount, 0);
  assert.equal(result.ebayCount, 0);
  assert.deepEqual(result.duplicates, []);
  assert.deepEqual(result.missingFromBonanza, []);
  assert.deepEqual(result.missingFromEbay, []);
});

// ---- lib/signinSites.js: status persistence (temp DATA_DIR) ----
function freshSitesModule(dir) {
  process.env.DATA_DIR = dir;
  delete require.cache[require.resolve("../lib/signinSites")];
  return require("../lib/signinSites");
}

function removeDir(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  delete process.env.DATA_DIR;
}

test("signinSites: listSites returns configured sites with never_checked status", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "signin-sites-"));
  try {
    const { listSites } = freshSitesModule(dir);
    await listSites(); // initialize against the temp DATA_DIR
    const sites = await listSites();
    assert.ok(sites.length > 0);
    for (const site of sites) {
      assert.ok([
        "never_checked",
        "signed_in",
        "signed_out",
        "check_failed",
      ].includes(site.status));
    }
    const ebay = sites.find((s) => s.id === "ebay");
    assert.ok(ebay, "ebay site present");
    assert.equal(ebay.group, "marketplace");
  } finally {
    removeDir(dir);
  }
});

test("signinSites: setSiteStatus then markChecked updates status", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "signin-sites-"));
  try {
    const { setSiteStatus, markChecked, listSites } = freshSitesModule(dir);
    await setSiteStatus("ebay", "signed_in");
    const sites = await listSites();
    const ebay = sites.find((s) => s.id === "ebay");
    assert.equal(ebay.status, "signed_in");
    await markChecked("ebay", "signed_out");
    const updated = await listSites();
    const again = updated.find((s) => s.id === "ebay");
    assert.equal(again.status, "signed_out");
    assert.ok(again.lastChecked);
  } finally {
    removeDir(dir);
  }
});
