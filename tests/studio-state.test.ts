import assert from "node:assert/strict";
import test from "node:test";
import { draftingGuidance } from "../app/voice/_lib/correctionMemory.mjs";
import { createConfirmedPreferenceSaver } from "../app/voice/_lib/correctionQueue.mjs";
import { acceptSuggestion, cancelDraftSubmission, conversationTitle, createOrResumeDraft, discardSuggestion, dismissLearningJob, emptyStudio, exportName, finishDraft, isConversation, newDraft, parseStudio, proposeEditForDraft, purgeLearningJob, removeDraft, searchUnsentBriefs, STUDIO_STARTERS, submitDraft, suggestionText, titleFrom, unsentBriefTitle, withStarter } from "../app/voice/_lib/studioState.ts";
import { createStudioStorage } from "../app/voice/_lib/studioStorage.ts";
import type { Correction } from "../app/voice/_lib/types";

test("New draft recovers unsent notes and attachments without exposing placeholder rows", () => {
  let state = emptyStudio();
  const pending = state.drafts[0];
  pending.composer = "Notes I haven't sent";
  pending.context = [{ id: "note", name: "note.txt", text: "Keep this" }];
  state = createOrResumeDraft(state);
  assert.equal(state.activeId, pending.id);
  assert.equal(state.drafts.length, 1);
  const submitted = submitDraft(newDraft(), "An existing conversation");
  const unused = newDraft();
  state = parseStudio(JSON.stringify({ ...state, activeId: submitted.id, drafts: [submitted, unused, pending] }));
  const recovered = createOrResumeDraft(state);
  assert.equal(recovered.activeId, pending.id);
  assert.deepEqual(recovered.drafts.find((draft) => draft.id === pending.id), pending);
  assert.equal(isConversation(pending), false);
  state = { ...recovered, drafts: [submitted] };
  const fresh = createOrResumeDraft(state);
  assert.notEqual(fresh.activeId, submitted.id);
  assert.equal(fresh.drafts.length, 2);
});

test("unsubmitted notes and attachments stay saved without creating library conversations", () => {
  const state = emptyStudio();
  state.drafts[0].composer = "Notes for an email";
  state.drafts[0].context = [{ id: "notes", name: "notes.md", text: "Meeting notes" }];
  const restored = parseStudio(JSON.stringify(state));
  assert.deepEqual(restored, state);
  assert.equal(isConversation(restored.drafts[0]), false);
  assert.equal(isConversation(submitDraft(restored.drafts[0], "  ")), false);
});

test("every saved unsent brief remains recoverable across profiles and reloads", () => {
  const earlier = { ...newDraft(), voiceId: "author:first", composer: "Earlier email\nfor the team", context: [{ id: "source", name: "plan.md", text: "Keep this source" }] };
  const newer = { ...newDraft("blog"), voiceId: "author:second", composer: "Newer article notes" };
  const attached = { ...newDraft(), context: [{ id: "file", name: "meeting.txt", text: "Attachment-only brief" }] };
  const blank = { ...newDraft(), composer: " \n " };
  const submitted = submitDraft(newDraft(), "An existing conversation");
  const state = parseStudio(JSON.stringify({ version: 1, activeId: newer.id, drafts: [newer, blank, submitted, earlier, attached], jobs: [] }));
  assert.equal(createOrResumeDraft(state).activeId, newer.id);
  const recoverable = state.drafts.filter((draft) => unsentBriefTitle(draft) !== null);
  assert.deepEqual(recoverable.map((draft) => draft.id), [newer.id, earlier.id, attached.id]);
  assert.deepEqual(recoverable[1], earlier);
  assert.deepEqual(recoverable[2], attached);
  assert.equal(unsentBriefTitle(earlier), "Earlier email for the team");
  assert.equal(unsentBriefTitle(attached), "meeting.txt");
  assert.ok(recoverable.every((draft) => !isConversation(draft)));
  assert.equal(unsentBriefTitle(blank), null);
});

test("submitting a recovered brief moves it out of unsent notes into conversations", () => {
  const brief = { ...newDraft(), composer: "Write the launch email" };
  const submitted = submitDraft(brief, brief.composer);
  assert.equal(unsentBriefTitle(submitted), null);
  assert.equal(isConversation(submitted), true);
  assert.equal(conversationTitle(submitted), brief.composer);
});

