import assert from "node:assert/strict";
import { test } from "node:test";

import { createCorrectionQueue } from "../app/voice/_lib/correctionQueue.mjs";

test("concurrent corrections append once per id and survive a digest failure", async () => {
  const corrections = [];
  const events = [];
  const storage = {
    read: async () => ({ corrections }),
    create: async (id) => {
      events.push(`create:${id}`);
      return { id };
    },
    append: async (correction) => {
      corrections.push(correction);
      return correction;
    },
    updateDigest: async ({ id }) => {
      events.push(`digest:${corrections.map((correction) => correction.id).join(",")}`);
      if (id === "first") throw new Error("Digest unavailable");
    },
  };
  const record = createCorrectionQueue(storage);
  const [first, duplicate, second] = await Promise.all([
    record({ id: "first" }), record({ id: "first" }), record({ id: "second" }),
  ]);
  assert.deepEqual(first, { correction: { id: "first" }, digestError: "Digest unavailable" });
  assert.deepEqual(duplicate, { correction: first.correction });
  assert.deepEqual(second, { correction: { id: "second" } });
  assert.deepEqual(await createCorrectionQueue(storage)({ id: "first" }), duplicate);
  assert.deepEqual(events, ["create:first", "digest:first", "create:second", "digest:first,second"]);
});
