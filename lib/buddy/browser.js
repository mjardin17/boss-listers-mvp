"use strict";

// A single, persistent Buddy browser. The profile is local-only and ignored by git.
// Every browser operation is injectable so the safety and hand-off flow is testable
// without launching Chromium or reaching a live marketplace.
const path = require("node:path");
const fs = require("node:fs");
const net = require("node:net");
const PROFILE_DIR = path.join(process.cwd(), ".buddy-browser-profile");
const EBAY_SCOPES = [
  "https://api.ebay.com/oauth/api_scope/sell.fulfillment",
  "https://api.ebay.com/oauth/api_scope/sell.finances",
  "https://api.ebay.com/oauth/api_scope/sell.negotiation",
  "https://api.ebay.com/oauth/api_scope/sell.inventory",
  "https://api.ebay.com/oauth/api_scope/sell.account",
  "https://api.ebay.com/oauth/api_scope/sell.order",
  "https://api.ebay.com/oauth/api_scope/commerce.message",
  "https://api.ebay.com/oauth/api_scope/sell.analytics.readonly",
].join(" ");
const CALLBACK_PATH = "/channels/ebay-callback";
const HUMAN_PAGE = /sign[ -]?in|log[ -]?in|password|consent|authorize|permissions?|\bagree\b|payment|checkout|credit.?card|one.?time.?code|verification code|captcha|recaptcha|hcaptcha|i'?m not a robot|verify (that )?you'?re (a )?human|robot check|bot check/i;
const CAPTCHA_PAGE = /captcha|recaptcha|hcaptcha|i'?m not a robot|verify (that )?you'?re (a )?human|robot check|bot check/i;
const RESTRICTED_CONTROL = /\b(pay|buy|purchase|upgrade|upgrading|subscription|subscribe|delete|remove|merge|place order|submit order|complete order|checkout|agree|accept|authorize|allow|consent|payment|billing)\b/i;
const SECRET_FIELD = /password|passcode|one.?time|otp|verification|security.?code|auth.?code|\bcode\b|cvv|cvc|card.?number|credit.?card/i;
const VISIBLE_CONTROL_SELECTOR = "button:visible,a:visible,input:visible,textarea:visible,select:visible,[role=button]:visible,[contenteditable]:visible";

