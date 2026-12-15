/** @param {string | undefined} voiceId */
export const usesLearnedStyle = (voiceId) => (voiceId ?? "self") === "self";

/** @param {string | undefined} voiceId @param {() => Promise<string[]>} extract */
export async function correctionLessons(voiceId, extract) {
  return usesLearnedStyle(voiceId) ? extract() : [];
}

/** @param {{id: string}[]} corrections @param {string[]} sourceIds */
export function hasCurrentSources(corrections, sourceIds) {
  const active = new Set(corrections.map(({ id }) => id));
  return sourceIds.every((id) => active.has(id));
}

/**
 * @param {{id: string, voiceId?: string, format?: string, lessons: string[]}[]} corrections
 * @param {{markdown: string, sourceCorrectionIds: string[], userEdited?: boolean}} digest
 */
export function resolveCorrectionsDigest(corrections, digest) {
  if (digest.userEdited || hasCurrentSources(corrections, digest.sourceCorrectionIds)) return digest.markdown;
  const lessons = corrections
    .filter((c) => !c.format && (c.voiceId ?? "self") === "self")
    .slice(0, 25)
    .flatMap((c) => c.lessons.map((lesson) => lesson.trim()).filter(Boolean));
  return [...new Set(lessons)].map((lesson) => `- ${lesson}`).join("\n");
}

/**
 * @param {{corrections: {id: string, voiceId?: string, format?: string, draft: string, rewrite: string, lessons: string[]}[], digest: string, digestUserEdited?: boolean}} log
 * @param {{voiceId: string, format: string, heldOut?: string}} scope
 */
export function draftingGuidance(log, { voiceId, format, heldOut = "" }) {
  const normalize = (text) => text.trim().replace(/\s+/g, " ").toLowerCase();
  const holdout = normalize(heldOut);
  const containsHoldout = (text) => !!holdout && normalize(text).includes(holdout);
  const guidance = !containsHoldout(log.digest) && (log.digestUserEdited || (voiceId === "self" && !holdout))
    ? log.digest.trim() : "";
  const lessons = log.corrections
    .filter((c) => usesLearnedStyle(voiceId) && (c.voiceId ?? "self") === voiceId &&
      (c.format === format || (!c.format && voiceId === "self" && !guidance && !log.digestUserEdited)) &&
      !containsHoldout(c.draft) && !containsHoldout(c.rewrite))
    .slice(0, 25).flatMap((c) => c.lessons.filter((lesson) => !containsHoldout(lesson)));
  return { guidance, lessons };
}
