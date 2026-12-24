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
//      Joshua changes the pieces in plain boxes with a live preview, and saves
//      the whole setup as "my style" to reuse with one tap.
// No other buttons are added anywhere; this dialog only appears after
// Joshua clicks an existing Make video button (or ticks stock items, which
// only ever happens by his own ticking — never automatically).

import { useEffect, useMemo, useState } from "react";
import { authedFetch } from "../lib/clientAuth";
import stockCommercials from "../lib/stockCommercials";
import stockPlacement from "../lib/stockCommercialPlacement";

const {
  CATEGORIES,
  CATEGORY_IDS,
  BACKGROUNDS,
  BANNER_TEXT_MAX,
  BANNER_CONTACT_MAX,
  DEFAULT_BANNER_TEXTS,
  FONT_SIZES,
  SPEEDS,
  VOICES,
  DEFAULT_VOICE_ID,
  CAPTION_SIZES,
  CAPTION_POSITIONS,
  CAPTION_COLORS,
  DEFAULT_CAPTION_STYLE,
  INTRO_TEXT_MAX,
  OUTRO_TEXT_MAX,
  STYLE_NAME_MAX,
  READY_STYLES,
  defaultIntroText,
  detectCategory,
  defaultBackgroundForCategory,
  findBackground,
  normalizeBannerSettings,
  voiceForStyle,
  captionStyleForStyle,
} = stockCommercials;
const { buildStockCommercialProps, buildPreviewSvg } = stockPlacement;

const BANNER_CHOICES = [
  { id: "off", label: "Off" },
  { id: "start-end", label: "Start and end" },
  { id: "whole", label: "Whole video" },
];
const FONT_SIZE_CHOICES = Object.entries(FONT_SIZES).map(([id, { label }]) => ({ id, label }));
const SPEED_CHOICES = Object.entries(SPEEDS).map(([id, { label }]) => ({ id, label }));
const VOICE_CHOICES = Object.entries(VOICES).map(([id, { label }]) => ({ id, label }));
const CAPTION_SIZE_CHOICES = Object.entries(CAPTION_SIZES).map(([id, { label }]) => ({ id, label }));
const CAPTION_POSITION_CHOICES = Object.entries(CAPTION_POSITIONS).map(([id, { label }]) => ({ id, label }));
const CAPTION_COLOR_CHOICES = Object.entries(CAPTION_COLORS).map(([id, { label }]) => ({ id, label }));
// No words yet means the category's usual words, which also fill the boxes.
const USUAL_LOOK = {
  introText: null,
  outroText: null,
  fontSize: "medium",
  speed: "normal",
  voice: DEFAULT_VOICE_ID,
  captionStyle: { ...DEFAULT_CAPTION_STYLE },
};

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

const headingStyle = { fontSize: 13, fontWeight: 700, margin: "0 0 8px" };
const labelStyle = { display: "grid", gap: 6, fontSize: 13, fontWeight: 700 };
const hintStyle = { fontSize: 12, fontWeight: 400, color: "#8e9db3" };

function Choices({ label, choices, value, disabled, onPick }) {
  return (
    <div role="radiogroup" aria-label={label} style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      {choices.map((choice) => (
        <button
          key={choice.id}
          type="button"
          role="radio"
          aria-checked={value === choice.id}
          disabled={disabled}
          style={btnStyle(value === choice.id)}
          onClick={() => onPick(choice.id)}
        >
          {choice.label}
        </button>
      ))}
    </div>
  );
}

// Says what just happened, or the usual hint when nothing did.
function Notice({ notice, children }) {
  const color = notice ? (notice.bad ? "#e8917f" : "#8fd19e") : hintStyle.color;
  return (
    <p role="status" style={{ ...hintStyle, color, margin: "6px 0 0" }}>
      {notice ? notice.text : children}
    </p>
  );
}

function swatch(palette, width, height) {
  return {
    width,
    height,
    borderRadius: 6,
    flex: "0 0 auto",
    background: `linear-gradient(160deg, ${palette?.accent || "#888"} -40%, ${palette?.mid || "#222"} 35%, ${palette?.deep || "#000"})`,
  };
}

