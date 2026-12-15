/** @param {{id: string}[]} corrections @param {string[]} sourceIds */
export function hasCurrentSources(corrections, sourceIds) {
  const active = new Set(corrections.map(({ id }) => id));
  return sourceIds.every((id) => active.has(id));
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
    .filter((c) => (c.voiceId ?? "self") === voiceId &&
      (c.format === format || (!c.format && voiceId === "self" && !guidance && !log.digestUserEdited)) &&
      !containsHoldout(c.draft) && !containsHoldout(c.rewrite))
    .slice(0, 25).flatMap((c) => c.lessons.filter((lesson) => !containsHoldout(lesson)));
  return { guidance, lessons };
}
