"use client";

import { generateText } from "./openai";
import type { Sample, VoiceProfile } from "./types";
import { profileRequest } from "./voicePipeline.mjs";

export async function extractVoiceProfile(opts: {
  samples: Sample[];
}): Promise<VoiceProfile> {
  const samples = opts.samples.filter((s) => (s.voiceId ?? "self") === "self");

  if (samples.length === 0) {
    throw new Error("No samples to analyze. Add at least one writing sample first.");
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
  };
}

export function isProfileStale(profile: VoiceProfile, samples: Pick<Sample, "id" | "voiceId">[]): boolean {
  const currentIds = new Set(samples.filter((s) => (s.voiceId ?? "self") === "self").map((s) => s.id));
  const profileIds = new Set(profile.sampleIds);
  if (currentIds.size !== profileIds.size) return true;
  for (const id of currentIds) {
    if (!profileIds.has(id)) return true;
  }
  return false;
}
