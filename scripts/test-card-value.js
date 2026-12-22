"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createTcgCsvClient, LAST_UPDATED_URL, USER_AGENT, MIN_INTERVAL_MS, categoryForCard } = require("../lib/cardValue/source");
const { buildCandidates, resolveCandidates, marketPrice, productNumber, categoryForGameText } = require("../lib/cardValue/match");
const { syncCardValues, saveManualMatch, REFRESH_MS } = require("../lib/cardValue/snapshot");
const { buildDashboard, compareSnapshots } = require("../lib/cardValue/totals");
const { STEP_ORDER, runMorningRun } = require("../lib/morningRun");

const fixtures = path.join(__dirname, "fixtures", "card-value-tcgcsv");
const readFixture = (name) => fs.readFileSync(path.join(fixtures, name), "utf8");
const USER_ID = "11111111-2222-4333-8444-555555555555";
function card(id, { set, player, number, onHand = 1, fields = {} } = {}) {
  return { id, user_id: USER_ID, on_hand: onHand, price: 123.45, fields: { cardGame: "Pokémon TCG", set, player, cardNumber: number, ...fields } };
}
const oddish = card("oddish", { set: "Lost Origin", player: "Oddish", number: "001/196", onHand: 3, fields: { reverseHolo: true } });
const mew = card("mew", { set: "Sample Set", player: "Mew ex", number: "150a" });
const pikachu = card("pikachu", { set: "Failed Set", player: "Pikachu", number: "25" });

class MemoryRepository {
  constructor(cards) { this.cards = cards.map((value) => structuredClone(value)); this.matches = []; this.snapshots = []; }
  async getCards(userId) { return this.cards.filter((row) => row.user_id === userId); }
  async getMatch(userId, cardId) { return this.matches.find((row) => row.user_id === userId && row.card_id === cardId) || null; }
  async getMatches(userId, cardIds) { return this.matches.filter((row) => row.user_id === userId && cardIds.includes(row.card_id)); }
  async getLatestSnapshot(userId) { return this.snapshots.filter((row) => row.user_id === userId).sort((a, b) => b.captured_at.localeCompare(a.captured_at))[0] || null; }
  async getSnapshots(userId) { return this.snapshots.filter((row) => row.user_id === userId); }
  async getSnapshotForDay(userId, cardId, day) { return this.snapshots.find((row) => row.user_id === userId && row.card_id === cardId && row.snapshot_date === day) || null; }
  async upsertMatches(rows) { for (const row of rows) { const i = this.matches.findIndex((old) => old.user_id === row.user_id && old.card_id === row.card_id); if (i < 0) this.matches.push(structuredClone(row)); else this.matches[i] = { ...this.matches[i], ...structuredClone(row) }; } }
  async upsertSnapshots(rows) { for (const row of rows) { const i = this.snapshots.findIndex((old) => old.user_id === row.user_id && old.card_id === row.card_id && old.snapshot_date === row.snapshot_date); if (i < 0) this.snapshots.push(structuredClone(row)); else this.snapshots[i] = { ...this.snapshots[i], ...structuredClone(row) }; } }
}
function makeSource({ version = 1, failGroup400 = true, clock = { value: 0 }, requests = [] } = {}) {
  const fetchImpl = async (url, options) => {
    requests.push({ url, headers: options.headers, at: clock.value });
    if (url === LAST_UPDATED_URL) return { ok: true, text: async () => version === 1 ? "2026-12-16T06:00:00Z\n" : "2026-12-17T06:00:00Z\n" };
    const groupList = url.match(/\/tcgplayer\/(\d+)\/groups$/);
    const match = url.match(/\/tcgplayer\/(\d+)\/(\d+)\/(products|prices)$/);
    if (!groupList && !match) throw new Error(`Unexpected fixture URL ${url}`);
    const category = groupList ? groupList[1] : match[1];
    const group = groupList ? null : match[2];
    const resource = groupList ? "groups" : match[3];
    if (category !== "3") throw new Error("Only the fixture Pokemon category is configured here.");
    if (group === "400" && resource === "products" && failGroup400) return { ok: false, status: 503 };
    let name = groupList ? `groups-${category}.json` : `${resource}-${category}-${group}.json`;
    let text = fs.existsSync(path.join(fixtures, name)) ? readFixture(name) : '{"results":[]}';
    if (version > 1 && name === "prices-3-100.json") {
      const data = JSON.parse(text);
      data.results.find((row) => row.subTypeName === "Reverse Holofoil").marketPrice = 3;
      text = JSON.stringify(data);
    }
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  };
  const now = () => clock.value;
  const sleep = async (ms) => { clock.value += ms; };
  return { client: createTcgCsvClient({ fetchImpl, now, sleep }), clock, requests };
}

