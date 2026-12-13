"use strict";

// A single, persistent Buddy browser. The profile is local-only and ignored by git.
// Every browser operation is injectable so the safety and hand-off flow is testable
// without launching Chromium or reaching a live marketplace.
const path = require("node:path");
const fs = require("node:fs");
const PROFILE_DIR = path.join(process.cwd(), ".buddy-browser-profile");
const EBAY_SCOPES = [
  "https://api.ebay.com/oauth/api_scope/sell.fulfillment",
  "https://api.ebay.com/oauth/api_scope/sell.inventory",
  "https://api.ebay.com/oauth/api_scope/sell.account",
  "https://api.ebay.com/oauth/api_scope/sell.order",
  "https://api.ebay.com/oauth/api_scope/commerce.message",
  "https://api.ebay.com/oauth/api_scope/sell.analytics.readonly",
].join(" ");
const CALLBACK_PATH = "/channels/ebay-callback";
const HUMAN_PAGE = /sign[ -]?in|log[ -]?in|password|consent|authorize|permissions?|\bagree\b|payment|checkout|credit.?card|one.?time.?code|verification code/i;

function buildEbayAuthorizeUrl({ state, env = process.env }) {
  if (!/^[a-f\d-]{20,80}$/i.test(String(state || ""))) throw new Error("Invalid browser OAuth state.");
  const clientId = env.EBAY_CLIENT_ID || env.NEXT_PUBLIC_EBAY_CLIENT_ID;
  const runame = env.EBAY_RUNAME || env.NEXT_PUBLIC_EBAY_RUNAME;
  if (!clientId || !runame) throw new Error("eBay OAuth is not configured.");
  const query = new URLSearchParams({
    client_id: clientId,
    redirect_uri: runame,
    response_type: "code",
    scope: EBAY_SCOPES,
    state: String(state),
  });
  return `https://auth.ebay.com/oauth2/authorize?${query.toString()}`;
}

function isHumanGate(url, title = "", body = "") {
  let hostname = "";
  try { hostname = new URL(url).hostname; } catch {}
  if (url.includes(CALLBACK_PATH)) return false;
  if (/auth\.ebay\.com$/i.test(hostname) && HUMAN_PAGE.test(`${title} ${body}`)) return true;
  return HUMAN_PAGE.test(`${title} ${body}`);
}

