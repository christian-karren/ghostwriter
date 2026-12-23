import { detectFormat } from "./sampleImport.mjs";
import { sampleFormat } from "./scopedVoice.mjs";

const MAX_HISTORY_TURNS = 8;
const MAX_HISTORY_BYTES = 8_192;
const encoder = new TextEncoder();

export const TIGHTEN_SELECTION_INSTRUCTION = "Tighten this passage, keeping my meaning and voice.";

/** @param {string} request @param {string} [editInstruction] @param {string} [context] */
export function draftExampleQuery(request, editInstruction, context) {
  return [request, editInstruction, context?.slice(0, 2000)].join(" ");
}

/** @param {{name: string, text: string}[]} attachments */
export function draftAttachmentContext(attachments) {
  return attachments.map(({ name, text }) => `# ${name}\n\n${text}`).join("\n\n");
}

/** @param {{role: "user" | "assistant", content: string}[]} history */
export function boundedDraftHistory(history) {
  let remaining = MAX_HISTORY_BYTES;
  const recent = [];
  for (const turn of history.slice(-MAX_HISTORY_TURNS).reverse()) {
    if (!turn?.content?.trim()) continue;
    remaining -= 32;
    if (remaining <= 0) break;
    const bytes = encoder.encode(turn.content);
    if (bytes.length <= remaining) {
      recent.push(turn);
      remaining -= bytes.length;
    } else {
      const marker = "\n[Earlier turn shortened]";
      if (remaining > marker.length) {
        const prefix = new TextDecoder().decode(bytes.subarray(0, remaining - marker.length), { stream: true });
        recent.push({ role: turn.role, content: prefix + marker });
      }
      break;
    }
  }
  return recent.reverse();
}

/** @param {import("./scopedVoice.mjs").Exemplar[]} samples @param {string} format */
export function draftExamples(samples, format) {
  const matching = samples.filter((sample) => (sampleFormat(sample) ?? detectFormat(sample.content)) === format);
  return matching.length ? matching : samples.filter((sample) => !sampleFormat(sample));
}
