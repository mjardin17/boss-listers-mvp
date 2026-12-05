const assert = require("node:assert/strict");
const { test } = require("node:test");
const { consumeCustomerLimit } = require("../lib/customerRateLimit");

test("persistent customer limiter scopes paid calls by authenticated tenant", async () => {
  const oldFetch = global.fetch;
  const oldEnv = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    NODE_ENV: process.env.NODE_ENV,
  };
  let request;
  process.env.SUPABASE_URL = "https://limits-test.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test-key";
  process.env.NODE_ENV = "test";
  global.fetch = async (url, options) => {
    request = { url: String(url), options };
    return new Response(JSON.stringify([{ allowed: true, remaining: 9, retry_after: 0 }]), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const result = await consumeCustomerLimit(
      { tenantId: "tenant-123" },
      "remove-bg",
      { max: 10, windowSeconds: 3600 },
    );
    assert.deepEqual(result, { configured: true, allowed: true, limit: 10, remaining: 9, retryAfter: 0 });
    assert.equal(request.url, "https://limits-test.supabase.co/rest/v1/rpc/consume_rate_limit");
    assert.equal(request.options.method, "POST");
    assert.equal(request.options.headers.apikey, "service-role-test-key");
    assert.deepEqual(JSON.parse(request.options.body), {
      p_key: "customer:tenant-123:remove-bg",
      p_max: 10,
      p_window_seconds: 3600,
    });

    await assert.rejects(consumeCustomerLimit({}, "remove-bg"), /tenant is required/);
  } finally {
    global.fetch = oldFetch;
    for (const [key, value] of Object.entries(oldEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("production fails closed if the persistent customer limiter is not configured", async () => {
  const old = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    NODE_ENV: process.env.NODE_ENV,
  };
  const oldFetch = global.fetch;
  delete process.env.SUPABASE_URL;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.NODE_ENV = "production";
  global.fetch = async () => { throw new Error("must not call fetch without credentials"); };
  try {
    assert.deepEqual(
      await consumeCustomerLimit({ tenantId: "tenant-123" }, "reel"),
      { configured: false, allowed: false, limit: 1, remaining: 0, retryAfter: 0 },
    );
  } finally {
    global.fetch = oldFetch;
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
