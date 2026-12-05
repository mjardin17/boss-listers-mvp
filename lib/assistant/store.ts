// lib/assistant/store.ts
// Where the assistant keeps its own work: drafts, promises, the voice
// profile and the log of what was done.
//
// Everything is written to the app's own local file store (lib/storage/
// persistenceAdapter.js). Nothing is written to the live database, and no
// marketplace is changed by anything in here.

import { readCollection, writeCollection } from "../storage/persistenceAdapter";
import {
  AuditEntrySchema,
  PromiseRecordSchema,
  ReplyDraftSchema,
  VoiceProfileSchema,
  type AuditEntry,
  type PromiseRecord,
  type ReplyDraft,
  type VoiceProfile,
} from "./types";

const DRAFTS = "assistant-drafts";
const PROMISES = "assistant-promises";
const VOICE = "assistant-voice-profile";
const VOICE_SAMPLES = "assistant-voice-samples";
const AUDIT = "assistant-audit";

const MAX_DRAFTS = 300;
const MAX_PROMISES = 500;
const MAX_SAMPLES = 120;
const MAX_AUDIT = 300;

async function readAll<T>(collection: string): Promise<T[]> {
  const stored = await readCollection<T>(collection);
  return stored.records || [];
}

async function writeAll<T>(collection: string, records: T[]) {
  await writeCollection(collection, records);
  return records;
}

export function makeId(prefix: string) {
  const random = Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${random}`;
}

/* ------------------------------------------------------------------ drafts */

export async function loadDrafts(): Promise<ReplyDraft[]> {
  const rows = await readAll<ReplyDraft>(DRAFTS);
  return rows
    .map((row) => {
      const parsed = ReplyDraftSchema.safeParse(row);
      return parsed.success ? parsed.data : null;
    })
    .filter((row): row is ReplyDraft => Boolean(row));
}

export async function getDraft(id: string): Promise<ReplyDraft | null> {
  const drafts = await loadDrafts();
  return drafts.find((draft) => draft.id === id) || null;
}

export async function findDraftByMessage(messageId: string): Promise<ReplyDraft | null> {
  const drafts = await loadDrafts();
  const usable = drafts.filter(
    (draft) => draft.messageId === messageId && (draft.status === "draft" || draft.status === "approved"),
  );
  return usable[0] || null;
}

export async function saveDraft(draft: ReplyDraft): Promise<ReplyDraft> {
  const parsed = ReplyDraftSchema.parse(draft);
  const drafts = await loadDrafts();
  const next = [parsed, ...drafts.filter((row) => row.id !== parsed.id)].slice(0, MAX_DRAFTS);
  await writeAll(DRAFTS, next);
  return parsed;
}

export async function updateDraft(id: string, patch: Partial<ReplyDraft>): Promise<ReplyDraft | null> {
  const drafts = await loadDrafts();
  const existing = drafts.find((draft) => draft.id === id);
  if (!existing) return null;
  const merged = ReplyDraftSchema.parse({ ...existing, ...patch, id: existing.id, updatedAt: new Date().toISOString() });
  await writeAll(DRAFTS, [merged, ...drafts.filter((row) => row.id !== id)]);
  return merged;
}

/* --------------------------------------------------------------- promises */

export async function loadPromises(): Promise<PromiseRecord[]> {
  const rows = await readAll<PromiseRecord>(PROMISES);
  return rows
    .map((row) => {
      const parsed = PromiseRecordSchema.safeParse(row);
      return parsed.success ? parsed.data : null;
    })
    .filter((row): row is PromiseRecord => Boolean(row));
}

export async function savePromise(promise: PromiseRecord): Promise<PromiseRecord> {
  const parsed = PromiseRecordSchema.parse(promise);
  const rows = await loadPromises();
  const next = [parsed, ...rows.filter((row) => row.id !== parsed.id)].slice(0, MAX_PROMISES);
  await writeAll(PROMISES, next);
  return parsed;
}

export async function updatePromise(id: string, patch: Partial<PromiseRecord>): Promise<PromiseRecord | null> {
  const rows = await loadPromises();
  const existing = rows.find((row) => row.id === id);
  if (!existing) return null;
  const merged = PromiseRecordSchema.parse({
    ...existing,
    ...patch,
    id: existing.id,
    updatedAt: new Date().toISOString(),
  });
  await writeAll(PROMISES, [merged, ...rows.filter((row) => row.id !== id)]);
  return merged;
}

/* ------------------------------------------------------------------ voice */

export async function loadVoiceSamples(): Promise<string[]> {
  const rows = await readAll<{ id: string; text: string }>(VOICE_SAMPLES);
  return rows
    .map((row) => (typeof row?.text === "string" ? row.text : ""))
    .filter((text) => text.trim().length > 0);
}

export async function addVoiceSample(text: string): Promise<string[]> {
  const clean = String(text || "").trim();
  if (!clean) return loadVoiceSamples();
  const rows = await readAll<{ id: string; text: string }>(VOICE_SAMPLES);
  // The same words twice would count as two votes for one way of writing.
  if (rows.some((row) => String(row?.text || "").trim() === clean)) {
    return rows.map((row) => row.text);
  }
  const next = [{ id: makeId("voice"), text: clean }, ...rows].slice(0, MAX_SAMPLES);
  await writeAll(VOICE_SAMPLES, next);
  return next.map((row) => row.text);
}

export async function loadVoiceProfile(): Promise<VoiceProfile | null> {
  const rows = await readAll<VoiceProfile>(VOICE);
  const parsed = VoiceProfileSchema.safeParse(rows[0]);
  return parsed.success ? parsed.data : null;
}

export async function saveVoiceProfile(profile: VoiceProfile): Promise<VoiceProfile> {
  const parsed = VoiceProfileSchema.parse(profile);
  await writeAll(VOICE, [parsed]);
  return parsed;
}

/* ------------------------------------------------------------------ audit */

export async function loadAudit(): Promise<AuditEntry[]> {
  const rows = await readAll<AuditEntry>(AUDIT);
  return rows
    .map((row) => {
      const parsed = AuditEntrySchema.safeParse(row);
      return parsed.success ? parsed.data : null;
    })
    .filter((row): row is AuditEntry => Boolean(row));
}

export async function addAudit(entry: Omit<AuditEntry, "id" | "at"> & { id?: string; at?: string }): Promise<AuditEntry> {
  const record = AuditEntrySchema.parse({
    id: entry.id || makeId("audit"),
    at: entry.at || new Date().toISOString(),
    action: entry.action,
    source: entry.source,
    detail: entry.detail,
    ok: entry.ok,
  });
  const rows = await loadAudit();
  await writeAll(AUDIT, [record, ...rows].slice(0, MAX_AUDIT));
  return record;
}
