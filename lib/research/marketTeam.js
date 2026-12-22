// lib/research/marketTeam.js
// Paper research team for one plain-English market question. Three analysts read free, live, no-key data and
// return numbers that each carry their source link. The report shows what the data says, the points on each side
// and what is unknown. It never says buy, sell or hold, never trades, never touches a wallet, never spends money.
const DAY = 86400000;
const CG = "https://api.coingecko.com/api/v3";
const STOP = new Set(["is", "a", "an", "the", "this", "that", "coin", "token", "crypto", "buy", "sell", "hold", "right", "now", "should", "i", "what", "whats", "what's",
  "about", "going", "on", "with", "price", "of", "for", "today", "good", "time", "to", "it", "me", "tell", "how", "doing", "worth", "invest", "in", "my", "and", "or"]);

/** Words in the question that could name a coin. */
function coinWords(question) {
  return String(question || "").toLowerCase().replace(/[^a-z0-9$ -]/g, " ").split(/\s+/).map((w) => w.replace(/^\$/, ""))
    .filter((w) => w.length >= 2 && !STOP.has(w));
}

async function getJson(fetchImpl, url) {
  const r = await fetchImpl(url, { headers: { accept: "application/json", "user-agent": "BossListers research" } });
  if (!r.ok) throw new Error(`${new URL(url).hostname} answered ${r.status}`);
  return r.json();
}

/** Picks the best-ranked coin whose name or symbol matches a word in the question. */
async function findCoin(question, fetchImpl) {
  const words = coinWords(question);
  if (!words.length) return null;
  const hits = [];
  for (const w of words.slice(0, 4)) {
    const url = `${CG}/search?query=${encodeURIComponent(w)}`;
    const j = await getJson(fetchImpl, url);
    for (const c of j.coins || []) {
      if (c.symbol.toLowerCase() === w || c.id === w || c.name.toLowerCase() === w) hits.push({ ...c, url });
    }
  }
  hits.sort((a, b) => (a.market_cap_rank || 1e9) - (b.market_cap_rank || 1e9));
  return hits[0] || null;
}

const pct = (a, b) => (Number.isFinite(a) && Number.isFinite(b) && b ? Math.round(((a - b) / b) * 10000) / 100 : null);
const avg = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

/** Quant + risk numbers from a daily price series [[ms, price], ...]. Pure: no network. */
function seriesStats(prices, volumes) {
  const p = prices.map((x) => x[1]).filter(Number.isFinite);
  if (p.length < 31) return null;
  const last = p[p.length - 1];
  const back = (d) => p[Math.max(0, p.length - 1 - d)];
  const rets = p.slice(1).map((x, i) => Math.log(x / p[i]));
  const mean = avg(rets);
  const sd = Math.sqrt(avg(rets.map((r) => (r - mean) ** 2)));
  let peak = p[0], maxDd = 0;
  for (const x of p) { peak = Math.max(peak, x); maxDd = Math.min(maxDd, (x - peak) / peak); }
  const v = (volumes || []).map((x) => x[1]).filter(Number.isFinite);
  return {
    price: last,
    change7d: pct(last, back(7)), change30d: pct(last, back(30)), change90d: pct(last, p[0]),
    avg20: avg(p.slice(-20)), avg50: p.length >= 50 ? avg(p.slice(-50)) : null,
    dailySwingPct: Math.round(sd * 10000) / 100,
    yearlySwingPct: Math.round(sd * Math.sqrt(365) * 10000) / 100,
    maxDrop90dPct: Math.round(maxDd * 10000) / 100,
    fromPeak90dPct: pct(last, Math.max(...p)),
    volume7dVs30d: v.length >= 30 ? Math.round((avg(v.slice(-7)) / avg(v.slice(-30))) * 100) / 100 : null,
  };
}

const n = (value, unit, source, label) => ({ label, value, unit, source });

