// URL posting for YouTube Shorts, X, Pinterest, LinkedIn, Snapchat Spotlight
// and Threads. The social route calls these through lib/socialMediaPosters.js.
// Preview never reaches publish(). Live posting downloads a public video only
// when the platform cannot fetch a URL itself (YouTube, X, LinkedIn, Pinterest, Snapchat).

const crypto = require("crypto");

const PLATFORMS = ["youtube", "twitter", "pinterest", "linkedin", "snapchat", "threads"];
const DOWNLOAD_MAX_BYTES = 128 * 1024 * 1024;
const LINKEDIN_VERSION = "202510";
const X_CHUNK = 4 * 1024 * 1024;
const SNAP_CHUNK = 32 * 1024 * 1024;
const SNAP_PROFILE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LABELS = {
  youtube: "YouTube",
  twitter: "X",
  pinterest: "Pinterest",
  linkedin: "LinkedIn",
  snapchat: "Snapchat",
  threads: "Threads",
};

const APP_ENV = {
  youtube: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET"],
  twitter: ["TWITTER_CLIENT_ID", "TWITTER_CLIENT_SECRET"],
  pinterest: ["PINTEREST_CLIENT_ID", "PINTEREST_CLIENT_SECRET"],
  linkedin: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
  snapchat: ["SNAPCHAT_CLIENT_ID", "SNAPCHAT_CLIENT_SECRET"],
  threads: ["THREADS_APP_ID", "THREADS_APP_SECRET"],
};

const PLATFORM_POST_NOTES = {
  youtube: "Posts a public YouTube video by resumable upload (YouTube cannot fetch a link). The title gets #Shorts. YouTube only shelves it as a Short when the file is vertical and at most 3 minutes. Videos sent from here are capped at 128 MB.",
  twitter: "Posts on X with the current media upload (OAuth 2.0 and the media.write scope). The old v1.1 media endpoint is not used. Reconnect X after this change so the account grants media.write. Videos sent from here are capped at 128 MB, and X applies its own length limit for the app's access tier.",
  pinterest: "Creates a video Pin on a board you choose. Pinterest requires a real board id (set PINTEREST_BOARD_ID or pick one). The cover is the first frame unless you give a public cover image.",
  linkedin: "Posts to your personal LinkedIn feed (scopes openid, profile, w_member_social), not a Company Page. Reconnect so LinkedIn can share your member id.",
  snapchat: "Snapchat has no API for a personal account. This submits a Spotlight on a Public Profile through Snap's partner Public Profile API (businessapi.snapchat.com). Snap must approve the app. The video must be 5–300 seconds. A Spotlight starts as submitted and Snap can reject it. Set SNAPCHAT_PUBLIC_PROFILE_ID.",
  threads: "Posts with Meta's Threads API the same way Instagram does: create a container, wait until it is ready, then publish. Text (500 characters), a public image, or a public video.",
};

function gate(platform, env, token) {
  const keys = APP_ENV[platform];
  const configured = keys.every((key) => env && env[key]);
  if (!token && !configured) return `${LABELS[platform]} is not configured (set ${keys.join(" and ")})`;
  if (!token) return `Connect ${LABELS[platform]} first`;
  return null;
}

function boardIdOf(input, env) {
  const raw = (input && input.pinterest && input.pinterest.boardId) || (env && env.PINTEREST_BOARD_ID) || "";
  return String(raw).trim();
}

function profileIdOf(input, env) {
  const raw = (input && input.snapchat && input.snapchat.profileId) || (env && env.SNAPCHAT_PUBLIC_PROFILE_ID) || "";
  return String(raw).trim();
}

