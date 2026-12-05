const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { loadTsModule } = require("./helpers/load-ts");

const {
  signTikTokRequest,
  readTikTokText,
  normalizeTikTokMessage,
  fetchTikTokShopMessages,
  sendTikTokShopMessage,
  tiktokShopConfigured,
  tiktokShopSettings,
} = loadTsModule("lib/assistant/sources/tiktokShop.ts");

const { normalizeMetaMessage, metaConfigured, readMetaSettings, fetchMetaConversations, sendMetaMessage } =
  loadTsModule("lib/assistant/sources/meta.ts");

const { recipientForConversation, API_SEND_STORES } = loadTsModule("lib/assistant/sources/recipients.ts");

/* ------------------------------------------------------------ TikTok Shop */

test("the TikTok Shop request is signed the way the official guide says", () => {
  const appSecret = "secret123";
  const pathname = "/customer_service/202309/conversations";
  const query = { app_key: "key1", timestamp: "1700000000", shop_cipher: "cipher1" };
  const expected = crypto
    .createHmac("sha256", appSecret)
    .update(appSecret + pathname + "app_keykey1" + "shop_ciphercipher1" + "timestamp1700000000" + appSecret, "utf8")
    .digest("hex");
  assert.equal(signTikTokRequest({ appSecret, pathname, query }), expected);
});

test("the TikTok Shop signature changes with the path and the body", () => {
  const base = { appSecret: "s", pathname: "/customer_service/202309/conversations", query: { app_key: "k" } };
  const one = signTikTokRequest(base);
  assert.notEqual(one, signTikTokRequest({ ...base, pathname: "/customer_service/202309/shops" }));
  assert.notEqual(one, signTikTokRequest({ ...base, body: '{"type":"TEXT"}' }));
});

test("TikTok Shop is only set up when the keys and the shop are there", () => {
  const settings = tiktokShopSettings({
    TIKTOK_SHOP_APP_KEY: "k",
    TIKTOK_SHOP_APP_SECRET: "s",
    TIKTOK_SHOP_ACCESS_TOKEN: "t",
    TIKTOK_SHOP_SHOP_CIPHER: "c",
  });
  assert.equal(tiktokShopConfigured(settings), true);
  assert.equal(tiktokShopConfigured({ ...settings, accessToken: "" }), false);
});

test("the text of a TikTok Shop message is read from its JSON content", () => {
  assert.equal(readTikTokText('{"content":"hi there"}'), "hi there");
  assert.equal(readTikTokText('{"content":"hi there"}', "plain copy"), "plain copy");
  assert.equal(readTikTokText("not json"), "not json");
});

test("a TikTok Shop buyer message is turned into the assistant's shape", () => {
  const message = normalizeTikTokMessage({
    conversation: { id: "conv1", unread_count: 2 },
    message: {
      id: "msg1",
      type: "TEXT",
      content: '{"content":"Is it still available?"}',
      create_time: 1700000000,
      sender: { role: "BUYER", nickname: "Albert" },
    },
  });
  assert.equal(message.source, "tiktok_shop");
  assert.equal(message.conversationId, "conv1");
  assert.equal(message.body, "Is it still available?");
  assert.equal(message.direction, "in");
  assert.equal(message.buyer, "Albert");
  assert.equal(message.unread, true);
  assert.equal(message.via, "api");
});

test("a TikTok Shop reply from us is marked as ours", () => {
  const message = normalizeTikTokMessage({
    conversation: { id: "conv1", unread_count: 0 },
    message: {
      id: "msg2",
      type: "TEXT",
      content: '{"content":"Yes it is"}',
      create_time: 1700000000,
      sender: { role: "SELLER", nickname: "Jardins" },
    },
  });
  assert.equal(message.direction, "out");
});

test("the TikTok Shop reader calls the official conversation endpoints", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method });
    if (url.includes("/conversations?")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          code: 0,
          data: {
            conversations: [
              {
                id: "conv1",
                unread_count: 1,
                participants: [{ role: "BUYER", nickname: "Albert" }],
              },
            ],
          },
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        code: 0,
        data: {
          messages: [
            {
              id: "msg1",
              type: "TEXT",
              content: '{"content":"hello"}',
              create_time: 1700000000,
              sender: { role: "BUYER", nickname: "Albert" },
            },
          ],
        },
      }),
    };
  };

  const settings = {
    appKey: "k",
    appSecret: "s",
    accessToken: "token",
    shopCipher: "cipher",
  };
  const messages = await fetchTikTokShopMessages({ settings, fetchImpl });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].body, "hello");
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.includes("/customer_service/202309/conversations?"));
  assert.ok(calls[1].url.includes("/customer_service/202309/conversations/conv1/messages?"));
  assert.ok(calls[0].url.includes("shop_cipher=cipher"));
  assert.ok(calls[0].url.includes("sign="));
});