test("unsent-note search includes full text without changing the preview", () => {
  const preview = "a".repeat(65);
  const brief = { ...newDraft(), composer: preview + "\nA launch checklist" };
  const attachment = { ...newDraft(), context: [{ id: "attachment", name: "Agenda.md", text: "Notes" }] };
  const drafts = [newDraft(), brief, attachment, submitDraft(brief, brief.composer)];
  assert.deepEqual(searchUnsentBriefs(drafts, "LaUnCh ChEcKlIsT"), [{ draft: brief, title: preview }]);
  assert.deepEqual(searchUnsentBriefs(drafts, "agenda"), [{ draft: attachment, title: "Agenda.md" }]);
  assert.deepEqual(searchUnsentBriefs(drafts, "").map(({ draft }) => draft), [brief, attachment]);
  assert.deepEqual(searchUnsentBriefs(drafts, "missing"), []);
});

test("canceling the first submission restores the brief so New can resume it after reload", () => {
  const state = emptyStudio();
  const brief = { ...state.drafts[0], composer: "Write the launch email",
    context: [{ id: "notes", name: "notes.md", text: "Keep this" }] };
  const pending = submitDraft(brief, brief.composer);
  assert.equal(conversationTitle(pending), brief.composer);
  assert.equal(isConversation(pending), true);
  const canceled = cancelDraftSubmission(pending, brief);
  const reloaded = parseStudio(JSON.stringify({ ...state, drafts: [newDraft(), canceled] }));
  assert.equal(createOrResumeDraft(reloaded).activeId, brief.id);
  assert.deepEqual(searchUnsentBriefs(reloaded.drafts, ""), [{ draft: canceled, title: brief.composer }]);
  assert.deepEqual(canceled, { ...brief, updatedAt: pending.updatedAt });
  assert.equal(conversationTitle(submitDraft(canceled, canceled.composer)), brief.composer);
});

test("canceling a retry or revision does not turn an existing conversation into an unsent brief", () => {
  const brief = { ...newDraft(), composer: "Write an email" };
  const failed = submitDraft(brief, brief.composer);
  const retry = submitDraft(failed, "Try again");
  const generated = { ...failed, canvas: "Keep this writing" };
  const revision = submitDraft(generated, "Tighten");
  assert.equal(cancelDraftSubmission(retry, failed), retry);
  assert.equal(cancelDraftSubmission(revision, generated), revision);
  assert.equal(cancelDraftSubmission(generated, brief), generated);
  assert.equal(cancelDraftSubmission(brief, brief), brief);
  for (const draft of [retry, revision]) {
    assert.notEqual(createOrResumeDraft({ ...emptyStudio(), drafts: [draft] }).activeId, draft.id);
  }
});

test("submission names a conversation before a response and persists across failure/reload/retry", () => {
  const state = emptyStudio();
  const draft = submitDraft(state.drafts[0], "  Write an email\nabout tomorrow's meeting  ");
  assert.equal(isConversation(draft), true);
  assert.equal(draft.canvas, "");
  assert.deepEqual(draft.turns, []);
  assert.equal(conversationTitle(draft), "Write an email about tomorrow's meeting");
  const restored = parseStudio(JSON.stringify({ ...state, drafts: [draft] })).drafts[0];
  const retried = submitDraft(restored, "Try a warmer version");
  assert.equal(retried.submittedAt, draft.submittedAt);
  assert.equal(conversationTitle(retried), conversationTitle(draft));
});

test("legacy generated and manual drafts remain discoverable without placeholder titles", () => {
  const draft = newDraft();
  const generated = { ...draft, turns: [{ role: "user" as const, content: "A note for the team" }] };
  assert.equal(isConversation(generated), true);
  assert.equal(conversationTitle(generated), "A note for the team");
  const manual = { ...draft, canvas: "My saved writing\nwith more text" };
  assert.equal(isConversation(manual), true);
  assert.equal(conversationTitle(manual), "My saved writing with more text");
  assert.equal(conversationTitle({ ...manual, title: "My custom title" }), "My custom title");
});

