import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { profileFingerprint } from "../app/voice/_lib/scopedVoice.mjs";

const profileUrl = new URL("../app/voice/_lib/profile.ts", import.meta.url).href;
registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === profileUrl && specifier === "./openai" ? "./openai.ts" : specifier, context);
} });
const { invalidateScopedProfile, isProfileStale, readScopedProfile, refreshScopedProfile, syncDerivedProfile } = await import(profileUrl);

test("partial profile cache survives a failed request but is never exposed as a complete voice", async (t) => {
  let values = new Map();
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  t.after(() => { delete globalThis.localStorage; });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => ++calls === 2
    ? Response.json({ error: "daily quota" }, { status: 429 })
    : Response.json({ text: calls === 1 ? "Format notes." : "Core notes.", model: "stub", finishReason: "stop" }));
  const samples = [{ id: "mail", voiceId: "self", format: "email", content: "Synthetic writing." }];
  await assert.rejects(refreshScopedProfile("self", samples), /daily quota/);
  assert.equal(readScopedProfile("self", samples), undefined);
  const partial = JSON.parse(values.get("gw.voice-profile.v2:self"));
  assert.equal(partial.complete, false);
  assert.equal(partial.profile.formats.email.text, "Format notes.");
  values = new Map(JSON.parse(JSON.stringify([...values])));
  const result = await refreshScopedProfile("self", samples);
  assert.equal(calls, 3);
  assert.equal(result.core, "Core notes.");
  assert.equal(result.formats.email.text, "Format notes.");
  assert.deepEqual(readScopedProfile("self", samples), result);
  await refreshScopedProfile("self", samples);
  assert.equal(calls, 3, "The completed cache is reused without an extra request");
});

test("interrupted updates retain exactly the last completed profile across reload and source removal", async (t) => {
  let values = new Map();
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key) };
  t.after(() => { delete globalThis.localStorage; });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => [4, 6].includes(++calls)
    ? Response.json({ error: "daily quota" }, { status: 429 })
    : Response.json({ text: `Notes ${calls}.`, model: "stub", finishReason: "stop" }));
  const original = [{ id: "email", voiceId: "self", format: "email", content: "Synthetic email." }];
  const completed = await refreshScopedProfile("self", original);
  const added = [...original, { id: "blog", voiceId: "self", format: "blog", content: "Synthetic blog." }];
  invalidateScopedProfile("self", { preserveCompleted: true });
  const legacy = { profile: completed.core, sampleIds: ["email"], sampleFingerprint: profileFingerprint(original) };
  const clear = t.mock.fn(async () => {});
  assert.equal(await syncDerivedProfile(legacy, added, clear), true);
  assert.equal(clear.mock.calls.length, 1, "Stale derived guidance is still cleared from legacy storage");
  assert.equal(readScopedProfile("self", added), undefined);
  assert.deepEqual(readScopedProfile("self", original), completed);
  await assert.rejects(refreshScopedProfile("self", added), /daily quota/);
  values = new Map(JSON.parse(JSON.stringify([...values])));
  assert.equal(readScopedProfile("self", added), undefined, "Never expose an old profile for changed sources");
  assert.deepEqual(await refreshScopedProfile("self", original), completed);
  assert.equal(calls, 4, "Removing the addition must not require another model call");

  added[1] = { ...added[1], content: "Changed synthetic blog." };
  invalidateScopedProfile("self", { preserveCompleted: true });
  await assert.rejects(refreshScopedProfile("self", added), /daily quota/);
  const cached = JSON.parse(values.get("gw.voice-profile.v2:self"));
  assert.deepEqual(cached.previous.profile, completed);
  assert.equal(cached.previous.previous, undefined, "Do not grow a chain of incomplete snapshots");
  assert.deepEqual(readScopedProfile("self", original), completed);
  const resumed = await refreshScopedProfile("self", added);
  assert.equal(calls, 7, "The updated format remains resumable alongside the completed snapshot");
  assert.equal(resumed.core, "Notes 7.");
  assert.deepEqual(readScopedProfile("self", added), resumed);
  assert.equal(JSON.parse(values.get("gw.voice-profile.v2:self")).previous, undefined);
  assert.equal(await syncDerivedProfile(null, [], clear), false);
  assert.equal(values.has("gw.voice-profile.v2:self"), false, "No sources remain even though no legacy profile needed clearing");
});

