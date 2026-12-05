"use client";

import { useEffect, useState } from "react";
import DashboardShell from "./DashboardShell";
import { CompsTableSkeleton, ProfitSummarySkeleton } from "./skeletons";
import { authedFetch, requireSession } from "../../lib/clientAuth";
import { validateOrRepairNormalizedListing } from "../../lib/normalizedListingSchema";
import type { NormalizedListing } from "./types";

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; listing: NormalizedListing };

// /api/analyze now requires the logged-in user's bearer token, which only
// exists in the browser (localStorage), so the fetch has to run client-side.
export default function DashboardLoader({ listingId }: { listingId?: string }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;

    async function load() {
      if (!requireSession()) {
        if (!cancelled) setState({ status: "error", message: "Sign in to see this listing." });
        return;
      }
      if (!listingId) {
        setState({ status: "error", message: "This view needs a listing id." });
        return;
      }
      try {
        const response = await authedFetch(
          `/api/analyze?listingId=${encodeURIComponent(listingId)}`,
          { cache: "no-store" }
        );
        const data = (await response.json().catch(() => ({}))) as { ok?: boolean; error?: string; listing?: NormalizedListing };
        if (!response.ok) throw new Error(data.error || `Listing analytics failed (HTTP ${response.status}).`);
        if (cancelled) return;
        setState(
          data.ok && data.listing
            ? {
                status: "ready",
                listing: validateOrRepairNormalizedListing(data.listing, "dashboard.fetch")
              }
            : { status: "error", message: data.error || "That listing could not be loaded." }
        );
      } catch (error) {
        if (!cancelled) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : "Unable to load listing analytics right now.",
          });
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [listingId]);

  if (state.status === "error") {
    return (
      <section className="rounded-lg border border-rose-400/40 bg-rose-950/40 p-5 text-rose-100" role="alert">
        {state.message}
      </section>
    );
  }

  if (state.status === "loading") {
    return (
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
        <p className="text-zinc-200">Loading listing analytics…</p>
        <div className="flex flex-col gap-6">
          <ProfitSummarySkeleton />
          <CompsTableSkeleton />
        </div>
        <div className="h-40 animate-pulse rounded-lg bg-zinc-900" />
      </div>
    );
  }

  return <DashboardShell initialListingData={state.listing} />;
}
