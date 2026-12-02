// Hosted background removal with two paid providers and a transparent PNG
// normalization step. PhotoRoom is primary; Leonardo.Ai Remove bg is the
// automatic fallback. No provider token is stored outside environment vars.
// RMBG-2.0 and local sidecars are deliberately not used.

const crypto = require("node:crypto");
const { Blob } = require("node:buffer");
const sharp = require("sharp");

const PHOTOROOM_URL = "https://sdk.photoroom.com/v1/segment";
const LEONARDO_SYNC_URL = "https://cloud.leonardo.ai/api/rest/v2/generationssync";
const MAX_INPUT_BYTES = 12 * 1024 * 1024;
// Leonardo's BASE64 input docs cap this reference at about 7.5 MB once encoded.
// Keep the JPEG source at 5 MiB so base64 expansion stays safely under that cap.
const LEONARDO_MAX_BASE64_INPUT_BYTES = 5 * 1024 * 1024;
const CANVAS_SIZE = 1024;

function getProviderAvailability(env = process.env) {
  return {
    photoroom: Boolean(env.PHOTOROOM_API_KEY && String(env.PHOTOROOM_API_KEY).trim()),
    leonardo: Boolean(env.LEONARDO_API_KEY && String(env.LEONARDO_API_KEY).trim()),
  };
}

function timeoutSignal(ms = 60_000) {
  return AbortSignal.timeout(ms);
}

async function providerError(response, name) {
  const status = response.status;
  const error = new Error(`${name} background removal returned ${status}`);
  error.status = status;
  return error;
}

async function prepareProviderInput(buffer, options = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_INPUT_BYTES) {
    throw new Error("Photo must be a non-empty image smaller than 12 MB");
  }
  const requestedLimit = Number(options.maxOutputBytes);
  const maxOutputBytes = Number.isInteger(requestedLimit) && requestedLimit > 0
    ? Math.min(MAX_INPUT_BYTES, requestedLimit)
    : MAX_INPUT_BYTES;
  const sizes = [4000, 3600, 3200, 2800, 2400, 2000, 1600, 1280, 1024, 800, 640];
  const qualities = [92, 84, 76, 68];

  for (const size of sizes) {
    for (const quality of qualities) {
      const prepared = await sharp(buffer, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize({ width: size, height: size, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();
      if (prepared.length <= maxOutputBytes) return prepared;
    }
  }
  throw new Error("Photo could not be compressed to the provider's input size limit");
}

async function runPhotoRoom(buffer, env, fetchImpl) {
  const apiKey = String(env.PHOTOROOM_API_KEY || "").trim();
  if (!apiKey) throw new Error("PhotoRoom is not configured");
  const input = await prepareProviderInput(buffer);
  const form = new FormData();
  form.append("image_file", new Blob([input], { type: "image/jpeg" }), "product.jpg");
  form.append("format", "png");
  form.append("channels", "rgba");
  form.append("size", "full");
  form.append("crop", "false");

  const response = await fetchImpl(PHOTOROOM_URL, {
    method: "POST",
    headers: { "x-api-key": apiKey, Accept: "image/png, application/json" },
    body: form,
    signal: timeoutSignal(60_000),
  });
  if (!response.ok) throw await providerError(response, "PhotoRoom");
  const result = Buffer.from(await response.arrayBuffer());
  if (!result.length || result.length > 30 * 1024 * 1024) throw new Error("PhotoRoom returned an invalid image");
  return { buffer: result, provider: "PhotoRoom" };
}

async function runLeonardo(buffer, env, fetchImpl) {
  const apiKey = String(env.LEONARDO_API_KEY || "").trim();
  if (!apiKey) throw new Error("Leonardo.Ai is not configured");
  const input = await prepareProviderInput(buffer, {
    maxOutputBytes: LEONARDO_MAX_BASE64_INPUT_BYTES,
  });
  const response = await fetchImpl(LEONARDO_SYNC_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      model: "remove-bg",
      public: false,
      ephemeral: true,
      base64: true,
      parameters: {
        size: "auto",
        type: "auto",
        format: "png",
        channels: "rgba",
        guidances: {
          image_reference: [{
            image: {
              type: "BASE64",
              data: input.toString("base64"),
            },
          }],
        },
      },
    }),
    signal: timeoutSignal(35_000),
  });
  if (!response.ok) throw await providerError(response, "Leonardo.Ai");
  const data = await response.json();
  const encoded = data?.results?.[0]?.dataB64;
  if (!encoded || typeof encoded !== "string") throw new Error("Leonardo.Ai returned no transparent image");
  const result = Buffer.from(encoded, "base64");
  if (!result.length || result.length > 30 * 1024 * 1024) throw new Error("Leonardo.Ai returned an invalid image");
  return { buffer: result, provider: "Leonardo.Ai" };
}

