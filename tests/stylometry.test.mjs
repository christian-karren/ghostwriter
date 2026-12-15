import assert from "node:assert/strict";
import { test } from "node:test";
import { features, styleDistance } from "../eval/stylometry.mjs";

test("stylometric distances are zero for identical writing and symmetric for different writing", () => {
  const first = "It is what it is. Is it not?";
  const second = "Could we try, instead, to be just a little more specific?";
  assert.equal(features(first).sentenceLength, 4);
  assert.deepEqual(styleDistance(first, first), { sentence: 0, punctuation: 0, functionWords: 0 });
  const distance = styleDistance(first, second);
  assert.deepEqual(distance, styleDistance(second, first));
  assert.ok(Object.values(distance).every((value) => value > 0));
});
