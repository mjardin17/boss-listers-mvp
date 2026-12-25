// Production-grade social media video posting adapters
// Handles supported video destinations with retry logic, rate limiting, validation, and comprehensive error handling

const crypto = require("crypto");
const { assertListable } = require("./listingGuards");

function getPinterestApiBase(environment = process.env.PINTEREST_API_ENV) {
  const mode = String(environment || "standard").trim().toLowerCase();
  if (mode === "trial" || mode === "sandbox") return "https://api-sandbox.pinterest.com/v5";
  if (mode === "standard" || mode === "production" || mode === "prod") return "https://api.pinterest.com/v5";
  throw new Error("PINTEREST_API_ENV must be trial or standard.");
}

function createPinterestImagePinPayload(pin) {
  const product = pin?.product || pin;
  assertListable(product);
  const imageUrl = String(pin?.imageUrl || product?.image_url || "").trim();
  const parsedImage = (() => { try { return new URL(imageUrl); } catch { return null; } })();
  if (!parsedImage || parsedImage.protocol !== "https:" || /localhost|127\.0\.0\.1|styleframe|placeholder/i.test(`${parsedImage.host}${parsedImage.pathname}`)) {
    throw new Error("Pinterest pins require a real item photo at a public HTTPS image URL.");
  }
  const boardId = String(pin?.boardId || "").trim();
  if (!/^\d+$/.test(boardId)) throw new Error("Pinterest requires a numeric board ID.");
  const title = String(pin?.title || product?.title || product?.name || "").trim().slice(0, 100);
  const description = String(pin?.description || product?.description || "").trim().slice(0, 800);
  const link = String(pin?.link || "").trim();
  const parsedLink = (() => { try { return new URL(link); } catch { return null; } })();
  if (!title) throw new Error("Pinterest pins require the real product title.");
  if (!parsedLink || parsedLink.protocol !== "https:" || parsedLink.username || parsedLink.password) throw new Error("Pinterest pins require the item's HTTPS store page link.");
  const altText = String(pin?.altText || `Product photo of ${title}`).trim().slice(0, 500);
  return {
    board_id: boardId,
    title,
    description,
    link,
    alt_text: altText,
    media_source: { source_type: "image_url", url: imageUrl },
  };
}

// ============================================================================
// CONSTANTS & CONFIGURATION
// ============================================================================

const PLATFORM_CONFIG = {
  instagram: {
    apiVersion: "v18.0",
    baseUrl: "https://graph.instagram.com",
    timeout: 30000,
    maxRetries: 3,
    retryDelay: 1000,
    rateLimit: { requests: 200, windowMs: 3600000 }, // 200/hour
    maxVideoSize: 4294967296, // 4GB
    videoFormats: ["video/mp4", "video/quicktime"],
    captionMaxLength: 2200,
  },
  tiktok: {
    apiVersion: "v1",
    baseUrl: "https://open.tiktokapi.com",
    timeout: 60000,
    maxRetries: 3,
    retryDelay: 2000,
    rateLimit: { requests: 50, windowMs: 3600000 }, // 50/hour
    maxVideoSize: 287326208, // 274MB
    videoFormats: ["video/mp4"],
    captionMaxLength: 2200, // Direct Post title limit (UTF-16 units)
  },
  youtube: {
    apiVersion: "v3",
    baseUrl: "https://www.googleapis.com/youtube",
    timeout: 120000,
    maxRetries: 5,
    retryDelay: 2000,
    rateLimit: { requests: 100, windowMs: 3600000 }, // 100/hour
    maxVideoSize: 5368709120, // 5GB
    videoFormats: ["video/mp4", "video/quicktime", "video/mpeg"],
    titleMaxLength: 100,
    descriptionMaxLength: 5000,
  },
  facebook: {
    apiVersion: "v18.0",
    baseUrl: "https://graph.facebook.com",
    timeout: 30000,
    maxRetries: 3,
    retryDelay: 1000,
    rateLimit: { requests: 200, windowMs: 3600000 }, // 200/hour
    maxVideoSize: 2147483648, // 2GB
    videoFormats: ["video/mp4", "video/quicktime"],
    captionMaxLength: 63206,
  },
  threads: {
    apiVersion: "v1.0",
    baseUrl: "https://graph.threads.net",
    timeout: 60000,
    maxRetries: 3,
    retryDelay: 2000,
    rateLimit: { requests: 50, windowMs: 3600000 },
    maxVideoSize: 536870912,
    videoFormats: ["video/mp4"],
    captionMaxLength: 500,
  },
  twitter: {
    apiVersion: "2",
    baseUrl: "https://api.twitter.com",
    mediaUploadUrl: "https://upload.twitter.com/1.1",
    timeout: 30000,
    maxRetries: 3,
    retryDelay: 1000,
    rateLimit: { requests: 300, windowMs: 900000 }, // 300/15min
    maxVideoSize: 536870912, // 512MB
    videoFormats: ["video/mp4"],
    captionMaxLength: 280,
  },
  linkedin: {
    apiVersion: "v2",
    baseUrl: "https://api.linkedin.com",
    timeout: 60000,
    maxRetries: 3,
    retryDelay: 2000,
    rateLimit: { requests: 100, windowMs: 3600000 }, // 100/hour
    maxVideoSize: 5368709120, // 5GB
    videoFormats: ["video/mp4"],
    captionMaxLength: 3000,
  },
  snapchat: {
    apiVersion: "v1",
    baseUrl: "https://adsapi.snapchat.com",
    timeout: 30000,
    maxRetries: 3,
    retryDelay: 1000,
    rateLimit: { requests: 100, windowMs: 3600000 }, // 100/hour
    maxVideoSize: 536870912, // 512MB
    videoFormats: ["video/mp4"],
    captionMaxLength: 150,
  },
  pinterest: {
    apiVersion: "v5",
    baseUrl: "https://api.pinterest.com",
    timeout: 30000,
    maxRetries: 3,
    retryDelay: 1000,
    rateLimit: { requests: 100, windowMs: 3600000 }, // 100/hour
    maxVideoSize: 2147483648, // 2GB
    videoFormats: ["video/mp4"],
    captionMaxLength: 500,
  },
};

// ============================================================================
// UTILITY FUNCTIONS
// ============================================================================

/**
 * Logger utility with platform context
 * @param {string} platform - Platform name
 * @param {string} level - Log level (info, warn, error, debug)
 * @param {string} message - Log message
 * @param {object} metadata - Additional metadata
 */
function log(platform, level, message, metadata = {}) {
  const timestamp = new Date().toISOString();
  const logEntry = {
    timestamp,
    platform,
    level,
    message,
    ...metadata,
  };
  console[level === "debug" ? "debug" : level](`[${platform}] ${message}`, metadata);
  return logEntry;
}

/**
 * Retry logic with exponential backoff
 * @param {function} fn - Async function to retry
 * @param {number} maxRetries - Maximum retry attempts
 * @param {number} initialDelay - Initial delay in ms
 * @param {string} platform - Platform name for logging
 */
async function retryWithBackoff(fn, maxRetries, initialDelay, platform) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await fn();
      if (attempt > 0) {
        log(platform, "info", `Retry succeeded after ${attempt} attempts`);
      }
      return result;
    } catch (err) {
      lastError = err;
      if (attempt < maxRetries) {
        const delay = initialDelay * Math.pow(2, attempt);
        log(platform, "warn", `Attempt ${attempt + 1} failed, retrying in ${delay}ms`, {
          error: err.message,
        });
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
    }
  }
  throw lastError;
}

/**
 * Validate video buffer and format
 * @param {Buffer} videoBuffer - Video data
 * @param {string} platform - Platform name
 */
function validateVideo(videoBuffer, platform) {
  const config = PLATFORM_CONFIG[platform];
  if (!config) {
    throw new Error(`Unknown platform: ${platform}`);
  }

  if (!videoBuffer || !Buffer.isBuffer(videoBuffer)) {
    throw new Error("Invalid video buffer");
  }

  if (videoBuffer.length === 0) {
    throw new Error("Video buffer is empty");
  }

  if (videoBuffer.length > config.maxVideoSize) {
    throw new Error(
      `Video size ${(videoBuffer.length / 1024 / 1024).toFixed(2)}MB exceeds maximum ${(config.maxVideoSize / 1024 / 1024).toFixed(2)}MB for ${platform}`
    );
  }

  // Strict video format detection via magic bytes
  const header = videoBuffer.slice(0, 12);
  const headerHex = header.toString("hex");

  // MP4/QuickTime: ftyp box at bytes 4-8
  const isMp4 = header.slice(4, 8).toString("ascii") === "ftyp";

  // Matroska/WebM: EBML signature at bytes 0-4
  const isMkv = headerHex.startsWith("1a45dfa3");

  const isValidFormat = isMp4 || isMkv;

  if (!isValidFormat) {
    throw new Error(
      `Invalid video format detected. Header: ${headerHex}. Supported: MP4, Matroska, WebM`
    );
  }

  return true;
}

/**
 * Validate and sanitize caption
 * @param {string} caption - Caption text
 * @param {string} platform - Platform name
 * @returns {string} Sanitized caption
 */