test("shortened studio titles keep the whole emoji at the title boundary", () => {
  const title = "a".repeat(64) + "😀";
  const prompt = title + " and more";
  const draft = newDraft();
  const submitted = submitDraft(draft, prompt);
  assert.equal(submitted.title, title);
  assert.equal(new TextDecoder().decode(new TextEncoder().encode(submitted.title)), title);
  assert.equal(titleFrom(prompt), title);
  assert.equal(unsentBriefTitle({ ...draft, composer: prompt }), title);
  assert.equal(conversationTitle({ ...draft, canvas: prompt }), title);
  assert.equal(submitDraft(draft, "Broken \ud800 title").title, "Broken \ufffd title");
});

test("existing lone surrogates in a title are repaired on load and before the library is written", async () => {
  const state = emptyStudio();
  const draft = state.drafts[0];
  draft.title = "Keep 😀 \ud800 and \udc00";
  draft.canvas = "Do not change the draft.";
  const other = { ...newDraft(), title: "Another 😀 draft" };
  state.drafts.push(other);
  const expected = { ...state, drafts: [{ ...draft, title: "Keep 😀 \ufffd and \ufffd" }, other] };
  const raw = JSON.stringify(state);
  assert.deepEqual(parseStudio(raw), expected);
  assert.equal(draft.title, "Keep 😀 \ud800 and \udc00");

  const writes: unknown[] = [];
  const storage = createStudioStorage({
    local: () => ({ getItem: () => null, setItem() {}, removeItem() {} }),
    async native<T>(command: string, args?: Record<string, unknown>) {
      assert.equal(command, "write_studio");
      writes.push(JSON.parse(JSON.stringify(args)));
      return 2 as T;
    },
  });
  assert.equal(await storage.write(state, 1), 2);
  assert.deepEqual(writes, [{ state: expected, expectedRevision: 1 }]);
});

test("deleting a draft frees its stored text and jobs without losing another draft", () => {
  let state = emptyStudio();
  const old = state.drafts[0];
  old.baseline = "Generated text";
  old.canvas = "My final edited writing";
  state = finishDraft(state, old.id, () => true);
  const keep = { ...newDraft(), canvas: "The unsaved text I need to keep" };
  state.drafts.push(keep);
  const after = removeDraft(state, old.id);
  assert.equal(after.activeId, keep.id);
  assert.deepEqual(after.drafts, [keep]);
  assert.deepEqual(after.jobs, []);
  assert.deepEqual(parseStudio(JSON.stringify(after)), after);
});

test("deleting the last draft leaves a valid empty studio", () => {
  const state = emptyStudio();
  const after = removeDraft(state, state.activeId);
  assert.equal(after.drafts.length, 1);
  assert.notEqual(after.activeId, state.activeId);
  assert.equal(after.drafts[0].canvas, "");
  assert.deepEqual(parseStudio(JSON.stringify(after)), after);
});

test("starters keep typed context and select matching voice evidence format", () => {
  const draft = emptyStudio().drafts[0];
  const notes = "  Launch tomorrow.\nPlease mention the new search.\n";
  const post = withStarter({ ...draft, composer: notes }, "tweet", "Make a short post");
  assert.equal(post.composer, `Make a short post:\n\n${notes}`);
  assert.equal(post.format, "tweet");
  const blog = withStarter(draft, "blog", "Find the story");
  assert.equal(blog.composer, "Find the story:\n\n");
  assert.equal(blog.format, "blog");
});

test("switching starters replaces the previous instruction but keeps notes", () => {
  const draft = { ...emptyStudio().drafts[0], composer: "Launch tomorrow.\nNo jargon, please." };
  const [email, post] = STUDIO_STARTERS;
  const first = withStarter(draft, email.format, email.instruction);
  const second = withStarter(first, post.format, post.instruction);
  assert.equal(second.composer, `${post.instruction}:\n\n${draft.composer}`);
  assert.equal(second.format, "tweet");
  assert.equal(withStarter(second, post.format, post.instruction).composer, second.composer);
});

