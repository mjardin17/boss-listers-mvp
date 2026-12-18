// lib/setupGuide/checks.js
// Decides whether each Setup Guide step is REALLY done. Pure functions: they
// take a facts object (gathered from the real systems in facts.js) and return
// results. No I/O, no clocks, so every rule is unit-tested in
// scripts/test-setup-guide.js.
//
// Hard rule: a step is "done" only when its check passes on the facts it was
// given. Progress memory (progress.js) can never make a step done on its own.
//
// Facts shape (all fields are required; use the empty values for "unknown"):
//   signedIn:        boolean
//   sites:           [{ id, label, status, detail, missingEnv, syncCapable }]
//                    status is a connector status: connected | not_connected |
//                    awaiting_approval | configuration_required | error |
//                    manual_workflow
//   autoSync:        { enabled: boolean, lastSuccessfulSyncAt: string | null }
//   listings:        { hasManualProduct: boolean, hasLivePublish: boolean }
//   orders:          { hasOrders: boolean }
//   visits:          { ordersViewedAt: string | null }

const { SETUP_STEPS } = require("./steps");

const CONNECT_WHERE = Object.freeze({ label: "Connected accounts", href: "/connected-accounts" });

function emptyFacts() {
  return {
    signedIn: false,
    sites: [],
    autoSync: { enabled: false, lastSuccessfulSyncAt: null },
    listings: { hasManualProduct: false, hasLivePublish: false },
    orders: { hasOrders: false },
    visits: { ordersViewedAt: null },
  };
}

function connectedSites(facts) {
  return (facts.sites || []).filter((s) => s.status === "connected");
}

function siteBlockers(site) {
  const label = site.label || site.id;
  switch (site.status) {
    case "awaiting_approval":
      return [{
        kind: "site_approval_missing",
        message: `${label} hasn't approved Boss Listers yet. Open ${label}'s developer or seller page, approve the app, then tap Check again.`,
        where: CONNECT_WHERE,
      }];
    case "configuration_required": {
      const names = (site.missingEnv || []).join(", ");
      return [{
        kind: "key_missing",
        message: `${label} isn't set up on the server yet${names ? ` (missing: ${names})` : ""}. Ask the owner of this Boss Listers install to add these settings. Never paste them into chat.`,
        where: CONNECT_WHERE,
      }];
    }
    case "error":
      return [{
        kind: "site_error",
        message: `${label} didn't answer the check${site.detail ? `: ${site.detail}` : ""}. Wait a few minutes, then tap Check again.`,
        where: CONNECT_WHERE,
      }];
    default:
      return [];
  }
}

function checkAccount(facts) {
  return {
    id: "account",
    done: facts.signedIn === true,
    blockers: facts.signedIn ? [] : [{ kind: "not_signed_in", message: "Sign in first.", where: { label: "Login page", href: "/login" } }],
  };
}

function checkConnectSites(facts) {
  const connected = connectedSites(facts);
  const blockers = [];
  for (const site of facts.sites || []) {
    if (site.status === "connected") continue;
    blockers.push(...siteBlockers(site));
  }
  if (connected.length === 0) {
    blockers.push({ kind: "no_site_connected", message: "Connect at least one selling site to continue.", where: CONNECT_WHERE });
  }
  return { id: "connect_sites", done: connected.length >= 1, blockers };
}

function checkAutoSync(facts) {
  const syncSite = (facts.sites || []).find((s) => s.syncCapable && s.status === "connected");
  const enabled = facts.autoSync.enabled === true;
  const synced = Boolean(facts.autoSync.lastSuccessfulSyncAt);
  const blockers = [];
  if (!syncSite) {
    blockers.push({
      kind: "no_sync_site",
      message: "Stock sync works with eBay and Shopify, so connect one of them first.",
      where: CONNECT_WHERE,
    });
  } else if (!enabled) {
    blockers.push({ kind: "switch_off", message: "Turn the Automatic stock sync switch on." });
  } else if (!synced) {
    blockers.push({ kind: "no_sync_run", message: "The switch is on, but no sync has finished yet. Tap Run first sync." });
  }
  // Done needs the sync site too: a switch on with no eBay connected is not sync.
  return { id: "auto_sync", done: Boolean(syncSite) && enabled && synced, blockers };
}

function checkFirstListing(facts) {
  const done = facts.listings.hasManualProduct === true;
  return {
    id: "first_listing",
    done,
    blockers: done ? [] : [{ kind: "no_listing", message: "No listing yet. Take a photo in Omni-Lister and save it as a draft." }],
  };
}

function checkApproveListing(facts) {
  const done = facts.listings.hasLivePublish === true;
  if (done) return { id: "approve_listing", done: true, blockers: [] };
  if (!facts.listings.hasManualProduct) {
    return { id: "approve_listing", done: false, blockers: [{ kind: "needs_listing_first", message: "Make a draft first (step 4)." }] };
  }
  return {
    id: "approve_listing",
    done: false,
    blockers: [{ kind: "not_approved", message: "Your draft isn't approved yet. Nothing goes live until you tap Post and press OK." }],
  };
}

function checkSeeSales(facts) {
  const done = facts.orders.hasOrders === true || Boolean(facts.visits.ordersViewedAt);
  return {
    id: "see_sales",
    done,
    // Not a blocker: a new shop has no sales yet, and that is normal.
    blockers: [],
    note: done ? "" : "No sales yet is normal. Open Orders once so you know where they will show up.",
  };
}

const CHECKS = Object.freeze({
  account: checkAccount,
  connect_sites: checkConnectSites,
  auto_sync: checkAutoSync,
  first_listing: checkFirstListing,
  approve_listing: checkApproveListing,
  see_sales: checkSeeSales,
});

const ATTENTION_KINDS = Object.freeze(["key_missing", "site_approval_missing"]);

/**
 * Runs every check and returns the step list in guide order.
 * status: "done" | "needs_attention" (a key or site approval is missing) | "todo"
 */
function evaluateSteps(facts) {
  const safe = { ...emptyFacts(), ...facts };
  const results = SETUP_STEPS.map((step) => {
    const check = CHECKS[step.id](safe);
    const needsAttention = !check.done && check.blockers.some((b) => ATTENTION_KINDS.includes(b.kind));
    return {
      id: step.id,
      done: check.done === true,
      status: check.done ? "done" : needsAttention ? "needs_attention" : "todo",
      blockers: check.blockers,
      note: check.note || "",
    };
  });
  const current = results.find((r) => r.status !== "done") || null;
  return { steps: results, currentStepId: current ? current.id : null, completed: results.filter((r) => r.done).length, total: results.length };
}

/**
 * Progress memory. Records firstDoneAt only for steps whose check passed in
 * this run; never for a step that is not done. Returns the rows to write.
 */
function reconcileProgress(previous, evaluated, nowIso) {
  const changes = [];
  for (const result of evaluated.steps) {
    const prev = (previous && previous[result.id]) || {};
    // Only a passing check in this run can start the memory for a step.
    if (result.done && !prev.firstDoneAt) {
      changes.push({ stepId: result.id, firstDoneAt: nowIso, lastCheckedAt: nowIso });
    }
  }
  return changes;
}

module.exports = {
  CHECKS,
  emptyFacts,
  evaluateSteps,
  reconcileProgress,
  checkAccount,
  checkConnectSites,
  checkAutoSync,
  checkFirstListing,
  checkApproveListing,
  checkSeeSales,
};
