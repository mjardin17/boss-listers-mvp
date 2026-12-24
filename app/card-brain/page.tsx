"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { authedFetch, getValidSession } from "../../lib/clientAuth";
import imageCompression from "browser-image-compression";
import StockCommercialChoice from "../../components/StockCommercialChoice";

type CardFields = { set?: string | null; cardNumber?: string | null; name?: string | null; player?: string | null; variant?: string | null; edition?: string | null; language?: string | null; graded?: boolean | null; gradingCompany?: string | null; grade?: string | null; conditionNotes?: string | null; [key: string]: unknown };
type Candidate = CardFields & { similarity?: number; cardId?: string };
type Item = { id: string; ordinal: number; filename: string; status: string; reviewRequired: boolean; identification: { status: string; fields: CardFields; error?: string; cardId?: string; candidates?: Candidate[] } | null; prices?: any; prohibitedForSale?: boolean; error?: string | null; decision?: { action: string } | null };
type Batch = { id: string; status: string; total: number; completed: number; reviewRequired: number; createdAt?: string; items: Item[] };
type Rules = { rawLowPercent: number | null; rawHighPercent: number | null; gradedLowPercent: number | null; gradedHighPercent: number | null; bulkLowPercent: number | null; bulkHighPercent: number | null };
const CARD_BRAIN_GRADES = ["10", "9", "8", "7"] as const;
type EditFields = { set: string; cardNumber: string; variant: string; language: string; graded: string; gradingCompany: string; grade: string };

function money(value: unknown) { return typeof value === "number" && Number.isFinite(value) ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value) : "—"; }
function priceLabel(result: any) { return result?.market == null ? "Unavailable" : money(result.market); }
function soldCompsCell(result: any) {
  if (result?.status === 'unavailable' || result?.market == null) return <span className="rounded bg-zinc-900 p-1.5 text-center text-zinc-500">— no price source</span>;
  const salesText = result.count != null && result.count > 0 ? ` · ${result.count} sales, last 90 days` : '';
  return <span className="rounded bg-zinc-900 p-1.5 text-center">{money(result.market)}{salesText}</span>;
}
function editDefaults(fields: CardFields): EditFields {
  return { set: String(fields.set || ""), cardNumber: String(fields.cardNumber || ""), variant: String(fields.variant || ""), language: String(fields.language || ""), graded: fields.graded === true ? "graded" : fields.graded === false ? "raw" : "unknown", gradingCompany: String(fields.gradingCompany || ""), grade: String(fields.grade || "") };
}

