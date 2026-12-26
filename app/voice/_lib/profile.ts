"use client";

import { accountStorage } from "./accountStorage.mjs";
import { generateText } from "./openai";
import type { Sample, SampleMeta, VoiceId, VoiceProfile } from "./types";
import { buildScopedProfile, isProfileStale, profileFingerprint } from "./scopedVoice.mjs";
export { isProfileStale } from "./scopedVoice.mjs";

const pending = new Map<VoiceId, Promise<ScopedProfile>>();
const memoryCache = new Map<VoiceId, ProfileCache>();
type ScopedProfile = Awaited<ReturnType<typeof buildScopedProfile>>;
type CompletedCache = { fingerprint: string; profile: ScopedProfile };
type ProfileCache = CompletedCache & { complete?: boolean; previous?: CompletedCache };
const cacheKey = (voiceId: VoiceId) => `gw.voice-profile.v2:${voiceId}`;

export function invalidateScopedProfile(voiceId: VoiceId, { preserveCompleted = false } = {}) {
  pending.delete(voiceId);
  if (preserveCompleted) return;
  memoryCache.delete(voiceId);
  try {
    accountStorage.removeItem(cacheKey(voiceId));
  } catch {}
}

export async function syncDerivedProfile(
  profile: VoiceProfile | null,
  samples: SampleMeta[],
  save: (profile: VoiceProfile, force: boolean) => Promise<void>,
) {
  const ownSamples = samples.filter((sample) => (sample.voiceId ?? "self") === "self");
  if (!ownSamples.length) invalidateScopedProfile("self");
  if (profile?.userEdited || (profile && ownSamples.length && !isProfileStale(profile, ownSamples))) return false;
  const scoped = ownSamples.length ? readScopedProfile("self", ownSamples) : undefined;
  if (scoped?.core.trim()) {
    try {
      await save(derivedProfile(scoped.core, ownSamples), false);
    } catch {
      return false;
    }
  } else if (profile) {
    await save({ profile: "", sampleIds: [], generatedAt: 0, model: "", sampleFingerprint: "" }, false);
  } else {
    return false;
  }
  return true;
}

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
    return JSON.parse(accountStorage.getItem(cacheKey(voiceId)) ?? "null") ?? undefined;
  } catch {
    return undefined;
  }
}

function writeCache(voiceId: VoiceId, value: ProfileCache) {
  try {
    accountStorage.setItem(cacheKey(voiceId), JSON.stringify(value));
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

  const run: Promise<ScopedProfile> = Promise.resolve().then(async () => {
    const fingerprint = profileFingerprint(samples);
    const saved = readCache(voiceId);
    const completed = saved?.complete === false ? saved.previous : saved;
    const previous = completed && { fingerprint: completed.fingerprint, profile: completed.profile };
    const checkCurrent = () => {
      if (pending.get(voiceId) !== run) throw new Error("Writing sources changed. Analyze sources again.");
    };
    const profile = await buildScopedProfile(samples, (request) => {
      checkCurrent();
      return generateText(request);
    }, saved?.profile, (partial) => {
      checkCurrent();
      writeCache(voiceId, { fingerprint, profile: partial, complete: false, previous });
    });
    checkCurrent();
    writeCache(voiceId, { fingerprint, profile });
    return profile;
  });
  pending.set(voiceId, run);
  try {
    return await run;
  } finally {
    if (pending.get(voiceId) === run) pending.delete(voiceId);
  }
}

export async function extractVoiceProfile(opts: {
  samples: Sample[];
}): Promise<VoiceProfile> {
  const samples = opts.samples.filter((s) => (s.voiceId ?? "self") === "self");

  if (samples.length === 0) {
    throw new Error("No samples to analyze. Add at least one writing sample first.");
  }

  const result = await refreshScopedProfile("self", samples);
  return derivedProfile(result.core, samples);
}

function derivedProfile(core: string, samples: SampleMeta[]): VoiceProfile {
  return {
    profile: core,
    sampleIds: samples.map((s) => s.id),
    generatedAt: Date.now(),
    model: "gpt-4.1-mini",
    sampleFingerprint: profileFingerprint(samples),
  };
}
