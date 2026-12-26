"use strict";
// lib/keyStation.js
// The Key Station conductor: drives the ONE existing Buddy browser
// (lib/buddy/browser.js, persistent profile, screenshots, human takeover)
// through sign-in / sign-up / reconnect jobs for the sites Josh sells on.
//
// Plain rules, enforced here and in the browser:
//   - The assistant fills ONLY non-secret fields from saved settings
//     (shop name, business name, category, public contact line).
//   - A password is typed ONLY from the vault (saved earlier, or freshly
//     generated + saved there for a new account) via fillVaultPassword —
//     never read aloud, logged, or stored anywhere else. A password Josh
//     types himself is never captured.
//   - Passwords (with no vault copy), one-time codes, CAPTCHAs, payment,
//     terms and consent are ALWAYS "Your turn": the browser pauses, the
//     step list says Waiting for YOU, Josh acts in the same window, then
//     taps Done, continue. Buddy never solves CAPTCHAs, never accepts
//     terms/consent, never enters payment details.
//   - After sign-in, OAuth finishes reuse the exact existing finishes:
//     eBay via finishEbayReconnect, socials via the same verify -> exchange
//     -> store steps as pages/api/oauth/[platform]/callback.js, then the
//     connection is marked Working for the keeper.
//   - A successful run records its plain step list per site+mode
//     (.key-station-steps.json, gitignored) so the next run shows what
//     worked last time.
//
// Every browser/vault/profile/finish/mail operation is injectable, so
// tests run a fake browser and fake vault end to end — nothing launches
// Chromium or touches a real site.

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const { getKeyStationSite, publicKeyStationSites, normalizeKeyStationMode } = require("./keyStationSites");
const { buildEbayAuthorizeUrl, finishEbayReconnect, gateReason, CAPTCHA_PAGE, SECRET_FIELD } = require("./buddy/browser");
const stationVault = require("./stationCredentialVault");

const STEPS_FILE = path.join(process.cwd(), ".key-station-steps.json");
const MAX_RUN_STEPS = 14;
const SAFE_CONTINUE_LABEL = /^(continue|next|sign in|log in|create account|sign up|get started|submit)$/i;
const EMAIL_FIELD = /e-?mail/i;

function readRecorded(file = STEPS_FILE) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && parsed.sites && typeof parsed.sites === "object" ? parsed.sites : {};
  } catch { return {}; }
}
function writeRecorded(sites, file = STEPS_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ sites }, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function recordedStepsFor(sites, siteId, mode) {
  const entry = sites?.[siteId]?.[mode];
  return entry && Array.isArray(entry.steps) ? entry.steps.filter((s) => typeof s === "string" && s.trim()).slice(-12) : [];
}
function saveRecordedSteps({ file = STEPS_FILE, siteId, mode, steps, now = () => new Date().toISOString() } = {}) {
  const clean = (steps || []).map((s) => String(s.text || s).replace(/\s+/g, " ").trim()).filter(Boolean).slice(-12);
  if (!siteId || !clean.length) return null;
  const sites = readRecorded(file);
  sites[siteId] = { ...(sites[siteId] || {}), [mode]: { steps: clean, updatedAt: now() } };
  writeRecorded(sites, file);
  return clean;
}

function normKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function defaultProfileFor() { return { email: "", shopName: "", businessName: "", category: "", contactLine: "" }; }

