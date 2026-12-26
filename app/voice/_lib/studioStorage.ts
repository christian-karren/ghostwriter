import { invoke, isTauri } from "@tauri-apps/api/core";
import { accountStorage } from "./accountStorage.mjs";
import { emptyStudio, exportRecoveryJson, normalizeStudioTitles, parseStudio, STUDIO_KEY, verifyStudioCopy, type StudioState } from "./studioState.ts";

type StudioSnapshot = { state: StudioState | null; revision: number; recoveredFromLastGood: boolean };
type Migration = { verified: boolean; revision: number; draftCount: number };
type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;
type Local = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type WithLock = <T>(task: () => Promise<T>) => Promise<T>;
type WebRecords = { samples: unknown[]; generations: unknown[] };
type WebBackupStore = { read: () => Promise<WebRecords>; write: (records: WebRecords) => Promise<void> };
export type RestoreSummary = { drafts: number; samples: number; corrections: number; hasProfile: boolean; hasSettings: boolean };

const FORMAT = "ghostwriter-backup.v1";
const WEB_KEYS = ["gw.settings.v1", "gw.profile.v1", "gw.corrections.v1"] as const;
const SCOPED_PROFILE_KEY = "gw.voice-profile.v2:";
type BackupLocal = Local & Pick<Storage, "length" | "key">;

function browserLock<T>(task: () => Promise<T>): Promise<T> {
  if (!navigator.locks) return Promise.reject(new Error("This browser cannot protect concurrent edits. Your writing is unchanged."));
  return navigator.locks.request(STUDIO_KEY, task);
}

function webSnapshot(raw: string | null): StudioSnapshot {
  if (raw === null) return { state: null, revision: 0, recoveredFromLastGood: false };
  if (!raw) throw new Error("Saved studio data is empty. It has been kept intact.");
  const state = parseStudio(raw);
  const revision = (state as StudioState & { revision?: number }).revision ?? 0;
  if (!Number.isSafeInteger(revision) || revision < 0) throw new Error("Invalid studio revision.");
  return { state, revision, recoveredFromLastGood: false };
}

function saveWeb(local: Local, state: StudioState, expectedRevision: number) {
  const { revision } = webSnapshot(local.getItem(STUDIO_KEY));
  if (revision !== expectedRevision) {
    throw new Error("CONFLICT: Studio changed in another window. Copy or export this draft before reloading.");
  }
  if (!Number.isSafeInteger(revision + 1)) throw new Error("Studio revision overflow.");
  local.setItem(STUDIO_KEY, JSON.stringify({ ...state, revision: revision + 1 }));
  return revision + 1;
}

function restoreWebStudio(local: Local, state: StudioState, before: string | null) {
  let revision = before === null ? 0 : Date.now();
  try {
    const previous: unknown = JSON.parse(before ?? "null");
    if (record(previous) && typeof previous.revision === "number" && previous.revision >= 0 && Number.isSafeInteger(previous.revision + 1)) {
      revision = previous.revision;
    }
  } catch { /* Invalid old bytes must not prevent an explicit restore. */ }
  local.setItem(STUDIO_KEY, JSON.stringify({ ...state, revision: revision + 1 }));
}

export function createStudioStorage({ native, local, withLock = browserLock }: {
  native?: Invoke; local: () => Local; withLock?: WithLock;
}) {
  const readNative = () => native!("read_studio") as Promise<StudioSnapshot>;
  const checkedNative = ({ state, ...meta }: StudioSnapshot): StudioSnapshot =>
    ({ ...meta, state: state === null ? null : parseStudio(JSON.stringify(state)) });

  return {
    async load(): Promise<StudioSnapshot & { state: StudioState }> {
      if (!native) {
        const snapshot = webSnapshot(local().getItem(STUDIO_KEY));
        return { ...snapshot, state: snapshot.state ?? emptyStudio() };
      }
      let snapshot = checkedNative(await readNative());
      let legacy: Local;
      let raw: string | null;
      try {
        legacy = local();
        raw = legacy.getItem(STUDIO_KEY);
      } catch (error) {
        if (!snapshot.state) throw error;
        return { ...snapshot, state: snapshot.state };
      }
      if (raw !== null) {
        let source: StudioState;
        try { source = webSnapshot(raw).state!; }
        catch (error) {
          if (!snapshot.state) throw error;
          return { ...snapshot, state: snapshot.state };
        }
        if (!snapshot.state) {
          let migration: Migration | undefined;
          try { migration = await native<Migration>("migrate_studio", { state: source }); }
          catch (error) {
            if (!(error instanceof Error ? error.message : String(error)).startsWith("CONFLICT:")) throw error;
          }
          snapshot = checkedNative(await readNative());
          if ((migration && (!migration.verified || migration.revision !== snapshot.revision || migration.draftCount !== source.drafts.length)) ||
            !snapshot.state || snapshot.recoveredFromLastGood || !verifyStudioCopy(source, snapshot.state)) {
            throw new Error("Draft migration could not be verified. The original browser copy was kept.");
          }
        }
        if (snapshot.state && !snapshot.recoveredFromLastGood && verifyStudioCopy(source, snapshot.state) && legacy.getItem(STUDIO_KEY) === raw) {
          try { legacy.removeItem(STUDIO_KEY); } catch { /* Keeping the verified duplicate is safe. */ }
        }
      }
      return { ...snapshot, state: snapshot.state ?? emptyStudio() };
    },
    write(state: StudioState, expectedRevision: number): Promise<number> {
      const snapshot = normalizeStudioTitles(state);
      return native ? native<number>("write_studio", { state: snapshot, expectedRevision }) :
        withLock(async () => saveWeb(local(), snapshot, expectedRevision));
    },
  };
}

