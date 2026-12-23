import assert from "node:assert/strict";
import test from "node:test";
import { draftVoiceOptions, profileDraftFormat, profileHref, profileIds, profileName, readinessSummary } from "../app/voice/_lib/profileLibrary.mjs";

test("the profile library contains My voice and only authors with saved sources", () => {
  assert.deepEqual(profileIds([]), ["self"]);
  assert.deepEqual(profileIds([
    {}, { voiceId: "self" }, { voiceId: "author:竹" }, { voiceId: "author:竹" },
  ]), ["self", "author:竹"]);
  assert.equal(profileName("author:ann-example"), "Ann Example");
  assert.equal(new URL(profileHref("author:竹"), "http://localhost").searchParams.get("voice"), "author:竹");
  assert.equal(profileHref("self", "voice"), "/voice/profiles?voice=self&tab=voice");
});

test("profile drafts default to a format with sources and prefer email", () => {
  assert.equal(profileDraftFormat([{ format: "blog" }]), "blog");
  assert.equal(profileDraftFormat([{ format: "tweet" }]), "tweet");
  assert.equal(profileDraftFormat([{ format: "blog" }, { kind: "sent" }]), "email");
  assert.equal(profileDraftFormat([{ kind: "liked" }]), "email");
  assert.equal(profileDraftFormat([]), "email");
});

test("readiness counts saved sources by format without requiring a profile", () => {
  assert.equal(readinessSummary([]), "No writing samples yet");
  assert.equal(readinessSummary(Array(4).fill({ format: "email" })), "Ready with 4 emails");
  assert.equal(readinessSummary([{ format: "blog" }, { kind: "sent" }, { format: "email" }]), "Ready with 2 emails, 1 blog post");
  assert.equal(readinessSummary([{ kind: "own" }]), "Ready with 1 writing sample");
});

test("the voice selector keeps an author draft's scope after its last source is deleted", () => {
  const voiceId = "author:ann-example";
  assert.deepEqual(draftVoiceOptions([{ voiceId }], voiceId).at(-1), { id: voiceId, name: "Ann Example" });
  assert.deepEqual(draftVoiceOptions([], voiceId), [
    { id: "self", name: "My voice" }, { id: voiceId, name: "Ann Example (no sources)" },
  ]);
  assert.deepEqual(draftVoiceOptions([], "self"), [{ id: "self", name: "My voice" }]);
});
