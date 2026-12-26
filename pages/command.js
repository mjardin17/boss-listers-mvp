"use client";

// pages/command.js
// BossListers Command: one screen with everything at a glance and a door to every tool.
// Layout picked from the Arena build (Option B). Real data only: every section loads from
// an existing API, and shows "Not available" if that API fails. Nothing here posts,
// sends or deletes anything by itself.

import { useEffect, useState } from "react";
import Head from "next/head";
import Link from "next/link";
import { useRouter } from "next/router";
import { authedFetch, getSession } from "../lib/clientAuth";
import BatchIntake from "../components/BatchIntake";
import LotsPanel from "../components/LotsPanel";
import CommandDesk from "../components/CommandDesk";

const SITES = [
  ["ebay", "eBay"], ["whatnot", "Whatnot"], ["facebook", "Facebook"], ["instagram", "Instagram"],
  ["etsy", "Etsy"], ["amazon", "Amazon"], ["tiktok_shop", "TikTok Shop"], ["bonanza", "Bonanza"],
  ["shopify", "Shopify"], ["woocommerce", "WooCommerce"],
];
const TOOLS = [
  ["Weekly Mission", "/mission"], ["Inventory", "/inventory"], ["Omni-Lister", "/omni-lister"], ["Card Scan", "/card-scan"], ["Card Vault", "/card-vault"],
  ["Post", "/post"], ["Social", "/social"], ["Stock", "/stock"], ["Orders", "/orders"], ["Storefronts", "/storefronts"],
  ["Channels", "/channels"], ["Research", "/research"], ["Outpost Dropship", "/dropship"], ["Inbox", "/inbox"], ["History", "/history"], ["Assistant", "/assistant"], ["Google Visibility", "/google-visibility"],
  ["Google Merchant Center", "https://merchants.google.com/mc/overview?a=5905398680"],
];
const NA = "Not available";

async function getJson(url) {
  const r = await authedFetch(url);
  const j = await r.json();
  if (!r.ok || j.ok === false) throw new Error(j.error || "failed");
  return j;
}
const getDrafts = () => getJson("/api/intake").then((j) => (j.items || []).filter((i) => i.status === "needs_ok"));
const getOrders = () => getJson("/api/orders?limit=5").then((j) => ({ total: j.total, orders: j.orders || [] }));
const getMessages = () => getJson("/api/assistant/inbox").then((j) => j.unansweredByStore || {});
const getStock = () => getJson("/api/stock").then((j) => ({ stages: j.stages || [], summary: j.summary || {} }));
const getNewEbay = () => getJson("/api/inventory/new-ebay-listings").then((j) => j.newListings || []);
async function getStorefronts() {
  const [status, fronts] = await Promise.allSettled([getJson("/api/channels/status"), getJson("/api/storefronts")]);
  if (status.status === "rejected" && fronts.status === "rejected") throw new Error("failed");
  const byKey = {};
  for (const a of status.value?.accounts || []) {
    const key = String(a.marketplace || "").toLowerCase().replace(/[\s-]/g, "_");
    if (!byKey[key] || a.status === "connected") byKey[key] = { connected: a.status === "connected", note: a.last_error || a.status };
  }
  for (const [key, f] of Object.entries(fronts.value?.storefronts || {})) {
    if (f && typeof f === "object") byKey[key] = { ...byKey[key], ...f, connected: Boolean(f.connected || byKey[key]?.connected) };
  }
  return byKey;
}