function plan(platform, input, env, context, helpers) {
  const errors = [];
  const token = context && context.accessToken;
  const blocked = gate(platform, env, token);
  if (blocked) errors.push(blocked);
  const caption = helpers.validateCaption(input && (input.caption || input.text), platform);
  const videoUrl = input && input.videoUrl;
  const steps = stepsFor(platform, input, env);

  if (platform === "threads") return planThreads(input, env, context, helpers);

  if (platform !== "threads" && !helpers.isPublicHttpsUrl(videoUrl)) errors.push("The video needs a public https address");

  if (platform === "pinterest") {
    const boardId = boardIdOf(input, env);
    if (!blocked && !/^[A-Za-z0-9_-]{1,64}$/.test(boardId)) {
      errors.push("Pinterest needs a board id. Set PINTEREST_BOARD_ID or choose a board");
    }
  }

  if (platform === "snapchat") {
    const profileId = profileIdOf(input, env);
    if (!blocked && !profileId) {
      errors.push("Set SNAPCHAT_PUBLIC_PROFILE_ID (Snapchat Spotlight posts to a Public Profile, not a personal account)");
    } else if (!blocked && !SNAP_PROFILE.test(profileId)) {
      errors.push("SNAPCHAT_PUBLIC_PROFILE_ID should be the Public Profile UUID from Snap's Public Profile API");
    }
    const seconds = input && input.snapchat && Number(input.snapchat.durationSeconds);
    if (seconds > 0 && (seconds < 5 || seconds > 300)) {
      errors.push("Snapchat Spotlight videos must be between 5 and 300 seconds");
    }
  }

  return { ok: errors.length === 0, platform, errors, caption, steps: errors.length ? [] : steps };
}

function planThreads(input, env, context, helpers) {
  const kind = (input && input.kind) || "VIDEO";
  const errors = [];
  const blocked = gate("threads", env, context && context.accessToken);
  if (blocked) errors.push(blocked);
  const caption = helpers.validateCaption(input && (input.caption || input.text), "threads");
  if (!["TEXT", "IMAGE", "VIDEO"].includes(kind)) errors.push("Threads can post text, an image, or a video");
  if (kind === "TEXT" && !caption) errors.push("Write the Threads post");
  if (kind === "IMAGE" && !helpers.isPublicHttpsUrl(input && input.imageUrl)) errors.push("The image needs a public https address");
  if (kind === "VIDEO" && !helpers.isPublicHttpsUrl(input && input.videoUrl)) errors.push("The video needs a public https address");
  const steps = kind === "TEXT"
    ? [
        { what: "create a text container", method: "POST", url: "https://graph.threads.net/v1.0/me/threads" },
        { what: "publish it", method: "POST", url: "https://graph.threads.net/v1.0/me/threads_publish" },
      ]
    : [
        { what: kind === "IMAGE" ? "create an image container" : "create a video container", method: "POST", url: "https://graph.threads.net/v1.0/me/threads" },
        { what: "wait until Threads has processed it", method: "GET", url: "https://graph.threads.net/v1.0/{container_id}" },
        { what: "publish it", method: "POST", url: "https://graph.threads.net/v1.0/me/threads_publish" },
      ];
  return { ok: errors.length === 0, platform: "threads", errors, caption, steps: errors.length ? [] : steps };
}

function stepsFor(platform, input, env) {
  if (platform === "youtube") {
    return [
      { what: "open a resumable upload", method: "POST", url: "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status" },
      { what: "send the video", method: "PUT", url: "{upload_url}" },
    ];
  }
  if (platform === "twitter") {
    return [
      { what: "start the upload", method: "POST", url: "https://api.x.com/2/media/upload/initialize" },
      { what: "send the video", method: "POST", url: "https://api.x.com/2/media/upload/{id}/append" },
      { what: "finish the upload", method: "POST", url: "https://api.x.com/2/media/upload/{id}/finalize" },
      { what: "wait until X has processed it", method: "GET", url: "https://api.x.com/2/media/upload?command=STATUS&media_id={id}" },
      { what: "post it", method: "POST", url: "https://api.x.com/2/tweets" },
    ];
  }
  if (platform === "pinterest") {
    return [
      { what: "register the video", method: "POST", url: "https://api.pinterest.com/v5/media" },
      { what: "upload the video file", method: "POST", url: "{upload_url}" },
      { what: "wait until Pinterest has processed it", method: "GET", url: "https://api.pinterest.com/v5/media/{media_id}" },
      { what: "create the Pin", method: "POST", url: "https://api.pinterest.com/v5/pins" },
    ];
  }
  if (platform === "linkedin") {
    return [
      { what: "read the member id", method: "GET", url: "https://api.linkedin.com/v2/userinfo" },
      { what: "start the video upload", method: "POST", url: "https://api.linkedin.com/rest/videos?action=initializeUpload" },
      { what: "send the video", method: "PUT", url: "{upload_url}" },
      { what: "finish the upload", method: "POST", url: "https://api.linkedin.com/rest/videos?action=finalizeUpload" },
      { what: "wait until the video is ready", method: "GET", url: "https://api.linkedin.com/rest/videos/{urn}" },
      { what: "publish the post", method: "POST", url: "https://api.linkedin.com/rest/posts" },
    ];
  }
  if (platform === "snapchat") {
    const profileId = profileIdOf(input, env) || "{profile_id}";
    return [
      { what: "create an encrypted media container", method: "POST", url: `https://businessapi.snapchat.com/v1/public_profiles/${profileId}/media` },
      { what: "upload the encrypted video", method: "POST", url: "{add_path}" },
      { what: "finish the upload", method: "POST", url: "{finalize_path}" },
      { what: "submit the Spotlight", method: "POST", url: `https://businessapi.snapchat.com/v1/public_profiles/${profileId}/spotlights` },
    ];
  }
  return [];
}

