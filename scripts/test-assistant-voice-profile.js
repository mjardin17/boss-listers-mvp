const test = require("node:test");
const assert = require("node:assert/strict");
const { loadTsModule } = require("./helpers/load-ts");

const { learnVoiceProfile, buildVoiceInstructions, mostCommonGreeting, mostCommonSignOff, commonPhrases } =
  loadTsModule("lib/assistant/voiceProfile.ts");

const SAMPLES = [
  "Hi there,\n\nThanks for asking. Yes, that is still available. I will ship it tomorrow.\n\nThanks,\nJardins Outpost",
  "Hi there,\n\nThanks for asking. It went out this morning.\n\nThanks,\nJardins Outpost",
  "Hey there,\n\nThanks for the delay, it ships on Friday.\n\nThanks,\nJardins Outpost",
];

test("the greeting the owner uses most is remembered", () => {
  assert.equal(mostCommonGreeting(SAMPLES), "Hi There");
});

test("the sign-off the owner uses most is remembered", () => {
  assert.equal(mostCommonSignOff(SAMPLES), "Jardins Outpost");
});

test("with no approved replies there is nothing to learn", () => {
  const profile = learnVoiceProfile([]);
  assert.equal(profile.sampleCount, 0);
  assert.equal(profile.greeting, "");
  assert.equal(profile.signOff, "");
  assert.equal(profile.usesEmoji, false);
});

test("the profile counts the samples and works out the average length", () => {
  const profile = learnVoiceProfile(SAMPLES);
  assert.equal(profile.sampleCount, 3);
  assert.ok(profile.avgWords > 5);
  assert.ok(profile.avgWords < 40);
});

test("emoji use is noticed", () => {
  assert.equal(learnVoiceProfile(SAMPLES).usesEmoji, false);
  assert.equal(learnVoiceProfile(["Thanks! 🎉 That is on its way."]).usesEmoji, true);
});

test("lower-case writing is noticed", () => {
  assert.equal(learnVoiceProfile(["yes it ships tomorrow", "sure, on friday"]).casing, "lowercase");
  assert.equal(learnVoiceProfile(SAMPLES).casing, "sentence");
});

test("phrases the owner keeps using are picked out", () => {
  const phrases = commonPhrases(SAMPLES);
  assert.ok(phrases.some((phrase) => phrase.includes("thanks for")));
});

test("the same phrase is only counted once per reply", () => {
  const phrases = commonPhrases(["thanks thank you very much", "thanks for asking"]);
  assert.ok(!phrases.some((phrase) => phrase.split(" ").length > 3));
});

test("the instructions tell the model not to guess", () => {
  const instructions = buildVoiceInstructions(learnVoiceProfile(SAMPLES));
  assert.match(instructions, /Never invent facts/);
  assert.match(instructions, /Hi There/);
  assert.match(instructions, /Jardins Outpost/);
});

test("with nothing learned the instructions are still safe", () => {
  const instructions = buildVoiceInstructions(learnVoiceProfile([]));
  assert.match(instructions, /Never invent facts/);
});
