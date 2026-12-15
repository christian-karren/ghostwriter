import test from "node:test";
import assert from "node:assert/strict";
import { comparisonPrompt, expandHoldout, pairedFooling } from "../eval/style-comparison.mjs";
import { measureStyle } from "../app/voice/_lib/styleSpec.mjs";

test("retrieval plus spec keeps the entire baseline prompt; spec-only drops the examples", () => {
  const options = { format: "blog", query: "cloud", core: "Core clue", formatProfile: "Format clue",
    samples: [{ content: "A distinctive example about the cloud." }] };
  const spec = { version: 1, targets: measureStyle([]), rules: [{ instruction: "Use survey evidence." }], avoid: [] };
  const baseline = comparisonPrompt(options, "retrieval", spec);
  assert.match(baseline, /A distinctive example about the cloud/);
  assert.ok(comparisonPrompt(options, "retrieval+spec", spec).startsWith(baseline + "\n\nFormat style spec:"));
  const only = comparisonPrompt(options, "spec-only", spec);
  assert.match(only, /Use survey evidence/);
  assert.doesNotMatch(only, /distinctive example|Core clue|Format clue/);
});

test("holdout expansion adds 11 distinct passages and rejects passages quoted in training", () => {
  const readArticle = (slug) => ({ source: slug, format: "blog",
    content: Array.from({ length: 50 }, (_, i) => `Passage ${i} from ${slug}.`).join("\n\n") });
  const manifest = { cases: [], samples: [] };
  const holdout = expandHoldout(manifest, readArticle);
  assert.equal(holdout.length, 11);
  assert.equal(new Set(holdout.map((item) => item.id)).size, 11);
  assert.ok(holdout.every((item) => item.fresh));
  assert.throws(() => expandHoldout({ ...manifest, samples: [{ content: holdout[0].real }] }, readArticle),
    /Overlapping excerpts/);
});

test("two wins from one article count as one independent sign flip", () => {
  const win = (source) => ({ source, candidate: true, baseline: false });
  assert.deepEqual(pairedFooling([win("a"), win("a"), win("b")]),
    { wins: 3, losses: 0, ties: 0, articles: 2, p: .5 });
});