test("the additive migration is rerunnable, owner-scoped, and keeps one row per card/day", () => {
  const sql = fs.readFileSync(path.join(__dirname, "..", "supabase", "migrations", "202612160001_card_vault_market_value.sql"), "utf8");
  assert.match(sql, /create table if not exists public\.card_value_matches/i);
  assert.match(sql, /create table if not exists public\.card_value_daily/i);
  assert.match(sql, /primary key \(user_id, card_id, snapshot_date\)/i);
  assert.match(sql, /alter table public\.card_value_daily enable row level security/i);
  assert.match(sql, /user_id = auth\.uid\(\)/i);
  assert.match(sql, /drop policy if exists/i);
  assert.doesNotMatch(sql, /alter table public\.card_vault[\s\S]*?price\s*=/i, "the customer-owned price column is untouched");
});

test("category map is limited to the five requested games", () => {
  assert.equal(categoryForGameText("Magic: The Gathering"), 1);
  assert.equal(categoryForGameText("Yu-Gi-Oh!"), 2);
  assert.equal(categoryForGameText("Pokémon TCG"), 3);
  assert.equal(categoryForGameText("One Piece Card Game"), 68);
  assert.equal(categoryForGameText("Disney Lorcana"), 71);
  assert.equal(categoryForCard(card("magic", { set: "A", player: "B", number: "1", fields: { cardGame: "Magic" } })), 1);
  assert.equal(categoryForCard(card("sports", { set: "A", player: "B", number: "1", fields: { cardGame: "Baseball", sport: "Baseball" } })), null);
});

test("TCGCSV requests are server-configured, use a clear User-Agent, start with last-updated, and wait 100ms", async () => {
  const clock = { value: 1000 };
  const requests = [];
  const source = makeSource({ clock, requests });
  await source.client.getLastUpdated();
  await source.client.getGroups(3);
  await source.client.getProducts(3, 100);
  assert.equal(requests[0].url, LAST_UPDATED_URL);
  assert.ok(requests.every((request) => request.headers["User-Agent"] === USER_AGENT));
  assert.ok(requests.slice(1).every((request, i) => request.at - requests[i].at >= MIN_INTERVAL_MS));
  assert.equal(requests[0].headers["User-Agent"], "BossListers/1.0");
});

test("an unchanged source and card list are skipped the next day", async () => {
  const repo = new MemoryRepository([oddish]);
  const requests = [];
  const clock = { value: Date.parse("2026-12-16T12:00:00.000Z") };
  const source = makeSource({ clock, requests });
  await syncCardValues({ repo, userId: USER_ID, tcgcsv: source.client, snapshotDate: "2026-12-16", now: () => new Date(clock.value) });
  const before = requests.length;
  clock.value += REFRESH_MS;
  const result = await syncCardValues({ repo, userId: USER_ID, tcgcsv: source.client, snapshotDate: "2026-12-17", now: () => new Date(clock.value) });
  assert.equal(result.status, "skipped");
  assert.match(result.reason, /have not changed/);
  assert.equal(requests.length, before + 1);
  assert.equal(requests.at(-1).url, LAST_UPDATED_URL);
  assert.equal(repo.snapshots.length, 1);
});

