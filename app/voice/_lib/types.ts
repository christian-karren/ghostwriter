export type SampleKind = "own" | "liked" | "sent";
export type WritingFormat = "email" | "tweet" | "blog";
export type VoiceId = string;
export type ChatTurn = { role: "user" | "assistant"; content: string };
export type CanvasSelection = { start: number; end: number; instruction: string };

export type SampleMeta = {
  id: string;
  shortId: string;
  name: string;
  kind: SampleKind;
  voiceId?: VoiceId;
  format?: WritingFormat;
  rawPath: string;
  extractedPath: string | null;
  contentHash: string;
  wordCount: number;
  ext: string;
  createdAt: number;
  updatedAt: number;
  sourceDate?: number;
};

export type Sample = SampleMeta & { content: string };

export type Settings = {
  temperature: number;
  onboardingComplete: boolean;
};

export type Violation = {
  kind: "em-dash" | "colon" | "long-sentence" | "contrastive" | "pronoun-stack" | "ai-phrase" | "triplet";
  start: number;
  end: number;
  message: string;
};

export type VoiceProfile = {
  profile: string;
  sampleIds: string[];
  sampleFingerprint?: string;
  generatedAt: number;
  model: string;
  userEdited?: boolean;
};

export type Correction = {
  id: string;
  createdAt: number;
  request: string;
  draft: string;
  rewrite: string;
  note: string;
  lessons: string[];
  voiceId?: VoiceId;
  format?: WritingFormat;
};

export type CorrectionsLog = {
  corrections: Correction[];
  digest: string;
  digestUpdatedAt: number;
  digestUserEdited?: boolean;
};

export type GenerationSummary = {
  id: string;
  createdAt: number;
  request: string;
  accepted: boolean;
};

export type ArchivedGenerationMeta = {
  model: string;
  temperature: number;
  finishReason: string;
  ms: number;
  accepted: boolean;
  retried: boolean;
  flaggedPhrases?: string[];
};

export type GenerationFull = {
  id: string;
  createdAt: number;
  request: string;
  source: string | null;
  finalText: string;
  meta: ArchivedGenerationMeta | null;
};

export type LastDraft = {
  archivedId: string | null;
  request: string;
  output: string;
  attemptsUsed: number;
  truncated: boolean;
  flaggedPhrases: string[];
  finishedAt: number;
};

export type ArchiveGenerationInput = {
  request: string;
  source?: string;
  systemPrompt: string;
  draftV1: string;
  violationsV1: Violation[];
  draftV2?: string;
  violationsV2?: Violation[];
  finalText: string;
  meta: ArchivedGenerationMeta;
};
