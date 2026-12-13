"use strict";
// lib/costSuggestions.js
// Server-side only: reads the sourcing buy list (sourcing_sessions.summary.buyList),
// which records what the seller was asked to pay for each item. Used to suggest
// a cost for products that still have none. Never writes, never contacts a supplier.
const { createClient } = require("@supabase/supabase-js");

let client = null;
function db() {
  if (!client) {
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      const err = new Error("Supabase not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
      err.statusCode = 503;
      throw err;
    }
    client = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  }
  return client;
}

/** Every saved sourcing buy-list item for this user: title, source, price (what was paid). */
async function readBuyList(userId) {
  if (!userId || typeof userId !== "string") return [];
  const { data, error } = await db()
    .from("sourcing_sessions")
    .select("session_date,summary")
    .eq("user_id", userId)
    .order("session_date", { ascending: false })
    .limit(1000);
  if (error) throw error;
  const entries = [];
  for (const row of data || [])
    for (const item of Array.isArray(row.summary && row.summary.buyList) ? row.summary.buyList : [])
      entries.push(item);
  return entries;
}

module.exports = { readBuyList };
