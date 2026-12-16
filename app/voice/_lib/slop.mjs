/** @type {["ai-phrase" | "em-dash" | "triplet", RegExp][]} */
const PATTERNS = [
  ["ai-phrase", /\b(?:I hope (?:this(?: email| message)? finds you|you(?:['’]re| are) doing) well|delv(?:e|es|ed|ing)(?: into)?|I (?:just )?wanted to (?:reach out|touch base)|please (?:don['’]t|do not) hesitate(?: to)?|circle back|touch base|at your earliest convenience|I appreciate your patience and understanding|in today['’]s fast[- ]paced world|it(?:['’]s| is) (?:important|worth) to note)\b/gi],
  ["em-dash", /—/g],
  ["triplet", /\b[\p{L}][\p{L}'’-]*(?: [\p{L}][\p{L}'’-]*)?, [\p{L}][\p{L}'’-]*(?: [\p{L}][\p{L}'’-]*)?, (?:and|or) [\p{L}][\p{L}'’-]*(?: [\p{L}][\p{L}'’-]*)?(?=[.!?;\n]|$)/giu],
];

const MESSAGES = {
  "ai-phrase": "Stock AI phrase",
  "em-dash": "Em dash",
  triplet: "Stock three-part list",
};

/** @param {string} text */
export function findSlop(text) {
  return PATTERNS.flatMap(([kind, pattern]) =>
    [...text.matchAll(pattern)].map((match) => ({
      kind,
      start: match.index,
      end: match.index + match[0].length,
      message: MESSAGES[kind],
    })),
  ).sort((a, b) => a.start - b.start);
}

/** @param {string} text */
export function flaggedPhrases(text) {
  return [...new Set(findSlop(text).map(({ start, end }) => text.slice(start, end)))];
}
