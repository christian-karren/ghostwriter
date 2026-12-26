import { hasEditableChange, proposeEditPreference } from "./learnFromEdit.mjs";
import type { ChatTurn, WritingFormat } from "./types";

export const STUDIO_KEY = "gw.studio.v1";

type EditPair = { draft: string; rewrite: string };
type DraftSuggestion = {
  base: string;
  text: string;
  instruction: string;
  selection?: { start: number; end: number };
};
export type StudioDraft = {
  id: string;
  title: string;
  format: WritingFormat;
  voiceId: string;
  canvas: string;
  baseline: string;
  segments: EditPair[];
  turns: ChatTurn[];
  context: { id: string; name: string; text: string }[];
  composer: string;
  updatedAt: number;
  done: boolean;
  submittedAt?: number;
  suggestion?: DraftSuggestion;
};
type LearnJob = EditPair & {
  id: string;
  draftId: string;
  request: string;
  format: WritingFormat;
  voiceId: string;
  status: "proposed" | "pending" | "failed" | "done";
  summary?: string;
  proposedRule?: string;
  before?: string;
  after?: string;
  error?: string;
  lessons?: number;
};
export type StudioState = {
  version: 1;
  activeId: string;
  drafts: StudioDraft[];
  jobs: LearnJob[];
};

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, child]) => [key, canonicalize(child)]));
  }
  return value;
}

export function verifyStudioCopy(source: StudioState, copied: StudioState): boolean {
  const canonical = ({ activeId, drafts, jobs }: StudioState) => JSON.stringify(canonicalize({ activeId, drafts, jobs }));
  return canonical(source) === canonical(copied);
}

export function exportRecoveryJson({ version, activeId, drafts, jobs }: StudioState): string {
  return JSON.stringify({ version, activeId, drafts, jobs }, null, 2);
}

export function exportDraftMarkdown(draft: StudioDraft): string {
  return draft.canvas && draft.composer
    ? `${draft.canvas}\n\n## Unsent notes\n\n${draft.composer}`
    : draft.canvas || draft.composer;
}

export function formatBackupFilename(now = new Date()): string {
  return `ghostwriter-backup-${now.toISOString().slice(0, 10)}.json`;
}

function wellFormedTitle(title: string): string {
  return title.replace(/\p{Surrogate}/gu, "\ufffd");
}

function shortenTitle(title: string, limit: number): string {
  return wellFormedTitle(Array.from(title).slice(0, limit).join(""));
}

export function titleFrom(text: string): string {
  return shortenTitle(text.replace(/\s+/g, " ").trim(), 65);
}

export function normalizeStudioTitles(state: StudioState): StudioState {
  return { ...state, drafts: state.drafts.map((draft) => {
    const title = wellFormedTitle(draft.title);
    return title === draft.title ? draft : { ...draft, title };
  }) };
}

export function newDraft(format: WritingFormat = "email"): StudioDraft {
  return {
    id: crypto.randomUUID(), title: "Untitled draft", format, voiceId: "self",
    canvas: "", baseline: "", segments: [], turns: [], context: [], composer: "",
    updatedAt: Date.now(), done: false,
  };
}

export function emptyStudio(): StudioState {
  const draft = newDraft();
  return { version: 1, activeId: draft.id, drafts: [draft], jobs: [] };
}

/** Unsent notes stay saved without becoming placeholder conversations. */
export function isConversation(draft: StudioDraft): boolean {
  return draft.submittedAt !== undefined || draft.turns.length > 0 || !!draft.canvas.trim();
}

/** Saved briefs are recoverable separately, without naming a conversation before submission. */
export function unsentBriefTitle(draft: StudioDraft): string | null {
  if (isConversation(draft)) return null;
  return titleFrom(draft.composer) || (draft.context.length ? wellFormedTitle(draft.context[0].name.trim()) || "Attached notes" : null);
}

export function searchUnsentBriefs(drafts: StudioDraft[], search: string) {
  const query = search.toLowerCase();
  return drafts.flatMap((draft) => {
    const title = unsentBriefTitle(draft);
    const text = draft.composer.replace(/\s+/g, " ").toLowerCase();
    return title && (title.toLowerCase().includes(query) || text.includes(query)) ? [{ draft, title }] : [];
  });
}

/** New opens the saved composer before allocating another hidden draft. */
export function createOrResumeDraft(state: StudioState): StudioState {
  const unsent = state.drafts.filter((draft) => !isConversation(draft));
  const pending = unsent.find((draft) => draft.composer.trim() || draft.context.length) ?? unsent[0];
  if (pending) return { ...state, activeId: pending.id };
  const draft = newDraft();
  return { ...state, activeId: draft.id, drafts: [draft, ...state.drafts] };
}

export function conversationTitle(draft: StudioDraft): string {
  const title = wellFormedTitle(draft.title.trim());
  if (title && title !== "Untitled draft") return title;
  const text = draft.turns.find((turn) => turn.role === "user")?.content || draft.canvas;
  return titleFrom(text) || "Saved writing";
}

