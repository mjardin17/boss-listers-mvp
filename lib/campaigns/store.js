// lib/campaigns/store.js
// Campaign plans live in data/campaigns, which is gitignored. The posted ledger
// is what the next campaign uses so an item that already went out waits its turn.
// The file holds no tokens.

const fs = require("fs");
const path = require("path");

const MAX_CAMPAIGNS = 20;
const chains = new Map();

function createStore({ dir, fsImpl = fs } = {}) {
  const root = dir || path.join(process.cwd(), "data", "campaigns");

  function fileFor(tenantId) {
    const safe = String(tenantId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
    if (!safe) {
      const err = new Error("tenantId is required");
      err.statusCode = 403;
      throw err;
    }
    return path.join(root, `${safe}.json`);
  }

  function read(tenantId) {
    try {
      const data = JSON.parse(fsImpl.readFileSync(fileFor(tenantId), "utf8"));
      return {
        campaigns: Array.isArray(data.campaigns) ? data.campaigns : [],
        posted: data.posted && typeof data.posted === "object" ? data.posted : {},
      };
    } catch {
      return { campaigns: [], posted: {} };
    }
  }

  function write(tenantId, data) {
    fsImpl.mkdirSync(root, { recursive: true });
    const file = fileFor(tenantId);
    const tmp = `${file}.${process.pid}.tmp`;
    fsImpl.writeFileSync(tmp, JSON.stringify({ campaigns: data.campaigns, posted: data.posted }));
    fsImpl.renameSync(tmp, file);
  }

  function rememberPosted(data, results) {
    for (const result of results || []) {
      if (!result.posted) continue;
      const prior = data.posted[result.sku] && typeof data.posted[result.sku] === "object" ? data.posted[result.sku] : {};
      prior[result.platform] = (Number(prior[result.platform]) || 0) + 1;
      data.posted[result.sku] = prior;
    }
  }

  function saveCampaign(data, campaign) {
    const rest = data.campaigns.filter((item) => item.id !== campaign.id);
    data.campaigns = [campaign, ...rest].slice(0, MAX_CAMPAIGNS);
  }

  function withTenant(tenantId, fn) {
    const prev = chains.get(tenantId) || Promise.resolve();
    const run = prev.then(() => fn(read(tenantId)), () => fn(read(tenantId)));
    chains.set(tenantId, run.then(() => undefined, () => undefined));
    return run;
  }

  return { read, write, saveCampaign, rememberPosted, withTenant, fileFor };
}

module.exports = { createStore, MAX_CAMPAIGNS };
