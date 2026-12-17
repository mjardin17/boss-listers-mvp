import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { authedFetch, requireSession } from "../lib/clientAuth";
import { formatCents, toCents } from "../lib/cardIntel/money";
import {
  CONDITIONS,
  CONDITION_LABELS,
  EMPTY_RULES,
  evaluateBuyOffer,
  buildSellerOfferSheet,
  buildPrivateOfferSnapshot,
  allocatePurchaseCost,
  comparePlanVsActual,
} from "../lib/cardIntel/buyOffer";
import { officialCertUrl, auditSlab } from "../lib/cardIntel/slab";

function buildClientPriceCheckFromFinish(finish) {
  const cents = finish?.market != null && Number(finish.market) > 0 ? toCents(finish.market) : null;
  if (cents == null) {
    return {
      agreement: "no_price",
      usableUsdCount: 0,
      trustedOfferCents: null,
      selectedSource: null,
      blocksOffer: false,
      sources: [
        { id: "tcgplayer_market", label: "TCGplayer market price", status: "not_available", kind: "market", reason: "No TCGplayer market price reported." },
        { id: "sold_comps", label: "Sold prices", status: "not_connected", kind: "sold", reason: "Sold prices: not connected" },
      ],
    };
  }
  const sourceLabel = finish.source || "TCGplayer market price";
  return {
    agreement: "only_one_source",
    usableUsdCount: 1,
    gapPercent: 0,
    trustedOfferCents: cents,
    selectedSource: { id: "tcgplayer_market", label: sourceLabel, kind: "market", cents, updatedAt: finish.updated || null },
    blocksOffer: false,
    sources: [
      { id: "tcgplayer_market", label: sourceLabel, status: "ok", kind: "market", currency: "USD", cents, updatedAt: finish.updated || null },
      { id: "sold_comps", label: "Sold prices", status: "not_connected", kind: "sold", reason: "Sold prices: not connected" },
    ],
  };
}

const DRAFT_LOCAL_KEY = "bl_buy_offer_draft_v1";
const RULES_LOCAL_KEY = "bl_card_intel_rules_v1";

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result || "");
      const base64 = value.includes(",") ? value.split(",")[1] : value;
      if (base64) resolve(base64);
      else reject(new Error(`Could not read ${file.name}.`));
    };
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

