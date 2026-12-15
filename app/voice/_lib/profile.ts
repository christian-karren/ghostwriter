"use client";

import { generateText } from "./openai";
import type { Sample, SampleMeta, VoiceId, VoiceProfile } from "./types";
import { profileRequest } from "./voicePipeline.mjs";
import { buildScopedProfile, profileFingerprint, sampleFormat } from "./scopedVoice.mjs";
export { isProfileStale } from "./scopedVoice.mjs";

const pending = new Map<VoiceId, Promise<ScopedProfile>>();
type ScopedProfile = Awaited<ReturnType<typeof buildScopedProfile>>;

export function readScopedProfile(voiceId: VoiceId, samples: SampleMeta[]): ScopedProfile | undefined {
  const saved = readCache(voiceId);
  if (!saved || saved.complete === false || saved.fingerprint !== profileFingerprint(samples)) return undefined;
  return saved.profile;
}

function readCache(voiceId: VoiceId): { fingerprint: string; profile: ScopedProfile; complete?: boolean } | undefined {
  try {
    return JSON.parse(localStorage.getItem(`gw.voice-profile.v2:${voiceId}`) ?? "null") ?? undefined;
  } catch {
    return undefined;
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
    const profile = await buildScopedProfile(samples, generateText, readCache(voiceId)?.profile, (partial) => {
      localStorage.setItem(`gw.voice-profile.v2:${voiceId}`, JSON.stringify({ fingerprint, profile: partial, complete: false }));
    });
    localStorage.setItem(`gw.voice-profile.v2:${voiceId}`, JSON.stringify({ fingerprint, profile }));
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
