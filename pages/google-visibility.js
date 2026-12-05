"use client";

import { useEffect, useMemo, useState } from "react";
import { authedFetch } from "../lib/clientAuth";

// What a shopper sees on Google for each live listing. Same operator console look as Stock and
// Storefronts: deep slate, warm cream type, amber for attention, red only for real problems.
const CSS = `
.gv-root{min-height:100vh;background:#0c121c;color:#f1e9d6;font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums}
.gv-root *{box-sizing:border-box}
.gv-top{display:flex;align-items:baseline;justify-content:space-between;gap:16px;padding:20px 28px;border-bottom:1px solid #1f2a3b;flex-wrap:wrap}
.gv-top h1{margin:0;font-size:20px;font-weight:650;letter-spacing:-.01em}
.gv-top p{margin:0;color:#8e9db3;font-size:13px}
.gv-body{padding:22px 28px;display:grid;gap:20px;max-width:1080px}
.gv-tiles{display:flex;gap:6px;flex-wrap:wrap}
.gv-tile{all:unset;cursor:pointer;display:grid;gap:2px;padding:10px 14px;border-radius:10px;border:1px solid #1f2a3b;min-width:120px}
.gv-tile:hover{border-color:#33425a}
.gv-tile[aria-pressed="true"]{background:#182235;border-color:#e0a84a}
.gv-tile:focus-visible,.gv-link:focus-visible{outline:2px solid #e0a84a;outline-offset:2px}
.gv-tile b{font-size:20px;font-weight:650;line-height:1.1}
.gv-tile span{font-size:12.5px;color:#c9d2e0}
.gv-note{color:#8e9db3;font-size:12.5px;border:1px dashed #33425a;border-radius:10px;padding:10px 14px}
.gv-list{border:1px solid #1f2a3b;border-radius:12px;background:#111927;padding:4px 14px}
.gv-row{display:grid;grid-template-columns:64px 1fr 1.25fr;gap:16px;align-items:start;padding:14px 0;border-bottom:1px solid #161f2e}
.gv-row:last-child{border-bottom:0}
.gv-thumb{width:64px;height:64px;border-radius:8px;object-fit:cover;background:#151e2d;border:1px solid #1f2a3b;display:grid;place-items:center;color:#4a5a72;font-size:11px;text-align:center}
.gv-name{font-weight:600}
.gv-sub{color:#8e9db3;font-size:12.5px}
.gv-flag{display:inline-block;margin:6px 6px 0 0;padding:2px 8px;border-radius:999px;font-size:12px;background:#3a1a1a;color:#f3b4a8}
.gv-flag.ok{background:#16291f;color:#9fd8b4}
.gv-serp{border-left:2px solid #1f2a3b;padding-left:12px;display:grid;gap:6px}
.gv-serp .lbl{font-size:11px;text-transform:uppercase;letter-spacing:.06em;color:#8e9db3}
.gv-serp .t{color:#9db8ff;font-size:14px}
.gv-serp .u{color:#7fae8f;font-size:12px;word-break:break-all}
.gv-serp .s{color:#c9d2e0;font-size:12.5px}
.gv-serp .miss{color:#e0a84a;font-size:12.5px}
.gv-gimg{width:56px;height:56px;object-fit:cover;border-radius:6px;border:1px solid #1f2a3b}
.gv-link{color:#e0a84a;text-decoration:none;font-size:12.5px}
.gv-link:hover{text-decoration:underline}
@media (max-width:720px){.gv-row{grid-template-columns:56px 1fr}.gv-serp{grid-column:1/-1}}
`;

const FILTERS = [
  { id: "all", label: "Live listings", count: (s) => s.total },
  { id: "flagged", label: "Need a look", count: (s) => s.flagged },
  { id: "missing", label: "Not on Google", count: (s) => s.missing },
  { id: "search", label: "In Google Search", count: (s) => s.inSearch },
  { id: "images", label: "In Google Images", count: (s) => s.inImages },
  { id: "price", label: "Price wrong", count: (s) => s.priceWrong },
];

