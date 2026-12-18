"use client";

import { generateText } from "./openai";
import type { Sample, SampleMeta, VoiceId, VoiceProfile } from "./types";
import { profileRequest } from "./voicePipeline.mjs";
import { buildScopedProfile, profileFingerprint, sampleFormat } from "./scopedVoice.mjs";
export { isProfileStale } from "./scopedVoice.mjs";

const pending = new Map<VoiceId, Promise<ScopedProfile>>();
const memoryCache = new Map<VoiceId, ProfileCache>();
type ScopedProfile = Awaited<ReturnType<typeof buildScopedProfile>>;
type CompletedCache = { fingerprint: string; profile: ScopedProfile };
type ProfileCache = CompletedCache & { complete?: boolean; previous?: CompletedCache };

export function readScopedProfile(voiceId: VoiceId, samples: SampleMeta[]): ScopedProfile | undefined {
  const latest = readCache(voiceId);
  const saved = latest?.complete === false ? latest.previous : latest;
  if (!saved || saved.fingerprint !== profileFingerprint(samples)) return undefined;
  return saved.profile;
}

function readCache(voiceId: VoiceId): ProfileCache | undefined {
  const fallback = memoryCache.get(voiceId);
  if (fallback) return fallback;
  try {
    return JSON.parse(localStorage.getItem(`gw.voice-profile.v2:${voiceId}`) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

function writeCache(voiceId: VoiceId, value: ProfileCache) {
  try {
    localStorage.setItem(`gw.voice-profile.v2:${voiceId}`, JSON.stringify(value));
    memoryCache.delete(voiceId);
  } catch {
    memoryCache.set(voiceId, value);
  }
}

export async function refreshScopedProfile(voiceId: VoiceId, samples: Sample[]): Promise<ScopedProfile> {
  const cached = readScopedProfile(voiceId, samples);
  if (cached) return cached;
  const running = pending.get(voiceId);
  if (running) {
    await running.catch(() => {});
    return refreshScopedProfile(voiceId, samples);
  }

  const run = (async () => {
    const fingerprint = profileFingerprint(samples);
    const saved = readCache(voiceId);
    const completed = saved?.complete === false ? saved.previous : saved;
    const previous = completed && { fingerprint: completed.fingerprint, profile: completed.profile };
    const profile = await buildScopedProfile(samples, generateText, saved?.profile, (partial) => {
      writeCache(voiceId, { fingerprint, profile: partial, complete: false, previous });
    });
    writeCache(voiceId, { fingerprint, profile });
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
}): Promise<VoiceProfile> {
  const samples = opts.samples.filter((s) => (s.voiceId ?? "self") === "self");

  if (samples.length === 0) {
    throw new Error("No samples to analyze. Add at least one writing sample first.");
  }

  if (samples.some(sampleFormat)) {
    const result = await refreshScopedProfile("self", samples);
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
