"use strict";

// scripts/test-buddy-parity.js
// Enforces Buddy feature parity across pages/, app/, pages/api/, and app/api/.
//
// FAILS when:
//  - Any NEW action route in pages/api or app/api has neither a Buddy tool in
//    lib/buddy/tools.ts nor an explicit entry with a concrete reason in
//    PARITY_EXEMPTIONS (lib/buddy/parity.js).
//  - Any exemption is missing a concrete reason.
//  - Any route-to-tool mapping references a tool not registered in lib/buddy/tools.ts.
//  - docs/buddy-parity.md drifts from the real pages and action routes on disk.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { loadTsModule, root } = require("./helpers/load-ts");
const tools = loadTsModule("lib/buddy/tools.ts");
const parity = require("../lib/buddy/parity");

test("every Buddy tool in BUDDY_TOOL_NAMES is documented in TOOL_HELP and registered once", () => {
  const names = tools.BUDDY_TOOL_NAMES;
  assert.ok(Array.isArray(names) && names.length >= 30, "Expected at least 30 registered Buddy tools");
  assert.equal(new Set(names).size, names.length, "Duplicate tool names in BUDDY_TOOL_NAMES");

  const helpTools = new Set([...tools.TOOL_HELP.matchAll(/^- ([a-z_]+)\s+\{/gm)].map((m) => m[1]));
  for (const name of names) {
    assert.ok(helpTools.has(name), `Tool "${name}" is in BUDDY_TOOL_NAMES but missing from TOOL_HELP`);
  }
  for (const name of helpTools) {
    assert.ok(names.includes(name), `Tool "${name}" is in TOOL_HELP but missing from BUDDY_TOOL_NAMES`);
  }
});

test("every action route in pages/api and app/api has a Buddy tool, a reasoned exemption, or a frozen Step-1 MISSING entry", () => {
  const apiRoutes = parity.scanApiRoutes(root);
  const actionRoutes = apiRoutes.filter((r) => r.isAction);
  const readRoutes = apiRoutes.filter((r) => !r.isAction);
  assert.ok(actionRoutes.length > 0, "Expected action routes in pages/api and app/api");

  const coveredByRoute = tools.coveredActionRoutes();
  const result = parity.evaluateActionRouteParity({
    actionRoutes,
    readRoutes,
    toolNames: tools.BUDDY_TOOL_NAMES,
    coveredByRoute,
  });

  assert.deepEqual(
    result.unknownTools,
    [],
    `BUDDY_TOOL_ROUTES references unregistered Buddy tool(s): ${JSON.stringify(result.unknownTools)}`,
  );
  assert.deepEqual(
    result.invalidExemptions,
    [],
    `PARITY_EXEMPTIONS entries missing a concrete reason: ${JSON.stringify(result.invalidExemptions)}`,
  );
  assert.deepEqual(
    result.duplicateClassifications,
    [],
    `Action routes classified in more than one list: ${JSON.stringify(result.duplicateClassifications)}`,
  );
  assert.deepEqual(
    result.unmapped,
    [],
    `New action route(s) have neither a Buddy tool in lib/buddy/tools.ts nor a reasoned exemption in PARITY_EXEMPTIONS: ${result.unmapped
      .map((r) => `${r.url} (${r.file})`)
      .join(", ")}`,
  );
  assert.deepEqual(
    result.staleCovered,
    [],
    `BUDDY_TOOL_ROUTES references deleted or non-action route(s): ${result.staleCovered.join(", ")}`,
  );
  assert.deepEqual(
    result.staleExemptions,
    [],
    `PARITY_EXEMPTIONS references deleted or non-action route(s): ${result.staleExemptions.join(", ")}`,
  );
  assert.deepEqual(
    result.staleMissing,
    [],
    `MISSING_ACTION_ROUTES references deleted or non-action route(s): ${result.staleMissing.join(", ")}`,
  );
  assert.equal(
    result.missingExceeded,
    false,
    `MISSING_ACTION_ROUTES (${result.missingCount}) exceeded Step-1 ceiling (${result.maxMissing}); new features must ship with a Buddy tool or exemption.`,
  );
  assert.equal(result.ok, true);

  // Explicit check that the Lounge-to-eBay and Step 2 items 1-4 routes point at their Buddy tools.
  assert.deepEqual(coveredByRoute["/api/intake/ebay-preview"], ["lounge_ebay_preview"]);
  assert.deepEqual(coveredByRoute["/api/intake/ebay-shipping"], ["ebay_shipping_policy"]);
  assert.deepEqual(coveredByRoute["/api/intake/ebay-post"], ["propose_lounge_ebay_post", "propose_variation_ebay_post"]);
  assert.deepEqual(coveredByRoute["/api/intake/ebay-variation"], ["variation_ebay_status", "propose_variation_ebay_post", "propose_variation_ebay_pullback", "propose_variation_ebay_edit", "propose_variation_ebay_stock_link"]);
  assert.deepEqual(coveredByRoute["/api/intake"], ["propose_add_draft_photos"]);
  assert.deepEqual(coveredByRoute["/api/intake/bulk"], ["propose_add_draft_photos"]);
  assert.deepEqual(coveredByRoute["/api/uploads/image"], ["propose_add_draft_photos"]);
  assert.deepEqual(coveredByRoute["/api/intake/combine"], ["propose_group_variation"]);
  assert.ok(coveredByRoute["/api/intake/matches"].includes("draft_ebay_matches"));
  assert.ok(coveredByRoute["/api/intake/matches"].includes("propose_draft_edit"));
  assert.ok(coveredByRoute["/api/intake/group-drafts"].includes("propose_approve_draft"));
  assert.ok(coveredByRoute["/api/listings/variation-drafts"].includes("propose_group_variation"));
  assert.ok(coveredByRoute["/api/stock"].includes("propose_add_draft_photos"));
  assert.ok(coveredByRoute["/api/stock"].includes("propose_draft_edit"));
  assert.ok(coveredByRoute["/api/stock"].includes("propose_approve_draft"));
  // Step 2 item 5 (card-draft-preview) and Step 3 (video, stock commercials, calendar, eBay listing video)
  assert.deepEqual(coveredByRoute["/api/channels/ebay/card-draft-preview"], ["card_draft_preview"]);
  // JOB-PHOTO-STUDIO Step 1: free local background removal
  assert.deepEqual(coveredByRoute["/api/omni-lister/remove-bg"], ["photo_background_remove"]);
  assert.ok(coveredByRoute["/api/stock-commercials"].includes("stock_commercial_options"));
  assert.ok(coveredByRoute["/api/stock-commercials"].includes("stock_commercial_banner"));
  assert.ok(coveredByRoute["/api/stock-commercials"].includes("stock_commercial_styles"));
  assert.ok(coveredByRoute["/api/video-drafts"].includes("make_video_draft"));
  assert.ok(coveredByRoute["/api/video-drafts"].includes("video_drafts_list"));
  assert.ok(coveredByRoute["/api/video-drafts/[id]"].includes("video_draft_manage"));
  assert.ok(coveredByRoute["/api/video-drafts/[id]"].includes("video_draft_channel"));
  assert.deepEqual(coveredByRoute["/api/video-drafts/youtube-channels"], ["video_draft_channel"]);
  assert.deepEqual(coveredByRoute["/api/omni-lister/remove-bg"], ["photo_background_remove"]);
  assert.deepEqual(coveredByRoute["/api/omni-lister/styleframe"], ["propose_styleframe_render"]);
  assert.deepEqual(coveredByRoute["/api/buddy/photo"], ["photo_listing_draft"]);
  assert.deepEqual(coveredByRoute["/api/buddy/variation"], ["variation_photos_preview"]);
  assert.deepEqual(coveredByRoute["/api/inventory/analyze-product-image"], ["analyze_product_photo"]);
  assert.deepEqual(coveredByRoute["/api/extract-from-photo"], ["extract_product_from_photo"]);
  assert.deepEqual(coveredByRoute["/api/omni-lister/analyze"], ["omni_analyze"]);
  assert.deepEqual(coveredByRoute["/api/omni-lister/copywrite"], ["omni_copywrite"]);
  assert.deepEqual(coveredByRoute["/api/analyze"], ["reseller_scan"]);
  assert.deepEqual(coveredByRoute["/api/scan"], ["reseller_scan"]);
  assert.deepEqual(coveredByRoute["/api/omni-lister/ingest-url"], ["omni_ingest_url"]);
  assert.deepEqual(coveredByRoute["/api/omni-lister/save"], ["omni_save_product"]);
  assert.deepEqual(coveredByRoute["/api/post-everything"], ["post_everything_preview", "propose_post_everything"]);
  assert.deepEqual(coveredByRoute["/api/storefronts/action"], ["propose_storefront_action"]);
  assert.deepEqual(coveredByRoute["/api/channels/manual-package"], ["manual_listing_package"]);
  assert.deepEqual(coveredByRoute["/api/channels/manual-status"], ["propose_manual_status"]);
  assert.deepEqual(coveredByRoute["/api/intake/run"], ["propose_intake_run"]);
  assert.deepEqual(coveredByRoute["/api/inventory"], ["propose_inventory_save"]);
  assert.deepEqual(coveredByRoute["/api/listings"], ["listings_list", "propose_listing_save", "propose_listing_delete"]);
  assert.deepEqual(coveredByRoute["/api/card-vault/[id]/reel"], ["card_reel_url", "propose_card_reel"]);
  assert.deepEqual(coveredByRoute["/api/channel-videos"], ["channel_videos_list", "propose_channel_video_save", "propose_channel_category_mapping", "propose_channel_connection_update", "propose_channel_video_delete"]);
  assert.deepEqual(coveredByRoute["/api/commercials"], ["commercial_job_status", "propose_commercial_job"]);
  assert.ok(coveredByRoute["/api/video-drafts/[id]/variants"].includes("video_draft_manage"));
  assert.deepEqual(coveredByRoute["/api/video-calendar"], ["video_calendar"]);
  assert.deepEqual(coveredByRoute["/api/social/make-commercial"], ["make_video_draft"]);
  assert.deepEqual(coveredByRoute["/api/shelfline/drafts"], ["propose_send_video_to_shelfline"]);
  assert.ok(coveredByRoute["/api/channels/ebay/listing-video"].includes("ebay_listing_video"));
  assert.ok(coveredByRoute["/api/channels/ebay/listing-video"].includes("propose_ebay_listing_video"));
  // Step 4/5 Accounts & Keys batch
  assert.deepEqual(coveredByRoute["/api/buddy/connection-health"], ["connected_accounts_status"]);
  // JOB-KEY-KEEPER Steps 2/4: real posting checks and their phone alerts
  assert.deepEqual(coveredByRoute["/api/buddy/social-check"], ["social_account_checks", "posting_phone_alerts"]);
  assert.deepEqual(coveredByRoute["/api/channels/test"], ["connected_accounts_status"]);
  assert.deepEqual(coveredByRoute["/api/channels/facebook/test"], ["connected_accounts_status"]);
  assert.deepEqual(coveredByRoute["/api/signin/sites"], ["signin_checklist"]);
  assert.deepEqual(coveredByRoute["/api/signin/check"], ["signin_checklist"]);
  assert.deepEqual(coveredByRoute["/api/signin/check-all"], ["signin_checklist"]);
  assert.deepEqual(coveredByRoute["/api/channels/pinterest/boards"], ["pinterest_boards"]);
  assert.deepEqual(coveredByRoute["/api/channels/pinterest/connect"], ["pinterest_connect"]);
  assert.deepEqual(coveredByRoute["/api/channels/pinterest/callback"], ["pinterest_connect"]);
  assert.deepEqual(coveredByRoute["/api/channels/pinterest/status"], ["connected_accounts_status"]);
  assert.deepEqual(coveredByRoute["/api/checker"], ["key_keeper_alerts"]);
  for (const disconnectRoute of [
    "/api/channels/amazon/disconnect",
    "/api/channels/ebay/disconnect",
    "/api/channels/etsy/disconnect",
    "/api/channels/pinterest/disconnect",
    "/api/channels/shopify/disconnect",
    "/api/channels/tiktok-shop/disconnect",
    "/api/channels/whatnot/disconnect",
    "/api/social/disconnect",
  ]) {
    assert.deepEqual(coveredByRoute[disconnectRoute], ["propose_disconnect_account"], `Expected disconnect coverage for ${disconnectRoute}`);
  }
  // Step 5/6 Money & Sync batch
  assert.deepEqual(coveredByRoute["/api/orders"], ["orders_list"]);
  assert.ok(coveredByRoute["/api/orders/[id]"].includes("orders_list"));
  assert.ok(coveredByRoute["/api/orders/[id]"].includes("propose_order_update"));
  assert.ok(coveredByRoute["/api/costs"].includes("sales_profit_summary"));
  assert.ok(coveredByRoute["/api/costs"].includes("set_item_cost"));
  assert.deepEqual(coveredByRoute["/api/costs/profit"], ["sales_profit_summary"]);
  assert.deepEqual(coveredByRoute["/api/inventory/ebay-sync-status"], ["stock_counts_and_sync_status"]);
  assert.deepEqual(coveredByRoute["/api/inventory/sync-ebay"], ["run_stock_sync"]);
  assert.deepEqual(coveredByRoute["/api/inventory/sync-shopify"], ["run_stock_sync"]);
  assert.deepEqual(coveredByRoute["/api/inventory/sync-facebook"], ["propose_outbound_stock_sync"]);
  assert.deepEqual(coveredByRoute["/api/inventory/sync-instagram"], ["propose_outbound_stock_sync"]);
  assert.deepEqual(coveredByRoute["/api/inventory/sync-shopify-outbound"], ["propose_outbound_stock_sync"]);
  assert.deepEqual(coveredByRoute["/api/stock-alerts"], ["stock_alerts"]);
  assert.deepEqual(coveredByRoute["/api/stock-alert-settings"], ["stock_alerts"]);
  assert.deepEqual(coveredByRoute["/api/buddy/repricing"], ["repricing_suggestions"]);
  assert.deepEqual(coveredByRoute["/api/market/shipping"], ["shipping_plan"]);
  assert.deepEqual(coveredByRoute["/api/mission"], ["weekly_mission"]);
  assert.ok(parity.MAX_MISSING_ACTION_ROUTES <= 113, "MAX_MISSING_ACTION_ROUTES must never rise");
  for (const [route, expectedTools] of Object.entries(parity.COVERED_READ_ROUTES)) {
    assert.deepEqual(coveredByRoute[route], expectedTools, `COVERED_READ_ROUTES mismatch for ${route}`);
  }
});

test("parity check FAILS when a new action route has neither a Buddy tool nor a reasoned exemption", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "buddy-parity-"));
  try {
    // Create a fake Pages Router action route, a fake App Router action route, and a read-only GET route.
    fs.mkdirSync(path.join(dir, "pages", "api", "new-feature"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "pages", "api", "new-feature", "run.js"),
      'export default function handler(req, res) { if (req.method !== "POST") return res.status(405).end(); res.json({ ok: true }); }\n',
    );
    fs.writeFileSync(
      path.join(dir, "pages", "api", "new-feature", "status.js"),
      'export default function handler(req, res) { if (req.method !== "GET") return res.status(405).end(); res.json({ ok: true }); }\n',
    );
    fs.mkdirSync(path.join(dir, "app", "api", "fresh-action"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "app", "api", "fresh-action", "route.ts"),
      "export async function POST() { return Response.json({ ok: true }); }\n",
    );

    const discovered = parity.scanActionRoutes(dir);
    assert.deepEqual(
      discovered.map((r) => r.url),
      ["/api/fresh-action", "/api/new-feature/run"],
      "Read-only GET route should not be flagged; both POST routes must be detected",
    );

    // 1. Neither Buddy tool nor exemption -> MUST FAIL.
    const unmapped = parity.evaluateActionRouteParity({
      actionRoutes: discovered,
      toolNames: ["sample_tool"],
      coveredByRoute: {},
      exemptions: {},
      knownMissing: {},
      maxMissing: 0,
    });
    assert.equal(unmapped.ok, false);
    assert.deepEqual(
      unmapped.unmapped.map((r) => r.url),
      ["/api/fresh-action", "/api/new-feature/run"],
    );

    // 2. Exemption with blank reason -> MUST FAIL.
    const blankReason = parity.evaluateActionRouteParity({
      actionRoutes: discovered,
      toolNames: ["sample_tool"],
      coveredByRoute: { "/api/new-feature/run": ["sample_tool"] },
      exemptions: { "/api/fresh-action": { category: "webhook", reason: "" } },
      knownMissing: {},
      maxMissing: 0,
    });
    assert.equal(blankReason.ok, false);
    assert.deepEqual(blankReason.invalidExemptions, ["/api/fresh-action"]);

    // 3. Unknown Buddy tool name -> MUST FAIL.
    const unknownTool = parity.evaluateActionRouteParity({
      actionRoutes: discovered,
      toolNames: ["sample_tool"],
      coveredByRoute: { "/api/new-feature/run": ["ghost_tool"] },
      exemptions: { "/api/fresh-action": { category: "webhook", reason: "External machine callback only." } },
      knownMissing: {},
      maxMissing: 0,
    });
    assert.equal(unknownTool.ok, false);
    assert.deepEqual(unknownTool.unknownTools, [{ route: "/api/new-feature/run", tool: "ghost_tool" }]);

    // 4. Dumping a new route into knownMissing beyond maxMissing -> MUST FAIL.
    const grewBacklog = parity.evaluateActionRouteParity({
      actionRoutes: discovered,
      toolNames: ["sample_tool"],
      coveredByRoute: { "/api/new-feature/run": ["sample_tool"] },
      exemptions: {},
      knownMissing: { "/api/fresh-action": { step: "Backlog", note: "Tried to sneak in" } },
      maxMissing: 0,
    });
    assert.equal(grewBacklog.ok, false);
    assert.equal(grewBacklog.missingExceeded, true);

    // 5. Real Buddy tool + reasoned exemption -> PASSES.
    const passing = parity.evaluateActionRouteParity({
      actionRoutes: discovered,
      toolNames: ["sample_tool"],
      coveredByRoute: { "/api/new-feature/run": ["sample_tool"] },
      exemptions: { "/api/fresh-action": { category: "webhook", reason: "External machine callback only." } },
      knownMissing: {},
      maxMissing: 0,
    });
    assert.equal(passing.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("route scanners normalize Windows paths and detect mutating HTTP methods accurately", () => {
  assert.equal(parity.normalizePath("pages\\api\\intake\\combine.ts"), "pages/api/intake/combine.ts");
  assert.equal(parity.apiUrlFromFile("pages\\api\\card-vault\\[id]\\reel.js"), "/api/card-vault/[id]/reel");
  assert.equal(parity.apiUrlFromFile("app\\api\\video-studio\\render\\route.ts"), "/api/video-studio/render");
  assert.equal(parity.pageUrlFromFile("app\\video-drafts\\page.tsx"), "/video-drafts");
  assert.equal(parity.pageUrlFromFile("pages\\inventory\\index.js"), "/inventory");

  assert.equal(
    parity.detectRouteMethods("pages/api/example.js", 'if (req.method !== "GET") return res.status(405).end();').isAction,
    false,
  );
  assert.equal(
    parity.detectRouteMethods("pages/api/example.js", 'if (req.method === "PATCH") return res.json({});').isAction,
    true,
  );
  assert.equal(
    parity.detectRouteMethods("app/api/example/route.ts", "export async function DELETE() { return new Response(); }").isAction,
    true,
  );
  assert.equal(
    parity.detectRouteMethods("app/api/example/route.ts", "export async function GET() { return new Response(); }").isAction,
    false,
  );
});

test("docs/buddy-parity.md lists every page in pages/ and app/ and every action route in pages/api and app/api", () => {
  const docPath = path.join(root, "docs", "buddy-parity.md");
  assert.ok(fs.existsSync(docPath), "docs/buddy-parity.md must exist");
  const doc = fs.readFileSync(docPath, "utf8");

  const pages = parity.scanPages(root);
  const missingPages = pages.filter((p) => !doc.includes(`\`${p.url}\``) || !doc.includes(`\`${p.file}\``));
  assert.deepEqual(
    missingPages.map((p) => `${p.url} (${p.file})`),
    [],
    "docs/buddy-parity.md is missing page(s) from pages/ or app/",
  );

  const actionRoutes = parity.scanActionRoutes(root);
  const missingActionRoutes = actionRoutes.filter((r) => !doc.includes(`\`${r.url}\``) || !doc.includes(`\`${r.file}\``));
  assert.deepEqual(
    missingActionRoutes.map((r) => `${r.url} (${r.file})`),
    [],
    "docs/buddy-parity.md is missing action route(s) from pages/api or app/api",
  );

  for (const route of Object.keys(parity.PARITY_EXEMPTIONS)) {
    assert.ok(doc.includes(`\`${route}\``), `docs/buddy-parity.md must document exempt route ${route}`);
  }
  for (const route of Object.keys(parity.COVERED_READ_ROUTES)) {
    assert.ok(doc.includes(`\`${route}\``), `docs/buddy-parity.md must document covered read route ${route}`);
  }
});
