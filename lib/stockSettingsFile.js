"use strict";
// lib/stockSettingsFile.js
// Server-side storage shared by the stock commercial settings (buy banner, my
// styles): one JSON file each in the data folder, one entry per tenant. The
// files hold Joshua's own words and this repo is public, so every file name
// used here must also be listed in .gitignore.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

function settingsFile(name) {
  const filePath = () => path.join(process.env.DATA_DIR || path.join(process.cwd(), "data"), name);

  // No file yet is an empty map. A broken file throws, so it is never overwritten.
  function readAll() {
    try {
      return new Map(Object.entries(JSON.parse(fs.readFileSync(filePath(), "utf8"))));
    } catch (err) {
      if (err.code === "ENOENT") return new Map();
      throw err;
    }
  }

  function writeAll(all) {
    const file = filePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${crypto.randomUUID()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(all), null, 2), { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmp, file);
  }

  return { filePath, readAll, writeAll };
}

module.exports = { settingsFile };
