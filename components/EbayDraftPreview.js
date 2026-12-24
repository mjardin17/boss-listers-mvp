// components/EbayDraftPreview.js
// "What eBay will show" for one approved Lounge draft (GET /api/intake/ebay-preview).
// Also holds the shipping choice for solo drafts and confirmed eBay variation actions.

import { useState } from "react";

const INK = "#f1e9d6";
const AMBER = "#e0a84a";
const MUTED = "#8e9db3";
const GREEN = "#6fbf8e";
const RED = "#e8917f";
const BOX = { background: "#1f2a3b", borderRadius: 12, padding: 14, margin: "0 0 14px", fontSize: 14, lineHeight: 1.5 };

const button = (main, off) => ({
  background: main ? AMBER : "transparent", color: main ? "#1a1206" : INK, border: main ? 0 : `1px solid ${MUTED}`, borderRadius: 8,
  padding: "9px 14px", fontSize: 14, fontWeight: 600, cursor: off ? "default" : "pointer", opacity: off ? 0.5 : 1,
});

export function ListedOnEbay({ listing, onAddToStock }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function add() {
    setBusy(true);
    setError(await onAddToStock());
    setBusy(false);
  }
  const problem = error || (listing.stockError ? `Last try: ${listing.stockError}.` : "");
  return (
    <div style={{ fontSize: 14 }}>
      <a href={listing.url} target="_blank" rel="noopener noreferrer" style={{ color: GREEN, fontWeight: 600 }}>Listed on eBay</a>
      {listing.inStock ? <span style={{ color: MUTED }}> · In your stock count</span> : (
        <div style={{ marginTop: 6 }}>
          <p role="status" style={{ margin: "0 0 6px", color: RED, fontSize: 13 }}>Live on eBay, but not in your stock count yet. {problem}</p>
          <button type="button" disabled={busy} onClick={add} style={button(false, busy)}>{busy ? "Adding..." : "Add to stock count"}</button>
        </div>
      )}
    </div>
  );
}

function ShippingChoice({ shipping, onUse }) {
  const [picked, setPicked] = useState(shipping.id || "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const isSaved = shipping.saved && picked === shipping.id;
  async function save() {
    setSaving(true);
    setError(await onUse(picked));
    setSaving(false);
  }
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
      <select aria-label="Shipping policy" value={picked} onChange={(e) => setPicked(e.target.value)} style={{ background: "#151e2d", color: INK, border: `1px solid ${MUTED}`, borderRadius: 8, padding: "8px 10px", fontSize: 14, maxWidth: "100%" }}>
        {!shipping.id && <option value="">Pick one</option>}
        {shipping.options.map((o) => <option key={o.id} value={o.id}>{o.name}{o.by_weight ? " (charges by weight)" : ""}</option>)}
      </select>
      <button type="button" disabled={!picked || saving || isSaved} onClick={save} style={button(false, !picked || saving || isSaved)}>{saving ? "Saving..." : isSaved ? "Used for all drafts" : "Use this one for all drafts"}</button>
      {error && <span role="alert" style={{ color: RED, fontSize: 13 }}>{error}</span>}
    </div>
  );
}

const categoryText = (show) => (show.categoryId ? `${show.categoryName || "eBay category"} (${show.categoryId})` : "");