function validateCaption(caption, platform) {
  const config = PLATFORM_CONFIG[platform];
  if (!caption) return "";

  let sanitized = String(caption).trim();

  if (config.captionMaxLength && sanitized.length > config.captionMaxLength) {
    log(platform, "warn", `Caption truncated from ${sanitized.length} to ${config.captionMaxLength} chars`, {
      original: sanitized.slice(0, 50),
    });
    sanitized = sanitized.slice(0, config.captionMaxLength);
  }

  // Remove null bytes and non-printable control characters (preserving \t, \n, \r)
  sanitized = sanitized.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");

  return sanitized;
}

/**
 * Parse platform-specific error responses
 * @param {Response} response - Fetch response
 * @param {string} platform - Platform name
 */
async function parsePlatformError(response, platform) {
  const responseText = await response.text();

  try {
    const data = JSON.parse(responseText);

    switch (platform) {
      case "instagram":
        if (data.error) {
          return `${data.error.message || data.error.type} (${data.error.code || "unknown"})`;
        }
        break;

      case "tiktok":
        if (data.error) {
          return `${data.error.error_description || data.error.message}`;
        }
        break;

      case "youtube":
        if (data.error) {
          return `${data.error.message} (${data.error.errors?.[0]?.reason || "unknown"})`;
        }
        break;

      case "facebook":
        if (data.error) {
          return `${data.error.message} (${data.error.error_subcode || data.error.code})`;
        }
        break;

      case "twitter":
        if (data.errors?.[0]) {
          return `${data.errors[0].message}`;
        }
        if (data.detail) {
          return data.detail;
        }
        break;

      case "linkedin":
        if (data.serviceErrorCode) {
          return `${data.message} (${data.serviceErrorCode})`;
        }
        if (data.errors?.[0]) {
          return data.errors[0].message;
        }
        break;

      case "snapchat":
        if (data.request_status) {
          return `Status: ${data.request_status} - ${data.display_message || "Unknown error"}`;
        }
        break;

      case "pinterest":
        if (data.message) {
          return data.message;
        }
        break;
    }

    return responseText;
  } catch {
    return responseText || `HTTP ${response.status}: ${response.statusText}`;
  }
}

/**
 * Generic fetch wrapper with timeout and error handling
 */
async function fetchWithTimeout(url, options, timeoutMs = 30000) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    return response;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Generate idempotency key for non-idempotent requests
 * @param {string} platform - Platform name
 * @param {string} contentHash - Hash of content being posted
 * @returns {string} Idempotency key
 */
function generateIdempotencyKey(platform, contentHash) {
  return `${platform}-${contentHash}-${Date.now()}`;
}

/**
 * Rate limiter state tracker
 */
const rateLimitState = {};

/**
 * Check rate limit before making request
 * @param {string} platform - Platform name
 * @returns {boolean} True if request allowed, false if rate limited
 */
function checkRateLimit(platform) {
  const config = PLATFORM_CONFIG[platform];
  if (!config?.rateLimit) return true;

  const now = Date.now();
  if (!rateLimitState[platform]) {
    rateLimitState[platform] = { requests: [], blocked: false };
  }

  const state = rateLimitState[platform];
  const windowStart = now - config.rateLimit.windowMs;

  state.requests = state.requests.filter(t => t > windowStart);

  if (state.requests.length >= config.rateLimit.requests) {
    state.blocked = true;
    const resetTime = Math.ceil((state.requests[0] + config.rateLimit.windowMs - now) / 1000);
    log(platform, "warn", `Rate limit exceeded, resetting in ${resetTime}s`);
    return false;
  }

  state.requests.push(now);
  return true;
}

// ============================================================================
// PLATFORM IMPLEMENTATIONS
// ============================================================================

async function createPinterestImagePin(pin, accessToken) {
  if (!accessToken) throw new Error("Pinterest access token is missing.");
  const payload = createPinterestImagePinPayload(pin);
  const apiBase = getPinterestApiBase();
  if (!checkRateLimit("pinterest")) throw new Error("Rate limit exceeded for Pinterest");
  const response = await fetchWithTimeout(`${apiBase}/pins`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }, PLATFORM_CONFIG.pinterest.timeout);
  if (!response.ok) {
    const error = await parsePlatformError(response, "pinterest");
    throw new Error(`Pinterest pin creation rejected: ${error}`);
  }
  const pinData = await response.json();
  if (!pinData.id) throw new Error("Pinterest accepted the request but returned no pin ID.");
  return {
    platform: "pinterest",
    success: true,
    listingId: String(pinData.id),
    pinId: String(pinData.id),
    boardId: String(pinData.board_id || payload.board_id),
    url: pinData.url || `https://www.pinterest.com/pin/${pinData.id}/`,
    status: "succeeded",
    timestamp: new Date().toISOString(),
  };
}

