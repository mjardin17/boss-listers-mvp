"use strict";
// lib/demandFactory/printables.js
// Digital printables made locally: HTML-free, pure-JS PDF (no paid AI, no
// paid data). Every printable is generic art and generic wording only.
// Each product gets a title, description, tags and a mockup SVG made from
// the real generated output (title + template + page count).

const { isBlocked } = require("./niches");

const clip = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
const xml = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
const pdfEscape = (s) => String(s).replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)").replace(/[^\x20-\x7e]/g, "?");

// --- Templates: each returns { title, subtitle, description, tags, pages } ---
// pages: array of { heading, lines[] } — lines are printable rows.

const TEMPLATES = {
  "binder-checklist": {
    label: "Binder page checklist",
    title: (niche) => `Binder Page Checklist — ${niche || "Collector"} Set Tracker`,
    subtitle: "Check off every page as you fill it",
    description: "Printable binder page checklist for collectors. Track each set page by page, mark owned and wanted, and spot gaps at a glance. Generic utility — no brand names or art.",
    tags: ["binder checklist", "collection tracker", "printable planner", "collector organizer", "checklist printable"],
    pages: () => [
      { heading: "Set checklist", lines: ["Set name: ______________  Pages: ______", "[ ] Page 1  [ ] Page 2  [ ] Page 3  [ ] Page 4  [ ] Page 5", "[ ] Page 6  [ ] Page 7  [ ] Page 8  [ ] Page 9  [ ] Page 10", "[ ] Page 11  [ ] Page 12  [ ] Page 13  [ ] Page 14  [ ] Page 15", "[ ] Page 16  [ ] Page 17  [ ] Page 18  [ ] Page 19  [ ] Page 20", "Notes: ________________________________________"] },
      { heading: "Wanted list", lines: ["Item / page: __________________  Price: ______", "Item / page: __________________  Price: ______", "Item / page: __________________  Price: ______", "Item / page: __________________  Price: ______", "Item / page: __________________  Price: ______", "Item / page: __________________  Price: ______"] },
    ],
  },
  "collection-tracker": {
    label: "Collection tracker",
    title: (niche) => `Collection Tracker — ${niche || "Collector"} Inventory Log`,
    subtitle: "Every item, one row, real numbers",
    description: "Printable collection tracker. Log each item with condition, cost and sale price. Generic utility for any collection — no brand names or art.",
    tags: ["collection tracker", "inventory log", "printable tracker", "collector logbook", "inventory printable"],
    pages: () => [
      { heading: "Inventory log", lines: ["Date | Item | Condition | Cost | Sale price | Notes", "____ | ____________________ | ________ | ______ | __________ | __________", "____ | ____________________ | ________ | ______ | __________ | __________", "____ | ____________________ | ________ | ______ | __________ | __________", "____ | ____________________ | ________ | ______ | __________ | __________", "____ | ____________________ | ________ | ______ | __________ | __________", "____ | ____________________ | ________ | ______ | __________ | __________", "____ | ____________________ | ________ | ______ | __________ | __________", "____ | ____________________ | ________ | ______ | __________ | __________"] },
      { heading: "Totals", lines: ["Total cost: $__________   Total sales: $__________", "Profit / loss: $__________   Items owned: ______", "Items sold: ______   Items wanted: ______"] },
    ],
  },
  "grading-calculator": {
    label: "Grading cost calculator",
    title: (niche) => `Grading Cost Calculator — ${niche || "Collector"} Worksheet`,
    subtitle: "Know the true cost before you send",
    description: "Printable grading cost calculator worksheet. Add submission fees, shipping and supplies to see the true cost per item. Generic utility — no brand names or art.",
    tags: ["grading calculator", "cost calculator", "printable worksheet", "collector tools", "grading worksheet"],
    pages: () => [
      { heading: "Cost worksheet", lines: ["Item: __________________  Grade fee: $______", "Shipping to grader: $______  Supplies: $______", "Total cost: $______  Expected value: $______", "True profit if sold: $______", "", "Item: __________________  Grade fee: $______", "Shipping to grader: $______  Supplies: $______", "Total cost: $______  Expected value: $______", "True profit if sold: $______"] },
    ],
  },
  "price-sheet": {
    label: "Show and sell price sheet",
    title: (niche) => `Show and Sell Price Sheet — ${niche || "Collector"} Pricing Guide`,
    subtitle: "Fair prices, written down, ready to sell",
    description: "Printable show and sell price sheet. Record asking prices, sold prices and notes for shows and online sales. Generic utility — no brand names or art.",
    tags: ["price sheet", "sell price guide", "printable price list", "show prep", "pricing worksheet"],
    pages: () => [
      { heading: "Price sheet", lines: ["Item | Asking | Sold | Date | Notes", "____________________ | ________ | ________ | ________ | __________", "____________________ | ________ | ________ | ________ | __________", "____________________ | ________ | ________ | ________ | __________", "____________________ | ________ | ________ | ________ | __________", "____________________ | ________ | ________ | ________ | __________", "____________________ | ________ | ________ | ________ | __________"] },
    ],
  },
  "storage-labels": {
    label: "Storage label sheets",
    title: (niche) => `Storage Label Sheets — ${niche || "Collector"} Organizer`,
    subtitle: "Label every box, find it in seconds",
    description: "Printable storage label sheets for boxes, binders and shelves. Write what is inside, where it lives, and what to look for next. Generic utility — no brand names or art.",
    tags: ["storage labels", "printable labels", "organizer labels", "box labels", "collection storage"],
    pages: () => [
      { heading: "Labels", lines: ["Box / shelf: __________  Contents: ____________________", "Box / shelf: __________  Contents: ____________________", "Box / shelf: __________  Contents: ____________________", "Box / shelf: __________  Contents: ____________________", "Box / shelf: __________  Contents: ____________________", "Box / shelf: __________  Contents: ____________________", "Box / shelf: __________  Contents: ____________________", "Box / shelf: __________  Contents: ____________________"] },
    ],
  },
  "planner": {
    label: "Niche planner",
    title: (niche) => `${niche || "Home"} Planner — Printable Weekly Organizer`,
    subtitle: "Plan the week, track the wins",
    description: "Printable weekly planner for home, pets, fitness, teaching and more. Generic utility — no brand names or art.",
    tags: ["printable planner", "weekly organizer", "planner printable", "home organizer", "planner template"],
    pages: () => [
      { heading: "Weekly plan", lines: ["Mon: ____________________  Tue: ____________________", "Wed: ____________________  Thu: ____________________", "Fri: ____________________  Sat: ____________________", "Sun: ____________________", "", "Goals: ________________________________________", "Notes: ________________________________________"] },
    ],
  },
};

