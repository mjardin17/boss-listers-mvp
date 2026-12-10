// lib/dropship/db.js
// Tenant-scoped reads and writes for the dropship tables. Service role,
// same as the orders API. Secrets stay in the request headers to Supabase
// and are never returned.

const { createClient } = require("@supabase/supabase-js");

function client() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    const err = new Error("Supabase is not configured");
    err.statusCode = 503;
    throw err;
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

function isMissingColumn(error) {
  const code = error && (error.code || error.pgCode);
  return code === "42703" || code === "PGRST204" || /dropship|supplier_/i.test(String(error && error.message || ""));
}

function isMissingTable(error) {
  const code = error && error.code;
  return code === "42P01" || code === "PGRST205" || /dropship_/i.test(String(error && error.message || ""));
}

module.exports = { client, isMissingColumn, isMissingTable };
