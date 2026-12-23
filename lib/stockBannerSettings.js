"use strict";
// lib/stockBannerSettings.js
// Server-side store for the stock commercial buy banner. The contact line can
// be a phone number or email and this repo is public, so it is only ever kept
// in the gitignored data folder, one entry per tenant.

const { normalizeBannerSettings } = require("./stockCommercials");
const { settingsFile } = require("./stockSettingsFile");

const { filePath: settingsPath, readAll, writeAll } = settingsFile("stock-banner-settings.json");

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
  writeAll(all);
  return clean;
}

module.exports = { settingsPath, readBannerSettings, saveBannerSettings };
