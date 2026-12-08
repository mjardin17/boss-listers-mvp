"use client";

import { useEffect, useRef, useState } from "react";
import { SCAN_FORMATS, createStableReader } from "../lib/research/sas/scanLogic";

// Live camera barcode scanner for the phone. Uses the browser's built-in BarcodeDetector when it has one (Chrome on Android,
// Safari 17+), otherwise the free zxing library running in the page. Nothing is uploaded: frames are read on the phone and only
// the digits are used. Needs https (Render is) and the camera permission.
const CSS = `
.bs-wrap{position:fixed;inset:0;z-index:9500;background:#000;display:grid;grid-template-rows:auto 1fr auto;color:#f1e9d6;font:15px/1.4 system-ui,-apple-system,sans-serif}
.bs-bar{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:12px 14px;padding-top:max(12px,env(safe-area-inset-top))}
.bs-bar b{font-size:16px}
.bs-stage{position:relative;overflow:hidden;min-height:0}
.bs-stage video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.bs-frame{position:absolute;left:8%;right:8%;top:50%;height:26%;transform:translateY(-50%);border:3px solid #e0a84a;border-radius:14px;box-shadow:0 0 0 100vmax rgba(0,0,0,.45)}
.bs-line{position:absolute;left:12%;right:12%;top:50%;height:2px;background:#e8917f;opacity:.85}
.bs-foot{display:grid;gap:8px;padding:12px 14px;padding-bottom:max(12px,env(safe-area-inset-bottom));background:#0c121c}
.bs-foot p{margin:0;font-size:13px;color:#c9d2e0}
.bs-foot .err{color:#e8917f}
.bs-row{display:flex;gap:8px}
.bs-row input{flex:1;min-width:0;padding:12px;border-radius:10px;border:1px solid #33425a;background:#111927;color:#f1e9d6;font:inherit;font-size:16px}
.bs-btn{padding:12px 16px;border-radius:10px;border:1px solid #33425a;background:#111927;color:#f1e9d6;font:inherit;font-weight:600;min-height:44px}
.bs-btn.go{background:#e0a84a;color:#1b1407;border-color:#e0a84a}
`;

export default function BarcodeScanner({ onCode, onClose }) {
  const video = useRef(null);
  const [status, setStatus] = useState("Starting the camera...");
  const [error, setError] = useState("");
  const [engine, setEngine] = useState("");
  const [torch, setTorch] = useState(null); // null = not supported
  const [typed, setTyped] = useState("");
  const track = useRef(null);

  useEffect(() => {
    let stopped = false, timer = null, stream = null;
    const stable = createStableReader({ need: 2 });

    async function start() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { setError("This browser cannot open the camera here (it needs https). Use Take photo or type the number."); return; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } } });
      } catch (e) {
        setError(e && e.name === "NotAllowedError" ? "Camera permission was refused. Allow the camera for this site in the browser settings, or use Take photo." : "Could not open the camera (" + (e && e.name ? e.name : "error") + "). Use Take photo or type the number.");
        return;
      }
      if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
      const v = video.current;
      v.srcObject = stream; v.setAttribute("playsinline", "true"); v.muted = true;
      try { await v.play(); } catch {}
      const t = stream.getVideoTracks()[0]; track.current = t;
      try { const caps = t.getCapabilities ? t.getCapabilities() : {}; if (caps && caps.torch) setTorch(false); } catch {}

      let detect;
      if (typeof window !== "undefined" && "BarcodeDetector" in window) {
        let formats = SCAN_FORMATS;
        try { const have = await window.BarcodeDetector.getSupportedFormats(); formats = SCAN_FORMATS.filter((f) => have.includes(f)); } catch {}
        if (formats.length) {
          const det = new window.BarcodeDetector({ formats });
          detect = async () => { const r = await det.detect(v); return r && r[0] ? r[0].rawValue : null; };
          setEngine("BarcodeDetector");
        }
      }
      if (!detect) {
        const zx = await import("@zxing/library");
        const hints = new Map();
        const F = zx.BarcodeFormat;
        hints.set(zx.DecodeHintType.POSSIBLE_FORMATS, [F.EAN_13, F.UPC_A, F.EAN_8, F.UPC_E, F.ITF, F.CODE_128]);
        hints.set(zx.DecodeHintType.TRY_HARDER, true);
        const reader = new zx.MultiFormatReader(); reader.setHints(hints);
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        detect = async () => {
          const w = v.videoWidth, h = v.videoHeight;
          if (!w || !h) return null;
          const scale = Math.min(1, 1280 / w);
          canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
          ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
          try { return reader.decode(new zx.BinaryBitmap(new zx.HybridBinarizer(new zx.HTMLCanvasElementLuminanceSource(canvas)))).getText(); }
          catch { return null; } // "not found" on most frames
        };
        setEngine("zxing");
      }
      setStatus("Point the camera at the barcode. Hold it steady about a hand-length away.");

      const tick = async () => {
        if (stopped) return;
        try {
          const raw = await detect();
          const code = raw ? stable.feed(raw) : null;
          if (code) { stopped = true; stream.getTracks().forEach((x) => x.stop()); if (navigator.vibrate) navigator.vibrate(60); onCode(code); return; }
        } catch {}
        timer = setTimeout(tick, 120);
      };
      tick();
    }
    start();
    return () => { stopped = true; if (timer) clearTimeout(timer); if (stream) stream.getTracks().forEach((t) => t.stop()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function flip() {
    try { await track.current.applyConstraints({ advanced: [{ torch: !torch }] }); setTorch(!torch); } catch {}
  }

  return (
    <div className="bs-wrap" role="dialog" aria-label="Scan a barcode" data-engine={engine}>
      <style>{CSS}</style>
      <div className="bs-bar">
        <b>Scan a barcode</b>
        <span style={{ display: "flex", gap: 8 }}>
          {torch !== null ? <button className="bs-btn" onClick={flip}>{torch ? "Light off" : "Light on"}</button> : null}
          <button className="bs-btn" onClick={onClose}>Close</button>
        </span>
      </div>
      <div className="bs-stage">
        <video ref={video} playsInline muted />
        <div className="bs-frame" /><div className="bs-line" />
      </div>
      <div className="bs-foot">
        {error ? <p className="err">{error}</p> : <p>{status}</p>}
        <div className="bs-row">
          <input inputMode="numeric" pattern="[0-9]*" placeholder="or type the number under the bars" value={typed} onChange={(e) => setTyped(e.target.value.replace(/[^0-9]/g, ""))} />
          <button className="bs-btn go" disabled={typed.length < 8} onClick={() => onCode(typed)}>Look up</button>
        </div>
      </div>
    </div>
  );
}
