const test = require("node:test");
const assert = require("node:assert");
const { checkSellability } = require("../lib/research/sellability");
const { matchPolicies } = require("../lib/research/sellability/policies");
const { findOfficialProfiles, loadProfiles } = require("../lib/research/sellability/vero");
const { styleWording } = require("../lib/research/sellability/lookalike");
const { scoreRecall, queryTerms } = require("../lib/research/sellability/cpsc");
const { makeDraftRow } = require("../lib/research/draft");

const skip = { skipRecalls: true };

test("cached official lists have a source URL and a fetch date, and no invented secrets", () => {
  const profiles = loadProfiles();
  assert.ok(profiles.count >= 1000 && profiles.profiles.length === profiles.count);
  assert.match(profiles.sourceUrl, /verified-rights-owner-profiles/);
  assert.strictEqual(profiles.fetchedAt, "2026-12-05");
  assert.match(profiles.disclaimer, /not a complete list/i);
  const nike = profiles.profiles.find((p) => p.name === "Nike");
  const nintendo = profiles.profiles.find((p) => /Nintendo/i.test(p.name));
  const disney = profiles.profiles.find((p) => /Disney/i.test(p.name));
  assert.ok(nike && nintendo);
  assert.strictEqual(disney, undefined, "Disney is not on the official profile list we cached; Listofa still flags it separately");
  const policies = require("../lib/research/policy-cache/ebay-policies.json");
  assert.ok(policies.rules.length >= 20);
  for (const r of policies.rules) {
    assert.ok(r.sourceUrl.startsWith("https://www.ebay.com/"), r.id);
    assert.strictEqual(r.fetchedAt, "2026-12-05");
    assert.ok(["red", "yellow"].includes(r.verdict), r.id);
  }
});

test("official VeRO matching uses whole words, so Nike does not match Meniketti", () => {
  const nike = findOfficialProfiles("Nike Air sneakers");
  assert.ok(nike.some((p) => p.name === "Nike"));
  assert.ok(!findOfficialProfiles("Meniketti vinyl LP").some((p) => p.name === "Nike"));
  assert.ok(findOfficialProfiles("Y&T - Meniketti concert poster").some((p) => /Meniketti/i.test(p.name)));
  assert.ok(findOfficialProfiles("Nintendo Switch OLED").some((p) => /Nintendo/i.test(p.name)));
  assert.ok(!findOfficialProfiles("Horizon Group USA slime").some((p) => /Horizon Hobby/i.test(p.name)));
  assert.ok(findOfficialProfiles("Horizon Hobby radio").some((p) => /Horizon Hobby/i.test(p.name)));
});

test("RED: gift cards, used socks, tobacco, loose 18650 batteries, firearms wording", async () => {
  for (const title of ["Amazon gift card $50", "used socks pack of 6", "disposable vape pen", "Samsung 18650 cells 2 pack", "9mm ammunition box"]) {
    const r = await checkSellability({ title, ...skip });
    assert.strictEqual(r.verdict, "red", title);
    assert.ok(r.issues.every((i) => i.sourceUrl), title);
  }
});

