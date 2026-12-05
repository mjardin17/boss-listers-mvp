const test = require("node:test");
const assert = require("node:assert");
const crypto = require("crypto");
const { planVideoPost, postVideoByUrl, postThreadsContent, POSTERS } = require("../lib/socialMediaPosters");
const { encryptSnapMedia } = require("../lib/social/extraPlatforms");

const VIDEO = "https://example.supabase.co/storage/v1/object/public/commercials/item.mp4";
const IMAGE = "https://example.supabase.co/storage/v1/object/public/photos/item.jpg";
const TOKEN = "user-access-token";
const PROFILE = "76da494b-76bc-4bbb-bb27-c5a66fb0d1ab";
const BYTES = Buffer.from("0123456789abcdef-video-bytes");

const APP_ENV = {
  YOUTUBE_CLIENT_ID: "yt", YOUTUBE_CLIENT_SECRET: "yt-secret",
  TWITTER_CLIENT_ID: "tw", TWITTER_CLIENT_SECRET: "tw-secret",
  PINTEREST_CLIENT_ID: "pin", PINTEREST_CLIENT_SECRET: "pin-secret",
  LINKEDIN_CLIENT_ID: "li", LINKEDIN_CLIENT_SECRET: "li-secret",
  SNAPCHAT_CLIENT_ID: "sc", SNAPCHAT_CLIENT_SECRET: "sc-secret",
  THREADS_APP_ID: "th", THREADS_APP_SECRET: "th-secret",
  PINTEREST_BOARD_ID: "123456789",
  SNAPCHAT_PUBLIC_PROFILE_ID: PROFILE,
};

function headers(map = {}) {
  const lower = new Map(Object.entries(map).map(([key, value]) => [key.toLowerCase(), value]));
  return { get: (name) => lower.get(String(name).toLowerCase()) || null };
}

function answer({ status = 200, body = {}, headerMap = {}, bytes = null } = {}) {
  return {
    ok: status < 300,
    status,
    headers: headers(headerMap),
    json: async () => body,
    text: async () => JSON.stringify(body),
    arrayBuffer: async () => (bytes || BYTES).buffer.slice((bytes || BYTES).byteOffset, (bytes || BYTES).byteOffset + (bytes || BYTES).byteLength),
  };
}

function fakeFetch(queue) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({
      url: String(url),
      method: opts.method || "GET",
      body: typeof opts.body === "string" ? opts.body : null,
      auth: opts.headers && opts.headers.Authorization,
      headers: opts.headers || {},
    });
    const next = queue.shift();
    if (!next) throw new Error(`unexpected call ${opts.method || "GET"} ${url}`);
    return next;
  };
  fn.calls = calls;
  return fn;
}

function live(platform, input, env, fetchImpl, extra = {}) {
  return postVideoByUrl(platform, input, {
    live: true,
    confirm: "PUBLISH_LIVE",
    env,
    fetchImpl,
    pollMs: 0,
    maxPolls: 5,
    accessToken: TOKEN,
    ...extra,
  });
}

test("preview: each new platform lists its real calls and does not touch the network", async () => {
  const cases = [
    ["youtube", { videoUrl: VIDEO, caption: "Hello" }, APP_ENV],
    ["twitter", { videoUrl: VIDEO, caption: "Hello" }, APP_ENV],
    ["pinterest", { videoUrl: VIDEO, caption: "Hello" }, APP_ENV],
    ["linkedin", { videoUrl: VIDEO, caption: "Hello" }, APP_ENV],
    ["snapchat", { videoUrl: VIDEO, caption: "Hello" }, APP_ENV],
    ["threads", { videoUrl: VIDEO, caption: "Hello" }, APP_ENV],
  ];
  for (const [platform, input, env] of cases) {
    const fetchImpl = fakeFetch([]);
    const out = await postVideoByUrl(platform, input, { env, fetchImpl, accessToken: TOKEN });
    assert.strictEqual(out.dryRun, true, platform);
    assert.ok(out.steps.length >= 2, platform);
    assert.strictEqual(fetchImpl.calls.length, 0, platform);
    assert.doesNotMatch(JSON.stringify(out), /user-access-token|yt-secret|tw-secret/);
  }
});

