import type { Violation, VoiceId, WritingFormat } from "./types";
import { findSlop } from "./slop.mjs";
import { countWords } from "./words";

export const MAX_SENTENCE_WORDS = 40;
const MAX_CONSECUTIVE_PRONOUN_OPENERS = 2;
const LENGTH_TOLERANCE = 0.1;

export type LengthTarget = { target: number; min: number; max: number };

export function parseTargetWordCount(request: string): LengthTarget | null {
  const normalized = request.replace(/(\d),(\d)/g, "$1$2");
  const match = normalized.match(/\b(\d{2,5})\s*[- ]?word/i);
  if (!match) return null;
  const target = parseInt(match[1], 10);
  if (target < 50 || target > 20000) return null;
  return {
    target,
    min: Math.floor(target * (1 - LENGTH_TOLERANCE)),
    max: Math.ceil(target * (1 + LENGTH_TOLERANCE)),
  };
}

export type LengthFeedback = {
  actual: number;
  target: number;
  min: number;
  max: number;
  status: "ok" | "short" | "long";
  delta: number;
};

export function checkLength(text: string, target: LengthTarget): LengthFeedback {
  const actual = countWords(text);
  if (actual < target.min) {
    return { actual, ...target, status: "short", delta: target.target - actual };
  }
  if (actual > target.max) {
    return { actual, ...target, status: "long", delta: actual - target.target };
  }
  return { actual, ...target, status: "ok", delta: 0 };
}

export function scrubDashes(text: string): string {
  return text
    .replace(/\s*[—–]\s*/g, ", ")
    .replace(/, ,/g, ",")
    .replace(/(,\s*){2,}/g, ", ");
}

export function scrubMarkdown(text: string): string {
  return (
    text
      // bold: **text** or __text__
      .replace(/\*\*(.+?)\*\*/g, "$1")
      .replace(/__(.+?)__/g, "$1")
      // italic: *text* (but not part of bold) and _text_
      .replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\w)/g, "$1$2")
      .replace(/(^|[^_\w])_(?!\s)([^_\n]+?)(?<!\s)_(?!\w)/g, "$1$2")
      // headings: leading "#" on a line
      .replace(/^\s*#{1,6}\s+/gm, "")
      // blockquote markers: leading ">"
      .replace(/^\s*>\s?/gm, "")
      // inline links: [text](url) -> text
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
  );
}

