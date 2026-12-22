import { useEffect, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

export default function BuddyAds() {
  const [data, setData] = useState(null),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState("");
  async function refresh() {
    try {
      const result = await (await authedFetch("/api/buddy/ads")).json();
      if (result.ok) setData(result);
      else setMessage(result.error);
    } catch {
      setMessage("Could not load ads.");
    }
  }
  useEffect(() => {
    refresh();
  }, []);
  async function decide(body) {
    setBusy(true);
    try {
      const free = body.action === "influencer";
      const payload = free ? body : { action: { type: "ads_decision", decision: body.action, id: body.id } };
      const j = await (
        await authedFetch(free ? "/api/buddy/ads" : "/api/buddy/confirm", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        })
      ).json();
      setMessage(j.url || j.error || `Campaign ${j.status}.`);
      await refresh();
    } catch {
      setMessage("Decision unconfirmed. Refresh before trying again.");
    } finally {
      setBusy(false);
    }
  }
  const ads = data?.ads;
  return (
    <section
      id="ads"
      aria-label="Ads"
      style={{
        marginTop: 20,
        border: "1px solid #55b894",
        padding: 16,
        borderRadius: 10,
        overflowWrap: "anywhere",
      }}
    >
      <button style={{ float: "right" }} onClick={refresh}>
        Refresh
      </button>
      <h2>Ads · {ads?.pendingProposals.length ?? 0} waiting</h2>
      <p role="status">{message}</p>
      {ads && (
        <>
          <p>
            ${ads.spend} spent · {ads.clicks} clicks · {ads.sales} sales · ${ads.profit} profit
          </p>
          {ads.pendingProposals.map(({ id, plan: p }) => (
            <article key={id}>
              <h3>
                {p.item.title} · {p.platform}
              </h3>
              <strong>
                ${p.budget} today until 23:59 UTC · estimated profit ${p.expectedReturn}
              </strong>
              <p>{p.reason}</p>
              <details>
                <summary>Dry run · A/B previews and tracked links</summary>
                {p.ads.map((a) => (
                  <p key={a.ref}>
                    <img width="90" alt="Listing" src={a.image} /> <a href={a.url}>{a.headline}</a> —{" "}
                    {a.caption}
                  </p>
                ))}
              </details>
              {(!data.live || p.preview.missing.length > 0) && (
                <p>Launch disabled. {p.preview.missing.join(", ")}</p>
              )}
              <button
                disabled={busy || !data.live || !!p.preview.missing.length}
                onClick={() => decide({ id, action: "approve" })}
              >
                Yes — spend ${p.budget}
              </button>{" "}
              <button disabled={busy} onClick={() => decide({ id, action: "decline" })}>
                Decline
              </button>
            </article>
          ))}
          <details>
            <summary>Campaign history</summary>
            {ads.campaigns
              .slice()
              .reverse()
              .map((c) => (
                <p key={c.id}>
                  {c.day} · {c.plan.item.title} · {c.status} · {c.reason} {c.lesson}
                </p>
              ))}
          </details>
          <details>
            <summary>Sellable catalog & referral links ({data.catalog.length})</summary>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                decide({ action: "influencer", ...Object.fromEntries(new FormData(e.currentTarget)) });
              }}
            >
              <select name="sku" aria-label="Offer" style={{ maxWidth: "100%" }}>
                {data.catalog.map((i) => (
                  <option key={i.sku} disabled={!i.url} value={i.sku}>
                    {i.title} · {i.kind} · {i.margin == null ? "cost or fees missing" : `$${i.margin} margin`}
                  </option>
                ))}
              </select>
              <input required name="name" placeholder="Influencer handle" pattern="[a-zA-Z0-9_\-]+" />
              <button disabled={busy}>Create free link</button>
            </form>
          </details>
        </>
      )}
    </section>
  );
}
