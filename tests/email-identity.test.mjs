import test from "node:test";
import assert from "node:assert/strict";
import { emailIdentityInstruction, hasDraftPlaceholder, inferEmailIdentity } from "../app/voice/_lib/emailIdentity.mjs";
import { stripSentBody } from "../app/voice/_lib/sentMail.mjs";
import { renderStructuredEmail } from "../app/voice/_lib/emailDraft.mjs";
import { email, part } from "./email-fixture.mjs";

test("profile defaults contain only the selected voice's authored email identity", () => {
  const samples = [
    { kind: "sent", content: "Hey Quinn!\n\nTomorrow works.\n\nBest,\nRiley" },
    { voiceId: "author:devon", format: "email", content: "Dear Jamie,\n\nReady.\n\nRegards,\nDevon" },
    { format: "blog", content: "Hello Alex!\n\nReady.\n\nCheers,\nMorgan" },
  ];
  const identity = inferEmailIdentity(samples, "self");
  assert.equal(identity.greeting.word, "Hey");
  assert.equal(identity.closing, "Best,");
  assert.equal(identity.sender, "Riley");
  assert.doesNotMatch(emailIdentityInstruction(identity), /Quinn|Devon|Morgan|Jamie/);
  const templates = inferEmailIdentity([{ kind: "sent", content: "Hi [Recipient],\n\nReady.\n\nBest,\n[Your Name]" }], "self");
  assert.equal(templates.greeting, undefined);
  assert.equal(templates.sender, "");
});

test("correct model-owned identity is not reparsed as natural-language commands", () => {
  const sources = [inferEmailIdentity([], "self"), inferEmailIdentity([{ kind: "sent", content: "Ready.\n\nBest,\nMorgan" }], "self")];
  const response = JSON.stringify(email({ closing: part("Cheers,", "request", "Cheers"), sender: part("Riley") }));
  for (const identity of sources) for (const instruction of [
    "Signature: Cheers, Riley\nKeep it brief.", "Sign off, using Cheers, Riley.",
    "Sign\noff using Cheers, Riley.", "End the reply: Cheers, Riley.",
    "Use Cheers, Riley as the signature. Do not use Cheers, Riley Chen as the signature.",
    "Do not use Cheers, Riley Chen as the signature. Use Cheers, Riley as the signature.",
  ]) assert.equal(renderStructuredEmail(response, identity, instruction), "Tuesday works.\n\nCheers,\nRiley", instruction);
});

test("quoted evidence must support the full value, not a shared name prefix", () => {
  const identity = inferEmailIdentity([], "self");
  const instruction = "Do not sign off as Riley. Sign off as Riley Chen.";
  const valid = email({ sender: part("Riley Chen") });
  assert.equal(renderStructuredEmail(JSON.stringify(valid), identity, instruction), "Tuesday works.\n\nRiley Chen");
  for (const [text, quote] of [["Riley", "Riley Chen"], ["Riley Chen", "Riley"], ["Neil", "Neil"]]) {
    assert.equal(renderStructuredEmail(JSON.stringify(email({ sender: part(text, "request", quote) })), identity,
      instruction + " Write to O'Neil."), "Tuesday works.");
  }
});

test("greeting components preserve requested names and equivalent Unicode typography", () => {
  const identity = inferEmailIdentity([], "self");
  const response = email({ salutation: part("Dear"), recipient: part("Taylor O'Neil", "request", "Taylor O’Neil"), greetingPunctuation: "," });
  assert.equal(renderStructuredEmail(JSON.stringify(response), identity, "Reply to Taylor O’Neil. Use Dear as the greeting."), "Dear Taylor O'Neil,\n\nTuesday works.");
  response.recipient = part("Dán", "request", "Da\u0301n");
  assert.match(renderStructuredEmail(JSON.stringify(response), identity, "Reply to Da\u0301n. Use Dear."), /^Dear Dán,/);
});

test("possessive recipients remain literal names without admitting name substrings", () => {
  const identity = inferEmailIdentity([], "self");
  const response = JSON.stringify(email({ salutation: part("Dear"), recipient: part("Taylor"), greetingPunctuation: "," }));
  assert.equal(renderStructuredEmail(response, identity, "Reply to Taylor’s email. Use Dear."), "Dear Taylor,\n\nTuesday works.");
  assert.equal(renderStructuredEmail(response, identity, "Reply to Taylor's email. Use Dear."), "Dear Taylor,\n\nTuesday works.");
  assert.doesNotMatch(renderStructuredEmail(response, identity, "Reply to McTaylor. Use Dear."), /Dear Taylor/);
});

