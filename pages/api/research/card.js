// pages/api/research/card.js
// POST { player, set, cardNumber, year?, parallel? } -> Raw / PSA 10 / PSA 9 / PSA 8 asking prices for one card (owner session only).
// Official eBay Browse API only; every tier links to its eBay search and its sold search. Logged to research-output/card-log.jsonl (git-ignored).
const fs = require("fs");
const path = require("path");
const { loadEnvConfig } = require("@next/env");
const { requireOwnerSession } = require("../../../lib/requireSession");
const { runCardTeam } = require("../../../lib/research/cardTeam");

const LOG = path.join(process.cwd(), "research-output", "card-log.jsonl");
const clean = (v) => (typeof v === "string" ? v.trim().slice(0, 120) : "");

export default async function handler(req, res) {
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  loadEnvConfig(process.cwd());
  const b = req.body && typeof req.body === "object" ? req.body : {};
  const card = { player: clean(b.player), set: clean(b.set), cardNumber: clean(b.cardNumber), year: clean(b.year), parallel: clean(b.parallel), autograph: b.autograph === true };
  try {
    const report = await runCardTeam(card);
    if (!report.ok) return res.status(400).json(report);
    fs.mkdirSync(path.dirname(LOG), { recursive: true });
    fs.appendFileSync(LOG, JSON.stringify(report) + "\n");
    return res.status(200).json(report);
  } catch (err) {
    console.error("[research/card]", err.message);
    return res.status(502).json({ ok: false, error: "eBay did not answer. Try again in a minute." });
  }
}
