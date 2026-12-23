"use strict";
// lib/stockStyleSettings.js
// Server-side store for "my styles": whole stock commercial setups saved under
// a name, one list per tenant, in the gitignored data folder. A style only
// fills in the Make video screen. Nothing here creates, posts or schedules.

const crypto = require("crypto");
const { normalizeStyle, READY_STYLES } = require("./stockCommercials");
const { settingsFile } = require("./stockSettingsFile");

const { filePath: stylesPath, readAll, writeAll } = settingsFile("stock-style-settings.json");
const MAX_SAVED_STYLES = 60;

function savedStyles(all, tenantId) {
  const list = all.get(String(tenantId));
  return Array.isArray(list) ? list : [];
}

// Saved styles first (newest on top), then the ready-made ones. A saved style
// that no longer works (its background was removed) is skipped, not deleted.
function listStyles(tenantId) {
  let saved = [];
  try {
    saved = savedStyles(readAll(), tenantId).flatMap((style) => {
      try {
        return [{ id: style.id, ...normalizeStyle(style) }];
      } catch {
        return [];
      }
    });
  } catch (err) {
    console.error("[stock-styles] saved styles unreadable:", err.code || err.name);
  }
  return [...saved, ...READY_STYLES];
}

// Saving under a name that category already uses replaces that style.
function saveStyle(tenantId, input) {
  if (!tenantId) throw new Error("A tenant is required to save a style.");
  const clean = normalizeStyle(input);
  const all = readAll();
  const saved = savedStyles(all, tenantId);
  const isSame = (style) => style?.category === clean.category && String(style.name).toLowerCase() === clean.name.toLowerCase();
  const others = saved.filter((style) => !isSame(style));
  if (others.length >= MAX_SAVED_STYLES) {
    const err = new Error(`You have ${MAX_SAVED_STYLES} saved styles. Delete one first.`);
    err.statusCode = 400;
    throw err;
  }
  const style = { id: saved.find(isSame)?.id || crypto.randomUUID(), ...clean };
  all.set(String(tenantId), [style, ...others]);
  writeAll(all);
  return style;
}

// Ready-made styles are not in the file, so they can never be deleted.
function deleteStyle(tenantId, id) {
  const all = readAll();
  const saved = savedStyles(all, tenantId);
  const left = saved.filter((style) => style?.id !== id);
  if (left.length === saved.length) return false;
  all.set(String(tenantId), left);
  writeAll(all);
  return true;
}

module.exports = { stylesPath, MAX_SAVED_STYLES, listStyles, saveStyle, deleteStyle };
