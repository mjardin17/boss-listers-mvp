#!/usr/bin/env node
// scripts/bonanza-fetch-token.js
// One-shot: call Bonanza fetchToken, save BONANZA_ACCESS_TOKEN privately
// in .env.local, and print only the authorization URL + expiration.
// Never prints the token, dev id, or cert id.
//
// Run from the repo root: node scripts/bonanza-fetch-token.js

const path = require("path");
const { loadEnvConfig } = require("@next/env");
loadEnvConfig(process.cwd());

const { BonanzaConnector } = require("../lib/channels/BonanzaConnector");
const { upsertEnvLocal } = require("../lib/upsertEnvLocal");

async function main() {
  const connector = new BonanzaConnector();
  const result = await connector.fetchToken();
  const { replaced, appended } = upsertEnvLocal(path.join(process.cwd(), ".env.local"), {
    BONANZA_ACCESS_TOKEN: result.authToken,
  });
  process.env.BONANZA_ACCESS_TOKEN = result.authToken;
  console.log("fetchToken ack:", result.ack);
  console.log("authenticationURL:", result.authenticationURL);
  if (result.hardExpirationTime) {
    console.log("hardExpirationTime:", result.hardExpirationTime);
  }
  const names = [...replaced, ...appended];
  console.log("saved privately:", names.join(", ") || "(none)");
}

main().catch((err) => {
  console.error("fetchToken failed:", err.message);
  process.exit(1);
});
