// lib/vault/credentialVault.js
// Simple in-memory credential vault for Boss Listers multi-platform posting
// Stores platform credentials (API keys, tokens, OAuth refresh tokens)
// In production, use Supabase Vault or AWS Secrets Manager
//
// Key Station extension (below): per-site website passwords. A new
// password is generated here (crypto-random) and saved ONLY in the existing
// encrypted credential store via lib/stationCredentialVault.js — never in
// this in-memory stub, never in code, logs, or chat. The stub class further
// down stays for its original posting-platform callers.

const PLATFORMS = {
  POSHMARK: 'poshmark',
  MERCARI: 'mercari',
  FACEBOOK: 'facebook',
  EBAY: 'ebay',
  ETSY: 'etsy',
  SHOPIFY: 'shopify',
};

class CredentialVault {
  constructor() {
    // In-memory storage (production: use Supabase/AWS Secrets)
    this.credentials = {};
    this.connectionStatus = {};
    this.initializeStatus();
  }

  initializeStatus() {
    Object.values(PLATFORMS).forEach(platform => {
      this.connectionStatus[platform] = {
        status: 'not_connected',
        lastChecked: null,
        error: null,
      };
    });
  }

  // Save credential for a platform
  async saveCredential(platform, credentialKey, credentialValue) {
    if (!Object.values(PLATFORMS).includes(platform)) {
      throw new Error(`Unknown platform: ${platform}`);
    }

    if (!this.credentials[platform]) {
      this.credentials[platform] = {};
    }

    this.credentials[platform][credentialKey] = credentialValue;
    this.connectionStatus[platform].lastChecked = new Date().toISOString();

    return {
      ok: true,
      platform,
      credentialKey,
      savedAt: this.connectionStatus[platform].lastChecked,
    };
  }

  // Get credential for a platform
  async getCredential(platform, credentialKey) {
    if (!Object.values(PLATFORMS).includes(platform)) {
      throw new Error(`Unknown platform: ${platform}`);
    }

    const platformCreds = this.credentials[platform];
    if (!platformCreds) {
      return null;
    }

    return platformCreds[credentialKey] || null;
  }

  // Get all credentials for a platform (use with caution)
  async getPlatformCredentials(platform) {
    if (!Object.values(PLATFORMS).includes(platform)) {
      throw new Error(`Unknown platform: ${platform}`);
    }

    return this.credentials[platform] || {};
  }

  // List all connected platforms
  async listConnectedPlatforms() {
    return Object.entries(this.credentials)
      .filter(([_, creds]) => Object.keys(creds).length > 0)
      .map(([platform]) => ({
        platform,
        status: this.connectionStatus[platform].status,
        lastChecked: this.connectionStatus[platform].lastChecked,
      }));
  }

  // Remove credentials for a platform
  async removeCredentials(platform) {
    if (!Object.values(PLATFORMS).includes(platform)) {
      throw new Error(`Unknown platform: ${platform}`);
    }

    const had = !!this.credentials[platform];
    delete this.credentials[platform];
    this.connectionStatus[platform].status = 'not_connected';
    this.connectionStatus[platform].lastChecked = new Date().toISOString();

    return {
      ok: true,
      platform,
      removed: had,
    };
  }

  // Test connection to a platform (stub — implement per platform)
  async testConnection(platform) {
    if (!Object.values(PLATFORMS).includes(platform)) {
      throw new Error(`Unknown platform: ${platform}`);
    }

    const creds = this.credentials[platform];
    if (!creds || Object.keys(creds).length === 0) {
      this.connectionStatus[platform].status = 'not_connected';
      this.connectionStatus[platform].error = 'No credentials stored';
      return {
        ok: false,
        platform,
        status: 'not_connected',
        error: 'No credentials stored',
      };
    }

    // TODO: Implement per-platform API test
    // For now, assume credentials are valid if stored
    this.connectionStatus[platform].status = 'connected';
    this.connectionStatus[platform].error = null;

    return {
      ok: true,
      platform,
      status: 'connected',
      testedAt: new Date().toISOString(),
    };
  }

  // Generate a strong site password for the Key Station. The value is
  // returned to the caller in memory only — saving belongs to the
  // encrypted station vault (saveStationPassword below), never here.
  generatePassword(options) {
    return generateVaultPassword(options);
  }

  // Get vault status
  async getStatus() {
    return {
      platforms: this.connectionStatus,
      connected: Object.entries(this.connectionStatus)
        .filter(([_, status]) => status.status === 'connected')
        .map(([platform]) => platform),
      totalPlatforms: Object.keys(PLATFORMS).length,
    };
  }
}

// ---- Key Station passwords (delegated to the encrypted vault) ----------
// createRequire keeps this ESM stub able to use the CommonJS station vault
// (lib/stationCredentialVault.js -> lib/tokenManager.js encrypted store).
import { createRequire as vaultCreateRequire } from "node:module";
const stationVault = vaultCreateRequire(import.meta.url)("../stationCredentialVault.js");

/** Generate a fresh site password (crypto-random). Value stays in memory. */
export function generateVaultPassword(options) {
  return stationVault.generatePassword(options);
}

/** Save a site password in the encrypted vault only. Returns metadata, never the value. */
export async function saveStationPassword(options) {
  return stationVault.saveStationPassword(options);
}

/** Generate + save a site password in the vault; the value is returned once, in memory, for the runner to type into the site's box. */
export async function createAndSaveStationPassword(options) {
  return stationVault.createAndSaveStationPassword(options);
}

/** Internal: read a saved site password back for the runner. Never expose to a page, log, or chat. */
export async function getStationPassword(options) {
  return stationVault.getStationPassword(options);
}

/** Safe status for a site password: saved?, last 4 only, when saved. */
export async function getStationPasswordMeta(options) {
  return stationVault.getStationPasswordMeta(options);
}

// Singleton instance
let vaultInstance = null;

export function getVault() {
  if (!vaultInstance) {
    vaultInstance = new CredentialVault();
  }
  return vaultInstance;
}

export const SUPPORTED_PLATFORMS = PLATFORMS;
export { CredentialVault };