export const studioStorage = () => createStudioStorage({
  native: isTauri() ? invoke : undefined,
  local: () => accountStorage,
});

export async function saveStudioSnapshot(storage: Pick<ReturnType<typeof createStudioStorage>, "write">, state: StudioState, revision: number) {
  try {
    return { status: "saved" as const, revision: await storage.write(state, revision) };
  } catch (error) {
    return { status: "unsaved" as const, error: `Not saved: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export async function savePreferenceAfterStudioCheck<T>(verifyStudio: () => Promise<boolean>, savePreference: () => Promise<T>): Promise<T> {
  if (!await verifyStudio()) {
    throw new Error("Preference not saved. Resolve the studio save error before trying again.");
  }
  return savePreference();
}

function secretField(field: string) {
  const key = field.toLowerCase().replace(/[_ .-]/g, "");
  return /^(key|token|authorization|password|credentials|deviceid)$|apikey|privatekey|secret|accesstoken|refreshtoken/.test(key);
}

function withoutSecrets(value: unknown, reject = false): unknown {
  if (Array.isArray(value)) return value.map((v) => withoutSecrets(v, reject));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, child]) => {
    if (!secretField(key)) return [[key, withoutSecrets(child, reject)]];
    if (reject) throw new Error("Backup contains credential fields.");
    return [];
  }));
}

async function checksum(payload: string) {
  const sum = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  return "sha256-" + Array.from(new Uint8Array(sum), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function correctionEvents(value: unknown): { id: string }[] {
  if (!Array.isArray(value)) return [];
  return value.filter((event): event is { id: string } => record(event) && typeof event.id === "string");
}

function allowedWebKey(key: string) {
  return WEB_KEYS.some((allowed) => key === allowed) ||
    /^gw\.voice-profile\.v2:(?:self|author:[\p{L}\p{M}\p{N}]+(?:-[\p{L}\p{M}\p{N}]+)*)$/u.test(key);
}

function sanitizeWebPayload(value: unknown, reject = false): unknown {
  if (!record(value) || !record(value.local)) return withoutSecrets(value, reject);
  const { local, ...fields } = value;
  const sanitized = Object.entries(local).flatMap(([key, entry]) => {
    if (allowedWebKey(key)) return [[key, withoutSecrets(entry, reject)]];
    if (reject) throw new Error("Backup contains an unexpected storage key.");
    return [];
  });
  return { ...(withoutSecrets(fields, reject) as Record<string, unknown>), local: Object.fromEntries(sanitized) };
}

export function createWebBackup(local: BackupLocal, store: WebBackupStore, withLock: WithLock = browserLock) {
  return {
    async exportBundle() {
      const payload = await withLock(async () => {
        const entries = Array.from({ length: local.length }, (_, i) => local.key(i)).flatMap((key) => {
          if (key === null || !allowedWebKey(key)) return [];
          const raw = local.getItem(key);
          return raw === null ? [] : [[key, JSON.parse(raw) as unknown]];
        });
        const studio = webSnapshot(local.getItem(STUDIO_KEY)).state;
        return JSON.stringify(sanitizeWebPayload({ storage: "web", studio: studio && JSON.parse(exportRecoveryJson(studio)),
          local: Object.fromEntries(entries), ...await store.read() }));
      });
      return JSON.stringify({ format: FORMAT, version: 1, exportedAt: Date.now(), checksum: await checksum(payload), payload });
    },
    async importBundle(json: string): Promise<RestoreSummary> {
      const bundle: unknown = JSON.parse(json);
      if (record(bundle) && !("format" in bundle) && "activeId" in bundle && "drafts" in bundle && "jobs" in bundle) {
        const studio = parseStudio(JSON.stringify(withoutSecrets(bundle, true)));
        return withLock(async () => {
          restoreWebStudio(local, studio, local.getItem(STUDIO_KEY));
          return { drafts: studio.drafts.length, samples: 0, corrections: 0, hasProfile: false, hasSettings: false };
        });
      }
      if (!record(bundle) || bundle.format !== FORMAT || bundle.version !== 1 || typeof bundle.payload !== "string") {
        throw new Error("Unsupported backup format or version.");
      }
      if (bundle.checksum !== await checksum(bundle.payload)) throw new Error("Backup checksum mismatch; nothing was restored.");
      const data = sanitizeWebPayload(JSON.parse(bundle.payload), true);
      if (!record(data) || data.storage !== "web") throw new Error("This backup is not from the web app.");
      if (!record(data.local) || !Object.entries(data.local).every(([key, value]) => allowedWebKey(key) && record(value)) ||
          !Array.isArray(data.samples) || !data.samples.every((s) => record(s) && typeof s.id === "string" && record(s.meta) && s.id === s.meta.id && typeof s.content === "string") ||
          !Array.isArray(data.generations) || !data.generations.every((g) => record(g) && typeof g.id === "string" && record(g.meta))) {
        throw new Error("Backup contains invalid writing data.");
      }
      const { samples, generations, local: entries } = data;
      const settings = entries[WEB_KEYS[0]];
      const profile = entries[WEB_KEYS[1]];
      const corrections = entries[WEB_KEYS[2]];
      if ((settings !== undefined && (!record(settings) || typeof settings.onboardingComplete !== "boolean" || typeof settings.temperature !== "number")) ||
        (profile !== undefined && (!record(profile) || typeof profile.markdown !== "string" || !record(profile.meta))) ||
        (corrections !== undefined && (!record(corrections) || !Array.isArray(corrections.events) ||
          correctionEvents(corrections.events).length !== corrections.events.length || !record(corrections.digest)))) {
        throw new Error("Backup contains invalid preferences, profile or corrections.");
      }
      const studio = data.studio === null ? null : parseStudio(JSON.stringify(data.studio ?? false));
      return withLock(async () => {
        const keys = [...Object.keys(entries), ...(studio ? [STUDIO_KEY] : [])];
        const before = new Map(keys.map((key) => [key, local.getItem(key)]));
        if (record(corrections)) {
          let existing: unknown;
          try { existing = JSON.parse(before.get(WEB_KEYS[2]) ?? "null"); } catch { existing = null; }
          const events = new Map(correctionEvents(record(existing) ? existing.events : null).map((event) => [event.id, event]));
          for (const event of correctionEvents(corrections.events)) events.set(event.id, event);
          entries[WEB_KEYS[2]] = { ...corrections, events: [...events.values()] };
        }
        const written: string[] = [];
        try {
          for (const [key, value] of Object.entries(entries)) {
            local.setItem(key, JSON.stringify(value));
            written.push(key);
          }
          if (studio) {
            restoreWebStudio(local, studio, before.get(STUDIO_KEY) ?? null);
            written.push(STUDIO_KEY);
          }
          await store.write({ samples, generations });
        } catch (error) {
          for (const key of written.reverse()) {
            const previous = before.get(key);
            if (previous == null) local.removeItem(key);
            else local.setItem(key, previous);
          }
          throw error;
        }
        return { drafts: studio?.drafts.length ?? 0, samples: samples.length, corrections: record(corrections) ? (corrections.events as unknown[]).length : 0,
          hasProfile: !!profile || Object.keys(entries).some((key) => key.startsWith(SCOPED_PROFILE_KEY)), hasSettings: !!settings };
      });
    },
  };
}

async function webBackup() {
  const { readBackupRecords, writeBackupRecords } = await import("./backends/web");
  return createWebBackup(localStorage, { read: readBackupRecords, write: writeBackupRecords });
}

export async function exportFullBackup(): Promise<string> {
  return isTauri() ? invoke("export_backup") : (await webBackup()).exportBundle();
}

export async function importFullBackup(bundleJson: string): Promise<RestoreSummary> {
  return isTauri() ? invoke("import_backup", { bundleJson }) : (await webBackup()).importBundle(bundleJson);
}

export function downloadJson(json: string, filename: string) {
  const url = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
