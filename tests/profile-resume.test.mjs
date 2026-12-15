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
