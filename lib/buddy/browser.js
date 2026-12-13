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
  "https://api.ebay.com/oauth/api_scope/sell.finance",
  "https://api.ebay.com/oauth/api_scope/sell.negotiation",
  "https://api.ebay.com/oauth/api_scope/sell.inventory",
  "https://api.ebay.com/oauth/api_scope/sell.account",
  "https://api.ebay.com/oauth/api_scope/sell.order",
  "https://api.ebay.com/oauth/api_scope/commerce.message",
  "https://api.ebay.com/oauth/api_scope/sell.analytics.readonly",
].join(" ");
const CALLBACK_PATH = "/channels/ebay-callback";
const HUMAN_PAGE = /sign[ -]?in|log[ -]?in|password|consent|authorize|permissions?|\bagree\b|payment|checkout|credit.?card|one.?time.?code|verification code/i;
const RESTRICTED_CONTROL = /\b(pay|buy|purchase|delete|remove|place order|submit order|complete order|checkout|agree|accept|authorize|allow|consent|payment)\b/i;
const SECRET_FIELD = /password|passcode|one.?time|otp|verification|security.?code|auth.?code|\bcode\b|cvv|cvc|card.?number|credit.?card/i;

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

function controlsFromPage(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll("button,a,input,textarea,select,[role=button]"))
    .filter((el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; })
    .slice(0, 100)
    .map((el, index) => {
      const label = el.getAttribute("aria-label") || el.innerText || el.getAttribute("placeholder") || el.getAttribute("name") || el.getAttribute("title") || "";
      return { index, role: el.getAttribute("role") || el.tagName.toLowerCase(), label: String(label).trim().replace(/\s+/g, " ").slice(0, 160), href: el.tagName === "A" ? el.href : "", inputType: el.type || "", name: el.getAttribute("name") || "", autocomplete: el.getAttribute("autocomplete") || "", disabled: Boolean(el.disabled) };
    }));
}

function gateReason({ url, title, body, controls }) {
  const input = controls.find((item) => SECRET_FIELD.test(`${item.inputType} ${item.name} ${item.autocomplete} ${item.label}`));
  if (input) return "This page asks for a password, one-time code, or payment detail.";
  if (isHumanGate(url, title, body)) return "This page needs sign-in, consent, approval, or payment from you.";
  return "";
}

