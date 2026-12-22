import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { authedFetch, requireSession } from "../lib/clientAuth";
import { shrinkPhoto } from "../lib/shrinkPhoto";
import { formatCents, toCents } from "../lib/cardIntel/money";
import { analyzeShelfPrice, evaluateRipOrResell, evaluateGradingCheck } from "../lib/cardIntel/setIntel";

const RULES_LOCAL_KEY = "bl_card_intel_rules_v1";
const PULL_RATES_LOCAL_KEY = "bl_card_intel_pull_rates_v1";

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const value = String(reader.result || "");
      const base64 = value.includes(",") ? value.split(",")[1] : value;
      if (base64) resolve(base64);
      else reject(new Error("Could not read that photo."));
    };
    reader.onerror = () => reject(new Error("Could not read that photo."));
    reader.readAsDataURL(file);
  });
}

const VERDICT_STYLE = {
  RESELL: { bg: "#143a2c", border: "#34d399", fg: "#6ee7b7" },
  RIP: { bg: "#172554", border: "#60a5fa", fg: "#93c5fd" },
  "RIP FOR FUN ONLY": { bg: "#3d3113", border: "#f59e0b", fg: "#fcd34d" },
  PASS: { bg: "#432024", border: "#f87171", fg: "#fca5a5" },
};