test("preview stays the default even when confirm is almost right", async () => {
  const fetchImpl = fakeFetch([]);
  for (const opts of [{}, { live: true }, { live: true, confirm: "yes" }, { confirm: "PUBLISH_LIVE" }]) {
    const out = await postVideoByUrl("youtube", { videoUrl: VIDEO }, { ...opts, env: APP_ENV, fetchImpl, accessToken: TOKEN });
    assert.strictEqual(out.dryRun, true);
  }
  assert.strictEqual(fetchImpl.calls.length, 0);
});

test("missing app keys are not configured, and a configured app with no account says to connect", () => {
  for (const platform of ["youtube", "twitter", "pinterest", "linkedin", "snapchat", "threads"]) {
    const missing = planVideoPost(platform, { videoUrl: VIDEO }, {});
    assert.match(missing.errors.join(" "), /not configured/, platform);
    const connect = planVideoPost(platform, { videoUrl: VIDEO, pinterest: { boardId: "1" }, snapchat: { profileId: PROFILE } }, APP_ENV, {});
    assert.match(connect.errors.join(" "), /Connect /, platform);
  }
});

test("Pinterest and Snapchat say what else they need", () => {
  const pin = planVideoPost("pinterest", { videoUrl: VIDEO }, { ...APP_ENV, PINTEREST_BOARD_ID: "" }, { accessToken: TOKEN });
  assert.match(pin.errors.join(" "), /board id/);
  const snap = planVideoPost("snapchat", { videoUrl: VIDEO }, { ...APP_ENV, SNAPCHAT_PUBLIC_PROFILE_ID: "" }, { accessToken: TOKEN });
  assert.match(snap.errors.join(" "), /PUBLIC_PROFILE_ID/);
  const short = planVideoPost("snapchat", { videoUrl: VIDEO, snapchat: { durationSeconds: 2 } }, APP_ENV, { accessToken: TOKEN });
  assert.match(short.errors.join(" "), /5 and 300/);
});

test("Threads text and image preview, and text refuses an empty post", async () => {
  const fetchImpl = fakeFetch([]);
  const text = await postThreadsContent({ kind: "TEXT", text: "Hello from the shop" }, { env: APP_ENV, fetchImpl, accessToken: TOKEN });
  assert.strictEqual(text.dryRun, true);
  assert.deepStrictEqual(text.steps.map((step) => step.what), ["create a text container", "publish it"]);
  const image = await postThreadsContent({ kind: "IMAGE", text: "Photo", imageUrl: IMAGE }, { env: APP_ENV, fetchImpl, accessToken: TOKEN });
  assert.strictEqual(image.dryRun, true);
  assert.match(image.steps[0].what, /image/);
  const empty = await postThreadsContent({ kind: "TEXT", text: "  " }, { env: APP_ENV, fetchImpl, accessToken: TOKEN });
  assert.match(empty.error, /Write the Threads post/);
  assert.strictEqual(fetchImpl.calls.length, 0);
});

test("YouTube live: resumable session then one PUT, with #Shorts and not-for-kids", async () => {
  const fetchImpl = fakeFetch([
    answer({ bytes: BYTES, headerMap: { "content-length": String(BYTES.length) } }),
    answer({ headerMap: { location: "https://upload.example/session" } }),
    answer({ body: { id: "abc123" } }),
  ]);
  const out = await live("youtube", { videoUrl: VIDEO, caption: "Desk tour" }, APP_ENV, fetchImpl);
  assert.deepStrictEqual(out, { platform: "youtube", success: true, mediaId: "abc123", url: "https://www.youtube.com/shorts/abc123" });
  const session = JSON.parse(fetchImpl.calls[1].body);
  assert.strictEqual(fetchImpl.calls[1].url, "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status");
  assert.strictEqual(session.snippet.title, "Desk tour #Shorts");
  assert.strictEqual(session.status.selfDeclaredMadeForKids, false);
  assert.strictEqual(session.status.privacyStatus, "public");
  assert.strictEqual(fetchImpl.calls[1].headers["X-Upload-Content-Length"], String(BYTES.length));
  assert.strictEqual(fetchImpl.calls[2].method, "PUT");
  assert.strictEqual(fetchImpl.calls[2].headers["Content-Range"], `bytes 0-${BYTES.length - 1}/${BYTES.length}`);
  assert.ok(fetchImpl.calls.every((call) => !String(call.url).includes(TOKEN)));
});