/** Persist the name at submission, even if generation is slow or fails. */
export function submitDraft(draft: StudioDraft, request: string): StudioDraft {
  if (!request.trim()) return draft;
  const now = Date.now();
  return { ...draft, submittedAt: draft.submittedAt ?? now, updatedAt: now,
    title: !draft.title.trim() || draft.title === "Untitled draft"
      ? titleFrom(request) : wellFormedTitle(draft.title) };
}

export function cancelDraftSubmission(draft: StudioDraft, beforeSubmission: StudioDraft): StudioDraft {
  if (isConversation(beforeSubmission) || draft.submittedAt === undefined ||
      draft.turns.length || draft.canvas.trim() || draft.suggestion) return draft;
  const brief = { ...draft, title: beforeSubmission.title };
  delete brief.submittedAt;
  return brief;
}

export const STUDIO_STARTERS: { format: WritingFormat; instruction: string }[] = [
  { format: "email", instruction: "Turn these messy notes into an email" },
  { format: "tweet", instruction: "Help me make a point in a short post" },
  { format: "blog", instruction: "Find the story in these ideas" },
];

/** Replace only our known starter prefix, never the writer's notes after it. */
export function withStarter(draft: StudioDraft, format: WritingFormat, instruction: string): StudioDraft {
  const previous = STUDIO_STARTERS.find((starter) => draft.composer.startsWith(`${starter.instruction}:\n\n`));
  const notes = previous ? draft.composer.slice(previous.instruction.length + 3) : draft.composer;
  return { ...draft, format, composer: `${instruction}:\n\n${notes}`, updatedAt: Date.now() };
}

/** Explicit deletion also frees the duplicate text held by that draft's jobs. */
export function removeDraft(state: StudioState, id: string): StudioState {
  if (!state.drafts.some((draft) => draft.id === id)) return state;
  const drafts = state.drafts.filter((draft) => draft.id !== id);
  if (!drafts.length) drafts.push(newDraft());
  return { ...state, drafts, activeId: state.activeId === id ? drafts[0].id : state.activeId,
    jobs: state.jobs.filter((job) => job.draftId !== id) };
}

function isPair(value: unknown): value is EditPair {
  return !!value && typeof value === "object" &&
    typeof (value as EditPair).draft === "string" && typeof (value as EditPair).rewrite === "string";
}

function isValidSelection(selection: unknown, baseLength: number): boolean {
  if (selection === undefined) return true;
  if (!selection || typeof selection !== "object") return false;
  const { start, end } = selection as { start?: unknown; end?: unknown };
  return Number.isInteger(start) && Number.isInteger(end) &&
    (start as number) >= 0 && (end as number) > (start as number) && (end as number) <= baseLength;
}

/** Reject incompatible/corrupt saves rather than silently overwriting someone's writing. */
export function parseStudio(raw: string | null): StudioState {
  if (!raw) return emptyStudio();
  let state: StudioState;
  try {
    state = JSON.parse(raw) as StudioState;
  } catch {
    throw new Error("Your saved studio could not be opened. Its data has been kept intact. Export a recovery copy before clearing site data.");
  }
  const formats = new Set(["email", "tweet", "blog"]);
  if (!state || typeof state !== "object" || Array.isArray(state) ||
      state.version !== 1 || !Array.isArray(state.drafts) || !state.drafts.length ||
      !Array.isArray(state.jobs) || !state.drafts.every((d) =>
        !!d && typeof d === "object" &&
        typeof d.id === "string" && typeof d.title === "string" && formats.has(d.format) &&
        typeof d.voiceId === "string" && typeof d.canvas === "string" &&
        typeof d.baseline === "string" && typeof d.composer === "string" &&
        typeof d.updatedAt === "number" && Number.isFinite(d.updatedAt) && typeof d.done === "boolean" &&
        (d.submittedAt === undefined || (typeof d.submittedAt === "number" && Number.isFinite(d.submittedAt))) &&
        Array.isArray(d.segments) && d.segments.every(isPair) &&
        Array.isArray(d.context) && d.context.every((c) => !!c && typeof c === "object" && typeof c.id === "string" && typeof c.name === "string" && typeof c.text === "string") &&
        Array.isArray(d.turns) && d.turns.every((t) => !!t && typeof t === "object" && ["user", "assistant"].includes(t.role) && typeof t.content === "string") &&
        (d.suggestion === undefined || (!!d.suggestion && typeof d.suggestion === "object" && typeof d.suggestion.base === "string" && typeof d.suggestion.text === "string" && typeof d.suggestion.instruction === "string" && isValidSelection(d.suggestion.selection, d.suggestion.base.length)))) ||
      !state.jobs.every((j) => isPair(j) && typeof j.id === "string" && typeof j.draftId === "string" &&
        typeof j.request === "string" && typeof j.voiceId === "string" && formats.has(j.format) && ["proposed", "pending", "failed", "done"].includes(j.status) &&
        [j.summary, j.proposedRule, j.before, j.after].every((value) => value === undefined || typeof value === "string"))) {
    throw new Error("Your saved studio could not be opened. Its data has been kept intact. Export a recovery copy before clearing site data.");
  }
  if (!state.drafts.some((d) => d.id === state.activeId)) state.activeId = state.drafts[0].id;
  return normalizeStudioTitles(state);
}

