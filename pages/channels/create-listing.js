import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { requireSession, authedFetch } from "../../lib/clientAuth";

const CONDITIONS = ["new", "used", "refurbished"];

function ErrorAlert({ message }) {
  if (!message) return null;
  return (
    <div style={{
      background: "#fee2e2", border: "1px solid #fca5a5", borderRadius: 8,
      padding: 12, marginBottom: 16, color: "#991b1b", fontSize: 14,
    }}>
      <strong>Error:</strong> {message}
    </div>
  );
}

function SuccessAlert({ message, listingUrl }) {
  if (!message) return null;
  return (
    <div style={{
      background: "#f0fdf4", border: "1px solid #86efac", borderRadius: 8,
      padding: 12, marginBottom: 16, color: "#166534", fontSize: 14,
    }}>
      <strong>Success!</strong> {message}
      {listingUrl && (
        <>
          {" "}
          <a href={listingUrl} target="_blank" rel="noreferrer" style={{ color: "inherit", textDecoration: "underline" }}>
            View listing ↗
          </a>
        </>
      )}
    </div>
  );
}

function LoadingSpinner({ text = "Loading..." }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8, color: "#4b5563", fontSize: 14 }}>
      <div style={{
        width: 16, height: 16, border: "2px solid #e5e7eb", borderTopColor: "#3b82f6",
        borderRadius: "50%", animation: "spin 0.6s linear infinite",
      }} />
      {text}
      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

function FormField({ label, name, value, onChange, type = "text", required = false, placeholder = "", disabled = false, error = "" }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <label style={{ display: "block", marginBottom: 6, fontWeight: 500, fontSize: 14 }}>
        {label}
        {required && <span style={{ color: "#dc2626" }}>*</span>}
      </label>
      <input
        type={type}
        name={name}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        style={{
          width: "100%", padding: "8px 12px", border: `1px solid ${error ? "#dc2626" : "#e5e7eb"}`,
          borderRadius: 6, fontSize: 14, fontFamily: "inherit",
          background: disabled ? "#f9fafb" : "#fff",
          color: disabled ? "#6b7280" : "#000",
        }}
      />
      {error && <div style={{ color: "#dc2626", fontSize: 12, marginTop: 4 }}>{error}</div>}
    </div>
  );
}

function SelectField({ label, name, value, onChange, options, required = false, error = "" }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <label style={{ display: "block", marginBottom: 6, fontWeight: 500, fontSize: 14 }}>
        {label}
        {required && <span style={{ color: "#dc2626" }}>*</span>}
      </label>
      <select
        name={name}
        value={value}
        onChange={onChange}
        required={required}
        style={{
          width: "100%", padding: "8px 12px", border: `1px solid ${error ? "#dc2626" : "#e5e7eb"}`,
          borderRadius: 6, fontSize: 14, fontFamily: "inherit", background: "#fff",
        }}
      >
        <option value="">— Select {label.toLowerCase()} —</option>
        {options.map((opt) => (
          <option key={opt} value={opt}>
            {opt.charAt(0).toUpperCase() + opt.slice(1)}
          </option>
        ))}
      </select>
      {error && <div style={{ color: "#dc2626", fontSize: 12, marginTop: 4 }}>{error}</div>}
    </div>
  );
}

function TextAreaField({ label, name, value, onChange, required = false, placeholder = "", error = "" }) {
  return (
    <div style={{ marginBottom: 16 }}>
      <label style={{ display: "block", marginBottom: 6, fontWeight: 500, fontSize: 14 }}>
        {label}
        {required && <span style={{ color: "#dc2626" }}>*</span>}
      </label>
      <textarea
        name={name}
        value={value}
        onChange={onChange}
        placeholder={placeholder}
        required={required}
        rows={6}
        style={{
          width: "100%", padding: "8px 12px", border: `1px solid ${error ? "#dc2626" : "#e5e7eb"}`,
          borderRadius: 6, fontSize: 14, fontFamily: "inherit", resize: "vertical",
        }}
      />
      {error && <div style={{ color: "#dc2626", fontSize: 12, marginTop: 4 }}>{error}</div>}
    </div>
  );
}