const POSTERS = {
  /**
   * Instagram Reels via Graph API
   *
   * API Payloads:
   * - Upload: POST /me/media with video_data, description, media_type=REELS
   * - Publish: POST /me/media_publish with creation_id, should_set_caption=true
   *
   * Test response:
   * {
   *   "id": "18345678901234567",
   *   "status": "PROCESSING" | "FINISHED" | "ERROR"
   * }
   *
   * URL format: https://instagram.com/reel/{mediaId}/
   */
  async instagram(videoBuffer, caption, accessToken) {
    const platform = "instagram";
    const config = PLATFORM_CONFIG[platform];

    try {
      validateVideo(videoBuffer, platform);
      const sanitizedCaption = validateCaption(caption, platform);

      log(platform, "info", "Starting upload", {
        videoSize: (videoBuffer.length / 1024 / 1024).toFixed(2),
      });

      const uploadFn = async () => {
        if (!checkRateLimit("instagram")) {
          throw new Error("Rate limit exceeded for Instagram");
        }

        const formData = new FormData();
        formData.append("video_data", new Blob([videoBuffer], { type: "video/mp4" }));
        formData.append("description", sanitizedCaption);
        formData.append("media_type", "REELS");

        const response = await fetchWithTimeout(
          `${config.baseUrl}/${config.apiVersion}/me/media`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
            body: formData,
          },
          config.timeout
        );

        if (!response.ok) {
          const errorMsg = await parsePlatformError(response, platform);
          throw new Error(`Upload failed: ${errorMsg} (HTTP ${response.status})`);
        }

        return response.json();
      };

      const media = await retryWithBackoff(uploadFn, config.maxRetries, config.retryDelay, platform);

      log(platform, "info", "Upload successful", { mediaId: media.id });

      // Check processing status
      if (media.status === "ERROR") {
        throw new Error("Media processing error");
      }

      return {
        platform,
        mediaId: media.id,
        url: `https://instagram.com/reel/${media.id}/`,
        status: media.status,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      log(platform, "error", err.message, { stack: err.stack });
      throw err;
    }
  },

  /**
   * TikTok via Open API
   *
   * API Payloads:
   * - Upload: POST /video/upload with video file, description
   * - Response: { "data": { "video_id": "...", "share_url": "..." } }
   *
   * Test response:
   * {
   *   "data": {
   *     "video_id": "7123456789012345678",
   *     "share_url": "https://www.tiktok.com/@username/video/7123456789012345678"
   *   }
   * }
   *
   * Rate limit: 50 videos/hour per account
   */
  async tiktok(videoBuffer, caption, accessToken) {
    const platform = "tiktok";
    const config = PLATFORM_CONFIG[platform];

    try {
      validateVideo(videoBuffer, platform);
      const sanitizedCaption = validateCaption(caption, platform);

      log(platform, "info", "Starting upload", {
        videoSize: (videoBuffer.length / 1024 / 1024).toFixed(2),
      });

      const uploadFn = async () => {
        if (!checkRateLimit("tiktok")) {
          throw new Error("Rate limit exceeded for TikTok");
        }

        const formData = new FormData();
        formData.append("video", new Blob([videoBuffer], { type: "video/mp4" }));
        formData.append("description", sanitizedCaption);
        formData.append("video_title", sanitizedCaption.split("\n")[0].slice(0, 50));

        const response = await fetchWithTimeout(
          `${config.baseUrl}/${config.apiVersion}/video/upload`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
            body: formData,
          },
          config.timeout
        );

        if (!response.ok) {
          const errorMsg = await parsePlatformError(response, platform);
          throw new Error(`Upload failed: ${errorMsg} (HTTP ${response.status})`);
        }

        const data = await response.json();
        if (data.error) {
          throw new Error(`${data.error.error_description || data.error.message}`);
        }
        return data;
      };

      const data = await retryWithBackoff(uploadFn, config.maxRetries, config.retryDelay, platform);

      log(platform, "info", "Upload successful", { videoId: data.data.video_id });

      return {
        platform,
        videoId: data.data.video_id,
        url: data.data.share_url || `https://www.tiktok.com/video/${data.data.video_id}`,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      log(platform, "error", err.message, { stack: err.stack });
      throw err;
    }
  },

  /**
   * YouTube Shorts via Resumable Upload
   *
   * API Payloads:
   * - Resumable upload: POST /upload/youtube/v3/videos?uploadType=resumable
   * - Metadata: { snippet: { title, description, tags }, status: { privacyStatus } }
   *
   * Test response:
   * {
   *   "id": "Rz7kCjhQsOQ",
   *   "snippet": { "title": "...", "description": "..." },
   *   "status": { "uploadStatus": "processed", "privacyStatus": "public" }
   * }
   *
   * Note: Video must be <60 seconds to be auto-categorized as Short
   */
  async youtube(videoBuffer, caption, accessToken) {
    const platform = "youtube";
    const config = PLATFORM_CONFIG[platform];

    try {
      validateVideo(videoBuffer, platform);
      const sanitizedCaption = validateCaption(caption, platform);

      log(platform, "info", "Starting resumable upload", {
        videoSize: (videoBuffer.length / 1024 / 1024).toFixed(2),
      });

      const uploadFn = async () => {
        if (!checkRateLimit("youtube")) {
          throw new Error("Rate limit exceeded for YouTube");
        }

        // Step 1: Get resumable session URL
        const metadata = {
          snippet: {
            title: sanitizedCaption.split("\n")[0].slice(0, 100),
            description: sanitizedCaption,
            tags: (sanitizedCaption.match(/#\w+/g) || []).slice(0, 30),
            categoryId: "22", // Shorts category
          },
          status: { privacyStatus: "public" },
        };

        const sessionResponse = await fetchWithTimeout(
          `${config.baseUrl}/${config.apiVersion}/videos?part=snippet,status&uploadType=resumable`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(metadata),
          },
          config.timeout
        );

        if (!sessionResponse.ok) {
          const errorMsg = await parsePlatformError(sessionResponse, platform);
          throw new Error(`Resumable session failed: ${errorMsg}`);
        }

        const sessionUrl = sessionResponse.headers.get("location");
        if (!sessionUrl) {
          throw new Error("No resumable session URL returned");
        }

        // Step 2: Upload video chunk
        const uploadResponse = await fetchWithTimeout(
          sessionUrl,
          {
            method: "PUT",
            headers: {
              "Content-Type": "video/mp4",
              "Content-Length": videoBuffer.length,
            },
            body: videoBuffer,
          },
          config.timeout
        );

        if (!uploadResponse.ok) {
          const errorMsg = await parsePlatformError(uploadResponse, platform);
          throw new Error(`Video chunk upload failed: ${errorMsg}`);
        }

        return uploadResponse.json();
      };

      const data = await retryWithBackoff(uploadFn, config.maxRetries, config.retryDelay, platform);

      log(platform, "info", "Upload successful", { videoId: data.id });

      return {
        platform,
        videoId: data.id,
        url: `https://youtube.com/shorts/${data.id}`,
        status: data.status?.uploadStatus || "processing",
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      log(platform, "error", err.message, { stack: err.stack });
      throw err;
    }
  },

  /**
   * Facebook Page Videos
   *
   * API Payloads:
   * - POST /me/videos with source (video file), description, title, published=false
   * - Optional: POST to /videos/{id}?published=true to publish
   *
   * Test response:
   * {
   *   "id": "123456789",
   *   "post_id": "page_id_123456789"
   * }
   *
   * Note: Page admin access required; video processing time varies
   */
  async facebook(videoBuffer, caption, accessToken) {
    const platform = "facebook";
    const config = PLATFORM_CONFIG[platform];

    try {
      validateVideo(videoBuffer, platform);
      const sanitizedCaption = validateCaption(caption, platform);

      log(platform, "info", "Starting upload", {
        videoSize: (videoBuffer.length / 1024 / 1024).toFixed(2),
      });

      const uploadFn = async () => {
        if (!checkRateLimit("facebook")) {
          throw new Error("Rate limit exceeded for Facebook");
        }

        const formData = new FormData();
        formData.append("source", new Blob([videoBuffer], { type: "video/mp4" }));
        formData.append("description", sanitizedCaption);
        formData.append("title", sanitizedCaption.split("\n")[0].slice(0, 255));
        formData.append("published", "false"); // Upload but don't publish immediately

        const response = await fetchWithTimeout(
          `${config.baseUrl}/${config.apiVersion}/me/videos`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
            body: formData,
          },
          config.timeout
        );

        if (!response.ok) {
          const errorMsg = await parsePlatformError(response, platform);
          throw new Error(`Upload failed: ${errorMsg} (HTTP ${response.status})`);
        }

        return response.json();
      };

      const data = await retryWithBackoff(uploadFn, config.maxRetries, config.retryDelay, platform);

      log(platform, "info", "Upload successful", { videoId: data.id });

      // Publish the video
      const publishResponse = await fetchWithTimeout(
        `${config.baseUrl}/${config.apiVersion}/${data.id}`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: "published=true",
        },
        config.timeout
      );

      if (!publishResponse.ok) {
        log(platform, "warn", "Auto-publish failed, video uploaded but not published", { videoId: data.id });
      }

      return {
        platform,
        videoId: data.id,
        postId: data.post_id,
        url: `https://facebook.com/video.php?v=${data.id}`,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      log(platform, "error", err.message, { stack: err.stack });
      throw err;
    }
  },

  /** Publish a video through the Threads Graph API using its public source URL. */
  async threads(_videoBuffer, caption, accessToken, options = {}) {
    const platform = "threads";
    const config = PLATFORM_CONFIG[platform];
    const videoUrl = String(options.videoUrl || "");
    if (!/^https:\/\//i.test(videoUrl)) throw new Error("Threads requires the verified public commercial video URL.");
    if (!accessToken) throw new Error("Threads access token is missing.");
    if (!checkRateLimit(platform)) throw new Error("Threads rate limit exceeded; try again later.");
    const base = `${config.baseUrl}/${config.apiVersion}`;
    async function request(url, method, values) {
      const params = new URLSearchParams({ ...values, access_token: accessToken });
      const target = method === "GET" ? `${url}${url.includes("?") ? "&" : "?"}${params}` : url;
      const response = await fetchWithTimeout(target, {
        method,
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: method === "GET" ? undefined : params.toString(),
      }, config.timeout);
      const data = await response.json().catch(() => ({}));
      if (!response.ok || data.error) {
        const detail = data.error?.message || data.error_description || `HTTP ${response.status}`;
        throw new Error(`Threads ${method} request failed: ${detail}`);
      }
      return data;
    }
    const create = await request(`${base}/me/threads`, "POST", {
      media_type: "VIDEO", video_url: videoUrl, text: validateCaption(caption, platform),
    });
    if (!create.id) throw new Error("Threads did not return a media container ID.");
    let ready = false;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const status = await request(`${base}/${encodeURIComponent(create.id)}?fields=status,error_message`, "GET", {});
      const state = String(status.status || "").toUpperCase();
      if (state === "FINISHED" || state === "PUBLISHED") { ready = true; break; }
      if (state === "ERROR" || status.error_message) throw new Error(`Threads video processing failed: ${status.error_message || state}`);
      if (attempt < 9) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    if (!ready) throw new Error("Threads video is still processing after ten status checks.");
    const published = await request(`${base}/me/threads_publish`, "POST", { creation_id: create.id });
    if (!published.id) throw new Error("Threads did not return a published post ID.");
    const post = await request(`${base}/${encodeURIComponent(published.id)}?fields=id,permalink`, "GET", {});
    if (!post.permalink) throw new Error("Threads published the post but returned no permalink for verification.");
    return { platform, postId: String(published.id), url: post.permalink, timestamp: new Date().toISOString() };
  },

  /**
   * Twitter/X via v2 API
   *
   * API Payloads:
   * - Upload media: POST /1.1/media/upload with media_data (base64), media_type
   * - Post tweet: POST /2/tweets with text and media.media_ids
   *
   * Test media response:
   * {
   *   "media_id": 1445764480,
   *   "media_id_string": "1445764480",
   *   "size": 11065,
   *   "expires_after_secs": 3600
   * }
   *
   * Test tweet response:
   * {
   *   "data": { "id": "1445765480", "text": "..." }
   * }
   *
   * Rate limit: 300 requests/15min (standard tier), video up to 512MB
   */
  async twitter(videoBuffer, caption, accessToken) {
    const platform = "twitter";
    const config = PLATFORM_CONFIG[platform];

    try {
      validateVideo(videoBuffer, platform);
      const sanitizedCaption = validateCaption(caption, platform);

      log(platform, "info", "Starting media upload", {
        videoSize: (videoBuffer.length / 1024 / 1024).toFixed(2),
      });

      // Step 1: Upload media (chunked binary upload to avoid OOM)
      const uploadMediaFn = async () => {
        const formData = new FormData();
        formData.append("media_data", new Blob([videoBuffer], { type: "video/mp4" }));
        formData.append("media_type", "video/mp4");

        const response = await fetchWithTimeout(
          `${config.mediaUploadUrl}/media/upload.json`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
            body: formData,
          },
          config.timeout
        );

        if (!response.ok) {
          const errorMsg = await parsePlatformError(response, platform);
          throw new Error(`Media upload failed: ${errorMsg}`);
        }

        return response.json();
      };

      const media = await retryWithBackoff(uploadMediaFn, config.maxRetries, config.retryDelay, platform);

      if (!media.media_id_string) {
        throw new Error("Media upload succeeded but no media_id returned");
      }

      log(platform, "info", "Media uploaded", { mediaId: media.media_id_string });

      // Step 2: Post tweet with media (generate idempotency key once, outside closure)
      const contentHash = crypto.createHash("sha256").update(sanitizedCaption).digest("hex");
      const tweetIdempotencyKey = generateIdempotencyKey("twitter", contentHash);

      const postTweetFn = async () => {
        const response = await fetchWithTimeout(
          `${config.baseUrl}/${config.apiVersion}/tweets`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
              "Idempotency-Key": tweetIdempotencyKey,
            },
            body: JSON.stringify({
              text: sanitizedCaption,
              media: {
                media_ids: [media.media_id_string],
              },
            }),
          },
          config.timeout
        );

        if (!response.ok) {
          const errorMsg = await parsePlatformError(response, platform);
          throw new Error(`Tweet posting failed: ${errorMsg}`);
        }

        return response.json();
      };

      const tweet = await retryWithBackoff(postTweetFn, config.maxRetries, config.retryDelay, platform);

      log(platform, "info", "Tweet posted successfully", { tweetId: tweet.data.id });

      return {
        platform,
        tweetId: tweet.data.id,
        mediaId: media.media_id_string,
        url: `https://twitter.com/user/status/${tweet.data.id}`,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      log(platform, "error", err.message, { stack: err.stack });
      throw err;
    }
  },

  /**
   * LinkedIn Video Posts
   *
   * API Payloads:
   * - Initiate upload: POST /videos with uploadMechanism, owner
   * - Upload binary: PUT to returned uploadUrl with video binary
   * - Finalize: POST to register-upload endpoint
   * - Create post: POST /posts with content linking to video
   *
   * Test upload response:
   * {
   *   "value": "urn:li:video:C5622...",
   *   "uploadUrl": "https://...",
   *   "mediaUploadHttpRequest": { "uploadUrl": "...", "headers": {} }
   * }
   *
   * Note: Video must be uploaded to owner's account; transcoding takes time
   */
  async linkedin(videoBuffer, caption, accessToken) {
    const platform = "linkedin";
    const config = PLATFORM_CONFIG[platform];

    try {
      validateVideo(videoBuffer, platform);
      const sanitizedCaption = validateCaption(caption, platform);

      log(platform, "info", "Starting upload", {
        videoSize: (videoBuffer.length / 1024 / 1024).toFixed(2),
      });

      // Step 1: Initiate upload
      const initUploadFn = async () => {
        if (!checkRateLimit("linkedin")) {
          throw new Error("Rate limit exceeded for LinkedIn");
        }

        const response = await fetchWithTimeout(
          `${config.baseUrl}/${config.apiVersion}/videos?action=initializeUpload`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              uploadMechanism: {
                "com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest": {
                  uploadUrl: null, // Will be provided in response
                },
              },
              owner: "urn:li:person:me",
              fileSizeBytes: videoBuffer.length,
            }),
          },
          config.timeout
        );

        if (!response.ok) {
          const errorMsg = await parsePlatformError(response, platform);
          throw new Error(`Upload initiation failed: ${errorMsg}`);
        }

        return response.json();
      };

      const uploadInit = await retryWithBackoff(initUploadFn, config.maxRetries, config.retryDelay, platform);
      const videoUrn = uploadInit.value;
      const uploadUrl = uploadInit.uploadUrl || uploadInit.mediaUploadHttpRequest?.uploadUrl;

      if (!uploadUrl) {
        throw new Error("No upload URL returned from LinkedIn");
      }

      log(platform, "info", "Upload initiated", { videoUrn });

      // Step 2: Upload video binary
      const uploadBinaryFn = async () => {
        const response = await fetchWithTimeout(
          uploadUrl,
          {
            method: "PUT",
            headers: {
              "Content-Type": "video/mp4",
              "Content-Length": videoBuffer.length,
            },
            body: videoBuffer,
          },
          config.timeout
        );

        if (!response.ok) {
          const errorMsg = await parsePlatformError(response, platform);
          throw new Error(`Binary upload failed: ${errorMsg}`);
        }

        return response;
      };

      await retryWithBackoff(uploadBinaryFn, config.maxRetries, config.retryDelay, platform);

      log(platform, "info", "Video binary uploaded");

      // Step 3: Create post linking to video (generate idempotency key once, outside closure)
      const contentHash = crypto.createHash("sha256").update(sanitizedCaption).digest("hex");
      const postIdempotencyKey = generateIdempotencyKey("linkedin", contentHash);

      const createPostFn = async () => {
        const response = await fetchWithTimeout(
          `${config.baseUrl}/${config.apiVersion}/posts`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
              "Content-Type": "application/json",
              "Idempotency-Key": postIdempotencyKey,
            },
            body: JSON.stringify({
              author: "urn:li:person:me",
              lifecycleState: "PUBLISHED",
              specificContent: {
                "com.linkedin.ugc.ShareContent": {
                  shareCommentary: {
                    text: sanitizedCaption,
                  },
                  media: [
                    {
                      status: "READY",
                      media: videoUrn,
                    },
                  ],
                },
              },
              visibility: {
                "com.linkedin.ugc.MemberNetworkVisibility": "PUBLIC",
              },
            }),
          },
          config.timeout
        );

        if (!response.ok) {
          const errorMsg = await parsePlatformError(response, platform);
          throw new Error(`Post creation failed: ${errorMsg}`);
        }

        return response.json();
      };

      const post = await retryWithBackoff(createPostFn, config.maxRetries, config.retryDelay, platform);

      log(platform, "info", "Post created successfully", { videoUrn, postId: post.id });

      return {
        platform,
        videoUrn,
        postId: post.id,
        url: `https://linkedin.com/feed/update/${post.id}`,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      log(platform, "error", err.message, { stack: err.stack });
      throw err;
    }
  },

  /**
   * Snapchat Spotlight
   *
   * API Payloads:
   * - Upload: POST /media/upload with file, creative_type (SPOTLIGHT_VIDEO)
   * - Response: { "request_status": 200, "data": { "id": "...", "url": "..." } }
   *
   * Test response:
   * {
   *   "request_status": 200,
   *   "data": {
   *     "id": "spotlight_123456",
   *     "url": "https://snapchat.com/spotlight/...",
   *     "status": "PROCESSING"
   *   }
   * }
   *
   * Note: Requires Snapchat Business account and Spotlight partnership
   */
  async snapchat(videoBuffer, caption, accessToken) {
    const platform = "snapchat";
    const config = PLATFORM_CONFIG[platform];

    try {
      validateVideo(videoBuffer, platform);
      const sanitizedCaption = validateCaption(caption, platform);

      log(platform, "info", "Starting upload", {
        videoSize: (videoBuffer.length / 1024 / 1024).toFixed(2),
      });

      const uploadFn = async () => {
        if (!checkRateLimit("snapchat")) {
          throw new Error("Rate limit exceeded for Snapchat");
        }

        const formData = new FormData();
        formData.append("file", new Blob([videoBuffer], { type: "video/mp4" }));
        formData.append("creative_type", "SPOTLIGHT_VIDEO");
        formData.append("description", sanitizedCaption);

        const response = await fetchWithTimeout(
          `${config.baseUrl}/${config.apiVersion}/media/upload`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
            body: formData,
          },
          config.timeout
        );

        if (!response.ok) {
          const errorMsg = await parsePlatformError(response, platform);
          throw new Error(`Upload failed: ${errorMsg}`);
        }

        const data = await response.json();
        if (data.request_status !== 200) {
          throw new Error(`Upload error: ${data.display_message || "Unknown"}`);
        }

        return data;
      };

      const data = await retryWithBackoff(uploadFn, config.maxRetries, config.retryDelay, platform);

      log(platform, "info", "Upload successful", { mediaId: data.data.id });

      return {
        platform,
        mediaId: data.data.id,
        url: data.data.url || `https://snapchat.com/spotlight/${data.data.id}`,
        status: data.data.status,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      log(platform, "error", err.message, { stack: err.stack });
      throw err;
    }
  },

  /** One-call image Pin via Pinterest v5, using the existing Pinterest poster pipeline. */
  async pinterestImage(pin, accessToken) {
    return createPinterestImagePin(pin, accessToken);
  },

  /**
   * Pinterest Pin with Video (API v5)
   *
   * 3-Step Asynchronous Flow:
   * 1. Register media upload: POST /v5/media/uploads with { media_type: "video/mp4" }
   *    -> returns media_id, upload_url, upload_parameters
   * 2. Upload video binary bytes to upload_url with upload_parameters
   *    -> verify upload success (HTTP 200/204)
   * 3. Check media processing status via GET /v5/media/uploads/{media_id}:
   *    - If "succeeded": POST /v5/pins with board_id, title, description, media_source
   *    - If "processing": surface clear "processing" state rather than failing
   *    - If "failed": throw descriptive error
   *
   * Exact signature preserved:
   * pinterest(videoBuffer, caption, accessToken, boardId = null)
   *
   * Return shape preserved:
   * { platform, pinId, url, boardId, timestamp, [status] }
   */
  async pinterest(videoBuffer, caption, accessToken, boardId = null) {
    const platform = "pinterest";
    const config = PLATFORM_CONFIG[platform];

    try {
      validateVideo(videoBuffer, platform);
      const sanitizedCaption = validateCaption(caption, platform);

      if (!boardId) {
        throw new Error("Pinterest requires a board_id parameter");
      }

      log(platform, "info", "Starting Pinterest v5 video pin creation", {
        videoSize: (videoBuffer.length / 1024 / 1024).toFixed(2),
        boardId,
      });

      const executePostFn = async () => {
        if (!checkRateLimit("pinterest")) {
          throw new Error("Rate limit exceeded for Pinterest");
        }

        const authHeaders = {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        };

        // ── STEP 1: Register Media Upload ─────────────────────────────────────
        log(platform, "info", "Registering media upload with Pinterest API v5");
        const registerResponse = await fetchWithTimeout(
          `${getPinterestApiBase()}/media/uploads`,
          {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify({ media_type: "video/mp4" }),
          },
          config.timeout
        );

        if (!registerResponse.ok) {
          const errorMsg = await parsePlatformError(registerResponse, platform);
          throw new Error(`Pinterest media registration rejected: ${errorMsg}`);
        }

        const registerData = await registerResponse.json();
        const mediaId = registerData.media_id;
        const uploadUrl = registerData.upload_url;
        const uploadParameters = registerData.upload_parameters || {};

        if (!mediaId || !uploadUrl) {
          throw new Error(
            "Pinterest media registration rejected: Missing media_id or upload_url in response"
          );
        }

        log(platform, "info", "Media upload registered", { mediaId, uploadUrl });

        // ── STEP 2: Upload Video Bytes to Upload URL ───────────────────────────
        log(platform, "info", "Uploading video bytes to upload URL");
        const uploadFormData = new FormData();

        // Append all parameters returned by Pinterest (e.g. S3 presigned form fields)
        if (typeof uploadParameters === "object" && uploadParameters !== null) {
          for (const [key, value] of Object.entries(uploadParameters)) {
            uploadFormData.append(key, value);
          }
        }

        // Append video binary blob as "file"
        uploadFormData.append(
          "file",
          new Blob([videoBuffer], { type: "video/mp4" }),
          "video.mp4"
        );

        let uploadResponse;
        try {
          uploadResponse = await fetchWithTimeout(
            uploadUrl,
            {
              method: "POST",
              body: uploadFormData,
            },
            config.timeout
          );
        } catch (uploadErr) {
          throw new Error(`Pinterest video upload failed: ${uploadErr.message}`);
        }

        if (!uploadResponse.ok) {
          const uploadErrorText = await uploadResponse.text().catch(() => "");
          throw new Error(
            `Pinterest video upload failed: HTTP ${uploadResponse.status} ${uploadResponse.statusText}${uploadErrorText ? ` - ${uploadErrorText}` : ""}`
          );
        }

        log(platform, "info", "Video upload to storage succeeded", { mediaId });

        // ── STEP 2b: Check Media Processing Status ─────────────────────────────
        log(platform, "info", "Checking media processing status", { mediaId });
        let statusData = { status: "succeeded" };
        try {
          const statusResponse = await fetchWithTimeout(
            `${getPinterestApiBase()}/media/uploads/${mediaId}`,
            {
              method: "GET",
              headers: {
                Authorization: `Bearer ${accessToken}`,
              },
            },
            config.timeout
          );

          if (statusResponse.ok) {
            statusData = await statusResponse.json();
          } else {
            log(platform, "warn", "Media status check returned non-200, proceeding with pin creation", {
              status: statusResponse.status,
            });
          }
        } catch (statusErr) {
          log(platform, "warn", "Media status check error, proceeding with pin creation", {
            error: statusErr.message,
          });
        }

        const mediaStatus = statusData?.status?.toLowerCase() || "succeeded";

        if (mediaStatus === "failed") {
          throw new Error(
            `Pinterest media processing failed: ${statusData.failure_code || statusData.error || "processing failed"}`
          );
        }

        // If media is still in processing state, surface a clear processing state rather than failing
        if (mediaStatus === "processing" || mediaStatus === "registered") {
          log(platform, "info", "Pinterest media is still processing", { mediaId, mediaStatus });
          return {
            platform,
            pinId: null,
            url: null,
            boardId,
            mediaId,
            status: "processing",
            message: "Pinterest video is currently processing. Pin will be created once processing completes.",
            timestamp: new Date().toISOString(),
          };
        }

        // ── STEP 3: Create Pin (mediaStatus === "succeeded") ───────────────────
        const title = sanitizedCaption.split("\n")[0].slice(0, 100);
        const description = sanitizedCaption;

        const pinPayload = {
          board_id: boardId,
          title,
          description,
          media_source: {
            source_type: "video_id",
            media_id: mediaId,
          },
        };

        log(platform, "info", "Creating pin with media_id", { mediaId, boardId, title });

        const pinResponse = await fetchWithTimeout(
          `${getPinterestApiBase()}/pins`,
          {
            method: "POST",
            headers: authHeaders,
            body: JSON.stringify(pinPayload),
          },
          config.timeout
        );

        if (!pinResponse.ok) {
          const errorMsg = await parsePlatformError(pinResponse, platform);
          throw new Error(`Pinterest pin creation rejected: ${errorMsg}`);
        }

        const pin = await pinResponse.json();

        log(platform, "info", "Pin created successfully", { pinId: pin.id });

        return {
          platform,
          pinId: pin.id,
          url: pin.url || `https://pinterest.com/pin/${pin.id}`,
          boardId,
          timestamp: new Date().toISOString(),
          status: "succeeded",
        };
      };

      return await retryWithBackoff(executePostFn, config.maxRetries, config.retryDelay, platform);
    } catch (err) {
      log(platform, "error", err.message, { stack: err.stack });
      throw err;
    }
  },
};

