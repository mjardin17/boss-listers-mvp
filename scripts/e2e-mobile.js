// Phone check of /research in a real (headless) Chrome with a phone-sized screen. Run AFTER `npm run build`:
//   node scripts/e2e-mobile.js            (starts `next start` on port 3055 itself; needs Google Chrome and ffmpeg)
// Not part of `npm test` (needs a browser). What it proves:
//   - the page links the research manifest, the manifest is valid and its icons exist at their stated sizes
//   - no sideways scrolling at 390px wide, tap targets at least 44px
//   - the live camera scanner reads a barcode from a fake camera feed (zxing path, and the BarcodeDetector path via a stub)
//   - the Take photo button opens the camera on a phone (capture attribute) and the photo goes to the photo lookup
// The sign-in is a made-up local value and the Amazon check API is answered by a canned result: nothing real is called.
const { chromium } = require("playwright-core");
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const sharp = require("sharp");

const ROOT = path.join(__dirname, "..");
const FIX = path.join(__dirname, "fixtures", "sas");
const PORT = 3055;
const BASE = `http://localhost:${PORT}`;
const OUT = process.env.E2E_OUT || fs.mkdtempSync(path.join(os.tmpdir(), "e2e-mobile-"));
fs.mkdirSync(OUT, { recursive: true });
const CHROME = process.env.CHROME || "/usr/bin/google-chrome";
const results = [];
const check = (name, ok, extra) => { results.push({ name, ok: !!ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  (" + extra + ")" : ""}`); };

async function waitUp(ms = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { try { const r = await fetch(BASE + "/login"); if (r.status < 500) return; } catch {} await new Promise((r) => setTimeout(r, 500)); }
  throw new Error("server did not start");
}

(async () => {
  // fake camera feed: the barcode on a desk, 3 seconds looped by Chrome
  const y4m = path.join(OUT, "camera.y4m");
  const ff = spawnSync("ffmpeg", ["-loglevel", "error", "-y", "-loop", "1", "-i", path.join(FIX, "barcode-on-desk-1280x720.png"), "-t", "3", "-r", "15", "-pix_fmt", "yuv420p", y4m]);
  if (ff.status !== 0) throw new Error("ffmpeg failed: " + String(ff.stderr));
  // canned Amazon check result (built offline from a saved page)
  const canned = path.join(OUT, "canned.json");
  const cli = spawnSync("node", [path.join(__dirname, "sas-lookup.js"), "--page", path.join(FIX, "product-fba-toy.html"), "--offers", path.join(FIX, "offers-mixed.html"), "--cost", "6.5", "--out", canned], { cwd: ROOT });
  if (cli.status !== 0) throw new Error("canned lookup failed: " + String(cli.stderr));
  const cannedJson = fs.readFileSync(canned, "utf8");

  const server = spawn(process.execPath, [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "start", "-p", String(PORT)], { cwd: ROOT, stdio: "ignore", detached: false });
  try {
    await waitUp();
    const browser = await chromium.launch({ executablePath: CHROME, headless: true, args: ["--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${y4m}`] });

    async function phone({ stubDetector } = {}) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130 Mobile Safari/537.36", permissions: ["camera"] });
      await ctx.addInitScript(() => { localStorage.setItem("boss_auth_session", JSON.stringify({ accessToken: "local-test-not-real", refreshToken: "x", expiresAt: Date.now() / 1000 + 3600 })); });
      if (stubDetector) await ctx.addInitScript(() => { let n = 0; window.BarcodeDetector = class { static async getSupportedFormats() { return ["ean_13", "upc_a", "code_128"]; } async detect() { n++; return n > 3 ? [{ rawValue: "036000291452" }] : []; } }; });
      const page = await ctx.newPage();
      const posts = [];
      await page.route("**/api/research/run", (r) => r.fulfill({ json: { ok: true, categories: [], run: null } }));
      await page.route("**/api/research/sas", async (r) => { posts.push(JSON.parse(r.request().postData() || "{}")); await r.fulfill({ status: 200, contentType: "application/json", body: cannedJson }); });
      return { ctx, page, posts };
    }

    // 1. install pieces
    {
      const { ctx, page } = await phone();
      await page.goto(BASE + "/research", { waitUntil: "networkidle" });
      const manifestHref = await page.getAttribute('link[rel="manifest"]', "href");
      check("page links the research manifest", manifestHref === "/manifest-research.json", manifestHref);
      const m = await (await fetch(BASE + manifestHref)).json();
      check("manifest is installable (name, standalone, start_url, 192 + 512 + maskable icons)", m.name && m.display === "standalone" && m.start_url.startsWith("/research") && ["192x192", "512x512"].every((z) => m.icons.some((i) => i.sizes === z && i.purpose === "any")) && m.icons.some((i) => i.purpose === "maskable"));
      let iconsOk = true;
      for (const i of m.icons) { const r = await fetch(BASE + i.src); const meta = await sharp(Buffer.from(await r.arrayBuffer())).metadata(); if (r.status !== 200 || `${meta.width}x${meta.height}` !== i.sizes) iconsOk = false; }
      check("every manifest icon loads at the size it claims", iconsOk);
      check("apple touch icon + theme colour set", (await page.getAttribute('link[rel="apple-touch-icon"]', "href")) === "/research-apple-touch.png" && !!(await page.$('meta[name="theme-color"]')));
      check("service worker registered", await page.evaluate(async () => { const r = await navigator.serviceWorker.getRegistration(); return !!r; }));
      const w = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      check("no sideways scrolling at 390px wide (empty page)", w.sw <= w.iw, `${w.sw} vs ${w.iw}`);
      const small = await page.evaluate(() => [...document.querySelectorAll(".sas-card button, .sas-card .pf-btn, .sas-card input:not([type=file])")].filter((e) => e.offsetParent).map((e) => ({ t: (e.textContent || e.placeholder || "").slice(0, 20), h: Math.round(e.getBoundingClientRect().height) })).filter((x) => x.h < 44));
      check("tap targets in the Amazon check are at least 44px tall", small.length === 0, small.map((x) => `${x.t}:${x.h}`).join(", "));
      const cap = await page.$$eval('input[type=file]', (els) => els.map((e) => ({ cap: e.getAttribute("capture"), acc: e.accept })));
      check("Take photo opens the rear camera (capture=environment)", cap.some((c) => c.cap === "environment" && c.acc === "image/*"));
      await page.screenshot({ path: path.join(OUT, "1-start.png"), fullPage: true });
      await ctx.close();
    }

    // 2. live scan, zxing path (headless Linux Chrome has no BarcodeDetector)
    for (const stub of [false, true]) {
      const { ctx, page, posts } = await phone({ stubDetector: stub });
      await page.goto(BASE + "/research", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Scan barcode" }).click();
      await page.waitForSelector(".bs-wrap");
      const t0 = Date.now();
      await page.waitForFunction(() => document.querySelector(".bs-wrap")?.getAttribute("data-engine"), null, { timeout: 15000 });
      const engine = await page.getAttribute(".bs-wrap", "data-engine");
      check(`scanner picks the ${stub ? "built-in BarcodeDetector" : "zxing fallback"}`, engine === (stub ? "BarcodeDetector" : "zxing"), engine);
      await page.screenshot({ path: path.join(OUT, `2-scanner-${stub ? "detector" : "zxing"}.png`) });
      try { await page.waitForFunction(() => !document.querySelector(".bs-wrap"), null, { timeout: 20000 }); } catch {}
      await page.waitForTimeout(500);
      const got = posts.find((p) => p.mode === "lookup");
      check(`live camera read the barcode (${stub ? "BarcodeDetector" : "zxing"}) and ran the lookup`, got && got.query === "036000291452", `${Date.now() - t0} ms`);
      await page.waitForSelector(".sas-tbl", { timeout: 10000 });
      const w2 = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      check(`no sideways scrolling with results showing${stub ? " (detector run)" : ""}`, w2.sw <= w2.iw, `${w2.sw} vs ${w2.iw}`);
      if (!stub) await page.screenshot({ path: path.join(OUT, "3-results.png"), fullPage: true });
      await ctx.close();
    }

    // 3. photo capture
    {
      const { ctx, page, posts } = await phone();
      await page.goto(BASE + "/research", { waitUntil: "networkidle" });
      const input = page.locator('input[capture="environment"]');
      await input.setInputFiles(path.join(FIX, "barcode-036000291452.png"));
      await page.waitForSelector(".sas-tbl", { timeout: 10000 });
      const got = posts.find((p) => p.mode === "photo");
      check("Take photo sends the picture to the photo lookup", got && typeof got.image === "string" && got.image.startsWith("data:image"));
      await ctx.close();
    }

    // 4. permission refused: clear message, typed number still works
    {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      await ctx.addInitScript(() => { localStorage.setItem("boss_auth_session", JSON.stringify({ accessToken: "local-test-not-real", refreshToken: "x", expiresAt: Date.now() / 1000 + 3600 })); navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error("denied"), { name: "NotAllowedError" })); });
      const page = await ctx.newPage(); const posts = [];
      await page.route("**/api/research/run", (r) => r.fulfill({ json: { ok: true, categories: [], run: null } }));
      await page.route("**/api/research/sas", async (r) => { posts.push(JSON.parse(r.request().postData() || "{}")); await r.fulfill({ status: 200, contentType: "application/json", body: cannedJson }); });
      await page.goto(BASE + "/research", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "Scan barcode" }).click();
      await page.waitForSelector(".bs-foot .err");
      check("camera refused: shows what to do instead", /permission/i.test(await page.textContent(".bs-foot .err")));
      await page.fill(".bs-row input", "036000291452"); await page.getByRole("button", { name: "Look up" }).click();
      await page.waitForSelector(".sas-tbl");
      check("camera refused: typing the number still works", posts.some((p) => p.mode === "lookup" && p.query === "036000291452"));
      await ctx.close();
    }
    await browser.close();
  } finally { server.kill(); }
  const bad = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - bad} passed, ${bad} failed. Screenshots in ${OUT}`);
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
