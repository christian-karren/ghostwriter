import test from "node:test";
import assert from "node:assert/strict";
import { applyEmailIdentity, emailIdentityInstruction, hasDraftPlaceholder, inferEmailIdentity } from "../app/voice/_lib/emailIdentity.mjs";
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

test("ignores template evidence and normalizes only the greeting and signature", () => {
  const identity = inferEmailIdentity([{ format: "email", content:
    "Hi [Recipient],\n\nWe should talk.\n\nBest,\n[Your Name]" }], "self");
  assert.equal(identity.greeting, undefined);
  assert.equal(identity.signature, "");
  const output = applyEmailIdentity("Hi [Recipient],\n\nI can send it to [Company].\n\nBest,\n[Your Name]", identity);
  assert.equal(output, "I can send it to [Company].");
  assert.ok(hasDraftPlaceholder(output));
  const supported = inferEmailIdentity([{ kind: "sent", content: "I’ll send it.\n\nBest,\nRiley" }], "self");
  assert.equal(applyEmailIdentity("I’ll send it.\n\nBest,\n[Your Name]", supported), "I’ll send it.\n\nBest,\nRiley");
  const markdown = "See the [Company](https://example.test) or [1].";
  assert.equal(hasDraftPlaceholder(markdown), false);
  assert.equal(hasDraftPlaceholder(markdown + "\n\n{{insert_date}}"), true);
  assert.equal(applyEmailIdentity("Thank you.", identity), "Thank you.");
});

test("sent-mail cleanup retains an authored closing above an automated footer", () => {
  const content = stripSentBody("Hey Jamie!\n\nI’ll call tomorrow.\n\nBest,\nRiley\n\n-- \nTitle and phone\n");
  assert.doesNotMatch(content, /Title and phone/);
  assert.equal(inferEmailIdentity([{ kind: "sent", content }], "self").signature, "Best,\nRiley");
});

test("placeholder checks preserve code examples while still checking surrounding prose", () => {
  for (const code of ["`const [name] = args`", "``const [name] = `args` ``", "```js\nconst [name] = args;\n```", "~~~js\nconst [name] = args;\n~~~", "const [name] = args;"]) {
    assert.equal(hasDraftPlaceholder(code), false, code);
    assert.equal(hasDraftPlaceholder(code + "\n\nContact [Your Name]."), true, code);
  }
  assert.equal(hasDraftPlaceholder("Use the [Company](https://example.test) link and [1] citation."), false);
  assert.equal(hasDraftPlaceholder("Contact {{insert_name}}."), true);
});

test("normalizes a standalone greeting after leading whitespace without removing opening prose", () => {
  const identity = inferEmailIdentity([{ kind: "sent", content: "Hey Jo!\n\nI’ll send it.\n\nBest,\nRiley" }], "self");
  for (const opening of ["Hi team. I can take the early shift", "Hi team, I can take the early shift", "Hi team I can take the early shift"]) {
    assert.equal(applyEmailIdentity("\n  " + opening + "\n\nLet me know.", identity),
      opening + "\n\nLet me know.");
  }
  assert.equal(applyEmailIdentity("\n  Hi Jo,\n\nI can take the early shift.", identity, "Reply to Jo."),
    "Hey Jo!\n\nI can take the early shift.");
});

test("keeps a bare last line unless it matches the selected sender", () => {
  const identity = inferEmailIdentity([{ kind: "sent", content: "I’ll send it.\n\nBest,\nRiley" }], "self");
  assert.equal(applyEmailIdentity("Here’s my suggestion:\n\nNew York", identity),
    "Here’s my suggestion:\n\nNew York");
  assert.equal(applyEmailIdentity("I’ll send it.\n\nRiley", identity), "I’ll send it.\n\nBest,\nRiley");
});

test("replaces a multi-part name after an explicit closing marker", () => {
  const identity = inferEmailIdentity([{ kind: "sent", content: "I’ll send it.\n\nBest,\nRiley" }], "self");
  assert.equal(applyEmailIdentity("I’ll send it.\n\nBest,\nAlex Morgan Jr.", identity), "I’ll send it.\n\nBest,\nRiley");
  assert.equal(applyEmailIdentity("I’ll send it.\n\nAlex Morgan Jr.", identity),
    "I’ll send it.\n\nAlex Morgan Jr.");
});