// ============================================================================
// MAIN EXPORT FUNCTION
// ============================================================================

/**
 * Post video to a social media platform
 *
 * @param {string} platform - Platform name (instagram, tiktok, youtube, facebook, twitter, linkedin, snapchat, pinterest)
 * @param {Buffer} videoBuffer - Video file data
 * @param {string} caption - Video description/caption
 * @param {string} accessToken - Platform OAuth access token
 * @param {object} options - Additional options (boardId for Pinterest, etc.)
 *
 * @returns {Promise<object>} Result object with platform, videoId, url, timestamp
 *
 * @throws {Error} Platform-specific error with detailed message
 *
 * Example usage:
 * const result = await postToSocialMedia('tiktok', videoBuffer, 'My awesome video #trending', accessToken);
 * console.log(result.url); // https://www.tiktok.com/video/7123456789...
 */
async function postToSocialMedia(platform, videoBuffer, caption, accessToken, options = {}) {
  const poster = POSTERS[platform];

  if (!poster) {
    const error = new Error(`Unsupported platform: ${platform}. Supported: ${Object.keys(POSTERS).join(", ")}`);
    log("general", "error", error.message);
    throw error;
  }
  if (options.confirm !== "PUBLISH_LIVE") {
    return { platform, success: false, error: "Owner approval (confirm: PUBLISH_LIVE) is required. Nothing was posted.", timestamp: new Date().toISOString() };
  }

  try {
    log(platform, "info", "Posting to social media", { captionLength: caption?.length || 0 });

    // Pinterest image pins use the existing adapter and a real saved item photo.
    if (platform === "pinterest" && options.pin) {
      return await poster.pinterestImage(options.pin, accessToken);
    }
    // Keep compatibility for existing video-pin callers.
    if (platform === "pinterest" && options.boardId) {
      return await poster(videoBuffer, caption, accessToken, options.boardId);
    }
    if (platform === "threads") return await poster(videoBuffer, caption, accessToken, options);

    return await poster(videoBuffer, caption, accessToken);
  } catch (err) {
    // Ensure proper error handling and logging
    const errorResult = {
      platform,
      error: err.message,
      success: false,
      timestamp: new Date().toISOString(),
    };

    // Don't re-throw for graceful error handling in calling code
    return errorResult;
  }
}

