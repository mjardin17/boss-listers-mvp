# SAS fixtures

Hand-trimmed excerpts that follow the ids and classes Amazon's public pages use (productTitle, bylineInfo, corePrice_feature_div,
tabular-buybox, productDetails tables, detailBullets list, aod-offer panel, s-search-result cards). They are NOT saved copies of
live pages: Amazon answered the build box with an empty bot-challenge page (HTTP 202) on 2026-12-05, so no full live page could be
saved. The title / byline / rating markup in `product-amazon-sold.html` is real markup returned for ASIN B07FZ8S74R on 2026-12-05;
everything else is written to the same structure. The tests prove the parsers read that structure. They do not prove Amazon's
current page still matches it: when a live lookup returns fewer fields than expected, send the saved HTML (browser "Save page as")
through `node scripts/sas-lookup.js --page file.html` and fix the parser against the real page.
