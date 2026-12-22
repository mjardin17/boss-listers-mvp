const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const script = path.join(__dirname, "vice_city_episode.py");
// Fixtures remain inline: test data is never written beneath data/ or anywhere in the repo.
const storeFixture = { listings: {
  real1: { payload: { input: { title: "Actual Vintage Radio", price: 42.5 }, imageUrls: ["https://images.example/radio.jpg", "https://images.example/radio-side.jpg"] } },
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
  assert.deepEqual(items[0].images.map((p) => p.image_url), ["https://images.example/radio.jpg", "https://images.example/radio-side.jpg"]);
  assert.equal(items[1].price, 28);
  assert.equal(items[1].image_url, "https://images.example/jacket.jpg");
  assert.ok(items.every((x) => x.title.startsWith("Actual ")));
});

test("eligible listing scripts have cold open, real title, spoken listed price and sign-off", () => {
  const code = `import importlib.util,json; s=importlib.util.spec_from_file_location('ep',${JSON.stringify(script)}); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); item=m.pick_items(json.loads(${JSON.stringify(JSON.stringify(storeFixture))}),[])[0]; print(json.dumps(m.item_script(item,'My Late Show')))`;
  const lines = py(code);
  assert.equal(lines.length, 4);
  assert.match(lines[0], /find|tonight/i);
  assert.match(lines[1], /Price: forty two dollars and fifty cents/);
  assert.match(lines[2], /Actual Vintage Radio/);
  assert.match(lines.at(-1), /Good night/);
  assert.ok(lines.every((line) => line.split(/\s+/).length < 12));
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

test("lessons drive scripts; episode log captures scripts, lengths, total runtime and early price timing", () => {
  const code = `import importlib.util,json,tempfile,pathlib; s=importlib.util.spec_from_file_location('ep',${JSON.stringify(script)}); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); item={'title':'Actual Vintage Radio','price':42.5,'images':[{'image_url':'https://images.example/radio.jpg'},{'image_url':'https://images.example/radio-side.jpg'}]}; d=pathlib.Path(tempfile.mkdtemp()); lessons=d/'lessons.json'; lessons.write_text(json.dumps({'priorities':['lines under 12 words'],'ratings':[]})); old=m.item_script(item,'Show',lessons); lessons.write_text(json.dumps({'priorities':['price said in the first 5 seconds of each item','lines under 12 words','hook line first'],'ratings':[]})); changed=m.item_script(item,'Show',lessons); log=m.episode_log([item],[changed],[8.25],10.75); print(json.dumps({'old':old,'changed':changed,'log':log}))`;
  const result = py(code);
  assert.notDeepEqual(result.old, result.changed);
  assert.match(result.changed[1], /^Price:/);
  assert.ok(result.changed.every((line) => line.split(/\s+/).length < 12));
  assert.equal(result.log.total_length_seconds, 10.75);
  assert.equal(result.log.items[0].length_seconds, 8.25);
  assert.deepEqual(result.log.items[0].line_word_counts, result.changed.map((line) => line.split(/\s+/).length));
  assert.ok(result.log.seconds_until_first_price < 5);
  assert.deepEqual(result.log.items[0].photos, ["https://images.example/radio.jpg", "https://images.example/radio-side.jpg"]);
});

test("rating 1-5 updates only the data-independent lessons file from the last episode log", () => {
  const code = `import importlib.util,json,tempfile,pathlib; s=importlib.util.spec_from_file_location('ep',${JSON.stringify(script)}); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); d=pathlib.Path(tempfile.mkdtemp()); log=d/'episode-log.json'; less=d/'lessons.json'; log.write_text(json.dumps({'total_length_seconds':88.2,'items':[{}, {}, {}]})); less.write_text(json.dumps({'priorities':m.DEFAULT_LESSONS['priorities'],'ratings':[]})); got=m.record_rating(5,log,less); print(json.dumps(got['ratings']))`;
  assert.deepEqual(py(code), [{ rating: 5, total_length_seconds: 88.2, item_count: 3 }]);
});
