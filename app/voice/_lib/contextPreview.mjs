import { draftingGuidance } from "./correctionMemory.mjs";
import { draftAttachmentContext, draftExampleQuery, draftExamples, TIGHTEN_SELECTION_INSTRUCTION } from "./draftContext.mjs";
import { draftVoiceExcerpts } from "./scopedVoice.mjs";

/** @param {number} count @param {"email" | "tweet" | "blog"} format */
export function formatExampleCountLabel(count, format) {
  const noun = { email: "email", tweet: "post", blog: "blog post" }[format];
  return count ? `${count} matching ${noun}${count === 1 ? "" : "s"}` : `No ${noun} examples yet`;
}

/**
 * @param {{
 *   samples: import("./scopedVoice.mjs").Exemplar[],
 *   voiceId: string,
 *   format: "email" | "tweet" | "blog",
 *   query: string,
 *   attachments: {id: string, name: string, text: string}[],
 *   corrections: Parameters<typeof draftingGuidance>[0],
 * }} input
 */
export function buildContextPreview({ samples, voiceId, format, query, attachments, corrections }) {
  const examples = draftExamples(samples.filter((s) => (s.voiceId ?? "self") === voiceId), format);
  return {
    voiceId, format, matchingCount: examples.length, label: formatExampleCountLabel(examples.length, format),
    examples: draftVoiceExcerpts(examples, query, format).map(({ id, name, excerpt }) => ({
      id, name: name || "Untitled sample", excerpt,
    })),
    draftOnlyAttachments: attachments.map(({ id, name, text }) => {
      const chars = Array.from(text);
      return { id, name, chars: text.length, excerpt: chars.length > 500 ? chars.slice(0, 500).join("") + "…" : text };
    }),
    savedPreferences: draftingGuidance(corrections, { voiceId, format }),
  };
}

/** @param {Omit<Parameters<typeof buildContextPreview>[0], "query">} input */
export function buildTightenPreview(input) {
  const instruction = TIGHTEN_SELECTION_INSTRUCTION;
  return buildContextPreview({
    ...input, query: draftExampleQuery(instruction, instruction, draftAttachmentContext(input.attachments)),
  });
}
