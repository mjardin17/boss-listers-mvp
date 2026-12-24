import { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

// Step 2 background picker. Ids must match lib/photoBackgrounds.js
// (asserted in scripts/test-photo-backgrounds.js). All are generated in
// code on the server — generic textures, no brand art.
const BACKGROUND_OPTIONS = [
  { id: "white", label: "White" },
  { id: "light-grey", label: "Light grey" },
  { id: "soft-gradient", label: "Soft gradient" },
  { id: "wood", label: "Wood" },
  { id: "marble", label: "Marble" },
  { id: "felt", label: "Felt" },
  { id: "black-display", label: "Black display" },
  { id: "original", label: "Keep original" },
];

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result || "");
      const encoded = value.includes(",") ? value.split(",")[1] : value;
      if (!encoded) reject(new Error("Could not read this photo."));
      else resolve(encoded);
    };
    reader.onerror = () => reject(new Error("Could not read this photo."));
    reader.readAsDataURL(file);
  });
}

function dataUrlToFile(dataUrl, filename) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ""));
  if (!match) throw new Error("The processed image was not a valid PNG.");
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new File([bytes], filename, { type: match[1] });
}

async function resolveSourceFile(file, imageUrl) {
  if (file instanceof File) return file;
  if (!imageUrl) throw new Error("Add a product photo first.");
  const response = await fetch(imageUrl);
  if (!response.ok) throw new Error("The current product photo could not be loaded. Upload the image again and retry.");
  const blob = await response.blob();
  const type = blob.type || "image/png";
  if (!/^image\/(jpeg|png|webp)$/.test(type)) throw new Error("Use a JPEG, PNG, or WebP photo.");
  return new File([blob], "product-photo", { type });
}