async function readBody(res) {
  if (res && typeof res.json === "function") {
    try {
      const json = await res.json();
      if (json && typeof json === "object") return json;
    } catch { /* empty or not JSON */ }
  }
  if (res && typeof res.text === "function") {
    try {
      const text = await res.text();
      if (!text) return {};
      try { return JSON.parse(text); } catch { return { message: String(text).slice(0, 300) }; }
    } catch { /* already consumed */ }
  }
  return {};
}

function messageOf(json, status) {
  const error = json && json.error;
  return (error && (error.message || error.error_description))
    || (json && (json.message || json.detail || json.display_message || json.title))
    || (json && Array.isArray(json.errors) && json.errors[0] && json.errors[0].message)
    || `the platform answered HTTP ${status}`;
}

async function callJson(fetchImpl, url, { method = "GET", token, body, headers = {}, timeout = 60_000 } = {}) {
  const res = await fetchImpl(url, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  const json = await readBody(res);
  if (!res.ok) {
    const err = new Error(messageOf(json, res.status));
    err.status = res.status;
    throw err;
  }
  return { res, json };
}

async function downloadPublicFile(fetchImpl, url) {
  const res = await fetchImpl(url, { method: "GET", signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Could not read the video (HTTP ${res.status})`);
  const declared = Number(res.headers && res.headers.get && res.headers.get("content-length"));
  if (declared > DOWNLOAD_MAX_BYTES) throw new Error("The video is too big to upload from here (128 MB at most)");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length) throw new Error("The video is empty");
  if (bytes.length > DOWNLOAD_MAX_BYTES) throw new Error("The video is too big to upload from here (128 MB at most)");
  return bytes;
}

function headerValue(res, name) {
  return res && res.headers && typeof res.headers.get === "function" ? res.headers.get(name) : null;
}

function youtubeTitle(caption) {
  let title = String(caption || "").split("\n")[0].trim() || "Short";
  if (!/#shorts\b/i.test(title)) {
    const suffix = " #Shorts";
    title = `${title.slice(0, 100 - suffix.length).trim()}${suffix}`;
  }
  return title.slice(0, 100);
}

function youtubeDescription(caption) {
  let text = String(caption || "").trim();
  if (!/#shorts\b/i.test(text)) text = text ? `${text}\n#Shorts` : "#Shorts";
  return text.slice(0, 5000);
}

async function publishYouTube({ videoUrl, caption }, { accessToken, fetchImpl }) {
  const bytes = await downloadPublicFile(fetchImpl, videoUrl);
  const started = await fetchImpl("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Length": String(bytes.length),
      "X-Upload-Content-Type": "video/mp4",
    },
    body: JSON.stringify({
      snippet: { title: youtubeTitle(caption), description: youtubeDescription(caption), categoryId: "22" },
      status: { privacyStatus: "public", selfDeclaredMadeForKids: false },
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const startedBody = await readBody(started);
  if (!started.ok) throw new Error(messageOf(startedBody, started.status));
  const location = headerValue(started, "location");
  if (!location) throw new Error("YouTube did not start the upload");
  const uploaded = await fetchImpl(location, {
    method: "PUT",
    headers: {
      "Content-Type": "video/mp4",
      "Content-Length": String(bytes.length),
      "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}`,
    },
    body: bytes,
    signal: AbortSignal.timeout(300_000),
  });
  const video = await readBody(uploaded);
  if (!uploaded.ok) throw new Error(messageOf(video, uploaded.status));
  if (!video.id) throw new Error("YouTube returned no video id, so this is not counted as posted");
  return { platform: "youtube", success: true, mediaId: video.id, url: `https://www.youtube.com/shorts/${video.id}` };
}

async function publishX({ videoUrl, caption }, { accessToken, fetchImpl, pollMs, maxPolls }) {
  const bytes = await downloadPublicFile(fetchImpl, videoUrl);
  const init = await callJson(fetchImpl, "https://api.x.com/2/media/upload/initialize", {
    method: "POST",
    token: accessToken,
    body: { media_type: "video/mp4", total_bytes: bytes.length, media_category: "tweet_video" },
  });
  const mediaId = (init.json.data && init.json.data.id) || init.json.id;
  if (!mediaId) throw new Error("X did not start the upload");

  let segment = 0;
  for (let offset = 0; offset < bytes.length; offset += X_CHUNK, segment += 1) {
    const chunk = bytes.subarray(offset, Math.min(offset + X_CHUNK, bytes.length));
    const form = new FormData();
    form.append("segment_index", String(segment));
    form.append("media", new Blob([chunk]), "chunk.mp4");
    const appended = await fetchImpl(`https://api.x.com/2/media/upload/${encodeURIComponent(mediaId)}/append`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
      body: form,
      signal: AbortSignal.timeout(120_000),
    });
    if (!appended.ok) {
      const json = await readBody(appended);
      throw new Error(messageOf(json, appended.status));
    }
  }

  const finalized = await callJson(fetchImpl, `https://api.x.com/2/media/upload/${encodeURIComponent(mediaId)}/finalize`, {
    method: "POST",
    token: accessToken,
    body: {},
  });
  let processing = finalized.json.data && finalized.json.data.processing_info;
  for (let i = 0; processing && i < maxPolls; i += 1) {
    const state = processing.state;
    if (state === "succeeded") { processing = null; break; }
    if (state === "failed") throw new Error(`X could not process the video (${processing.error && processing.error.message || "no reason given"})`);
    if (pollMs) await new Promise((resolve) => setTimeout(resolve, pollMs));
    const status = await callJson(fetchImpl, `https://api.x.com/2/media/upload?command=STATUS&media_id=${encodeURIComponent(mediaId)}`, {
      token: accessToken,
    });
    processing = status.json.data && status.json.data.processing_info;
  }
  if (processing && processing.state !== "succeeded") {
    return { platform: "twitter", success: false, mediaId: String(mediaId), pending: true, error: "X is still processing the video. Nothing was posted" };
  }

  const tweet = await callJson(fetchImpl, "https://api.x.com/2/tweets", {
    method: "POST",
    token: accessToken,
    body: { text: caption, media: { media_ids: [String(mediaId)] } },
  });
  const tweetId = tweet.json.data && tweet.json.data.id;
  if (!tweetId) throw new Error("X returned no post id, so this is not counted as posted");
  return { platform: "twitter", success: true, mediaId: String(mediaId), tweetId: String(tweetId), url: `https://x.com/i/web/status/${tweetId}` };
}

async function publishPinterest({ videoUrl, caption, pinterest }, { accessToken, env, fetchImpl, pollMs, maxPolls }) {
  const boardId = boardIdOf({ pinterest }, env);
  const bytes = await downloadPublicFile(fetchImpl, videoUrl);
  const registered = await callJson(fetchImpl, "https://api.pinterest.com/v5/media", {
    method: "POST",
    token: accessToken,
    body: { media_type: "video" },
  });
  const mediaId = registered.json.media_id;
  const uploadUrl = registered.json.upload_url;
  if (!mediaId || !uploadUrl) throw new Error("Pinterest did not start the upload");

  const form = new FormData();
  const params = registered.json.upload_parameters || {};
  for (const [key, value] of Object.entries(params)) form.append(key, String(value));
  form.append("file", new Blob([bytes], { type: "video/mp4" }), "video.mp4");
  const uploaded = await fetchImpl(uploadUrl, { method: "POST", body: form, signal: AbortSignal.timeout(300_000) });
  if (!uploaded.ok && uploaded.status !== 204) throw new Error(`Pinterest refused the video file (HTTP ${uploaded.status})`);

  let status = "processing";
  for (let i = 0; i < maxPolls; i += 1) {
    if (pollMs) await new Promise((resolve) => setTimeout(resolve, pollMs));
    const checked = await callJson(fetchImpl, `https://api.pinterest.com/v5/media/${encodeURIComponent(mediaId)}`, { token: accessToken });
    status = String(checked.json.status || "").toLowerCase();
    if (status === "succeeded" || status === "failed") break;
  }
  if (status === "failed") throw new Error("Pinterest could not process the video");
  if (status !== "succeeded") {
    return { platform: "pinterest", success: false, mediaId, pending: true, error: "Pinterest is still processing the video. Nothing was pinned" };
  }

  const title = caption.split("\n")[0].slice(0, 100) || "Pin";
  const cover = pinterest && pinterest.coverImageUrl;
  const mediaSource = cover
    ? { source_type: "video_id", media_id: mediaId, cover_image_url: cover }
    : { source_type: "video_id", media_id: mediaId, cover_image_key_frame_time: 0 };
  const pin = await callJson(fetchImpl, "https://api.pinterest.com/v5/pins", {
    method: "POST",
    token: accessToken,
    body: { board_id: boardId, title, description: caption, media_source: mediaSource },
  });
  if (!pin.json.id) throw new Error("Pinterest returned no Pin id, so this is not counted as posted");
  return {
    platform: "pinterest",
    success: true,
    mediaId: pin.json.id,
    url: pin.json.link || `https://www.pinterest.com/pin/${pin.json.id}/`,
    boardId,
  };
}

function linkedInHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    "LinkedIn-Version": LINKEDIN_VERSION,
    "X-Restli-Protocol-Version": "2.0.0",
    "Content-Type": "application/json",
  };
}

async function linkedInPerson(token, fetchImpl, known) {
  if (known && /^urn:li:person:[A-Za-z0-9_-]+$/.test(known)) return known;
  const { json } = await callJson(fetchImpl, "https://api.linkedin.com/v2/userinfo", { token });
  if (!json.sub) throw new Error("LinkedIn did not return a member id. Reconnect LinkedIn (openid and profile)");
  return `urn:li:person:${json.sub}`;
}

async function publishLinkedIn({ videoUrl, caption }, { accessToken, linkedinUrn, fetchImpl, pollMs, maxPolls }) {
  const bytes = await downloadPublicFile(fetchImpl, videoUrl);
  const owner = await linkedInPerson(accessToken, fetchImpl, linkedinUrn);
  const init = await callJson(fetchImpl, "https://api.linkedin.com/rest/videos?action=initializeUpload", {
    method: "POST",
    headers: linkedInHeaders(accessToken),
    body: {
      initializeUploadRequest: {
        owner,
        fileSizeBytes: bytes.length,
        uploadCaptions: false,
        uploadThumbnail: false,
      },
    },
  });
  const value = init.json.value || {};
  const videoUrn = value.video;
  const instructions = Array.isArray(value.uploadInstructions) ? value.uploadInstructions : [];
  if (!videoUrn || !instructions.length) throw new Error("LinkedIn did not start the upload");

  const partIds = [];
  for (const part of instructions) {
    const start = Number(part.firstByte);
    const end = Number(part.lastByte);
    const uploaded = await fetchImpl(part.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/octet-stream" },
      body: bytes.subarray(start, end + 1),
      signal: AbortSignal.timeout(300_000),
    });
    if (!uploaded.ok) throw new Error(`LinkedIn refused part of the video (HTTP ${uploaded.status})`);
    const etag = headerValue(uploaded, "etag");
    if (!etag) throw new Error("LinkedIn did not confirm an uploaded part");
    partIds.push(String(etag).replace(/"/g, ""));
  }

  await callJson(fetchImpl, "https://api.linkedin.com/rest/videos?action=finalizeUpload", {
    method: "POST",
    headers: linkedInHeaders(accessToken),
    body: { finalizeUploadRequest: { video: videoUrn, uploadToken: value.uploadToken || "", uploadedPartIds: partIds } },
  });

  let videoStatus = "PROCESSING";
  for (let i = 0; i < maxPolls; i += 1) {
    if (pollMs) await new Promise((resolve) => setTimeout(resolve, pollMs));
    const checked = await callJson(fetchImpl, `https://api.linkedin.com/rest/videos/${encodeURIComponent(videoUrn)}`, {
      headers: linkedInHeaders(accessToken),
    });
    videoStatus = checked.json.status || videoStatus;
    if (videoStatus === "AVAILABLE" || videoStatus === "PROCESSING_FAILED") break;
  }
  if (videoStatus === "PROCESSING_FAILED") throw new Error("LinkedIn could not process the video");
  if (videoStatus !== "AVAILABLE") {
    return { platform: "linkedin", success: false, mediaId: videoUrn, pending: true, error: "LinkedIn is still processing the video. Nothing was posted" };
  }

  const posted = await fetchImpl("https://api.linkedin.com/rest/posts", {
    method: "POST",
    headers: linkedInHeaders(accessToken),
    body: JSON.stringify({
      author: owner,
      commentary: caption,
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      content: { media: { title: caption.split("\n")[0].slice(0, 100) || "Video", id: videoUrn } },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const json = await readBody(posted);
  if (!posted.ok) throw new Error(messageOf(json, posted.status));
  const postId = headerValue(posted, "x-restli-id") || json.id;
  if (!postId) throw new Error("LinkedIn returned no post id, so this is not counted as posted");
  return { platform: "linkedin", success: true, mediaId: videoUrn, postId, url: `https://www.linkedin.com/feed/update/${encodeURIComponent(postId)}` };
}

/** AES-256-CBC with PKCS7 padding, matching Snap's openssl enc -aes-256-cbc -nosalt sample. */
function encryptSnapMedia(bytes) {
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(16);
  const cipher = crypto.createCipheriv("aes-256-cbc", key, iv);
  const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return { encrypted, keyB64: key.toString("base64"), ivB64: iv.toString("base64") };
}

function snapUrl(path) {
  if (!path) return "";
  if (/^https:\/\//i.test(path)) return path;
  return `https://businessapi.snapchat.com${path.startsWith("/") ? "" : "/"}${path}`;
}

async function publishSnapchat({ videoUrl, caption, snapchat }, { accessToken, env, fetchImpl }) {
  const profileId = profileIdOf({ snapchat }, env);
  const bytes = await downloadPublicFile(fetchImpl, videoUrl);
  const { encrypted, keyB64, ivB64 } = encryptSnapMedia(bytes);
  const created = await callJson(fetchImpl, `https://businessapi.snapchat.com/v1/public_profiles/${profileId}/media`, {
    method: "POST",
    token: accessToken,
    body: { type: "VIDEO", name: "spotlight.mp4", key: keyB64, iv: ivB64 },
  });
  if (created.json.request_status && created.json.request_status !== "SUCCESS") {
    throw new Error(created.json.display_message || "Snapchat did not accept the media");
  }
  const mediaId = created.json.media_id;
  const addPath = snapUrl(created.json.add_path);
  const finalizePath = snapUrl(created.json.finalize_path);
  if (!mediaId || !addPath || !finalizePath) throw new Error("Snapchat did not start the upload");

  let part = 1;
  for (let offset = 0; offset < encrypted.length; offset += SNAP_CHUNK, part += 1) {
    const chunk = encrypted.subarray(offset, Math.min(offset + SNAP_CHUNK, encrypted.length));
    const form = new FormData();
    form.append("action", "ADD");
    form.append("part_number", String(part));
    form.append("file", new Blob([chunk]), "video.enc");
    const added = await fetchImpl(addPath, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
      body: form,
      signal: AbortSignal.timeout(300_000),
    });
    const json = await readBody(added);
    if (!added.ok || (json.request_status && json.request_status !== "SUCCESS")) {
      throw new Error(json.display_message || `Snapchat refused part of the video (HTTP ${added.status})`);
    }
  }

  const finalizeForm = new FormData();
  finalizeForm.append("action", "FINALIZE");
  const finalizedRes = await fetchImpl(finalizePath, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}` },
    body: finalizeForm,
    signal: AbortSignal.timeout(60_000),
  });
  const finalized = await readBody(finalizedRes);
  if (!finalizedRes.ok || (finalized.request_status && finalized.request_status !== "SUCCESS")) {
    throw new Error(finalized.display_message || "Snapchat did not finish the upload");
  }

  const spotlight = await callJson(fetchImpl, `https://businessapi.snapchat.com/v1/public_profiles/${profileId}/spotlights`, {
    method: "POST",
    token: accessToken,
    body: { media_id: mediaId, description: caption, locale: "en_US" },
  });
  if (spotlight.json.request_status && spotlight.json.request_status !== "SUCCESS") {
    throw new Error(spotlight.json.display_message || "Snapchat did not accept the Spotlight");
  }
  const spotlightId = spotlight.json.spotlight_id;
  if (!spotlightId) throw new Error("Snapchat returned no Spotlight id, so this is not counted as posted");
  return {
    platform: "snapchat",
    success: true,
    mediaId: spotlightId,
    url: null,
    note: "Submitted to Spotlight. Snap reviews it before anyone can see it, and may reject it.",
  };
}

async function publishThreads({ kind = "VIDEO", videoUrl, imageUrl, caption }, { accessToken, fetchImpl, pollMs, maxPolls }) {
  const base = "https://graph.threads.net/v1.0";
  const containerBody = { text: caption };
  if (kind === "TEXT") containerBody.media_type = "TEXT";
  else if (kind === "IMAGE") { containerBody.media_type = "IMAGE"; containerBody.image_url = imageUrl; }
  else { containerBody.media_type = "VIDEO"; containerBody.video_url = videoUrl; }

  const container = await callJson(fetchImpl, `${base}/me/threads`, { method: "POST", token: accessToken, body: containerBody });
  if (!container.json.id) throw new Error("Threads returned no container id");

  if (kind !== "TEXT") {
    let state = "IN_PROGRESS";
    for (let i = 0; i < maxPolls && state === "IN_PROGRESS"; i += 1) {
      if (pollMs) await new Promise((resolve) => setTimeout(resolve, pollMs));
      const status = await callJson(fetchImpl, `${base}/${container.json.id}?fields=status,error_message`, { token: accessToken });
      state = status.json.status || "IN_PROGRESS";
      if (state === "ERROR" || state === "EXPIRED") {
        throw new Error(`Threads could not process the post (${status.json.error_message || state})`);
      }
    }
    if (state !== "FINISHED" && state !== "PUBLISHED") {
      return { platform: "threads", success: false, containerId: container.json.id, error: "Threads is still processing the post; nothing was published" };
    }
  }

  const published = await callJson(fetchImpl, `${base}/me/threads_publish`, {
    method: "POST",
    token: accessToken,
    body: { creation_id: container.json.id },
  });
  if (!published.json.id) throw new Error("Threads returned no post id, so this is not counted as posted");
  let permalink = null;
  try {
    const info = await callJson(fetchImpl, `${base}/${published.json.id}?fields=permalink`, { token: accessToken });
    permalink = info.json.permalink || null;
  } catch { /* the post id is enough to count it */ }
  return { platform: "threads", success: true, mediaId: published.json.id, url: permalink };
}

async function publish(platform, input, options) {
  const fetchImpl = options.fetchImpl || fetch;
  const pollMs = options.pollMs !== undefined ? options.pollMs : 5000;
  const maxPolls = options.maxPolls !== undefined ? options.maxPolls : 30;
  const shared = { accessToken: options.accessToken, env: options.env || process.env, fetchImpl, pollMs, maxPolls, linkedinUrn: options.linkedinUrn };
  if (platform === "youtube") return publishYouTube(input, shared);
  if (platform === "twitter") return publishX(input, shared);
  if (platform === "pinterest") return publishPinterest(input, shared);
  if (platform === "linkedin") return publishLinkedIn(input, shared);
  if (platform === "snapchat") return publishSnapchat(input, shared);
  if (platform === "threads") return publishThreads({ ...input, kind: (input && input.kind) || "VIDEO" }, shared);
  throw new Error(`Unsupported platform: ${platform}`);
}

async function listPinterestBoards(accessToken, fetchImpl = fetch) {
  const { json } = await callJson(fetchImpl, "https://api.pinterest.com/v5/boards?page_size=25", { token: accessToken });
  const items = Array.isArray(json.items) ? json.items : [];
  return items
    .filter((board) => board && board.id)
    .map((board) => ({ id: String(board.id), name: board.name || String(board.id), privacy: board.privacy || null }));
}

module.exports = {
  PLATFORMS,
  APP_ENV,
  PLATFORM_POST_NOTES,
  DOWNLOAD_MAX_BYTES,
  plan,
  publish,
  encryptSnapMedia,
  listPinterestBoards,
  youtubeTitle,
};
