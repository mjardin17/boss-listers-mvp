import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { requireSession, authedFetch } from "../lib/clientAuth";

const FIELDS = [
  ["next_purchase_discount_pct", "Next-purchase discount (%)", "number"],
  ["repeat_discount_step_pct", "Extra discount per repeat order (%)", "number"],
  ["max_discount_pct", "Maximum discount (%)", "number"],
  ["code_valid_days", "Code validity (days)", "number"],
  ["loyalty_points_per_currency", "Points per currency unit", "number"],
  ["loyalty_reward_threshold", "Points for a reward", "number"],
  ["loyalty_reward_amount", "Loyalty reward ($)", "number"],
  ["referral_give_amount", "Referrer reward ($)", "number"],
  ["referral_get_amount", "Friend reward ($)", "number"],
  ["free_gift_sku", "Optional free gift SKU", "text"],
  ["free_gift_min_orders", "Orders for free gift", "number"],
  ["email_daily_limit", "Maximum email sends/day", "number"],
  ["drop_minimum_match_score", "Minimum Drop match score", "number"],
];

export default function StoreReturnPage() {
  const [data, setData] = useState(null); const [form, setForm] = useState({}); const [couponIds, setCouponIds] = useState({});
  const [error, setError] = useState(""); const [notice, setNotice] = useState(""); const [busy, setBusy] = useState("");
  const load = useCallback(async () => {
    setError("");
    try { const response = await authedFetch("/api/store-return/owner"); const body = await response.json(); if (!response.ok || !body.ok) throw new Error(body.error || "Could not load buyer return data."); setData(body); setForm(body.settings || {}); }
    catch (e) { setError(e.message || "Could not load buyer return data."); }
  }, []);
  useEffect(() => { if (requireSession()) void load(); }, [load]);
  async function save(event) {
    event.preventDefault(); setBusy("save"); setNotice(""); setError("");
    try { const settings = {}; for (const [key,,type] of FIELDS) settings[key] = type === "number" ? Number(form[key]) : form[key] || ""; settings.free_gift_enabled = Boolean(form.free_gift_enabled); const response = await authedFetch("/api/store-return/owner", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(settings) }); const body = await response.json(); if (!response.ok || !body.ok) throw new Error(body.error || "Could not save settings."); setNotice("Store Return settings saved."); await load(); }
    catch (e) { setError(e.message || "Could not save settings."); } finally { setBusy(""); }
  }
  async function activateSiteCoupon(coupon) {
    setBusy(coupon.id); setError(""); setNotice("");
    try { const response = await authedFetch("/api/store-return/site-coupon", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ codeId: coupon.id, externalCouponId: couponIds[coupon.id] }) }); const body = await response.json(); if (!response.ok || !body.ok) throw new Error(body.error || "Could not activate same-site coupon."); setNotice(`Source-site coupon is recorded as active (${coupon.source_site}).`); await load(); }
    catch (e) { setError(e.message || "Could not activate same-site coupon."); } finally { setBusy(""); }
  }
  async function approve(drop) {
    setBusy(drop.id); setError(""); setNotice("");
    try { const response = await authedFetch(`/api/store-return/drop/${encodeURIComponent(drop.id)}`, { method: "POST" }); const body = await response.json(); if (!response.ok || !body.ok) throw new Error(body.error || "Could not approve Drop."); setNotice(`Approved once. Sent to ${body.sent} confirmed subscribers${body.complete ? "." : "; remaining recipients will resume after the daily SMTP limit resets."}`); await load(); }
    catch (e) { setError(e.message || "Could not approve Drop."); } finally { setBusy(""); }
  }
  return <main style={{ maxWidth: 1000, margin: "32px auto", padding: 20, fontFamily: "Arial,sans-serif", color: "#18221d" }}>
    <header style={{ display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap" }}><div><p>Jardins Outpost · BossListers</p><h1>Buyer return & loyalty</h1><p>Manage next-purchase offers, referrals, opt-in email, and approved Drop of the Day drafts.</p></div><Link href="/dashboard">Back to analytics</Link></header>
    {error && <p role="alert" style={{ color: "#b91c1c" }}>{error}</p>}{notice && <p role="status">{notice}</p>}
    {data && <>
      <section style={{ margin: "24px 0", padding: 18, border: "1px solid #ddd", borderRadius: 10 }}><h2>Buyers who came back to Jardins Outpost</h2><p>Distinct buyer hashes; return rate = buyers with a later Jardins Outpost paid order ÷ buyers from that source site.</p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 10 }}>{Object.entries(data.cameBackToStore || {}).map(([site, stats]) => <article key={site} style={{ padding: 12, background: "#f5f7f5", borderRadius: 8 }}><strong>{site}</strong><p style={{ fontSize: 24, margin: "8px 0" }}>{stats.rate}%</p><small>{stats.returned} returned / {stats.buyers} buyers</small></article>)}</div>
        <p>Confirmed signups: {data.signups?.confirmed || 0} · Codes issued: {data.codes?.issued || 0} · Redeemed: {data.codes?.redeemed || 0} · Loyalty members: {data.loyalty?.members || 0} · Outstanding points: {data.loyalty?.pointsOutstanding || 0}</p>
      </section>
      <section style={{ margin: "24px 0", padding: 18, border: "1px solid #ddd", borderRadius: 10 }}><h2>Owner-set rewards</h2><form onSubmit={save} style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(230px,1fr))", gap: 12 }}>
        {FIELDS.map(([key,label,type]) => <label key={key}>{label}<input type={type} min={type === "number" ? "0" : undefined} step={key.includes("pct") || key.includes("currency") ? "0.1" : "1"} value={form[key] ?? ""} onChange={(e) => setForm((current) => ({ ...current, [key]: type === "number" ? Number(e.target.value) : e.target.value }))} style={{ display: "block", width: "100%", padding: 8, marginTop: 4 }} /></label>)}
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" checked={Boolean(form.free_gift_enabled)} onChange={(e) => setForm((current) => ({ ...current, free_gift_enabled: e.target.checked }))} />Enable top-buyer free gift</label>
        <div style={{ gridColumn: "1 / -1" }}><button disabled={busy === "save"}>{busy === "save" ? "Saving…" : "Save settings"}</button></div>
      </form></section>
      <section style={{ margin: "24px 0", padding: 18, border: "1px solid #ddd", borderRadius: 10 }}><h2>Drop of the Day</h2>{(data.drops || []).length ? data.drops.map((drop) => <article key={drop.id} style={{ padding: 12, borderTop: "1px solid #ddd" }}><strong>{drop.drop_date} · {drop.subject}</strong><p>{(drop.item_skus || []).join(", ") || "No eligible new items"} · {drop.state}</p>{drop.state === "draft" && <button disabled={Boolean(busy)} onClick={() => void approve(drop)}>{busy === drop.id ? "Approving & sending…" : "Approve once & send to confirmed subscribers"}</button>}</article>) : <p>No draft yet. The morning run creates it from new, in-stock, live-linked items.</p>}</section>
      {(data.siteCoupons || []).length > 0 && <section style={{ margin: "24px 0", padding: 18, border: "1px solid #d97706", borderRadius: 10 }}><h2>Activate same-site promotions before printing</h2><p>These codes are intentionally not printed until a real promotion exists on its source marketplace. Enter the marketplace's actual coupon/promotion ID after creating it there.</p>{data.siteCoupons.map((coupon) => <div key={coupon.id} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", margin: "10px 0" }}><span>{coupon.source_site} · code ending {coupon.code_last4} · {coupon.discount_value}%</span><input aria-label={`Marketplace coupon ID for ${coupon.source_site}`} value={couponIds[coupon.id] || ""} onChange={(e) => setCouponIds((current) => ({ ...current, [coupon.id]: e.target.value }))} placeholder="Real source-site promo ID" /><button disabled={busy === coupon.id || !couponIds[coupon.id]?.trim()} onClick={() => void activateSiteCoupon(coupon)}>{busy === coupon.id ? "Saving…" : "Confirm active"}</button></div>)}</section>}
      <section style={{ margin: "24px 0", padding: 18, border: "1px solid #ddd", borderRadius: 10 }}><h2>Printable 4 × 6 insert cards</h2>{(data.recentOrders || []).length ? <ul>{data.recentOrders.map((order) => <li key={order.id} style={{ margin: "8px 0" }}>{order.source_site} · {order.item_title || order.item_sku || "Order"} · {new Date(order.paid_at).toLocaleDateString()} · <a target="_blank" rel="noreferrer" href={`/api/store-return/card?orderId=${encodeURIComponent(order.id)}`}>Print card</a></li>)}</ul> : <p>Real paid orders with a buyer identifier appear here.</p>}</section>
      <section style={{ margin: "24px 0", padding: 18, border: "1px solid #ddd", borderRadius: 10 }}><h2>Owner inbox</h2>{(data.inbox || []).length ? <ul>{data.inbox.map((item) => <li key={item.id}>{item.title} · {new Date(item.created_at).toLocaleString()}</li>)}</ul> : <p>No open items.</p>}</section>
    </>}
  </main>;
}
