import assert from "node:assert/strict";
import { test } from "node:test";

import { createCorrectionQueue } from "../app/voice/_lib/correctionQueue.mjs";
import { skipSourceLedCorrections } from "../app/voice/_lib/correctionMemory.mjs";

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

test("recording an author correction retains no text or storage and remains idempotent", async (t) => {
  const extract = t.mock.fn(async () => ["Make requests concrete."]);
  const corrections = [];
  const read = t.mock.fn(async () => ({ corrections }));
  const record = skipSourceLedCorrections(createCorrectionQueue({
    read,
    create: async (id, { voiceId }) => ({ id, voiceId, lessons: await extract() }),
    append: async (correction) => { corrections.push(correction); return correction; },
    updateDigest: async () => {},
  }));
  const options = { id: "author-edit", voiceId: "author:other", request: "Request", draft: "Before", rewrite: "After", note: "Note" };
  const result = await record(options);
  assert.deepEqual(result.correction.lessons, []);
  assert.equal(result.correction.id, options.id);
  assert.equal(result.correction.draft + result.correction.rewrite + result.correction.request + result.correction.note, "");
  assert.deepEqual(await record({ ...options, draft: "Different retry" }), result);
  assert.equal(corrections.length, 0);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(extract.mock.callCount(), 0);
  assert.deepEqual((await record({ id: "personal-edit", voiceId: "self" })).correction.lessons, ["Make requests concrete."]);
  assert.equal(extract.mock.callCount(), 1);
});
