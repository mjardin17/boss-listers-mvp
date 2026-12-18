// lib/channels/createGuard.js
// Lookup-before-create for live listings, shared by all seven store connectors.
//
// A create call can time out after the store has already accepted it. Retrying
// the create blindly would then post the same listing twice. So each live
// create runs as:
//   1. look for the listing the store already has for this SKU (findExisting)
//   2. if it is live, return it and do not create again
//   3. if it is a half-finished draft, hand it to create() so it can resume
//   4. otherwise create. A transient failure (5xx, timeout, 429) waits and goes
//      back to step 1, so the look-up runs again before any second create.
//
// Rules:
//   - A failed look-up never leads to a create in that try. The try fails and
//     is retried, or the whole create stops.
//   - A store with no look-up available (findExisting === null) gets exactly one
//     create try. No retry without a look-up.
//   - Up to 3 tries in total (lib/retry.js: 1s then 4s).
//
// Return: { value, reused, attempts, lookup }.

const { withRetry } = require("../retry");

/** Thrown when a store's listing search could not finish, so creating is unsafe. */
class LookupIncompleteError extends Error {
  constructor(message, { platform } = {}) {
    super(message);
    this.name = "LookupIncompleteError";
    this.code = "lookup_incomplete";
    this.statusCode = 409;
    this.platform = platform;
  }
}

/**
 * @param {object} args
 * @param {Function|null} args.findExisting  async () => null | { live, result?, ...resume }
 * @param {Function} args.create             async (resumeFrom|null) => value
 * @param {Function} [args.sleep]            injectable for tests
 * @param {Function} [args.onRetry]          (attempt, err, delayMs) => void
 */
async function guardedCreate({ findExisting, create, sleep, onRetry }) {
  if (!findExisting) {
    const value = await create(null);
    return { value, reused: false, attempts: 1, lookup: false };
  }

  let attempts = 0;
  let reusedResult = null;
  const value = await withRetry(
    async (attempt) => {
      attempts = attempt;
      const existing = await findExisting();
      if (existing && existing.live) {
        reusedResult = existing.result ?? null;
        return { reused: true };
      }
      return { reused: false, value: await create(existing || null) };
    },
    { sleep, onRetry },
  );

  if (value.reused) {
    return { value: reusedResult, reused: true, attempts, lookup: true };
  }
  return { value: value.value, reused: false, attempts, lookup: true };
}

/** Reads one page of a list, and tells the caller if more pages exist past the cap. */
async function scanPages({ fetchPage, match, maxPages, platform }) {
  for (let page = 0; page < maxPages; page += 1) {
    const { items, hasMore } = await fetchPage(page);
    for (const item of items) {
      const hit = match(item);
      if (hit) return hit;
    }
    if (!hasMore) return null;
    if (page === maxPages - 1) {
      throw new LookupIncompleteError(
        `${platform} has more listings than the check reads, so it cannot confirm this SKU is new. Nothing was posted.`,
        { platform },
      );
    }
  }
  return null;
}

module.exports = { guardedCreate, scanPages, LookupIncompleteError };