export function suggestionText(suggestion: DraftSuggestion): string {
  const { selection, base, text } = suggestion;
  if (!selection) return text;
  if (selection.start < 0 || selection.end <= selection.start || selection.end > base.length) {
    throw new Error("That selection is no longer valid. Select the text again.");
  }
  // Generation normalizes its output. Keep the selected boundary separators so
  // selecting a sentence with its space/newline cannot join its neighbours.
  const selected = base.slice(selection.start, selection.end);
  const leading = selected.match(/^\s*/u)?.[0] ?? "";
  const trailing = selected.trim() ? selected.match(/\s*$/u)?.[0] ?? "" : "";
  return base.slice(0, selection.start) + leading + text.trim() + trailing + base.slice(selection.end);
}

/** Only apply against the exact snapshot the agent saw. Never overwrite newer manual edits. */
export function acceptSuggestion(draft: StudioDraft): StudioDraft {
  const suggestion = draft.suggestion;
  if (!suggestion) return draft;
  if (draft.canvas !== suggestion.base) throw new Error("The draft changed. Ask for the revision again to keep your latest edits.");
  const canvas = suggestionText(suggestion);
  const segments = draft.baseline.trim() && draft.canvas.trim() && draft.baseline !== draft.canvas
    ? [...draft.segments, { draft: draft.baseline, rewrite: draft.canvas }]
    : draft.segments;
  return { ...draft, canvas, baseline: canvas, segments, suggestion: undefined, done: false, updatedAt: Date.now() };
}

export function discardSuggestion(draft: StudioDraft): StudioDraft {
  const { suggestion, turns } = draft;
  if (!suggestion) return draft;
  const [instruction, revision] = turns.slice(-2);
  const hasProposal = instruction?.role === "user" && instruction.content === suggestion.instruction &&
    revision?.role === "assistant" && revision.content === suggestion.text;
  return { ...draft, suggestion: undefined, turns: hasProposal ? turns.slice(0, -2) : turns };
}

function addEditProposals(state: StudioState, draft: StudioDraft, pairs: EditPair[], shouldLearn = hasEditableChange): StudioState {
  if (draft.voiceId !== "self") return state;
  const jobs = [...state.jobs];
  for (const pair of pairs) {
    if (!shouldLearn(pair.draft, pair.rewrite) || jobs.some((j) => j.draftId === draft.id && j.draft === pair.draft && j.rewrite === pair.rewrite)) continue;
    const proposal = proposeEditPreference(pair.draft, pair.rewrite, draft.format);
    if (!proposal) continue;
    jobs.push({ ...pair, id: crypto.randomUUID(), draftId: draft.id, request: draft.turns.find((t) => t.role === "user")?.content ?? draft.title,
      format: draft.format, voiceId: draft.voiceId, status: "proposed",
      summary: proposal.summary, proposedRule: proposal.rule, before: proposal.before, after: proposal.after });
  }
  return jobs.length === state.jobs.length ? state : { ...state, jobs };
}

/** Repeated Copy/Export/Done clicks share stable jobs, including after a restart. */
export function finishDraft(state: StudioState, draftId: string, shouldLearn = hasEditableChange, markDone = false): StudioState {
  const draft = state.drafts.find((d) => d.id === draftId);
  if (!draft) return state;
  const next = addEditProposals(state, draft, [...draft.segments, { draft: draft.baseline, rewrite: draft.canvas }], shouldLearn);
  return markDone && !draft.done ? { ...next, drafts: next.drafts.map((d) => d.id === draftId ? { ...d, done: true } : d) } : next;
}

export function proposeEditForDraft(state: StudioState, draftId: string): StudioState {
  const draft = state.drafts.find((d) => d.id === draftId);
  return draft ? addEditProposals(state, draft, [...draft.segments, { draft: draft.baseline, rewrite: draft.canvas }]) : state;
}

export function purgeLearningJob(state: StudioState, jobId: string): StudioState {
  const job = state.jobs.find((job) => job.id === jobId);
  if (!job) return state;
  const drafts = state.drafts.map((draft) => {
    if (draft.id !== job.draftId) return draft;
    const baseline = job.draft === draft.baseline && job.rewrite === draft.canvas ? draft.canvas : draft.baseline;
    const segments = draft.segments.filter((pair) => pair.draft !== job.draft || pair.rewrite !== job.rewrite);
    return baseline === draft.baseline && segments.length === draft.segments.length ? draft : { ...draft, baseline, segments };
  });
  return { ...state, drafts, jobs: state.jobs.filter((job) => job.id !== jobId) };
}

export function dismissLearningJob(state: StudioState, jobId: string): StudioState {
  return purgeLearningJob(state, jobId);
}

export function exportName(title: string): string {
  const basename = title.replace(/[^\p{L}\p{N}\s_-]/gu, "").trim().replace(/\s+/g, "-");
  return (shortenTitle(basename, 70) || "ghostwriter-draft") + ".md";
}
