import assert from "node:assert/strict";
import test from "node:test";
import { draftingGuidance, hasCurrentSources } from "../app/voice/_lib/correctionMemory.mjs";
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

test("old studio lessons fill in when no shared digest has been saved", () => {
  const log = { corrections: [{...correction, voiceId: undefined, format: undefined}], digest: "" };
  const scope = { voiceId: "self", format: "email" };
  assert.match(prompt(log, scope), /Open with the tradeoff/);
  assert.doesNotMatch(prompt(log, {...scope, voiceId: "author:other"}), /Open with the tradeoff/);
  assert.doesNotMatch(prompt({...log, digestUserEdited: true}, scope), /Open with the tradeoff/);
  assert.match(prompt({...log, digest: "Saved shared digest."}, scope), /Saved shared digest/);
});
