const { requireOwnerSession } = require("../../lib/requireSession");
const { readAllStorefronts } = require("../../lib/storefrontsAll");

export default async function handler(req, res) {
  if (req.method !== "GET") { res.setHeader("Allow", "GET"); return res.status(405).json({ ok: false, error: "Method not allowed" }); }
  const session = await requireOwnerSession(req, res);
  if (!session) return;
  const stores = await readAllStorefronts();
  const storefronts = Object.entries(stores).map(([key, value]) => ({
    key, connected: Boolean(value?.connected), status: value?.connected ? "connected" : (value?.error || value?.note || "Not connected"),
    items: (value?.active || []).map((item) => ({ title: item.title || item.sku || "Untitled item", photo: item.image || item.imageUrl || null, price: item.price ?? null, quantity: item.quantity ?? null, status: item.status || "active" })),
    drafts: (value?.drafts || []).map((item) => ({ title: item.title || item.sku || "Untitled item", photo: item.image || item.imageUrl || null, price: item.price ?? null, quantity: item.quantity ?? null, status: "draft" })),
  }));
  // No Vinted connector is configured in this app. Do not fabricate a connection or inventory.
  if (!storefronts.some((store) => store.key === "vinted")) storefronts.push({ key: "vinted", connected: false, status: "Not connected. Showing no Vinted listings because none can be read.", items: [], drafts: [] });
  return res.status(200).json({ ok: true, readOnly: true, storefronts });
}