async function runMarketTeam(question, { fetchImpl = fetch, now = Date.now() } = {}) {
  const coin = await findCoin(question, fetchImpl);
  if (!coin) return { ok: false, error: "I could not tell which coin the question is about. Name it, for example: what is going on with solana?" };
  const chartUrl = `${CG}/coins/${coin.id}/market_chart?vs_currency=usd&days=90&interval=daily`;
  const infoUrl = `${CG}/coins/${coin.id}?localization=false&tickers=false&community_data=false&developer_data=false`;
  const globalUrl = `${CG}/global`;
  const btcUrl = `${CG}/coins/bitcoin/market_chart?vs_currency=usd&days=90&interval=daily`;
  const [chart, info, global, btc] = await Promise.all([getJson(fetchImpl, chartUrl), getJson(fetchImpl, infoUrl), getJson(fetchImpl, globalUrl),
    coin.id === "bitcoin" ? null : getJson(fetchImpl, btcUrl)]);
  const s = seriesStats(chart.prices || [], chart.total_volumes || []);
  if (!s) return { ok: false, error: "Not enough price history was returned for this coin." };
  const md = info.market_data || {};
  const g = global.data || {};
  const b = btc ? seriesStats(btc.prices || [], btc.total_volumes || []) : s;
  const page = `https://www.coingecko.com/en/coins/${coin.id}`;

  const quant = [
    n(s.price, "USD", chartUrl, "Price now"),
    n(s.change7d, "%", chartUrl, "Change, 7 days"), n(s.change30d, "%", chartUrl, "Change, 30 days"), n(s.change90d, "%", chartUrl, "Change, 90 days"),
    n(s.avg20, "USD", chartUrl, "20-day average price"), n(s.avg50, "USD", chartUrl, "50-day average price"),
    n(s.volume7dVs30d, "x", chartUrl, "Trading volume, last 7 days vs 30-day average"),
  ];
  const risk = [
    n(s.dailySwingPct, "%", chartUrl, "Typical daily swing"), n(s.yearlySwingPct, "%", chartUrl, "Yearly swing (volatility)"),
    n(s.maxDrop90dPct, "%", chartUrl, "Biggest drop from a high, 90 days"), n(s.fromPeak90dPct, "%", chartUrl, "Now vs 90-day high"),
    n(md.market_cap && md.market_cap.usd, "USD", infoUrl, "Market value"), n(md.total_volume && md.total_volume.usd, "USD", infoUrl, "Traded in 24 hours"),
    n(info.market_cap_rank ?? null, "rank", infoUrl, "Market value rank"),
  ];
  const macro = [
    n(g.total_market_cap && g.total_market_cap.usd, "USD", globalUrl, "Whole crypto market value"),
    n(g.market_cap_change_percentage_24h_usd != null ? Math.round(g.market_cap_change_percentage_24h_usd * 100) / 100 : null, "%", globalUrl, "Whole market, 24-hour change"),
    n(g.market_cap_percentage && g.market_cap_percentage.btc != null ? Math.round(g.market_cap_percentage.btc * 100) / 100 : null, "%", globalUrl, "Bitcoin's share of the market"),
    n(b.change30d, "%", coin.id === "bitcoin" ? chartUrl : btcUrl, "Bitcoin, 30-day change"),
  ];

  const up = [], down = [], unknown = [];
  if (s.avg50 && s.price > s.avg50) up.push(`Price is above its 50-day average (${s.price.toFixed(4)} vs ${s.avg50.toFixed(4)} USD).`);
  if (s.avg50 && s.price < s.avg50) down.push(`Price is below its 50-day average (${s.price.toFixed(4)} vs ${s.avg50.toFixed(4)} USD).`);
  if (s.change30d > 0) up.push(`Up ${s.change30d}% over 30 days.`); else if (s.change30d < 0) down.push(`Down ${Math.abs(s.change30d)}% over 30 days.`);
  if (s.volume7dVs30d >= 1.3) up.push(`Trading is busier than usual (${s.volume7dVs30d}x the 30-day average); moves can go either way.`);
  if (s.yearlySwingPct > 80) down.push(`Very large swings: about ${s.yearlySwingPct}% a year, so a big loss is possible in a short time.`);
  if (s.maxDrop90dPct < -30) down.push(`Fell ${Math.abs(s.maxDrop90dPct)}% from a high within the last 90 days.`);
  if (b.change30d != null && coin.id !== "bitcoin" && s.change30d != null) (s.change30d > b.change30d ? up : down).push(`${s.change30d > b.change30d ? "Did better" : "Did worse"} than Bitcoin over 30 days (${s.change30d}% vs ${b.change30d}%).`);
  unknown.push("News, project changes, unlock schedules and big holders selling are not in this data.", "Past prices do not show what happens next.");

  return {
    ok: true,
    label: "Paper research only. Not financial advice. No trade was placed and none can be placed from here.",
    question: String(question).slice(0, 300), at: new Date(now).toISOString(),
    coin: { id: coin.id, name: coin.name, symbol: coin.symbol, page, matchedFrom: coin.url },
    analysts: { quant, risk, macro },
    sides: { pointsUp: up, pointsDown: down, unknown },
    note: "This report lays out the data and the points on each side. It does not say buy, sell or hold; that call is yours.",
  };
}

module.exports = { runMarketTeam, seriesStats, coinWords };
