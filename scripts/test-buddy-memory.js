"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const memory = require("../lib/buddy/memory");

function fakeDb(rows = []) {
  const inserted = [], deleted = [], updated = [];
  return {
    inserted, deleted, updated,
    from(table) {
      const query = { table, rows };
      query.insert = (row) => { inserted.push(row); query.insertRow = row; return query; };
      query.select = () => query;
      query.single = async () => ({ data: { id: "memory-id", ...query.insertRow }, error: null });
      query.eq = (key, value) => { query.filter = [key, value]; return query; };
      query.order = () => query;
      query.limit = () => query;
      query.delete = () => { query.deleting = true; return query; };
      query.update = (patch) => { updated.push(patch); query.patch = patch; return query; };
      query.then = (resolve, reject) => Promise.resolve({ data: query.deleting ? (deleted.push(query.filter), []) : query.patch ? [{ id: "memory-id", ...query.patch }] : rows, error: null }).then(resolve, reject);
      return query;
    },
  };
}

test("memory rejects secrets and scrubs contact details before storing", () => {
  assert.throws(() => memory.cleanText("password: hunter2"), /cannot store/);
  assert.throws(() => memory.cleanText("api_key=sk-secret"), /cannot store/);
  assert.throws(() => memory.cleanText("card 4111 1111 1111 1111"), /cannot store/);
  assert.equal(memory.cleanText("Call 508-555-0123 or mail josh@example.com"), "Call [phone] or mail [email]");
});

test("nomic-embed-text is pulled locally if missing, then verified in Ollama tags", async () => {
  let tags = 0, pulls = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith("/api/tags")) {
      tags += 1;
      return { ok: true, json: async () => ({ models: tags > 1 ? [{ name: "nomic-embed-text:latest" }] : [] }) };
    }
    if (url.endsWith("/api/pull")) { pulls += 1; return { ok: true, text: async () => "{}" }; }
    throw new Error(`unexpected URL ${url}`);
  };
  const result = await memory.ensureEmbeddingModel({ env: { OLLAMA_BASE_URL: "http://localhost:11434" }, fetchImpl });
  assert.equal(result.pulled, true);
  assert.equal(result.model, "nomic-embed-text:latest");
  assert.equal(pulls, 1);
});

test("memory writes are tenant-scoped, embedded locally and retrieved by semantic similarity", async () => {
  const db = fakeDb();
  const result = await memory.writeMemory({ tenantId: "tenant-a", kind: "fact", content: "Josh prefers cautious pricing", metadata: {}, db, makeEmbedding: async () => [1, 0] });
  assert.deepEqual(result.embedding, [1, 0]);
  assert.equal(db.inserted[0].tenant_id, "tenant-a");
  const rows = [
    { id: "price", kind: "fact", content: "Use cautious prices", embedding: [1, 0], created_at: new Date().toISOString() },
    { id: "shop", kind: "fact", content: "The shop sells vintage toys", embedding: [0, 1], created_at: new Date().toISOString() },
  ];
  const found = await memory.findRelevantMemory("cautious pricing", { tenantId: "tenant-a", db: fakeDb(rows), makeEmbedding: async () => [1, 0], limit: 1 });
  assert.equal(found[0].id, "price");
});

test("a failed task becomes a rule in the existing lesson ledger and its Supabase mirror", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-rules-"));
  const oldFile = process.env.BUDDY_LESSONS_FILE;
  process.env.BUDDY_LESSONS_FILE = path.join(dir, "lessons.json");
  try {
    const db = fakeDb();
    const lesson = await memory.recordFailureRule({ tenantId: "tenant-a", task: "Find sold prices", result: "Search control was missing", db, makeEmbedding: async () => [1, 0] });
    assert.equal(lesson.kind, "avoid");
    assert.match(lesson.text, /Search control was missing/);
    assert.equal(db.inserted[0].kind, "rule");
  } finally {
    if (oldFile === undefined) delete process.env.BUDDY_LESSONS_FILE; else process.env.BUDDY_LESSONS_FILE = oldFile;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("saved rule memories stay in the existing kinds/rules ledger, and each result is a separate entry", async () => {
  assert.equal(memory.SAFE_KINDS.has("rule"), true);
  const db = fakeDb();
  await memory.recordOutcome({ tenantId: "tenant-a", task: "Find sale price", result: "Found the actual sold price", source: "browser-task", db, makeEmbedding: async () => [0.5] });
  assert.equal(db.inserted[0].kind, "task");
  assert.match(db.inserted[0].content, /Found the actual sold price/);
  await memory.recordOutcome({ tenantId: "tenant-a", task: "Change SKU 123", result: "Refused stale price", status: "failed", source: "price-change", db, makeEmbedding: async () => [0.5] });
  assert.equal(db.inserted[1].kind, "result");
});
