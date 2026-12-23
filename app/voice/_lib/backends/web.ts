"use client";

import type {
  ArchivedGenerationMeta,
  Correction,
  CorrectionsLog,
  GenerationFull,
  GenerationSummary,
  Sample,
  SampleKind,
  SampleMeta,
  Settings,
  VoiceProfile,
} from "../types";
import { countWords } from "../words";
import { hasCurrentSources, resolveCorrectionsDigest } from "../correctionMemory.mjs";

/*
 * Web storage backend. localStorage for small JSON state (settings, profile,
 * corrections digest). IndexedDB for samples and generation archives,
 * since they can grow large.
 */

const LS_SETTINGS = "gw.settings.v1";
const LS_APIKEY = "gw.apikey.v1";
const LS_PROFILE = "gw.profile.v1";
const LS_CORRECTIONS = "gw.corrections.v1";
const DB_NAME = "ghostwriter";
const DB_VERSION = 1;
const STORE_SAMPLES = "samples";
const STORE_GENERATIONS = "generations";

const DEFAULT_SETTINGS: Settings = {
  temperature: 0.7,
  onboardingComplete: false,
};

/* === IndexedDB helpers === */

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SAMPLES)) {
        db.createObjectStore(STORE_SAMPLES, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_GENERATIONS)) {
        db.createObjectStore(STORE_GENERATIONS, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((error) => {
    dbPromise = null;
    throw error;
  });
  return dbPromise;
}

function tx<T>(
  storeName: string,
  mode: IDBTransactionMode,
  fn: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return openDb().then(
    (db) =>
      new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const store = transaction.objectStore(storeName);
        const request = fn(store);
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      }),
  );
}

/* === localStorage helpers === */

function lsGet<T>(key: string): T | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function lsSet(key: string, value: unknown): void {
  if (typeof localStorage === "undefined") return;
  localStorage.setItem(key, JSON.stringify(value));
}

function lsRemove(key: string): void {
  if (typeof localStorage === "undefined") return;
  localStorage.removeItem(key);
}

/* === utilities === */

function now(): number {
  return Date.now();
}

async function sha256Hex(text: string): Promise<string> {
  if (typeof crypto === "undefined" || !crypto.subtle) {
    return "sha256-unavailable";
  }
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `sha256-${hex}`;
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "sample"
  );
}

function shortId(id: string): string {
  return id.replace(/[^a-z0-9]/gi, "").slice(0, 8) || id.slice(0, 8);
}

function extFromMime(mime: string | null | undefined, name: string): string {
  if (mime === "application/pdf") return "pdf";
  if (mime === "text/markdown") return "md";
  if (mime === "text/plain") return "txt";
  const dot = name.lastIndexOf(".");
  if (dot >= 0) {
    const candidate = name.slice(dot + 1).toLowerCase();
    if (/^[a-z0-9]{1,8}$/.test(candidate)) return candidate;
  }
  return "md";
}

/* === samples === */

type StoredSample = {
  id: string;
  meta: SampleMeta;
  content: string;
};

