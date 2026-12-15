import test from "node:test";
import assert from "node:assert/strict";
import { applyEmailIdentity, emailIdentityInstruction, inferEmailIdentity, stripDraftPlaceholders } from "../app/voice/_lib/emailIdentity.mjs";
import { stripSentBody } from "../app/voice/_lib/sentMail.mjs";

test("uses only selected voice email evidence; bare greetings and sender names are not guessed", () => {
  const samples = [
    { kind: "sent", content: "Hey Quinn!\n\nI can bring a copy.\n\nRiley" },
    { format: "email", content: "Hey Alex!\n\nI sent the notes.\n\nRiley" },
    { voiceId: "author:devon", format: "email", content: "Dear Jamie,\n\nThe review is ready.\n\nRegards,\nDevon" },
    { voiceId: "author:devon", format: "blog", content: "Hey Jamie!\n\nThe review is ready.\n\nRegards,\nTaylor" },
  ];
  const self = inferEmailIdentity(samples, "self");
  const author = inferEmailIdentity(samples, "author:devon");
  assert.equal(applyEmailIdentity("Hi Rowan,\n\nThe notes are ready.\n\nBest,\nMorgan", self, "Write back to Rowan."),
    "Hey Rowan!\n\nThe notes are ready.\n\nRiley");
  assert.equal(applyEmailIdentity("Hi Quinn,\n\nThe notes are ready.\n\nBest,\nMorgan", self, "Send the notes."),
    "The notes are ready.\n\nRiley");
  assert.equal(applyEmailIdentity("Hi,\n\nThe review is ready.\n\nBest,\nMorgan", author),
    "The review is ready.\n\nRegards,\nDevon");
  assert.doesNotMatch(emailIdentityInstruction(author), /Riley|Taylor|Jamie/);
});

test("ignores template placeholders in evidence and strips generated slots without breaking Markdown", () => {
  const identity = inferEmailIdentity([{ format: "email", content:
    "Hi [Recipient],\n\nWe should talk.\n\nBest,\n[Your Name]" }], "self");
  assert.equal(identity.greeting, undefined);
  assert.equal(identity.signature, "");
  const output = stripDraftPlaceholders("Hi [Recipient],\n\nI can send it to [Company].\n\nBest,\n[Your Name]");
  assert.equal(applyEmailIdentity(output, identity), "I can send it to.");
  assert.equal(stripDraftPlaceholders("See the [Company](https://example.test) or [1].\n\n{{insert_date}}"), "See the [Company](https://example.test) or [1].");
  assert.equal(applyEmailIdentity("Thank you.", identity), "Thank you.");
});

test("sent-mail cleanup retains an authored closing above an automated footer", () => {
  const content = stripSentBody("Hey Jamie!\n\nI’ll call tomorrow.\n\nBest,\nRiley\n\n-- \nTitle and phone\n");
  assert.doesNotMatch(content, /Title and phone/);
  assert.equal(inferEmailIdentity([{ kind: "sent", content }], "self").signature, "Best,\nRiley");
});
