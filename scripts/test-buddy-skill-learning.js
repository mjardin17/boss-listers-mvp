"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const skillsApi = require("../lib/buddy/browserSkills");
const { loadTsModule } = require("./helpers/load-ts");
const { reviewSkillUpgrades } = loadTsModule("lib/buddy/skillReview.ts");

function temporaryFile() { return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "buddy-learning-")), "skills.json"); }
function memoryDb() {
  const rows = [];
  return {
    rows,
    from() {
      const query = {};
      query.insert = (row) => { rows.push(row); return query; };
      query.select = () => query;
      query.single = async () => ({ data: rows.at(-1), error: null });
      query.eq = () => query;
      query.order = () => query;
      query.limit = () => query;
      query.then = (resolve, reject) => Promise.resolve({ data: rows.slice(), error: null }).then(resolve, reject);
      return query;
    },
  };
}

test("saved skills keep bounded per-skill successes/failures and accept only an approved replacement", () => {
  const file = temporaryFile();
  const skill = skillsApi.saveSkill({ completed: { task: "Check sold prices", startUrl: "https://www.ebay.com", result: "$10" }, file });
  skillsApi.recordSkillRun({ id: skill.id, result: "Found sale prices", status: "done", file });
  skillsApi.recordSkillRun({ id: skill.id, result: "Search control was missing", status: "failed", file });
  const stored = skillsApi.listSkills({ file })[0];
  assert.equal(stored.runs, 2);
  assert.equal(stored.successes, 1);
  assert.equal(stored.failures, 1);
  assert.equal(stored.runHistory.length, 2);
  skillsApi.updateSkillTask({ id: skill.id, task: "Check sold prices and report the visible amount only", file });
  assert.match(skillsApi.listSkills({ file })[0].task, /visible amount/);
});

test("weekly skill review uses only local Ollama, reads existing lessons/history, and stores an approval proposal", async () => {
  const db = memoryDb();
  const skill = { id: "skill-1", title: "Sold price lookup", task: "Find sold price", runs: 3, successes: 1, failures: 2, runHistory: [{ status: "failed", result: "Wrong search form" }] };
  let generateOptions, prompt;
  const now = new Date("2026-12-13T12:00:00Z");
  const result = await reviewSkillUpgrades({
    tenantId: "tenant-a", db, now,
    deps: {
      skills: [skill],
      ollama: { probe: async () => ({ reachable: true, models: [] }) },
      listLocalModels: async () => ["qwen2.5:7b", "nomic-embed-text"],
      generateText: async (request, options) => { prompt = request.prompt; generateOptions = options; return { provider: "local", model: "qwen2.5:7b", text: JSON.stringify({ proposals: [{ skillId: "skill-1", task: "Search sold results and report only visible completed sales", reason: "Two runs failed because the skill used the wrong search form." }] }) }; },
      makeEmbedding: async () => [1, 0],
    },
  });
  assert.equal(generateOptions.freeOnly, true);
  assert.equal(generateOptions.allowPaid, false);
  assert.equal(generateOptions.hold("openai"), "Buddy skill reviews use local Ollama only");
  assert.match(prompt, /Wrong search form/);
  assert.equal(result.proposals.length, 1);
  assert.equal(db.rows[0].metadata.status, "pending");
  assert.equal(db.rows[0].metadata.proposedTask, result.proposals[0].task);
  assert.equal(db.rows[1].metadata.weeklyReview, true);
});

test("a weekly review does not run again inside seven days", async () => {
  const db = memoryDb();
  db.rows.push({ id: "marker", tenant_id: "tenant-a", kind: "proposal", content: "Review done", embedding: [1], metadata: { weeklyReview: true }, created_at: "2026-12-12T12:00:00.000Z" });
  const result = await reviewSkillUpgrades({ tenantId: "tenant-a", db, now: new Date("2026-12-13T12:00:00Z"), deps: { skills: [] } });
  assert.equal(result.skipped, true);
});