test("strict identity matching preserves 150a, excludes a reprint set and sealed product, and keeps productId plus finishes", () => {
  const groups = JSON.parse(readFixture("groups-3.json")).results;
  const products = JSON.parse(readFixture("products-3-100.json")).results;
  const prices = JSON.parse(readFixture("prices-3-100.json")).results;
  assert.equal(productNumber({ extendedData: [{ name: "Number", value: "150a" }] }), "150a");
  assert.equal(marketPrice({ marketPrice: "", lowPrice: 2, highPrice: 9 }), null);
  const candidates = buildCandidates(oddish, { categoryId: 3, groups, productsByGroup: { "100": products }, pricesByGroup: { "100": prices } });
  assert.deepEqual(candidates.map((item) => [item.productId, item.subTypeName]), [[11, "Normal"], [11, "Reverse Holofoil"]]);
  const exact = resolveCandidates(candidates, oddish.fields);
  assert.equal(exact.status, "matched"); assert.equal(exact.selected.productId, 11); assert.equal(exact.selected.subTypeName, "Reverse Holofoil");
  const unknownFinish = resolveCandidates(candidates, { player: "Oddish" });
  assert.equal(unknownFinish.status, "needs_pick"); assert.equal(unknownFinish.selected, null);
  const sampleGroups = groups.filter((group) => group.name === "Sample Set");
  const sampleProducts = JSON.parse(readFixture("products-3-200.json")).results;
  const samplePrices = JSON.parse(readFixture("prices-3-200.json")).results;
  const mewCandidates = buildCandidates(mew, { categoryId: 3, groups: sampleGroups, productsByGroup: { "200": sampleProducts }, pricesByGroup: { "200": samplePrices } });
  assert.ok(mewCandidates.every((candidate) => candidate.productId === 150), "the same name/number in Reprint Set is outside the selected exact set");
  assert.equal(mewCandidates.find((candidate) => candidate.subTypeName === "Normal").marketPrice, null, "lowPrice is not a fallback");
  assert.equal(mewCandidates.find((candidate) => candidate.subTypeName === "Holofoil").marketPrice, 8);
  assert.ok(!buildCandidates(oddish, { categoryId: 3, groups, productsByGroup: { "100": products.filter((row) => row.isSealed) }, pricesByGroup: { "100": prices } }).length);
});

test("daily sync handles partial group failure, same-day suppression, a remembered pick, and new-card decomposition", async () => {
  const repo = new MemoryRepository([oddish, mew, pikachu]);
  let current = new Date("2026-12-16T12:00:00.000Z");
  const requests = [];
  const clock = { value: current.getTime() };
  const source = makeSource({ clock, requests });
  const now = () => new Date(current);
  const first = await syncCardValues({ repo, userId: USER_ID, tcgcsv: source.client, snapshotDate: "2026-12-16", now });
  assert.equal(first.status, "partial"); assert.equal(first.failedGroups, 1); assert.equal(first.counted, 1); assert.equal(first.notCounted, 2);
  assert.equal(requests[0].url, LAST_UPDATED_URL, "last-updated is read before any group/product/price endpoint");
  assert.ok(!requests.some((row) => row.url.endsWith("/3/300/products")), "the reprint set is not read");
  const oddishMatch = repo.matches.find((row) => row.card_id === "oddish");
  assert.equal(oddishMatch.product_id, 11); assert.equal(oddishMatch.sub_type_name, "Reverse Holofoil");
  const mewMatch = repo.matches.find((row) => row.card_id === "mew");
  assert.equal(mewMatch.match_status, "needs_pick"); assert.equal(mewMatch.choices.length, 2);
  const pikachuMatch = repo.matches.find((row) => row.card_id === "pikachu");
  assert.equal(pikachuMatch.match_status, "source_error");
  const oddishSnapshot = repo.snapshots.find((row) => row.card_id === "oddish");
  assert.equal(oddishSnapshot.market_price, 2.5); assert.equal(oddishSnapshot.on_hand, 3); assert.equal(oddishSnapshot.counted, true);
  assert.equal(repo.snapshots.length, 3, "one daily row is stored for each card, including unresolved cards");
  assert.equal(repo.cards.find((row) => row.id === "oddish").price, 123.45, "the user's own price field is never changed");

  const callsBeforeSecond = requests.length;
  current = new Date("2026-12-16T18:00:00.000Z"); clock.value = current.getTime();
  const second = await syncCardValues({ repo, userId: USER_ID, tcgcsv: source.client, snapshotDate: "2026-12-16", now });
  assert.equal(second.status, "skipped");
  assert.equal(requests.length, callsBeforeSecond + 1, "same-day retry only checks last-updated.txt; it does not reread card groups");
  assert.equal(requests.at(-1).url, LAST_UPDATED_URL);

  const selected = mewMatch.choices.find((choice) => choice.subTypeName === "Holofoil");
  const remembered = await saveManualMatch({ repo, userId: USER_ID, cardId: "mew", productId: selected.productId, subTypeName: selected.subTypeName, now, snapshotDate: "2026-12-16" });
  assert.equal(remembered.status, "matched"); assert.equal(remembered.marketPrice, 8);
  assert.equal((await repo.getMatch(USER_ID, "mew")).selected_by, "user");
  assert.equal((await repo.getSnapshotForDay(USER_ID, "mew", "2026-12-16")).market_price, 8);

  const charm = card("charmander", { set: "Sample Set", player: "Charmander", number: "004", onHand: 1, fields: { parallel: "Normal" } });
  repo.cards.push(charm);
  current = new Date("2026-12-17T18:00:00.000Z"); clock.value = current.getTime();
  const nextSource = makeSource({ version: 2, clock, requests });
  const next = await syncCardValues({ repo, userId: USER_ID, tcgcsv: nextSource.client, snapshotDate: "2026-12-17", now });
  assert.equal(next.status, "partial"); assert.equal(next.counted, 3); assert.equal(next.notCounted, 1);
  assert.equal(repo.snapshots.filter((row) => row.card_id === "charmander").length, 1, "a newly added card gets its own daily snapshot");
  const dashboard = buildDashboard({ cards: repo.cards, matches: repo.matches, snapshots: repo.snapshots });
  assert.equal(dashboard.totalToday, 21);
  assert.equal(dashboard.countedCards, 3); assert.equal(dashboard.notCountedCards, 1);
  assert.equal(dashboard.changes.yesterday.totalChange, 5.5);
  assert.equal(dashboard.changes.yesterday.sameCardPriceChange, 1.5, "new cards do not appear as same-card price appreciation");
  assert.equal(dashboard.changes.yesterday.addedCardsValue, 4);
  assert.equal(dashboard.startedToday, false);
  assert.equal(dashboard.history.length, 2);
  assert.ok(REFRESH_MS < 24 * 60 * 60 * 1000 && REFRESH_MS > 12 * 60 * 60 * 1000, "one sync a day, even when today's run starts a little earlier");
});

