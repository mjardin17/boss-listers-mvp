// POST { id, action }
//   approve | reject | retry — the existing review actions. Approve never publishes.
//   edit — Josh changes title, description, price, condition, and the other listing fields.
//   disposition — inventory, draft, or live. Live still waits for the listing page's OK.
//   shape — single, variation, or one listing that contains several items.
import type { NextApiRequest, NextApiResponse } from "next";
import { cleanDisposition, cleanEdits, cleanShape, groupPriceFromUnit, overlayEdits } from "../../../lib/intake/batchPlan";
import { saveIntakeProduct } from "../../../lib/intake/server";
import { getItem, updateItem, withLog, type IntakeItem } from "../../../lib/intake/store";

const { requireSession } = require("../../../lib/requireSession");

async function syncProduct(tenantId: string, item: IntakeItem | null) {
  if (!item?.sku) return item;
  try {
    await saveIntakeProduct(tenantId, item);
  } catch {
    // The intake record still holds the edit. The product row updates the next time a draft is saved.
  }
  return item;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return;
  const id = String(req.body?.id || "");
  const action = String(req.body?.action || "");
  const item = getItem(session.tenantId, id);
  if (!item) return res.status(404).json({ ok: false, error: "No such item." });

  if (action === "edit") {
    const cleaned = cleanEdits(req.body?.fields);
    if (!cleaned.ok) return res.status(400).json({ ok: false, error: cleaned.errors.join(" ") });
    const next = updateItem(session.tenantId, id, (cur) => {
      const edits = { ...(cur.edits || {}), ...cleaned.edits };
      const quantity = edits.quantity || cur.quantity || 1;
      const unit = edits.price != null ? edits.price : cur.price?.suggested;
      const mixed = cur.repeated === false && Array.isArray(cur.contents) && cur.contents.length > 1;
      return {
        edits,
        draft: overlayEdits(cur.draft, edits),
        quantity,
        price: edits.price != null
          ? { suggested: edits.price, basis: "manual" as const, note: mixed ? "Price you typed for the listing. It was not multiplied by the number of items." : "Price you typed." }
          : cur.price,
        groupPrice: mixed ? cur.groupPrice : groupPriceFromUnit(unit, quantity, edits.price != null ? "the price you typed" : "the single-item price"),
        log: withLog(cur, "Josh", "Edited the draft."),
      };
    });
    await syncProduct(session.tenantId, next);
    return res.status(200).json({ ok: true, item: getItem(session.tenantId, id) });
  }

  if (action === "disposition") {
    const disposition = cleanDisposition(req.body?.disposition, item.mode || "listing");
    if (item.mode === "inventory" && disposition !== "inventory") {
      return res.status(400).json({ ok: false, error: "Inventory-only items stay in inventory. Start a listing pile if you want a draft." });
    }
    const next = updateItem(session.tenantId, id, (cur) => ({
      disposition,
      log: withLog(cur, "Josh", disposition === "live" ? "Wants this to go live. It still needs OK on the listing page." : disposition === "inventory" ? "Save to inventory, not a listing." : "Save as a draft."),
    }));
    return res.status(200).json({ ok: true, item: next });
  }

  if (action === "shape") {
    const listingShape = cleanShape(req.body?.listingShape);
    if (!listingShape) return res.status(400).json({ ok: false, error: "Unknown listing shape." });
    const next = updateItem(session.tenantId, id, (cur) => ({
      listingShape,
      listingShapeChosen: true,
      listingShapeReason: listingShape === "multi"
        ? "You chose one listing that contains every item in the picture."
        : listingShape === "variation"
          ? "You chose a variation listing."
          : "You chose a single listing.",
      log: withLog(cur, "Josh", `Listing shape: ${listingShape}.`),
    }));
    return res.status(200).json({ ok: true, item: next });
  }

  if (!["approve", "reject", "retry"].includes(action)) return res.status(400).json({ ok: false, error: "Unknown action." });
  const next = updateItem(session.tenantId, id, (cur) => {
    if (action === "reject") return { status: "rejected", log: withLog(cur, "Josh", "Rejected.") };
    if (action === "approve" && cur.mode === "pokemon" && cur.cardStatus === "needs_review" && cur.stage !== "review") {
      return { status: "queued", cardStatus: "confirmed", error: null, log: withLog(cur, "Josh", "Confirmed the card. Sent back through the bosses.") };
    }
    if (action === "retry" || cur.stage !== "review") return { status: "queued", error: null, log: withLog(cur, "Josh", action === "retry" ? "Asked the bosses to try again." : "OK'd it, sent back through the bosses.") };
    const live = cur.disposition === "live";
    return { status: "approved", log: withLog(cur, "Josh", live ? "Approved. Nothing is live until you press OK on the listing page." : "Approved. Draft stays off until you post it.") };
  });
  if (action === "approve" && next?.sku) await syncProduct(session.tenantId, next);
  const postHref = next?.disposition === "live" && next.status === "approved" && next.sku
    ? `/channels/create-listing?sku=${encodeURIComponent(next.sku)}`
    : null;
  return res.status(200).json({ ok: true, item: getItem(session.tenantId, id), postHref });
}
