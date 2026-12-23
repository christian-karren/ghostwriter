const patterns = [
  { id: "contrast", re: /\b(?:not\s+(?:just|only|simply|merely)|isn['’]t\s+just)\s+[^.!?\n]{1,100}?(?:[,;:—–-]\s*(?:it['’]s|it is|rather|but)|\s+but\b)/gi, feedback: "State the actual distinction without the stock 'not just X, it’s Y' setup." },
  { id: "imagine", re: /^\s*(?:#{1,6} [^\n]+\n\s*)?Imagine\b/gi, feedback: "Open on a specific detail from the brief instead of asking the reader to imagine a scene." },
  { id: "abstract", re: /\b(?:fundamental(?:ly)?|refram(?:e[sd]?|ing)|pivot(?:s|ed|ing)?)\b/gi, feedback: "Replace the broad label with the specific change and what it means for someone." },
  { id: "right", re: /\bright\s*\?/gi, feedback: "Drop the conversational 'right?' tag and make the point directly." },
];

/** @param {unknown} error */
export function isAbortError(error) {
  return typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";
}

/** @param {AbortSignal} [signal] */
export function throwIfAborted(signal) {
  if (signal?.aborted) throw new DOMException("Request canceled", "AbortError");
}

/** @param {string[]} samples */
export function voicePatternRates(samples) {
  const words = samples.reduce((sum, text) => sum + (text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0), 0);
  return patterns.map(({ id, re }) => {
    const count = samples.reduce((sum, text) => sum + [...text.matchAll(re)].length, 0);
    return { id, count, words, perThousand: words ? 1000 * count / words : 0 };
  });
}

/** @param {string} text @param {ReturnType<typeof voicePatternRates>} evidence */
export function voiceFeedback(text, evidence) {
  const notes = [];
  for (const { id, re, feedback } of patterns) {
    const rate = evidence.find((item) => item.id === id);
    if (!rate || rate.words < 500 || rate.perThousand > 0.5) continue;
    const match = text.matchAll(re).next().value;
    if (match) notes.push(`${feedback} Found: ${JSON.stringify(match[0].trim().slice(0, 120))}`);
  }
  return notes;
}

/**
 * @template {{systemPrompt: string, messages: {role: "user" | "assistant", content: string}[]}} Request
 * @template {{text: string, finishReason: string}} Result
 * @param {Request} request
 * @param {(request: Request) => Promise<Result>} generate
 * @param {ReturnType<typeof voicePatternRates>} evidence
 * @param {AbortSignal} [signal]
 */
export async function generateWithVoiceRetry(request, generate, evidence, signal) {
  throwIfAborted(signal);
  const first = await generate(request);
  throwIfAborted(signal);
  if (/^(length|max_tokens)$/i.test(first.finishReason)) return first;
  const notes = voiceFeedback(first.text, evidence);
  if (!notes.length) return first;
  try {
    const retry = await generate({
      ...request,
      messages: [...request.messages, { role: "assistant", content: first.text }, {
        role: "user",
        content: "Revise the response above, keeping the original request, facts, and output scope. Address only these voice mismatches:\n- " + notes.join("\n- "),
      }],
    });
    throwIfAborted(signal);
    return retry.text.trim() && !/^(length|max_tokens)$/i.test(retry.finishReason) &&
      voiceFeedback(retry.text, evidence).length < notes.length ? retry : first;
  } catch (error) {
    throwIfAborted(signal);
    if (isAbortError(error)) throw error;
    return first;
  }
}
