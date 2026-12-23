import assert from "node:assert/strict";
import { test } from "node:test";
import { diffRevision } from "../app/voice/_lib/revisionDiff.mjs";

test("word-level edits preserve both exact versions, including whitespace", () => {
  const base = "Keep  the blue\numbrella.";
  const revised = "Keep  the red\numbrella.";
  const { segments, hasChanges } = diffRevision(base, revised);
  assert.equal(hasChanges, true);
  assert.deepEqual(segments.filter(({ kind }) => kind !== "same"), [
    { kind: "del", text: "blue" }, { kind: "add", text: "red" },
  ]);
  assert.equal(segments.filter(({ kind }) => kind !== "add").map(({ text }) => text).join(""), base);
  assert.equal(segments.filter(({ kind }) => kind !== "del").map(({ text }) => text).join(""), revised);
});

test("changed details flag names, dates, times, amounts and commitments", () => {
  const base = "Tell Riley we will ship Thursday at 3pm for $50 on 03/11.";
  const revised = "Tell Alex we might deliver Friday at 14:00 for $500 on 04/11.";
  const { segments, changedFacts } = diffRevision(base, revised);
  assert.deepEqual(new Set(changedFacts), new Set([
    "Riley", "Alex", "will", "ship", "deliver", "Thursday", "Friday", "3pm", "14:00", "$50", "$500", "03/11", "04/11",
  ]));
  assert.equal(segments.find(({ text }) => text === "Alex")?.fact, true);
  assert.equal(segments.find(({ text }) => text === "might")?.fact, undefined);
});

test("unchanged and empty text do not manufacture edits", () => {
  assert.deepEqual(diffRevision("Thursday", "Thursday"), {
    hasChanges: false, changedFacts: [], segments: [{ kind: "same", text: "Thursday" }],
  });
  assert.deepEqual(diffRevision("", ""), { hasChanges: false, changedFacts: [], segments: [] });
  assert.deepEqual(diffRevision("", "new").segments, [{ kind: "add", text: "new" }]);
  assert.deepEqual(diffRevision("old", "").segments, [{ kind: "del", text: "old" }]);
});

test("large revisions with distant edits only flag changed details", () => {
  const middle = "plain words ".repeat(1100) + "for Riley on Thursday at 14:00, budget $50. ";
  const base = `Use the old wording. ${middle}End softly.`;
  const revised = `Use the new wording. ${middle}End firmly.`;
  const { segments, changedFacts } = diffRevision(base, revised);
  assert.ok(segments.some(({ kind, text }) => kind === "del" && text.includes(middle)));
  assert.deepEqual(changedFacts, []);
  assert.ok(segments.every(({ fact }) => !fact));
  assert.deepEqual(diffRevision(base, revised.replace("$50", "$75")).changedFacts, ["$50", "$75"]);
  assert.deepEqual(diffRevision(base, revised.replace("End firmly", "End firmly at $50")).changedFacts, ["$50"]);
});

test("a sign change highlights the complete old and new numeric fact", () => {
  for (const [from, to] of [["-$500", "+$500"], ["-$500", "$500"], ["+5%", "-5%"], ["-100", "+100"], ["−100", "+100"]]) {
    const { segments, changedFacts } = diffRevision("Net: " + from + ".", "Net: " + to + ".");
    assert.deepEqual(changedFacts, [from, to]);
    assert.deepEqual(segments.filter(({ kind }) => kind !== "same"), [
      { kind: "del", text: from, fact: true },
      { kind: "add", text: to, fact: true },
    ]);
  }
  assert.deepEqual(diffRevision("Net: −$500 yesterday.", "Net: −$500 today.").changedFacts, []);
});

test("reformatting a hyphenated identifier does not change its numeric detail", () => {
  const { hasChanges, changedFacts, segments } = diffRevision("Use ISO-9001.", "Use ISO 9001.");
  assert.equal(hasChanges, true);
  assert.deepEqual(changedFacts, []);
  assert.deepEqual(segments.filter(({ kind }) => kind !== "same"), [
    { kind: "del", text: "-" },
    { kind: "add", text: " " },
  ]);
  assert.deepEqual(diffRevision("Net: ($500).", "Net: (-$500).").changedFacts, ["$500", "-$500"]);
});
