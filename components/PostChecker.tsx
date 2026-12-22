// components/PostChecker.tsx
// One short report of every recorded post, store by store. Everything shown
// comes from the server (POST /api/post-check/run). Nothing here decides a
// state. The only write is the one-tap retry, which sends the owner's OK
// (confirm: "PUBLISH_LIVE") and is shown only for missing or failed stores.

import React, { useCallback, useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

type StoreRow = {
  store: string;
  label: string;
  state: string;
  detail: string;
  videoState: string;
  listingUrl?: string | null;
  postedAt?: string | null;
  proofUrl?: string | null;
  canRetry?: boolean;
  retryHint?: string | null;
};

type SkuReport = { sku: string; title: string | null; stores: StoreRow[]; facebookMarketplace: StoreRow; follower?: { id: string; state: string; failedSteps: number } | null };

const STATE_LABEL: Record<string, string> = {
  landed: "Landed",
  draft: "Draft",
  missing: "Missing",
  failed: "Failed",
  unverified: "Could not check",
  not_checkable: "Not checkable",
  not_sent: "Not sent",
};

const VIDEO_LABEL: Record<string, string> = {
  attached: "Video attached",
  not_attached: "Video NOT attached",
  not_verifiable: "Video not verifiable here",
  none_sent: "No commercial video sent",
};

export default function PostChecker() {
  const [items, setItems] = useState<SkuReport[]>([]);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busyKey, setBusyKey] = useState("");
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await authedFetch("/api/post-check/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Could not run the post check.");
      setItems(data.items || []);
      setCheckedAt(data.checkedAt || null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not run the post check.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  async function retry(sku: string, store: StoreRow) {
    const key = `${sku}:${store.store}`;
    setBusyKey(key);
    setNotice("");
    try {
      const res = await authedFetch("/api/post-check/retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sku, store: store.store, confirm: "PUBLISH_LIVE" }),
      });
      const data = await res.json();
      setNotice(data.ok ? `${store.label}: ${STATE_LABEL[data.state] || data.state}. ${data.detail || ""}` : data.error || "The repost did not run.");
      await load();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "The repost did not run.");
    } finally {
      setBusyKey("");
    }
  }

  if (loading && items.length === 0) return <p>Checking your posts…</p>;

  return (
    <section aria-label="Post checker">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
        <p style={{ margin: 0 }}>
          {checkedAt ? `Checked ${new Date(checkedAt).toLocaleString()}` : "Not checked yet"}
        </p>
        <button type="button" onClick={load} disabled={loading}>
          {loading ? "Checking…" : "Check again"}
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!loading && items.length === 0 && !error && <p>No posts recorded yet. Post an item and it will show up here.</p>}

      {items.map((item) => (
        <article key={item.sku} style={{ border: "1px solid #ddd", borderRadius: 8, padding: 12, margin: "12px 0" }}>
          <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(150px, 0.32fr)", gap: 12, alignItems: "start", marginBottom: 8 }}>
            <div><div style={{ fontSize: 11, color: "#666", textTransform: "uppercase", letterSpacing: ".06em" }}>Item</div><h3 style={{ margin: "2px 0 0" }}>{item.title || item.sku}</h3><div style={{ fontSize: 12, color: "#666" }}>{item.sku}</div></div>
            <div><div style={{ fontSize: 11, color: "#666", textTransform: "uppercase", letterSpacing: ".06em" }}>Follower</div><a href={`/item-timeline?sku=${encodeURIComponent(item.sku)}`} style={{ display: "inline-block", marginTop: 3, fontWeight: 600 }}>{item.follower ? `${item.follower.state}${item.follower.failedSteps ? ` · ${item.follower.failedSteps} failed` : ""}` : "Not started"} →</a></div>
          </div>
          <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {item.stores.map((row) => {
              const key = `${item.sku}:${row.store}`;
              return (
                <li key={row.store} style={{ padding: "6px 0", borderTop: "1px solid #eee" }}>
                  <strong>{row.label}</strong> — {STATE_LABEL[row.state] || row.state}
                  {row.state !== "not_sent" && row.videoState !== "none_sent" && (
                    <span> · {VIDEO_LABEL[row.videoState] || row.videoState}</span>
                  )}
                  <div style={{ fontSize: 13, color: "#555" }}>{row.detail}</div>
                  {row.postedAt && row.proofUrl && (
                    <div style={{ fontSize: 13, marginTop: 3 }}>
                      Posted {new Date(row.postedAt).toLocaleDateString()} · <a href={row.proofUrl} target="_blank" rel="noreferrer">View live listing proof</a>
                    </div>
                  )}
                  {row.canRetry && (
                    <div style={{ marginTop: 4 }}>
                      <div style={{ fontSize: 13 }}>{row.retryHint}</div>
                      <button type="button" disabled={busyKey === key} onClick={() => retry(item.sku, row)}>
                        {busyKey === key ? "Posting…" : `Post live to ${row.label} (owner OK)`}
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
            <li style={{ padding: "6px 0", borderTop: "1px solid #eee" }}>
              <strong>{item.facebookMarketplace.label}</strong> — {STATE_LABEL[item.facebookMarketplace.state]}
              <div style={{ fontSize: 13, color: "#555" }}>{item.facebookMarketplace.detail}</div>
            </li>
          </ul>
        </article>
      ))}
    </section>
  );
}
