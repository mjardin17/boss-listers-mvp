const test = require("node:test");
const assert = require("node:assert");

process.env.APP_URL = "https://app.example.com";
process.env.SECRET_KEY = "test-secret-key";
process.env.TWITTER_CLIENT_ID = "tw-id";
process.env.TWITTER_CLIENT_SECRET = "tw-secret";
process.env.YOUTUBE_CLIENT_ID = "yt-id";
process.env.YOUTUBE_CLIENT_SECRET = "yt-secret";
process.env.PINTEREST_CLIENT_ID = "pin-id";
process.env.PINTEREST_CLIENT_SECRET = "pin-secret";
process.env.LINKEDIN_CLIENT_ID = "li-id";
process.env.LINKEDIN_CLIENT_SECRET = "li-secret";
process.env.THREADS_APP_ID = "th-id";
process.env.THREADS_APP_SECRET = "th-secret";
process.env.SNAPCHAT_CLIENT_ID = "sc-id";
process.env.SNAPCHAT_CLIENT_SECRET = "sc-secret";

delete require.cache[require.resolve("../lib/socialMediaAuth")];
const { getAuthorizationUrl, getAccessToken, refreshAccessToken, pkceVerifier, PROFILE_FETCHERS } = require("../lib/socialMediaAuth");

function withFetch(answers, fn) {
  const real = global.fetch;
  const calls = [];
  const queue = Array.isArray(answers) ? answers.slice() : [answers];
  global.fetch = async (url, opts = {}) => {
    calls.push({
      url: String(url),
      method: opts.method || "GET",
      headers: opts.headers || {},
      body: opts.body ? new URLSearchParams(opts.body) : null,
    });
    const next = queue.shift();
    return { ok: next.status < 300, status: next.status, json: async () => next.body };
  };
  return fn(calls).finally(() => { global.fetch = real; });
}

test("X consent uses PKCE, media.write, and never puts the secret in the URL", () => {
  const url = new URL(getAuthorizationUrl("twitter", "state-1.user"));
  assert.strictEqual(url.origin + url.pathname, "https://x.com/i/oauth2/authorize");
  assert.strictEqual(url.searchParams.get("code_challenge_method"), "S256");
  assert.strictEqual(url.searchParams.get("code_challenge"), pkceChallenge(pkceVerifier("state-1.user")));
  assert.match(url.searchParams.get("scope"), /media\.write/);
  assert.match(url.searchParams.get("scope"), /offline\.access/);
  assert.doesNotMatch(url.toString(), /tw-secret/);
});

test("X connect fails clearly when SECRET_KEY is missing", () => {
  const saved = process.env.SECRET_KEY;
  delete process.env.SECRET_KEY;
  try {
    assert.throws(() => getAuthorizationUrl("twitter", "state"), /SECRET_KEY is not set/);
  } finally {
    process.env.SECRET_KEY = saved;
  }
});

test("X code exchange sends the PKCE verifier with HTTP Basic, not the secret in the body", () =>
  withFetch({ status: 200, body: { access_token: "act", refresh_token: "rft", expires_in: 7200, scope: "tweet.read tweet.write media.write" } }, async (calls) => {
    const token = await getAccessToken("twitter", "the-code", { state: "state-1.user" });
    assert.strictEqual(calls[0].url, "https://api.x.com/2/oauth2/token");
    assert.strictEqual(calls[0].headers.Authorization, `Basic ${Buffer.from("tw-id:tw-secret").toString("base64")}`);
    assert.strictEqual(calls[0].body.get("code_verifier"), pkceVerifier("state-1.user"));
    assert.strictEqual(calls[0].body.get("client_secret"), null);
    assert.strictEqual(token.accessToken, "act");
  }));

test("YouTube consent asks for offline upload access, not the full account scope", () => {
  const url = new URL(getAuthorizationUrl("youtube", "state"));
  assert.strictEqual(url.searchParams.get("access_type"), "offline");
  assert.strictEqual(url.searchParams.get("prompt"), "consent");
  const scope = url.searchParams.get("scope");
  assert.match(scope, /youtube\.upload/);
  assert.match(scope, /youtube\.readonly/);
  assert.doesNotMatch(scope, /auth\/youtube(?!\.)/);
});

test("Pinterest code exchange uses HTTP Basic and keeps the secret out of the body", () =>
  withFetch({ status: 200, body: { access_token: "p", refresh_token: "pr", expires_in: 3600 } }, async (calls) => {
    await getAccessToken("pinterest", "code");
    assert.strictEqual(calls[0].url, "https://api.pinterest.com/v5/oauth/token");
    assert.strictEqual(calls[0].headers.Authorization, `Basic ${Buffer.from("pin-id:pin-secret").toString("base64")}`);
    assert.strictEqual(calls[0].body.get("client_secret"), null);
    assert.strictEqual(calls[0].body.get("client_id"), null);
  }));

test("LinkedIn consent asks for OpenID profile and member social, and profile uses userinfo", () =>
  withFetch({ status: 200, body: { sub: "abc", name: "Ada" } }, async (calls) => {
    const url = new URL(getAuthorizationUrl("linkedin", "state"));
    assert.strictEqual(url.searchParams.get("scope"), "openid profile w_member_social");
    const profile = await PROFILE_FETCHERS.linkedin("token");
    assert.strictEqual(calls[0].url, "https://api.linkedin.com/v2/userinfo");
    assert.deepStrictEqual(profile.data, { linkedinId: "abc", linkedinUrn: "urn:li:person:abc" });
    assert.strictEqual(profile.identifier, "Ada");
  }));

test("Threads consent, long-lived exchange, and refresh use the Threads API", async () => {
  const url = new URL(getAuthorizationUrl("threads", "state"));
  assert.strictEqual(url.origin + url.pathname, "https://threads.net/oauth/authorize");
  assert.strictEqual(url.searchParams.get("scope"), "threads_basic,threads_content_publish");
  assert.strictEqual(url.searchParams.get("redirect_uri"), "https://app.example.com/api/oauth/threads/callback");
  await withFetch([
    { status: 200, body: { access_token: "short", expires_in: 3600 } },
    { status: 200, body: { access_token: "long", expires_in: 5184000 } },
  ], async (calls) => {
    const token = await getAccessToken("threads", "code");
    assert.strictEqual(calls[0].url, "https://graph.threads.net/oauth/access_token");
    assert.match(calls[1].url, /graph\.threads\.net\/access_token/);
    assert.match(calls[1].url, /grant_type=th_exchange_token/);
    assert.strictEqual(token.accessToken, "long");
    assert.strictEqual(token.refreshToken, "long");
    assert.doesNotMatch(JSON.stringify({ accessToken: token.accessToken }), /th-secret/);
  });
  await withFetch({ status: 200, body: { access_token: "longer", expires_in: 5184000 } }, async (calls) => {
    const refreshed = await refreshAccessToken("threads", "long");
    assert.match(calls[0].url, /refresh_access_token/);
    assert.match(calls[0].url, /grant_type=th_refresh_token/);
    assert.strictEqual(refreshed.accessToken, "longer");
    assert.strictEqual(refreshed.refreshToken, "longer");
  });
});

test("Snapchat profile reads the business user object", () =>
  withFetch({ status: 200, body: { me: { id: "snap-user", display_name: "Shop" } } }, async () => {
    const profile = await PROFILE_FETCHERS.snapchat("token");
    assert.strictEqual(profile.identifier, "Shop");
    assert.strictEqual(profile.data.snapchatId, "snap-user");
  }));

function pkceChallenge(verifier) {
  return require("crypto").createHash("sha256").update(verifier).digest("base64url");
}
