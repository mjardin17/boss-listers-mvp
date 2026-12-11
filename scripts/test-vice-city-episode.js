const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const script = path.join(__dirname, "vice_city_episode.py");
// Fixtures remain inline: test data is never written beneath data/ or anywhere in the repo.
const storeFixture = { listings: {
  real1: { payload: { input: { title: "Actual Vintage Radio", price: 42.5 }, imageUrls: ["https://images.example/radio.jpg"] } },
  noPhoto: { payload: { input: { title: "No-photo listing", price: 3 } } },
  noPrice: { payload: { input: { title: "No-price listing" }, imageUrls: ["https://images.example/item.jpg"] } },
} };
const intakeFixture = [{ draft: { title: "Actual Denim Jacket" }, price: { suggested: 28 }, photos: ["https://images.example/jacket.jpg"] }];
function py(code) {
  const result = spawnSync(python, ["-c", code], { encoding: "utf8", cwd: path.join(__dirname, "..") });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

test("show name defaults, reads environment, and accepts CLI override", () => {
  const code = `import importlib.util,json; s=importlib.util.spec_from_file_location('ep',${JSON.stringify(script)}); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); print(json.dumps([m.show_name(environ={}),m.show_name(environ={'VCL_SHOW_NAME':'Late Night Live'}),m.show_name('My Show',{'VCL_SHOW_NAME':'env'})]))`;
  assert.deepEqual(py(code), ["Vice City Live", "Late Night Live", "My Show"]);
});

test("picker returns only real rows with title, photo and price; never synthesizes stock", () => {
  const code = `import importlib.util,json; s=importlib.util.spec_from_file_location('ep',${JSON.stringify(script)}); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); print(json.dumps(m.pick_items(json.loads(${JSON.stringify(JSON.stringify(storeFixture))}),json.loads(${JSON.stringify(JSON.stringify(intakeFixture))}))))`;
  const items = py(code);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((x) => x.title), ["Actual Vintage Radio", "Actual Denim Jacket"]);
  assert.equal(items[0].price, 42.5);
  assert.equal(items[0].image_url, "https://images.example/radio.jpg");
  assert.equal(items[1].price, 28);
  assert.equal(items[1].image_url, "https://images.example/jacket.jpg");
  assert.ok(items.every((x) => x.title.startsWith("Actual ")));
});

test("eligible listing scripts have cold open, real title, spoken listed price and sign-off", () => {
  const code = `import importlib.util,json; s=importlib.util.spec_from_file_location('ep',${JSON.stringify(script)}); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); item=m.pick_items(json.loads(${JSON.stringify(JSON.stringify(storeFixture))}),[])[0]; print(json.dumps(m.item_script(item,'My Late Show')))`;
  const lines = py(code);
  assert.equal(lines.length, 4);
  assert.match(lines[0], /Good evening.*My Late Show/);
  assert.match(lines[1], /Actual Vintage Radio/);
  assert.match(lines[2], /forty two dollars and fifty cents/);
  assert.match(lines[3], /Good night/);
});

test("YouTube metadata names the episode, uses real titles, and reminds about AI disclosure", () => {
  const code = `import importlib.util,json; s=importlib.util.spec_from_file_location('ep',${JSON.stringify(script)}); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); items=m.pick_items(json.loads(${JSON.stringify(JSON.stringify(storeFixture))}),json.loads(${JSON.stringify(JSON.stringify(intakeFixture))})); print(json.dumps(m.youtube_metadata('My Late Show',items)))`;
  const meta = py(code);
  assert.match(meta.title, /My Late Show/);
  assert.match(meta.description, /Actual Vintage Radio/);
  assert.match(meta.description, /altered or synthetic AI content box/);
  assert.ok(Array.isArray(meta.tags) && meta.tags.includes("My Late Show"));
});

test("missing stock files produce a clear error and do not create stock", () => {
  const code = `import importlib.util,json; s=importlib.util.spec_from_file_location('ep',${JSON.stringify(script)}); m=importlib.util.module_from_spec(s); s.loader.exec_module(m);\ntry: m.load_stock(store_path='/definitely/missing/store.json',intake_path='/definitely/missing/intake-items.json')\nexcept FileNotFoundError as e: print(json.dumps(str(e)))`;
  const message = py(code);
  assert.match(message, /data\/store\.json|store\.json/);
  assert.match(message, /intake-items\.json/);
});

test("episode starter clip: env path used when it exists, empty or missing path skips it, tags have no repeats", () => {
  const code = `import importlib.util,json; s=importlib.util.spec_from_file_location('ep',${JSON.stringify(script)}); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); print(json.dumps([str(m.intro_clip(environ={'VCL_INTRO_CLIP':${JSON.stringify(script)}})) == ${JSON.stringify(script)}, m.intro_clip(environ={'VCL_INTRO_CLIP':''}), m.intro_clip('no/such/clip.mp4'), len(set(m.youtube_metadata('Vice City Live',[])['tags'])) == len(m.youtube_metadata('Vice City Live',[])['tags'])]))`;
  assert.deepEqual(py(code), [true, null, null, true]);
});
