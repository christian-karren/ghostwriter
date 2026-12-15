import assert from "node:assert/strict";
import test from "node:test";
import { profileHref, profileIds, profileName } from "../app/voice/_lib/profileLibrary.mjs";

test("the profile library contains My voice and only authors with saved sources", () => {
  assert.deepEqual(profileIds([]), ["self"]);
  assert.deepEqual(profileIds([
    {}, { voiceId: "self" }, { voiceId: "author:竹" }, { voiceId: "author:竹" },
  ]), ["self", "author:竹"]);
  assert.equal(profileName("author:ann-example"), "Ann Example");
  assert.equal(new URL(profileHref("author:竹"), "http://localhost").searchParams.get("voice"), "author:竹");
  assert.equal(profileHref("self", "voice"), "/voice/profiles?voice=self&tab=voice");
});