test("X live: chunked v2 upload then a tweet, not the retired v1.1 host", async () => {
  const fetchImpl = fakeFetch([
    answer({ bytes: BYTES, headerMap: { "content-length": String(BYTES.length) } }),
    answer({ body: { data: { id: "99" } } }),
    answer({ body: {} }),
    answer({ body: { data: { processing_info: { state: "succeeded" } } } }),
    answer({ body: { data: { id: "555" } } }),
  ]);
  const out = await live("twitter", { videoUrl: VIDEO, caption: "On X" }, APP_ENV, fetchImpl);
  assert.strictEqual(out.success, true);
  assert.strictEqual(out.url, "https://x.com/i/web/status/555");
  assert.strictEqual(fetchImpl.calls[1].url, "https://api.x.com/2/media/upload/initialize");
  assert.deepStrictEqual(JSON.parse(fetchImpl.calls[1].body), { media_type: "video/mp4", total_bytes: BYTES.length, media_category: "tweet_video" });
  assert.match(fetchImpl.calls[2].url, /\/99\/append$/);
  assert.strictEqual(fetchImpl.calls[4].url, "https://api.x.com/2/tweets");
  assert.deepStrictEqual(JSON.parse(fetchImpl.calls[4].body).media.media_ids, ["99"]);
  assert.ok(fetchImpl.calls.every((call) => !call.url.includes("upload.twitter.com") && !call.url.includes("/1.1/")));
});

test("Pinterest live: register, upload, wait, then pin on the real board", async () => {
  const fetchImpl = fakeFetch([
    answer({ bytes: BYTES, headerMap: { "content-length": String(BYTES.length) } }),
    answer({ body: { media_id: "m1", upload_url: "https://s3.example/upload", upload_parameters: { key: "k" } } }),
    answer({ status: 204, body: {} }),
    answer({ body: { status: "succeeded" } }),
    answer({ body: { id: "pin1" } }),
  ]);
  const out = await live("pinterest", { videoUrl: VIDEO, caption: "Pin title\nMore", pinterest: { boardId: "42" } }, APP_ENV, fetchImpl);
  assert.strictEqual(out.success, true);
  assert.strictEqual(out.boardId, "42");
  assert.strictEqual(fetchImpl.calls[1].url, "https://api.pinterest.com/v5/media");
  assert.deepStrictEqual(JSON.parse(fetchImpl.calls[1].body), { media_type: "video" });
  const pin = JSON.parse(fetchImpl.calls[4].body);
  assert.strictEqual(pin.board_id, "42");
  assert.strictEqual(pin.media_source.cover_image_key_frame_time, 0);
  assert.strictEqual(fetchImpl.calls[2].auth, undefined);
});

test("LinkedIn live: member urn, versioned video upload, then a personal post", async () => {
  const fetchImpl = fakeFetch([
    answer({ bytes: BYTES, headerMap: { "content-length": String(BYTES.length) } }),
    answer({ body: { value: { video: "urn:li:video:V1", uploadToken: "tok", uploadInstructions: [{ uploadUrl: "https://upload.example/part", firstByte: 0, lastByte: BYTES.length - 1 }] } } }),
    answer({ headerMap: { etag: '"abc"' } }),
    answer({ body: {} }),
    answer({ body: { status: "AVAILABLE" } }),
    answer({ headerMap: { "x-restli-id": "urn:li:share:1" }, body: {} }),
  ]);
  const out = await live("linkedin", { videoUrl: VIDEO, caption: "On LinkedIn" }, APP_ENV, fetchImpl, { linkedinUrn: "urn:li:person:abc" });
  assert.strictEqual(out.success, true);
  assert.match(out.url, /urn%3Ali%3Ashare%3A1/);
  const init = JSON.parse(fetchImpl.calls[1].body);
  assert.strictEqual(init.initializeUploadRequest.owner, "urn:li:person:abc");
  assert.strictEqual(fetchImpl.calls[1].headers["LinkedIn-Version"], "202510");
  const post = JSON.parse(fetchImpl.calls[5].body);
  assert.strictEqual(post.author, "urn:li:person:abc");
  assert.strictEqual(post.content.media.id, "urn:li:video:V1");
  assert.strictEqual(post.visibility, "PUBLIC");
});

