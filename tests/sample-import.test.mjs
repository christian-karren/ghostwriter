import assert from "node:assert/strict";
import test from "node:test";
import { articleContent, authorSlug, detectFormat, existingEmailBodies, reviewWritingFormat, sampleImportContent } from "../app/voice/_lib/sampleImport.mjs";
import { hasLeadingMailHeaders, inspectSentMail, parseSentMail, senderAddresses, stripSentBody } from "../app/voice/_lib/sentMail.mjs";

test("author voice slugs preserve non-Latin names and existing Latin normalization", () => {
  assert.equal(authorSlug("  宮崎 駿  "), "宮崎-駿");
  assert.equal(authorSlug("नंदिनी"), "नंदिनी");
  assert.equal(authorSlug("Élodie Durand"), "elodie-durand");
  assert.equal(authorSlug("???"), "");
});

test("inferred and manually selected email imports keep only authored text", () => {
  const paste = "Friday works.\n\nOn Dec 1, Pat <pat@example.test> wrote:\n> Does Friday work?\n\n-- \nSignature";
  assert.equal(detectFormat(paste), "email");
  assert.equal(sampleImportContent(paste, detectFormat(paste)), "Friday works.");
  const ambiguous = "Friday works.\n\n> Does Friday work?\n\n-- \nSignature";
  assert.equal(detectFormat(ambiguous), "blog");
  assert.equal(sampleImportContent(ambiguous, "email"), "Friday works.");
  assert.equal(sampleImportContent(ambiguous, "blog"), ambiguous);
});

test("review keeps pasted writing when the guessed email format would strip all of it", () => {
  const excerpt = "On Dec 1, Pat wrote:\n\nThose words became the opening line of the story.";
  assert.equal(detectFormat(excerpt), "email");
  assert.equal(sampleImportContent(excerpt, "email"), "");
  assert.equal(reviewWritingFormat(excerpt), "blog");
  assert.equal(sampleImportContent(excerpt, reviewWritingFormat(excerpt)), excerpt);
  assert.equal(reviewWritingFormat("Friday works.\n\n" + excerpt), "email");
});

test("Outlook exports keep the body after leading headers but not the quoted thread", async () => {
  const text = "From: Me <me@example.test>\r\nSent: Friday\r\nTo: Pat\r\nSubject: Meeting\r\n\r\nFriday works.\r\n\r\nFrom: Pat\r\nSent: Thursday\r\nTo: Me\r\nSubject: Meeting\r\n\r\nDoes Friday work?";
  assert.equal(detectFormat(text), "email");
  assert.equal(hasLeadingMailHeaders(text), true);
  assert.equal(sampleImportContent(text, "email"), "Friday works.");
  const [pasted] = await parseSentMail(text, senderAddresses("me@example.test"));
  assert.equal(pasted.content, "Friday works.");
});

test("an authored paste with trailing Outlook quote headers is not raw mail", () => {
  const text = "Friday works.\n\nFrom: Pat <pat@example.test>\nSent: Thursday\nTo: Me\nSubject: Meeting\n\nDoes Friday work?";
  assert.equal(hasLeadingMailHeaders(text), false);
  assert.equal(sampleImportContent(text, detectFormat(text)), "Friday works.");
  assert.equal(hasLeadingMailHeaders("Subject: Meeting\nFrom: Me <me@example.test>\n\nFriday works."), true);
});

test("a folded leading From header still routes through raw-mail sender filtering", async () => {
  const text = "From:\r\n Other <other@example.test>\r\nTo: Me <me@example.test>\r\nSubject: Hi\r\n\r\nA message from Other.";
  assert.equal(hasLeadingMailHeaders(text), true);
  assert.equal(hasLeadingMailHeaders("My reply.\r\n\r\n" + text), false);
  assert.deepEqual(await parseSentMail(text, senderAddresses("me@example.test")), []);
  assert.equal((await parseSentMail(text, senderAddresses("other@example.test")))[0].content, "A message from Other.");
});

test("strips forwarded threads and mobile signatures without dropping inline answers", () => {
  for (const marker of ["---------- Forwarded message ---------", "Begin forwarded message:", "-----Original Message-----",
    "From: Other\nSent: Thursday\nTo: Me\nSubject: Meeting"]) {
    assert.equal(stripSentBody(`My note.\n\n${marker}\nOther people's words.`), "My note.");
  }
  for (const signature of ["Sent from my iPhone", "Sent from my iPad", "Sent from Outlook for iOS",
    "Sent from Outlook for Android", "Sent from Proton Mail", "Sent from Mail for Windows", "Get Outlook for Android", "-- "]) {
    assert.equal(stripSentBody(`On Thursday, Pat wrote:\n> First question\nMy first answer.\n>> Second question\nMy second answer.\n\n${signature}\nSignature details`),
      "My first answer.\nMy second answer.");
  }
});

