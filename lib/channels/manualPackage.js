// lib/channels/manualPackage.js
// Manual export connector: generates copy-paste-ready, platform-optimized
// listing packages for marketplaces we post to by hand (Facebook
// Marketplace, OfferUp, Craigslist, Mercari, Poshmark, or any other).
// Pure local logic — no external APIs, no credentials, fully functional
// today. This is the fastest path to "operational" while API approvals
// are pending.

const { assertListable } = require("../listingGuards");

const MANUAL_PLATFORMS = Object.freeze({
  facebook: {
    label: "Facebook Marketplace",
    titleMax: 99,
    descriptionMax: 5000,
    supportsShipping: true,
    tone: "casual, friendly, emoji-light",
    categoryHint: "Pick the closest Marketplace category; FB buries bad-category items.",
    postUrl: "https://www.facebook.com/marketplace/create/item",
  },
  offerup: {
    label: "OfferUp",
    titleMax: 50,
    descriptionMax: 1000,
    supportsShipping: true,
    tone: "short and direct — OfferUp buyers skim",
    categoryHint: "OfferUp categories are broad; condition field matters more.",
    // offerup.com/post/ now redirects web visitors to an app-download QR
    // code — OfferUp killed web posting (confirmed live 2026-08-26).
    // Posting is app-only, so this package can't be filled by a browser
    // extension; use the copy/photos here from the OfferUp mobile app instead.
    postUrl: "https://offerup.com/getapp",
  },
  craigslist: {
    label: "Craigslist",
    titleMax: 70,
    descriptionMax: 4000,
    supportsShipping: false,
    tone: "plain text, no emoji, specifics up front — CL buyers distrust fluff",
    categoryHint: "for sale by owner → closest category; wrong section gets flagged.",
    postUrl: "https://post.craigslist.org/",
  },
  mercari: {
    label: "Mercari",
    titleMax: 80,
    descriptionMax: 1000,
    supportsShipping: true,
    tone: "keyword-dense first line; Mercari search weights titles heavily",
    categoryHint: "Use Mercari's brand + category autocomplete exactly.",
    postUrl: "https://www.mercari.com/sell/",
  },
  poshmark: {
    label: "Poshmark",
    titleMax: 80,
    descriptionMax: 1500,
    supportsShipping: true,
    tone: "brand-forward, size prominent, style keywords — Posh is fashion-first",
    categoryHint: "Brand → Category → Size are required and searchable.",
    postUrl: "https://poshmark.com/create-listing",
  },
  pinterest: {
    label: "Pinterest",
    titleMax: 500,
    descriptionMax: 5000,
    supportsShipping: false,
    tone: "visual storytelling, keywords for search, inspiration-focused",
    categoryHint: "Choose a relevant board or let Pinterest auto-categorize.",
    postUrl: "https://www.pinterest.com/pin/create/",
  },
  amazon: {
    label: "Amazon Seller Central",
    titleMax: 200,
    descriptionMax: 2000,
    supportsShipping: true,
    tone: "professional, SEO-friendly, feature-focused — Amazon buyers scan bullet points",
    categoryHint: "Amazon categories are strict; incorrect category can suppress visibility.",
    postUrl: "https://sellercentral.amazon.com/products/new",
  },
  woocommerce: {
    label: "WooCommerce",
    titleMax: 100,
    descriptionMax: 5000,
    supportsShipping: true,
    tone: "detailed product specs, SEO keywords in title, benefits in description",
    categoryHint: "Use your store's product categories; tags help with filtering.",
    postUrl: "https://your-store.com/wp-admin/post-new.php?post_type=product",
  },
  abeBooks: {
    label: "AbeBooks",
    titleMax: 150,
    descriptionMax: 1500,
    supportsShipping: true,
    tone: "book-specific: condition, edition, binding, ISBN — collectors read carefully",
    categoryHint: "Book category and condition rating are critical for visibility.",
    postUrl: "https://www.abebooks.com/books/sell/",
  },
  alibris: {
    label: "Alibris",
    titleMax: 120,
    descriptionMax: 2000,
    supportsShipping: true,
    tone: "detailed book descriptions with edition/binding details, condition clear",
    categoryHint: "Alibris buyers are collectors; condition and edition matter most.",
    postUrl: "https://www.alibris.com/sell/",
  },
  reverb: {
    label: "Reverb",
    titleMax: 100,
    descriptionMax: 2000,
    supportsShipping: true,
    tone: "musical instruments: brand, model, condition, playability — gear nerds know specs",
    categoryHint: "Instrument category and condition heavily impact search visibility.",
    postUrl: "https://reverb.com/sells/new",
  },
  discogs: {
    label: "Discogs",
    titleMax: 150,
    descriptionMax: 1000,
    supportsShipping: true,
    tone: "vinyl/CD specifics: pressing info, jacket condition, plays accurately",
    categoryHint: "Match exact album/artist/pressing in Discogs database for best results.",
    postUrl: "https://www.discogs.com/sell/release/",
  },
  depop: {
    label: "Depop",
    titleMax: 70,
    descriptionMax: 500,
    supportsShipping: true,
    tone: "fashion first: brand, size, fit, vibe — Depop is Gen-Z marketplace",
    categoryHint: "Size and fit tags are searchable; be exact.",
    postUrl: "https://www.depop.com/",
  },
  vinted: {
    label: "Vinted",
    titleMax: 85,
    descriptionMax: 800,
    supportsShipping: true,
    tone: "fashion, honest condition, size exact — Vinted buyers inspect photos carefully",
    categoryHint: "Brand and size are primary search filters.",
    postUrl: "https://www.vinted.com/",
  },
  grailed: {
    label: "Grailed",
    titleMax: 100,
    descriptionMax: 1500,
    supportsShipping: true,
    tone: "men's fashion: designer details, fit, era — Grailed cares about authenticity",
    categoryHint: "Designer and era/decade matter for vintage; authenticity critical.",
    postUrl: "https://www.grailed.com/sell",
  },
  vestiaire: {
    label: "Vestiaire Collective",
    titleMax: 140,
    descriptionMax: 1000,
    supportsShipping: true,
    tone: "luxury fashion: brand cachet, condition impeccable, authenticity paramount",
    categoryHint: "Luxury items: condition and authenticity are non-negotiable.",
    postUrl: "https://www.vestiairecollective.com/sell/",
  },
  realreal: {
    label: "The RealReal",
    titleMax: 120,
    descriptionMax: 1500,
    supportsShipping: true,
    tone: "luxury consignment: brand-led, condition-focused, expertise assumed",
    categoryHint: "Authentication required; condition and authenticity are make-or-break.",
    postUrl: "https://www.therealreal.com/sell",
  },
  stockx: {
    label: "StockX",
    titleMax: 100,
    descriptionMax: 1000,
    supportsShipping: true,
    tone: "sneaker/collectible market: exact model, size, condition, deadstock focus",
    categoryHint: "StockX verifies; condition and authenticity checked before payout.",
    postUrl: "https://stockx.com/sell",
  },
  goat: {
    label: "GOAT",
    titleMax: 100,
    descriptionMax: 1500,
    supportsShipping: true,
    tone: "sneaker-first: model, size, condition, wear level — GOAT buyers nitpick",
    categoryHint: "Exact size and condition level drive GOAT demand.",
    postUrl: "https://www.goat.com/sell",
  },
  shopify: {
    label: "Shopify",
    titleMax: 100,
    descriptionMax: 5000,
    supportsShipping: true,
    tone: "your own store: brand voice, detailed benefits, conversion-focused copy",
    categoryHint: "Use your store's product types and collections.",
    postUrl: "https://your-store.myshopify.com/admin/products/new",
  },
  mercadoLibre: {
    label: "Mercado Libre",
    titleMax: 60,
    descriptionMax: 2000,
    supportsShipping: true,
    tone: "Spanish/LatAm: clear, concise, price-forward — buyers compare quickly",
    categoryHint: "Mercado Libre categories vary by country; pick local category.",
    postUrl: "https://www.mercadolibre.com/",
  },
  fiveM: {
    label: "5Miles",
    titleMax: 90,
    descriptionMax: 1000,
    supportsShipping: true,
    tone: "local marketplace: casual, friendly, community-feel",
    categoryHint: "Local pickup option encouraged; shipping optional.",
    postUrl: "https://5miles.com/",
  },
  tiktokShop: {
    label: "TikTok Shop",
    titleMax: 80,
    descriptionMax: 800,
    supportsShipping: true,
    tone: "viral-first: trendy language, hashtag-friendly, trending appeal",
    categoryHint: "TikTok Shop categories evolving; use trending subcategories.",
    postUrl: "https://seller.tiktok.com/",
  },
  ebid: {
    label: "eBid",
    titleMax: 80,
    descriptionMax: 500000,
    supportsShipping: true,
    tone: "plain and complete: condition, edition, exact item details; low-fee general collectibles buyers",
    categoryHint: "Pick the closest collectibles category; condition and shipping are required fields.",
    postUrl: "https://www.ebid.net/us/sell/",
  },
  tcgplayer: {
    label: "TCGplayer",
    titleMax: 255,
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "accurate card details: set, number, finish, condition, language — TCG buyers filter strictly",
    categoryHint: "Match the exact TCGplayer catalog product; use Listings with Photos for graded or rare singles (max 5 JPGs).",
    postUrl: "https://store.tcgplayer.com/admin/product/manage",
  },
  collx: {
    label: "CollX",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "concise card specs: year, set, player/character, parallel, condition",
    categoryHint: "Scan front and back in the CollX mobile app first, then manage pricing in Seller Hub.",
    postUrl: "https://sellerhub.collx.app/",
  },
  myslabs: {
    label: "MySlabs",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "clean collector specs: year, brand, card/issue #, grader, grade — zero branding or contact info allowed",
    categoryHint: "Requires approved seller account; cover photo must be flat, vertical, closely cropped with legible cert number.",
    postUrl: "https://www.myslabs.com/sell/",
  },
  fanaticsCollect: {
    label: "Fanatics Collect",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "factual slab/comic details for vault submission and Buy Now / Weekly Auction",
    categoryHint: "Vault consignment: submit to Fanatics Collect Vault; price within 120% FMV for 6% Buy Now fee or 0% in FanCash.",
    postUrl: "https://www.fanaticscollect.com/sell",
  },
  comc: {
    label: "COMC",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "concise batch-submission notes; COMC scans and catalogs each card",
    categoryHint: "Mail-in consignment for sports and TCG singles; 5% sale fee + 10% cash-out fee (0% as COMC credit).",
    postUrl: "https://www.comc.com/Selling",
  },
  alt: {
    label: "Alt",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "graded card specs: grading company (PSA/BGS/SGC/CGC), cert number, grade",
    categoryHint: "Vaulted graded cards (free intake over $50); choose Fixed Price or 0%-seller-fee Bi-weekly Auction.",
    postUrl: "https://www.alt.xyz/sell",
  },
  beckett: {
    label: "Beckett Marketplace",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "catalog-accurate sports and gaming card specs with honest condition",
    categoryHint: "Requires approved Beckett dealer account; match exact Beckett catalog entries.",
    postUrl: "https://marketplace.beckett.com/",
  },
  goldin: {
    label: "Goldin",
    titleMax: 80, // unverified default
    descriptionMax: 1500, // unverified default
    supportsShipping: true,
    tone: "high-end consignment notes: provenance, grade, population highlights",
    categoryHint: "Weekly and Elite auctions only (fixed-price marketplace discontinued); best for higher-value cards and comics.",
    postUrl: "https://goldin.co/sell",
  },
  arenaClub: {
    label: "Arena Club",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "graded slab specifics for digital Showroom listing or auction",
    categoryHint: "Vault slabs in Arena Club Oregon vault and list in Showroom (10% seller fee, Stripe payouts).",
    postUrl: "https://arenaclub.com/",
  },
  courtyard: {
    label: "Courtyard.io",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "graded slab specs: Pokemon or sports card, grader, cert, grade",
    categoryHint: "Vaulted slab marketplace with flat 6% seller fee and free vault storage.",
    postUrl: "https://courtyard.io/",
  },
  sportlots: {
    label: "Sportlots",
    titleMax: 80, // unverified default
    descriptionMax: 500, // unverified default
    supportsShipping: true,
    tone: "set-builder precision: sport, year, set, card number, team, condition",
    categoryHint: "Catalog-matched sports singles ($0.18 min); use Auctions ($0.15) if under $25/mo volume.",
    postUrl: "https://www.sportlots.com/",
  },
  cardsphere: {
    label: "Cardsphere",
    titleMax: 80, // unverified default
    descriptionMax: 500, // unverified default
    supportsShipping: true,
    tone: "exact MTG edition, finish (foil/non-foil), language, and strict condition",
    categoryHint: "Add cards to your Haves list to match funded buyer Wants (3% trade fee, ~10% cash-out fee).",
    postUrl: "https://www.cardsphere.com/",
  },
  veriswap: {
    label: "Veriswap",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "clear slab specs and trade/cash value for graded sports & TCG cards",
    categoryHint: "Mobile app + web escrow marketplace (~2.7%-3.4% cash sale fee, Stripe payouts).",
    postUrl: "https://www.veriswap.com/",
  },
  fanaticsLive: {
    label: "Fanatics Live",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "energetic live-show item callout: set, hit/card, grade, condition",
    categoryHint: "Requires approved Fanatics Live seller account; app-based live shows (6% fee within 120% FMV).",
    postUrl: "https://www.fanatics.live/",
  },
  loupe: {
    label: "Loupe",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "short sports/TCG card headline for mobile live breaks or Loupe Market",
    categoryHint: "Requires seller approval for Loupe Market singles or live breaking; mobile app only.",
    postUrl: "https://www.loupetheapp.com/",
  },
  drip: {
    label: "Drip",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "punchy live-auction title for Pokemon, MTG, sports cards, or collectibles",
    categoryHint: "Apply for seller access on dripshop.live; supports live auctions, instant packs, and shop listings.",
    postUrl: "https://www.dripshop.live/",
  },
  cardKingdom: {
    label: "Card Kingdom (Buylist)",
    titleMax: 80, // unverified default
    descriptionMax: 500, // unverified default
    supportsShipping: true,
    tone: "exact MTG set, printing, foil status, and condition for buylist cart",
    categoryHint: "Web buylist cart: 0% seller fee, fast 2-5 biz day grading, PayPal cash or +30% store credit.",
    postUrl: "https://www.cardkingdom.com/purchasing/mtg_singles",
  },
  trollAndToad: {
    label: "Troll and Toad (Buylist)",
    titleMax: 80, // unverified default
    descriptionMax: 500, // unverified default
    supportsShipping: true,
    tone: "exact game, set, card number, and condition for buylist submission",
    categoryHint: "Web buylist cart/CSV for Pokemon, Yu-Gi-Oh, MTG, miniatures; verify current payout turnaround before shipping.",
    postUrl: "https://www.trollandtoad.com/buylist/",
  },
  starCityGames: {
    label: "Star City Games (Buylist)",
    titleMax: 80, // unverified default
    descriptionMax: 500, // unverified default
    supportsShipping: true,
    tone: "exact set, printing, and condition for Sell Cart or CSV upload",
    categoryHint: "MTG, Pokemon, Lorcana, Star Wars: Unlimited buylist; postmark within 2 business days to lock prices.",
    postUrl: "https://sellyourcards.starcitygames.com/",
  },
  myComicShop: {
    label: "MyComicShop",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "comic issue details: series, volume, issue #, variant, grader/raw condition",
    categoryHint: "Consignment (8-10%, cross-listed to eBay; slabs any value, raw $50+) or direct buylist for lower-value issues.",
    postUrl: "https://www.mycomicshop.com/webuycomics",
  },
  comicConnect: {
    label: "ComicConnect",
    titleMax: 80, // unverified default
    descriptionMax: 1500, // unverified default
    supportsShipping: true,
    tone: "key-issue provenance, CGC/CBCS grade, page quality, and notable creator credits",
    categoryHint: "High-value comic & original art consignment auctions (10% standard fee, ~30-45 day payout).",
    postUrl: "https://www.comicconnect.com/sell",
  },
  comicLink: {
    label: "ComicLink",
    titleMax: 80, // unverified default
    descriptionMax: 1500, // unverified default
    supportsShipping: true,
    tone: "key comic and original art specifics: series, issue #, grade, label notes",
    categoryHint: "Consign to Focused/Featured Auctions or ComicLink Exchange (10% standard commission).",
    postUrl: "https://www.comiclink.com/sell.asp",
  },
  shortboxed: {
    label: "Shortboxed",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "clean comic title, issue #, key appearance notes, and honest grade/flaws",
    categoryHint: "Mobile app + web comic marketplace; flat 10% seller fee with prepaid shipping label included.",
    postUrl: "https://shortboxed.com/",
  },
  atomicAvenue: {
    label: "Atomic Avenue",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "accurate comic series, issue #, grade, and defect notes — comic collectors grade strictly",
    categoryHint: "Zero monthly fee ($0.50 + 15% all-inclusive on sale); ship within 2 business days with tracking.",
    postUrl: "https://atomicavenue.com/info/Selling.aspx",
  },
  comicCollectorLive: {
    label: "Comic Collector Live",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "back-issue comic specifics: publisher, title, issue #, variant, grade",
    categoryHint: "Match CCL comic database entry; flat monthly storefront subscription model.",
    postUrl: "https://www.comiccollectorlive.com/",
  },
  toyWiz: {
    label: "ToyWiz (Sell / Buylist)",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "exact toy line, character, sealed/loose status, and packaging condition",
    categoryHint: "Submit action figures, Funko, Pokemon/TCG, or toys to ToyWiz's buying form for a direct buy-in offer.",
    postUrl: "https://toywiz.com/",
  },
  transformerland: {
    label: "Transformerland (Sell / Quote)",
    titleMax: 80, // unverified default
    descriptionMax: 1500, // unverified default
    supportsShipping: true,
    tone: "toy line, character, era, completeness (accessories/weapons/box), and wear",
    categoryHint: "Best for Transformers, G.I. Joe, MOTU, TMNT, and vintage action figure collections; include clear lot photos.",
    postUrl: "https://www.transformerland.com/sell-toys.html",
  },
  nobleKnight: {
    label: "Noble Knight Games (Sell / Trade)",
    titleMax: 80, // unverified default
    descriptionMax: 1500, // unverified default
    supportsShipping: true,
    tone: "game/miniature title, publisher, edition, completeness, and box condition",
    categoryHint: "Submit list via web Buy-Sell-Trade form; prepaid FedEx label provided for accepted lots over $100.",
    postUrl: "https://www.nobleknight.com/Buy-Sell-Trade",
  },
  hobbyDB: {
    label: "hobbyDB",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "collector-precise: casting/variant, blister/box condition, year, edition",
    categoryHint: "Find the exact Hot Wheels, Funko Pop, diecast, or action figure in the hobbyDB catalog and click Sell One.",
    postUrl: "https://www.hobbydb.com/marketplaces/hobbydb/sell",
  },
  toyPeddler: {
    label: "The Toy Peddler",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "Hot Wheels & diecast specifics: casting, series (RLC/Redline/STH/mainline), card/blister condition",
    categoryHint: "Classifieds model: small upfront listing fee, 0% final commission, buyer pays you directly via PayPal.",
    postUrl: "https://www.toypeddler.com/",
  },
  heritageAuctions: {
    label: "Heritage Auctions",
    titleMax: 80, // unverified default
    descriptionMax: 2000, // unverified default
    supportsShipping: true,
    tone: "detailed provenance, grading cert, and rarity notes for consignment appraisal",
    categoryHint: "Best for high-value comics, trading cards, and vintage toys meeting $1,000-$5,000+ consignment minimums.",
    postUrl: "https://www.ha.com/free-appraisals.s",
  },
  district: {
    label: "District",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "community-friendly collectible details with clear condition and shipping weight",
    categoryHint: "Pick the matching collector community (cards, toys, comics, diecast, vintage); ~5% commission + processing.",
    postUrl: "https://district.net/",
  },
  palmstreet: {
    label: "Palmstreet",
    titleMax: 80, // unverified default
    descriptionMax: 1000, // unverified default
    supportsShipping: true,
    tone: "engaging live-show or shop listing title for cards, toys, and collectibles",
    categoryHint: "Complete Stripe KYC in app, then manage shop inventory via Palmstreet Seller Hub (6.9% + processing).",
    postUrl: "https://palmstreet.app/",
  },
  rubyLane: {
    label: "Ruby Lane",
    titleMax: 80, // unverified default
    descriptionMax: 2000, // unverified default
    supportsShipping: true,
    tone: "detailed vintage/antique provenance, era, maker, measurements, and condition",
    categoryHint: "Curated vintage (20+ yrs) and antique toys/collectibles only; up to 25 photos (min 750x750px); $45/mo shop fee.",
    postUrl: "https://www.rubylane.com/info/open-a-shop",
  },
  delcampe: {
    label: "Delcampe",
    titleMax: 120,
    descriptionMax: 2000, // unverified default
    supportsShipping: true,
    tone: "plain-text international collector details — no external image URLs or raw HTML links",
    categoryHint: "0% standard seller fee (buyer fee model); 1-99 photos; strong for cards, comics, vintage toys, and diecast.",
    postUrl: "https://www.delcampe.net/en_US/collectables/sell",
  },
  catawiki: {
    label: "Catawiki",
    titleMax: 80, // unverified default
    descriptionMax: 1500, // unverified default
    supportsShipping: true,
    tone: "factual, hype-free provenance and condition — every lot is reviewed by a Catawiki expert",
    categoryHint: "Minimum 5 high-quality photos required; 12.5% seller fee; strong for rare comics, cards, model cars, and vintage toys.",
    postUrl: "https://www.catawiki.com/en/sell",
  },
  facebookGroups: {
    label: "Facebook Groups",
    titleMax: 99,
    descriptionMax: 5000, // unverified default
    supportsShipping: true,
    tone: "clear collector BST format: item, condition, asking price, shipped/G&S terms",
    categoryHint: "Post in relevant collector Buy/Sell/Trade groups (0% platform fee); include a handwritten timestamp photo if group rules require it.",
    postUrl: "https://www.facebook.com/groups/feed/",
  },
  nextdoor: {
    label: "Nextdoor For Sale & Free",
    titleMax: 70, // unverified default
    descriptionMax: 4000,
    supportsShipping: false,
    tone: "friendly local neighbor tone with pickup area and clear lot details",
    categoryHint: "0% fee local pickup only; up to 8 photos (min 800x600px, max 10MB each).",
    postUrl: "https://nextdoor.com/for_sale_and_free/",
  },
});

