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
  disabled = false,
  compact = false,
}) {
  const [processing, setProcessing] = useState(false);
  const [output, setOutput] = useState(null);
  const [applied, setApplied] = useState(false);
  const [error, setError] = useState("");
  const [backgroundId, setBackgroundId] = useState("white");
  const [beforeUrl, setBeforeUrl] = useState("");
  const sourceIdentity = file ? `${file.name}:${file.size}:${file.lastModified}` : imageUrl;

  useEffect(() => {
    setOutput(null);
    setApplied(false);
    setError("");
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

  function applyCutout() {
    if (!output) return;
    setApplied(true);
    onApply?.(output);
  }

  function undo() {
    setOutput(null);
    setApplied(false);
    setError("");
    onUndo?.();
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
    </section>
  );
}
