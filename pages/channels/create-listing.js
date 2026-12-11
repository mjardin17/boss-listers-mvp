import Link from "next/link";
import { useRouter } from "next/router";
import { useCallback, useEffect, useState } from "react";
import { requireSession, authedFetch } from "../../lib/clientAuth";
import VariationBuilder, { BuyingOptions, MarketplaceCapabilityTable } from "../../components/VariationBuilder";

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

// Where a group/variation listing can go, matching lib/marketplaceVariations.js:
// eBay always (it is the master list); Etsy/TikTok Shop/Whatnot carry the options
// natively; the rest get one listing per option.
const GROUP_PLATFORM_OPTIONS = [
  { id: "ebay", label: "eBay (always)", fixed: true },
  { id: "etsy", label: "Etsy" },
  { id: "tiktok-shop", label: "TikTok Shop" },
  { id: "whatnot", label: "Whatnot" },
  { id: "facebook", label: "Facebook" },
  { id: "instagram", label: "Instagram" },
  { id: "amazon", label: "Amazon" },
  { id: "bonanza", label: "Bonanza" },
  { id: "woocommerce", label: "WooCommerce" },
  { id: "depop", label: "Depop" },
];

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
  // Which sites the group/variation goes to. eBay is always in (it is the master list
  // the stock engine counts against); the rest follow lib/marketplaceVariations.js.
  const [groupPlatforms, setGroupPlatforms] = useState(["ebay"]);

  // "List this" prefill + the solo/group suggestion ("works it out on its own").
  const [suggestion, setSuggestion] = useState(null); // {mode, reason, siblings, item}
  const [suggesting, setSuggesting] = useState(false);

  // Variation builder: options, buying options, drafts.
  const [variations, setVariations] = useState([]);
  const [buying, setBuying] = useState({ multiPick: false, bundles: [], lotSwitch: true });
  const [drafts, setDrafts] = useState([]);
  const [activeDraft, setActiveDraft] = useState(""); // parent SKU currently open
  const [draftState, setDraftState] = useState("");   // "Saved …" / errors
  const [savingDraft, setSavingDraft] = useState(false);

  useEffect(() => {
    if (!requireSession()) return;
    setIsReady(true);
  }, []);

  const router = useRouter();

  // ---- "List this" prefill + the solo/group suggestion --------------------
  // Every surface (inventory, card vault, card scanner, item scanner) opens this page
  // with ?sku=… (a saved product) or ?prefill=<base64url json> (photos + name + set +
  // number + condition + price). The form is filled, then the suggestion runs on its
  // own: same set/wave in stock → the group listing is preselected with those exact
  // items; otherwise it stays solo. The seller still checks everything and presses OK.
  const runSuggest = useCallback(async (params) => {
    setSuggesting(true);
    try {
      const qs = new URLSearchParams(
        Object.entries(params).filter(([, v]) => v != null && v !== "")
      ).toString();
      const res = await authedFetch(`/api/listings/suggest?${qs}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) return;
      const s = data.suggestion;
      setSuggestion(s);
      if (s && s.mode === "group" && s.item) {
        const all = [s.item, ...s.siblings];
        setGroupItems(
          all.map((it) => ({
            sku: it.sku,
            title: it.title || "",
            price: it.price != null ? String(it.price) : "",
            quantity: String(it.quantity || 1),
            maxQuantity: Number(it.quantity) || 1,
            imageUrl: it.image_url || "",
          }))
        );
        setListingKind("group");
        setGroupMode("choices");
      }
    } catch {
      /* a failed suggestion never blocks the listing */
    } finally {
      setSuggesting(false);
    }
  }, []);

  const applyProductPrefill = useCallback((product) => {
    setLookupData(product);
    const images = Array.isArray(product.image_urls) && product.image_urls.length
      ? product.image_urls
      : product.image_url
        ? [product.image_url]
        : [];
    setFormData((prev) => ({
      ...prev,
      title: product.title || prev.title,
      description: product.description || prev.description,
      price: product.price != null && Number(product.price) > 0 ? String(product.price) : prev.price,
      quantity: product.quantity != null ? String(product.quantity) : prev.quantity,
      condition: product.condition || prev.condition,
      category: product.ebay_category_id || prev.category,
      imageUrls: images.length ? images.join("\n") : prev.imageUrls,
    }));
  }, []);

  useEffect(() => {
    if (!router.isReady || !isReady) return;
    let cancelled = false;
    (async () => {
      try {
        const { sku: qs, prefill, parent_sku: parentSkuQuery } = router.query;
        if (qs && typeof qs === "string" && qs.startsWith("VAULT-")) {
          // A Card Vault card: the list-this endpoint copies its private photos to the
          // public bucket once and returns the product this listing will use.
          const res = await authedFetch(`/api/card-vault/${encodeURIComponent(qs.slice(6))}/list-this`, { method: "POST" });
          const data = await res.json();
          if (!data.ok) throw new Error(data.error || "Could not prepare this vault card for listing");
          if (cancelled) return;
          setSku(data.product_sku);
          applyProductPrefill(data.prefill);
          if (data.warning) setDraftState(`Note: ${data.warning}`); // reuse the drafts status line
          await runSuggest({ sku: data.product_sku });
        } else if (qs && typeof qs === "string") {
          const res = await authedFetch(`/api/products/${encodeURIComponent(qs)}`);
          const data = await res.json();
          if (!data.ok) throw new Error(data.error || "SKU not found");
          if (cancelled) return;
          setSku(qs);
          applyProductPrefill(data.product);
          if (data.product.ebay_listing_id) {
            setSubmitError("This SKU is already linked to a listing — posting again would create a second one for the same item.");
          }
          await runSuggest({ sku: qs });
        } else if (prefill && typeof prefill === "string") {
          const json = decodeURIComponent(escape(atob(String(prefill).replace(/-/g, "+").replace(/_/g, "/"))));
          const p = JSON.parse(json);
          if (cancelled) return;
          if (p.sku) setSku(String(p.sku));
          setLookupData(p.sku ? null : p);
          setFormData((prev) => ({
            ...prev,
            title: p.title || prev.title,
            description: p.description || prev.description,
            price: p.price != null && Number(p.price) > 0 ? String(p.price) : prev.price,
            quantity: p.quantity != null ? String(p.quantity) : prev.quantity,
            condition: p.condition || prev.condition,
            category: p.ebay_category_id || prev.category,
            imageUrls: Array.isArray(p.image_urls) && p.image_urls.length ? p.image_urls.join("\n") : prev.imageUrls,
          }));
          if (p.sku) await runSuggest({ sku: p.sku });
          else await runSuggest({ title: p.title, category: p.category, set: p.set });
        } else if (parentSkuQuery && typeof parentSkuQuery === "string") {
          // A pile of items opened as one variation draft. Same reopen the builder already uses.
          const res = await authedFetch(`/api/listings/variation-drafts?parent_sku=${encodeURIComponent(parentSkuQuery)}`);
          const data = await res.json().catch(() => ({}));
          if (!res.ok || !data.ok) throw new Error(data.error || "Could not open that variation draft");
          if (cancelled) return;
          const d = data.draft;
          setActiveDraft(d.parent.sku);
          setListingKind("variation");
          setFormData((prev) => ({
            ...prev,
            title: d.parent.title || "",
            description: d.parent.description || "",
            condition: d.parent.condition || "",
            category: d.parent.category_id || prev.category,
            imageUrls: (d.parent.image_urls || []).join("\n") || prev.imageUrls,
          }));
          setBuying(d.buying || { multiPick: false, bundles: [], lotSwitch: true });
          setVariations((d.variations || []).map((v, i) => ({
            key: `${v.sku}-${i}`,
            sku: v.sku, name: v.name, price: v.price, quantity: String(v.quantity),
            image_urls: v.image_urls || [], condition: v.condition || "", description: v.description || "",
            attributes: v.attributes || {}, active: v.active !== false,
          })));
          setDraftState(`Opened variation draft ${d.parent.sku}. Nothing is live until you press OK.`);
        }
        // Drafts list for the variation builder's "reopen".
        const draftsRes = await authedFetch("/api/listings/variation-drafts");
        const draftsData = await draftsRes.json().catch(() => ({}));
        if (!cancelled && draftsRes.ok && draftsData.ok) setDrafts(draftsData.drafts || []);
      } catch (err) {
        if (!cancelled) setSubmitError(err.message || "Could not prefill the listing");
      }
    })();
    return () => { cancelled = true; };
  }, [router.isReady, isReady, applyProductPrefill, runSuggest]);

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

  // The exact request the preview showed — OK re-sends THIS (with dryRun:false), so what
  // was checked is what posts.
  const [lastPayload, setLastPayload] = useState(null);

  /** Saves the variation draft (real products rows) and returns {parent_sku, options}. */
  const saveVariationDraft = useCallback(async () => {
    const parent = {
      sku: activeDraft || undefined,
      title: formData.title.trim(),
      description: formData.description.trim(),
      condition: formData.condition,
      category_id: formData.category || null,
      category: null,
    };
    const res = await authedFetch("/api/listings/variation-drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        parent,
        variations: variations.map((v) => ({
          sku: v.sku || undefined,
          name: v.name,
          price: v.price,
          quantity: v.quantity,
          image_urls: v.image_urls || [],
          condition: v.condition || null,
          description: v.description || null,
          attributes: v.attributes || {},
          active: v.active !== false,
        })),
        buying,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(data.error || "Could not save the draft");
    setActiveDraft(data.parent_sku);
    // Re-read the saved rows so generated SKUs land in the builder before publishing.
    const reload = await authedFetch(`/api/listings/variation-drafts?parent_sku=${encodeURIComponent(data.parent_sku)}`);
    const reloadData = await reload.json().catch(() => ({}));
    if (reload.ok && reloadData.ok) {
      setVariations((reloadData.draft.variations || []).map((v, i) => ({
        key: `${v.sku}-${i}`,
        sku: v.sku, name: v.name, price: v.price, quantity: String(v.quantity),
        image_urls: v.image_urls || [], condition: v.condition || "", description: v.description || "",
        attributes: v.attributes || {}, active: v.active !== false,
      })));
    }
    return data;
  }, [activeDraft, formData, variations, buying]);

  /** Client check of the option rows before a preview (the server checks stock too). */
  const validateVariationClient = useCallback(() => {
    const errors = [];
    if (!formData.title.trim()) errors.push("Title is required");
    if (!formData.description.trim()) errors.push("Description is required");
    if (!formData.condition) errors.push("Condition is required");
    if (!formData.category) errors.push("Category is required (use Suggest)");
    const active = variations.filter((v) => v.active !== false);
    if (variations.length < 2) errors.push("Add at least 2 options");
    if (active.length < 2) errors.push("At least 2 options must be switched on");
    const names = new Set();
    const skus = new Set();
    variations.forEach((v, i) => {
      const where = `option ${i + 1}`;
      if (!v.name.trim()) errors.push(`${where}: needs a name`);
      else if (names.has(v.name.trim())) errors.push(`${where}: name used twice`);
      else names.add(v.name.trim());
      if (v.sku && skus.has(v.sku.trim())) errors.push(`${where}: SKU used twice`);
      else if (v.sku) skus.add(v.sku.trim());
      if (!(Number(v.price) > 0)) errors.push(`${where} (${v.name || "unnamed"}): needs a price greater than 0`);
      const q = parseInt(v.quantity, 10);
      if (!(q >= 0)) errors.push(`${where}: quantity must be 0 or more`);
      else if (v.active !== false && q < 1) errors.push(`${where} (${v.name || "unnamed"}): switch it off or add stock — an option with 0 cannot go live`);
      if (v.active !== false && !(v.image_urls || []).some((u) => /^https?:\/\//.test(u))) {
        errors.push(`${where} (${v.name || "unnamed"}): needs a photo`);
      }
    });
    return errors;
  }, [formData, variations]);

  /** The group-route payload for the variation listing (one parent, one option each). */
  const buildVariationPayload = useCallback((parentSku) => ({
    mode: "choices",
    parent_sku: parentSku,
    title: formData.title.trim(),
    description: formData.description.trim(),
    condition: formData.condition,
    category_id: formData.category,
    items: variations
      .filter((v) => v.active !== false)
      .map((v) => ({
        sku: v.sku,
        title: v.name,
        price: parseFloat(v.price),
        quantity: parseInt(v.quantity, 10),
        image_url: (v.image_urls || []).find((u) => /^https?:\/\//.test(u)) || "",
      })),
  }), [formData, variations]);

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
      const payload = { group: buildGroupPayload(), policies, dryRun: true, platforms: groupPlatforms };
      const res = await authedFetch("/api/channels/ebay/create-listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await res.json();
      if (!result.ok) {
        setGroupError(result.error || "Preview failed");
        setGroupPreview(null);
        return;
      }
      setLastPayload(payload);
      setGroupPreview(result);
    } catch (err) {
      setGroupError(err.message);
      setGroupPreview(null);
    } finally {
      setAddLoading(false);
    }
  }, [groupMode, groupItems, lotPrice, formData, policies, groupPlatforms]);

  /** Variation preview: saves the draft first (the options must be real inventory rows),
   * then dry-runs the exact publish request. Still zero posts. */
  const previewVariation = useCallback(async () => {
    setGroupError("");
    setGroupSuccess(null);
    setDraftState("");
    const errors = validateVariationClient();
    if (errors.length) {
      setGroupError(errors.join("; "));
      return;
    }
    setAddLoading(true);
    try {
      const saved = await saveVariationDraft();
      const payload = { group: buildVariationPayload(saved.parent_sku), policies, dryRun: true, platforms: groupPlatforms };
      const res = await authedFetch("/api/channels/ebay/create-listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await res.json();
      if (!result.ok) {
        setGroupError(result.error || "Preview failed");
        setGroupPreview(null);
        return;
      }
      setLastPayload(payload);
      setGroupPreview(result);
      setDraftState(`Draft ${saved.parent_sku} saved with ${saved.options} option(s).`);
    } catch (err) {
      setGroupError(err.message);
      setGroupPreview(null);
    } finally {
      setAddLoading(false);
    }
  }, [formData, variations, buying, policies, saveVariationDraft, buildVariationPayload, groupPlatforms]);

  // The ONLY call that can post: everything else is preview. Nothing goes to eBay without
  // this press, and the server still demands dryRun:false + confirm "PUBLISH_LIVE".
  const postGroup = useCallback(async () => {
    if (!groupPreview || !lastPayload) return;
    setGroupError("");
    setGroupSuccess(null);
    setGroupPosting(true);
    try {
      const res = await authedFetch("/api/channels/ebay/create-listing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...lastPayload, dryRun: false, confirm: "PUBLISH_LIVE" }),
      });
      const result = await res.json();
      if (!result.ok || !result.published) {
        setGroupError(result.error || "Posting failed");
        return;
      }
      setGroupSuccess(result);
      setGroupPreview(null);
      setLastPayload(null);
      setGroupItems([]);
      setLotPrice("");
      setAddSku("");
      if (listingKind === "variation") {
        setVariations([]);
        setActiveDraft("");
        setBuying({ multiPick: false, bundles: [], lotSwitch: true });
        setDraftState("Published — the draft is now live.");
        const list = await authedFetch("/api/listings/variation-drafts");
        const listData = await list.json().catch(() => ({}));
        if (list.ok && listData.ok) setDrafts(listData.drafts || []);
      }
      setFormData((prev) => ({ ...prev, title: "", description: "" }));
    } catch (err) {
      setGroupError(err.message);
    } finally {
      setGroupPosting(false);
    }
  }, [groupPreview, lastPayload, listingKind]);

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

    // Group and variation listings have their own validation, preview and OK button —
    // never this path.
    if (listingKind === "group") {
      await previewGroup();
      return;
    }
    if (listingKind === "variation") {
      await previewVariation();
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
                {[
                  { id: "single", label: "Regular" },
                  { id: "group", label: "Group" },
                  { id: "variation", label: "Variation" },
                ].map((k, i) => (
                  <button
                    key={k.id}
                    type="button" onClick={() => switchKind(k.id)} aria-pressed={listingKind === k.id}
                    style={{
                      padding: "7px 14px", fontSize: 13, fontWeight: 600, border: "none",
                      borderLeft: i ? "1px solid #d1d5db" : "none", cursor: "pointer",
                      background: listingKind === k.id ? "#2563eb" : "#fff",
                      color: listingKind === k.id ? "#fff" : "#4b5563",
                    }}
                  >
                    {k.label}
                  </button>
                ))}
              </div>
            </div>
            <p style={{ fontSize: 13, color: "#6b7280", margin: "0 0 16px" }}>
              {listingKind === "group"
                ? "Several items from one set become ONE eBay listing: each item is picked by the buyer (its own photo, price and count), or everything sells together as one lot."
                : listingKind === "variation"
                  ? "ONE parent listing with buyer-selectable options — each option its own photo, price and stock (Body Lotion, Body Wash, … or a whole Transformers wave)."
                  : "One product, one listing — look it up by SKU to auto-fill the details."}
            </p>

            {/* The suggestion: worked out on its own from real stock — same set/wave in
                stock means one group listing; otherwise it stays solo. */}
            {suggestion && suggestion.mode === "group" && (
              <div style={{ padding: 12, background: "#eff6ff", border: "1px solid #93c5fd", borderRadius: 8, marginBottom: 16 }}>
                <div style={{ fontSize: 13, color: "#1e40af", fontWeight: 600, marginBottom: 6 }}>
                  Suggested: one group listing — {suggestion.reason}
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
                  {[suggestion.item, ...(suggestion.siblings || [])].filter(Boolean).map((it) => (
                    <span key={it.sku} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "4px 8px", background: "#fff", border: "1px solid #bfdbfe", borderRadius: 999, fontSize: 12 }}>
                      {it.image_url ? <img src={it.image_url} alt="" style={{ width: 18, height: 18, borderRadius: 999, objectFit: "cover" }} /> : null}
                      {it.title || it.sku} · {it.quantity} in stock
                    </span>
                  ))}
                </div>
                <div style={{ display: "flex", gap: 8 }}>
                  {listingKind !== "group" && (
                    <button
                      type="button"
                      onClick={() => {
                        const all = [suggestion.item, ...suggestion.siblings].filter(Boolean);
                        setGroupItems(all.map((it) => ({
                          sku: it.sku, title: it.title || "", price: it.price != null ? String(it.price) : "",
                          quantity: String(it.quantity || 1), maxQuantity: Number(it.quantity) || 1, imageUrl: it.image_url || "",
                        })));
                        setListingKind("group");
                        setGroupMode("choices");
                        touchGroup();
                      }}
                      style={{ padding: "6px 12px", background: "#2563eb", color: "#fff", border: "none", borderRadius: 6, cursor: "pointer", fontSize: 13, fontWeight: 600 }}
                    >
                      Use these {1 + (suggestion.siblings || []).length} items
                    </button>
                  )}
                  {listingKind === "group" && (
                    <button
                      type="button"
                      onClick={() => { switchKind("single"); }}
                      style={{ padding: "6px 12px", background: "#fff", border: "1px solid #d1d5db", borderRadius: 6, cursor: "pointer", fontSize: 13 }}
                    >
                      List solo instead
                    </button>
                  )}
                  <span style={{ fontSize: 12, color: "#6b7280", alignSelf: "center" }}>
                    You can switch between Regular, Group and Variation any time before OK.
                  </span>
                </div>
              </div>
            )}
            {suggestion && suggestion.mode === "solo" && (listingKind === "single" || listingKind === "variation") && (
              <p style={{ fontSize: 12, color: "#6b7280", margin: "0 0 12px" }}>
                Checked your stock: {suggestion.reason} — listing solo.
              </p>
            )}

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

          {/* Variation builder (listing type = Variation) */}
          {listingKind === "variation" && (
            <>
              {/* Drafts: save, reopen, delete — the options are real inventory rows. */}
              <div style={{ marginBottom: 20, padding: 12, background: "#f9fafb", border: "1px solid #e5e7eb", borderRadius: 8 }}>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                  <button
                    type="button"
                    onClick={async () => {
                      setSavingDraft(true);
                      setDraftState("");
                      try {
                        const saved = await saveVariationDraft();
                        setDraftState(`Saved draft ${saved.parent_sku} — ${saved.options} option(s). Reopen it any time from the list.`);
                        const res = await authedFetch("/api/listings/variation-drafts");
                        const data = await res.json().catch(() => ({}));
                        if (res.ok && data.ok) setDrafts(data.drafts || []);
                      } catch (err) {
                        setDraftState(err.message);
                      } finally {
                        setSavingDraft(false);
                      }
                    }}
                    disabled={savingDraft || !variations.length}
                    style={{
                      padding: "8px 14px", background: "#fff", border: "1px solid #d1d5db", borderRadius: 6,
                      cursor: savingDraft || !variations.length ? "not-allowed" : "pointer",
                      fontSize: 13, fontWeight: 600, opacity: savingDraft || !variations.length ? 0.5 : 1,
                    }}
                  >
                    {savingDraft ? "Saving…" : activeDraft ? "Save draft" : "Save as draft"}
                  </button>
                  <select
                    value=""
                    onChange={async (e) => {
                      const parentSku = e.target.value;
                      if (!parentSku) return;
                      setDraftState("");
                      try {
                        const res = await authedFetch(`/api/listings/variation-drafts?parent_sku=${encodeURIComponent(parentSku)}`);
                        const data = await res.json().catch(() => ({}));
                        if (!res.ok || !data.ok) throw new Error(data.error || "Could not open that draft");
                        const d = data.draft;
                        setActiveDraft(d.parent.sku);
                        setListingKind("variation");
                        setFormData((prev) => ({
                          ...prev,
                          title: d.parent.title || "",
                          description: d.parent.description || "",
                          condition: d.parent.condition || "",
                          category: d.parent.category_id || prev.category,
                          imageUrls: (d.parent.image_urls || []).join("\n") || prev.imageUrls,
                        }));
                        setBuying(d.buying || { multiPick: false, bundles: [], lotSwitch: true });
                        setVariations((d.variations || []).map((v, i) => ({
                          key: `${v.sku}-${i}`,
                          sku: v.sku, name: v.name, price: v.price, quantity: String(v.quantity),
                          image_urls: v.image_urls || [], condition: v.condition || "", description: v.description || "",
                          attributes: v.attributes || {}, active: v.active !== false,
                        })));
                        setGroupPreview(null);
                        setDraftState(`Opened draft ${d.parent.sku}.`);
                      } catch (err) {
                        setDraftState(err.message);
                      }
                    }}
                    style={{ padding: "8px 10px", border: "1px solid #d1d5db", borderRadius: 6, fontSize: 13, background: "#fff", maxWidth: 260 }}
                  >
                    <option value="">Reopen a draft…</option>
                    {drafts.filter((d) => d.kind === "variation").map((d) => (
                      <option key={d.parent_sku} value={d.parent_sku}>{d.title || d.parent_sku} ({d.parent_sku})</option>
                    ))}
                  </select>
                  {activeDraft && (
                    <button
                      type="button"
                      onClick={async () => {
                        if (!window.confirm(`Delete draft ${activeDraft}? Nothing is posted anywhere.`)) return;
                        try {
                          const res = await authedFetch(`/api/listings/variation-drafts?parent_sku=${encodeURIComponent(activeDraft)}`, { method: "DELETE" });
                          const data = await res.json().catch(() => ({}));
                          if (!res.ok || !data.ok) throw new Error(data.error || "Delete failed");
                          setActiveDraft("");
                          setVariations([]);
                          setGroupPreview(null);
                          setDraftState("Draft deleted.");
                          const list = await authedFetch("/api/listings/variation-drafts");
                          const listData = await list.json().catch(() => ({}));
                          if (list.ok && listData.ok) setDrafts(listData.drafts || []);
                        } catch (err) {
                          setDraftState(err.message);
                        }
                      }}
                      style={{ padding: "8px 12px", background: "#fff", border: "1px solid #fecaca", color: "#b91c1c", borderRadius: 6, cursor: "pointer", fontSize: 13 }}
                    >
                      Delete draft
                    </button>
                  )}
                  {activeDraft && <span style={{ fontSize: 12, color: "#6b7280" }}>Open: {activeDraft}</span>}
                </div>
                {draftState && <div style={{ fontSize: 12, color: "#4b5563", marginTop: 6 }}>{draftState}</div>}
              </div>

              <VariationBuilder
                variations={variations}
                onChange={(next) => { setVariations(next); touchGroup(); }}
                parentSkuHint={activeDraft || undefined}
              />
              <BuyingOptions
                buying={buying}
                onChange={(next) => { setBuying(next); touchGroup(); }}
                onSwitchToLot={() => {
                  const active = variations.filter((v) => v.active !== false);
                  if (active.length < 2) { setGroupError("Add at least 2 options before switching to a lot."); return; }
                  setGroupItems(active.map((v) => ({
                    sku: v.sku || "",
                    title: v.name || v.sku || "",
                    price: v.price || "",
                    quantity: v.quantity || "1",
                    maxQuantity: Number.MAX_SAFE_INTEGER,
                    imageUrl: (v.image_urls && v.image_urls[0]) || "",
                  })));
                  setLotPrice(active.reduce((sum, v) => sum + (Number(v.price) || 0), 0).toFixed(2));
                  setListingKind("group");
                  setGroupMode("lot");
                  touchGroup();
                }}
              />
            </>
          )}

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
            {listingKind === "variation" && (
              <p style={{ fontSize: 13, color: "#6b7280", background: "#f3f4f6", border: "1px solid #e5e7eb", borderRadius: 6, padding: "10px 12px", margin: 0 }}>
                The parent has no price of its own — each option below carries its own price and stock
                (they do not have to match). The listing shows from the lowest option price.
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
            {listingKind === "variation" && (
              <>
                <p style={{ fontSize: 13, color: "#6b7280", margin: "0 0 10px" }}>
                  Each option shows its own photo — uploaded on the option rows above.
                </p>
                {variations.filter((v) => (v.image_urls || []).length) ? (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                    {variations.filter((v) => (v.image_urls || []).length).map((v) => (
                      <div key={v.key} style={{ width: 84, textAlign: "center" }}>
                        <img
                          src={v.image_urls[0]} alt={v.name || v.sku}
                          style={{ width: 84, height: 84, objectFit: "cover", border: "1px solid #e5e7eb", borderRadius: 6, background: "#f3f4f6" }}
                        />
                        <div style={{ fontSize: 11, color: "#6b7280", marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {v.name || v.sku}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p style={{ fontSize: 13, color: "#9ca3af" }}>No option photos yet — add them on the option rows.</p>
                )}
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

          {/* Submit Section — for a group or variation: Preview first, then one OK button that posts */}
          {(listingKind === "group" || listingKind === "variation") && (
            <div style={{ marginBottom: 16 }}>
              {groupError && <ErrorAlert message={groupError} />}

              {/* Which sites take this listing — picked before the preview, sent with it */}
              <div style={{ marginBottom: 12, padding: 10, border: "1px solid #e5e7eb", borderRadius: 6, background: "#f9fafb" }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Post this listing to:</div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: "6px 14px" }}>
                  {GROUP_PLATFORM_OPTIONS.map((opt) => (
                    <label
                      key={opt.id}
                      style={{
                        fontSize: 13, display: "flex", gap: 5, alignItems: "center",
                        cursor: opt.fixed ? "default" : "pointer", opacity: opt.fixed ? 0.75 : 1,
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={opt.fixed || groupPlatforms.includes(opt.id)}
                        disabled={opt.fixed}
                        onChange={() => {
                          setGroupPreview(null); // a changed target invalidates the preview
                          setGroupPlatforms((prev) =>
                            opt.fixed ? prev : prev.includes(opt.id) ? prev.filter((p) => p !== opt.id) : [...prev, opt.id],
                          );
                        }}
                      />
                      {opt.label}
                    </label>
                  ))}
                </div>
                <div style={{ fontSize: 12, color: "#6b7280", marginTop: 6 }}>
                  Etsy, TikTok Shop and Whatnot get ONE listing with the options; Facebook, Instagram, Amazon,
                  Bonanza, WooCommerce and Depop get one listing per option. Nothing posts until you press OK.
                </div>
              </div>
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
                  {groupSuccess.platforms && (
                    <div style={{ fontSize: 13, marginTop: 6 }}>
                      {Object.entries(groupSuccess.platforms).map(([platform, r]) => (
                        <div key={platform}>
                          {GROUP_PLATFORM_OPTIONS.find((o) => o.id === platform)?.label || platform}:{" "}
                          {r.success
                            ? `posted${r.listingId ? ` (id ${r.listingId})` : ""}${r.mode ? ` — ${r.mode === "native" ? "one listing with the options" : "one listing per option"}` : ""}`
                            : (r.error || "not posted")}
                        </div>
                      ))}
                    </div>
                  )}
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
                      : listingKind === "variation"
                        ? `1 parent listing with ${groupPreview.plan.item_count} buyer-selectable options`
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
                  {groupPreview.platforms && (
                    <div style={{ fontSize: 13, marginBottom: 8, padding: "6px 8px", background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 6 }}>
                      {Object.entries(groupPreview.platforms).map(([platform, r]) => (
                        <div key={platform} style={{ padding: "2px 0" }}>
                          <strong>{GROUP_PLATFORM_OPTIONS.find((o) => o.id === platform)?.label || platform}:</strong>{" "}
                          {r.dryRun
                            ? (r.note || "dry run — nothing was posted")
                            : r.success
                              ? `posted${r.listingId ? ` (id ${r.listingId})` : ""}`
                              : (r.error || "not posted")}
                          {r.mode ? ` — ${r.mode === "native" ? "one listing with the options" : "one listing per option"}` : ""}
                          {Array.isArray(r.options) && (
                            <span> ({r.options.length} option listing(s): {r.options.map((o) => `${o.sku}${o.success ? " ✓" : o.dryRun ? " ·dry" : " ✗"}`).join(", ")})</span>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  <div style={{ fontSize: 13, color: "#1e40af", marginBottom: 10 }}>{groupPreview.note}</div>
                  {listingKind === "variation" && <MarketplaceCapabilityTable buying={buying} />}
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
              <div style={{ display: "flex", gap: 10 }}>
                <button
                  type="button"
                  disabled={savingDraft || !variations.length}
                  onClick={async () => {
                    setSavingDraft(true);
                    setDraftState("");
                    try {
                      const saved = await saveVariationDraft();
                      setDraftState(`Saved draft ${saved.parent_sku} — ${saved.options} option(s).`);
                      const res = await authedFetch("/api/listings/variation-drafts");
                      const data = await res.json().catch(() => ({}));
                      if (res.ok && data.ok) setDrafts(data.drafts || []);
                    } catch (err) {
                      setDraftState(err.message);
                    } finally {
                      setSavingDraft(false);
                    }
                  }}
                  style={{
                    padding: "10px 18px", background: "#fff", color: "#1f2937",
                    border: "1px solid #d1d5db", borderRadius: 6,
                    cursor: savingDraft || !variations.length ? "not-allowed" : "pointer",
                    fontSize: 14, fontWeight: 600, opacity: savingDraft || !variations.length ? 0.5 : 1,
                  }}
                >
                  {savingDraft ? "Saving…" : "Save draft"}
                </button>
                <button
                  type="submit"
                  disabled={addLoading}
                  style={{
                    padding: "10px 24px", background: "#2563eb", color: "#fff",
                    border: "none", borderRadius: 6, cursor: addLoading ? "not-allowed" : "pointer",
                    fontSize: 14, fontWeight: 600, minWidth: 230,
                    opacity: addLoading ? 0.6 : 1,
                  }}
                >
                  {addLoading ? "Saving draft & previewing..." : groupPreview ? "Rebuild preview" : "Preview variation listing"}
                </button>
              </div>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}
