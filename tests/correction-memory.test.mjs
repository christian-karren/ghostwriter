import assert from "node:assert/strict";
import test from "node:test";
import { draftingGuidance, hasCurrentSources, resolveCorrectionsDigest } from "../app/voice/_lib/correctionMemory.mjs";
import { loadCorrections } from "../app/voice/_lib/backends/tauri.ts";
import { scopedSystemPrompt } from "../app/voice/_lib/scopedVoice.mjs";

const correction = {
  id: "blog-lesson", voiceId: "self", format: "blog",
  draft: "Old draft", rewrite: "New draft", lessons: ["Open with the tradeoff."],
};

function prompt(log, scope) {
  const { guidance, lessons } = draftingGuidance(log, scope);
  return scopedSystemPrompt({...scope, samples: [], query: "", generalGuidance: guidance, lessons});
}

test("hand-edited general guidance survives removal of a scoped lesson", () => {
  const log = { corrections: [correction], digest: "Prefer plain subheads.", digestUserEdited: true };
  const scope = { voiceId: "self", format: "blog" };
  assert.match(prompt(log, scope), /Open with the tradeoff/);
  assert.doesNotMatch(prompt(log, {...scope, format: "email"}), /Open with the tradeoff/);
  assert.doesNotMatch(prompt(log, {...scope, voiceId: "author:other"}), /Open with the tradeoff/);
  log.corrections = [];
  assert.doesNotMatch(prompt(log, scope), /Open with the tradeoff/);
  assert.match(prompt(log, scope), /General guidance from the user: Prefer plain subheads/);
  assert.match(prompt(log, {...scope, voiceId: "author:other"}), /Prefer plain subheads/);
});

test("machine guidance becomes invalid when a source is deleted, including a consolidation in flight", () => {
  const general = {...correction, id: "general-lesson", format: undefined};
  const idsUsedForConsolidation = [general.id];
  assert.equal(hasCurrentSources([general, correction], idsUsedForConsolidation), true);
  assert.equal(hasCurrentSources([correction], idsUsedForConsolidation), false);
  assert.equal(hasCurrentSources([correction], []), true);
});

test("learned author corrections do not override the author's source-led style", () => {
  const voiceId = "author:other";
  const log = { corrections: [{ ...correction, voiceId }], digest: "" };
  assert.doesNotMatch(prompt(log, { voiceId, format: "blog" }), /Open with the tradeoff/);
});

test("old studio lessons fill in when no shared digest has been saved", () => {
  const log = { corrections: [{...correction, voiceId: undefined, format: undefined}], digest: "" };
  const scope = { voiceId: "self", format: "email" };
  assert.match(prompt(log, scope), /Open with the tradeoff/);
  assert.doesNotMatch(prompt(log, {...scope, voiceId: "author:other"}), /Open with the tradeoff/);
  assert.doesNotMatch(prompt({...log, digestUserEdited: true}, scope), /Open with the tradeoff/);
  assert.match(prompt({...log, digest: "Saved shared digest."}, scope), /Saved shared digest/);
});

test("deleting one digest source retains live general lessons without exposing scoped lessons", async (t) => {
  const kept = { ...correction, id: "keep", format: undefined, lessons: ["Use short headings."] };
  const log = [kept, correction, { ...kept, id: "external", voiceId: "author:other", lessons: ["External lesson."] }];
  const digest = { markdown: "Use short headings. Avoid lists.", sourceCorrectionIds: ["keep", "deleted"] };
  const invoke = t.mock.fn(async (command) => command === "list_corrections" ? log : {
    exists: true, userEdited: false, markdown: digest.markdown, meta: { sourceCorrectionIds: digest.sourceCorrectionIds },
  });
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => { delete globalThis.window; });
  const loaded = await loadCorrections();
  assert.equal(loaded.digest, "- Use short headings.");
  assert.equal(invoke.mock.callCount(), 2);
  assert.equal(resolveCorrectionsDigest(log, digest), loaded.digest);
  assert.equal(resolveCorrectionsDigest([], digest), "");
  assert.equal(resolveCorrectionsDigest(log, { ...digest, sourceCorrectionIds: ["keep"] }), digest.markdown);
  assert.equal(resolveCorrectionsDigest(log, { ...digest, userEdited: true, markdown: "" }), "");
});