/** Variation preview; Stock supplies the explicit Confirm action, while read-only callers do not. */
export function EbayVariationPreview({ data, error, onPost }) {
  if (error) return <p role="alert" style={{ ...BOX, color: RED }}>{error}</p>;
  if (!data) return <p role="status" style={{ ...BOX, color: MUTED }}>Checking with eBay...</p>;
  const { ready, problems = [], notes = [], show = {}, rules = {} } = data;
  const options = show.options || show.variations || [];
  const none = (text) => <span style={{ color: MUTED }}>{text}</span>;
  const th = { textAlign: "left", padding: "8px 10px", borderBottom: "1px solid #33425a", color: MUTED, whiteSpace: "nowrap" };
  const td = { padding: "8px 10px", borderBottom: "1px solid rgba(255,255,255,0.08)", verticalAlign: "middle" };
  return (
    <section aria-label="What eBay will show for this variation listing" style={BOX}>
      <h4 style={{ margin: 0, fontSize: 16 }}>What eBay will show</h4>
      <p style={{ margin: "2px 0 10px", color: MUTED, fontSize: 13 }}>Not on eBay yet; nothing posts until you tap Confirm.</p>
      {ready ? <p style={{ margin: "0 0 10px", color: GREEN }}>No problems found.</p> : (
        <div style={{ margin: "0 0 10px" }}>
          <strong style={{ color: RED }}>Fix before eBay will take it</strong>
          <ul aria-label="Problems to fix" style={{ margin: "4px 0 0", paddingLeft: 20 }}>{problems.map((p, i) => <li key={`${p.field}-${i}`}>{p.text}</li>)}</ul>
        </div>
      )}
      <dl style={{ margin: 0 }}>
        <Row label="Title">{show.title || none("None yet")}</Row>
        <Row label="Brand">{show.brand || none("No brand yet")}</Row>
        <Row label="Price">{show.price ? <>From ${show.price} (lowest option price)</> : none("No option price yet")}</Row>
        <Row label="Condition">{show.condition || none("Not settled yet")}</Row>
        <Row label="Category">{categoryText(show) || none("No eBay category yet")}</Row>
        <Row label="Item specifics">{show.details?.length ? show.details.map((d) => <div key={d.name}><span style={{ color: MUTED }}>{d.name}:</span> {d.value}</div>) : none("None yet")}</Row>
        <Row label="Shipping">{show.policies?.shipping || none("Could not be read")}{(show.shippingNotes || []).map((n) => <div key={n} style={{ color: MUTED, fontSize: 13 }}>{n}</div>)}</Row>
        <Row label="Returns">{show.policies?.returns || none("Could not be read")}</Row>
      </dl>
      <h5 style={{ margin: "14px 0 6px", fontSize: 14 }}>eBay rules for variations</h5>
      <ul aria-label="eBay variation rules" style={{ margin: "0 0 12px", paddingLeft: 20 }}>
        <li>{rules.aspectRule || "Use one varying aspect, such as Type or Style."} This preview uses <strong>{rules.varyingAspect || "Type"}</strong>.</li>
        <li>{rules.countRule || "2 to 250 options in one eBay listing."}</li>
        <li>{rules.photoRule || "At least one photo for each option."}</li>
      </ul>
      <h5 style={{ margin: "14px 0 6px", fontSize: 14 }}>Options buyers can choose</h5>
      {options.length ? (
        <div style={{ overflowX: "auto" }}>
          <table aria-label="Variation options" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead><tr><th scope="col" style={th}>Option name</th><th scope="col" style={th}>Photo</th><th scope="col" style={th}>Price</th><th scope="col" style={th}>Quantity</th></tr></thead>
            <tbody>{options.map((o, i) => (
              <tr key={o.itemId || o.sku || i} style={o.active === false ? { color: MUTED } : undefined}>
                <td style={td}><strong>{o.name || `Option ${i + 1}`}</strong>{o.active === false && <div style={{ color: RED, fontSize: 12 }}>Switched off or split to solo</div>}</td>
                <td style={td}>{o.photoUrl ? <img src={o.photoUrl} alt={`${o.name || `Option ${i + 1}`} photo`} width={56} height={56} style={{ display: "block", objectFit: "cover", borderRadius: 6 }} /> : none("No photo yet")}</td>
                <td style={td}>{o.price ? <>${o.price}{o.priceSource === "suggested" && <div style={{ color: MUTED, fontSize: 11 }}>suggested</div>}</> : none("No price yet")}</td>
                <td style={td}>{o.quantity != null ? o.quantity : none("Not set")}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      ) : none("No options yet")}
      {show.inactiveOptions?.length > 0 && <p style={{ margin: "10px 0 0", color: MUTED, fontSize: 13 }}>Not shown to buyers: {show.inactiveOptions.map((o) => o.name || "Unnamed option").join(", ")}.</p>}
      {notes.length > 0 && <ul style={{ margin: "10px 0 0", paddingLeft: 20, color: MUTED, fontSize: 13 }}>{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      {onPost && <VariationPostButton data={data} onPost={onPost} />}
    </section>
  );
}

function VariationPostButton({ data, onPost }) {
  const [asking, setAsking] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function post() {
    if (!asking?.check || busy) return;
    setBusy(true); setError("");
    const message = await onPost(asking.check);
    setError(message || ""); setBusy(false); setAsking(null);
  }
  return (
    <div style={{ borderTop: "1px solid rgba(255,255,255,0.08)", paddingTop: 12, marginTop: 12 }}>
      {error && <p role="alert" style={{ margin: "0 0 8px", color: RED }}>{error}</p>}
      {asking ? (
        <div role="group" aria-label="Confirm posting variation to eBay">
          <strong>Post this as one eBay variation listing?</strong>
          <p style={{ margin: "4px 0 8px", color: MUTED }}>{asking.show.title} · {asking.options?.length || asking.show.options?.length || 0} options, each with its own photo, price and quantity. eBay only.</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" disabled={busy} onClick={post} style={button(true, busy)}>{busy ? "Posting..." : "Confirm"}</button>
            <button type="button" disabled={busy} onClick={() => setAsking(null)} style={button(false, busy)}>Cancel</button>
          </div>
        </div>
      ) : <button type="button" disabled={!data.ready || !data.check} onClick={() => { setError(""); setAsking(data); }} style={button(true, !data.ready || !data.check)}>Post to eBay</button>}
    </div>
  );
}

export function EbayVariationManage({ data, error, onPullBack, onEdit, onRetryStock }) {
  const [asking, setAsking] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  if (error) return <p role="alert" style={{ ...BOX, color: RED }}>{error}</p>;
  if (!data) return <p role="status" style={{ ...BOX, color: MUTED }}>Reading the eBay listing...</p>;
  const listing = data.listing || {};
  const field = { background: "#151e2d", color: INK, border: `1px solid ${MUTED}`, borderRadius: 6, padding: "6px 8px", width: 95 };
  const td = { padding: "8px 10px", borderBottom: "1px solid rgba(255,255,255,0.08)" };
  const changed = editing && (editing.price !== String(editing.option.price || "") || editing.quantity !== String(editing.option.quantity ?? ""));
  const priceChanged = editing && editing.price !== String(editing.option.price || "");
  const quantityChanged = editing && editing.quantity !== String(editing.option.quantity ?? "");
  const valid = editing && (!priceChanged || (/^\d+(?:\.\d{1,2})?$/.test(editing.price) && Number(editing.price) > 0)) && (!quantityChanged || (/^\d+$/.test(editing.quantity) && Number.isSafeInteger(Number(editing.quantity))));
  async function pullBack() {
    if (!listing.check || busy) return;
    setBusy(true); setMessage("");
    const out = await onPullBack(listing.check);
    setMessage(out || ""); setBusy(false); setAsking(false);
  }
  async function retryStock() {
    if (!listing.check || busy) return;
    setBusy(true); setMessage("");
    const out = await onRetryStock(listing.check);
    setMessage(out || ""); setBusy(false); setRetrying(false);
  }
  async function edit() {
    if (!editing?.option.check || !changed || !valid || busy) return;
    const o = editing.option;
    const input = { ...(o.itemId ? { itemId: o.itemId } : { sku: o.sku }), check: o.check };
    if (editing.price !== String(o.price || "")) input.price = editing.price;
    if (editing.quantity !== String(o.quantity ?? "")) input.quantity = Number(editing.quantity);
    setBusy(true); setMessage("");
    const out = await onEdit(input);
    setMessage(out || ""); setBusy(false); setEditing(null);
  }
  return (
    <section aria-label="Manage eBay variation listing" style={BOX}>
      <h4 style={{ margin: 0, fontSize: 16 }}>Manage eBay listing</h4>
      <p style={{ margin: "4px 0 10px", color: data.live ? GREEN : MUTED }}>{data.live ? "Live on eBay only." : listing.endedAt ? "Ended on eBay." : "Not live on eBay."}{listing.id && <> Listing <a href={listing.url || `https://www.ebay.com/itm/${listing.id}`} target="_blank" rel="noopener noreferrer" style={{ color: AMBER }}>{listing.id}</a>.</>}</p>
      {listing.stockError && <p role="alert" style={{ color: RED }}>Live on eBay, but stock needs attention: {listing.stockError}</p>}
      {listing.inStock === false && data.live && data.manageable && onRetryStock && (retrying ? <div role="group" aria-label="Confirm retrying stock linkage" style={{ marginBottom: 10 }}><strong>Retry linking each option to stock? This does not post again.</strong><div style={{ display: "flex", gap: 8, marginTop: 6 }}><button type="button" disabled={busy} onClick={retryStock} style={button(true, busy)}>{busy ? "Linking..." : "Confirm"}</button><button type="button" disabled={busy} onClick={() => setRetrying(false)} style={button(false, busy)}>Cancel</button></div></div> : <button type="button" disabled={busy} onClick={() => { setMessage(""); setRetrying(true); }} style={button(false, busy)}>Retry stock link</button>)}
      {message && <p role="alert" style={{ color: RED }}>{message}</p>}
      {data.live && !data.manageable && <p style={{ color: MUTED }}>This older listing has no Inventory API group key, so it cannot be managed here.</p>}
      {data.live && data.manageable && (asking ? (
        <div role="group" aria-label="Confirm pulling back eBay listing" style={{ marginBottom: 10 }}>
          <strong>End the whole eBay variation listing?</strong>
          <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
            <button type="button" disabled={busy} onClick={pullBack} style={button(true, busy)}>{busy ? "Ending..." : "Confirm"}</button>
            <button type="button" disabled={busy} onClick={() => setAsking(false)} style={button(false, busy)}>Cancel</button>
          </div>
        </div>
      ) : <button type="button" disabled={busy} onClick={() => { setMessage(""); setAsking(true); }} style={button(false, busy)}>Pull back (end listing)</button>)}
      {data.options?.length > 0 && <div style={{ overflowX: "auto", marginTop: 10 }}><table aria-label="Live variation options" style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
        <thead><tr>{["Option", "Price", "Quantity", "Action"].map((label) => <th key={label} scope="col" style={{ ...td, color: MUTED, textAlign: "left" }}>{label}</th>)}</tr></thead>
        <tbody>{data.options.map((o, i) => <tr key={o.itemId || o.sku || i}>
          <td style={td}>{o.name || `Option ${i + 1}`}</td>
          <td style={td}>{o.price ? `$${o.price}` : "—"}</td><td style={td}>{o.quantity ?? "—"}</td>
          <td style={td}>{data.live && data.manageable && <button type="button" disabled={busy} onClick={() => { setMessage(""); setEditing({ option: o, price: o.price || "", quantity: String(o.quantity ?? "") }); }} style={button(false, busy)}>Edit option</button>}</td>
        </tr>)}</tbody>
      </table></div>}
      {editing && <div role="group" aria-label={`Confirm editing ${editing.option.name}`} style={{ marginTop: 10 }}>
        <strong>Change {editing.option.name} on eBay only?</strong>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0" }}>
          <label>Price <input type="number" min="0.01" step="0.01" aria-label="Option price" value={editing.price} onChange={(e) => setEditing({ ...editing, price: e.target.value })} style={field} /></label>
          <label>Quantity <input type="number" min="0" step="1" aria-label="Option quantity" value={editing.quantity} onChange={(e) => setEditing({ ...editing, quantity: e.target.value })} style={field} /></label>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button type="button" disabled={busy || !changed || !valid} onClick={edit} style={button(true, busy || !changed || !valid)}>{busy ? "Changing..." : "Confirm"}</button>
          <button type="button" disabled={busy} onClick={() => setEditing(null)} style={button(false, busy)}>Cancel</button>
        </div>
      </div>}
    </section>
  );
}

function PostToEbay({ data, onPost }) {
  const [asking, setAsking] = useState(null); // the exact preview being confirmed
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState("");
  async function post() {
    setPosting(true); setError("");
    const message = await onPost(asking.check);
    setError(message); setPosting(false); setAsking(null);
  }
  return (
    <div style={{ borderTop: "1px solid rgba(255,255,255,0.08)", paddingTop: 12 }}>
      {error && <p role="alert" style={{ margin: "0 0 10px", color: RED }}>{error}</p>}
      {asking ? (
        <div role="group" aria-label="Confirm posting to eBay">
          <strong>Put this live on eBay now?</strong>
          <ul style={{ margin: "6px 0 10px", paddingLeft: 20 }}>
            <li>Title: {asking.show.title}</li>
            <li>Price: ${asking.show.price}</li>
            <li>Category: {categoryText(asking.show)}</li>
            <li>Shipping: {asking.show.policies.shipping}</li>
          </ul>
          <p style={{ margin: "0 0 10px", color: MUTED, fontSize: 13 }}>Buyers can buy it right away. It goes to eBay only.</p>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
            <button type="button" disabled={posting} onClick={post} style={button(true, posting)}>{posting ? "Posting..." : "Yes, list it"}</button>
            <button type="button" disabled={posting} onClick={() => setAsking(null)} style={button(false, posting)}>Cancel</button>
          </div>
        </div>
      ) : (
        <button type="button" disabled={!data.ready} onClick={() => { setError(""); setAsking(data); }} style={button(true, !data.ready)}>Post to eBay</button>
      )}
    </div>
  );
}

function Row({ label, children }) {
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: "2px 12px", padding: "8px 0", borderTop: "1px solid rgba(255,255,255,0.08)" }}>
      <dt style={{ color: MUTED, flex: "0 0 110px" }}>{label}</dt>
      <dd style={{ margin: 0, flex: "1 1 200px", minWidth: 0, overflowWrap: "anywhere" }}>{children}</dd>
    </div>
  );
}

export default function EbayDraftPreview({ data, error, onUseShipping, onPost }) {
  if (error) return <p role="alert" style={{ ...BOX, color: RED }}>{error}</p>;
  if (!data) return <p role="status" style={{ ...BOX, color: MUTED }}>Checking with eBay...</p>;
  const { ready, problems, notes, show } = data;
  const none = (text) => <span style={{ color: MUTED }}>{text}</span>;
  return (
    <section aria-label="What eBay will show" style={BOX}>
      <h4 style={{ margin: 0, fontSize: 16 }}>What eBay will show</h4>
      <p style={{ margin: "2px 0 10px", color: MUTED, fontSize: 13 }}>Not on eBay yet.</p>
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
        <Row label="Category">{categoryText(show) || none("No eBay category yet")}</Row>
        <Row label="Item specifics">
          {show.details.length ? show.details.map((d) => <div key={d.name}><span style={{ color: MUTED }}>{d.name}:</span> {d.value}</div>) : none("None yet")}
        </Row>
        <Row label="Photos">
          {show.photos.length
            ? <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>{show.photos.map((src, n) => <img key={src} src={src} alt={`eBay photo ${n + 1}`} width={64} height={64} style={{ objectFit: "cover", borderRadius: 6 }} />)}</div>
            : none("None eBay can use")}
        </Row>
        <Row label="Shipping">
          {show.policies ? show.policies.shipping || none("None picked") : none("Could not be read")}
          {show.shippingNotes.map((n) => <div key={n} style={{ color: MUTED, fontSize: 13 }}>{n}</div>)}
          {show.shipping.options.length > 0 && <ShippingChoice key={show.shipping.id} shipping={show.shipping} onUse={onUseShipping} />}
        </Row>
        <Row label="Returns">{show.policies?.returns || none("Could not be read")}</Row>
      </dl>
      {notes.length > 0 && <ul style={{ margin: "8px 0 0", paddingLeft: 20, color: MUTED, fontSize: 13 }}>{notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      <PostToEbay data={data} onPost={onPost} />
    </section>
  );
}