function useSection(load) {
  const [state, setState] = useState({ loading: true, data: null, failed: false });
  useEffect(() => {
    load().then((data) => setState({ loading: false, data, failed: false })).catch(() => setState({ loading: false, data: null, failed: true }));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return state;
}

function Section({ n, title, children }) {
  return (
    <section style={{ background: "#141a24", border: "1px solid #232c3a", borderRadius: 14, padding: 18, marginBottom: 16 }}>
      <h2 style={{ fontSize: 17, margin: "0 0 12px", display: "flex", gap: 10, alignItems: "center" }}>
        <span style={{ background: "#2a2410", color: "#f2b632", borderRadius: 6, padding: "1px 8px", fontSize: 13 }}>{n}</span>{title}
      </h2>
      {children}
    </section>
  );
}
const Muted = ({ children }) => <p style={{ color: "#8e9db3", margin: 0, fontSize: 14 }}>{children}</p>;
const show = (s, render) => (s.loading ? <Muted>Loading…</Muted> : s.failed ? <Muted>{NA}</Muted> : render(s.data));

function firstNumber(obj, keys) {
  for (const k of keys) if (Number.isFinite(Number(obj?.[k])) && obj?.[k] !== null && obj?.[k] !== "") return Number(obj[k]);
  return null;
}

function CommandDashboard() {
  const drafts = useSection(getDrafts);
  const fronts = useSection(getStorefronts);
  const orders = useSection(getOrders);
  const messages = useSection(getMessages);
  const stock = useSection(getStock);
  const newEbay = useSection(getNewEbay);

  const unanswered = messages.data ? Object.values(messages.data).reduce((a, b) => a + (Number(b) || 0), 0) : null;

  return (
    <>
      <Head><title>BossListers Command</title><meta name="theme-color" content="#0c121c" /></Head>
      <main style={{ minHeight: "100vh", background: "#0c121c", color: "#eef2f7", padding: "22px 14px", fontFamily: "system-ui, sans-serif" }}>
        <div style={{ maxWidth: 1100, margin: "0 auto" }}>
          <h1 style={{ fontSize: 24, margin: "0 0 14px" }}>BossListers Command</h1>
          <CommandDesk />

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10, marginBottom: 16 }}>
            {[
              ["Drafts waiting", drafts.failed ? NA : drafts.data?.length],
              ["Orders", orders.failed ? NA : orders.data?.total],
              ["Unanswered messages", messages.failed ? NA : unanswered],
              ["Listed items", stock.failed ? NA : stock.data?.summary?.listed?.items],
            ].map(([label, value]) => (
              <div key={label} style={{ background: "#141a24", border: "1px solid #232c3a", borderRadius: 12, padding: 12 }}>
                <div style={{ color: "#8e9db3", fontSize: 12, textTransform: "uppercase" }}>{label}</div>
                <div style={{ fontSize: 22, marginTop: 4 }}>{value ?? "…"}</div>
              </div>
            ))}
          </div>

          <Section n="1" title="Add items"><BatchIntake /></Section>

          <Section n="2" title="Drafts waiting for approval">
            {show(drafts, (list) => list.length === 0 ? <Muted>No drafts waiting.</Muted> : list.slice(0, 8).map((d) => (
              <div key={d.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 0", borderTop: "1px solid #232c3a" }}>
                <span>{d.draft?.title || "Untitled item"}{d.price?.suggested ? ` · $${d.price.suggested}` : ""}</span>
                <Link href="/inventory" style={{ color: "#f2b632" }}>Review</Link>
              </div>
            )))}
          </Section>

          <Section n="3" title="New from eBay">
            {show(newEbay, (list) => list.length === 0 ? <Muted>Nothing new from eBay yet. New eBay listings show up here automatically on the next stock sync.</Muted> : list.slice(0, 10).map((item) => (
              <div key={item.id || item.sku} style={{ display: "flex", gap: 12, alignItems: "flex-start", padding: "8px 0", borderTop: "1px solid #232c3a" }}>
                {item.image_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={item.image_url} alt="" style={{ width: 56, height: 56, objectFit: "cover", borderRadius: 8, border: "1px solid #232c3a" }} />
                ) : null}
                <div style={{ fontSize: 14 }}>
                  <div>{item.title || "Untitled eBay listing"}{item.price != null ? ` · $${Number(item.price).toFixed(2)}` : ""}</div>
                  {item.carry_over?.summary ? <div style={{ color: "#8e9db3", fontSize: 13, marginTop: 2 }}>{item.carry_over.summary}</div> : null}
                  {item.video_draft_id ? <div style={{ marginTop: 2 }}><Link href="/video-drafts" style={{ color: "#f2b632" }}>Video draft waiting in Video drafts</Link></div> : null}
                </div>
              </div>
            )))}
          </Section>

          <Section n="4" title="Storefronts">
            {show(fronts, (byKey) => (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 10 }}>
                {SITES.map(([key, label]) => {
                  const f = byKey[key] || byKey[key.replace("_", "")] || {};
                  const live = firstNumber(f, ["activeListings", "liveCount", "listings", "products", "count"]);
                  return (
                    <Link key={key} href="/storefronts" style={{ textDecoration: "none", color: "inherit", background: "#0f151e", border: "1px solid #232c3a", borderRadius: 10, padding: 12 }}>
                      <div style={{ fontWeight: 600 }}>{label}</div>
                      <div style={{ fontSize: 13, marginTop: 4, color: f.connected ? "#6fbf8e" : "#e8917f" }}>{f.connected ? "Connected" : "Not connected"}</div>
                      <div style={{ fontSize: 12, color: "#8e9db3", marginTop: 4 }}>{live !== null ? `${live} live` : "Live items: not available"}</div>
                    </Link>
                  );
                })}
              </div>
            ))}
          </Section>

          <Section n="5" title="New orders and buyer messages">
            {show(orders, ({ orders: list }) => list.length === 0 ? <Muted>No orders.</Muted> : list.map((o, i) => (
              <div key={o.id || i} style={{ padding: "6px 0", borderTop: "1px solid #232c3a", fontSize: 14 }}>
                {o.title || o.item_title || o.order_id || "Order"} {o.marketplace ? `· ${o.marketplace}` : ""} {o.total ?? o.amount ? `· $${o.total ?? o.amount}` : ""}
              </div>
            )))}
            <div style={{ marginTop: 10 }}>{show(messages, (byStore) => (
              <Muted>Unanswered: {Object.entries(byStore).filter(([, n]) => Number(n) > 0).map(([s, n]) => `${s} ${n}`).join(" · ") || "none"} — <Link href="/inbox" style={{ color: "#f2b632" }}>open inbox</Link></Muted>
            ))}</div>
          </Section>

          <Section n="6" title="Stock and sync">
            {show(stock, ({ stages, summary }) => (
              <div style={{ display: "flex", flexWrap: "wrap", gap: 14 }}>
                {stages.map((s) => <span key={s.id} style={{ fontSize: 14 }}>{s.label}: <b>{summary[s.id]?.items ?? 0}</b></span>)}
                <Link href="/stock" style={{ color: "#f2b632" }}>Open stock</Link>
              </div>
            ))}
          </Section>

          <Section n="7" title="Lots">
            <Muted>Private group listings (one price for everything). Preview only — nothing is posted from here.</Muted>
            <div style={{ marginTop: 10 }}><LotsPanel /></div>
          </Section>

          <Section n="8" title="Every tool">
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 8 }}>
              {TOOLS.map(([label, href]) => (
                <Link key={href} href={href} style={{ textAlign: "center", padding: "12px 8px", background: "#1b2330", borderRadius: 10, color: "#eef2f7", textDecoration: "none" }}>{label}</Link>
              ))}
            </div>
          </Section>
        </div>
      </main>
    </>
  );
}

export default function CommandPage() {
  const router = useRouter();
  const [authReady, setAuthReady] = useState(false);

  useEffect(() => {
    if (!getSession()?.accessToken) {
      router.replace("/login?next=%2Fcommand");
      return;
    }
    setAuthReady(true);
  }, [router]);

  if (!authReady) return <main aria-live="polite" style={{ minHeight: "100vh", background: "#0c121c", color: "#eef2f7", padding: 24 }}>Checking your login…</main>;
  return <CommandDashboard />;
}
