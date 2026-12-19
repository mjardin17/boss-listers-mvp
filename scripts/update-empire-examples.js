const fs = require("node:fs");
const path = require("node:path");
const { captureEmpireRouteAnswers } = require("../tests/fixtures/empire-route-answers");

(async () => {
  const directory = path.join(__dirname, "../docs/empire-examples");
  fs.mkdirSync(directory, { recursive: true });
  const answers = await captureEmpireRouteAnswers();
  for (const [name, answer] of Object.entries(answers)) {
    fs.writeFileSync(path.join(directory, name), `${JSON.stringify(answer, null, 2)}\n`, { mode: 0o644 });
  }
  process.stdout.write(`Updated ${Object.keys(answers).length} fake-backed Empire route examples.\n`);
})().catch(() => {
  process.stderr.write("Empire route examples could not be updated from fake fixtures.\n");
  process.exitCode = 1;
});
