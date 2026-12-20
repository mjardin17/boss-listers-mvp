const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  createVault,
  uploadVaultObject,
  downloadVaultObject,
  createVaultSignedReadUrl,
} = require("../lib/cardVault");

const userId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

test("private vault storage uses the customer's JWT and rejects another user's paths", async () => {
  const oldFetch = global.fetch;
  const oldUrl = process.env.SUPABASE_URL;
  const oldAnonKey = process.env.SUPABASE_ANON_KEY;
  const requests = [];
  process.env.SUPABASE_URL = "https://vault-test.supabase.co";
  process.env.SUPABASE_ANON_KEY = "public-anon-test-key";
  global.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    if (String(url).includes("/object/sign/")) {
      return new Response(JSON.stringify({ signedURL: "/storage/v1/object/sign/card-vault/signed-card.png?token=test" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (String(url).includes("/object/authenticated/")) return new Response(Buffer.from("private-photo"), { status: 200 });
    return new Response("", { status: 200 });
  };

  try {
    const vault = createVault({ userId, accessToken: "customer-access-token" });
    const photoPath = `${userId}/cards/card-test/front.png`;
    await uploadVaultObject(vault, photoPath, Buffer.from("synthetic image bytes"), "image/png");
    const downloaded = await downloadVaultObject(vault, photoPath);
    const signed = await createVaultSignedReadUrl(vault, photoPath, 3600, false);

    assert.equal(downloaded.toString(), "private-photo");
    assert.equal(signed, "https://vault-test.supabase.co/storage/v1/object/sign/card-vault/signed-card.png?token=test");
    assert.equal(requests.length, 3);
    assert.equal(requests[0].url, `https://vault-test.supabase.co/storage/v1/object/card-vault/${photoPath}`);
    assert.equal(requests[0].options.method, "POST");
    assert.equal(requests[0].options.headers.Authorization, "Bearer customer-access-token");
    assert.equal(requests[0].options.headers.apikey, "public-anon-test-key");
    assert.equal(requests[0].options.headers["Content-Type"], "image/png");
    assert.equal(requests[1].url, `https://vault-test.supabase.co/storage/v1/object/authenticated/card-vault/${photoPath}`);
    assert.equal(requests[1].options.headers.Authorization, "Bearer customer-access-token");
    assert.equal(requests[2].options.method, "POST");
    assert.equal(requests[2].options.headers.Authorization, "Bearer customer-access-token");

    await assert.rejects(
      uploadVaultObject(vault, `bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee/cards/card-test/front.png`, Buffer.from("x"), "image/png"),
      /outside this customer folder/,
    );
    assert.equal(requests.length, 3, "a cross-customer path is blocked before network access");
  } finally {
    global.fetch = oldFetch;
    if (oldUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = oldUrl;
    if (oldAnonKey === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = oldAnonKey;
  }
});
