const { createClient } = require("@supabase/supabase-js");
const { validSignature } = require("../../../lib/stripeSignature");
const { paidOrder, recordPaid } = require("../../../lib/ads/outpost");
const { service } = require("../../../lib/ads/service");
export const config = { api: { bodyParser: false } };
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).end();
  const env = process.env,
    secret = env.OUTPOST_STRIPE_WEBHOOK_SECRET,
    owner = env.PLATFORM_OWNER_TENANT_ID;
  if (!secret || !owner) return res.status(503).end();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 524288) return res.status(413).end();
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks);
  if (!validSignature(raw, req.headers["stripe-signature"], secret)) return res.status(400).end();
  try {
    const order = paidOrder(JSON.parse(raw), env.OUTPOST_LIVE === "YES");
    // Test transactions must never decrement live stock or teach the planner.
    if (order && (env.OUTPOST_LIVE === "YES" || env.OUTPOST_TEST_ORDERS === "YES")) {
      const db = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY);
      await recordPaid(order, owner, db, service(owner, db));
    }
    return res.json({ received: true });
  } catch {
    return res.status(503).json({ received: false });
  }
}
