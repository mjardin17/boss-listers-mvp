"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { authedFetch } from "../lib/clientAuth";
import StockAlertsPanel from "../components/StockAlertsPanel";
import EbayListingVideoPanel from "../components/EbayListingVideoPanel";
import StockCommercialChoice from "../components/StockCommercialChoice";
import { EbayVariationPreview, EbayVariationManage } from "../components/EbayDraftPreview";

// In-house stock: everything Josh physically has, listed or not. Same operator console look
// as Storefronts: deep slate, warm cream type, amber for the one primary action per row.
const CSS = `
.st-root{min-height:100vh;background:#0c121c;color:#f1e9d6;font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
.st-root *{box-sizing:border-box}
.st-top{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding:20px 28px;border-bottom:1px solid #1f2a3b;flex-wrap:wrap}
.st-top h1{margin:0;font-size:20px;font-weight:650;letter-spacing:-.01em}
.st-top p{margin:0;color:#8e9db3;font-size:13px}
.st-body{padding:22px 28px;display:grid;gap:20px;max-width:1080px}
.st-stages{display:flex;gap:6px;flex-wrap:wrap}
.st-stage{all:unset;cursor:pointer;display:grid;gap:2px;padding:10px 14px;border-radius:10px;border:1px solid #1f2a3b;min-width:112px}
.st-stage:hover{border-color:#33425a}
.st-stage[aria-pressed="true"]{background:#182235;border-color:#e0a84a}
.st-stage:focus-visible,.st-btn:focus-visible,.st-link:focus-visible{outline:2px solid #e0a84a;outline-offset:2px}
.st-stage b{font-size:20px;font-weight:650;line-height:1.1}
.st-stage span{font-size:12.5px;color:#c9d2e0}
.st-stage small{font-size:11.5px;color:#8e9db3}
.st-add{display:grid;grid-template-columns:2.2fr .7fr 1.1fr 1.1fr .8fr auto;gap:10px;align-items:end;padding:14px;border:1px solid #1f2a3b;border-radius:12px;background:#111927}
.st-f{display:grid;gap:5px;font-size:12px;color:#8e9db3;font-weight:600}
.st-f input,.st-f select,.st-dlg input,.st-dlg select{width:100%;padding:8px 10px;border-radius:8px;border:1px solid #33425a;background:#0c121c;color:#f1e9d6;font:inherit;font-weight:400}
.st-f input:focus-visible,.st-f select:focus-visible,.st-dlg input:focus-visible,.st-dlg select:focus-visible{outline:2px solid #e0a84a;outline-offset:1px}
.st-btn{all:unset;cursor:pointer;padding:8px 13px;border-radius:8px;font-size:13px;font-weight:600;white-space:nowrap;text-align:center}
.st-btn.primary{background:#e0a84a;color:#1b1407}
.st-btn.primary:hover{background:#eab865}
.st-btn.quiet{border:1px solid #33425a;color:#c9d2e0}
.st-btn.quiet:hover{border-color:#8e9db3;color:#f1e9d6}
.st-btn:disabled{opacity:.45;cursor:not-allowed}
.st-row{display:grid;grid-template-columns:64px 1fr auto auto;gap:14px;align-items:center;padding:12px 4px;border-bottom:1px solid #161f2e}
.st-row:last-child{border-bottom:0}
.st-thumb{width:64px;height:64px;border-radius:8px;object-fit:cover;background:#151e2d;border:1px solid #1f2a3b;display:grid;place-items:center;color:#4a5a72;font-size:11px;text-align:center}
.st-name{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.st-sub{color:#8e9db3;font-size:12.5px}
.st-need{color:#e0a84a;font-size:12.5px}
.st-price{font-weight:600;text-align:right;min-width:70px}
.st-acts{display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end}
.st-err{color:#e8917f;font-size:13px;margin:0}
.st-note{color:#8e9db3;font-size:13px;margin:0}
.st-empty{color:#8e9db3;padding:18px 4px;margin:0}
.st-link{color:#e0a84a;font-size:13px}
dialog.st-dlg{background:#151e2d;color:#f1e9d6;border:1px solid #33425a;border-radius:12px;padding:22px;max-width:440px;width:calc(100% - 32px)}
dialog.st-dlg::backdrop{background:rgba(5,8,14,.7)}
dialog.st-dlg h3{margin:0 0 14px;font-size:16px}
.st-dlg-grid{display:grid;gap:12px;margin-bottom:16px}
.st-dlg-acts{display:flex;justify-content:flex-end;gap:8px}
.st-cap{display:grid;gap:12px;padding:14px;border:1px solid #1f2a3b;border-radius:12px;background:#111927}
.st-cap h2{margin:0;font-size:15px;font-weight:650}
.st-shoot{display:flex;gap:10px;flex-wrap:wrap}
.st-shoot label{cursor:pointer;flex:1 1 150px;text-align:center;padding:14px 12px;border-radius:10px;font-weight:650;font-size:15px}
.st-shoot .cam{background:#e0a84a;color:#1b1407}
.st-shoot .lib{border:1px solid #33425a;color:#c9d2e0}
.st-shoot label[aria-disabled="true"]{opacity:.45;cursor:not-allowed}
.st-finder{display:grid;gap:10px}
.st-finder-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
.st-finder-card{all:unset;cursor:pointer;display:grid;gap:6px;padding:8px;border:1px solid #33425a;border-radius:10px;background:#0c121c}
.st-finder-card:hover{border-color:#e0a84a}
.st-finder-card:focus-visible{outline:2px solid #e0a84a;outline-offset:2px}
.st-finder-card img{width:100%;height:110px;object-fit:cover;border-radius:6px;background:#151e2d}
.st-finder-card b{font-size:12.5px;font-weight:650}
.st-finder-card span{font-size:11.5px;color:#8e9db3}
.st-finder-warn{color:#e8b37f;font-size:13px;margin:0}
.st-pics{display:flex;gap:8px;flex-wrap:wrap}
.st-pic{position:relative}
.st-pic img{width:76px;height:76px;object-fit:cover;border-radius:8px;border:1px solid #1f2a3b;display:block}
.st-pic button{all:unset;cursor:pointer;position:absolute;top:3px;right:3px;width:24px;height:24px;border-radius:12px;background:rgba(5,8,14,.75);color:#f1e9d6;text-align:center;line-height:24px;font-size:15px}
.st-pic small{position:absolute;left:4px;bottom:3px;font-size:10px;background:rgba(5,8,14,.75);padding:1px 4px;border-radius:4px}
.st-capgrid{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}
.st-capgrid .wide{grid-column:1/-1}
.st-f textarea{width:100%;padding:8px 10px;border-radius:8px;border:1px solid #33425a;background:#0c121c;color:#f1e9d6;font:inherit;font-weight:400;resize:vertical}
.st-profit{font-size:13px;color:#c9d2e0}
.st-profit b{color:#8fd19e}
.st-profit b.neg{color:#e8917f}
.st-money{font-size:12px;color:#8e9db3;text-align:right}

/* Intake queue panel */
.st-qcap{border:1px solid #1f2a3b;border-radius:12px;padding:14px;background:#111927;margin-top:8px}
.st-qcap h2{margin:0 0 10px;font-size:15px;font-weight:650}
.st-qcounts{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.st-qcount{flex:1 1 120px;min-width:110px;padding:10px 12px;border-radius:10px;border:1px solid #1f2a3b;background:#0c121c}
.st-qcount b{display:block;font-size:18px;font-weight:650}
.st-qcount span{font-size:12px;color:#8e9db3}
.st-qcount.queued b{color:#8fd19e}
.st-qcount.working b{color:#f4cf6e}
.st-qcount.needs_ok b{color:#e0a84a}
.st-qcount.stuck b{color:#e8917f}
.st-qcount.approved b{color:#8fd19e}
.st-qrun{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px}
.st-qlist{border:1px solid #1f2a3b;border-radius:10px;background:#0c121c;max-height:300px;overflow:auto}
.st-qitem{display:flex;gap:10px;align-items:center;padding:8px 10px;border-bottom:1px solid #161f2e}
.st-qitem:last-child{border-bottom:0}
.st-qid{font-size:11px;color:#8e9db3;min-width:60px;word-break:break-all}
.st-qtitle{font-weight:600;min-width:0;flex:1}
.st-qstage{font-size:11px;text-transform:uppercase;letter-spacing:.05em;min-width:70px}
.st-qstatus{font-size:11px;font-weight:650;min-width:70px}
.st-qstatus.needs_ok{color:#e0a84a}
.st-qstatus.stuck{color:#e8917f}
.st-qstatus.approved{color:#8fd19e}
.st-qstatus.queued{color:#8fd19e}
.st-qacts{display:flex;gap:6px;min-width:150px;justify-content:flex-end}
.st-qempty{color:#8e9db3;padding:14px 4px;margin:0;font-size:13px}

/* Group drafts panel */
.st-gdcap{border:1px solid #1f2a3b;border-radius:12px;padding:14px;background:#111927;margin-top:8px}
.st-gdcap h2{margin:0 0 10px;font-size:15px;font-weight:650}
.st-gdcounts{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:12px}
.st-gdcount{flex:1 1 120px;min-width:110px;padding:10px 12px;border-radius:10px;border:1px solid #1f2a3b;background:#0c121c}
.st-gdcount b{display:block;font-size:18px;font-weight:650}
.st-gdcount span{font-size:12px;color:#8e9db3}
.st-gdraft{border:1px solid #1f2a3b;border-radius:10px;background:#0c121c;margin-bottom:10px;overflow:hidden}
.st-gdhead{display:flex;gap:10px;align-items:center;flex-wrap:wrap;padding:10px 12px;border-bottom:1px solid #161f2e;background:#151e2d}
.st-gdtitle{font-weight:650;flex:1}
.st-gdmeta{font-size:11px;color:#8e9db3;white-space:nowrap}
.st-gdacts{display:flex;gap:6px;min-width:170px;justify-content:flex-end;flex-wrap:wrap}
.st-gdvar{border-bottom:1px solid #161f2e;padding:8px 12px;display:grid;grid-template-columns:56px 1fr auto auto auto 150px;gap:10px;align-items:center}
.st-gdvar:last-child{border-bottom:0}
.st-gdthumb{width:56px;height:56px;border-radius:8px;object-fit:cover;background:#151e2d;border:1px solid #1f2a3b;display:grid;place-items:center;color:#4a5a72;font-size:11px;text-align:center}
.st-gdname{font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.st-gdsolo{color:#e8917f;font-size:11px;font-weight:600}
.st-gdprice{font-weight:600;text-align:right;min-width:70px}
.st-gdloc{color:#8e9db3;font-size:12px;min-width:90px}
.st-gd-acts{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.st-gd-empty{color:#8e9db3;padding:18px 4px;margin:0}
.st-gd-summary{margin:8px 0 0;padding:10px 12px;border-radius:8px;background:#151e2d;border:1px solid #1f2a3b;font-size:12.5px;color:#c9d2e0}
.st-gd-summary b{color:#f1e9d6}
.st-gd-input{width:100%;padding:6px 8px;border-radius:6px;border:1px solid #33425a;background:#0c121c;color:#f1e9d6;font:inherit}
@media (max-width:820px){.st-capgrid{grid-template-columns:1fr 1fr}.st-f input,.st-f select,.st-f textarea,.st-dlg input,.st-dlg select{font-size:16px}.st-btn{padding:11px 14px;font-size:14px}.st-money{text-align:left}.st-add{grid-template-columns:1fr 1fr}.st-add .st-f:first-child{grid-column:1/-1}.st-row{grid-template-columns:52px 1fr}.st-thumb{width:52px;height:52px}.st-price{text-align:left}.st-acts{grid-column:1/-1;justify-content:flex-start}.st-body,.st-top{padding-left:16px;padding-right:16px}}
`;