test("price appreciation is separated from sold copies, and one-day history has no fabricated comparison", () => {
  const change = compareSnapshots(
    { date: "2026-12-16", total: 7.5, rows: [{ card_id: "same", market_price: 2.5, on_hand: 3, product_id: 11, sub_type_name: "Reverse Holofoil" }] },
    { date: "2026-12-17", total: 6, rows: [{ card_id: "same", market_price: 3, on_hand: 2, product_id: 11, sub_type_name: "Reverse Holofoil" }] },
  );
  assert.equal(change.totalChange, -1.5);
  assert.equal(change.sameCardPriceChange, 1.5);
  assert.equal(change.removedCopiesValue, 3);
  const dashboard = buildDashboard({ cards: [oddish], snapshots: [{ card_id: "oddish", snapshot_date: "2026-12-16", captured_at: "2026-12-16T12:00:00Z", market_price: 2.5, on_hand: 3, product_id: 11, sub_type_name: "Reverse Holofoil" }] });
  assert.equal(dashboard.startedToday, true);
  assert.equal(dashboard.history.length, 1);
  assert.equal(dashboard.changes.yesterday, null);
});

test("unsupported sports and graded cards are labelled without prices; morning step failure cannot stop later work", async () => {
  const repo = new MemoryRepository([
    card("graded", { set: "Any", player: "Card", number: "1", fields: { graded: true, gradingCompany: "PSA", grade: "10" } }),
    card("sports", { set: "Any", player: "Player", number: "1", fields: { cardGame: "Baseball", sport: "Baseball" } }),
  ]);
  const clock = { value: Date.parse("2026-12-16T12:00:00Z") };
  const source = makeSource({ clock });
  const result = await syncCardValues({ repo, userId: USER_ID, tcgcsv: source.client, now: () => new Date(clock.value) });
  assert.equal(result.counted, 0);
  assert.match(repo.matches.find((row) => row.card_id === "graded").message, /No free price for graded cards/);
  assert.match(repo.matches.find((row) => row.card_id === "sports").message, /Sports cards have no free allowed price source/);
  assert.ok(STEP_ORDER.includes("card_value"));
  const calls = [];
  const run = await runMorningRun({
    steps: { card_value: async () => { calls.push("value"); throw new Error("TCGCSV fixture failure"); }, morning_message: async () => { calls.push("message"); return { detail: "continued" }; } },
    retryDelay: async () => {},
  });
  assert.deepEqual(calls, ["value", "value", "message"]);
  assert.equal(run.steps.find((step) => step.id === "card_value").status, "failed");
  assert.equal(run.steps.find((step) => step.id === "morning_message").status, "done");
});

// Names and numbers below are written the way tcgcsv.com really sends them (checked live 2026-12-16).
const realGroups = [{ groupId: 1, name: "SV03: Obsidian Flames" }, { groupId: 2, name: "Base Set" }, { groupId: 3, name: "Base Set (Shadowless)" }, { groupId: 4, name: "Commander: Bloomburrow" }, { groupId: 5, name: "The Legend of Blue Eyes White Dragon" }];
const product = (productId, groupId, name, number) => ({ productId, groupId, name, categoryId: 3, extendedData: [{ name: "Number", value: number }] });
const price = (productId, subTypeName, market) => ({ productId, subTypeName, marketPrice: market });

