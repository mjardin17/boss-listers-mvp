// lib/assistant/voiceProfile.ts
// Learns how the owner writes, from the replies they approved.
//
// Nothing here calls an AI. It looks at the words the owner approved and
// works out the habits: how they start, how they end, whether they use
// emoji, how long they write, and the phrases they keep using.

import { VoiceProfileSchema, type VoiceProfile } from "./types";

const EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/u;
const WORD_RE = /[A-Za-z0-9'’$%.-]+/g;

function clean(sample: string) {
  return String(sample || "")
    .replace(/\r\n/g, "\n")
    .trim();
}

function words(text: string) {
  return text.match(WORD_RE) || [];
}

function lines(text: string) {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function titleCase(text: string) {
  return text.replace(/\b[a-z]/g, (char) => char.toUpperCase());
}

/** The greeting the owner uses most often, e.g. "Hi there" or "Hey". */
export function mostCommonGreeting(samples: string[]): string {
  const tally = new Map<string, number>();
  for (const sample of samples) {
    const first = lines(sample)[0];
    if (!first) continue;
    const parts = first.split(/\s+/);
    const greeting = parts.length >= 2 ? `${parts[0]} ${parts[1]}` : parts[0];
    const key = greeting.toLowerCase().replace(/[^a-z' ]/g, "");
    if (!key) continue;
    tally.set(key, (tally.get(key) || 0) + 1);
  }
  let best = "";
  let bestCount = 0;
  for (const [key, count] of tally) {
    if (count > bestCount || (count === bestCount && key.length > best.length)) {
      best = key;
      bestCount = count;
    }
  }
  return best ? titleCase(best) : "";
}

/** The sign-off the owner uses most often. */
export function mostCommonSignOff(samples: string[]): string {
  const tally = new Map<string, number>();
  for (const sample of samples) {
    const all = lines(sample);
    if (all.length < 2) continue;
    const signOff = all[all.length - 1];
    const key = signOff.toLowerCase();
    tally.set(key, (tally.get(key) || 0) + 1);
  }
  let best = "";
  let bestCount = 0;
  for (const [key, count] of tally) {
    if (count > bestCount || (count === bestCount && key.length > best.length)) {
      best = key;
      bestCount = count;
    }
  }
  return best ? titleCase(best) : "";
}

/** The short phrases the owner keeps using in more than one reply. */
export function commonPhrases(samples: string[], limit = 6): string[] {
  const documentFrequency = new Map<string, number>();
  for (const sample of samples) {
    const list = words(sample.toLowerCase());
    const seen = new Set<string>();
    for (let size = 2; size <= 3; size += 1) {
      for (let i = 0; i + size <= list.length; i += 1) {
        const phrase = list.slice(i, i + size).join(" ");
        if (phrase.length < 5) continue;
        if (seen.has(phrase)) continue;
        seen.add(phrase);
        documentFrequency.set(phrase, (documentFrequency.get(phrase) || 0) + 1);
      }
    }
  }
  return [...documentFrequency.entries()]
    .filter(([, count]) => count >= 2)
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, limit)
    .map(([phrase]) => phrase);
}

/** Works out the shape of the owner's writing. */
export function learnVoiceProfile(samples: string[], now: Date = new Date()): VoiceProfile {
  const cleaned = samples.map(clean).filter((sample) => sample.length > 0);
  if (!cleaned.length) {
    return VoiceProfileSchema.parse({
      sampleCount: 0,
      avgWords: 0,
      greeting: "",
      signOff: "",
      usesEmoji: false,
      casing: "sentence",
      commonPhrases: [],
      punctuation: "period",
      updatedAt: now.toISOString(),
    });
  }

  const totalWords = cleaned.reduce((sum, sample) => sum + words(sample).length, 0);
  const avgWords = Math.round((totalWords / cleaned.length) * 10) / 10;
  const usesEmoji = cleaned.some((sample) => EMOJI_RE.test(sample));

  const letters = cleaned.join(" ").replace(/[^A-Za-z]/g, "");
  const lowercaseOnly = letters.length > 0 && letters === letters.toLowerCase();
  const startsUpper = cleaned.every((sample) => {
    const first = lines(sample)[0];
    if (!first) return true;
    return first[0] === first[0].toUpperCase() && first[0] !== first[0].toLowerCase();
  });
  const casing = lowercaseOnly ? "lowercase" : startsUpper ? "sentence" : "mixed";

  const endings = cleaned
    .map((sample) => sample.trim().slice(-1))
    .filter((char) => char === "!" || char === "?" || char === ".");
  const punctuation = endings.length
    ? endings.filter((char) => char === "!").length >= endings.filter((char) => char === "?").length &&
      endings.filter((char) => char === "!").length >= endings.filter((char) => char === ".").length
      ? "exclamation"
      : endings.filter((char) => char === "?").length > endings.filter((char) => char === ".").length
        ? "question"
        : "period"
    : "period";

  return VoiceProfileSchema.parse({
    sampleCount: cleaned.length,
    avgWords,
    greeting: mostCommonGreeting(cleaned),
    signOff: mostCommonSignOff(cleaned),
    usesEmoji,
    casing,
    commonPhrases: commonPhrases(cleaned),
    punctuation,
    updatedAt: now.toISOString(),
  });
}

/** Turns the profile into words the AI can follow. */
export function buildVoiceInstructions(profile: VoiceProfile | null | undefined): string {
  if (!profile || !profile.sampleCount) {
    return "No approved replies yet. Write plainly, be helpful and keep it short. Never invent facts, prices, dates or tracking numbers. Only use what you were given.";
  }
  const lines: string[] = [];
  lines.push(
    `Write like the seller. Their approved replies average ${profile.avgWords} words.`,
  );
  if (profile.greeting) lines.push(`They usually start with "${profile.greeting}".`);
  if (profile.signOff) lines.push(`They usually end with "${profile.signOff}".`);
  if (profile.usesEmoji) lines.push("They use emoji sometimes, so you may too.");
  else lines.push("They do not use emoji.");
  if (profile.casing === "lowercase") lines.push("They write in lower case.");
  else if (profile.casing === "sentence") lines.push("They use normal sentence case.");
  if (profile.punctuation === "exclamation") lines.push("They often end with an exclamation mark.");
  if (profile.commonPhrases.length) {
    lines.push(`Phrases they use: ${profile.commonPhrases.join(", ")}.`);
  }
  lines.push("Never invent facts, prices, dates or tracking numbers. Only use what you were given.");
  return lines.join(" ");
}