test("YELLOW: lithium batteries, kids' products (CPSIA), cosmetics, Nintendo official VeRO profile", async () => {
  const li = await checkSellability({ title: "lithium-ion rechargeable battery pack 12V", ...skip });
  assert.strictEqual(li.verdict, "yellow");
  assert.ok(li.issues.some((i) => i.id === "lithium-eligibility" || /eligibility/i.test(i.title)));
  assert.ok(li.issues.some((i) => /proof needed/i.test(i.proofNeeded || "") || i.proofNeeded));

  const kids = await checkSellability({ title: "Taba Squishy Making Kit for Kids", ...skip });
  assert.strictEqual(kids.verdict, "yellow");
  assert.ok(kids.issues.some((i) => /CPSIA|safety standards/i.test(i.title) || /CPSIA|safety standards/i.test(i.reason)));

  const cos = await checkSellability({ title: "new unopened perfume 50ml", ...skip });
  assert.strictEqual(cos.verdict, "yellow");

  const nin = await checkSellability({ title: "Nintendo Switch carrying case", ...skip });
  assert.strictEqual(nin.verdict, "yellow");
  assert.ok(nin.issues.some((i) => i.kind === "vero-official" && /Nintendo/i.test(i.title)));
  assert.match(nin.issues.find((i) => i.kind === "vero-official").sourceUrl, /^https:\/\//);
});

test("YELLOW: Disney is not on the official VeRO profile list, but Listofa's screen still flags it", async () => {
  const r = await checkSellability({ title: "Disney Store Official Buzz Lightyear Interactive Talking Action Figure", ...skip });
  assert.strictEqual(r.verdict, "yellow");
  assert.ok(r.issues.some((i) => i.kind === "vero-listofa" && /disney/i.test(i.title + i.reason)));
  assert.ok(!r.officialVero.some((p) => /disney/i.test(p.name)));
});

test("RED: Owala-style wording implies a brand look-alike; look-alike sourcing without that wording is YELLOW", async () => {
  assert.ok(styleWording("Owala-style water bottle"));
  assert.strictEqual(styleWording("a new style lamp"), null);
  const styled = await checkSellability({ title: "Owala-style stainless steel water bottle", ...skip });
  assert.strictEqual(styled.verdict, "red");
  assert.ok(styled.issues.some((i) => /look-alike|inspired|style/i.test(i.title)));

  const sourced = await checkSellability({
    title: "Owala FreeSip Stainless Steel Water Bottle 24 oz",
    brandWords: ["owala", "freesip"],
    lane: "source-cheap",
    searchPhrase: "stainless steel water bottle",
    ...skip,
  });
  assert.strictEqual(sourced.verdict, "yellow");
  assert.ok(sourced.issues.some((i) => i.kind === "lookalike" && i.verdict === "yellow"));
});

test("GREEN: a plain unbranded product with no policy match", async () => {
  const r = await checkSellability({ title: "stainless steel water bottle 24 oz with straw", ...skip });
  assert.strictEqual(r.verdict, "green");
  assert.strictEqual(r.issues.length, 1);
  assert.match(r.issues[0].reason, /not a guarantee|not legal advice/i);
  assert.ok(r.issues[0].sourceUrl.includes("prohibited-restricted-items"));
});

test("a failed recall lookup is reported and does not invent a recall", async () => {
  const r = await checkSellability({
    title: "stainless steel water bottle 24 oz with straw",
    fetchImpl: async () => ({ ok: false, status: 503, json: async () => { throw new Error("no"); } }),
  });
  assert.strictEqual(r.verdict, "green");
  assert.strictEqual(r.recallCheck.ok, false);
  assert.ok(r.issues[0].reason.includes("recall check could not run") || r.recallCheck.reason);
});

test("a strong CPSC recall match is RED with the official recall link; a loose word overlap is only YELLOW", async () => {
  const rec = {
    RecallNumber: "27003",
    RecallDate: "2026-10-01T00:00:00",
    Title: "ABC Trading Recalls Squishy Toys Due to Risk of Serious Injury or Death from Water Bead Ingestion",
    URL: "https://www.cpsc.gov/Recalls/2027/ABC-Trading-Recalls-Squishy-Toys",
    Description: "This recall involves squishy dumpling toys.",
    Products: [{ Name: "Squishy Dumpling Toys" }],
    Manufacturers: [{ Name: "ABC Trading" }],
    Hazards: [{ Name: "Ingestion" }],
  };
  const strong = scoreRecall(rec, { title: "ABC Trading Squishy Dumpling Toys", brand: "ABC Trading" });
  assert.strictEqual(strong.strength, "strong");
  const possible = scoreRecall(rec, { title: "Taba Squishy Making Kit for Kids" });
  assert.ok(possible.strength === "possible" || possible.strength === "none");

  const body = JSON.stringify([rec]);
  const r = await checkSellability({
    title: "ABC Trading Squishy Dumpling Toys",
    brand: "ABC Trading",
    fetchImpl: async (url) => ({ ok: true, status: 200, json: async () => (/ProductName=/.test(url) ? JSON.parse(body) : []) }),
  });
  assert.strictEqual(r.verdict, "red");
  const hit = r.issues.find((i) => i.kind === "recall");
  assert.ok(hit && hit.sourceUrl.includes("cpsc.gov"));
  assert.match(hit.reason, /recalled/i);
});

test("query terms prefer the product words, not only a leading company name", () => {
  const q = queryTerms({ title: "ABC Trading Squishy Dumpling Toys" });
  assert.ok(q.some((t) => /squishy dumpling/.test(t)), q.join(" | "));
});

test("policy matcher does not treat a kitchen knife set as a banned switchblade", () => {
  const hits = matchPolicies("stainless kitchen knife set 6 piece");
  assert.ok(!hits.some((h) => h.id === "banned-knives"));
  assert.ok(matchPolicies("OTF automatic switchblade knife").some((h) => h.id === "banned-knives"));
});

test("Make listing draft includes the sellability verdict", () => {
  const row = makeDraftRow({
    title: "gift card pack",
    searchPhrase: "gift card pack",
    lane: "buy-at-or-below",
    money: { sellPrice: 10, sellPriceBasis: "test", maxBuy: 1 },
    amazon: { url: "https://www.amazon.com/dp/B0TESTTEST" },
    demand: { evidence: ["test"] },
    sellability: { verdict: "red", label: "Don't sell this", issues: [{ verdict: "red", title: "Gift cards aren't allowed", reason: "eBay policy.", sourceUrl: "https://www.ebay.com/help/policies/prohibited-restricted-items/gift-cards-policy?id=4294" }] },
  }, { tenantId: "t1", now: 1 });
  assert.ok(row.ok);
  assert.match(row.row.description, /RED/);
  assert.match(row.row.description, /Gift cards aren't allowed/);
  assert.match(row.row.description, /gift-cards-policy/);
});

test("empty input is an error, not a green light", async () => {
  const r = await checkSellability({ title: "  ", ...skip });
  assert.strictEqual(r.ok, false);
});
