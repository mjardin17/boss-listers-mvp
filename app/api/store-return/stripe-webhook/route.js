import { recordRealOrder, recordRedemptionOrder } from "../../../../lib/storeReturn/orders";
import stripeSignature from "../../../../lib/storeReturn/stripeSignature";

export const runtime = "nodejs";

export async function POST(request) {
  const secret = process.env.OUTPOST_STRIPE_WEBHOOK_SECRET;
  const signature = request.headers.get("stripe-signature");
  if (!secret || !signature) return Response.json({ ok: false, error: "Webhook not configured" }, { status: 401 });
  const raw = await request.text();
  if (!await stripeSignature.validStripeSignature(raw, signature, secret)) return Response.json({ ok: false, error: "Invalid Stripe signature" }, { status: 401 });
  try {
    const event = JSON.parse(raw);
    if (!["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type)) return Response.json({ ok: true, ignored: true });
    const session = event.data?.object || {};
    if (session.payment_status !== "paid") return Response.json({ ok: true, pending: true });
    const email = session.customer_details?.email || session.customer_email;
    const metadata = session.metadata || {};
    const order = await recordRealOrder({
      sourceSite: "jardins-outpost",
      sourceOrderId: String(session.id || ""),
      sourceEventId: String(event.id || ""),
      buyerEmail: email,
      buyerId: session.customer ? String(session.customer) : null,
      currency: String(session.currency || "usd").toUpperCase(),
      total: Number(session.amount_total || 0) / 100,
      item: {
        sku: metadata.item_sku || null,
        title: metadata.item_title || null,
        category: metadata.item_category || null,
        image_url: metadata.item_image_url || null,
        store_url: metadata.item_url || null,
      },
      paidAt: new Date(Number(event.created || Date.now() / 1000) * 1000).toISOString(),
    });
    const checkoutRef = metadata.store_return_checkout_ref || metadata.checkout_ref;
    let redemption = null;
    if (checkoutRef) {
      redemption = await recordRedemptionOrder({
        checkoutRef,
        stripeSessionId: session.id,
        paymentIntentId: session.payment_intent,
        orderId: session.id,
      });
    }
    return Response.json({ ok: true, orderId: order.orderId, redemption: redemption?.ok || false });
  } catch (error) {
    console.error("[outpost-stripe-webhook]", error.message);
    return Response.json({ ok: false, error: "Order processing failed; Stripe may retry this event." }, { status: 500 });
  }
}
