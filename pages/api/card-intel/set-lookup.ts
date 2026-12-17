// POST /api/card-intel/set-lookup
// Looks up a sealed Pokemon TCG product by UPC, set/product name, groupId/productId, or photo
// (including a phone photo of a computer screen with glare/thumbnails).
// Reuses lib/cardValue/source.js (TCGCSV), lib/cardValue/match.js, and lib/cardBatch/reader.js free vision pipeline.
// Never invents prices, pull rates, or product matches.

import type { NextApiRequest, NextApiResponse } from "next";
import sharp from "sharp";
import { generateText } from "../../../lib/assistant/providerRouter";

const { requireSession } = require("../../../lib/requireSession");
const { enforceTenantRateLimit } = require("../../../lib/rateLimit");
const { createTcgCsvClient, CATEGORY_IDS } = require("../../../lib/cardValue/source");
const { groupsForSet, normalizeName, marketPrice } = require("../../../lib/cardValue/match");
const { readSealedProductPhoto } = require("../../../lib/cardIntel/sealedReader");
const {
  matchSealedProduct,
  parseSealedProductDetails,
  rankSetCards,
  isSealedCatalogProduct,
  productUpc,
} = require("../../../lib/cardIntel/setIntel");
const { findPullRateForSet } = require("../../../lib/cardIntel/pullRates");
const { createIntelStore } = require("../../../lib/cardIntel/store");
const { toCents } = require("../../../lib/cardIntel/money");

export const config = { api: { bodyParser: { sizeLimit: "16mb" } }, maxDuration: 120 };

const MAX_BYTES = 12 * 1024 * 1024;
const FORMATS: Record<string, string> = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const CACHE_TTL_MS = 10 * 60 * 1000;

const tcgcsv = createTcgCsvClient();
const groupCache: { groups: any[] | null; updatedAt: string | null; expiresAt: number } = {
  groups: null,
  updatedAt: null,
  expiresAt: 0,
};
const groupDataCache = new Map<string, { products: any[]; prices: any[]; expiresAt: number }>();

async function getPokemonGroups() {
  const now = Date.now();
  if (groupCache.groups && groupCache.expiresAt > now) {
    return { groups: groupCache.groups, sourceUpdatedAt: groupCache.updatedAt };
  }
  const sourceUpdatedAt = await tcgcsv.getLastUpdated().catch(() => null);
  const groups = await tcgcsv.getGroups(CATEGORY_IDS.pokemon);
  groupCache.groups = Array.isArray(groups) ? groups : [];
  groupCache.updatedAt = sourceUpdatedAt;
  groupCache.expiresAt = now + CACHE_TTL_MS;
  return { groups: groupCache.groups, sourceUpdatedAt };
}

async function getGroupProductsAndPrices(groupId: number | string) {
  const key = String(groupId);
  const now = Date.now();
  const cached = groupDataCache.get(key);
  if (cached && cached.expiresAt > now) return cached;
  const [products, prices] = await Promise.all([
    tcgcsv.getProducts(CATEGORY_IDS.pokemon, groupId),
    tcgcsv.getPrices(CATEGORY_IDS.pokemon, groupId),
  ]);
  const entry = {
    products: Array.isArray(products) ? products : [],
    prices: Array.isArray(prices) ? prices : [],
    expiresAt: now + CACHE_TTL_MS,
  };
  groupDataCache.set(key, entry);
  return entry;
}

