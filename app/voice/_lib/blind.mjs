/** @typedef {"A" | "B" | "unsure"} Choice */
/** @typedef {{ timestamp: number, choice: Choice, real: "A" | "B", voiceId?: string, format?: string }} BlindResult */

/** @param {string} real @param {string} draft @param {boolean} firstIsReal */
export function arrangeReplies(real, draft, firstIsReal) {
  return firstIsReal
    ? { A: real, B: draft, real: /** @type {const} */ ("A") }
    : { A: draft, B: real, real: /** @type {const} */ ("B") };
}

/** @param {BlindResult} result */
export function fooled(result) {
  return result.choice !== result.real;
}

/** @param {BlindResult[]} results */
export function foolRate(results) {
  if (!results.length) return null;
  return Math.round(100 * results.filter(fooled).length / results.length);
}