test("does not restore a sign-off omitted from a full-email rewrite", () => {
  const identity = inferEmailIdentity([{ kind: "sent", content: "I’ll send it.\n\nBest,\nRiley" }], "self");
  const rewrite = "I’ll send the notes tomorrow.";
  assert.equal(applyEmailIdentity(rewrite, identity, "Shorten the email and omit the sign-off."), rewrite);
  assert.match(emailIdentityInstruction(identity), /If a sign-off is appropriate.*Respect requests to omit the sign-off/);
});

test("validates standalone named greetings with titles or no final comma without consuming prose", () => {
  for (const opening of ["Hi Jordan", "Dear Dr. Patel,", "Hello J. Patel!"]) {
    const content = opening + "\n\nI’ll send the notes.\n\nBest,\nRiley";
    const identity = inferEmailIdentity([{ kind: "sent", content }], "self");
    assert.ok(identity.greeting, opening);
    assert.equal(applyEmailIdentity(opening + "\n\nTuesday works.", identity), "Tuesday works.", opening);
    const recipient = opening.replace(/^(?:Hi|Dear|Hello) /, "").replace(/[,!]$/, "");
    assert.equal(applyEmailIdentity(opening + "\n\nTuesday works.", identity, "Reply to " + recipient), opening + "\n\nTuesday works.");
  }
});

test("email fences and inline formatting cannot conceal unfilled fields", () => {
  for (const text of ["```text\nContact [Your Name].\n```", "```\nContact [Your Name].\n```", "`[Company]`", "~~~js\nContact [Your Name].\n~~~"]) {
    assert.equal(hasDraftPlaceholder(text, false), true, text);
  }
  assert.equal(hasDraftPlaceholder("```text\nContact [Your Name].\n```", true), true);
  assert.equal(hasDraftPlaceholder("`const [name] = args`", false), false);
});

test("learns and normalizes the source closing across blank lines before the name", () => {
  const identity = inferEmailIdentity([{ kind: "sent", content: "I’ll send it.\n\nAll the best,\n\nRiley" }], "self");
  assert.equal(identity.signature, "All the best,\nRiley");
  assert.equal(applyEmailIdentity("Tuesday works.\n\nBest,\n\nAlex Morgan Jr.", identity), "Tuesday works.\n\nAll the best,\nRiley");
  assert.equal(applyEmailIdentity("Tuesday works.\n\nAll the best,\n\nRiley", identity), "Tuesday works.\n\nAll the best,\nRiley");
});

test("an opening sentence containing a placeholder is preserved for validation, not deleted as a greeting", () => {
  const identity = inferEmailIdentity([{ kind: "sent", content: "Hi Jo,\n\nI’ll send it.\n\nBest,\nRiley" }], "self");
  const body = "Hi Taylor, I can send [Company] a note.\n\nTuesday works.";
  assert.equal(applyEmailIdentity(body, identity, "Reply to Taylor"), body);
  assert.equal(hasDraftPlaceholder(body, false), true);
  assert.equal(applyEmailIdentity("Hi [Recipient],\n\nTuesday works.", identity), "Tuesday works.");
});

test("explicit recipient and sign-off survive without profile identity", () => {
  const identity = inferEmailIdentity([], "self");
  const draft = "Hi Taylor,\n\nTuesday works.\n\nBest,\nRiley";
  assert.equal(applyEmailIdentity(draft, identity, "Write to Taylor and sign off Best, Riley."), draft);
  assert.equal(applyEmailIdentity(draft, identity, "Write to Taylor. Sign off with ‘Best, Riley’."), draft);
  assert.equal(applyEmailIdentity(draft, identity, "Write to Taylor. My name is Riley."), draft);
  assert.equal(applyEmailIdentity(draft, identity, "Reply to Taylor."), "Hi Taylor,\n\nTuesday works.");
});