test("a TikTok Shop reply is sent through the official send endpoint", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body });
    return { ok: true, status: 200, json: async () => ({ code: 0, data: { message_id: "m9" } }) };
  };
  const result = await sendTikTokShopMessage({
    settings: { appKey: "k", appSecret: "s", accessToken: "t", shopCipher: "c" },
    conversationId: "conv1",
    body: "Thanks!",
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(calls[0].method, "POST");
  assert.ok(calls[0].url.includes("/customer_service/202309/conversations/conv1/messages"));
  assert.equal(JSON.parse(calls[0].body).type, "TEXT");
  assert.equal(JSON.parse(JSON.parse(calls[0].body).content).content, "Thanks!");
});

test("a TikTok Shop failure is reported and not thrown", async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ code: 45101003, message: "Record not found" }),
  });
  const result = await sendTikTokShopMessage({
    settings: { appKey: "k", appSecret: "s", accessToken: "t", shopCipher: "c" },
    conversationId: "conv1",
    body: "hi",
    fetchImpl,
  });
  assert.equal(result.ok, false);
  assert.ok(result.detail.includes("Record not found"));
});

/* ------------------------------------------------------------------- Meta */

test("Meta is only set up when the Page and the tokens are there", () => {
  const settings = readMetaSettings({
    FB_PAGE_ID: "123",
    FB_ACCESS_TOKEN: "page-token",
    IG_USER_ID: "456",
    IG_ACCESS_TOKEN: "ig-token",
  });
  assert.equal(metaConfigured("messenger", settings).ok, true);
  assert.equal(metaConfigured("instagram", settings).ok, true);

  const noPage = readMetaSettings({});
  assert.equal(metaConfigured("messenger", noPage).ok, false);
  assert.ok(metaConfigured("messenger", noPage).reason.length > 0);
});

test("a Meta buyer message is turned into the assistant's shape", () => {
  const message = normalizeMetaMessage({
    store: "facebook_page",
    conversationId: "conv1",
    message: { id: "m1", message: "Is it available?", from: "buyer1", created_time: "1700000000" },
  });
  assert.equal(message.source, "facebook_page");
  assert.equal(message.conversationId, "conv1");
  assert.equal(message.direction, "in");
  assert.equal(message.via, "api");
});

test("the Meta reader calls the official conversations endpoint", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (url.includes("/conversations?")) {
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "conv1" }] }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        messages: { data: [{ id: "m1", message: "hello", from: "conv1", created_time: "1700000000" }] },
      }),
    };
  };
  const messages = await fetchMetaConversations({
    platform: "messenger",
    settings: { pageId: "123", pageToken: "t", igUserId: "", igToken: "" },
    fetchImpl,
  });
  assert.equal(messages.length, 1);
  assert.ok(calls[0].includes("/v25.0/123/conversations?platform=messenger"));
  assert.ok(calls[1].includes("/v25.0/conv1?fields=messages"));
});

test("a Meta reply is posted to the official messages endpoint", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body });
    return { ok: true, status: 200, json: async () => ({ message_id: "mid" }) };
  };
  const result = await sendMetaMessage({
    platform: "messenger",
    settings: { pageId: "123", pageToken: "t", igUserId: "", igToken: "" },
    recipientId: "buyer1",
    body: "Yes it is",
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(calls[0].method, "POST");
  assert.ok(calls[0].url.includes("/v25.0/123/messages"));
  assert.equal(JSON.parse(calls[0].body).message.text, "Yes it is");
});

test("a Meta failure is reported and not thrown", async () => {
  const fetchImpl = async () => ({
    ok: false,
    status: 400,
    text: async () => JSON.stringify({ error: { message: "Invalid OAuth token" } }),
  });
  const result = await sendMetaMessage({
    platform: "messenger",
    settings: { pageId: "123", pageToken: "bad", igUserId: "", igToken: "" },
    recipientId: "buyer1",
    body: "hi",
    fetchImpl,
  });
  assert.equal(result.ok, false);
  assert.ok(result.detail.includes("Invalid OAuth token"));
});

/* -------------------------------------------------------------- recipients */

test("only the stores with a real send API can send a reply", () => {
  assert.deepEqual(API_SEND_STORES.slice().sort(), [
    "bonanza",
    "ebay",
    "email",
    "facebook_page",
    "instagram",
    "tiktok_shop",
  ]);
});

test("a store with no send API is marked for the owner to do by hand", () => {
  const conversation = {
    id: "etsy:email:sam:123",
    store: "etsy",
    buyer: "Sam",
    openUrl: "https://www.etsy.com/your/purchases/messages",
    messages: [],
  };
  const recipient = recipientForConversation(conversation);
  assert.equal(recipient.canSend, false);
  assert.equal(recipient.id, null);
  assert.equal(recipient.openUrl, "https://www.etsy.com/your/purchases/messages");
});

test("a store with a send API carries the id the API needs", () => {
  const conversation = {
    id: "tiktok_shop:conv1",
    store: "tiktok_shop",
    buyer: "Albert",
    openUrl: null,
    messages: [{ conversationId: "conv1", direction: "in" }],
  };
  const recipient = recipientForConversation(conversation);
  assert.equal(recipient.canSend, true);
  assert.equal(recipient.id, "conv1");
});

/* ---------------------------------------------------------------- Bonanza */

