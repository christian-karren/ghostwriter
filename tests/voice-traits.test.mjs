import test from "node:test";
import assert from "node:assert/strict";
import { voiceTraits } from "../app/voice/_lib/voiceTraits.mjs";

test("learned voice renders as a few short lines without Markdown or evidence blocks", () => {
  const raw = `## Email moves

**1. Concrete opener → ask**
*Evidence:* "Quick one about Friday" appears in several samples and sets up the request.
- **When to use:** short requests.
- Uses \`contractions\` and _short_ paragraphs.

---
${"word ".repeat(40)}`;
  const traits = voiceTraits(raw);
  assert.deepEqual(traits.slice(0, 2), ["Concrete opener → ask", "Uses contractions and short paragraphs"]);
  assert.equal(traits.length, 3);
  assert.ok(traits.every((line) => line.split(" ").length <= 12 && !/[*_`#]|Evidence/.test(line)), traits.join("\n"));
  assert.equal(voiceTraits("One.\nTwo.\nThree.\nFour.\nFive.\nSix.").length, 5);
  assert.deepEqual(voiceTraits(""), []);
});
