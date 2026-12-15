"use client";

import { generateText } from "./openai";
import { createCorrectionQueue } from "./correctionQueue.mjs";
import {
  appendCorrection,
  loadCorrections,
  saveCorrectionsDigest,
} from "./storage";
import type { Correction, VoiceId, WritingFormat } from "./types";

const EXTRACT_SYSTEM = `You are analyzing a writer's correction to an AI draft. Your job is to extract concrete, actionable style lessons that a future model can apply when writing for this user.

You will receive three pieces of information.
1. The user's original writing request.
2. The AI's draft that the user was unhappy with.
3. The user's rewrite of that draft.

Compare the draft and the rewrite carefully. Identify specific differences in:
- Word choice (words they cut, words they swapped, vocabulary they prefer)
- Sentence structure (rhythm, length, opening patterns, complexity)
- Organization (paragraph structure, transitions, how they lead and resolve ideas)
- Tone and register (formality, hedging, authority, humor)
- Content choices (what they added, removed, emphasized, or de-emphasized)
- Specific patterns you can name (e.g., "they cut all instances of 'truly' and 'incredibly'", "they replaced generic 'tech giants' with named companies")

Output a list of 3 to 10 lessons. Each lesson is one short imperative sentence telling a future model exactly what to do. Write them so they are concrete and applicable, not vague.

GOOD LESSONS:
- Replace "leverage" with "use" or a more specific verb
- Cut filler adjectives like "truly," "incredibly," "groundbreaking," and "unprecedented"
- Lead paragraphs with a concrete claim, not a setup sentence
- Prefer specific named companies and products over generic terms like "tech giants"
- Vary sentence openings instead of stacking pronouns like "Its," "They," "These"
- Use longer compound sentences with commas in the 16 to 20 word range
- Surface a personal judgment or critique in each paragraph rather than staying neutral

BAD LESSONS (avoid these, they are too vague):
- Write better
- Be more concrete
- Match the user's voice
- Use better word choice

Output ONLY the bulleted list. No preamble. No commentary. No headers. Each lesson on its own line, prefixed with "- ".`;

const CONSOLIDATE_SYSTEM = `You are consolidating a writer's accumulated style corrections into a single clean reference document. A future model will read this document at the top of every system prompt and apply it.

Below is a list of lessons extracted from past corrections. Some may overlap. Some may contradict.

Produce a clean, well-organized digest. Group related items. Resolve contradictions in favor of more recent or more frequently repeated guidance. Cut duplicates.

Output a single coherent passage of 200 to 500 words, written in second-person imperative ("Do X. Avoid Y."). Use short labeled sections if helpful. Output ONLY the digest. No preamble. No commentary.`;

async function extractLessons(opts: {
  request: string;
  draft: string;
  rewrite: string;
  note?: string;
}): Promise<string[]> {
  const { request, draft, rewrite, note } = opts;
  if (!draft.trim() || !rewrite.trim()) {
    throw new Error("Need both the draft and your rewrite to extract lessons.");
  }
  const userPrompt = `# Request\n\n${request.trim() || "(no request recorded)"}\n\n# AI draft\n\n${draft.trim()}\n\n# User's rewrite\n\n${rewrite.trim()}${
    note?.trim() ? `\n\n# User's note about the change\n\n${note.trim()}` : ""
  }`;

  const result = await generateText({
    operation: "rewrite",
    systemPrompt: EXTRACT_SYSTEM,
    userPrompt,
    temperature: 0.3,
    maxOutputTokens: 4096,
  });

  return parseLessons(result.text);
}

export async function consolidateDigest(opts: {
  corrections: Correction[];
}): Promise<string> {
  const { corrections } = opts;
  if (corrections.length === 0) return "";

  const allLessons = corrections
    .filter((c) => !c.format && (c.voiceId ?? "self") === "self")
    .slice(-25)
    .flatMap((c) => c.lessons)
    .filter((l) => l.trim().length > 0);

  if (allLessons.length === 0) return "";

  const userPrompt = `Accumulated lessons:\n\n${allLessons
    .map((l) => `- ${l}`)
    .join("\n")}`;

  const result = await generateText({
    operation: "rewrite",
    systemPrompt: CONSOLIDATE_SYSTEM,
    userPrompt,
    temperature: 0.3,
    maxOutputTokens: 1024,
  });

  return result.text.trim();
}

type RecordCorrectionOptions = {
  id?: string;
  request: string;
  draft: string;
  rewrite: string;
  note?: string;
  voiceId?: VoiceId;
  format?: WritingFormat;
  forceDigestOverwrite?: boolean;
};

export const recordCorrection: (opts: RecordCorrectionOptions) =>
  Promise<{ correction: Correction; digestError?: string }> = createCorrectionQueue({
  read: loadCorrections,
  append: appendCorrection,
  async create(id, { request, draft, rewrite, note, voiceId, format }: RecordCorrectionOptions) {
    const lessons = await extractLessons({ request, draft, rewrite, note });
    return {
      id,
      createdAt: Date.now(),
      request: request.trim(),
      draft: draft.trim(),
      rewrite: rewrite.trim(),
      note: note?.trim() ?? "",
      lessons,
      voiceId,
      format,
    };
  },
  async updateDigest({ voiceId, format }, { forceDigestOverwrite }) {
    if (format || (voiceId && voiceId !== "self")) return;
    const log = await loadCorrections();
    if (log.digestUserEdited && !forceDigestOverwrite) return;
    const unscoped = log.corrections.filter((c) => !c.format && (c.voiceId ?? "self") === "self");
    const digest = await consolidateDigest({ corrections: unscoped });
    await saveCorrectionsDigest({
      markdown: digest,
      sourceCorrectionIds: unscoped.map((c) => c.id),
      force: forceDigestOverwrite,
      machine: true,
    });
  },
});

export function shouldLearnFromEdit(draft: string, final: string): boolean {
  const words = (text: string) => text.trim().split(/\s+/).filter(Boolean);
  const before = words(draft);
  const after = words(final);
  if (!before.length || !after.length) return false;

  const frequencies = new Map<string, number>();
  for (const word of before) frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of after) {
    const count = frequencies.get(word) ?? 0;
    if (!count) continue;
    shared++;
    frequencies.set(word, count - 1);
  }
  const total = Math.max(before.length, after.length);
  return (total - shared) / total > 0.1;
}

function parseLessons(raw: string): string[] {
  const lines = raw.split("\n");
  const lessons: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const cleaned = trimmed
      .replace(/^[-*•]\s*/, "")
      .replace(/^\d+\.\s*/, "")
      .trim();
    if (!cleaned) continue;
    if (cleaned.length < 8) continue;
    lessons.push(cleaned);
  }
  return lessons;
}