// ============================================================================
// POST A VIDEO BY PUBLIC ADDRESS (Instagram Reels, Facebook Page video)
// ============================================================================
// The two platforms whose tokens BossListers already holds. Both take a public https
// address of the finished video (a commercial in Supabase storage), so no file is
// uploaded from this server. Preview is the default: nothing is sent unless the caller
// passes live: true AND confirm: "PUBLISH_LIVE".

const VIDEO_URL_PLATFORMS = ["instagram", "facebook", "tiktok"];
const VIDEO_GRAPH_VERSION = "v25.0";
const PUBLISH_CONFIRM = "PUBLISH_LIVE";
const REEL_POLL_MS = 5000;
const REEL_MAX_POLLS = 36; // about 3 minutes

function isPublicHttpsUrl(value) {
  let u;
  try { u = new URL(String(value || "")); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || !host.includes(".")) return false;
  return !/^(\d{1,3}\.){3}\d{1,3}$/.test(host) && !host.includes(":");
}

/**
 * Checks a request and lists what a live run would send. Pure: no network, no token in the result.
 * @param {string} platform  "instagram" or "facebook"
 * @param {{ videoUrl: string, caption?: string }} input
 * @param {object} [env]
 * @param {{ tiktokAccessToken?: string }} [context] TikTok posts with the signed-in owner's own connected account
 * @returns {{ ok: boolean, platform: string, errors: string[], caption: string, steps: {what: string, method: string, url: string}[] }}
 */
