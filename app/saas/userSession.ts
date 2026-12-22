"use client";

import { useEffect, useState } from "react";
import {
  SCHEMA_VERSION,
  USER_SESSION_COLLECTION,
  type BossListersUserSession
} from "./schemas";
import { localStorageAdapter } from "./storageAdapters";
import { getSupabaseBrowserClient, isSupabaseConfigured } from "./supabaseClient";

function makeId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getOrCreateLocalUserSession(): BossListersUserSession {
  const existing = localStorageAdapter.readCollection<BossListersUserSession>(
    USER_SESSION_COLLECTION
  )[0];
  const now = new Date().toISOString();

  if (existing) {
    const nextSession = {
      ...existing,
      lastSeenAt: now,
      syncStatus: isSupabaseConfigured() ? existing.syncStatus : "local"
    };
    localStorageAdapter.writeCollection(USER_SESSION_COLLECTION, [nextSession]);
    return nextSession;
  }

  const session: BossListersUserSession = {
    id: makeId("session"),
    anonymousId: makeId("anon"),
    authProvider: "anonymous",
    createdAt: now,
    lastSeenAt: now,
    syncStatus: "local"
  };
  localStorageAdapter.writeCollection(USER_SESSION_COLLECTION, [session]);
  return session;
}

export async function getOrCreateUserSession(): Promise<BossListersUserSession> {
  // This is app-local UI identity, not authentication. Protected routes and
  // API calls use the Boss Listers session managed by lib/clientAuth.
  return getOrCreateLocalUserSession();
}

export function useBossListersAuth() {
  const [session, setSession] = useState<BossListersUserSession | null>(null);

  useEffect(() => {
    let mounted = true;
    void getOrCreateUserSession().then((nextSession) => {
      if (mounted) setSession(nextSession);
    });

    return () => {
      mounted = false;
    };
  }, []);

  return {
    session,
    userId: session?.id || "",
    isAuthenticated: Boolean(session && session.authProvider !== "anonymous"),
    schemaVersion: SCHEMA_VERSION,
    signIn: async (email?: string) => {
      const supabase = getSupabaseBrowserClient();
      if (!supabase || !email) return;
      await supabase.auth.signInWithOtp({ email });
    },
    signOut: async () => {
      const { clearSession } = await import("../../lib/clientAuth");
      clearSession();
      setSession(getOrCreateLocalUserSession());
    }
  };
}
