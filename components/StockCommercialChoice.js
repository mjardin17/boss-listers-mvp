"use client";

// components/StockCommercialChoice.js
// The one-button choice for JOB-STOCK-COMMERCIALS steps 3-4. Every existing
// "Make video" button (stock page rows, grouped drafts, Card Brain batch)
// opens this dialog instead of creating a draft directly:
//   1. "Just this item"   — the current video maker, unchanged.
//   2. "Stock commercial" — drop the real photo(s) into a reusable generic
//      category background (category preselected from the item, background
//      picker inside). Tick 3-6 items of one category for ONE roundup
//      commercial ("This week's drop"); tick 1 for a single-item commercial.
// No other buttons are added anywhere; this dialog only appears after
// Joshua clicks an existing Make video button (or ticks stock items, which
// only ever happens by his own ticking — never automatically).

import { useEffect, useMemo, useState } from "react";
import { authedFetch } from "../lib/clientAuth";
import stockCommercials from "../lib/stockCommercials";

const {
  CATEGORIES,
  CATEGORY_IDS,
  BACKGROUNDS,
  BANNER_TEXT_MAX,
  BANNER_CONTACT_MAX,
  DEFAULT_BANNER_TEXTS,
  detectCategory,
  defaultBackgroundForCategory,
  normalizeBannerSettings,
} = stockCommercials;

const BANNER_CHOICES = [
  { id: "off", label: "Off" },
  { id: "start-end", label: "Start and end" },
  { id: "whole", label: "Whole video" },
];

const overlayStyle = {
  position: "fixed",
  inset: 0,
  background: "rgba(5,8,14,0.78)",
  zIndex: 1200,
  overflowY: "auto",
  padding: 16,
};
const panelStyle = {
  maxWidth: 580,
  margin: "4vh auto",
  background: "#151e2d",
  color: "#f1e9d6",
  border: "1px solid #33425a",
  borderRadius: 14,
  padding: 20,
  fontFamily: "system-ui,-apple-system,'Segoe UI',sans-serif",
};
const optionStyle = (active) => ({
  display: "block",
  width: "100%",
  textAlign: "left",
  cursor: "pointer",
  padding: "12px 14px",
  borderRadius: 12,
  border: active ? "2px solid #e0a84a" : "1px solid #33425a",
  background: active ? "#182235" : "#0c121c",
  color: "#f1e9d6",
  marginBottom: 10,
});
const selectStyle = {
  width: "100%",
  padding: "8px 10px",
  borderRadius: 8,
  border: "1px solid #33425a",
  background: "#0c121c",
  color: "#f1e9d6",
  font: "inherit",
};
const btnStyle = (primary) => ({
  all: "unset",
  cursor: "pointer",
  padding: "9px 16px",
  borderRadius: 8,
  fontSize: 14,
  fontWeight: 700,
  textAlign: "center",
  background: primary ? "#e0a84a" : "transparent",
  color: primary ? "#1b1407" : "#c9d2e0",
  border: primary ? "1px solid #e0a84a" : "1px solid #33425a",
});
const bgCardStyle = (active) => ({
  display: "flex",
  gap: 12,
  alignItems: "center",
  width: "100%",
  textAlign: "left",
  cursor: "pointer",
  padding: 8,
  borderRadius: 10,
  border: active ? "2px solid #e0a84a" : "1px solid #33425a",
  background: active ? "#182235" : "#0c121c",
  color: "#f1e9d6",
  marginBottom: 8,
});

function itemCategory(item) {
  return detectCategory(item) || "other";
}

function itemHasPhoto(item) {
  return Boolean(item && (item.imageUrl || item.photoUrl || item.image_url || item.frontImage));
}

/**
 * Props:
 *  items: draft-ready item objects (the same shape POST /api/video-drafts takes)
 *  onJustItems(tickedItems) -> Promise<void>   (current behaviour)
 *  onStockCommercial({ items, backgroundId, category, mode, bannerMode }) -> Promise<void>
 *  onClose()
 */
