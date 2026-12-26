"use client";

// components/LotPreviewCard.js
// The "Facebook-style" preview of a private lot draft — it looks like a Marketplace
// post so Josh sees what buyers would see before anything is listed. Read-only:
// no buttons, no posting. The eBay listing still needs PUBLISH_LIVE and his Approve.

export default function LotPreviewCard({ preview }) {
  if (!preview || !preview.ok) return null;
  const { lot, members = [], photoOrder = [], wouldEnd = [], readyForLive, missing = [], description, condition, categoryId, note } = preview;
  const completeLots = Number(lot?.quantity) || 0;
  return (
    <div style={{ background: "#ffffff", color: "#1c1e21", borderRadius: 12, overflow: "hidden", maxWidth: 480, border: "1px solid #dddfe2", boxShadow: "0 1px 2px rgba(0,0,0,0.2)", fontFamily: "system-ui, -apple-system, sans-serif" }}>
      {/* Facebook-style post header */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 12px" }}>
        <div aria-hidden="true" style={{ width: 36, height: 36, borderRadius: 18, background: "#e4e6eb", display: "flex", alignItems: "center", justifyContent: "center", fontWeight: 700, color: "#606770", fontSize: 15 }}>B</div>
        <div style={{ lineHeight: 1.3 }}>
          <div style={{ fontWeight: 600, fontSize: 14 }}>Your shop <span style={{ color: "#606770", fontWeight: 400 }}>· Marketplace preview</span></div>
          <div style={{ fontSize: 12, color: "#606770" }}>Preview only — nothing is posted</div>
        </div>
      </div>

      {photoOrder.length && photoOrder[0].role === "group" ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={photoOrder[0].url} alt="Group shot of everything in the lot" style={{ width: "100%", height: 240, objectFit: "cover", display: "block", borderTop: "1px solid #e4e6eb", borderBottom: "1px solid #e4e6eb" }} />
      ) : (
        <div style={{ height: 120, display: "flex", alignItems: "center", justifyContent: "center", color: "#606770", background: "#f0f2f5", fontSize: 14 }}>Group photo missing</div>
      )}

      <div style={{ padding: "10px 12px 12px" }}>
        <div style={{ fontSize: 19, fontWeight: 700 }}>{lot.title}</div>
        <div style={{ fontSize: 16, marginTop: 2 }}>
          <b>${Number(lot.price).toFixed(2)}</b>{" "}
          <span style={{ color: "#606770" }}>· one price for everything ({completeLots} complete lot{completeLots === 1 ? "" : "s"})</span>
        </div>
        {description ? <div style={{ fontSize: 14, marginTop: 8, whiteSpace: "pre-wrap" }}>{description}</div> : null}
        <div style={{ fontSize: 12, color: "#606770", marginTop: 6 }}>
          {condition ? `Condition: ${condition}` : "Condition: not settled"}{categoryId ? ` · eBay category ${categoryId}` : " · eBay category not set"}
        </div>

        {/* Members */}
        <div style={{ marginTop: 10, borderTop: "1px solid #e4e6eb", paddingTop: 8 }}>
          <div style={{ fontSize: 11, color: "#606770", textTransform: "uppercase", letterSpacing: 0.4 }}>What's in the lot</div>
          {members.map((m) => (
            <div key={m.sku} style={{ display: "flex", alignItems: "center", gap: 8, padding: "5px 0" }}>
              {m.image_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={m.image_url} alt="" style={{ width: 40, height: 40, objectFit: "cover", borderRadius: 6, border: "1px solid #dddfe2" }} />
              ) : (
                <div aria-hidden="true" style={{ width: 40, height: 40, borderRadius: 6, background: "#f0f2f5" }} />
              )}
              <div style={{ fontSize: 13, lineHeight: 1.3 }}>
                <div>{m.title || m.sku}</div>
                <div style={{ color: "#606770" }}>{m.sku} · {m.quantity} in stock · {m.photoCount} photo{m.photoCount === 1 ? "" : "s"}</div>
              </div>
            </div>
          ))}
        </div>

        {/* Listing photo order */}
        {photoOrder.length ? (
          <div style={{ marginTop: 8 }}>
            <div style={{ fontSize: 11, color: "#606770", textTransform: "uppercase", letterSpacing: 0.4 }}>Listing photo order</div>
            <div style={{ fontSize: 12, color: "#1c1e21", marginTop: 2 }}>Group photo first, then each member&apos;s photos in member order.</div>
            <div style={{ display: "flex", gap: 6, overflowX: "auto", padding: "6px 0 2px" }}>
              {photoOrder.map((photo, i) => (
                <div key={i} style={{ textAlign: "center", flex: "0 0 auto" }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={photo.url} alt={photo.role === "group" ? "Group photo" : `Photo of ${photo.from}`} title={photo.role === "group" ? "Group photo" : `From ${photo.from}`} style={{ width: 64, height: 64, objectFit: "cover", borderRadius: 8, border: i === 0 ? "2px solid #1877f2" : "1px solid #dddfe2", display: "block" }} />
                  <div style={{ fontSize: 10, color: i === 0 ? "#1877f2" : "#606770", marginTop: 2 }}>{i + 1}{photo.role === "group" ? " · group" : ""}</div>
                </div>
              ))}
            </div>
          </div>
        ) : null}

        {/* Readiness, plain words */}
        {readyForLive ? (
          <div style={{ marginTop: 10, background: "#e7f3ec", color: "#137333", borderRadius: 8, padding: "8px 10px", fontSize: 13 }}>Ready for live eBay — still needs your Approve and PUBLISH_LIVE before anything lists.</div>
        ) : (
          <div style={{ marginTop: 10, background: "#fff4ce", color: "#8a6d1a", borderRadius: 8, padding: "8px 10px", fontSize: 13 }}>
            Not ready to post yet: {missing.length ? missing.join(", ") : "missing pieces"}.
          </div>
        )}
        {wouldEnd.length ? (
          <div style={{ marginTop: 6, fontSize: 12, color: "#606770" }}>When this goes live, the old eBay listing{wouldEnd.length === 1 ? "" : "s"} {wouldEnd.map((w) => w.listing_id).join(", ")} for {wouldEnd.map((w) => w.sku).join(", ")} would be ended (only after your Approve).</div>
        ) : null}
        <div style={{ marginTop: 8, fontSize: 11, color: "#606770" }}>{note}</div>
      </div>
    </div>
  );
}