const {
  bonanzaConfigured,
  bonanzaSettings,
  bonanzaText,
  callBonanza,
  fetchBonanzaMessages,
  sendBonanzaMessage,
  normalizeBonanzaMessage,
} = loadTsModule("lib/assistant/sources/bonanza.ts");

const BONANZA_ENV = {
  BONANZA_DEV_ID: "dev1",
  BONANZA_CERT_ID: "cert1",
  BONANZA_ACCESS_TOKEN: "token1",
};

test("Bonanza is only set up when the dev, cert and token are there", () => {
  const settings = bonanzaSettings(BONANZA_ENV);
  assert.equal(bonanzaConfigured(settings), true);
  assert.equal(bonanzaConfigured({ ...settings, authToken: "" }), false);
});

test("the body of a Bonanza message is read as plain text", () => {
  assert.equal(bonanzaText("<p>Hello there</p>"), "Hello there");
  assert.equal(bonanzaText("Line one<br/>Line two"), "Line one\nLine two");
  assert.equal(bonanzaText("Tom &amp; Jerry"), "Tom & Jerry");
});

test("a Bonanza secure call sends the official headers and body", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { ok: true, status: 200, json: async () => ({ ack: "Success", getMessagesListResponse: { messagesList: [] } }) };
  };
  const result = await callBonanza({
    settings: bonanzaSettings(BONANZA_ENV),
    method: "getMessagesList",
    body: { pagination: { entriesPerPage: 5, pageNumber: 1 } },
    fetchImpl,
  });
  assert.equal(calls[0].url, "https://api.bonanza.com/api_requests/secure_request");
  assert.equal(calls[0].headers["X-BONANZLE-API-DEV-NAME"], "dev1");
  assert.equal(calls[0].headers["X-BONANZLE-API-CERT-NAME"], "cert1");
  assert.equal(calls[0].body.getMessagesListRequest.pagination.entriesPerPage, 5);
  assert.equal(calls[0].body.getMessagesListRequest.requesterCredentials.bonanzleAuthToken, "token1");
  assert.deepEqual(result.messagesList, []);
});

test("a Bonanza failure is reported in plain words", async () => {
  const fetchImpl = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ack: "Failure", errorMessage: { error: { message: "Invalid user token" } } }),
  });
  await assert.rejects(
    () => callBonanza({ settings: bonanzaSettings(BONANZA_ENV), method: "getMessagesList", fetchImpl }),
    /Invalid user token/,
  );
});

test("a Bonanza buyer message is turned into the assistant's shape", () => {
  const message = normalizeBonanzaMessage({
    message: {
      id: 555,
      from: "SamBuyer",
      to: "jardinsoutpost",
      subject: "Question about the vase",
      body: "<p>Is it still available?</p>",
      sentAt: "2026-12-01T08:00:00.000Z",
      read: false,
    },
    threadId: 555,
  });
  assert.equal(message.source, "bonanza");
  assert.equal(message.conversationId, "555");
  assert.equal(message.body, "Is it still available?");
  assert.equal(message.buyer, "SamBuyer");
  assert.equal(message.unread, true);
  assert.equal(message.via, "api");
});

test("the Bonanza reader calls the official messages endpoints", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    const name = Object.keys(body)[0];
    calls.push(name);
    if (name === "getUserRequest") {
      return { ok: true, status: 200, json: async () => ({ ack: "Success", getUserResponse: { userName: "jardinsoutpost" } }) };
    }
    if (name === "getMessagesListRequest") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ack: "Success",
          getMessagesListResponse: {
            messagesList: [{ id: 555, from: "SamBuyer", to: "jardinsoutpost", subject: "Question", body: "<p>Hi</p>", sentAt: "2026-12-01T08:00:00.000Z", read: false }],
          },
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        ack: "Success",
        getMessagesResponse: {
          messages: [
            { id: 555, from: "SamBuyer", to: "jardinsoutpost", subject: "Question", body: "<p>Hi</p>", sentAt: "2026-12-01T08:00:00.000Z", read: false },
            { id: 556, from: "jardinsoutpost", to: "SamBuyer", subject: "Re: Question", body: "<p>Hello!</p>", sentAt: "2026-12-01T09:00:00.000Z", read: true },
          ],
        },
      }),
    };
  };

  const messages = await fetchBonanzaMessages({
    settings: bonanzaSettings(BONANZA_ENV),
    fetchImpl,
  });
  assert.equal(messages.length, 2);
  assert.equal(messages[0].direction, "in");
  assert.equal(messages[1].direction, "out");
  assert.ok(calls.includes("getMessagesListRequest"));
  assert.ok(calls.includes("getMessagesRequest"));
});

test("a Bonanza reply is sent with the official createMessage call", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(JSON.parse(init.body));
    return { ok: true, status: 200, json: async () => ({ ack: "Success", createMessageResponse: { message: { id: 999 } } }) };
  };
  const result = await sendBonanzaMessage({
    settings: bonanzaSettings(BONANZA_ENV),
    conversationId: "555",
    body: "Thanks!",
    fetchImpl,
  });
  assert.equal(result.ok, true);
  assert.equal(calls[0].createMessageRequest.replyTo, 555);
  assert.equal(calls[0].createMessageRequest.body, "Thanks!");
});
