"use client";

import { generateText } from "./openai";
import type { Sample, SampleMeta, VoiceId, VoiceProfile, WritingFormat } from "./types";
import { profileRequest } from "./voicePipeline.mjs";
import { buildScopedProfile, FORMATS, profileFingerprint, sampleFormat } from "./scopedVoice.mjs";
import { buildStyleSpec, STYLE_SPEC_VERSION, type StyleSpec } from "./styleSpec.mjs";
export { isProfileStale } from "./scopedVoice.mjs";

const pending = new Map<VoiceId, Promise<ScopedProfile>>();
type ScopedProfile = Awaited<ReturnType<typeof buildScopedProfile>>;
type StoredSpec = { fingerprint: string; spec: StyleSpec };
type ProfileCache = { fingerprint: string; profile: ScopedProfile; specs?: Partial<Record<WritingFormat, StoredSpec>> };
const cacheKey = (voiceId: VoiceId) => `gw.voice-profile.v2:${voiceId}`;

export function readScopedProfile(voiceId: VoiceId, samples: SampleMeta[]): ScopedProfile | undefined {
  const saved = readCache(voiceId);
  if (!saved || saved.fingerprint !== profileFingerprint(samples)) return undefined;
  return saved.profile;
}

function readCache(voiceId: VoiceId): ProfileCache | undefined {
  try {
    return JSON.parse(localStorage.getItem(cacheKey(voiceId)) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

export function readStyleSpec(voiceId: VoiceId, format: WritingFormat, samples: SampleMeta[]) {
  const group = samples.filter((sample) => sampleFormat(sample) === format);
  const stored = readCache(voiceId)?.specs?.[format];
  return group.length && stored?.spec.version === STYLE_SPEC_VERSION &&
    (stored.spec.userEdited || stored.fingerprint === profileFingerprint(group)) ? stored.spec : undefined;
}

export async function refreshScopedProfile(voiceId: VoiceId, samples: Sample[], rebuild = false): Promise<ScopedProfile> {
  const cached = rebuild ? undefined : readScopedProfile(voiceId, samples);
  if (cached && FORMATS.every((format) => !samples.some((sample) => sampleFormat(sample) === format) || readStyleSpec(voiceId, format, samples))) return cached;
  const running = pending.get(voiceId);
  if (running) {
    await running.catch(() => {});
    return refreshScopedProfile(voiceId, samples, rebuild);
  }

  const run = (async () => {
    const previous = readCache(voiceId);
    const profile = cached ?? await buildScopedProfile(samples, generateText, rebuild ? undefined : previous?.profile);
    const specs: ProfileCache["specs"] = {};
    for (const format of FORMATS) {
      const group = samples.filter((sample) => sampleFormat(sample) === format && sample.content.trim());
      const saved = previous?.specs?.[format];
      if (saved?.spec.userEdited) { specs[format] = saved; continue; }
      if (!group.length) continue;
      const fingerprint = profileFingerprint(group);
      specs[format] = !rebuild && saved?.fingerprint === fingerprint && saved.spec.version === STYLE_SPEC_VERSION
        ? saved : { fingerprint, spec: await buildStyleSpec(group, format, generateText) };
    }
    for (const format of FORMATS) {
      const latest = readCache(voiceId)?.specs?.[format];
      if (latest?.spec.userEdited) specs[format] = latest;
    }
    localStorage.setItem(cacheKey(voiceId), JSON.stringify({ fingerprint: profileFingerprint(samples), profile, specs }));
    return profile;
  })();
  pending.set(voiceId, run);
  try {
    return await run;
  } finally {
    pending.delete(voiceId);
  }
}

export async function extractVoiceProfile(opts: {
  samples: Sample[];
  rebuild?: boolean;
}): Promise<VoiceProfile> {
  const samples = opts.samples.filter((s) => (s.voiceId ?? "self") === "self");

  if (samples.length === 0) {
    throw new Error("No samples to analyze. Add at least one writing sample first.");
  }

  if (samples.some(sampleFormat)) {
    const result = await refreshScopedProfile("self", samples, opts.rebuild);
    return {
      profile: result.core,
      sampleIds: samples.map((s) => s.id),
      generatedAt: Date.now(),
      model: "gpt-4.1-mini",
      sampleFingerprint: profileFingerprint(samples),
    };
  }
  const result = await generateText(profileRequest(samples));

  if (result.finishReason === "MAX_TOKENS" || result.finishReason === "LENGTH") {
    console.warn(
      `Voice profile may be truncated (finishReason: ${result.finishReason}).`,
    );
  }

  return {
    profile: result.text.trim(),
    sampleIds: samples.map((s) => s.id),
    generatedAt: Date.now(),
    model: result.model,
    sampleFingerprint: profileFingerprint(samples),
  };
}
