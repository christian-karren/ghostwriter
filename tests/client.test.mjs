import assert from "node:assert/strict";
import { test } from "node:test";

import { checkDraftingReadiness, generateText } from "../app/voice/_lib/openai.ts";
import { voicePatternRates } from "../app/voice/_lib/voiceRetry.mjs";
import { inferEmailIdentity } from "../app/voice/_lib/emailIdentity.mjs";
import { email, part } from "./email-fixture.mjs";
import { MAX_BODY_BYTES } from "../shared/request-limits.mjs";

const input = { systemPrompt: "System", userPrompt: "Draft", maxOutputTokens: 512 };
const result = { text: "A draft", finishReason: "stop", model: "gpt-4.1-mini" };

test("desktop asks the native readiness command without generating a draft", async (t) => {
  const unavailable = { status: "unconfigured", source: "none", retryable: false, code: "unconfigured", message: "Not configured." };
  const invoke = t.mock.fn(async () => unavailable);
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
  });
  assert.deepEqual(await checkDraftingReadiness(), unavailable);
  assert.deepEqual(invoke.mock.calls[0].arguments, ["check_drafting_readiness", { deviceId: null }, undefined]);
  assert.equal(invoke.mock.callCount(), 1);
});

test("desktop forwards the operation and a stable device identity through native IPC", async (t) => {
  const invoke = t.mock.fn(async () => result);
  const storage = new Map();
  globalThis.localStorage = { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
    delete globalThis.localStorage;
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response());
  assert.deepEqual(await generateText({ operation: "profile", ...input }), result);
  const deviceId = storage.get("gw.device.v1");
  assert.match(deviceId, /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i);
  assert.deepEqual(invoke.mock.calls[0].arguments, ["generate_text", { input, operation: "profile", deviceId }, undefined]);
  await generateText({ operation: "rewrite", ...input });
  assert.equal(invoke.mock.calls[1].arguments[1].deviceId, deviceId);
  assert.equal(fetch.mock.callCount(), 0);
});

test("desktop surfaces actionable proxy quota errors", async (t) => {
  const error = "Your daily Ghostwriter limit has been reached. Try again tomorrow (UTC).";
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

test("browser forwards cancellation to fetch without serializing the signal", async (t) => {
  const controller = new AbortController();
  const fetch = t.mock.method(globalThis, "fetch", async (_url, options) => {
    assert.equal(options.signal, controller.signal);
    assert.deepEqual(JSON.parse(options.body), input);
    controller.abort();
    throw controller.signal.reason;
  });
  await assert.rejects(generateText({ ...input, signal: controller.signal }), { name: "AbortError" });
  await assert.rejects(generateText({ ...input, signal: controller.signal }), { name: "AbortError" });
  assert.equal(fetch.mock.callCount(), 1);
});

test("desktop ignores results from canceled native requests", async (t) => {
  const controller = new AbortController();
  const invoke = t.mock.fn(async (command) => {
    if (command === "register_generate_text") return "native-id";
    if (command === "generate_text") queueMicrotask(() => controller.abort());
    return { ...result, text: "Imagine a better draft." };
  });
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
  });
  const request = { systemPrompt: input.systemPrompt, messages: [{ role: "user", content: input.userPrompt }] };
  const applyDraft = t.mock.fn();
  await assert.rejects(generateText({
    ...request,
    signal: controller.signal,
    styleRates: voicePatternRates(["A plain sentence. ".repeat(200)]),
  }).then(applyDraft), { name: "AbortError" });
  assert.equal(applyDraft.mock.callCount(), 0);
  const calls = invoke.mock.calls.map((call) => call.arguments);
  assert.deepEqual(calls[1][1].input, request);
  assert.equal(calls[1][1].requestId, "native-id");
  assert.deepEqual(calls.map(([command]) => command), ["register_generate_text", "generate_text", "cancel_generate_text"]);
  assert.deepEqual(calls[2][1], { requestId: "native-id" });
});

test("desktop cancels a registration that resolves after abort without starting generation", async (t) => {
  const controller = new AbortController();
  const invoke = t.mock.fn(async (command) => {
    if (command === "register_generate_text") {
      controller.abort();
      return "native-id";
    }
  });
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
  });
  await assert.rejects(generateText({ ...input, signal: controller.signal }), { name: "AbortError" });
  assert.deepEqual(invoke.mock.calls.map(({ arguments: [command] }) => command), ["register_generate_text", "cancel_generate_text"]);
});