function createBuddyBrowser({ launchPersistentContext, profileDir = PROFILE_DIR, now = () => new Date().toISOString(), env = process.env } = {}) {
  let context = null;
  let page = null;
  let flow = null;
  let events = [];
  let mode = "buddy";
  let busy = false;

  const log = (text) => { events = [...events, { at: now(), text: String(text).slice(0, 220) }].slice(-50); };
  function captureCallback(url) {
    if (!String(url || "").includes(CALLBACK_PATH)) return false;
    let parsed;
    try { parsed = new URL(url); } catch { return false; }
    if (parsed.pathname !== CALLBACK_PATH || !flow) return false;
    const code = parsed.searchParams.get("code"), state = parsed.searchParams.get("state");
    if (code && state === flow.state && flow.stage !== "callback") {
      flow.stage = "callback"; flow.callback = { code, state }; mode = "human";
      flow.message = "Your turn: eBay returned an authorization code. Buddy is handing it back to the signed-in BossListers tab to finish securely.";
      log("eBay returned to BossListers. The signed-in tab is securely finishing the connection.");
    } else if (code && state !== flow.state) {
      flow.stage = "paused"; mode = "human"; flow.message = "Your turn: the eBay return did not match this connection request. Nothing was saved.";
      log("Paused because eBay's return state did not match.");
    } else if (parsed.searchParams.has("error")) {
      flow.stage = "paused"; mode = "human"; flow.message = "Your turn: eBay could not authorize this connection. Review its message, then try again.";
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
    if (flow && ["opening", "running"].includes(flow.stage) && isHumanGate(url, title, body)) {
      pause("This page needs sign-in, consent, or approval from you.");
    }
  }
  function pause(message) {
    if (!flow) return;
    flow.stage = "paused"; flow.message = `Your turn: ${message}`; mode = "human";
    log(`Paused for you: ${message}`);
  }
  async function openContext(url, nextFlow, nextMode) {
    if (busy) throw new Error("Buddy's browser is already starting.");
    if (context) await stop();
    busy = true;
    try {
      const launch = launchPersistentContext || require("playwright").chromium.launchPersistentContext.bind(require("playwright").chromium);
      fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
      context = await launch(profileDir, { headless: true, viewport: { width: 1280, height: 800 } });
      page = context.pages()[0] || await context.newPage();
      flow = nextFlow; mode = nextMode; events = [];
      if (nextFlow.task === "reconnect-ebay" && typeof page.on === "function") {
        page.on("request", (request) => {
          try { if (request.isNavigationRequest() && request.frame() === page.mainFrame()) captureCallback(request.url()); } catch {}
        });
      }
      log(nextFlow.task === "reconnect-ebay" ? "Opening eBay's secure connect flow with BossListers' full permissions." : `Opening ${new URL(url).hostname} for your browser task.`);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60000 });
      await inspect();
      return snapshot();
    } catch (error) { await stop(); throw error; }
    finally { busy = false; }
  }
  async function start({ task, state, url }) {
    if (task !== "reconnect-ebay") throw new Error("That browser task is not supported.");
    const expected = buildEbayAuthorizeUrl({ state, env });
    if (url !== expected) throw new Error("The eBay authorization link did not match the approved connect flow.");
    return openContext(url, { task, state, stage: "opening", message: "Buddy is opening eBay's secure connect page. You stay in control of sign-in and approval.", callback: null }, "buddy");
  }
  async function beginTask({ task, url }) {
    if (typeof task !== "string" || !task.trim() || task.length > 1200) throw new Error("Give Buddy a short browser task first.");
    const safeUrl = assertPublicHttpsUrl(url);
    return openContext(safeUrl, { task: "browser-task", userTask: task.trim(), startUrl: safeUrl, stage: "running", message: "Buddy is working through your request. It will pause for sensitive steps.", result: "" }, "buddy");
  }
  function snapshot() {
    return {
      active: !!page && !!flow,
      mode, stage: flow?.stage || "idle", message: flow?.message || "Buddy's browser is ready.",
      task: flow?.userTask || (flow?.task === "reconnect-ebay" ? "Reconnect eBay" : ""),
      result: flow?.result || "", url: (() => { try { const u = new URL(page?.url?.() || ""); for (const key of ["code", "state", "error_description"]) if (u.searchParams.has(key)) u.searchParams.set(key, "[hidden]"); return u.toString(); } catch { return ""; } })(),
      title: "Buddy's browser", screenshot: null, log: events, callback: flow?.callback ? { code: flow.callback.code, state: flow.callback.state } : null,
    };
  }
  async function getSnapshot() {
    if (!page || !flow) return snapshot();
    await inspect();
    let screenshot = null;
    try { screenshot = (await page.screenshot({ type: "jpeg", quality: 55 })).toString("base64"); } catch {}
    return { ...snapshot(), screenshot };
  }
  async function readPage() {
    if (!page || !flow) throw new Error("Buddy's browser is not running.");
    await inspect();
    const [title, body, controls, screenshot] = await Promise.all([
      page.title().catch(() => ""),
      page.locator("body").innerText({ timeout: 1000 }).catch(() => ""),
      controlsFromPage(page).catch(() => []),
      page.screenshot({ type: "jpeg", quality: 55 }).then((data) => data.toString("base64")).catch(() => ""),
    ]);
    const evidence = { url: page.url(), title: String(title).slice(0, 200), body: String(body).slice(0, 4500), controls, screenshot };
    const reason = gateReason(evidence);
    if (reason && flow.task === "browser-task" && flow.stage === "running") pause(reason);
    return evidence;
  }
  async function agentAction(action) {
    if (!page || !flow || flow.task !== "browser-task" || flow.stage !== "running" || mode !== "buddy") throw new Error("Buddy does not currently have browser control.");
    const evidence = await readPage();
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
      const locator = page.locator("button,a,input,textarea,select,[role=button]").nth(index);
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
  return { start, beginTask, snapshot, getSnapshot, readPage, agentAction, click, type, setMode, pauseTask, addLog, setResult, complete, stop };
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
module.exports = { browser, createBuddyBrowser, buildEbayAuthorizeUrl, finishEbayReconnect, assertPublicHttpsUrl, gateReason, RESTRICTED_CONTROL, SECRET_FIELD, EBAY_SCOPES, isHumanGate };
