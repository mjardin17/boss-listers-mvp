// Accept only a single-root-relative path. URL parsing alone is not enough:
// browsers and proxies may normalize backslashes and encoded separators.
function isSafeSameSiteRedirect(value) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return false;
  if (/[\\\u0000-\u001f\u007f]/.test(value) || /%(?:2f|5c)/i.test(value)) return false;
  try {
    const base = "https://bosslisters.invalid";
    const parsed = new URL(value, base);
    return parsed.origin === base && parsed.pathname.startsWith("/");
  } catch {
    return false;
  }
}

function safeRedirect(value, fallback = "/capture") {
  return isSafeSameSiteRedirect(value) ? value : fallback;
}

module.exports = { isSafeSameSiteRedirect, safeRedirect };
