import { useEffect, useRef, useState } from "react";
import CardTeam from "../components/CardTeam";
import Link from "next/link";
import { requireSession, authedFetch, clearSession } from "../lib/clientAuth";
import { toInventoryCardDetails } from "../lib/cardFields";
import BackgroundRemovalTool from "../components/BackgroundRemovalTool";

const STATUS_LABEL = {
  confirmed: "Confirmed",
  likely: "Likely match",
  needs_review: "Needs your confirmation",
  unknown: "Could not identify",
};

const STATUS_COLOR = {
  confirmed: "var(--accent, #34d399)",
  likely: "#f59e0b",
  needs_review: "#f59e0b",
  unknown: "var(--danger, #f87171)",
};

function FieldRow({ label, value }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.8rem", padding: "0.35rem 0", borderBottom: "1px solid var(--border, #2a3142)" }}>
      <span style={{ color: "var(--muted, #9aa3b5)" }}>{label}</span>
      <span style={{ fontWeight: 600 }}>{String(value)}</span>
    </div>
  );
}

function CardFieldsSummary({ fields }) {
  return (
    <div>
      <FieldRow label="Player / Character" value={fields.player} />
      <FieldRow label="Team" value={fields.team} />
      <FieldRow label="Sport / Game" value={fields.cardGame || fields.sport} />
      <FieldRow label="Year" value={fields.year} />
      <FieldRow label="Manufacturer" value={fields.manufacturer} />
      <FieldRow label="Set" value={fields.set} />
      <FieldRow label="Card Number" value={fields.cardNumber} />
      <FieldRow label="Parallel / Variant" value={fields.parallel || fields.variant} />
      <FieldRow label="Serial Number" value={fields.serialNumber} />
      <FieldRow label="Rookie Card" value={fields.rookieCard ? "Yes" : null} />
      <FieldRow label="Autograph" value={fields.autograph ? "Yes" : null} />
      <FieldRow label="Memorabilia/Relic" value={fields.memorabilia ? "Yes" : null} />
      <FieldRow label="Grading" value={fields.graded ? `${fields.gradingCompany} ${fields.grade}` : fields.graded === false ? "Raw (ungraded)" : null} />
      <FieldRow label="Certification #" value={fields.certificationNumber} />
      <FieldRow label="Condition Notes" value={fields.conditionNotes} />
    </div>
  );
}

function ValuationPanel({ valuation }) {
  if (valuation.status === "insufficient") {
    return (
      <div style={{ padding: "1rem", background: "var(--surface, #181b24)", borderRadius: "var(--radius, 10px)", border: "1px solid var(--border, #2a3142)" }}>
        <p style={{ fontSize: "0.85rem", fontWeight: 600, marginBottom: "0.5rem" }}>
          BossLister could not establish a reliable value for this exact card.
        </p>
        <p style={{ fontSize: "0.78rem", color: "var(--muted, #9aa3b5)" }}>
          Confirm the card identity or connect an approved pricing-data provider.
        </p>
        {valuation.explanation && (
          <p style={{ fontSize: "0.72rem", color: "var(--muted, #9aa3b5)", marginTop: "0.5rem", fontStyle: "italic" }}>
            {valuation.explanation}
          </p>
        )}
      </div>
    );
  }

  return (
    <div style={{ padding: "1rem", background: "var(--surface, #181b24)", borderRadius: "var(--radius, 10px)", border: "1px solid var(--border, #2a3142)" }}>
      <p style={{ fontSize: "0.7rem", textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--muted, #9aa3b5)" }}>
        Provider market estimate — not a verified sale
      </p>
      <p style={{ fontSize: "1.4rem", fontWeight: 700, margin: "0.25rem 0" }}>${valuation.market}</p>
      {(valuation.low != null || valuation.high != null) && (
        <p style={{ fontSize: "0.75rem", color: "var(--muted, #9aa3b5)" }}>
          Range: ${valuation.low ?? "?"} – ${valuation.high ?? "?"}
        </p>
      )}
      <p style={{ fontSize: "0.7rem", color: "var(--muted, #9aa3b5)", marginTop: "0.5rem" }}>
        Source: {valuation.provider} · {new Date(valuation.fetchedAt).toLocaleString()}
      </p>
    </div>
  );
}


// Gallery photos from a phone are often 5-12 MB; the server takes up to 4 MB. Shrink to a sharp
// 2000px JPEG in the browser (plenty for reading a card). Falls back to the original if it can't decode.
async function shrinkPhoto(file, maxSide = 2000) {
  if (!file || (file.size <= 2.5 * 1024 * 1024 && /jpe?g|png|webp/i.test(file.type))) return file;
  try {
    const url = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = reject; i.src = url; });
    const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    URL.revokeObjectURL(url);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    if (!blob) return file;
    return new File([blob], (file.name || "card").replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || "");
      const base64 = result.includes(",") ? result.split(",")[1] : result;
      if (!base64) reject(new Error("Failed to read image"));
      else resolve(base64);
    };
    reader.onerror = () => reject(new Error("Failed to read image"));
    reader.readAsDataURL(file);
  });
}

