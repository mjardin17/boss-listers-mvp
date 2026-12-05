// Persistent per-customer limiter for paid external image/render operations.
// Uses the service-role-only consume_rate_limit RPC defined in migration 0005;
// local development falls back to the existing in-process tenant limiter.

const { enforceTenantRateLimit } = require("./rateLimit");

async function consumeCustomerLimit(session, scope, options = {}) {
  const max = Math.max(1, Math.floor(Number(options.max) || 1));
  const windowSeconds = Math.max(1, Math.floor(Number(options.windowSeconds) || 3600));
  const baseUrl = String(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "").replace(/\/$/, "");
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!baseUrl || !serviceKey) {
    if (process.env.NODE_ENV === "production") {
      return { configured: false, allowed: false, limit: max, remaining: 0, retryAfter: 0 };
    }
    return { localFallback: true, allowed: null, limit: max, remaining: 0, retryAfter: 0 };
  }

  const tenantId = String(session?.tenantId || "");
  if (!tenantId) throw new Error("Authenticated tenant is required for paid API rate limiting");
  const response = await fetch(`${baseUrl}/rest/v1/rpc/consume_rate_limit`, {
    method: "POST",
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      p_key: `customer:${tenantId}:${scope}`,
      p_max: max,
      p_window_seconds: windowSeconds,
    }),
  });
  if (!response.ok) throw new Error(`Persistent rate limit check failed (${response.status})`);
  const body = await response.json();
  const row = Array.isArray(body) ? body[0] : body;
  if (!row || typeof row.allowed !== "boolean") throw new Error("Persistent rate limit response is invalid");
  return {
    configured: true,
    allowed: row.allowed,
    limit: max,
    remaining: Math.max(0, Number(row.remaining) || 0),
    retryAfter: Math.max(0, Number(row.retry_after) || 0),
  };
}

async function enforceCustomerRateLimit(session, res, scope, options = {}) {
  try {
    const result = await consumeCustomerLimit(session, scope, options);
    if (result.localFallback) {
      return enforceTenantRateLimit(session, res, scope, {
        max: options.max,
        windowMs: (Number(options.windowSeconds) || 3600) * 1000,
      });
    }
    if (!result.configured) {
      res.status(503).json({ ok: false, error: "Customer rate limiting is not configured on this server." });
      return false;
    }
    res.setHeader("X-RateLimit-Limit", String(result.limit));
    res.setHeader("X-RateLimit-Remaining", String(result.remaining));
    if (!result.allowed) {
      res.setHeader("Retry-After", String(Math.max(1, result.retryAfter)));
      res.status(429).json({ ok: false, error: "Customer usage limit reached. Please try again later." });
      return false;
    }
    return true;
  } catch (error) {
    console.error("[customer-rate-limit] persistent check failed");
    if (process.env.NODE_ENV === "production") {
      res.status(503).json({ ok: false, error: "Customer usage limits are temporarily unavailable." });
      return false;
    }
    return enforceTenantRateLimit(session, res, scope, {
      max: options.max,
      windowMs: (Number(options.windowSeconds) || 3600) * 1000,
    });
  }
}

module.exports = { consumeCustomerLimit, enforceCustomerRateLimit };