test("desktop cancellation rejection is an AbortError, not a drafting error", async (t) => {
  const invoke = t.mock.fn(async (command) => {
    if (command === "register_generate_text") return "native-id";
    if (command === "generate_text") throw "generation_cancelled";
  });
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
  });
  await assert.rejects(generateText({ ...input, signal: new AbortController().signal }), { name: "AbortError" });
});

test("oversized serialized CJK context is blocked before network or native IPC", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json(result));
  const invoke = t.mock.fn();
  const exact = { systemPrompt: "System", messages: [{ role: "user", content: "漢".repeat(80_000) + '"'.repeat(1_000) }] };
  exact.messages[0].content += "a".repeat(MAX_BODY_BYTES - Buffer.byteLength(JSON.stringify(exact)));
  assert.deepEqual(await generateText(exact), result);
  assert.equal(Buffer.byteLength(fetch.mock.calls[0].arguments[1].body), MAX_BODY_BYTES);

  exact.messages[0].content += "漢";
  assert.ok(JSON.stringify(exact).length < MAX_BODY_BYTES);
  await assert.rejects(generateText(exact), /Shorten your instructions or draft, or remove some attached context/);
  assert.equal(fetch.mock.callCount(), 1);

  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => {
    delete globalThis.window;
    delete globalThis.isTauri;
  });
  await assert.rejects(generateText(exact), /remove some attached context/);
  assert.equal(invoke.mock.callCount(), 0);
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
  assert.deepEqual(invoke.mock.calls[0].arguments, ["generate_text", { input: request, operation: "draft", deviceId: null }, undefined]);
});

test("native draft output uses selected-source identity without sending client-only metadata over IPC", async (t) => {
  const invoke = t.mock.fn(async () => ({ ...result, text: JSON.stringify(email({ salutation: part("Hey", "profile"), recipient: part("Taylor"), greetingPunctuation: "!", sender: part("Riley", "profile") })) }));
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  t.after(() => { delete globalThis.window; delete globalThis.isTauri; });
  const emailIdentity = inferEmailIdentity([
    { format: "email", content: "Hey Alex!\n\nI have the notes.\n\nRiley" },
    { format: "email", content: "Hey Quinn!\n\nTomorrow works.\n\nRiley" },
  ], "self");
  const request = { systemPrompt: "Use the selected voice.", messages: [{ role: "user", content: "Confirm Tuesday to Taylor." }] };
  const draft = await generateText({ ...request, draftOutput: { format: "email", emailIdentity, emailInstruction: "Confirm Tuesday to Taylor." } });
  assert.equal(draft.text, "Hey Taylor!\n\nTuesday works.\n\nRiley");
  assert.deepEqual(invoke.mock.calls[0].arguments[1].input, { ...request, responseFormat: "email" });
  assert.equal(invoke.mock.callCount(), 1);
});

test("unresolved body placeholders reject the draft without a retry", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({
    ...result, text: JSON.stringify(email({ body: "Imagine sending it to [Company]." })),
  }));
  await assert.rejects(generateText({
    systemPrompt: "System",
    messages: [{ role: "user", content: "Send my reply" }],
    styleRates: [{ id: "imagine", count: 0, words: 500, perThousand: 0 }],
    draftOutput: { emailIdentity: inferEmailIdentity([], "self") },
  }), { message: "Draft contained placeholders. Your current draft is unchanged; try again with more detail." });
  assert.equal(fetch.mock.callCount(), 1);
});

test("draft output validates prose inside fences while preserving blog code", async (t) => {
  let text = "```text\nContact [Your Name].\n```";
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ ...result, text }));
  for (const format of ["email", "tweet", "blog"]) {
    await assert.rejects(generateText({ systemPrompt: "System", userPrompt: "Write it", draftOutput: { format } }), /Draft contained placeholders/);
  }
  text = "```\nContact [Your Name].\n```";
  await assert.rejects(generateText({ systemPrompt: "System", userPrompt: "Write it", draftOutput: { format: "email" } }), /Draft contained placeholders/);
  text = "```js\nconst [name] = args;\n```";
  assert.equal((await generateText({ systemPrompt: "System", userPrompt: "Write it", draftOutput: { format: "blog" } })).text, text);
  assert.equal(fetch.mock.callCount(), 5);
});

test("a placeholder in opening prose rejects the whole output without losing the sentence", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ ...result,
    text: JSON.stringify(email({ body: "Hi Taylor, I can send [Company] a note.\n\nTuesday works." })),
  }));
  await assert.rejects(generateText({ systemPrompt: "System", userPrompt: "Reply to Taylor", draftOutput: {
    format: "email", emailIdentity: inferEmailIdentity([], "self"),
  } }), /Draft contained placeholders/);
  assert.equal(fetch.mock.callCount(), 1);
});