function assertPublicHttpsUrl(value) {
  let url;
  try { url = new URL(String(value || "")); } catch { throw new Error("Use a complete HTTPS website address."); }
  const host = url.hostname.toLowerCase();
  const ip = net.isIP(host);
  const ipv4 = ip === 4 ? host.split(".").map(Number) : [];
  const privateV4 = ip === 4 && (ipv4[0] === 10 || ipv4[0] === 127 || ipv4[0] === 0 || ipv4[0] === 169 && ipv4[1] === 254 || ipv4[0] === 192 && ipv4[1] === 168 || ipv4[0] === 172 && ipv4[1] >= 16 && ipv4[1] <= 31);
  if (url.protocol !== "https:" || url.username || url.password || !host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || privateV4 || ip === 6 && (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd"))) {
    throw new Error("Buddy can only open public HTTPS websites.");
  }
  if (url.port && url.port !== "443") throw new Error("Buddy only opens standard public HTTPS websites.");
  return url.toString();
}

function buildEbayAuthorizeUrl({ state, env = process.env }) {
  if (!/^[a-f\d-]{20,80}$/i.test(String(state || ""))) throw new Error("Invalid browser OAuth state.");
  const clientId = env.EBAY_CLIENT_ID || env.NEXT_PUBLIC_EBAY_CLIENT_ID;
  const runame = env.EBAY_RUNAME || env.NEXT_PUBLIC_EBAY_RUNAME;
  if (!clientId || !runame) throw new Error("eBay OAuth is not configured.");
  const query = new URLSearchParams({ client_id: clientId, redirect_uri: runame, response_type: "code", scope: EBAY_SCOPES, state: String(state) });
  return `https://auth.ebay.com/oauth2/authorize?${query.toString()}`;
}

function isHumanGate(url, title = "", body = "") {
  let hostname = "";
  try { hostname = new URL(url).hostname; } catch {}
  if (url.includes(CALLBACK_PATH)) return false;
  if (/auth\.ebay\.com$/i.test(hostname) && HUMAN_PAGE.test(`${title} ${body}`)) return true;
  return HUMAN_PAGE.test(`${title} ${body}`);
}

// A builder chat keeps its message box at the very end of a long page, so a
// builder tab reads far more controls and the newest text, not the oldest.
const MAX_PAGE_CONTROLS = 100;
const MAX_BUILDER_CONTROLS = 2000;
const BUILDER_BODY_HEAD = 1000;
const BUILDER_BODY_TAIL = 15000;

function builderBody(text) {
  const body = String(text || "");
  if (body.length <= BUILDER_BODY_HEAD + BUILDER_BODY_TAIL) return body;
  return `${body.slice(0, BUILDER_BODY_HEAD)}\n…\n${body.slice(-BUILDER_BODY_TAIL)}`;
}

function controlsFromPage(page, limit = MAX_PAGE_CONTROLS) {
  return page.evaluate((max) => Array.from(document.querySelectorAll("button,a,input,textarea,select,[role=button],[contenteditable]"))
    .filter((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; })
    .slice(0, max)
    .map((el, index) => {
      const placeholder = el.getAttribute("placeholder") || el.getAttribute("data-placeholder") || "";
      const label = el.getAttribute("aria-label") || placeholder || el.getAttribute("name") || el.getAttribute("title") || el.innerText || "";
      return { index, role: el.getAttribute("role") || el.tagName.toLowerCase(), label: String(label).trim().replace(/\s+/g, " ").slice(0, 160), href: el.tagName === "A" ? el.href : "", inputType: el.type || "", name: el.getAttribute("name") || "", autocomplete: el.getAttribute("autocomplete") || "", disabled: Boolean(el.disabled), tag: el.tagName.toLowerCase(), placeholder, contenteditable: el.getAttribute("contenteditable") === "true" };
    }), limit);
}

function gateReason({ url, title, body, controls }) {
  const input = controls.find((item) => SECRET_FIELD.test(`${item.inputType} ${item.name} ${item.autocomplete} ${item.label}`));
  if (input) return "This page asks for a password, one-time code, or payment detail.";
  const haystack = `${title} ${body} ${(controls || []).map((c) => `${c.label} ${c.name}`).join(" ")}`;
  if (CAPTCHA_PAGE.test(haystack)) return "This page has a robot check (CAPTCHA). Solve it yourself — Buddy never solves or bypasses robot checks.";
  if (isHumanGate(url, title, body)) return "This page needs sign-in, consent, approval, or payment from you.";
  return "";
}

// Screenshots of secret pages (password / one-time code / card fields) must
// never travel clear: Buddy-mode snapshots skip the picture entirely, and
// human-takeover snapshots carry sensitiveBlur so every client blurs it
// (Josh can still click through the blur to press Submit himself).
function screenshotSensitiveReason({ title = "", body = "", controls = [] } = {}) {
  const secret = (controls || []).find((item) =>
    item.inputType === "password" ||
    SECRET_FIELD.test(`${item.inputType} ${item.name} ${item.autocomplete} ${item.label}`));
  if (secret) return "This page asks for a password, code, or card detail, so Buddy hides or blurs its picture.";
  return "";
}

function createBuddyBrowser({ launchPersistentContext, profileDir = PROFILE_DIR, now = () => new Date().toISOString(), env = process.env } = {}) {
  let context = null;
  let page = null;
  let flow = null;
  let events = [];
  let mode = "buddy";
  let busy = false;
  // Key Station runner sets this while it drives: the 1s page polls call
  // inspect(), which must not pause mid-fill just because the body says
  // "sign in". The runner pauses deliberately at real gates instead.
  let inspectPauseSuppressed = false;
  // Builder tabs live in the SAME persistent profile as the rest of Buddy's
  // browser, so Josh signs in once and stays signed in. One tab per builder
  // chat: a builder tab is never reused for another page.
  const tabs = new Map();

  const log = (text) => { events = [...events, { at: now(), text: String(text).slice(0, 220) }].slice(-50); };
  function captureCallback(url) {
    let parsed;
    try { parsed = new URL(url); } catch { return false; }
    if (!flow) return false;
    // eBay's registered return, or a social OAuth callback when the Key
    // Station opened the authorize URL with its own state.
    const isEbayCallback = parsed.pathname === CALLBACK_PATH;
    const isSocialCallback = /^\/api\/oauth\/[^/]+\/callback$/.test(parsed.pathname) && !!flow.station?.state;
    if (!isEbayCallback && !isSocialCallback) return false;
    const expectedState = flow.station?.state || flow.state;
    const siteName = flow.station?.label || "eBay";
    const code = parsed.searchParams.get("code"), state = parsed.searchParams.get("state");
    if (code && state === expectedState && flow.stage !== "callback") {
      flow.stage = "callback"; flow.callback = { code, state }; mode = "human";
      flow.message = `Your turn: ${siteName} returned an authorization code. It goes straight to the secure finish — never shown in chat or logs.`;
      log(`${siteName} returned to BossListers. The secure finish is completing the connection.`);
    } else if (code && state !== expectedState) {
      flow.stage = "paused"; mode = "human"; flow.message = `Your turn: the ${siteName} return did not match this connection request. Nothing was saved.`;
      log("Paused because the OAuth return state did not match.");
    } else if (parsed.searchParams.has("error")) {
      flow.stage = "paused"; mode = "human"; flow.message = `Your turn: ${siteName} could not authorize this connection. Review its message, then try again.`;
      log("The site stopped the authorization flow.");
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
    if (flow && !inspectPauseSuppressed && ["opening", "running"].includes(flow.stage) && isHumanGate(url, title, body)) {
      pause("This page needs sign-in, consent, or approval from you.");
    }
  }
  function pause(message) {
    if (!flow) return;
    flow.stage = "paused"; flow.message = `Your turn: ${message}`; mode = "human";
    log(`Paused for you: ${message}`);
  }
  async function ensureContext() {
    if (context) return context;
    const launch = launchPersistentContext || require("playwright").chromium.launchPersistentContext.bind(require("playwright").chromium);
    fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
    context = await launch(profileDir, { headless: true, viewport: { width: 1280, height: 800 } });
    return context;
  }
  function isBuilderPage(candidate) {
    for (const tab of tabs.values()) if (tab.page === candidate) return true;
    return false;
  }
  // A normal browser task never takes over a builder tab, and a builder tab is
  // never reused for a different page.
  async function freePage() {
    const open = context.pages().filter((candidate) => !candidate.isClosed?.());
    const free = open.find((candidate) => !isBuilderPage(candidate));
    return free || context.newPage();
  }
  async function openContext(url, nextFlow, nextMode) {
    if (busy) throw new Error("Buddy's browser is already starting.");
    busy = true;
    try {
      const previous = page;
      await ensureContext();
      page = await freePage();
      flow = nextFlow; mode = nextMode; events = [];
      if ((nextFlow.task === "reconnect-ebay" || nextFlow.station) && typeof page.on === "function") {
        page.on("request", (request) => {
          try { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) captureCallback(request.url()); } catch {}
        });
      }
      if (previous && previous !== page && typeof previous.close === "function") await previous.close().catch(() => {});
      log(nextFlow.task === "reconnect-ebay" ? "Opening eBay's secure connect flow with BossListers' full permissions." : `Opening ${new URL(url).hostname} for your browser task.`);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
      await inspect();
      return snapshot();
    } catch (error) {
      // A failed task must not throw away Josh's signed-in builder tabs.
      if (tabs.size) {
        if (page && typeof page.close === "function") await page.close().catch(() => {});
        page = null; flow = null; mode = "buddy";
      } else await stop();
      throw error;
    }
    finally { busy = false; }
  }
  async function start({ task, state, url }) {
    if (task !== "reconnect-ebay") throw new Error("That browser task is not supported.");
    const expected = buildEbayAuthorizeUrl({ state, env });
    if (url !== expected) throw new Error("The eBay authorization link did not match the approved connect flow.");
    return openContext(url, { task, state, stage: "opening", message: "Buddy is opening eBay's secure connect page. You stay in control of sign-in and approval.", callback: null }, "buddy");
  }
  async function beginTask({ task, url, station = null }) {
    if (typeof task !== "string" || !task.trim() || task.length > 1200) throw new Error("Give Buddy a short browser task first.");
    const safeUrl = assertPublicHttpsUrl(url);
    return openContext(safeUrl, { task: "browser-task", userTask: task.trim(), startUrl: safeUrl, stage: "running", message: "Buddy is working through your request. It will pause for sensitive steps.", result: "", station: station && typeof station === "object" ? { state: String(station.state || ""), platform: String(station.platform || ""), label: String(station.label || "").slice(0, 60) } : null }, "buddy");
  }
  function snapshot() {
    return {
      active: !!page && !!flow,
      mode, stage: flow?.stage || "idle", message: flow?.message || "Buddy's browser is ready.",
      task: flow?.userTask || (flow?.task === "reconnect-ebay" ? "Reconnect eBay" : ""),
      result: flow?.result || "", url: (() => { try { const u = new URL(page?.url?.() || ""); for (const key of ["code", "state", "error_description"]) if (u.searchParams.has(key)) u.searchParams.set(key, "[hidden]"); return u.toString(); } catch { return ""; } })(),
      title: "Buddy's browser", screenshot: null, screenshotSkipped: false, sensitiveBlur: false, sensitive: false, log: events, callback: flow?.callback ? { code: flow.callback.code, state: flow.callback.state } : null,
      builderTabs: listBuilderTabs(),
    };
  }
  // ---- Builder tabs -------------------------------------------------------
  // One tab per saved builder chat. A builder tab keeps its own site, is
  // never handed to a normal browser task, and never shows another builder.
  function listBuilderTabs() {
    return [...tabs.values()].map((tab) => ({ id: tab.id, label: tab.label, url: tab.url, host: tab.host, createdAt: tab.createdAt, lastUsedAt: tab.lastUsedAt }));
  }
  function builderPage(tabId) {
    const tab = tabs.get(String(tabId || ""));
    if (!tab) throw new Error("That builder tab is not open.");
    if (tab.page.isClosed?.()) throw new Error("That builder tab was closed. Send the request again to reopen it.");
    return tab.page;
  }
  async function openBuilderTab({ id, url, label = "" } = {}) {
    const tabId = String(id || "").trim();
    if (!tabId) throw new Error("A builder tab needs a saved chat.");
    const safeUrl = assertPublicHttpsUrl(url);
    const host = new URL(safeUrl).host.toLowerCase();
    const existing = tabs.get(tabId);
    if (existing) {
      if (existing.host !== host) throw new Error("A builder tab stays on its own site.");
      if (existing.page.isClosed?.()) {
        tabs.delete(tabId);
      } else {
        if (existing.page.url() !== safeUrl) await existing.page.goto(safeUrl, { waitUntil: "domcontentloaded", timeout: 60000 }).catch(() => {});
        existing.url = existing.page.url();
        existing.lastUsedAt = now();
        log(`Reused the ${existing.label || "builder"} tab.`);
        return { id: tabId, url: existing.url, label: existing.label, reused: true };
      }
    }
    await ensureContext();
    const newPage = await context.newPage();
    const tab = { id: tabId, page: newPage, host, url: safeUrl, label: String(label || "").slice(0, 80), createdAt: now(), lastUsedAt: now() };
    tabs.set(tabId, tab);
    try {
      await newPage.goto(safeUrl, { waitUntil: "domcontentloaded", timeout: 60000 });
    } catch (error) {
      tabs.delete(tabId);
      if (typeof newPage.close === "function") await newPage.close().catch(() => {});
      throw error;
    }
    tab.url = newPage.url();
    log(`Opened the ${tab.label || "builder"} chat in its own tab.`);
    return { id: tabId, url: tab.url, label: tab.label, reused: false };
  }
  async function closeBuilderTab(tabId) {
    const tab = tabs.get(String(tabId || ""));
    if (!tab) return false;
    tabs.delete(String(tabId || ""));
    if (typeof tab.page.close === "function") await tab.page.close().catch(() => {});
    return true;
  }
  async function readBuilderTab(tabId) {
    const tab = tabs.get(String(tabId || ""));
    if (!tab) throw new Error("That builder tab is not open.");
    if (tab.page.isClosed?.()) throw new Error("That builder tab was closed. Send the request again to reopen it.");
    const [title, body, controls, screenshot] = await Promise.all([
      tab.page.title().catch(() => ""),
      tab.page.locator("body").innerText({ timeout: 1500 }).catch(() => ""),
      controlsFromPage(tab.page, MAX_BUILDER_CONTROLS).catch(() => []),
      tab.page.screenshot({ type: "jpeg", quality: 55 }).then((data) => data.toString("base64")).catch(() => ""),
    ]);
    // Builder tabs are Josh's own takeover windows; still flag secret pages
    // so clients blur the picture instead of showing it clear.
    const sensitiveReason = screenshotSensitiveReason({ title: String(title).slice(0, 200), body, controls });
    return { id: tab.id, label: tab.label, url: tab.page.url(), title: String(title).slice(0, 200), body: builderBody(body), controls, screenshot, sensitive: !!sensitiveReason, sensitiveBlur: !!sensitiveReason, ...(sensitiveReason ? { sensitiveReason } : {}) };
  }
  // These two methods are for Josh's explicit sign-in takeover only. The
  // typed value is neither logged nor saved; Buddy itself never uses them.
  async function builderClick(tabId, { x, y, width, height } = {}) {
    const target = builderPage(tabId);
    const bounds = target.viewportSize?.() || { width: 1280, height: 800 };
    const px = Math.round(Number(x) * bounds.width / Number(width || bounds.width));
    const py = Math.round(Number(y) * bounds.height / Number(height || bounds.height));
    if (![px, py].every(Number.isFinite) || px < 0 || py < 0 || px > bounds.width || py > bounds.height) throw new Error("Click was outside the builder window.");
    await target.mouse.click(px, py);
    await target.waitForTimeout?.(250);
    const tab = tabs.get(String(tabId)); if (tab) tab.lastUsedAt = now();
    return readBuilderTab(tabId);
  }
  async function builderType(tabId, text) {
    const target = builderPage(tabId);
    if (typeof text !== "string" || text.length > 2000) throw new Error("Text is too long.");
    await target.keyboard.insertText(text);
    const tab = tabs.get(String(tabId)); if (tab) tab.lastUsedAt = now();
    // Never log the typed value. Josh is in human takeover here.
    log("Josh typed into a builder tab while signing in.");
    return readBuilderTab(tabId);
  }
  async function readPageEvidence(withScreenshot = true) {
    const [title, body, controls, screenshot] = await Promise.all([
      page.title().catch(() => ""),
      page.locator("body").innerText({ timeout: 1000 }).catch(() => ""),
      controlsFromPage(page).catch(() => []),
      withScreenshot ? page.screenshot({ type: "jpeg", quality: 55 }).then((data) => data.toString("base64")).catch(() => "") : Promise.resolve(""),
    ]);
    const evidence = { url: page.url(), title: String(title).slice(0, 200), body: String(body).slice(0, 4500), controls, screenshot };
    evidence.sensitiveReason = screenshotSensitiveReason(evidence);
    evidence.sensitiveBlur = !!evidence.sensitiveReason;
    return evidence;
  }
  async function getSnapshot() {
    if (!page || !flow) return snapshot();
    await inspect();
    const evidence = await readPageEvidence().catch(() => null);
    const sensitiveReason = evidence?.sensitiveReason || "";
    let screenshot = null;
    // Secret pages: no clear picture while Buddy drives. In human takeover
    // Josh gets the blurred picture so he can click Submit himself.
    if (!sensitiveReason || mode === "human") {
      try { screenshot = (await page.screenshot({ type: "jpeg", quality: 55 })).toString("base64"); } catch {}
    }
    return {
      ...snapshot(),
      screenshot,
      screenshotSkipped: !!sensitiveReason && mode !== "human" && !screenshot,
      sensitiveBlur: !!sensitiveReason && mode === "human" && !!screenshot,
      sensitive: !!sensitiveReason,
      ...(sensitiveReason ? { sensitiveReason } : {}),
    };
  }
  async function readPage(options = {}) {
    if (!page || !flow) throw new Error("Buddy's browser is not running.");
    await inspect();
    const evidence = await readPageEvidence();
    const reason = gateReason(evidence);
    // pauseOnGate:false is for the Key Station runner only: it must be able
    // to inspect a password page to fill a VAULT password (fillVaultPassword)
    // and only then pause for whatever remains. Every other caller keeps
    // the original pause-on-gate behavior.
    if (reason && options.pauseOnGate !== false && flow.task === "browser-task" && flow.stage === "running") pause(reason);
    evidence.gateReason = reason;
    return evidence;
  }
  // The ONLY way a password enters the browser through Buddy: a value the
  // caller fetched from the encrypted vault (saved or newly generated).
  // It is typed solely into password boxes, never logged, never returned,
  // and never accepted from chat or a page. Josh's own typed passwords
  // never pass through here and are never captured.
  async function fillVaultPassword(password) {
    if (!page || !flow || flow.task !== "browser-task" || flow.stage !== "running" || mode !== "buddy") {
      throw new Error("Buddy does not currently have browser control for filling a vault password.");
    }
    if (typeof password !== "string" || !password) throw new Error("No vault password to fill.");
    const evidence = await readPage({ pauseOnGate: false });
    const targets = evidence.controls.filter((item) =>
      item.inputType === "password" ||
      /new-password|current-password/i.test(`${item.autocomplete || ""}`));
    if (!targets.length) throw new Error("This page has no password box to fill.");
    for (const target of targets) {
      await page.locator(VISIBLE_CONTROL_SELECTOR).nth(target.index).fill(password, { timeout: 4000 });
    }
    log("Filled the saved vault password into the password box. It is not shown or logged.");
    await page.waitForTimeout?.(250);
    return { filled: targets.length };
  }
  async function agentAction(action, options = {}) {
    if (!page || !flow || flow.task !== "browser-task" || flow.stage !== "running" || mode !== "buddy") throw new Error("Buddy does not currently have browser control.");
    // Key Station passes pauseOnGate:false so it can fill NON-secret fields
    // on a page that also has a password box, fill the vault password via
    // fillVaultPassword, and only then pause. Secret/restricted target
    // checks below still pause no matter what.
    const evidence = await readPage({ pauseOnGate: options.pauseOnGate === false ? false : true });
    if (flow.stage !== "running") return { paused: true, reason: flow.message };
    if (!action || typeof action !== "object") throw new Error("The browser step was not valid.");
    if (action.type === "done") {
      flow.stage = "done"; flow.result = String(action.summary || "Done.").slice(0, 500); flow.message = flow.result;
      log(`Finished: ${flow.result}`); return { done: true };
    }
    if (action.type === "need_human") { pause(String(action.reason || "This step needs you.").slice(0, 180)); return { paused: true, reason: flow.message }; }
    if (action.type === "click" || action.type === "type") {
      const index = Number(action.target);
      const target = Number.isInteger(index) ? evidence.controls[index] : null;
      if (!target || target.disabled) throw new Error("Buddy could not match that step to a visible control.");
      if (typeof action.expectedLabel !== "string" || action.expectedLabel !== target.label) throw new Error("The page changed after Buddy planned that click; it will inspect the screen again.");
      const description = `${target.label} ${target.name} ${target.href}`;
      if (RESTRICTED_CONTROL.test(description) || SECRET_FIELD.test(`${target.inputType} ${target.name} ${target.autocomplete} ${target.label}`)) {
        pause("This control may involve consent, a password, payment, purchase, or deletion. Please handle it yourself.");
        return { paused: true, reason: flow.message };
      }
      const locator = page.locator(VISIBLE_CONTROL_SELECTOR).nth(index);
      if (action.type === "click") {
        if (!["button", "a", "input", "select", "textarea", "link", "checkbox", "radio", "menuitem"].includes(target.role)) throw new Error("That control cannot be clicked safely.");
        if (target.href) assertPublicHttpsUrl(target.href);
        await locator.click({ timeout: 4000 });
        log(`Clicked ${target.label ? `“${target.label.slice(0, 70)}”` : "a page control"}.`);
      } else {
        if (!/^(text|search|textarea)$/.test(target.inputType || target.role === "textarea" && "textarea")) throw new Error("Buddy only types into ordinary text or search boxes.");
        const text = String(action.text || "").slice(0, 500);
        if (!text.trim() || /(?:\d[ -]?){13,19}/.test(text) || /^\d{4,8}$/.test(text.trim()) || /\b(?:password|passcode|one.?time code|verification code|cvv|cvc)\b/i.test(text)) throw new Error("Buddy will not type a possible password, code, or card number.");
        await locator.fill(text, { timeout: 4000 });
        log(`Typed a short search or form entry into ${target.label ? `“${target.label.slice(0, 60)}”` : "a text field"}. Text is not logged.`);
      }
    } else if (action.type === "scroll") {
      const direction = action.direction === "up" ? -1 : 1;
      await page.mouse.wheel(0, direction * 560);
      log(`Scrolled ${direction < 0 ? "up" : "down"}.`);
    } else if (action.type === "navigate") {
      const url = assertPublicHttpsUrl(action.url);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
      log(`Opened ${new URL(url).hostname}.`);
    } else if (action.type === "wait") {
      await page.waitForTimeout(Math.min(2500, Math.max(250, Number(action.ms) || 700)));
      log("Waited for the page to settle.");
    } else throw new Error("Buddy cannot perform that browser action.");
    await page.waitForTimeout(350);
    await inspect();
    return { paused: flow.stage === "paused", stage: flow.stage };
  }
  async function click({ x, y, width, height }) {
    if (!page || !flow) throw new Error("Buddy's browser is not running.");
    if (mode !== "human") throw new Error("Take over the browser before clicking.");
    const bounds = page.viewportSize?.() || { width: 1280, height: 800 };
    const px = Math.round(Number(x) * bounds.width / Number(width || bounds.width)), py = Math.round(Number(y) * bounds.height / Number(height || bounds.height));
    if (![px, py].every(Number.isFinite) || px < 0 || py < 0 || px > bounds.width || py > bounds.height) throw new Error("Click was outside the browser window.");
    await page.mouse.click(px, py); log("You clicked in the browser."); await page.waitForTimeout?.(300); await inspect(); return getSnapshot();
  }
  async function type(text) {
    if (!page || !flow) throw new Error("Buddy's browser is not running.");
    if (mode !== "human") throw new Error("Take over the browser before typing.");
    if (typeof text !== "string" || text.length > 2000) throw new Error("Text is too long.");
    await page.keyboard.insertText(text); log("You typed into the browser."); await inspect(); return getSnapshot();
  }
  async function setMode(next) {
    if (!page || !flow) throw new Error("Buddy's browser is not running.");
    if (next !== "human" && next !== "buddy") throw new Error("Invalid browser control mode.");
    mode = next; log(next === "human" ? "You took over the browser." : "You gave control back to Buddy.");
    if (next === "human" && flow.task === "browser-task" && flow.stage === "running") {
      flow.stage = "paused";
      flow.message = "Your turn: you have browser control. Give it back to Buddy when you are ready.";
    }
    if (next === "buddy" && flow.stage === "paused" && flow.task === "browser-task") {
      flow.stage = "running"; flow.message = "Buddy is checking the page again before taking another step.";
    } else if (next === "buddy" && flow.stage === "paused") {
      flow.stage = "waiting"; flow.message = "Buddy is watching for eBay to return. It will not click approval, buy, pay, delete, or type credentials.";
    }
    await inspect(); return getSnapshot();
  }
  async function complete(ok) {
    if (!flow || flow.stage !== "callback" || !flow.callback) throw new Error("There is no verified eBay callback to complete.");
    if (!ok) throw new Error("The eBay connection check did not pass.");
    flow.stage = "done"; flow.message = "eBay is connected and its live account check passed. Buddy cleared the reconnect item.";
    log("The signed-in BossListers tab saved the eBay connection and verified it."); await stop({ keepFlow: true }); return snapshot();
  }
  async function stop({ keepFlow = false } = {}) {
    // Closing/cancelling a normal Buddy browser task must not close Josh's
    // saved builder tabs. Keep the persistent context alive while any builder
    // tab is open; only shut it down when the last builder tab is closed.
    if (tabs.size) {
      const active = page;
      page = null;
      if (active && !isBuilderPage(active) && typeof active.close === "function") await active.close().catch(() => {});
      if (!keepFlow) { flow = null; events = []; mode = "buddy"; }
      return;
    }
    const old = context; context = null; page = null;
    if (old) await old.close().catch(() => {});
    if (!keepFlow) { flow = null; events = []; mode = "buddy"; }
  }
  function addLog(text) { log(String(text || "").slice(0, 180)); }
  function pauseTask(reason) { pause(String(reason || "This step needs you.").slice(0, 180)); return snapshot(); }
  function setResult({ result, stage = "done", message } = {}) {
    if (!flow) throw new Error("Buddy's browser task is not running.");
    flow.result = String(result || "").slice(0, 1000); flow.stage = stage;
    flow.message = String(message || flow.result || "Done.").slice(0, 300); log(flow.stage === "done" ? `Finished: ${flow.message}` : flow.message);
    return snapshot();
  }
  function setInspectPauseSuppressed(value) { inspectPauseSuppressed = value === true; }
  return { start, beginTask, snapshot, getSnapshot, readPage, agentAction, fillVaultPassword, click, type, setMode, pauseTask, addLog, setResult, complete, stop, ensureContext, setInspectPauseSuppressed, openBuilderTab, closeBuilderTab, listBuilderTabs, readBuilderTab, builderPage, builderClick, builderType };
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
module.exports = { browser, createBuddyBrowser, buildEbayAuthorizeUrl, finishEbayReconnect, assertPublicHttpsUrl, gateReason, screenshotSensitiveReason, CAPTCHA_PAGE, RESTRICTED_CONTROL, SECRET_FIELD, EBAY_SCOPES, isHumanGate };
