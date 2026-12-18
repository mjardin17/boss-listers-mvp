const { unsubscribe } = require("../../../lib/storeReturn/emailList");
export default async function handler(req, res) {
  if (!["GET","POST"].includes(req.method)) { res.setHeader("Allow", "GET, POST"); return res.status(405).send("Method not allowed"); }
  try {
    const result = await unsubscribe(String(req.query.token || req.body?.token || ""));
    if (req.method === "POST") return res.status(result.ok ? 200 : 400).send("");
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.status(result.ok ? 200 : 400).send(result.ok ? "<!doctype html><meta charset=utf-8><title>Unsubscribed</title><h1>You are unsubscribed</h1><p>You will not receive marketing updates from Jardins Outpost.</p>" : "<!doctype html><meta charset=utf-8><title>Link unavailable</title><h1>This unsubscribe link is unavailable</h1>");
  } catch (error) {
    console.error("[store-return/unsubscribe]", error.message);
    return res.status(500).send("Could not process unsubscribe.");
  }
}