export default function CreateListingPage() {
  const [isReady, setIsReady] = useState(false);

  // Inventory lookup
  const [sku, setSku] = useState("");
  const [skuError, setSkuError] = useState("");
  const [skuLookupLoading, setSkuLookupLoading] = useState(false);
  const [lookupData, setLookupData] = useState(null);

  // Form state
  const [formData, setFormData] = useState({
    title: "",
    description: "",
    price: "",
    quantity: "",
    condition: "",
    category: "",
    imageUrls: "",
  });
  const [formErrors, setFormErrors] = useState({});

  // Category suggestions
  const [categorySuggestions, setCategorySuggestions] = useState([]);
  const [categorySearching, setCategorySearching] = useState(false);

  // Submission
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [submitSuccess, setSubmitSuccess] = useState("");
  const [listingUrl, setListingUrl] = useState("");

  // Required policies (would come from backend in production)
  const [policies, setPolicies] = useState({
    fulfillment_policy_id: "",
    payment_policy_id: "",
    return_policy_id: "",
    merchant_location_key: "",
  });

  // Group listing: several items from the same set, ONE listing.
  //   choices → the buyer picks one (each with its own photo, price and stock count)
  //   lot     → everything together at one price
  const [listingKind, setListingKind] = useState("single");
  const [groupMode, setGroupMode] = useState("choices");
  const [groupItems, setGroupItems] = useState([]);
  const [addSku, setAddSku] = useState("");
  const [addLoading, setAddLoading] = useState(false);
  const [addError, setAddError] = useState("");
  const [lotPrice, setLotPrice] = useState("");
  const [groupPreview, setGroupPreview] = useState(null); // dry-run result; the only thing OK posts
  const [groupPosting, setGroupPosting] = useState(false);
  const [groupError, setGroupError] = useState("");
  const [groupSuccess, setGroupSuccess] = useState(null);

  useEffect(() => {
    if (!requireSession()) return;
    setIsReady(true);
  }, []);

  const lookupSku = useCallback(async () => {
    if (!sku.trim()) {
      setSkuError("Please enter a SKU");
      return;
    }
    setSkuError("");
    setSkuLookupLoading(true);
    try {
      const res = await authedFetch(`/api/products/${encodeURIComponent(sku.trim())}`);
      const data = await res.json();
      if (!data.ok) {
        setSkuError(data.error || "SKU not found");
        setLookupData(null);
        return;
      }
      setLookupData(data.product);
      // Pre-fill form with looked-up data
      setFormData((prev) => ({
        ...prev,
        title: data.product.title || "",
        description: data.product.description || "",
        price: data.product.price || "",
        quantity: data.product.quantity || 1,
        condition: data.product.condition || "",
      }));
      setSkuError("");
    } catch (err) {
      setSkuError(err.message);
      setLookupData(null);
    } finally {
      setSkuLookupLoading(false);
    }
  }, [sku]);

  const handleFormChange = (field, value) => {
    setFormData((prev) => ({ ...prev, [field]: value }));
    setGroupPreview(null); // any edit invalidates a preview: OK only ever posts a fresh one
    // Clear error for this field
    if (formErrors[field]) {
      setFormErrors((prev) => {
        const newErrors = { ...prev };
        delete newErrors[field];
        return newErrors;
      });
    }
  };

  // ---- group listing -----------------------------------------------------

  const touchGroup = () => setGroupPreview(null);

  const addGroupItem = useCallback(async () => {
    const sku = addSku.trim();
    if (!sku) return;
    setAddError("");
    if (groupItems.some((i) => i.sku === sku)) {
      setAddError(`${sku} is already in this listing`);
      return;
    }
    setAddLoading(true);
    try {
      const res = await authedFetch(`/api/products/${encodeURIComponent(sku)}`);
      const data = await res.json();
      if (!data.ok) {
        setAddError(data.error || "SKU not found");
        return;
      }
      const p = data.product;
      if (!Number(p.quantity) || Number(p.quantity) < 1) {
        setAddError(`${sku} has no stock`);
        return;
      }
      setGroupItems((prev) => [
        ...prev,
        {
          sku: p.sku,
          title: p.title || "",
          price: p.price != null ? String(p.price) : "",
          quantity: String(p.quantity),
          maxQuantity: Number(p.quantity),
          imageUrl: p.image_url || "",
        },
      ]);
      setAddSku("");
      touchGroup();
    } catch (err) {
      setAddError(err.message);
    } finally {
      setAddLoading(false);
    }
  }, [addSku, groupItems]);

  const updateGroupItem = (sku, field, value) => {
    setGroupItems((prev) => prev.map((i) => (i.sku === sku ? { ...i, [field]: value } : i)));
    touchGroup();
  };

  const removeGroupItem = (sku) => {
    setGroupItems((prev) => prev.filter((i) => i.sku !== sku));
    touchGroup();
  };

  // Fills the shared title/description from the picked items (the buyer must be able to read
  // what the listing covers; for a choices listing the description lists every choice).
  const autoFillFromItems = () => {
    if (!groupItems.length) return;
    const lines = groupItems.map((i) => `• ${i.title || i.sku}${groupMode === "choices" ? ` — $${Number(i.price || 0).toFixed(2)} (x${i.quantity})` : ` (x${i.quantity})`}`);
    setFormData((prev) => ({
      ...prev,
      title:
        prev.title ||
        (groupMode === "lot"
          ? `LOT: ${groupItems.length} items — ${groupItems.map((i) => i.title || i.sku).join(", ")}`.slice(0, 80)
          : ""),
      description:
        prev.description ||
        `${groupMode === "lot" ? "One lot, all items shown in the photos." : "Choose your item from the list below."}\n\n${lines.join("\n")}`,
    }));
    touchGroup();
  };

  const buildGroupPayload = () => ({
    mode: groupMode,
    title: formData.title.trim(),
    description: formData.description.trim(),
    condition: formData.condition,
    category_id: formData.category,
    ...(groupMode === "lot" ? { lot_price: parseFloat(lotPrice) } : {}),
    items: groupItems.map((i) => ({
      sku: i.sku,
      title: i.title,
      price: i.price === "" ? null : parseFloat(i.price),
      quantity: parseInt(i.quantity, 10),
      image_url: i.imageUrl || "",
    })),
  });

  const validateGroupClient = () => {
    const errors = [];
    if (!formData.title.trim()) errors.push("Title is required");
    else if (formData.title.trim().length > 80) errors.push("Title must be 80 characters or fewer");
    if (!formData.description.trim()) errors.push("Description is required — try “Auto-fill from items”");
    if (!formData.condition) errors.push("Condition is required");
    if (!formData.category) errors.push("Category is required (use Suggest)");
    if (groupItems.length < 2) errors.push("Pick at least 2 items");
    if (groupMode === "choices") {
      for (const i of groupItems) {
        if (!(parseFloat(i.price) > 0)) errors.push(`${i.sku}: needs a price greater than 0`);
        const q = parseInt(i.quantity, 10);
        if (!(q >= 1)) errors.push(`${i.sku}: quantity must be at least 1`);
        else if (q > i.maxQuantity) errors.push(`${i.sku}: only ${i.maxQuantity} in stock`);
        if (!i.imageUrl) errors.push(`${i.sku}: needs a photo`);
      }
    } else {
      if (!(parseFloat(lotPrice) > 0)) errors.push("The lot needs one price greater than 0");
      for (const i of groupItems) {
        const q = parseInt(i.quantity, 10);
        if (!(q >= 1)) errors.push(`${i.sku}: quantity must be at least 1`);
        else if (q > i.maxQuantity) errors.push(`${i.sku}: only ${i.maxQuantity} in stock`);
      }
      if (groupItems.length && !groupItems.some((i) => i.imageUrl)) errors.push("The lot needs at least one photo");
    }
    return errors;
  };

  const previewGroup = useCallback(async () => {
    setGroupError("");
    setGroupSuccess(null);
    const errors = validateGroupClient();
    if (errors.length) {
      setGroupError(errors.join("; "));
      return;
    }
    setAddLoading(true);
    try {
      const res = await authedFetch("/api/channels/ebay/create-listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ group: buildGroupPayload(), policies, dryRun: true }),
      });
      const result = await res.json();
      if (!result.ok) {
        setGroupError(result.error || "Preview failed");
        setGroupPreview(null);
        return;
      }
      setGroupPreview(result);
    } catch (err) {
      setGroupError(err.message);
      setGroupPreview(null);
    } finally {
      setAddLoading(false);
    }
  }, [groupMode, groupItems, lotPrice, formData, policies]);

  // The ONLY call that can post: everything else is preview. Nothing goes to eBay without
  // this press, and the server still demands dryRun:false + confirm "PUBLISH_LIVE".
  const postGroup = useCallback(async () => {
    if (!groupPreview) return;
    setGroupError("");
    setGroupSuccess(null);
    setGroupPosting(true);
    try {
      const res = await authedFetch("/api/channels/ebay/create-listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ group: buildGroupPayload(), policies, dryRun: false, confirm: "PUBLISH_LIVE" }),
      });
      const result = await res.json();
      if (!result.ok || !result.published) {
        setGroupError(result.error || "Posting failed");
        return;
      }
      setGroupSuccess(result);
      setGroupPreview(null);
      setGroupItems([]);
      setLotPrice("");
      setAddSku("");
      setFormData((prev) => ({ ...prev, title: "", description: "" }));
    } catch (err) {
      setGroupError(err.message);
    } finally {
      setGroupPosting(false);
    }
  }, [groupPreview, groupMode, groupItems, lotPrice, formData, policies]);

  const switchKind = (kind) => {
    setListingKind(kind);
    setGroupPreview(null);
    setGroupError("");
    setGroupSuccess(null);
    setFormErrors({});
  };

  const suggestCategory = useCallback(async () => {
    if (!formData.title.trim()) {
      setFormErrors((prev) => ({ ...prev, title: "Title is required to suggest category" }));
      return;
    }
    setCategorySearching(true);
    try {
      const res = await authedFetch(
        `/api/channels/ebay/category-suggest?q=${encodeURIComponent(formData.title.trim())}`
      );
      const data = await res.json();
      if (data.ok) {
        setCategorySuggestions(data.suggestions || []);
        if (data.best) {
          handleFormChange("category", data.best.categoryId);
        }
      }
    } catch (err) {
      console.error("Category suggestion failed:", err);
    } finally {
      setCategorySearching(false);
    }
  }, [formData.title]);

  const validateForm = () => {
    const errors = {};
    if (!formData.title.trim()) errors.title = "Title is required";
    if (!formData.description.trim()) errors.description = "Description is required";
    if (!formData.price || parseFloat(formData.price) <= 0) errors.price = "Valid price is required";
    if (!formData.quantity || parseInt(formData.quantity) < 1) errors.quantity = "Quantity must be at least 1";
    if (!formData.condition) errors.condition = "Condition is required";
    if (!formData.category) errors.category = "Category is required";
    if (!policies.fulfillment_policy_id) errors.policies = "Fulfillment policy must be configured";
    if (!policies.payment_policy_id) errors.policies = "Payment policy must be configured";
    if (!policies.return_policy_id) errors.policies = "Return policy must be configured";
    if (!policies.merchant_location_key) errors.policies = "Merchant location must be configured";
    return errors;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSubmitError("");
    setSubmitSuccess("");
    setListingUrl("");

    // The group listing has its own validation, preview and OK button — never this path.
    if (listingKind === "group") {
      await previewGroup();
      return;
    }

    const errors = validateForm();
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    setIsSubmitting(true);
    try {
      const imageUrls = formData.imageUrls
        .split("\n")
        .map((url) => url.trim())
        .filter(Boolean);

      const product = {
        sku: sku.trim(),
        title: formData.title.trim(),
        description: formData.description.trim(),
        price: parseFloat(formData.price),
        quantity: parseInt(formData.quantity),
        condition: formData.condition,
        category_id: formData.category,
        image_urls: imageUrls,
        marketplace_id: "EBAY_US",
        currency: "USD",
        aspects: {},
      };

      const res = await authedFetch("/api/channels/ebay/create-listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          product,
          policies,
          dryRun: false,
          confirm: "PUBLISH_LIVE",
        }),
      });

      const result = await res.json();
      if (!result.ok) {
        setSubmitError(result.error || "Failed to create listing");
        return;
      }

      setSubmitSuccess(`Listing created successfully! SKU: ${result.sku}`);
      if (result.listing_id) {
        setListingUrl(`https://www.ebay.com/itm/${result.listing_id}`);
      }

      // Reset form
      setSku("");
      setFormData({
        title: "",
        description: "",
        price: "",
        quantity: "",
        condition: "",
        category: "",
        imageUrls: "",
      });
      setLookupData(null);
    } catch (err) {
      setSubmitError(err.message);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isReady) return null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">Boss Listers</p>
          <h1>Create eBay Listing</h1>
        </div>
        <nav>
          <Link className="nav-link" href="/channels">Channels</Link>
          <Link className="nav-link" href="/">Stager</Link>
          <Link className="nav-link" href="/history">History</Link>
        </nav>
      </header>

      <section style={{ maxWidth: 800 }}>
        <p style={{ fontSize: 14, color: "#4b5563", marginBottom: 24 }}>
          Create a new eBay listing from your inventory. Start with a SKU to auto-fill product details,
          or enter them manually. All required fields must be filled before publishing.
        </p>

        <ErrorAlert message={submitError} />
        <SuccessAlert message={submitSuccess} listingUrl={listingUrl} />

        {formErrors.policies && <ErrorAlert message={formErrors.policies} />}

        <form onSubmit={handleSubmit} style={{ background: "#fff", padding: 24, borderRadius: 8, border: "1px solid #e5e7eb" }}>
          {/* Section 1: what are we listing? One item, or a group as ONE eBay listing */}
          <div style={{ marginBottom: 32, paddingBottom: 32, borderBottom: "1px solid #e5e7eb" }}>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: 12, marginBottom: 16 }}>
              <h3 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>1. Listing type</h3>
              <div style={{ display: "inline-flex", border: "1px solid #d1d5db", borderRadius: 8, overflow: "hidden" }} role="group" aria-label="Listing type">
                <button
                  type="button" onClick={() => switchKind("single")} aria-pressed={listingKind === "single"}
                  style={{
                    padding: "7px 14px", fontSize: 13, fontWeight: 600, border: "none", cursor: "pointer",
                    background: listingKind === "single" ? "#2563eb" : "#fff", color: listingKind === "single" ? "#fff" : "#4b5563",
                  }}
                >
                  Single item
                </button>
                <button
                  type="button" onClick={() => switchKind("group")} aria-pressed={listingKind === "group"}
                  style={{
                    padding: "7px 14px", fontSize: 13, fontWeight: 600, border: "none", borderLeft: "1px solid #d1d5db", cursor: "pointer",
                    background: listingKind === "group" ? "#2563eb" : "#fff", color: listingKind === "group" ? "#fff" : "#4b5563",
                  }}
                >
                  Group listing
                </button>
              </div>
            </div>
            <p style={{ fontSize: 13, color: "#6b7280", margin: "0 0 16px" }}>
              {listingKind === "group"
                ? "Several items from one set become ONE eBay listing: each item is picked by the buyer (its own photo, price and count), or everything sells together as one lot."
                : "One product, one listing — look it up by SKU to auto-fill the details."}
            </p>

            {listingKind === "single" && (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 12, alignItems: "flex-end" }}>
                  <FormField
                    label="SKU (optional)"
                    name="sku"
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    placeholder="E.g., SKU-123-456"
                    error={skuError}
                  />
                  <button
                    type="button"
                    onClick={lookupSku}
                    disabled={skuLookupLoading || !sku.trim()}
                    style={{
                      padding: "8px 16px", background: "#3b82f6", color: "#fff", border: "none",
                      borderRadius: 6, cursor: "pointer", fontSize: 14, fontWeight: 500,
                      opacity: skuLookupLoading || !sku.trim() ? 0.5 : 1,
                    }}
                  >
                    {skuLookupLoading ? "Searching..." : "Lookup"}
                  </button>
                </div>
                {lookupData && (
                  <div style={{
                    marginTop: 16, padding: 12, background: "#f0fdf4", border: "1px solid #86efac",
                    borderRadius: 6, fontSize: 14, color: "#166534",
                  }}>
                    ✓ Found: {lookupData.title} (Qty: {lookupData.quantity})
                  </div>
                )}
              </>
            )}

            {listingKind === "group" && (
              <div>
                {/* How the group sells: one listing with a choice per item, or one lot */}
                <div style={{ display: "flex", gap: 8, marginBottom: 16 }} role="group" aria-label="Group mode">
                  {[
                    { id: "choices", label: "Buyer picks an item", hint: "One listing, a choice per item — photo, price and count each" },
                    { id: "lot", label: "Sell as one lot", hint: "One price for everything together" },
                  ].map((m) => (
                    <button
                      key={m.id} type="button" onClick={() => { setGroupMode(m.id); touchGroup(); }} aria-pressed={groupMode === m.id}
                      style={{
                        flex: 1, textAlign: "left", padding: "10px 12px", borderRadius: 8, cursor: "pointer", fontSize: 13,
                        border: `1px solid ${groupMode === m.id ? "#2563eb" : "#d1d5db"}`,
                        background: groupMode === m.id ? "#eff6ff" : "#fff", color: "#1f2937",
                      }}
                    >
                      <div style={{ fontWeight: 600 }}>{m.label}</div>
                      <div style={{ fontSize: 12, color: "#6b7280", marginTop: 2 }}>{m.hint}</div>
                    </button>
                  ))}
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 12, alignItems: "flex-end" }}>
                  <FormField
                    label="Add item by SKU"
                    name="addSku"
                    value={addSku}
                    onChange={(e) => setAddSku(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addGroupItem(); } }}
                    placeholder="Type a SKU from this set, press Enter"
                    error={addError}
                  />
                  <button
                    type="button" onClick={addGroupItem} disabled={addLoading || !addSku.trim()}
                    style={{
                      padding: "8px 16px", background: "#3b82f6", color: "#fff", border: "none",
                      borderRadius: 6, cursor: "pointer", fontSize: 14, fontWeight: 500,
                      opacity: addLoading || !addSku.trim() ? 0.5 : 1,
                    }}
                  >
                    {addLoading ? "Adding..." : "Add"}
                  </button>
                </div>

                {groupItems.length > 0 && (
                  <div style={{ marginTop: 16, display: "grid", gap: 10 }}>
                    {groupItems.map((item) => (
                      <div key={item.sku} style={{ display: "grid", gridTemplateColumns: "56px 1fr", gap: 12, padding: 10, border: "1px solid #e5e7eb", borderRadius: 8, background: "#f9fafb" }}>
                        <div style={{ width: 56, height: 56, borderRadius: 6, overflow: "hidden", background: "#e5e7eb", display: "flex", alignItems: "center", justifyContent: "center" }}>
                          {item.imageUrl
                            ? <img src={item.imageUrl} alt={item.title || item.sku} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                            : <span style={{ fontSize: 18, color: "#9ca3af" }}>📦</span>}
                        </div>
                        <div>
                          <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                            <div style={{ fontSize: 14, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {item.title || item.sku}
                            </div>
                            <button
                              type="button" onClick={() => removeGroupItem(item.sku)} title="Remove"
                              style={{ background: "none", border: "none", color: "#dc2626", cursor: "pointer", fontSize: 13, fontWeight: 600 }}
                            >
                              Remove
                            </button>
                          </div>
                          <div style={{ fontSize: 12, color: "#6b7280", marginBottom: 6 }}>{item.sku} · {item.maxQuantity} in stock</div>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                            {groupMode === "choices" && (
                              <label style={{ fontSize: 12, color: "#4b5563" }}>
                                Price
                                <input
                                  type="number" step="0.01" min="0.01" value={item.price}
                                  onChange={(e) => updateGroupItem(item.sku, "price", e.target.value)}
                                  style={{ width: "100%", padding: "6px 8px", border: "1px solid #d1d5db", borderRadius: 6, fontSize: 14, marginTop: 2 }}
                                />
                              </label>
                            )}
                            <label style={{ fontSize: 12, color: "#4b5563" }}>
                              Quantity to sell
                              <input
                                type="number" min="1" max={item.maxQuantity} value={item.quantity}
                                onChange={(e) => updateGroupItem(item.sku, "quantity", e.target.value)}
                                style={{ width: "100%", padding: "6px 8px", border: "1px solid #d1d5db", borderRadius: 6, fontSize: 14, marginTop: 2 }}
                              />
                            </label>
                          </div>
                        </div>
                      </div>
                    ))}
                    <button
                      type="button" onClick={autoFillFromItems}
                      style={{ justifySelf: "start", padding: "7px 12px", background: "#fff", border: "1px solid #d1d5db", borderRadius: 6, cursor: "pointer", fontSize: 13 }}
                    >
                      Auto-fill title &amp; description from items
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Product Details Section */}
          <div style={{ marginBottom: 32, paddingBottom: 32, borderBottom: "1px solid #e5e7eb" }}>
            <h3 style={{ margin: "0 0 16px", fontSize: 18, fontWeight: 600 }}>2. Product Details</h3>
            <FormField
              label="Title"
              name="title"
              value={formData.title}
              onChange={(e) => handleFormChange("title", e.target.value)}
              required
              placeholder="E.g., Vintage leather wallet"
              error={formErrors.title}
            />
            <TextAreaField
              label="Description"
              name="description"
              value={formData.description}
              onChange={(e) => handleFormChange("description", e.target.value)}
              required
              placeholder="Detailed product description, condition, features, etc."
              error={formErrors.description}
            />
            {/* Price & quantity: the single flow enters them here; a choices group enters them
                per item above (each choice has its own price and count); a lot has ONE price. */}
            {listingKind === "single" && (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                <FormField
                  label="Price"
                  name="price"
                  value={formData.price}
                  onChange={(e) => handleFormChange("price", e.target.value)}
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  placeholder="0.00"
                  error={formErrors.price}
                />
                <FormField
                  label="Quantity"
                  name="quantity"
                  value={formData.quantity}
                  onChange={(e) => handleFormChange("quantity", e.target.value)}
                  type="number"
                  min="1"
                  required
                  placeholder="1"
                  error={formErrors.quantity}
                />
              </div>
            )}
            {listingKind === "group" && groupMode === "choices" && (
              <p style={{ fontSize: 13, color: "#6b7280", background: "#f3f4f6", border: "1px solid #e5e7eb", borderRadius: 6, padding: "10px 12px", margin: 0 }}>
                Each item carries its own price and stock count — set them on the items in section 1.
                When one sells, only that item's count drops.
              </p>
            )}
            {listingKind === "group" && groupMode === "lot" && (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
                <FormField
                  label="Lot price (one price for everything)"
                  name="lot_price"
                  value={lotPrice}
                  onChange={(e) => { setLotPrice(e.target.value); touchGroup(); }}
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  placeholder="0.00"
                />
                <div>
                  <label style={{ display: "block", fontSize: 13, fontWeight: 500, color: "#4b5563", marginBottom: 6 }}>
                    Complete lots available
                  </label>
                  <input
                    type="text" readOnly
                    value={groupItems.length ? String(Math.min(...groupItems.map((i) => parseInt(i.quantity, 10) || 0))) : "—"}
                    style={{
                      width: "100%", padding: "9px 12px", border: "1px solid #e5e7eb", borderRadius: 6,
                      fontSize: 14, background: "#f9fafb", color: "#6b7280",
                    }}
                  />
                  <p style={{ fontSize: 12, color: "#6b7280", marginTop: 4 }}>
                    One lot takes one of every item; spare units stay as regular stock.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Classification Section */}
          <div style={{ marginBottom: 32, paddingBottom: 32, borderBottom: "1px solid #e5e7eb" }}>
            <h3 style={{ margin: "0 0 16px", fontSize: 18, fontWeight: 600 }}>3. Classification</h3>
            <SelectField
              label="Condition"
              name="condition"
              value={formData.condition}
              onChange={(e) => handleFormChange("condition", e.target.value)}
              options={CONDITIONS}
              required
              error={formErrors.condition}
            />
            <div style={{ marginBottom: 16 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                <label style={{ fontWeight: 500, fontSize: 14 }}>
                  Category
                  <span style={{ color: "#dc2626" }}>*</span>
                </label>
                <button
                  type="button"
                  onClick={suggestCategory}
                  disabled={categorySearching || !formData.title.trim()}
                  style={{
                    fontSize: 12, color: "#3b82f6", background: "none", border: "none",
                    cursor: "pointer", textDecoration: "underline",
                    opacity: categorySearching || !formData.title.trim() ? 0.5 : 1,
                  }}
                >
                  {categorySearching ? "Searching..." : "Suggest"}
                </button>
              </div>
              <input
                type="text"
                value={formData.category}
                readOnly
                placeholder="Select a category ID or use Suggest button"
                style={{
                  width: "100%", padding: "8px 12px", border: `1px solid ${formErrors.category ? "#dc2626" : "#e5e7eb"}`,
                  borderRadius: 6, fontSize: 14, background: "#f9fafb", color: "#6b7280",
                }}
              />
              {categorySuggestions.length > 0 && (
                <div style={{ marginTop: 8, fontSize: 13 }}>
                  <div style={{ fontWeight: 500, marginBottom: 4, color: "#4b5563" }}>Suggestions:</div>
                  {categorySuggestions.slice(0, 5).map((cat) => (
                    <button
                      key={cat.categoryId}
                      type="button"
                      onClick={() => handleFormChange("category", cat.categoryId)}
                      style={{
                        display: "block", width: "100%", textAlign: "left", padding: "6px 8px",
                        background: "#f3f4f6", border: "1px solid #e5e7eb", borderRadius: 4,
                        fontSize: 13, cursor: "pointer", marginBottom: 4, fontFamily: "inherit",
                      }}
                    >
                      {cat.categoryName} <span style={{ fontSize: 11, color: "#6b7280" }}>({cat.categoryId})</span>
                    </button>
                  ))}
                </div>
              )}
              {formErrors.category && <div style={{ color: "#dc2626", fontSize: 12, marginTop: 4 }}>{formErrors.category}</div>}
            </div>
          </div>

          {/* Images Section */}
          <div style={{ marginBottom: 32, paddingBottom: 32, borderBottom: "1px solid #e5e7eb" }}>
            <h3 style={{ margin: "0 0 16px", fontSize: 18, fontWeight: 600 }}>4. Images</h3>
            {listingKind === "single" && (
              <>
                <label style={{ display: "block", marginBottom: 6, fontWeight: 500, fontSize: 14 }}>Image URLs</label>
                <textarea
                  value={formData.imageUrls}
                  onChange={(e) => handleFormChange("imageUrls", e.target.value)}
                  placeholder="One URL per line. E.g.&#10;https://example.com/image1.jpg&#10;https://example.com/image2.jpg"
                  rows={4}
                  style={{
                    width: "100%", padding: "8px 12px", border: "1px solid #e5e7eb",
                    borderRadius: 6, fontSize: 14, fontFamily: "inherit", resize: "vertical",
                  }}
                />
                <p style={{ fontSize: 12, color: "#6b7280", marginTop: 6 }}>
                  Enter image URLs one per line. eBay supports up to 12 images.
                </p>
              </>
            )}
            {listingKind === "group" && (
              <>
                <p style={{ fontSize: 13, color: "#6b7280", margin: "0 0 10px" }}>
                  {groupMode === "choices"
                    ? "Each choice shows its own photo — these come from the items' inventory photos."
                    : "The lot shows the photos of everything inside it."}
                </p>
                {groupItems.length ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                    {groupItems.filter((i) => i.imageUrl).map((item) => (
                      <div key={item.sku} style={{ width: 84, textAlign: "center" }}>
                        <img
                          src={item.imageUrl} alt={item.title || item.sku}
                          style={{ width: 84, height: 84, objectFit: "cover", border: "1px solid #e5e7eb", borderRadius: 6, background: "#f3f4f6" }}
                        />
                        <div style={{ fontSize: 11, color: "#6b7280", marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {item.title || item.sku}
                        </div>
                      </div>
                    ))}
                    {groupItems.some((i) => !i.imageUrl) && (
                      <div style={{ fontSize: 13, color: "#b45309", background: "#fef3c7", border: "1px solid #fde68a", borderRadius: 6, padding: "8px 10px" }}>
                        ⚠ {groupItems.filter((i) => !i.imageUrl).map((i) => i.sku).join(", ")} {groupItems.filter((i) => !i.imageUrl).length > 1 ? "have" : "has"} no photo — each choice needs one.
                      </div>
                    )}
                  </div>
                ) : (
                  <p style={{ fontSize: 13, color: "#9ca3af" }}>No items yet — add them in section 1.</p>
                )}
              </>
            )}
          </div>

          {/* Policies Notice */}
          <div style={{
            marginBottom: 24, padding: 12, background: "#fef3c7", border: "1px solid #fde68a",
            borderRadius: 6, fontSize: 13, color: "#92400e",
          }}>
            <strong>Policies:</strong> This listing uses your configured eBay policies (fulfillment, payment, return, merchant location).
            Configure these in your eBay account settings if you haven't already.
          </div>

          {/* Submit Section — for a group: Preview first, then one OK button that posts */}
          {listingKind === "group" && (
            <div style={{ marginBottom: 16 }}>
              {groupError && <ErrorAlert message={groupError} />}
              {groupSuccess && (
                <div style={{
                  padding: 12, background: "#f0fdf4", border: "1px solid #86efac", borderRadius: 6,
                  fontSize: 14, color: "#166534", marginBottom: 12,
                }}>
                  <strong>✓ Group listing is live.</strong> {groupSuccess.listingId && (
                    <> <a href={groupSuccess.url || `https://www.ebay.com/itm/${groupSuccess.listingId}`} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>
                      View on eBay
                    </a></>
                  )}
                  <div style={{ fontSize: 13, marginTop: 4 }}>
                    {groupSuccess.linked?.length || 0} item(s) linked to the new listing.
                    {groupSuccess.ended_old_listings?.length ? ` ${groupSuccess.ended_old_listings.length} old listing(s) ended.` : ""}
                  </div>
                  {(groupSuccess.link_errors?.length || groupSuccess.end_failed?.length || groupSuccess.warning) && (
                    <div style={{ fontSize: 13, color: "#92400e", marginTop: 6 }}>
                      ⚠ {groupSuccess.warning || "Some follow-up steps failed — check the server log."}
                    </div>
                  )}
                </div>
              )}

              {groupPreview && (
                <div style={{ border: "1px solid #2563eb", borderRadius: 8, padding: 14, background: "#eff6ff", marginBottom: 12 }}>
                  <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 6 }}>
                    Preview — {groupPreview.plan.mode === "lot"
                      ? `1 lot listing, ${groupPreview.plan.lot?.quantity} lot(s) at $${groupPreview.plan.lot?.price}`
                      : `1 listing with ${groupPreview.plan.item_count} choices`}
                  </div>
                  <div style={{ fontSize: 13, color: "#1f2937", marginBottom: 8 }}>
                    {groupPreview.plan.mode === "choices"
                      ? groupPreview.plan.choices.map((c) => (
                          <div key={c.sku} style={{ display: "flex", gap: 8, alignItems: "center", padding: "3px 0" }}>
                            {c.image_url ? <img src={c.image_url} alt="" style={{ width: 28, height: 28, objectFit: "cover", borderRadius: 4, border: "1px solid #bfdbfe" }} /> : <span style={{ width: 28, textAlign: "center", color: "#93c5fd" }}>·</span>}
                            <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.title} <span style={{ color: "#6b7280" }}>({c.sku})</span></span>
                            <span style={{ fontWeight: 600 }}>${Number(c.price).toFixed(2)}</span>
                            <span style={{ color: "#6b7280" }}>× {c.quantity}</span>
                          </div>
                        ))
                      : (groupPreview.plan.lot?.contents || []).map((c) => (
                          <div key={c.sku} style={{ padding: "3px 0" }}>• {c.sku} × {c.quantity} in the lot</div>
                        ))}
                  </div>
                  {groupPreview.plan.would_end?.length > 0 && (
                    <div style={{ fontSize: 13, color: "#92400e", marginBottom: 8 }}>
                      After posting, these old listings end: {groupPreview.plan.would_end.map((w) => `${w.sku} (${w.listing_id})`).join(", ")}
                    </div>
                  )}
                  <div style={{ fontSize: 13, color: "#1e40af", marginBottom: 10 }}>{groupPreview.note}</div>
                  <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
                    <button
                      type="button" onClick={postGroup} disabled={groupPosting}
                      style={{
                        padding: "10px 22px", background: groupPosting ? "#9ca3af" : "#059669", color: "#fff",
                        border: "none", borderRadius: 6, cursor: groupPosting ? "not-allowed" : "pointer",
                        fontSize: 14, fontWeight: 700,
                      }}
                    >
                      {groupPosting ? "Posting..." : "OK — post this group listing"}
                    </button>
                    <span style={{ fontSize: 12, color: "#6b7280" }}>Nothing is posted until you press OK.</span>
                  </div>
                </div>
              )}
            </div>
          )}

          <div style={{ display: "flex", gap: 12, justifyContent: "space-between" }}>
            <Link href="/channels" style={{
              padding: "10px 16px", background: "#e5e7eb", color: "#1f2937", border: "none",
              borderRadius: 6, cursor: "pointer", fontSize: 14, fontWeight: 500, textDecoration: "none",
              display: "inline-block",
            }}>
              ← Back to Channels
            </Link>
            {listingKind === "single" ? (
              <button
                type="submit"
                disabled={isSubmitting}
                style={{
                  padding: "10px 24px", background: isSubmitting ? "#9ca3af" : "#059669", color: "#fff",
                  border: "none", borderRadius: 6, cursor: isSubmitting ? "not-allowed" : "pointer",
                  fontSize: 14, fontWeight: 600, minWidth: 200,
                }}
              >
                {isSubmitting ? (
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
                    <div style={{
                      width: 14, height: 14, border: "2px solid #fff", borderTopColor: "transparent",
                      borderRadius: "50%", animation: "spin 0.6s linear infinite",
                    }} />
                    Creating...
                  </div>
                ) : (
                  "Create eBay Listing"
                )}
              </button>
            ) : (
              <button
                type="submit"
                disabled={addLoading}
                style={{
                  padding: "10px 24px", background: "#2563eb", color: "#fff",
                  border: "none", borderRadius: 6, cursor: addLoading ? "not-allowed" : "pointer",
                  fontSize: 14, fontWeight: 600, minWidth: 220,
                  opacity: addLoading ? 0.6 : 1,
                }}
              >
                {addLoading ? "Building preview..." : groupPreview ? "Rebuild preview" : "Preview group listing"}
              </button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}