test("Snapchat live: encrypts the file and submits a Spotlight, with no fake snapchat.com link", async () => {
  const fetchImpl = fakeFetch([
    answer({ bytes: BYTES, headerMap: { "content-length": String(BYTES.length) } }),
    answer({ body: { request_status: "SUCCESS", media_id: "media-1", add_path: `/v1/public_profiles/${PROFILE}/media/media-1/multipart-upload`, finalize_path: `/v1/public_profiles/${PROFILE}/media/media-1/multipart-upload` } }),
    answer({ body: { request_status: "SUCCESS" } }),
    answer({ body: { request_status: "SUCCESS" } }),
    answer({ body: { request_status: "SUCCESS", spotlight_id: "spot-1" } }),
  ]);
  const out = await live("snapchat", { videoUrl: VIDEO, caption: "Spotlight" }, APP_ENV, fetchImpl);
  assert.strictEqual(out.success, true);
  assert.strictEqual(out.url, null);
  assert.match(out.note, /reviews it/);
  const created = JSON.parse(fetchImpl.calls[1].body);
  assert.strictEqual(created.type, "VIDEO");
  assert.ok(created.key && created.iv);
  assert.doesNotMatch(created.key, /0123456789abcdef/);
  assert.match(fetchImpl.calls[4].url, new RegExp(`/public_profiles/${PROFILE}/spotlights$`));
  assert.strictEqual(JSON.parse(fetchImpl.calls[4].body).locale, "en_US");
});

test("Snapchat encryption round-trips with the key and iv the API is given", () => {
  const packed = encryptSnapMedia(BYTES);
  const key = Buffer.from(packed.keyB64, "base64");
  const iv = Buffer.from(packed.ivB64, "base64");
  assert.strictEqual(key.length, 32);
  assert.strictEqual(iv.length, 16);
  const decipher = crypto.createDecipheriv("aes-256-cbc", key, iv);
  const plain = Buffer.concat([decipher.update(packed.encrypted), decipher.final()]);
  assert.deepStrictEqual(plain, BYTES);
});

test("Threads video live uses a container and does not download the file", async () => {
  const fetchImpl = fakeFetch([
    answer({ body: { id: "c1" } }),
    answer({ body: { status: "FINISHED" } }),
    answer({ body: { id: "post1" } }),
    answer({ body: { permalink: "https://www.threads.net/@shop/post/post1" } }),
  ]);
  const out = await live("threads", { videoUrl: VIDEO, caption: "Thread" }, APP_ENV, fetchImpl);
  assert.deepStrictEqual(out, { platform: "threads", success: true, mediaId: "post1", url: "https://www.threads.net/@shop/post/post1" });
  assert.deepStrictEqual(JSON.parse(fetchImpl.calls[0].body), { text: "Thread", media_type: "VIDEO", video_url: VIDEO });
  assert.strictEqual(fetchImpl.calls[2].url, "https://graph.threads.net/v1.0/me/threads_publish");
  assert.ok(fetchImpl.calls.every((call) => call.url.startsWith("https://graph.threads.net/")));
});

test("Threads text live publishes without a video", async () => {
  const fetchImpl = fakeFetch([
    answer({ body: { id: "c1" } }),
    answer({ body: { id: "post1" } }),
    answer({ body: { permalink: "https://www.threads.net/@shop/post/post1" } }),
  ]);
  const out = await postThreadsContent({ kind: "TEXT", text: "Just text" }, { live: true, confirm: "PUBLISH_LIVE", env: APP_ENV, fetchImpl, accessToken: TOKEN, pollMs: 0 });
  assert.strictEqual(out.success, true);
  assert.deepStrictEqual(JSON.parse(fetchImpl.calls[0].body), { text: "Just text", media_type: "TEXT" });
});

test("the legacy Snapchat buffer poster does not call the ads API", async () => {
  const fetchImpl = fakeFetch([]);
  const real = global.fetch;
  global.fetch = fetchImpl;
  try {
    await assert.rejects(() => POSTERS.snapchat(BYTES, "hi", TOKEN), /Public Profile API/);
    assert.strictEqual(fetchImpl.calls.length, 0);
  } finally {
    global.fetch = real;
  }
});
