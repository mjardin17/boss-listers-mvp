// components/EbayDraftPreview.js
// "What eBay will show" for one approved Lounge draft (GET /api/intake/ebay-preview).
// Display only: it has no buttons and posts nothing.

const MUTED = "#8e9db3";
const GREEN = "#6fbf8e";
const RED = "#e8917f";
const BOX = { background: "#1f2a3b", borderRadius: 12, padding: 14, margin: "0 0 14px", fontSize: 14, lineHeight: 1.5 };

function Row({ label, children }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 12px", padding: "8px 0", borderTop: "1px solid rgba(255,255,255,0.08)" }}>
      <dt style={{ color: MUTED, flex: "0 0 110px" }}>{label}</dt>
      <dd style={{ margin: 0, flex: "1 1 200px", minWidth: 0, overflowWrap: "anywhere" }}>{children}</dd>
    </div>
  );
}

export default function EbayDraftPreview({ data, error }) {
  if (error) return <p role="alert" style={{ ...BOX, color: RED }}>{error}</p>;
  if (!data) return <p role="status" style={{ ...BOX, color: MUTED }}>Checking with eBay...</p>;
  const { ready, problems, notes, show } = data;
  const none = (text) => <span style={{ color: MUTED }}>{text}</span>;
  return (
    <section aria-label="What eBay will show" style={BOX}>
      <h4 style={{ margin: 0, fontSize: 16 }}>What eBay will show</h4>
      <p style={{ margin: "2px 0 10px", color: MUTED, fontSize: 13 }}>Preview only. Nothing has been posted.</p>
      {ready
        ? <p style={{ margin: "0 0 10px", color: GREEN }}>No problems found.</p>
        : (
          <div style={{ margin: "0 0 10px" }}>
            <strong style={{ color: RED }}>Fix before eBay will take it</strong>
            <ul style={{ margin: "4px 0 0", paddingLeft: 20 }}>{problems.map((p) => <li key={p.text}>{p.text}</li>)}</ul>
          </div>
        )}
      <dl style={{ margin: 0 }}>
        <Row label="Title">{show.title || none("None yet")}</Row>
        <Row label="Price">{show.price ? `$${show.price}` : none("None yet")}</Row>
        <Row label="Condition">{show.condition || none("Not settled yet")}</Row>
        <Row label="Category">{show.categoryId ? `${show.categoryName || "eBay category"} (${show.categoryId})` : none("No eBay category yet")}</Row>
        <Row label="Item specifics">
          {show.details.length ? show.details.map((d) => <div key={d.name}><span style={{ color: MUTED }}>{d.name}:</span> {d.value}</div>) : none("None yet")}
        </Row>
        <Row label="Photos">
          {show.photos.length
            ? <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{show.photos.map((src, n) => <img key={src} src={src} alt={`eBay photo ${n + 1}`} width={64} height={64} style={{ objectFit: "cover", borderRadius: 6 }} />)}</div>
            : none("None eBay can use")}
        </Row>
        <Row label="Shipping">
          {show.policies?.shipping || none("Could not be read")}
          {show.shippingNotes.map((n) => <div key={n} style={{ color: MUTED, fontSize: 13 }}>{n}</div>)}
        </Row>
        <Row label="Returns">{show.policies?.returns || none("Could not be read")}</Row>
      </dl>
      {notes.length > 0 && <ul style={{ margin: "8px 0 0", paddingLeft: 20, color: MUTED, fontSize: 13 }}>{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
    </section>
  );
}
