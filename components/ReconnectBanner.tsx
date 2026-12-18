// components/ReconnectBanner.tsx
// Shows one banner when a store login needs reconnecting. Status comes from
// GET /api/health (signed-in). The buttons start the existing OAuth connect for
// eBay, Amazon and TikTok Shop; other stores link to Connected accounts. No
// password or key is ever asked for here.

import React, { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";
import { TENANT_OAUTH_CHANNELS } from "../lib/clientOAuthConnect";
import { reconnectItems, bannerHeading } from "../lib/storeHealthView";

type Store = { platform: string; label?: string; status: string };

export default function ReconnectBanner() {
  const [items, setItems] = useState<ReturnType<typeof reconnectItems>>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await authedFetch("/api/health");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.json();
        if (!cancelled) setItems(reconnectItems(body.stores as Store[] | undefined));
      } catch {
        if (!cancelled) setError("Could not check store connections right now.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (error) return null;
  if (items.length === 0) return null;

  return (
    <div
      role="alert"
      style={{
        background: "#fef3c7", border: "1px solid #d97706", borderRadius: 8,
        padding: "12px 16px", margin: "12px 0", display: "flex",
        flexWrap: "wrap", gap: 12, alignItems: "center",
      }}
    >
      <strong>{bannerHeading(items)}</strong>
      <span style={{ flex: 1 }}>Sign in again so listings and stock keep syncing.</span>
      {items.map((item) =>
        item.oneTap && item.channelKey ? (
          <button
            key={item.platform}
            type="button"
            onClick={() => TENANT_OAUTH_CHANNELS[item.channelKey as keyof typeof TENANT_OAUTH_CHANNELS].connectFn()}
            style={{ cursor: "pointer", padding: "6px 12px", fontWeight: 600 }}
          >
            Reconnect {item.label}
          </button>
        ) : (
          <a key={item.platform} href={item.href} style={{ fontWeight: 600 }}>
            Reconnect {item.label}
          </a>
        ),
      )}
    </div>
  );
}
