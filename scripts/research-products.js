#!/usr/bin/env node
// Product finder CLI. Reads free public pages only; no keys, no logins. Nothing is posted, bought or listed.
//   node scripts/research-products.js --categories toys-and-games,tools --per 20 --source 10
//   node scripts/research-products.js --list                 (category names)
// Writes research-output/latest.json and research-output/latest.txt (git-ignored).
const fs = require("fs");
const path = require("path");
const { runResearch } = require("../lib/research/pipeline");
const { CATEGORIES } = require("../lib/research/amazonBestsellers");
const { toText } = require("../lib/research/report");

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) { const k = argv[i].slice(2); o[k] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : true; }
  return o;
}

(async () => {
  const a = args(process.argv.slice(2));
  if (a.list) { for (const [k, v] of Object.entries(CATEGORIES)) console.log(`${k}\t${v.label}`); return; }
  const categories = String(a.categories || "toys-and-games,tools").split(",").map((s) => s.trim()).filter(Boolean);
  const opts = {};
  if (a.factor) opts.ebayFactor = Number(a.factor);
  if (a.postage) opts.postage = Number(a.postage);
  if (a.target) opts.targetProfit = Number(a.target);
  const run = await runResearch({
    categories, kind: a.kind === "new" ? "new" : "bestsellers", perCategory: Number(a.per) || 20, sourcePerCategory: Number(a.source) || 10, maxLookups: Number(a.lookups) || 12, opts,
    onProgress: (m) => process.stderr.write(`.. ${m}\n`),
  });
  const text = toText(run, { limit: Number(a.show) || 15 });
  console.log(text);
  if (!run.results.length) { console.log("No products came back (a source was blocked). The previous research-output files were kept. Try again in a while."); process.exitCode = 2; return; }
  const dir = path.join(__dirname, "..", "research-output");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "latest.json"), JSON.stringify(run, null, 2));
  fs.writeFileSync(path.join(dir, "latest.txt"), text);
  console.log(`Saved: research-output/latest.json and latest.txt`);
})().catch((e) => { console.error(e.message); process.exit(1); });
