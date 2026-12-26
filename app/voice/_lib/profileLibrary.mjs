import { FORMATS, profileFingerprint, sampleFormat } from "./scopedVoice.mjs";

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

/** @param {import("./types").SampleMeta} before @param {import("./types").SampleMeta} after */
export function sourceChangedForAnalysis(before, after) {
  return profileFingerprint([before]) !== profileFingerprint([after]);
}

/** @param {Parameters<typeof sampleFormat>[0][]} sources */
export function readinessSummary(sources) {
  if (!sources.length) return "No writing samples yet";
  const counts = { email: 0, tweet: 0, blog: 0, unclassified: 0 };
  for (const source of sources) counts[sampleFormat(source) ?? "unclassified"]++;
  const labels = { email: "email", tweet: "post", blog: "blog post", unclassified: "writing sample" };
  const groups = [...FORMATS, /** @type {const} */ ("unclassified")].filter((format) => counts[format])
    .map((format) => `${counts[format]} ${labels[format]}${counts[format] === 1 ? "" : "s"}`);
  return `Ready with ${groups.join(", ")}`;
}
