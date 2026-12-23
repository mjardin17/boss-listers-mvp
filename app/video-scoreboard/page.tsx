"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { authedFetch, getValidSession } from "../../lib/clientAuth";

type Highlight = {
  value: string | null;
  label: string;
  salesCount: number;
  revenue: number;
  notEnoughData?: boolean;
};

type VideoRow = {
  draftId: string;
  title: string;
  channel: string;
  formatLabel: string;
  status: string;
  items: Array<{ id: string | null; sku: string | null; title: string; itemType: string }>;
  postedAt: string | null;
  shortUrl: string | null;
  clicks: number | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  watchTimeSeconds: number | null;
  sites: string[];
  clickToSaleRate: number | null;
  salesCount: number;
  trackedSalesCount: number;
  inferredSalesCount: number;
  revenue: number;
  confidence: "tracked" | "inferred" | "mixed" | "none";
  confidenceLabel: string;
};

type BestVideo = {
  draftId: string | null;
  title: string;
  channel: string;
  views: number | null;
  salesCount: number;
  revenue: number;
  sampleSize: number;
  notEnoughData?: boolean;
};

type ScoreboardData = {
  generatedAt: string;
  totals: {
    totalVideos: number;
    totalSales: number;
    trackedSales: number;
    inferredSales: number;
    totalRevenue: number;
    totalClicks: number | null;
    totalViews: number | null;
  };
  highlights: {
    bestChannelThisMonth: Highlight;
    bestItemType: Highlight;
    bestDayAndHour: Highlight;
    bestVideoByViews: BestVideo;
    bestVideoBySales: BestVideo;
  };
  videos: VideoRow[];
};

type LearnLoopData = {
  minGroupSales: number;
  enoughData: boolean;
  statusText: string;
  suggestions: Array<{
    id: string;
    kind: string;
    text: string;
    salesCount: number;
    revenue: number;
  }>;
};

function fmtMoney(n: number) {
  return `$${Number(n || 0).toFixed(2)}`;
}

function fmtRate(rate: number | null) {
  if (rate === null || rate === undefined) return "—";
  return `${(Number(rate) * 100).toFixed(1)}%`;
}

function fmtViews(n: number | null) {
  if (n === null || n === undefined) return "—";
  return String(n);
}