// The words on the first and last moments of the video, over the real photo.
function PreviewStill({ label, svg }) {
  return (
    <figure style={{ margin: 0, flex: "1 1 0", maxWidth: "min(170px, 30vw)" }}>
      {/* Built by buildPreviewSvg, which escapes every piece of text it draws. */}
      <svg viewBox="0 0 1080 1920" role="img" aria-label={`Preview, ${label.toLowerCase()}`} style={{ display: "block", width: "100%", borderRadius: 8 }} dangerouslySetInnerHTML={{ __html: svg }} />
      <figcaption style={{ ...hintStyle, textAlign: "center", marginTop: 4 }}>{label}</figcaption>
    </figure>
  );
}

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
 *  onStockCommercial({ items, category, mode, backgroundId, introText, outroText,
 *    fontSize, speed, bannerMode, bannerText }) -> Promise<void>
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
  const [look, setLook] = useState(USUAL_LOOK);
  const [voiceoverEnabled, setVoiceoverEnabled] = useState(true);
  const [captionsEnabled, setCaptionsEnabled] = useState(true);
  const [styles, setStyles] = useState(null);
  const [styleId, setStyleId] = useState("");
  const [styleName, setStyleName] = useState("");
  const [notice, setNotice] = useState(null); // { place: "list" | "save", text, bad }, shown next to the tap
  const [busy, setBusy] = useState(""); // "" | create | style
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
        setStyles(j && j.ok && Array.isArray(j.styles) ? j.styles : READY_STYLES);
        if (j && j.ok && Array.isArray(j.backgrounds)) setBackgrounds(j.backgrounds);
        else setBackgrounds(BACKGROUNDS.map((b) => ({ ...b, rendered: false, preview: null })));
      })
      .catch(() => {
        if (!alive) return;
        setBannerState("failed");
        setStyles(READY_STYLES);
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
  const settingsReady = bannerState === "saved" || bannerState === "dirty";

  // Everything on the screen right now: what a style saves and a draft gets.
  const setup = useMemo(
    () => ({
      backgroundId,
      introText: look.introText ?? defaultIntroText(category, stockMode),
      outroText: look.outroText ?? CATEGORIES[category].outroText,
      fontSize: look.fontSize,
      speed: look.speed,
      voice: look.voice || DEFAULT_VOICE_ID,
      captionStyle: captionStyleForStyle(look),
      bannerMode: settingsReady ? banner.mode : "off",
      bannerText: banner.texts[category],
    }),
    [backgroundId, look, category, stockMode, settingsReady, banner]
  );

  const categoryStyles = useMemo(() => (styles || []).filter((s) => s.category === category), [styles, category]);
  const replacedStyle = categoryStyles.find((s) => !s.ready && s.name.toLowerCase() === styleName.trim().toLowerCase());

  // The same builder the draft uses, so the preview cannot drift from the video.
  const preview = useMemo(() => {
    if (mode !== "stock") return null;
    const first = tickedItems.find(itemHasPhoto) || items.find(itemHasPhoto);
    if (!first) return { problem: "Add a photo to this item to see the preview." };
    try {
      const shown = stockMode === "roundup" && !stockProblem ? tickedItems : [first];
      const props = buildStockCommercialProps({
        items: shown.map((item) => ({ ...item, stockCategory: category })),
        backgroundId: setup.backgroundId,
        look: setup,
        banner: { ...banner, mode: setup.bannerMode },
        captions: captionsEnabled
          ? {
              cues: [
                {
                  start: 0,
                  end: 4,
                  text: first.title || "Take a close look at this item.",
                  lines: [(first.title || "Take a close look").slice(0, 24)],
                },
              ],
              style: {
                ...setup.captionStyle,
                fontSize: CAPTION_SIZES[setup.captionStyle.size]?.fontSize || 64,
                yCenter: CAPTION_POSITIONS[setup.captionStyle.position]?.yCenter || 1320,
                fill: CAPTION_COLORS[setup.captionStyle.color]?.fill || "#ffffff",
                stroke: CAPTION_COLORS[setup.captionStyle.color]?.stroke || "#000000",
                box: CAPTION_COLORS[setup.captionStyle.color]?.box || "rgba(8,10,18,0.82)",
              },
            }
          : null,
      });
      props.backgroundUrl = (backgrounds || []).find((b) => b.id === props.backgroundId)?.preview || null;
      return {
        start: buildPreviewSvg(props),
        end: buildPreviewSvg(props, { moment: "end" }),
        timing: `${shown.length > 1 ? "Each item" : "The item"} stays up for ${props.segmentSeconds} seconds. The whole video is ${props.totalSeconds} seconds.`,
      };
    } catch (e) {
      return { problem: e instanceof Error ? e.message : "The preview could not be drawn." };
    }
  }, [mode, tickedItems, items, stockMode, stockProblem, category, setup, banner, backgrounds, captionsEnabled]);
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
      if (others.length === 0) changeCategory(itemCategory(item));
    }
  }

  function changeCategory(next) {
    if (next === category) return;
    // Words that came with a style belong to its category; typed words stay.
    const from = (styles || []).find((s) => s.id === styleId);
    setLook((prev) => ({
      ...prev,
      introText: prev.introText === from?.introText ? null : prev.introText,
      outroText: prev.outroText === from?.outroText ? null : prev.outroText,
    }));
    setStyleId("");
    if (from && !from.ready) setStyleName("");
    setCategory(next);
    const rendered = (backgrounds || []).find((b) => b.category === next && b.rendered);
    setBackgroundId((rendered || defaultBackgroundForCategory(next)).id);
  }

  function editLook(change) {
    setError("");
    setNotice(null);
    setLook((prev) => ({ ...prev, ...change }));
  }

  // One tap: every piece on the screen becomes the saved setup.
  function applyStyle(style) {
    setError("");
    setNotice(null);
    setBackgroundId(style.backgroundId);
    setLook({
      introText: style.introText,
      outroText: style.outroText,
      fontSize: style.fontSize,
      speed: style.speed,
      voice: voiceForStyle(style),
      captionStyle: captionStyleForStyle(style),
    });
    setBanner((prev) => ({ ...prev, mode: style.bannerMode, texts: { ...prev.texts, [style.category]: style.bannerText } }));
    setStyleId(style.id);
    setStyleName(style.ready ? "" : style.name);
  }

  async function sendSettings(url, options, fallback) {
    const res = await authedFetch(url, options);
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.error || fallback);
    return data;
  }

  function putSettings(body, fallback) {
    return sendSettings("/api/stock-commercials", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }, fallback);
  }

  async function runStyleAction(place, action) {
    setError("");
    setNotice(null);
    setBusy("style");
    try {
      setNotice({ place, text: await action(), bad: false });
    } catch (e) {
      setNotice({ place, text: e instanceof Error ? e.message : "Something went wrong. Try again.", bad: true });
    } finally {
      setBusy("");
    }
  }

  const onSaveStyle = () =>
    runStyleAction("save", async () => {
      if (!styleName.trim()) throw new Error("Give the style a name first.");
      const data = await putSettings(
        { style: { name: styleName, ...setup }, ...(bannerState === "dirty" ? { banner } : {}) },
        "Could not save the style."
      );
      setStyles(data.styles);
      setStyleId(data.style.id);
      setStyleName(data.style.name);
      if (data.banner) {
        setBanner(data.banner);
        setBannerState("saved");
      }
      return `Saved. "${data.style.name}" is on your list.`;
    });

  const onDeleteStyle = (style) =>
    runStyleAction("list", async () => {
      const data = await sendSettings(`/api/stock-commercials?style=${encodeURIComponent(style.id)}`, { method: "DELETE" }, "Could not delete the style.");
      setStyles(data.styles);
      if (styleId === style.id) setStyleId("");
      return `Deleted "${style.name}".`;
    });

  function editBanner(change) {
    setError("");
    setNotice(null);
    setBanner((prev) => ({ ...prev, ...change }));
    setBannerState("dirty");
  }

  async function saveBanner() {
    const data = await putSettings({ banner }, "Could not save the banner settings.");
    setBanner(data.banner);
    setBannerState("saved");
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
    setBusy("create");
    try {
      if (mode === "stock") {
        // The draft reads the contact line from the saved settings, and a banner
        // changed by hand is remembered for next time.
        if (bannerState === "dirty") await saveBanner();
        await onStockCommercial({
          items: tickedItems,
          category,
          mode: stockMode,
          ...setup,
          voiceoverEnabled,
          captionsEnabled,
        });
      } else {
        await onJustItems(tickedItems, {
          voiceoverEnabled,
          captionsEnabled,
          voice: setup.voice,
          captionStyle: setup.captionStyle,
        });
      }
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not create the video draft.");
    } finally {
      setBusy("");
    }
  }

  const showChecklist = items.length > 1;
  // Wait for the saved banner choice, or a stock commercial could miss it.
  const createBlocked = Boolean(busy) || tickedItems.length === 0 || (mode === "stock" && bannerState === "loading");

  return (
    <div style={overlayStyle} role="dialog" aria-modal="true" aria-label="Make video" onClick={() => !busy && onClose()}>
      <div style={{ ...panelStyle, maxWidth: mode === "stock" ? 860 : panelStyle.maxWidth }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "baseline" }}>
          <h3 style={{ margin: 0, fontSize: 18 }}>Make video</h3>
          <button type="button" style={btnStyle(false)} disabled={Boolean(busy)} onClick={onClose}>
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
              Your real photo on a ready-made background, with your own words. Save a setup you like and reuse it.
            </span>
          </button>
        </div>

        <fieldset
          style={{
            border: "1px solid #33425a",
            borderRadius: 10,
            padding: "10px 14px",
            margin: "4px 0 12px",
            background: "#0c121c",
            display: "flex",
            flexWrap: "wrap",
            gap: 18,
          }}
        >
          <legend style={{ fontSize: 12, fontWeight: 700, color: "#8e9db3", padding: "0 6px" }}>Voice &amp; captions</legend>
          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 14, fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={voiceoverEnabled}
              disabled={Boolean(busy)}
              onChange={(e) => setVoiceoverEnabled(e.target.checked)}
              aria-label="Voiceover"
              style={{ width: 18, height: 18, accentColor: "#e0a84a", cursor: "pointer" }}
            />
            <span>
              Voiceover <span style={hintStyle}>(free local voice)</span>
            </span>
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 14, fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={captionsEnabled}
              disabled={Boolean(busy)}
              onChange={(e) => setCaptionsEnabled(e.target.checked)}
              aria-label="Captions"
              style={{ width: 18, height: 18, accentColor: "#e0a84a", cursor: "pointer" }}
            />
            <span>
              Captions <span style={hintStyle}>(big words on screen)</span>
            </span>
          </label>
        </fieldset>

        {mode === "stock" && (
          <div style={{ marginTop: 6 }}>
            <section aria-label="My styles" style={{ marginBottom: 16 }}>
              <p style={headingStyle}>My styles</p>
              {!styles && <p style={{ fontSize: 13, color: "#8e9db3" }}>Loading your styles…</p>}
              {styles && (
                <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 8, maxHeight: 300, overflowY: "auto" }}>
                  {categoryStyles.map((style) => {
                    const bg = findBackground(style.backgroundId);
                    return (
                      <li key={style.id} style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <button
                          type="button"
                          aria-pressed={styleId === style.id}
                          disabled={Boolean(busy)}
                          style={{ ...bgCardStyle(styleId === style.id), marginBottom: 0, flex: 1, minWidth: 0 }}
                          onClick={() => applyStyle(style)}
                        >
                          <span style={swatch(bg?.palette, 26, 44)} />
                          <span style={{ minWidth: 0 }}>
                            <b style={{ display: "block", fontSize: 14, overflowWrap: "anywhere" }}>{style.name}</b>
                            <span style={hintStyle}>
                              {style.ready ? "Ready-made. " : ""}
                              {bg?.label}, {style.fontSize} words, {style.speed} speed, {VOICES[voiceForStyle(style)]?.label || DEFAULT_VOICE_ID} voice, {captionStyleForStyle(style).size}/{captionStyleForStyle(style).color} captions{style.bannerMode === "off" ? "" : ", banner on"}
                            </span>
                          </span>
                        </button>
                        {!style.ready && (
                          <button type="button" aria-label={`Delete ${style.name}`} disabled={Boolean(busy)} style={btnStyle(false)} onClick={() => onDeleteStyle(style)}>
                            Delete
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              <Notice notice={notice?.place === "list" ? notice : null}>
                Tap one to use it. These are for {CATEGORIES[category].label.toLowerCase()}; change the category to see the others.
              </Notice>
            </section>

            <div style={{ display: "flex", flexDirection: "row-reverse", flexWrap: "wrap", gap: 16 }}>
              <div style={{ flex: "1 1 260px", alignSelf: "flex-start", position: "sticky", top: 0, zIndex: 1, background: panelStyle.background, padding: "8px 0" }}>
                {preview?.problem && <p style={{ fontSize: 13, color: "#e0a84a", margin: 0 }}>{preview.problem}</p>}
                {preview?.start && (
                  <>
                    <div style={{ display: "flex", justifyContent: "center", gap: 10 }}>
                      <PreviewStill label="Start" svg={preview.start} />
                      <PreviewStill label="End" svg={preview.end} />
                    </div>
                    <p style={{ ...hintStyle, textAlign: "center", margin: "6px 0 0" }}>{preview.timing}</p>
                  </>
                )}
              </div>

              <div style={{ flex: "2 1 320px", minWidth: 0, display: "grid", gap: 14, alignContent: "start" }}>
                <label style={labelStyle}>
                  Category
                  <select style={selectStyle} value={category} disabled={Boolean(busy)} onChange={(e) => changeCategory(e.target.value)} aria-label="Stock commercial category">
                    {CATEGORY_IDS.map((id) => (
                      <option key={id} value={id}>
                        {CATEGORIES[id].label}
                      </option>
                    ))}
                  </select>
                </label>

                <div>
                  <p style={headingStyle}>Background</p>
                  {!backgrounds && <p style={{ fontSize: 13, color: "#8e9db3" }}>Loading backgrounds…</p>}
                  {categoryBackgrounds.map((bg) => (
                    <button
                      key={bg.id}
                      type="button"
                      disabled={Boolean(busy)}
                      style={bgCardStyle(backgroundId === bg.id)}
                      onClick={() => {
                        setNotice(null);
                        setBackgroundId(bg.id);
                      }}
                      aria-pressed={backgroundId === bg.id}
                    >
                      {bg.preview ? (
                        <img src={bg.preview} alt="" style={{ width: 32, height: 56, objectFit: "cover", borderRadius: 6, background: "#0c121c" }} />
                      ) : (
                        <span style={swatch(bg.palette, 32, 56)} />
                      )}
                      <b style={{ fontSize: 14 }}>{bg.label}</b>
                    </button>
                  ))}
                  {backgrounds && categoryBackgrounds.length === 0 && (
                    <p style={{ fontSize: 13, color: "#8e9db3" }}>No backgrounds in this category yet.</p>
                  )}
                </div>

                <label style={labelStyle}>
                  Intro line
                  <input
                    style={selectStyle}
                    value={setup.introText}
                    maxLength={INTRO_TEXT_MAX}
                    placeholder={defaultIntroText(category, stockMode)}
                    disabled={Boolean(busy)}
                    onChange={(e) => editLook({ introText: e.target.value })}
                  />
                </label>
                <label style={labelStyle}>
                  Outro line
                  <input
                    style={selectStyle}
                    value={setup.outroText}
                    maxLength={OUTRO_TEXT_MAX}
                    placeholder={CATEGORIES[category].outroText}
                    disabled={Boolean(busy)}
                    onChange={(e) => editLook({ outroText: e.target.value })}
                  />
                </label>

                <div>
                  <p style={headingStyle}>Buy banner</p>
                  {bannerState === "loading" && <p style={{ fontSize: 13, color: "#8e9db3" }}>Loading banner settings…</p>}
                  {bannerState === "failed" && (
                    <p style={{ fontSize: 13, color: "#e0a84a" }}>
                      Your banner settings and saved styles did not load, so the banner is off. Close and reopen to try again.
                    </p>
                  )}
                  {settingsReady && (
                    <>
                      <Choices label="Buy banner" choices={BANNER_CHOICES} value={banner.mode} disabled={Boolean(busy)} onPick={(id) => editBanner({ mode: id })} />
                      {banner.mode !== "off" && (
                        <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
                          <label style={labelStyle}>
                            Banner text for {CATEGORIES[category].label.toLowerCase()}
                            <input
                              style={selectStyle}
                              value={banner.texts[category]}
                              maxLength={BANNER_TEXT_MAX}
                              placeholder={DEFAULT_BANNER_TEXTS[category]}
                              disabled={Boolean(busy)}
                              onChange={(e) => editBanner({ texts: { ...banner.texts, [category]: e.target.value } })}
                            />
                          </label>
                          <label style={labelStyle}>
                            Contact line or link (optional)
                            <input
                              style={selectStyle}
                              value={banner.contactLine}
                              maxLength={BANNER_CONTACT_MAX}
                              disabled={Boolean(busy)}
                              onChange={(e) => editBanner({ contactLine: e.target.value })}
                            />
                            <span style={hintStyle}>
                              Everyone who sees the video sees this line, and all your styles share it. The Buy Offer page needs your sign-in, so customers cannot open it.
                            </span>
                          </label>
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div>
                  <p style={headingStyle}>Font size</p>
                  <Choices label="Font size" choices={FONT_SIZE_CHOICES} value={look.fontSize} disabled={Boolean(busy)} onPick={(fontSize) => editLook({ fontSize })} />
                </div>
                <div>
                  <p style={headingStyle}>Speed</p>
                  <Choices label="Speed" choices={SPEED_CHOICES} value={look.speed} disabled={Boolean(busy)} onPick={(speed) => editLook({ speed })} />
                </div>
                <div>
                  <p style={headingStyle}>Voice</p>
                  <Choices label="Voice" choices={VOICE_CHOICES} value={look.voice || DEFAULT_VOICE_ID} disabled={Boolean(busy)} onPick={(voice) => editLook({ voice })} />
                </div>
                <div>
                  <p style={headingStyle}>Caption style</p>
                  <div style={{ display: "grid", gap: 8 }}>
                    <Choices
                      label="Caption size"
                      choices={CAPTION_SIZE_CHOICES}
                      value={setup.captionStyle.size}
                      disabled={Boolean(busy)}
                      onPick={(size) => editLook({ captionStyle: { ...setup.captionStyle, size } })}
                    />
                    <Choices
                      label="Caption position"
                      choices={CAPTION_POSITION_CHOICES}
                      value={setup.captionStyle.position}
                      disabled={Boolean(busy)}
                      onPick={(position) => editLook({ captionStyle: { ...setup.captionStyle, position } })}
                    />
                    <Choices
                      label="Caption color"
                      choices={CAPTION_COLOR_CHOICES}
                      value={setup.captionStyle.color}
                      disabled={Boolean(busy)}
                      onPick={(color) => editLook({ captionStyle: { ...setup.captionStyle, color } })}
                    />
                  </div>
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!busy) onSaveStyle();
                  }}
                >
                  <label style={labelStyle}>
                    Save as my style
                    <span style={{ display: "flex", gap: 8 }}>
                      <input
                        style={{ ...selectStyle, flex: 1, minWidth: 0 }}
                        value={styleName}
                        maxLength={STYLE_NAME_MAX}
                        placeholder="Friday card drop"
                        aria-label="Style name"
                        disabled={Boolean(busy)}
                        onChange={(e) => setStyleName(e.target.value)}
                      />
                      <button type="submit" disabled={Boolean(busy) || !settingsReady} style={{ ...btnStyle(false), opacity: busy || !settingsReady ? 0.5 : 1 }}>
                        Save
                      </button>
                    </span>
                  </label>
                  <Notice notice={notice?.place === "save" ? notice : null}>
                    {replacedStyle ? `This replaces your saved "${replacedStyle.name}".` : "Keeps everything you picked above. It never posts or schedules anything."}
                  </Notice>
                </form>
              </div>
            </div>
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
          <button type="button" style={btnStyle(false)} disabled={Boolean(busy)} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            style={{ ...btnStyle(true), opacity: createBlocked ? 0.5 : 1 }}
            disabled={createBlocked}
            onClick={create}
          >
            {busy === "create" ? "Creating…" : mode === "stock" ? "Create stock commercial" : "Create video draft"}
          </button>
        </div>
      </div>
    </div>
  );
}