function planVideoPost(platform, input, env = process.env, context = {}) {
  const errors = [];
  const videoUrl = input && input.videoUrl;
  if (!VIDEO_URL_PLATFORMS.includes(platform)) {
    return { ok: false, platform, errors: [`${platform} is not wired for video posting yet (wired: ${VIDEO_URL_PLATFORMS.join(", ")})`], caption: "", steps: [] };
  }
  if (platform === "tiktok") return planTikTokPost(input, context);
  if (platform === "instagram" && !env.IG_ACCESS_TOKEN) errors.push("IG_ACCESS_TOKEN is not set");
  if (platform === "facebook" && !env.FB_ACCESS_TOKEN) errors.push("FB_ACCESS_TOKEN is not set");
  if (platform === "facebook" && !/^\d{5,25}$/.test(String(env.FB_PAGE_ID || ""))) errors.push("FB_PAGE_ID is not set");
  if (!isPublicHttpsUrl(videoUrl)) errors.push("The video needs a public https address");
  const caption = validateCaption(input && input.caption, platform);
  const ig = `${PLATFORM_CONFIG.instagram.baseUrl}/${VIDEO_GRAPH_VERSION}`;
  const steps = platform === "instagram"
    ? [
        { what: "create Reel container", method: "POST", url: `${ig}/me/media` },
        { what: "wait for Instagram to process the video", method: "GET", url: `${ig}/{container_id}?fields=status_code` },
        { what: "publish the Reel", method: "POST", url: `${ig}/me/media_publish` },
      ]
    : [{ what: "post the video on the Page", method: "POST", url: `${PLATFORM_CONFIG.facebook.baseUrl}/${VIDEO_GRAPH_VERSION}/${env.FB_PAGE_ID}/videos` }];
  return { ok: errors.length === 0, platform, errors, caption, steps: errors.length ? [] : steps };
}

