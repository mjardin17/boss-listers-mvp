// lib/setupGuide/steps.js
// The six steps of the Setup Guide, in order. Plain data only: the checks
// that decide whether a step is really done live in lib/setupGuide/checks.js,
// and the progress memory lives in lib/setupGuide/progress.js.
//
// Rules for the copy: never ask for a password, token or key. When a key is
// needed, say which setting it goes in and which page to open. Keep sentences
// short; the customer may be reading this on a phone.

const SETUP_STEPS = Object.freeze([
  {
    id: "account",
    order: 1,
    title: "Make your account",
    what: "Your login and your workspace. Everything you list, sync and sell is kept in this workspace.",
    where: { label: "Login page", href: "/login" },
    tap: "Tap Sign up, enter your email and a password you choose, then confirm your email.",
  },
  {
    id: "connect_sites",
    order: 2,
    title: "Connect each selling site",
    what: "Link every marketplace you sell on. Connect at least one. Each site asks you to approve Boss Listers on its own page.",
    where: { label: "Connected accounts", href: "/connected-accounts" },
    tap: "Tap Connect next to a site, sign in to that site, then tap Allow or Approve. Come back here and tap Check again.",
  },
  {
    id: "auto_sync",
    order: 3,
    title: "Turn on automatic stock sync",
    what: "Keeps quantities matching across your sites, so a sale on one site lowers the count everywhere. Stock sync works with eBay and Shopify today.",
    where: { label: "This guide, switch below", href: "/setup-guide" },
    tap: "Flip the Automatic stock sync switch to On. Then tap Run first sync so the app can confirm it works.",
  },
  {
    id: "first_listing",
    order: 4,
    title: "Make your first photo-to-draft listing",
    what: "Take a photo of your item. Boss Listers reads it and drafts the title, description and price. A draft is not live.",
    where: { label: "Omni-Lister", href: "/omni-lister" },
    tap: "Add a photo, tap Analyze, check the details, then tap Save as draft.",
  },
  {
    id: "approve_listing",
    order: 5,
    title: "Review and approve it",
    what: "Read the draft: title, price, photos, condition. Nothing goes live until you approve it.",
    where: { label: "Post everywhere", href: "/upload" },
    tap: "Open your draft, check it, then tap Post. When the confirm box asks, press OK to post for real. Cancel is a test run that posts nothing.",
  },
  {
    id: "see_sales",
    order: 6,
    title: "See where your sales show up",
    what: "Every sale from your connected sites lands on the Orders page, with the buyer, the total and what to ship.",
    where: { label: "Orders", href: "/orders?from=setup-guide" },
    tap: "Tap Orders in the top bar. You'll be marked done once the page has loaded.",
  },
]);

const STEP_IDS = Object.freeze(SETUP_STEPS.map((s) => s.id));

function getStep(id) {
  return SETUP_STEPS.find((s) => s.id === id) || null;
}

module.exports = { SETUP_STEPS, STEP_IDS, getStep };