const PRONOUN_OPENER = /^(it'?s?|its|they|their|them|these|this|that|those|he|she|him|her|his|hers)\b/i;

export { flaggedPhrases } from "./slop.mjs";

export function scrubForFormat(text: string, format: WritingFormat): string {
  return format === "blog" ? text : scrubMarkdown(text);
}

const voiceEvidence = new Map<string, string[]>();

export function setStyleEvidence(voiceId: VoiceId, format: WritingFormat, examples: string[]) {
  voiceEvidence.set(JSON.stringify([voiceId, format]), examples);
}

export function findViolations(text: string, scope?: { format?: WritingFormat; voiceId?: VoiceId; examples?: string[] }): Violation[] {
  if (scope?.format || scope?.voiceId || scope?.examples) {
    const examples = scope.examples ?? voiceEvidence.get(JSON.stringify([scope.voiceId ?? "self", scope.format])) ?? [];
    if (examples.length < 3) return [];
    const normalize = (value: string) => value.toLowerCase().replace(/[’]/g, "'").replace(/\s+/g, " ");
    const evidence = examples.flatMap((example) => findViolations(example).map((violation) => ({
      kind: violation.kind,
      phrase: normalize(example.slice(violation.start, violation.end)),
    })));
    const inspect = scope.format === "blog"
      ? text.replace(/https?:\/\/[^\s)]+/g, (url) => " ".repeat(url.length))
      : text;
    return findViolations(inspect).filter((violation) =>
      !evidence.some(({ kind, phrase }) => kind === violation.kind &&
        (kind !== "ai-phrase" || phrase === normalize(inspect.slice(violation.start, violation.end)))));
  }
  const violations: Violation[] = findSlop(text);
  for (const match of text.matchAll(/–/g)) {
    const start = match.index ?? 0;
    violations.push({
      kind: "em-dash",
      start,
      end: start + match[0].length,
      message: "Em dash or en dash",
    });
  }

  for (const match of text.matchAll(/:/g)) {
    const start = match.index ?? 0;
    violations.push({
      kind: "colon",
      start,
      end: start + 1,
      message: "Colon",
    });
  }

  for (const s of splitSentences(text)) {
    const words = s.text.trim().split(/\s+/).filter(Boolean);
    if (words.length > MAX_SENTENCE_WORDS) {
      violations.push({
        kind: "long-sentence",
        start: s.start,
        end: s.end,
        message: `Sentence has ${words.length} words (max ${MAX_SENTENCE_WORDS})`,
      });
    }
  }

  const contrastive = [
    /\b(it'?s|that'?s|this is|they'?re|you'?re|we'?re)\s+not\s+(just\s+|simply\s+|merely\s+|only\s+)?[^.!?\n]{1,120}?[,;.\-]\s*(it'?s|that'?s|this is|they'?re|you'?re|we'?re|rather)\b/gi,
    /\bnot\s+(just|only|merely|simply)\s+[^.!?\n]{1,120}?,?\s*but\s+(also\s+)?\w/gi,
    /\b(isn'?t|aren'?t|wasn'?t|weren'?t)\s+[^.!?\n]{1,120}?[,;.\-]\s*(it'?s|that'?s|they'?re|rather)\b/gi,
  ];

  for (const re of contrastive) {
    for (const match of text.matchAll(re)) {
      const start = match.index ?? 0;
      violations.push({
        kind: "contrastive",
        start,
        end: start + match[0].length,
        message: '"Not X, it\'s Y" pattern',
      });
    }
  }

  for (const stack of findPronounStacks(text)) {
    violations.push(stack);
  }

  return mergeOverlapping(violations.sort((a, b) => a.start - b.start));
}

function findPronounStacks(text: string): Violation[] {
  const sentences = splitSentences(text);
  const violations: Violation[] = [];
  let runStart = -1;
  let runLength = 0;
  let runEnd = -1;

  for (let i = 0; i < sentences.length; i++) {
    const trimmed = sentences[i].text.trim();
    if (PRONOUN_OPENER.test(trimmed)) {
      if (runLength === 0) runStart = sentences[i].start;
      runLength += 1;
      runEnd = sentences[i].end;
    } else {
      if (runLength > MAX_CONSECUTIVE_PRONOUN_OPENERS) {
        violations.push({
          kind: "pronoun-stack",
          start: runStart,
          end: runEnd,
          message: `${runLength} sentences in a row start with a pronoun`,
        });
      }
      runLength = 0;
      runStart = -1;
      runEnd = -1;
    }
  }

  if (runLength > MAX_CONSECUTIVE_PRONOUN_OPENERS) {
    violations.push({
      kind: "pronoun-stack",
      start: runStart,
      end: runEnd,
      message: `${runLength} sentences in a row start with a pronoun`,
    });
  }

  return violations;
}

type SentenceSpan = { text: string; start: number; end: number };

function splitSentences(text: string): SentenceSpan[] {
  const spans: SentenceSpan[] = [];
  const re = /[^.!?\n]+(?:[.!?]+|\n|$)/g;
  for (const match of text.matchAll(re)) {
    const start = match.index ?? 0;
    const matched = match[0];
    if (!matched.trim()) continue;
    spans.push({ text: matched, start, end: start + matched.length });
  }
  return spans;
}

function mergeOverlapping(violations: Violation[]): Violation[] {
  if (violations.length === 0) return violations;
  const out: Violation[] = [];
  for (const v of violations) {
    const last = out[out.length - 1];
    if (last && last.kind === v.kind && v.start < last.end) {
      last.end = Math.max(last.end, v.end);
      continue;
    }
    out.push({ ...v });
  }
  return out;
}
