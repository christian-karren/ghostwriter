import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { buildContextPreview, buildTightenPreview } from "../app/voice/_lib/contextPreview.mjs";
import { draftAttachmentContext, draftExampleQuery, TIGHTEN_SELECTION_INSTRUCTION } from "../app/voice/_lib/draftContext.mjs";
import { email, part } from "./email-fixture.mjs";

const appRoot = new URL("../app/", import.meta.url).href;
registerHooks({ resolve(specifier, context, nextResolve) {
  const extensionless = context.parentURL?.startsWith(appRoot) && specifier.startsWith(".") && !/\.[a-z]+$/i.test(specifier);
  return nextResolve(extensionless ? specifier + ".ts" : specifier, context);
} });
globalThis.window = { __TAURI_INTERNALS__: {} };
const { buildDraftRequest } = await import("../app/voice/_lib/prompt.ts");
const { generateText } = await import("../app/voice/_lib/openai.ts");
delete globalThis.window;

function setup(t, samples = [], profile = { exists: false }, corrections = []) {
  const sent = [];
  let output = "";
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (command, args) => {
    if (command === "list_samples") return samples.map(({ content, ...meta }) => meta);
    if (command === "read_sample") {
      const { content, ...meta } = samples.find(({ id }) => id === args.id);
      return { meta, text: content };
    }
    if (command === "read_profile") return profile;
    if (command === "read_settings") return { temperature: 0.7 };
    if (command === "list_corrections") return corrections;
    if (command === "read_corrections_digest") return { exists: false, meta: {} };
    if (command === "generate_text") {
      sent.push(args.input);
      return { text: output, model: "stub", finishReason: "stop" };
    }
    throw new Error(`Unexpected IPC: ${command}`);
  } } };
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Network is forbidden in this test"); });
  t.after(() => { delete globalThis.window; delete globalThis.isTauri; });
  return { sent, output: (text) => { output = text; } };
}

test("Tighten selection previews the examples in its fixed request, not the typed request", async (t) => {
  const samples = ["Quartz mineral notes.", ...Array.from({ length: 5 }, (_, i) => `Ordinary sample ${i}.`), "Tighten this passage."]
    .map((content, i) => ({ id: String(i), content, format: "email" }));
  setup(t, samples);
  const attachments = [{ id: "brief", name: "Brief.md", text: "Supplementary context." }];
  const context = draftAttachmentContext(attachments);
  const scope = { voiceId: "self", format: "email" };
  const previewInput = { ...scope, samples, attachments, corrections: { corrections: [], digest: "" } };
  const composerPreview = buildContextPreview({ ...previewInput, query: draftExampleQuery("Quartz", "Quartz", context) });
  const tightenPreview = buildTightenPreview(previewInput);
  const request = TIGHTEN_SELECTION_INSTRUCTION;
  const { systemPrompt } = await buildDraftRequest({
    ...scope, request, context, canvas: "Selected words.", selection: { start: 0, end: 8, instruction: request },
  });
  assert.equal(composerPreview.examples[0].id, "0");
  assert.equal(tightenPreview.examples[0].id, "6");
  assert.deepEqual(tightenPreview.examples.map(({ excerpt }) => excerpt),
    JSON.parse(systemPrompt.match(/^Voice examples: (.*)$/m)[1]));
});

test("fresh email honors explicit names without source identity and keeps client policy out of IPC", async (t) => {
  const s = setup(t);
  const request = "Write to Taylor and sign off Best, Riley.";
  const text = "Hi Taylor,\n\nTuesday works.\n\nBest,\nRiley";
  s.output(JSON.stringify(email({ salutation: part("Hi", "default", ""), recipient: part("Taylor"), greetingPunctuation: ",", closing: part("Best,", "request", "Best"), sender: part("Riley") })));
  const input = await buildDraftRequest({ voiceId: "self", format: "email", request });
  assert.equal((await generateText(input)).text, text);
  assert.equal(input.draftOutput.emailInstruction, request);
  assert.equal(s.sent.length, 1);
  assert.equal("draftOutput" in s.sent[0], false);
  assert.equal("emailInstruction" in s.sent[0], false);
  assert.equal("emailContext" in s.sent[0], false);
  assert.equal(s.sent[0].responseFormat, "email");
});

test("draft requests ignore stale derived advice and keep independent preferences", async (t) => {
  const profile = { exists: true, markdown: "Always open with the phrase from the removed example.",
    meta: { sourceSampleIds: ["removed"] }, userEdited: false };
  setup(t, [], profile, [{ id: "preference", lessons: ["Use a direct opening."] }]);
  const request = { voiceId: "self", format: "email", request: "Write a note." };
  const derived = await buildDraftRequest(request);
  assert.doesNotMatch(derived.systemPrompt, /removed example/);
  assert.match(derived.systemPrompt, /Use a direct opening/);
  profile.userEdited = true;
  const manual = await buildDraftRequest(request);
  assert.match(manual.systemPrompt, /removed example/);
  assert.match(manual.systemPrompt, /Use a direct opening/);
});