export default function BackgroundRemovalTool({
  file = null,
  imageUrl = "",
  onApply,
  onUndo,
  onApplyBackgroundToAll = null,
  disabled = false,
  compact = false,
}) {
  const [processing, setProcessing] = useState(false);
  const [output, setOutput] = useState(null);
  const [applied, setApplied] = useState(false);
  const [error, setError] = useState("");
  const [backgroundId, setBackgroundId] = useState("white");
  const [beforeUrl, setBeforeUrl] = useState("");
  // Step 3 editor state (applies to the studio result; original kept).
  const [editBrightness, setEditBrightness] = useState(100);
  const [editContrast, setEditContrast] = useState(100);
  const [editRotate, setEditRotate] = useState(0);
  const [editCrop, setEditCrop] = useState("free");
  const [editSaved, setEditSaved] = useState(false);
  const [editError, setEditError] = useState("");
  const [applyBgToAll, setApplyBgToAll] = useState(false);
  const sourceIdentity = file ? `${file.name}:${file.size}:${file.lastModified}` : imageUrl;

  useEffect(() => {
    setOutput(null);
    setApplied(false);
    setError("");
    setEditBrightness(100);
    setEditContrast(100);
    setEditRotate(0);
    setEditCrop("free");
    setEditSaved(false);
    setEditError("");
    setApplyBgToAll(false);
  }, [sourceIdentity]);

  // Before-preview of the untouched original photo (file or URL).
  useEffect(() => {
    if (file instanceof File) {
      const url = URL.createObjectURL(file);
      setBeforeUrl(url);
      return () => URL.revokeObjectURL(url);
    }
    setBeforeUrl(imageUrl || "");
    return undefined;
  }, [file, imageUrl]);

  async function handleRemove() {
    setProcessing(true);
    setError("");
    setApplied(false);
    try {
      const source = await resolveSourceFile(file, imageUrl);
      const body = {
        imageBase64: await fileToBase64(source),
        imageMediaType: source.type || "image/jpeg",
        backgroundId,
      };
      const response = await authedFetch("/api/omni-lister/remove-bg", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok || !data.cutoutDataUrl || !data.whiteSquareDataUrl) {
        throw new Error(data.error || "Background removal failed.");
      }
      const result = {
        cutoutDataUrl: data.cutoutDataUrl,
        whiteSquareDataUrl: data.whiteSquareDataUrl,
        backgroundDataUrl: data.backgroundDataUrl || null,
        backgroundId: data.backgroundId || backgroundId,
        provider: data.provider || "Local background-removal engine",
        coveragePct: data.coverage_pct,
        ...(data.backgroundDataUrl
          ? { backgroundFile: dataUrlToFile(data.backgroundDataUrl, `product-${data.backgroundId || backgroundId}.png`) }
          : {}),
        cutoutFile: dataUrlToFile(data.cutoutDataUrl, `${source.name.replace(/\.[^.]+$/, "") || "product"}-cutout.png`),
        whiteSquareFile: dataUrlToFile(data.whiteSquareDataUrl, `${source.name.replace(/\.[^.]+$/, "") || "product"}-white-square.png`),
      };
      setOutput(result);
    } catch (err) {
      setError(err.message || "Background removal failed.");
    } finally {
      setProcessing(false);
    }
  }

  async function applyBackgroundToAll() {
    if (!applyBgToAll || !onApplyBackgroundToAll || backgroundId === "original") return;
    try {
      await onApplyBackgroundToAll(backgroundId);
    } catch (err) {
      setError(err.message || "Could not apply this background to all photos.");
    }
  }

  async function applyCutout() {
    if (!output) return;
    setApplied(true);
    onApply?.(output);
    await applyBackgroundToAll();
  }

  function undo() {
    setOutput(null);
    setApplied(false);
    setError("");
    onUndo?.();
  }

  function resetEdit() {
    setEditBrightness(100);
    setEditContrast(100);
    setEditRotate(0);
    setEditCrop("free");
    setEditError("");
    if (editSaved) {
      setEditSaved(false);
      onUndo?.();
    }
  }

  // Render the editor settings onto a canvas (exact crop/rotate/filter) and
  // hand the result to the parent as an edited copy. The studio result and
  // the original photo objects are left untouched.
  async function saveEdit() {
    const sourceUrl = output?.backgroundDataUrl || output?.cutoutDataUrl;
    if (!sourceUrl) return;
    setEditError("");
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("The photo could not be loaded for editing."));
        el.src = sourceUrl;
      });
      const aspects = { free: null, "1:1": [1, 1], "4:3": [4, 3], "3:2": [3, 2], "16:9": [16, 9] };
      const aspect = aspects[editCrop];
      let sw = img.naturalWidth;
      let sh = img.naturalHeight;
      let sx = 0;
      let sy = 0;
      if (aspect) {
        const target = aspect[0] / aspect[1];
        if (sw / sh > target) { const w = Math.round(sh * target); sx = Math.round((sw - w) / 2); sw = w; }
        else { const h = Math.round(sw / target); sy = Math.round((sh - h) / 2); sh = h; }
      }
      const rad = (Number(editRotate) * Math.PI) / 180;
      const cos = Math.abs(Math.cos(rad));
      const sin = Math.abs(Math.sin(rad));
      const outW = Math.max(1, Math.round(sw * cos + sh * sin));
      const outH = Math.max(1, Math.round(sw * sin + sh * cos));
      const canvas = document.createElement("canvas");
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext("2d");
      ctx.filter = `brightness(${editBrightness / 100}) contrast(${editContrast / 100})`;
      ctx.translate(outW / 2, outH / 2);
      ctx.rotate(rad);
      ctx.drawImage(img, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh);
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) throw new Error("The edited photo could not be created.");
      const editedFile = new File([blob], `product-edited-${editCrop.replace(":", "x")}.png`, { type: "image/png" });
      const editedDataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("The edited photo could not be created."));
        reader.readAsDataURL(editedFile);
      });
      setEditSaved(true);
      onApply?.({
        ...output,
        editedFile,
        editedDataUrl,
        edit: { brightness: editBrightness, contrast: editContrast, rotate: editRotate, cropAspect: editCrop },
      });
      await applyBackgroundToAll();
    } catch (err) {
      setEditError(err.message || "Save edit failed.");
    }
  }

  const buttonStyle = {
    border: "1px solid #4b5563",
    background: processing ? "#374151" : "#122c4c",
    color: "#fff",
    borderRadius: 8,
    padding: compact ? "7px 10px" : "9px 13px",
    cursor: processing || disabled ? "not-allowed" : "pointer",
    fontWeight: 700,
  };
  const previewStyle = {
    width: "100%",
    maxWidth: compact ? 210 : 300,
    aspectRatio: "1 / 1",
    objectFit: "contain",
    borderRadius: 8,
    border: "1px solid #d1d5db",
    backgroundColor: "#fff",
  };
  const checkerboard = {
    ...previewStyle,
    backgroundColor: "#fff",
    backgroundImage: "linear-gradient(45deg,#d8dee8 25%,transparent 25%),linear-gradient(-45deg,#d8dee8 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#d8dee8 75%),linear-gradient(-45deg,transparent 75%,#d8dee8 75%)",
    backgroundSize: "18px 18px",
    backgroundPosition: "0 0,0 9px,9px -9px,-9px 0px",
  };

  return (
    <section style={{ marginTop: 12, padding: compact ? 10 : 14, border: "1px solid #d1d5db", borderRadius: 10, background: "rgba(255,255,255,0.04)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", marginBottom: 10 }}>
        <span style={{ fontSize: 12, fontWeight: 700, marginRight: 4 }}>Background:</span>
        {BACKGROUND_OPTIONS.map((option) => (
          <button
            key={option.id}
            type="button"
            aria-pressed={backgroundId === option.id}
            onClick={() => setBackgroundId(option.id)}
            disabled={disabled || processing}
            style={{
              border: backgroundId === option.id ? "2px solid #122c4c" : "1px solid #9ca3af",
              background: backgroundId === option.id ? "#122c4c" : "transparent",
              color: backgroundId === option.id ? "#fff" : "inherit",
              borderRadius: 999,
              padding: "4px 10px",
              fontSize: 12,
              fontWeight: 700,
              cursor: disabled || processing ? "not-allowed" : "pointer",
            }}
          >
            {option.label}
          </button>
        ))}
        <span style={{ fontSize: 11, opacity: 0.75 }}>Soft contact shadow included. Your original photo is always kept.</span>
        {onApplyBackgroundToAll && (
          <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6, marginLeft: 6 }}>
            <input
              type="checkbox"
              checked={applyBgToAll}
              disabled={disabled || processing || backgroundId === "original"}
              onChange={(e) => setApplyBgToAll(e.target.checked)}
            />
            Apply this background to all photos in this draft
          </label>
        )}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <button type="button" onClick={handleRemove} disabled={processing || disabled || (!file && !imageUrl)} style={buttonStyle}>
          {processing ? "Removing background…" : "Remove background"}
        </button>
        <span style={{ fontSize: 12, opacity: 0.82 }}>
          Free local cutout (runs on this computer, nothing uploaded, no cost). Creates a centered white-square preview and keeps the transparent PNG cutout. Your original photo is never altered.
        </span>
      </div>

      {error && <p role="alert" style={{ color: "#fca5a5", fontSize: 13, margin: "10px 0 0" }}>{error}</p>}

      {output && (
        <div style={{ marginTop: 14 }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
            {beforeUrl && (
              <div>
                <p style={{ fontSize: 12, fontWeight: 700, margin: "0 0 6px" }}>Before (original)</p>
                <img src={beforeUrl} alt="Original product photo" style={previewStyle} />
              </div>
            )}
            <div>
              <p style={{ fontSize: 12, fontWeight: 700, margin: "0 0 6px" }}>White square</p>
              <img src={output.whiteSquareDataUrl} alt="Centered item on a white square" style={previewStyle} />
            </div>
            <div>
              <p style={{ fontSize: 12, fontWeight: 700, margin: "0 0 6px" }}>Transparent cutout</p>
              <img src={output.cutoutDataUrl} alt="Transparent background cutout" style={checkerboard} />
            </div>
            {output.backgroundDataUrl && (
              <div>
                <p style={{ fontSize: 12, fontWeight: 700, margin: "0 0 6px" }}>
                  After — {BACKGROUND_OPTIONS.find((o) => o.id === output.backgroundId)?.label || output.backgroundId}
                </p>
                <img src={output.backgroundDataUrl} alt={`Item on ${output.backgroundId} background with soft contact shadow`} style={previewStyle} />
              </div>
            )}
          </div>
          <p style={{ fontSize: 11, opacity: 0.76, margin: "8px 0" }}>
            Engine: {output.provider}{output.coveragePct != null ? ` · visible area ${output.coveragePct}%` : ""}
          </p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button type="button" onClick={applyCutout} disabled={applied} style={buttonStyle}>
              {applied ? "Cutout applied" : "Use transparent cutout"}
            </button>
            <button type="button" onClick={undo} style={{ ...buttonStyle, background: "transparent", borderColor: "#9ca3af" }}>
              Undo / keep original
            </button>
          </div>
        </div>
      )}

      {output && (
        <div style={{ marginTop: 16, borderTop: "1px solid #d1d5db", paddingTop: 12 }}>
          <p style={{ fontSize: 12, fontWeight: 700, margin: "0 0 8px" }}>Edit photo — crop, rotate, brightness</p>
          <div
            style={{
              width: "100%",
              maxWidth: compact ? 210 : 300,
              aspectRatio: editCrop === "free" ? "1 / 1" : editCrop.replace(":", " / "),
              overflow: "hidden",
              borderRadius: 8,
              border: "1px solid #d1d5db",
              backgroundColor: "#fff",
              marginBottom: 10,
            }}
          >
            <img
              src={output.backgroundDataUrl || output.cutoutDataUrl}
              alt="Live edit preview"
              style={{
                width: "100%",
                height: "100%",
                objectFit: "contain",
                transform: `rotate(${editRotate}deg)`,
                filter: `brightness(${editBrightness / 100}) contrast(${editContrast / 100})`,
              }}
            />
          </div>
          <div style={{ display: "grid", gap: 8, maxWidth: 420 }}>
            <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ width: 86 }}>Brightness {editBrightness}%</span>
              <input type="range" min="50" max="150" value={editBrightness} disabled={disabled || processing}
                onChange={(e) => { setEditBrightness(Number(e.target.value)); setEditSaved(false); }} style={{ flex: 1 }} />
            </label>
            <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ width: 86 }}>Contrast {editContrast}%</span>
              <input type="range" min="50" max="150" value={editContrast} disabled={disabled || processing}
                onChange={(e) => { setEditContrast(Number(e.target.value)); setEditSaved(false); }} style={{ flex: 1 }} />
            </label>
            <label style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ width: 86 }}>Rotate {editRotate}°</span>
              <input type="range" min="-45" max="45" value={editRotate} disabled={disabled || processing}
                onChange={(e) => { setEditRotate(Number(e.target.value)); setEditSaved(false); }} style={{ flex: 1 }} />
            </label>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
              <span style={{ fontSize: 12, width: 86 }}>Crop</span>
              {["free", "1:1", "4:3", "3:2", "16:9"].map((id) => (
                <button key={id} type="button" aria-pressed={editCrop === id} disabled={disabled || processing}
                  onClick={() => { setEditCrop(id); setEditSaved(false); }}
                  style={{
                    border: editCrop === id ? "2px solid #122c4c" : "1px solid #9ca3af",
                    background: editCrop === id ? "#122c4c" : "transparent",
                    color: editCrop === id ? "#fff" : "inherit",
                    borderRadius: 999, padding: "3px 9px", fontSize: 11, fontWeight: 700,
                    cursor: disabled || processing ? "not-allowed" : "pointer",
                  }}>
                  {id === "free" ? "Free" : id}
                </button>
              ))}
            </div>
          </div>
          {editError && <p role="alert" style={{ color: "#fca5a5", fontSize: 13, margin: "8px 0 0" }}>{editError}</p>}
          {editSaved && <p style={{ fontSize: 12, margin: "8px 0 0" }}>Edit saved as a copy — your original photo is unchanged.</p>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
            <button type="button" onClick={saveEdit} disabled={disabled || processing || (!output.backgroundDataUrl && !output.cutoutDataUrl)} style={buttonStyle}>
              Save edit
            </button>
            <button type="button" onClick={resetEdit} disabled={disabled || processing} style={{ ...buttonStyle, background: "transparent", borderColor: "#9ca3af" }}>
              Back to original
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