export default function StockCommercialChoice({ items = [], onJustItems, onStockCommercial, onClose }) {
  const [mode, setMode] = useState("just");
  const [category, setCategory] = useState(() => (items[0] ? itemCategory(items[0]) : "other"));
  const [backgroundId, setBackgroundId] = useState(() => {
    const d = defaultBackgroundForCategory(items[0] ? itemCategory(items[0]) : "other");
    return d ? d.id : "";
  });
  const [backgrounds, setBackgrounds] = useState(null);
  const [ticked, setTicked] = useState(() => new Set(items.map((_, i) => i)));
  const [banner, setBanner] = useState(() => normalizeBannerSettings());
  const [bannerState, setBannerState] = useState("loading"); // loading | saved | dirty | failed
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    authedFetch("/api/stock-commercials")
      .then((r) => r.json())
      .then((j) => {
        if (!alive) return;
        if (j && j.ok && j.banner) {
          setBanner(j.banner);
          setBannerState("saved");
        } else setBannerState("failed");
        if (j && j.ok && Array.isArray(j.backgrounds)) setBackgrounds(j.backgrounds);
        else setBackgrounds(BACKGROUNDS.map((b) => ({ ...b, rendered: false, preview: null })));
      })
      .catch(() => {
        if (!alive) return;
        setBannerState("failed");
        setBackgrounds(BACKGROUNDS.map((b) => ({ ...b, rendered: false, preview: null })));
      });
    return () => {
      alive = false;
    };
  }, []);

  const categoryBackgrounds = useMemo(
    () => (backgrounds || []).filter((b) => b.category === category),
    [backgrounds, category]
  );

  useEffect(() => {
    if (!categoryBackgrounds.length) return;
    if (!categoryBackgrounds.some((b) => b.id === backgroundId)) {
      const preferred = categoryBackgrounds.find((b) => b.rendered) || categoryBackgrounds[0];
      setBackgroundId(preferred.id);
    }
  }, [categoryBackgrounds, backgroundId]);

  const tickedItems = useMemo(() => items.filter((_, i) => ticked.has(i)), [items, ticked]);
  const tickedCategories = useMemo(() => [...new Set(tickedItems.map(itemCategory))], [tickedItems]);

  const stockProblem = useMemo(() => {
    if (mode !== "stock") return "";
    if (tickedItems.length === 0) return "Tick at least one item.";
    if (tickedItems.some((it) => !itemHasPhoto(it))) return "A stock commercial needs the real photo on every ticked item. Items without a photo are unticked below.";
    if (tickedCategories.length > 1) return "Tick items from one category for a stock commercial.";
    if (tickedItems.length !== 1 && (tickedItems.length < 3 || tickedItems.length > 6)) {
      return "For a stock commercial tick 1 item, or 3 to 6 items of one category for a roundup.";
    }
    if (tickedCategories[0] && tickedCategories[0] !== category) {
      return `These items are ${CATEGORIES[tickedCategories[0]]?.label || tickedCategories[0]}. Change the category above or untick them.`;
    }
    if (!backgroundId) return "Pick a background.";
    return "";
  }, [mode, tickedItems, tickedCategories, category, backgroundId]);

  const stockMode = tickedItems.length > 1 ? "roundup" : "single";
  const justLabel = tickedItems.length === 1 ? "Just this item" : "Just these items";

  function toggleTick(index, item) {
    setError("");
    setTicked((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
    // Keep the preselected category aligned with a lone ticked item's category.
    if (!ticked.has(index) && items.length > 1) {
      const others = items.filter((_, i) => i !== index && ticked.has(i));
      if (others.length === 0) setCategory(itemCategory(item));
    }
  }

  function editBanner(change) {
    setError("");
    setBanner((prev) => ({ ...prev, ...change }));
    setBannerState("dirty");
  }

  async function saveBanner() {
    const res = await authedFetch("/api/stock-commercials", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ banner }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || "Could not save the banner settings.");
    setBanner(data.banner);
    setBannerState("saved");
  }

  async function onSaveBanner() {
    setError("");
    setBusy(true);
    try {
      await saveBanner();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save the banner settings.");
    } finally {
      setBusy(false);
    }
  }

  async function create() {
    setError("");
    if (mode === "stock" && stockProblem) {
      setError(stockProblem);
      return;
    }
    if (tickedItems.length === 0) {
      setError("Tick at least one item.");
      return;
    }
    setBusy(true);
    try {
      if (mode === "stock") {
        // The draft reads the words and contact line from the saved settings.
        if (bannerState === "dirty") await saveBanner();
        await onStockCommercial({ items: tickedItems, backgroundId, category, mode: stockMode, bannerMode: banner.mode });
      } else {
        await onJustItems(tickedItems);
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the video draft.");
    } finally {
      setBusy(false);
    }
  }

  const showChecklist = items.length > 1;
  // Wait for the saved banner choice, or a stock commercial could miss it.
  const createBlocked = busy || tickedItems.length === 0 || (mode === "stock" && bannerState === "loading");

  return (
    <div style={overlayStyle} role="dialog" aria-modal="true" aria-label="Make video" onClick={() => !busy && onClose()}>
      <div style={panelStyle} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "baseline" }}>
          <h3 style={{ margin: 0, fontSize: 18 }}>Make video</h3>
          <button type="button" style={btnStyle(false)} disabled={busy} onClick={onClose}>
            Close
          </button>
        </div>
        <p style={{ fontSize: 13, color: "#8e9db3", margin: "8px 0 14px" }}>
          Two ways to make a video draft. Either way it waits for your Approve in Video Drafts — nothing posts by itself.
        </p>

        <div role="radiogroup" aria-label="Video type">
          <button type="button" role="radio" aria-checked={mode === "just"} style={optionStyle(mode === "just")} onClick={() => setMode("just")}>
            <b style={{ display: "block", fontSize: 15 }}>{justLabel}</b>
            <span style={{ fontSize: 13, color: "#8e9db3" }}>The current video maker, exactly as before.</span>
          </button>
          <button type="button" role="radio" aria-checked={mode === "stock"} style={optionStyle(mode === "stock")} onClick={() => setMode("stock")}>
            <b style={{ display: "block", fontSize: 15 }}>Stock commercial</b>
            <span style={{ fontSize: 13, color: "#8e9db3" }}>
              Your real photo dropped into a ready-made category background, rendered once and reused for every item.
            </span>
          </button>
        </div>

        {mode === "stock" && (
          <div style={{ marginTop: 6 }}>
            <label style={{ display: "grid", gap: 6, fontSize: 13, fontWeight: 700, marginBottom: 12 }}>
              Category
              <select style={selectStyle} value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Stock commercial category">
                {CATEGORY_IDS.map((id) => (
                  <option key={id} value={id}>
                    {CATEGORIES[id].label}
                  </option>
                ))}
              </select>
            </label>

            <p style={{ fontSize: 13, fontWeight: 700, margin: "0 0 8px" }}>Background</p>
            {!backgrounds && <p style={{ fontSize: 13, color: "#8e9db3" }}>Loading backgrounds…</p>}
            {backgrounds &&
              categoryBackgrounds.map((bg) => (
                <button
                  key={bg.id}
                  type="button"
                  style={bgCardStyle(backgroundId === bg.id)}
                  onClick={() => setBackgroundId(bg.id)}
                  aria-pressed={backgroundId === bg.id}
                >
                  {bg.preview ? (
                    <img src={bg.preview} alt="" style={{ width: 44, height: 78, objectFit: "cover", borderRadius: 6, background: "#0c121c" }} />
                  ) : (
                    <span
                      style={{
                        width: 44,
                        height: 78,
                        borderRadius: 6,
                        flex: "0 0 auto",
                        background: `linear-gradient(160deg, ${bg.palette?.mid || "#222"}, ${bg.palette?.deep || "#000"})`,
                      }}
                    />
                  )}
                  <span>
                    <b style={{ display: "block", fontSize: 14 }}>{bg.label}</b>
                    <span style={{ fontSize: 12, color: "#8e9db3" }}>
                      {bg.seconds}s loop · {bg.rendered ? "rendered, ready to reuse" : "not rendered yet — drawn inline when rendering"}
                    </span>
                  </span>
                </button>
              ))}
            {backgrounds && categoryBackgrounds.length === 0 && (
              <p style={{ fontSize: 13, color: "#8e9db3" }}>No backgrounds in this category yet.</p>
            )}

            <p style={{ fontSize: 13, fontWeight: 700, margin: "14px 0 8px" }}>Buy banner</p>
            {bannerState === "loading" && <p style={{ fontSize: 13, color: "#8e9db3" }}>Loading banner settings…</p>}
            {bannerState === "failed" && (
              <p style={{ fontSize: 13, color: "#e0a84a" }}>Banner settings did not load, so the banner is off. Close and reopen to try again.</p>
            )}
            {(bannerState === "saved" || bannerState === "dirty") && (
              <>
                <div role="radiogroup" aria-label="Buy banner" style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {BANNER_CHOICES.map((choice) => (
                    <button
                      key={choice.id}
                      type="button"
                      role="radio"
                      aria-checked={banner.mode === choice.id}
                      disabled={busy}
                      style={btnStyle(banner.mode === choice.id)}
                      onClick={() => editBanner({ mode: choice.id })}
                    >
                      {choice.label}
                    </button>
                  ))}
                </div>
                {banner.mode !== "off" && (
                  <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
                    <label style={{ display: "grid", gap: 6, fontSize: 13, fontWeight: 700 }}>
                      Banner text for {CATEGORIES[category].label.toLowerCase()}
                      <input
                        style={selectStyle}
                        value={banner.texts[category]}
                        maxLength={BANNER_TEXT_MAX}
                        placeholder={DEFAULT_BANNER_TEXTS[category]}
                        disabled={busy}
                        onChange={(e) => editBanner({ texts: { ...banner.texts, [category]: e.target.value } })}
                      />
                    </label>
                    <label style={{ display: "grid", gap: 6, fontSize: 13, fontWeight: 700 }}>
                      Contact line or link (optional)
                      <input
                        style={selectStyle}
                        value={banner.contactLine}
                        maxLength={BANNER_CONTACT_MAX}
                        disabled={busy}
                        onChange={(e) => editBanner({ contactLine: e.target.value })}
                      />
                      <span style={{ fontSize: 12, fontWeight: 400, color: "#8e9db3" }}>
                        Everyone who sees the video sees this line. The Buy Offer page needs your sign-in, so customers cannot open it.
                      </span>
                    </label>
                  </div>
                )}
                <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10 }}>
                  <button type="button" style={{ ...btnStyle(false), opacity: busy || bannerState === "saved" ? 0.5 : 1 }} disabled={busy || bannerState === "saved"} onClick={onSaveBanner}>
                    {bannerState === "saved" ? "Banner saved" : "Save banner"}
                  </button>
                  <span style={{ fontSize: 12, color: "#8e9db3" }}>Your choice stays on for the next stock commercial until you change it.</span>
                </div>
              </>
            )}
          </div>
        )}

        {showChecklist && (
          <div style={{ marginTop: 12 }}>
            <p style={{ fontSize: 13, fontWeight: 700, margin: "0 0 4px" }}>Items</p>
            <p style={{ fontSize: 12, color: "#8e9db3", margin: "0 0 8px" }}>
              {mode === "stock"
                ? "Tick 1 item for a single stock commercial, or 3 to 6 items of one category for one roundup commercial."
                : "Only ticked items go into the draft."}
            </p>
            <div style={{ display: "grid", gap: 6, maxHeight: 240, overflowY: "auto" }}>
              {items.map((item, i) => {
                const noPhoto = !itemHasPhoto(item);
                return (
                  <label
                    key={i}
                    style={{
                      display: "flex",
                      gap: 10,
                      alignItems: "center",
                      padding: "7px 9px",
                      border: "1px solid #1f2a3b",
                      borderRadius: 9,
                      background: "#0c121c",
                      cursor: noPhoto && mode === "stock" ? "not-allowed" : "pointer",
                      opacity: noPhoto && ticked.has(i) ? 0.75 : 1,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={ticked.has(i)}
                      onChange={() => toggleTick(i, item)}
                      aria-label={`Include ${item.title || "item"}`}
                    />
                    {item.imageUrl || item.photoUrl ? (
                      <img src={item.imageUrl || item.photoUrl} alt="" style={{ width: 36, height: 36, objectFit: "cover", borderRadius: 6 }} />
                    ) : (
                      <span style={{ width: 36, height: 36, borderRadius: 6, background: "#151e2d", display: "grid", placeItems: "center", fontSize: 10, color: "#8e9db3" }}>
                        no photo
                      </span>
                    )}
                    <span style={{ minWidth: 0, flex: 1 }}>
                      <span style={{ display: "block", fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {item.title || "(unnamed item)"}
                      </span>
                      <span style={{ fontSize: 12, color: "#8e9db3" }}>
                        {CATEGORIES[itemCategory(item)]?.label || itemCategory(item)}
                        {noPhoto ? " · no photo" : ""}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {mode === "stock" && stockMode === "roundup" && !stockProblem && (
          <p style={{ fontSize: 13, color: "#8fd19e", margin: "12px 0 0" }}>
            These {tickedItems.length} items become ONE roundup commercial — “This week&apos;s drop” — with a tracked link per item.
          </p>
        )}
        {mode === "stock" && stockProblem && (
          <p style={{ fontSize: 13, color: "#e0a84a", margin: "12px 0 0" }}>{stockProblem}</p>
        )}
        {error && (
          <p role="alert" style={{ fontSize: 13, color: "#e8917f", margin: "12px 0 0" }}>
            {error}
          </p>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, marginTop: 16 }}>
          <button type="button" style={btnStyle(false)} disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            style={{ ...btnStyle(true), opacity: createBlocked ? 0.5 : 1 }}
            disabled={createBlocked}
            onClick={create}
          >
            {busy ? "Creating…" : mode === "stock" ? "Create stock commercial" : "Create video draft"}
          </button>
        </div>
      </div>
    </div>
  );
}