async function normalizeCutout(inputBuffer, options = {}) {
  const sharpImpl = options.sharpImpl || sharp;
  const size = Number(options.size) || CANVAS_SIZE;
  let trimmed;
  try {
    trimmed = await sharpImpl(inputBuffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .ensureAlpha()
      .trim({ threshold: 2 })
      .resize(size - 96, size - 96, { fit: "inside", withoutEnlargement: true })
      .png({ compressionLevel: 9, palette: false })
      .toBuffer();
  } catch {
    throw new Error("The background provider returned an empty or unreadable cutout");
  }

  const metadata = await sharpImpl(trimmed).metadata();
  if (!metadata.width || !metadata.height || !metadata.hasAlpha) {
    throw new Error("The background provider did not return transparency");
  }

  const left = Math.max(0, Math.round((size - metadata.width) / 2));
  const top = Math.max(0, Math.round((size - metadata.height) / 2));
  const transparent = await sharpImpl({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    },
  })
    .composite([{ input: trimmed, left, top }])
    .png({ compressionLevel: 9, palette: false })
    .toBuffer();

  const raw = await sharpImpl(transparent).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const channels = raw.info.channels;
  let foregroundPixels = 0;
  let transparentPixels = 0;
  for (let index = channels - 1; index < raw.data.length; index += channels) {
    if (raw.data[index] > 16) foregroundPixels += 1;
    if (raw.data[index] < 250) transparentPixels += 1;
  }
  if (foregroundPixels === 0) throw new Error("The cutout was fully transparent");
  if (transparentPixels === 0) throw new Error("The provider returned an image without a transparent background");

  const whiteSquare = await sharpImpl({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    },
  })
    .composite([{ input: transparent }])
    .png({ compressionLevel: 9, palette: false })
    .toBuffer();

  return {
    transparent,
    whiteSquare,
    width: size,
    height: size,
    foregroundPixels,
    totalPixels: size * size,
    coveragePct: Number(((foregroundPixels / (size * size)) * 100).toFixed(2)),
  };
}

async function removeBackground(inputBuffer, options = {}) {
  const env = options.env || process.env;
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== "function") throw new Error("A server-side fetch implementation is required");
  if (inputBuffer.length > MAX_INPUT_BYTES) throw new Error("Photo must be smaller than 12 MB");

  const availability = getProviderAvailability(env);
  const providers = [];
  if (availability.photoroom) providers.push(() => runPhotoRoom(inputBuffer, env, fetchImpl));
  if (availability.leonardo) providers.push(() => runLeonardo(inputBuffer, env, fetchImpl));
  if (!providers.length) {
    const error = new Error("Background removal is not configured on this server");
    error.status = 503;
    throw error;
  }

  const failures = [];
  for (const callProvider of providers) {
    try {
      const result = await callProvider();
      const normalized = await normalizeCutout(result.buffer);
      return { ...normalized, provider: result.provider };
    } catch (error) {
      failures.push(error);
    }
  }

  const error = new Error("Background removal is temporarily unavailable from both configured providers");
  error.status = failures.some((failure) => failure.status === 429) ? 429 : 502;
  error.providerFailures = failures.map((failure) => ({ status: failure.status || null }));
  throw error;
}

function makeStorageFileName(prefix = "cutout") {
  return `${prefix}-${Date.now()}-${crypto.randomBytes(5).toString("hex")}.png`;
}

module.exports = {
  PHOTOROOM_URL,
  LEONARDO_SYNC_URL,
  MAX_INPUT_BYTES,
  LEONARDO_MAX_BASE64_INPUT_BYTES,
  CANVAS_SIZE,
  prepareProviderInput,
  getProviderAvailability,
  normalizeCutout,
  removeBackground,
  makeStorageFileName,
};
