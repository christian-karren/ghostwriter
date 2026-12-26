import assert from "node:assert/strict";
import test from "node:test";
import { generateWithVoiceRetry, voiceFeedback, voicePatternRates } from "../app/voice/_lib/voiceRetry.mjs";

const sparse = voicePatternRates(["Plain words. ".repeat(600)]);
const draft = "Imagine a calendar. It isn't just a list — it’s a framework, right? This pivot is fundamental.";
const request = { systemPrompt: "Return only the selected replacement.", messages: [{role: "user", content: "Revise this span."}] };
const first = { text: draft, finishReason: "stop" };

test("scoped voice feedback detects rare patterns but preserves recurring voice habits", () => {
  assert.deepEqual(sparse.map(({ count }) => count), [0, 0, 0, 0]);
  assert.equal(voiceFeedback(draft, sparse).length, 4);
  const frequent = voicePatternRates(Array.from({length: 10}, () => draft + " Plain words.".repeat(50)));
  assert.deepEqual(voiceFeedback(draft, frequent), []);
  assert.deepEqual(voiceFeedback(draft, voicePatternRates(["One sentence."])), []);
});

test("retry is targeted and preserves the same system prompt and request", async () => {
  const calls = [];
  const retry = { text: "A calendar tracks appointments.", finishReason: "stop" };
  assert.equal(await generateWithVoiceRetry(request, async (input) => {
    calls.push(input);
    return calls.length === 1 ? first : retry;
  }, sparse), retry);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].systemPrompt, request.systemPrompt);
  assert.deepEqual(calls[1].messages.slice(0, 2), [...request.messages, {role: "assistant", content: draft}]);
  assert.match(calls[1].messages.at(-1).content, /keeping the original request, facts, and output scope/);
});

test("unavailable or no-better retry keeps the first draft and never tries a third call", async () => {
  for (const fail of [false, true]) {
    let calls = 0;
    assert.equal(await generateWithVoiceRetry(request, async () => {
      if (++calls > 1 && fail) throw new Error("Budget exhausted");
      return first;
    }, sparse), first);
    assert.equal(calls, 2);
  }
});

test("an abort prevents starting or retrying generation, even if a transport returns late", async () => {
  for (const abortBeforeStart of [true, false]) {
    const controller = new AbortController();
    let calls = 0;
    if (abortBeforeStart) controller.abort();
    await assert.rejects(generateWithVoiceRetry(request, async () => {
      calls++;
      controller.abort();
      return first;
    }, sparse, controller.signal), { name: "AbortError" });
    assert.equal(calls, abortBeforeStart ? 0 : 1);
  }
});

test("a retry abort does not fall back to the first draft", async () => {
  let calls = 0;
  await assert.rejects(generateWithVoiceRetry(request, async () => {
    if (++calls === 2) throw new DOMException("Canceled", "AbortError");
    return first;
  }, sparse), { name: "AbortError" });
  assert.equal(calls, 2);
});
