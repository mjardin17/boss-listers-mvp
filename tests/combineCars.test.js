"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadTsModule } = require("../scripts/helpers/load-ts");

test("combineCars builds one variation draft from approved car items only", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "combine-"));
  process.env.INTAKE_FILE = path.join(dir, "intake-items.json");
  const mk = (id, title, status) => ({ id, tenantId: "t1", photos: [`https://x/${id}.jpg`], stage: "review", status, draft: { title }, price: { suggested: 4, basis: "real-data", note: "" }, sku: id, log: [], error: null, createdAt: "", updatedAt: "" });
  fs.writeFileSync(process.env.INTAKE_FILE, JSON.stringify([
    mk("a", "Matchbox Glickenhaus SCG Boot", "approved"),
    mk("b", "Marvel Spidey Amazing Metals Die-Cast Vehicle", "approved"),
    mk("c", "Matchbox MBX Field Car", "rejected"),
    mk("d", "Kyogre Holo Rare Pokemon Card", "approved"),
  ]));
  const { combineCars, combinableCars } = loadTsModule("lib/intake/combine.ts");
  assert.equal(combinableCars("t1").length, 2);
  const draft = combineCars("t1");
  assert.equal(draft.variations.length, 2);
  assert.equal(draft.status, "draft");
  assert.equal(combinableCars("t1").length, 0);
});
