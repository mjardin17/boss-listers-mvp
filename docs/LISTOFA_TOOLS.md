# Listofa tools (from Listofa AI, github.com/mjardin17/Ebay-amazon-app)

Offline, free, no keys. Nothing here posts, lists or changes a selling site.

- `lib/listofa/profitCalculator.js`: eBay profit (13.25% + $0.30, 2% promoted ads, postage, cost, margin, ROI), Amazon FBA profit, max buy price. Ported from `src/components/ProfitCalculator.tsx`.
- `lib/listofa/compsSummary.js`: median, low, high and fast / recommended / high-profit prices from sold prices you supply. Listofa's own comps were AI estimates; confirmed eBay sold history needs Marketplace Insights approval, so this never claims confirmed data.
- `lib/listofa/listingWriter.js`: Listofa's listing rules (Cassini eBay title under 80 characters, five-section HTML description, Amazon title under 200, exactly 5 bullets, backend terms under 250 bytes), a free deterministic drafter that invents nothing, a limit checker, and Listofa's model prompt for the existing AI step. Ported from `server.ts` `/api/gemini/analyze-item`.
- `POST /api/listofa/tools` (signed-in users): `{ tool: "profit" | "comps" | "listing" | "max-buy", ... }`.
- Tests: `scripts/test-listofa.js`.

Brought over in the second pass (all research and draft only: nothing posts, buys, lists, or contacts anyone):

- `lib/listofa/vero.js`: VeRO checker (built-in brand and risky-word screen, "compatible with" rule, generic-word swaps; an unknown brand is never called safe). From `VeroCheckerTool.tsx` and `/api/gemini/vero-check`.
- `lib/listofa/boxem.js` + `boxemBrands.json`: Boxem ungating notes (24 brands, 4 vetted distributors, invoice route) as a lookup, plus FBA unit economics. Listofa's own notes, not verified by Amazon. The "auto-ungate" buttons are NOT ported: nothing is sent to Amazon.
- `lib/listofa/arbitrage.js`: arbitrage research agent. Free path scores an idea from the source cost and sold prices you supply; the AI path proposes ideas and every money figure is recomputed here.
- `lib/listofa/sourcing.js`: Temu and Alibaba sold-data scanners as calculators (sell-through, eBay fees, break-even, verdict, tier pricing, freight, duty, batch totals). Freight without a quote uses a labelled assumption.
- `lib/listofa/pinGraphic.js`: Pinterest pin copy (free or AI) and a 1000x1500 SVG pin graphic. Nothing is posted to Pinterest.
- `lib/listofa/listingAi.js` + `aiStep.js`: the listing writer calls BossListers' existing AI step (the same access check and providers as `lib/openaiVision.js`) with Listofa's prompt. No AI configured, an error, or a bad answer falls back to the free draft and says so.
- Routes: `POST /api/listofa/tools` tools `listing-ai`, `vero`, `vero-ai`, `boxem`, `fba`, `temu`, `alibaba`, `arbitrage`, `arbitrage-ai`, `pin-copy`, `pin-copy-ai`, `pin-svg` (plus the first four above).

Skipped: Amazon Creators API ASIN lookup and eBay Marketplace Insights / Browse (they need Amazon or eBay API credentials and approval; confirmed sold history needs eBay commercial approval); Listofa's Gemini key (BossListers uses its own existing AI step); the Boxem bulk "ungater" and FBA shipment-plan simulation (they pretend to act on Amazon); stock photo hotlinks. No migrations.
