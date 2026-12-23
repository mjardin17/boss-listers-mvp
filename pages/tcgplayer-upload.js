// pages/tcgplayer-upload.js — "TCGplayer upload file"
//
// Plain screen, big buttons: pick cards (stock or Card Brain raw cards), review
// every row with its warnings, edit price and condition, Download CSV. A second
// section reads back the export Joshua downloads from the Seller Portal and
// explains any stock differences in plain words.
//
// Nothing here uploads anything. The CSV only downloads; Joshua uploads it in
// the TCGplayer Seller Portal himself, reviews the staged changes, and taps
// Move to Live himself. See docs/TCGPLAYER_UPLOAD_FORMAT.md.

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

const CONDITION_OPTIONS = ["", "Near Mint", "Lightly Played", "Moderately Played", "Heavily Played", "Damaged"];

export default function TcgplayerUploadPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pickMode, setPickMode] = useState("");
  const [pickedBatch, setPickedBatch] = useState("");
  const [batchCards, setBatchCards] = useState([]);
  const [selected, setSelected] = useState([]);
  const [game, setGame] = useState("");
  const [edits, setEdits] = useState({});
  const [preview, setPreview] = useState(null);
  const [notice, setNotice] = useState("");
  const [importing, setImporting] = useState(false);
  const [importResult, setImportResult] = useState(null);
  const fileRef = useRef(null);

  useEffect(() => {
    const timer = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(timer);
  }, []);

  async function load() {
    try {
      const res = await fetch("/api/tcgplayer/upload-file");
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "The upload screen could not load.");
      setData(json);
    } catch (err) {
      setError(err.message || "The upload screen could not load.");
    }
  }

  async function post(body) {
    const res = await fetch("/api/tcgplayer/upload-file", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({ ok: false, error: "The server did not answer." }));
    if (!json.ok) throw new Error(json.error || "That did not work.");
    return json;
  }

  const pickKey = (pick) => (pick.source === "stock"
    ? `stock:${pick.sku}`
    : pick.all ? `batch:${pick.batchId}:all` : `batch:${pick.batchId}:${pick.itemId}`);

  function togglePick(pick) {
    const key = pickKey(pick);
    setSelected((current) => (current.some((p) => pickKey(p) === key)
      ? current.filter((p) => pickKey(p) !== key)
      : [...current, pick]));
    setPreview(null);
  }

  function isSelected(pick) {
    const key = pickKey(pick);
    return selected.some((p) => pickKey(p) === key);
  }

  async function openBatch(batchId) {
    setPickedBatch(batchId);
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/tcgplayer/upload-file?batchId=${encodeURIComponent(batchId)}`);
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "That batch could not open.");
      setBatchCards(json.cards || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function useAllRawCards() {
    const batch = (data?.batches || []).find((b) => (b.confirmed || 0) > 0);
    if (!batch) {
      setError("There is no Card Brain batch with confirmed raw cards yet — scan some cards first.");
      return;
    }
    setSelected([{ source: "batch", batchId: batch.id, all: true }]);
    setPreview(null);
    setNotice(`Selected every confirmed raw card in the newest batch (${batch.confirmed} cards).`);
  }

  function setEdit(key, field, value) {
    setEdits((current) => ({ ...current, [key]: { ...(current[key] || {}), [field]: value } }));
    setPreview(null);
  }

  async function review() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const json = await post({ action: "preview", selected, game, edits });
      setPreview(json);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function downloadCsv() {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const json = await post({ action: "preview", selected, game, edits });
      setPreview(json);
      if (!json.csv) {
        setNotice("No rows are ready yet — every row needs a condition and a price of at least $0.01 first.");
        return;
      }
      const blob = new Blob([json.csv], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "bosslisters-tcgplayer-upload.csv";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setNotice(`Downloaded ${json.readyCount} row${json.readyCount === 1 ? "" : "s"}. Upload it in Seller Portal → Pricing → Import to Staged, then review before Move to Live.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function sendToGrade() {
    if (!selected.length) return;
    setBusy(true);
    setError("");
    try {
      const json = await post({ action: "grade", selected, game });
      setNotice(json.message);
      const refreshed = await post({ action: "preview", selected, game, edits });
      setPreview(refreshed);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function takeBackFromGrade(entryKey) {
    setBusy(true);
    try {
      const json = await post({ action: "ungrade", entryKey });
      setNotice("Back in the upload.");
      if (preview) {
        const refreshed = await post({ action: "preview", selected, game, edits });
        setPreview(refreshed);
      } else {
        setData((current) => (current ? { ...current, gradeList: json.gradeList } : current));
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function readBackExport(event) {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    setImporting(true);
    setError("");
    setImportResult(null);
    try {
      const text = await file.text();
      const res = await fetch("/api/tcgplayer/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ csv: text, fileName: file.name }),
      });
      const json = await res.json().catch(() => ({ ok: false, error: "The server did not answer." }));
      if (!json.ok) throw new Error(json.error || "That file could not be read.");
      setImportResult(json);
      void load();
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  const rows = preview ? preview.rows : [];

  return (
    <main style={{ maxWidth: 960, margin: "0 auto", padding: "24px 16px 64px" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <h1 style={{ fontSize: 26, fontWeight: 800 }}>TCGplayer upload file</h1>
        <Link href="/channels" className="nav-link" style={{ fontSize: 14 }}>← Channels</Link>
      </div>
      <p style={{ fontSize: 14, color: "#4b5563", marginTop: 6 }}>
        This screen builds a CSV you download and upload yourself in the TCGplayer Seller Portal.
        Nothing is posted, listed or sent anywhere from here — you review the file, upload it to
        Staged, and tap Move to Live yourself.{" "}
        <a href="https://help.tcgplayer.com/hc/en-us/articles/115002358027-Importing-and-Exporting-CSVs-to-Mass-Update-Prices-and-Quantities" target="_blank" rel="noreferrer">How the TCGplayer import works ↗</a>
      </p>

      {error ? <p style={{ color: "#b91c1c", fontSize: 14 }}>{error}</p> : null}
      {notice ? <p style={{ color: "#15803d", fontSize: 14 }}>{notice}</p> : null}

      {/* ---------------------------------------------------------- picking */}
      <section style={{ marginTop: 18 }}>
        <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 10 }}>1. Pick cards</h2>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <button type="button" className="btn-primary" style={{ fontSize: 16, padding: "12px 20px" }} onClick={() => { setPickMode(pickMode === "stock" ? "" : "stock"); setPickedBatch(""); }}>
            Pick stock cards
          </button>
          <button type="button" className="btn-primary" style={{ fontSize: 16, padding: "12px 20px" }} onClick={() => setPickMode(pickMode === "batches" ? "" : "batches")}>
            Card Brain raw cards
          </button>
          <button type="button" className="btn-primary" style={{ fontSize: 16, padding: "12px 20px" }} onClick={useAllRawCards}>
            All raw cards (newest batch)
          </button>
        </div>
        <p style={{ fontSize: 13, color: "#6b7280", marginTop: 8 }}>
          {selected.length} card{selected.length === 1 ? "" : "s"} selected
          {data && data.maxSelection ? ` (up to ${data.maxSelection} per review)` : ""}
        </p>
      </section>

      {pickMode === "stock" ? (
        <section style={{ marginTop: 8, border: "1px solid #e5e7eb", borderRadius: 10, padding: 14 }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 8 }}>Stock cards</h3>
          {data && data.stockUnavailable ? <p style={{ fontSize: 14, color: "#6b7280" }}>{data.stockUnavailable}</p> : null}
          {data && !data.stockUnavailable ? (
            <>
              <label style={{ fontSize: 14 }}>
                Which game?{" "}
                <select value={game} onChange={(e) => setGame(e.target.value)} style={{ fontSize: 14, padding: 6 }}>
                  <option value="">Choose…</option>
                  {(data.games || []).map((g) => <option key={g.id} value={g.id}>{g.label}</option>)}
                </select>
              </label>
              <ul style={{ marginTop: 10, display: "grid", gap: 6 }}>
                {(data.stock || []).map((item) => (
                  <li key={item.sku} style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 14 }}>
                    <input
                      type="checkbox"
                      checked={isSelected({ source: "stock", sku: item.sku })}
                      onChange={() => togglePick({ source: "stock", sku: item.sku })}
                    />
                    <span style={{ flex: 1 }}>{item.title}</span>
                    <span style={{ color: "#6b7280" }}>qty {item.quantity}{item.condition ? ` · ${item.condition}` : ""}</span>
                  </li>
                ))}
                {(data.stock || []).length === 0 ? <li style={{ fontSize: 14, color: "#6b7280" }}>No stock items yet.</li> : null}
              </ul>
            </>
          ) : null}
        </section>
      ) : null}

      {pickMode === "batches" ? (
        <section style={{ marginTop: 8, border: "1px solid #e5e7eb", borderRadius: 10, padding: 14 }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 8 }}>Card Brain batches</h3>
          <ul style={{ display: "grid", gap: 6 }}>
            {(data?.batches || []).map((batch) => (
              <li key={batch.id} style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 14 }}>
                <button type="button" onClick={() => void openBatch(batch.id)} style={{ textAlign: "left", textDecoration: "underline" }}>
                  {batch.purpose || "Batch"} · {batch.confirmed} confirmed · {String(batch.createdAt || "").slice(0, 10)}
                </button>
                <button type="button" onClick={() => { setSelected([{ source: "batch", batchId: batch.id, all: true }]); setPreview(null); setNotice(`Selected every confirmed raw card in this batch (${batch.confirmed}).`); }} style={{ fontSize: 13 }}>
                  Use all raw cards
                </button>
              </li>
            ))}
            {(data?.batches || []).length === 0 ? <li style={{ fontSize: 14, color: "#6b7280" }}>No Card Brain batches yet.</li> : null}
          </ul>
          {pickedBatch && batchCards.length ? (
            <ul style={{ marginTop: 10, display: "grid", gap: 6, maxHeight: 260, overflowY: "auto" }}>
              {batchCards.map((card) => (
                <li key={card.id} style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 14 }}>
                  <input
                    type="checkbox"
                    checked={isSelected({ source: "batch", batchId: pickedBatch, itemId: card.id })}
                    onChange={() => togglePick({ source: "batch", batchId: pickedBatch, itemId: card.id })}
                  />
                  <span style={{ flex: 1 }}>
                    {[card.name, card.set, card.number].filter(Boolean).join(" ") || card.filename}
                    {card.graded ? " (graded — needs photos in the portal)" : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {/* ---------------------------------------------------------- review */}
      <section style={{ marginTop: 22 }}>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          <button type="button" className="btn-primary" style={{ fontSize: 16, padding: "12px 24px" }} disabled={busy || !selected.length} onClick={() => void review()}>
            {preview ? "Review again" : "Review rows"}
          </button>
          <button type="button" className="btn-primary" style={{ fontSize: 16, padding: "12px 24px" }} disabled={busy || !selected.length} onClick={() => void downloadCsv()}>
            Download CSV
          </button>
          <button type="button" style={{ fontSize: 15, padding: "10px 16px", border: "1px solid #d1d5db", borderRadius: 8 }} disabled={busy || !selected.length} onClick={() => void sendToGrade()}>
            Send these to grade instead
          </button>
        </div>

        {preview ? (
          <div style={{ marginTop: 14 }}>
            <p style={{ fontSize: 14, color: "#374151" }}>
              <strong>{preview.readyCount}</strong> row{preview.readyCount === 1 ? "" : "s"} ready for the file ·{" "}
              <strong>{preview.skippedCount}</strong> not ready yet ·{" "}
              <strong>{preview.needsManualMatch.length}</strong> need a manual match ·{" "}
              <strong>{preview.gradeSentCount}</strong> sent to grade instead
              {preview.blockedCount ? ` · ${preview.blockedCount} stopped by a listing guard` : ""}
            </p>

            <div style={{ display: "grid", gap: 10 }}>
              {rows.map((row) => (
                <div key={row.key} style={{ border: row.ready ? "1px solid #d1d5db" : "1px solid #f59e0b", borderRadius: 10, padding: 12 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10, fontSize: 14 }}>
                    <strong>{row.title}</strong>
                    <span style={{ color: row.ready ? "#15803d" : "#b45309" }}>
                      {row.ready ? "in the file" : "not in the file yet"}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: 14, flexWrap: "wrap", marginTop: 8, fontSize: 14, alignItems: "center" }}>
                    <label>
                      Condition{" "}
                      <select
                        value={(edits[row.key] && edits[row.key].condition) || row.cells.Condition || ""}
                        onChange={(e) => setEdit(row.key, "condition", e.target.value)}
                        style={{ padding: 6, fontSize: 14 }}
                      >
                        <option value="">Choose…</option>
                        {CONDITION_OPTIONS.filter(Boolean).map((c) => <option key={c} value={c}>{c}</option>)}
                      </select>
                    </label>
                    <label>
                      Quantity{" "}
                      <input
                        type="number"
                        min="0"
                        step="1"
                        style={{ width: 76, padding: 6, fontSize: 14 }}
                        value={(edits[row.key] && edits[row.key].quantity !== undefined) ? edits[row.key].quantity : (row.quantity == null ? "" : row.quantity)}
                        onChange={(e) => setEdit(row.key, "quantity", e.target.value)}
                      />
                    </label>
                    <label>
                      Price ${" "}
                      <input
                        type="text"
                        inputMode="decimal"
                        style={{ width: 96, padding: 6, fontSize: 14 }}
                        placeholder={row.suggestion ? `${row.suggestion} (${row.confidence})` : "type a price"}
                        value={(edits[row.key] && edits[row.key].price) || ""}
                        onChange={(e) => setEdit(row.key, "price", e.target.value)}
                      />
                    </label>
                    <span style={{ color: "#6b7280" }}>
                      TCGplayer ID {row.cells["TCGplayer ID"] || "—"} · {row.cells["Product Name"]}
                    </span>
                  </div>
                  {row.warnings.length ? (
                    <ul style={{ marginTop: 8, marginLeft: 18, fontSize: 13, color: "#b45309", display: "grid", gap: 3 }}>
                      {row.warnings.map((w) => <li key={w}>{w}</li>)}
                    </ul>
                  ) : null}
                </div>
              ))}
            </div>

            {preview.needsManualMatch.length ? (
              <div style={{ marginTop: 16, border: "1px solid #e5e7eb", borderRadius: 10, padding: 14 }}>
                <h3 style={{ fontSize: 15, fontWeight: 700 }}>Needs a manual match ({preview.needsManualMatch.length})</h3>
                <p style={{ fontSize: 13, color: "#6b7280" }}>These never go into the file automatically — the TCGplayer catalog has no exact match, so you pick the right product in the Seller Portal.</p>
                <ul style={{ marginLeft: 18, fontSize: 14, display: "grid", gap: 4 }}>
                  {preview.needsManualMatch.map((entry) => (
                    <li key={entry.key}>
                      <strong>{entry.title}</strong> — {entry.reason}
                      {entry.choices && entry.choices.length ? (
                        <span> Choices: {entry.choices.map((c) => `${c.productName} (${c.subTypeName}, ID ${c.productId})`).join(" | ")}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* ------------------------------------------------------- grade list */}
      <section style={{ marginTop: 26, border: "1px solid #e5e7eb", borderRadius: 10, padding: 14 }}>
        <h2 style={{ fontSize: 17, fontWeight: 700 }}>Grade list</h2>
        <p style={{ fontSize: 13, color: "#6b7280" }}>
          Cards whose graded value beats the raw value. They stay out of the upload file until you take them back.
        </p>
        <ul style={{ display: "grid", gap: 6, marginTop: 8 }}>
          {(preview?.gradeList || data?.gradeList || []).map((entry) => (
            <li key={entry.fieldsKey} style={{ display: "flex", gap: 10, alignItems: "center", fontSize: 14 }}>
              <span style={{ flex: 1 }}>{entry.title}</span>
              <span style={{ color: "#6b7280" }}>raw ${entry.raw} → graded +${entry.profit} after fees</span>
              <button type="button" style={{ fontSize: 13, border: "1px solid #d1d5db", borderRadius: 6, padding: "4px 8px" }} onClick={() => void takeBackFromGrade(entry.fieldsKey)}>
                Put back in upload
              </button>
            </li>
          ))}
          {(preview?.gradeList || data?.gradeList || []).length === 0 ? (
            <li style={{ fontSize: 14, color: "#6b7280" }}>Nothing on the grade list yet.</li>
          ) : null}
        </ul>
      </section>

      {/* ----------------------------------------------------- read back in */}
      <section style={{ marginTop: 26, border: "1px solid #e5e7eb", borderRadius: 10, padding: 14 }}>
        <h2 style={{ fontSize: 17, fontWeight: 700 }}>Import TCGplayer export</h2>
        <p style={{ fontSize: 14, color: "#4b5563" }}>
          Download your current inventory from Seller Portal → Pricing → <strong>Export From Live</strong>,
          then choose that file here. BossListers records it so stock counts line up across sites and
          tells you the differences in plain words.
        </p>
        <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={(e) => void readBackExport(e)} style={{ fontSize: 14 }} />
        {importing ? <p style={{ fontSize: 14 }}>Reading…</p> : null}
        {importResult ? (
          <div style={{ marginTop: 10, fontSize: 14 }}>
            <p><strong>{importResult.rowCount}</strong> rows recorded from {importResult.fileName || "your export"} on {importResult.date}.</p>
            {importResult.stockUnavailable ? <p style={{ color: "#b45309" }}>{importResult.stockUnavailable}</p> : null}
            {importResult.messages && importResult.messages.length ? (
              <ul style={{ marginLeft: 18, display: "grid", gap: 4 }}>
                {importResult.messages.map((m) => <li key={m}>{m}</li>)}
              </ul>
            ) : <p style={{ color: "#15803d" }}>No differences to report.</p>}
          </div>
        ) : null}
        {data && data.lastImport && !importResult ? (
          <p style={{ fontSize: 13, color: "#6b7280", marginTop: 8 }}>
            Last import: {data.lastImport.rowCount} rows on {data.lastImport.date}.
          </p>
        ) : null}
      </section>
    </main>
  );
}