export async function loadSamples(): Promise<SampleMeta[]> {
  const all = await tx<StoredSample[]>(STORE_SAMPLES, "readonly", (store) =>
    store.getAll(),
  );
  return all
    .map((s) => s.meta)
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function readSample(id: string): Promise<Sample> {
  const stored = await tx<StoredSample | undefined>(
    STORE_SAMPLES,
    "readonly",
    (store) => store.get(id),
  );
  if (!stored) throw new Error(`Sample not found: ${id}`);
  return { ...stored.meta, content: stored.content };
}

export async function addSample(opts: {
  name: string;
  kind: SampleKind;
  voiceId?: SampleMeta["voiceId"];
  format?: SampleMeta["format"];
  sourceDate?: number;
  bytes: Uint8Array;
  mimeType?: string | null;
  extractedText?: string | null;
}): Promise<SampleMeta> {
  const id = crypto.randomUUID();
  const short = shortId(id);
  const slug = slugify(opts.name);
  const ext = extFromMime(opts.mimeType, opts.name);
  const content =
    opts.extractedText ??
    (() => {
      try {
        return new TextDecoder().decode(opts.bytes);
      } catch {
        return "";
      }
    })();
  const meta: SampleMeta = {
    id,
    shortId: short,
    name: opts.name,
    kind: opts.kind,
    voiceId: opts.voiceId,
    format: opts.format,
    sourceDate: opts.sourceDate,
    rawPath: `samples/raw/${slug}-${short}.${ext}`,
    extractedPath: opts.extractedText
      ? `samples/extracted/${slug}-${short}.txt`
      : null,
    contentHash: await sha256Hex(content),
    wordCount: countWords(content),
    ext,
    createdAt: now(),
    updatedAt: now(),
  };
  await tx<IDBValidKey>(STORE_SAMPLES, "readwrite", (store) =>
    store.put({ id, meta, content }),
  );
  return meta;
}

export async function updateSample(
  id: string,
  patch: { name?: string; text?: string; format?: SampleMeta["format"] },
): Promise<SampleMeta> {
  const existing = await tx<StoredSample | undefined>(
    STORE_SAMPLES,
    "readonly",
    (store) => store.get(id),
  );
  if (!existing) throw new Error(`Sample not found: ${id}`);
  const nextMeta: SampleMeta = { ...existing.meta };
  let nextContent = existing.content;
  if (typeof patch.name === "string") nextMeta.name = patch.name;
  if (patch.format) nextMeta.format = patch.format;
  if (typeof patch.text === "string") {
    if (existing.meta.extractedPath) {
      throw new Error(
        "cannot edit text of a sample backed by an extracted source",
      );
    }
    nextContent = patch.text;
    nextMeta.contentHash = await sha256Hex(nextContent);
    nextMeta.wordCount = countWords(nextContent);
  }
  nextMeta.updatedAt = now();
  await tx<IDBValidKey>(STORE_SAMPLES, "readwrite", (store) =>
    store.put({ id, meta: nextMeta, content: nextContent }),
  );
  return nextMeta;
}

export async function deleteSample(id: string): Promise<void> {
  await tx<undefined>(STORE_SAMPLES, "readwrite", (store) => store.delete(id));
}

/* === settings === */

type StoredSettings = {
  temperature: number;
  onboardingComplete: boolean;
};

export async function loadSettings(): Promise<Settings> {
  const base = lsGet<StoredSettings>(LS_SETTINGS);
  lsRemove(LS_APIKEY);
  return {
    ...DEFAULT_SETTINGS,
    temperature:
      base &&
      typeof base.temperature === "number" &&
      Number.isFinite(base.temperature) &&
      base.temperature >= 0 &&
      base.temperature <= 1
        ? base.temperature
        : DEFAULT_SETTINGS.temperature,
    onboardingComplete: Boolean(base?.onboardingComplete),
  };
}

export async function saveSettings(s: Settings): Promise<void> {
  const temperature =
    typeof s.temperature === "number" && Number.isFinite(s.temperature)
      ? Math.min(1, Math.max(0, s.temperature))
      : DEFAULT_SETTINGS.temperature;
  lsSet(LS_SETTINGS, {
    temperature,
    onboardingComplete: Boolean(s.onboardingComplete),
  });
}

/* === profile === */

type StoredProfile = {
  markdown: string;
  meta: {
    model: string | null;
    generatedAt: number | null;
    sourceSampleIds: string[];
    sourceSampleFingerprint?: string;
    lastMachineHash: string | null;
  };
};

export async function loadProfile(): Promise<VoiceProfile | null> {
  const stored = lsGet<StoredProfile>(LS_PROFILE);
  if (!stored || !stored.markdown.trim()) return null;
  return {
    profile: stored.markdown,
    sampleIds: stored.meta.sourceSampleIds ?? [],
    sampleFingerprint: stored.meta.sourceSampleFingerprint,
    generatedAt: stored.meta.generatedAt ?? 0,
    model: stored.meta.model ?? "",
    userEdited: false,
  };
}

export async function saveProfile(p: VoiceProfile): Promise<void> {
  lsSet(LS_PROFILE, {
    markdown: p.profile,
    meta: {
      model: p.model || null,
      generatedAt: p.generatedAt || now(),
      sourceSampleIds: p.sampleIds,
      sourceSampleFingerprint: p.sampleFingerprint,
      lastMachineHash: await sha256Hex(p.profile),
    },
  });
}

/* === corrections === */

type StoredCorrections = {
  events: Correction[];
  digest: {
    markdown: string;
    sourceCorrectionIds: string[];
    generatedAt: number;
    userEdited?: boolean;
  };
};

function loadCorrectionsLog(): StoredCorrections {
  const stored = lsGet<Partial<StoredCorrections>>(LS_CORRECTIONS);
  const events = Array.isArray(stored?.events) ? stored.events : [];
  const digest =
    stored?.digest &&
    typeof stored.digest === "object" &&
    typeof stored.digest.markdown === "string" &&
    Array.isArray(stored.digest.sourceCorrectionIds) &&
    typeof stored.digest.generatedAt === "number"
      ? stored.digest
      : { markdown: "", sourceCorrectionIds: [], generatedAt: 0 };
  return { events, digest };
}

export async function loadCorrections(): Promise<CorrectionsLog> {
  const store = loadCorrectionsLog();
  const corrections = [...store.events].sort((a, b) => b.createdAt - a.createdAt);
  return {
    corrections,
    digest: resolveCorrectionsDigest(corrections, store.digest),
    digestUpdatedAt: store.digest.generatedAt,
    digestUserEdited: store.digest.userEdited ?? false,
  };
}

export async function appendCorrection(c: Correction): Promise<Correction> {
  const store = loadCorrectionsLog();
  store.events.unshift(c);
  lsSet(LS_CORRECTIONS, store);
  return c;
}

export async function deleteCorrection(id: string): Promise<void> {
  const store = loadCorrectionsLog();
  store.events = store.events.filter((e) => e.id !== id);
  lsSet(LS_CORRECTIONS, store);
}

export async function saveCorrectionsDigest(opts: {
  markdown: string;
  sourceCorrectionIds: string[];
  force?: boolean;
  machine?: boolean;
}): Promise<void> {
  const store = loadCorrectionsLog();
  const userEdited = !!opts.force && !opts.machine;
  if (store.digest.userEdited && !opts.force) throw new Error("General guidance was edited by hand.");
  if (!userEdited && !hasCurrentSources(store.events, opts.sourceCorrectionIds)) {
    throw new Error("The corrections changed before the guidance could be saved.");
  }
  store.digest = {
    markdown: opts.markdown,
    sourceCorrectionIds: opts.sourceCorrectionIds,
    generatedAt: now(),
    userEdited,
  };
  lsSet(LS_CORRECTIONS, store);
}

export async function clearCorrections(): Promise<void> {
  lsSet(LS_CORRECTIONS, {
    events: [],
    digest: { markdown: "", sourceCorrectionIds: [], generatedAt: 0 },
  });
}

/* === history === */

type StoredGeneration = {
  id: string;
  createdAt: number;
  request: string;
  source: string | null;
  finalText: string;
  meta: ArchivedGenerationMeta;
};

export async function listGenerations(): Promise<GenerationSummary[]> {
  const all = await tx<StoredGeneration[]>(
    STORE_GENERATIONS,
    "readonly",
    (store) => store.getAll(),
  );
  return all
    .map((g) => ({
      id: g.id,
      createdAt: g.createdAt,
      request: g.request,
      accepted: g.meta.accepted,
    }))
    .sort((a, b) => b.createdAt - a.createdAt);
}

export async function readGeneration(id: string): Promise<GenerationFull> {
  const stored = await tx<StoredGeneration | undefined>(
    STORE_GENERATIONS,
    "readonly",
    (store) => store.get(id),
  );
  if (!stored) throw new Error(`Generation not found: ${id}`);
  return {
    id: stored.id,
    createdAt: stored.createdAt,
    request: stored.request,
    source: stored.source,
    finalText: stored.finalText,
    meta: stored.meta,
  };
}

/* === misc === */

export async function readBackupRecords(): Promise<{ samples: unknown[]; generations: unknown[] }> {
  const [samples, generations] = await Promise.all([
    tx<StoredSample[]>(STORE_SAMPLES, "readonly", (store) => store.getAll()),
    tx<StoredGeneration[]>(STORE_GENERATIONS, "readonly", (store) => store.getAll()),
  ]);
  return { samples, generations };
}

export async function writeBackupRecords({ samples, generations }: { samples: unknown[]; generations: unknown[] }): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE_SAMPLES, STORE_GENERATIONS], "readwrite");
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("Could not restore samples and history."));
    try {
      for (const sample of samples) transaction.objectStore(STORE_SAMPLES).put(sample);
      for (const generation of generations) transaction.objectStore(STORE_GENERATIONS).put(generation);
    } catch (error) {
      transaction.abort();
      reject(error);
    }
  });
}

export async function openDataDir(): Promise<void> {
  throw new Error(
    "Open data folder is not available in the web app. Use the desktop app for filesystem access.",
  );
}
