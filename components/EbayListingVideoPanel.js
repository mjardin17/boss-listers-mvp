"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

// Reusable dialog/panel for attaching ONE commercial or chosen video file to an eBay listing.
// Mounted on existing listing pages (pages/storefronts.js and pages/stock.js).
// Nothing goes to eBay until Josh watches the video, checks yes for that exact video and
// that exact listing, and presses "Send video to eBay".

const CSS = `
.elv-dlg{background:#151e2d;color:#f1e9d6;border:1px solid #33425a;border-radius:14px;padding:22px;max-width:640px;width:calc(100% - 28px);font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
.elv-dlg::backdrop{background:rgba(5,8,14,.74)}
.elv-head{display:flex;justify-content:space-between;align-items:flex-start;gap:12px;margin-bottom:14px}
.elv-head h3{margin:0;font-size:17px;font-weight:650}
.elv-sub{color:#8e9db3;font-size:12.5px}
.elv-sec{display:grid;gap:10px;padding:12px 0;border-top:1px solid #1f2a3b}
.elv-sec label{font-size:13px;font-weight:600;color:#c9d2e0}
.elv-dlg select,.elv-dlg input[type="file"]{width:100%;padding:8px 10px;border-radius:8px;border:1px solid #33425a;background:#0c121c;color:#f1e9d6;font:inherit}
.elv-player{width:100%;max-height:320px;border-radius:10px;background:#05080e;border:1px solid #1f2a3b}
.elv-btn{all:unset;cursor:pointer;padding:8px 14px;border-radius:8px;font-size:13px;font-weight:600;white-space:nowrap;text-align:center}
.elv-btn.primary{background:#e0a84a;color:#1b1407}
.elv-btn.primary:hover{background:#eab865}
.elv-btn.quiet{border:1px solid #33425a;color:#c9d2e0}
.elv-btn.quiet:hover{border-color:#8e9db3;color:#f1e9d6}
.elv-btn:disabled{opacity:.45;cursor:not-allowed}
.elv-check{display:flex;gap:10px;align-items:flex-start;cursor:pointer;padding:10px 12px;border-radius:10px;background:#0c121c;border:1px solid #33425a;font-size:13.5px;color:#f1e9d6}
.elv-check input{accent-color:#e0a84a;width:16px;height:16px;margin-top:2px;flex:none}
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
  const [loading, setLoading] = useState(true);
  const [videos, setVideos] = useState({ forThisItem: [], otherVideos: [], all: [] });
  const [selectedPath, setSelectedPath] = useState("");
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
        setError(j.error || "Could not load commercials for this listing.");
        return;
      }
      setVideos(j.videos || { forThisItem: [], otherVideos: [], all: [] });
      setJob(j.job || null);
      const first = j.videos?.forThisItem?.[0] || j.videos?.all?.[0] || null;
      setSelectedPath((cur) => cur || first?.relativePath || "");
    } catch {
      setError("Could not reach the server to load commercials.");
    } finally {
      setLoading(false);
    }
  }, [listing]);

  useEffect(() => {
    setSelectedPath("");
    setPreview(null);
    setApprovedYes(false);
    setJob(null);
    setError("");
    loadList();
  }, [loadList]);

  // Run dry-run preview whenever Josh selects a video so approval binds to the exact SHA-256.
  useEffect(() => {
    if (!listing || !selectedPath) {
      setPreview(null);
      setApprovedYes(false);
      return;
    }
    let cancelled = false;
    setApprovedYes(false);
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
          setError(j.error || "This video cannot be prepared for this listing.");
        } else {
          setPreview(j);
        }
      })
      .catch(() => {
        if (!cancelled) setError("Could not inspect the selected video.");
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
      setError("Could not check eBay video status right now.");
    } finally {
      setPolling(false);
    }
  }, [listing, job?.idempotencyKey, onLive]);

  // Auto-poll while eBay is checking the uploaded video.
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
        setError(j.error || "Could not load that video file.");
        return;
      }
      const added = { ...j.file, forThisItem: true };
      setVideos((cur) => ({
        forThisItem: [added, ...cur.forThisItem.filter((v) => v.relativePath !== added.relativePath)],
        otherVideos: cur.otherVideos.filter((v) => v.relativePath !== added.relativePath),
        all: [added, ...cur.all.filter((v) => v.relativePath !== added.relativePath)],
      }));
      setSelectedPath(added.relativePath);
    } catch {
      setError("Could not upload the selected video file to BossListers.");
    } finally {
      setUploadingFile(false);
    }
  }

  async function handleSend() {
    if (!preview?.ok || !approvedYes || sending) return;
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
            approved: true,
            confirm: preview.confirmPhrase,
            approvedAt: new Date().toISOString(),
            approvedListingKey: preview.approvalBinding.approvedListingKey,
            approvedVideoSha256: preview.approvalBinding.approvedVideoSha256,
          },
        }),
      });
      const j = await r.json();
      if (j.job) setJob(j.job);
      if (!j.ok) {
        setError(j.error || "eBay refused the video.");
      } else if (j.status === "live" && onLive) {
        onLive(j);
      }
    } catch {
      setError("The request did not reach the server. Check status before trying again so nothing uploads twice.");
    } finally {
      setSending(false);
    }
  }

  if (!listing) return null;

  const selectedVideo = videos.all.find((v) => v.relativePath === selectedPath) || null;
  const activeRunning = job && ["preparing", "uploading", "checking", "attaching"].includes(job.status);
  const canSend = Boolean(preview?.ok && approvedYes && !sending && !previewBusy && !uploadingFile && !activeRunning);

  return (
    <dialog className="elv-dlg" ref={dialogRef} onClose={onClose}>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="elv-head">
        <div>
          <h3>Listing video for eBay</h3>
          <div className="elv-sub">
            {listing.title || listing.sku || listing.listingId}
            {listing.listingId ? ` · Listing ${listing.listingId}` : ""}
            {listing.sku ? ` · SKU ${listing.sku}` : ""}
          </div>
        </div>
        <button type="button" className="elv-btn quiet" onClick={onClose} disabled={sending}>Close</button>
      </div>

      {loading ? (
        <p className="elv-sub">Loading commercials…</p>
      ) : (
        <>
          <div className="elv-sec">
            <label htmlFor="elv-pick">Pick a commercial or saved video</label>
            <select
              id="elv-pick"
              value={selectedPath}
              onChange={(e) => setSelectedPath(e.target.value)}
              disabled={sending || activeRunning}
            >
              <option value="">— Choose a video —</option>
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
                <optgroup label="Other commercials">
                  {videos.otherVideos.map((v) => (
                    <option key={v.relativePath} value={v.relativePath}>
                      {v.name} ({formatMb(v.bytes)})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            <label htmlFor="elv-upload">Or choose your own video file (loads locally for preview — sends nothing to eBay)</label>
            <input
              id="elv-upload"
              type="file"
              accept="video/mp4,video/quicktime,.mp4,.mov,.webm,.mkv,.avi"
              onChange={handleChooseFile}
              disabled={uploadingFile || sending || activeRunning}
            />
            {uploadingFile && <span className="elv-sub">Loading your video file for preview…</span>}
          </div>

          {selectedVideo && (
            <div className="elv-sec">
              <label>Watch before sending</label>
              <video
                key={selectedVideo.relativePath}
                className="elv-player"
                src={selectedVideo.previewUrl}
                controls
                preload="metadata"
              />
              {previewBusy && <p className="elv-sub">Checking video format and size…</p>}
              {preview?.ok && (
                <p className="elv-note">
                  {preview.video.needsConversion
                    ? `Will convert a separate copy with ffmpeg (${preview.video.conversionReasons.join("; ")}) and keep your original file untouched.`
                    : `Ready for eBay (${formatMb(preview.video.bytes)}, MP4 H.264). Only the video spot on this listing will be changed — title, price, quantity, photos, text, and policies stay identical.`}
                </p>
              )}
            </div>
          )}

          {preview?.ok && !activeRunning && job?.status !== "live" && (
            <div className="elv-sec">
              <label className="elv-check">
                <input
                  type="checkbox"
                  checked={approvedYes}
                  onChange={(e) => setApprovedYes(e.target.checked)}
                  disabled={sending}
                />
                <span>
                  Yes — put <strong>{preview.video.name}</strong> in the video spot of eBay listing{" "}
                  <strong>{listing.title || listing.sku || listing.listingId}</strong> ({preview.listingKey}).
                </span>
              </label>
            </div>
          )}

          {job && (
            <div className="elv-sec" role="status" aria-live="polite">
              <label>eBay video status</label>
              <ul className="elv-steps">
                {(job.steps || []).map((step) => (
                  <li key={step.key} className="elv-step">
                    <span className={`elv-dot ${step.state}`} aria-hidden="true" />
                    <span>{step.label}</span>
                  </li>
                ))}
              </ul>
              {job.status === "checking" && (
                <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                  <span className="elv-sub">eBay is checking this video (video id {job.ebayVideoId}).</span>
                  <button type="button" className="elv-btn quiet" onClick={pollStatus} disabled={polling}>
                    {polling ? "Checking…" : "Check status now"}
                  </button>
                </div>
              )}
              {job.status === "live" && (
                <p className="elv-ok">
                  Live on eBay listing (video id {job.ebayVideoId}). Before-and-after check passed: only the video changed.
                </p>
              )}
              {job.status === "failed_permission" && (
                <p className="elv-err">
                  Missing eBay permission: <strong>{job.missingPermission}</strong>. {job.errorMessage}{" "}
                  <a href="/connected-accounts" style={{ color: "#e0a84a" }}>Reconnect eBay</a> (will not retry automatically).
                </p>
              )}
              {job.status === "failed" && (
                <p className="elv-err">
                  eBay said no: {job.ebayStatusMessage || job.errorMessage || "Video was rejected."}
                </p>
              )}
            </div>
          )}

          {error && (!job || (job.status !== "failed" && job.status !== "failed_permission")) && (
            <div className="elv-sec">
              <p className="elv-err" role="alert">{error}</p>
            </div>
          )}

          <div className="elv-acts">
            <button type="button" className="elv-btn quiet" onClick={onClose} disabled={sending}>Close</button>
            <button type="button" className="elv-btn primary" onClick={handleSend} disabled={!canSend}>
              {sending ? "Sending to eBay…" : "Send video to eBay"}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