const CONDITIONS = ["New", "New with tags", "New in box", "Like new", "Used", "For parts"];
const BLANK = { title: "", quantity: "1", condition: "", location: "", price: "", cost: "", description: "" };
const MAX_PHOTOS = 9;
const MAX_EDGE = 1600;
const money = (n) => `${Number(n).toFixed(2)}`;

/** Shrinks a phone photo to a JPEG data URL (long edge 1600px) so it uploads fast and fits the 8 MB limit. */
function shrinkToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, MAX_EDGE / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL("image/jpeg", 0.85));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("That photo could not be read. Try a JPEG or PNG.")); };
    img.src = url;
  });
}

/** Profit per unit at the asking price, or null when the price or what was paid is not filled in. */
function profitOf(price, cost) {
  if (cost === "" || cost === null || cost === undefined || !(Number(price) > 0)) return null;
  const n = Number(price) - Number(cost);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

async function postStock(body) {
  const r = await authedFetch("/api/stock", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) throw new Error(j.error || "That could not be saved");
  return j.item;
}

/** Take photos, let AI read the first one, fill in the rest, save. Then the item shows in its stage. */
function CapturePanel({ busy, onSaved }) {
  const [draft, setDraft] = useState(BLANK);
  const [pics, setPics] = useState([]); // data URLs, first is the main photo
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [sold, setSold] = useState(null); // real sold prices for similar items
  const [listed, setListed] = useState(null); // eBay asking prices right now
  const [google, setGoogle] = useState(null); // Google search summary and sources
  const set =(k, v) => setDraft((d) => ({ ...d, [k]: v }));
  const full = pics.length >= MAX_PHOTOS;
  const locked = busy || saving || full;

  async function readFirstPhoto(dataUrl) {
    setReading(true);
    setMsg("Reading the photo…");
    try {
      const [, mediaType, base64] = /^data:(image\/[a-z]+);base64,(.+)$/.exec(dataUrl) || [];
      const r = await authedFetch("/api/inventory/analyze-product-image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ imageBase64: base64, imageMediaType: mediaType }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { setMsg("AI could not read it. Type the details below."); return; }
      const prod = j.product || {};
      const pick = (v) => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
      setDraft((d) => ({
        ...d,
        title: d.title || pick(prod.title).slice(0, 255),
        description: d.description || pick(prod.description),
        price: d.price || (j.sold ? String(j.sold.median) : j.listed ? String(j.listed.median) : Number(prod.price) > 0 ? String(prod.price) : ""),
        condition: d.condition || (CONDITIONS.includes(pick(prod.condition)) ? pick(prod.condition) : ""),
      }));
      setSold(j.sold || null);
      setListed(j.listed || null);
      setGoogle(j.google || null);
      setMsg(j.lookedUp ? "Identified from the photo and checked online. Check it and fix anything wrong." : "Filled in from the photo. Check it and fix anything wrong.");
    } catch {
      setMsg("AI could not read it. Type the details below.");
    } finally {
      setReading(false);
    }
  }

  async function addPics(e) {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (!files.length) return;
    setErr("");
    const room = MAX_PHOTOS - pics.length;
    if (files.length > room) setErr(`Up to ${MAX_PHOTOS} photos per item; kept the first ${room}.`);
    try {
      const shrunk = await Promise.all(files.slice(0, room).map(shrinkToDataUrl));
      const wasEmpty = pics.length === 0;
      setPics((cur) => [...cur, ...shrunk]);
      if (wasEmpty && shrunk[0]) readFirstPhoto(shrunk[0]);
    } catch (x) {
      setErr(x.message);
    }
  }

  async function save(e) {
    e.preventDefault();
    setSaving(true);
    setErr("");
    let item;
    try {
      item = await postStock({ action: "add", ...draft });
    } catch (x) {
      setErr(x.message);
      setSaving(false);
      return;
    }
    const failed = [];
    for (let i = 0; i < pics.length; i++) {
      setMsg(`Saving photo ${i + 1} of ${pics.length}…`);
      try { item = await postStock({ action: "photo", sku: item.sku, photo: pics[i] }); }
      catch { failed.push(i + 1); }
    }
    setSaving(false);
    setDraft(BLANK);
    setPics([]);
    setSold(null);
    setListed(null);
    setGoogle(null);
    setMsg(failed.length ? `Saved ${item.title}, but photo ${failed.join(", ")} did not upload. Add it from the item.` : `Saved ${item.title}. Take the next one.`);
    onSaved(item);
  }

  const profit = profitOf(draft.price, draft.cost);
  return (
    <form className="st-cap" onSubmit={save} aria-label="Add an item">
      <h2>Add an item</h2>
      <div className="st-shoot">
        <label className="cam" aria-disabled={locked}>
          Take photo
          <input type="file" accept="image/*" hidden disabled={locked} onChange={addPics} />
        </label>
        <label className="lib" aria-disabled={locked}>
          Choose photos
          <input type="file" accept="image/*" multiple hidden disabled={locked} onChange={addPics} />
        </label>
      </div>
      {pics.length > 0 && (
        <div className="st-pics">
          {pics.map((src, i) => (
            <div className="st-pic" key={i}>
              <img src={src} alt={`Photo ${i + 1}`} />
              {i === 0 && <small>Main</small>}
              <button type="button" aria-label={`Remove photo ${i + 1}`} disabled={saving} onClick={() => setPics((cur) => cur.filter((_, j) => j !== i))}>×</button>
            </div>
          ))}
        </div>
      )}
      <div className="st-capgrid">
        <label className="st-f wide">Item name<input value={draft.title} onChange={(e) => set("title", e.target.value)} maxLength={255} required placeholder={reading ? "Reading the photo…" : ""} /></label>
        <label className="st-f">How many<input type="number" inputMode="numeric" min="0" step="1" value={draft.quantity} onChange={(e) => set("quantity", e.target.value)} required /></label>
        <label className="st-f">Condition
          <select value={draft.condition} onChange={(e) => set("condition", e.target.value)}>
            <option value="">Not set</option>{CONDITIONS.map((c) => <option key={c}>{c}</option>)}
          </select>
        </label>
        <label className="st-f">What you paid<input type="number" inputMode="decimal" min="0" step="0.01" value={draft.cost} onChange={(e) => set("cost", e.target.value)} placeholder="$" /></label>
        <label className="st-f">Your price<input type="number" inputMode="decimal" min="0" step="0.01" value={draft.price} onChange={(e) => set("price", e.target.value)} placeholder="Later" /></label>
        <label className="st-f wide">Where it is kept<input value={draft.location} onChange={(e) => set("location", e.target.value)} maxLength={80} placeholder="Shelf, bin or box" /></label>
        <label className="st-f wide">Description<textarea rows={3} value={draft.description} onChange={(e) => set("description", e.target.value)} maxLength={4000} /></label>
      </div>
      {sold && (
        <p className="st-note">
          Similar items sold for {money(sold.low)} to {money(sold.high)}, middle {money(sold.median)} ({sold.count} sales).{" "}
          {sold.sourceUrls[0] && <a href={sold.sourceUrls[0]} target="_blank" rel="noopener noreferrer">See sales</a>}
        </p>
      )}
      {listed && (
        <p className="st-note">
          On eBay now it is listed for {money(listed.low)} to {money(listed.high)}, middle {money(listed.median)} ({listed.count} listings, asking prices, not sales).{" "}
          {listed.sourceUrls[0] && <a href={listed.sourceUrls[0]} target="_blank" rel="noopener noreferrer">See one</a>}
        </p>
      )}
      {google && (
        <p className="st-note">
          Google: {google.summary}{" "}
          <a href={google.sources[0].url} target="_blank" rel="noopener noreferrer">Source ({google.sources[0].title})</a>
        </p>
      )}
      <p className="st-profit">{profit === null ? "Profit shows when you fill in what you paid and your price." : <>Profit per unit: <b className={profit < 0 ? "neg" : ""}>{money(profit)}</b></>}</p>
      {err && <p className="st-err">{err}</p>}
      {msg && <p className="st-note" role="status">{msg}</p>}
      <button className="st-btn primary" disabled={busy || saving || reading || !draft.title.trim()}>{saving ? "Saving…" : "Save item"}</button>
    </form>
  );
}
const STAGE_HELP = {
  intake: "Something is still missing.",
  needs_review: "Complete. Waiting for you to approve.",
  ready: "Approved. Not listed anywhere yet.",
  listed: "Live on a selling site.",
  sold: "None left.",
  archived: "Ended or put away.",
};

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function Row({ item, busy, onAct, onEdit, onPhoto, onFindPhoto, onVideo, onMakeVideo, onOpen, ticked, onToggleTick }) {
  const fileRef = useRef(null);
  const mainRef = useRef(null);
  const photoCount = Array.isArray(item.image_urls) && item.image_urls.length ? item.image_urls.length : item.image_url ? 1 : 0;
  const inHouse = item.stage === "intake" || item.stage === "needs_review" || item.stage === "ready";
  return (
    <div className="st-row">
      {item.image_url ? <img className="st-thumb" src={item.image_url} alt="" loading="lazy" width="64" height="64" style={{ cursor: "pointer" }} onClick={() => onOpen && onOpen(item)} /> : <div className="st-thumb">No photo</div>}
      <div style={{ minWidth: 0 }}>
        <div className="st-name" style={{ cursor: "pointer" }} onClick={() => onOpen && onOpen(item)}>{item.title}</div>
        <div className="st-sub">
          {item.sku} · {item.digital ? "digital, never runs out" : `qty ${item.quantity}`}{item.condition ? ` · ${item.condition}` : ""}{item.location ? ` · ${item.location}` : ""}{photoCount > 1 ? ` · ${photoCount} photos` : ""}
        </div>
        {item.stage === "intake" && item.missing.length ? <div className="st-need">Needs {item.missing.join(", ")}</div> : null}
        {inHouse && item.condition && String(item.condition).trim().toLowerCase() !== "new" && String(item.condition).trim().toLowerCase() !== "new with tags" ? (
          <div className="st-finder-warn">Used items need real photos of the actual item — eBay wants photos of the exact thing you are selling. A stock picture is reference only, so the stock-photo finder stays off for this item.</div>
        ) : null}
      </div>
      <div className="st-price">
        {Number(item.price) > 0 ? money(item.price) : "No price"}
        {item.cost !== null && item.cost !== undefined && <div className="st-money">paid {money(item.cost)}{item.profit !== null && item.profit !== undefined ? ` · ${item.profit < 0 ? "loses" : "makes"} ${money(Math.abs(item.profit))}` : ""}</div>}
      </div>
      <div className="st-acts">
        {inHouse && (
          <>
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => { onPhoto(item, e.target.files?.[0], false); e.target.value = ""; }} />
            <input ref={mainRef} type="file" accept="image/*" hidden onChange={(e) => { onPhoto(item, e.target.files?.[0], true); e.target.value = ""; }} />
            {photoCount < MAX_PHOTOS && <button className="st-btn quiet" disabled={busy} onClick={() => fileRef.current?.click()}>{photoCount ? "Add photo" : "Take photo"}</button>}
            {photoCount > 0 && <button className="st-btn quiet" disabled={busy} onClick={() => mainRef.current?.click()}>Change main photo</button>}
            {onFindPhoto && (String(item.condition || "").trim().toLowerCase() === "new" || String(item.condition || "").trim().toLowerCase() === "new with tags") && (
              <button className="st-btn quiet" disabled={busy} onClick={() => onFindPhoto(item)}>Find stock photo</button>
            )}
          </>
        )}
        {item.stage === "listed" && item.ebay_listing_id && (
          <button className="st-btn quiet" disabled={busy} onClick={() => onVideo(item)}>Video</button>
        )}
        {inHouse && onToggleTick && (
          <input
            type="checkbox"
            checked={Boolean(ticked)}
            onChange={() => onToggleTick(item)}
            aria-label={`Tick ${item.title} for a stock commercial`}
            title="Tick for a stock commercial (3-6 of one category makes a roundup)"
            style={{ width: 20, height: 20, accentColor: "#e0a84a", cursor: "pointer" }}
          />
        )}
        {(inHouse || item.stage === "listed") && onMakeVideo && (
          <button className="st-btn quiet" disabled={busy} onClick={() => onMakeVideo(item)}>Make video</button>
        )}
        {item.stage !== "archived" && <button className="st-btn quiet" disabled={busy} onClick={() => onEdit(item)}>Edit</button>}
        {item.stage === "needs_review" && <button className="st-btn primary" disabled={busy} onClick={() => onAct("approve", item)}>Approve</button>}
        {item.stage === "ready" && <button className="st-btn quiet" disabled={busy} onClick={() => onAct("unapprove", item)}>Send back</button>}
        {(inHouse || item.stage === "sold") && <button className="st-btn quiet" disabled={busy} onClick={() => onAct("archive", item)}>Put away</button>}
        {item.canBringBack && <button className="st-btn quiet" disabled={busy} onClick={() => onAct("restore", item)}>Bring back</button>}
      </div>
    </div>
  );
}

export default function StockPage() {
  const [viewer, setViewer] = useState(null); // open variation: all its photos
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [stage, setStage] = useState("needs_review");
  const [busy, setBusy] = useState(false);
  const [finder, setFinder] = useState(null); // Stock Photo Finder dialog: { item, status, candidates, error }
  const [editing, setEditing] = useState(null);
  const [videoItem, setVideoItem] = useState(null);
  const [makeVideoChoice, setMakeVideoChoice] = useState(null); // { items, source: "row" | "ticked" | "group" }
  const [tickedSkus, setTickedSkus] = useState([]);
  const [makeVideoMessage, setMakeVideoMessage] = useState("");
  const [makeVideoError, setMakeVideoError] = useState("");
  const dialogRef = useRef(null);
  const finderRef = useRef(null);
  const [intakeItems, setIntakeItems] = useState([]);
  const [intakeCounts, setIntakeCounts] = useState({});
  const [intakeBusy, setIntakeBusy] = useState(false);
  const [intakeError, setIntakeError] = useState("");
  const [groupDrafts, setGroupDrafts] = useState([]);
  const [groupBusy, setGroupBusy] = useState(false);
  const [groupError, setGroupError] = useState("");
  const [stockVariationDrafts, setStockVariationDrafts] = useState([]);
  const [variationPreview, setVariationPreview] = useState(null); // { id, data, error } — read-only until Confirm
  const [variationManage, setVariationManage] = useState(null); // { id, data, error } — saved eBay status
  const [editingTitle, setEditingTitle] = useState(null); // group draft id being title-edited

  // One mapping from a stock row to the draft-item shape every Make-video
  // entry point uses (row button, ticked items). Category stays null when the
  // row has none so detection can fall back to the item's own title.
  function draftItemFromRow(row) {
    return {
      id: row.sku,
      sku: row.sku,
      title: row.title,
      set: null,
      cardNumber: null,
      variant: null,
      condition: row.condition,
      priceMedian: row.price,
      priceSource: "listing price",
      lane: row.lane || row.category || null,
      category: row.category || row.lane || null,
      imageUrl: row.image_url || "",
      storeUrl: row.slug ? `https://jardinsoutpost.pages.dev/product/${encodeURIComponent(row.slug)}` : "",
      slug: row.slug || null,
      ebayListingId: row.ebay_listing_id || null,
      ebayOfferId: row.ebay_offer_id || null,
      listedOnEbay: Boolean(row.ebay_listing_id || row.ebay_offer_id || row.source === "ebay"),
      description: row.description || "",
    };
  }

  async function postVideoDraft(items, stockCommercial, mediaOptions = {}) {
    setMakeVideoError(""); setMakeVideoMessage("");
    const res = await authedFetch("/api/video-drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items,
        format: "short",
        ...(mediaOptions.voiceoverEnabled !== undefined ? { voiceoverEnabled: mediaOptions.voiceoverEnabled } : {}),
        ...(mediaOptions.captionsEnabled !== undefined ? { captionsEnabled: mediaOptions.captionsEnabled } : {}),
        ...(mediaOptions.voice ? { voice: mediaOptions.voice } : {}),
        ...(mediaOptions.captionStyle ? { captionStyle: mediaOptions.captionStyle } : {}),
        ...(stockCommercial ? { stockCommercial } : {}),
      }),
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) throw new Error(data.error || "Could not create video draft.");
    const chLabel = data.draft?.channel?.name ? ` (${data.draft.channel.name})` : "";
    setMakeVideoMessage(`Video draft created: ${data.draft.title}${chLabel}. Go to Video Drafts to review and approve.`);
    if (makeVideoChoice && makeVideoChoice.source === "ticked") setTickedSkus([]);
    return data.draft;
  }

  const handleJustItems = (items, mediaOptions) => postVideoDraft(items, null, mediaOptions);
  const handleStockCommercial = ({ items, voiceoverEnabled, captionsEnabled, ...stockCommercial }) =>
    postVideoDraft(items, { ...stockCommercial, voiceoverEnabled, captionsEnabled }, { voiceoverEnabled, captionsEnabled, voice: stockCommercial.voice, captionStyle: stockCommercial.captionStyle });

  function toggleTicked(row) {
    setTickedSkus((cur) => (cur.includes(row.sku) ? cur.filter((s) => s !== row.sku) : [...cur, row.sku]));
  }

  function groupDraftItems(gd) {
    return (gd.variations || []).map((v) => ({
      id: v.itemId,
      title: v.name || "(unnamed)",
      set: null,
      cardNumber: null,
      variant: null,
      condition: null,
      priceMedian: v.priceSuggested || null,
      priceSource: "suggested",
      lane: gd.lane || null,
      category: gd.lane || null,
      imageUrl: v.photoUrl || "",
      storeUrl: "",
      description: "",
    }));
  }

  const load = () =>
    authedFetch("/api/stock")
      .then((r) => r.json())
      .then((j) => (j.ok ? setData(j) : setError(j.error || "Could not load your stock")))
      .catch(() => setError("Could not load your stock"));

  const loadIntake = () =>
    authedFetch("/api/intake")
      .then((r) => r.json())
      .then((j) => {
        if (!j.ok) throw new Error(j.error || "Could not load intake queue");
        const items = Array.isArray(j.items) ? j.items : [];
        const counts = { queued: 0, working: 0, needs_ok: 0, stuck: 0, approved: 0, rejected: 0 };
        for (const it of items) { if (counts[it.status] !== undefined) counts[it.status] += 1; }
        setIntakeItems(items);
        setIntakeCounts(counts);
      })
      .catch(() => setIntakeError("Could not load the intake queue."));

  const loadGroupDrafts = () =>
    authedFetch("/api/intake/group-drafts")
      .then((r) => r.json())
      .then((j) => {
        if (!j.ok) throw new Error(j.error || "Could not load group drafts");
        setGroupDrafts(Array.isArray(j.drafts) ? j.drafts : []);
      })
      .catch(() => setGroupError("Could not load the group drafts."));

  const loadStockVariationDrafts = () =>
    authedFetch("/api/listings/variation-drafts")
      .then((r) => r.json())
      .then((j) => { if (j.ok && Array.isArray(j.drafts)) setStockVariationDrafts(j.drafts.filter((d) => d.kind === "variation" && d.handGrouped && (!d.ebay_listing_id || d.ebayListing))); })
      .catch(() => {}); // Lounge drafts still work when stock storage is unavailable.

  const previewSequence = useRef(0);
  async function openVariationPreview(kind, value) {
    const key = `${kind}:${value}`;
    const sequence = ++previewSequence.current;
    setVariationPreview({ id: key, data: null, error: "" });
    try {
      const r = await authedFetch(`/api/intake/ebay-preview?${kind}=${encodeURIComponent(value)}`);
      const j = await r.json().catch(() => ({}));
      if (sequence !== previewSequence.current) return;
      if (!r.ok || !j.ok) { setVariationPreview({ id: key, data: null, error: j.error || "Could not load the eBay preview." }); return; }
      setVariationPreview({ id: key, data: j.preview, error: "" });
    } catch {
      if (sequence === previewSequence.current) setVariationPreview({ id: key, data: null, error: "Could not load the eBay preview. Nothing was posted." });
    }
  }

  function toggleVariationPreview(kind, value) {
    if (variationPreview?.id === `${kind}:${value}`) { previewSequence.current += 1; setVariationPreview(null); return; }
    openVariationPreview(kind, value);
  }

  const manageSequence = useRef(0);
  async function openVariationManage(kind, value) {
    const key = `${kind}:${value}`;
    const sequence = ++manageSequence.current;
    setVariationManage({ id: key, data: null, error: "" });
    try {
      const r = await authedFetch(`/api/intake/ebay-variation?${kind}=${encodeURIComponent(value)}`);
      const j = await r.json().catch(() => ({}));
      if (sequence !== manageSequence.current) return;
      if (!r.ok || !j.ok) { setVariationManage({ id: key, data: null, error: j.error || "Could not read the eBay listing." }); return; }
      setVariationManage({ id: key, data: j, error: "" });
    } catch {
      if (sequence === manageSequence.current) setVariationManage({ id: key, data: null, error: "Could not read the eBay listing. Nothing changed." });
    }
  }

  function toggleVariationManage(kind, value) {
    if (variationManage?.id === `${kind}:${value}`) { manageSequence.current += 1; setVariationManage(null); return; }
    openVariationManage(kind, value);
  }

  async function runVariationAction(kind, value, operation, fields) {
    setGroupError("");
    try {
      const r = await authedFetch("/api/intake/ebay-variation", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [kind]: value, operation, confirm: "CONFIRM", ...fields }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) {
        if (j.preview && operation === "post") setVariationPreview({ id: `${kind}:${value}`, data: j.preview, error: "" });
        return j.error || "Nothing changed. Try again.";
      }
      if (operation === "post") { setVariationPreview(null); openVariationManage(kind, value); }
      else openVariationManage(kind, value);
      if (operation === "post" && j.warning) setGroupError(j.warning);
      load(); loadGroupDrafts(); loadStockVariationDrafts();
      return j.warning || "";
    } catch { return "Could not finish. Check eBay before trying again."; }
  }

  useEffect(() => { load(); loadIntake(); loadGroupDrafts(); loadStockVariationDrafts(); }, []);
  // Open on the first stage that has something in it, starting with what needs Josh.
  const pickedStage = useRef(false);
  useEffect(() => {
    if (!data || pickedStage.current) return;
    pickedStage.current = true;
    const requested = new URLSearchParams(window.location.search).get("sku");
    const selected = requested && data.items.find(item => item.sku === requested);
    if (selected) { setStage(selected.stage); openEdit(selected); return; }
    const first = ["needs_review", "intake", "ready", "listed"].find((s) => data.summary[s].items > 0);
    if (first) setStage(first);
  }, [data]);
  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (editing && !d.open) d.showModal();
    if (!editing && d.open) d.close();
  }, [editing]);

  useEffect(() => {
    const d = finderRef.current;
    if (!d) return;
    if (finder && !d.open) d.showModal();
    if (!finder && d.open) d.close();
  }, [finder]);

  const shown = useMemo(() => (data ? data.items.filter((i) => i.stage === stage) : []), [data, stage]);

  async function send(body, done) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const r = await authedFetch("/api/stock", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await r.json();
      if (!j.ok) { setError(j.error || "That could not be saved"); return false; }
      setNotice(done(j.item));
      await load();
      return j.item;
    } catch {
      setError("The request did not reach the server.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function itemSaved(item) {
    setError("");
    setNotice(`Added ${item.title}.`);
    setStage(item.stage);
    await load();
  }
  const act = async (action, item) => {
    const words = { approve: "is ready to list", unapprove: "went back for review", archive: "was put away", restore: "is back in your stock" };
    const saved = await send({ action, sku: item.sku }, (i) => `${i.title} ${words[action]}.`);
    if (saved) setStage(saved.stage);
  };
  async function openFinder(item) {
    setError(""); setNotice("");
    setFinder({ item, status: "searching", candidates: [], error: "" });
    try {
      const r = await authedFetch("/api/stock/find-photo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sku: item.sku }) });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        setFinder((f) => (f ? { ...f, status: "error", error: j.error || "Stock photo search could not finish right now. Try again in a minute." } : f));
        return;
      }
      if (j.eligible === false) {
        setFinder((f) => (f ? { ...f, status: "blocked-used", warning: j.warning || "Used items need real photos of the actual item. A stock picture is reference only." } : f));
        return;
      }
      setFinder((f) => (f ? { ...f, status: "ready", candidates: Array.isArray(j.candidates) ? j.candidates : [], note: j.note || "" } : f));
    } catch {
      setFinder((f) => (f ? { ...f, status: "error", error: "The request did not reach the server." } : f));
    }
  }
  async function useStockPhoto(candidate) {
    if (!finder) return;
    setError(""); setNotice("");
    setFinder((f) => (f ? { ...f, status: "using" } : f));
    try {
      const r = await authedFetch("/api/stock/find-photo", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sku: finder.item.sku, action: "use", candidate }) });
      const j = await r.json();
      if (!r.ok || !j.ok) {
        setFinder((f) => (f ? { ...f, status: "ready", error: j.error || "That stock photo could not be saved right now. Try again in a minute." } : f));
        return;
      }
      setFinder(null);
      setNotice(`Stock photo is now photo 1 for ${finder.item.title}. Your own photos are still there after it.${j.note ? ` ${j.note}` : ""}`);
      await load();
    } catch {
      setFinder((f) => (f ? { ...f, status: "ready", error: "The request did not reach the server." } : f));
    }
  }
  async function addPhoto(item, file, replace) {
    if (!file) return;
    try {
      const photo = await shrinkToDataUrl(file);
      await send({ action: "photo", sku: item.sku, photo, replace }, (i) => `Photo saved for ${i.title}.`);
    } catch (err) {
      setError(err.message);
    }
  }
  async function saveEdit(e) {
    e.preventDefault();
    const { item, fields } = editing;
    const changed = Object.fromEntries(Object.entries(fields).filter(([k, v]) => String(v ?? "") !== String(item[k] ?? "")));
    if (!Object.keys(changed).length) { setEditing(null); return; }
    const saved = await send({ action: "update", sku: item.sku, fields: changed }, (i) => `Saved ${i.title}.`);
    if (saved) { setEditing(null); setStage(saved.stage); }
  }
  const openEdit = (item) => setEditing({ item, fields: { title: item.title, price: item.price ?? "", cost: item.cost ?? "", quantity: item.quantity, condition: item.condition || "", location: item.location || "", description: item.description || "" } });
  const setField = (k, v) => setEditing((cur) => ({ ...cur, fields: { ...cur.fields, [k]: v } }));

  async function postIntake(body) {
    const r = await authedFetch("/api/intake", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!j.ok) throw new Error(j.error || "That could not be saved");
    return j.item;
  }

  async function runIntakeQueue() {
    setIntakeBusy(true); setIntakeError("");
    try {
      const r = await authedFetch("/api/intake/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}) });
      const j = await r.json();
      if (!j.ok) { setIntakeError(j.error || "The queue run did not finish."); return false; }
      setNotice("Intake queue ran — items advanced through their bosses.");
      await loadIntake();
      return true;
    } catch { setIntakeError("The queue run request did not reach the server."); return false; }
    finally { setIntakeBusy(false); }
  }

  async function decideIntake(item, action) {
    setIntakeError("");
    try {
      const r = await authedFetch("/api/intake/decide", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id, action }),
      });
      const j = await r.json();
      if (!j.ok) { setIntakeError(j.error || "That decision could not be saved."); return; }
      setNotice(`Intake item ${item.id.slice(0, 8)} marked ${action}.`);
      await loadIntake();
    } catch { setIntakeError("The decision request did not reach the server."); }
  }

  async function groupDraftAction(action, payload) {
    setGroupError("");
    try {
      const r = await authedFetch("/api/intake/group-drafts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...payload }),
      });
      const j = await r.json();
      if (!j.ok) { setGroupError(j.error || "That could not be saved."); return null; }
      await loadGroupDrafts();
      return j;
    } catch { setGroupError("The request did not reach the server."); return null; }
  }

  async function approveGroupDraftUI(id) {
    setGroupBusy(true);
    try {
      const j = await groupDraftAction("approve", { id });
      if (j) setNotice(`Group draft approved — ready for your OK in the Lounge. Nothing is posted live.`);
    } finally { setGroupBusy(false); }
  }

  async function approveStockVariationUI(sku) {
    setGroupBusy(true); setGroupError("");
    try {
      const r = await authedFetch("/api/stock", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "approve", sku }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.ok) { setGroupError(j.error || "Could not approve the variation draft."); return; }
      setNotice("Stock variation draft approved. Nothing is posted live.");
      await Promise.all([load(), loadStockVariationDrafts()]);
    } catch { setGroupError("The request did not reach the server."); }
    finally { setGroupBusy(false); }
  }

  async function removeVariationUI(groupKey, itemId) {
    setGroupBusy(true);
    try {
      await groupDraftAction("removeVariation", { groupKey, itemId });
      setNotice("Variation removed from the group.");
    } finally { setGroupBusy(false); }
  }

  async function splitToSoloUI(groupKey, itemId) {
    setGroupBusy(true);
    try {
      await groupDraftAction("splitToSolo", { groupKey, itemId });
      setNotice("Variation marked to split out to a solo listing.");
    } finally { setGroupBusy(false); }
  }

  async function editVariationPriceUI(groupKey, itemId, price) {
    await groupDraftAction("editPrice", { groupKey, itemId, price });
  }

  async function editVariationLocationUI(groupKey, itemId, location) {
    await groupDraftAction("editLocation", { groupKey, itemId, location });
  }

  async function editTitleUI(id, title) {
    await groupDraftAction("editTitle", { id, title });
  }

  function QueuePanel() {
    const total = Object.values(intakeCounts).reduce((n, c) => n + c, 0);
    const needsOk = intakeItems.filter((it) => it.status === "needs_ok");
    const stuck = intakeItems.filter((it) => it.status === "stuck");
    return (
      <section className="st-qcap">
        <h2>Intake queue</h2>
        <div className="st-qcounts">
          <div className="st-qcount queued"><b>{intakeCounts.queued || 0}</b><span>queued</span></div>
          <div className="st-qcount working"><b>{intakeCounts.working || 0}</b><span>working</span></div>
          <div className="st-qcount needs_ok"><b>{intakeCounts.needs_ok || 0}</b><span>needs your OK</span></div>
          <div className="st-qcount stuck"><b>{intakeCounts.stuck || 0}</b><span>stuck</span></div>
          <div className="st-qcount approved"><b>{intakeCounts.approved || 0}</b><span>approved</span></div>
        </div>
        <div className="st-qrun">
          <button className="st-btn primary" disabled={intakeBusy} onClick={runIntakeQueue}>
            {intakeBusy ? "Running…" : "Run queue"}
          </button>
          {intakeCounts.queued > 0 && <span className="st-note">{intakeCounts.queued} item waiting to be identified, listed, priced and drafted.</span>}
        </div>
        {intakeError && <p className="st-err">{intakeError}</p>}
        <h3 style={{ margin: "0 0 8px", fontSize: "13px", color: "#c9d2e0" }}>Needs your OK</h3>
        {needsOk.length === 0 && !intakeBusy ? <p className="st-qempty">Nothing waiting for your decision.</p> : (
          <div className="st-qlist">
            {needsOk.map((it) => (
              <div className="st-qitem" key={it.id}>
                <div className="st-qid">{it.id.slice(0, 8)}…</div>
                <div className="st-qtitle" title={it.draft?.title || ""}>{it.draft?.title || it.id}</div>
                <div className="st-qstage">{it.stage}</div>
                <div className={`st-qstatus ${it.status}`}>{it.status}</div>
                <div className="st-qacts">
                  <button className="st-btn primary" disabled={intakeBusy} onClick={() => decideIntake(it, "approve")}>Approve</button>
                  <button className="st-btn quiet" disabled={intakeBusy} onClick={() => decideIntake(it, "reject")}>Reject</button>
                  <button className="st-btn quiet" disabled={intakeBusy} onClick={() => decideIntake(it, "retry")}>Retry</button>
                </div>
              </div>
            ))}
          </div>
        )}
        {stuck.length > 0 && (
          <>
            <h3 style={{ margin: "12px 0 8px", fontSize: "13px", color: "#c9d2e0" }}>Stuck — needs a fix</h3>
            <div className="st-qlist">
              {stuck.map((it) => (
                <div className="st-qitem" key={it.id}>
                  <div className="st-qid">{it.id.slice(0, 8)}…</div>
                  <div className="st-qtitle" title={it.draft?.title || ""}>{it.draft?.title || it.id}</div>
                  <div className="st-qstage">{it.stage}</div>
                  <div className="st-qstatus stuck">{it.status}</div>
                  <div className="st-qacts">
                    <button className="st-btn quiet" disabled={intakeBusy} onClick={() => decideIntake(it, "retry")}>Retry</button>
                    <span className="st-note" style={{ fontSize: "11px", color: "#8e9db3" }}>{it.error || "no reason"}</span>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
        {total === 0 && <p className="st-qempty">No intake items yet. Add one from the capture panel above.</p>}
      </section>
    );
  }

  function GroupDraftsPanel() {
    const itemsIn = groupDrafts.reduce((n, d) => n + d.itemCount, 0);
    const listingsOut = groupDrafts.filter((d) => d.ebayListing?.id && !d.ebayListing.endedAt).length;
    const isStockApproved = (d) => Boolean(d.approved_at || d.approved || d.status === "ready" || d.status === "approved");
    const draftsPending = groupDrafts.filter((d) => d.status === "draft").length + stockVariationDrafts.filter((d) => !isStockApproved(d)).length;
    const approved = groupDrafts.filter((d) => d.status === "ready" || d.status === "approved").length + stockVariationDrafts.filter(isStockApproved).length;
    const slotsLeft = 250 - Math.max(0, ...groupDrafts.map((d) => (d.variations || []).filter((v) => !v.splitToSolo).length)); // eBay max per listing

    return (
      <section className="st-gdcap">
        <h2>Variation listing drafts</h2>
        <div className="st-gdcounts">
          <div className="st-gdcount"><b>{itemsIn}</b><span>Lounge items grouped</span></div>
          <div className="st-gdcount"><b>{approved}</b><span>approved drafts</span></div>
          <div className="st-gdcount"><b>{listingsOut}</b><span>Lounge listings out</span></div>
          <div className="st-gdcount"><b>{draftsPending}</b><span>drafts pending</span></div>
          <div className="st-gdcount"><b>{slotsLeft}</b><span>slots in largest Lounge group</span></div>
        </div>
        <div className="st-gd-summary">
          <b>{itemsIn}</b> Lounge items in <b>{groupDrafts.length}</b> variation groups; <b>{stockVariationDrafts.length}</b> hand-grouped stock drafts. eBay allows 2–250 options per listing. Only items Joshua hand-groups are eligible. eBay only; nothing changes until Confirm.
        </div>
        {groupError && <p className="st-err">{groupError}</p>}
        {groupDrafts.length === 0 && stockVariationDrafts.length === 0 && !groupBusy ? <p className="st-gd-empty">No variation listing drafts yet. Pick at least two Lounge drafts from the same brand by hand; approved groups appear here.</p> : (
          <>
            {groupDrafts.map((gd) => {
              const titleLen = gd.title.length;
              const overLimit = titleLen > 80;
              const isEditingTitle = editingTitle === gd.id;
              const handGrouped = gd.handGrouped !== false && !/^(?:(?:auto|automatic)(?:[:_-]|$)|(?:cards|diecast|comics|hygiene|apparel|figures|group|unknown|other):)/i.test(gd.groupKey || "") && !/:part-\d+$/i.test(gd.groupKey || "") && (gd.handGrouped === true || /^pick:/i.test(gd.groupKey || ""));
              const canPreview = handGrouped && (gd.status === "ready" || gd.status === "approved") && !gd.ebayListing;
              const previewKey = `groupId:${gd.id}`;
              return (
                <div className="st-gdraft" key={gd.id}>
                  <div className="st-gdhead">
                    {isEditingTitle ? (
                      <div className="st-gdtitle">
                        <input className="st-gd-input" type="text" defaultValue={gd.title} maxLength={80}
                          onBlur={(e) => { editTitleUI(gd.id, e.target.value); setEditingTitle(null); }}
                          onKeyDown={(e) => { if (e.key === "Enter") { e.target.blur(); } if (e.key === "Escape") { setEditingTitle(null); } }}
                        />
                        <div style={{ fontSize: "11px", color: overLimit ? "#e8917f" : "#8e9db3", marginTop: "4px" }}>
                          {titleLen} / 80 eBay chars{overLimit ? " — OVER LIMIT" : ""}
                        </div>
                        <button className="st-btn quiet" onClick={() => setEditingTitle(null)} style={{ fontSize: "11px", padding: "4px 8px" }}>Cancel</button>
                      </div>
                    ) : (
                      <div className="st-gdtitle" onClick={() => { if (!gd.ebayListing) setEditingTitle(gd.id); }} style={{ cursor: gd.ebayListing ? "default" : "pointer" }}>{gd.title}</div>
                    )}
                    <div className="st-gdmeta">{gd.lane} &middot; {gd.itemCount} variation&{gd.itemCount !== 1 ? "s" : ""} &middot; {gd.status}</div>
                    <div className="st-gdacts">
                      {gd.status === "draft" && (
                        <>
                          {handGrouped && <button className="st-btn primary" disabled={groupBusy} onClick={() => approveGroupDraftUI(gd.id)}>
                            Approve listing
                          </button>}
                          <button className="st-btn quiet" onClick={() => setEditingTitle(gd.id)}>Edit title</button>
                          <button className="st-btn quiet" onClick={() => setMakeVideoChoice({ items: groupDraftItems(gd), source: "group" })}>Make video</button>
                        </>
                      )}
                      {gd.status === "ready" && !gd.ebayListing && <span className="st-gdsolo">Approved — nothing posted</span>}
                      {gd.ebayListing && <span className="st-gdsolo">{gd.ebayListing.endedAt ? "Ended on eBay" : "Listed on eBay"}</span>}
                      {!handGrouped && <span className="st-gdmeta">Only hand-grouped drafts can be previewed.</span>}
                      {canPreview && <button type="button" className="st-btn quiet" aria-expanded={variationPreview?.id === previewKey} onClick={() => toggleVariationPreview("groupId", gd.id)}>See what eBay will show</button>}
                      {gd.ebayListing && <button type="button" className="st-btn quiet" aria-expanded={variationManage?.id === previewKey} onClick={() => toggleVariationManage("groupId", gd.id)}>{gd.ebayListing.endedAt ? "View eBay listing" : "Manage eBay listing"}</button>}
                    </div>
                  </div>
                {variationPreview?.id === previewKey && <div style={{ padding: "10px 12px" }}><EbayVariationPreview data={variationPreview.data} error={variationPreview.error} onPost={(check) => runVariationAction("groupId", gd.id, "post", { check })} /></div>}
                {variationManage?.id === previewKey && <div style={{ padding: "10px 12px" }}><EbayVariationManage data={variationManage.data} error={variationManage.error} onPullBack={(check) => runVariationAction("groupId", gd.id, "pullBack", { check })} onEdit={(fields) => runVariationAction("groupId", gd.id, "editOption", fields)} onRetryStock={(check) => runVariationAction("groupId", gd.id, "linkStock", { check })} /></div>}
                {gd.variations.map((v) => (
                  <div className="st-gdvar" key={v.itemId}>
                    <div className="st-gdthumb" title={v.name || ""}>
                      {v.photoUrl ? <img src={v.photoUrl} alt="" style={{ cursor: "pointer" }} onClick={() => setViewer(v)} /> : "no photo"}
                    </div>
                    <div className="st-gdname" title={v.name || ""} style={{ cursor: "pointer" }} onClick={() => setViewer(v)}>{v.name || "(unnamed)"}</div>
                    {v.splitToSolo && <div className="st-gdsolo">SPLIT TO SOLO</div>}
                    <div className="st-gdprice">
                      {v.priceSuggested != null ? `$${Number(v.priceSuggested).toFixed(2)}` : "—"}
                      {v.priceSource === "suggested" || (!v.priceSource && v.priceBasis === "real-data") ? <span style={{ color: "#8e9db3", fontSize: "11px", marginLeft: "6px" }}>suggested</span> : v.priceSuggested != null && <span style={{ color: "#8e9db3", fontSize: "11px", marginLeft: "6px" }}>you set</span>}
                    </div>
                    <div className="st-gdloc">{v.location || "no bin set"}</div>
                    <div className="st-gd-acts">
                      {gd.status === "draft" && !groupBusy && (
                        <>
                          <button className="st-btn quiet" onClick={() => removeVariationUI(gd.groupKey, v.itemId)}>Remove</button>
                          <button className="st-btn quiet" onClick={() => splitToSoloUI(gd.groupKey, v.itemId)}>Split to solo</button>
                          <input className="st-gd-input" type="number" step="0.01" min="0" placeholder="price" onChange={(e) => editVariationPriceUI(gd.groupKey, v.itemId, parseFloat(e.target.value) || null)} />
                          <input className="st-gd-input" type="text" placeholder="shelf/bin/box" onChange={(e) => editVariationLocationUI(gd.groupKey, v.itemId, e.target.value || null)} />
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
              )})}
              {stockVariationDrafts.map((draft) => {
                const previewKey = `parentSku:${draft.parent_sku}`;
                const approved = isStockApproved(draft);
                return (
                  <div className="st-gdraft" key={previewKey}>
                    <div className="st-gdhead">
                      <div className="st-gdtitle">{draft.title || draft.parent_sku}</div>
                      <div className="st-gdmeta">Hand-grouped stock draft · {draft.ebayListing ? draft.ebayListing.endedAt ? "ended on eBay" : "listed on eBay" : approved ? "approved" : "waiting for approval"}</div>
                      <div className="st-gdacts">
                        {!approved && !draft.ebayListing && <button type="button" className="st-btn primary" disabled={groupBusy} onClick={() => approveStockVariationUI(draft.parent_sku)}>Approve listing</button>}
                        {approved && !draft.ebayListing && <button type="button" className="st-btn quiet" aria-expanded={variationPreview?.id === previewKey} onClick={() => toggleVariationPreview("parentSku", draft.parent_sku)}>See what eBay will show</button>}
                        {draft.ebayListing && <button type="button" className="st-btn quiet" aria-expanded={variationManage?.id === previewKey} onClick={() => toggleVariationManage("parentSku", draft.parent_sku)}>{draft.ebayListing.endedAt ? "View eBay listing" : "Manage eBay listing"}</button>}
                      </div>
                    </div>
                    {variationPreview?.id === previewKey && <div style={{ padding: "10px 12px" }}><EbayVariationPreview data={variationPreview.data} error={variationPreview.error} onPost={(check) => runVariationAction("parentSku", draft.parent_sku, "post", { check })} /></div>}
                    {variationManage?.id === previewKey && <div style={{ padding: "10px 12px" }}><EbayVariationManage data={variationManage.data} error={variationManage.error} onPullBack={(check) => runVariationAction("parentSku", draft.parent_sku, "pullBack", { check })} onEdit={(fields) => runVariationAction("parentSku", draft.parent_sku, "editOption", fields)} onRetryStock={(check) => runVariationAction("parentSku", draft.parent_sku, "linkStock", { check })} /></div>}
                  </div>
                );
              })}
            </>
          )}
      </section>
    );
  }

  const viewerPanel = viewer ? (
    <div role="dialog" aria-modal="true" aria-label={viewer.name || "Photos"} onClick={() => setViewer(null)} style={{ position: "fixed", top: 0, right: 0, bottom: 0, left: 0, background: "rgba(0,0,0,0.85)", zIndex: 1000, overflowY: "auto", padding: 16 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ maxWidth: 720, margin: "0 auto", background: "#12171f", color: "#f3f1ea", borderRadius: 14, padding: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 18 }}>{viewer.name || "Option"}</h3>
          <button type="button" onClick={() => setViewer(null)} style={{ padding: "8px 14px", fontWeight: 700, cursor: "pointer" }}>Close</button>
        </div>
        <p style={{ margin: "6px 0 12px", fontSize: 13 }}>{viewer.priceSuggested != null ? `Suggested $${viewer.priceSuggested}` : "No price yet"}</p>
        <div style={{ display: "grid", gap: 10 }}>
          {(viewer.photos && viewer.photos.length ? viewer.photos : [viewer.photoUrl]).filter(Boolean).map((src, n) => (
            <img key={src + n} src={src} alt={`${viewer.name || "Option"} photo ${n + 1}`} style={{ width: "100%", borderRadius: 10 }} />
          ))}
        </div>
      </div>
    </div>
  ) : null;
  const shell = (children) => <main className="st-root"><style dangerouslySetInnerHTML={{ __html: CSS }} />{children}{viewerPanel}</main>;
  if (!data && error) return shell(<div className="st-body"><p className="st-err">{error}</p><GroupDraftsPanel /></div>);
  if (!data) return shell(<div className="st-body"><p className="st-note">Loading your stock…</p><GroupDraftsPanel /></div>);

  const total = Object.values(data.summary).reduce((n, s) => n + s.items, 0);
  const onHand = ["intake", "needs_review", "ready", "listed"].reduce((n, k) => n + data.summary[k].units, 0);
  const countLocked = editing && (editing.item.stage === "listed" || editing.item.stage === "sold");

  return shell(
    <>
      <header className="st-top">
        <h1>In-house stock</h1>
        <p>{plural(total, "item")} · {plural(onHand, "unit")} on hand · <a className="st-link" href="/storefronts">Storefronts</a> · <a className="st-link" href="/listofa">Listofa tools</a> · <a className="st-link" href="/research">Product finder</a> · <a className="st-link" href="/gift-cards">Gift Card Deals</a></p>
      </header>

      <div className="st-body">
        <StockAlertsPanel />

        <CapturePanel busy={busy} onSaved={itemSaved} />
        <QueuePanel />
        <GroupDraftsPanel />

        <div className="st-stages" role="group" aria-label="Stage">
          {data.stages.map((s) => (
            <button key={s.id} className="st-stage" aria-pressed={stage === s.id} onClick={() => setStage(s.id)}>
              <b>{data.summary[s.id].items}</b><span>{s.label}</span><small>{plural(data.summary[s.id].units, "unit")}</small>
            </button>
          ))}
        </div>

        <div role="status" aria-live="polite">
          {error ? <p className="st-err">{error}</p> : <p className="st-note">{notice || STAGE_HELP[stage]}</p>}
        </div>

        {tickedSkus.length > 0 && (
          <div className="st-cap" role="status" aria-label="Ticked items">
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
              <b>{tickedSkus.length} {tickedSkus.length === 1 ? "item" : "items"} ticked</b>
              <span className="st-note">Tick 1 item for a single stock commercial, or 3 to 6 of one category for one roundup commercial.</span>
              <button
                className="st-btn primary"
                onClick={() =>
                  setMakeVideoChoice({
                    items: data.items.filter((row) => tickedSkus.includes(row.sku)).map(draftItemFromRow),
                    source: "ticked",
                  })
                }
              >
                Make video
              </button>
              <button className="st-btn quiet" onClick={() => setTickedSkus([])}>Clear ticks</button>
            </div>
          </div>
        )}

        <section aria-label={`${stage} items`}>
          {shown.length
            ? shown.map((item) => <Row key={item.sku} item={item} busy={busy} ticked={tickedSkus.includes(item.sku)} onToggleTick={toggleTicked} onOpen={(row) => setViewer({ name: row.title, photos: Array.isArray(row.image_urls) && row.image_urls.length ? row.image_urls : [row.image_url], priceSuggested: Number(row.price) > 0 ? row.price : null })} onAct={act} onEdit={openEdit} onPhoto={addPhoto} onFindPhoto={openFinder} onVideo={(row) => setVideoItem({ listingId: row.ebay_listing_id, sku: row.sku, title: row.title, slug: row.slug, price: row.price, listedOnEbay: row.source === "ebay" })} onMakeVideo={(row) => setMakeVideoChoice({ items: [draftItemFromRow(row)], source: "row" })} />)
            : <p className="st-empty">Nothing here.</p>}
        </section>
      </div>

      <dialog className="st-dlg" ref={finderRef} onClose={() => setFinder(null)}>
        {finder && (
          <div className="st-finder">
            <h3>Find stock photo — {finder.item.title}</h3>
            <p className="st-note">Free photos only, each with its source and licence. Nothing is used until you tap one. Tap one and it becomes photo 1 — your own tag and condition photos stay after it and are never removed.</p>
            {finder.status === "searching" && <p className="st-note">Searching free sources…</p>}
            {finder.status === "blocked-used" && <p className="st-finder-warn">{finder.warning}</p>}
            {finder.status === "error" && <p className="st-err">{finder.error}</p>}
            {finder.error && finder.status !== "error" && <p className="st-err">{finder.error}</p>}
            {finder.status === "ready" && !finder.candidates.length && <p className="st-note">No free stock photos found for this item yet. Your own photos are unchanged — try Take photo instead.</p>}
            {finder.status === "ready" && finder.candidates.length > 0 && (
              <div className="st-finder-grid">
                {finder.candidates.map((c, i) => (
                  <button key={`${c.url}-${i}`} type="button" className="st-finder-card" onClick={() => useStockPhoto(c)} aria-label={`Use stock photo ${i + 1}: ${c.title || c.source}`}>
                    <img src={c.thumbUrl || c.url} alt="" loading="lazy" />
                    {c.title ? <b>{c.title}</b> : null}
                    <span>{c.source}</span>
                    <span>{c.licence}</span>
                    <span>Tap to use as photo 1</span>
                  </button>
                ))}
              </div>
            )}
            {finder.status === "using" && <p className="st-note">Saving photo 1…</p>}
            <div className="st-dlg-acts">
              <button type="button" className="st-btn quiet" onClick={() => setFinder(null)} disabled={finder.status === "using"}>Close</button>
            </div>
          </div>
        )}
      </dialog>

      <dialog className="st-dlg" ref={dialogRef} onClose={() => setEditing(null)}>
        {editing && (
          <form onSubmit={saveEdit}>
            <h3>Edit item</h3>
            <div className="st-dlg-grid">
              <label className="st-f">Item name<input value={editing.fields.title} onChange={(e) => setField("title", e.target.value)} maxLength={255} required /></label>
              <label className="st-f">Your price<input type="number" min="0" step="0.01" value={editing.fields.price} onChange={(e) => setField("price", e.target.value)} /></label>
              <label className="st-f">How many{countLocked ? " (kept by the automatic sync)" : ""}<input type="number" min="0" step="1" value={editing.fields.quantity} disabled={countLocked} onChange={(e) => setField("quantity", e.target.value)} /></label>
              <label className="st-f">Condition
                <select value={editing.fields.condition} onChange={(e) => setField("condition", e.target.value)}>
                  <option value="">Not set</option>
                  {[...new Set([...CONDITIONS, editing.fields.condition].filter(Boolean))].map((c) => <option key={c}>{c}</option>)}
                </select>
              </label>
              <label className="st-f">Where it is kept<input value={editing.fields.location} onChange={(e) => setField("location", e.target.value)} maxLength={80} /></label>
              <label className="st-f">What you paid<input type="number" inputMode="decimal" min="0" step="0.01" value={editing.fields.cost} onChange={(e) => setField("cost", e.target.value)} /></label>
              <label className="st-f">Description<textarea rows={3} value={editing.fields.description} onChange={(e) => setField("description", e.target.value)} maxLength={4000} /></label>
            </div>
            <div className="st-dlg-acts">
              <button type="button" className="st-btn quiet" onClick={() => setEditing(null)} disabled={busy}>Cancel</button>
              <button className="st-btn primary" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
            </div>
          </form>
        )}
      </dialog>
      <EbayListingVideoPanel
        listing={videoItem}
        onClose={() => setVideoItem(null)}
        onLive={(res) => setNotice(`Video live on ${videoItem?.title || videoItem?.sku} (${res.videoId}).`)}
      />
      {makeVideoChoice && (
        <StockCommercialChoice
          items={makeVideoChoice.items}
          onJustItems={handleJustItems}
          onStockCommercial={handleStockCommercial}
          onClose={() => setMakeVideoChoice(null)}
        />
      )}
      {makeVideoError && <p className="st-err">{makeVideoError}</p>}
      {makeVideoMessage && <p className="st-note">{makeVideoMessage}</p>}
    </>
  );
}