const TEMPLATE_IDS = Object.keys(TEMPLATES);

// --- Minimal PDF builder (pure JS, no deps) ---
function buildPdf({ title, subtitle, pages }) {
  const W = 612, H = 792, M = 54; // Letter
  const content = [];
  const pageObjs = [];
  let objNum = 3; // 1 catalog, 2 pages, 3 font, then pages+contents
  const fontObj = 3;
  const pageStart = 4;

  const pageCount = Math.max(1, pages.length);
  const kids = [];
  for (let i = 0; i < pageCount; i++) kids.push(`${pageStart + i * 2} 0 R`);

  const objs = [];
  objs[1] = `<< /Type /Catalog /Pages 2 0 R >>`;
  objs[2] = `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pageCount} >>`;
  objs[fontObj] = `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`;

  for (let i = 0; i < pageCount; i++) {
    const pageObj = pageStart + i * 2;
    const contentObj = pageObj + 1;
    objs[pageObj] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 ${fontObj} 0 R >> >> /Contents ${contentObj} 0 R >>`;
    const pg = pages[i] || { heading: "", lines: [] };
    const lines = [];
    lines.push(`BT /F1 20 Tf ${M} ${H - M} Td (${pdfEscape(title)}) Tj ET`);
    if (i === 0 && subtitle) lines.push(`BT /F1 12 Tf ${M} ${H - M - 22} Td (${pdfEscape(subtitle)}) Tj ET`);
    let y = H - M - (i === 0 && subtitle ? 60 : 30);
    lines.push(`BT /F1 14 Tf ${M} ${y} Td (${pdfEscape(pg.heading || "")}) Tj ET`);
    y -= 24;
    for (const line of (pg.lines || []).slice(0, 40)) {
      lines.push(`BT /F1 10 Tf ${M} ${y} Td (${pdfEscape(line)}) Tj ET`);
      y -= 18;
      if (y < M) break;
    }
    lines.push(`BT /F1 8 Tf ${M} ${M - 20} Td (Page ${i + 1} of ${pageCount} - generic printable, no brand art) Tj ET`);
    const stream = lines.join("\n");
    objs[contentObj] = `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
  }

  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  const maxObj = pageStart + pageCount * 2 - 1;
  for (let n = 1; n <= maxObj; n++) {
    offsets[n] = Buffer.byteLength(pdf);
    pdf += `${n} 0 obj\n${objs[n]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${maxObj + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= maxObj; n++) pdf += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${maxObj + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf);
}

// --- Mockup SVG from real output (title + template + page count) ---
function mockupSvg({ title, subtitle, templateId, pageCount }) {
  const t = clip(title, 60);
  const s = clip(subtitle, 50);
  const label = (TEMPLATES[templateId] || {}).label || "Printable";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="850" height="1100" viewBox="0 0 850 1100" role="img" aria-label="${xml(t)}">
<rect width="850" height="1100" fill="#0c121c"/>
<rect x="60" y="60" width="730" height="980" rx="24" fill="#f1e9d6"/>
<rect x="60" y="60" width="730" height="180" rx="24" fill="#e0a84a"/>
<text x="425" y="130" font-size="30" font-weight="700" text-anchor="middle" fill="#1b1407" font-family="Arial, sans-serif">${xml(label)}</text>
<text x="425" y="175" font-size="20" text-anchor="middle" fill="#1b1407" font-family="Arial, sans-serif">${xml(s)}</text>
<text x="425" y="330" font-size="34" font-weight="800" text-anchor="middle" fill="#0c121c" font-family="Arial, sans-serif">${xml(t)}</text>
<text x="425" y="400" font-size="20" text-anchor="middle" fill="#475569" font-family="Arial, sans-serif">${pageCount} printable pages - instant download</text>
<rect x="140" y="460" width="570" height="14" rx="7" fill="#cbd5e1"/>
<rect x="140" y="500" width="570" height="14" rx="7" fill="#cbd5e1"/>
<rect x="140" y="540" width="400" height="14" rx="7" fill="#cbd5e1"/>
<text x="425" y="640" font-size="22" text-anchor="middle" fill="#0c121c" font-family="Arial, sans-serif">Print at home - US Letter - PDF</text>
<text x="425" y="690" font-size="18" text-anchor="middle" fill="#475569" font-family="Arial, sans-serif">Generic utility - no brand names or art</text>
<rect x="240" y="760" width="370" height="70" rx="35" fill="#0c121c"/>
<text x="425" y="805" font-size="26" font-weight="700" text-anchor="middle" fill="#f1e9d6" font-family="Arial, sans-serif">Instant download</text>
</svg>`;
}

// Build one printable product from an idea + template.
function buildPrintable({ idea, templateId = "collection-tracker" } = {}) {
  const tpl = TEMPLATES[templateId];
  if (!tpl) throw new Error(`Unknown printable template: ${templateId}`);
  const nicheLabel = idea && idea.nicheLabel ? idea.nicheLabel : "Collector";
  const title = tpl.title(nicheLabel);
  if (isBlocked(title)) throw new Error("Blocked term in printable title");
  const pages = tpl.pages();
  const pdf = buildPdf({ title, subtitle: tpl.subtitle, pages });
  const mockup = mockupSvg({ title, subtitle: tpl.subtitle, templateId, pageCount: pages.length });
  return {
    title,
    subtitle: tpl.subtitle,
    description: tpl.description,
    tags: tpl.tags,
    templateId,
    pageCount: pages.length,
    pdfBase64: pdf.toString("base64"),
    pdfBytes: pdf.length,
    mockupSvg: mockup,
    nicheId: idea ? idea.nicheId : null,
    nicheLabel,
    ideaId: idea ? idea.id : null,
    ideaTitle: idea ? idea.title : null,
    generic: true,
  };
}

// Batch: "Make 10 products" — one per template x niche combo, evidence-backed.
function buildBatch({ ideas = [], count = 10 } = {}) {
  const out = [];
  const combos = [];
  for (const idea of ideas) for (const tid of TEMPLATE_IDS) combos.push({ idea, templateId: tid });
  // If no ideas supplied, still build generic niche printables (evidence comes from the idea list in the UI).
  if (!combos.length) {
    for (const tid of TEMPLATE_IDS) combos.push({ idea: null, templateId: tid });
  }
  for (const c of combos.slice(0, count)) {
    try { out.push(buildPrintable(c)); } catch { /* skip blocked */ }
  }
  return out;
}

module.exports = { TEMPLATES, TEMPLATE_IDS, buildPdf, mockupSvg, buildPrintable, buildBatch };
