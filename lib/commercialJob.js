// lib/commercialJob.js
// Shared core for app/api/commercials and the Buddy tools commercial_job_status
// (read-only) and propose_commercial_job (confirm card). Tenant isolation is
// enforced here: every query carries the caller's tenant_id.

const { rest } = require("./supabaseRest");
const { randomUUID } = require("node:crypto");

/** GET: one commercial job, tenant-scoped. */
async function getCommercialJob({ tenantId, jobId }) {
  const id = String(jobId || "").trim().slice(0, 120);
  if (!id) return { status: 400, json: { ok: false, error: "jobId required" } };
  const rows = await rest(process.env, "GET", `commercial_jobs?id=eq.${encodeURIComponent(id)}&tenant_id=eq.${encodeURIComponent(tenantId)}`);
  if (!rows.length) return { status: 404, json: { ok: false, error: "Not found" } };
  return { status: 200, json: { ok: true, job: rows[0] } };
}

/** POST: create a pending commercial job for a tenant-owned listing; queue the video pipeline when configured. */
async function createCommercialJob({ tenantId, listingId, images, productName, description, price, sessionId }) {
  const id = String(listingId || "").trim().slice(0, 120);
  if (!id || !Array.isArray(images) || images.length === 0) {
    return { status: 400, json: { ok: false, error: "Missing required fields" } };
  }
  if (images.length > 20) return { status: 400, json: { ok: false, error: "At most 20 images per commercial." } };
  // Verify the listing being turned into a commercial belongs to the caller's tenant
  // BEFORE creating anything or spending on the video pipeline webhook.
  const owned = await rest(
    process.env, "GET",
    `listings?id=eq.${encodeURIComponent(id)}&tenant_id=eq.${encodeURIComponent(tenantId)}&select=id`,
  );
  if (!owned.length) return { status: 404, json: { ok: false, error: "Listing not found" } };

  const jobId = `commercial_${Date.now()}_${randomUUID().slice(0, 8)}`;
  await rest(process.env, "POST", "commercial_jobs", {
    id: jobId,
    tenant_id: tenantId,
    listing_id: id,
    product_name: productName != null ? String(productName).slice(0, 300) : null,
    images: images.filter((u) => typeof u === "string").slice(0, 20),
    description: description != null ? String(description).slice(0, 5000) : null,
    price: price != null && Number.isFinite(Number(price)) ? Number(price) : null,
    status: "pending",
    created_at: new Date().toISOString(),
    session_id: sessionId != null ? String(sessionId).slice(0, 120) : null,
  });

  if (process.env.VIDEO_PIPELINE_WEBHOOK_URL) {
    queueVideoGeneration(jobId, { listingId: id, images, productName, description, price }).catch((err) => {
      console.error("[commercialJob] Webhook queue failed:", err.message);
    });
  }
  return { status: 201, json: { ok: true, jobId, status: "queued" } };
}

async function queueVideoGeneration(jobId, data) {
  const payload = { type: "generate_commercial", job_id: jobId, ...data };
  await fetch(process.env.VIDEO_PIPELINE_WEBHOOK_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Webhook-Secret": process.env.VIDEO_PIPELINE_WEBHOOK_SECRET || "",
    },
    body: JSON.stringify(payload),
  });
}

module.exports = { getCommercialJob, createCommercialJob };
