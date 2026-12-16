import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";

const profileUrl = new URL("../app/voice/_lib/profile.ts", import.meta.url).href;
registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === profileUrl && specifier === "./openai" ? "./openai.ts" : specifier, context);
} });
const { readScopedProfile, refreshScopedProfile } = await import(profileUrl);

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
  globalThis.localStorage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  t.after(() => { delete globalThis.localStorage; });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => [4, 6].includes(++calls)
    ? Response.json({ error: "daily quota" }, { status: 429 })
    : Response.json({ text: `Notes ${calls}.`, model: "stub", finishReason: "stop" }));
  const original = [{ id: "email", voiceId: "self", format: "email", content: "Synthetic email." }];
  const completed = await refreshScopedProfile("self", original);
  const added = [...original, { id: "blog", voiceId: "self", format: "blog", content: "Synthetic blog." }];
  await assert.rejects(refreshScopedProfile("self", added), /daily quota/);
  values = new Map(JSON.parse(JSON.stringify([...values])));
  assert.equal(readScopedProfile("self", added), undefined, "Never expose an old profile for changed sources");
  assert.deepEqual(await refreshScopedProfile("self", original), completed);
  assert.equal(calls, 4, "Removing the addition must not require another model call");

  added[1] = { ...added[1], content: "Changed synthetic blog." };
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
});
