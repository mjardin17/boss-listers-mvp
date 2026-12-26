// pages/api/lots
// GET -> the signed-in tenant's private lot drafts (title, price, member SKUs, group photo).
// Read-only. Lots are only ever created through Buddy's lot_create Confirm card;
// nothing is listed, synced or posted from here.

import lots from "../../../lib/lots";
import { requireSession } from "../../../lib/requireSession";

export default async function handler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const list = lots.listLots(session.tenantId).map((lot) => ({
    id: lot.id,
    title: lot.title,
    price: lot.price,
    memberSkus: lot.memberSkus,
    groupPhotoUrl: lot.groupPhotoUrl || null,
    updatedAt: lot.updatedAt,
    createdAt: lot.createdAt,
  }));
  return res.status(200).json({ ok: true, lots: list });
}
