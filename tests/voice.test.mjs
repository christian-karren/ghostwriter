import assert from "node:assert/strict";
import { test } from "node:test";

import { arrangeReplies, fooled, foolRate } from "../app/voice/_lib/blind.mjs";
import { isMbox, parseSentMail, senderAddresses, stripSentBody } from "../app/voice/_lib/sentMail.mjs";
import { flaggedPhrases } from "../app/voice/_lib/slop.mjs";
import { draftReply, profileRequest, replySystemPrompt } from "../app/voice/_lib/voicePipeline.mjs";

test("plain prose starting with From is not an MBOX envelope", () => {
  assert.equal(isMbox("From my side, Tuesday works"), false);
  assert.equal(isMbox("From me@example.com Sat Jan  1 12:00:00 2025\r\nFrom: me@example.com"), true);
});

test("imports only the sender's authored text from MBOX", async () => {
  const separator = "From nobody@example.com Sat Jan  1 12:00:00 2025\n";
  const message = (sender, subject, text) => `From: Writer <${sender}>\nSubject: ${subject}\n\n${text}\n`;
  const mbox = [
    message("other@example.com", "Incoming", "Never a sample"),
    message("me@example.com", "Re: plans", "yep, works\n\nOn Monday another person <other@example.com>\nwrote:\n> incoming text"),
    message("alias@example.com", "Quick note", "see you there\n\n-- \nA signature"),
    message("me@example.com", "Duplicate", "yep, works"),
  ].map((entry) => separator + entry).join("");
  assert.deepEqual(await parseSentMail(mbox, senderAddresses("ME@example.com; alias@example.com")), [
    { name: "Re: plans", content: "yep, works" },
    { name: "Quick note", content: "see you there" },
  ]);
  await assert.rejects(parseSentMail(mbox, new Set()), /sending email/);
});

test("decodes MIME, drops HTML quote and signature markers, and strips pasted Outlook replies", async () => {
  const eml = "Subject: =?UTF-8?Q?Happy_caf=C3=A9?=\r\nFrom: me@example.com\r\nContent-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n<p>Sounds good &amp; thanks</p><div class=3D\"gmail_signature\">A signature</div><blockquote>Incoming</blockquote>";
  assert.deepEqual(await parseSentMail(eml, senderAddresses("me@example.com")), [
    { name: "Happy café", content: "Sounds good & thanks" },
  ]);
  assert.equal(stripSentBody("Thanks!\n\nFrom: Other\nSent: Monday\nTo: Me\nSubject: Lunch\nDetails"), "Thanks!");
  assert.equal(stripSentBody("nice\n\nSent from my iPhone"), "nice");
});

test("preserves raw non-UTF-8 MIME bytes in EML and MBOX imports", async () => {
  const headers = "From: me@example.com\r\nContent-Type: text/plain; charset=iso-8859-1\r\n\r\n";
  const bytes = (prefix) => Uint8Array.from([...new TextEncoder().encode(prefix + headers + "caf"), 0xe9]);
  for (const prefix of ["", "From me@example.com Sat Jan  1 12:00:00 2025\r\n"]) {
    const [result] = await parseSentMail(bytes(prefix), senderAddresses("me@example.com"));
    assert.equal(result.content, "café");
  }
});

test("saved messages do not take up slots in the 30-message import cap", async () => {
  const saved = Array.from({ length: 30 }, (_, index) => `Reply ${index}`);
  const source = [...saved, "New reply"].map((content) =>
    `From me@example.com Sat Jan 1 12:00:00 2025\nFrom: me@example.com\n\n${content}\n`,
  ).join("");
  const results = await parseSentMail(source, senderAddresses("me@example.com"), { existing: new Set(saved) });
  assert.deepEqual(results.map(({ content }) => content), ["New reply"]);
});

test("removes quoted lines and attribution without losing inline or bottom-posted text", () => {
  assert.equal(
    stripSentBody("Top\nOn Monday, Other <other@example.com>\nwrote:\n> first question\nMy answer\n>> second question\nAnother answer"),
    "Top\nMy answer\nAnother answer",
  );
  assert.equal(stripSentBody("On Monday at 11:15, Other wrote:\n> What time?\nTuesday works."), "Tuesday works.");
});

