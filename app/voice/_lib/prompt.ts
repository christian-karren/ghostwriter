import type { CanvasSelection, ChatTurn, VoiceId, WritingFormat } from "./types";
import { hydrateSamples, loadCorrections, loadProfile, loadSamples, loadSettings } from "./storage";
import { readScopedProfile } from "./profile";
import { draftingGuidance } from "./correctionMemory.mjs";
import { boundedDraftHistory, draftExampleQuery, draftExamples } from "./draftContext.mjs";
import { voicePatternRates } from "./voiceRetry.mjs";
import { isProfileStale, scopedSystemPrompt } from "./scopedVoice.mjs";
import { emailIdentityInstruction, inferEmailIdentity, NO_PLACEHOLDERS } from "./emailIdentity.mjs";
import { STRUCTURED_EMAIL_INSTRUCTION } from "./emailDraft.mjs";

function buildUserPrompt(request: string, sourceMaterial: string): string {
  const parts: string[] = [];
  parts.push(`# Writing request\n\n${request.trim()}`);
  if (sourceMaterial.trim()) {
    parts.push(
      `# Attached files

The user attached the following files as context for this task. Read them carefully. They may contain a rubric, an assignment description, source notes, an outline, or a draft to rewrite. Use them appropriately based on what they are. Follow any constraints they imply. If they look like notes or an outline, expand them in the user's voice. If they look like a rubric or instructions, treat them as requirements.

${sourceMaterial.trim()}`,
    );
  }
  return parts.join("\n\n");
}

type ScopedDraftRequest = {
  systemPrompt: string;
  messages: ChatTurn[];
  temperature: number;
  maxOutputTokens: number;
  styleRates: ReturnType<typeof voicePatternRates>;
  draftOutput: { format: WritingFormat; emailIdentity?: ReturnType<typeof inferEmailIdentity>; emailInstruction?: string; emailContext?: string };
};

export async function buildDraftRequest(opts: {
  voiceId: VoiceId;
  format: WritingFormat;
  request: string;
  context?: string;
  history?: ChatTurn[];
  canvas?: string;
  selection?: CanvasSelection;
}): Promise<ScopedDraftRequest> {
  const { voiceId, format, request, context, history = [], canvas = "", selection } = opts;
  if (selection && (!Number.isInteger(selection.start) || !Number.isInteger(selection.end) ||
    selection.start < 0 || selection.end > canvas.length || selection.start >= selection.end)) {
    throw new Error("The selection is outside the current draft.");
  }
  const [metas, profile, corrections, settings] = await Promise.all([
    loadSamples(), voiceId === "self" ? loadProfile() : null, loadCorrections(), loadSettings(),
  ]);
  const samples = await hydrateSamples(metas.filter((s) => (s.voiceId ?? "self") === voiceId));
  const scoped = readScopedProfile(voiceId, samples);
  const examples = draftExamples(samples, format);
  const { guidance, lessons } = draftingGuidance(corrections, { voiceId, format });
  const emailRevision = format === "email" && !selection && Boolean(canvas.trim());
  const emailIdentity = format === "email" && !selection && !emailRevision ? inferEmailIdentity(examples, voiceId, lessons) : undefined;
  const evidence = [...new Set(examples.map((s) => s.content.trim()).filter(Boolean))];
  const styleRates = voicePatternRates(evidence);
  const legacyCore = profile && (profile.userEdited || (samples.length > 0 && !isProfileStale(profile, samples)))
    ? profile.profile : undefined;
  const systemPrompt = scopedSystemPrompt({
    format, query: draftExampleQuery(request, selection?.instruction, context),
    samples: examples,
    core: profile?.userEdited ? legacyCore : scoped?.core ?? legacyCore,
    formatProfile: scoped?.formats[format]?.text,
    lessons, generalGuidance: guidance, selection: Boolean(selection),
  });
  const userPrompt = [
    buildUserPrompt(request, context ?? ""),
    canvas ? `# Current canvas\n\n${canvas}` : "",
    selection ? `# Selected text\n\n${JSON.stringify(canvas.slice(selection.start, selection.end))}\n\n# Edit instruction\n\n${selection.instruction}` : "",
  ].filter(Boolean).join("\n\n");
  return {
    systemPrompt: [systemPrompt, NO_PLACEHOLDERS, emailIdentity && STRUCTURED_EMAIL_INSTRUCTION, emailIdentity && emailIdentityInstruction(emailIdentity),
      emailRevision && "Preserve the existing email's greeting, sender name and sign-off unless the user explicitly asks to change them. Do not reset the writer's edits to profile defaults."].filter(Boolean).join("\n\n"),
    draftOutput: { format, emailIdentity, emailInstruction: request,
      emailContext: [context, ...history.filter(({ role }) => role === "user").map(({ content }) => content)].filter(Boolean).join("\n") },
    styleRates,
    messages: [...boundedDraftHistory(history), { role: "user", content: userPrompt }],
    temperature: settings.temperature,
    maxOutputTokens: selection ? 2048 : format === "blog" ? 8192 : 2048,
  };
}