test("explicit identity overrides are distinct from recipients and attached context", () => {
  const identity = inferEmailIdentity([{ kind: "sent", content: "Hey Jo!\n\nI’ll send it.\n\nAll the best,\nAlex" }], "self");
  const draft = "Dear Taylor,\n\nTuesday works.\n\nBest,\nRiley";
  const instruction = "Start with Dear Taylor, and sign off Best, Riley.";
  assert.equal(applyEmailIdentity(draft, identity, instruction), draft);
  assert.equal(applyEmailIdentity(draft, identity, "Email Taylor. Sign off as Riley."), "Hey Taylor!\n\nTuesday works.\n\nAll the best,\nRiley");
  assert.equal(applyEmailIdentity(draft, identity, instruction, "Reply to Taylor about Riley."), "Hey Taylor!\n\nTuesday works.\n\nAll the best,\nAlex");
  assert.equal(applyEmailIdentity(draft, identity, "Reply to Taylor. Do not sign off as Riley."), "Hey Taylor!\n\nTuesday works.\n\nAll the best,\nAlex");
  assert.match(emailIdentityInstruction(identity), /Explicit user instructions.*override these defaults/);
});

test("identity normalization never fills an omitted component in an explicit ending", () => {
  const identity = inferEmailIdentity([{ kind: "sent", content: "Hey Jo!\n\nI’ll send it.\n\nBest,\nRiley" }], "self");
  const unsigned = "Tuesday works.\n\nCheers,";
  assert.equal(applyEmailIdentity(unsigned, identity, "End with Cheers, and do not add a name."), unsigned);
  const nameOnly = "Tuesday works.\n\nRiley";
  assert.equal(applyEmailIdentity(nameOnly, identity, "Sign off with Riley only."), nameOnly);
  assert.equal(applyEmailIdentity("Tuesday works.\n\nBest,", identity, "Reply without adding my name."), "Tuesday works.\n\nBest,");
});

test("identity values can precede their greeting or signature instruction", () => {
  const identity = inferEmailIdentity([{ kind: "sent", content: "Hey Jo!\n\nI’ll send it.\n\nBest,\nRiley" }], "self");
  const draft = "Dear Taylor,\n\nTuesday works.\n\nCheers,\nAlex";
  assert.equal(applyEmailIdentity(draft, identity, "Use ‘Dear Taylor,’ as the greeting. Use ‘Cheers, Alex’ as the sign-off."), draft);
  assert.equal(applyEmailIdentity(draft, identity, "Do not use ‘Dear Taylor,’ as the greeting. Do not use ‘Cheers, Alex’ as the signature."), "Hey Taylor!\n\nTuesday works.\n\nBest,\nRiley");
});

test("a requested greeting register is independent of the supplied recipient name", () => {
  const identity = inferEmailIdentity([{ kind: "sent", content: "Hey Jo!\n\nI’ll send it.\n\nBest,\nRiley" }], "self");
  const draft = "Dear Taylor,\n\nTuesday works.\n\nBest,\nRiley";
  for (const directive of ["Use Dear as the greeting.", "Use the greeting Dear.", "Begin the reply using Dear.", "Greeting: Dear."]) {
    assert.equal(applyEmailIdentity(draft, identity, `Reply to Taylor. ${directive}`), draft, directive);
  }
  assert.equal(applyEmailIdentity(draft, identity, "Use Dear as the greeting."), "Tuesday works.\n\nBest,\nRiley", "A register override does not authorize an invented recipient");
  const apostrophe = draft.replace("Taylor", "Taylor O'Neil");
  assert.equal(applyEmailIdentity(apostrophe, identity, "Use “Dear Taylor O’Neil,” as the greeting."), apostrophe);
  assert.equal(applyEmailIdentity(apostrophe, identity, "Reply to Taylor O’Neil. Use Dear as the greeting."), apostrophe);
  const accented = draft.replace("Taylor", "José");
  assert.equal(applyEmailIdentity(accented, identity, "Reply to Jose\u0301. Use Dear as the greeting."), accented);
  const initial = draft.replace("Taylor", "J. Patel");
  assert.equal(applyEmailIdentity(initial, identity, "Reply to JX Patel. Use Dear as the greeting."), "Tuesday works.\n\nBest,\nRiley");
});

