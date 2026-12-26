const LIMIT = 5;
const MAX_WORDS = 12;
const DETAIL = /^(?:evidence|examples?|when\b|why\b|avoid when|inappropriate)[^:]{0,30}:/i;

/** Short plain-text habits for display; model Markdown and supporting detail are dropped. */
export function voiceTraits(/** @type {string} */ text) {
  const traits = text.split(/\r?\n/).filter((line) => !/^\s*#{1,6}\s/.test(line)).map((line) => line
    .replace(/^\s*(?:>\s*|[-*+•]\s+|\d+[.)]\s+)+/, "")
    .replace(/\*+|`+|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])/gu, "")
    .replace(/^\d+[.)]\s+/, "")
    .trim())
    .filter((line) => line && !DETAIL.test(line) && !/(?::|^-{3,})$/.test(line))
    .flatMap((line) => line.split(/(?<=[\p{Ll}\p{N})”"'][.!?])\s+(?=\p{Lu})/u))
    .map((line) => {
      const words = line.split(/\s+/);
      return words.length > MAX_WORDS ? `${words.slice(0, MAX_WORDS).join(" ").replace(/[,;:.]$/, "")}…` : line.replace(/\.$/, "");
    });
  return [...new Set(traits)].slice(0, LIMIT);
}
