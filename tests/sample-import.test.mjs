import assert from "node:assert/strict";
import test from "node:test";
import { authorSlug } from "../app/voice/_lib/sampleImport.mjs";

test("author voice slugs preserve non-Latin names and existing Latin normalization", () => {
  assert.equal(authorSlug("  宮崎 駿  "), "宮崎-駿");
  assert.equal(authorSlug("नंदिनी"), "नंदिनी");
  assert.equal(authorSlug("Élodie Durand"), "elodie-durand");
  assert.equal(authorSlug("???"), "");
});
