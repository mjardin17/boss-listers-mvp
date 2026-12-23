"use strict";
// lib/stockBannerSettings.js
// Server-side store for the stock commercial buy banner. The contact line can
// be a phone number or email and this repo is public, so it is only ever kept
// in the gitignored data folder, one entry per tenant.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { normalizeBannerSettings } = require("./stockCommercials");

function settingsPath() {
  return path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), "stock-banner-settings.json");
}

function readAll() {
  try {
    return new Map(Object.entries(JSON.parse(fs.readFileSync(settingsPath(), "utf8"))));
  } catch (err) {
    if (err.code === "ENOENT") return new Map();
    throw err;
  }
}

// Nothing saved, or a file that cannot be read, means the banner is off.
function readBannerSettings(tenantId) {
  try {
    return normalizeBannerSettings(readAll().get(String(tenantId)));
  } catch (err) {
    console.error("[stock-banner] settings unreadable:", err.code || err.name);
    return normalizeBannerSettings();
  }
}

function saveBannerSettings(tenantId, settings) {
  if (!tenantId) throw new Error("A tenant is required to save banner settings.");
  const clean = normalizeBannerSettings(settings);
  const all = readAll();
  all.set(String(tenantId), clean);
  const file = settingsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(all), null, 2), { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
  return clean;
}

module.exports = { settingsPath, readBannerSettings, saveBannerSettings };
