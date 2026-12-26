import assert from "node:assert/strict";
import test from "node:test";
import { boundedDraftHistory, draftExamples } from "../app/voice/_lib/draftContext.mjs";

test("draft history retains recent turns chronologically and bounds multibyte drafts", () => {
  const history = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: String(i) }));
  assert.deepEqual(boundedDraftHistory(history), history.slice(-8));
  const recent = { role: "user", content: "Keep the ending." };
  const bounded = boundedDraftHistory([...history, { role: "assistant", content: "🦋".repeat(5000) }, recent]);
  assert.equal(bounded.length, 2);
  assert.deepEqual(bounded[1], recent);
  assert.doesNotMatch(bounded[0].content, /�/);
  assert.match(bounded[0].content, /Earlier turn shortened/);
  assert.ok(bounded.reduce((size, turn) => size + Buffer.byteLength(turn.content) + 32, 0) <= 8192);
});

test("draft history skips empty or whitespace-only turns", () => {
  const history = [
    { role: "user", content: "Write an email." },
    { role: "assistant", content: "   \n  " },
    { role: "user", content: "Make it shorter." },
  ];
  assert.deepEqual(boundedDraftHistory(history), [
    { role: "user", content: "Write an email." },
    { role: "user", content: "Make it shorter." },
  ]);
});

test("ordinary legacy samples are inferred or used as fallback without overriding explicit formats", () => {
  const legacy = { content: "# A blog\n\nThe opening." };
  const mail = { kind: "sent", content: "Old mail." };
  const explicit = { format: "tweet", content: "# Looks like a blog" };
  assert.deepEqual(draftExamples([legacy, mail, explicit], "blog"), [legacy]);
  assert.deepEqual(draftExamples([legacy, mail, explicit], "email"), [mail]);
  assert.deepEqual(draftExamples([legacy, explicit], "email"), [legacy]);
});
