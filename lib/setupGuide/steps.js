// lib/setupGuide/steps.js
// Setup Guide steps, in order. Plain data only: the checks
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
  {
    id: "whatnot_setup",
    order: 7,
    title: "Verify Whatnot",
    what: "This check contacts the connected Whatnot seller account. A saved token alone does not count as connected.",
    where: { label: "Connected accounts", href: "/connected-accounts" },
    tap: "If the check is missing or failing, open Connected accounts, connect or reconnect Whatnot, then tap Check again.",
  },
  {
    id: "pinterest_setup",
    order: 8,
    title: "Verify Pinterest",
    what: "This check reads the saved Pinterest connection and requests a real Pinterest profile. A saved token alone does not count as connected.",
    where: { label: "Connected accounts", href: "/connected-accounts" },
    tap: "If the check is missing or failing, open Connected accounts, connect or reconnect Pinterest and approve all requested access, then tap Check again.",
  },
  {
    id: "empire_routes",
    order: 9,
    title: "Configure Empire OS routes",
    what: "The shared, edit and Buddy keys are checked as set or not set. Key values are never shown. The guide also checks the route migration and the 202612180001 stock-schedule migration in the database.",
    where: { label: "Server environment and Supabase migrations", href: "/setup-guide" },
    tap: "Ask the server owner to set any missing EMPIRE_SHARED_KEY, EMPIRE_EDIT_KEY or EMPIRE_BOSSLISTERS_BUDDY_KEY variables, then apply the migrations named in the blockers using the Supabase migration workflow. Do not paste keys into chat.",
  },
  {
    id: "connection_monitor",
    order: 10,
    title: "Verify the six-hour connection monitor",
    what: "The guide checks the Render cron schedule, required server settings, monitor migration and the latest real monitor run. A schedule file alone is not enough.",
    where: { label: "Render cron service and Supabase", href: "/setup-guide" },
    tap: "If the check is missing, deploy the boss-listers-launch-check Render cron service on its six-hour schedule, set LAUNCH_CHECK_BASE_URL and LAUNCH_CHECK_CRON_SECRET on the cron service, apply the Empire routes migration (which creates monitor heartbeats), then wait for a run and tap Check again.",
  },
]);

const STEP_IDS = Object.freeze(SETUP_STEPS.map((s) => s.id));

function getStep(id) {
  return SETUP_STEPS.find((s) => s.id === id) || null;
}

module.exports = { SETUP_STEPS, STEP_IDS, getStep };