function truncate(text, max) {
  if (!text || text.length <= max) return text || "";
  return text.slice(0, max - 1).trimEnd() + "…";
}

/** Keyword extraction: title + brand + condition words, deduped. */
function buildKeywords(product) {
  const source = [product.title, product.brand, product.condition, product.description]
    .filter(Boolean).join(" ").toLowerCase();
  const stop = new Set(["the","a","an","and","or","for","with","of","in","on","to","is","are","this","that","new","used"]);
  const words = source.match(/[a-z0-9][a-z0-9'-]{2,}/g) || [];
  return [...new Set(words.filter((w) => !stop.has(w)))].slice(0, 15);
}

function buildTitle(product, platform) {
  const spec = MANUAL_PLATFORMS[platform];
  const parts = [product.brand, product.title, product.size ? `Size ${product.size}` : null]
    .filter(Boolean);
  // Avoid "Nike Nike Air Max" when the title already leads with the brand.
  const base = parts[0] && parts[1] && parts[1].toLowerCase().startsWith(parts[0].toLowerCase())
    ? parts.slice(1).join(" — ")
    : parts.join(" — ");
  return truncate(base, spec.titleMax);
}

function buildDescription(product, platform) {
  const spec = MANUAL_PLATFORMS[platform];
  const lines = [];
  lines.push(product.description || product.title);
  lines.push("");
  if (product.brand) lines.push(`Brand: ${product.brand}`);
  if (product.size) lines.push(`Size: ${product.size}`);
  if (product.condition) lines.push(`Condition: ${product.condition}`);
  if (product.sku) lines.push(`Ref: ${product.sku}`);
  lines.push("");
  if (spec.supportsShipping) {
    lines.push("Ships fast with tracking. Local pickup also available.");
  } else {
    lines.push("Local pickup — cash or agreed payment on pickup. First come, first served.");
  }
  if (platform === "poshmark") lines.push("Bundle for a private discount!");
  if (platform === "craigslist") lines.push("Serious inquiries only please. No holds without deposit.");
  return truncate(lines.join("\n"), spec.descriptionMax);
}

const PHOTO_CHECKLIST = [
  "Front, straight-on, natural light",
  "Back",
  "Brand/size tag close-up",
  "Any flaws close-up (honesty prevents returns/disputes)",
  "In-use or styled shot if possible",
  "All angles for items over $50",
];

/**
 * Builds the full manual listing package for one product on one platform.
 * @param {object} product row from the shared `products` table (+ optional brand/size)
 * @param {string} platform key of MANUAL_PLATFORMS
 */
function buildManualPackage(product, platform) {
  assertListable(product);
  const spec = MANUAL_PLATFORMS[platform];
  if (!spec) {
    const err = new Error(`Unknown manual platform: ${platform}. Supported: ${Object.keys(MANUAL_PLATFORMS).join(", ")}`);
    err.statusCode = 400;
    throw err;
  }
  return {
    platform,
    platformLabel: spec.label,
    postUrl: spec.postUrl,
    sku: product.sku,
    fields: {
      title: buildTitle(product, platform),
      description: buildDescription(product, platform),
      price: typeof product.price === "number" ? product.price.toFixed(2) : String(product.price || ""),
      condition: product.condition || "",
      categorySuggestion: spec.categoryHint,
      itemSpecifics: {
        brand: product.brand || "",
        size: product.size || "",
        sku: product.sku || "",
      },
      shippingText: spec.supportsShipping
        ? "Shipping available (buyer pays unless promo) + local pickup"
        : "Local pickup only",
      keywords: buildKeywords(product),
    },
    images: [product.image_url, ...(product.extra_images || [])].filter(Boolean),
    photoChecklist: PHOTO_CHECKLIST,
    toneGuide: spec.tone,
    limits: { titleMax: spec.titleMax, descriptionMax: spec.descriptionMax },
    generatedAt: new Date().toISOString(),
  };
}

/** CSV export: one row per (product, platform) package. */
function packagesToCsv(packages) {
  const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = ["sku","platform","title","description","price","condition","shipping","keywords","image_urls","post_url"];
  const rows = packages.map((p) => [
    p.sku, p.platformLabel, p.fields.title, p.fields.description, p.fields.price,
    p.fields.condition, p.fields.shippingText, p.fields.keywords.join(" "),
    p.images.join(" "), p.postUrl,
  ].map(esc).join(","));
  return [header.join(","), ...rows].join("\r\n");
}

module.exports = { MANUAL_PLATFORMS, buildManualPackage, packagesToCsv };