test("author drafts stay source-led instead of learning personal edits", () => {
  const state = emptyStudio();
  Object.assign(state.drafts[0], { voiceId: "author:ben-thompson", baseline: "Generated draft.", canvas: "My own rewritten opinion." });
  const done = finishDraft(state, state.activeId, () => true, true);
  assert.equal(done.drafts[0].done, true);
  assert.deepEqual(done.jobs, []);
});

test("selection revision preserves all text outside the exact selected span", () => {
  const base = "My opening. This part is wordy. My closing.";
  const start = base.indexOf("This");
  const end = base.indexOf(" My closing");
  assert.equal(suggestionText({ base, text: "Tighter.", instruction: "tighten", selection: { start, end } }), "My opening. Tighter. My closing.");
});

test("agent suggestions cannot overwrite edits made while the request was running", () => {
  const state = emptyStudio();
  const draft = { ...state.drafts[0], canvas: "My newest manual edit", baseline: "First AI draft",
    suggestion: { base: "Earlier text", text: "Agent revision", instruction: "revise" } };
  assert.throws(() => acceptSuggestion(draft), /draft changed/);
  assert.equal(draft.canvas, "My newest manual edit");
});

test("keeping the draft drops only the rejected exchange from future history", () => {
  const accepted = [
    { role: "user" as const, content: "Write an email" },
    { role: "assistant" as const, content: "Original draft" },
  ];
  const draft = { ...newDraft(), canvas: "My manual edits", baseline: "Original draft",
    turns: [...accepted, { role: "user" as const, content: "Make it scary" }, { role: "assistant" as const, content: "Scary draft" }],
    suggestion: { base: "Original draft", text: "Scary draft", instruction: "Make it scary" } };
  const kept = discardSuggestion(draft);
  assert.deepEqual(kept.turns, accepted);
  assert.equal(kept.canvas, draft.canvas);
  assert.equal(kept.baseline, draft.baseline);
  assert.equal(kept.suggestion, undefined);
  assert.deepEqual(acceptSuggestion({ ...draft, canvas: draft.suggestion.base }).turns, draft.turns);
});

test("selection revisions retain word and paragraph boundaries from the selected text", () => {
  assert.equal(suggestionText({ base: "One. Wordy. Next.", text: "Tight.", instruction: "tighten", selection: { start: 5, end: 12 } }), "One. Tight. Next.");
  assert.equal(suggestionText({ base: "One.\n\nWordy.\n\nNext.", text: "Tight.", instruction: "tighten", selection: { start: 5, end: 14 } }), "One.\n\nTight.\n\nNext.");
});

test("finish learns manual edits made before and after an agent revision, not the agent's own rewrite", () => {
  let state = emptyStudio();
  const draft = { ...state.drafts[0], canvas: "My first edit", baseline: "The first AI draft",
    suggestion: { base: "My first edit", text: "The second AI draft", instruction: "revise" } };
  const revised = acceptSuggestion(draft);
  state = { ...state, drafts: [{ ...revised, canvas: "My final edit" }] };
  const pairs: [string, string][] = [];
  const finished = finishDraft(state, draft.id, (a, b) => { pairs.push([a, b]); return a !== b; }, true);
  assert.deepEqual(pairs, [["The first AI draft", "My first edit"], ["The second AI draft", "My final edit"]]);
  assert.equal(finished.jobs.length, 2);
  assert.deepEqual(finished.jobs.map((job) => job.status), ["proposed", "proposed"]);
  assert.equal(finished.drafts[0].done, true);
});

test("Copy, Export and Done deduplicate learning across repeated clicks and restarts", () => {
  const state = emptyStudio();
  state.drafts[0].baseline = "AI's text";
  state.drafts[0].canvas = "My more personal version";
  const once = finishDraft(state, state.activeId, () => true);
  const recovered = parseStudio(JSON.stringify(once));
  const twice = finishDraft(recovered, state.activeId, () => true, true);
  assert.equal(twice.jobs.length, 1);
  assert.equal(twice.jobs[0].id, once.jobs[0].id);
});