test("identity actions share as, with and using connectors", () => {
  const source = inferEmailIdentity([{ kind: "sent", content: "Hey Jo!\n\nI’ll send it.\n\nBest,\nMorgan" }], "self");
  const empty = inferEmailIdentity([], "self");
  const draft = "Tuesday works.\n\nCheers,\nRiley";
  for (const identity of [source, empty]) {
    for (const action of ["Sign off", "Sign it off", "End the reply", "Use my signature"]) {
      for (const connector of ["as", "with", "using"]) {
        const directive = `${action} ${connector} Cheers, Riley.`;
        assert.equal(applyEmailIdentity(draft, identity, directive), draft, directive);
      }
    }
    assert.equal(applyEmailIdentity("Tuesday works.\n\nCheers,", identity, "End the reply using Cheers, without a name."), "Tuesday works.\n\nCheers,");
  }
  assert.equal(applyEmailIdentity(draft, source, "Do not sign off using Cheers, Riley."), "Tuesday works.\n\nBest,\nMorgan");
});

test("signature authorization requires a directive or an assigned field, not a referenced identity", () => {
  const source = inferEmailIdentity([{ kind: "sent", content: "I’ll send it.\n\nBest,\nMorgan" }], "self");
  const empty = inferEmailIdentity([], "self");
  const draft = "Tuesday works.\n\nCheers,\nRiley";
  for (const identity of [source, empty]) {
    for (const request of ["Do not use this closing Cheers, Riley.", "Close Riley’s account.", "Close with Riley’s account details.", "The closing Cheers, Riley belongs to someone else.", "Closing Cheers, Riley belongs to someone else."]) {
      assert.equal(applyEmailIdentity(draft, identity, request), "Tuesday works." + (identity.signature ? "\n\n" + identity.signature : ""), request);
    }
    for (const request of ["Use this closing Cheers, Riley.", "Signature: Cheers, Riley", "Signature:\nCheers,\nRiley"]) {
      assert.equal(applyEmailIdentity(draft, identity, request), draft, request);
    }
  }
});

test("identity directives preserve meaning across wrapped text and inline field prose", () => {
  const source = inferEmailIdentity([{ kind: "sent", content: "I’ll send it.\n\nBest,\nMorgan" }], "self");
  const draft = "Tuesday works.\n\nCheers,\nRiley";
  const positive = ["Sign\noff using Cheers, Riley.", "Use\nmy signature Cheers, Riley.", "Signature: Cheers, Riley, and keep it brief.", "End the reply: Cheers, Riley.", "Close:\nCheers, Riley.", "Use Cheers, Riley as\nthe signature."];
  const negative = ["Do\nnot use this closing Cheers, Riley.", "Do not use\nSignature: Cheers, Riley.", "Do not\nsign off using Cheers, Riley.", "Don't\nuse Cheers, Riley as the signature."];
  for (const directive of positive) assert.equal(applyEmailIdentity(draft, source, directive), draft, directive);
  for (const directive of negative) assert.equal(applyEmailIdentity(draft, source, directive), "Tuesday works.\n\nBest,\nMorgan", directive);
  assert.equal(applyEmailIdentity(draft, source, "Do not use Cheers, Riley as the signature. Use Cheers, Riley as the signature."), draft);
  assert.equal(applyEmailIdentity(draft, source, "Use Cheers, Riley as the signature. Do not use Cheers, Riley as the signature."), "Tuesday works.\n\nBest,\nMorgan");
});

test("a longer identity cannot authorize or prohibit a shared name prefix", () => {
  const source = inferEmailIdentity([{ kind: "sent", content: "I’ll send it.\n\nBest,\nMorgan" }], "self");
  const draft = "Tuesday works.\n\nCheers,\nRiley";
  for (const identity of [source, inferEmailIdentity([], "self")]) {
    for (const longer of ["Riley Chen", "riley chen", "Riley\nChen"]) {
      assert.equal(applyEmailIdentity(draft, identity, `Sign off using Cheers, Riley. Do not sign off using Cheers, ${longer}.`), draft);
      const rejected = applyEmailIdentity(draft, identity, `Do not sign off using Cheers, Riley. Sign off using Cheers, ${longer}.`);
      assert.doesNotMatch(rejected, /Riley/);
    }
  }
});
