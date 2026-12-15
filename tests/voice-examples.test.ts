import assert from "node:assert/strict";
import { test } from "node:test";

import { voiceExamples } from "../app/voice/_lib/voicePipeline.mjs";

test("voice examples never leave half an emoji at either clipping boundary", () => {
  const head = "a".repeat(19);
  const tail = "z".repeat(159);
  const content = `${head}😀${"x".repeat(50)}🚀${tail}`;

  assert.deepEqual(voiceExamples([{ content }], 1, 200), [`${head}\n[…]\n${tail}`]);
});
