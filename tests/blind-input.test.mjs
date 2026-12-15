import assert from "node:assert/strict";
import test from "node:test";
import { blindDraftInput } from "../app/voice/_lib/blind.mjs";

test("blind email replies use the incoming message as context and keep the real reply held out", () => {
  const incoming = "Can you meet on Friday?";
  const original = "Friday works for me.";
  const input = blindDraftInput("email", incoming, original);
  assert.match(input.request, /Write an email reply/);
  assert.equal(input.context, incoming);
  assert.equal(input.heldOut, original);
  assert.ok(!input.request.includes(original));
});

test("tweet and blog blind tests keep the writing brief as the request", () => {
  for (const format of ["tweet", "blog"]) {
    assert.deepEqual(blindDraftInput(format, "Write about Friday", "An original"), {
      request: "Write about Friday", heldOut: "An original",
    });
  }
});