function downloadText(filename, text, mime = "text/plain;charset=utf-8") {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const inputStyle = {
  width: "100%",
  minHeight: 44,
  padding: "0 12px",
  borderRadius: 8,
  border: "1px solid var(--border, #2a3142)",
  background: "var(--surface-2, #1f2430)",
  color: "inherit",
  fontSize: 15,
};

const cardStyle = {
  padding: 16,
  borderRadius: 12,
  border: "1px solid var(--border, #2a3142)",
  background: "var(--surface, #181b24)",
  marginBottom: 14,
};

const bigBtn = {
  minHeight: 48,
  padding: "0 16px",
  borderRadius: 10,
  fontWeight: 700,
  fontSize: 15,
  cursor: "pointer",
};

const VERDICT_STYLE = {
  GOOD: { bg: "#143a2c", border: "#34d399", fg: "#6ee7b7" },
  CLOSE: { bg: "#3d3113", border: "#f59e0b", fg: "#fcd34d" },
  "WALK AWAY": { bg: "#432024", border: "#f87171", fg: "#fca5a5" },
};

function centsToInput(c) {
  return c != null && Number.isFinite(Number(c)) ? (Number(c) / 100).toFixed(2) : "";
}

export default function BuyOfferPage() {
  const [ready, setReady] = useState(false);
  const [migrationBanner, setMigrationBanner] = useState("");

  // Active collection draft (kept strictly separate from card_vault until "I bought it")
  const [offerId, setOfferId] = useState(null);
  const [title, setTitle] = useState("Walk-in collection");
  const [items, setItems] = useState([]);
  const [knownHashes, setKnownHashes] = useState([]);
  const [sellerAsking, setSellerAsking] = useState("");
  const [validDays, setValidDays] = useState("3");
  const [customSheetOffer, setCustomSheetOffer] = useState("");

  // Drop-it-all-in-at-once state
  const dropInputRef = useRef(null);
  const slabInputRef = useRef(null);
  const [dragActive, setDragActive] = useState(false);
  const [pastedText, setPastedText] = useState("");
  const [intakeBusy, setIntakeBusy] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [photoLog, setPhotoLog] = useState([]); // [{ id, fileName, status, foundCount, countedByReader, missedCount, error, retryPayload }]
  const [intakeNotices, setIntakeNotices] = useState([]);
  const [pendingMapping, setPendingMapping] = useState(null); // { headers, suggested, rawFiles, pastedText }

  // Manual quick-add by name & number
  const [addName, setAddName] = useState("");
  const [addSet, setAddSet] = useState("");
  const [addNumber, setAddNumber] = useState("");
  const [addQty, setAddQty] = useState("1");
  const [addBusy, setAddBusy] = useState(false);

  // Buying rules (ALL blank until owner types them)
  const [showRules, setShowRules] = useState(false);
  const [rulesForm, setRulesForm] = useState({
    sellingFeePct: "",
    shippingDollars: "",
    unsoldSharePct: "",
    targetProfitPct: "",
    minProfitDollars: "",
    bulkPriceDollars: "",
    bulkThresholdDollars: "",
    maxPerCardDollars: "",
    maxPerCollectionDollars: "",
    staleOrThinCutPct: "",
    startingOfferDiscountPct: "",
    inHandConfirmOverDollars: "",
    maxSourceGapPct: "",
    condNm: "",
    condLp: "",
    condMp: "",
    condHp: "",
    condDmg: "",
  });
  const [gradingFeesSaved, setGradingFeesSaved] = useState({});
  const [rulesMsg, setRulesMsg] = useState("");

  // One-at-a-time review & multi-source check
  const [reviewIdx, setReviewIdx] = useState(0);
  const [sourceCheckId, setSourceCheckId] = useState(null);
  const [sourceCheckBusy, setSourceCheckBusy] = useState(false);

  // Seller sheet / Bought / Plan vs Actual
  const [showSellerSheet, setShowSellerSheet] = useState(false);
  const [copyMsg, setCopyMsg] = useState("");
  const [actualPaid, setActualPaid] = useState("");
  const [boughtState, setBoughtState] = useState(null);
  const [boughtBusy, setBoughtBusy] = useState(false);
  const [realizedSales, setRealizedSales] = useState([]);
  const [saleGross, setSaleGross] = useState("");
  const [saleFees, setSaleFees] = useState("");
  const [saleShip, setSaleShip] = useState("");
  const [saleNote, setSaleNote] = useState("");

  // Hydrate saved draft & rules on mount
  useEffect(() => {
    if (!requireSession()) return;
    setReady(true);

    try {
      const savedDraft = JSON.parse(localStorage.getItem(DRAFT_LOCAL_KEY) || "null");
      if (savedDraft) {
        if (savedDraft.offerId) setOfferId(savedDraft.offerId);
        if (savedDraft.title) setTitle(savedDraft.title);
        if (Array.isArray(savedDraft.items)) setItems(savedDraft.items);
        if (Array.isArray(savedDraft.knownHashes)) setKnownHashes(savedDraft.knownHashes);
        if (savedDraft.sellerAsking != null) setSellerAsking(String(savedDraft.sellerAsking));
        if (savedDraft.validDays != null) setValidDays(String(savedDraft.validDays));
        if (Array.isArray(savedDraft.photoLog)) setPhotoLog(savedDraft.photoLog.map((p) => ({ ...p, retryPayload: null })));
        if (savedDraft.boughtState) setBoughtState(savedDraft.boughtState);
        if (Array.isArray(savedDraft.realizedSales)) setRealizedSales(savedDraft.realizedSales);
      }
    } catch { /* ignore */ }

    try {
      const savedRules = JSON.parse(localStorage.getItem(RULES_LOCAL_KEY) || "null");
      if (savedRules?.rules) loadRulesIntoForm(savedRules.rules);
      if (savedRules?.gradingFees) setGradingFeesSaved(savedRules.gradingFees);
    } catch { /* ignore */ }

    authedFetch("/api/card-intel/rules")
      .then((r) => r.json())
      .then((data) => {
        if (data?.migrationRequired) setMigrationBanner(data.migrationMessage || "");
        if (data?.rules && Object.keys(data.rules).length) loadRulesIntoForm(data.rules);
        if (data?.gradingFees) setGradingFeesSaved(data.gradingFees);
      })
      .catch(() => {});
  }, []);

  // Auto-save finished cards locally whenever state changes so closing the page loses NOTHING
  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(DRAFT_LOCAL_KEY, JSON.stringify({
        offerId,
        title,
        items,
        knownHashes,
        sellerAsking,
        validDays,
        photoLog: photoLog.map(({ retryPayload: _drop, ...rest }) => rest),
        boughtState,
        realizedSales,
      }));
    } catch { /* quota fallback */ }
  }, [ready, offerId, title, items, knownHashes, sellerAsking, validDays, photoLog, boughtState, realizedSales]);

  function loadRulesIntoForm(r = {}) {
    const cp = r.conditionPercents || {};
    setRulesForm({
      sellingFeePct: r.sellingFeePct != null ? String(r.sellingFeePct) : "",
      shippingDollars: centsToInput(r.shippingAndSuppliesCents),
      unsoldSharePct: r.unsoldSharePct != null ? String(r.unsoldSharePct) : "",
      targetProfitPct: r.targetProfitPct != null ? String(r.targetProfitPct) : "",
      minProfitDollars: centsToInput(r.minProfitPerCardCents),
      bulkPriceDollars: centsToInput(r.bulkPriceCents),
      bulkThresholdDollars: centsToInput(r.bulkThresholdCents),
      maxPerCardDollars: centsToInput(r.maxPerCardCents),
      maxPerCollectionDollars: centsToInput(r.maxPerCollectionCents),
      staleOrThinCutPct: r.staleOrThinCutPct != null ? String(r.staleOrThinCutPct) : "",
      startingOfferDiscountPct: r.startingOfferDiscountPct != null ? String(r.startingOfferDiscountPct) : "",
      inHandConfirmOverDollars: centsToInput(r.inHandConfirmOverCents),
      maxSourceGapPct: r.maxSourceGapPct != null ? String(r.maxSourceGapPct) : "",
      condNm: cp.near_mint != null ? String(cp.near_mint) : "",
      condLp: cp.lightly_played != null ? String(cp.lightly_played) : "",
      condMp: cp.moderately_played != null ? String(cp.moderately_played) : "",
      condHp: cp.heavily_played != null ? String(cp.heavily_played) : "",
      condDmg: cp.damaged != null ? String(cp.damaged) : "",
    });
  }

  const rulesObj = useMemo(() => {
    const n = (v) => (v === "" || v == null ? null : Number(v));
    return {
      ...EMPTY_RULES,
      sellingFeePct: n(rulesForm.sellingFeePct),
      shippingAndSuppliesCents: toCents(rulesForm.shippingDollars),
      unsoldSharePct: n(rulesForm.unsoldSharePct),
      targetProfitPct: n(rulesForm.targetProfitPct),
      minProfitPerCardCents: toCents(rulesForm.minProfitDollars),
      bulkPriceCents: toCents(rulesForm.bulkPriceDollars),
      bulkThresholdCents: toCents(rulesForm.bulkThresholdDollars),
      maxPerCardCents: toCents(rulesForm.maxPerCardDollars),
      maxPerCollectionCents: toCents(rulesForm.maxPerCollectionDollars),
      staleOrThinCutPct: n(rulesForm.staleOrThinCutPct),
      startingOfferDiscountPct: n(rulesForm.startingOfferDiscountPct),
      inHandConfirmOverCents: toCents(rulesForm.inHandConfirmOverDollars),
      maxSourceGapPct: n(rulesForm.maxSourceGapPct),
      conditionPercents: {
        near_mint: n(rulesForm.condNm),
        lightly_played: n(rulesForm.condLp),
        moderately_played: n(rulesForm.condMp),
        heavily_played: n(rulesForm.condHp),
        damaged: n(rulesForm.condDmg),
      },
    };
  }, [rulesForm]);

  const evaluation = useMemo(() => {
    return evaluateBuyOffer({
      items,
      rules: rulesObj,
      sellerAskingCents: toCents(sellerAsking),
    });
  }, [items, rulesObj, sellerAsking]);

  const sellerSheet = useMemo(() => {
    return buildSellerOfferSheet(evaluation, {
      title,
      validDays: Number(validDays || 3),
      offerAmountCents: customSheetOffer !== "" ? toCents(customSheetOffer) : null,
    });
  }, [evaluation, title, validDays, customSheetOffer]);

  const unsureQueue = useMemo(() => {
    return items.filter((item) => !item.confirmed || (item.graded && item.slab && auditSlab({ slab: item.slab }).blocksGradedOffer));
  }, [items]);

  const planVsActual = useMemo(() => {
    if (!boughtState) return null;
    return comparePlanVsActual({
      plannedNetProceedsCents: boughtState.plannedNetProceedsCents ?? evaluation.expectedNetProceedsCents,
      actualPaidCents: boughtState.actualPaidCents,
      realizedSales,
    });
  }, [boughtState, evaluation.expectedNetProceedsCents, realizedSales]);

  async function saveRules() {
    setRulesMsg("");
    try {
      const savedLocal = JSON.parse(localStorage.getItem(RULES_LOCAL_KEY) || "{}");
      localStorage.setItem(RULES_LOCAL_KEY, JSON.stringify({ ...savedLocal, rules: rulesObj, gradingFees: gradingFeesSaved }));
    } catch { /* ignore */ }
    try {
      const res = await authedFetch("/api/card-intel/rules", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rules: rulesObj, gradingFees: gradingFeesSaved }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.migrationRequired) setMigrationBanner(data.migrationMessage || "");
      setRulesMsg(data?.migrationRequired ? "Saved on this device (apply DB migration for cloud sync)." : "Buying rules saved.");
    } catch {
      setRulesMsg("Saved on this device.");
    }
  }

  async function syncDraftToServer(nextItems) {
    try {
      const method = offerId ? "PATCH" : "POST";
      const res = await authedFetch("/api/card-intel/buy-offers", {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: offerId || undefined,
          title,
          items: nextItems.map(({ cropPreviewUrl: _small, ...rest }) => rest),
          sellerAskingCents: toCents(sellerAsking),
          validDays: Number(validDays || 3),
          rulesSnapshot: rulesObj,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.migrationRequired) setMigrationBanner(data.migrationMessage || "");
      if (data?.offer?.id && !offerId) setOfferId(data.offer.id);
    } catch { /* localStorage already preserved finished items */ }
  }

  async function scanOnePhotoEntry(photoObj, logId) {
    setPhotoLog((prev) => prev.map((p) => (p.id === logId ? { ...p, status: "scanning", error: null } : p)));
    try {
      const res = await authedFetch("/api/card-intel/buy-offer-intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "scan_photo",
          fileName: photoObj.fileName,
          imageBase64: photoObj.base64,
          maxGapPercent: rulesObj.maxSourceGapPct,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.result?.ok) {
        throw new Error(data.result?.error || data.error || "Could not scan this photo.");
      }
      const r = data.result;
      setItems((prev) => {
        const next = [...prev, ...(r.items || [])];
        syncDraftToServer(next);
        return next;
      });
      setPhotoLog((prev) => prev.map((p) => (
        p.id === logId
          ? {
              ...p,
              status: "done",
              foundCount: r.foundCount,
              countedByReader: r.countedByReader,
              missedCount: r.missedCount,
              error: null,
              retryPayload: null,
            }
          : p
      )));
    } catch (err) {
      setPhotoLog((prev) => prev.map((p) => (
        p.id === logId ? { ...p, status: "failed", error: err.message || "Scan failed.", retryPayload: photoObj } : p
      )));
    }
  }

  async function handleDropOrUpload(fileList, overrideColumnMap = null, rawFilesOverride = null, pastedOverride = null) {
    const rawFiles = rawFilesOverride || [];
    if (!rawFilesOverride && fileList && fileList.length) {
      for (const file of Array.from(fileList)) {
        const base64 = await fileToBase64(file);
        rawFiles.push({ fileName: file.name, mediaType: file.type, base64 });
      }
    }
    const textToUse = pastedOverride !== null ? pastedOverride : pastedText;
    if (!rawFiles.length && !textToUse.trim()) return;

    setIntakeBusy(true);
    setPendingMapping(null);
    setProgressText("Checking files, zips, PDFs, and card lists...");

    try {
      const unpackRes = await authedFetch("/api/card-intel/buy-offer-intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "unpack",
          files: rawFiles,
          pastedText: textToUse,
          existingHashes: knownHashes,
          columnMap: overrideColumnMap,
        }),
      });
      const unpacked = await unpackRes.json().catch(() => ({}));
      if (!unpackRes.ok || !unpacked.ok) throw new Error(unpacked.error || "Could not open those files.");

      const notices = [];
      for (const d of (unpacked.duplicates || [])) notices.push({ kind: "warn", text: d.reason });
      for (const w of (unpacked.warnings || [])) notices.push({ kind: "warn", text: w });
      for (const e of (unpacked.errors || [])) notices.push({ kind: "err", text: `${e.fileName}: ${e.reason}` });
      setIntakeNotices((prev) => [...notices, ...prev].slice(0, 20));

      if (unpacked.needsColumnMapping) {
        setPendingMapping({
          headers: unpacked.detectedHeaders || [],
          mapping: unpacked.suggestedMapping || {},
          rawFiles,
          pastedText: textToUse,
        });
        setProgressText("");
        setIntakeBusy(false);
        return;
      }

      if (Array.isArray(unpacked.newHashes) && unpacked.newHashes.length) {
        setKnownHashes((prev) => [...new Set([...prev, ...unpacked.newHashes])]);
      }

      const photos = Array.isArray(unpacked.photos) ? unpacked.photos : [];
      const listItems = Array.isArray(unpacked.listItems) ? unpacked.listItems : [];
      const totalSteps = photos.length + Math.ceil(listItems.length / 20);
      let completed = 0;

      // 1. Process each photo individually with live progress and isolated error handling
      if (photos.length) {
        const logEntries = photos.map((p, idx) => ({
          id: `pl-${Date.now()}-${idx}`,
          fileName: p.fileName,
          status: "queued",
          foundCount: 0,
          countedByReader: null,
          missedCount: 0,
          error: null,
          retryPayload: p,
        }));
        setPhotoLog((prev) => [...logEntries, ...prev]);

        for (let i = 0; i < photos.length; i++) {
          setProgressText(`Scanning photo ${i + 1} of ${photos.length} (${completed} of ${totalSteps} done)...`);
          await scanOnePhotoEntry(photos[i], logEntries[i].id);
          completed++;
        }
      }

      // 2. Match list rows in chunks of 20 so finished rows are saved as we go
      for (let i = 0; i < listItems.length; i += 20) {
        const chunk = listItems.slice(i, i + 20);
        setProgressText(`Matching list rows ${i + 1}–${Math.min(i + 20, listItems.length)} of ${listItems.length} (${completed} of ${totalSteps} done)...`);
        try {
          const mRes = await authedFetch("/api/card-intel/buy-offer-intake", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "match_cards",
              items: chunk,
              maxGapPercent: rulesObj.maxSourceGapPct,
            }),
          });
          const mData = await mRes.json().catch(() => ({}));
          const added = mRes.ok && mData.ok && Array.isArray(mData.items) ? mData.items : chunk;
          setItems((prev) => {
            const next = [...prev, ...added];
            syncDraftToServer(next);
            return next;
          });
        } catch {
          // Keep unmatched rows rather than losing them
          setItems((prev) => [...prev, ...chunk]);
        }
        completed++;
      }

      setPastedText("");
      setProgressText(totalSteps > 0 ? `Done: ${totalSteps} of ${totalSteps} processed.` : "");
    } catch (err) {
      setIntakeNotices((prev) => [{ kind: "err", text: err.message || "Drop intake failed." }, ...prev]);
      setProgressText("");
    } finally {
      setIntakeBusy(false);
    }
  }

  async function handleAddManualCard(e) {
    e.preventDefault();
    if (!addName.trim()) return;
    setAddBusy(true);
    try {
      const draftItem = {
        id: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        sourceType: "manual_add",
        name: addName.trim(),
        set: addSet.trim() || null,
        number: addNumber.trim() || null,
        version: null,
        firstEdition: false,
        condition: "not_checked",
        quantity: Math.max(1, Number.parseInt(addQty, 10) || 1),
        confirmed: false,
        confirmedInHand: false,
        trustedPriceCents: null,
      };
      const res = await authedFetch("/api/card-intel/buy-offer-intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "match_cards", items: [draftItem], maxGapPercent: rulesObj.maxSourceGapPct }),
      });
      const data = await res.json().catch(() => ({}));
      const finalItem = res.ok && data.ok && data.items?.[0] ? data.items[0] : draftItem;
      setItems((prev) => {
        const next = [finalItem, ...prev];
        syncDraftToServer(next);
        return next;
      });
      setAddName("");
      setAddSet("");
      setAddNumber("");
      setAddQty("1");
    } finally {
      setAddBusy(false);
    }
  }

  async function handleScanSlab(file) {
    if (!file) return;
    setIntakeBusy(true);
    setProgressText("Reading graded slab label & cert number...");
    try {
      const imageBase64 = await fileToBase64(file);
      const existingCerts = items.filter((i) => i.graded && i.slab?.certNumber).map((i) => ({
        company: i.slab.company,
        certNumber: i.slab.certNumber,
      }));
      const res = await authedFetch("/api/card-intel/price-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "scan_slab", imageBase64, existingCerts }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Could not read that slab photo.");
      const slabItem = {
        id: `slab-${Date.now()}`,
        sourceType: "slab_scan",
        name: data.slab?.labelCardName || data.cardSeen?.name || "Graded Slab",
        set: data.slab?.labelSet || null,
        number: data.slab?.labelCardNumber || data.cardSeen?.number || null,
        version: `${data.slab?.company || "Graded"} ${data.slab?.grade || ""}${data.slab?.label ? ` (${data.slab.label})` : ""}`.trim(),
        graded: true,
        slab: data.slab,
        cardSeen: data.cardSeen,
        slabAudit: data.audit,
        condition: "near_mint",
        quantity: 1,
        confirmed: Boolean(data.slab?.company && data.slab?.grade && data.slab?.labelCardName),
        confirmedInHand: false,
        trustedPriceCents: null,
        flags: data.audit?.flags || [],
      };
      setItems((prev) => {
        const next = [slabItem, ...prev];
        syncDraftToServer(next);
        return next;
      });
    } catch (err) {
      setIntakeNotices((prev) => [{ kind: "err", text: err.message }, ...prev]);
    } finally {
      setIntakeBusy(false);
      setProgressText("");
    }
  }

  function updateItem(id, updater) {
    setItems((prev) => {
      const next = prev.map((it) => (it.id === id ? (typeof updater === "function" ? updater(it) : { ...it, ...updater }) : it));
      return next;
    });
  }

  function removeItem(id) {
    setItems((prev) => prev.filter((it) => it.id !== id));
  }

  function setAllConditions(cond) {
    setItems((prev) => prev.map((it) => (it.graded ? it : { ...it, condition: cond })));
  }

  function pickChoiceForItem(itemId, choice, finish) {
    const priceCheck = buildClientPriceCheckFromFinish(finish);
    updateItem(itemId, (it) => ({
      ...it,
      catalogId: choice.id,
      name: choice.name,
      set: choice.set,
      number: choice.number,
      rarity: choice.rarity,
      version: finish.label,
      firstEdition: Boolean(finish.firstEdition),
      officialImageUrl: choice.image,
      confirmed: true,
      trustedPriceCents: priceCheck.trustedOfferCents,
      priceCheck,
      priceSource: priceCheck.selectedSource,
      flags: [],
    }));
  }

  async function handleMultiSourceCheck(item) {
    setSourceCheckId(item.id);
    setSourceCheckBusy(true);
    try {
      const res = await authedFetch("/api/card-intel/price-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fields: {
            player: item.name,
            set: item.set,
            cardNumber: item.number,
            cardGame: "Pokémon",
          },
          tcgcsv: !item.graded && item.trustedPriceCents != null
            ? { cents: item.trustedPriceCents, updatedAt: item.priceSource?.updatedAt || null }
            : null,
          maxGapPercent: rulesObj.maxSourceGapPct,
          graded: item.graded && item.slab ? { company: item.slab.company, grade: item.slab.grade, label: item.slab.label } : null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok && data.comparison) {
        updateItem(item.id, {
          priceCheck: data.comparison,
          trustedPriceCents: data.comparison.trustedOfferCents ?? item.trustedPriceCents,
          priceSource: data.comparison.selectedSource ?? item.priceSource,
          gradedMatrix: data.gradedMatrix || null,
        });
      }
    } finally {
      setSourceCheckBusy(false);
    }
  }

  async function handleMarkBought() {
    const paidCents = toCents(actualPaid);
    if (paidCents == null) return;
    setBoughtBusy(true);
    try {
      const res = await authedFetch("/api/card-intel/buy-offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "bought",
          id: offerId || undefined,
          title,
          actualPaidCents: paidCents,
          sellerAskingCents: toCents(sellerAsking),
          validDays: Number(validDays || 3),
          items,
          rules: rulesObj,
          realizedSales,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Could not record purchase.");
      if (data.migrationRequired) setMigrationBanner(data.migrationMessage || "");
      setBoughtState({
        boughtAt: data.boughtAt,
        actualPaidCents: data.actualPaidCents,
        allocations: data.allocations,
        vaultSavedCount: data.vaultSavedCount,
        vaultError: data.vaultError,
        plannedNetProceedsCents: evaluation.expectedNetProceedsCents,
      });
    } catch (err) {
      setIntakeNotices((prev) => [{ kind: "err", text: err.message }, ...prev]);
    } finally {
      setBoughtBusy(false);
    }
  }

  async function handleAddRealizedSale(e) {
    e.preventDefault();
    const gross = toCents(saleGross);
    if (gross == null || gross <= 0) return;
    const entry = {
      id: `sale-${Date.now()}`,
      date: new Date().toISOString().slice(0, 10),
      note: saleNote.trim() || "Card sale",
      quantity: 1,
      soldGrossCents: gross,
      feesCents: toCents(saleFees) || 0,
      shippingCents: toCents(saleShip) || 0,
    };
    const nextSales = [...realizedSales, entry];
    setRealizedSales(nextSales);
    setSaleGross("");
    setSaleFees("");
    setSaleShip("");
    setSaleNote("");
    await authedFetch("/api/card-intel/buy-offers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "record_sale",
        id: offerId || undefined,
        actualPaidCents: boughtState?.actualPaidCents || 0,
        plannedNetProceedsCents: boughtState?.plannedNetProceedsCents || evaluation.expectedNetProceedsCents,
        realizedSales: nextSales,
      }),
    }).catch(() => {});
  }

  function startNewCollection() {
    setOfferId(null);
    setTitle("Walk-in collection");
    setItems([]);
    setKnownHashes([]);
    setSellerAsking("");
    setPhotoLog([]);
    setIntakeNotices([]);
    setBoughtState(null);
    setRealizedSales([]);
    setActualPaid("");
    setCustomSheetOffer("");
    try { localStorage.removeItem(DRAFT_LOCAL_KEY); } catch { /* ignore */ }
  }

  if (!ready) return null;

  const activeReviewItem = unsureQueue[Math.min(reviewIdx, Math.max(0, unsureQueue.length - 1))] || null;

  return (
    <main className="app-shell" style={{ maxWidth: 720, paddingBottom: 80 }}>
      <header className="topbar" style={{ flexWrap: "wrap", gap: 10 }}>
        <div>
          <h1 style={{ fontSize: "1.4rem", margin: 0 }}>Buy Offer</h1>
          <p className="muted" style={{ fontSize: "0.82rem", margin: "2px 0 0" }}>
            What can I safely pay for this collection? Kept separate from your vault until you buy it.
          </p>
        </div>
        <nav style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link className="nav-link" href="/card-scan">Card scan</Link>
          <Link className="nav-link" href="/set-intelligence">Set intel</Link>
          <Link className="nav-link" href="/card-brain">Card Brain</Link>
          <Link className="nav-link" href="/card-vault">Vault</Link>
        </nav>
      </header>

      {migrationBanner && (
        <div role="status" style={{ ...cardStyle, borderColor: "#f59e0b", background: "#2b2412" }}>
          <strong>Database setup needed for cloud save:</strong>{" "}
          <span style={{ fontSize: 13 }}>{migrationBanner}</span>
        </div>
      )}

      {/* 1. DROP IT ALL IN AT ONCE — FIRST THING ON THE PAGE */}
      <section style={{ ...cardStyle, borderColor: "#60a5fa" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
          <h2 style={{ fontSize: "1.1rem", margin: 0 }}>Drop it all in at once</h2>
          <div style={{ display: "flex", gap: 6 }}>
            <button type="button" className="btn-secondary" style={{ minHeight: 38, padding: "0 12px", fontSize: 13 }} onClick={() => setShowRules((v) => !v)}>
              {showRules ? "Close rules" : `Buying rules${evaluation.rulesComplete ? " ✓" : " (set first)"}`}
            </button>
            {items.length > 0 && (
              <button type="button" className="btn-ghost" style={{ minHeight: 38, fontSize: 13 }} onClick={startNewCollection}>
                New collection
              </button>
            )}
          </div>
        </div>

        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Collection label (e.g. Saturday Binder Guy)"
          style={{ ...inputStyle, marginBottom: 10 }}
        />

        {/* Big one-tap / drag-and-drop box */}
        <div
          onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
          onDragLeave={() => setDragActive(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragActive(false);
            handleDropOrUpload(e.dataTransfer.files);
          }}
          onClick={() => !intakeBusy && dropInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") dropInputRef.current?.click(); }}
          style={{
            border: `2px dashed ${dragActive ? "#34d399" : "#60a5fa"}`,
            borderRadius: 12,
            padding: "22px 14px",
            textAlign: "center",
            background: dragActive ? "#122923" : "var(--surface-2, #1f2430)",
            cursor: intakeBusy ? "wait" : "pointer",
            marginBottom: 10,
          }}
        >
          <div style={{ fontSize: 17, fontWeight: 800, marginBottom: 6 }}>
            {intakeBusy ? (progressText || "Working...") : "Tap or drop photos, binder pages, PDF, ZIP, CSV, or Excel"}
          </div>
          <div className="muted" style={{ fontSize: 13 }}>
            9-pocket binder pages · many photos at once · ZIP of photos · PDF · Collectr or TCGplayer CSV/Excel
          </div>
          <input
            ref={dropInputRef}
            type="file"
            multiple
            accept="image/*,.zip,.pdf,.csv,.tsv,.txt,.xlsx"
            style={{ display: "none" }}
            onChange={(e) => { handleDropOrUpload(e.target.files); e.target.value = ""; }}
          />
        </div>

        {/* Paste text card list */}
        <div style={{ display: "grid", gap: 8, marginBottom: 10 }}>
          <textarea
            rows={2}
            placeholder="Or paste a card list (e.g. Collectr/TCGplayer CSV or lines like: 2x Charizard 4/102 Base Set)"
            value={pastedText}
            onChange={(e) => setPastedText(e.target.value)}
            style={{ ...inputStyle, minHeight: 62, padding: 10 }}
          />
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <button
              type="button"
              className="btn-primary"
              style={bigBtn}
              disabled={intakeBusy || !pastedText.trim()}
              onClick={() => handleDropOrUpload(null)}
            >
              Read pasted list
            </button>
            <button
              type="button"
              className="btn-secondary"
              style={bigBtn}
              disabled={intakeBusy}
              onClick={() => slabInputRef.current?.click()}
            >
              Scan graded slab
            </button>
            <input
              ref={slabInputRef}
              type="file"
              accept="image/*"
              style={{ display: "none" }}
              onChange={(e) => { handleScanSlab(e.target.files?.[0]); e.target.value = ""; }}
            />
          </div>
        </div>

        {/* Column mapper shown ONLY when spreadsheet headings are unsure */}
        {pendingMapping && (
          <div style={{ padding: 12, borderRadius: 10, background: "#2b2412", border: "1px solid #f59e0b", marginBottom: 10 }}>
            <strong>Pick which column holds each field:</strong>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 8 }}>
              {[["name", "Card Name (required)"], ["set", "Set"], ["number", "Card #"], ["condition", "Condition"], ["quantity", "Quantity"]].map(([field, label]) => (
                <label key={field} style={{ fontSize: 12 }}>
                  {label}
                  <select
                    style={inputStyle}
                    value={pendingMapping.mapping[field] ?? ""}
                    onChange={(e) => {
                      const val = e.target.value === "" ? undefined : Number(e.target.value);
                      setPendingMapping((prev) => ({ ...prev, mapping: { ...prev.mapping, [field]: val } }));
                    }}
                  >
                    <option value="">(None)</option>
                    {pendingMapping.headers.map((h, i) => <option key={i} value={i}>{h || `Column ${i + 1}`}</option>)}
                  </select>
                </label>
              ))}
            </div>
            <button
              type="button"
              className="btn-primary"
              style={{ ...bigBtn, width: "100%", marginTop: 10 }}
              disabled={pendingMapping.mapping.name === undefined}
              onClick={() => handleDropOrUpload(null, pendingMapping.mapping, pendingMapping.rawFiles, pendingMapping.pastedText)}
            >
              Import with these columns
            </button>
          </div>
        )}

        {/* Quick add by name and number (for missed cards or single walk-ins) */}
        <details>
          <summary style={{ cursor: "pointer", fontSize: 13, color: "var(--muted, #9aa3b5)" }}>
            + Add a card by name and number
          </summary>
          <form onSubmit={handleAddManualCard} style={{ display: "grid", gridTemplateColumns: "2fr 1.5fr 1fr 0.7fr", gap: 6, marginTop: 8 }}>
            <input placeholder="Card name" value={addName} onChange={(e) => setAddName(e.target.value)} style={inputStyle} required />
            <input placeholder="Set (optional)" value={addSet} onChange={(e) => setAddSet(e.target.value)} style={inputStyle} />
            <input placeholder="# (e.g. 4/102)" value={addNumber} onChange={(e) => setAddNumber(e.target.value)} style={inputStyle} />
            <input type="number" min="1" value={addQty} onChange={(e) => setAddQty(e.target.value)} style={inputStyle} />
            <button type="submit" className="btn-secondary" style={{ ...bigBtn, gridColumn: "1 / -1" }} disabled={addBusy}>
              {addBusy ? "Looking up..." : "Add & match card"}
            </button>
          </form>
        </details>

        {/* Per-photo progress & counts (catches missed pockets & allows isolated retry) */}
        {photoLog.length > 0 && (
          <div style={{ marginTop: 10, display: "grid", gap: 6 }}>
            {photoLog.map((p) => (
              <div key={p.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, padding: "8px 10px", borderRadius: 8, background: "var(--surface-2, #1f2430)", fontSize: 13 }}>
                <div>
                  <strong>{p.fileName}</strong>{" "}
                  {p.status === "queued" && <span className="muted">Waiting...</span>}
                  {p.status === "scanning" && <span style={{ color: "#60a5fa" }}>Splitting &amp; reading cards...</span>}
                  {p.status === "done" && (
                    <span style={{ color: "#6ee7b7" }}>
                      Saw {p.foundCount} card{p.foundCount === 1 ? "" : "s"}
                      {p.countedByReader != null ? ` (counted ${p.countedByReader})` : ""}
                      {p.missedCount > 0 ? ` — ${p.missedCount} may be empty or missed` : ""}
                    </span>
                  )}
                  {p.status === "failed" && <span style={{ color: "#f87171" }}>Failed: {p.error}</span>}
                </div>
                {p.status === "failed" && p.retryPayload && (
                  <button type="button" className="btn-secondary" style={{ minHeight: 34, padding: "0 10px", fontSize: 12 }} onClick={() => scanOnePhotoEntry(p.retryPayload, p.id)}>
                    Retry
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {intakeNotices.length > 0 && (
          <div style={{ marginTop: 10, display: "grid", gap: 4 }}>
            {intakeNotices.slice(0, 6).map((n, i) => (
              <div key={i} style={{ fontSize: 12, color: n.kind === "err" ? "#f87171" : "#fbbf24" }}>
                {n.text}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 2. YOUR BUYING RULES (Blank until typed — clear examples, never filled-in values) */}
      {(showRules || !evaluation.rulesComplete) && (
        <section style={{ ...cardStyle, borderColor: evaluation.rulesComplete ? "var(--border, #2a3142)" : "#f59e0b" }}>
          <h2 style={{ fontSize: "1.05rem", marginTop: 0 }}>Your buying rules (set once — blank until you type them)</h2>
          <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
            Every number below is yours. Examples in light gray show what each field means — nothing is filled in for you.
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <label style={{ fontSize: 12 }}>Selling fee (%)<input type="number" step="0.1" placeholder="Example: 13.25" value={rulesForm.sellingFeePct} onChange={(e) => setRulesForm((f) => ({ ...f, sellingFeePct: e.target.value }))} style={inputStyle} /></label>
            <label style={{ fontSize: 12 }}>Shipping &amp; supplies / order ($)<input type="number" step="0.01" placeholder="Example: 1.50" value={rulesForm.shippingDollars} onChange={(e) => setRulesForm((f) => ({ ...f, shippingDollars: e.target.value }))} style={inputStyle} /></label>
            <label style={{ fontSize: 12 }}>Share that will not sell (%)<input type="number" step="0.5" placeholder="Example: 10" value={rulesForm.unsoldSharePct} onChange={(e) => setRulesForm((f) => ({ ...f, unsoldSharePct: e.target.value }))} style={inputStyle} /></label>
            <label style={{ fontSize: 12 }}>Profit wanted (%)<input type="number" step="0.5" placeholder="Example: 25" value={rulesForm.targetProfitPct} onChange={(e) => setRulesForm((f) => ({ ...f, targetProfitPct: e.target.value }))} style={inputStyle} /></label>
            <label style={{ fontSize: 12 }}>Smallest profit per card ($)<input type="number" step="0.01" placeholder="Example: 2.00" value={rulesForm.minProfitDollars} onChange={(e) => setRulesForm((f) => ({ ...f, minProfitDollars: e.target.value }))} style={inputStyle} /></label>
            <label style={{ fontSize: 12 }}>Price per bulk card ($)<input type="number" step="0.01" placeholder="Example: 0.02" value={rulesForm.bulkPriceDollars} onChange={(e) => setRulesForm((f) => ({ ...f, bulkPriceDollars: e.target.value }))} style={inputStyle} /></label>
            <label style={{ fontSize: 12 }}>Bulk below sale price ($)<input type="number" step="0.01" placeholder="Example: 3.00 (optional)" value={rulesForm.bulkThresholdDollars} onChange={(e) => setRulesForm((f) => ({ ...f, bulkThresholdDollars: e.target.value }))} style={inputStyle} /></label>
            <label style={{ fontSize: 12 }}>Starting offer % below max<input type="number" step="1" placeholder="Example: 10" value={rulesForm.startingOfferDiscountPct} onChange={(e) => setRulesForm((f) => ({ ...f, startingOfferDiscountPct: e.target.value }))} style={inputStyle} /></label>
            <label style={{ fontSize: 12 }}>Most to pay for 1 card ($)<input type="number" step="1" placeholder="Example: 500 (optional)" value={rulesForm.maxPerCardDollars} onChange={(e) => setRulesForm((f) => ({ ...f, maxPerCardDollars: e.target.value }))} style={inputStyle} /></label>
            <label style={{ fontSize: 12 }}>Most to pay for 1 collection ($)<input type="number" step="1" placeholder="Example: 2000 (optional)" value={rulesForm.maxPerCollectionDollars} onChange={(e) => setRulesForm((f) => ({ ...f, maxPerCollectionDollars: e.target.value }))} style={inputStyle} /></label>
            <label style={{ fontSize: 12 }}>Extra cut for old/thin prices (%)<input type="number" step="1" placeholder="Example: 10 (optional)" value={rulesForm.staleOrThinCutPct} onChange={(e) => setRulesForm((f) => ({ ...f, staleOrThinCutPct: e.target.value }))} style={inputStyle} /></label>
            <label style={{ fontSize: 12 }}>Confirm in hand over ($)<input type="number" step="1" placeholder="Example: 50" value={rulesForm.inHandConfirmOverDollars} onChange={(e) => setRulesForm((f) => ({ ...f, inHandConfirmOverDollars: e.target.value }))} style={inputStyle} /></label>
            <label style={{ fontSize: 12 }}>Stop if price sources differ &gt; (%)<input type="number" step="1" placeholder="Example: 25 (optional)" value={rulesForm.maxSourceGapPct} onChange={(e) => setRulesForm((f) => ({ ...f, maxSourceGapPct: e.target.value }))} style={inputStyle} /></label>
          </div>
          <p style={{ fontSize: 13, fontWeight: 700, margin: "12px 0 6px" }}>Your condition % of market (used when source has no condition price):</p>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 6 }}>
            {[
              ["condNm", "NM %", "100"],
              ["condLp", "LP %", "85"],
              ["condMp", "MP %", "65"],
              ["condHp", "HP %", "45"],
              ["condDmg", "DMG %", "25"],
            ].map(([k, lbl, ex]) => (
              <label key={k} style={{ fontSize: 11 }}>
                {lbl}
                <input type="number" min="0" max="100" placeholder={`e.g. ${ex}`} value={rulesForm[k]} onChange={(e) => setRulesForm((f) => ({ ...f, [k]: e.target.value }))} style={inputStyle} />
              </label>
            ))}
          </div>
          <button type="button" className="btn-primary" style={{ ...bigBtn, width: "100%", marginTop: 10 }} onClick={saveRules}>
            Save buying rules
          </button>
          {rulesMsg && <p style={{ fontSize: 12, color: "#6ee7b7", margin: "6px 0 0" }}>{rulesMsg}</p>}
        </section>
      )}

      {/* 3. FOUR HEADLINE NUMBERS, SELLER ASKING VERDICT & PROTECTION GATE */}
      {items.length > 0 && (
        <section style={{ ...cardStyle, borderColor: evaluation.offerReady ? "#34d399" : "#f59e0b" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
            <h2 style={{ fontSize: "1.15rem", margin: 0 }}>Offer Summary ({evaluation.totalCards} cards)</h2>
            <span style={{
              fontSize: 12,
              fontWeight: 800,
              padding: "4px 10px",
              borderRadius: 999,
              background: evaluation.offerReady ? "#143a2c" : "#3d3113",
              color: evaluation.offerReady ? "#6ee7b7" : "#fcd34d",
              border: `1px solid ${evaluation.offerReady ? "#34d399" : "#f59e0b"}`,
            }}>
              {evaluation.offerReady ? "OFFER READY" : "NOT READY — CHECK BLOCKERS"}
            </span>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 12 }}>
            <div style={{ padding: 12, borderRadius: 10, background: "var(--surface-2, #1f2430)" }}>
              <div className="muted" style={{ fontSize: 12 }}>1. Might sell for</div>
              <div style={{ fontSize: 22, fontWeight: 800 }}>{formatCents(evaluation.expectedGrossSaleCents)}</div>
            </div>
            <div style={{ padding: 12, borderRadius: 10, background: "#2b1b1d", border: "1px solid #f87171" }}>
              <div style={{ fontSize: 12, color: "#fca5a5" }}>2. MOST you can pay (walk away above)</div>
              <div style={{ fontSize: 22, fontWeight: 800, color: "#fca5a5" }}>{formatCents(evaluation.maxPayCents)}</div>
            </div>
            <div style={{ padding: 12, borderRadius: 10, background: "#143a2c", border: "1px solid #34d399" }}>
              <div style={{ fontSize: 12, color: "#6ee7b7" }}>3. Starting offer</div>
              <div style={{ fontSize: 22, fontWeight: 800, color: "#6ee7b7" }}>{formatCents(evaluation.startingOfferCents)}</div>
            </div>
            <div style={{ padding: 12, borderRadius: 10, background: "var(--surface-2, #1f2430)" }}>
              <div className="muted" style={{ fontSize: 12 }}>4. Profit if you pay their ask</div>
              <div style={{ fontSize: 22, fontWeight: 800 }}>
                {evaluation.profitAtAskingCents != null ? formatCents(evaluation.profitAtAskingCents) : "Type ask below"}
              </div>
            </div>
          </div>

          <label style={{ fontSize: 13, display: "block", marginBottom: 10 }}>
            Seller&apos;s asking price ($)
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              placeholder="Optional — see GOOD, CLOSE, or WALK AWAY"
              value={sellerAsking}
              onChange={(e) => setSellerAsking(e.target.value)}
              style={inputStyle}
            />
          </label>

          {evaluation.askingVerdict && (
            <div style={{
              padding: 12,
              borderRadius: 10,
              background: VERDICT_STYLE[evaluation.askingVerdict].bg,
              border: `2px solid ${VERDICT_STYLE[evaluation.askingVerdict].border}`,
              marginBottom: 10,
            }}>
              <div style={{ fontSize: 20, fontWeight: 800, color: VERDICT_STYLE[evaluation.askingVerdict].fg }}>
                {evaluation.askingVerdict}
              </div>
              <p style={{ margin: "4px 0 0", fontSize: 14 }}>{evaluation.askingReason}</p>
            </div>
          )}

          {evaluation.blockers.length > 0 && (
            <div style={{ padding: 10, borderRadius: 8, background: "#432024", border: "1px solid #f87171", marginBottom: 8 }}>
              <strong style={{ fontSize: 13, color: "#fca5a5" }}>Must resolve before offer is ready:</strong>
              {evaluation.blockers.map((b, i) => (
                <p key={i} style={{ margin: "4px 0 0", fontSize: 13 }}>{b.text}</p>
              ))}
            </div>
          )}

          {evaluation.warnings.length > 0 && (
            <div style={{ padding: 10, borderRadius: 8, background: "#2b2412", border: "1px solid #f59e0b", marginBottom: 8 }}>
              <strong style={{ fontSize: 13, color: "#fcd34d" }}>Protections &amp; checks:</strong>
              {evaluation.warnings.map((w, i) => (
                <p key={i} style={{ margin: "4px 0 0", fontSize: 13 }}>{w.text}</p>
              ))}
            </div>
          )}

          {evaluation.missingPriceCards.length > 0 && (
            <details style={{ marginTop: 6 }}>
              <summary style={{ cursor: "pointer", fontSize: 13, color: "#fbbf24" }}>
                Missing prices ({evaluation.missingPriceCards.length} — never filled in, counted as $0)
              </summary>
              <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 12 }}>
                {evaluation.missingPriceCards.map((c) => <li key={c.id}>{c.name} ({c.set} #{c.number})</li>)}
              </ul>
            </details>
          )}
        </section>
      )}

      {/* 4. ONE-AT-A-TIME UNSURE CARD REVIEW (Close-up crop beside official picture) */}
      {activeReviewItem && (
        <section style={{ ...cardStyle, borderColor: "#f59e0b" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 8 }}>
            <h2 style={{ fontSize: "1.05rem", margin: 0 }}>
              Needs your check ({Math.min(reviewIdx + 1, unsureQueue.length)} of {unsureQueue.length})
            </h2>
            {unsureQueue.length > 1 && (
              <div style={{ display: "flex", gap: 6 }}>
                <button type="button" className="btn-secondary" style={{ minHeight: 36, padding: "0 10px" }} onClick={() => setReviewIdx((i) => (i - 1 + unsureQueue.length) % unsureQueue.length)}>Prev</button>
                <button type="button" className="btn-secondary" style={{ minHeight: 36, padding: "0 10px" }} onClick={() => setReviewIdx((i) => (i + 1) % unsureQueue.length)}>Next</button>
              </div>
            )}
          </div>

          <p style={{ fontSize: 13, margin: "0 0 8px" }}>
            <strong>{activeReviewItem.name || "Unidentified card"}</strong> {activeReviewItem.set ? `· ${activeReviewItem.set}` : ""} {activeReviewItem.number ? `#${activeReviewItem.number}` : ""}
            <span className="muted"> (counts as $0 until confirmed)</span>
          </p>

          {(activeReviewItem.cropPreviewUrl || activeReviewItem.officialImageUrl) && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, marginBottom: 10 }}>
              <div style={{ textAlign: "center" }}>
                <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>Your photo close-up</div>
                {activeReviewItem.cropPreviewUrl
                  ? <img src={activeReviewItem.cropPreviewUrl} alt="Card close-up" style={{ maxWidth: "100%", maxHeight: 210, borderRadius: 8 }} />
                  : <div className="muted" style={{ padding: 24, background: "var(--surface-2, #1f2430)", borderRadius: 8 }}>From list</div>}
              </div>
              <div style={{ textAlign: "center" }}>
                <div className="muted" style={{ fontSize: 11, marginBottom: 4 }}>Official catalog picture</div>
                {activeReviewItem.officialImageUrl
                  ? <img src={activeReviewItem.officialImageUrl} alt="Official card" style={{ maxWidth: "100%", maxHeight: 210, borderRadius: 8 }} />
                  : <div className="muted" style={{ padding: 24, background: "var(--surface-2, #1f2430)", borderRadius: 8 }}>No picture yet</div>}
              </div>
            </div>
          )}

          {(activeReviewItem.flags || []).map((f, i) => (
            <p key={i} style={{ fontSize: 12, color: "#fbbf24", margin: "3px 0" }}>• {f.text}</p>
          ))}

          {/* Catalog choices & exact finishes */}
          {Array.isArray(activeReviewItem.choices) && activeReviewItem.choices.length > 0 && (
            <div style={{ display: "grid", gap: 8, marginTop: 10 }}>
              {activeReviewItem.choices.map((ch) => (
                <div key={ch.id} style={{ padding: 10, borderRadius: 8, background: "var(--surface-2, #1f2430)" }}>
                  <div style={{ fontSize: 13, fontWeight: 700 }}>{ch.name} · {ch.set} #{ch.number}</div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 6 }}>
                    {(ch.finishes || []).map((fin) => (
                      <button
                        key={fin.label}
                        type="button"
                        className="btn-primary"
                        style={{ minHeight: 38, padding: "0 12px", fontSize: 12 }}
                        onClick={() => pickChoiceForItem(activeReviewItem.id, ch, fin)}
                      >
                        {fin.label} ({fin.market ? `$${fin.market.toFixed(2)}` : "No price"})
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Slab cert verification quick controls */}
          {activeReviewItem.graded && activeReviewItem.slab && (
            <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: "var(--surface-2, #1f2430)", display: "flex", gap: 8, flexWrap: "wrap" }}>
              {officialCertUrl(activeReviewItem.slab.company, activeReviewItem.slab.certNumber) && (
                <a
                  href={officialCertUrl(activeReviewItem.slab.company, activeReviewItem.slab.certNumber)}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-secondary"
                  style={{ display: "inline-flex", alignItems: "center", minHeight: 40, padding: "0 12px", textDecoration: "none" }}
                >
                  Open official {activeReviewItem.slab.company} cert page ↗
                </a>
              )}
              <button
                type="button"
                className="btn-primary"
                style={{ minHeight: 40, padding: "0 12px" }}
                onClick={() => updateItem(activeReviewItem.id, (it) => ({
                  ...it,
                  confirmed: true,
                  slab: { ...it.slab, certStatus: "manual_verified", certVerifiedAt: new Date().toISOString() },
                }))}
              >
                I verified cert #{activeReviewItem.slab.certNumber || "?"} ✓
              </button>
            </div>
          )}

          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button
              type="button"
              className="btn-secondary"
              style={{ flex: 1, minHeight: 40 }}
              onClick={() => updateItem(activeReviewItem.id, { confirmed: true, version: activeReviewItem.version || "Standard" })}
            >
              Confirm as typed
            </button>
            <button
              type="button"
              className="btn-ghost"
              style={{ minHeight: 40, color: "#f87171" }}
              onClick={() => removeItem(activeReviewItem.id)}
            >
              Remove card
            </button>
          </div>
        </section>
      )}

      {/* 5. ONE-TAP CONDITION FOR ALL + FULL CARD LIST */}
      {items.length > 0 && (
        <section style={cardStyle}>
          <h2 style={{ fontSize: "1.05rem", marginTop: 0 }}>Cards in this collection ({items.length} rows)</h2>
          <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
            A photo never decides condition. Tap once to set all raw cards, then adjust single cards below.
          </p>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
            {CONDITIONS.map((c) => (
              <button
                key={c}
                type="button"
                className="btn-secondary"
                style={{ minHeight: 40, padding: "0 10px", fontSize: 12 }}
                onClick={() => setAllConditions(c)}
              >
                All {CONDITION_LABELS[c]}
              </button>
            ))}
          </div>

          <div style={{ display: "grid", gap: 10 }}>
            {evaluation.cards.map((row) => {
              const item = row.item;
              const needsInHand = evaluation.highValueNeedsInHand.some((h) => h.id === item.id);
              return (
                <div
                  key={item.id}
                  style={{
                    padding: 10,
                    borderRadius: 10,
                    background: "var(--surface-2, #1f2430)",
                    border: `1px solid ${needsInHand || row.isDuplicate || !item.confirmed ? "#f59e0b" : "var(--border, #2a3142)"}`,
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, alignItems: "flex-start" }}>
                    <div style={{ fontSize: 14 }}>
                      <strong>{item.name || "Unidentified card"}</strong>{" "}
                      <span className="muted">{item.set || "No set"} #{item.number || "?"}</span>
                      <div className="muted" style={{ fontSize: 12 }}>
                        {item.version || "Version not confirmed"}
                        {item.firstEdition ? " · 1st Edition" : ""}
                        {row.isDuplicate ? " · ⚠ DUPLICATE" : ""}
                      </div>
                    </div>
                    <div style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <div style={{ fontWeight: 800, fontSize: 16, color: row.counted ? "#6ee7b7" : "#fbbf24" }}>
                        {formatCents(row.offerTotalCents)}
                      </div>
                      <div className="muted" style={{ fontSize: 11 }}>
                        {row.isBulk ? "Bulk" : row.counted ? `Mkt ${formatCents(row.baseMarketCents)}` : "Not counted ($0)"}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: "grid", gridTemplateColumns: "1fr 72px auto", gap: 6, marginTop: 8, alignItems: "center" }}>
                    {!item.graded ? (
                      <select
                        value={item.condition || "not_checked"}
                        onChange={(e) => updateItem(item.id, { condition: e.target.value })}
                        style={{ ...inputStyle, minHeight: 38, fontSize: 13 }}
                      >
                        {CONDITIONS.map((c) => <option key={c} value={c}>{CONDITION_LABELS[c]}</option>)}
                      </select>
                    ) : (
                      <span style={{ fontSize: 12, color: "#93c5fd" }}>
                        Slab: {item.slab?.company} {item.slab?.grade} ({item.slab?.certStatus === "manual_verified" || item.slab?.certStatus === "verified" ? "Verified ✓" : "Read, not verified"})
                      </span>
                    )}
                    <input
                      type="number"
                      min="1"
                      value={item.quantity || 1}
                      onChange={(e) => updateItem(item.id, { quantity: Math.max(1, Number.parseInt(e.target.value, 10) || 1) })}
                      style={{ ...inputStyle, minHeight: 38, fontSize: 13 }}
                      aria-label="Quantity"
                    />
                    <div style={{ display: "flex", gap: 6 }}>
                      <button
                        type="button"
                        className={item.confirmedInHand ? "btn-primary" : "btn-secondary"}
                        style={{ minHeight: 38, padding: "0 10px", fontSize: 12 }}
                        onClick={() => updateItem(item.id, { confirmedInHand: !item.confirmedInHand })}
                      >
                        {item.confirmedInHand ? "In hand ✓" : "Check in hand"}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ minHeight: 38, padding: "0 10px", fontSize: 12 }}
                        onClick={() => handleMultiSourceCheck(item)}
                      >
                        Sources
                      </button>
                      <button
                        type="button"
                        className="btn-ghost"
                        style={{ minHeight: 38, padding: "0 8px", fontSize: 12, color: "#f87171" }}
                        onClick={() => removeItem(item.id)}
                      >
                        ✕
                      </button>
                    </div>
                  </div>

                  {!row.counted && <p style={{ fontSize: 12, color: "#fbbf24", margin: "6px 0 0" }}>{row.reason}</p>}

                  {sourceCheckId === item.id && (
                    <div style={{ marginTop: 8, padding: 8, borderRadius: 6, background: "var(--surface, #181b24)", fontSize: 12 }}>
                      {sourceCheckBusy && <p style={{ margin: 0 }}>Checking price sources...</p>}
                      {!sourceCheckBusy && item.priceCheck?.sources && (
                        <>
                          <div style={{ fontWeight: 700, marginBottom: 4 }}>
                            Sources: {item.priceCheck.agreement.replace(/_/g, " ")}
                            {item.priceCheck.usableUsdCount >= 2 && item.priceCheck.gapPercent != null ? ` (${item.priceCheck.gapPercent}% gap)` : ""}
                            {item.priceCheck.selectedSource ? ` · Using lowest trusted: ${item.priceCheck.selectedSource.label}` : ""}
                          </div>
                          {item.priceCheck.sources.map((s) => (
                            <div key={s.id} style={{ display: "flex", justifyContent: "space-between", padding: "2px 0", borderBottom: "1px solid var(--border, #2a3142)" }}>
                              <span>{s.label} ({s.kind || "slot"})</span>
                              <span>{s.status === "ok" ? (s.currency === "EUR" ? formatCents(s.eurCents, "EUR") : formatCents(s.cents)) : (s.reason || "Not available")}</span>
                            </div>
                          ))}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 6. CLEAN SELLER OFFER SHEET & PRIVATE COPY */}
      {items.length > 0 && (
        <section style={cardStyle}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h2 style={{ fontSize: "1.05rem", margin: 0 }}>Seller offer sheet &amp; private record</h2>
            <button type="button" className="btn-secondary" style={{ minHeight: 40 }} onClick={() => setShowSellerSheet((v) => !v)}>
              {showSellerSheet ? "Hide preview" : "Preview seller sheet"}
            </button>
          </div>
          <p className="muted" style={{ fontSize: 12, margin: "6px 0 10px" }}>
            The seller offer sheet shows ONLY cards, conditions, total offer, and valid days — never your profit, fees, or walk-away max.
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 10 }}>
            <label style={{ fontSize: 12 }}>
              Offer amount on sheet ($, max {formatCents(evaluation.maxPayCents)})
              <input
                type="number"
                step="0.01"
                placeholder={(evaluation.startingOfferCents / 100).toFixed(2)}
                value={customSheetOffer}
                onChange={(e) => setCustomSheetOffer(e.target.value)}
                style={inputStyle}
              />
            </label>
            <label style={{ fontSize: 12 }}>
              Offer valid for (days)
              <input type="number" min="1" max="90" value={validDays} onChange={(e) => setValidDays(e.target.value)} style={inputStyle} />
            </label>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn-primary"
              style={bigBtn}
              disabled={!evaluation.offerReady}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(sellerSheet.plainText);
                  setCopyMsg("Seller offer sheet copied.");
                } catch {
                  setCopyMsg("Copy blocked — use Save .txt or Preview.");
                }
              }}
            >
              Copy seller sheet
            </button>
            <button
              type="button"
              className="btn-secondary"
              style={bigBtn}
              disabled={!evaluation.offerReady}
              onClick={() => downloadText(`offer-${sellerSheet.offeredDate}.txt`, sellerSheet.plainText)}
            >
              Save seller .txt
            </button>
            <button
              type="button"
              className="btn-secondary"
              style={bigBtn}
              disabled={!evaluation.offerReady}
              onClick={() => { setShowSellerSheet(true); setTimeout(() => window.print(), 100); }}
            >
              Print
            </button>
            <button
              type="button"
              className="btn-secondary"
              style={bigBtn}
              onClick={() => {
                const priv = buildPrivateOfferSnapshot(evaluation, { title, rules: rulesObj });
                downloadText(`private-offer-math-${sellerSheet.offeredDate}.json`, JSON.stringify(priv, null, 2), "application/json");
              }}
            >
              Save private copy (.json)
            </button>
          </div>
          {copyMsg && <p style={{ fontSize: 12, color: "#6ee7b7", marginTop: 6 }}>{copyMsg}</p>}
          {!evaluation.offerReady && (
            <p style={{ fontSize: 12, color: "#fbbf24", marginTop: 6 }}>
              Seller sheet buttons unlock once all blockers above (rules &amp; in-hand checks) are resolved.
            </p>
          )}

          {showSellerSheet && (
            <pre style={{ marginTop: 12, padding: 12, borderRadius: 8, background: "#0f131b", border: "1px solid var(--border, #2a3142)", fontSize: 12, whiteSpace: "pre-wrap", overflowX: "auto" }}>
              {sellerSheet.plainText}
            </pre>
          )}
        </section>
      )}

      {/* 7. AFTER HE BUYS: "I BOUGHT IT" -> SPREAD COST TO VAULT + PLAN VS ACTUAL */}
      {items.length > 0 && (
        <section style={cardStyle}>
          <h2 style={{ fontSize: "1.05rem", marginTop: 0 }}>After you buy: move to your Card Vault</h2>
          <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
            Nothing touches your Card Vault until you tap &quot;I bought it&quot;. Your real paid price is spread proportionally across the cards by value.
          </p>
          <div style={{ display: "grid", gridTemplateColumns: "1fr auto", gap: 8 }}>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              placeholder="What you actually paid ($)"
              value={actualPaid}
              onChange={(e) => setActualPaid(e.target.value)}
              style={inputStyle}
            />
            <button
              type="button"
              className="btn-primary"
              style={bigBtn}
              disabled={boughtBusy || toCents(actualPaid) == null}
              onClick={handleMarkBought}
            >
              {boughtBusy ? "Saving..." : "I bought it"}
            </button>
          </div>

          {boughtState && (
            <div style={{ marginTop: 12, padding: 12, borderRadius: 8, background: "#143a2c", border: "1px solid #34d399", fontSize: 13 }}>
              <strong>Purchase recorded ({formatCents(boughtState.actualPaidCents)})</strong>
              <p style={{ margin: "4px 0" }}>
                Added {boughtState.vaultSavedCount} card row(s) to your Card Vault with allocated cost basis.
                {boughtState.vaultError ? ` (${boughtState.vaultError})` : ""}
              </p>
              <details>
                <summary style={{ cursor: "pointer", fontSize: 12 }}>Allocated cost per card</summary>
                <div style={{ marginTop: 6, fontSize: 12 }}>
                  {(boughtState.allocations || []).map((a) => (
                    <div key={a.id} style={{ display: "flex", justifyContent: "space-between", padding: "3px 0" }}>
                      <span>{a.quantity}x {a.name}</span>
                      <span>Cost: <strong>{formatCents(a.allocatedTotalCents)}</strong> ({formatCents(a.allocatedPerCardCents)}/ea)</span>
                    </div>
                  ))}
                </div>
              </details>

              {/* Plan vs Actual realized sales tracker */}
              {planVsActual && (
                <div style={{ marginTop: 12, paddingTop: 10, borderTop: "1px solid #34d399" }}>
                  <strong>Plan vs Actual sales</strong>
                  <p style={{ margin: "4px 0" }}>
                    Planned profit: <strong>{formatCents(planVsActual.plannedProfitCents)}</strong> · Realized net so far: <strong>{formatCents(planVsActual.actualNetSoldCents)}</strong> · Actual profit so far: <strong>{formatCents(planVsActual.actualProfitSoFarCents)}</strong>
                  </p>
                  <form onSubmit={handleAddRealizedSale} style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, marginTop: 8 }}>
                    <input type="number" step="0.01" placeholder="Sold for ($)" value={saleGross} onChange={(e) => setSaleGross(e.target.value)} style={inputStyle} required />
                    <input type="number" step="0.01" placeholder="Fees ($)" value={saleFees} onChange={(e) => setSaleFees(e.target.value)} style={inputStyle} />
                    <input type="number" step="0.01" placeholder="Ship ($)" value={saleShip} onChange={(e) => setSaleShip(e.target.value)} style={inputStyle} />
                    <input placeholder="Card / note" value={saleNote} onChange={(e) => setSaleNote(e.target.value)} style={{ ...inputStyle, gridColumn: "1 / 3" }} />
                    <button type="submit" className="btn-secondary" style={{ minHeight: 44 }}>Log sale</button>
                  </form>
                </div>
              )}
            </div>
          )}
        </section>
      )}
    </main>
  );
}
