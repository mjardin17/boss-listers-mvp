const fs = require("node:fs");
const path = require("node:path");
const { EMPIRE_CONTRACT_FIELDS } = require("./empireContract");

function readExample(directory, filename) {
  try { return JSON.parse(fs.readFileSync(path.join(directory, filename), "utf8")); }
  catch { return undefined; }
}

function contractSamples(directory) {
  const sales = readExample(directory, "empire-sales.json");
  const issues = readExample(directory, "empire-issues.json");
  const buildersList = readExample(directory, "empire-builders-get.json");
  const buildersRun = readExample(directory, "empire-builders-run.json");
  const buildersRunRequest = readExample(directory, "empire-builders-run-request.json");
  const buildersResumeRequest = readExample(directory, "empire-builders-resume-request.json");
  const buddy = readExample(directory, "api-buddy-browser.json");
  const buddyRequest = readExample(directory, "api-buddy-browser-request.json");
  const cardBrain = readExample(directory, "api-empire-card-brain.json");
  const decision = readExample(directory, "empire-shipping-approve.json");
  const decisionRequest = readExample(directory, "empire-decision-request.json");
  return { sales, issues, buildersList, buildersRun, buildersRunRequest, buildersResumeRequest, buddy, buddyRequest, cardBrain, decision, decisionRequest };
}

function hasField(samples, field) {
  const [route, section, name] = field.split(".");
  if (route === "buddy_browser") {
    const source = section === "request" ? samples.buddyRequest : samples.buddy;
    return Boolean(source && Object.prototype.hasOwnProperty.call(source, name));
  }
  if (route === "builders_list") {
    if (section === "top") return Boolean(samples.buildersList && Object.prototype.hasOwnProperty.call(samples.buildersList, name));
    const chat = samples.buildersList?.chats?.[0];
    return Boolean(chat && Object.prototype.hasOwnProperty.call(chat, name));
  }
  if (route === "builders_resume") return Boolean(samples.buildersResumeRequest && Object.prototype.hasOwnProperty.call(samples.buildersResumeRequest, name));
  if (route === "builders_run") {
    if (section === "request") return Boolean(samples.buildersRunRequest && Object.prototype.hasOwnProperty.call(samples.buildersRunRequest, name));
    if (section === "chat") return Boolean(samples.buildersRun?.chat && Object.prototype.hasOwnProperty.call(samples.buildersRun.chat, name));
    return Boolean(samples.buildersRun && Object.prototype.hasOwnProperty.call(samples.buildersRun, name));
  }
  if (route === "card_brain") {
    if (section === "top") return Boolean(samples.cardBrain && Object.prototype.hasOwnProperty.call(samples.cardBrain, name));
    const lesson = samples.cardBrain?.confirmed_lessons?.[0];
    return Boolean(lesson && Object.prototype.hasOwnProperty.call(lesson, name));
  }
  if (route === "decision") {
    if (section === "request") return Boolean(samples.decisionRequest && Object.prototype.hasOwnProperty.call(samples.decisionRequest, name));
    return Boolean(samples.decision && Object.prototype.hasOwnProperty.call(samples.decision, name));
  }
  if (route === "issues") {
    if (section === "top") return Boolean(samples.issues && Object.prototype.hasOwnProperty.call(samples.issues, name));
    const issue = samples.issues?.issues?.[0];
    return Boolean(issue && Object.prototype.hasOwnProperty.call(issue, name));
  }
  if (route === "sales") {
    if (section === "top") return Boolean(samples.sales && Object.prototype.hasOwnProperty.call(samples.sales, name));
    if (section === "sale") {
      const sale = samples.sales?.sales?.[0];
      return Boolean(sale && Object.prototype.hasOwnProperty.call(sale, name));
    }
    const source = samples.sales?.sources && Object.values(samples.sales.sources).find((entry) => entry && typeof entry === "object");
    return Boolean(source && Object.prototype.hasOwnProperty.call(source, name));
  }
  return false;
}

function checkEmpireContractExamples({ directory = path.join(process.cwd(), "docs/empire-examples"), fields = EMPIRE_CONTRACT_FIELDS, log = console.warn } = {}) {
  const samples = contractSamples(directory);
  const missing = fields.filter((field) => !hasField(samples, field));
  for (const field of missing) log(`Empire route contract missing field: ${field}`);
  return missing;
}

module.exports = { checkEmpireContractExamples, contractSamples, hasField };
