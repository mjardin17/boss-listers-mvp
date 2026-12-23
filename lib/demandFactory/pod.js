"use strict";
// lib/demandFactory/pod.js
// Print on demand SECOND: for top-evidence ideas, make generic typography
// designs (no trademarks) and prepare DRAFT products for the Printful
// connector. Printful has no connector in this repo yet, so every draft is
// honestly "not connected" until Joshua connects it. Nothing publishes.

const { isBlocked } = require("./niches");

const clip = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
const xml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));

// Generic typography designs: words only, no logos, no characters, no art.
const DESIGNS = [
  { id: "binder-addict", label: "Binder addict", lines: ["BINDER", "ADDICT"], niche: "card-collector" },
  { id: "die-cast-garage", label: "Die-cast garage", lines: ["DIE-CAST", "GARAGE"], niche: "die-cast-garage" },
  { id: "collection-keeper", label: "Collection keeper", lines: ["COLLECTION", "KEEPER"], niche: "card-collector" },
  { id: "home-organizer", label: "Home organizer", lines: ["HOME", "ORGANIZER"], niche: "home" },
  { id: "pet-planner", label: "Pet planner", lines: ["PET", "PLANNER"], niche: "pets" },
  { id: "workout-log", label: "Workout log", lines: ["WORKOUT", "LOG"], niche: "fitness" },
  { id: "teacher-planner", label: "Teacher planner", lines: ["TEACHER", "PLANNER"], niche: "teachers" },
  { id: "holiday-planner", label: "Holiday planner", lines: ["HOLIDAY", "PLANNER"], niche: "holidays" },
];

function designSvg(design) {
  const [a, b] = design.lines;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200" viewBox="0 0 1200 1200" role="img" aria-label="${xml(design.label)}">
<rect width="1200" height="1200" fill="#0c121c"/>
<text x="600" y="540" font-size="150" font-weight="900" text-anchor="middle" fill="#f1e9d6" font-family="Arial, sans-serif">${xml(a)}</text>
<text x="600" y="700" font-size="150" font-weight="900" text-anchor="middle" fill="#e0a84a" font-family="Arial, sans-serif">${xml(b)}</text>
<text x="600" y="800" font-size="36" text-anchor="middle" fill="#8e9db3" font-family="Arial, sans-serif">generic typography - no brand art</text>
</svg>`;
}

// Build a Printful DRAFT product payload. Never publishes.
function buildPodDraft({ idea, designId } = {}) {
  const design = DESIGNS.find((d) => d.id === designId) || DESIGNS.find((d) => idea && d.niche === idea.nicheId) || DESIGNS[0];
  const title = `${design.label} — ${idea ? clip(idea.nicheLabel || "Collector", 30) : "Collector"} Tee`;
  if (isBlocked(title)) throw new Error("Blocked term in POD title");
  return {
    title,
    description: `Generic typography design: ${design.label}. No brand names, logos or art. Draft only — review before anything is listed.`,
    tags: [design.label.toLowerCase(), "typography tee", "generic design", "print on demand"],
    designId: design.id,
    designLabel: design.label,
    designSvg: designSvg(design),
    ideaId: idea ? idea.id : null,
    ideaTitle: idea ? idea.title : null,
    channel: "printful",
    status: "draft",
    publishes: false,
    generic: true,
  };
}

function printfulStatus(env = process.env) {
  const hasKey = Boolean(String(env.PRINTFUL_API_KEY || "").trim());
  return {
    channel: "printful",
    connected: hasKey,
    status: hasKey ? "configured" : "not_connected",
    detail: hasKey
      ? "PRINTFUL_API_KEY is set. Drafts can be sent to Printful as drafts only."
      : "Not connected. Add PRINTFUL_API_KEY in the server's secret settings, then drafts can be sent to Printful as drafts only.",
    signinHubUrl: "/signin",
    note: "No Printful connector exists in this repo yet. Drafts are prepared here and sent only after Joshua connects Printful and approves.",
  };
}

module.exports = { DESIGNS, designSvg, buildPodDraft, printfulStatus };
