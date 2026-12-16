// Asks a FREE photo reader what is printed on each cropped card. It only copies print; it never
// decides which card this is (catalog.js and assess.js do, from evidence).

const MAX_PER_CALL = 6;
const BACKUP_PER_CALL = 2; // the free backup reader takes two photos at a time
const PAID = new Set(["deepseek", "openai", "anthropic"]);

const SYSTEM = "You copy what is printed on Pokemon cards. Report only what you can read. Never guess, never fill in from memory. Return strict JSON.";

function readPrompt(count) {
  return `You get ${count} photo(s), each one cropped Pokemon card. Some may be upside down. Photo 1 is the first image, photo 2 the second, and so on.
Return {"cards":[...]} with exactly ${count} rows in photo order. Each row:
{"photo": number,
 "pokemonCard": true|false|null (false for another game, a sports card, or not a card),
 "side": "front"|"back"|null,
 "name": string|null (the card name exactly as printed, including ex, GX, V, VMAX, or "Dark"),
 "number": string|null (the collector number exactly as printed in the bottom corner, such as "4/102" or "SWSH123"; null if any digit is unclear. Never use the Pokedex number, HP or year),
 "language": string|null (language of the card text),
 "firstEditionStamp": "seen"|"not_seen"|"cannot_tell" (the small black "Edition 1" stamp),
 "specialStamp": string|null (any other stamp or logo printed over the card, such as an anniversary logo),
 "graded": true|false|null (true only when the card is inside a grading slab)}
Use null whenever the print is blurry, covered or missing. A wrong number is much worse than null.`;
}

const COUNT_PROMPT = `Count the separate trading cards lying in this photo. Return {"count": number, "boxes": [[ymin,xmin,ymax,xmax], ...]} with one box per card, each value 0 to 1000 relative to the photo. Boxes go around the whole card, not its artwork. If there are none, return {"count":0,"boxes":[]}.`;

function parseJson(text) {
  const raw = String(text || "").replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The photo reader did not send back JSON.");
  return JSON.parse(raw.slice(start, end + 1));
}

/** Free providers only: anything that could cost money is refused before it is called. */
function freeOptions(validateText, held = {}) {
  return {
    allowPaid: false,
    freeOnly: true,
    timeoutMs: 60_000,
    validateText,
    hold: (provider) => (PAID.has(provider) ? "Card scanning uses free photo readers only." : held[provider] || null),
  };
}

// Google's free readers are often busy for a few seconds. Wait, then use the second free model, which
// has its own daily allowance.
const TRIES = [{ wait: 0 }, { wait: 4_000, model: "gemini-3.5-flash-lite" }, { wait: 10_000 }, { wait: 20_000, model: "gemini-3.5-flash-lite" }, { wait: 30_000, model: "gemini-3.5-flash-lite" }];
const FIRST_TRIES = TRIES.slice(0, 2);
// Counting happens before the cards are saved, so it must not hold them up.
const COUNT_TRIES = TRIES.slice(0, 2);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function reasonOf(error) {
  const reader = (error?.attempted || []).find((row) => row.provider === "gemini")?.reason;
  return String(reader || error?.message || "The photo reader failed.").replace(/\s+/g, " ").slice(0, 300);
}

async function askReader(generateText, request, read, wait = pause, tries = TRIES, held = {}) {
  let last;
  for (const attempt of tries) {
    if (attempt.wait) await wait(attempt.wait);
    const options = freeOptions(read, held);
    try {
      const answer = await generateText(request, attempt.model ? { ...options, env: { ...process.env, ASSISTANT_GEMINI_MODEL: attempt.model } } : options);
      return { result: read(answer.text), reader: answer.model || answer.provider || null };
    } catch (error) {
      last = error;
    }
  }
  throw new Error(reasonOf(last));
}

/** Reads photos a few at a time. When the main reader is busy, the same photos go again in pairs, which the backup can take. */
async function inChunks(items, ask, failed) {
  const results = [];
  for (let at = 0; at < items.length; at += MAX_PER_CALL) {
    const chunk = items.slice(at, at + MAX_PER_CALL);
    const small = chunk.length <= BACKUP_PER_CALL;
    try {
      results.push(...await ask(chunk, small ? TRIES : FIRST_TRIES));
      continue;
    } catch (error) {
      if (small) { results.push(...chunk.map(() => failed(error))); continue; }
    }
    for (let pair = 0; pair < chunk.length; pair += BACKUP_PER_CALL) {
      const two = chunk.slice(pair, pair + BACKUP_PER_CALL);
      try { results.push(...await ask(two, TRIES)); } catch (error) { results.push(...two.map(() => failed(error))); }
    }
  }
  return results;
}

