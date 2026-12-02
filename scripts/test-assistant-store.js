const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const path = require("node:path");
const fs = require("node:fs");

// The store writes to the app's own local file store. Point it at a scratch
// folder so the test never touches the real data folder.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-store-"));
process.env.BOSS_LISTERS_STORAGE_DIR = scratch;

const { loadTsModule } = require("./helpers/load-ts");
const store = loadTsModule("lib/assistant/store.ts");

function draft(over) {
  return {
    id: "d1",
    messageId: "ebay:c1",
    source: "ebay",
    conversationId: "c1",
    to: "buyer",
    subject: "Re: order",
    body: "It ships tomorrow.",
    provider: "gemini",
    model: "gemini-2.5-flash",
    status: "draft",
    editedByUser: false,
    createdAt: "2026-11-25T10:00:00.000Z",
    updatedAt: "2026-11-25T10:00:00.000Z",
    approvedBody: null,
    approvedAt: null,
    sentAt: null,
    sendError: null,
    ...over,
  };
}

test("a draft is saved and can be found again", async () => {
  await store.saveDraft(draft());
  const drafts = await store.loadDrafts();
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].id, "d1");
  assert.equal((await store.getDraft("d1")).subject, "Re: order");
  assert.equal(await store.getDraft("nope"), null);
});

test("saving the same draft twice does not make two of them", async () => {
  await store.saveDraft(draft({ body: "changed" }));
  const drafts = await store.loadDrafts();
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0].body, "changed");
});

test("a draft can be approved", async () => {
  const updated = await store.updateDraft("d1", {
    status: "approved",
    approvedBody: "It ships tomorrow.",
    approvedAt: "2026-11-25T11:00:00.000Z",
  });
  assert.equal(updated.status, "approved");
  assert.equal(updated.approvedBody, "It ships tomorrow.");
  assert.equal(updated.updatedAt >= "2026-11-25T10:00:00.000Z", true);
});

test("a draft can be found by the message it answers", async () => {
  const found = await store.findDraftByMessage("ebay:c1");
  assert.equal(found.id, "d1");
});

test("a promise is saved, found and closed", async () => {
  const now = new Date().toISOString();
  await store.savePromise({
    id: "p1",
    source: "ebay",
    buyer: "buyer",
    kind: "ship_date",
    description: "ship by Friday",
    dueDate: "2026-11-27T12:00:00.000Z",
    amount: null,
    status: "open",
    sourceMessageId: "ebay:c1",
    draftId: "d1",
    createdAt: now,
    updatedAt: now,
  });
  const promises = await store.loadPromises();
  assert.equal(promises.length, 1);
  const closed = await store.updatePromise("p1", { status: "done" });
  assert.equal(closed.status, "done");
  assert.equal(await store.updatePromise("nope", { status: "done" }), null);
});

test("approved replies are kept so the voice can be learned", async () => {
  const samples = await store.addVoiceSample("Hi there,\n\nYes, it ships tomorrow.\n\nThanks,\nJardins Outpost");
  assert.equal(samples.length, 1);
  assert.match(samples[0], /Hi there/);
  assert.equal((await store.loadVoiceSamples()).length, 1);
});

test("the same words twice only count once", async () => {
  const samples = await store.addVoiceSample("Hi there,\n\nYes, it ships tomorrow.\n\nThanks,\nJardins Outpost");
  assert.equal(samples.length, 1);
});

test("the voice profile is kept", async () => {
  const profile = {
    sampleCount: 1,
    avgWords: 8,
    greeting: "Hi There",
    signOff: "Jardins Outpost",
    usesEmoji: false,
    casing: "sentence",
    commonPhrases: ["ship tomorrow"],
    punctuation: "period",
    updatedAt: new Date().toISOString(),
  };
  await store.saveVoiceProfile(profile);
  const loaded = await store.loadVoiceProfile();
  assert.equal(loaded.greeting, "Hi There");
  assert.equal(loaded.sampleCount, 1);
});

test("every action is written down", async () => {
  await store.addAudit({ action: "send-draft", source: "ebay", detail: "Reply sent to buyer.", ok: true });
  const audit = await store.loadAudit();
  assert.equal(audit.length, 1);
  assert.equal(audit[0].action, "send-draft");
  assert.ok(audit[0].at);
});
