// lib/clientAuth.js
// Browser-side session helper. Every /api/* route now requires a valid
// Supabase access token (see functions/_middleware.js) — this is what
// every page uses to attach it and to redirect to /login when missing.

const STORAGE_KEY = "boss_auth_session";
const { safeRedirect } = require("./safeRedirect");

function getSession() {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function setSession(session) {
  if (typeof window === "undefined") return;
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
}

function clearSession() {
  if (typeof window === "undefined") return;
  localStorage.removeItem(STORAGE_KEY);
}

function requireSession(returnTo) {
  const session = getSession();
  if (!session?.accessToken) {
    if (typeof window !== "undefined") {
      const requested = returnTo || window.location.pathname;
      const path = safeRedirect(requested, null);
      window.location.href = path ? `/login?redirect=${encodeURIComponent(path)}` : "/login";
    }
    return null;
  }
  return session;
}

let renewalInFlight = null; // shared, because a renewal token can only be used once

// Swaps the saved renewal token for a fresh login. Resolves true if the session was renewed.
async function renewSession() {
  const session = getSession();
  if (!session?.refreshToken) return false;
  const usedToken = session.refreshToken;
  try {
    const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: session.refreshToken }),
      signal: AbortSignal.timeout(8000),
    });
    const body = await res.json();
    if (!res.ok || !body.access_token) {
      // Another tab may have renewed first with the same one-time token.
      const latest = getSession();
      return Boolean(latest?.refreshToken && latest.refreshToken !== usedToken);
    }
    setSession({ ...session, accessToken: body.access_token, refreshToken: body.refresh_token || session.refreshToken, expiresAt: body.expires_at || (body.expires_in ? Math.floor(Date.now() / 1000) + body.expires_in : session.expiresAt) });
    return true;
  } catch {
    const latest = getSession();
    if (latest?.refreshToken && latest.refreshToken !== usedToken) return true;
    return "offline"; // network trouble, not a real logout
  }
}

function getSessionExpiry(session) {
  if (Number.isFinite(Number(session?.expiresAt))) return Number(session.expiresAt);
  try {
    const encoded = session.accessToken.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = encoded.padEnd(Math.ceil(encoded.length / 4) * 4, "=");
    return JSON.parse(atob(payload)).exp || null;
  } catch {
    return null;
  }
}

async function getValidSession(returnTo) {
  const session = requireSession(returnTo);
  if (!session) return null;
  const expiresAt = getSessionExpiry(session);
  if (expiresAt && expiresAt * 1000 <= Date.now() + 30_000) {
    const renewed = await renewOnce();
    if (renewed === "offline") return session;
    if (!renewed) {
      clearSession();
      if (typeof window !== "undefined") {
        const requested = returnTo || window.location.pathname;
        const path = safeRedirect(requested, null);
        window.location.href = path ? `/login?redirect=${encodeURIComponent(path)}` : "/login";
      }
      return null;
    }
    return getSession();
  }
  return session;
}

// Keep the login fresh in the background so pages left open never expire.
const KEEP_ALIVE_MS = 30 * 60 * 1000;
if (typeof window !== "undefined" && !window.__bossKeepAlive) {
  window.__bossKeepAlive = setInterval(() => { if (getSession()?.refreshToken) renewOnce(); }, KEEP_ALIVE_MS);
  if (window.__bossKeepAlive?.unref) window.__bossKeepAlive.unref();
}

function renewOnce() {
  if (!renewalInFlight) renewalInFlight = renewSession().finally(() => { renewalInFlight = null; });
  return renewalInFlight;
}

function sendWithToken(url, options) {
  const session = getSession();
  const headers = { ...(options.headers || {}) };
  if (session?.accessToken) headers.Authorization = `Bearer ${session.accessToken}`;
  return fetch(url, { ...options, headers });
}

// Drop-in replacement for fetch() against our own /api/* routes: attaches
// the bearer token automatically. On a 401 it renews the login once and
// retries; only if that fails does it bounce to /login.
async function authedFetch(url, options = {}, returnTo) {
  let res = await sendWithToken(url, options);
  let renewed = false;

  // A 401 here can mean two different things server-side (functions/_middleware.js):
  // "no token / bad token" (really logged out) or "authenticated but no
  // tenant yet" (login.js's backfill missed, e.g. an older session created
  // before that fix existed). Only the first is a real logout — wiping a
  // genuinely valid session on the second just re-triggers the same bounce
  // forever instead of ever reaching the page that would explain it.
  if (res.status === 401 && typeof window !== "undefined") {
    let noTenant = false;
    try {
      const body = await res.clone().json();
      noTenant = body?.error === "Invalid session or no tenant";
    } catch {
      // non-JSON body — fall through, treat as a real logout below
    }
    // "no tenant" is not a real logout — bouncing to /login here just
    // re-triggers the same failure forever with no visible explanation.
    // Leave the session intact and let the caller's own error handling
    // (every page already does `if (!res.ok) setError(data.error)`) show
    // the real message on screen instead of silently redirecting.
    if (!noTenant) {
      renewed = await renewOnce();
      if (renewed === "offline") return res;
      if (renewed) res = await sendWithToken(url, options);
      if (!renewed || res.status === 401) {
        clearSession();
        const path = safeRedirect(returnTo || window.location.pathname, null);
        window.location.href = path ? `/login?redirect=${encodeURIComponent(path)}` : "/login";
      }
    }
  }

  return res;
}

module.exports = { getSession, setSession, clearSession, requireSession, renewSession, getValidSession, authedFetch };
