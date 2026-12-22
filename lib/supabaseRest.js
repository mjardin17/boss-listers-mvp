// lib/supabaseRest.js
// Shared REST wrapper for Supabase calls (extracted from supabaseInventory.js)

function assertConfigured(env) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error('Supabase not configured (SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY missing)');
  }
}

async function rest(env, method, path, body = null, extraHeaders = null, options = null) {
  assertConfigured(env);
  const url = `${env.SUPABASE_URL}/rest/v1${path}`;
  const timeoutMs = options && Number(options.timeoutMs);
  const opts = {
    method,
    headers: {
      apikey: env.SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      ...(extraHeaders || {}),
    },
  };
  if (timeoutMs > 0) opts.signal = AbortSignal.timeout(timeoutMs);
  if (body) opts.body = JSON.stringify(body);

  const res = await fetch(url, opts);
  if (!res.ok) {
    throw new Error(`Supabase ${method} ${path}: ${res.status} ${await res.text()}`);
  }
  // Lightweight fetch doubles used by tests often expose both json() and a
  // placeholder text() method; prefer their structured response. Native Fetch
  // Responses must be consumed exactly once, so parse those from text below.
  if (!(typeof Response !== 'undefined' && res instanceof Response) && typeof res.json === 'function') {
    return await res.json();
  }
  if (typeof res.text !== 'function') return typeof res.json === 'function' ? await res.json() : null;
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

module.exports = { rest, assertConfigured };