test("an authored On line is not part of the reply attribution that follows it", () => {
  for (const attribution of ["On Dec 1, Pat wrote:", "On Dec 1, Pat\nwrote:"]) {
    assert.equal(stripSentBody(`On Tuesday we should ship.\n${attribution}\n> The old plan.\nI can send it.`),
      "On Tuesday we should ship.\nI can send it.");
  }
});

test("HTML mail drops nested quote and signature markup but keeps an inline answer", async () => {
  const source = 'From: me@example.test\nContent-Type: text/html\n\n<div>My note &amp; plan.</div>' +
    '<div class="gmail_quote"><div>Someone else wrote</div><blockquote>Old thread</blockquote></div>' +
    '<p>My inline answer.</p><div class="gmail_signature">Signature</div>';
  const { messages } = await inspectSentMail(source, senderAddresses("me@example.test"));
  assert.equal(messages[0].content, "My note & plan.\n\nMy inline answer.");
});

test("mail preserves replies below a blockquote and prefers the plain-text alternative", async () => {
  const html = "<p>On Dec 1, Pat wrote:</p><blockquote><p>Old question.</p></blockquote><p>HTML reply.</p>";
  const headers = "From: me@example.test\nContent-Type: ";
  const multipart = headers + 'multipart/alternative; boundary="reply"\n\n' +
    "--reply\nContent-Type: text/plain\n\nOn Dec 1, Pat wrote:\n> Old question.\nPlain reply.\n" +
    "--reply\nContent-Type: text/html\n\n" + html + "\n--reply--";
  const addresses = senderAddresses("me@example.test");
  assert.equal((await inspectSentMail(multipart, addresses)).messages[0]?.content, "Plain reply.");
  assert.equal((await inspectSentMail(headers + "text/html\n\n" + html, addresses)).messages[0]?.content, "HTML reply.");
});

test("mail review reports attribution and exclusions and selects recent substantive samples", async () => {
  const first = "I will bring the notes and put the new agenda next to the door.";
  const second = "The room opens early so I will set out chairs before the meeting begins.";
  const message = (from, day, content) =>
    `From ${from} 2026-01-01\nFrom: Writer <${from}>\nDate: ${day} Jan 2026 12:00:00 +0000\n\n${content}\n`;
  const source = [
    message("me@example.test", 1, first),
    message("alias@example.test", 4, second),
    message("me@example.test", 6, "Thanks!"),
    message("other@example.test", 5, "Not written by me."),
    message("alias@example.test", 3, first),
    message("alias@example.test", 6, "> Only the earlier sender's words."),
    message("me@example.test", 6, "Already saved."),
  ].join("");
  const review = await inspectSentMail(source, senderAddresses("ME@example.test; alias@example.test"),
    { limit: 2, existing: new Set(["Already saved."]) });
  assert.deepEqual(review.counts, { total: 7, included: 2, skippedSender: 1, skippedEmpty: 1, duplicates: 2 });
  assert.deepEqual(review.messages.map(({ content, from, sourceDate }) => [content, from, sourceDate]), [
    [second, "alias@example.test", Date.UTC(2026, 0, 4, 12)],
    [first, "alias@example.test", Date.UTC(2026, 0, 3, 12)],
  ]);
  assert.deepEqual(review.detectedSenders, ["alias@example.test", "me@example.test", "other@example.test"]);
  const unmatched = await inspectSentMail(source, new Set());
  assert.deepEqual(unmatched.messages, []);
  assert.equal(unmatched.counts.skippedSender, 7);
  assert.deepEqual(unmatched.detectedSenders, review.detectedSenders);
  assert.deepEqual(await inspectSentMail("", new Set()), {
    messages: [], counts: { total: 0, included: 0, skippedSender: 0, skippedEmpty: 0, duplicates: 0 }, detectedSenders: [],
  });
});

test("duplicate mail keeps its newest dated copy in either export order", async () => {
  const from = "me@example.test";
  const duplicate = (name, date) =>
    `From ${from} 2026-01-01\nFrom: ${from}\nSubject: ${name}\n${date ? `Date: ${date} Jan 2026 12:00:00 +0000\n` : ""}\nThe same authored text.\n`;
  const messages = [duplicate("Newer", 20), duplicate("Older", 10), duplicate("Undated")];
  for (const source of [messages.join(""), messages.reverse().join("")]) {
    const review = await inspectSentMail(source, senderAddresses(from));
    assert.deepEqual(review.messages.map(({ name, sourceDate }) => [name, sourceDate]), [["Newer", Date.UTC(2026, 0, 20, 12)]]);
    assert.deepEqual(review.counts, { total: 3, included: 1, skippedSender: 0, skippedEmpty: 0, duplicates: 2 });
  }
});