const text = (value, max = 80) => (typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null);
const oneOf = (value, options, other) => (options.includes(value) ? value : other);

function cleanRow(row = {}) {
  const number = typeof row.number === "number" ? String(row.number) : text(row.number, 20);
  return {
    pokemonCard: typeof row.pokemonCard === "boolean" ? row.pokemonCard : null,
    side: oneOf(row.side, ["front", "back"], null),
    name: text(row.name),
    number: number && /\d/.test(number) ? number.replace(/\s+/g, "") : null,
    language: text(row.language, 30),
    firstEditionStamp: oneOf(row.firstEditionStamp, ["seen", "not_seen"], "cannot_tell"),
    specialStamp: text(row.specialStamp),
    graded: typeof row.graded === "boolean" ? row.graded : null,
  };
}

/**
 * @param {{ crops: Buffer[], generateText: Function }} input
 * @returns {Promise<{ seen: object|null, error: string|null, reader: string|null }[]>} one per crop, in order
 */
async function readCards({ crops, generateText, wait }) {
  return inChunks(crops, async (chunk, tries) => {
    const rowsOf = (answer) => {
      const rows = parseJson(answer).cards;
      if (!Array.isArray(rows) || rows.length !== chunk.length) throw new Error("The photo reader skipped a card.");
      const ordered = chunk.map((_, i) => rows.find((row) => Number(row?.photo) === i + 1));
      if (ordered.some((row) => !row)) throw new Error("The photo reader mixed up the cards.");
      return ordered;
    };
    const { result, reader } = await askReader(generateText, {
      system: SYSTEM, prompt: readPrompt(chunk.length), temperature: 0, maxTokens: 1000 * chunk.length,
      images: chunk.map((bytes) => ({ mediaType: "image/jpeg", base64: bytes.toString("base64") })),
    }, rowsOf, wait, tries);
    return result.map((row) => ({ seen: cleanRow(row), error: null, reader }));
  }, (error) => ({ seen: null, error: error.message, reader: null }));
}

const NUMBER_PROMPT = (count) => `You get ${count} photo(s), each the bottom edge of one trading card, enlarged. Copy the collector number from each, exactly as printed. It looks like "4/102", "026/197" or "SWSH123" and sits in the left or right corner. It is not the year, "LV." or "#6".
Return {"numbers":[{"photo": number, "number": string|null}]} with exactly ${count} rows in photo order. Use null if any digit is cut off, covered or unclear.`;

/**
 * Reads the collector number a second time from an enlarged strip that does not show the artwork, so
 * the reader cannot answer from what it remembers about a famous card.
 * @returns {Promise<(string|null)[]>} null when it was unclear or the reader was busy
 */
async function readNumbers({ strips, generateText, wait }) {
  return inChunks(strips, async (chunk, tries) => {
    const rowsOf = (answer) => {
      const rows = parseJson(answer).numbers;
      const ordered = chunk.map((_, i) => (Array.isArray(rows) ? rows.find((row) => Number(row?.photo) === i + 1) : null));
      if (ordered.some((row) => !row)) throw new Error("The photo reader skipped a number.");
      return ordered;
    };
    const { result } = await askReader(generateText, { system: SYSTEM, prompt: NUMBER_PROMPT(chunk.length), temperature: 0, maxTokens: 800 * chunk.length,
      images: chunk.map((bytes) => ({ mediaType: "image/jpeg", base64: bytes.toString("base64") })) }, rowsOf, wait, tries);
    return result.map((row) => cleanRow(row).number);
  }, () => null); // unconfirmed: assess.js then fills in nothing and says so
}

/** Second opinion on how many cards are in the photo. Never throws: scanning works without it. */
async function countCards({ photo, mediaType, generateText, wait }) {
  const read = (answer) => {
    const data = parseJson(answer);
    if (!Number.isInteger(data.count) || data.count < 0 || data.count > 100) throw new Error("No usable count.");
    const boxes = (Array.isArray(data.boxes) ? data.boxes : []).filter((box) => Array.isArray(box) && box.length === 4
      && box.every((v) => Number.isFinite(v) && v >= 0 && v <= 1000) && box[2] > box[0] && box[3] > box[1]);
    return { count: data.count, boxes: boxes.slice(0, 40) };
  };
  try {
    const { result } = await askReader(generateText, { system: SYSTEM, prompt: COUNT_PROMPT, temperature: 0, maxTokens: 4000,
      images: [{ mediaType, base64: photo.toString("base64") }] }, read, wait, COUNT_TRIES,
      { groq: "Its card outlines have not been checked." });
    return result;
  } catch (error) {
    return { count: null, boxes: [], error: error.message };
  }
}

module.exports = { readCards, readNumbers, countCards, freeOptions, cleanRow, MAX_PER_CALL };
