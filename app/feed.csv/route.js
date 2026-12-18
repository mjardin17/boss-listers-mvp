import { NextResponse } from "next/server";
import inventory from "../../lib/supabaseInventory";
const { isListable } = require("../../lib/listingGuards");

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function csvCell(value) {
  const text = String(value ?? "");
  return `"${text.replaceAll('"', '""').replace(/[\r\n]+/g, " ")}"`;
}

export async function GET() {
  const tenantId = process.env.SHOPPING_FEED_TENANT_ID || process.env.PLATFORM_OWNER_TENANT_ID;
  if (!tenantId) return new Response("Shopping feed is not configured.\n", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  try {
    const products = await inventory.listShoppingFeedProducts(tenantId);
    const rows = [["id", "title", "description", "link", "image_link", "availability", "price", "condition"]];
    for (const product of products) {
      if (!isListable({ sku: product.sku, title: product.title, description: product.description })) continue; // Keep blocked inventory out of the public feed.
      if (!product.image_url || !/^https:\/\//i.test(product.image_url) || !product.link || !/^https:\/\//i.test(product.link)) continue;
      const price = Number(product.price);
      const quantity = Number(product.quantity);
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(quantity) || quantity <= 0) continue;
      rows.push([
        product.sku,
        product.title,
        product.description || product.title,
        product.link,
        product.image_url,
        "in stock",
        `${price.toFixed(2)} USD`,
        product.condition || "used",
      ]);
    }
    const csv = `${rows.map((row) => row.map(csvCell).join(",")).join("\n")}\n`;
    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (error) {
    console.error("[shopping-feed]", error.message);
    return new Response("Shopping feed is temporarily unavailable.\n", { status: 503, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
}
