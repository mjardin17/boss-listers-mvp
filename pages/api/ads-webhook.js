const { verify } = require("../../lib/ads/tracking");
const { service } = require("../../lib/ads/service");
export const config = { api: { bodyParser: false } };
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 65536) return res.status(413).end();
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  if (!verify(raw, req.headers, process.env.ADS_WEBHOOK_SECRET)) return res.status(401).end();
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    return res.status(400).end();
  }
  if (!event?.ref) return res.status(400).end();
  try {
    const ok = await service().ingest(event);
    return res.status(ok ? 200 : 422).json({ ok });
  } catch {
    return res.status(503).json({ ok: false, error: "Check event processing and platform status." });
  }
}
