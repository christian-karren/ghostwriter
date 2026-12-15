import test from "node:test";
import assert from "node:assert/strict";
import { buildStyleSpec, compileStyleSpec, measureStyle, styleSpecFeedback } from "../app/voice/_lib/styleSpec.mjs";
import { generateWithVoiceRetry } from "../app/voice/_lib/voiceRetry.mjs";
import { scopedSystemPrompt } from "../app/voice/_lib/scopedVoice.mjs";

test("measurements serialize with stable counts and rates", () => {
  const samples = ["here's a quick note! WOW 😊\n\nThanks,\nSam", "Here's a quick note.\n\nThanks,\nSam"];
  const spec = measureStyle(samples);
  assert.deepEqual(JSON.parse(JSON.stringify(spec)), spec);
  assert.equal(spec.paragraph.count, 4);
  assert.ok(spec.uppercase > 0 && spec.emoji > 0 && spec.contractions > 0 && spec.lowercaseOpenings > 0);
  assert.deepEqual(spec.signoffs, [["thanks,", 2]]);
  assert.ok(spec.phrases.some(([phrase, count]) => phrase === "a quick note" && count === 2));
});

test("contrastive extraction accepts only repeated evidence absent from its neutral pair", async () => {
  const samples = [{ id: "a", content: "Start with the bottleneck. Finish on time." },
    { id: "b", content: "Start with the delivery. Finish before noon." }];
  let calls = 0;
  const spec = await buildStyleSpec(samples, "email", async () => ({ text: JSON.stringify(++calls === 1
    ? { rewrites: [{ source: "a", text: "It is important to finish on time." }, { source: "b", text: "It is important to finish before noon." }] }
    : { rules: [{ kind: "structure", instruction: "Open with an imperative.", evidence: [
      { source: "a", quote: "Start with the bottleneck" }, { source: "b", quote: "Start with the delivery" },
    ] }, { kind: "rule", instruction: "Use fabricated evidence.", evidence: [
      { source: "a", quote: "finish on time" }, { source: "b", quote: "invented quote" },
    ] }], avoid: ["it is important", "missing phrase"] }) }));
  assert.equal(calls, 2);
  assert.deepEqual(spec.rules.map(({ count }) => count), [2]);
  assert.deepEqual(spec.exemplars, [{ source: "a", tags: ["r1"] }, { source: "b", tags: ["r1"] }]);
  assert.deepEqual(spec.avoid, ["it is important"]);
  const prompt = scopedSystemPrompt({ format: "email", samples: [], query: "", styleSpec: compileStyleSpec(spec) });
  assert.match(prompt, /Open with an imperative/);
  assert.doesNotMatch(prompt, /fabricated|bottleneck/);
  const request = { systemPrompt: prompt, messages: [{ role: "user", content: "Write an email" }] };
  const drafts = ["It is important to send this.", "Send this."];
  let sent = 0;
  const result = await generateWithVoiceRetry(request, async () => ({ text: drafts[sent++], finishReason: "stop" }),
    [], (draft) => styleSpecFeedback(draft, spec));
  assert.equal(result.text, drafts[1]);
  assert.equal(sent, 2);
});
