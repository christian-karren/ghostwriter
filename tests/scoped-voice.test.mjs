import assert from "node:assert/strict";
import { test } from "node:test";
import { buildScopedProfile, isProfileStale, profileFingerprint, retrieveExamples, scopedSystemPrompt } from "../app/voice/_lib/scopedVoice.mjs";
import { detectFormat, splitWriting } from "../app/voice/_lib/sampleImport.mjs";

test("retrieval favors request terms, deduplicates and uses real source recency for ties", () => {
  const samples = [
    { content: "coffee and toast" },
    { content: "electric batteries charge quickly", sourceDate: 1 },
    { content: "electric batteries charge quickly", sourceDate: 2 },
    { content: "electric batteries need cooling", sourceDate: 90_000_000_000 },
  ];
  const output = retrieveExamples(samples, "electric batteries", 3, 90_000_000_000);
  assert.deepEqual(output, [samples[3], samples[1], samples[0]]);
  assert.doesNotMatch(scopedSystemPrompt({ format: "blog", samples, query: "electric batteries", selection: true }), /plain-text/);
});

test("profile batches are bounded and only a changed format is rebuilt", async () => {
  const calls = [];
  const generate = async (request) => {
    calls.push(JSON.parse(request.userPrompt));
    return { text: "Placeholder observations." };
  };
  const samples = Array.from({ length: 30 }, (_, i) => ({ id: `blog-${i}`, format: "blog", content: `Placeholder article ${i}` }));
  samples.push({ id: "mail", format: "email", content: "Hi, placeholder." });
  const first = await buildScopedProfile(samples, generate);
  assert.deepEqual(calls.filter((x) => x.format === "blog" && x.examples).map((x) => x.examples.length), [12, 12, 6]);
  calls.length = 0;
  await buildScopedProfile(samples, generate, first);
  assert.equal(calls.length, 0);
  await buildScopedProfile(samples.map((s) => s.id === "mail" ? { ...s, content: "Different email." } : s), generate, first);
  assert.deepEqual(calls.map((x) => x.format), ["email", undefined]);
});

test("mixed text can be split and classified without a model call", () => {
  const pieces = splitWriting("Hi Dana,\n\nThe mock report is ready.\n\n---\n\nA tiny placeholder post.\n\n---\n\n# Placeholder article\n\nA paragraph.");
  assert.deepEqual(pieces.map(detectFormat), ["email", "tweet", "blog"]);
});

test("formatting an existing sample invalidates a legacy profile with the same IDs", () => {
  const legacy = { sampleIds: ["sample"] };
  const unclassified = { id: "sample", kind: "own", contentHash: "same" };
  assert.equal(isProfileStale(legacy, [unclassified]), false);
  const classified = [{ ...unclassified, format: "email" }];
  assert.equal(isProfileStale(legacy, classified), true);
  const rebuilt = { ...legacy, sampleFingerprint: profileFingerprint(classified) };
  assert.equal(isProfileStale(rebuilt, classified), false);
  assert.equal(isProfileStale(rebuilt, [{ ...unclassified, format: "blog" }]), true);
});
