// lib/retry.js
// Retry with backoff for transient failures (a store that is down, a timeout,
// a 5xx, a 429). Three attempts in total by default. It never retries an error
// that a retry cannot fix: a dead login (needs reconnect), a 4xx the store
// meant, or a blocked/invalid request.
//
// `sleep` is injectable so tests run without waiting.

const DEFAULT_ATTEMPTS = 3;
const DEFAULT_DELAYS_MS = Object.freeze([1000, 4000]);

/** True when trying again could succeed. */
function isTransientError(err) {
  if (!err) return false;
  if (err.connectionState === "needs_reconnect" || err.connectionState === "not_connected") return false;
  const status = Number(err.statusCode || err.httpStatus);
  if (!status) return true; // no HTTP status: a network error or timeout
  return status >= 500 || status === 408 || status === 429;
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Runs fn(attempt) up to `attempts` times. Calls onRetry(attempt, err, delayMs)
 * before each wait. Throws the last error when every attempt fails.
 */
async function withRetry(fn, options = {}) {
  const attempts = options.attempts || DEFAULT_ATTEMPTS;
  const delays = options.delaysMs || DEFAULT_DELAYS_MS;
  const shouldRetry = options.shouldRetry || isTransientError;
  const sleep = options.sleep || defaultSleep;
  let lastErr = null;
  let made = 0;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    made = attempt;
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      const more = attempt < attempts;
      if (!more || !shouldRetry(err)) break;
      const delayMs = delays[Math.min(attempt - 1, delays.length - 1)] || 0;
      if (options.onRetry) options.onRetry(attempt, err, delayMs);
      await sleep(delayMs);
    }
  }
  if (lastErr && typeof lastErr === "object") lastErr.attempts = made;
  throw lastErr;
}

module.exports = { withRetry, isTransientError, DEFAULT_ATTEMPTS, DEFAULT_DELAYS_MS };
