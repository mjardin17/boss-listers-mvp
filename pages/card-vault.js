import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/router";
import { authedFetch, requireSession } from "../lib/clientAuth";
import BackgroundRemovalTool from "../components/BackgroundRemovalTool";

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result || "");
      const base64 = value.includes(",") ? value.split(",")[1] : value;
      if (base64) resolve(base64);
      else reject(new Error("Could not read this photo."));
    };
    reader.onerror = () => reject(new Error("Could not read this photo."));
    reader.readAsDataURL(file);
  });
}

function titleFor(card) {
  const fields = card?.fields || {};
  return [fields.year, fields.set, fields.player, fields.cardNumber ? `#${fields.cardNumber}` : null]
    .filter(Boolean)
    .join(" · ") || "Trading card";
}

function imageType(file) {
  return file?.type || "image/jpeg";
}

function marketMoney(value) {
  return value == null || !Number.isFinite(Number(value)) ? "No price" : `$${Number(value).toFixed(2)}`;
}
function signedMoney(value) {
  if (value == null || !Number.isFinite(Number(value))) return "Not enough history";
  const amount = Number(value);
  return `${amount > 0 ? "+" : amount < 0 ? "−" : ""}$${Math.abs(amount).toFixed(2)}`;
}
function ValueHistoryChart({ history = [] }) {
  const points = history.filter((row) => row.total != null && Number.isFinite(Number(row.total)));
  if (points.length < 2) return null;
  const values = points.map((row) => Number(row.total));
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const coordinates = values.map((value, index) => {
    const x = 12 + index * (576 / Math.max(1, values.length - 1));
    const y = 132 - ((value - min) / span) * 108;
    return `${x},${y}`;
  }).join(" ");
  return <svg viewBox="0 0 600 150" role="img" aria-label="Daily card collection market value history" style={{ width: "100%", height: "auto", display: "block" }}>
    <line x1="12" x2="588" y1="132" y2="132" stroke="var(--border, #3a4252)" />
    <polyline points={coordinates} fill="none" stroke="var(--accent-strong, #34d399)" strokeWidth="3" strokeLinejoin="round" strokeLinecap="round" />
    {points.map((row, index) => <circle key={row.date} cx={12 + index * (576 / Math.max(1, points.length - 1))} cy={132 - ((Number(row.total) - min) / span) * 108} r="3.5" fill="var(--accent-strong, #34d399)"><title>{row.date}: ${Number(row.total).toFixed(2)}</title></circle>)}
    <text x="12" y="148" fill="currentColor" fontSize="10">{points[0].date}</text>
    <text x="588" y="148" textAnchor="end" fill="currentColor" fontSize="10">{points.at(-1).date}</text>
  </svg>;
}

