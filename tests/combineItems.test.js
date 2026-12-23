"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadTsModule } = require("../scripts/helpers/load-ts");

test("combineItems puts only the chosen drafts in one variation draft", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "combine-"));
  process.env.INTAKE_FILE = path.join(dir, "intake-items.json");
  const mk = (id, title) => ({ id, tenantId: "t1", photos: [`https://x/${id}.jpg`], stage: "review", status: "approved", draft: { title }, price: { suggested: 4, basis: "real-data", note: "" }, sku: id, log: [], error: null, createdAt: "", updatedAt: "" });
  fs.writeFileSync(process.env.INTAKE_FILE, JSON.stringify([mk("a", "Matchbox Glickenhaus SCG Boot"), mk("b", "Matchbox MBX Field Car"), mk("c", "Kyogre Holo Card")]));
  const { combineItems } = loadTsModule("lib/intake/combine.ts");
  assert.equal(combineItems("t1", ["a"]).ok, false);
  const out = combineItems("t1", ["a", "b"]);
  assert.equal(out.ok, true);
  assert.equal(out.draft.variations.length, 2);
  assert.match(out.draft.title, /^Matchbox/);
  assert.equal(combineItems("t1", ["a", "b"]).ok, false);
});