export default function CardBrainPage() {
  const [fronts, setFronts] = useState<File[]>([]);
  const [backs, setBacks] = useState<File[]>([]);
  const [batch, setBatch] = useState<Batch | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [rules, setRules] = useState<Rules>({ rawLowPercent: null, rawHighPercent: null, gradedLowPercent: null, gradedHighPercent: null, bulkLowPercent: null, bulkHighPercent: null });
  const [offer, setOffer] = useState<any>(null);
  const [categoryByItem, setCategoryByItem] = useState<Record<string, string>>({});
  const [editFields, setEditFields] = useState<Record<string, EditFields>>({});
  const [selectedCandidates, setSelectedCandidates] = useState<Record<string, Candidate>>({});
  const [reviewPage, setReviewPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [recognitionStatus, setRecognitionStatus] = useState<{ ready: boolean; missing?: string } | null>(null);
  const [gradedSettings, setGradedSettings] = useState<any>(null);
  const [sourcePlugins, setSourcePlugins] = useState<any[]>([]);
  const [credit, setCredit] = useState<any>(null);
  const [gradedRun, setGradedRun] = useState<any>(null);
  const [conditionByCard, setConditionByCard] = useState<Record<string, { centering: boolean | null; corners: boolean | null; edges: boolean | null; surface: boolean | null }>>({});
  const [forceGradedById, setForceGradedById] = useState<Record<string, boolean>>({});
  const [showGradedSettings, setShowGradedSettings] = useState(false);
  const [gradedBusy, setGradedBusy] = useState(false);
  const [videoDraft, setVideoDraft] = useState<any>(null);
  const [showVideoChoice, setShowVideoChoice] = useState(false);
  const [videoBusy, setVideoBusy] = useState(false);
  const [videoError, setVideoError] = useState("");
  const [videoMessage, setVideoMessage] = useState("");

  const request = useCallback(async (url: string, init: RequestInit = {}) => {
    const session = await getValidSession("/card-brain");
    if (!session?.accessToken) throw new Error("Sign in to use Card Brain.");
    const response = await authedFetch(url, init, "/card-brain");
    const data = await response.json();
    if (!response.ok || data.ok === false) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }, []);
  const loadBatch = useCallback(async (id: string) => {
    const data = await request(`/api/card-brain/batches/${id}`);
    setBatch(data.batch);
    return data.batch as Batch;
  }, [request]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
    const [batchData, rulesData, statusData, gradedSettingsData, creditData] = await Promise.all([
      request("/api/card-brain/batches"),
      request("/api/card-brain/rules"),
      request("/api/card-brain"),
      request("/api/card-brain/graded-finder"),
      request("/api/card-brain/credits"),
    ]);
    if (!active) return;
    setBatches(batchData.batches);
    setRules(rulesData.rules);
    if (batchData.batches[0]) setBatch(batchData.batches[0]);
    setGradedSettings(gradedSettingsData.settings);
    setSourcePlugins(gradedSettingsData.plugins);
    setCredit(creditData);
    const pm = statusData?.pictureMemory;
    if (pm) {
      setRecognitionStatus({
        ready: Boolean(pm.setup),
        missing: pm.setup ? undefined : String(pm.message || "not set up"),
      });
    }
      } catch (e) { if (active) setError(e instanceof Error ? e.message : "Could not load Card Brain."); }
    })();
    return () => { active = false; };
  }, [request]);
  async function analyzeGraded() {
    if (!batch) return;
    setGradedBusy(true); setError("");
    try {
      const data = await request("/api/card-brain/graded-finder", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "analyze", batchId: batch.id, forceGradedById }),
      });
      setGradedRun(data.run);
      setMessage(`Worth-to-grade analysis complete: ${data.run.candidates.length} cards with graded lookups, ${data.run.shortlist.length} on the shortlist, ${data.run.notPricedYet} not priced yet.`);
    } catch (e) { setError(e instanceof Error ? e.message : "Analysis failed."); }
    finally { setGradedBusy(false); }
  }

  async function refreshGrade(card: any, grader: string, grade: string) {
    setError("");
    try {
      const data = await request("/api/card-brain/graded-finder", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh", cardId: card.cardId, grader, grade, fields: card.fields }),
      });
      if (data.skipped) { setError(data.reason); return; }
      setGradedRun((prev: any) => {
        if (!prev) return prev;
        return {
          ...prev,
          candidates: prev.candidates.map((c: any) => {
            if (c.id === card.id) {
              return {
                ...c,
                graded: { ...c.graded, [grade]: data.result.market },
                gradedConsensus: {
                  ...c.gradedConsensus,
                  [grade]: { value: data.result.market, confidence: "Medium", count: 1, methodology: "Refreshed via SoldComps.io lookup" },
                },
              };
            }
            return c;
          }),
        };
      });
      const creditsText = data.creditsCharged != null ? ` ${data.creditsCharged} credits.` : "";
      setMessage(`Refreshed PSA ${grade} for ${card.name}: ${money(data.result.market)} (price from ${data.priceDate})${creditsText}`);
    } catch (e) { setError(e instanceof Error ? e.message : "Refresh failed."); }
  }

  async function exportShortlist() {
    if (!gradedRun) return;
    setError("");
    try {
      const merged = { ...gradedRun, candidates: gradedRun.candidates.map((c: any) => ({ ...c, conditionCheck: conditionByCard[c.id] || c.conditionCheck })) };
      const blobRes = await fetch(`/api/card-brain/graded-finder`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "export", run: merged }),
      });
      if (!blobRes.ok) throw new Error(await blobRes.text().then((t) => t || `Export failed (${blobRes.status})`));
      const blob = await blobRes.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = "send-to-grade-shortlist.csv"; document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
      setMessage("Send-to-grade shortlist exported.");
    } catch (e) { setError(e instanceof Error ? e.message : "Export failed."); }
  }

  async function saveGradedSettings() {
    if (!gradedSettings) return;
    setBusy(true); setError("");
    try {
      const data = await request("/api/card-brain/graded-finder", {
        method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ settings: gradedSettings }),
      });
      setGradedSettings(data.settings);
      setMessage("Graded-finder settings saved.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save settings."); }
    finally { setBusy(false); }
  }

  // Confirmed, sellable cards in this batch as draft items. The photo is the
  // batch's own front image (served by the authenticated batch image route);
  // grade fields ride along so a stock commercial can show a grade badge
  // when grade data exists.
  function confirmedVideoItems() {
    if (!batch) return [];
    return batch.items
      .filter((item: any) => item.identification?.status === "confirmed" && !item.prohibitedForSale)
      .map((item: any) => ({
        id: item.id,
        title: item.identification?.fields?.name || item.identification?.fields?.player || `Photo ${item.ordinal}`,
        set: item.identification?.fields?.set || null,
        cardNumber: item.identification?.fields?.cardNumber || null,
        variant: item.identification?.fields?.variant || null,
        condition: item.identification?.fields?.conditionNotes || null,
        priceMedian: item.prices?.combined?.market || null,
        priceSource: "consensus",
        lane: "trading_cards",
        category: "trading_cards",
        imageUrl: batch.id ? `/api/card-brain/batches/${batch.id}/images/${item.id}?side=front` : "",
        storeUrl: "",
        description: "",
        graded: item.identification?.fields?.graded ?? null,
        grade: item.identification?.fields?.grade ?? null,
        gradingCompany: item.identification?.fields?.gradingCompany ?? null,
      }));
  }

  async function createVideoDraft(customItems?: any[], mediaOptions?: { voiceoverEnabled?: boolean; captionsEnabled?: boolean; voice?: string; captionStyle?: any }) {
    const items = customItems || confirmedVideoItems();
    if (items.length === 0) { setVideoError("No confirmed, sellable cards in this batch."); return; }
    setVideoBusy(true); setVideoError(""); setVideoMessage("");
    try {
      // Channel resolves server-side through lib/channelVideos.js (so renamed
      // Cards channel names in settings are picked up automatically).
      const data = await request("/api/video-drafts", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items,
          format: "short",
          ...(mediaOptions?.voiceoverEnabled !== undefined ? { voiceoverEnabled: mediaOptions.voiceoverEnabled } : {}),
          ...(mediaOptions?.captionsEnabled !== undefined ? { captionsEnabled: mediaOptions.captionsEnabled } : {}),
          ...(mediaOptions?.voice ? { voice: mediaOptions.voice } : {}),
          ...(mediaOptions?.captionStyle ? { captionStyle: mediaOptions.captionStyle } : {}),
        }),
      });
      setVideoDraft(data.draft);
      const chLabel = data.draft?.channel?.name ? ` · ${data.draft.channel.name}` : "";
      setVideoMessage(`Video draft created: ${data.draft.title} (${data.draft.items.length} items${chLabel}). Go to Video Drafts to review and approve.`);
    } catch (e) { setVideoError(e instanceof Error ? e.message : "Could not create video draft."); throw e; }
    finally { setVideoBusy(false); }
  }

  async function createStockVideoDraft({ items, voiceoverEnabled, captionsEnabled, ...stockCommercial }: { items: any[]; backgroundId: string; mode: string; bannerMode: string; voiceoverEnabled?: boolean; captionsEnabled?: boolean; voice?: string; captionStyle?: any }) {
    setVideoBusy(true); setVideoError(""); setVideoMessage("");
    try {
      const data = await request("/api/video-drafts", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items,
          format: "short",
          ...(voiceoverEnabled !== undefined ? { voiceoverEnabled } : {}),
          ...(captionsEnabled !== undefined ? { captionsEnabled } : {}),
          ...(stockCommercial.voice ? { voice: stockCommercial.voice } : {}),
          ...(stockCommercial.captionStyle ? { captionStyle: stockCommercial.captionStyle } : {}),
          stockCommercial: { ...stockCommercial, voiceoverEnabled, captionsEnabled },
        }),
      });
      setVideoDraft(data.draft);
      const chLabel = data.draft?.channel?.name ? ` · ${data.draft.channel.name}` : "";
      setVideoMessage(`Stock commercial draft created: ${data.draft.title} (${data.draft.items.length} items${chLabel}). Go to Video Drafts to review and approve.`);
    } catch (e) { setVideoError(e instanceof Error ? e.message : "Could not create stock commercial draft."); throw e; }
    finally { setVideoBusy(false); }
  }

  useEffect(() => { setReviewPage(0); }, [batch?.id]);
  useEffect(() => {
    if (!batch || !["queued", "processing"].includes(batch.status)) return;
    const timer = window.setInterval(() => { void loadBatch(batch.id).catch((e) => setError(e.message)); }, 1800);
    return () => window.clearInterval(timer);
  }, [batch?.id, batch?.status, loadBatch]);

  const progress = useMemo(() => batch?.total ? Math.round(batch.completed / batch.total * 100) : 0, [batch]);
  const reviewItems = batch?.items.filter((item) => item.reviewRequired && !item.decision) || [];
  const reviewPageItems = reviewItems.slice(reviewPage * 20, (reviewPage + 1) * 20);

  async function uploadBatch(purpose: "identify" | "buy_offer") {
    if (!fronts.length) { setError("Choose at least one front photo."); return; }
    if (backs.length && backs.length !== fronts.length) { setError("Choose the same number of back photos as fronts, in matching order, or leave backs empty."); return; }
    setBusy(true); setError(""); setMessage(""); setOffer(null);
    let uploadId = "";
    setUploadProgress(0);
    try {
      const start = await request("/api/card-brain/batches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "start", total: fronts.length, purpose }) });
      uploadId = start.upload.uploadId;
      const chunkSize = backs.length ? 2 : 4;
      const compressionOptions = { maxSizeMB: 0.9, maxWidthOrHeight: 1600, useWebWorker: true, fileType: "image/jpeg" };
      for (let offset = 0; offset < fronts.length; offset += chunkSize) {
        const files = fronts.slice(offset, offset + chunkSize);
        const form = new FormData();
        form.append("action", "chunk"); form.append("uploadId", uploadId);
        for (let index = 0; index < files.length; index += 1) {
          const absoluteIndex = offset + index;
          const source = files[index];
          const front = await imageCompression(source, compressionOptions);
          form.append("indices", String(absoluteIndex));
          form.append("photos", front, `${absoluteIndex + 1}.jpg`);
          if (backs.length) {
            const back = await imageCompression(backs[absoluteIndex], compressionOptions);
            form.append("backs", back, `${absoluteIndex + 1}-back.jpg`);
          }
        }
        await request("/api/card-brain/batches", { method: "POST", body: form });
        setUploadProgress(Math.min(99, Math.round((offset + files.length) / fronts.length * 100)));
      }
      const data = await request("/api/card-brain/batches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "complete", uploadId }) });
      uploadId = "";
      setUploadProgress(100);
      setBatch(data.batch); setBatches((current) => [data.batch, ...current]);
      setFronts([]); setBacks([]);
      setMessage(`Batch queued: ${data.batch.total.toLocaleString()} photo${data.batch.total === 1 ? "" : "s"}.`);
    } catch (e) {
      if (uploadId) await request("/api/card-brain/batches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "abort", uploadId }) }).catch(() => {});
      setError(e instanceof Error ? e.message : "Batch upload failed.");
    } finally { setBusy(false); }
  }

  async function decide(item: Item, action: "confirm" | "correct" | "reject") {
    if (!batch) return;
    setBusy(true); setError("");
    try {
      const edited = editFields[item.id] || editDefaults(item.identification?.fields || {});
      const chosen = selectedCandidates[item.id];
      const base = chosen || item.identification?.fields || {};
      const fields = {
        ...base,
        set: edited.set.trim(), cardNumber: edited.cardNumber.trim(),
        variant: edited.variant.trim() || null, language: edited.language.trim() || null,
        graded: edited.graded === "graded" ? true : edited.graded === "raw" ? false : null,
        gradingCompany: edited.gradingCompany.trim() || null, grade: edited.grade.trim() || null,
      };
      const data = await request("/api/card-brain/decisions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ batchId: batch.id, itemId: item.id, action, fields, cardId: chosen?.cardId }) });
      setBatch(data.batch); setOffer(null);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save this review."); }
    finally { setBusy(false); }
  }
  async function saveRules() {
    setBusy(true); setError("");
    try {
      const data = await request("/api/card-brain/rules", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(rules) });
      setRules(data.rules); setMessage("Buy-offer percentage rules saved for this workspace.");
    } catch (e) { setError(e instanceof Error ? e.message : "Could not save offer rules."); }
    finally { setBusy(false); }
  }
  async function prepareOffer() {
    if (!batch) return;
    setBusy(true); setError("");
    try {
      const data = await request("/api/card-brain/offers", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ batchId: batch.id, categoryByItem }) });
      setOffer(data.offer);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not prepare offer."); }
    finally { setBusy(false); }
  }
  function setRule(key: keyof Rules, value: string) { setRules((current) => ({ ...current, [key]: value === "" ? null : Number(value) })); }
  function updateEdit(itemId: string, values: EditFields) { setEditFields((previous) => ({ ...previous, [itemId]: values })); }

  return <main className="min-h-screen bg-zinc-950 px-4 py-8 text-zinc-100 sm:px-8"><div className="mx-auto max-w-6xl space-y-7">
    <header className="rounded-3xl border border-zinc-800 bg-zinc-900 p-6 sm:p-8"><div className="flex flex-wrap items-start justify-between gap-4"><div><p className="text-xs font-bold uppercase tracking-[0.22em] text-emerald-300">BossListers · Card Brain</p><h1 className="mt-2 text-3xl font-black sm:text-4xl">Batch card intake</h1><p className="mt-3 max-w-3xl text-sm leading-6 text-zinc-300">Upload a collection in one batch, track a persistent review queue, verify variants, and save corrections to workspace memory. This workflow creates no listing and posts nothing.</p></div>{recognitionStatus === null ? (
  <span className="rounded-full border border-zinc-600 bg-zinc-900/50 px-3 py-1.5 text-xs font-semibold text-zinc-400">Checking recognition status…</span>
) : recognitionStatus.ready ? (
  <span className="rounded-full border border-emerald-400/40 bg-emerald-400/10 px-3 py-1.5 text-xs font-semibold text-emerald-200">Card recognition ready</span>
) : (
  <span className="rounded-full border border-amber-400/40 bg-amber-400/10 px-3 py-1.5 text-xs font-semibold text-amber-200">Not ready: {recognitionStatus.missing}</span>
)}</div><p className="mt-5 rounded-xl border border-zinc-700 bg-zinc-950/80 p-3 text-xs leading-5 text-zinc-300">Card recognition runs on your computer once it is set up. Until then, no card is identified automatically — every photo waits for your review. Similarity scores are clues, not guarantees. Text reading only reports what it can clearly see on the card. Always check authenticity and condition in person before buying or selling.</p></header>
    {error && <div role="alert" className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-100">{error}</div>}{message && <div role="status" className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm text-emerald-100">{message}</div>}
    <section className="grid gap-5 lg:grid-cols-[1.2fr_0.8fr]"><div className="rounded-3xl border border-zinc-800 bg-zinc-900 p-5 sm:p-6"><h2 className="text-xl font-bold">Upload collection photos</h2><p className="mt-2 text-sm text-zinc-400">Up to 5,000 fronts per batch by default; 15 MB per image and 1 GB per batch. Optional backs must be selected in matching order. Persistent host storage is required.</p><div className="mt-5 grid gap-4 sm:grid-cols-2">
      <label className="block text-sm font-semibold">Front photos<input type="file" accept="image/*" multiple onChange={(event) => setFronts(Array.from(event.target.files || []))} className="mt-2 block w-full rounded-xl border border-zinc-700 bg-zinc-950 p-3 text-xs file:mr-3 file:rounded-lg file:border-0 file:bg-emerald-400 file:px-3 file:py-2 file:font-bold file:text-zinc-950" /><span className="mt-1 block text-xs font-normal text-zinc-500">{fronts.length ? `${fronts.length} selected` : "JPEG, PNG, WebP, AVIF, BMP, TIFF"}</span></label>
      <label className="block text-sm font-semibold">Optional back photos<input type="file" accept="image/*" multiple onChange={(event) => setBacks(Array.from(event.target.files || []))} className="mt-2 block w-full rounded-xl border border-zinc-700 bg-zinc-950 p-3 text-xs file:mr-3 file:rounded-lg file:border-0 file:bg-zinc-700 file:px-3 file:py-2 file:font-bold file:text-white" /><span className="mt-1 block text-xs font-normal text-zinc-500">Same count and order as fronts.</span></label>
    </div><div className="mt-5 flex flex-wrap gap-3"><button disabled={busy || !fronts.length} onClick={() => void uploadBatch("identify")} className="rounded-xl bg-emerald-400 px-4 py-3 text-sm font-extrabold text-zinc-950 disabled:opacity-40">{busy ? `Uploading ${uploadProgress}%…` : "Queue identification batch"}</button><button disabled={busy || !fronts.length} onClick={() => void uploadBatch("buy_offer")} className="rounded-xl border border-zinc-600 px-4 py-3 text-sm font-bold hover:bg-zinc-800 disabled:opacity-40">Queue for buy offer</button></div>{busy && <div className="mt-3 h-2 overflow-hidden rounded-full bg-zinc-800"><div className="h-full bg-emerald-400 transition-all" style={{ width: `${uploadProgress}%` }} /></div>}<p className="mt-3 text-xs text-zinc-500">Photos are compressed in-browser and uploaded as bounded chunks to private storage; no vision API upload. Configure <code>CARD_BRAIN_DATA_DIR</code>; see <code>CARD_BRAIN_LOCAL_SETUP.txt</code>.</p></div>
      <div className="rounded-3xl border border-zinc-800 bg-zinc-900 p-5 sm:p-6"><div className="flex items-start justify-between gap-3"><div><h2 className="text-xl font-bold">Durable queue</h2><p className="mt-1 text-sm text-zinc-400">Progress resumes after a process restart.</p></div><select value={batch?.id || ""} onChange={(event) => { const found = batches.find((row) => row.id === event.target.value); if (found) setBatch(found); }} className="max-w-44 rounded-lg border border-zinc-700 bg-zinc-950 p-2 text-xs">{!batches.length && <option value="">No batches yet</option>}{batches.map((row) => <option key={row.id} value={row.id}>{new Date(row.createdAt || Date.now()).toLocaleString()} · {row.total} cards</option>)}</select></div>
        {batch ? <><div className="mt-5 flex justify-between text-sm"><span className="font-semibold capitalize">{batch.status.replaceAll("_", " ")}</span><span>{batch.completed.toLocaleString()} / {batch.total.toLocaleString()}</span></div><div className="mt-2 h-3 overflow-hidden rounded-full bg-zinc-800"><div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${progress}%` }} /></div><div className="mt-3 grid grid-cols-3 gap-2 text-center text-xs"><div className="rounded-lg bg-zinc-950 p-3"><b className="block text-lg">{progress}%</b>done</div><div className="rounded-lg bg-zinc-950 p-3"><b className="block text-lg">{batch.reviewRequired}</b>needs review</div><div className="rounded-lg bg-zinc-950 p-3"><b className="block text-lg">{batch.total - batch.completed}</b>queued</div></div><button onClick={() => void loadBatch(batch.id)} className="mt-4 text-xs font-semibold text-emerald-300 underline">Refresh status</button></> : <p className="mt-6 text-sm text-zinc-500">Create a batch to see queue progress.</p>}</div>
    </section>

    {batch && <section className="rounded-3xl border border-zinc-800 bg-zinc-900 p-5 sm:p-6"><div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-xl font-bold">Card review</h2><p className="mt-1 text-sm text-zinc-400">Ambiguous identity, language, finish, and grade are never silently guessed.</p></div><span className="rounded-full bg-amber-500/10 px-3 py-1 text-xs font-bold text-amber-200">{reviewItems.length} waiting</span></div>
      {reviewItems.length > 20 && <div className="mt-4 flex items-center justify-between text-xs"><span>Showing {reviewPage * 20 + 1}–{Math.min((reviewPage + 1) * 20, reviewItems.length)} of {reviewItems.length}</span><div className="flex gap-2"><button disabled={reviewPage === 0} onClick={() => setReviewPage((page) => page - 1)} className="rounded border border-zinc-700 px-3 py-1.5 disabled:opacity-40">Previous</button><button disabled={(reviewPage + 1) * 20 >= reviewItems.length} onClick={() => setReviewPage((page) => page + 1)} className="rounded border border-zinc-700 px-3 py-1.5 disabled:opacity-40">Next</button></div></div>}
      {!reviewItems.length ? <p className="mt-5 text-sm text-zinc-500">No cards currently need review.</p> : <div className="mt-5 space-y-4">{reviewPageItems.map((item) => {
        const current = item.identification?.fields || {};
        const values = editFields[item.id] || editDefaults(current);
        const candidates = item.identification?.candidates || [];
        return <article key={item.id} className="rounded-2xl border border-zinc-700 bg-zinc-950 p-4"><div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-bold">Photo {item.ordinal}: {item.filename}</p><p className="mt-1 text-xs text-amber-200">{item.error || item.identification?.error || "Manual confirmation required."}</p></div><span className="rounded-lg bg-zinc-800 px-2 py-1 text-xs capitalize">{item.identification?.status || item.status}</span></div>
          <div className="mt-3 flex flex-wrap gap-3"><CardPhoto batchId={batch.id} itemId={item.id} side="front" /><CardPhoto batchId={batch.id} itemId={item.id} side="back" optional /></div>
          {candidates.length > 0 && <div className="mt-3 flex flex-wrap gap-2">{candidates.map((candidate, index) => <button key={`${candidate.set}-${candidate.cardNumber}-${index}`} onClick={() => { setSelectedCandidates((old) => ({ ...old, [item.id]: candidate })); updateEdit(item.id, editDefaults(candidate)); }} className="rounded-lg border border-zinc-700 px-3 py-2 text-left text-xs hover:border-emerald-400"><b>{candidate.name || candidate.player || "Card candidate"}</b><span className="block text-zinc-400">{candidate.set || "Set unknown"} · #{candidate.cardNumber || "?"} · {candidate.variant || "variant unknown"}</span>{typeof candidate.similarity === "number" && <span className="block text-zinc-500">cosine similarity {candidate.similarity.toFixed(3)} (not confidence)</span>}</button>)}</div>}
          <div className="mt-4 grid gap-3 sm:grid-cols-4">{([["set", "Set"], ["cardNumber", "Card number"], ["variant", "Variant / finish"], ["language", "Language"]] as const).map(([field, label]) => <label key={field} className="text-xs font-semibold text-zinc-400">{label}<input value={values[field]} onChange={(event) => updateEdit(item.id, { ...values, [field]: event.target.value })} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2.5 text-sm text-white" /></label>)}
            <label className="text-xs font-semibold text-zinc-400">Grade status<select value={values.graded} onChange={(event) => updateEdit(item.id, { ...values, graded: event.target.value })} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2.5 text-sm text-white"><option value="unknown">Not confirmed</option><option value="raw">Raw / ungraded</option><option value="graded">Graded / slabbed</option></select></label>
            {values.graded === "graded" && <><label className="text-xs font-semibold text-zinc-400">Grading company<select value={values.gradingCompany} onChange={(event) => updateEdit(item.id, { ...values, gradingCompany: event.target.value })} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2.5 text-sm text-white"><option value="">Select company</option>{["PSA", "BGS", "CGC", "SGC"].map((company) => <option key={company}>{company}</option>)}</select></label><label className="text-xs font-semibold text-zinc-400">Grade<input value={values.grade} onChange={(event) => updateEdit(item.id, { ...values, grade: event.target.value })} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2.5 text-sm text-white" placeholder="e.g. 10" /></label></>}
          </div>{current.conditionNotes && <p className="mt-3 text-xs text-amber-200">Condition note: {current.conditionNotes}</p>}
          <div className="mt-4 flex flex-wrap gap-2"><button disabled={busy || !values.set || !values.cardNumber || !values.variant.trim() || !values.language.trim()} onClick={() => void decide(item, "confirm")} className="rounded-lg bg-emerald-400 px-3 py-2 text-xs font-bold text-zinc-950 disabled:opacity-40">Confirm selected match</button><button disabled={busy || !values.set || !values.cardNumber || !values.variant.trim() || !values.language.trim()} onClick={() => void decide(item, "correct")} className="rounded-lg border border-emerald-500/50 px-3 py-2 text-xs font-bold text-emerald-200 disabled:opacity-40">Save correction</button><button disabled={busy} onClick={() => void decide(item, "reject")} className="rounded-lg border border-zinc-700 px-3 py-2 text-xs font-semibold text-zinc-300 disabled:opacity-40">Not a card / discard</button></div>
        </article>;
      })}</div>}
    </section>}

    {batch && <section className="rounded-3xl border border-zinc-800 bg-zinc-900 p-5 sm:p-6"><div className="flex flex-wrap items-start justify-between gap-4"><div><h2 className="text-xl font-bold">Source-by-source prices</h2><p className="mt-1 text-sm text-zinc-400">Displayed only after identity confirmation. Sources stay separate; unavailable fields stay blank.</p></div><button disabled={busy} onClick={() => void prepareOffer()} className="rounded-xl bg-amber-300 px-4 py-2.5 text-sm font-extrabold text-zinc-950 disabled:opacity-40">Prepare buy-offer range</button></div>
      <div className="mt-5 space-y-3">{batch.items.filter((item) => item.identification?.status === "confirmed").map((item) => { const prices = item.prices || {}; return <details key={item.id} className="rounded-xl border border-zinc-700 bg-zinc-950 p-4"><summary className="cursor-pointer list-none"><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold">{item.identification?.fields?.name || item.identification?.fields?.player || `Photo ${item.ordinal}`} · {item.identification?.fields?.set} #{item.identification?.fields?.cardNumber}</span><span className="text-sm font-bold">Combined: {money(prices.combined?.market)}</span></div></summary>
        {item.prohibitedForSale && <p className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2 text-xs font-bold text-rose-200">Restricted card: excluded from sale/buy-offer calculations.</p>}
        <div className="mt-3 grid gap-3 sm:grid-cols-2"><PriceCard title="TCGdex · raw, exact variant" result={prices.tcgdex} /></div>
        <div className="mt-3 grid gap-2 sm:grid-cols-2">{["PSA", "BGS", "CGC", "SGC"].map((grader) => <div key={grader} className="rounded-lg border border-zinc-800 p-3 text-xs"><b>{grader}</b><div className="mt-2 grid grid-cols-[42px_1fr_1fr] gap-1 text-[10px] text-zinc-500"><span>Grade</span><span>PriceCharting</span><span>SoldComps.io</span></div>{CARD_BRAIN_GRADES.map((grade) => <div key={grade} className="mt-1 grid grid-cols-[42px_1fr_1fr] gap-1"><b className="rounded bg-zinc-900 p-1.5">{grade}</b><span className="rounded bg-zinc-900 p-1.5 text-center">{priceLabel(prices.pricecharting?.[grader]?.[grade])}</span><span className="rounded bg-zinc-900 p-1.5 text-center">{soldCompsCell(prices.soldComps.all[grader]?.[grade])}</span></div>)}</div>)}</div><p className="mt-3 text-xs text-zinc-500">Conservative basis: {money(prices.combined?.lowConfidenceValue)} · {prices.combined?.methodology || "No actual provider data."}</p>
      {prices.soldComps && <div className="mt-3 rounded-lg border border-zinc-700 bg-zinc-900/50 p-3"><p className="text-[11px] font-bold text-zinc-400 mb-1">Source · credits · attribution</p><div className="text-[11px] text-zinc-400 space-y-1"><span>SoldComps.io: {prices.creditStatus?.used} / {prices.creditStatus?.limit} monthly credits used ({prices.creditStatus?.remaining} remaining)</span><span dangerouslySetInnerHTML={{ __html: prices.attribution || "" }} /><span>PSA price guide: {prices.psaPriceGuideNote || "Not available via public API."}</span></div></div>}
      </details>; })}</div>
      <div className="mt-7 border-t border-zinc-800 pt-6"><h3 className="font-bold">Workspace buy-offer percentages</h3><p className="mt-1 text-xs text-zinc-400">Owner-configured low/high percentages applied to the lowest actual matching-source value. Configure before calculating. Ranges are drafts only.</p>
        <div className="mt-4 grid gap-3 md:grid-cols-3">{([["raw", "Raw"], ["graded", "Graded"], ["bulk", "Bulk by count"]] as const).map(([kind, label]) => <div key={kind} className="rounded-xl border border-zinc-700 p-3"><b className="text-sm">{label}</b><div className="mt-2 grid grid-cols-2 gap-2">{(["Low", "High"] as const).map((which) => { const key = `${kind}${which}Percent` as keyof Rules; return <label key={key} className="text-xs text-zinc-400">{which} %<input type="number" min="0" max="100" step="0.1" value={rules[key] ?? ""} onChange={(event) => setRule(key, event.target.value)} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 p-2 text-sm text-white" /></label>; })}</div></div>)}</div>
        <div className="mt-3 flex flex-wrap gap-3"><button disabled={busy} onClick={() => void saveRules()} className="rounded-lg border border-zinc-600 px-3 py-2 text-xs font-bold hover:bg-zinc-800 disabled:opacity-40">Save percentages</button><span className="self-center text-xs text-zinc-500">Bulk-by-count applies its configured percent per card; no hidden flat minimum or price guess.</span></div>
      </div>
      {offer && <div className="mt-6 rounded-2xl border border-amber-400/40 bg-amber-400/5 p-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-wider text-amber-200">Draft-only · non-binding range</p><p className="mt-1 text-2xl font-black">{offer.offerRange ? `${money(offer.offerRange.low)} – ${money(offer.offerRange.high)}` : "No offer range available"}</p></div><span className="rounded-lg bg-zinc-900 px-3 py-2 text-xs">{offer.items.filter((row: any) => row.status === "range_only").length} priced · {offer.items.filter((row: any) => row.excluded).length} restricted</span></div><p className="mt-3 text-xs leading-5 text-zinc-300">{offer.disclaimer}</p><div className="mt-4 space-y-2">{offer.items.map((row: any) => { const item = batch.items.find((candidate) => candidate.id === row.itemId); return <div key={row.itemId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-950 p-3 text-xs"><span>{row.ordinal}. {item?.identification?.fields?.name || item?.filename} · {row.category} · {row.status.replaceAll("_", " ")}{row.possibleFake && <b className="ml-2 text-rose-300">Possible fake wording</b>}{!row.possibleFake && <b className="ml-2 text-amber-200">Authenticity unverified</b>}{row.conditionReviewRequired && <b className="ml-2 text-amber-200">Condition review required</b>}</span><span className="font-bold">{row.offerLow == null ? "—" : `${money(row.offerLow)} – ${money(row.offerHigh)}`}</span><select aria-label={`Offer category for item ${row.ordinal}`} value={categoryByItem[row.itemId] || (item?.identification?.fields?.graded ? "graded" : "raw")} onChange={(event) => { setCategoryByItem((current) => ({ ...current, [row.itemId]: event.target.value })); setOffer(null); }} className="rounded border border-zinc-700 bg-zinc-900 p-1"><option value="raw">Raw</option><option value="graded">Graded</option><option value="bulk">Bulk by count</option></select></div>; })}</div><p className="mt-3 text-[11px] text-zinc-500">No listing draft price is populated. This preview is not sent to a seller, marketplace, or payment system.</p></div>}
    </section>}

    {batch && <section className="rounded-3xl border border-zinc-800 bg-zinc-900 p-5 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold">Worth grading? — raw vs PSA 10 / PSA 9</h2>
          <p className="mt-1 text-sm text-zinc-400">For each raw card: raw price consensus vs the chance-weighted PSA 10 / PSA 9 / PSA 8 sold value, minus the editable grading fee and shipping. Ranks by expected profit and emits a &quot;Send to grade&quot; shortlist you can export. Prices are suggestions, never appraisals; every number shows where it came from.</p>
        </div>
        {gradedBusy && <span className="rounded-full border border-zinc-600 bg-zinc-900/50 px-3 py-1.5 text-xs font-semibold text-zinc-400">Analyzing… SoldComps lookups (~21 credits each) happen only for cards above your raw-value threshold.</span>}
      </div>

      <div className="mt-4 rounded-xl border border-zinc-700 bg-zinc-950/80 p-4">
        <h3 className="text-xs font-bold text-zinc-400 uppercase mb-3">SoldComps monthly credit budget</h3>
        <div className="grid gap-3 sm:grid-cols-4 text-sm">
          <div><p className="text-xs text-zinc-500">Used this month</p><p className="font-mono font-bold">{credit?.used == null ? "—" : credit.used.toLocaleString()} / {credit?.limit == null ? "—" : credit.limit.toLocaleString()}</p></div>
          <div><p className="text-xs text-zinc-500">Lookups left (~21 credits each)</p><p className="font-mono font-bold">{credit?.lookupsLeft == null ? "—" : credit.lookupsLeft}</p></div>
          <div><p className="text-xs text-zinc-500">Balance source</p><p className="text-xs">{credit?.source === "soldcomps-usage" ? "SoldComps GET /v1/usage (real, free)" : credit?.source === "local" ? "Local tracking (API key not connected)" : "—"}</p></div>
          <div><p className="text-xs text-zinc-500">Auto-stop at 90%</p><p className="text-xs">{credit?.pctUsed == null ? "—" : credit.pctUsed + "%"}</p></div>
        </div>
        {credit?.atStop && <p className="mt-3 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200">{credit.stopMessage}</p>}
      </div>

      <div className="mt-4 grid gap-3 sm:grid-cols-4">
        <button disabled={gradedBusy || !batch} onClick={analyzeGraded} className="rounded-xl bg-emerald-400 px-4 py-3 text-sm font-extrabold text-zinc-950 disabled:opacity-40">{gradedBusy ? "Analyzing…" : "Analyze batch for worth-to-grade"}</button>
        <button disabled={gradedBusy || !gradedRun?.shortlist?.length} onClick={exportShortlist} className="rounded-xl border border-emerald-500/50 px-4 py-3 text-sm font-bold text-emerald-200 disabled:opacity-40">Export Send-to-grade shortlist (CSV)</button>
        <button disabled={gradedBusy} onClick={() => setShowGradedSettings(true)} className="rounded-xl border border-zinc-600 px-4 py-3 text-sm font-bold hover:bg-zinc-800 disabled:opacity-40">Settings (fee, chance table)</button>
        <button disabled={videoBusy || !batch} onClick={() => { if (confirmedVideoItems().length === 0) { setVideoError("No confirmed, sellable cards in this batch."); return; } setShowVideoChoice(true); }} className="rounded-xl bg-amber-300 px-4 py-3 text-sm font-extrabold text-zinc-950 disabled:opacity-40">{videoBusy ? "Creating video draft…" : "Make video from confirmed cards"}</button>
      </div>
      {videoError && <p className="mt-2 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200">{videoError}</p>}
      {videoMessage && <p className="mt-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-100">{videoMessage}</p>}
      {videoDraft && <p className="mt-2 text-xs text-zinc-400">Draft: {videoDraft.title} · {videoDraft.items.length} items · status: {videoDraft.status}</p>}
      {showVideoChoice && (
        <StockCommercialChoice
          items={confirmedVideoItems()}
          onJustItems={async (its: any[], mediaOptions?: any) => { await createVideoDraft(its, mediaOptions); }}
          onStockCommercial={async ({ items: its, ...stockCommercial }: any) => { await createStockVideoDraft({ items: its, ...stockCommercial }); }}
          onClose={() => setShowVideoChoice(false)}
        />
      )}

      <div className="mt-5">
        {gradedRun ? (
          <>
            <p className="text-xs font-bold text-zinc-400 mb-2">{gradedRun.candidates.length} cards with graded lookups · {gradedRun.shortlist.length} on the Send-to-grade shortlist · {gradedRun.notPricedYet} not priced yet (ranked by raw value, nothing skipped silently)</p>
            <div className="grid gap-3 sm:grid-cols-1 lg:grid-cols-12">{gradedRun.candidates.map((card: any) => <GradedCardRow key={card.id} card={card} settings={gradedSettings} gradedBusy={gradedBusy} onConditionChange={(id: string, check: { centering: boolean | null; corners: boolean | null; edges: boolean | null; surface: boolean | null }) => setConditionByCard((prev: any) => ({ ...prev, [id]: check }))} onForceGraded={(id: string, value: boolean) => setForceGradedById((prev: any) => ({ ...prev, [id]: value }))} onRefresh={refreshGrade} />)}</div>
          </>
        ) : (
          <p className="mt-5 text-sm text-zinc-500">No worth-to-grade analysis yet. Analyze the current batch to see raw prices, PSA 10 / PSA 9 sold medians, expected profit, and the Send-to-grade shortlist.</p>
        )}
      </div>
    </section>}

    {showGradedSettings && <div className="mt-6 rounded-2xl border border-zinc-800 bg-zinc-900 p-5 sm:p-6">
      <h2 className="text-xl font-bold mb-4">Graded-finder settings</h2>
      <p className="text-sm text-zinc-400 mb-4">The chance-of-grade table is an assumption, not a prediction — label it as such wherever it is shown. Fees are never subtracted from a price source; they are a separate line in expected value.</p>
      <div className="grid gap-4 sm:grid-cols-4">
        <div className="rounded-xl border border-zinc-700 p-3"><p className="text-[10px] font-bold text-zinc-500 uppercase">Grading fee per card</p><input type="number" min="0" step="0.5" value={gradedSettings?.gradingFee ?? ""} onChange={(e) => setGradedSettings((prev: any) => ({ ...prev, gradingFee: Number(e.target.value) || 0 }))} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2 text-sm text-white" /></div>
        <div className="rounded-xl border border-zinc-700 p-3"><p className="text-[10px] font-bold text-zinc-500 uppercase">Shipping / insurance</p><input type="number" min="0" step="0.5" value={gradedSettings?.shippingInsurance ?? ""} onChange={(e) => setGradedSettings((prev: any) => ({ ...prev, shippingInsurance: Number(e.target.value) || 0 }))} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2 text-sm text-white" /></div>
        <div className="rounded-xl border border-zinc-700 p-3"><p className="text-[10px] font-bold text-zinc-500 uppercase">Raw-value floor ($)</p><input type="number" min="0" step="1" value={gradedSettings?.rawMinForGradedLookup ?? ""} onChange={(e) => setGradedSettings((prev: any) => ({ ...prev, rawMinForGradedLookup: Number(e.target.value) || 0 }))} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2 text-sm text-white" /></div>
        <div className="rounded-xl border border-zinc-700 p-3"><p className="text-[10px] font-bold text-zinc-500 uppercase">SoldComps threshold ($)</p><input type="number" min="0" step="1" value={gradedSettings?.rawValueThreshold ?? ""} onChange={(e) => setGradedSettings((prev: any) => ({ ...prev, rawValueThreshold: Number(e.target.value) || 0 }))} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2 text-sm text-white" /></div>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-4">
        {["10", "9", "8", "lower"].map((grade) => <div key={grade} className="rounded-xl border border-zinc-700 p-3"><p className="text-[10px] font-bold text-zinc-500 uppercase">Chance PSA {grade}</p><input type="number" min="0" max="100" step="1" value={gradedSettings?.chanceTable?.[grade] ?? ""} onChange={(e) => setGradedSettings((prev: any) => ({ ...prev, chanceTable: { ...prev.chanceTable, [grade]: Number(e.target.value) || 0 } }))} className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-900 p-2 text-sm text-white" /></div>)}
      </div>
      <div className="mt-4 flex gap-3">
        <button onClick={saveGradedSettings} className="rounded-xl bg-emerald-400 px-4 py-2.5 text-sm font-extrabold text-zinc-950">Save settings</button>
        <button onClick={() => setShowGradedSettings(false)} className="rounded-xl border border-zinc-600 px-4 py-2.5 text-sm font-bold hover:bg-zinc-800">Close</button>
      </div>
      <div className="mt-4 rounded-lg border border-zinc-700 p-3">
        <p className="text-[10px] font-bold text-zinc-500 uppercase mb-1">Price sources (terms · weight · enabled)</p>
        <div className="text-xs text-zinc-400 space-y-1">{sourcePlugins.map((p: any) => <div key={p.name} className="flex flex-wrap items-center gap-2"><span className="font-bold">{p.label}</span><span className="rounded bg-zinc-900 px-1.5 py-0.5">{p.enabled ? "on" : "off"}</span><span className="rounded bg-zinc-900 px-1.5 py-0.5">weight {p.weight}</span><span className="text-[10px]">{p.terms.note}</span>{!p.terms.commercialUse && <span className="text-rose-400 font-bold">non-commercial free tier — do not enable silently</span>}</div>)}</div>
      </div>
    </div>}

    <footer className="rounded-2xl border border-zinc-800 p-4 text-xs leading-5 text-zinc-500">Queue, memory, model and index files must be on private persistent storage. File-backed queue assumes one long-running app worker; ephemeral/serverless or horizontally scaled deployments require a shared durable queue/object store. Server-only price settings: PRICECHARTING_API_TOKEN and SOLDCOMPS_API_KEY. No credentials are stored here.</footer>
  </div></main>;
}

function PriceCard({ title, result, detail }: { title: string; result: any; detail?: string }) {
  return <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-3"><p className="text-xs font-bold">{title}</p><p className="mt-1 text-lg font-black">{priceLabel(result)}</p><p className="mt-1 text-[11px] leading-4 text-zinc-500">{result?.explanation || detail || "No price data returned."}</p></div>;
}

function CardPhoto({ batchId, itemId, side, optional = false }: { batchId: string; itemId: string; side: "front" | "back"; optional?: boolean }) {
  const [source, setSource] = useState("");
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let active = true;
    let objectUrl = "";
    void authedFetch(`/api/card-brain/batches/${batchId}/images/${itemId}?side=${side}`, {}, "/card-brain")
      .then(async (response) => { if (!response.ok) throw new Error("Photo unavailable"); return response.blob(); })
      .then((blob) => { if (active) { objectUrl = URL.createObjectURL(blob); setSource(objectUrl); } })
      .catch(() => { if (active) setMissing(true); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [batchId, itemId, side]);
  if (missing && optional) return null;
  return source ? <img src={source} alt={`${side} of uploaded card`} className="h-44 w-32 rounded-lg border border-zinc-700 bg-zinc-900 object-contain" /> : <div className="flex h-44 w-32 items-center justify-center rounded-lg border border-dashed border-zinc-700 bg-zinc-900 px-2 text-center text-xs text-zinc-500">{missing ? `${side} photo unavailable` : `Loading ${side} photo…`}</div>;
}

function confidenceBadge(confidence: string) {
  const style = confidence === "High" ? "bg-emerald-900/30 border-emerald-500/50 text-emerald-300" : confidence === "Medium" ? "bg-amber-900/30 border-amber-500/50 text-amber-300" : confidence === "Low" ? "bg-rose-900/30 border-rose-500/50 text-rose-300" : "bg-zinc-900 border-zinc-700 text-zinc-400";
  return <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${style}`}>{confidence}</span>;
}

function moneySlot(value: number | null) { return value == null ? "—" : money(value); }

function GradedCardRow({ card, settings, gradedBusy, onConditionChange, onForceGraded, onRefresh }: { card: any; settings: any; gradedBusy: boolean; onConditionChange: (id: string, check: { centering: boolean | null; corners: boolean | null; edges: boolean | null; surface: boolean | null }) => void; onForceGraded: (id: string, value: boolean) => void; onRefresh: (card: any, grader: string, grade: string) => void }) {
  const fields = card.fields || {};
  const raw = card.raw || {};
  const p10 = card.gradedConsensus?.["PSA 10"] || {};
  const p9 = card.gradedConsensus?.["PSA 9"] || {};
  const condition = card.conditionCheck || { centering: null, corners: null, edges: null, surface: null };
  const complete = condition.centering === true && condition.corners === true && condition.edges === true && condition.surface === true;
  const recommended = card.recommended && complete;
  const slotSources = (slot: string) => { const entry = card.whereFrom?.find?.((w: any) => w.slot === slot); return entry ? entry.sources : []; };
  return <article className="rounded-2xl border border-zinc-700 bg-zinc-950 p-4">
    <div className="flex flex-wrap items-start justify-between gap-2"><div><p className="font-semibold">{card.name}</p><p className="text-xs text-zinc-400">{fields.set || "Set unknown"} #{fields.cardNumber || "?"}{fields.variant ? ` · ${fields.variant}` : ""}{card.ordinal != null ? ` · photo ${card.ordinal}` : ""}</p></div><span className={`rounded-lg px-2 py-1 text-xs ${card.excluded ? "bg-rose-900/20 text-rose-400 border border-rose-800" : card.eligible ? "bg-emerald-900/20 text-emerald-400 border border-emerald-800" : "bg-zinc-900 text-zinc-500 border border-zinc-700"}`}>{card.excluded ? "Excluded" : card.eligible ? "Eligible for graded lookup" : "Graded not checked"}</span></div>
    {card.excluded && <p className="mt-2 text-xs text-rose-400">{card.excludedReason}</p>}
    {!card.excluded && <>
      <div className="mt-3 grid gap-2 sm:grid-cols-4 text-xs"><div className="rounded-lg border border-zinc-800 p-3"><p className="text-[10px] font-bold text-zinc-500 uppercase">Raw consensus</p><p className="font-black">{moneySlot(raw.value)}</p><p className="text-[10px]">{confidenceBadge(raw.confidence)}{raw.spread ? ` · spread $${raw.spread[0]} to $${raw.spread[1]}` : ""}{raw.disagree ? ` · <span className="text-rose-400">sources disagree, check by hand</span>` : ""}</p></div>
        <div className="rounded-lg border border-zinc-800 p-3"><p className="text-[10px] font-bold text-zinc-500 uppercase">PSA 10 sold median</p><p className="font-black">{moneySlot(card.graded?.["PSA 10"])}</p><p className="text-[10px]">{confidenceBadge(p10.confidence || "None")}{p10.count != null ? ` · ${p10.count} source${p10.count !== 1 ? "s" : ""}` : ""}</p></div>
        <div className="rounded-lg border border-zinc-800 p-3"><p className="text-[10px] font-bold text-zinc-500 uppercase">PSA 9 sold median</p><p className="font-black">{moneySlot(card.graded?.["PSA 9"])}</p><p className="text-[10px]">{confidenceBadge(p9.confidence || "None")}{p9.count != null ? ` · ${p9.count} source${p9.count !== 1 ? "s" : ""}` : ""}</p></div>
        <div className="rounded-lg border border-zinc-800 p-3"><p className="text-[10px] font-bold text-zinc-500 uppercase">Expected profit</p><p className="font-black">{moneySlot(card.profit)}</p><p className="text-[10px]">EV {moneySlot(card.expectedValue)} · {card.multiple != null ? `PSA 10 is ${card.multiple}x raw` : "—"}</p></div>
      </div>
      <div className="mt-3 grid gap-3 sm:grid-cols-4"><div className="col-span-4"><p className="text-[10px] font-bold text-zinc-500 uppercase mb-1">Condition check (tick all four before sending)</p><div className="flex gap-3 text-xs">{["centering","corners","edges","surface"].map((key) => <label key={key} className="flex items-center gap-1.5"><input type="checkbox" checked={condition[key] === true} onChange={() => { const next = { ...condition, [key]: !condition[key] }; onConditionChange(card.id, next); }} className="rounded border-zinc-600 bg-zinc-950 text-emerald-400 focus:ring-emerald-500"/>{key.charAt(0).toUpperCase() + key.slice(1)}</label>)}</div>{!complete && <p className="mt-1 text-xs text-amber-300">Inspect before sending — condition not yet confirmed.</p>}</div>
        <div className="col-span-4"><p className="text-[10px] font-bold text-zinc-500 uppercase mb-1">Verdict</p><p className="font-bold">{recommended ? "Send to grade" : card.recommended ? "Complete condition check first" : "Not recommended"}</p><p className="text-[10px]">{card.recommendedReason || (recommended ? "Raw confidence and at least one graded slot are Medium or High." : "")}</p>{!card.eligible && !card.excluded && <button disabled={gradedBusy} onClick={() => onForceGraded(card.id, true)} className="mt-2 text-xs border border-emerald-500/50 px-2 py-1 text-emerald-400 hover:bg-emerald-900/20">Mark &apos;check graded&apos;</button>}</div>
        <div className="col-span-4"><p className="text-[10px] font-bold text-zinc-500 uppercase mb-1">Refresh sold comps</p><p className="text-[10px] text-zinc-500">Spends ~21 credits per grade only when you tap.</p><div className="flex gap-2">{["10", "9"].map((grade) => <button key={grade} disabled={gradedBusy || card.excluded || !card.eligible} onClick={() => onRefresh(card, "PSA", grade)} className="flex-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-40">PSA {grade}</button>)}</div></div>
        <div className="col-span-4"><p className="text-[10px] font-bold text-zinc-500 uppercase mb-1">Where this number came from</p><div className="text-[10px] text-zinc-400 space-y-1">{["raw", "PSA 10", "PSA 9"].map((slot) => <div key={slot}><b className="text-zinc-300">{slot}</b>{slotSources(slot).map((s: any) => <span key={s.name} className="block ml-2">{s.label}: {s.value == null ? "—" : `$${s.value}`}{s.date ? ` · ${String(s.date).slice(0, 10)}` : ""}{s.salesCount != null ? ` · ${s.salesCount} sales` : ""}</span>)}</div>)}</div>{card.whereFrom?.filter((w: any) => w.dropped?.length).map((w: any) => <div key={w.slot} className="text-[10px] text-zinc-500">{w.slot}: skipped {w.dropped.map((d: any) => d.reason).join("; ")}</div>)}</div>
      </div>
    </>}
  </article>;
}
