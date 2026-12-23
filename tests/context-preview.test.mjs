import assert from "node:assert/strict";
import { test } from "node:test";
import { buildContextPreview, formatExampleCountLabel } from "../app/voice/_lib/contextPreview.mjs";
import { scopedSystemPrompt } from "../app/voice/_lib/scopedVoice.mjs";

const empty = { samples: [], voiceId: "self", format: "email", query: "", attachments: [], corrections: { corrections: [], digest: "" } };

test("example labels use the current format and number", () => {
  assert.equal(formatExampleCountLabel(4, "email"), "4 matching emails");
  assert.equal(formatExampleCountLabel(1, "email"), "1 matching email");
  assert.equal(formatExampleCountLabel(0, "email"), "No email examples yet");
  assert.equal(formatExampleCountLabel(2, "tweet"), "2 matching posts");
  assert.equal(formatExampleCountLabel(0, "blog"), "No blog post examples yet");
});

test("context counts scoped examples and previews the ranked prompt excerpts", () => {
  const samples = Array.from({ length: 7 }, (_, i) => ({
    id: String(i), format: "email", content: i === 6 ? "Quartz ".repeat(240) : `Example ${i}.`,
  }));
  const query = "quartz";
  const preview = buildContextPreview({ ...empty, query, samples: [
    ...samples, { id: "blog", content: "Quartz post", format: "blog" },
    { id: "other", content: "Quartz email", format: "email", voiceId: "other" },
  ] });
  assert.equal(preview.matchingCount, 7);
  assert.equal(preview.examples.length, 6);
  assert.equal(preview.examples[0].id, "6");
  assert.equal(preview.examples[0].name, "Untitled sample");
  const prompt = scopedSystemPrompt({ format: "email", query, samples });
  assert.deepEqual(preview.examples.map(({ excerpt }) => excerpt), JSON.parse(prompt.split("Voice examples: ")[1]));
});

test("empty examples and saved preferences are distinct from draft-only files", () => {
  assert.deepEqual(buildContextPreview(empty), {
    voiceId: "self", format: "email", matchingCount: 0, label: "No email examples yet", examples: [],
    draftOnlyAttachments: [], savedPreferences: { guidance: "", lessons: [] },
  });
  const text = "Synthetic brief. ".repeat(50);
  const preview = buildContextPreview({ ...empty, attachments: [{ id: "a", name: "Brief.md", text }],
    corrections: { digest: "Be direct.", corrections: [
      { format: "email", lessons: ["Omit filler."] },
      { format: "blog", lessons: ["Lead with an example."] },
      { voiceId: "other", format: "email", lessons: ["Not this voice."] },
    ] } });
  assert.deepEqual(preview.savedPreferences, { guidance: "Be direct.", lessons: ["Omit filler."] });
  assert.deepEqual(preview.draftOnlyAttachments, [{ id: "a", name: "Brief.md", chars: text.length, excerpt: text.slice(0, 500) + "…" }]);
});