test("sets are found by their printed name, and look-alike sets stay apart", () => {
  const { groupsForSet } = require("../lib/cardValue/match");
  const ids = (set) => groupsForSet(realGroups, set).map((group) => group.groupId);
  assert.deepEqual(ids("Obsidian Flames"), [1]);
  assert.deepEqual(ids("Scarlet & Violet: Obsidian Flames"), [1]);
  assert.deepEqual(ids("Base Set"), [2, 3], "an expensive reprint with the same name must be offered, not hidden");
  assert.deepEqual(ids("Base Set (Shadowless)"), [3]);
  assert.deepEqual(ids("Bloomburrow"), []);
  assert.deepEqual(ids("Legend of Blue Eyes White Dragon"), [5]);
});

test("padded numbers match, suffixes still matter, and a version in brackets needs a pick", () => {
  const { numbersMatch, normalizeNumber } = require("../lib/cardValue/match");
  const fits = (a, b) => numbersMatch(normalizeNumber(a), normalizeNumber(b));
  assert.ok(fits("4/102", "004/102")); assert.ok(fits("125", "125/197")); assert.ok(fits("OP01-001", "OP01-001"));
  assert.ok(!fits("150", "150a")); assert.ok(!fits("4/102", "4/130")); assert.ok(!fits("1", "10"));
  const find = (fields, products, prices) => resolveCandidates(buildCandidates({ fields }, { categoryId: 3, groups: realGroups, productsByGroup: { 1: products }, pricesByGroup: { 1: prices } }), fields);
  const zard = { cardGame: "Pokemon", set: "Obsidian Flames", player: "Charizard ex", cardNumber: "125/197" };
  const one = find(zard, [product(10, 1, "Charizard ex - 125/197", "125/197")], [price(10, "Holofoil", 4.48)]);
  assert.equal(one.status, "matched"); assert.equal(one.selected.marketPrice, 4.48);
  const two = find({ ...zard, holo: true }, [product(10, 1, "Charizard ex", "125/197"), product(11, 1, "Charizard ex (Parallel)", "125/197")], [price(10, "Holofoil", 4), price(11, "Holofoil", 400)]);
  assert.equal(two.status, "needs_pick"); assert.equal(two.choices.length, 2);
});

function oneCardSource(market) {
  return { getLastUpdated: async () => "v1", getGroups: async () => [realGroups[0]], getProducts: async () => [product(10, 1, "Charizard ex", "125/197")], getPrices: async () => [price(10, "Holofoil", market)] };
}
const flamesCard = () => card("zard", { set: "Obsidian Flames", player: "Charizard ex", number: "125/197", onHand: 1 });

test("a matched card with no market price saves as no_price, which the database accepts", async () => {
  const repo = new MemoryRepository([flamesCard()]);
  await syncCardValues({ repo, userId: USER_ID, tcgcsv: oneCardSource(null), snapshotDate: "2026-12-16" });
  assert.equal(repo.snapshots[0].status, "no_price"); assert.equal(repo.snapshots[0].counted, false);
});

test("a remembered pick is dropped when the card's facts change", async () => {
  const repo = new MemoryRepository([flamesCard()]);
  repo.matches.push({ user_id: USER_ID, card_id: "zard", card_fingerprint: "described-differently", match_status: "matched", selected_by: "user", product_id: 99, sub_type_name: "Normal", choices: [] });
  await syncCardValues({ repo, userId: USER_ID, tcgcsv: oneCardSource(5), snapshotDate: "2026-12-16" });
  assert.equal(repo.snapshots[0].product_id, 10); assert.equal(repo.snapshots[0].market_price, 5);
});

test("history longer than one database page is read in full", async () => {
  const { createCardValueRepository } = require("../lib/cardValue/snapshot");
  const stored = Array.from({ length: 2300 }, (_, index) => ({ card_id: String(index) }));
  const query = { select: () => query, eq: () => query, gte: () => query, order: () => query, range: async (from, to) => ({ data: stored.slice(from, to + 1), error: null }) };
  const found = await createCardValueRepository({ from: () => query }).getSnapshots(USER_ID, "2026-11-11");
  assert.equal(found.length, 2300);
});