function buildCardTitle(fields) {
  if (!fields) return "Trading Card";
  return [
    fields.year,
    fields.set,
    fields.player,
    fields.cardNumber ? `#${fields.cardNumber}` : null,
    fields.variant || fields.parallel,
    fields.graded ? `${fields.gradingCompany || ""} ${fields.grade || ""}`.trim() : null,
  ].filter(Boolean).join(" ") || "Trading Card";
}

function buildCardSku(fields) {
  const slug = (value) => String(value || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24);
  return ["CARD", slug(fields?.set) || "ITEM", slug(fields?.cardNumber) || "X", slug(fields?.grade) || "RAW", Date.now().toString(36).toUpperCase()].join("-");
}

export default function CardScan() {
  const [ready, setReady] = useState(false);
  const [frontPhoto, setFrontPhoto] = useState(null); // { file, previewUrl }
  const [backPhoto, setBackPhoto] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null); // { identification, valuation, requiresConfirmation }
  const [selectedCandidateIndex, setSelectedCandidateIndex] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const [confirmedValuation, setConfirmedValuation] = useState(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [savedProduct, setSavedProduct] = useState(null);
  const [savePrice, setSavePrice] = useState("");
  const [saveQuantity, setSaveQuantity] = useState(1);
  const [frontCutout, setFrontCutout] = useState(null);
  const [vaultSaving, setVaultSaving] = useState(false);
  const [vaultSavedCard, setVaultSavedCard] = useState(null);
  const [vaultError, setVaultError] = useState("");

  const frontInputRef = useRef(null);
  const backInputRef = useRef(null);

  useEffect(() => {
    if (requireSession()) setReady(true);
    return () => {
      if (frontPhoto) URL.revokeObjectURL(frontPhoto.previewUrl);
      if (backPhoto) URL.revokeObjectURL(backPhoto.previewUrl);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handlePhoto(side, picked) {
    if (!picked) return;
    const file = await shrinkPhoto(picked);
    const previewUrl = URL.createObjectURL(file);
    if (side === "front") {
      if (frontPhoto) URL.revokeObjectURL(frontPhoto.previewUrl);
      setFrontPhoto({ file, previewUrl });
      setFrontCutout(null);
      setVaultSavedCard(null);
    } else {
      if (backPhoto) URL.revokeObjectURL(backPhoto.previewUrl);
      setBackPhoto({ file, previewUrl });
    }
  }

  async function handleScan() {
    if (!frontPhoto) {
      setError("Front photo is required.");
      return;
    }
    setBusy(true);
    setError("");
    setResult(null);
    setSelectedCandidateIndex(null);
    setConfirmedValuation(null);

    try {
      const formData = new FormData();
      formData.append("front", frontPhoto.file, frontPhoto.file.name || "front.jpg");
      if (backPhoto) formData.append("back", backPhoto.file, backPhoto.file.name || "back.jpg");

      const res = await authedFetch("/api/identify-card", { method: "POST", body: formData });
      const data = await res.json();

      if (!res.ok || !data.ok) {
        setError(data.error || "Card identification failed.");
        return;
      }
      setResult(data);
      const market = data?.valuation?.market;
      setSavePrice(market != null && Number.isFinite(Number(market)) ? String(market) : "");
      setSaveQuantity(1);
      setSavedProduct(null);
      setSaveError("");
    } catch (err) {
      setError(err.message || "Upload failed — check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function confirmCandidate(index) {
    setSelectedCandidateIndex(index);
    setConfirming(true);
    setConfirmedValuation(null);
    try {
      // Candidate confirmed by the user — now safe to price. The pricing
      // provider isn't re-invoked automatically here since it requires a
      // fresh photo round-trip in this MVP; this at least makes the
      // confirmed fields the source of truth for saving to inventory.
      setConfirmedValuation(result.valuation.status === "insufficient" ? result.valuation : null);
    } finally {
      setConfirming(false);
    }
  }

  function startOver() {
    if (frontPhoto) URL.revokeObjectURL(frontPhoto.previewUrl);
    if (backPhoto) URL.revokeObjectURL(backPhoto.previewUrl);
    setFrontPhoto(null);
    setBackPhoto(null);
    setResult(null);
    setError("");
    setSelectedCandidateIndex(null);
    setConfirmedValuation(null);
    setSaving(false);
    setSaveError("");
    setSavedProduct(null);
    setSavePrice("");
    setSaveQuantity(1);
    setFrontCutout(null);
    setVaultSavedCard(null);
    setVaultError("");
  }

  if (!ready) return null;

  const finalFields =
    result?.identification.status === "needs_review" && selectedCandidateIndex !== null
      ? result.identification.candidates[selectedCandidateIndex]
      : result?.identification.fields;

  const canSave =
    result &&
    (result.identification.status === "confirmed" ||
      result.identification.status === "likely" ||
      (result.identification.status === "needs_review" && selectedCandidateIndex !== null));

  async function handleSaveToCardVault() {
    if (!finalFields || !frontPhoto?.file) return;
    setVaultSaving(true);
    setVaultError("");
    try {
      const confirmed = result?.identification.status === "confirmed" || selectedCandidateIndex !== null;
      const fields = {
        ...finalFields,
        identificationStatus: confirmed ? "confirmed" : "needs_review",
      };
      const payload = {
        fields,
        confirmed,
        location: "Unassigned",
        onHand: 1,
        frontImageBase64: await fileToBase64(frontPhoto.file),
        frontImageMediaType: frontPhoto.file.type || "image/jpeg",
        frontImageFilename: frontPhoto.file.name || "card-front.jpg",
      };
      if (backPhoto?.file) {
        payload.backImageBase64 = await fileToBase64(backPhoto.file);
        payload.backImageMediaType = backPhoto.file.type || "image/jpeg";
        payload.backImageFilename = backPhoto.file.name || "card-back.jpg";
      }
      if (frontCutout?.cutoutFile) {
        payload.frontCutoutBase64 = await fileToBase64(frontCutout.cutoutFile);
        payload.frontCutoutMediaType = "image/png";
      }
      const response = await authedFetch("/api/card-vault", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok) throw new Error(data.error || "Could not save this card to the vault.");
      setVaultSavedCard(data.card);
    } catch (err) {
      setVaultError(err.message || "Could not save this card to the vault.");
    } finally {
      setVaultSaving(false);
    }
  }

  async function handleSaveToInventory() {
    if (!canSave || !finalFields) return;
    setSaving(true);
    setSaveError("");
    try {
      const price = savePrice === "" ? 0 : Number(savePrice);
      if (!Number.isFinite(price) || price < 0) {
        throw new Error("Enter a valid price");
      }
      const payload = {
        sku: buildCardSku(finalFields),
        title: buildCardTitle(finalFields),
        description: finalFields.conditionNotes || "",
        price,
        quantity: Number.parseInt(saveQuantity, 10) || 1,
        condition: finalFields.conditionNotes || (finalFields.graded ? `${finalFields.gradingCompany || ""} ${finalFields.grade || ""}`.trim() : "Ungraded"),
        category: finalFields.cardGame || finalFields.sport || "Trading Cards",
        cardDetails: toInventoryCardDetails(finalFields),
      };
      if (frontPhoto?.file) {
        payload.imageBase64 = await fileToBase64(frontPhoto.file);
        payload.imageMediaType = frontPhoto.file.type || "image/jpeg";
        payload.imageFilename = frontPhoto.file.name || "card-front.jpg";
      }
      const res = await authedFetch("/api/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        if (res.status === 503) {
          throw new Error("Inventory isn't connected yet. Supabase isn't configured in this environment.");
        }
        throw new Error(data.error || "Failed to save card");
      }
      setSavedProduct(data.product || payload);
      return data.product || payload;
    } catch (err) {
      setSaveError(err.message || "Failed to save card");
      return null;
    } finally {
      setSaving(false);
    }
  }

  // "Post to BossListers": save the card to stock, then open the listing screen for it.
  async function handlePostToBossListers() {
    const product = await handleSaveToInventory();
    if (product?.sku) window.location.href = `/channels/create-listing?sku=${encodeURIComponent(product.sku)}`;
  }

  return (
    <div className="app-shell" style={{ maxWidth: 560, paddingBottom: "4rem" }}>
      <div className="topbar">
        <div>
          <h1 style={{ fontSize: "1.4rem", margin: 0 }}>Scan a Card</h1>
          <p className="muted" style={{ fontSize: "0.8rem" }}>Front + back photos for accurate identification</p>
        </div>
        <nav>
          <Link className="nav-link" href="/inventory">Inventory</Link>
          <Link className="nav-link" href="/card-vault">Card vault</Link>
          <button type="button" className="btn-ghost" onClick={() => { clearSession(); window.location.href = "/login"; }}>
            Sign out
          </button>
        </nav>
      </div>

      {frontPhoto?.file && (
        <div style={{ marginTop: "1rem" }}>
          <BackgroundRemovalTool
            file={frontPhoto.file}
            onApply={setFrontCutout}
            onUndo={() => setFrontCutout(null)}
            disabled={busy || saving || vaultSaving}
            compact
          />
          <p className="muted" style={{ fontSize: "0.72rem", marginTop: 6 }}>
            The original card photo remains the scan source; the cutout is optional and can be stored with the vault card.
          </p>
        </div>
      )}

      {!result && (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem", margin: "1.5rem 0" }}>
            {["front", "back"].map((side) => {
              const photo = side === "front" ? frontPhoto : backPhoto;
              const ref = side === "front" ? frontInputRef : backInputRef;
              return (
                <div key={side}>
                  <p style={{ fontSize: "0.75rem", textTransform: "uppercase", marginBottom: "0.4rem", color: "var(--muted, #9aa3b5)" }}>
                    {side} {side === "front" ? "(required)" : "(recommended)"}
                  </p>
                  <button
                    type="button"
                    onClick={() => ref.current?.click()}
                    style={{
                      width: "100%",
                      aspectRatio: "0.7",
                      border: photo ? "none" : "2px dashed var(--border, #2a3142)",
                      borderRadius: "var(--radius, 10px)",
                      background: "var(--surface, #181b24)",
                      overflow: "hidden",
                      padding: 0,
                    }}
                  >
                    {photo ? (
                      <img src={photo.previewUrl} alt={`${side} of card`} style={{ width: "100%", height: "100%", objectFit: "cover", imageOrientation: "from-image" }} />
                    ) : (
                      <span style={{ color: "var(--muted, #9aa3b5)", fontSize: "1.5rem" }}>+</span>
                    )}
                  </button>
                  <input
                    ref={ref}
                    type="file"
                    accept="image/*"
                    style={{ display: "none" }}
                    onChange={(e) => { handlePhoto(side, e.target.files?.[0]); e.target.value = ""; }}
                  />
                </div>
              );
            })}
          </div>

          {error && <p style={{ color: "var(--danger, #f87171)", fontSize: "0.8rem" }}>{error}</p>}

          <button
            type="button"
            className="btn-primary"
            style={{ width: "100%", padding: "1rem", fontSize: "1.05rem" }}
            disabled={busy || !frontPhoto}
            onClick={handleScan}
          >
            {busy ? "Identifying card..." : "Identify Card"}
          </button>

          <p style={{ marginTop: "1.5rem" }}>
            <Link href="/capture">General item scanner →</Link>
          </p>
        </>
      )}

      {result && (
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", marginBottom: "1rem" }}>
            <span
              style={{
                fontSize: "0.7rem", fontWeight: 700, textTransform: "uppercase",
                padding: "0.25rem 0.6rem", borderRadius: "999px",
                color: "#0a0a0a", background: STATUS_COLOR[result.identification.status],
              }}
            >
              {STATUS_LABEL[result.identification.status]}
            </span>
            <span style={{ fontSize: "0.75rem", color: "var(--muted, #9aa3b5)" }}>
              Identification confidence: {result.identification.confidenceScore}%
            </span>
          </div>

          {canSave && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem", marginBottom: "1rem" }}>
              <button type="button" className="btn-secondary" disabled={vaultSaving || Boolean(vaultSavedCard)} onClick={handleSaveToCardVault}>
                {vaultSavedCard ? "In your vault ✓" : vaultSaving ? "Saving…" : "Put in my vault"}
              </button>
              <button type="button" className="btn-primary" disabled={saving} onClick={handlePostToBossListers}>
                {saving ? "Saving…" : "Post to BossListers"}
              </button>
              {(vaultError || saveError) && (
                <p role="alert" style={{ gridColumn: "1 / -1", margin: 0, color: "var(--danger, #f87171)", fontSize: "0.8rem" }}>{vaultError || saveError}</p>
              )}
            </div>
          )}

          {result.identification.status === "unknown" && (
            <div style={{ padding: "1rem", background: "var(--surface, #181b24)", borderRadius: "var(--radius, 10px)" }}>
              <p style={{ fontSize: "0.85rem" }}>Could not identify this card from the photos provided.</p>
              {result.identification.error && (
                <p style={{ fontSize: "0.75rem", color: "var(--muted, #9aa3b5)", marginTop: "0.5rem" }}>{result.identification.error}</p>
              )}
              <p style={{ fontSize: "0.75rem", color: "var(--muted, #9aa3b5)", marginTop: "0.5rem" }}>
                Try clearer, well-lit photos with the card number and set name visible.
              </p>
            </div>
          )}

          {result.identification.status === "needs_review" && (
            <div>
              <p style={{ fontSize: "0.85rem", marginBottom: "0.75rem" }}>
                Multiple possible matches — confirm which one is correct:
              </p>
              {result.identification.candidates.map((candidate, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => confirmCandidate(i)}
                  style={{
                    display: "block", width: "100%", textAlign: "left", marginBottom: "0.6rem",
                    padding: "0.75rem", borderRadius: "var(--radius, 10px)",
                    border: selectedCandidateIndex === i ? "2px solid var(--accent-strong, #34d399)" : "1px solid var(--border, #2a3142)",
                    background: "var(--surface, #181b24)",
                  }}
                >
                  <div style={{ fontSize: "0.8rem", fontWeight: 600 }}>
                    {candidate.player || "Unknown player"} — {candidate.set || "Unknown set"} {candidate.parallel ? `(${candidate.parallel})` : ""}
                  </div>
                  <div style={{ fontSize: "0.72rem", color: "var(--muted, #9aa3b5)" }}>
                    #{candidate.cardNumber || "?"} · {candidate.year || "?"} · {candidate.confidenceScore}% match
                  </div>
                </button>
              ))}
            </div>
          )}

          {finalFields && result.identification.status !== "unknown" && (
            <div style={{ marginTop: "1rem" }}>
              <CardFieldsSummary fields={finalFields} />
            </div>
          )}

          {finalFields && result.identification.status !== "unknown" && (
            <div style={{ marginTop: "1rem" }}>
              <CardTeam autoRun initial={{ player: finalFields.player || "", set: finalFields.set || "", cardNumber: finalFields.cardNumber || "", year: finalFields.year ? String(finalFields.year) : "", parallel: finalFields.parallel || "" }} />
            </div>
          )}

          {(result.identification.status === "confirmed" || result.identification.status === "likely") && (
            <div style={{ marginTop: "1rem" }}>
              <ValuationPanel valuation={result.valuation} />
            </div>
          )}

          {result.identification.status === "needs_review" && selectedCandidateIndex !== null && (
            <div style={{ marginTop: "1rem" }}>
              <ValuationPanel
                valuation={{
                  status: "insufficient",
                  explanation: "Re-scan with this candidate confirmed to fetch a fresh price, or add pricing manually.",
                }}
              />
            </div>
          )}

          {canSave && (
            <div style={{ marginTop: "1.5rem", padding: "1rem", border: "1px solid var(--border, #2a3142)", borderRadius: "var(--radius, 10px)" }}>
              <h3 style={{ marginTop: 0, fontSize: "1rem" }}>Save to inventory</h3>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "0.75rem", marginBottom: "0.75rem" }}>
                <label style={{ fontSize: "0.8rem" }}>
                  Price
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={savePrice}
                    onChange={(e) => setSavePrice(e.target.value)}
                    style={{ width: "100%", marginTop: 4, padding: 8, background: "var(--surface-2, #1f2430)", color: "inherit", border: "1px solid var(--border, #2a3142)", borderRadius: 6 }}
                  />
                </label>
                <label style={{ fontSize: "0.8rem" }}>
                  Quantity
                  <input
                    type="number"
                    min="1"
                    value={saveQuantity}
                    onChange={(e) => setSaveQuantity(e.target.value)}
                    style={{ width: "100%", marginTop: 4, padding: 8, background: "var(--surface-2, #1f2430)", color: "inherit", border: "1px solid var(--border, #2a3142)", borderRadius: 6 }}
                  />
                </label>
              </div>
              <button type="button" className="btn-secondary" style={{ width: "100%" }} disabled={saving} onClick={handleSaveToInventory}>
                {saving ? "Saving…" : "Save to inventory"}
              </button>
              {saveError && <p style={{ color: "var(--danger, #f87171)", fontSize: "0.8rem", marginTop: "0.75rem" }}>{saveError}</p>}
              {savedProduct && (
                <p style={{ color: "var(--accent-strong, #34d399)", fontSize: "0.8rem", marginTop: "0.75rem" }}>
                  Saved {savedProduct.title || savedProduct.sku} to inventory.{" "}
                  <Link href="/inventory">View inventory</Link>
                  {savedProduct.sku && (
                    <>
                      {" · "}
                      <Link href={`/channels/create-listing?sku=${encodeURIComponent(savedProduct.sku)}`}>
                        List this card
                      </Link>
                    </>
                  )}
                </p>
              )}
            </div>
          )}

          {canSave && (
            <div style={{ marginTop: "1rem", padding: "1rem", border: "1px solid var(--border, #2a3142)", borderRadius: "var(--radius, 10px)" }}>
              <h3 style={{ marginTop: 0, fontSize: "1rem" }}>Save to Card Vault</h3>
              <p style={{ fontSize: "0.75rem", color: "var(--muted, #9aa3b5)" }}>
                Saves your original photos and confirmed card facts to your private vault. The valuation above is not copied as a vault price.
              </p>
              <button type="button" className="btn-secondary" style={{ width: "100%" }} disabled={vaultSaving} onClick={handleSaveToCardVault}>
                {vaultSaving ? "Saving privately…" : "Save card to vault"}
              </button>
              {vaultError && <p role="alert" style={{ color: "var(--danger, #f87171)", fontSize: "0.8rem", marginTop: "0.75rem" }}>{vaultError}</p>}
              {vaultSavedCard && (
                <p style={{ color: "var(--accent-strong, #34d399)", fontSize: "0.8rem", marginTop: "0.75rem" }}>
                  Card saved privately. <Link href="/card-vault">Open Card Vault</Link>
                  {vaultSavedCard.id && (
                    <>
                      {" · "}
                      <Link href={`/channels/create-listing?sku=${encodeURIComponent(`VAULT-${vaultSavedCard.id}`)}`}>
                        List this card
                      </Link>
                    </>
                  )}
                </p>
              )}
            </div>
          )}

          <button type="button" className="btn-secondary" style={{ width: "100%", marginTop: "1.5rem" }} onClick={startOver}>
            Scan another card
          </button>
        </div>
      )}
    </div>
  );
}
