const {
  DEFAULT_BODY_LIMIT, PayloadTooLargeError, readRawBody, endpointUrl,
  generateChallengeResponse, verifyEbayNotification,
} = require("../../../lib/ebayNotificationSignature");

export const config = { api: { bodyParser: false } };
const ROUTE_PATH = "/api/inventory/ebay-webhook";

export default async function handler(req, res) {
  if (req.method === "GET") {
    const challengeCode = req.query?.challenge_code;
    const verificationToken = String(process.env.EBAY_WEBHOOK_VERIFY_TOKEN || "");
    if (typeof challengeCode !== "string" || !challengeCode) return res.status(400).json({ error: "Missing challenge_code" });
    if (!verificationToken) return res.status(503).json({ error: "Webhook verification token not configured." });
    try {
      const endpoint = endpointUrl(req, ROUTE_PATH, process.env, "EBAY_INVENTORY_WEBHOOK_ENDPOINT_URL");
      return res.status(200).json({ challengeResponse: generateChallengeResponse(challengeCode, verificationToken, endpoint) });
    } catch { return res.status(500).json({ error: "Webhook endpoint URL is not configured correctly." }); }
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }

  let rawBody;
  try { rawBody = await readRawBody(req, DEFAULT_BODY_LIMIT); }
  catch (error) {
    if (error instanceof PayloadTooLargeError) return res.status(413).json({ error: "Notification payload too large." });
    return res.status(500).json({ error: "Notification body could not be read." });
  }
  let verified = false;
  try { verified = await verifyEbayNotification(rawBody, req.headers?.["x-ebay-signature"], { env: process.env }); }
  catch { return res.status(500).json({ error: "eBay signature verification service is unavailable." }); }
  if (!verified) return res.status(412).json({ error: "Invalid eBay signature." });

  // This endpoint has no verified stock-update event mapping. Do not apply the
  // former ITEM_SOLD / INVENTORY_QUANTITY_CHANGED / LISTING_STATUS_CHANGED
  // pseudo-events to inventory. A valid eBay message is acknowledged without mutation.
  try { JSON.parse(rawBody.toString("utf8")); }
  catch { return res.status(400).json({ error: "Invalid notification payload." }); }
  return res.status(204).end();
}
