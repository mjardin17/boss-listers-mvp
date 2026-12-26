// app/api/commercials/route.js
// Trigger and track commercial generation — ported to the App Router
// 2026-08-24. Logic and the tenant-scoping security fix preserved.
// Shared core lives in lib/commercialJob.js (also used by the Buddy tools).

import { resolveSession } from "../../../lib/supabaseAuth";
import { getCommercialJob, createCommercialJob } from "../../../lib/commercialJob";

export const runtime = "nodejs";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

async function requireTenant(request) {
  const authHeader = request.headers.get("authorization") || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : null;
  const session = token ? await resolveSession(process.env, token) : null;
  return session?.tenantId || null;
}

export async function GET(request) {
  try {
    const tenantId = await requireTenant(request);
    if (!tenantId) return jsonResponse({ ok: false, error: "Unauthorized" }, 401);

    const url = new URL(request.url);
    const jobId = url.searchParams.get("jobId");
    if (!jobId) return jsonResponse({ ok: false, error: "jobId required" }, 400);

    const out = await getCommercialJob({ tenantId, jobId });
    return jsonResponse(out.json, out.status);
  } catch (err) {
    console.error("[commercials GET]", err.message);
    return jsonResponse({ ok: false, error: err.message }, 500);
  }
}

export async function POST(request) {
  try {
    const tenantId = await requireTenant(request);
    if (!tenantId) return jsonResponse({ ok: false, error: "Unauthorized" }, 401);

    const body = await request.json();
    const { listingId, images, productName, description, price, sessionId } = body || {};

    const out = await createCommercialJob({ tenantId, listingId, images, productName, description, price, sessionId });
    return jsonResponse(out.json, out.status);
  } catch (err) {
    console.error("[commercials POST]", err.message);
    return jsonResponse({ ok: false, error: err.message }, 500);
  }
}
