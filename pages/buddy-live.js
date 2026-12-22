import Head from "next/head";
import BuddyPricing, { WeeklyProfit } from "../components/BuddyPricing";
import BuddyReconnect from "../components/BuddyReconnect";
import BuddyAds from "../components/BuddyAds";
import BuddyNeedsJosh from "../components/BuddyNeedsJosh";
import BuddyMessages from "../components/BuddyMessages";
import BuddyIssues from "../components/BuddyIssues";
import BuddyOffers from "../components/BuddyOffers";
import { useEffect, useRef, useState } from "react";
import { authedFetch } from "../lib/clientAuth";
import BuddyBuyerReplies from "../components/BuddyBuyerReplies";
import BuddyBrowser from "../components/BuddyBrowser";
import BuddyBuilders from "../components/BuddyBuilders";
import BuddyBuilderApproval from "../components/BuddyBuilderApproval";
import { useRouter } from "next/router";
import BuddyPageLinks from "../components/BuddyPageLinks";
import { previousPage, safePath } from "../lib/buddy/pageTrail";

export default function BuddyLive() {
  const router = useRouter();
  const [messages, setMessages] = useState([]),
    [text, setText] = useState(""),
    [alerts, setAlerts] = useState([]),
    [whatNeedsMe, setWhatNeedsMe] = useState([]),
    [morningRun, setMorningRun] = useState(null),
    [syncReport, setSyncReport] = useState(null),
    [morningActionStatus, setMorningActionStatus] = useState({}),
    [repeatDraftStatus, setRepeatDraftStatus] = useState({}),
    [pending, setPending] = useState([]),
    [error, setError] = useState("");
  const [offers, setOffers] = useState([]),
    [offersBusy, setOffersBusy] = useState(false),
    [offersError, setOffersError] = useState(""),
    [offerConfirm, setOfferConfirm] = useState(null),
    [offerBusy, setOfferBusy] = useState("");
  const [listingDrafts, setListingDrafts] = useState([]);
  const seen = useRef(new Set());
  async function refresh() {
    try {
      const r = await authedFetch("/api/buddy/live-alerts");
      const j = await r.json();
      if (!j.ok) return;
      setWhatNeedsMe(Array.isArray(j.whatNeedsMe) ? j.whatNeedsMe : []);
      setMorningRun(j.morningRun || null);
      setSyncReport(j.syncReport || null);
      setListingDrafts(j.listingDrafts || []);
      const fresh = (j.alerts || []).filter((a) => !seen.current.has(a.id));
      fresh.forEach((a) => seen.current.add(a.id));
      if (fresh.length) {
        try {
          const C = window.AudioContext || window.webkitAudioContext;
          if (C) {
            const c = new C(),
              o = c.createOscillator(),
              g = c.createGain();
            o.connect(g);
            g.connect(c.destination);
            o.frequency.value = 740;
            g.gain.value = 0.06;
            o.start();
            o.stop(c.currentTime + 0.18);
          }
        } catch {}
        if ("Notification" in window && Notification.permission === "granted")
          fresh.forEach((a) => new Notification("BossListers · " + a.type, { body: a.text }));
      }
      setAlerts((old) => [...fresh, ...old].slice(0, 100));
    } catch {
      setError("Alerts could not refresh. Check your connection.");
    }
  }
  useEffect(() => {
    refresh();
    loadOffers();
    const id = setInterval(refresh, 60000);
    return () => clearInterval(id);
  }, []);
  async function confirmAction(card) {
    setPending((old) => old.map((x) => (x.id === card.id ? { ...x, state: "working" } : x)));
    try {
      const r = await authedFetch("/api/buddy/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: card.action }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || j.message || "That action did not complete.");
      if (
        card.action.type === "open_listing_photo" &&
        /^https:\/\/www\.ebay\.com\/itm\/\d{6,20}$/.test(j.navigate || "")
      ) {
        window.location.assign(j.navigate);
        return;
      }
      setPending((old) =>
        old.map((x) => (x.id === card.id ? { ...x, state: "done", result: j.message || "Confirmed." } : x)),
      );
      setMessages((old) => [...old, { role: "buddy", text: j.message || "Confirmed." }]);
    } catch (e) {
      setPending((old) =>
        old.map((x) => (x.id === card.id ? { ...x, state: "failed", result: e.message } : x)),
      );
    }
  }
  async function loadOffers() {
    setOffersBusy(true);
    setOffersError("");
    try {
      const r = await authedFetch("/api/channels/ebay/best-offers");
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || "Could not read open Best Offers.");
      setOffers(j.offers || []);
      if (j.truncated) setOffersError(`Showing the first ${j.offers.length} of ${j.total} open offers.`);
    } catch (e) {
      setOffersError(e.message || "Best Offers could not refresh.");
    } finally {
      setOffersBusy(false);
    }
  }
  async function copyRepeatBuyerDraft(item, key) {
    try {
      await navigator.clipboard.writeText(item.message);
      setRepeatDraftStatus((old) => ({ ...old, [key]: "Draft copied. Nothing was sent." }));
    } catch {
      setRepeatDraftStatus((old) => ({
        ...old,
        [key]: "Clipboard access was blocked. Select and copy the draft text above.",
      }));
    }
  }
  async function markRepeatBuyerOptOut(item, key) {
    setRepeatDraftStatus((old) => ({ ...old, [key]: "Saving opt-out…" }));
    try {
      const r = await authedFetch("/api/buddy/repeat-buyer-preference", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ buyerKeyHash: item.buyerKeyHash, optedOut: true }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || "Could not save the opt-out.");
      setRepeatDraftStatus((old) => ({
        ...old,
        [key]: "Opted out. Future Morning Runs will skip this buyer.",
      }));
    } catch (e) {
      setRepeatDraftStatus((old) => ({
        ...old,
        [key]: `Could not save opt-out: ${e.message || "try again"}`,
      }));
    }
  }
  async function approveMorningAction(item, key) {
    setMorningActionStatus((old) => ({ ...old, [key]: "working" }));
    try {
      const r = await authedFetch("/api/buddy/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: item.action }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || j.message || "That approval did not complete.");
      setMorningActionStatus((old) => ({ ...old, [key]: j.message || "Completed." }));
      await refresh();
    } catch (e) {
      setMorningActionStatus((old) => ({ ...old, [key]: `Could not complete: ${e.message || "try again"}` }));
    }
  }
  async function confirmOffer() {
    if (!offerConfirm) return;
    const current = offerConfirm;
    setOfferBusy(current.bestOfferId);
    try {
      const r = await authedFetch("/api/channels/ebay/best-offers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          bestOfferId: current.bestOfferId,
          itemId: current.itemId,
          action: current.action,
          counterPrice: current.counterPrice,
          confirmed: true,
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.ok) throw new Error(j.error || "eBay could not apply that decision.");
      setOfferConfirm(null);
      await loadOffers();
    } catch (e) {
      setOffersError(e.message || "eBay could not apply that decision.");
    } finally {
      setOfferBusy("");
    }
  }
  async function send(e) {
    e.preventDefault();
    const q = text.trim();
    if (!q) return;
    const next = [...messages, { role: "user", text: q }];
    setMessages(next);
    setText("");
    setError("");
    try {
      const r = await authedFetch("/api/buddy/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: next, page: "/buddy-live", previousPage: previousPage("/buddy-live"), preferLocal: true }),
      });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error);
      setMessages([...next, { role: "buddy", text: j.reply, builderApproval: j.builderApproval || null, links: j.links || null }]);
      // Set only when Josh clearly asked to go somewhere.
      if (safePath(j.navigate)) router.push(j.navigate);
      if (j.actions?.length)
        setPending((old) => [
          ...old,
          ...j.actions.map((action, i) => ({ id: `action-${Date.now()}-${i}`, action, state: "ask" })),
        ]);
    } catch (e) {
      setError(e.message || "Buddy could not answer.");
    }
  }
  const money = (value) =>
    value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value))
      ? `$${Number(value).toFixed(2)}`
      : "Unavailable";
  return (
    <main
      style={{
        maxWidth: 760,
        margin: "auto",
        padding: 20,
        fontFamily: "system-ui",
        color: "#f4f0e8",
        background: "#101827",
        minHeight: "100vh",
      }}
    >
      <Head><title>Buddy</title><meta name="apple-mobile-web-app-capable" content="yes" /><meta name="apple-mobile-web-app-title" content="Buddy" /></Head>
      <h1>Buddy Live</h1>
      <p>Keep this page open. Alerts refresh every minute.</p>
      {syncReport?.line && (
        <p role="status" style={{ padding: "8px 12px", background: "#172334", border: "1px solid #354052", borderRadius: 8 }}>
          {syncReport.line}
        </p>
      )}
      <p><a href="/buddy-memory" style={{ color: "#ffca76" }}>Buddy’s Memory →</a></p>
      <button
        onClick={() => {
          if ("Notification" in window) Notification.requestPermission();
        }}
      >
        Turn on browser notifications
      </button>
      <BuddyReconnect cards={whatNeedsMe} />
      <BuddyBrowser />
      <BuddyBuilders />
      <section aria-label="eBay Best Offers" style={{ marginTop: 24 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <h2>eBay Best Offers</h2>
          <button onClick={loadOffers} disabled={offersBusy}>
            {offersBusy ? "Refreshing…" : "Refresh offers"}
          </button>
        </div>
        <p>
          Open offers from your connected eBay account. No decision is sent until you choose an action and
          then tap yes.
        </p>
        {offersError && <p role="alert">{offersError}</p>}
        {offersBusy && !offers.length && <p>Reading open offers and sold comps…</p>}
        {!offersBusy && !offersError && !offers.length && <p>No open Best Offers found.</p>}
        {offers.map((offer) => (
          <article
            key={offer.bestOfferId}
            style={{ marginTop: 12, padding: 14, border: "1px solid #354052", borderRadius: 10 }}
          >
            <h3 style={{ margin: "0 0 8px" }}>{offer.title}</h3>
            <p style={{ margin: "4px 0" }}>
              Buyer offer: <b>{money(offer.price)}</b> · Qty {offer.quantity} · {offer.buyer}
            </p>
            <p style={{ margin: "4px 0" }}>
              Current list price: {money(offer.listPrice)} · Your item cost: {money(offer.itemCost)}
            </p>
            <p style={{ margin: "4px 0" }}>
              Sold comps:{" "}
              {offer.soldComps
                ? `${offer.soldComps.count} verified · median ${money(offer.soldComps.median)} (range ${money(offer.soldComps.low)}–${money(offer.soldComps.high)})`
                : "Unavailable — no counter suggestion from comps."}
            </p>
            <p style={{ margin: "4px 0" }}>
              Suggested counter:{" "}
              <b>{offer.suggestedCounter == null ? "Unavailable" : money(offer.suggestedCounter)}</b>
            </p>
            <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 10 }}>
              <button
                onClick={() =>
                  setOfferConfirm({ bestOfferId: offer.bestOfferId, itemId: offer.itemId, action: "accept" })
                }
              >
                Accept
              </button>
              <button
                onClick={() =>
                  setOfferConfirm({ bestOfferId: offer.bestOfferId, itemId: offer.itemId, action: "decline" })
                }
              >
                Decline
              </button>
              <label>
                Counter amount{" "}
                <input
                  aria-label={`Counter amount for ${offer.title}`}
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={offer.counterInput ?? offer.suggestedCounter ?? ""}
                  onChange={(e) =>
                    setOffers((old) =>
                      old.map((x) =>
                        x.bestOfferId === offer.bestOfferId ? { ...x, counterInput: e.target.value } : x,
                      ),
                    )
                  }
                  style={{ width: 120, padding: 6 }}
                />
              </label>
              <button
                disabled={!Number(offer.counterInput ?? offer.suggestedCounter)}
                onClick={() =>
                  setOfferConfirm({
                    bestOfferId: offer.bestOfferId,
                    itemId: offer.itemId,
                    action: "counter",
                    counterPrice: offer.counterInput ?? offer.suggestedCounter,
                  })
                }
              >
                Counter
              </button>
            </div>
            {offerConfirm?.bestOfferId === offer.bestOfferId && (
              <div style={{ marginTop: 12, padding: 10, border: "1px solid #d6a441", borderRadius: 8 }}>
                <b>Confirm this eBay decision</b>
                <p>
                  {offerConfirm.action === "counter"
                    ? `Send a counter-offer of ${money(offerConfirm.counterPrice)}?`
                    : offerConfirm.action === "accept"
                      ? `Accept the buyer’s offer of ${money(offer.price)}?`
                      : `Decline the buyer’s offer of ${money(offer.price)}?`}
                </p>
                <button disabled={offerBusy === offer.bestOfferId} onClick={confirmOffer}>
                  {offerBusy === offer.bestOfferId ? "Sending…" : `Yes, ${offerConfirm.action} this offer`}
                </button>
                <button onClick={() => setOfferConfirm(null)} style={{ marginLeft: 8 }}>
                  No, cancel
                </button>
              </div>
            )}
          </article>
        ))}
      </section>
      <BuddyNeedsJosh />
      <BuddyPricing />
      <BuddyAds />
      <BuddyMessages />
      <BuddyIssues />
      <BuddyOffers />
      {!!listingDrafts.length && (
        <details style={{ padding: 14 }}>
          <summary>Approved listing drafts ({listingDrafts.length})</summary>
          {listingDrafts.map(({ product_id, marketplace, run_date, draft }) => (
            <article key={`${product_id}-${marketplace}`}>
              <h4>
                {marketplace} · {draft.sku} · {draft.title} · {money(draft.price)}
              </h4>
              <p>
                Saved {run_date}. {draft.manual} Recheck stock and price before posting.
              </p>
              <p style={{ whiteSpace: "pre-wrap" }}>{draft.description}</p>
              <a href={draft.image} style={{ color: "#f3c969" }}>
                Listing photo
              </a>
            </article>
          ))}
        </details>
      )}
      <section
        aria-label="Morning Run summary"
        style={{ marginTop: 20, padding: 14, border: "1px solid #55b894", borderRadius: 10 }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <h2 style={{ marginTop: 0 }}>Morning Run</h2>
          <button onClick={refresh}>Refresh summary</button>
        </div>
        {morningRun?.report?.steps?.length ? (
          <>
            <p>
              {morningRun.run_date} · {morningRun.report.summary?.done || 0} done ·{" "}
              {morningRun.report.summary?.failed || 0} failed · {morningRun.report.summary?.needsYou || 0}{" "}
              need you
            </p>
            {Array.isArray(morningRun.report.warnings) && morningRun.report.warnings.length > 0 && (
              <section aria-label="eBay deadline and scan warnings" style={{ margin: "8px 0", padding: 10, border: "1px solid #a8763a", borderRadius: 8, background: "#241c11" }}>
                <b>eBay deadlines &amp; scans</b>
                {morningRun.report.warnings.map((w, i) => (
                  <p key={`${w.key || w.id || "warning"}-${i}`} style={{ margin: "6px 0" }}>
                    <b>{w.label}</b>
                    <br />
                    {w.text}{" "}
                    {w.url && (
                      <a href={w.url} style={{ color: "#f3c969" }}>
                        Open in Seller Hub →
                      </a>
                    )}
                  </p>
                ))}
              </section>
            )}
            {morningRun.report.morningMessage && (
              <article style={{ padding: 12, background: "#172334", borderRadius: 8 }}>
                <b>Buddy’s morning message</b>
                <p>
                  {typeof morningRun.report.morningMessage === "string"
                    ? morningRun.report.morningMessage
                    : JSON.stringify(morningRun.report.morningMessage)}
                </p>
              </article>
            )}
            <WeeklyProfit
              report={morningRun.report.steps.find((step) => step.id === "weekly_profit")?.weeklyProfit}
            />
            <h3>Done</h3>
            {morningRun.report.steps
              .filter((step) => step.status === "done")
              .map((step) => (
                <p key={step.id} style={{ margin: "7px 0" }}>
                  <b>{step.id.replaceAll("_", " ")}</b> — {step.detail || "Completed."}
                </p>
              ))}
            {morningRun.report.steps.some((step) => step.status === "skipped") && (
              <>
                <h3>Skipped</h3>
                {morningRun.report.steps
                  .filter((step) => step.status === "skipped")
                  .map((step) => (
                    <p key={step.id}>
                      {step.id.replaceAll("_", " ")} — {step.detail}
                    </p>
                  ))}
              </>
            )}
            <h3>Failed</h3>
            {morningRun.report.steps.filter((step) => step.status === "failed").length ? (
              morningRun.report.steps
                .filter((step) => step.status === "failed")
                .map((step) => (
                  <p key={step.id} style={{ margin: "7px 0" }}>
                    <b>{step.id.replaceAll("_", " ")}</b> — {step.detail || step.error || "Failed."} (retried
                    once)
                  </p>
                ))
            ) : (
              <p>No failed steps.</p>
            )}
            <h3>Needs you</h3>
            {morningRun.report.approvals?.length ? (
              morningRun.report.approvals.map((item, i) => (
                <article
                  key={`${item.step}-${i}`}
                  style={{ padding: "10px 0", borderTop: "1px solid #354052" }}
                >
                  <b>{item.title || item.summary || "Review this item"}</b>
                  <p>{item.summary}</p>
                  {item.draft && item.action?.source === "cross_gap" && (
                    <details>
                      <summary>
                        Preview {item.action.platforms[0]} listing · {money(item.draft.price)}
                      </summary>
                      <img alt="Listing" width="140" src={item.draft.image} />
                      <h4>{item.draft.title}</h4>
                      <p>{item.draft.description}</p>
                      <p>
                        {item.draft.condition} · {item.draft.quantity} available
                      </p>
                    </details>
                  )}
                  {item.type === "new_listing_content" ? (
                    <>
                      <p>
                        <b>{item.productTitle}</b> · newly listed{" "}
                        {item.listedAt ? new Date(item.listedAt).toLocaleString() : ""}
                      </p>
                      <p>
                        <b>Listing photo</b>
                      </p>
                      {item.photo && (
                        <img
                          src={item.photo}
                          alt={`${item.productTitle || "New listing"} photo`}
                          loading="lazy"
                          style={{
                            display: "block",
                            width: "100%",
                            maxWidth: 320,
                            aspectRatio: "4 / 3",
                            objectFit: "cover",
                            borderRadius: 8,
                            background: "#172334",
                          }}
                        />
                      )}
                      <p>
                        <b>Pinterest pin draft</b>
                      </p>
                      <p style={{ whiteSpace: "pre-wrap" }}>{item.content?.pinterest?.description}</p>
                      <a
                        href={item.content?.pinterest?.link}
                        target="_blank"
                        rel="noreferrer"
                        style={{ color: "#f3c969" }}
                      >
                        Preview product page →
                      </a>
                      <p>
                        <b>Facebook caption</b>
                      </p>
                      <p style={{ whiteSpace: "pre-wrap" }}>{item.content?.facebookInstagram?.facebook}</p>
                      <p>
                        <b>Instagram caption</b>
                      </p>
                      <p style={{ whiteSpace: "pre-wrap" }}>{item.content?.facebookInstagram?.instagram}</p>
                      <button
                        disabled={
                          morningActionStatus[`${item.step}-${i}`] === "working" ||
                          Boolean(morningActionStatus[`${item.step}-${i}`])
                        }
                        onClick={() => approveMorningAction(item, `${item.step}-${i}`)}
                        style={{
                          color: "#f3c969",
                          padding: "8px 12px",
                          border: "1px solid #d6a441",
                          borderRadius: 8,
                        }}
                      >
                        Yes — Post to Pinterest, Facebook & Instagram
                      </button>
                      {morningActionStatus[`${item.step}-${i}`] && (
                        <p role="status">{morningActionStatus[`${item.step}-${i}`]}</p>
                      )}
                    </>
                  ) : item.type === "repeat_buyer_draft" ? (
                    <>
                      {" "}
                      <p>
                        <b>{item.buyerLabel}</b> · {item.orderCount} orders · {item.marketplace} ·{" "}
                        {item.productTitle}
                        {item.matchedOn?.length ? ` · matched on ${item.matchedOn.join(", ")}` : ""}
                      </p>
                      <p
                        style={{
                          whiteSpace: "pre-wrap",
                          padding: 10,
                          background: "#172334",
                          borderRadius: 8,
                        }}
                      >
                        {item.message}
                      </p>
                      <p>
                        Copy-only: this app’s platform adapters support replies to existing conversations, not
                        starting promotional messages. Check current platform rules and buyer consent before
                        sending.
                      </p>
                      <button
                        onClick={() => copyRepeatBuyerDraft(item, `${item.step}-${i}`)}
                        style={{
                          color: "#f3c969",
                          padding: "8px 12px",
                          border: "1px solid #d6a441",
                          borderRadius: 8,
                        }}
                      >
                        Yes — copy draft
                      </button>
                      <button
                        onClick={() => markRepeatBuyerOptOut(item, `${item.step}-${i}`)}
                        style={{ marginLeft: 8 }}
                      >
                        Mark buyer opted out
                      </button>
                      {repeatDraftStatus[`${item.step}-${i}`] && (
                        <p role="status">{repeatDraftStatus[`${item.step}-${i}`]}</p>
                      )}
                    </>
                  ) : item.action ? (
                    <>
                      <button
                        disabled={
                          morningActionStatus[`${item.step}-${i}`] === "working" ||
                          Boolean(morningActionStatus[`${item.step}-${i}`])
                        }
                        onClick={() => approveMorningAction(item, `${item.step}-${i}`)}
                        style={{
                          color: "#f3c969",
                          padding: "8px 12px",
                          border: "1px solid #d6a441",
                          borderRadius: 8,
                        }}
                      >
                        {item.draft?.manual
                          ? "Yes — save draft only"
                          : item.action.type === "set_price"
                            ? "Yes — change saved price"
                            : "Yes — post live"}
                      </button>
                      {morningActionStatus[`${item.step}-${i}`] && (
                        <p role="status">{morningActionStatus[`${item.step}-${i}`]}</p>
                      )}
                    </>
                  ) : (
                    <a
                      href={item.href || "/buddy-live"}
                      style={{
                        color: "#f3c969",
                        display: "inline-block",
                        padding: "8px 12px",
                        border: "1px solid #d6a441",
                        borderRadius: 8,
                      }}
                    >
                      Review now →
                    </a>
                  )}
                </article>
              ))
            ) : (
              <p>Nothing is waiting for your approval.</p>
            )}
          </>
        ) : (
          <p>
            No completed Morning Run summary yet. The scheduled job runs at 6:00 a.m. in the configured local
            timezone.
          </p>
        )}
      </section>
      <section aria-label="Buddy chat" style={{ marginTop: 20 }}>
        {messages.map((m, i) => (
          <div key={i} style={{ marginBottom: 10 }}>
            <p><b>{m.role === "user" ? "You" : "Buddy"}:</b> {m.text}</p>
            <BuddyPageLinks links={m.links} />
            {m.builderApproval && <BuddyBuilderApproval approval={m.builderApproval} />}
          </div>
        ))}
        <form onSubmit={send} style={{ display: "flex", gap: 8 }}>
          <input
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Ask Buddy"
            style={{ flex: 1, minHeight: 48, padding: 12 }}
          />
          <button style={{ minHeight: 48 }}>Send</button>
        </form>
        {error && <p role="alert">{error}</p>}
        {pending.map((card) => (
          <article
            key={card.id}
            style={{ marginTop: 12, padding: 12, border: "1px solid #d6a441", borderRadius: 8 }}
          >
            <b>Needs your yes</b>
            <p>{card.action.summary}</p>
            {card.state === "ask" && (
              <>
                <button onClick={() => confirmAction(card)}>Confirm this action</button>
                <button
                  onClick={() => setPending((old) => old.filter((x) => x.id !== card.id))}
                  style={{ marginLeft: 8 }}
                >
                  Not now
                </button>
              </>
            )}
            {card.state === "working" && <p>Working…</p>}
            {card.result && <p role="status">{card.result}</p>}
          </article>
        ))}
      </section>
      <BuddyBuyerReplies />
      <h2>Alerts</h2>
      {alerts.length ? (
        alerts.map((a) => (
          <article key={a.id} style={{ padding: 12, borderBottom: "1px solid #354052" }}>
            <b>{a.type}</b> · {a.text}
            {a.type === "connection" && (
              <a href="#reconnect" style={{ color: "#f3c969" }}>
                {" "}
                View current status →
              </a>
            )}
            {a.type === "sold" && a.orderId && (
              <div>
                <button
                  onClick={() =>
                    setText(
                      `A real sale just came in for order ${a.orderId}. Use short_suggestion to find a similar active item and offer a private Short draft.`,
                    )
                  }
                >
                  Offer a Short for a similar item
                </button>
              </div>
            )}
          </article>
        ))
      ) : (
        <p>No new alerts yet.</p>
      )}
    </main>
  );
}
