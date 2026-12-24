const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("studio exposes ONE apply-to-all-backgrounds control, only when the host draft provides it", () => {
  const tool = read("components/BackgroundRemovalTool.js");
  assert.match(tool, /onApplyBackgroundToAll/);
  assert.match(tool, /Apply this background to all photos in this draft/);
  assert.match(tool, /await onApplyBackgroundToAll\(backgroundId\)/);
});

test("Capture mounts the studio behind one Edit photo button per photo and replaces that photo on apply", () => {
  const capture = read("pages/capture.js");
  assert.match(capture, /import BackgroundRemovalTool/);
  assert.equal((capture.match(/Edit photo/g) || []).length, 1, "exactly one Edit photo button label site (rendered per photo)");
  assert.match(capture, /applyStudioResultToCapture/);
  assert.match(capture, /applyBackgroundToAllCapture/);
  assert.match(capture, /onApplyBackgroundToAll=\{applyBackgroundToAllCapture\}/);
});

test("Lounge draft modal mounts the studio behind one Edit photo button per photo and saves via PATCH /api/intake", () => {
  const intake = read("components/BatchIntake.js");
  assert.match(intake, /import BackgroundRemovalTool/);
  assert.match(intake, /Edit photo/);
  assert.match(intake, /saveEditedDraftPhoto/);
  assert.match(intake, /applyBackgroundToAllDraft/);
  assert.match(intake, /onApplyBackgroundToAll=\{applyBackgroundToAllDraft\}/);
  assert.match(intake, /method: "PATCH"/);

  const route = read("pages/api/intake/index.ts");
  assert.match(route, /method === "PATCH"/);
  assert.match(route, /photoIndex/);
  assert.match(route, /replaceItemPhoto/);
});
