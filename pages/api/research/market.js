// pages/api/research/market.js
// POST { question } -> a paper research report on one coin (owner session only). GET -> the saved reports, newest first.
// Live prices from a free public source, every number with its source link. Never trades, never connects a wallet,
// never says buy, sell or hold. Every report is appended to research-output/market-log.jsonl (git-ignored) so the numbers can be checked later.
const fs = require("fs");
const path = require("path");
const { requireOwnerSession } = require("../../../lib/requireSession");
const { runMarketTeam } = require("../../../lib/research/marketTeam");

const LOG = path.join(process.cwd(), "research-output", "market-log.jsonl");

function readLog(limit = 50) {
  if (!fs.existsSync(LOG)) return [];
  return fs.readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).slice(-limit).reverse()
    .map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean);
}

export default async function handler(req, res) {
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  if (req.method === "GET") return res.status(200).json({ ok: true, reports: readLog() });
  if (req.method !== "POST") { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const question = req.body && typeof req.body.question === "string" ? req.body.question.trim() : "";
  if (!question || question.length > 300) return res.status(400).json({ ok: false, error: "Type a question (300 characters at most)" });
  try {
    const report = await runMarketTeam(question);
    if (!report.ok) return res.status(400).json(report);
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, JSON.stringify(report) + "\n");
    return res.status(200).json(report);
  } catch (err) {
    console.error("[research/market]", err.message);
    return res.status(502).json({ ok: false, error: "The free price source did not answer. Try again in a minute." });
  }
}
