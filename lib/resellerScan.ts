// lib/resellerScan.ts
// Buddy/server-side helper for the reseller scan pipeline — the same code the
// App Router routes POST /api/analyze and POST /api/scan use. Runs the scan in
// dryRun mode: vision reads the photo from a tmp file, nothing is written to
// public/uploads, nothing is uploaded to Supabase Storage, and no listing or
// inventory row is created. Josh's own uploads flow turns into a real listing
// only through the normal capture/confirm paths.

import { validateOrRepairAnalyzeDashboardPayload } from "./normalizedListingSchema";
import { applyResellerScanAnalysisToPayload } from "./arbitrageEngine";

export type ResellerScanPhoto = { imageBase64: string; mediaType?: string; fileName?: string };

export type ResellerScanInput = {
  photos: ResellerScanPhoto[];
  barcode?: string;
  titleHint?: string;
  tenantId?: string;
  userId?: string;
  requestId?: string;
};

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_PHOTOS = 5;
const MAX_BYTES = 12 * 1024 * 1024;

export async function resellerScan(input: ResellerScanInput): Promise<any> {
  const photos = (Array.isArray(input.photos) ? input.photos : []).filter((p) => p && typeof p.imageBase64 === "string" && p.imageBase64);
  if (!photos.length && !input.barcode) {
    const err = new Error("Provide at least one product image or a UPC/EAN barcode.");
    (err as any).status = 400;
    throw err;
  }

  const formData = new FormData();
  for (const [i, photo] of photos.slice(0, MAX_PHOTOS).entries()) {
    const bytes = Buffer.from(photo.imageBase64, "base64");
    if (!bytes.length || bytes.length > MAX_BYTES) {
      const err = new Error("Each image must be 12MB or smaller.");
      (err as any).status = 400;
      throw err;
    }
    const type = IMAGE_TYPES.has(String(photo.mediaType || "").toLowerCase()) ? String(photo.mediaType).toLowerCase() : "image/jpeg";
    const safeName = String(photo.fileName || `scan-${i + 1}.jpg`).replace(/[^a-zA-Z0-9._-]/g, "-").slice(-80);
    formData.append("photos", new File([bytes], safeName, { type }));
  }
  const titleHint = String(input.titleHint || "").trim().slice(0, 200);
  if (titleHint) formData.append("titleHint", titleHint);
  const barcode = String(input.barcode || "").replace(/\D/g, "").slice(0, 14);
  if (barcode) formData.append("barcode", barcode);
  formData.append("dryRun", "true");

  // Loaded lazily so the validation above runs (and rejects bad input)
  // before the ESM-only pipeline is imported — see analyzeService.js.
  const { analyzeFormData } = await import("./analyzeService.js");
  const analysis = await analyzeFormData(formData, {
    requestId: input.requestId,
    userId: input.userId,
    tenantId: input.tenantId,
  });
  return applyResellerScanAnalysisToPayload(validateOrRepairAnalyzeDashboardPayload(analysis));
}
