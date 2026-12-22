const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { isRunTime } = require("../lib/morningRun");
const { callMorningRun } = require("./run-morning-run");

test("the hourly cloud call still runs only at 6, and a catch-up runs any time later the same day", () => {
  assert.equal(isRunTime("06", false), true);
  for (const hour of ["00", "05", "07", "20"]) assert.equal(isRunTime(hour, false), false);
  for (const hour of ["06", "07", "12", "23"]) assert.equal(isRunTime(hour, true), true);
  for (const hour of ["00", "05"]) assert.equal(isRunTime(hour, true), false); // before 6 the day's run is still to come
  assert.equal(isRunTime("", true), false);
});

test("the route uses the shared rule and reads catchUp", () => {
  const source = fs.readFileSync("pages/api/cron/morning-run.ts", "utf8");
  assert.match(source, /isRunTime\(local\.hour, req\.query\?\.catchUp === "1"\)/);
});

const answer = (status, body) => ({ ok: status < 400, status, text: async () => body });

test("it waits for the app to wake up, then asks once for a catch-up", async () => {
  let heads = 0;
  const posts = [];
  const fetchImpl = async (url, init) => {
    if (init.method === "HEAD") {
      heads += 1;
      if (heads < 4) throw new Error("fetch failed");
      return answer(405, "");
    }
    posts.push({ url, auth: init.headers.Authorization });
    return answer(200, '{"ok":true}');
  };
  const out = await callMorningRun({ base: "http://app", secret: "s", fetchImpl, wait: async () => {} });
  assert.equal(out.ok, true);
  assert.equal(heads, 4);
  assert.deepEqual(posts, [{ url: "http://app/api/cron/morning-run?catchUp=1", auth: "Bearer s" }]);
});

test("an app that never wakes is reported, and a failed call is not repeated", async () => {
  const down = await callMorningRun({ base: "http://app", secret: "s", wait: async () => {}, fetchImpl: async () => { throw new Error("fetch failed"); } });
  assert.equal(down.ok, false);
  assert.match(down.line, /did not answer within 15 minutes/);
  let posts = 0;
  const broke = await callMorningRun({ base: "http://app", secret: "s", wait: async () => {}, fetchImpl: async (url, init) => {
    if (init.method === "HEAD") return answer(405, "");
    posts += 1;
    throw new Error("socket closed");
  } });
  assert.equal(broke.ok, false);
  assert.equal(posts, 1);
});
