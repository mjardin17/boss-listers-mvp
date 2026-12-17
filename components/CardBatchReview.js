// One photo in, every Pokémon card in it out: cropped, looked up, and waiting for the owner.
// The price box is blank until the owner types a number or taps the suggestion. No button here posts.
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { authedFetch, requireSession } from "../lib/clientAuth";
import CardReviewRow from "./CardReviewRow";
import css from "./CardBatch.module.css";

const LONGEST_SIDE = 4000; // sharp enough to read the small print on nine cards at once
const IDENTIFY_AT_ONCE = 6;
const VIEWS = [
  { id: "review", label: "Needs review", keep: (card) => card.needsReview },
  { id: "vault", label: "In the vault", keep: (card) => !card.needsReview && !card.fields.scan.forSale },
  { id: "sale", label: "For sale drafts", keep: (card) => card.fields.scan.forSale },
];
const RETRY = new Set(["reader_failed", "catalog_down"]); // the service was down; nothing is wrong with the photo
const EMPTY = {
  review: "Nothing is waiting. Scan a photo and its cards land here.",
  vault: "Cards you have checked and are keeping show here.",
  sale: "Cards you mark for sale show here with a draft for each site.",
};

async function photoToBase64(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, LONGEST_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL("image/jpeg", 0.92).split(",")[1];
}

async function call(path, options) {
  const res = await authedFetch(path, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) throw new Error(body.error || "That did not work. Try again.");
  return body;
}

const merge = (cards, changed) => {
  const byId = new Map(changed.map((card) => [card.id, card]));
  const known = new Set(cards.map((card) => card.id));
  return [...changed.filter((card) => !known.has(card.id)), ...cards.map((card) => byId.get(card.id) || card)];
};

