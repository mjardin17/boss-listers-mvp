"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { authedFetch, requireSession } from "../../lib/clientAuth";

type ProductRow = {
  sku?: string;
  title?: string;
  quantity?: number | string | null;
  price?: number | string | null;
};

type OverviewState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; products: ProductRow[]; stockNote: string };

function withTimeout(work: Promise<Response>, ms: number, label: string) {
  return new Promise<Response>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} took too long to answer.`)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export default function DashboardOverview() {
  const [state, setState] = useState<OverviewState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;

    async function load() {
      if (!requireSession()) {
        if (!cancelled) setState({ status: "error", message: "Sign in to see the dashboard." });
        return;
      }
      try {
        const inventoryResponse = await withTimeout(authedFetch("/api/inventory", { cache: "no-store" }), 12000, "Inventory");
        const inventory = await inventoryResponse.json().catch(() => ({}));
        if (!inventoryResponse.ok || inventory.ok === false) {
          throw new Error(inventory.error || `Inventory could not be loaded (HTTP ${inventoryResponse.status}).`);
        }
        const products = Array.isArray(inventory.products) ? inventory.products : [];

        let stockNote = "";
        try {
          const stockResponse = await withTimeout(authedFetch("/api/stock-alerts", { cache: "no-store" }), 8000, "Stock alerts");
          const stock = await stockResponse.json().catch(() => ({}));
          if (!stockResponse.ok || stock.ok === false) {
            stockNote = stock.error || `Stock alerts could not be loaded (HTTP ${stockResponse.status}).`;
          } else {
            const count = Array.isArray(stock.alerts) ? stock.alerts.length : 0;
            stockNote = `${count} stock alert${count === 1 ? "" : "s"}`;
          }
        } catch (error) {
          stockNote = error instanceof Error ? error.message : "Stock alerts could not be loaded.";
        }

        if (!cancelled) setState({ status: "ready", products, stockNote });
      } catch (error) {
        if (!cancelled) {
          setState({
            status: "error",
            message: error instanceof Error ? error.message : "The dashboard could not be loaded.",
          });
        }
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  if (state.status === "loading") {
    return (
      <section className="rounded-lg border border-zinc-700 bg-zinc-900 p-5 text-zinc-100">
        Loading your inventory…
      </section>
    );
  }

  if (state.status === "error") {
    return (
      <section className="rounded-lg border border-rose-400/40 bg-rose-950/40 p-5 text-rose-100" role="alert">
        {state.message}
      </section>
    );
  }

  const priced = state.products.filter((item) => Number(item.price) > 0).length;
  const units = state.products.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
  const recent = state.products.slice(0, 8);

  return (
    <div className="flex flex-col gap-6">
      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-zinc-700 bg-zinc-900 p-4">
          <p className="text-sm text-zinc-400">Items</p>
          <p className="mt-1 text-3xl font-black">{state.products.length}</p>
        </div>
        <div className="rounded-lg border border-zinc-700 bg-zinc-900 p-4">
          <p className="text-sm text-zinc-400">Units on hand</p>
          <p className="mt-1 text-3xl font-black">{units}</p>
        </div>
        <div className="rounded-lg border border-zinc-700 bg-zinc-900 p-4">
          <p className="text-sm text-zinc-400">With a price</p>
          <p className="mt-1 text-3xl font-black">{priced}</p>
        </div>
      </section>

      <p className="text-sm text-zinc-300">{state.stockNote}</p>

      <section className="rounded-lg border border-zinc-700 bg-zinc-900 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-bold">Recent inventory</h2>
          <div className="flex gap-3 text-sm">
            <Link href="/inventory" className="text-emerald-300">Inventory</Link>
            <Link href="/capture" className="text-emerald-300">Capture</Link>
            <Link href="/channels" className="text-emerald-300">Channels</Link>
          </div>
        </div>
        {recent.length === 0 ? (
          <p className="mt-4 text-zinc-300">No inventory items yet. Add a product or scan one to see it here.</p>
        ) : (
          <ul className="mt-4 divide-y divide-zinc-800">
            {recent.map((item, index) => (
              <li key={`${item.sku || "item"}-${index}`} className="flex items-center justify-between gap-3 py-3">
                <span>
                  <span className="font-semibold">{item.title || "Untitled"}</span>
                  {item.sku ? <span className="ml-2 text-sm text-zinc-400">{item.sku}</span> : null}
                </span>
                <span className="text-sm text-zinc-300">
                  {Number(item.quantity) || 0} on hand
                  {Number(item.price) > 0 ? ` · $${Number(item.price).toFixed(2)}` : ""}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-4 text-sm text-zinc-400">
          Open a single scan from history with <span className="text-zinc-200">?listingId=</span> for the full profit and comps view.
        </p>
      </section>
    </div>
  );
}
