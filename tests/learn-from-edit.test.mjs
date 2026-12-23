import assert from "node:assert/strict";
import test from "node:test";
import { hasEditableChange, proposeEditPreference, shouldLearnFromEdit } from "../app/voice/_lib/learnFromEdit.mjs";

const setup = "The bookstore used to rely on weekend visitors from the market.";
const argument = "A mailing list brings those same readers back throughout the week.";
const join = (...paragraphs) => paragraphs.join("\n\n");

test("learns from a substantial paragraph move without any words changing", () => {
  assert.equal(shouldLearnFromEdit(join(setup, argument), join(argument, setup)), true);
});

test("no-op edits and moving a short sign-off do not trigger learning", () => {
  const draft = join(setup, argument, "Thanks.");
  assert.equal(shouldLearnFromEdit(draft, draft), false);
  assert.equal(shouldLearnFromEdit(draft, draft.replaceAll("\n", "\r\n")), false);
  assert.equal(shouldLearnFromEdit(draft, draft.replace("weekend", "Saturday")), false);
  assert.equal(shouldLearnFromEdit(draft, join("Thanks.", setup, argument)), false);
  assert.equal(shouldLearnFromEdit(draft, join(setup, "Instead the store now hosts weekly reading groups.")), true);
});

test("proposes a direct opening when a small email pleasantry is removed", () => {
  const body = join("Hi Sam,", setup, argument);
  const draft = join("Hi Sam,", "I hope this finds you well.", setup, argument);
  const proposal = proposeEditPreference(draft, body, "email");
  assert.match(proposal.summary, /removed the opening pleasantry/);
  assert.match(proposal.rule, /Start future emails with the request/);
  assert.equal(proposal.before, "I hope this finds you well.");
  assert.equal(proposal.after, "");
});

test("proposes specific rules for removing or changing an email sign-off", () => {
  const draft = join(setup, argument, "Best,\nSam");
  const removed = proposeEditPreference(draft, join(setup, argument, "Sam"), "email");
  assert.match(removed.rule, /Avoid signing off with “Best,”/);
  assert.equal(removed.before, "Best,");
  assert.equal(removed.after, "");
  const changed = proposeEditPreference(draft, draft.replace("Best,", "Warmly,"), "email");
  assert.match(changed.rule, /Sign off with “Warmly,”/);
  assert.equal(changed.after, "Warmly,");
});

test("adding signature lines does not look like removing the sign-off", () => {
  const draft = join(setup, argument, "Best,\r\nSam");
  const final = `${draft}\r\nEditor\r\nBookstore Group\r\nSeattle`;
  const proposal = proposeEditPreference(draft, final, "email");
  assert.equal(proposal.summary, "You added some wording.");
  assert.equal(proposal.after, "Editor Bookstore Group Seattle");
  assert.equal(proposeEditPreference(final, final.replace("Best,", "Warmly,"), "email").summary, "You changed the email sign-off.");
});

test("proposes both a one-word edit and a substantial revision, but not whitespace or empty edits", () => {
  const draft = join(setup, argument);
  const small = proposeEditPreference(draft, draft.replace("weekend", "Saturday"), "blog");
  assert.equal(small.before, "weekend");
  assert.equal(small.after, "Saturday");
  assert.match(small.rule, /Prefer “Saturday” to “weekend”/);
  assert.match(proposeEditPreference(draft, join(argument, setup), "blog").summary, /reordered paragraphs/);
  for (const [before, after] of [[draft, draft], [draft, ` ${draft.replaceAll("\n", "\r\n").replace("used to", "used  to")}  `], [draft, ""], ["   ", draft]]) {
    assert.equal(hasEditableChange(before, after), false);
    assert.equal(proposeEditPreference(before, after, "email"), null);
  }
});

test("a paragraph reorder leaves the rule to the writer in either direction", () => {
  for (const [first, second] of [[setup, argument], [argument, setup], ["Main point.", "Background."]]) {
    assert.deepEqual(proposeEditPreference(join(first, second), join(second, first), "blog"), {
      summary: "You reordered paragraphs.",
      rule: "",
      before: `${first} ${second}`,
      after: `${second} ${first}`,
    });
  }
});

test("larger edits offer a standalone rule for shorter drafts, or leave it blank", () => {
  const draft = join(setup, argument);
  assert.equal(proposeEditPreference(draft, argument, "blog").rule, "Keep similar drafts more concise and cut extra setup.");
  const unrelated = "Staff at the library now host two regular events for young readers and one for parents visiting after school.";
  assert.equal(proposeEditPreference(draft, unrelated, "blog").rule, "");
});
