import assert from "node:assert/strict";
import test from "node:test";
import { shouldLearnFromEdit } from "../app/voice/_lib/learnFromEdit.mjs";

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