test("Remember this edit sees manual edits made before accepting a revision", () => {
  const state = emptyStudio();
  const draft = { ...state.drafts[0], canvas: "My edit", baseline: "The first draft",
    suggestion: { base: "My edit", text: "The revised draft", instruction: "revise" } };
  const revised = acceptSuggestion(draft);
  const proposed = proposeEditForDraft({ ...state, drafts: [revised] }, draft.id);
  assert.deepEqual(proposed.jobs.map(({ draft, rewrite }) => [draft, rewrite]), [["The first draft", "My edit"]]);
});

test("minor/no-op edits never enqueue paid learning", () => {
  const state = emptyStudio();
  const finished = finishDraft(state, state.activeId, () => false);
  assert.equal(finished.jobs.length, 0);
});

function editedEmail() {
  const state = emptyStudio();
  state.drafts[0].baseline = "Could you send the plans tomorrow?\n\nBest,\nSam";
  state.drafts[0].canvas = "Could you send the plans tomorrow?\n\nSam";
  return state;
}

test("finishing and manually remembering share a proposal for a small personal edit", () => {
  const state = editedEmail();
  const finished = finishDraft(state, state.activeId, undefined, true);
  const [job] = finished.jobs;
  assert.equal(job.status, "proposed");
  assert.equal(job.before, "Best,");
  assert.equal(job.after, "");
  assert.equal(finished.drafts[0].done, true);
  assert.equal(proposeEditForDraft(finished, state.activeId), finished);
  assert.equal(proposeEditForDraft(state, state.activeId).jobs[0].status, "proposed");
  assert.equal(finishDraft(state, state.activeId, () => false), state);
  assert.equal(proposeEditForDraft(state, "missing"), state);
  state.drafts[0].voiceId = "author:other";
  assert.equal(proposeEditForDraft(state, state.activeId), state);
  assert.deepEqual(finishDraft(state, state.activeId, undefined, true).jobs, []);
});

test("Only this draft removes the proposal and leaves the draft document intact", () => {
  const state = editedEmail();
  const proposed = proposeEditForDraft(state, state.activeId);
  const dismissed = dismissLearningJob(proposed, proposed.jobs[0].id);
  const [draft] = state.drafts;
  assert.deepEqual(dismissed.drafts, [{ ...draft, baseline: draft.canvas }]);
  const recovered = parseStudio(JSON.stringify(dismissed));
  assert.deepEqual(recovered.jobs, []);
  assert.deepEqual(finishDraft(recovered, state.activeId, undefined, true).jobs, []);
  recovered.drafts[0].canvas = "Could you send the plans next week?\n\nSam";
  assert.equal(finishDraft(recovered, state.activeId).jobs[0].draft, draft.canvas);
});

test("purging a past edit consumes only matching segments and leaves a newer edit eligible", () => {
  const state = editedEmail();
  const [draft] = state.drafts;
  const otherEdit = { draft: "Other original", rewrite: "Other revision" };
  draft.segments = [{ draft: draft.baseline, rewrite: draft.canvas }, otherEdit];
  const proposed = finishDraft(state, draft.id);
  const newer = { ...draft, canvas: "Please send the plans next week." };
  const purged = purgeLearningJob({ ...proposed, drafts: [newer] }, proposed.jobs[0].id);
  assert.deepEqual(purged.drafts, [{ ...newer, segments: [otherEdit] }]);
  assert.deepEqual(finishDraft(purged, draft.id).jobs.map(({ rewrite }) => rewrite), [otherEdit.rewrite, newer.canvas]);
});