test("literal evidence follows non-spaced words without splitting compound names", () => {
  const identity = inferEmailIdentity([], "self");
  const japanese = email({ recipient: part("田中"), greetingPunctuation: "" });
  assert.equal(renderStructuredEmail(JSON.stringify(japanese), identity, "田中さんに返信してください"), "田中\n\nTuesday works.");
  for (const [name, fragments] of [
    ["Anne-Marie", ["Anne", "Marie"]], ["Anne‐Marie", ["Anne", "Marie"]],
    ["Anne‑Marie", ["Anne", "Marie"]], ["Gal·la", ["Gal", "la"]],
  ]) {
    const complete = email({ sender: part(name) });
    assert.equal(renderStructuredEmail(JSON.stringify(complete), identity, `Sign as ${name}.`), `Tuesday works.\n\n${name}`);
    for (const fragment of fragments) assert.equal(renderStructuredEmail(JSON.stringify(email({ sender: part(fragment) })), identity, `Sign as ${name}.`), "Tuesday works.");
  }
});

test("compact punctuation-delimited identity labels still ground literal values", () => {
  const response = email({ salutation: part("Dear"), recipient: part("Anne"), greetingPunctuation: ",", sender: part("Riley") });
  assert.equal(renderStructuredEmail(JSON.stringify(response), inferEmailIdentity([], "self"), "Greeting:Dear;To:Anne;Signature:Riley"), "Dear Anne,\n\nTuesday works.\n\nRiley");
});

test("Markdown connector punctuation delimits an exact recipient quote", () => {
  const response = email({ recipient: part("Anne", "context"), greetingPunctuation: "," });
  for (const marker of ["_", "__", "___"]) assert.equal(
    renderStructuredEmail(JSON.stringify(response), inferEmailIdentity([], "self"), "Write a reply.", `Reply to ${marker}Anne${marker}.`),
    "Anne,\n\nTuesday works.",
  );
});

test("quoted Markdown recipients retain the supplied profile envelope", () => {
  const identity = inferEmailIdentity([{ kind: "sent", content: "Hey Quinn!\n\nReady.\n\nBest,\nRiley" }], "self");
  for (const source of ["request", "context"]) for (const marker of ["_", "__", "___"]) for (const [open, close] of [["'", "'"], ["‘", "’"]]) {
    const instruction = `Reply to ${marker}${open}Anne${close}${marker}.`;
    const response = email({ salutation: part("Hey", "profile"), recipient: part("Anne", source), greetingPunctuation: "!", closing: part("Best,", "profile"), sender: part("Riley", "profile") });
    assert.equal(renderStructuredEmail(JSON.stringify(response), identity, source === "request" ? instruction : "Write a reply.", source === "context" ? instruction : ""), "Hey Anne!\n\nTuesday works.\n\nBest,\nRiley");
  }
});

test("missing word-segmentation API retains conservative literal validation", () => {
  const segmenter = Intl.Segmenter;
  Intl.Segmenter = undefined;
  try {
    const identity = inferEmailIdentity([], "self");
    const response = email({ salutation: part("Dear"), recipient: part("Anne"), greetingPunctuation: "," });
    assert.equal(renderStructuredEmail(JSON.stringify(response), identity, "Reply to _‘Anne’_. Use Dear."), "Dear Anne,\n\nTuesday works.");
    for (const name of ["McAnne", "Anne-Marie"]) assert.doesNotMatch(renderStructuredEmail(JSON.stringify(response), identity, `Reply to ${name}. Use Dear.`), /Dear Anne/);
    assert.equal(renderStructuredEmail(JSON.stringify(email({ sender: part("Gal") })), identity, "Sign as Gal·la."), "Tuesday works.");
  } finally {
    Intl.Segmenter = segmenter;
  }
});

test("unsupported names, attached-context quotes and invented profile values are left out of the draft", () => {
  const identity = inferEmailIdentity([{ kind: "sent", content: "Ready.\n\nBest,\nMorgan" }], "self");
  for (const sender of [part("Riley"), part("Riley", "profile"), part("Morgan Riley", "profile")]) {
    assert.equal(renderStructuredEmail(JSON.stringify(email({ sender })), identity, "Reply to Taylor."), "Tuesday works.");
  }
  const unsigned = email({ closing: part("Cheers,", "request", "Cheers") });
  assert.equal(renderStructuredEmail(JSON.stringify(unsigned), identity, "Use Cheers without a name."), "Tuesday works.\n\nCheers,");
  assert.equal(renderStructuredEmail(JSON.stringify(email()), identity, "Omit the greeting and ending."), "Tuesday works.");
  assert.throws(() => renderStructuredEmail("{", identity, "Reply."), /could not finish/);
});