export default function CardVaultPage() {
  const router = useRouter();
  const [ready, setReady] = useState(false);
  const [listingBusyId, setListingBusyId] = useState("");
  const [listError, setListError] = useState("");
  const [cards, setCards] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [frontFile, setFrontFile] = useState(null);
  const [backFile, setBackFile] = useState(null);
  const [frontCutout, setFrontCutout] = useState(null);
  const [frontPreview, setFrontPreview] = useState("");
  const [backPreview, setBackPreview] = useState("");
  const [fields, setFields] = useState({ player: "", set: "", year: "", cardNumber: "", cardGame: "Pokémon" });
  const [price, setPrice] = useState("");
  const [onHand, setOnHand] = useState("1");
  const [location, setLocation] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [reelBusyId, setReelBusyId] = useState("");
  const [reelErrors, setReelErrors] = useState({});
  const [reelUrls, setReelUrls] = useState({});
  const [showcaseMode, setShowcaseMode] = useState(false);
  const [valueData, setValueData] = useState(null);
  const [valueLoading, setValueLoading] = useState(true);
  const [valueError, setValueError] = useState("");
  const [valuePickBusyId, setValuePickBusyId] = useState("");
  const [valuePickErrors, setValuePickErrors] = useState({});

  async function loadValueData() {
    try {
      const response = await authedFetch("/api/card-vault/value");
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not load collection values.");
      setValueData(data);
      setValueError("");
    } catch (err) {
      setValueError(err.message || "Could not load collection values.");
    } finally {
      setValueLoading(false);
    }
  }

  async function chooseExactValue(card, value) {
    if (!value || valuePickBusyId) return;
    setValuePickBusyId(card.cardId);
    setValuePickErrors((current) => ({ ...current, [card.cardId]: "" }));
    try {
      const response = await authedFetch("/api/card-vault/value", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cardId: card.cardId, productId: value.productId, subTypeName: value.subTypeName }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not save that exact card choice.");
      await loadValueData();
    } catch (err) {
      setValuePickErrors((current) => ({ ...current, [card.cardId]: err.message || "Could not save that exact card choice." }));
    } finally {
      setValuePickBusyId("");
    }
  }

  useEffect(() => {
    if (requireSession()) setReady(true);
  }, []);

  useEffect(() => {
    if (!ready) return;
    loadValueData();
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    setLoading(true);
    authedFetch("/api/card-vault")
      .then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.ok) throw new Error(data.error || "Could not load the Card Vault.");
        if (!cancelled) setCards(Array.isArray(data.cards) ? data.cards : []);
      })
      .catch((err) => { if (!cancelled) setError(err.message || "Could not load the Card Vault."); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [ready]);

  useEffect(() => {
    if (!frontFile) {
      setFrontPreview("");
      return undefined;
    }
    const url = URL.createObjectURL(frontFile);
    setFrontPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [frontFile]);

  useEffect(() => {
    if (!backFile) {
      setBackPreview("");
      return undefined;
    }
    const url = URL.createObjectURL(backFile);
    setBackPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [backFile]);

  function updateField(event) {
    const { name, value } = event.target;
    setFields((current) => ({ ...current, [name]: value }));
  }

  async function handleAddCard(event) {
    event.preventDefault();
    if (!frontFile) {
      setError("Choose a front photo for the card.");
      return;
    }
    if (!fields.player.trim() || !fields.set.trim() || !fields.year.trim() || !fields.cardNumber.trim()) {
      setError("Enter the card name, set, year, and card number from the card itself.");
      return;
    }
    if (!confirmed) {
      setError("Confirm the card facts before adding a reel-ready vault card.");
      return;
    }
    const handCount = Number(onHand);
    const enteredPrice = price === "" ? null : Number(price);
    if (!Number.isInteger(handCount) || handCount < 1) {
      setError("Copies on hand must be a whole number of 1 or more.");
      return;
    }
    if (enteredPrice !== null && (!Number.isFinite(enteredPrice) || enteredPrice < 0)) {
      setError("Enter a valid customer-entered price or leave the price blank.");
      return;
    }

    setSaving(true);
    setError("");
    setSuccess("");
    try {
      const payload = {
        fields: { ...fields, identificationStatus: "confirmed" },
        confirmed: true,
        onHand: handCount,
        listed: 0,
        location: location.trim() || "Unassigned",
        frontImageBase64: await fileToBase64(frontFile),
        frontImageMediaType: imageType(frontFile),
        frontImageFilename: frontFile.name || "card-front.jpg",
      };
      if (backFile) {
        payload.backImageBase64 = await fileToBase64(backFile);
        payload.backImageMediaType = imageType(backFile);
        payload.backImageFilename = backFile.name || "card-back.jpg";
      }
      if (frontCutout?.cutoutFile) {
        payload.frontCutoutBase64 = await fileToBase64(frontCutout.cutoutFile);
        payload.frontCutoutMediaType = "image/png";
      }
      // Deliberately omitted unless the customer typed a price here.
      if (enteredPrice !== null) payload.price = enteredPrice;

      const response = await authedFetch("/api/card-vault", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not save the card.");
      setCards((current) => [data.card, ...current.filter((card) => card.id !== data.card.id)]);
      setSuccess("Card saved in your private vault. Nothing was listed or posted.");
      loadValueData();
      setFrontFile(null);
      setBackFile(null);
      setFrontCutout(null);
      setFields({ player: "", set: "", year: "", cardNumber: "", cardGame: "Pokémon" });
      setPrice("");
      setOnHand("1");
      setLocation("");
      setConfirmed(false);
    } catch (err) {
      setError(err.message || "Could not save the card.");
    } finally {
      setSaving(false);
    }
  }

  // "List this": the vault card has never had a way to be listed. This copies its
  // private photos to the public bucket once, builds a real products row, and opens
  // the listing page already filled in — nothing posts until OK is pressed there.
  async function handleListThis(card) {
    if (listingBusyId) return;
    setListingBusyId(card.id);
    setListError("");
    try {
      const response = await authedFetch(`/api/card-vault/${encodeURIComponent(card.id)}/list-this`, { method: "POST" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not prepare this card for listing");
      router.push(`/channels/create-listing?sku=${encodeURIComponent(data.product_sku)}`);
    } catch (err) {
      setListError(err.message);
      setListingBusyId("");
    }
  }

  async function handleMakeReel(card) {
    setReelBusyId(card.id);
    setReelErrors((current) => ({ ...current, [card.id]: "" }));
    try {
      const response = await authedFetch(`/api/card-vault/${encodeURIComponent(card.id)}/reel`, { method: "POST" });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok || !data.downloadUrl) throw new Error(data.error || "Reel render failed.");
      setReelUrls((current) => ({ ...current, [card.id]: data.downloadUrl }));
      setCards((current) => current.map((item) => item.id === card.id
        ? { ...item, showcaseReelPath: data.reelPath, showcaseReelUrl: data.downloadUrl }
        : item));
    } catch (err) {
      setReelErrors((current) => ({ ...current, [card.id]: err.message || "Reel render failed." }));
    } finally {
      setReelBusyId("");
    }
  }

  if (!ready) return null;

  const fieldStyle = {
    width: "100%",
    marginTop: 4,
    padding: 9,
    color: "inherit",
    background: "var(--surface-2, #1f2430)",
    border: "1px solid var(--border, #2a3142)",
    borderRadius: 7,
  };
  const whiteSquare = {
    width: "100%",
    maxWidth: 150,
    aspectRatio: "1 / 1",
    objectFit: "contain",
    background: "#fff",
    borderRadius: 8,
  };
  const valueByCardId = new Map((valueData?.cards || []).map((item) => [item.cardId, item]));
  const periodChanges = [
    ["Since yesterday", valueData?.changes?.yesterday],
    ["7 days", valueData?.changes?.days7],
    ["30 days", valueData?.changes?.days30],
  ];

  return (
    <main className="app-shell" style={{ maxWidth: 1120, paddingBottom: 56 }}>
      <header className="topbar">
        <div>
          <p className="eyebrow">BossListers · Jardin&apos;s Outpost</p>
          <h1 style={{ margin: 0 }}>Card Vault</h1>
          <p className="muted" style={{ fontSize: 13, marginBottom: 0 }}>Private card photos and facts · no auto-listing or auto-posting</p>
        </div>
        <nav style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="nav-link" onClick={() => setShowcaseMode((on) => !on)}>
            {showcaseMode ? "Exit showcase" : "Card showcase mode"}
          </button>
          <Link className="nav-link" href="/card-scan">Scan a card</Link>
          <Link className="nav-link" href="/inventory">Inventory</Link>
          <Link className="nav-link" href="/omni-lister">Omni Lister</Link>
        </nav>
      </header>

      <section className="panel" aria-label="Card collection market value" style={{ margin: "0 0 24px" }}>
        <h2 style={{ marginTop: 0 }}>Collection value over time</h2>
        {valueLoading && <p className="muted">Loading saved market values…</p>}
        {valueError && <p role="alert" style={{ color: "var(--danger, #f87171)" }}>{valueError}</p>}
        {valueData && <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
            <div><span className="muted">Latest collection value</span><div style={{ fontSize: 24, fontWeight: 750 }}>{valueData.totalToday == null ? "No priced cards yet" : marketMoney(valueData.totalToday)}</div>{valueData.latestDate && <small className="muted">As of {valueData.latestDate}</small>}</div>
            <div><span className="muted">Cards counted</span><div style={{ fontSize: 21, fontWeight: 700 }}>{valueData.countedCards} <small className="muted">of {valueData.totalCards}</small></div></div>
            <div><span className="muted">Not counted</span><div style={{ fontSize: 21, fontWeight: 700 }}>{valueData.notCountedCards}</div></div>
          </div>
          {valueData.startedToday && <p role="status" className="muted" style={{ marginBottom: 6 }}>Started today — the chart will appear after another daily snapshot.</p>}
          {!valueData.history?.length && <p className="muted">No saved daily market-value snapshot yet. The scheduled sync creates the first one.</p>}
          {valueData.history?.length > 1 && <ValueHistoryChart history={valueData.history} />}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 10, marginTop: 8 }}>
            {periodChanges.map(([label, change]) => <div key={label} style={{ borderTop: "1px solid var(--border, #333b4c)", paddingTop: 8 }}>
              <strong>{label}</strong>
              <div>Total value change: <b>{signedMoney(change?.totalChange)}</b></div>
              {change && <small className="muted">From {change.fromDate} · same-card price change: {signedMoney(change.sameCardPriceChange)} · added cards ${Number(change.addedCardsValue).toFixed(2)} · removed cards −${Number(change.removedCardsValue).toFixed(2)} · added copies ${Number(change.addedCopiesValue).toFixed(2)} · removed copies −${Number(change.removedCopiesValue).toFixed(2)} · newly priced ${Number(change.newlyPricedValue).toFixed(2)} · newly unpriced −${Number(change.newlyUnpricedValue).toFixed(2)}</small>}
            </div>)}
          </div>
          <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>TCGCSV market price, any condition. Collection value uses on-hand copies. Customer-entered prices are not changed. Sports cards have no free allowed price source; graded cards have no free price.</p>
        </>}
      </section>

      <section className="panel" style={{ marginBottom: 24 }}>
        <h2 style={{ marginTop: 0 }}>Add a card</h2>
        <p className="panel-sub">Original images are stored privately under your Supabase user folder. A price is optional and is saved only if you type it.</p>
        <form onSubmit={handleAddCard}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12 }}>
            <label>Card name / character *<input name="player" value={fields.player} onChange={updateField} style={fieldStyle} maxLength={200} required /></label>
            <label>Set *<input name="set" value={fields.set} onChange={updateField} style={fieldStyle} maxLength={200} required /></label>
            <label>Year *<input name="year" value={fields.year} onChange={updateField} style={fieldStyle} maxLength={20} required /></label>
            <label>Card number *<input name="cardNumber" value={fields.cardNumber} onChange={updateField} style={fieldStyle} maxLength={40} required /></label>
            <label>Game / sport<input name="cardGame" value={fields.cardGame} onChange={updateField} style={fieldStyle} maxLength={80} /></label>
            <label>Copies on hand<input type="number" min="1" step="1" value={onHand} onChange={(event) => setOnHand(event.target.value)} style={fieldStyle} /></label>
            <label>Storage location<input value={location} onChange={(event) => setLocation(event.target.value)} style={fieldStyle} maxLength={120} placeholder="Unassigned" /></label>
            <label>Customer-entered price (optional)<input type="number" min="0" step="0.01" value={price} onChange={(event) => setPrice(event.target.value)} style={fieldStyle} placeholder="Leave blank for no price" /></label>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: 14, marginTop: 16 }}>
            <label>Front photo *<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setFrontFile(event.target.files?.[0] || null)} style={{ display: "block", marginTop: 6 }} /></label>
            <label>Back photo (optional)<input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setBackFile(event.target.files?.[0] || null)} style={{ display: "block", marginTop: 6 }} /></label>
          </div>
          {(frontPreview || backPreview) && (
            <div style={{ display: "flex", gap: 12, marginTop: 12, flexWrap: "wrap" }}>
              {frontPreview && <img src={frontPreview} alt="Front photo preview" style={{ ...whiteSquare, objectFit: "contain", aspectRatio: "auto", maxHeight: 220 }} />}
              {backPreview && <img src={backPreview} alt="Back photo preview" style={{ ...whiteSquare, objectFit: "contain", aspectRatio: "auto", maxHeight: 220 }} />}
            </div>
          )}
          {frontFile && (
            <BackgroundRemovalTool
              file={frontFile}
              disabled={saving}
              onApply={setFrontCutout}
              onUndo={() => setFrontCutout(null)}
              compact
            />
          )}
          <label style={{ display: "flex", gap: 9, alignItems: "flex-start", marginTop: 14, fontSize: 13 }}>
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} style={{ marginTop: 2 }} />
            I have checked and confirm these card facts. This is required before a reel can be generated.
          </label>
          {error && <p role="alert" style={{ color: "var(--danger, #f87171)" }}>{error}</p>}
          {success && <p role="status" style={{ color: "var(--accent-strong, #34d399)" }}>{success}</p>}
          <button type="submit" className="btn-primary" disabled={saving} style={{ marginTop: 12 }}>
            {saving ? "Saving privately…" : "Add to Card Vault"}
          </button>
        </form>
      </section>

      <section>
        <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
          <h2 style={{ marginBottom: 0 }}>{showcaseMode ? "Card showcase" : "Your cards"}</h2>
          <button type="button" className="btn-primary" onClick={() => setShowcaseMode((on) => !on)}>
            {showcaseMode ? "Back to vault list" : "Open card showcase mode"}
          </button>
        </div>
        {showcaseMode && (
          <p className="muted" style={{ fontSize: 13 }}>
            Showcase uses the photo and facts already stored on each card. Making a reel does not publish or change a price.
          </p>
        )}
        {loading && <p>Loading your private vault…</p>}
        {!loading && !cards.length && <p className="muted">No cards yet. Add one above or scan a card to save it here.</p>}
        {listError && <p role="alert" style={{ color: "var(--danger, #f87171)", fontSize: 13 }}>{listError}</p>}
        <div style={{ display: "grid", gridTemplateColumns: showcaseMode ? "repeat(auto-fit, minmax(320px, 1fr))" : "repeat(auto-fit, minmax(270px, 1fr))", gap: 16, marginTop: 16 }}>
          {cards.map((card) => {
            const reelUrl = reelUrls[card.id] || card.showcaseReelUrl || "";
            const itemPrice = typeof card.price === "number" && Number.isFinite(card.price) && card.price > 0
              ? card.price.toFixed(2)
              : null;
            const valuation = valueByCardId.get(String(card.id));
            return (
              <article key={card.id} className="panel" style={{ padding: 16 }}>
                {card.frontImageUrl && <img src={card.frontImageUrl} alt={`${titleFor(card)} front`} style={{ width: "100%", maxHeight: 300, objectFit: "contain", background: "#fff", borderRadius: 8 }} />}
                <h3 style={{ fontSize: 17, margin: "12px 0 6px" }}>{titleFor(card)}</h3>
                <p className="muted" style={{ fontSize: 12, margin: "0 0 8px" }}>
                  {card.fields?.cardGame || card.fields?.sport || "Trading card"} · {card.onHand} on hand · {card.location || "Unassigned"}
                </p>
                {itemPrice && <p style={{ fontWeight: 700, margin: "6px 0" }}>Customer-entered price: ${itemPrice}</p>}
                {valuation && <div style={{ borderTop: "1px solid var(--border, #333b4c)", marginTop: 9, paddingTop: 8 }}>
                  {valuation.marketPrice != null
                    ? <p style={{ margin: 0, fontWeight: 700 }}>Market price, any condition: {marketMoney(valuation.marketPrice)} × {valuation.onHand} = {marketMoney(valuation.total)}</p>
                    : <p style={{ margin: 0, fontWeight: 700 }}>{valuation.status}</p>}
                  {valuation.matchStatus === "needs_pick" && valuation.choices.length > 0 && <label style={{ display: "block", marginTop: 7, fontSize: 12 }}>
                    Pick the exact card and finish (selection is remembered)
                    <select defaultValue="" disabled={valuePickBusyId === valuation.cardId} onChange={(event) => {
                      const choice = valuation.choices.find((option) => `${option.productId}|${option.subTypeName}` === event.target.value);
                      if (choice) chooseExactValue(valuation, choice);
                    }} style={fieldStyle}>
                      <option value="">Choose product and finish…</option>
                      {valuation.choices.map((choice) => <option key={`${choice.productId}|${choice.subTypeName}`} value={`${choice.productId}|${choice.subTypeName}`}>
                        {choice.groupName} · {choice.productName} · {choice.subTypeName} · {choice.marketPrice == null ? "no price" : marketMoney(choice.marketPrice)}
                      </option>)}
                    </select>
                  </label>}
                  {valuePickBusyId === valuation.cardId && <small className="muted">Saving exact match…</small>}
                  {valuePickErrors[valuation.cardId] && <p role="alert" style={{ color: "var(--danger, #f87171)", fontSize: 12 }}>{valuePickErrors[valuation.cardId]}</p>}
                  <small className="muted" style={{ display: "block", marginTop: 4 }}>Customer-entered price above is separate and is never overwritten.</small>
                </div>}
                {card.needsReview && <p style={{ color: "#fbbf24", fontSize: 12 }}>Confirm the card facts before making a reel.</p>}
                <button
                  type="button"
                  className="btn-primary"
                  disabled={Boolean(listingBusyId)}
                  onClick={() => handleListThis(card)}
                  title="Opens the listing page already filled in — check it, then press OK"
                  style={{ width: "100%", marginTop: 8 }}
                >
                  {listingBusyId === card.id ? "Preparing listing…" : "List this"}
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  disabled={Boolean(reelBusyId) || Boolean(card.needsReview) || !card.frontImage}
                  onClick={() => handleMakeReel(card)}
                  style={{ width: "100%", marginTop: 8 }}
                >
                  {reelBusyId === card.id ? "Rendering 12-second reel…" : "Make reel"}
                </button>
                {reelErrors[card.id] && <p role="alert" style={{ color: "var(--danger, #f87171)", fontSize: 12 }}>{reelErrors[card.id]}</p>}
                {reelUrl && (
                  <div style={{ marginTop: 12 }}>
                    <video src={reelUrl} controls playsInline style={{ width: "100%", borderRadius: 8, background: "#000" }} />
                    <a href={reelUrl} download={`${card.id}-showcase.mp4`} style={{ display: "inline-block", marginTop: 9 }}>
                      Download MP4
                    </a>
                  </div>
                )}
                <p className="muted" style={{ fontSize: 11, marginBottom: 0, marginTop: 10 }}>
                  Rendering does not publish, post, or add a price.
                </p>
              </article>
            );
          })}
        </div>
      </section>
    </main>
  );
}
