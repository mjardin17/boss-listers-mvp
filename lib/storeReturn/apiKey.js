const crypto = require("node:crypto");
function safeEqual(value, expected) {
  if (!value || !expected) return false;
  const a = Buffer.from(String(value)); const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function authorizeStoreCall(req, env = process.env) {
  const expected = env.STORE_RETURN_API_KEY;
  const provided = req.headers?.["x-store-return-key"] || req.headers?.authorization?.replace(/^Bearer\s+/i, "");
  return safeEqual(provided, expected);
}
function authorizeShelfline(req, env = process.env) {
  const expected = env.SHELFLINE_FEED_KEY;
  return safeEqual(req.headers?.["x-shelfline-key"], expected);
}
module.exports = { safeEqual, authorizeStoreCall, authorizeShelfline };
