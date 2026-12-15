"use client";

import * as tauriBackend from "./backends/tauri";
import * as webBackend from "./backends/web";
import type { Sample, SampleMeta, VoiceId, WritingFormat } from "./types";

export function isTauriEnv(): boolean {
  return (
    typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
  );
}

type Backend = typeof tauriBackend;

function pickBackend(): Backend {
  return isTauriEnv() ? tauriBackend : webBackend;
}

const backend = pickBackend();

/* samples */

export const loadSamples = backend.loadSamples;
export const readSample = backend.readSample;

export async function hydrateSamples(metas: SampleMeta[]): Promise<Sample[]> {
  return Promise.all(metas.map((m) => backend.readSample(m.id)));
}

export const addSample = backend.addSample;
export const updateSample = backend.updateSample;
export const deleteSample = backend.deleteSample;

export async function listVoices(): Promise<{ id: VoiceId; name: string; formats: WritingFormat[] }[]> {
  const voices = new Map<VoiceId, Set<WritingFormat>>([["self", new Set()]]);
  for (const sample of await loadSamples()) {
    const id = sample.voiceId ?? "self";
    const formats = voices.get(id) ?? new Set<WritingFormat>();
    const format = sample.format ?? (sample.kind === "sent" ? "email" : undefined);
    if (format) formats.add(format);
    voices.set(id, formats);
  }
  return [...voices].map(([id, formats]) => ({
    id,
    name: id === "self" ? "My voice" : id.replace(/^author:/, "").replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
    formats: [...formats],
  }));
}

/* settings */

export const loadSettings = backend.loadSettings;
export const saveSettings = backend.saveSettings;

/* profile */

export const loadProfile = backend.loadProfile;
export const saveProfile = backend.saveProfile;
export const clearProfile = backend.clearProfile;

/* corrections */

export const loadCorrections = backend.loadCorrections;
export const appendCorrection = backend.appendCorrection;
export const deleteCorrection = backend.deleteCorrection;
export const saveCorrectionsDigest = backend.saveCorrectionsDigest;
export const clearCorrections = backend.clearCorrections;

/* history */

export const archiveGeneration = backend.archiveGeneration;
export const listGenerations = backend.listGenerations;
export const readGeneration = backend.readGeneration;
export const deleteGeneration = backend.deleteGeneration;

/* misc */

export const openDataDir = backend.openDataDir;