test("URL article extraction includes nested quote and list prose exactly once", () => {
  const block = (tag, textContent, parent) => ({
    nodeType: 1, textContent, childNodes: [{ nodeType: 3, textContent }],
    matches: (selector) => selector.split(", ").includes(tag),
    parentElement: { closest: (selector) => selector === "li, blockquote" ? parent : null },
  });
  const quote = block("blockquote", "The customer said yes.Then she called back.");
  quote.childNodes = [block("p", "The customer said yes.", quote),
    { nodeType: 8, textContent: "Editorial comment, not prose." },
    block("p", "Then she called back.", quote)];
  const list = block("li", "First item.More detail.");
  const detail = block("p", "More detail.", list);
  detail.childNodes.unshift({ nodeType: 8, textContent: "CMS marker" });
  list.childNodes = [block("p", "First item.", list), detail];
  const outside = {};
  const blocks = [block("p", "Intro.", outside), quote, ...quote.childNodes.filter((node) => node.nodeType === 1), list,
    ...list.childNodes, block("p", "Conclusion.")];
  const article = {
    querySelectorAll: () => blocks,
    contains: (node) => blocks.includes(node),
  };
  assert.equal(articleContent(article), "Intro.\n\nThe customer said yes.\n\nThen she called back.\n\nFirst item.\n\nMore detail.\n\nConclusion.");
});

test("Markdown quoting an author does not get treated as email", () => {
  const text = "# Article\n\nOn her blog, Dana wrote:\n\n> A quote worth retaining.";
  for (const article of [text, text.replace("# Article\n\n", "")]) {
    assert.equal(detectFormat(article), "blog");
    assert.equal(sampleImportContent(article, detectFormat(article)), article);
  }
});

test("strong email cues beat fenced code while standalone fenced code remains blog", () => {
  const code = "```js\nconst value = 42;\n```";
  const samples = [
    [`Hi Pat,\n\n${code}\n\n> Old email`, `Hi Pat,\n\n${code}`],
    [`${code}\n\nOn Dec 1, 2026, Pat wrote:\n> Old email`, code],
    [`${code}\n\nFrom: Pat\nSent: Friday\nTo: Me\nSubject: Code\n\nOld email`, code],
  ];
  for (const [email, body] of samples) {
    assert.equal(detectFormat(email), "email");
    assert.equal(sampleImportContent(email, detectFormat(email)), body);
  }
  assert.equal(detectFormat(code), "blog");
});

test("recognizes dated reply attributions without a year", () => {
  for (const attribution of ["On Dec 1, Pat wrote:", "On Dec. 1, Pat wrote:", "On Monday at 8:30, Pat wrote:"]) {
    const text = `Friday works.\n\n${attribution}\n> Old email`;
    assert.equal(detectFormat(text), "email");
    assert.equal(sampleImportContent(text, detectFormat(text)), "Friday works.");
  }
});

test("mail headers inside fenced Markdown examples do not make the article an email", () => {
  for (const fence of ["```", "~~~~"]) {
    const article = `Here is an example:\n\n${fence}text\nFrom: Pat\nSent: Thursday\nTo: Me\nSubject: Code\n${fence}\n\nEnd of article.`;
    assert.equal(detectFormat(article), "blog");
    assert.equal(sampleImportContent(article, detectFormat(article)), article);
    assert.equal(detectFormat(`Hi Pat,\n\n${article}`), "email");
    assert.equal(detectFormat(`${article}\n\nOn Dec 1, Pat wrote:\n> Old email`), "email");
  }
});

test("a leading reply or forward subject can precede the greeting", () => {
  for (const subject of ["Re: Meeting", "Fwd: Meeting"]) {
    const body = `${subject}\n\nHi Pat,\n\nFriday works.`;
    const paste = `${body}\n\n> Old email`;
    assert.equal(detectFormat(paste), "email");
    assert.equal(sampleImportContent(paste, detectFormat(paste)), body);
  }
});

test("URL article extraction skips embedded script and style nodes", () => {
  const node = (tag, childNodes, parent = null) => ({
    nodeType: 1,
    childNodes,
    matches: (selector) => selector.split(", ").includes(tag),
    parentElement: { closest: (selector) => selector === "li, blockquote" ? parent : null },
  });
  const paragraph = node("p", [
    { nodeType: 3, textContent: "Real prose." },
    node("script", [{ nodeType: 3, textContent: "window.track('x');" }]),
    node("style", [{ nodeType: 3, textContent: ".ad { display: none; }" }]),
  ]);
  const article = { querySelectorAll: () => [paragraph], contains: (el) => el === paragraph };
  assert.equal(articleContent(article), "Real prose.");
});

test("reimport compares cleaned email bodies against old samples with quotes and signatures", () => {
  const content = "Friday works.\n\n> Is Friday okay?\n\n-- \nPat";
  const incoming = sampleImportContent(content, "email");
  assert.equal(incoming, "Friday works.");
  assert.ok(existingEmailBodies([{ content, format: "email" }]).has(incoming));
  assert.ok(existingEmailBodies([{ content, kind: "sent" }]).has(incoming));
  assert.ok(!existingEmailBodies([{ content, format: "blog" }]).has(incoming));
});
