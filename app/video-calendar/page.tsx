"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { authedFetch, getValidSession } from "../../lib/clientAuth";

type CalendarSlot = {
  slotKey: string;
  weekStart: string;
  scheduledDate: string;
  dayName: string;
  bucket: string;
  bucketLabel: string;
  channel: { id?: string; name: string; niche?: string; group?: string; status?: string };
  format: string;
  items: Array<{ id: string; sku?: string | null; title: string; priceMedian?: number | null }>;
  reason: string;
  scheduleNote: string;
  draftId: string | null;
  draftTitle?: string;
  trackedUrl?: string | null;
  status: string;
  kind?: string;
  mode?: string | null;
  backgroundId?: string | null;
  backgroundLabel?: string | null;
  previewFrame?: string | null;
  scheduledFor?: string | null;
};

type CalendarData = {
  weekStart: string;
  generatedAt: string;
  usedLearnLoopDays: boolean;
  bestDaysApplied: string[];
  slots: CalendarSlot[];
};

type LearnLoopSummary = {
  enoughData: boolean;
  bestDaysOverall: Array<{ dayName: string; salesCount: number }>;
  statusText: string;
};

export default function VideoCalendarPage() {
  const [calendar, setCalendar] = useState<CalendarData | null>(null);
  const [stockCommercials, setStockCommercials] = useState<CalendarSlot[]>([]);
  const [learnLoop, setLearnLoop] = useState<LearnLoopSummary | null>(null);
  const [weekStart, setWeekStart] = useState("");
  const [busy, setBusy] = useState(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const request = useCallback(async (url: string, init: RequestInit = {}) => {
    const session = await getValidSession("/video-calendar");
    if (!session?.accessToken) throw new Error("Sign in to use the weekly video calendar.");
    const res = await authedFetch(url, init, "/video-calendar");
    const data = await res.json();
    if (!res.ok || data.ok === false) throw new Error(data.error || `Request failed (${res.status}).`);
    return data;
  }, []);

  const load = useCallback(async () => {
    setError("");
    try {
      const data = await request("/api/video-calendar");
      setWeekStart(data.weekStart || "");
      setCalendar(data.calendar || null);
      setStockCommercials(Array.isArray(data.stockCommercials) ? data.stockCommercials : []);
      setLearnLoop(data.learnLoop || null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load weekly calendar.");
    }
  }, [request]);

  useEffect(() => {
    void load();
  }, [load]);

  async function buildMyWeek() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const data = await request("/api/video-calendar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ weekStart: weekStart || undefined }),
      });
      setCalendar(data.calendar || null);
      setStockCommercials(Array.isArray(data.stockCommercials) ? data.stockCommercials : []);
      setLearnLoop(data.learnLoop || null);
      if (data.stockNote) {
        setMessage(data.stockNote);
      } else {
        setMessage(
          `Built your week: ${data.createdCount} new draft${data.createdCount === 1 ? "" : "s"} added to the queue${data.skippedExisting ? ` (${data.skippedExisting} already in queue)` : ""}. Nothing posts until you approve.`
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not build weekly calendar.");
    } finally {
      setBusy(false);
    }
  }

  async function approveSlot(slot: CalendarSlot) {
    if (!slot.draftId) return;
    setApprovingId(slot.draftId);
    setError("");
    setMessage("");
    try {
      await request(`/api/video-drafts/${slot.draftId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "approve" }),
      });
      setMessage(`Approved "${slot.draftTitle || slot.bucketLabel}" — ready for review.`);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not approve draft.");
    } finally {
      setApprovingId(null);
    }
  }

  return (
    <main className="min-h-screen bg-zinc-950 px-4 py-8 text-zinc-100 sm:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="rounded-3xl border border-zinc-800 bg-zinc-900 p-6 sm:p-8">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.22em] text-emerald-300">BossListers · Channel Growth</p>
              <h1 className="mt-2 text-3xl font-black sm:text-4xl">Weekly Video Calendar</h1>
              <p className="mt-2 max-w-2xl text-base leading-6 text-zinc-300">
                Builds a week of video drafts from your real stock — new arrivals, price drops, items sitting longest, sold-out recaps, and best-of picks for each channel. Everything lands as a draft for one-tap Approve.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/video-drafts" className="rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-2.5 text-sm font-bold text-zinc-100 hover:bg-zinc-800">
                Video Drafts
              </Link>
              <Link href="/video-scoreboard" className="rounded-xl border border-zinc-700 bg-zinc-950 px-4 py-2.5 text-sm font-bold text-zinc-100 hover:bg-zinc-800">
                What sold from video
              </Link>
              <button
                onClick={() => void buildMyWeek()}
                disabled={busy}
                className="rounded-xl bg-emerald-400 px-5 py-2.5 text-sm font-black text-zinc-950 hover:bg-emerald-300 disabled:opacity-50"
              >
                {busy ? "Building week…" : "Build my week"}
              </button>
            </div>
          </div>
        </header>

        {error && (
          <div role="alert" className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-100">
            {error}
          </div>
        )}
        {message && (
          <div role="status" className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-4 text-sm text-emerald-100">
            {message}
          </div>
        )}

        <section className="rounded-2xl border border-zinc-800 bg-zinc-900 p-5">
          <p className="text-xs font-bold uppercase tracking-wider text-zinc-400">
            Week of {weekStart || "current week"} · Learn loop day schedule
          </p>
          <p className="mt-1.5 text-base text-zinc-200">
            {learnLoop && learnLoop.bestDaysOverall.length > 0
              ? `Prioritizing your best selling days: ${learnLoop.bestDaysOverall.map((d) => d.dayName).join(", ")}.`
              : learnLoop?.statusText || "Using default weekly days until at least 5 sales exist in a group."}
          </p>
        </section>

        <section className="rounded-3xl border border-zinc-800 bg-zinc-900 p-6">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-2xl font-black">This week&apos;s drafts</h2>
            <p className="text-sm text-zinc-400">Draft-only · Monday auto-run saves drafts for your review</p>
          </div>

          {!calendar || calendar.slots.length === 0 ? (
            <div className="mt-6 rounded-2xl border border-dashed border-zinc-700 p-8 text-center">
              <p className="text-base text-zinc-300">No weekly drafts planned yet for this week.</p>
              <button
                onClick={() => void buildMyWeek()}
                disabled={busy}
                className="mt-4 rounded-xl bg-emerald-400 px-5 py-3 text-sm font-black text-zinc-950 hover:bg-emerald-300 disabled:opacity-50"
              >
                {busy ? "Building week…" : "Build my week"}
              </button>
            </div>
          ) : (
            <div className="mt-5 space-y-3">
              {calendar.slots.map((slot) => (
                <article key={slot.slotKey} className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-emerald-400/15 px-3 py-0.5 text-xs font-bold text-emerald-200">
                          {slot.dayName} · {slot.scheduledDate}
                        </span>
                        <span className="rounded-full border border-zinc-700 px-2.5 py-0.5 text-xs font-semibold text-zinc-300">
                          {slot.bucketLabel}
                        </span>
                        {slot.kind === "stock-commercial" && (
                          <span className="rounded-full bg-amber-400/15 px-2.5 py-0.5 text-xs font-bold text-amber-200">
                            Stock commercial{slot.backgroundLabel ? ` · ${slot.backgroundLabel}` : ""}{slot.mode === "roundup" ? " · roundup" : ""}
                          </span>
                        )}
                        <span className="text-xs font-bold text-zinc-400">Channel: {slot.channel.name}</span>
                      </div>
                      <h3 className="text-lg font-bold text-zinc-100">{slot.draftTitle || slot.bucketLabel}</h3>
                      <p className="text-sm text-zinc-400">
                        Items: {slot.items.map((it) => it.title).join(", ")}
                      </p>
                      <p className="text-xs text-zinc-500">{slot.reason} · {slot.scheduleNote}</p>
                      {slot.trackedUrl && (
                        <p className="text-xs text-emerald-300">Tracked link: {slot.trackedUrl}</p>
                      )}
                    </div>

                    <div className="flex flex-col items-end gap-2">
                      <span className="rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-bold uppercase text-zinc-300">
                        {slot.status.replaceAll("_", " ")}
                      </span>
                      {slot.draftId && slot.status === "drafting" && (
                        <button
                          disabled={approvingId === slot.draftId}
                          onClick={() => void approveSlot(slot)}
                          className="rounded-xl bg-emerald-400 px-4 py-2 text-xs font-black text-zinc-950 hover:bg-emerald-300 disabled:opacity-50"
                        >
                          {approvingId === slot.draftId ? "Approving…" : "Approve"}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        {stockCommercials.length > 0 && (
          <section className="rounded-3xl border border-zinc-800 bg-zinc-900 p-6">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-2xl font-black">Stock commercials</h2>
              <p className="text-sm text-zinc-400">Draft-only · nothing is scheduled unless you set a slot on the draft</p>
            </div>
            <div className="mt-5 space-y-3">
              {stockCommercials.map((entry) => (
                <article key={entry.slotKey} className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex gap-4">
                      {entry.previewFrame && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={entry.previewFrame} alt="" className="h-28 w-16 rounded-md border border-zinc-700 object-cover" />
                      )}
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="rounded-full bg-amber-400/15 px-3 py-0.5 text-xs font-bold text-amber-200">
                            {entry.mode === "roundup" ? "Roundup" : "Single item"}{entry.backgroundLabel ? ` · ${entry.backgroundLabel}` : ""}
                          </span>
                          <span className="rounded-full border border-zinc-700 px-2.5 py-0.5 text-xs font-semibold text-zinc-300">
                            {entry.scheduledDate ? `${entry.dayName} · ${entry.scheduledDate}` : "No slot set"}
                          </span>
                          <span className="text-xs font-bold text-zinc-400">Channel: {entry.channel.name}</span>
                        </div>
                        <h3 className="text-lg font-bold text-zinc-100">{entry.draftTitle || entry.bucketLabel}</h3>
                        <p className="text-sm text-zinc-400">
                          Items: {entry.items.map((it) => it.title).join(", ")}
                        </p>
                        <p className="text-xs text-zinc-500">{entry.reason} · {entry.scheduleNote}</p>
                        {entry.trackedUrl && (
                          <p className="text-xs text-emerald-300">Tracked link: {entry.trackedUrl}</p>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-2">
                      <span className="rounded border border-zinc-700 bg-zinc-900 px-2.5 py-1 text-xs font-bold uppercase text-zinc-300">
                        {entry.status.replaceAll("_", " ")}
                      </span>
                      {entry.draftId && entry.status === "drafting" && (
                        <button
                          disabled={approvingId === entry.draftId}
                          onClick={() => void approveSlot(entry)}
                          className="rounded-xl bg-emerald-400 px-4 py-2 text-xs font-black text-zinc-950 hover:bg-emerald-300 disabled:opacity-50"
                        >
                          {approvingId === entry.draftId ? "Approving…" : "Approve"}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}
      </div>
    </main>
  );
}
