"use client";

import { invoke } from "@tauri-apps/api/core";
import { resolveCorrectionsDigest } from "../correctionMemory.mjs";

import type {
  ArchiveGenerationInput,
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

const DEFAULT_SETTINGS: Settings = {
  temperature: 0.7,
  onboardingComplete: false,
};

/* samples */

export async function loadSamples(): Promise<SampleMeta[]> {
  return invoke<SampleMeta[]>("list_samples");
}

export async function readSample(id: string): Promise<Sample> {
  const { meta, text } = await invoke<{ meta: SampleMeta; text: string }>(
    "read_sample",
    { id },
  );
  return { ...meta, content: text };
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
  return invoke<SampleMeta>("add_sample", {
    input: {
      name: opts.name,
      kind: opts.kind,
      voiceId: opts.voiceId,
      format: opts.format,
      sourceDate: opts.sourceDate,
      bytes: Array.from(opts.bytes),
      mimeType: opts.mimeType ?? null,
      extractedText: opts.extractedText ?? null,
    },
  });
}

export async function updateSample(
  id: string,
  patch: { name?: string; text?: string; format?: SampleMeta["format"] },
): Promise<SampleMeta> {
  return invoke<SampleMeta>("update_sample", {
    id,
    input: {
      name: patch.name ?? null,
      text: patch.text ?? null,
      format: patch.format,
    },
  });
}

export async function deleteSample(id: string): Promise<void> {
  await invoke("delete_sample", { id });
}

/* settings */

export async function loadSettings(): Promise<Settings> {
  const base = await invoke<{ temperature: number; onboardingComplete?: boolean }>("read_settings");
  return {
    ...DEFAULT_SETTINGS,
    temperature:
      typeof base.temperature === "number"
        ? base.temperature
        : DEFAULT_SETTINGS.temperature,
    onboardingComplete: base.onboardingComplete ?? false,
  };
}

export async function saveSettings(s: Settings): Promise<void> {
  await invoke("write_settings", {
    settings: {
      temperature: s.temperature,
      onboardingComplete: s.onboardingComplete,
    },
  });
}

/* profile */

type ProfileMetaRaw = {
  model: string | null;
  generatedAt: number | null;
  sourceSampleIds: string[];
  sourceSampleFingerprint?: string | null;
  lastMachineHash: string | null;
};

type ProfileReadRaw = {
  markdown: string;
  meta: ProfileMetaRaw;
  userEdited: boolean;
  exists: boolean;
};

export async function loadProfile(): Promise<VoiceProfile | null> {
  const res = await invoke<ProfileReadRaw>("read_profile");
  if (!res.exists || !res.markdown.trim()) return null;
  return {
    profile: res.markdown,
    sampleIds: res.meta.sourceSampleIds ?? [],
    sampleFingerprint: res.meta.sourceSampleFingerprint ?? undefined,
    generatedAt: res.meta.generatedAt ?? 0,
    model: res.meta.model ?? "",
    userEdited: res.userEdited,
  };
}

export async function saveProfile(
  p: VoiceProfile,
  force = false,
): Promise<void> {
  await invoke("write_profile", {
    input: {
      markdown: p.profile,
      meta: {
        model: p.model || null,
        generatedAt: p.generatedAt || null,
        sourceSampleIds: p.sampleIds,
        sourceSampleFingerprint: p.sampleFingerprint,
      },
      force,
    },
  });
}

export async function clearProfile(): Promise<void> {
  await invoke("clear_profile");
}

/* corrections */

type DigestReadRaw = {
  markdown: string;
  meta: {
    generatedAt: number | null;
    sourceCorrectionIds: string[];
    lastMachineHash: string | null;
  };
  userEdited: boolean;
  exists: boolean;
};

export async function loadCorrections(): Promise<CorrectionsLog> {
  const [list, digest] = await Promise.all([
    invoke<Correction[]>("list_corrections"),
    invoke<DigestReadRaw>("read_corrections_digest"),
  ]);
  return {
    corrections: list,
    digest: digest.exists ? resolveCorrectionsDigest(list, {
      markdown: digest.markdown,
      sourceCorrectionIds: digest.meta.sourceCorrectionIds,
      userEdited: digest.userEdited,
    }) : "",
    digestUpdatedAt: digest.meta.generatedAt ?? 0,
    digestUserEdited: digest.userEdited,
  };
}

export async function appendCorrection(c: Correction): Promise<Correction> {
  return invoke<Correction>("append_correction", { correction: c });
}

export async function deleteCorrection(id: string): Promise<void> {
  await invoke("delete_correction", { id });
}

export async function saveCorrectionsDigest(opts: {
  markdown: string;
  sourceCorrectionIds: string[];
  force?: boolean;
  machine?: boolean;
}): Promise<void> {
  await invoke("write_corrections_digest", {
    input: {
      markdown: opts.markdown,
      meta: { sourceCorrectionIds: opts.sourceCorrectionIds },
      force: opts.force ?? false,
      userEdited: !!opts.force && !opts.machine,
    },
  });
}

export async function clearCorrections(): Promise<void> {
  const list = await invoke<Correction[]>("list_corrections");
  await Promise.all(list.map((c) => deleteCorrection(c.id)));
  await saveCorrectionsDigest({
    markdown: "",
    sourceCorrectionIds: [],
    force: true,
    machine: true,
  });
}

/* history */

export async function archiveGeneration(
  input: ArchiveGenerationInput,
): Promise<string> {
  return invoke<string>("archive_generation", {
    input: {
      request: input.request,
      source: input.source ?? null,
      systemPrompt: input.systemPrompt,
      draftV1: input.draftV1,
      violationsV1: input.violationsV1,
      draftV2: input.draftV2 ?? null,
      violationsV2: input.violationsV2 ?? null,
      finalText: input.finalText,
      meta: input.meta,
    },
  });
}

export async function listGenerations(): Promise<GenerationSummary[]> {
  return invoke<GenerationSummary[]>("list_generations");
}

export async function readGeneration(id: string): Promise<GenerationFull> {
  return invoke<GenerationFull>("read_generation", { id });
}

export async function deleteGeneration(id: string): Promise<void> {
  await invoke("delete_generation", { id });
}

/* misc */

export async function openDataDir(): Promise<void> {
  await invoke("open_data_dir");
}
