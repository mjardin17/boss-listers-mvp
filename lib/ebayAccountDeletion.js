"use strict";
const { createClient } = require("@supabase/supabase-js");
const {
  DEFAULT_BODY_LIMIT, PayloadTooLargeError, readRawBody, endpointUrl,
  generateChallengeResponse, verifyEbayNotification,
} = require("./ebayNotificationSignature");
const ROUTE_PATH = "/api/channels/ebay/account-deletion";

function createAccountDeletionHandler({
  createDbClient = createClient,
  verifySignature = verifyEbayNotification,
  env = process.env,
  maxBodyBytes = DEFAULT_BODY_LIMIT,
} = {}) {
  return async function ebayAccountDeletionHandler(req, res) {
    if (req.method !== "GET" && req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ error: "Method not allowed" });
    }
    if (req.method === "GET") {
      const challengeCode = req.query?.challenge_code;
      if (typeof challengeCode !== "string" || !challengeCode) return res.status(400).json({ error: "Missing challenge_code" });
      const verificationToken = String(env.EBAY_DELETION_VERIFICATION_TOKEN || "");
      if (!verificationToken) return res.status(500).json({ error: "eBay endpoint verification is not configured." });
      try {
        const endpoint = endpointUrl(req, ROUTE_PATH, env, "EBAY_DELETION_ENDPOINT_URL");
        const challengeResponse = generateChallengeResponse(challengeCode, verificationToken, endpoint);
        res.setHeader("Content-Type", "application/json");
        return res.status(200).json({ challengeResponse });
      } catch { return res.status(500).json({ error: "eBay endpoint URL is not configured correctly." }); }
    }

    let rawBody;
    try { rawBody = await readRawBody(req, maxBodyBytes); }
    catch (error) {
      if (error instanceof PayloadTooLargeError) return res.status(413).json({ error: "Notification payload too large." });
      return res.status(500).json({ error: "Notification body could not be read." });
    }
    let verified = false;
    try { verified = await verifySignature(rawBody, req.headers?.["x-ebay-signature"], { env }); }
    catch { return res.status(500).json({ error: "eBay signature verification service is unavailable." }); }
    if (!verified) return res.status(412).json({ error: "Invalid eBay signature." });

    let payload;
    try { payload = JSON.parse(rawBody.toString("utf8")); }
    catch { return res.status(400).json({ error: "Invalid notification payload." }); }
    const rawUsername = payload?.notification?.data?.username;
    const username = typeof rawUsername === "string" ? rawUsername.trim() : "";
    if (!username) return res.status(400).json({ error: "Notification did not contain an eBay username." });
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return res.status(500).json({ error: "Connection storage is unavailable." });

    try {
      const db = createDbClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
      const { error } = await db.from("tenant_marketplace_connections").delete()
        .eq("marketplace", "ebay")
        .eq("account_identifier", username);
      if (error) return res.status(500).json({ error: "The eBay connection could not be deleted." });
      return res.status(204).end();
    } catch { return res.status(500).json({ error: "The eBay connection could not be deleted." }); }
  };
}

module.exports = { ROUTE_PATH, createAccountDeletionHandler };
