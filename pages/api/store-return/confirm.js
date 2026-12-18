const { confirmSignup } = require("../../../lib/storeReturn/emailList");
export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).send("Method not allowed"); }
  try {
    const result = await confirmSignup(String(req.query.token || ""));
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.status(result.ok ? 200 : 400).send(result.ok ? "<!doctype html><meta charset=utf-8><title>Confirmed</title><h1>Email confirmed</h1><p>You are subscribed to Jardins Outpost updates. Unsubscribe any time using the link in an email.</p>" : "<!doctype html><meta charset=utf-8><title>Confirmation unavailable</title><h1>Confirmation link unavailable</h1><p>This link may have expired or already been used. Please sign up again if you still want updates.</p>");
  } catch (error) {
    console.warn("[store-return/confirm]", error.message);
    return res.status(500).send("Confirmation could not be completed. Please try again.");
  }
}
