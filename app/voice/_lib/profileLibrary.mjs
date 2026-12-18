import { FORMATS, sampleFormat } from "./scopedVoice.mjs";

/** @param {string} voiceId */
export function profileName(voiceId) {
  return voiceId === "self" ? "My voice" : voiceId.replace(/^author:/, "").replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

/** @param {{voiceId?: string}[]} samples */
export function profileIds(samples) {
  return [...new Set(["self", ...samples.flatMap(({ voiceId }) => voiceId?.startsWith("author:") ? [voiceId] : [])])];
}

/** @param {{voiceId?: string}[]} samples @param {string} activeId */
export function draftVoiceOptions(samples, activeId) {
  const options = profileIds(samples).map((id) => ({ id, name: profileName(id) }));
  if (!options.some(({ id }) => id === activeId)) {
    options.push({ id: activeId, name: `${profileName(activeId)} (no sources)` });
  }
  return options;
}

/** @param {string} voiceId @param {"voice"} [tab] */
export function profileHref(voiceId, tab) {
  return `/voice/profiles?voice=${encodeURIComponent(voiceId)}${tab ? "&tab=" + tab : ""}`;
}

/** @param {Parameters<typeof sampleFormat>[0][]} sources */
export function profileDraftFormat(sources) {
  const available = new Set(sources.map(sampleFormat));
  return FORMATS.find((format) => available.has(format)) ?? "email";
}