async function fetchTcgdexSetMeta(groupName: string) {
  try {
    const codeMatch = String(groupName || "").match(/^([A-Z]{2,5}\d{1,3}[A-Z]?):/i);
    if (!codeMatch) return null;
    const setId = codeMatch[1].toLowerCase();
    const res = await fetch(`https://api.tcgdex.net/v2/en/sets/${encodeURIComponent(setId)}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      id: data.id || setId,
      name: data.name || null,
      logo: data.logo ? `${data.logo}.webp` : null,
      symbol: data.symbol ? `${data.symbol}.webp` : null,
      cardCount: data.cardCount || null,
    };
  } catch {
    return null;
  }
}

function buildComparableSealed(products: any[], prices: any[]) {
  const byProduct = new Map<string, any[]>();
  for (const row of prices) {
    const k = String(row.productId);
    if (!byProduct.has(k)) byProduct.set(k, []);
    byProduct.get(k)!.push(row);
  }
  const out: any[] = [];
  for (const p of products) {
    if (!isSealedCatalogProduct(p)) continue;
    const details = parseSealedProductDetails(p);
    if (!details.packCount) continue;
    const rows = byProduct.get(String(p.productId ?? p.id)) || [];
    const best = rows.find((r) => marketPrice(r) != null);
    const mp = best ? marketPrice(best) : null;
    if (mp == null || mp <= 0) continue;
    out.push({
      productId: Number(p.productId ?? p.id),
      productType: details.productType,
      name: String(p.name || ""),
      packCount: details.packCount,
      marketPriceCents: toCents(mp),
    });
  }
  return out;
}

async function parsePhoto(base64: unknown) {
  if (!base64) return null;
  if (typeof base64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
    throw Object.assign(new Error("Invalid photo data."), { status: 400 });
  }
  const photo = Buffer.from(base64, "base64");
  if (!photo.length || photo.length > MAX_BYTES) throw Object.assign(new Error("Photo must be under 12 MB."), { status: 413 });
  const meta = await sharp(photo, { limitInputPixels: 40_000_000 }).metadata().catch(() => null);
  const mediaType = meta?.format ? FORMATS[meta.format] : null;
  if (!mediaType) throw Object.assign(new Error("Use a JPEG, PNG, or WebP photo."), { status: 415 });
  return { photo, mediaType };
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ ok: false, error: "Method not allowed" });
  }
  const session = await requireSession(req, res);
  if (!session) return undefined;
  if (!enforceTenantRateLimit(session, res, "card-intel-set-lookup", { max: 20 })) return undefined;

  res.setHeader("Cache-Control", "private, no-store, max-age=0");

  try {
    const body = req.body || {};
    const store = createIntelStore({ userId: session.userId, accessToken: session.accessToken });

    let photoRead: any = null;
    if (body.imageBase64) {
      const photoInput = await parsePhoto(body.imageBase64);
      if (photoInput) {
        photoRead = await readSealedProductPhoto({ ...photoInput, generateText });
      }
    }

    const upc = String(body.upc || photoRead?.seen?.upc || "").replace(/\D+/g, "") || null;
    const setName = String(body.setName || photoRead?.seen?.setName || "").trim() || null;
    const productQuery = String(body.productQuery || photoRead?.seen?.productName || photoRead?.seen?.productType || "").trim() || null;
    const requestedGroupId = body.groupId != null ? Number(body.groupId) : null;
    const requestedProductId = body.productId != null ? Number(body.productId) : null;

    const { groups, sourceUpdatedAt } = await getPokemonGroups();

    let candidateGroups: any[] = [];
    if (requestedGroupId && Number.isFinite(requestedGroupId)) {
      const exact = groups.find((g) => Number(g.groupId ?? g.id) === requestedGroupId);
      if (exact) candidateGroups = [exact];
    } else if (setName) {
      candidateGroups = groupsForSet(groups, setName);
      if (!candidateGroups.length) {
        const norm = normalizeName(setName);
        candidateGroups = groups.filter((g) => normalizeName(g.name).includes(norm));
      }
    } else if (upc) {
      // Search newest sets first for UPC (most retail products are recent; sort by publishedOn then groupId).
      const sortedRecent = [...groups].sort((a, b) => {
        const ta = Date.parse(a.publishedOn || "") || 0;
        const tb = Date.parse(b.publishedOn || "") || 0;
        if (tb !== ta) return tb - ta;
        return Number(b.groupId ?? b.id) - Number(a.groupId ?? a.id);
      });
      candidateGroups = sortedRecent.slice(0, 40);
    } else if (productQuery) {
      const tokens = String(normalizeName(productQuery)).split(" ").filter((t: string) => t.length >= 3);
      candidateGroups = groups.filter((g) => {
        const gn = String(normalizeName(g.name));
        return tokens.some((t: string) => gn.includes(t));
      }).slice(0, 8);
    }

    if (!candidateGroups.length && !requestedGroupId) {
      return res.status(200).json({
        ok: true,
        photoRead,
        match: {
          status: "no_match",
          confidence: "none",
          selected: null,
          choices: [],
          setChoices: [],
          message: upc
            ? `No recent Pokémon set matched UPC ${upc}. Enter the set name to search older sets.`
            : "Type a UPC barcode, a set name, or upload a product photo.",
        },
      });
    }

    // If multiple sets matched by name (and no UPC / explicit groupId), ask the owner to pick the set first!
    if (!upc && !requestedGroupId && candidateGroups.length > 1) {
      return res.status(200).json({
        ok: true,
        photoRead,
        match: {
          status: "needs_pick_set",
          confidence: "ambiguous",
          selected: null,
          choices: [],
          setChoices: candidateGroups.slice(0, 20).map((g) => ({
            groupId: Number(g.groupId ?? g.id),
            name: String(g.name || ""),
          })),
          message: `More than one Pokémon set fits "${setName || productQuery}". Pick the exact set.`,
        },
      });
    }

    const productsByGroup: Record<string, any[]> = {};
    const pricesByGroup: Record<string, any[]> = {};

    if (upc && candidateGroups.length > 1) {
      // Stop as soon as we find an exact UPC hit.
      for (const group of candidateGroups) {
        const gid = String(group.groupId ?? group.id);
        const data = await getGroupProductsAndPrices(gid).catch(() => null);
        if (!data) continue;
        const foundUpc = data.products.some((p) => {
          const pu = productUpc(p);
          return pu && (pu === upc || pu.replace(/^0+/, "") === upc.replace(/^0+/, ""));
        });
        if (foundUpc) {
          productsByGroup[gid] = data.products;
          pricesByGroup[gid] = data.prices;
          candidateGroups = [group];
          break;
        }
      }
    } else {
      for (const group of candidateGroups.slice(0, 4)) {
        const gid = String(group.groupId ?? group.id);
        const data = await getGroupProductsAndPrices(gid);
        productsByGroup[gid] = data.products;
        pricesByGroup[gid] = data.prices;
      }
    }

    let match: any;
    if (requestedProductId && candidateGroups.length === 1) {
      const g = candidateGroups[0];
      const gid = String(g.groupId ?? g.id);
      const raw = (productsByGroup[gid] || []).find((p) => Number(p.productId ?? p.id) === requestedProductId);
      if (raw) {
        match = matchSealedProduct({
          setName: g.name,
          productQuery: raw.name,
          groups: [g],
          productsByGroup,
          pricesByGroup,
        });
        if (match.status !== "matched") {
          const foundChoice = (match.choices || []).find((c: any) => Number(c.productId) === requestedProductId);
          if (foundChoice) {
            match = { status: "matched", confidence: "picked", matchType: "picked", selected: foundChoice, choices: match.choices, setChoices: [], message: "Selected by you." };
          }
        }
      }
    }

    if (!match) {
      match = matchSealedProduct({
        upc,
        setName: requestedGroupId && candidateGroups[0] ? candidateGroups[0].name : setName,
        productQuery,
        productType: photoRead?.seen?.productType || null,
        groups: candidateGroups,
        productsByGroup,
        pricesByGroup,
      });
    }

    if (match.status !== "matched" || !match.selected) {
      return res.status(200).json({
        ok: true,
        photoRead,
        sourceUpdatedAt,
        match: {
          ...match,
          choices: (match.choices || []).map(({ rawProduct, ...rest }: any) => rest),
        },
      });
    }

    const selected = match.selected;
    const gid = String(selected.groupId);
    const groupProducts = productsByGroup[gid] || [];
    const groupPrices = pricesByGroup[gid] || [];

    const [tcgdexSet, ownerRatesRes, historyRes, manualRes] = await Promise.all([
      fetchTcgdexSetMeta(selected.groupName),
      store.listPullRates(),
      store.getSealedHistory(selected.productId),
      store.listManualPrices(),
    ]);

    // Build gradedLookup strictly from owner-typed manual PSA 9 / PSA 10 / population entries (with link & date).
    const gradedLookup: Record<string, any> = {};
    for (const row of (manualRes.manualPrices || [])) {
      const pid = String(row.card_key || "").replace(/^tcgcsv:/i, "");
      if (!pid) continue;
      if (!gradedLookup[pid]) gradedLookup[pid] = {};
      if (row.price_kind === "graded" && row.company === "PSA" && row.grade === "9" && row.cents != null && gradedLookup[pid].psa9Cents == null) {
        gradedLookup[pid].psa9Cents = Number(row.cents);
        gradedLookup[pid].source = `Typed by you (${row.source_link})`;
        gradedLookup[pid].updatedAt = row.source_date;
      }
      if (row.price_kind === "graded" && row.company === "PSA" && row.grade === "10" && row.cents != null && gradedLookup[pid].psa10Cents == null) {
        gradedLookup[pid].psa10Cents = Number(row.cents);
        gradedLookup[pid].source = `Typed by you (${row.source_link})`;
        gradedLookup[pid].updatedAt = row.source_date;
      }
      if (row.price_kind === "population" && row.population != null && gradedLookup[pid].population == null) {
        gradedLookup[pid].population = Number(row.population);
        gradedLookup[pid].source = gradedLookup[pid].source || `Typed by you (${row.source_link})`;
        gradedLookup[pid].updatedAt = gradedLookup[pid].updatedAt || row.source_date;
      }
    }

    const rawDetails = parseSealedProductDetails(
      { ...selected.rawProduct, promoCards: photoRead?.seen?.promoCards || [] },
      {
        manualPackCount: body.manualPackCount ?? photoRead?.seen?.packCount ?? null,
        promoPriceMap: body.promoPriceMap && typeof body.promoPriceMap === "object" ? body.promoPriceMap : {},
      }
    );

    const ranked = rankSetCards({
      products: groupProducts,
      prices: groupPrices,
      sourceUpdatedAt,
      gradedLookup,
      sourceStatesNearMint: false,
    });

    const comparableSealed = buildComparableSealed(groupProducts, groupPrices);

    // Record today's real sealed market observation when DB migration is active.
    if (!historyRes.migrationRequired && selected.marketPriceCents != null) {
      const today = new Date().toISOString().slice(0, 10);
      await store.recordSealedObservation({
        productId: selected.productId,
        observedDate: today,
        marketCents: selected.marketPriceCents,
        lowCents: selected.lowestListingCents,
        source: "TCGplayer market price (TCGCSV)",
        sourceUpdated: sourceUpdatedAt,
      }).catch(() => {});
    }

    const ownerPullRates = (ownerRatesRes.pullRates || []).map((row: any) => ({
      setKey: row.set_key,
      setName: row.set_name,
      groupId: row.group_id,
      sourceName: row.source_name,
      sourceUrl: row.source_url,
      packsCounted: row.packs_counted,
      updatedDate: row.updated_date,
      slots: row.slots,
      notes: row.notes,
      testedType: "community_tested",
    }));

    const pullRate = findPullRateForSet({
      setName: selected.groupName,
      groupId: selected.groupId,
      ownerEntries: ownerPullRates,
      includePrivateOwnerOnly: true,
    });

    const { rawProduct: _omit, ...cleanSelected } = selected;

    return res.status(200).json({
      ok: true,
      migrationRequired: Boolean(ownerRatesRes.migrationRequired || historyRes.migrationRequired),
      migrationMessage: ownerRatesRes.message || historyRes.message || null,
      sourceUpdatedAt,
      photoRead,
      match: {
        status: match.status,
        confidence: match.confidence,
        matchType: match.matchType,
        message: match.message,
        selected: cleanSelected,
      },
      productDetails: rawDetails,
      tcgdexSet,
      comparableSealed,
      cards: ranked,
      pullRate,
      sealedHistory: historyRes.history || [],
    });
  } catch (err: any) {
    const status = Number.isInteger(err?.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error("[card-intel/set-lookup] failed:", err?.message);
    return res.status(status).json({
      ok: false,
      error: status < 500 ? err.message : "Could not look up that sealed product right now.",
    });
  }
}