function matches(row, filter) {
  const g = row.google;
  if (filter === "flagged") return row.flags.length > 0;
  if (filter === "missing") return !g.web.found && !g.images.found && !(g.web.error && g.images.error);
  if (filter === "search") return g.web.found;
  if (filter === "images") return g.images.found;
  if (filter === "price") return row.flags.some((f) => f.startsWith("Google shows $"));
  return true;
}

function SearchResult({ web }) {
  if (web.error) return <div className="miss">Google Search could not be checked: {web.error}</div>;
  if (!web.found) return <div className="miss">Not in the top {web.results || 0} Google results for its own title.</div>;
  return (
    <>
      <div className="t">{web.title}</div>
      <div className="u">{web.url} · result #{web.rank}</div>
      {web.snippet ? <div className="s">{web.snippet}</div> : null}
      {web.price != null ? <div className="s">Price shown: ${web.price.toFixed(2)}</div> : null}
    </>
  );
}

function Row({ row }) {
  const g = row.google;
  return (
    <div className="gv-row">
      {row.imageUrl ? <img className="gv-thumb" src={row.imageUrl} alt="" /> : <div className="gv-thumb">no photo</div>}
      <div>
        <div className="gv-name">{row.title}</div>
        <div className="gv-sub">
          {row.site === "ebay" ? "eBay" : row.site} · {row.price != null ? `$${Number(row.price).toFixed(2)}` : "no price"} ·{" "}
          <a className="gv-link" href={row.url} target="_blank" rel="noreferrer">open listing</a>
        </div>
        <div>
          {row.flags.length ? row.flags.map((f) => <span key={f} className="gv-flag">{f}</span>) : <span className="gv-flag ok">Looks right on Google</span>}
        </div>
        <div className="gv-sub" style={{ marginTop: 6 }}>Checked {new Date(row.checkedAt).toLocaleString()}</div>
      </div>
      <div className="gv-serp">
        <span className="lbl">Google Search</span>
        <SearchResult web={g.web} />
        <span className="lbl">Google Images</span>
        {g.images.error ? <div className="miss">Could not be checked: {g.images.error}</div>
          : g.images.found ? <div style={{ display: "flex", gap: 10, alignItems: "center" }}>{g.images.image ? <img className="gv-gimg" src={g.images.image} alt="" /> : null}<span className="s">Photo shows, result #{g.images.rank}</span></div>
          : <div className="miss">Photo not in Google Images.</div>}
        <span className="lbl">Google Shopping</span>
        <div className="gv-sub">Not checked. {g.shopping.note}</div>
      </div>
    </div>
  );
}

export default function GoogleVisibilityPage() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("flagged");

  useEffect(() => {
    authedFetch("/api/google-visibility")
      .then((r) => r.json())
      .then((j) => (j.ok ? setData(j) : setError(j.error || "Could not load")))
      .catch(() => setError("Could not load the Google check"));
  }, []);

  const rows = useMemo(() => (data?.results || []).filter((r) => matches(r, filter)), [data, filter]);
  const s = data?.summary;

  return (
    <div className="gv-root">
      <style>{CSS}</style>
      <header className="gv-top">
        <h1>On Google</h1>
        <p>
          What a shopper sees when they search Google for your items.
          {data?.updatedAt ? ` Last run ${new Date(data.updatedAt).toLocaleString()}, ${data.results.length} of ${data.liveListings} live eBay listings checked so far. Runs every 3 hours.` : ""}
        </p>
      </header>
      <main className="gv-body">
        {error ? <div className="gv-note">{error}</div> : null}
        {data && !s ? <div className="gv-note">{data.note}</div> : null}
        {s ? (
          <div className="gv-tiles" role="group" aria-label="Filter">
            {FILTERS.map((f) => (
              <button key={f.id} className="gv-tile" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
                <b>{f.count(s)}</b><span>{f.label}</span>
              </button>
            ))}
          </div>
        ) : null}
        {s ? <div className="gv-note">eBay is checked now. Etsy, TikTok Shop, Whatnot and Depop come next. Google Shopping needs a Merchant Center feed before it can show your items.</div> : null}
        {s ? (
          <div className="gv-list">
            {rows.length ? rows.map((r) => <Row key={`${r.site}:${r.listingId}`} row={r} />) : <div className="gv-sub" style={{ padding: 14 }}>Nothing here.</div>}
          </div>
        ) : null}
      </main>
    </div>
  );
}
