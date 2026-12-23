// components/VariationBuilder.js
// The variation-listing builder inside /channels/create-listing: parent options list,
// per-option photo upload (real photos → public URLs via /api/uploads/image), price and
// quantity, optional attributes (size, scent, color, style), active switch, add / edit /
// duplicate / reorder / delete, and bulk price/qty edits. Publishing still happens only
// on the listing page's Preview → OK path — this component posts NOTHING to a marketplace.
import { useRef, useState } from "react";
import { authedFetch } from "../lib/clientAuth";
import { variationCompatibility } from "../lib/marketplaceVariations";

const ATTR_FIELDS = [
  ["size", "Size"],
  ["scent", "Scent"],
  ["color", "Color"],
  ["style", "Style"],
];

const emptyVariation = (index) => ({
  key: `v-${Date.now().toString(36)}-${index}`,
  sku: "",
  name: "",
  price: "",
  quantity: "1",
  image_urls: [],
  condition: "",
  description: "",
  attributes: {},
  active: true,
});

export default function VariationBuilder({ variations, onChange, parentSkuHint }) {
  const [bulkPrice, setBulkPrice] = useState("");
  const [bulkQty, setBulkQty] = useState("");
  const [rowError, setRowError] = useState("");
  const [uploadingKey, setUploadingKey] = useState("");
  const fileInputs = useRef({});

  const update = (key, patch) => {
    onChange(variations.map((v) => (v.key === key ? { ...v, ...patch } : v)));
  };

  const addVariation = () => {
    setRowError("");
    onChange([...variations, emptyVariation(variations.length + 1)]);
  };

  const duplicate = (key) => {
    const index = variations.findIndex((v) => v.key === key);
    if (index < 0) return;
    const source = variations[index];
    const copy = {
      ...source,
      key: `v-${Date.now().toString(36)}-${variations.length}`,
      name: source.name ? `${source.name} copy`.slice(0, 65) : "",
      sku: "", // a fresh, unique SKU is assigned on save
      attributes: { ...(source.attributes || {}) },
      image_urls: [...(source.image_urls || [])],
    };
    const next = [...variations];
    next.splice(index + 1, 0, copy);
    onChange(next);
  };

  const move = (key, delta) => {
    const index = variations.findIndex((v) => v.key === key);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= variations.length) return;
    const next = [...variations];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  const remove = (key) => {
    onChange(variations.filter((v) => v.key !== key));
  };

  const uploadPhoto = async (key, file) => {
    if (!file) return;
    setRowError("");
    setUploadingKey(key);
    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read the photo"));
        reader.readAsDataURL(file);
      });
      const res = await authedFetch("/api/uploads/image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageBase64: base64,
          imageMediaType: file.type || "image/jpeg",
          imageFilename: file.name || "option.jpg",
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Photo upload failed");
      const current = variations.find((v) => v.key === key);
      update(key, { image_urls: [...((current && current.image_urls) || []), data.url].slice(0, 8) });
    } catch (err) {
      setRowError(err.message);
    } finally {
      setUploadingKey("");
    }
  };

  const applyBulk = () => {
    const price = bulkPrice.trim();
    const qty = bulkQty.trim();
    if (price === "" && qty === "") return;
    onChange(
      variations.map((v) => ({
        ...v,
        price: price !== "" ? price : v.price,
        quantity: qty !== "" ? qty : v.quantity,
      }))
    );
    setBulkPrice("");
    setBulkQty("");
  };

  const inputStyle = {
    width: "100%",
    padding: "6px 8px",
    border: "1px solid #d1d5db",
    borderRadius: 6,
    fontSize: 14,
    marginTop: 2,
    background: "#fff",
  };

  return (
    <div style={{ marginBottom: 32, paddingBottom: 32, borderBottom: "1px solid #e5e7eb" }}>
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 10, marginBottom: 8 }}>
        <h3 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>Options — what the buyer picks</h3>
        <button
          type="button" onClick={addVariation}
          style={{ padding: "8px 14px", background: "#2563eb", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer", fontSize: 14, fontWeight: 600 }}
        >
          + Add variation
        </button>
      </div>
      <p style={{ fontSize: 13, color: "#6b7280", margin: "0 0 12px" }}>
        One parent listing with these options: each has its own photo, price and stock. Prices do not have to match.
        {parentSkuHint ? ` Parent SKU ${parentSkuHint}.` : ""}
      </p>

      {/* Bulk price / quantity */}
      {variations.length > 1 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end", padding: 10, background: "#f9fafb", border: "1px solid #e5e7eb", borderRadius: 8, marginBottom: 12 }}>
          <label style={{ fontSize: 12, color: "#4b5563" }}>
            Price for all
            <input type="number" step="0.01" min="0" value={bulkPrice} onChange={(e) => setBulkPrice(e.target.value)} style={{ ...inputStyle, width: 110 }} placeholder="0.00" />
          </label>
          <label style={{ fontSize: 12, color: "#4b5563" }}>
            Qty for all
            <input type="number" min="0" value={bulkQty} onChange={(e) => setBulkQty(e.target.value)} style={{ ...inputStyle, width: 90 }} placeholder="1" />
          </label>
          <button type="button" onClick={applyBulk} style={{ padding: "7px 12px", background: "#fff", border: "1px solid #d1d5db", borderRadius: 6, cursor: "pointer", fontSize: 13 }}>
            Apply to all
          </button>
          <span style={{ fontSize: 12, color: "#6b7280" }}>Then fix the ones that differ.</span>
        </div>
      )}

      {rowError && (
        <div style={{ padding: 8, background: "#fee2e2", border: "1px solid #fca5a5", borderRadius: 6, color: "#991b1b", fontSize: 13, marginBottom: 10 }}>
          {rowError}
        </div>
      )}

      {variations.length === 0 && (
        <p style={{ fontSize: 13, color: "#9ca3af", padding: 14, border: "1px dashed #d1d5db", borderRadius: 8 }}>
          No options yet — press “+ Add variation” (a Bath &amp; Body Works example: Body Lotion, Body Wash, Body Spray, Body Cream, Body Scrub).
        </p>
      )}

      <div style={{ display: "grid", gap: 10 }}>
        {variations.map((v, index) => (
          <div key={v.key} style={{ border: `1px solid ${v.active === false ? "#e5e7eb" : "#bfdbfe"}`, borderRadius: 8, padding: 10, background: v.active === false ? "#f9fafb" : "#fff", opacity: v.active === false ? 0.75 : 1 }}>
            <div style={{ display: "grid", gridTemplateColumns: "72px 1fr", gap: 12 }}>
              {/* Photo */}
              <div>
                <div style={{ width: 72, height: 72, borderRadius: 6, overflow: "hidden", background: "#e5e7eb", display: "flex", alignItems: "center", justifyContent: "center" }}>
                  {v.image_urls && v.image_urls[0] ? (
                    <img src={v.image_urls[0]} alt={v.name || `Option ${index + 1}`} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                  ) : (
                    <span style={{ fontSize: 11, color: "#9ca3af", textAlign: "center", padding: 4 }}>No photo</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => fileInputs.current[v.key]?.click()}
                  disabled={uploadingKey === v.key}
                  style={{ width: "100%", marginTop: 4, padding: "4px 0", fontSize: 11, background: "#fff", border: "1px solid #d1d5db", borderRadius: 5, cursor: "pointer" }}
                >
                  {uploadingKey === v.key ? "Uploading…" : "Photo"}
                </button>
                <input
                  ref={(el) => { fileInputs.current[v.key] = el; }}
                  type="file" accept="image/jpeg,image/png,image/webp" style={{ display: "none" }}
                  onChange={(e) => { uploadPhoto(v.key, e.target.files?.[0]); e.target.value = ""; }}
                />
                {Array.isArray(v.image_urls) && v.image_urls.length > 1 && (
                  <div style={{ display: "flex", gap: 3, marginTop: 4, flexWrap: "wrap" }}>
                    {v.image_urls.slice(1).map((u, i) => (
                      <img key={u + i} src={u} alt="" style={{ width: 20, height: 20, objectFit: "cover", borderRadius: 3, border: "1px solid #e5e7eb" }} />
                    ))}
                  </div>
                )}
              </div>

              {/* Fields */}
              <div>
                <div style={{ display: "grid", gridTemplateColumns: "1.4fr 1fr 0.8fr 0.7fr auto", gap: 8 }}>
                  <label style={{ fontSize: 12, color: "#4b5563" }}>
                    Name (what the buyer picks)
                    <input value={v.name} maxLength={65} onChange={(e) => update(v.key, { name: e.target.value })} placeholder="e.g. Body Lotion" style={inputStyle} />
                  </label>
                  <label style={{ fontSize: 12, color: "#4b5563" }}>
                    SKU (unique)
                    <input value={v.sku} onChange={(e) => update(v.key, { sku: e.target.value })} placeholder={parentSkuHint ? `${parentSkuHint}-V${index + 1}` : "auto on save"} style={inputStyle} />
                  </label>
                  <label style={{ fontSize: 12, color: "#4b5563" }}>
                    Price
                    <input type="number" step="0.01" min="0" value={v.price} onChange={(e) => update(v.key, { price: e.target.value })} placeholder="0.00" style={inputStyle} />
                  </label>
                  <label style={{ fontSize: 12, color: "#4b5563" }}>
                    Qty
                    <input type="number" min="0" value={v.quantity} onChange={(e) => update(v.key, { quantity: e.target.value })} style={inputStyle} />
                  </label>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "center" }}>
                    <label style={{ fontSize: 11, color: "#4b5563", display: "flex", alignItems: "center", gap: 4, marginTop: 16 }}>
                      <input type="checkbox" checked={v.active !== false} onChange={(e) => update(v.key, { active: e.target.checked })} />
                      On
                    </label>
                  </div>
                </div>

                {/* Optional attributes */}
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 8, marginTop: 8 }}>
                  {ATTR_FIELDS.map(([key, label]) => (
                    <label key={key} style={{ fontSize: 11, color: "#6b7280" }}>
                      {label}
                      <input
                        value={(v.attributes && v.attributes[key]) || ""}
                        maxLength={65}
                        onChange={(e) => update(v.key, { attributes: { ...(v.attributes || {}), [key]: e.target.value } })}
                        placeholder={`optional ${label.toLowerCase()}`}
                        style={inputStyle}
                      />
                    </label>
                  ))}
                </div>

                {/* Per-option condition + description, folded away */}
                <details style={{ marginTop: 6 }}>
                  <summary style={{ fontSize: 12, color: "#2563eb", cursor: "pointer" }}>Condition &amp; description for this option</summary>
                  <div style={{ display: "grid", gridTemplateColumns: "160px 1fr", gap: 8, marginTop: 6 }}>
                    <label style={{ fontSize: 12, color: "#4b5563" }}>
                      Condition
                      <input value={v.condition || ""} onChange={(e) => update(v.key, { condition: e.target.value })} placeholder="inherited from parent" style={inputStyle} />
                    </label>
                    <label style={{ fontSize: 12, color: "#4b5563" }}>
                      Description
                      <textarea value={v.description || ""} rows={2} onChange={(e) => update(v.key, { description: e.target.value })} placeholder="optional, per option" style={{ ...inputStyle, resize: "vertical", fontFamily: "inherit" }} />
                    </label>
                  </div>
                </details>

                {/* Row actions */}
                <div style={{ display: "flex", gap: 6, marginTop: 8 }}>
                  <button type="button" onClick={() => move(v.key, -1)} disabled={index === 0} title="Move up" style={{ padding: "3px 9px", background: "#fff", border: "1px solid #d1d5db", borderRadius: 5, cursor: index === 0 ? "default" : "pointer", opacity: index === 0 ? 0.4 : 1 }}>↑</button>
                  <button type="button" onClick={() => move(v.key, 1)} disabled={index === variations.length - 1} title="Move down" style={{ padding: "3px 9px", background: "#fff", border: "1px solid #d1d5db", borderRadius: 5, cursor: index === variations.length - 1 ? "default" : "pointer", opacity: index === variations.length - 1 ? 0.4 : 1 }}>↓</button>
                  <button type="button" onClick={() => duplicate(v.key)} style={{ padding: "3px 9px", background: "#fff", border: "1px solid #d1d5db", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>Duplicate</button>
                  <button type="button" onClick={() => remove(v.key)} style={{ padding: "3px 9px", background: "#fff", border: "1px solid #fecaca", color: "#b91c1c", borderRadius: 5, cursor: "pointer", fontSize: 12 }}>Delete</button>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Buying options the seller picks for this listing (stored in listing_config.buying). */
export function BuyingOptions({ buying, onChange, onSwitchToLot }) {
  const toggleBundle = (n) => {
    const set = new Set(buying.bundles || []);
    if (set.has(n)) set.delete(n);
    else set.add(n);
    onChange({ ...buying, bundles: [...set].sort((a, b) => a - b) });
  };
  const check = { width: 16, height: 16, accentColor: "#2563eb" };
  return (
    <div style={{ marginBottom: 32, paddingBottom: 32, borderBottom: "1px solid #e5e7eb" }}>
      <h3 style={{ margin: "0 0 8px", fontSize: 18, fontWeight: 600 }}>Buying options</h3>
      <div style={{ display: "grid", gap: 8, fontSize: 14 }}>
        <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
          <input type="checkbox" style={check} checked={buying.multiPick === true} onChange={(e) => onChange({ ...buying, multiPick: e.target.checked })} />
          <span>
            Let buyers pick <strong>several different options</strong> in one order (quantity per option still applies).
            <span style={{ color: "#6b7280" }}> eBay: buyers can add several selections to one cart; the API posts one option per line.</span>
          </span>
        </label>
        <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
          <span>Preset bundles:</span>
          {[2, 3].map((n) => (
            <label key={n} style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" style={check} checked={(buying.bundles || []).includes(n)} onChange={() => toggleBundle(n)} />
              Choose Any {n}
            </label>
          ))}
          <span style={{ fontSize: 12, color: "#6b7280" }}>
            {(buying.bundles || []).length
              ? "Saved with the listing. eBay's API has no bundle pricing — the preview shows which sites can carry it."
              : "off"}
          </span>
        </div>
        <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
          <span>Whole-lot option:</span>
          <button
            type="button" onClick={onSwitchToLot}
            style={{ padding: "6px 12px", background: "#fff", border: "1px solid #d1d5db", borderRadius: 6, cursor: "pointer", fontSize: 13 }}
          >
            Sell everything as one lot instead →
          </button>
          <span style={{ fontSize: 12, color: "#6b7280" }}>the lot listing you already have, at one price.</span>
        </div>
      </div>
    </div>
  );
}

/** Real per-site variation support — lib/marketplaceVariations.js (sourced, honest). */
export function MarketplaceCapabilityTable({ buying }) {
  const rows = variationCompatibility();
  return (
    <div style={{ marginTop: 10, borderTop: "1px solid #bfdbfe", paddingTop: 8 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: "#1e40af", marginBottom: 6 }}>
        Where variations actually work (real API support — no invented abilities)
      </div>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
        <thead>
          <tr style={{ textAlign: "left", color: "#6b7280" }}>
            <th style={{ padding: "3px 6px" }}>Site</th>
            <th style={{ padding: "3px 6px" }}>One listing with options</th>
            <th style={{ padding: "3px 6px" }}>Our integration</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((m) => (
            <tr key={m.id} style={{ borderTop: "1px solid #dbeafe" }}>
              <td style={{ padding: "4px 6px", fontWeight: 600 }}>{m.label}</td>
              <td style={{ padding: "4px 6px" }}>
                {m.supportLabel}
                {m.support !== "native" && <span style={{ color: "#92400e" }}> — parent/option links stay in BossListers</span>}
              </td>
              <td style={{ padding: "4px 6px", color: "#4b5563" }}>{m.oursLabel}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {buying && (buying.multiPick || (buying.bundles || []).length > 0) && (
        <p style={{ fontSize: 12, color: "#92400e", marginTop: 6 }}>
          Your buying options are saved with the listing. eBay carries “pick one option + quantity”; preset bundles and
          multi-pick carts are not eBay listing-API features, so the preview posts the options themselves — switch to the
          Lot type to sell everything together at one price.
        </p>
      )}
    </div>
  );
}
