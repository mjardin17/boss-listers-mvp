// lib/assistant/apiHelpers.ts
// Shared helpers for the assistant's API routes.
//
// The routes themselves only coordinate: they check who is asking, call the
// domain code, and hand back JSON. No business logic lives in a route file.

import type { NextApiRequest, NextApiResponse } from "next";
import { readAllSources } from "./sources";
import { loadPromises, loadVoiceProfile } from "./store";
import { buildMorningList } from "./morningList";
import { loadInboxContext } from "./inboxContext";
import type { MorningList, SourceConnection } from "./types";

const { requireOwnerSession } = require("../requireSession");

export function fail(res: NextApiResponse, status: number, error: string) {
  return res.status(status).json({ ok: false, error });
}

export function ok(res: NextApiResponse, body: Record<string, unknown>) {
  return res.status(200).json({ ok: true, ...body });
}

/**
 * The owner gate. This assistant uses the shop's own shared eBay, Whatnot
 * and mailbox logins, so only the platform owner may open it.
 */
export function requireOwner(req: NextApiRequest, res: NextApiResponse) {
  return requireOwnerSession(req, res);
}

export type AssistantContext = {
  connections: SourceConnection[];
  morningList: MorningList;
  sources: Awaited<ReturnType<typeof readAllSources>>;
  promises: Awaited<ReturnType<typeof loadPromises>>;
  voice: Awaited<ReturnType<typeof loadVoiceProfile>>;
  /** The one inbox, across every store. */
  inbox: Awaited<ReturnType<typeof loadInboxContext>>;
};

/** Reads every source and builds the morning list from what came back. */
export async function loadAssistantContext(options: { env?: Record<string, string | undefined> } = {}): Promise<AssistantContext> {
  const [sources, inbox, promises, voice] = await Promise.all([
    readAllSources({ env: options.env }),
    loadInboxContext({ env: options.env }),
    loadPromises(),
    loadVoiceProfile(),
  ]);
  const morningList = buildMorningList({
    orders: sources.orders,
    toShip: sources.toShip,
    messages: sources.messages,
    lowStock: sources.lowStock,
    promises,
    connections: sources.connections,
    unansweredByStore: inbox.inbox.unansweredByStore,
  });
  return { connections: sources.connections, morningList, sources, promises, voice, inbox };
}