test("drops the unmarked thread after a Gmail top-post attribution", () => {
  assert.equal(stripSentBody("My reply\n\nOn Tuesday, May 5, 2026, Alex wrote:\n\nYour old message"), "My reply");
  assert.equal(stripSentBody("My reply\nOn Tuesday, Alex <alex@example.com>\nwrote:\nYour old message"), "My reply");
});

test("keeps authored prose that resembles an email attribution", () => {
  const text = "My summary\nOn the feedback form, Alex wrote:\nThe projector is broken.";
  assert.equal(stripSentBody(text), text);
});

test("does not join an authored line to a quoted attribution", () => {
  assert.equal(
    stripSentBody("On balance, Tuesday works.\n> On May 5, 2026, Alex wrote:\n> Is Tuesday free?"),
    "On balance, Tuesday works.",
  );
});

test("unescapes exactly one MBOX marker without losing the authored From line", async () => {
  const source = "From me@example.com Sat Jan 1 12:00:00 2025\r\nFrom: me@example.com\r\n\r\n>From my side, Tuesday works.\r\n>>From a literal line.\r\n> a real quote\r\nSee you.";
  for (const input of [source, new TextEncoder().encode(source)]) {
    const [result] = await parseSentMail(input, senderAddresses("me@example.com"));
    assert.equal(result.content, "From my side, Tuesday works.\n>From a literal line.\nSee you.");
  }
});

test("flags phrase spans, em dashes and stock triplets without partial-word matches", () => {
  assert.deepEqual(
    flaggedPhrases("I hope this finds you well. Please don’t hesitate to delve into it — clear, concise, and actionable. Let's circle back."),
    ["I hope this finds you well", "Please don’t hesitate to", "delve into", "—", "clear, concise, and actionable", "circle back"],
  );
  assert.deepEqual(flaggedPhrases("Meet me at Delver’s Cafe. Want tea and cake?"), []);
});

test("reply pipeline uses sent exemplars and makes one targeted rewrite", async () => {
  const samples = [{ content: "Normal sample" }, { content: "hey there", kind: "sent" }];
  assert.deepEqual(JSON.parse(profileRequest(samples).userPrompt), ["hey there", "Normal sample"]);
  const calls = [];
  const clean = "hey, can do";
  const result = await draftReply({
    incoming: "Can you take a look?",
    systemPrompt: replySystemPrompt(samples),
    temperature: 0.7,
  }, async (request) => {
    calls.push(request);
    return { text: request.operation === "draft" ? "I wanted to reach out." : clean };
  });
  assert.deepEqual(calls.map(({ operation }) => operation), ["draft", "rewrite"]);
  assert.match(calls[1].userPrompt, /I wanted to reach out/);
  assert.deepEqual(result, { text: clean, flagged: ["I wanted to reach out"] });
});

test("blind comparisons can put the real answer on either side and record uncertainty as fooled", () => {
  assert.deepEqual(arrangeReplies("mine", "draft", false), { A: "draft", B: "mine", real: "B" });
  assert.equal(arrangeReplies("mine", "draft", true).A, "mine");
  const results = [{ choice: "A", real: "A" }, { choice: "A", real: "B" }, { choice: "unsure", real: "B" }];
  assert.deepEqual(results.map(fooled), [false, true, true]);
  assert.equal(foolRate(results), 67);
});

test("rewrite quota failure preserves the initial draft and its flags", async () => {
  const result = await draftReply({ incoming: "Hi", systemPrompt: "Reply", temperature: 0.5 }, async ({ operation }) => {
    if (operation === "rewrite") throw new Error("429: Your daily Ghostwriter limit has been reached.");
    return { text: "I wanted to reach out." };
  });
  assert.deepEqual(result, { text: "I wanted to reach out.", flagged: ["I wanted to reach out"] });
});
