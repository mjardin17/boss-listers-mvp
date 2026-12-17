"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

// Simple 4-step dialog for adding one video to an eBay listing:
//   1. Pick   2. Watch   3. Approve   4. Send
// Mounted on pages/storefronts.js and pages/stock.js.

const CSS = `
.elv-dlg{background:#151e2d;color:#f1e9d6;border:1px solid #33425a;border-radius:14px;padding:22px;max-width:600px;width:calc(100% - 28px);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
.elv-dlg::backdrop{background:rgba(5,8,14,.74)}
.elv-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:14px}
.elv-head h3{margin:0;font-size:18px;font-weight:650}
.elv-sub{color:#8e9db3;font-size:12.5px}
.elv-sec{display:grid;gap:10px;padding:13px 0;border-top:1px solid #1f2a3b}
.elv-step-title{display:flex;align-items:center;gap:8px;font-size:13.5px;font-weight:650;color:#f1e9d6;margin:0}
.elv-num{display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;background:#223047;color:#e0a84a;font-size:12px;font-weight:700;flex:none}
.elv-num.done{background:#234434;color:#8fd19e}
.elv-dlg select,.elv-dlg input[type="file"]{width:100%;padding:9px 10px;border-radius:8px;border:1px solid #33425a;background:#0c121c;color:#f1e9d6;font:inherit}
.elv-player{width:100%;max-height:300px;border-radius:10px;background:#05080e;border:1px solid #1f2a3b}
.elv-btn{all:unset;cursor:pointer;padding:9px 16px;border-radius:8px;font-size:13.5px;font-weight:600;white-space:nowrap;text-align:center}
.elv-btn.primary{background:#e0a84a;color:#1b1407}
.elv-btn.primary:hover{background:#eab865}
.elv-btn.quiet{border:1px solid #33425a;color:#c9d2e0}
.elv-btn.quiet:hover{border-color:#8e9db3;color:#f1e9d6}
.elv-btn:disabled{opacity:.45;cursor:not-allowed}
.elv-check{display:flex;gap:10px;align-items:flex-start;cursor:pointer;padding:11px 12px;border-radius:10px;background:#0c121c;border:1px solid #33425a;font-size:13.5px;color:#f1e9d6}
.elv-check input{accent-color:#e0a84a;width:17px;height:17px;margin-top:2px;flex:none}
.elv-err{color:#e8917f;font-size:13px;margin:0;padding:10px 12px;border-radius:8px;background:rgba(232,145,127,.1);border:1px solid rgba(232,145,127,.35)}
.elv-ok{color:#8fd19e;font-size:13px;margin:0;padding:10px 12px;border-radius:8px;background:rgba(143,209,158,.1);border:1px solid rgba(143,209,158,.35)}
.elv-note{color:#c9d2e0;font-size:12.5px;margin:0;padding:9px 11px;border-radius:8px;background:#0c121c;border:1px solid #1f2a3b}
.elv-steps{list-style:none;margin:0;padding:0;display:grid;gap:8px}
.elv-step{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:8px;background:#0c121c;border:1px solid #1f2a3b;font-size:13px}
.elv-dot{width:10px;height:10px;border-radius:50%;flex:none;background:#4a5a72}
.elv-dot.active{background:#e0a84a}
.elv-dot.done{background:#6fbf8e}
.elv-dot.failed{background:#e8917f}
.elv-acts{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;padding-top:12px;border-top:1px solid #1f2a3b}
`;

function formatMb(bytes) {
  if (!Number.isFinite(Number(bytes))) return "";
  return `${(Number(bytes) / 1048576).toFixed(1)} MB`;
}