export default function CardBatchReview() {
  const [cards, setCards] = useState(null);
  const [mode, setMode] = useState("batch");
  const [view, setView] = useState("review");
  const [progress, setProgress] = useState("");
  const [error, setError] = useState("");
  const [lastScan, setLastScan] = useState(null);
  const [working, setWorking] = useState([]);
  const fileInput = useRef(null);

  const load = useCallback(async () => {
    try {
      setCards((await call("/api/card-batch")).cards);
      setError("");
    } catch (problem) {
      setCards((current) => current || []);
      setError(problem.message);
    }
  }, []);

  useEffect(() => {
    if (requireSession()) load();
  }, [load]);

  const identify = useCallback(async (ids) => {
    setWorking((now) => [...now, ...ids]);
    try {
      const { cards: done } = await call("/api/card-batch/identify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ cardIds: ids }) });
      setCards((now) => merge(now || [], done));
    } finally {
      setWorking((now) => now.filter((id) => !ids.includes(id)));
    }
  }, []);

  async function identifyAgain(id) {
    setError("");
    try { await identify([id]); } catch (problem) { setError(problem.message); }
  }

  async function identifyAll(ids) {
    for (let i = 0; i < ids.length; i += IDENTIFY_AT_ONCE) {
      setProgress(`Reading cards ${i + 1} to ${Math.min(i + IDENTIFY_AT_ONCE, ids.length)} of ${ids.length}`);
      await identify(ids.slice(i, i + IDENTIFY_AT_ONCE));
    }
  }

  async function readBlanks() {
    setError("");
    try { await identifyAll(unread); } catch (problem) { setError(problem.message); } finally { setProgress(""); }
  }

  async function scan(file) {
    if (!file) return;
    setError("");
    setLastScan(null);
    setView("review");
    try {
      setProgress(mode === "single" ? "Finding the card" : "Finding every card in the photo");
      const imageBase64 = await photoToBase64(file).catch(() => { throw new Error("That photo could not be opened. Use a JPEG, PNG or WebP."); });
      const result = await call("/api/card-batch", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ imageBase64, mode }) });
      setCards((now) => merge(now || [], result.cards));
      setLastScan(result);
      const ids = result.cards.map((card) => card.id);
      await identifyAll(ids);
    } catch (problem) {
      setError(problem.message);
    } finally {
      setProgress("");
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function change(id, patch) {
    const { card } = await call(`/api/card-batch/${encodeURIComponent(id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
    setCards((now) => merge(now || [], [card]));
  }

  const all = cards || [];
  const shown = all.filter(VIEWS.find((item) => item.id === view).keep);
  const unread = all.filter((card) => card.needsReview && (card.fields.scan.state === "found" || card.fields.scan.flags.some((flag) => RETRY.has(flag.code)))).map((card) => card.id);
  const overlay = lastScan?.cards[0]?.overlayUrl;

  return (
    <section className={css.screen} aria-labelledby="card-batch-title">
      <header className={css.head}>
        <div>
          <h2 id="card-batch-title" className={css.title}>Pokémon card scan</h2>
          <p className={css.note}>Lay the cards flat with a finger-width gap. Every card is saved to your vault.</p>
        </div>
        <div className={css.scanBar}>
          <div className={css.segments} role="group" aria-label="Cards in the photo">
            <button type="button" aria-pressed={mode === "batch"} onClick={() => setMode("batch")}>Many cards</button>
            <button type="button" aria-pressed={mode === "single"} onClick={() => setMode("single")}>One card</button>
          </div>
          <label className={css.primary} data-busy={progress ? "" : undefined}>
            <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,image/*" disabled={Boolean(progress)} onChange={(event) => scan(event.target.files?.[0])} />
            {progress ? "Scanning" : "Choose photo"}
          </label>
          <Link href="/set-intelligence" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", minHeight: 44, padding: "0 0.9rem", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface-2)", color: "inherit", fontWeight: 700, textDecoration: "none", whiteSpace: "nowrap" }}>
            SET INTELLIGENCE
          </Link>
          <Link href="/buy-offer" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", minHeight: 44, padding: "0 0.9rem", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface-2)", color: "inherit", fontWeight: 700, textDecoration: "none", whiteSpace: "nowrap" }}>
            BUY OFFER
          </Link>
          <Link href="/card-brain" style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", minHeight: 44, padding: "0 0.9rem", borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface-2)", color: "inherit", fontWeight: 700, textDecoration: "none", whiteSpace: "nowrap" }}>
            CARD BRAIN
          </Link>
        </div>
      </header>

      <p className={css.progress} role="status">{progress}</p>
      {error && (
        <p className={css.error} role="alert">{error} <button type="button" onClick={load}>Reload cards</button></p>
      )}

      {lastScan && (
        <div className={css.scanResult}>
          {overlay && <img src={overlay} alt="Your photo with an outline around each card found" />}
          <div>
            <strong>{lastScan.found} {lastScan.found === 1 ? "card" : "cards"} found and saved</strong>
            {lastScan.missed > 0 && <p className={css.warn}>The photo looks like it has {lastScan.counted} cards, so {lastScan.missed} may be missing. Spread them apart and scan those again.</p>}
            {lastScan.countError && <p className={css.note}>The free reader was busy, so the count was not double-checked. Count the outlines yourself.</p>}
          </div>
        </div>
      )}

      <nav className={css.tabs} aria-label="Scanned cards">
        {VIEWS.map((item) => (
          <button key={item.id} type="button" aria-current={view === item.id ? "true" : undefined} onClick={() => setView(item.id)}>
            {item.label} <span>{cards ? all.filter(item.keep).length : ""}</span>
          </button>
        ))}
      </nav>

      {view === "review" && unread.length > 0 && !progress && (
        <p className={css.unread}>{unread.length === 1 ? "1 card has" : `${unread.length} cards have`} not been read yet. <button type="button" onClick={readBlanks}>Read {unread.length === 1 ? "it" : "them"} now</button></p>
      )}
      {cards === null && <p className={css.empty}>Loading your scanned cards</p>}
      {cards !== null && !shown.length && <p className={css.empty}>{EMPTY[view]}</p>}
      <ul className={css.list}>
        {shown.map((card) => (
          <CardReviewRow key={card.id} card={card} busy={working.includes(card.id)} onChange={change} onIdentify={identifyAgain} />
        ))}
      </ul>
    </section>
  );
}
