import assert from "node:assert/strict";
import test from "node:test";
import { authorSlug, detectFormat, sampleImportContent } from "../app/voice/_lib/sampleImport.mjs";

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