test("the newest recognized remembered closing can replace or clear a sample closing, but not its sender", () => {
  const samples = [{ kind: "sent", content: "Ready.\n\nBest,\nMorgan" }];
  const response = (text) => JSON.stringify(email({ closing: part(text, "profile"), sender: part("Morgan", "profile") }));
  const request = "Confirm Tuesday.";
  const replacement = inferEmailIdentity(samples, "self", ['Sign off with "Cheers,".', "Sign off with “Warmly,”."]);
  assert.equal(renderStructuredEmail(response("Cheers,"), replacement, request), "Tuesday works.\n\nCheers,\nMorgan");
  assert.equal(renderStructuredEmail(response("Warmly,"), replacement, request), "Tuesday works.\n\nMorgan");

  const omitted = inferEmailIdentity(samples, "self", ["Avoid signing off with “best”.", 'Sign off with "Best,".']);
  assert.equal(omitted.closing, "");
  assert.equal(omitted.signature, "Morgan");
  assert.equal(renderStructuredEmail(response("Best,"), omitted, request), "Tuesday works.\n\nMorgan");
  assert.equal(renderStructuredEmail(JSON.stringify(email({ sender: part("Morgan", "profile") })), omitted, request), "Tuesday works.\n\nMorgan");
});

test("multiple avoided sign-offs suppress older matching preferences and the sample closing", () => {
  const samples = [{ kind: "sent", content: "Ready.\n\nBest,\nMorgan" }];
  const avoid = ["Avoid signing off with “cheers!”.", 'Avoid signing off with "Best".'];
  assert.equal(inferEmailIdentity(samples, "self", avoid).closing, "");
  const older = [...avoid, 'Sign off with "Cheers,".', 'Sign off with "Regards,".'];
  assert.equal(inferEmailIdentity(samples, "self", older).closing, "Regards,");
  assert.equal(inferEmailIdentity(samples, "self", ['Sign off with "Cheers,".', ...avoid]).closing, "Cheers,");
});

test("remembered rules cannot authorize arbitrary sign-offs or apply to an author profile", () => {
  const samples = [{ kind: "sent", content: "Ready.\n\nBest,\nMorgan" },
    { voiceId: "author:other", format: "email", content: "Ready.\n\nRegards,\nAvery" }];
  const identity = inferEmailIdentity(samples, "self", ['Sign off with "Riley Chen".', 'Sign off with "I will finish tomorrow".']);
  assert.equal(identity.signature, "Best,\nMorgan");
  const response = (text) => JSON.stringify(email({ closing: part(text, "profile") }));
  for (const closing of ["Riley Chen", "I will finish tomorrow", "Cheers,"]) {
    assert.equal(renderStructuredEmail(response(closing), identity, "Confirm Tuesday."), "Tuesday works.");
  }
  const other = inferEmailIdentity(samples, "author:other", ['Sign off with "Cheers,".']);
  assert.equal(other.signature, "Regards,\nAvery");
  assert.equal(renderStructuredEmail(response("Cheers,"), other, "Confirm Tuesday."), "Tuesday works.");
});

test("a generic fallback greeting requires an explicit recipient and no profile greeting", () => {
  const response = email({ salutation: part("Hi", "default", ""), recipient: part("Taylor"), greetingPunctuation: "," });
  assert.equal(renderStructuredEmail(JSON.stringify(response), inferEmailIdentity([], "self"), "Reply to Taylor."), "Hi Taylor,\n\nTuesday works.");
  response.recipient = part();
  assert.equal(renderStructuredEmail(JSON.stringify(response), inferEmailIdentity([], "self"), "Write an email."), "Tuesday works.");
});

