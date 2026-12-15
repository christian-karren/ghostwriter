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

test("resumed analysis invalidates changed batches but retains unrelated completed formats", async () => {
  const samples = [{ id: "email", format: "email", content: "Original email." },
    ...Array.from({ length: 13 }, (_, i) => ({ id: `blog-${i}`, format: "blog", content: `Article ${i}.` }))];
  const previous = await buildScopedProfile(samples, async () => ({ text: "Saved observations." }));
  const changed = [...Array.from({ length: 25 }, (_, i) => ({ id: `email-${i}`, format: "email", content: `Changed email ${i}.` })), ...samples.slice(1)];
  let saved;
  let calls = 0;
  await assert.rejects(buildScopedProfile(changed, async () => {
    if (++calls > 1) throw new Error("quota");
    return { text: "Old partial batch." };
  }, previous, (profile) => { saved = structuredClone(profile); }), /quota/);
  assert.deepEqual(saved.formats.blog, previous.formats.blog);
  assert.equal(saved.pending.email.notes.length, 1);
  changed[0] = { ...changed[0], content: "Newest email." };
  const requests = [];
  await buildScopedProfile(changed, async (request) => {
    requests.push(JSON.parse(request.userPrompt));
    return { text: "Fresh observations." };
  }, saved);
  assert.equal(requests[0].examples[0], "Newest email.");
  assert.equal(requests.some((request) => request.format === "blog"), false);
});

test("new work in one format cannot erase another format's unfinished batches", async () => {
  const samples = [{ id: "email", format: "email", content: "Original email." },
    ...Array.from({ length: 36 }, (_, i) => ({ id: `blog-${i}`, format: "blog", content: `Article ${i}.` }))];
  let saved;
  let remaining = 3;
  const checkpoint = (profile) => { saved = structuredClone(profile); };
  const limited = async () => {
    if (remaining-- === 0) throw new Error("quota");
    return { text: "Saved notes." };
  };
  await assert.rejects(buildScopedProfile(samples, limited, undefined, checkpoint), /quota/);
  const oldBlog = saved.pending.blog;
  assert.equal(oldBlog.notes.length, 2);
  const changed = [...Array.from({ length: 25 }, (_, i) => ({ id: `email-${i}`, format: "email", content: `New email ${i}.` })), ...samples.slice(1)];
  remaining = 4;
  await assert.rejects(buildScopedProfile(changed, limited, saved, checkpoint), /quota/);
  assert.deepEqual(saved.pending.blog, oldBlog);
  const requests = [];
  await buildScopedProfile(changed, async (request) => {
    requests.push(JSON.parse(request.userPrompt));
    return { text: "New notes." };
  }, saved);
  assert.equal(requests.length, 3, "Only the last blog batch, merge and core remain");
  assert.equal(requests[0].examples[0], "Article 24.");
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