function fmtDate(iso: string | null) {
  if (!iso) return "Not posted yet";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "Not posted yet";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function badgeClass(confidence: VideoRow["confidence"]) {
  switch (confidence) {
    case "tracked":
      return "border-emerald-400/50 bg-emerald-400/15 text-emerald-200";
    case "mixed":
      return "border-sky-400/50 bg-sky-400/15 text-sky-200";
    case "inferred":
      return "border-amber-400/50 bg-amber-400/15 text-amber-200";
    default:
      return "border-zinc-700 bg-zinc-900 text-zinc-400";
  }
}

export default function VideoScoreboardPage() {
  const [scoreboard, setScoreboard] = useState<ScoreboardData | null>(null);
  const [learnLoop, setLearnLoop] = useState<LearnLoopData | null>(null);
  const [ordersNote, setOrdersNote] = useState<string | null>(null);
  const [statsNote, setStatsNote] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const session = await getValidSession("/video-scoreboard");
      if (!session?.accessToken) throw new Error("Sign in to see what sold from video.");
      const res = await authedFetch("/api/video-scoreboard", {}, "/video-scoreboard");
      const data = await res.json();
      if (!res.ok || data.ok === false) throw new Error(data.error || "Could not load video results.");
      setScoreboard(data.scoreboard);
      setLearnLoop(data.learnLoop || null);
      setOrdersNote(data.ordersNote || null);
      setStatsNote(data.statsNote || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load video results.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const highlights = scoreboard?.highlights;

  return (
    <main className="min-h-screen bg-zinc-950 px-4 py-8 text-zinc-100 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="rounded-3xl border border-zinc-800 bg-zinc-900 p-6 sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.22em] text-emerald-300">BossListers · Channel Growth</p>
              <h1 className="mt-2 text-3xl font-black sm:text-4xl">What sold from video</h1>
              <p className="mt-2 max-w-2xl text-base leading-6 text-zinc-300">
                Real sales tied to your videos. Tracked means the buyer used your video link; Inferred means the same item sold within 7 days of posting.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/video-calendar" className="rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-2.5 text-sm font-bold text-zinc-100 hover:bg-zinc-800">
                Weekly Calendar
              </Link>
              <Link href="/video-drafts" className="rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-2.5 text-sm font-bold text-zinc-100 hover:bg-zinc-800">
                Video Drafts
              </Link>
              <button
                onClick={() => void load()}
                disabled={loading}
                className="rounded-xl bg-emerald-400 px-4 py-2.5 text-sm font-bold text-zinc-950 hover:bg-emerald-300 disabled:opacity-50"
              >
                {loading ? "Loading…" : "Refresh"}
              </button>
            </div>
          </div>
        </header>

        {error && (
          <div role="alert" className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 text-base text-rose-100">
            {error}
          </div>
        )}
        {ordersNote && (
          <div role="status" className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm text-amber-100">
            {ordersNote}
          </div>
        )}
        {statsNote && (
          <div role="status" className="rounded-2xl border border-sky-500/40 bg-sky-500/10 p-4 text-sm text-sky-100">
            {statsNote}
          </div>
        )}

        <section aria-label="What is working" className="rounded-3xl border border-emerald-500/30 bg-emerald-950/20 p-6">
          <p className="text-xs font-bold uppercase tracking-wider text-emerald-300">What is working (rules only)</p>
          {learnLoop && learnLoop.suggestions.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {learnLoop.suggestions.map((s) => (
                <li key={s.id} className="text-lg font-bold text-zinc-100">
                  • {s.text}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-base text-zinc-300">
              {learnLoop ? learnLoop.statusText : "Checking video sales…"}
            </p>
          )}
        </section>

        <section aria-label="Best video by views and by sales" className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-2xl border border-sky-500/40 bg-sky-950/30 p-5">
            <p className="text-xs font-bold uppercase tracking-wider text-sky-300">Best video by views</p>
            {highlights && !highlights.bestVideoByViews.notEnoughData ? (
              <>
                <p className="mt-2 text-2xl font-black text-zinc-50">{highlights.bestVideoByViews.title}</p>
                <p className="mt-1 text-sm font-bold text-sky-300">
                  {(highlights.bestVideoByViews.views ?? 0).toLocaleString()} views ·{" "}
                  {highlights.bestVideoByViews.salesCount} sale{highlights.bestVideoByViews.salesCount === 1 ? "" : "s"} ·{" "}
                  {fmtMoney(highlights.bestVideoByViews.revenue)}
                </p>
                <p className="mt-1 text-xs text-zinc-400">
                  Picked from {highlights.bestVideoByViews.sampleSize} video{highlights.bestVideoByViews.sampleSize === 1 ? "" : "s"} with counted views.
                </p>
              </>
            ) : (
              <p className="mt-2 text-2xl font-black text-zinc-50">No views counted yet</p>
            )}
          </div>
          <div className="rounded-2xl border border-emerald-500/40 bg-emerald-950/30 p-5">
            <p className="text-xs font-bold uppercase tracking-wider text-emerald-300">Best video by sales</p>
            {highlights && !highlights.bestVideoBySales.notEnoughData ? (
              <>
                <p className="mt-2 text-2xl font-black text-zinc-50">{highlights.bestVideoBySales.title}</p>
                <p className="mt-1 text-sm font-bold text-emerald-300">
                  {highlights.bestVideoBySales.salesCount} sale{highlights.bestVideoBySales.salesCount === 1 ? "" : "s"} ·{" "}
                  {fmtMoney(highlights.bestVideoBySales.revenue)}
                  {highlights.bestVideoBySales.views !== null
                    ? ` · ${highlights.bestVideoBySales.views.toLocaleString()} views`
                    : ""}
                </p>
                <p className="mt-1 text-xs text-zinc-400">
                  Picked from {highlights.bestVideoBySales.sampleSize} video{highlights.bestVideoBySales.sampleSize === 1 ? "" : "s"}.
                </p>
              </>
            ) : (
              <p className="mt-2 text-2xl font-black text-zinc-50">Not enough sales yet</p>
            )}
          </div>
        </section>

        <section aria-label="Top video winners" className="grid gap-4 sm:grid-cols-3">
          <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-5">
            <p className="text-xs font-bold uppercase tracking-wider text-zinc-400">Best channel this month</p>
            <p className="mt-2 text-2xl font-black text-zinc-50">
              {highlights ? highlights.bestChannelThisMonth.label : "Loading…"}
            </p>
            {highlights && !highlights.bestChannelThisMonth.notEnoughData && (
              <p className="mt-1 text-sm text-emerald-300">
                {highlights.bestChannelThisMonth.salesCount} sale{highlights.bestChannelThisMonth.salesCount === 1 ? "" : "s"} · {fmtMoney(highlights.bestChannelThisMonth.revenue)}
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-5">
            <p className="text-xs font-bold uppercase tracking-wider text-zinc-400">Best item type</p>
            <p className="mt-2 text-2xl font-black text-zinc-50">
              {highlights ? highlights.bestItemType.label : "Loading…"}
            </p>
            {highlights && !highlights.bestItemType.notEnoughData && (
              <p className="mt-1 text-sm text-emerald-300">
                {highlights.bestItemType.salesCount} sale{highlights.bestItemType.salesCount === 1 ? "" : "s"} · {fmtMoney(highlights.bestItemType.revenue)}
              </p>
            )}
          </div>

          <div className="rounded-2xl border border-zinc-800 bg-zinc-900 p-5">
            <p className="text-xs font-bold uppercase tracking-wider text-zinc-400">Best day and hour to post</p>
            <p className="mt-2 text-2xl font-black text-zinc-50">
              {highlights ? highlights.bestDayAndHour.label : "Loading…"}
            </p>
            {highlights && !highlights.bestDayAndHour.notEnoughData && (
              <p className="mt-1 text-sm text-emerald-300">
                {highlights.bestDayAndHour.salesCount} sale{highlights.bestDayAndHour.salesCount === 1 ? "" : "s"} · {fmtMoney(highlights.bestDayAndHour.revenue)}
              </p>
            )}
          </div>
        </section>

        {scoreboard && (
          <section className="rounded-3xl border border-zinc-800 bg-zinc-900 p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-2xl font-black">Every video</h2>
              <p className="text-sm text-zinc-400">
                {scoreboard.totals.totalVideos} video{scoreboard.totals.totalVideos === 1 ? "" : "s"} ·{" "}
                {scoreboard.totals.totalSales} sale{scoreboard.totals.totalSales === 1 ? "" : "s"} ·{" "}
                {fmtMoney(scoreboard.totals.totalRevenue)}
                {scoreboard.totals.totalViews !== null ? ` · ${scoreboard.totals.totalViews.toLocaleString()} views` : ""}
                {scoreboard.totals.totalClicks !== null ? ` · ${scoreboard.totals.totalClicks} clicks` : ""}
              </p>
            </div>

            {scoreboard.videos.length === 0 ? (
              <p className="mt-6 text-base text-zinc-400">
                No videos yet. Create a video draft from Stock or Video Drafts to start tracking what sells.
              </p>
            ) : (
              <div className="mt-5 space-y-3">
                {scoreboard.videos.map((v) => (
                  <article key={v.draftId} className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <h3 className="text-lg font-bold text-zinc-100">{v.title}</h3>
                        <p className="text-sm text-zinc-300">
                          Channel: <span className="font-semibold text-zinc-100">{v.channel}</span> · Posted: {fmtDate(v.postedAt)}
                        </p>
                        <p className="text-sm text-zinc-400">
                          Items: {v.items.length ? v.items.map((it) => it.title).join(", ") : "None listed"}
                        </p>
                      </div>
                      <span className={`rounded-full border px-3 py-1 text-xs font-bold ${badgeClass(v.confidence)}`}>
                        {v.confidenceLabel}
                      </span>
                    </div>

                    <div className="mt-4 grid grid-cols-3 gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/60 p-3 text-center sm:grid-cols-6">
                      <div>
                        <p className="text-xs font-semibold uppercase text-zinc-400">Views</p>
                        <p className="mt-1 text-xl font-black text-zinc-100">{fmtViews(v.views)}</p>
                      </div>
                      <div>
                        <p className="text-xs font-semibold uppercase text-zinc-400">Likes</p>
                        <p className="mt-1 text-xl font-black text-zinc-100">{fmtViews(v.likes)}</p>
                      </div>
                      <div>
                        <p className="text-xs font-semibold uppercase text-zinc-400">Comments</p>
                        <p className="mt-1 text-xl font-black text-zinc-100">{fmtViews(v.comments)}</p>
                      </div>
                      <div>
                        <p className="text-xs font-semibold uppercase text-zinc-400">Clicks</p>
                        <p className="mt-1 text-xl font-black text-zinc-100">{v.clicks !== null ? v.clicks : "—"}</p>
                      </div>
                      <div>
                        <p className="text-xs font-semibold uppercase text-zinc-400">Sales</p>
                        <p className="mt-1 text-xl font-black text-zinc-100">{v.salesCount}</p>
                      </div>
                      <div>
                        <p className="text-xs font-semibold uppercase text-zinc-400">Revenue</p>
                        <p className="mt-1 text-xl font-black text-emerald-300">{fmtMoney(v.revenue)}</p>
                      </div>
                    </div>
                    <p className="mt-2 text-xs text-zinc-400">
                      Click-to-sale rate:{" "}
                      <span className="font-bold text-zinc-200">{fmtRate(v.clickToSaleRate)}</span>
                      {v.clickToSaleRate === null ? " (sales ÷ views — shown once views are counted)" : " (sales ÷ views)"}
                      {v.sites && v.sites.length > 0 ? ` · Sites: ${v.sites.join(", ")}` : ""}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
