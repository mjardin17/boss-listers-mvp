"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const SKILLS_FILE = path.join(process.cwd(), ".buddy-browser-skills.json");
const SCHEDULES = new Set(["off", "daily", "weekly"]);

function readStore(file = SKILLS_FILE) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(parsed.skills) ? parsed.skills.filter((skill) => skill && typeof skill.id === "string" && typeof skill.task === "string") : [];
  } catch { return []; }
}
function writeStore(skills, file = SKILLS_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify({ skills }, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}
function listSkills({ file = SKILLS_FILE } = {}) {
  return readStore(file).map(({ id, title, task, startUrl, createdAt, schedule, lastRunAt }) => ({ id, title, task, startUrl, createdAt, schedule: SCHEDULES.has(schedule) ? schedule : "off", lastRunAt: lastRunAt || null }));
}
function saveSkill({ completed, title, schedule = "off", file = SKILLS_FILE, now = () => new Date().toISOString() } = {}) {
  if (!completed || !completed.task || !completed.startUrl || !completed.result) throw new Error("Only a completed browser task can be saved as a skill.");
  if (!SCHEDULES.has(schedule)) throw new Error("Choose no schedule, daily, or weekly.");
  const cleanTitle = String(title || completed.task).trim().slice(0, 80);
  if (!cleanTitle) throw new Error("Name this skill first.");
  const skills = readStore(file);
  const existing = skills.find((skill) => skill.task === completed.task && skill.startUrl === completed.startUrl);
  if (existing) {
    existing.title = cleanTitle;
    existing.schedule = schedule;
    writeStore(skills, file);
    return listSkills({ file }).find((skill) => skill.id === existing.id);
  }
  const skill = { id: crypto.randomUUID(), title: cleanTitle, task: String(completed.task).slice(0, 1200), startUrl: String(completed.startUrl).slice(0, 500), createdAt: now(), schedule, lastRunAt: null };
  skills.push(skill);
  writeStore(skills, file);
  return listSkills({ file }).find((item) => item.id === skill.id);
}
function updateSchedule({ id, schedule, file = SKILLS_FILE } = {}) {
  if (!SCHEDULES.has(schedule)) throw new Error("Choose no schedule, daily, or weekly.");
  const skills = readStore(file);
  const skill = skills.find((item) => item.id === id);
  if (!skill) throw new Error("Saved skill not found.");
  skill.schedule = schedule;
  writeStore(skills, file);
  return listSkills({ file }).find((item) => item.id === id);
}
function dueSkills({ skills, now = Date.now() } = {}) {
  return (skills || []).filter((skill) => {
    if (!skill || !["daily", "weekly"].includes(skill.schedule)) return false;
    const last = Date.parse(skill.lastRunAt || skill.createdAt || 0);
    const interval = skill.schedule === "daily" ? 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000;
    return !Number.isFinite(last) || now - last >= interval;
  });
}

let scheduler = null;
function startScheduler({ intervalMs = 60_000, runSkill, isBusy = () => false, file = SKILLS_FILE } = {}) {
  if (scheduler) return scheduler;
  const run = async () => {
    if (!runSkill || isBusy()) return;
    const skills = readStore(file);
    const skill = dueSkills({ skills })[0];
    if (!skill) return;
    skill.lastRunAt = new Date().toISOString();
    writeStore(skills, file);
    try { await runSkill(skill); } catch { /* The next scheduled attempt will retry. */ }
  };
  scheduler = setInterval(() => { void run(); }, intervalMs);
  scheduler.unref?.();
  return scheduler;
}

module.exports = { SKILLS_FILE, SCHEDULES, listSkills, saveSkill, updateSchedule, dueSkills, startScheduler };