export default function EbayListingVideoPanel({ listing, onClose, onLive }) {
  const dialogRef = useRef(null);
  const sendLockRef = useRef(false);
  const blobUrlsRef = useRef(new Map());

  const [loading, setLoading] = useState(true);
  const [videos, setVideos] = useState({ forThisItem: [], otherVideos: [], all: [] });
  const [selectedPath, setSelectedPath] = useState("");
  const [playerSrc, setPlayerSrc] = useState("");
  const [preview, setPreview] = useState(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [approvedYes, setApprovedYes] = useState(false);
  const [sending, setSending] = useState(false);
  const [polling, setPolling] = useState(false);
  const [job, setJob] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const d = dialogRef.current;
    if (!d) return;
    if (listing && !d.open) d.showModal();
    if (!listing && d.open) d.close();
  }, [listing]);

  // Revoke any local blob URLs on unmount or when dialog closes.
  useEffect(() => {
    if (!listing) {
      for (const url of blobUrlsRef.current.values()) URL.revokeObjectURL(url);
      blobUrlsRef.current.clear();
      setPlayerSrc("");
    }
    return () => {
      for (const url of blobUrlsRef.current.values()) URL.revokeObjectURL(url);
      blobUrlsRef.current.clear();
    };
  }, [listing]);

  const loadList = useCallback(async () => {
    if (!listing) return;
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams();
      if (listing.listingId) qs.set("listingId", String(listing.listingId));
      if (listing.sku) qs.set("sku", String(listing.sku));
      if (listing.offerId) qs.set("offerId", String(listing.offerId));
      if (listing.title) qs.set("title", String(listing.title));
      if (listing.slug) qs.set("slug", String(listing.slug));
      if (listing.listedOnEbay) qs.set("listedOnEbay", "1");
      const r = await authedFetch(`/api/channels/ebay/listing-video?${qs.toString()}`);
      const j = await r.json();
      if (!j.ok) {
        setError(j.error || "Could not load videos.");
        return;
      }
      setVideos(j.videos || { forThisItem: [], otherVideos: [], all: [] });
      setJob(j.job || null);
      const first = j.videos?.forThisItem?.[0] || j.videos?.all?.[0] || null;
      setSelectedPath((cur) => cur || first?.relativePath || "");
    } catch {
      setError("Could not reach the server. Try again.");
    } finally {
      setLoading(false);
    }
  }, [listing]);

  useEffect(() => {
    setSelectedPath("");
    setPlayerSrc("");
    setPreview(null);
    setApprovedYes(false);
    setJob(null);
    setError("");
    loadList();
  }, [loadList]);

  const selectedVideo = videos.all.find((v) => v.relativePath === selectedPath) || null;

  // Resolve playable URL: use local blob URL for private authenticated uploads,
  // or direct path for owner commercials.
  useEffect(() => {
    if (!selectedVideo) {
      setPlayerSrc("");
      return undefined;
    }
    const cached = blobUrlsRef.current.get(selectedVideo.relativePath);
    if (cached) {
      setPlayerSrc(cached);
      return undefined;
    }
    if (!selectedVideo.requiresAuthStream) {
      setPlayerSrc(selectedVideo.previewUrl);
      return undefined;
    }
    let cancelled = false;
    setPlayerSrc("");
    authedFetch(selectedVideo.previewUrl)
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (cancelled || !blob) return;
        const url = URL.createObjectURL(blob);
        blobUrlsRef.current.set(selectedVideo.relativePath, url);
        setPlayerSrc(url);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load video preview.");
      });
    return () => {
      cancelled = true;
    };
  }, [selectedVideo]);

  // Run dry-run check whenever the chosen video changes so approval binds to that exact file.
  useEffect(() => {
    if (!listing || !selectedPath) {
      setPreview(null);
      setApprovedYes(false);
      return undefined;
    }
    let cancelled = false;
    setApprovedYes(false);
    setPreview(null);
    setPreviewBusy(true);
    setError("");
    authedFetch("/api/channels/ebay/listing-video", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "preview", listing, videoPath: selectedPath }),
    })
      .then((r) => r.json())
      .then((j) => {
        if (cancelled) return;
        if (!j.ok) {
          setPreview(null);
          setError(j.error || "This video cannot be used on this listing.");
        } else {
          setPreview(j);
        }
      })
      .catch(() => {
        if (!cancelled) setError("Could not check this video.");
      })
      .finally(() => {
        if (!cancelled) setPreviewBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [listing, selectedPath]);

  const pollStatus = useCallback(async () => {
    if (!listing || !job?.idempotencyKey) return;
    setPolling(true);
    try {
      const r = await authedFetch("/api/channels/ebay/listing-video", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "poll",
          listing,
          idempotencyKey: job.idempotencyKey,
        }),
      });
      const j = await r.json();
      if (j.job) setJob(j.job);
      if (!j.ok && j.error) setError(j.error);
      if (j.ok && j.status === "live" && onLive) onLive(j);
    } catch {
      setError("Could not check eBay right now.");
    } finally {
      setPolling(false);
    }
  }, [listing, job?.idempotencyKey, onLive]);

  // Auto-check while eBay is reviewing the uploaded video.
  useEffect(() => {
    if (!job || job.status !== "checking") return undefined;
    const timer = setTimeout(() => {
      pollStatus();
    }, 6000);
    return () => clearTimeout(timer);
  }, [job, pollStatus]);

  async function handleChooseFile(e) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setUploadingFile(true);
    setError("");
    setApprovedYes(false);
    try {
      const fd = new FormData();
      fd.append("file", file);
      if (listing?.sku) fd.append("sku", String(listing.sku));
      const r = await authedFetch("/api/channels/ebay/listing-video-upload", {
        method: "POST",
        body: fd,
      });
      const j = await r.json();
      if (!j.ok) {
        setError(j.error || "Could not use that file.");
        return;
      }
      const localUrl = URL.createObjectURL(file);
      blobUrlsRef.current.set(j.file.relativePath, localUrl);
      const added = { ...j.file, forThisItem: true };
      setVideos((cur) => ({
        forThisItem: [added, ...cur.forThisItem.filter((v) => v.relativePath !== added.relativePath)],
        otherVideos: cur.otherVideos.filter((v) => v.relativePath !== added.relativePath),
        all: [added, ...cur.all.filter((v) => v.relativePath !== added.relativePath)],
      }));
      setSelectedPath(added.relativePath);
    } catch {
      setError("Could not load that file.");
    } finally {
      setUploadingFile(false);
    }
  }

  async function handleSend() {
    if (!preview?.ok || !approvedYes || sending || sendLockRef.current) return;
    sendLockRef.current = true;
    setSending(true);
    setError("");
    try {
      const r = await authedFetch("/api/channels/ebay/listing-video", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "send",
          listing,
          videoPath: selectedPath,
          approval: {
            ...preview.approvalBinding,
            approved: true,
            confirm: preview.confirmPhrase,
            approvedAt: new Date().toISOString(),
          },
        }),
      });
      const j = await r.json();
      if (j.job) setJob(j.job);
      if (!j.ok) {
        setError(j.error || "eBay could not add this video.");
      } else if (j.status === "live" && onLive) {
        onLive(j);
      }
    } catch {
      setError("Connection dropped. Press Check again before trying once more.");
    } finally {
      sendLockRef.current = false;
      setSending(false);
    }
  }

  if (!listing) return null;

  const listingLabel = listing.title || listing.sku || listing.listingId;
  const isChecking = job?.status === "checking";
  const isLive = job?.status === "live";
  const isInterrupted = Boolean(
    job &&
      ["preparing", "uploading", "attaching"].includes(job.status) &&
      !job.leaseActive &&
      job.errorMessage
  );
  const activeRunning = Boolean(
    job &&
      (isChecking || (["preparing", "uploading", "attaching"].includes(job.status) && !isInterrupted))
  );
  const canSend = Boolean(
    preview?.ok && approvedYes && !sending && !previewBusy && !uploadingFile && !activeRunning && !isLive
  );

  return (
    <dialog className="elv-dlg" ref={dialogRef} onClose={onClose}>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="elv-head">
        <div>
          <h3>Add a video to eBay</h3>
          <div className="elv-sub">{listingLabel}</div>
        </div>
        <button type="button" className="elv-btn quiet" onClick={onClose} disabled={sending}>
          Close
        </button>
      </div>

      {loading ? (
        <p className="elv-sub">Loading your videos…</p>
      ) : (
        <>
          <div className="elv-sec">
            <p className="elv-step-title">
              <span className={`elv-num ${selectedPath ? "done" : ""}`}>1</span>
              <span>Pick a video</span>
            </p>
            <select
              id="elv-pick"
              aria-label="Pick a saved video"
              value={selectedPath}
              onChange={(e) => setSelectedPath(e.target.value)}
              disabled={sending || activeRunning}
            >
              <option value="">Choose a video…</option>
              {videos.forThisItem.length > 0 && (
                <optgroup label="Made for this item">
                  {videos.forThisItem.map((v) => (
                    <option key={v.relativePath} value={v.relativePath}>
                      {v.name} ({formatMb(v.bytes)})
                    </option>
                  ))}
                </optgroup>
              )}
              {videos.otherVideos.length > 0 && (
                <optgroup label="Other videos">
                  {videos.otherVideos.map((v) => (
                    <option key={v.relativePath} value={v.relativePath}>
                      {v.name} ({formatMb(v.bytes)})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            <label className="elv-sub" htmlFor="elv-upload">
              Or pick a video from your computer (nothing goes to eBay yet)
            </label>
            <input
              id="elv-upload"
              type="file"
              accept="video/mp4,video/quicktime,.mp4,.mov,.webm,.mkv,.avi"
              onChange={handleChooseFile}
              disabled={uploadingFile || sending || activeRunning}
            />
            {uploadingFile && <span className="elv-sub">Checking your file…</span>}
          </div>

          {selectedVideo && (
            <div className="elv-sec">
              <p className="elv-step-title">
                <span className={`elv-num ${preview?.ok ? "done" : ""}`}>2</span>
                <span>Watch it</span>
              </p>
              {playerSrc ? (
                <video
                  key={playerSrc}
                  className="elv-player"
                  src={playerSrc}
                  controls
                  preload="metadata"
                />
              ) : (
                <p className="elv-sub">Loading player…</p>
              )}
              {previewBusy && <p className="elv-sub">Checking video…</p>}
              {preview?.ok && (
                <p className="elv-note">
                  {preview.video.needsConversion
                    ? "We will make an eBay-ready copy automatically. Your original file stays untouched."
                    : `Ready for eBay (${formatMb(preview.video.bytes)}). Only the video changes on your listing.`}
                </p>
              )}
            </div>
          )}

          {preview?.ok && !activeRunning && !isLive && (
            <div className="elv-sec">
              <p className="elv-step-title">
                <span className={`elv-num ${approvedYes ? "done" : ""}`}>3</span>
                <span>Approve</span>
              </p>
              <label className="elv-check">
                <input
                  type="checkbox"
                  checked={approvedYes}
                  onChange={(e) => setApprovedYes(e.target.checked)}
                  disabled={sending}
                />
                <span>
                  Yes, add <strong>{preview.video.name}</strong> to <strong>{listingLabel}</strong>.
                </span>
              </label>
            </div>
          )}

          {job && (
            <div className="elv-sec" role="status" aria-live="polite">
              <p className="elv-step-title">
                <span className={`elv-num ${isLive ? "done" : ""}`}>4</span>
                <span>Status</span>
              </p>
              <ul className="elv-steps">
                {(job.steps || []).map((step) => (
                  <li key={step.key} className="elv-step">
                    <span className={`elv-dot ${step.state}`} aria-hidden="true" />
                    <span>{step.label}</span>
                  </li>
                ))}
              </ul>
              {isChecking && (
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span className="elv-sub">eBay is checking your video.</span>
                  <button type="button" className="elv-btn quiet" onClick={pollStatus} disabled={polling}>
                    {polling ? "Checking…" : "Check again"}
                  </button>
                </div>
              )}
              {isInterrupted && (
                <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                  <span className="elv-sub">Upload was interrupted. Check status or send again.</span>
                  {job.ebayVideoId && (
                    <button type="button" className="elv-btn quiet" onClick={pollStatus} disabled={polling}>
                      {polling ? "Checking…" : "Check status"}
                    </button>
                  )}
                </div>
              )}
              {isLive && (
                <p className="elv-ok">Your video is live on this eBay listing. Nothing else changed.</p>
              )}
              {job.status === "failed_permission" && (
                <p className="elv-err">
                  eBay needs permission to add videos.{" "}
                  <a href="/connected-accounts" style={{ color: "#e0a84a" }}>
                    Reconnect eBay
                  </a>
                  {job.missingPermission ? ` (${job.missingPermission})` : ""}
                </p>
              )}
              {job.status === "failed" && (
                <p className="elv-err">
                  eBay could not add this video: {job.ebayStatusMessage || job.errorMessage || "Rejected by eBay."}
                  {job.rollback?.attempted
                    ? job.rollback.ok
                      ? " Your listing was put back safely."
                      : " Check your listing on eBay right away."
                    : ""}
                </p>
              )}
            </div>
          )}

          {error && (!job || (job.status !== "failed" && job.status !== "failed_permission")) && (
            <div className="elv-sec">
              <p className="elv-err" role="alert">
                {error}
              </p>
            </div>
          )}

          <div className="elv-acts">
            <button type="button" className="elv-btn quiet" onClick={onClose} disabled={sending}>
              Close
            </button>
            <button type="button" className="elv-btn primary" onClick={handleSend} disabled={!canSend}>
              {sending ? "Sending…" : isInterrupted || job?.retryable && job?.status === "failed" ? "Send again" : "Send to eBay"}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