const inputStyle = {
  width: "100%",
  minHeight: 46,
  padding: "0 12px",
  borderRadius: 8,
  border: "1px solid var(--border, #2a3142)",
  background: "var(--surface-2, #1f2430)",
  color: "inherit",
  fontSize: 16,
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

export default function SetIntelligencePage() {
  const [ready, setReady] = useState(false);
  const [migrationBanner, setMigrationBanner] = useState("");

  // Lookup inputs
  const [upcInput, setUpcInput] = useState("");
  const [setInput, setSetInput] = useState("");
  const [productInput, setProductInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lookup, setLookup] = useState(null);
  const [showScanner, setShowScanner] = useState(true);
  const [barcodeMsg, setBarcodeMsg] = useState("");
  const fileRef = useRef(null);
  const [savedRulesObj, setSavedRulesObj] = useState({});

  // Multi-source price check drawer per card (Part C)
  const [sourceCheckCardId, setSourceCheckCardId] = useState(null);
  const [sourceCheckResult, setSourceCheckResult] = useState(null);
  const [sourceCheckBusy, setSourceCheckBusy] = useState(false);

  // Manual PSA 9 / PSA 10 / Population entry drawer
  const [manualCard, setManualCard] = useState(null);
  const [manualKind, setManualKind] = useState("graded_10");
  const [manualAmount, setManualAmount] = useState("");
  const [manualLink, setManualLink] = useState("");
  const [manualDate, setManualDate] = useState("");
  const [manualMsg, setManualMsg] = useState("");
  const [localManualByPid, setLocalManualByPid] = useState({});
  const [gradingSaveMsg, setGradingSaveMsg] = useState("");

  // Store shelf & owner cost inputs (blank until typed — never filled-in guesses)
  const [shelfPrice, setShelfPrice] = useState("");
  const [taxRate, setTaxRate] = useState("");
  const [manualPacks, setManualPacks] = useState("");
  const [sellingFeePct, setSellingFeePct] = useState("");
  const [sealedShipping, setSealedShipping] = useState("");
  const [singleShipping, setSingleShipping] = useState("");
  const [targetProfit, setTargetProfit] = useState("");
  const [minSingleSale, setMinSingleSale] = useState("");
  const [bulkPrice, setBulkPrice] = useState("");

  // Card list expansion
  const [cardView, setCardView] = useState("top3"); // top3 | top10 | all

  // Custom pull-rate form
  const [showPullForm, setShowPullForm] = useState(false);
  const [prSourceName, setPrSourceName] = useState("");
  const [prSourceUrl, setPrSourceUrl] = useState("");
  const [prPacksCounted, setPrPacksCounted] = useState("");
  const [prDate, setPrDate] = useState("");
  const [prLines, setPrLines] = useState("");
  const [prMsg, setPrMsg] = useState("");
  const [customPullRate, setCustomPullRate] = useState(null);

  // Grading check inputs
  const [gradeCardName, setGradeCardName] = useState("");
  const [gradeRaw, setGradeRaw] = useState("");
  const [gradePsa9, setGradePsa9] = useState("");
  const [gradePsa10, setGradePsa10] = useState("");
  const [gradeFee, setGradeFee] = useState("");
  const [gradeShipTo, setGradeShipTo] = useState("");
  const [gradeShipBack, setGradeShipBack] = useState("");
  const [gradeSellFee, setGradeSellFee] = useState("");
  const [gradeFeesDate, setGradeFeesDate] = useState("");
  const [gradeProb10, setGradeProb10] = useState("");
  const [gradeProbSource, setGradeProbSource] = useState("typed");

  useEffect(() => {
    if (!requireSession()) return;
    setReady(true);
    // Load saved owner rules & grading fees (server first, local fallback)
    try {
      const saved = JSON.parse(localStorage.getItem(RULES_LOCAL_KEY) || "null");
      if (saved?.rules) { setSavedRulesObj(saved.rules); applyRules(saved.rules); }
      if (saved?.gradingFees) applyGradingFees(saved.gradingFees);
    } catch { /* ignore */ }
    authedFetch("/api/card-intel/rules")
      .then((r) => r.json())
      .then((data) => {
        if (data?.migrationRequired) setMigrationBanner(data.migrationMessage || "");
        if (data?.rules) { setSavedRulesObj(data.rules); applyRules(data.rules); }
        if (data?.gradingFees) applyGradingFees(data.gradingFees);
      })
      .catch(() => {});
  }, []);

  function applyRules(r) {
    if (r.sellingFeePct != null && r.sellingFeePct !== "") setSellingFeePct(String(r.sellingFeePct));
    if (r.shippingAndSuppliesCents != null) setSingleShipping((r.shippingAndSuppliesCents / 100).toFixed(2));
    if (r.bulkPriceCents != null) setBulkPrice((r.bulkPriceCents / 100).toFixed(2));
    if (r.bulkThresholdCents != null) setMinSingleSale((r.bulkThresholdCents / 100).toFixed(2));
  }

  function applyGradingFees(g) {
    if (g.gradingFeeCents != null) setGradeFee((g.gradingFeeCents / 100).toFixed(2));
    if (g.shippingToGraderCents != null) setGradeShipTo((g.shippingToGraderCents / 100).toFixed(2));
    if (g.shippingFromGraderCents != null) setGradeShipBack((g.shippingFromGraderCents / 100).toFixed(2));
    if (g.sellingFeePct != null) setGradeSellFee(String(g.sellingFeePct));
    if (g.feesDate) setGradeFeesDate(String(g.feesDate));
  }

  async function runLookup(payload) {
    setBusy(true);
    setError("");
    try {
      const res = await authedFetch("/api/card-intel/set-lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Lookup failed.");
      setLookup(data);
      setCustomPullRate(null);
      setSourceCheckCardId(null);
      setSourceCheckResult(null);
      if (data.match?.status === "matched") setShowScanner(false);
      if (data.migrationRequired) setMigrationBanner(data.migrationMessage || "");
      if (data.photoRead?.seen?.visiblePrice && !shelfPrice) {
        setShelfPrice(String(data.photoRead.seen.visiblePrice));
      }
      if (data.cards?.top3?.[0]) {
        const top = data.cards.top3[0];
        setGradeCardName(`${top.name} ${top.number}`);
        if (top.marketPriceCents != null) setGradeRaw((top.marketPriceCents / 100).toFixed(2));
      }
    } catch (err) {
      setError(err.message || "Could not look up that product.");
    } finally {
      setBusy(false);
    }
  }

  async function handlePhotoUpload(file) {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const shrunk = await shrinkPhoto(file);
      const imageBase64 = await fileToBase64(shrunk);
      await runLookup({ imageBase64 });
    } catch (err) {
      setError(err.message || "Could not read that photo.");
      setBusy(false);
    }
  }

  async function handleBarcodeScan() {
    setBarcodeMsg("");
    if (typeof window === "undefined" || !("BarcodeDetector" in window)) {
      setBarcodeMsg("Live camera barcode scanning is not supported in this browser. Type the UPC digits or take a photo of the barcode.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      const video = document.createElement("video");
      video.srcObject = stream;
      await video.play();
      const detector = new window.BarcodeDetector({ formats: ["upc_a", "upc_e", "ean_13", "ean_8", "code_128"] });
      let found = null;
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline && !found) {
        const codes = await detector.detect(video);
        if (codes.length && codes[0].rawValue) { found = codes[0].rawValue; break; }
        await new Promise((r) => setTimeout(r, 250));
      }
      stream.getTracks().forEach((t) => t.stop());
      if (found) {
        setUpcInput(found);
        await runLookup({ upc: found });
      } else {
        setBarcodeMsg("No barcode detected in 8 seconds. Type the UPC or snap a photo.");
      }
    } catch {
      setBarcodeMsg("Camera barcode scan unavailable. Type the UPC digits or upload a photo instead.");
    }
  }

  async function handleCheckAllSources(card) {
    setSourceCheckCardId(card.productId);
    setSourceCheckBusy(true);
    setSourceCheckResult(null);
    try {
      const res = await authedFetch("/api/card-intel/price-check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fields: {
            player: card.name,
            set: lookup?.match?.selected?.groupName || "",
            cardNumber: card.number,
            cardGame: "Pokémon",
          },
          tcgcsv: card.marketPriceCents != null
            ? { cents: card.marketPriceCents, updatedAt: card.updatedAt, productId: card.productId, conditionStated: card.conditionNote }
            : null,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Price check failed.");
      setSourceCheckResult(data.comparison);
    } catch (err) {
      setSourceCheckResult({ error: err.message });
    } finally {
      setSourceCheckBusy(false);
    }
  }

  async function handleSaveManualGraded(e) {
    e.preventDefault();
    if (!manualCard) return;
    setManualMsg("");
    try {
      const isPop = manualKind === "population";
      const grade = manualKind === "graded_9" ? "9" : manualKind === "graded_10" ? "10" : null;
      const payload = {
        cardKey: `tcgcsv:${manualCard.productId}`,
        priceKind: isPop ? "population" : "graded",
        company: "PSA",
        grade,
        price: isPop ? null : manualAmount,
        population: isPop ? Number(manualAmount) : null,
        sourceLink: manualLink,
        sourceDate: manualDate,
      };
      const res = await authedFetch("/api/card-intel/manual-prices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Could not save.");
      if (data.migrationRequired) setMigrationBanner(data.migrationMessage || "");
      const pid = String(manualCard.productId);
      setLocalManualByPid((prev) => {
        const cur = prev[pid] || {};
        const next = { ...cur };
        if (manualKind === "graded_9") next.psa9 = { cents: toCents(manualAmount), source: manualLink, updatedAt: manualDate };
        if (manualKind === "graded_10") next.psa10 = { cents: toCents(manualAmount), source: manualLink, updatedAt: manualDate };
        if (manualKind === "population") next.population = { count: Number(manualAmount), source: manualLink, updatedAt: manualDate };
        return { ...prev, [pid]: next };
      });
      setManualMsg("Saved with source link and date.");
      setManualAmount("");
    } catch (err) {
      setManualMsg(err.message);
    }
  }

  async function handleSaveGradingFees() {
    setGradingSaveMsg("");
    const gradingFees = {
      gradingFeeCents: toCents(gradeFee),
      shippingToGraderCents: toCents(gradeShipTo),
      shippingFromGraderCents: toCents(gradeShipBack),
      sellingFeePct: gradeSellFee === "" ? null : Number(gradeSellFee),
      feesDate: gradeFeesDate || null,
    };
    try {
      const savedLocal = JSON.parse(localStorage.getItem(RULES_LOCAL_KEY) || "{}");
      localStorage.setItem(RULES_LOCAL_KEY, JSON.stringify({ ...savedLocal, rules: savedRulesObj, gradingFees }));
    } catch { /* ignore */ }
    try {
      const res = await authedFetch("/api/card-intel/rules", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ rules: savedRulesObj, gradingFees }),
      });
      const data = await res.json().catch(() => ({}));
      if (data?.migrationRequired) setMigrationBanner(data.migrationMessage || "");
      setGradingSaveMsg(data?.migrationRequired ? "Saved on this device (apply DB migration for cloud sync)." : "Grading fees saved.");
    } catch {
      setGradingSaveMsg("Saved on this device.");
    }
  }

  async function handleSavePullRate(e) {
    e.preventDefault();
    setPrMsg("");
    try {
      const slotMap = new Map();
      prLines
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .forEach((line) => {
          const [rarity, rate, margin, slotLabel] = line.split(",").map((s) => s.trim());
          const sLabel = slotLabel || "Pack draw";
          const sId = sLabel.toLowerCase().replace(/[^a-z0-9]+/g, "_") || "rare_slot";
          if (!slotMap.has(sId)) slotMap.set(sId, { slotId: sId, slotLabel: sLabel, independent: true, rarities: [] });
          slotMap.get(sId).rarities.push({ rarity, ratePct: Number(rate), marginPct: margin ? Number(margin) : null });
        });
      const payload = {
        setName: lookup?.match?.selected?.groupName || setInput || "Custom Set",
        groupId: lookup?.match?.selected?.groupId ?? null,
        sourceName: prSourceName,
        sourceUrl: prSourceUrl,
        packsCounted: Number(prPacksCounted),
        updatedDate: prDate,
        slots: [...slotMap.values()],
      };
      const res = await authedFetch("/api/card-intel/pull-rates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Could not save pull rate.");
      setCustomPullRate(data.pullRate);
      try {
        const existing = JSON.parse(localStorage.getItem(PULL_RATES_LOCAL_KEY) || "{}");
        existing[data.pullRate.setKey] = data.pullRate;
        localStorage.setItem(PULL_RATES_LOCAL_KEY, JSON.stringify(existing));
      } catch { /* ignore */ }
      if (data.migrationRequired) setMigrationBanner(data.migrationMessage || "");
      setPrMsg("Pull rate saved and applied (community tested, not official).");
      setShowPullForm(false);
    } catch (err) {
      setPrMsg(err.message);
    }
  }

  const matched = lookup?.match?.status === "matched" ? lookup.match.selected : null;
  const activePullRate = customPullRate || lookup?.pullRate || null;
  const effectivePackCount = useMemo(() => {
    const m = Number(manualPacks);
    if (Number.isInteger(m) && m > 0) return m;
    return lookup?.productDetails?.packCount ?? null;
  }, [manualPacks, lookup]);

  const shelfCents = toCents(shelfPrice);
  const shelfAnalysis = useMemo(() => {
    if (!matched || shelfCents == null) return null;
    return analyzeShelfPrice({
      shelfPriceCents: shelfCents,
      taxRatePct: Number(taxRate || 0),
      packCount: effectivePackCount,
      sealedMarketPriceCents: matched.marketPriceCents,
      comparableSealed: lookup?.comparableSealed || [],
    });
  }, [matched, shelfCents, taxRate, effectivePackCount, lookup]);

  const ripOrResell = useMemo(() => {
    if (!matched || shelfCents == null) return null;
    return evaluateRipOrResell({
      shelfPriceCents: shelfCents,
      taxRatePct: Number(taxRate || 0),
      packCount: effectivePackCount,
      sealedMarketPriceCents: matched.marketPriceCents,
      sealedLowestListingCents: matched.lowestListingCents,
      sellingFeePct: Number(sellingFeePct || 0),
      sealedShippingAndSuppliesCents: toCents(sealedShipping) || 0,
      singleShippingCents: toCents(singleShipping) || 0,
      targetProfitCents: toCents(targetProfit) || 0,
      minSingleSaleCents: toCents(minSingleSale) || 0,
      bulkCardCents: toCents(bulkPrice) || 0,
      knownPromoTotalCents: lookup?.productDetails?.knownPromoTotalCents || 0,
      pullRate: activePullRate,
      cards: lookup?.cards?.checklist || [],
      sealedHistory: lookup?.sealedHistory || [],
    });
  }, [
    matched, shelfCents, taxRate, effectivePackCount, sellingFeePct, sealedShipping,
    singleShipping, targetProfit, minSingleSale, bulkPrice, activePullRate, lookup,
  ]);

  const gradingCheck = useMemo(() => {
    return evaluateGradingCheck({
      rawPriceCents: toCents(gradeRaw),
      psa9PriceCents: toCents(gradePsa9),
      psa10PriceCents: toCents(gradePsa10),
      gradingFeeCents: toCents(gradeFee),
      shippingToGraderCents: toCents(gradeShipTo),
      shippingFromGraderCents: toCents(gradeShipBack),
      sellingFeePct: gradeSellFee === "" ? null : Number(gradeSellFee),
      feesDate: gradeFeesDate,
      prob10Pct: gradeProb10 === "" ? null : Number(gradeProb10),
      gradeChanceSource: gradeProbSource,
    });
  }, [gradeRaw, gradePsa9, gradePsa10, gradeFee, gradeShipTo, gradeShipBack, gradeSellFee, gradeFeesDate, gradeProb10, gradeProbSource]);

  if (!ready) return null;

  const shownCards = cardView === "all"
    ? (lookup?.cards?.checklist || [])
    : cardView === "top10"
      ? (lookup?.cards?.top10 || [])
      : (lookup?.cards?.top3 || []);

  return (
    <main className="app-shell" style={{ maxWidth: 680, paddingBottom: 72 }}>
      <header className="topbar" style={{ flexWrap: "wrap", gap: 10 }}>
        <div>
          <h1 style={{ fontSize: "1.4rem", margin: 0 }}>Set Intelligence</h1>
          <p className="muted" style={{ fontSize: "0.82rem", margin: "2px 0 0" }}>
            Should I buy, resell, rip, or pass on this sealed product?
          </p>
        </div>
        <nav style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Link className="nav-link" href="/card-scan">Card scan</Link>
          <Link className="nav-link" href="/buy-offer">Buy offer</Link>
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

      {/* RIP OR RESELL — ALWAYS FIRST ONCE A SEALED PRODUCT IS MATCHED */}
      {matched && (
        <section style={{ ...cardStyle, borderColor: "#34d399" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 6 }}>
            <h2 style={{ fontSize: "1.2rem", margin: 0 }}>RIP OR RESELL</h2>
            <button type="button" className="btn-secondary" style={{ minHeight: 38, padding: "0 12px", fontSize: 13 }} onClick={() => setShowScanner((v) => !v)}>
              {showScanner ? "Hide scanner" : "Scan another product"}
            </button>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 10 }}>
            {lookup?.tcgdexSet?.logo && (
              <img src={lookup.tcgdexSet.logo} alt={matched.groupName} style={{ height: 28, objectFit: "contain" }} />
            )}
            <p style={{ fontSize: 13, margin: 0 }} className="muted">
              <strong>{matched.name}</strong> · {matched.groupName} · Match: <strong>{lookup.match.confidence}</strong> ({lookup.match.matchType})
              {lookup.sourceUpdatedAt ? ` · TCGCSV updated ${lookup.sourceUpdatedAt}` : ""}
              {lookup?.tcgdexSet?.cardCount?.official ? ` · ${lookup.tcgdexSet.cardCount.official} official / ${lookup.tcgdexSet.cardCount.total} total cards` : ""}
            </p>
          </div>

          {/* Shelf price + tax + costs inputs */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginBottom: 10 }}>
            <label style={{ fontSize: 13 }}>
              Store shelf price ($)
              <input type="number" inputMode="decimal" step="0.01" placeholder="e.g. 14.99" value={shelfPrice} onChange={(e) => setShelfPrice(e.target.value)} style={inputStyle} />
            </label>
            <label style={{ fontSize: 13 }}>
              Sales tax (%)
              <input type="number" inputMode="decimal" step="0.1" placeholder="e.g. 7" value={taxRate} onChange={(e) => setTaxRate(e.target.value)} style={inputStyle} />
            </label>
            <label style={{ fontSize: 13 }}>
              Selling fee (%)
              <input type="number" inputMode="decimal" step="0.1" placeholder="e.g. 13.25" value={sellingFeePct} onChange={(e) => setSellingFeePct(e.target.value)} style={inputStyle} />
            </label>
            <label style={{ fontSize: 13 }}>
              Sealed shipping + box ($)
              <input type="number" inputMode="decimal" step="0.01" placeholder="e.g. 6.00" value={sealedShipping} onChange={(e) => setSealedShipping(e.target.value)} style={inputStyle} />
            </label>
            <label style={{ fontSize: 13 }}>
              Target profit ($)
              <input type="number" inputMode="decimal" step="0.01" placeholder="e.g. 5.00" value={targetProfit} onChange={(e) => setTargetProfit(e.target.value)} style={inputStyle} />
            </label>
            <label style={{ fontSize: 13 }}>
              Packs {lookup.productDetails?.needsPackCountInput ? "(required)" : "(override)"}
              <input type="number" inputMode="numeric" min="1" placeholder={effectivePackCount ? String(effectivePackCount) : "Type pack count"} value={manualPacks} onChange={(e) => setManualPacks(e.target.value)} style={inputStyle} />
            </label>
          </div>

          <details style={{ marginBottom: 12 }}>
            <summary style={{ cursor: "pointer", fontSize: 13, color: "var(--muted, #9aa3b5)" }}>
              Rip single-card costs (min single sale, shipping per single, bulk price)
            </summary>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginTop: 8 }}>
              <label style={{ fontSize: 12 }}>
                Single ship ($)
                <input type="number" inputMode="decimal" step="0.01" placeholder="e.g. 1.25" value={singleShipping} onChange={(e) => setSingleShipping(e.target.value)} style={inputStyle} />
              </label>
              <label style={{ fontSize: 12 }}>
                Min single ($)
                <input type="number" inputMode="decimal" step="0.01" placeholder="e.g. 3.00" value={minSingleSale} onChange={(e) => setMinSingleSale(e.target.value)} style={inputStyle} />
              </label>
              <label style={{ fontSize: 12 }}>
                Bulk card ($)
                <input type="number" inputMode="decimal" step="0.01" placeholder="e.g. 0.02" value={bulkPrice} onChange={(e) => setBulkPrice(e.target.value)} style={inputStyle} />
              </label>
            </div>
          </details>

          {!ripOrResell && (
            <p style={{ fontWeight: 600 }}>Type the store shelf price above to see RESELL, RIP, RIP FOR FUN ONLY, or PASS.</p>
          )}

          {ripOrResell && (
            <>
              {/* ONE PLAIN VERDICT */}
              <div
                style={{
                  padding: 16,
                  borderRadius: 10,
                  background: VERDICT_STYLE[ripOrResell.verdict].bg,
                  border: `2px solid ${VERDICT_STYLE[ripOrResell.verdict].border}`,
                  marginBottom: 14,
                }}
              >
                <div style={{ fontSize: 24, fontWeight: 800, color: VERDICT_STYLE[ripOrResell.verdict].fg }}>
                  {ripOrResell.verdict}
                </div>
                <p style={{ margin: "6px 0 0", fontSize: 15 }}>{ripOrResell.reason}</p>
                <p style={{ margin: "6px 0 0", fontSize: 12, opacity: 0.85 }}>
                  Total out of pocket: <strong>{formatCents(ripOrResell.totalPaidCents)}</strong>
                  {shelfAnalysis?.costPerPackCents != null ? ` · ${formatCents(shelfAnalysis.costPerPackCents)}/pack` : ""}
                  {shelfAnalysis?.overUnderMarketCents != null
                    ? ` · ${shelfAnalysis.overUnderMarketCents >= 0 ? "+" : ""}${formatCents(shelfAnalysis.overUnderMarketCents)} (${shelfAnalysis.overUnderMarketPct}%) vs market`
                    : ""}
                </p>
              </div>

              {/* THREE CHOICES SIDE BY SIDE */}
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))", gap: 10 }}>
                {/* 1. RESELL SEALED */}
                <div style={{ padding: 12, borderRadius: 10, background: "var(--surface-2, #1f2430)", border: "1px solid var(--border, #2a3142)" }}>
                  <h3 style={{ margin: "0 0 8px", fontSize: 15 }}>1. Resell Sealed</h3>
                  <p style={{ fontSize: 13, margin: "4px 0" }}>
                    Market (TCGCSV): <strong>{formatCents(ripOrResell.resell.sealedMarketPriceCents)}</strong>
                  </p>
                  <p style={{ fontSize: 13, margin: "4px 0" }}>
                    Net at market: <strong>{formatCents(ripOrResell.resell.netAtMarketCents)}</strong>
                  </p>
                  <p style={{ fontSize: 13, margin: "4px 0" }}>
                    Profit at market: <strong>{formatCents(ripOrResell.resell.profitAtMarketCents)}</strong>
                  </p>
                  <p style={{ fontSize: 13, margin: "4px 0" }}>
                    Lowest listing: <strong>{formatCents(ripOrResell.resell.sealedLowestListingCents)}</strong>
                    {ripOrResell.resell.profitAtLowestCents != null ? ` (profit ${formatCents(ripOrResell.resell.profitAtLowestCents)})` : ""}
                  </p>
                  <p style={{ fontSize: 13, margin: "8px 0 0", color: "#6ee7b7" }}>
                    Highest store price for target profit: <strong>{formatCents(ripOrResell.resell.maxStorePriceCents)}</strong>
                  </p>
                </div>

                {/* 2. RIP IT */}
                <div style={{ padding: 12, borderRadius: 10, background: "var(--surface-2, #1f2430)", border: "1px solid var(--border, #2a3142)" }}>
                  <h3 style={{ margin: "0 0 8px", fontSize: 15 }}>2. Rip It</h3>
                  {!ripOrResell.rip.available ? (
                    <>
                      <p style={{ fontSize: 13, color: "#fbbf24" }}>{ripOrResell.rip.reason}</p>
                      <button type="button" className="btn-secondary" style={{ marginTop: 8, width: "100%", minHeight: 40 }} onClick={() => setShowPullForm(true)}>
                        Add sourced pull rates
                      </button>
                    </>
                  ) : (
                    <>
                      <p style={{ fontSize: 13, margin: "4px 0" }}>
                        Average after costs: <strong>{formatCents(ripOrResell.rip.expectedValueProductCents)}</strong> ({formatCents(ripOrResell.rip.expectedValuePerPackCents)}/pack)
                      </p>
                      <p style={{ fontSize: 12, margin: "4px 0" }} className="muted">
                        95% pull-rate range: {formatCents(ripOrResell.rip.expectedValueRangeCents.low)} – {formatCents(ripOrResell.rip.expectedValueRangeCents.high)}
                      </p>
                      <p style={{ fontSize: 13, margin: "4px 0" }}>
                        Most common result: <strong>{formatCents(ripOrResell.rip.simulation.mostCommonBucketCents[0])} – {formatCents(ripOrResell.rip.simulation.mostCommonBucketCents[1])}</strong>
                      </p>
                      <p style={{ fontSize: 12, margin: "4px 0" }}>
                        Low (10%): {formatCents(ripOrResell.rip.simulation.lowResultCents)} · Middle (50%): {formatCents(ripOrResell.rip.simulation.middleResultCents)} · High (90%): {formatCents(ripOrResell.rip.simulation.highResultCents)}
                      </p>
                      <p style={{ fontSize: 12, margin: "4px 0" }}>
                        Chance to pull a card worth more than paid: <strong>{ripOrResell.rip.simulation.chancePullOverPaidPct}%</strong> (analytical chase chance: {ripOrResell.rip.chanceAtLeastOneChasePct}%)
                      </p>
                      <p style={{ fontSize: 12, margin: "4px 0" }}>
                        Chance to get back under half: <strong>{ripOrResell.rip.simulation.chanceLessThanHalfBackPct}%</strong>
                      </p>
                      <p style={{ fontSize: 12, margin: "4px 0" }}>
                        Chance to come out ahead: <strong>{ripOrResell.rip.simulation.chanceComeOutAheadPct}%</strong>
                      </p>
                      <p style={{ fontSize: 11, margin: "6px 0 0", color: "#fbbf24" }}>
                        Community tested ({ripOrResell.rip.pullRateMeta.packsCountedNote}, {ripOrResell.rip.pullRateMeta.updatedDate}) — not official.
                      </p>
                    </>
                  )}
                </div>

                {/* 3. KEEP SEALED */}
                <div style={{ padding: 12, borderRadius: 10, background: "var(--surface-2, #1f2430)", border: "1px solid var(--border, #2a3142)" }}>
                  <h3 style={{ margin: "0 0 8px", fontSize: 15 }}>3. Keep Sealed</h3>
                  {ripOrResell.keepSealed.hasHistory ? (
                    <>
                      <p style={{ fontSize: 13, margin: "4px 0" }}>
                        Recorded snapshots: <strong>{ripOrResell.keepSealed.points.length}</strong> ({ripOrResell.keepSealed.firstDate} to {ripOrResell.keepSealed.latestDate})
                      </p>
                      {ripOrResell.keepSealed.changeCents != null && (
                        <p style={{ fontSize: 13, margin: "4px 0" }}>
                          Observed change: <strong>{formatCents(ripOrResell.keepSealed.changeCents)}</strong>
                        </p>
                      )}
                    </>
                  ) : (
                    <p style={{ fontSize: 13, margin: "4px 0" }}>No saved price history yet.</p>
                  )}
                  <p style={{ fontSize: 12, margin: "6px 0 0" }} className="muted">
                    {ripOrResell.keepSealed.note}
                  </p>
                </div>
              </div>

              {ripOrResell.rip.available && (
                <details style={{ marginTop: 12 }}>
                  <summary style={{ cursor: "pointer", fontSize: 13 }}>
                    Pull odds by rarity &amp; what expected value leaves out
                  </summary>
                  <div style={{ marginTop: 8, fontSize: 13 }}>
                    {ripOrResell.rip.rarityBreakdown.map((r) => (
                      <div key={`${r.slotId}-${r.rarity}`} style={{ display: "flex", justifyContent: "space-between", padding: "4px 0", borderBottom: "1px solid var(--border, #2a3142)" }}>
                        <span>{r.rarity} ({r.ratePct}% ± {r.marginPct}%)</span>
                        <span>{r.chanceInProductPct}% in {effectivePackCount}p · EV {formatCents(r.evPerProductCents)}</span>
                      </div>
                    ))}
                    <p style={{ fontSize: 12, marginTop: 8 }}>
                      Source: <a href={ripOrResell.rip.pullRateMeta.sourceUrl} target="_blank" rel="noreferrer">{ripOrResell.rip.pullRateMeta.sourceName}</a>
                    </p>
                    <ul style={{ margin: "6px 0 0", paddingLeft: 18, fontSize: 12 }}>
                      {ripOrResell.rip.whatEvLeavesOut.map((item) => <li key={item}>{item}</li>)}
                    </ul>
                  </div>
                </details>
              )}
            </>
          )}
        </section>
      )}

      {/* SCAN OR SEARCH SEALED PRODUCT */}
      {(!matched || showScanner) && (
        <section style={cardStyle}>
          <h2 style={{ fontSize: "1.05rem", marginTop: 0 }}>Scan or search sealed product</h2>
          <div style={{ display: "grid", gap: 10 }}>
            <button
              type="button"
              className="btn-primary"
              style={{ ...bigBtn, width: "100%" }}
              disabled={busy}
              onClick={() => fileRef.current?.click()}
            >
              {busy ? "Reading product..." : "Take or choose photo (box, blister, or store screen)"}
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/*"
              style={{ display: "none" }}
              onChange={(e) => { handlePhotoUpload(e.target.files?.[0]); e.target.value = ""; }}
            />
            <div style={{ display: "grid", gridTemplateColumns: "1fr auto auto", gap: 8 }}>
              <input
                type="text"
                inputMode="numeric"
                placeholder="UPC barcode (exact match)"
                value={upcInput}
                onChange={(e) => setUpcInput(e.target.value)}
                style={inputStyle}
              />
              <button
                type="button"
                className="btn-secondary"
                style={bigBtn}
                disabled={busy}
                onClick={handleBarcodeScan}
              >
                Scan barcode
              </button>
              <button
                type="button"
                className="btn-secondary"
                style={bigBtn}
                disabled={busy || !upcInput.trim()}
                onClick={() => runLookup({ upc: upcInput.trim() })}
              >
                Match UPC
              </button>
            </div>
            {barcodeMsg && <p className="muted" style={{ fontSize: 12, margin: 0 }}>{barcodeMsg}</p>}
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <input
                type="text"
                placeholder="Set name (e.g. Chaos Rising)"
                value={setInput}
                onChange={(e) => setSetInput(e.target.value)}
                style={inputStyle}
              />
              <input
                type="text"
                placeholder="Product (e.g. 3-Pack Blister)"
                value={productInput}
                onChange={(e) => setProductInput(e.target.value)}
                style={inputStyle}
              />
            </div>
            <button
              type="button"
              className="btn-secondary"
              style={{ ...bigBtn, width: "100%" }}
              disabled={busy || (!setInput.trim() && !productInput.trim())}
              onClick={() => runLookup({ setName: setInput.trim(), productQuery: productInput.trim() })}
            >
              Find sealed product
            </button>
          </div>

          {error && <p role="alert" style={{ color: "#f87171", marginTop: 10, fontSize: 14 }}>{error}</p>}

          {lookup?.photoRead?.seen && (
            <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
              Photo read: {lookup.photoRead.seen.productName || lookup.photoRead.seen.setName || "partial read"}
              {lookup.photoRead.seen.isPhotoOfScreen ? " · Screen photo detected" : ""}
              {lookup.photoRead.seen.duplicateThumbnailsCollapsed ? " · Multiple thumbnails counted as ONE product" : ""}
              {lookup.photoRead.seen.glareOrCutoffNotes ? ` · ${lookup.photoRead.seen.glareOrCutoffNotes}` : ""}
            </p>
          )}

          {/* Ambiguous set picker */}
          {lookup?.match?.status === "needs_pick_set" && (
            <div style={{ marginTop: 12 }}>
              <p style={{ fontWeight: 700, marginBottom: 8 }}>{lookup.match.message}</p>
              <div style={{ display: "grid", gap: 8 }}>
                {(lookup.match.setChoices || []).map((s) => (
                  <button
                    key={s.groupId}
                    type="button"
                    className="btn-secondary"
                    style={{ ...bigBtn, textAlign: "left" }}
                    onClick={() => runLookup({ groupId: s.groupId, productQuery: productInput.trim() || lookup?.photoRead?.seen?.productName || "" })}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Ambiguous sealed product picker */}
          {lookup?.match?.status === "needs_pick" && (
            <div style={{ marginTop: 12 }}>
              <p style={{ fontWeight: 700, marginBottom: 8 }}>{lookup.match.message}</p>
              <div style={{ display: "grid", gap: 8 }}>
                {(lookup.match.choices || []).map((c) => (
                  <button
                    key={c.productId}
                    type="button"
                    className="btn-secondary"
                    style={{ ...bigBtn, textAlign: "left", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}
                    onClick={() => runLookup({ groupId: c.groupId, productId: c.productId })}
                  >
                    <span>{c.name}</span>
                    <span style={{ fontWeight: 700, whiteSpace: "nowrap" }}>
                      {c.marketPriceCents != null ? formatCents(c.marketPriceCents) : "No price"}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {lookup?.match?.status === "no_match" && (
            <p style={{ color: "#fbbf24", marginTop: 10 }}>{lookup.match.message}</p>
          )}
        </section>
      )}

      {matched && (
        <>
          {/* PRODUCT DETAILS, PACK COST COMPARISONS & PROMOS */}
          <section style={cardStyle}>
            <h2 style={{ fontSize: "1.05rem", marginTop: 0 }}>Product details &amp; pack comparisons</h2>
            <p style={{ fontSize: 14, margin: "4px 0" }}>
              Type: <strong>{lookup.productDetails?.productType}</strong> · Packs: <strong>{effectivePackCount ?? "Unknown"}</strong>{" "}
              <span className="muted" style={{ fontSize: 12 }}>({lookup.productDetails?.packCountSource})</span>
            </p>
            {lookup.productDetails?.isMultiSet && (
              <p style={{ color: "#fbbf24", fontSize: 13, margin: "6px 0" }}>{lookup.productDetails.multiSetNote}</p>
            )}
            {lookup.productDetails?.promoCards?.length > 0 && (
              <div style={{ marginTop: 10, padding: 10, borderRadius: 8, background: "var(--surface-2, #1f2430)" }}>
                <strong>Promo cards (kept separate — never counted as pack pulls):</strong>
                {lookup.productDetails.promoCards.map((p) => (
                  <p key={p.name} style={{ fontSize: 13, margin: "4px 0" }}>
                    {p.name}: {p.addedToValue ? formatCents(p.exactPriceCents) : "Price not available ($0 added)"} — <span className="muted">{p.note}</span>
                  </p>
                ))}
              </div>
            )}

            {shelfAnalysis?.comparisons?.length > 0 && (
              <div style={{ marginTop: 12 }}>
                <strong style={{ fontSize: 13 }}>What the same {effectivePackCount} pack(s) cost in other sealed items of this set:</strong>
                {shelfAnalysis.comparisons.slice(0, 6).map((c) => (
                  <div key={c.name} style={{ display: "flex", justifyContent: "space-between", fontSize: 13, padding: "5px 0", borderBottom: "1px solid var(--border, #2a3142)" }}>
                    <span>{c.name} ({c.packCount}p @ {formatCents(c.marketPriceCents)})</span>
                    <span><strong>{formatCents(c.costPerPackCents)}/pack</strong>{c.samePacksCostCents != null ? ` · ${formatCents(c.samePacksCostCents)} for ${effectivePackCount}p` : ""}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* TOP 3 / TOP 10 / FULL CHECKLIST */}
          <section style={cardStyle}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <h2 style={{ fontSize: "1.05rem", margin: 0 }}>
                Top chase cards ({lookup.cards?.totalCards || 0} in set)
              </h2>
              <div style={{ display: "flex", gap: 6 }}>
                {[["top3", "Top 3"], ["top10", "Top 10"], ["all", "Full list"]].map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    className={cardView === k ? "btn-primary" : "btn-secondary"}
                    style={{ minHeight: 38, padding: "0 10px", fontSize: 13 }}
                    onClick={() => setCardView(k)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
            <p style={{ fontSize: 12, color: "#fbbf24", margin: "8px 0" }}>
              Reminder: Most packs do not have a chase card. Best normal English version shown; TCGCSV does not state condition.
            </p>
            <div style={{ display: "grid", gap: 10 }}>
              {shownCards.map((c) => {
                const loc = localManualByPid[String(c.productId)] || {};
                const psa9Cents = loc.psa9?.cents ?? c.psa9.cents;
                const psa10Cents = loc.psa10?.cents ?? c.psa10.cents;
                const popCount = loc.population?.count ?? c.population.count;
                return (
                  <div key={c.productId} style={{ padding: 10, borderRadius: 8, background: "var(--surface-2, #1f2430)" }}>
                    <div style={{ display: "grid", gridTemplateColumns: "72px 1fr", gap: 10 }}>
                      {c.imageUrl ? (
                        <img src={c.imageUrl} alt={c.name} style={{ width: 72, borderRadius: 6 }} loading="lazy" />
                      ) : (
                        <div style={{ width: 72, height: 100, background: "#111", borderRadius: 6 }} />
                      )}
                      <div style={{ fontSize: 13 }}>
                        <div style={{ fontWeight: 700 }}>{c.name} #{c.number}</div>
                        <div className="muted" style={{ fontSize: 12 }}>{c.rarity} · Version: {c.version}</div>
                        <div style={{ marginTop: 4 }}>
                          TCGplayer market: <strong>{c.marketPriceCents != null ? formatCents(c.marketPriceCents) : "Not available"}</strong>
                          {c.updatedAt ? <span className="muted" style={{ fontSize: 11 }}> ({c.updatedAt})</span> : null}
                        </div>
                        <div className="muted" style={{ fontSize: 11 }}>{c.conditionNote}</div>
                        <div style={{ fontSize: 12, marginTop: 4 }}>
                          PSA 9: {psa9Cents != null ? formatCents(psa9Cents) : "Not available"} · PSA 10: {psa10Cents != null ? formatCents(psa10Cents) : "Not available"} · Pop: {popCount ?? "Not available"}
                        </div>
                        <div className="muted" style={{ fontSize: 11 }}>{c.soldPrices.label} · {c.chaseWarning}</div>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                          <button
                            type="button"
                            className="btn-secondary"
                            style={{ minHeight: 34, padding: "0 10px", fontSize: 12 }}
                            onClick={() => {
                              setGradeCardName(`${c.name} #${c.number}`);
                              if (c.marketPriceCents != null) setGradeRaw((c.marketPriceCents / 100).toFixed(2));
                              if (psa9Cents != null) setGradePsa9((psa9Cents / 100).toFixed(2));
                              if (psa10Cents != null) setGradePsa10((psa10Cents / 100).toFixed(2));
                            }}
                          >
                            Grading check
                          </button>
                          <button
                            type="button"
                            className="btn-secondary"
                            style={{ minHeight: 34, padding: "0 10px", fontSize: 12 }}
                            onClick={() => { setManualCard(c); setManualMsg(""); }}
                          >
                            Type PSA / Pop
                          </button>
                          <button
                            type="button"
                            className="btn-secondary"
                            style={{ minHeight: 34, padding: "0 10px", fontSize: 12 }}
                            onClick={() => handleCheckAllSources(c)}
                          >
                            Check all sources
                          </button>
                        </div>
                      </div>
                    </div>
                    {sourceCheckCardId === c.productId && (
                      <div style={{ marginTop: 8, padding: 8, borderRadius: 6, background: "var(--surface, #181b24)", fontSize: 12 }}>
                        {sourceCheckBusy && <p style={{ margin: 0 }}>Checking connected price sources...</p>}
                        {!sourceCheckBusy && sourceCheckResult?.error && <p style={{ margin: 0, color: "#f87171" }}>{sourceCheckResult.error}</p>}
                        {!sourceCheckBusy && sourceCheckResult?.sources && (
                          <>
                            <div style={{ fontWeight: 700, marginBottom: 4 }}>
                              Multi-source check: {sourceCheckResult.agreement.replace(/_/g, " ")}
                              {sourceCheckResult.gapPercent != null && sourceCheckResult.usableUsdCount >= 2 ? ` (${sourceCheckResult.gapPercent}% gap)` : ""}
                            </div>
                            {sourceCheckResult.sources.map((s) => (
                              <div key={s.id} style={{ display: "flex", justifyContent: "space-between", padding: "3px 0", borderBottom: "1px solid var(--border, #2a3142)" }}>
                                <span>{s.label} ({s.kind || "slot"})</span>
                                <span>
                                  {s.status === "ok"
                                    ? (s.currency === "EUR" ? formatCents(s.eurCents, "EUR") : formatCents(s.cents, "USD"))
                                    : (s.reason || "Not available")}
                                </span>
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

            {manualCard && (
              <form onSubmit={handleSaveManualGraded} style={{ marginTop: 12, padding: 12, borderRadius: 8, background: "var(--surface-2, #1f2430)", display: "grid", gap: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <strong style={{ fontSize: 13 }}>Add sourced PSA 9 / PSA 10 / Pop for {manualCard.name} #{manualCard.number}</strong>
                  <button type="button" className="btn-ghost" onClick={() => setManualCard(null)}>Close</button>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <select value={manualKind} onChange={(e) => setManualKind(e.target.value)} style={inputStyle}>
                    <option value="graded_10">PSA 10 price ($)</option>
                    <option value="graded_9">PSA 9 price ($)</option>
                    <option value="population">PSA population (count)</option>
                  </select>
                  <input type="number" step={manualKind === "population" ? "1" : "0.01"} min="0" placeholder={manualKind === "population" ? "Pop count" : "Price ($)"} value={manualAmount} onChange={(e) => setManualAmount(e.target.value)} style={inputStyle} required />
                </div>
                <input type="url" placeholder="Source link (required, https://...)" value={manualLink} onChange={(e) => setManualLink(e.target.value)} style={inputStyle} required />
                <input type="date" value={manualDate} onChange={(e) => setManualDate(e.target.value)} style={inputStyle} required />
                <button type="submit" className="btn-primary" style={bigBtn}>Save typed number</button>
                {manualMsg && <p style={{ fontSize: 12, margin: 0, color: "#6ee7b7" }}>{manualMsg}</p>}
              </form>
            )}
          </section>
        </>
      )}

      {/* ADD SOURCED PULL RATE DRAWER */}
      <section style={cardStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2 style={{ fontSize: "1.05rem", margin: 0 }}>Pull rates (community tested)</h2>
          <button type="button" className="btn-secondary" style={{ minHeight: 40 }} onClick={() => setShowPullForm((v) => !v)}>
            {showPullForm ? "Close" : "Add / update pull rate"}
          </button>
        </div>
        {prMsg && <p style={{ fontSize: 13, marginTop: 8, color: "#6ee7b7" }}>{prMsg}</p>}
        {showPullForm && (
          <form onSubmit={handleSavePullRate} style={{ display: "grid", gap: 8, marginTop: 10 }}>
            <input placeholder="Source name (e.g. TCGplayer Infinite)" value={prSourceName} onChange={(e) => setPrSourceName(e.target.value)} style={inputStyle} required />
            <input type="url" placeholder="Source URL (https://...)" value={prSourceUrl} onChange={(e) => setPrSourceUrl(e.target.value)} style={inputStyle} required />
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              <input type="number" min="1" placeholder="Packs counted (e.g. 3500)" value={prPacksCounted} onChange={(e) => setPrPacksCounted(e.target.value)} style={inputStyle} required />
              <input type="date" value={prDate} onChange={(e) => setPrDate(e.target.value)} style={inputStyle} required />
            </div>
            <textarea
              rows={4}
              placeholder={"One rarity per line: Rarity, Rate%, +/-Margin%, Slot (optional)\nDouble Rare, 20.97, 1.34, Rare slot\nSpecial Illustration Rare, 1.23, 0.36, Second Reverse Holo slot"}
              value={prLines}
              onChange={(e) => setPrLines(e.target.value)}
              style={{ ...inputStyle, minHeight: 96, padding: 10 }}
              required
            />
            <button type="submit" className="btn-primary" style={bigBtn}>Save sourced pull rate</button>
          </form>
        )}
      </section>

      {/* GRADING CHECK FOR ONE CARD */}
      <section style={cardStyle}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
          <h2 style={{ fontSize: "1.05rem", margin: 0 }}>Grading check (one card)</h2>
          <button type="button" className="btn-secondary" style={{ minHeight: 38, padding: "0 12px", fontSize: 13 }} onClick={handleSaveGradingFees}>
            Save grading fees
          </button>
        </div>
        {gradingSaveMsg && <p style={{ fontSize: 12, color: "#6ee7b7", margin: "4px 0 8px" }}>{gradingSaveMsg}</p>}
        <p className="muted" style={{ fontSize: 12, marginTop: 0 }}>
          Enter real numbers only. Missing numbers = no answer. Fees are typed by you with a date.
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
          <label style={{ fontSize: 12, gridColumn: "1 / -1" }}>
            Card name
            <input placeholder="Card name & number" value={gradeCardName} onChange={(e) => setGradeCardName(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ fontSize: 12 }}>
            Raw now ($)
            <input type="number" step="0.01" placeholder="Blank" value={gradeRaw} onChange={(e) => setGradeRaw(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ fontSize: 12 }}>
            PSA 9 ($)
            <input type="number" step="0.01" placeholder="Blank" value={gradePsa9} onChange={(e) => setGradePsa9(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ fontSize: 12 }}>
            PSA 10 ($)
            <input type="number" step="0.01" placeholder="Blank" value={gradePsa10} onChange={(e) => setGradePsa10(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ fontSize: 12 }}>
            Grading fee ($)
            <input type="number" step="0.01" placeholder="e.g. 25.00" value={gradeFee} onChange={(e) => setGradeFee(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ fontSize: 12 }}>
            Shipping to grader ($)
            <input type="number" step="0.01" placeholder="e.g. 12.00" value={gradeShipTo} onChange={(e) => setGradeShipTo(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ fontSize: 12 }}>
            Return shipping ($)
            <input type="number" step="0.01" placeholder="e.g. 15.00" value={gradeShipBack} onChange={(e) => setGradeShipBack(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ fontSize: 12 }}>
            Selling fee (%)
            <input type="number" step="0.1" placeholder="e.g. 13.25" value={gradeSellFee} onChange={(e) => setGradeSellFee(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ fontSize: 12 }}>
            Fee date
            <input type="date" value={gradeFeesDate} onChange={(e) => setGradeFeesDate(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ fontSize: 12 }}>
            Chance of PSA 10 (%)
            <input type="number" step="0.1" placeholder="Optional" value={gradeProb10} onChange={(e) => setGradeProb10(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ fontSize: 12 }}>
            Chance source
            <select value={gradeProbSource} onChange={(e) => setGradeProbSource(e.target.value)} style={inputStyle}>
              <option value="typed">Your estimate</option>
              <option value="population">PSA population (not your card&apos;s chance)</option>
            </select>
          </label>
        </div>

        <div style={{ marginTop: 12, padding: 12, borderRadius: 8, background: "var(--surface-2, #1f2430)", fontSize: 13 }}>
          {gradingCheck.status === "incomplete" ? (
            <p style={{ margin: 0 }} className="muted">{gradingCheck.message}</p>
          ) : (
            <>
              <p style={{ margin: "3px 0" }}>
                Left selling raw: <strong>{formatCents(gradingCheck.netRawCents)}</strong> · Left as PSA 9: <strong>{formatCents(gradingCheck.netPsa9Cents)}</strong> · Left as PSA 10: <strong>{formatCents(gradingCheck.netPsa10Cents)}</strong>
              </p>
              <p style={{ margin: "6px 0", fontWeight: 700 }}>{gradingCheck.breakEvenNote}</p>
              {gradingCheck.expectedGradedNetCents != null && (
                <p style={{ margin: "4px 0" }}>
                  Expected net graded: <strong>{formatCents(gradingCheck.expectedGradedNetCents)}</strong> ({gradingCheck.expectedGainOverRawCents >= 0 ? "+" : ""}{formatCents(gradingCheck.expectedGainOverRawCents)} vs raw)
                </p>
              )}
              {gradingCheck.populationWarning && (
                <p style={{ margin: "6px 0 0", color: "#fbbf24", fontSize: 12 }}>{gradingCheck.populationWarning}</p>
              )}
            </>
          )}
        </div>
      </section>
    </main>
  );
}