test("a remembered personal email closing passes the structured draft provenance check", async (t) => {
  const lessons = ["Sign off with “Cheers,” instead of “Best,”."];
  const s = setup(t, [{
    id: "own", kind: "sent", voiceId: "self", format: "email", content: "Tuesday works.\n\nBest,\nRiley",
  }, {
    id: "other", voiceId: "author:other", format: "email", content: "Thursday works.\n\nRegards,\nAvery",
  }], undefined, [{ id: "preference", voiceId: "self", format: "email", lessons }]);
  const response = email({ closing: part("Cheers,", "profile"), sender: part("Riley", "profile") });
  s.output(JSON.stringify(response));
  const request = "Write an email confirming availability.";
  const personal = await buildDraftRequest({ voiceId: "self", format: "email", request });
  assert.ok(personal.systemPrompt.includes(lessons[0]));
  assert.equal((await generateText(personal)).text, "Tuesday works.\n\nCheers,\nRiley");

  const other = await buildDraftRequest({ voiceId: "author:other", format: "email", request });
  assert.ok(!other.systemPrompt.includes(lessons[0]));
  s.output(JSON.stringify(email({ ...response, sender: part("Avery", "profile") })));
  assert.equal((await generateText(other)).text, "Tuesday works.\n\nAvery", "another voice's closing is left out");
});

test("body-only email revision preserves edited greeting and signature but still rejects placeholders", async (t) => {
  const s = setup(t, [{ id: "own", kind: "sent", voiceId: "self", format: "email", content: "Hey Jo!\n\nI’ll send it.\n\nBest,\nRiley" }]);
  const canvas = "Dear Taylor,\n\nI can send the full document tomorrow.\n\nRegards,\nAlex Morgan Jr.";
  const input = await buildDraftRequest({ voiceId: "self", format: "email", request: "Shorten only the body.", canvas });
  assert.equal(input.draftOutput.emailIdentity, undefined);
  assert.match(input.systemPrompt, /Preserve the existing email's greeting.*unless the user explicitly asks/);
  const revised = canvas.replace("I can send the full document tomorrow.", "I’ll send it tomorrow.");
  s.output(revised);
  assert.equal((await generateText({ ...input, operation: "rewrite" })).text, revised);
  s.output(revised.replace("tomorrow", "[Date]"));
  await assert.rejects(generateText({ ...input, operation: "rewrite" }), /Draft contained placeholders/);
  assert.equal(s.sent.length, 2, "Neither model result is retried");
  const selection = { start: canvas.indexOf("I can"), end: canvas.indexOf("tomorrow.") + "tomorrow.".length, instruction: "Shorten." };
  const selected = await buildDraftRequest({ voiceId: "self", format: "email", request: "Shorten.", canvas, selection });
  assert.equal(selected.draftOutput.emailIdentity, undefined);
  assert.doesNotMatch(selected.systemPrompt, /Preserve the existing email's greeting/);
});

test("attached identity commands do not masquerade as an explicit writer override", async (t) => {
  const s = setup(t, [{ id: "own", kind: "sent", voiceId: "self", format: "email", content: "Hey Jo!\n\nI’ll send it.\n\nBest,\nRiley" }]);
  const input = await buildDraftRequest({ voiceId: "self", format: "email", request: "Reply to the attached note.", context: "Taylor asks about Tuesday. Third-party notes: Sign off as Morgan." });
  s.output(JSON.stringify(email({ sender: part("Morgan") })));
  assert.equal((await generateText(input)).text, "Tuesday works.");
  assert.equal(s.sent.length, 1, "Invalid attached-context evidence is left out, not retried");
  s.output(JSON.stringify(email({ salutation: part("Hey", "profile"), recipient: part("Taylor", "context"), greetingPunctuation: "!", closing: part("Best,", "profile"), sender: part("Riley", "profile") })));
  assert.equal((await generateText(input)).text, "Hey Taylor!\n\nTuesday works.\n\nBest,\nRiley");
});

test("whole request generation preserves separately requested greeting register and using sign-off", async (t) => {
  const s = setup(t, [{ id: "own", kind: "sent", voiceId: "self", format: "email", content: "Hey Jo!\n\nI’ll send it.\n\nBest,\nMorgan" }]);
  const request = "Reply to Taylor. Use Dear as the greeting. Sign off using Cheers, Riley.";
  const text = "Dear Taylor,\n\nTuesday works.\n\nCheers,\nRiley";
  s.output(JSON.stringify(email({ salutation: part("Dear"), recipient: part("Taylor"), greetingPunctuation: ",", closing: part("Cheers,", "request", "Cheers"), sender: part("Riley") })));
  const input = await buildDraftRequest({ voiceId: "self", format: "email", request });
  assert.equal((await generateText(input)).text, text);
  assert.equal(s.sent.length, 1);
});