test("confirmation saves the edited rule only for its scope, and forgetting removes it and a legacy job copy", async () => {
  const draft = editedEmail();
  const proposed = finishDraft(draft, draft.activeId);
  const [job] = proposed.jobs;
  let corrections: Correction[] = [];
  const save = createConfirmedPreferenceSaver({
    read: async () => ({ corrections }),
    append: async (correction) => { corrections.push(correction); return correction; },
  });
  const rule = "Close with my name only.";
  const options = { ...job, draft: job.before ?? "", rewrite: job.after ?? "", rule: ` ${rule} ` };
  const { correction } = await save(options);
  const confirmed = purgeLearningJob(proposed, correction.id);
  assert.deepEqual(confirmed.jobs, []);
  assert.deepEqual(confirmed.drafts, [{ ...draft.drafts[0], baseline: draft.drafts[0].canvas }]);
  assert.equal(correction.draft, "Best,");
  assert.equal(correction.rewrite, "");
  assert.equal(correction.voiceId, "self");
  assert.equal(correction.format, "email");
  assert.deepEqual(correction.lessons, [rule]);
  await save(options);
  assert.equal(corrections.length, 1);
  assert.deepEqual(draftingGuidance({ corrections, digest: "" }, { voiceId: "self", format: "email" }).lessons, [rule]);
  for (const [voiceId, format] of [["self", "tweet"], ["self", "blog"], ["author:other", "email"]]) {
    assert.deepEqual(draftingGuidance({ corrections, digest: "" }, { voiceId, format }).lessons, []);
  }

  const legacy = { ...draft, jobs: [{ ...job, status: "done" as const }] };
  const recovered = parseStudio(JSON.stringify(legacy));
  corrections = corrections.filter((entry) => entry.id !== correction.id);
  const forgotten = purgeLearningJob(recovered, correction.id);
  assert.deepEqual(forgotten.jobs, []);
  assert.deepEqual(forgotten.drafts, confirmed.drafts);
  assert.deepEqual(draftingGuidance({ corrections, digest: "" }, { voiceId: "self", format: "email" }).lessons, []);
});

test("empty rules, nonpersonal rules and failed saves do not remove a proposal or create a preference", async (t) => {
  const draft = editedEmail();
  const proposed = proposeEditForDraft(draft, draft.activeId);
  const [job] = proposed.jobs;
  const read = t.mock.fn(async () => ({ corrections: [] }));
  const append = t.mock.fn(async () => { throw new Error("Storage unavailable"); });
  const save = createConfirmedPreferenceSaver({ read, append });
  await assert.rejects(save({ ...job, rule: " " }), /Enter a preference/);
  await assert.rejects(save({ ...job, rule: "Prefer shorter sentences.", voiceId: "author:other" }), /Only personal/);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(append.mock.callCount(), 0);
  await assert.rejects(save({ ...job, rule: "Prefer shorter sentences." }), /Storage unavailable/);
  assert.equal(append.mock.callCount(), 1);
  assert.deepEqual(proposed.jobs, [job]);
  assert.strictEqual(proposed.drafts, draft.drafts);
});

test("studio recovers drafts, pending suggestions, context and jobs without losing text", () => {
  const state = emptyStudio();
  state.drafts[0].canvas = "A draft with 日本語 and 🦋";
  state.drafts[0].composer = "Make the ending warmer";
  state.drafts[0].context = [{ id: "note", name: "Notes", text: "Meeting is tomorrow" }];
  const restored = parseStudio(JSON.stringify(state));
  assert.deepEqual(restored, state);
  assert.throws(() => parseStudio('{"version":9}'), /kept intact/);
  assert.throws(() => parseStudio('{"version":1,"drafts":[]}'), /kept intact/);
  assert.throws(() => parseStudio("null"), /kept intact/);
  assert.throws(() => parseStudio("{bad json"), /kept intact/);
  assert.throws(() => parseStudio('{"version":1,"drafts":[null],"jobs":[]}'), /kept intact/);
  const badSelection = emptyStudio();
  badSelection.drafts[0].suggestion = { base: "short", text: "edit", instruction: "tighten", selection: { start: 0, end: 99 } };
  assert.throws(() => parseStudio(JSON.stringify(badSelection)), /kept intact/);
});

test("export names are safe, readable and don't contain path separators", () => {
  assert.equal(exportName("../../A note: for tomorrow?"), "A-note-for-tomorrow.md");
  assert.equal(exportName(""), "ghostwriter-draft.md");
  assert.equal(exportName("日本語の文章"), "日本語の文章.md");
});

test("export names keep a supplementary Unicode letter at the length boundary", () => {
  const prefix = "a".repeat(69);
  const filename = exportName(prefix + "\ud800𐐀rest");
  assert.equal(filename, prefix + "𐐀.md");
  assert.equal(new TextDecoder().decode(new TextEncoder().encode(filename)), filename);
});