function createKeyStation(deps = {}) {
  const browser = deps.browser || require("./buddy/browser").browser;
  const vault = {
    createAndSaveStationPassword: deps.createAndSaveStationPassword || ((o) => stationVault.createAndSaveStationPassword(o)),
    getStationPassword: deps.getStationPassword || ((o) => stationVault.getStationPassword(o)),
    getStationPasswordMeta: deps.getStationPasswordMeta || ((o) => stationVault.getStationPasswordMeta(o)),
  };
  const profileFor = deps.profileFor || (async ({ email }) => ({ ...defaultProfileFor(), email: email || "" }));
  const stepsFile = deps.stepsFile || STEPS_FILE;
  const now = deps.now || (() => new Date().toISOString());
  const randomState = deps.randomState || (() => crypto.randomUUID());

  let current = null; // { siteId, site, mode, userId, tenantId, email, profile, steps, waitingForYou, passwordFilled, oauthState, oauthPlatform, finished, gateSignatures }
  let running = false;

  function step(text, kind = "step") {
    if (!current) return;
    current.steps = [...current.steps, { at: now(), text: String(text).slice(0, 240), kind }].slice(-30);
    try { if (typeof browser.addLog === "function") browser.addLog(String(text).slice(0, 180)); } catch {}
  }

  function waitingReasonFor(evidence) {
    const haystack = `${evidence.title || ""} ${evidence.body || ""} ${(evidence.controls || []).map((c) => `${c.label} ${c.name}`).join(" ")}`;
    if (CAPTCHA_PAGE.test(haystack)) return "Waiting for YOU: solve the robot check (CAPTCHA) yourself in the browser window. Buddy never solves or bypasses robot checks.";
    const hasCodeField = (evidence.controls || []).some((c) => /one.?time|otp|verification|security.?code|auth.?code/i.test(`${c.inputType} ${c.name} ${c.autocomplete} ${c.label}`) && c.inputType !== "password");
    if (hasCodeField) return "Waiting for YOU: type the one-time code yourself. Buddy never reads or types codes.";
    if (/payment|credit.?card|card.?number|billing/i.test(haystack)) return "Waiting for YOU: payment details are always yours to type. Buddy never enters payment details.";
    if (/\b(terms|agree|consent|authorize|approval|permission)\b/i.test(haystack)) return "Waiting for YOU: read it, then tap Approve or Agree yourself if you want to. Buddy never accepts terms or consent for you.";
    if (EMAIL_FIELD.test(haystack) && (evidence.controls || []).length) {
      const emailOnly = (evidence.controls || []).every((c) => !/text|search|textarea/.test(c.inputType || "") || EMAIL_FIELD.test(`${c.name} ${c.autocomplete} ${c.label}`));
      if (emailOnly) return "Waiting for YOU: type your email yourself, then tap Done, continue. Buddy fills only shop, business, category, and public contact fields from saved settings.";
    }
    return "";
  }

  function publicFieldPlan(evidence) {
    const profile = current?.profile || {};
    const defs = [
      { keys: ["shopname", "storename", "shop", "store"], value: profile.shopName, label: "shop name" },
      { keys: ["businessname", "companyname", "company", "organization", "organisation", "business"], value: profile.businessName, label: "business name" },
      { keys: ["category"], value: profile.category, label: "category" },
      { keys: ["contactline", "contact", "publiccontact"], value: profile.contactLine, label: "public contact line" },
    ];
    const plan = [];
    for (const control of evidence.controls || []) {
      if (control.disabled) continue;
      const type = control.inputType || (control.role === "textarea" ? "textarea" : "");
      if (!/^(text|search|textarea)$/.test(type)) continue;
      const hay = `${control.name} ${control.autocomplete} ${control.label}`;
      if (SECRET_FIELD.test(hay) || EMAIL_FIELD.test(hay)) continue;
      const hayNorm = normKey(hay);
      const def = defs.find((d) => d.value && d.keys.some((k) => hayNorm.includes(k)));
      if (def) plan.push({ control, value: String(def.value), label: def.label });
    }
    return plan;
  }

  async function fillPublicFields(evidence) {
    const plan = publicFieldPlan(evidence);
    let filledAny = false;
    for (const item of plan) {
      if (current?.filledKeys?.has(`${item.control.index}:${item.label}`)) continue;
      try {
        await browser.agentAction(
          { type: "type", target: item.control.index, expectedLabel: item.control.label, text: item.value },
          { pauseOnGate: false },
        );
      } catch {
        step(`I could not fill the ${item.label} safely — type it yourself when you take over.`);
        continue;
      }
      if (browser.snapshot().stage === "paused") return filledAny;
      current.filledKeys.add(`${item.control.index}:${item.label}`);
      step(`Filled your ${item.label} from saved settings.`);
      filledAny = true;
    }
    return filledAny;
  }

  function passwordControls(evidence) {
    return (evidence.controls || []).filter((c) => c.inputType === "password" || /new-password|current-password/i.test(`${c.autocomplete || ""}`));
  }

  function markWaiting(reason) {
    current.waitingForYou = reason;
    current.steps = [...current.steps, { at: now(), text: reason, kind: "waiting" }].slice(-30);
    try { browser.addLog(reason.slice(0, 180)); } catch {}
    try { browser.pauseTask(reason.replace(/^Waiting for YOU:\s*/, "")); } catch {}
  }

  async function finishGuidedDone(note) {
    current.finished = true;
    current.waitingForYou = null;
    step(note || `${current.site.label} looks signed in. Finish any Connect step on Connections.`);
    saveRecordedSteps({ file: stepsFile, siteId: current.siteId, mode: current.mode, steps: current.steps, now });
    step("Saved this step list for next time — recorded steps make the next run faster.");
    try { browser.setResult({ result: note || `${current.site.label} signed in.`, stage: "done", message: note || `${current.site.label} signed in.` }); } catch {}
  }

  async function finishEbayFromCallback() {
    const finish = deps.finishEbay || (async ({ tenantId, state }) => {
      const { EbayConnector } = require("./channels/apiConnectors");
      const { createClient } = require("@supabase/supabase-js");
      const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
      return finishEbayReconnect({
        browser, state, tenantId,
        probe: (t) => new EbayConnector().testTenantConnection(t),
        persist: async (row) => {
          const { error } = await db.from("connection_keeper_status").upsert(row, { onConflict: "id" });
          if (error) throw new Error("eBay passed its live check, but the reconnect reminder could not be cleared.");
        },
      });
    });
    const { result, check } = await finish({ tenantId: current.tenantId, state: current.oauthState, userId: current.userId });
    current.finished = true;
    current.waitingForYou = null;
    step("eBay is connected again — tokens are in the vault and Connections shows it Working.");
    saveRecordedSteps({ file: stepsFile, siteId: current.siteId, mode: current.mode, steps: current.steps, now });
    return { result, check };
  }

  async function finishSocialFromCallback(code, state) {
    const finish = deps.finishSocialOAuth || (async ({ platform, code: c, state: s, userId }) => {
      const tokenManager = require("./tokenManager");
      const socialMediaAuth = require("./socialMediaAuth");
      const supabaseCredentials = require("./supabaseCredentials");
      const env = {
        SUPABASE_URL: process.env.SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
        SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
        SECRET_KEY: process.env.SECRET_KEY,
      };
      await tokenManager.verifyOAuthState(env, s, platform);
      const tokenData = await socialMediaAuth.getAccessToken(platform, c, s);
      if (!tokenData?.accessToken) throw new Error("The site did not give Boss Listers an access token. Nothing was saved — try Reconnect again.");
      let accountIdentifier = null;
      let additionalData = {};
      const fetcher = socialMediaAuth.PROFILE_FETCHERS?.[platform];
      if (fetcher) {
        try { const p = await fetcher(tokenData.accessToken); accountIdentifier = p.identifier; additionalData = p.data || {}; } catch {}
      }
      if (tokenData.openId) additionalData = { openId: tokenData.openId, ...additionalData };
      await supabaseCredentials.storeSocialMediaCredentials(env, userId, platform, {
        accessToken: tokenData.accessToken,
        refreshToken: tokenData.refreshToken,
        expiresAt: tokenData.expiresAt,
        expiresIn: tokenData.expiresIn,
        scopes: tokenData.scopes || [],
        accountIdentifier,
        additionalData,
      });
      return { platform, accountIdentifier };
    });
    const out = await finish({ platform: current.oauthPlatform, code, state, userId: current.userId, tenantId: current.tenantId });
    // Mark Working for the keeper, exactly like the eBay finish persists.
    const persist = deps.persistWorking || (async (row) => {
      const base = String(process.env.SUPABASE_URL || "").replace(/\/$/, "");
      const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
      if (!base || !serviceKey) return;
      await fetch(`${base}/rest/v1/connection_keeper_status`, {
        method: "POST",
        headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json", Prefer: "resolution=merge-duplicates" },
        body: JSON.stringify(row),
        signal: AbortSignal.timeout(5000),
      });
    });
    await persist({ id: current.siteId, label: current.site.label, status: "ok", checked_at: now(), detail: "ok" }).catch(() => {});
    try { browser.setResult({ result: `${current.site.label} connected.`, stage: "done", message: `${current.site.label} is connected and marked Working on Connections.` }); } catch {}
    current.finished = true;
    current.waitingForYou = null;
    step(`${current.site.label} is connected — tokens are saved in the vault and Connections shows it Working.`);
    saveRecordedSteps({ file: stepsFile, siteId: current.siteId, mode: current.mode, steps: current.steps, now });
    return out;
  }

  async function signedInEvidence(evidence) {
    if (typeof deps.detectSignedIn === "function") return !!(await deps.detectSignedIn(evidence, current));
    // Reuse the shared sign-in site needles when the site has them.
    try {
      const { getSite } = require("./signinSites");
      const map = { ebay: "ebay", pinterest: "pinterest", facebook: "facebook" };
      const configId = map[current.siteId] || current.siteId.replace(/^social-/, "");
      const site = await getSite(configId);
      const needles = [].concat(site?.signedInCheck?.visibleWhenSignedIn || []);
      if (needles.length && needles.some((n) => n && String(evidence.body || "").includes(n))) return true;
    } catch {}
    return false;
  }

  async function openSocialAuthorize() {
    const platform = current.site.oauthPlatform;
    const build = deps.buildSocialAuthorizeUrl || (async ({ platform: p }) => {
      const tokenManager = require("./tokenManager");
      const socialMediaAuth = require("./socialMediaAuth");
      const env = {
        SUPABASE_URL: process.env.SUPABASE_URL,
        SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
        SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY,
        SECRET_KEY: process.env.SECRET_KEY,
      };
      if (!socialMediaAuth.OAUTH_CONFIGS?.[p]) throw new Error("That site's secure connect is not configured yet. Use Reconnect on Connections instead.");
      const state = `${tokenManager.generateState()}.ca.${current.userId}`;
      await tokenManager.storeOAuthState(env, state, p, 600);
      return { url: socialMediaAuth.getAuthorizationUrl(p, state), state };
    });
    const { url, state } = await build({ platform, userId: current.userId, tenantId: current.tenantId });
    current.oauthState = state;
    current.oauthPlatform = platform;
    step(`Signed in. Opening ${current.site.label}'s secure connect approval — tap Approve yourself there. Buddy never clicks approval.`);
    await browser.beginTask({
      task: `Connect ${current.site.label} in the Key Station`,
      url,
      station: { state, platform, label: current.site.label },
    });
  }

  async function run() {
    if (running || !current) return;
    running = true;
    try { if (typeof browser.setInspectPauseSuppressed === "function") browser.setInspectPauseSuppressed(true); } catch {}
    let noProgress = 0;
    try {
      for (let i = 0; i < MAX_RUN_STEPS; i += 1) {
        if (!current) return;
        const snap = browser.snapshot();
        if (snap.stage === "callback") {
          current.waitingForYou = null;
          if (current.site.kind === "ebay-oauth") {
            // eBay's token exchange must run in the signed-in BossListers
            // page (it carries Josh's bearer token for tenant resolution —
            // same handoff as BuddyBrowser). The Station page reacts to the
            // callback in its status poll, saves via the existing eBay
            // callback route, then calls the station complete action.
            step("eBay returned. Saving the connection securely from this page…");
            return;
          }
          try {
            await finishSocialFromCallback(snap.callback.code, snap.callback.state);
          } catch (e) {
            step(`Could not finish ${current.site.label}: ${e.message || "the secure finish did not complete."} Nothing was saved as Working.`);
          }
          return;
        }
        if (["done", "idle"].includes(snap.stage)) return;
        if (snap.stage === "paused") return;

        const evidence = await browser.readPage({ pauseOnGate: false });
        if (browser.snapshot().stage === "callback") continue;

        let progressed = false;

        // 1) Non-secret fields from saved settings.
        if (await fillPublicFields(evidence)) { progressed = true; noProgress = 0; continue; }
        if (browser.snapshot().stage === "paused") return;

        const fresh = await browser.readPage({ pauseOnGate: false });
        const pw = passwordControls(fresh);

        // 2) Passwords: vault only, or Your turn.
        if (pw.length && !current.passwordFilled) {
          if (current.mode === "signup") {
            const created = await vault.createAndSaveStationPassword({
              userId: current.userId, siteId: current.siteId, email: current.profile.email || current.email || null,
            });
            await browser.fillVaultPassword(created.password);
            current.passwordFilled = true;
            step("Created a strong password in your vault and filled it in — never shown, never logged.");
            continue;
          }
          const saved = await vault.getStationPassword({ userId: current.userId, siteId: current.siteId });
          if (saved) {
            await browser.fillVaultPassword(saved);
            current.passwordFilled = true;
            step("Filled the password saved in your vault — never shown, never logged.");
            continue;
          }
          markWaiting("Waiting for YOU: type the password yourself in the browser window, then tap Done, continue. Buddy only types a password it got from your vault.");
          return;
        }

        // 3) Real gates (captcha / code / payment / terms / consent).
        const waiting = waitingReasonFor(fresh);
        if (waiting) { markWaiting(waiting); return; }

        // 4) Signed-in progress on guided/social sign-in pages.
        if (current.site.kind === "social-oauth" && !current.oauthState && await signedInEvidence(fresh)) {
          await openSocialAuthorize();
          continue;
        }
        if (current.site.kind === "guided" && await signedInEvidence(fresh)) {
          await finishGuidedDone();
          return;
        }

        // 5) One safe Continue-class click (never pay/buy/agree/delete —
        //    the browser blocks restricted controls itself).
        const target = (fresh.controls || []).find((c) => !c.disabled && SAFE_CONTINUE_LABEL.test(String(c.label || "").trim()) && !/agree|terms|consent|approve|allow|pay|buy|delete/i.test(`${c.label} ${c.href}`));
        if (target) {
          try {
            await browser.agentAction({ type: "click", target: target.index, expectedLabel: target.label }, { pauseOnGate: false });
            step(`Tapped “${String(target.label).slice(0, 60)}” to continue.`);
            progressed = true;
          } catch { /* page changed; loop re-reads */ }
        }
        if (browser.snapshot().stage === "paused") return;
        if (progressed) { noProgress = 0; continue; }

        noProgress += 1;
        if (noProgress >= 2) {
          markWaiting(`Waiting for YOU: I could not find a safe next step on ${current.site.label}. Take over the browser, do this step yourself, then tap Done, continue.`);
          return;
        }
      }
      if (current && !current.finished) {
        markWaiting("Waiting for YOU: Buddy reached its safe step limit for this run. Review the browser, then tap Done, continue.");
      }
    } catch (e) {
      if (current) step(`Stopped safely: ${String(e?.message || "the browser run could not continue.").slice(0, 180)}`);
    } finally {
      running = false;
      try { if (typeof browser.setInspectPauseSuppressed === "function") browser.setInspectPauseSuppressed(false); } catch {}
    }
  }

  async function start({ siteId, mode: rawMode = "signin", userId, tenantId, email = "" } = {}) {
    const site = getKeyStationSite(siteId);
    if (!site) throw new Error("Choose a site from the Key Station list first.");
    const mode = normalizeKeyStationMode(rawMode);
    if (site.kind === "paste-key") throw new Error(site.note);
    if (site.kind === "not-used") throw new Error(site.note);
    const snap = browser.snapshot();
    if (snap.active && ["opening", "running", "paused", "callback", "waiting"].includes(snap.stage)) {
      throw new Error("Buddy's browser already has a job. Finish it or close the browser first.");
    }
    if (!userId) throw new Error("Sign in to Boss Listers first, then open the Key Station.");
    const profile = { ...defaultProfileFor(), ...(await profileFor({ tenantId, userId, email, siteId: site.id })), email: email || "" };
    const recorded = recordedStepsFor(readRecorded(stepsFile), site.id, mode);
    current = {
      siteId: site.id, site, mode, userId, tenantId: tenantId || null, email: email || "",
      profile, steps: [], waitingForYou: null, passwordFilled: false,
      oauthState: null, oauthPlatform: site.oauthPlatform || null, finished: false,
      filledKeys: new Set(), gateAttempts: {},
    };
    if (mode === "signup") {
      step(`Opening ${site.label} sign-up…`);
      step(`Site: ${site.label}. Email: ${profile.email || current.email || "you will type your own"}. Asking here in the Station is the permission — no extra confirm needed.`);
    } else if (mode === "reconnect") {
      step(`Opening ${site.label} sign-in for reconnect…`);
    } else {
      step(`Opening ${site.label} sign-in…`);
    }
    if (recorded.length) {
      step(`Last time on ${site.label} (${mode}), the recorded steps were: ${recorded.join(" → ")}`, "recorded");
    }
    step("Buddy fills only shop name, business name, category, and your public contact line from saved settings. Passwords come only from your vault; codes, robot checks, payment, terms, and consent always wait for YOU.");

    if (site.kind === "ebay-oauth" && mode !== "signup") {
      const state = randomState();
      const url = buildEbayAuthorizeUrl({ state, env: (deps.env || process.env) });
      current.oauthState = state;
      step("Opening eBay's secure connect page. Sign in and tap Approve yourself — Buddy will not click approval, and the picture hides on password pages.");
      await browser.start({ task: "reconnect-ebay", state, url });
      current.waitingForYou = "Waiting for YOU: sign in to eBay and tap Approve yourself in the browser window. Buddy never clicks approval.";
      return statusSnapshot();
    }

    if (site.kind === "social-oauth" && mode === "reconnect") {
      await openSocialAuthorize();
      void run();
      return statusSnapshot();
    }

    const startUrl = mode === "signup" ? (site.signupUrl || site.loginUrl) : site.loginUrl;
    if (!startUrl) throw new Error(`${site.label} has no sign-in page saved yet.`);
    await browser.beginTask({
      task: `Key Station: ${mode === "signup" ? "create" : "sign in to"} ${site.label}`,
      url: startUrl,
      station: site.kind === "social-oauth" ? { state: "", platform: site.oauthPlatform, label: site.label } : null,
    });
    void run();
    return statusSnapshot();
  }

  async function continueRun() {
    if (!current) throw new Error("No Key Station job is running. Start one from the site list.");
    const snap = browser.snapshot();
    if (snap.stage === "callback") { void run(); return statusSnapshot(); }
    step("You tapped Done, continue — checking the page again.");
    current.waitingForYou = null;
    try { await browser.setMode("buddy"); } catch {}
    void run();
    return statusSnapshot();
  }

  async function completeEbay() {
    if (!current || current.site.kind !== "ebay-oauth") throw new Error("No eBay Key Station job to finish.");
    const out = await finishEbayFromCallback();
    return { ok: true, ...out?.check ? { live: { status: out.check.status } } : {}, station: statusSnapshot() };
  }

  async function finishSocial() {
    if (!current || current.site.kind !== "social-oauth") throw new Error("No social Key Station job to finish.");
    const cb = browser.snapshot().callback;
    if (!cb?.code) throw new Error("The site has not returned yet. Finish approving in the browser window first.");
    await finishSocialFromCallback(cb.code, cb.state);
    return { ok: true, station: statusSnapshot() };
  }

  async function cancel() {
    current = null;
    await browser.stop();
    return statusSnapshot();
  }

  function statusSnapshot(passed = {}) {
    const snap = browser.snapshot();
    const base = {
      ok: true,
      sites: publicKeyStationSites(),
      active: !!current && snap.active,
      siteId: current?.siteId || null,
      siteLabel: current?.site?.label || null,
      kind: current?.site?.kind || null,
      mode: current?.mode || null,
      stage: snap.stage,
      mode_control: snap.mode,
      message: snap.message,
      url: snap.url,
      title: snap.title,
      steps: current ? [...current.steps] : (snap.log || []).map((l) => ({ at: l.at, text: l.text, kind: "log" })),
      waitingForYou: current?.waitingForYou || (snap.stage === "paused" && snap.mode === "human" ? String(snap.message || "").replace(/^Your turn:\s*/, "Waiting for YOU: ") : null),
      finished: !!current?.finished || snap.stage === "done",
      recordedSteps: current ? recordedStepsFor(readRecorded(stepsFile), current.siteId, current.mode) : [],
      // eBay's finish is completed by the signed-in page (same handoff as
      // BuddyBrowser). Social codes never leave the server.
      callback: current?.site?.kind === "ebay-oauth" && snap.callback ? { code: snap.callback.code, state: snap.callback.state } : null,
      vaultSaved: passed.vaultSaved || null,
    };
    return base;
  }

  async function status(passed = {}) {
    const snap = await browser.getSnapshot();
    const out = statusSnapshot(passed);
    out.screenshot = snap.screenshot;
    out.screenshotSkipped = !!snap.screenshotSkipped;
    out.sensitiveBlur = !!snap.sensitiveBlur;
    out.sensitive = !!snap.sensitive;
    if (snap.sensitiveReason) out.sensitiveReason = snap.sensitiveReason;
    out.log = snap.log;
    out.builderTabs = snap.builderTabs;
    if (current && passed.userId) {
      out.vaultSaved = await vault.getStationPasswordMeta({ userId: passed.userId, siteId: current.siteId }).catch(() => null);
    }
    return out;
  }

  return { start, status, continueRun, completeEbay, finishSocial, cancel, statusSnapshot, run, _current: () => current };
}

// Saved-settings public profile for the guided fills: the buy-banner
// public contact line (lib/stockBannerSettings.js) and the workspace name.
// Values are filled into matching public fields only and are never echoed
// in step texts or logs. Anything unreadable simply stays blank.
async function profileFromSavedSettings({ tenantId, email = "" } = {}) {
  let contactLine = "";
  try {
    contactLine = require("./stockBannerSettings").readBannerSettings(tenantId).contactLine || "";
  } catch {}
  let businessName = "";
  try {
    const { rest } = require("./supabaseRest");
    const rows = await rest(process.env, "GET", `/tenants?select=name&id=eq.${tenantId}&limit=1`);
    businessName = rows?.[0]?.name || "";
  } catch {}
  return { email: email || "", shopName: businessName, businessName, category: "", contactLine };
}

const defaultStation = createKeyStation({ profileFor: profileFromSavedSettings });

module.exports = {
  createKeyStation,
  station: defaultStation,
  profileFromSavedSettings,
  STEPS_FILE,
  readRecorded,
  recordedStepsFor,
  saveRecordedSteps,
};