test("removing an unanalysed addition restores the matching personal summary without a model call", async (t) => {
  const original = { id: "email", format: "email", contentHash: "original" };
  const sources = [original, { id: "author", voiceId: "author:test", format: "blog", contentHash: "other" }];
  const added = [...sources, { id: "addition", voiceId: "self", format: "blog", contentHash: "added" }];
  const fingerprint = profileFingerprint([original]);
  const core = "Keep the opening direct.";
  const cache = JSON.stringify({ fingerprint, profile: { core, formats: {} } });
  globalThis.localStorage = { getItem: (key) => key === "gw.voice-profile.v2:self" ? cache : null };
  t.after(() => { delete globalThis.localStorage; });
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Unexpected model call"); });
  let stored = { profile: core, sampleIds: ["email"], sampleFingerprint: fingerprint, generatedAt: 1, model: "stub" };
  const save = t.mock.fn(async (next, force) => {
    assert.equal(force, false);
    stored = next.profile.trim() ? next : null;
  });

  assert.equal(await syncDerivedProfile(stored, added, save), true);
  assert.equal(stored, null);
  assert.equal(await syncDerivedProfile(stored, added, save), false);
  const rejectedSave = t.mock.fn(async () => { throw new Error("QuotaExceededError"); });
  assert.equal(await syncDerivedProfile(stored, sources, rejectedSave), false);
  assert.equal(rejectedSave.mock.calls.length, 1);
  assert.equal(readScopedProfile("self", [original]).core, core);
  assert.equal(await syncDerivedProfile(stored, sources, save), true);
  assert.equal(stored.profile, core);
  assert.deepEqual(stored.sampleIds, ["email"]);
  assert.equal(stored.sampleFingerprint, fingerprint);
  assert.equal(await syncDerivedProfile(stored, sources, save), false, "Reload keeps the restored summary");
  assert.equal(await syncDerivedProfile({ ...stored, userEdited: true }, sources, save), false);
  assert.equal(save.mock.calls.length, 2);
  assert.equal(fetch.mock.calls.length, 0);
});

test("completed voice analysis remains readable in memory when localStorage is full", async (t) => {
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => { throw new Error("QuotaExceededError"); },
  };
  t.after(() => { delete globalThis.localStorage; });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => Response.json({
    text: `Notes ${++calls}.`,
    model: "stub",
    finishReason: "stop",
  }));
  const samples = [{ id: "full-storage-mail", voiceId: "author:test", format: "email", content: "Synthetic email." }];
  const result = await refreshScopedProfile("author:test", samples);
  assert.deepEqual(readScopedProfile("author:test", samples), result);
  const second = await refreshScopedProfile("author:test", samples);
  assert.deepEqual(second, result);
  assert.equal(calls, 2, "Cached in-memory profile prevents repeat calls when storage is full");
  invalidateScopedProfile("author:test");
  assert.equal(readScopedProfile("author:test", samples), undefined);
});

test("last personal sample removal clears only machine guidance and the self cache", async (t) => {
  const storage = new Map([["gw.voice-profile.v2:self", "{}"], ["gw.voice-profile.v2:author:test", "{}"]]);
  globalThis.localStorage = { removeItem: (key) => storage.delete(key) };
  t.after(() => { delete globalThis.localStorage; });
  const derived = { profile: "Machine notes", sampleIds: ["personal"], generatedAt: 10, model: "stub" };
  const corrections = [{ lessons: ["Keep the greeting."] }];
  const state = { profile: derived, corrections };
  const save = async (next, force) => {
    assert.equal(force, false);
    state.profile = next;
  };
  const author = { id: "other", voiceId: "author:test", format: "email" };
  const original = [{ id: "personal" }, author];
  assert.equal(isProfileStale(derived, original), false);
  assert.equal(isProfileStale(derived, [author]), true);
  assert.equal(await syncDerivedProfile(derived, original, save), false);
  assert.equal(await syncDerivedProfile(derived, [author], save), true);
  assert.deepEqual(state.profile, { profile: "", sampleIds: [], generatedAt: 0, model: "", sampleFingerprint: "" });
  assert.equal(storage.has("gw.voice-profile.v2:self"), false);
  assert.equal(storage.has("gw.voice-profile.v2:author:test"), true);
  const manual = { ...derived, userEdited: true };
  state.profile = manual;
  assert.equal(await syncDerivedProfile(manual, [], save), false);
  assert.equal(await syncDerivedProfile(null, [], save), false);
  assert.equal(state.profile, manual);
  assert.equal(state.corrections, corrections);
  await assert.rejects(syncDerivedProfile(derived, [], async () => { throw new Error("Write failed"); }), /Write failed/);
});

test("a running analysis cannot write old source notes after invalidation", async (t) => {
  const values = new Map();
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key) };
  t.after(() => { delete globalThis.localStorage; });
  const started = Promise.withResolvers();
  const model = Promise.withResolvers();
  t.mock.method(globalThis, "fetch", () => {
    started.resolve();
    return model.promise;
  });
  const samples = [{ id: "obsolete", voiceId: "self", format: "email", content: "Synthetic email." }];
  const analysis = refreshScopedProfile("self", samples);
  await started.promise;
  invalidateScopedProfile("self");
  model.resolve(Response.json({ text: "Obsolete notes.", model: "stub", finishReason: "stop" }));
  await assert.rejects(analysis, /sources changed/);
  assert.equal(readScopedProfile("self", samples), undefined);
  assert.equal(values.has("gw.voice-profile.v2:self"), false);
});
