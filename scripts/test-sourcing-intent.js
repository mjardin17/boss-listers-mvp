const test = require("node:test");
const assert = require("node:assert/strict");
const { routeIntent } = require("../lib/buddy/intentRouter");
const { loadTsModule } = require("./helpers/load-ts");
const buddyBrain = loadTsModule("lib/buddy/brain.ts");

test("Buddy deterministically routes find me cheap X to Sourcing Finder with a safely encoded query", async () => {
  const route = routeIntent("find me cheap LEGO Star Wars X-Wing 75355!");
  assert.equal(route.id, "sourcing_search");
  assert.equal(route.path, "/sourcing?q=LEGO%20Star%20Wars%20X-Wing%2075355");
  const answer = await buddyBrain.buddyTurn([{ role: "user", text: "find me cheap LEGO Star Wars X-Wing 75355" }], { page: "buddy-live", lessons: [], allowPaid: false }, { listProducts: async () => [], listOrders: async () => [] });
  assert.equal(answer.navigate, undefined);
  assert.equal(answer.links[0].path, "/sourcing?q=LEGO%20Star%20Wars%20X-Wing%2075355");
  assert.equal(answer.workflow, "sourcing_search");
  assert.deepEqual(answer.actions, []);
});

test("Sourcing intent does not buy or post anything", () => {
  const route = routeIntent("find me cheap vintage game console");
  assert.equal(route.id, "sourcing_search");
  assert.match(route.reply, /Nothing will be purchased/);
});