test("a greeting with no name follows the request and profile, not the source label", () => {
  const none = inferEmailIdentity([], "self");
  const named = inferEmailIdentity([{ kind: "sent", content: "Hey Jo,\n\nReady.\n\nThanks,\nNell" }], "self");
  const bare = inferEmailIdentity([{ kind: "sent", content: "Hey,\n\nReady.\n\nThanks,\nNell" }], "self");
  const cases = [
    [none, "Open with just Hi.", part("Hi", "default", ""), "Hi,\n\nTuesday works."],
    [none, "Open with just hi.", part("Hi", "default", ""), "Hi,\n\nTuesday works."],
    [none, "Use Hello as the greeting.", part("Hello", "default"), "Hello,\n\nTuesday works."],
    [none, "Confirm this.", part("Hi", "default", ""), "Tuesday works."],
    [named, "Confirm Tuesday.", part("Hey", "request"), "Tuesday works."],
    [named, "Confirm Tuesday.", part("Hey", "request", ""), "Tuesday works."],
    [bare, "Confirm Tuesday.", part("Hey", "request", ""), "Hey,\n\nTuesday works."],
  ];
  for (const [identity, instruction, salutation, expected] of cases) {
    const response = JSON.stringify(email({ salutation, greetingPunctuation: "," }));
    assert.equal(renderStructuredEmail(response, identity, instruction), expected, `${instruction} ${salutation.source}`);
  }
});

test("a salutation that already names the recipient does not repeat the name", () => {
  const identity = inferEmailIdentity([], "self");
  const response = email({ salutation: part("Dear Mara"), recipient: part("Mara"), greetingPunctuation: "," });
  assert.equal(renderStructuredEmail(JSON.stringify(response), identity, "Open with Dear Mara."), "Dear Mara,\n\nTuesday works.");
});

test("an explicitly named-only greeting needs no invented salutation", () => {
  const identity = inferEmailIdentity([], "self");
  const response = email({ recipient: part("Taylor"), greetingPunctuation: "," });
  assert.equal(renderStructuredEmail(JSON.stringify(response), identity, "Open with only Taylor, then the body."), "Taylor,\n\nTuesday works.");
  response.recipient = part();
  assert.equal(renderStructuredEmail(JSON.stringify(response), identity, "Write it."), "Tuesday works.");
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

test("email fences and inline formatting cannot conceal unfilled fields", () => {
  for (const text of ["```text\nContact [Your Name].\n```", "```\nContact [Your Name].\n```", "`[Company]`", "~~~js\nContact [Your Name].\n~~~"]) {
    assert.equal(hasDraftPlaceholder(text, false), true, text);
  }
  assert.equal(hasDraftPlaceholder("```text\nContact [Your Name].\n```", true), true);
  assert.equal(hasDraftPlaceholder("`const [name] = args`", false), false);
});

test("ordinary requests reach the page however the model labels their names", () => {
  const none = inferEmailIdentity([], "self");
  const sampled = inferEmailIdentity([{ kind: "sent", content: "Hey Jo,\n\nReady.\n\nThanks,\nNell" }], "self");
  const hi = part("Hi", "default", "");
  const cases = [
    [none, "Write to Mara about Friday. Sign as Nell.", { salutation: hi, recipient: part("Mara"), sender: part("Nell") }, "Hi Mara,\n\nTuesday works.\n\nNell"],
    [none, "Write to Mara. Sign as Nell.", { salutation: part("Hi", "default"), recipient: part("Mara", "request", "to Mara"), sender: part("Nell", "request", "Sign as Nell") }, "Hi Mara,\n\nTuesday works.\n\nNell"],
    [none, "email mara, sign it from Nell", { salutation: part("Hello", "default", ""), recipient: part("Mara", "context", "mara"), sender: part("Nell", "profile") }, "Hi Mara,\n\nTuesday works.\n\nNell"],
    [none, "Tell Mags I'm running late. Sign as N.", { recipient: part("Mags"), sender: part("N") }, "Mags,\n\nTuesday works.\n\nN"],
    [none, "Thank Dr. Mara Chen for lunch.", { salutation: hi, recipient: part("Dr. Mara Chen"), closing: part("Best,", "default", ""), sender: part("Nell", "default", "") }, "Hi Dr. Mara Chen,\n\nTuesday works."],
    [sampled, "Ask Mara to move our call.", { salutation: part("Hey", "default", ""), recipient: part("Mara", "request"), closing: part("Thanks,", "default", ""), sender: part("Nell", "request", "") }, "Hey Mara,\n\nTuesday works.\n\nThanks,\nNell"],
  ];
  for (const [identity, instruction, fields, expected] of cases) {
    const response = JSON.stringify(email({ greetingPunctuation: ",", ...fields }));
    assert.equal(renderStructuredEmail(response, identity, instruction), expected, instruction);
  }
});
