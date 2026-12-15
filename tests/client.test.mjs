import assert from "node:assert/strict";
import { test } from "node:test";

import { generateText } from "../app/voice/_lib/openai.ts";

const input = { systemPrompt: "System", userPrompt: "Draft", maxOutputTokens: 512 };
const result = { text: "A draft", finishReason: "stop", model: "gpt-4.1-mini" };

test("desktop uses Tauri IPC for generation, not the HTTP proxy", async (t) => {
  const invoke = t.mock.fn(async () => result);
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response());
  assert.deepEqual(await generateText({ operation: "profile", ...input }), result);
  assert.deepEqual(invoke.mock.calls[0].arguments, ["generate_text", { input }, undefined]);
  assert.equal(fetch.mock.callCount(), 0);
});

test("desktop surfaces the native Settings hint when the API key is missing", async (t) => {
  const error = "Add your OpenAI API key in Settings to use AI drafting.";
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke: () => Promise.reject(error) } };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
  });
  await assert.rejects(generateText(input), { message: error });
});

test("browser still posts to the configured HTTP proxy route", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(result));
  assert.deepEqual(await generateText({ operation: "rewrite", ...input }), result);
  const [url, options] = fetch.mock.calls[0].arguments;
  const base = (process.env.NEXT_PUBLIC_GHOSTWRITER_PROXY_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
  assert.equal(url, `${base}/rewrite`);
  assert.equal(options.method, "POST");
  assert.deepEqual(JSON.parse(options.body), input);
});

test("multi-turn draft input is passed through desktop IPC unchanged", async (t) => {
  const invoke = t.mock.fn(async () => result);
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
  });
  const request = {
    systemPrompt: "System",
    messages: [{ role: "assistant", content: "Previous draft" }, { role: "user", content: "Revise this" }],
  };
  assert.deepEqual(await generateText(request), result);
  assert.deepEqual(invoke.mock.calls[0].arguments, ["generate_text", { input: request }, undefined]);
});
