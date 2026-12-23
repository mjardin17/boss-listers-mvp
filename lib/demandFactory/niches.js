"use strict";
// lib/demandFactory/niches.js
// Niches the demand engine may pick from. Every niche is generic wording only:
// no brand names, no logos, no characters, no trademarked art. Collector niches
// stay generic utility ("card collector", "die-cast garage") — never tied to
// any one seller's stock and never to a brand.

const NICHES = [
  { id: "card-collector", label: "Card collector", kind: "collector",
    phrases: ["card binder pages", "card collection tracker", "trading card storage", "card grading cost", "card show price sheet"],
    amazonCategory: "toys-and-games" },
  { id: "die-cast-garage", label: "Die-cast garage", kind: "collector",
    phrases: ["die cast car display", "die cast collector checklist", "die cast storage case", "model car organizer"],
    amazonCategory: "toys-and-games" },
  { id: "hobbies", label: "Hobbies", kind: "general",
    phrases: ["hobby organizer", "craft storage", "scrapbook planner", "puzzle organizer", "board game storage"],
    amazonCategory: "arts-crafts" },
  { id: "pets", label: "Pets", kind: "general",
    phrases: ["pet care planner", "dog training tracker", "pet feeding schedule", "pet medication log"],
    amazonCategory: "pet" },
  { id: "trades", label: "Trades", kind: "general",
    phrases: ["contractor job tracker", "tool inventory list", "work order form", "estimate sheet", "invoice tracker"],
    amazonCategory: "tools" },
  { id: "fitness", label: "Fitness", kind: "general",
    phrases: ["workout planner", "meal prep planner", "fitness tracker", "running log"],
    amazonCategory: "sports" },
  { id: "home", label: "Home", kind: "general",
    phrases: ["home inventory list", "moving checklist", "cleaning schedule", "pantry organizer", "budget planner"],
    amazonCategory: "home-kitchen" },
  { id: "holidays", label: "Holidays", kind: "general",
    phrases: ["holiday gift planner", "christmas shopping list", "holiday card tracker", "gift wrapping checklist"],
    amazonCategory: "office" },
  { id: "parenting", label: "Parenting", kind: "general",
    phrases: ["baby milestone tracker", "kids chore chart", "school lunch planner", "parenting planner"],
    amazonCategory: "baby" },
  { id: "teachers", label: "Teachers", kind: "general",
    phrases: ["lesson plan template", "classroom organizer", "teacher planner", "student tracker"],
    amazonCategory: "office" },
  { id: "gaming-accessories", label: "Gaming accessories", kind: "general",
    phrases: ["gaming setup planner", "controller storage", "game collection tracker", "gaming desk organizer"],
    amazonCategory: "electronics" },
];

const BLOCKED = [
  "pokemon", "hot wheels", "mattel", "marvel", "disney", "nintendo",
  "lego", "barbie", "star wars", "hello kitty", "nike", "adidas",
  "apple", "sony", "xbox", "playstation", "hasbro", "nerf",
];

function isBlocked(text) {
  const t = String(text || "").toLowerCase();
  return BLOCKED.some((b) => t.includes(b));
}

function nicheById(id) {
  return NICHES.find((n) => n.id === id) || null;
}

module.exports = { NICHES, BLOCKED, isBlocked, nicheById };
