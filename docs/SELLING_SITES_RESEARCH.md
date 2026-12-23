# Selling Sites Research (Collectibles, Cards, Comics, Toys & Diecast)

Checked: `2026-12-22`  
Machine-readable source of truth: [`config/selling-sites-research.json`](../config/selling-sites-research.json)

## Overview

- **Already in the app:** 28 channels (10 API + 18 manual)
- **New sites researched:** 53 sites total
  - **5 `api_open` sites** (self-serve keys; NOT added to the manual draft group — listed in [Connectors to build next](#connectors-to-build-next-api_open))
  - **38 actionable manual / non-open-API sites** (US individual sellers allowed; added to `MANUAL_PLATFORMS` in `lib/channels/manualPackage.js` and `CHANNELS` in `lib/channels/registry.js` with `mode: "manual"`)
  - **10 researched & excluded from draft group** (price trackers, buying proxies, EU-only, Japan in-person-only, or licensed auction-house-only venues)
- **Total new sites with an API:** 12 (`5 api_open`, `2 api_approval`, `5 api_partner_only`)

---

## Already in the App

Skipped here because they already exist in `lib/channels/registry.js` or `lib/channels/manualPackage.js`:

- **API channels (10):** eBay (`ebay`), Etsy (`etsy`), Facebook Marketplace (`facebook`), Instagram (`instagram`), Bonanza (`bonanza`), Shopify (`shopify`), WooCommerce (`woocommerce`), Amazon Seller Central (`amazon`), TikTok Shop (`tiktok-shop`), Whatnot (`whatnot`).
- **Manual channels (18):** OfferUp (`offerup`), Craigslist (`craigslist`), Mercari (`mercari`), Poshmark (`poshmark`), Pinterest (`pinterest`), AbeBooks (`abeBooks`), Alibris (`alibris`), Reverb (`reverb`), Discogs (`discogs`), Depop (`depop`), Vinted (`vinted`), Grailed (`grailed`), Vestiaire Collective (`vestiaire`), The RealReal (`realreal`), StockX (`stockx`), GOAT (`goat`), Mercado Libre (`mercadoLibre`), 5Miles (`fiveM`).

---

## Lane 1: Trading Cards (Pokemon, Sports, MTG, Yu-Gi-Oh)

| Site | Best For | How Hard to Start | Who Can Sell | Fees (Plain Words) | Payout Speed | API Status | Listing Format & Web Posting | Confidence | Source |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **TCGplayer** | Pokemon, MTG, Yu-Gi-Oh, Lorcana, One Piece singles & sealed | instant | Individual US sellers (Levels 1–4) & stores | 10.75% commission on item (cap $75/item) + 2.5% + $0.30 on order total | Mon & Thu (~24h after delivery/EDD; ~4 biz days to bank) | `api_partner_only` | Web portal; catalog-matched; Listings with Photos: 255-char title, up to 5 JPG photos (min 750px, max 15MB) | verified | [TCGplayer Fees](https://help.tcgplayer.com/hc/en-us/articles/201357836-Fees) |
| **Mana Pool** | Magic: The Gathering singles & sealed | instant | Individual US sellers & stores | 5% on item (cap $50/item; 0% on shipping) + 2.9% + $0.30 processing | Direct deposit Tue & Thu | `api_open` | Web portal + CSV + API; catalog-matched MTG | verified | [Mana Pool](https://manapool.com/sell) |
| **CollX** | Fast mobile-scanned sports & TCG cards | needs an app | Individual US sellers (app onboarding; web Seller Hub) | 10% seller fee (processing absorbed; lower on Pro/Gold) | After delivery confirmation / buyer acceptance | `no_api` | App-first scan + web Seller Hub; front/back scans; integrated labels | verified | [CollX](https://www.collx.app/) |
| **MySlabs** | Graded slabs, sealed wax & raw/slabbed comics at low fees | needs approval | Approved individual & dealer sellers | 1–2% slabs/wax, ~3% raw + ~3.49% + $0.49 processing (buyer pays 1%) | Via connected Stripe/PayPal on completion | `api_partner_only` | Web posting; vertical flat cropped slab cover photo, legible cert #, no stands/watermarks | verified | [MySlabs](https://www.myslabs.com/) |
| **Fanatics Collect** | Vaulted graded cards & comics (BIN + Weekly/Premier auctions) | instant | Individual & commercial consignors mailing to Vault | BIN: 6% (<=120% FMV, else ~15%); Auctions: 0% seller fee; 0% fee in FanCash | Bank after buyer settlement, or FanCash | `no_api` | Web Vault portal; Fanatics photos & catalogs items | verified | [Fanatics Collect](https://www.fanaticscollect.com/) |
| **COMC** | Hands-off mail-in consignment for sports & TCG singles | instant | Individual & dealer mail-in consignors | Upfront per-card processing + 5% sale fee + 10% cash-out fee (0% for COMC credit) | Instant COMC Credit; cash-out takes 10% fee | `no_api` | Web portal; COMC scans & lists every card | verified | [COMC Selling](https://www.comc.com/Selling) |
| **Alt** | Mid-to-high-end vaulted slabs (PSA/BGS/SGC/CGC) | instant | Individual sellers mailing slabs to Alt Vault | BIN: 14% ($1–$249), 9% ($250–$7,499), 7% ($7.5k–$10k), 5% ($10k+); Auctions: 0% seller fee; free storage | ACH via Stripe after buyer settlement | `no_api` | Web/app Vault portal; Alt images slabs | verified | [Alt](https://www.alt.xyz/) |
| **Beckett Marketplace** | Sports & gaming card dealers with deep catalog | needs approval | Approved commercial dealers (must apply with CC on file) | ~8% dealer commission (custom terms) + ~3% processing | Not publicly stated | `no_api` | Web dealer portal & bulk upload files; catalog-matched | unverified | [Beckett Marketplace](https://marketplace.beckett.com/) |
| **Goldin** | High-value graded cards, comics & collectibles (Weekly/Elite auctions) | needs approval | Individual consignors meeting auction minimums | Tiered consignment fee (buyer pays buyer's premium); BIN discontinued | ACH, check, or wire after buyer payment clears | `no_api` | Web consignment portal; Goldin photos & catalogs | verified | [Goldin](https://goldin.co/sell) |
| **Arena Club** | Vaulted graded cards sold in Showrooms (BIN, offers, auctions, buyback) | instant | Individual collectors vaulting cards in Oregon vault | 10% seller fee (~10% buyback fee); ~$1/card + shipping retrieval | Stripe bank/debit payout after sale clears | `no_api` | Web & app Showroom; Arena Club images cards | verified | [Arena Club](https://arenaclub.com/) |
| **Courtyard.io** | Vaulted graded Pokemon & sports cards (flat 6% fee) | instant | Individual collectors vaulting slabs | 6% flat marketplace fee; free vault storage | Not publicly stated | `no_api` | Web vault marketplace; Courtyard images slabs | verified | [Courtyard.io](https://courtyard.io/) |
| **Sportlots** | High-volume low-to-mid-end sports singles ($0.18 min) | instant | Individual US sellers | Sliding monthly volume fee: 75% (<$5/mo) down to 15% ($1,500+/mo); $0.15/auction + PayPal fees | Monthly on 1st via PayPal, or immediate credit (checks capped $599/yr) | `no_api` | Web portal; catalog-matched; ship within 5–10 days max | verified | [Sportlots Fees](https://www.sportlots.com/inven/help/sellfees.tpl) |
| **Cardsphere** | MTG singles matched to funded buyer want lists | instant | Individual MTG sellers | 3% trade/sale fee + ~10% cash-out fee (0% if buying cards) | Account balance on receipt; manual cash-out | `no_api` | Web Haves list; catalog-matched | verified | [Cardsphere](https://www.cardsphere.com/) |
| **Veriswap** | Escrow-backed trades & cash sales of graded slabs | needs an app | Individual collectors & dealers | ~2.7%–3.4% base cash sale fee (tier/type dependent) | Stripe direct deposit upon completion | `no_api` | Mobile app + web; cert lookup + hub/vault escrow | verified | [Veriswap](https://www.veriswap.com/) |
| **Fanatics Live** | Live-streamed sports/TCG breaks & singles | needs approval | Approved US residents 18+ | 6% (<=120% FMV) up to ~12% above market | Stripe Connect after settlement | `no_api` | App-first live streaming (no standard web listing form) | verified | [Fanatics Live](https://www.fanatics.live/) |
| **Loupe** | Curated live sports card breaks & Loupe Market singles | needs approval | Vetted breakers & card shops | ~5% C2C or tiered fee on item + shipping | Not publicly stated | `no_api` | Mobile app only | verified | [Loupe](https://www.loupetheapp.com/) |
| **Drip** | Live-streamed Pokemon, MTG, sports & collectibles | needs approval | Approved live sellers on dripshop.live | Commission + Stripe processing (shown in onboarding) | Stripe Connect after completion | `no_api` | Web & mobile live shopping | unverified | [Drip](https://www.dripshop.live/) |
| **Card Kingdom (Buylist)** | Fast bulk cash or +30% store-credit MTG buylist | instant | Any individual shipping cards | 0% seller fee (buylist prices; seller pays inbound shipping) | Graded 2–5 biz days; PayPal/credit within 24h | `no_api` | Web buylist cart; no photos needed | verified | [Card Kingdom Buylist](https://www.cardkingdom.com/purchasing/mtg_singles) |
| **Troll and Toad (Buylist)** | Multi-game buylist (Pokemon, Yu-Gi-Oh, MTG, miniatures) | instant | Any individual via web cart/CSV | 0% seller fee (buylist prices; seller pays inbound shipping) | Slow/variable (1–3+ weeks; verify before shipping) | `no_api` | Web buylist cart / CSV; no photos needed | verified | [Troll and Toad Buylist](https://www.trollandtoad.com/buylist/) |
| **Star City Games (Buylist)** | MTG, Pokemon, Lorcana, Star Wars: Unlimited buylist | instant | Any individual via Sell Cart/CSV | 0% seller fee (+30% store credit bonus when available) | PayPal/check/credit after grading (cash sometimes paused) | `no_api` | Web Sell Cart / CSV; postmark within 2 biz days | verified | [Star City Games Buylist](https://sellyourcards.starcitygames.com/) |
| **eBid** | Multi-lane collectibles, cards, comics, toys, diecast | instant | Individual & business sellers | 0%–5% FVF by tier + payment processor fees | Direct to seller PayPal/gateway | `unverified` (API docs link dead 2026-12-22) | Web; 80-char title, 500,000-char desc, 12+ photos | verified | [eBid Selling](https://www.ebid.net/us/help_selling.php) |
| **District** | Collector communities & live shows (cards, toys, comics, diecast) | instant | Individual sellers in District communities | ~5% commission + Stripe (2.9%+$0.30) or PayPal (3.49%+$0.49) | ~48h after confirmed delivery (1-day for 1k+ trusted) | `no_api` | Web & app listings + live shows | verified | [District](https://district.net/) |
| **Palmstreet** | Live shows, purges & shop listings for cards & collectibles | needs an app | Individual sellers (Stripe KYC) | $0/mo; 6.9% on item+shipping + 2.9%+$0.30 Stripe | Stripe Connect after deductions | `no_api` | App live shows + desktop Seller Hub | verified | [Palmstreet](https://palmstreet.app/) |
| **Delcampe** | International collectibles buyers (cards, comics, toys, diecast) | instant | Individual & professional sellers | 0% standard seller commission (fee on buyer checkout); EUR 19.95/mo for Pro API Pass | PayPal or Mangopay wallet | `api_approval` | Web + Pro API; 120-char plain title, 1–99 photos, no HTML links | verified | [Delcampe Developer](https://developers.delcampe.net/) |
| **Catawiki** | Curated global auctions for rare cards, comics, toys & diecast | needs approval | US individuals & pros (Stripe/Payoneer KYC; expert lot approval) | $0 submit; 12.5% seller fee (buyer pays ~9% + shipping) | After delivery; daily/weekly/bi-weekly/monthly schedule | `no_api` | Web submission; structured fields, min 5 photos required | verified | [Catawiki Seller Fees](https://www.catawiki.com/en/help/seller-fees) |
| **Facebook Groups** | Zero-fee collector Buy/Sell/Trade groups | instant | Any Facebook user joining collector groups | 0% group fee (PayPal G&S ~2.99%–3.49% if shipping) | Instant from buyer (PayPal G&S / local cash) | `no_api` | Web & app; 99-char sale title, up to 10 photos (timestamp often required) | verified | [Facebook Groups Help](https://www.facebook.com/help/116393198446749) |

---

## Lane 2: Comics

| Site | Best For | How Hard to Start | Who Can Sell | Fees (Plain Words) | Payout Speed | API Status | Listing Format & Web Posting | Confidence | Source |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **HipComic** | Raw & graded comic books and comic collectibles | instant | Individual collectors & shops (plan from $4.95/mo) | $4.95–$99.95/mo + 9.95% fee (cap $350/item); $0 BIN, $0.05 auction | Dashboard payout (PayPal/ACH/check after clearing) | `api_open` | Web + mobile comic scanner + CSV + REST API | verified | [Hip eCommerce API](https://hip-ecommerce.readme.io) |
| **MyComicShop** | Consignment (cross-listed to eBay), auctions & buylist | instant | Individuals (any slab or raw $50+ for consignment; buylist for lower) | 8%–10% consignment commission; 0% on buylist; partial shipping rebates | Check, PayPal, or store credit (bonus on buylist credit) | `no_api` | Web portal; MyComicShop scans & lists | verified | [MyComicShop](https://www.mycomicshop.com/webuycomics) |
| **ComicConnect** | High-value key graded comics & original art | needs approval | Individual consignors with qualifying books | 10% standard (5%–8% on $25k+); possible $15–$45 imaging fee; 20% buyer premium | ~30–45 days after auction close | `no_api` | Web consignment inquiry; ComicConnect scans lots | verified | [ComicConnect](https://www.comicconnect.com/sell) |
| **ComicLink** | Key graded comics & original art (Auctions & Exchange) | needs approval | Individual consignors | 10% standard commission (negotiable on high-value lots) | ~30–45 days after close via check/direct deposit | `no_api` | Web consignment form; ComicLink scans lots | verified | [ComicLink](https://www.comiclink.com/sell.asp) |
| **Shortboxed** | Fast mobile/web sales of raw & graded comics | needs an app | Individual US collectors & dealers | 10% flat seller fee (prepaid label included); ~13% PSA Grade & Sell | After comic ships & delivery confirmed | `no_api` | Mobile app + web; cover & cert photos | verified | [Shortboxed](https://shortboxed.com/) |
| **Atomic Avenue** | Back-issue comics with $0 monthly fee | instant | Individual collectors & shops (US PayPal) | $0 listing, $0/mo; $0.50 + 15% all-inclusive commission | Daily to PayPal, 14 days after tracked shipment | `no_api` | Web & ComicBase sync; ship within 2 biz days | verified | [Atomic Avenue](https://atomicavenue.com/info/Selling.aspx) |
| **Comic Collector Live** | Large back-issue storefronts with flat monthly fee | needs approval | Dealers/collectors on CCL Storefront plan | Flat monthly/annual subscription + payment processor (~2.9%+$0.30) | Direct via PayPal/card gateway | `no_api` | Web/software database storefront | unverified | [Comic Collector Live](https://www.comiccollectorlive.com/) |
| **Heritage Auctions** | High-grade CGC keys ($1,000+ consignments) | needs approval | Individual consignors ($1,000–$5,000 min) | Negotiated: ~15% weekly, ~10% or lower Signature | ~45 days after auction close (comics) | `api_partner_only` | Web appraisal/consignment; Heritage catalogs | verified | [Heritage Auctions](https://www.ha.com/free-appraisals.s) |
| **MySlabs** | Slabbed & raw key comics at 1–3% commission | needs approval | Approved individual sellers | 1–2% slabs, ~3% raw + ~3.49%+$0.49 processing | Stripe/PayPal on completion | `api_partner_only` | Web; clean vertical cropped slab cover photo | verified | [MySlabs](https://www.myslabs.com/) |
| **Fanatics Collect** | Vaulted graded comics (BIN & Weekly/Premier auctions) | instant | Individual vault consignors | 6% BIN (<=120% FMV) / 0% Auction / 0% FanCash | Bank after settlement or FanCash | `no_api` | Web Vault portal | verified | [Fanatics Collect](https://www.fanaticscollect.com/) |
| **Goldin** | High-end graded key comics (Weekly/Elite auctions) | needs approval | Individual consignors | Tiered consignment fee | ACH/check/wire after buyer pays | `no_api` | Web consignment portal | verified | [Goldin](https://goldin.co/sell) |
| **TCGplayer** | Select comic/pop-culture listings alongside TCG | instant | Individual US sellers | 10.75% (cap $75) + 2.5% + $0.30 | Mon & Thu after delivery/EDD | `api_partner_only` | Web portal; 255-char title, 5 photos | verified | [TCGplayer Fees](https://help.tcgplayer.com/hc/en-us/articles/201357836-Fees) |
| **eBid** | Low-fee comic & collectible listings | instant | Individual & business sellers | 0%–5% FVF + processor fees | Direct to PayPal/gateway | `unverified` (API docs link dead 2026-12-22) | Web; 80-char title, 500k-char desc | verified | [eBid](https://www.ebid.net/us/help_selling.php) |
| **District** | Collector comic communities & live shows | instant | Individual sellers | ~5% + Stripe/PayPal processing | ~48h after delivery | `no_api` | Web & app | verified | [District](https://district.net/) |
| **Delcampe** | European/global comic & collectible buyers | instant | Individual & pro sellers | 0% standard seller fee (buyer fee model) | PayPal / Mangopay | `api_approval` | Web; 120-char plain title, 1–99 photos | verified | [Delcampe](https://developers.delcampe.net/) |
| **Catawiki** | Curated global auctions for rare/vintage comics | needs approval | US individuals & pros (KYC + expert review) | 12.5% seller fee | After delivery (daily–monthly) | `no_api` | Web; min 5 photos | verified | [Catawiki](https://www.catawiki.com/en/help/seller-fees) |
| **Facebook Groups** | Zero-fee comic Buy/Sell/Trade groups | instant | Any Facebook user in BST groups | 0% group fee (+ PayPal G&S if shipping) | Instant from buyer | `no_api` | Web & app; 99-char title, 10 photos | verified | [Facebook Groups](https://www.facebook.com/help/116393198446749) |

---

## Lane 3: Action Figures & Toys

| Site | Best For | How Hard to Start | Who Can Sell | Fees (Plain Words) | Payout Speed | API Status | Listing Format & Web Posting | Confidence | Source |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **BrickLink** | LEGO sets, minifigures & parts | needs approval | Verified sellers (1+ buyer feedback) | $0 listing/monthly; 3% first $500, 2% $500–$1k, 1% >$1k (item subtotal) + processor | Instant to seller PayPal/Stripe | `api_open` | Web + OAuth 1.0a Store API; catalog-matched | verified | [BrickLink API](https://www.bricklink.com/v3/api.page) |
| **Brick Owl** | LEGO sets, minifigures & parts | instant | Individual & business sellers | $0 listing/monthly; ~2.5% flat commission + processor | Instant to seller PayPal/Stripe/Apple/Google Pay | `api_open` | Web + REST API; catalog-matched | verified | [Brick Owl API](https://www.brickowl.com/api_docs) |
| **hobbyDB** | Funko Pops (PPG), action figures, Hot Wheels & collectibles | instant | Individual collectors & shops | ~3%–5% commission (lower/0% on Premium promos) + PayPal | Direct to seller PayPal | `api_approval` | Web catalog-matched listings + custom photos | verified | [hobbyDB API](https://www.hobbydb.com/marketplaces/hobbydb/pages/api) |
| **ToyWiz (Sell / Buylist)** | Direct buy-ins of action figures, Funko & toys | instant | Individual sellers | 0% commission (direct buy-in offer) | Not publicly stated | `no_api` | Web quote/buylist form | unverified | [ToyWiz](https://toywiz.com/) |
| **Transformerland (Sell / Quote)** | Vintage & modern Transformers, G.I. Joe, MOTU, TMNT collections | instant | Individual sellers | 0% commission (direct collection quote) | Not publicly stated | `no_api` | Web collection quote form + photos | verified | [Transformerland](https://www.transformerland.com/sell-toys.html) |
| **Noble Knight Games (Sell / Trade)** | Tabletop miniatures, board games, RPGs & collectibles | instant | Individual sellers | 0% commission; prepaid FedEx label over $100 | Cash or higher-value store credit after inspection | `no_api` | Web sell/trade list form | verified | [Noble Knight](https://www.nobleknight.com/Buy-Sell-Trade) |
| **The Toy Peddler** | Diecast & vintage/modern toy classifieds | instant | Individual collectors & dealers | Upfront ad fee; 0% final value commission | Instant direct from buyer (PayPal) | `no_api` | Web classifieds listing | verified | [The Toy Peddler](https://www.toypeddler.com/) |
| **Heritage Auctions** | High-value vintage toys & pop-culture collectibles ($1k+ min) | needs approval | Individual consignors | ~15% weekly / ~10% or lower Signature | ~45 days after auction close | `api_partner_only` | Web consignment submission | verified | [Heritage Auctions](https://www.ha.com/free-appraisals.s) |
| **Ruby Lane** | Curated vintage toys & dolls (20+ years old only) | needs approval | Vetted vintage/antique dealers | $45/mo + 9.9% (<= $2.5k), 5% ($2.5k–$7.5k), 2.5% (>$7.5k) + 9.9% on shipping + PayPal | Direct to PayPal Business at checkout | `no_api` | Web; recommended 60–80-char title, up to 25 photos (min 750px, max 12MB) | verified | [Ruby Lane](https://www.rubylane.com/info/open-a-shop) |
| **eBid** | General action figures & toys at low fees | instant | Individual & business sellers | 0%–5% FVF + processor fees | Direct to PayPal/gateway | `unverified` (API docs link dead 2026-12-22) | Web; 80-char title, 500k-char desc | verified | [eBid](https://www.ebid.net/us/help_selling.php) |
| **District** | Toy & action figure collector communities & live shows | instant | Individual sellers | ~5% + Stripe/PayPal processing | ~48h after delivery | `no_api` | Web & app | verified | [District](https://district.net/) |
| **Palmstreet** | Live shows & shop listings for toys & collectibles | needs an app | Individual sellers (Stripe KYC) | 6.9% on item+shipping + 2.9%+$0.30 Stripe | Stripe Connect | `no_api` | App live + desktop Seller Hub | verified | [Palmstreet](https://palmstreet.app/) |
| **Delcampe** | International vintage toys & collectibles | instant | Individual & pro sellers | 0% standard seller fee (buyer checkout fee) | PayPal / Mangopay | `api_approval` | Web; 120-char plain title, 1–99 photos | verified | [Delcampe](https://developers.delcampe.net/) |
| **Catawiki** | Curated auctions for vintage & rare toys/figures | needs approval | US individuals & pros (KYC + expert review) | 12.5% seller fee | After delivery | `no_api` | Web; min 5 photos | verified | [Catawiki](https://www.catawiki.com/en/help/seller-fees) |
| **Facebook Groups** | Zero-fee toy & action figure BST groups | instant | Any Facebook user | 0% group fee | Instant from buyer | `no_api` | Web & app; 99-char title, 10 photos | verified | [Facebook Groups](https://www.facebook.com/help/116393198446749) |
| **Nextdoor For Sale & Free** | Local zero-fee toy lots & bulk pickups | instant | Verified local residents | 0% fee | Cash/P2P on local pickup | `no_api` | Web & app; 4,000-char desc, up to 8 photos (min 800x600, max 10MB) | verified | [Nextdoor](https://help.nextdoor.com/s/article/About-For-Sale-Free) |

---

## Lane 4: Hot Wheels & Diecast

| Site | Best For | How Hard to Start | Who Can Sell | Fees (Plain Words) | Payout Speed | API Status | Listing Format & Web Posting | Confidence | Source |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **hobbyDB** | Cataloged Hot Wheels, Redlines, RLC & diecast models | instant | Individual collectors & shops | ~3%–5% commission (lower/0% on Premium promos) + PayPal | Direct to seller PayPal | `api_approval` | Web catalog-matched listings + custom photos | verified | [hobbyDB](https://www.hobbydb.com/marketplaces/hobbydb/pages/api) |
| **The Toy Peddler** | Dedicated Hot Wheels & diecast classifieds (0% commission) | instant | Individual diecast collectors & dealers | Upfront listing fee; 0% final value commission | Instant directly from buyer (PayPal) | `no_api` | Web classifieds listing | verified | [The Toy Peddler](https://www.toypeddler.com/) |
| **Catawiki** | Curated auctions for rare model cars, diecast & vintage Hot Wheels | needs approval | US individuals & pros (KYC + expert review) | 12.5% seller fee | After delivery (daily–monthly) | `no_api` | Web; structured fields, min 5 photos | verified | [Catawiki](https://www.catawiki.com/en/help/seller-fees) |
| **Delcampe** | International model cars, diecast & miniature vehicles | instant | Individual & pro sellers | 0% standard seller fee (buyer checkout fee) | PayPal / Mangopay | `api_approval` | Web; 120-char plain title, 1–99 photos | verified | [Delcampe](https://developers.delcampe.net/) |
| **eBid** | Low-fee Hot Wheels & diecast fixed-price/auction listings | instant | Individual & business sellers | 0%–5% FVF + processor fees | Direct to PayPal/gateway | `unverified` (API docs link dead 2026-12-22) | Web; 80-char title, 500k-char desc | verified | [eBid](https://www.ebid.net/us/help_selling.php) |
| **District** | Diecast & collector communities + live shows | instant | Individual sellers | ~5% + Stripe/PayPal processing | ~48h after delivery | `no_api` | Web & app | verified | [District](https://district.net/) |
| **Facebook Groups** | Zero-fee Hot Wheels & diecast BST groups | instant | Any Facebook user | 0% group fee (+ PayPal G&S if shipping) | Instant from buyer | `no_api` | Web & app; 99-char title, 10 photos | verified | [Facebook Groups](https://www.facebook.com/help/116393198446749) |
| **Nextdoor For Sale & Free** | Local bulk Hot Wheels & diecast lots | instant | Verified local residents | 0% fee | Cash/P2P on local pickup | `no_api` | Web & app; 4,000-char desc, 8 photos | verified | [Nextdoor](https://help.nextdoor.com/s/article/About-For-Sale-Free) |

---

## Lane 5: General Collectibles, Auctions & Communities

| Site | Best For | How Hard to Start | Who Can Sell | Fees (Plain Words) | Payout Speed | API Status | Listing Format & Web Posting | Confidence | Source |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **eBid** | All-around low-fee collectibles marketplace | instant | Individual & business sellers | 0%–5% FVF + processor fees | Direct to PayPal/gateway | `unverified` (API docs link dead 2026-12-22) | Web; 80-char title, 500k-char desc | verified | [eBid](https://www.ebid.net/us/help_selling.php) |
| **District** | Multi-category collector communities & live shows | instant | Individual sellers | ~5% + Stripe/PayPal processing | ~48h after delivery | `no_api` | Web & app | verified | [District](https://district.net/) |
| **Palmstreet** | Live-streaming & shop collectibles | needs an app | Individual sellers (Stripe KYC) | 6.9% on item+shipping + 2.9%+$0.30 Stripe | Stripe Connect | `no_api` | App live + desktop Seller Hub | verified | [Palmstreet](https://palmstreet.app/) |
| **hobbyDB** | Cataloged pop-culture collectibles, Funko, diecast, toys | instant | Individual collectors & shops | ~3%–5% commission + PayPal | Direct to PayPal | `api_approval` | Web catalog-matched listings | verified | [hobbyDB](https://www.hobbydb.com/marketplaces/hobbydb/pages/api) |
| **Heritage Auctions** | Marquee high-value collectibles ($1k–$5k+ minimums) | needs approval | Individual consignors | ~15% weekly / ~10% or lower Signature | 30–45 days after auction close | `api_partner_only` | Web consignment submission | verified | [Heritage Auctions](https://www.ha.com/free-appraisals.s) |
| **Goldin** | High-value pop-culture & sports collectibles auctions | needs approval | Individual consignors | Tiered consignment fee | ACH/check/wire after buyer payment | `no_api` | Web consignment portal | verified | [Goldin](https://goldin.co/sell) |
| **Ruby Lane** | Vintage (20+ yrs) & antique collectibles | needs approval | Vetted dealers | $45/mo + 9.9%/5%/2.5% tiered + 9.9% on shipping + PayPal | Direct to PayPal Business | `no_api` | Web; up to 25 photos (min 750px, max 12MB) | verified | [Ruby Lane](https://www.rubylane.com/info/open-a-shop) |
| **Delcampe** | International collectibles (cards, comics, toys, stamps, postcards) | instant | Individual & pro sellers | 0% standard seller fee (buyer fee model) | PayPal / Mangopay | `api_approval` | Web; 120-char plain title, 1–99 photos | verified | [Delcampe](https://developers.delcampe.net/) |
| **Catawiki** | Curated global online auctions for special collectibles | needs approval | US individuals & pros (KYC + expert review) | 12.5% seller fee | After delivery (daily–monthly) | `no_api` | Web; min 5 photos | verified | [Catawiki](https://www.catawiki.com/en/help/seller-fees) |
| **Facebook Groups** | Zero-fee niche collector BST groups | instant | Any Facebook user | 0% group fee | Instant from buyer | `no_api` | Web & app; 99-char title, 10 photos | verified | [Facebook Groups](https://www.facebook.com/help/116393198446749) |
| **Nextdoor For Sale & Free** | Local zero-fee neighborhood collectibles | instant | Verified local residents | 0% fee | Cash/P2P on local pickup | `no_api` | Web & app; 4,000-char desc, 8 photos | verified | [Nextdoor](https://help.nextdoor.com/s/article/About-For-Sale-Free) |

---

## Connectors to Build Next (`api_open`)

Ordered by how many of Joshua's 5 lanes each platform covers. These are **NOT** added to the manual draft group because they offer real self-serve APIs we can wire directly once Joshua generates keys.

| Priority | Site | Lanes Covered | Capabilities | How Joshua Gets a Key | Env Var Names | Official Docs |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| - | **eBid (UNVERIFIED: API docs link returns 404, confirm with eBid before building)** | **5 / 5** (Cards, Comics, Toys, Diecast, Collectibles) | Create/edit listings, read bids/orders, browse categories | Create an eBid Seller account, register a free developer account on the eBid Developer Portal for `AppId` + `AppKey`, then authenticate via `GetSessionID` -> login -> `GetLoginKey`. | `EBID_APP_ID`, `EBID_APP_KEY`, `EBID_LOGIN_KEY` | [eBid API Help](https://www.ebid.net/us/help_api.php) |
| 2 | **HipComic** | **2 / 5** (Comics, Collectibles) | Create/update listings, manage store, read sales/orders | Sign up for a HipComic seller plan (starts at $4.95/mo) and register an app via Hip eCommerce docs to receive a self-serve provisional API key (10,000 req/day, 10 req/sec). | `HIPCOMIC_API_KEY` | [Hip eCommerce Docs](https://hip-ecommerce.readme.io) |
| 3 | **Mana Pool** | **1 / 5** (Trading Cards — MTG) | Manage inventory, search catalog, read/fulfill orders | Open a Mana Pool seller account, link Stripe payouts, and create a self-serve token at `manapool.com/seller/integrations/manapool-api`. | `MANAPOOL_API_TOKEN` | [Mana Pool API](https://manapool.com/api/docs/v1) |
| 4 | **BrickLink** | **1 / 5** (Action Figures & Toys — LEGO) | Inventory CRUD, catalog, orders, coupons | Open a BrickLink store (requires 1+ buyer feedback), go to My BrickLink -> Settings -> API, register as developer, add Access Token for your IP, and copy all 4 OAuth 1.0a keys. | `BRICKLINK_CONSUMER_KEY`, `BRICKLINK_CONSUMER_SECRET`, `BRICKLINK_TOKEN`, `BRICKLINK_TOKEN_SECRET` | [BrickLink API](https://www.bricklink.com/v3/api.page) |
| 5 | **Brick Owl** | **1 / 5** (Action Figures & Toys — LEGO) | Inventory CRUD, orders, catalog, store fees | Open a Brick Owl account, go to User Profile -> API Keys, click Add API Key, check Inventory + Orders permissions, and copy the 64-char key. | `BRICKOWL_API_KEY` | [Brick Owl API](https://www.brickowl.com/api_docs) |

---

## Needs Joshua to Apply for a Key (Plain Words)

### APIs That Require Approval, Partner Status, or a Paid Plan (Already Added to Manual Draft Group Today)
1. **Delcampe (`api_approval`)** — Has a full modern REST API (`https://developers.delcampe.net`), but API keys require upgrading to a **Professional store** and paying **EUR 19.95/month** for the **API Pass** (under My Store -> API Pass). Until you want to pay for that pass, use the manual listing package. Env var when ready: `DELCAMPE_API_KEY`.
2. **hobbyDB (`api_approval`)** — Has a REST API (`https://www.hobbydb.com/marketplaces/hobbydb/pages/api`), but you have to submit a project proposal and they typically charge a **~$1,200 setup fee + monthly fee** unless they approve a strategic traffic partnership. Use the manual draft group for now. Env var if ever approved: `HOBBYDB_API_KEY`.
3. **TCGplayer (`api_partner_only`)** — Official developer API (`https://docs.tcgplayer.com`) is **closed to new individual applicants**; only legacy keys and approved POS partners keep access. Use TCGplayer's web Seller Portal with our manual package (and keep an eye on partner announcements). Env vars if ever granted: `TCGPLAYER_PUBLIC_KEY`, `TCGPLAYER_PRIVATE_KEY`.
4. **MySlabs (`api_partner_only`)** — First apply for manual seller approval at `https://www.myslabs.com/sell/`. Once approved, account settings expose a Client ID and Client Secret (`MYSLABS_CLIENT_ID`, `MYSLABS_CLIENT_SECRET`), but those keys are mainly for reading/importing sales into partner tools, with no public self-serve listing-creation docs. Use the manual draft package to list.
5. **Heritage Auctions (`api_partner_only`)** — Partner/Dealer Direct feeds are restricted to high-volume commercial partners. Submit individual high-value lots through `https://www.ha.com/free-appraisals.s`. Env var if ever partnered: `HERITAGE_PARTNER_API_KEY`.

### Seller Accounts That Need Manual Approval Before First Manual Listing
- **MySlabs** — Apply to become an approved seller on `myslabs.com/sell/`.
- **Beckett Marketplace** — Apply for a dealer account through Beckett Marketplace administration (credit card on file required).
- **Fanatics Live** — Apply as a US seller/breaker on `fanatics.live`.
- **Loupe** — Apply for Loupe Market (singles) or Live Breakers on `loupetheapp.com`.
- **Drip** — Apply for live seller onboarding on `dripshop.live`.
- **Catawiki** — Complete one-time Stripe/Payoneer identity verification; each lot is approved by an expert before auction.
- **Ruby Lane** — Apply to open a shop with proof of existing vintage/antique selling history (vintage 20+ yrs only; $45/mo).
- **Goldin / Heritage Auctions / ComicConnect / ComicLink** — Submit consignment details for approval (best for higher-value cards, key comics, and marquee toys).

---

## Researched — Not Direct US Individual Selling Venues (Excluded from Draft Group)

Documented here so Joshua doesn't waste time trying to list on them directly:

| Site | Why Excluded | API Status | Source |
| :--- | :--- | :--- | :--- |
| **Cardmarket** | EU-only sellers; requires a European address and SEPA/IBAN bank account (USD unsupported). | `api_partner_only` | [Cardmarket Help](https://www.cardmarket.com/en/Pokemon/Help) |
| **Card Ladder** | Sales tracker and price guide ($20/mo Pro), not a marketplace where you list items. | `no_api` | [Card Ladder](https://www.cardladder.com/) |
| **Ludex** | Mobile card scanner that cross-lists onto your own eBay account (no standalone checkout). | `no_api` | [Ludex](https://www.ludex.com/) |
| **Collectors.com / Collectibles.com** | Collection cataloging and valuation platform, not a third-party selling marketplace. | `no_api` | [Collectibles.com](https://www.collectibles.com/) |
| **LiveAuctioneers** | Vetted professional auction houses & galleries only ($525–$895+/event). Individuals must consign through a member house. | `api_partner_only` | [LiveAuctioneers](https://www.liveauctioneers.com/auctioneers/) |
| **Proxibid** | Licensed auction companies and commercial dealers only. | `no_api` | [Proxibid](https://www.proxibid.com/) |
| **HiBid** | Auction companies running Auction Flex software only (~$95/mo + 2%). Individuals consign via local auctioneers. | `no_api` | [HiBid](https://hibid.com/) |
| **Hobbylinc** | Retail hobby shop (scale models/trains/supplies) with no third-party seller marketplace. | `no_api` | [Hobbylinc](https://www.hobbylinc.com/) |
| **Yahoo! Auctions Japan / Buyee** | Buyee is a buying proxy only; Yahoo Auctions Japan requires Japanese residency, phone, and bank to sell. | `no_api` | [Buyee](https://buyee.jp/) |
| **Mandarake** | Buys in person only at physical stores in Japan (no mail-in or online seller portal from the US). | `no_api` | [Mandarake](https://www.mandarake.co.jp/) |

---

## Ideas for Later

- Auto-fill browser helper per site
- Fee calculator per site