function createBuddyBrowser({ launchPersistentContext, profileDir = PROFILE_DIR, now = () => new Date().toISOString(), env = process.env } = {}) {
  let context = null;
  let page = null;
  let flow = null;
  let events = [];
  let mode = "buddy";
  let busy = false;

  const log = (text) => {
    events = [...events, { at: now(), text: String(text).slice(0, 220) }].slice(-40);
  };

  function captureCallback(url) {
    if (!String(url || "").includes(CALLBACK_PATH)) return false;
    let parsed;
    try { parsed = new URL(url); } catch { return false; }
    if (parsed.pathname !== CALLBACK_PATH || !flow) return false;
    const code = parsed.searchParams.get("code");
    const state = parsed.searchParams.get("state");
    if (code && state === flow.state && flow.stage !== "callback") {
      flow.stage = "callback";
      flow.callback = { code, state };
      mode = "human";
      flow.message = "Your turn: eBay returned an authorization code. Buddy is handing it back to the signed-in BossListers tab to finish securely.";
      log("eBay sent the browser back to BossListers. Finishing the connection in your signed-in tab.");
    } else if (code && state !== flow.state) {
      flow.stage = "paused";
      mode = "human";
      flow.message = "Your turn: the eBay return did not match this connection request. Nothing was saved.";
      log("Paused because the eBay return state did not match.");
    } else if (parsed.searchParams.has("error")) {
      flow.stage = "paused";
      mode = "human";
      flow.message = "Your turn: eBay could not authorize this connection. Review the eBay message, then try again.";
      log("eBay stopped the authorization flow.");
    }
    return true;
  }

  async function inspect() {
    if (!page || page.isClosed?.()) return;
    const url = page.url();
    if (captureCallback(url)) return;
    const title = await page.title().catch(() => "");
    let body = "";
    try { body = (await page.locator("body").innerText({ timeout: 500 }).catch(() => "")).slice(0, 2500); } catch {}
    if (url.includes(CALLBACK_PATH)) return;
    if (isHumanGate(url, title, body) && flow && flow.stage === "opening") {
      flow.stage = "paused";
      mode = "human";
      flow.message = "Your turn: eBay needs you to sign in or review the permission request. Buddy will not enter credentials or approve it for you.";
      log("Paused at a sign-in, consent, or approval step for you.");
    }
  }

  async function start({ task, state, url }) {
    if (task !== "reconnect-ebay") throw new Error("That browser task is not supported.");
    const expected = buildEbayAuthorizeUrl({ state, env });
    if (url !== expected) throw new Error("The eBay authorization link did not match the approved connect flow.");
    if (busy) throw new Error("Buddy's browser is already starting.");
    if (context) await stop();
    busy = true;
    try {
      const launch = launchPersistentContext || require("playwright").chromium.launchPersistentContext.bind(require("playwright").chromium);
      fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
      context = await launch(profileDir, { headless: true, viewport: { width: 1280, height: 800 } });
      page = context.pages()[0] || await context.newPage();
      flow = { task, state, stage: "opening", message: "Buddy is opening eBay's existing secure connection page. You stay in control of sign-in and approval.", callback: null };
      mode = "buddy";
      events = [];
      if (typeof page.on === "function") {
        page.on("request", (request) => {
          try {
            if (request.isNavigationRequest() && request.frame() === page.mainFrame()) captureCallback(request.url());
          } catch { /* A closed frame is handled by the ordinary snapshot path. */ }
        });
      }
      log("Opening eBay's secure connection page with the existing full BossListers permissions.");
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
      await inspect();
      return snapshot();
    } catch (error) {
      await stop();
      throw error;
    } finally { busy = false; }
  }

  function snapshot() {
    return {
      active: !!page && !!flow,
      mode,
      stage: flow?.stage || "idle",
      message: flow?.message || "Buddy's browser is ready.",
      url: (() => { try { const u = new URL(page?.url?.() || ""); for (const key of ["code", "state", "error_description"]) if (u.searchParams.has(key)) u.searchParams.set(key, "[hidden]"); return u.toString(); } catch { return ""; } })(),
      title: "Buddy's browser",
      screenshot: null,
      log: events,
      callback: flow?.callback ? { code: flow.callback.code, state: flow.callback.state } : null,
    };
  }

  async function getSnapshot() {
    if (!page || !flow) return snapshot();
    await inspect();
    let screenshot = null;
    try { screenshot = (await page.screenshot({ type: "jpeg", quality: 55 })).toString("base64"); } catch {}
    return { ...snapshot(), screenshot };
  }

  async function click({ x, y, width, height }) {
    if (!page || !flow) throw new Error("Buddy's browser is not running.");
    if (mode !== "human") throw new Error("Take over the browser before clicking.");
    const bounds = page.viewportSize?.() || { width: 1280, height: 800 };
    const px = Math.round(Number(x) * bounds.width / Number(width || bounds.width));
    const py = Math.round(Number(y) * bounds.height / Number(height || bounds.height));
    if (![px, py].every(Number.isFinite) || px < 0 || py < 0 || px > bounds.width || py > bounds.height) throw new Error("Click was outside the browser window.");
    // Clicks during human takeover are explicitly Josh's actions (including eBay's Agree button).
    await page.mouse.click(px, py);
    log("You clicked in the browser.");
    await page.waitForTimeout?.(300);
    await inspect();
    return getSnapshot();
  }

  async function type(text) {
    if (!page || !flow) throw new Error("Buddy's browser is not running.");
    if (mode !== "human") throw new Error("Take over the browser before typing.");
    if (typeof text !== "string" || text.length > 2000) throw new Error("Text is too long.");
    // This endpoint only accepts keystrokes after the human explicitly takes over.
    // Buddy has no method that writes into a field, and never receives secrets.
    await page.keyboard.insertText(text);
    log("You typed into the browser.");
    await inspect();
    return getSnapshot();
  }

  async function setMode(next) {
    if (!page || !flow) throw new Error("Buddy's browser is not running.");
    if (next !== "human" && next !== "buddy") throw new Error("Invalid browser control mode.");
    mode = next;
    log(next === "human" ? "You took over the browser." : "You gave browser control back to Buddy. Buddy will only observe and wait for the eBay callback.");
    if (next === "buddy" && flow.stage === "paused") {
      flow.stage = "waiting";
      flow.message = "Buddy is watching for eBay to return to BossListers. It will not click approval, buy, pay, delete, or type credentials.";
    }
    await inspect();
    return getSnapshot();
  }

  async function complete(ok) {
    if (!flow || flow.stage !== "callback" || !flow.callback) throw new Error("There is no verified eBay callback to complete.");
    if (!ok) throw new Error("The eBay connection check did not pass.");
    flow.stage = "done";
    flow.message = "eBay is connected and its live account check passed. Buddy cleared the reconnect item.";
    log("The signed-in BossListers tab saved the eBay connection and verified it.");
    await stop({ keepFlow: true });
    return snapshot();
  }

  async function stop({ keepFlow = false } = {}) {
    const old = context;
    context = null; page = null;
    if (old) await old.close().catch(() => {});
    if (!keepFlow) { flow = null; events = []; mode = "buddy"; }
  }

  return { start, snapshot, getSnapshot, click, type, setMode, complete, stop };
}

async function finishEbayReconnect({ browser, state, tenantId, probe, persist }) {
  const callback = browser.snapshot().callback;
  if (!callback || callback.state !== state) throw new Error("The eBay callback did not match this browser session.");
  const check = await probe(tenantId);
  if (check?.status !== "connected") throw new Error("eBay returned, but the live account check did not pass. Check the connection and retry.");
  await persist({ id: "ebay", label: "eBay", status: "ok", checked_at: new Date().toISOString(), detail: "ok" });
  const result = await browser.complete(true);
  return { result, check };
}

const browser = createBuddyBrowser();
module.exports = { browser, createBuddyBrowser, buildEbayAuthorizeUrl, finishEbayReconnect, EBAY_SCOPES, isHumanGate };