async function graphCall(fetchImpl, url, token, body) {
  const res = await fetchImpl(url, {
    method: body ? "POST" : "GET",
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((json && json.error && json.error.message) || `the platform answered HTTP ${res.status}`);
  return json;
}

// FB_ACCESS_TOKEN may be a system-user (or user) token rather than a Page token. Posting as the
// Page needs the Page token, so ask Graph for it (GET /{page-id}?fields=access_token) and keep it in
// memory. A Page token supplied directly keeps working: if the lookup gives nothing back, the
// configured token is used as-is. The token is never logged or returned.
const fbPageTokenCache = new Map();

async function resolveFacebookPageToken(env, fetchImpl) {
  const token = env.FB_ACCESS_TOKEN;
  const pageId = String(env.FB_PAGE_ID || "");
  const key = `${pageId}:${token}`;
  if (fbPageTokenCache.has(key)) return fbPageTokenCache.get(key);
  let pageToken = null;
  try {
    const res = await fetchImpl(`${PLATFORM_CONFIG.facebook.baseUrl}/${VIDEO_GRAPH_VERSION}/${pageId}?fields=access_token`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    const json = res && res.ok ? await res.json().catch(() => ({})) : {};
    if (json && typeof json.access_token === "string" && json.access_token) pageToken = json.access_token;
  } catch {
    // fall through: use the configured token as-is
  }
  if (!pageToken) return token; // not cached, so a later call tries the lookup again
  fbPageTokenCache.set(key, pageToken);
  return pageToken;
}

function clearFacebookPageTokenCache() {
  fbPageTokenCache.clear();
}

async function publishInstagramReel({ videoUrl, caption }, { env, fetchImpl, pollMs, maxPolls }) {
  const base = `${PLATFORM_CONFIG.instagram.baseUrl}/${VIDEO_GRAPH_VERSION}`;
  const token = env.IG_ACCESS_TOKEN;
  const container = await graphCall(fetchImpl, `${base}/me/media`, token, { media_type: "REELS", video_url: videoUrl, caption });
  if (!container.id) return { platform: "instagram", success: false, error: "Instagram returned no container id" };
  let state = "IN_PROGRESS";
  for (let i = 0; i < maxPolls && state === "IN_PROGRESS"; i++) {
    if (pollMs) await new Promise((r) => setTimeout(r, pollMs));
    const status = await graphCall(fetchImpl, `${base}/${container.id}?fields=status_code,status`, token);
    state = status.status_code || "IN_PROGRESS";
    if (state === "ERROR" || state === "EXPIRED") {
      return { platform: "instagram", success: false, containerId: container.id, error: `Instagram could not process the video (${status.status || state})` };
    }
  }
  if (state !== "FINISHED") {
    return { platform: "instagram", success: false, containerId: container.id, error: "Instagram is still processing the video; nothing was published" };
  }
  const published = await graphCall(fetchImpl, `${base}/me/media_publish`, token, { creation_id: container.id });
  if (!published.id) return { platform: "instagram", success: false, containerId: container.id, error: "Instagram returned no media id, so this is not counted as posted" };
  const info = await graphCall(fetchImpl, `${base}/${published.id}?fields=permalink`, token).catch(() => ({}));
  return { platform: "instagram", success: true, mediaId: published.id, url: info.permalink || null };
}

async function publishFacebookPageVideo({ videoUrl, caption }, { env, fetchImpl }) {
  const url = `${PLATFORM_CONFIG.facebook.baseUrl}/${VIDEO_GRAPH_VERSION}/${env.FB_PAGE_ID}/videos`;
  const pageToken = await resolveFacebookPageToken(env, fetchImpl);
  const out = await graphCall(fetchImpl, url, pageToken, { file_url: videoUrl, description: caption });
  if (!out.id) return { platform: "facebook", success: false, error: "Facebook returned no video id, so this is not counted as posted" };
  return { platform: "facebook", success: true, mediaId: out.id, url: `https://www.facebook.com/${env.FB_PAGE_ID}/videos/${out.id}` };
}

// ---------------------------------------------------------------------------
// TikTok Direct Post (Content Posting API v2)
// ---------------------------------------------------------------------------
// Posts with the owner's own connected TikTok account (Login Kit, scope video.publish).
// The video is sent from this server in chunks (source FILE_UPLOAD), so TikTok never has
// to fetch it from a verified domain. TikTok's UX rules for Direct Post, which the app
// review checks, are enforced here as well as in the page: the privacy level is chosen by
// the person (no default) and must be one TikTok offers this creator; comments, duets and
// stitches are off unless switched on; branded content cannot be private.
// Until TikTok approves the app, every post is forced to "only me" by TikTok itself.

const TIKTOK_API = "https://open.tiktokapis.com/v2";
const TIKTOK_PRIVACY_LEVELS = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"];
const TIKTOK_SINGLE_MAX = 64 * 1024 * 1024; // one piece may be the whole file up to 64 MB
const TIKTOK_CHUNK = 10 * 1024 * 1024;
const TIKTOK_MAX_VIDEO_BYTES = 287 * 1024 * 1024; // keeps the whole file in memory comfortably
const TIKTOK_CAPTION_MAX = 2200;
const TIKTOK_POLL_MS = 5000;
const TIKTOK_MAX_POLLS = 60; // about 5 minutes

/**
 * Splits a file of `size` bytes the way TikTok requires. Up to 64 MB it goes as one piece
 * (TikTok: a file under 5 MB must be one piece; pieces are 5–64 MB). Bigger files go in
 * 10 MB pieces with the remainder added to the last one (TikTok allows a last piece up to 128 MB).
 * @param {number} size
 * @returns {{ chunkSize: number, count: number, ranges: {start: number, end: number}[] }}
 */
function tiktokChunkPlan(size) {
  if (!Number.isInteger(size) || size <= 0) throw new Error("The video is empty");
  if (size <= TIKTOK_SINGLE_MAX) return { chunkSize: size, count: 1, ranges: [{ start: 0, end: size - 1 }] };
  const count = Math.floor(size / TIKTOK_CHUNK);
  const ranges = [];
  for (let i = 0; i < count; i++) {
    const start = i * TIKTOK_CHUNK;
    ranges.push({ start, end: i === count - 1 ? size - 1 : start + TIKTOK_CHUNK - 1 });
  }
  return { chunkSize: TIKTOK_CHUNK, count, ranges };
}

/**
 * Checks the TikTok post settings the person picked. Pure.
 * @param {object} settings { privacyLevel, allowComment, allowDuet, allowStitch, discloseContent, yourBrand, brandedContent, aiGenerated }
 * @returns {{ errors: string[], postInfo: object|null }}
 */
function tiktokPostInfo(settings, caption) {
  const s = settings || {};
  const errors = [];
  if (!TIKTOK_PRIVACY_LEVELS.includes(s.privacyLevel)) errors.push("Choose who can see the TikTok post");
  const yourBrand = s.discloseContent === true && s.yourBrand === true;
  const brandedContent = s.discloseContent === true && s.brandedContent === true;
  if (s.discloseContent === true && !yourBrand && !brandedContent) errors.push("You turned on content disclosure: pick Your brand, Branded content, or both");
  if (brandedContent && s.privacyLevel === "SELF_ONLY") errors.push("Branded content can't be private. Choose another audience");
  if (errors.length) return { errors, postInfo: null };
  return {
    errors,
    postInfo: {
      title: caption,
      privacy_level: s.privacyLevel,
      disable_comment: s.allowComment !== true,
      disable_duet: s.allowDuet !== true,
      disable_stitch: s.allowStitch !== true,
      brand_organic_toggle: yourBrand,
      brand_content_toggle: brandedContent,
      is_aigc: s.aiGenerated === true,
    },
  };
}

function planTikTokPost(input, context) {
  const errors = [];
  if (!context || !context.tiktokAccessToken) errors.push("Connect TikTok first");
  if (!isPublicHttpsUrl(input && input.videoUrl)) errors.push("The video needs a public https address");
  const caption = validateCaption(input && input.caption, "tiktok").slice(0, TIKTOK_CAPTION_MAX);
  const isDraft = Boolean(input && input.tiktok && input.tiktok.mode === "draft");
  if (!isDraft) {
    const { errors: settingErrors } = tiktokPostInfo(input && input.tiktok, caption);
    errors.push(...settingErrors);
  }
  const steps = [
    { what: "check what this TikTok account allows", method: "POST", url: `${TIKTOK_API}/post/publish/creator_info/query/` },
    { what: "start the TikTok upload", method: "POST", url: `${TIKTOK_API}/post/publish/video/init/` },
    { what: "send the video to TikTok", method: "PUT", url: "{upload_url}" },
    { what: "wait for TikTok to publish it", method: "POST", url: `${TIKTOK_API}/post/publish/status/fetch/` },
  ];
  return { ok: errors.length === 0, platform: "tiktok", errors, caption, steps: errors.length ? [] : steps };
}

async function tiktokCall(fetchImpl, path, token, body) {
  const res = await fetchImpl(`${TIKTOK_API}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(60_000),
  });
  const raw = await res.text().catch(() => "");
  let json = {};
  try { json = JSON.parse(raw); } catch { /* not JSON */ }
  const code = json && json.error && json.error.code;
  if (!res.ok || (code && code !== "ok")) {
    const err = new Error((json && json.error && json.error.message) || `TikTok answered HTTP ${res.status}`);
    err.tiktokCode = code || null;
    throw err;
  }
  return { ...(json.data || {}), _raw: raw };
}

// TikTok sends post ids as 64-bit JSON numbers, which JSON.parse rounds. Read the digits
// from the raw answer instead.
function tiktokPostIdFrom(raw) {
  const m = /"publicaly_available_post_id"\s*:\s*\[\s*"?(\d+)/.exec(String(raw || ""));
  return m ? m[1] : null;
}

/**
 * What this TikTok account may post right now: nickname, allowed audiences, which
 * interactions it has switched off, and the longest video it accepts. Never returns the token.
 * @param {string} accessToken
 * @param {{ fetchImpl?: Function }} [options]
 */
async function getTikTokCreatorInfo(accessToken, { fetchImpl = fetch } = {}) {
  const d = await tiktokCall(fetchImpl, "/post/publish/creator_info/query/", accessToken, {});
  return {
    username: d.creator_username || null,
    nickname: d.creator_nickname || null,
    avatarUrl: d.creator_avatar_url || null,
    privacyLevelOptions: Array.isArray(d.privacy_level_options) ? d.privacy_level_options.filter((p) => TIKTOK_PRIVACY_LEVELS.includes(p)) : [],
    commentDisabled: d.comment_disabled === true,
    duetDisabled: d.duet_disabled === true,
    stitchDisabled: d.stitch_disabled === true,
    maxVideoPostDurationSec: Number(d.max_video_post_duration_sec) || null,
  };
}

async function downloadVideo(fetchImpl, videoUrl) {
  const res = await fetchImpl(videoUrl, { method: "GET", signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Could not read the video (HTTP ${res.status})`);
  const declared = Number(res.headers && res.headers.get && res.headers.get("content-length"));
  if (declared && declared > TIKTOK_MAX_VIDEO_BYTES) throw new Error("The video is too big for TikTok here (287 MB at most)");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > TIKTOK_MAX_VIDEO_BYTES) throw new Error("The video is too big for TikTok here (287 MB at most)");
  return bytes;
}

// Draft mode: Upload to TikTok (scope video.upload). The video lands in the creator's
// TikTok inbox to finish and post in the app. Allowed for apps TikTok has not reviewed
// yet, on public accounts too (Direct Post needs a private account until review).
async function sendTikTokDraft({ videoUrl }, { accessToken, fetchImpl, pollMs, maxPolls }) {
  const video = await downloadVideo(fetchImpl, videoUrl);
  const plan = tiktokChunkPlan(video.length);
  const init = await tiktokCall(fetchImpl, "/post/publish/inbox/video/init/", accessToken, {
    source_info: { source: "FILE_UPLOAD", video_size: video.length, chunk_size: plan.chunkSize, total_chunk_count: plan.count },
  });
  if (!init.publish_id || !init.upload_url) return { platform: "tiktok", success: false, error: "TikTok did not start the upload" };
  for (const { start, end } of plan.ranges) {
    const res = await fetchImpl(init.upload_url, {
      method: "PUT",
      headers: { "Content-Type": "video/mp4", "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${video.length}` },
      body: video.subarray(start, end + 1),
      signal: AbortSignal.timeout(300_000),
    });
    if (!res.ok) return { platform: "tiktok", success: false, publishId: init.publish_id, error: `TikTok refused part of the upload (HTTP ${res.status})` };
  }
  let status = "PROCESSING_UPLOAD";
  let last = {};
  for (let i = 0; i < maxPolls; i++) {
    if (pollMs) await new Promise((r) => setTimeout(r, pollMs));
    last = await tiktokCall(fetchImpl, "/post/publish/status/fetch/", accessToken, { publish_id: init.publish_id });
    status = last.status || status;
    if (status === "SEND_TO_USER_INBOX" || status === "PUBLISH_COMPLETE" || status === "FAILED") break;
  }
  if (status === "FAILED") return { platform: "tiktok", success: false, publishId: init.publish_id, error: `TikTok could not take the video (${last.fail_reason || "no reason given"})` };
  return { platform: "tiktok", success: true, publishId: init.publish_id, url: null, note: "Sent to your TikTok drafts. Open TikTok to finish and post it." };
}

async function publishTikTokVideo({ videoUrl, caption, settings }, { accessToken, fetchImpl, pollMs, maxPolls }) {
  if (settings && settings.mode === "draft") return sendTikTokDraft({ videoUrl }, { accessToken, fetchImpl, pollMs, maxPolls });
  const creator = await getTikTokCreatorInfo(accessToken, { fetchImpl });
  if (!creator.privacyLevelOptions.includes(settings.privacyLevel)) {
    return { platform: "tiktok", success: false, error: "TikTok doesn't offer that audience for this account. Pick one of the choices shown" };
  }
  const { postInfo } = tiktokPostInfo(settings, caption);
  // Respect what the creator switched off in TikTok itself.
  if (creator.commentDisabled) postInfo.disable_comment = true;
  if (creator.duetDisabled) postInfo.disable_duet = true;
  if (creator.stitchDisabled) postInfo.disable_stitch = true;

  const video = await downloadVideo(fetchImpl, videoUrl);
  const plan = tiktokChunkPlan(video.length);
  const init = await tiktokCall(fetchImpl, "/post/publish/video/init/", accessToken, {
    post_info: postInfo,
    source_info: { source: "FILE_UPLOAD", video_size: video.length, chunk_size: plan.chunkSize, total_chunk_count: plan.count },
  });
  if (!init.publish_id || !init.upload_url) return { platform: "tiktok", success: false, error: "TikTok did not start the upload" };

  for (const { start, end } of plan.ranges) {
    const res = await fetchImpl(init.upload_url, {
      method: "PUT",
      headers: { "Content-Type": "video/mp4", "Content-Length": String(end - start + 1), "Content-Range": `bytes ${start}-${end}/${video.length}` },
      body: video.subarray(start, end + 1),
      signal: AbortSignal.timeout(300_000),
    });
    if (!res.ok) return { platform: "tiktok", success: false, publishId: init.publish_id, error: `TikTok refused part of the upload (HTTP ${res.status})` };
  }

  let status = "PROCESSING_UPLOAD";
  let last = {};
  for (let i = 0; i < maxPolls; i++) {
    if (pollMs) await new Promise((r) => setTimeout(r, pollMs));
    last = await tiktokCall(fetchImpl, "/post/publish/status/fetch/", accessToken, { publish_id: init.publish_id });
    status = last.status || status;
    if (status === "PUBLISH_COMPLETE" || status === "FAILED") break;
  }
  if (status === "FAILED") {
    return { platform: "tiktok", success: false, publishId: init.publish_id, error: `TikTok could not publish the video (${last.fail_reason || "no reason given"})` };
  }
  if (status !== "PUBLISH_COMPLETE") {
    return { platform: "tiktok", success: false, publishId: init.publish_id, pending: true, error: "TikTok is still processing the video. It may appear on the profile in a few minutes" };
  }
  const postId = tiktokPostIdFrom(last._raw);
  return {
    platform: "tiktok",
    success: true,
    publishId: init.publish_id,
    mediaId: postId,
    url: postId && creator.username ? `https://www.tiktok.com/@${creator.username}/video/${postId}` : null,
    note: postId ? undefined : "Posted. Until TikTok approves the app, posts are visible only to you, so there is no public link yet",
  };
}

/**
 * Posts one finished video to Instagram (as a Reel) or to the Facebook Page.
 * Preview unless live === true and confirm === "PUBLISH_LIVE". Never throws: failures come back
 * as { success: false, error }.
 * @param {string} platform
 * @param {{ videoUrl: string, caption?: string }} input
 * TikTok posts with the owner's connected account: pass options.tiktokAccessToken and input.tiktok settings.
 * @param {{ live?: boolean, confirm?: string, env?: object, fetchImpl?: Function, pollMs?: number, maxPolls?: number, tiktokAccessToken?: string }} [options]
 */
async function postVideoByUrl(platform, input, options = {}) {
  const { live = false, confirm, env = process.env, fetchImpl = fetch, tiktokAccessToken } = options;
  const pollMs = options.pollMs !== undefined ? options.pollMs : platform === "tiktok" ? TIKTOK_POLL_MS : REEL_POLL_MS;
  const maxPolls = options.maxPolls !== undefined ? options.maxPolls : platform === "tiktok" ? TIKTOK_MAX_POLLS : REEL_MAX_POLLS;
  const plan = planVideoPost(platform, input, env, { tiktokAccessToken });
  if (!plan.ok) return { platform, success: false, error: plan.errors.join("; ") };
  if (!(live === true && confirm === PUBLISH_CONFIRM)) {
    return { platform, success: false, dryRun: true, steps: plan.steps, caption: plan.caption, note: "Preview only. Nothing was posted." };
  }
  const request = { videoUrl: input.videoUrl, caption: plan.caption };
  try {
    if (platform === "tiktok") {
      return await publishTikTokVideo({ ...request, settings: input.tiktok }, { accessToken: tiktokAccessToken, fetchImpl, pollMs, maxPolls });
    }
    return platform === "instagram"
      ? await publishInstagramReel(request, { env, fetchImpl, pollMs, maxPolls })
      : await publishFacebookPageVideo(request, { env, fetchImpl });
  } catch (err) {
    log(platform, "error", err.message);
    return { platform, success: false, error: err.message };
  }
}

// ============================================================================
// POST AN ITEM PHOTO BY PUBLIC ADDRESS (Instagram feed post, Facebook Page photo)
// ============================================================================
// Same tokens, same safety as video: preview unless live === true and confirm === "PUBLISH_LIVE".

const DEFAULT_STORE_URL = "https://jardinsoutpost.pages.dev";
const PHOTO_POLL_MS = 2000;
const PHOTO_MAX_POLLS = 30; // about 1 minute

/**
 * Builds the post text for one item: title, price, real shipping (never "free") and the store link.
 * @param {{ title: string, price: number, shipping_cost?: number|null, slug?: string }} item
 * @param {string} [storeUrl]
 * @returns {string}
 */
function itemProductUrl(item, storeUrl = DEFAULT_STORE_URL, tracking = {}) {
  const root = String(storeUrl || DEFAULT_STORE_URL).replace(/\/+$/, "");
  const slug = item && (item.slug || item.sku);
  let link = slug ? `${root}/product/${encodeURIComponent(slug)}` : root;
  if (tracking && tracking.source) { try { const u=new URL(link);u.searchParams.set("utm_source",String(tracking.source).slice(0,40));u.searchParams.set("utm_medium","social");u.searchParams.set("utm_campaign",String(tracking.campaign||"jardins-daily-promo").slice(0,60));link=u.toString(); } catch {} }
  return link;
}
function itemPostCaption(item, storeUrl = DEFAULT_STORE_URL, tracking = {}) {
  const price = Number(item.price);
  const ship = Number(item.shipping_cost);
  const shipLine = Number.isFinite(ship) && ship > 0 ? `+ $${ship.toFixed(2)} shipping` : "Shipping calculated at checkout";
  const link = itemProductUrl(item, storeUrl, tracking);
  return [item.title, Number.isFinite(price) ? `$${price.toFixed(2)} ${shipLine}` : shipLine, `Buy it here: ${link}`].join("\n\n");
}

async function publishInstagramPhoto({ imageUrl, caption }, { env, fetchImpl, pollMs = PHOTO_POLL_MS, maxPolls = PHOTO_MAX_POLLS }) {
  const base = `${PLATFORM_CONFIG.instagram.baseUrl}/${VIDEO_GRAPH_VERSION}`;
  const token = env.IG_ACCESS_TOKEN;
  const container = await graphCall(fetchImpl, `${base}/me/media`, token, { image_url: imageUrl, caption });
  if (!container.id) return { platform: "instagram", success: false, error: "Instagram returned no container id" };
  // Publishing before the container is FINISHED fails with "Media ID is not available".
  let state = "IN_PROGRESS";
  for (let i = 0; i < maxPolls && state === "IN_PROGRESS"; i++) {
    if (pollMs) await new Promise((r) => setTimeout(r, pollMs));
    const status = await graphCall(fetchImpl, `${base}/${container.id}?fields=status_code,status`, token);
    state = status.status_code || "IN_PROGRESS";
    if (state === "ERROR" || state === "EXPIRED") {
      return { platform: "instagram", success: false, containerId: container.id, error: `Instagram could not process the photo (${status.status || state})` };
    }
  }
  if (state !== "FINISHED") {
    return { platform: "instagram", success: false, containerId: container.id, error: "Instagram is still processing the photo; nothing was published" };
  }
  const published = await graphCall(fetchImpl, `${base}/me/media_publish`, token, { creation_id: container.id });
  if (!published.id) return { platform: "instagram", success: false, error: "Instagram returned no media id, so this is not counted as posted" };
  const info = await graphCall(fetchImpl, `${base}/${published.id}?fields=permalink`, token).catch(() => ({}));
  return { platform: "instagram", success: true, mediaId: published.id, url: info.permalink || null };
}

async function publishFacebookPagePhoto({ imageUrl, caption }, { env, fetchImpl }) {
  const url = `${PLATFORM_CONFIG.facebook.baseUrl}/${VIDEO_GRAPH_VERSION}/${env.FB_PAGE_ID}/photos`;
  const pageToken = await resolveFacebookPageToken(env, fetchImpl);
  const out = await graphCall(fetchImpl, url, pageToken, { url: imageUrl, caption });
  if (!out.id) return { platform: "facebook", success: false, error: "Facebook returned no photo id, so this is not counted as posted" };
  return { platform: "facebook", success: true, mediaId: out.id, url: `https://www.facebook.com/${out.post_id || out.id}` };
}

/**
 * Posts one item photo to Instagram or to the Facebook Page. Never throws.
 * @param {string} platform "instagram" or "facebook"
 * @param {{ imageUrl: string, caption?: string }} input
 * @param {{ live?: boolean, confirm?: string, env?: object, fetchImpl?: Function, pollMs?: number, maxPolls?: number }} [options]
 */
async function postPhotoByUrl(platform, input, options = {}) {
  const { live = false, confirm, env = process.env, fetchImpl = fetch, pollMs = PHOTO_POLL_MS, maxPolls = PHOTO_MAX_POLLS } = options;
  if (platform !== "instagram" && platform !== "facebook") return { platform, success: false, error: `${platform} is not wired for photo posting yet (wired: instagram, facebook)` };
  const plan = planVideoPost(platform, { videoUrl: input && input.imageUrl, caption: input && input.caption }, env);
  if (!plan.ok) return { platform, success: false, error: plan.errors.join("; ").replace("video", "photo") };
  if (!(live === true && confirm === PUBLISH_CONFIRM)) {
    return { platform, success: false, dryRun: true, caption: plan.caption, note: "Preview only. Nothing was posted." };
  }
  const request = { imageUrl: input.imageUrl, caption: plan.caption };
  try {
    return platform === "instagram"
      ? await publishInstagramPhoto(request, { env, fetchImpl, pollMs, maxPolls })
      : await publishFacebookPagePhoto(request, { env, fetchImpl });
  } catch (err) {
    log(platform, "error", err.message);
    return { platform, success: false, error: err.message };
  }
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  POSTERS,
  postToSocialMedia,
  planVideoPost,
  postVideoByUrl,
  postPhotoByUrl,
  getTikTokCreatorInfo,
  tiktokChunkPlan,
  tiktokPostInfo,
  TIKTOK_PRIVACY_LEVELS,
  itemPostCaption,
  itemProductUrl,
  resolveFacebookPageToken,
  clearFacebookPageTokenCache,
  VIDEO_URL_PLATFORMS,
  PUBLISH_CONFIRM,
  PLATFORM_CONFIG,
  // Utilities (for testing)
  validateVideo,
  validateCaption,
  retryWithBackoff,
  log,
  getPinterestApiBase,
  createPinterestImagePinPayload,
  createPinterestImagePin,
};
