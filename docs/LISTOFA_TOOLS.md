# Listofa tools (from Listofa AI, github.com/mjardin17/Ebay-amazon-app)

Offline, free, no keys. Nothing here posts, lists or changes a selling site.

- `lib/listofa/profitCalculator.js`: eBay profit (13.25% + $0.30, 2% promoted ads, postage, cost, margin, ROI), Amazon FBA profit, max buy price. Ported from `src/components/ProfitCalculator.tsx`.
- `lib/listofa/compsSummary.js`: median, low, high and fast / recommended / high-profit prices from sold prices you supply. Listofa's own comps were AI estimates; confirmed eBay sold history needs Marketplace Insights approval, so this never claims confirmed data.
- `lib/listofa/listingWriter.js`: Listofa's listing rules (Cassini eBay title under 80 characters, five-section HTML description, Amazon title under 200, exactly 5 bullets, backend terms under 250 bytes), a free deterministic drafter that invents nothing, a limit checker, and Listofa's model prompt for the existing AI step. Ported from `server.ts` `/api/gemini/analyze-item`.
- `POST /api/listofa/tools` (signed-in users): `{ tool: "profit" | "comps" | "listing" | "max-buy", ... }`.
- Tests: `scripts/test-listofa.js`.

Not brought over yet: Boxem ungating engine, arbitrage research agent, Alibaba/Temu scanners, Vero checker, pin graphics.
