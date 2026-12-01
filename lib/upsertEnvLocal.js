// lib/upsertEnvLocal.js
// Replace or append NAME=value lines in a dotenv file (typically .env.local).
// Never logs values — only variable names.
const fs = require("fs");
const path = require("path");

/**
 * @param {string} filePath
 * @param {Record<string, string>} entries
 * @returns {{ replaced: string[], appended: string[] }}
 */
function upsertEnvLocal(filePath, entries) {
  const names = Object.keys(entries);
  if (!names.length) return { replaced: [], appended: [] };
  const dest = path.resolve(filePath);
  const text = fs.existsSync(dest) ? fs.readFileSync(dest, "utf8") : "";
  const nl = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.length ? text.split(/\r?\n/) : [];
  const present = {};
  const out = lines.map((line) => {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=/);
    if (m && Object.prototype.hasOwnProperty.call(entries, m[1])) {
      present[m[1]] = true;
      return `${m[1]}=${entries[m[1]]}`;
    }
    return line;
  });
  const appended = [];
  const replaced = [];
  for (const k of names) {
    if (present[k]) {
      replaced.push(k);
    } else {
      appended.push(k);
      if (out.length && out[out.length - 1] === "") {
        out.splice(out.length - 1, 0, `${k}=${entries[k]}`);
      } else {
        out.push(`${k}=${entries[k]}`);
      }
    }
  }
  let result = out.join(nl);
  if (result.length && !result.endsWith(nl)) result += nl;
  fs.writeFileSync(dest, result, "utf8");
  return { replaced, appended };
}

module.exports = { upsertEnvLocal };
