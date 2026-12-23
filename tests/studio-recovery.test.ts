import assert from "node:assert/strict";
import test from "node:test";
import { emptyStudio, exportDraftMarkdown, exportRecoveryJson, formatBackupFilename, newDraft, verifyStudioCopy } from "../app/voice/_lib/studioState.ts";
import { createStudioStorage, createWebBackup, savePreferenceAfterStudioCheck, saveStudioSnapshot } from "../app/voice/_lib/studioStorage.ts";

function memoryLocal() {
  const entries = new Map<string, string>();
  return {
    get length() { return entries.size; },
    key: (index: number) => [...entries.keys()][index] ?? null,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
}

const withLock = <T>(fn: () => Promise<T>) => fn();
const key = "gw.studio.v1";

function draftLibrary() {
  const first = { ...newDraft(), id: "old", canvas: "Draft one", submittedAt: 1 };
  const second = { ...newDraft(), id: "new", canvas: "Draft two", composer: "Unsent notes",
    suggestion: { base: "Draft two", text: "Pending revision", instruction: "Rewrite" },
    context: [{ id: "attachment", name: "notes.txt", text: "Attachment contents" }] };
  return {
    version: 1 as const, activeId: second.id, drafts: [first, second],
    jobs: [{ id: "edit", draftId: second.id, draft: "Draft two", rewrite: "My edit", request: "Write",
      format: second.format, voiceId: second.voiceId, status: "pending" as const }],
  };
}

test("verified migration preserves the complete library and removes only the verified source", async () => {
  const storage = memoryLocal();
  const state = draftLibrary();
  storage.setItem(key, exportRecoveryJson(state));
  const calls: string[] = [];
  let copy: unknown = null;
  const studio = createStudioStorage({ local: () => storage, async native<T>(command: string, args?: Record<string, unknown>) {
    calls.push(command);
    if (command === "migrate_studio") {
      copy = args?.state;
      return { verified: true, revision: 1, draftCount: 2 } as T;
    }
    assert.equal(command, "read_studio");
    assert.notEqual(storage.getItem(key), null);
    return { state: copy, revision: copy ? 1 : 0, recoveredFromLastGood: false } as T;
  } });
  assert.deepEqual((await studio.load()).state, state);
  assert.deepEqual(calls, ["read_studio", "migrate_studio", "read_studio"]);
  assert.equal(storage.getItem(key), null);
});

test("interrupted migration and mismatched verification leave the source byte-for-byte intact", async () => {
  const storage = memoryLocal();
  const state = draftLibrary();
  const source = exportRecoveryJson(state);
  storage.setItem(key, source);
  for (const interrupted of [true, false]) {
    let copy: unknown = null;
    const studio = createStudioStorage({ local: () => storage, async native<T>(command: string) {
      if (command === "migrate_studio") {
        if (interrupted) throw new Error("Interrupted");
        copy = { ...state, jobs: [] };
        return { verified: true, revision: 1, draftCount: 2 } as T;
      }
      return { state: copy, revision: copy ? 1 : 0, recoveredFromLastGood: false } as T;
    } });
    await assert.rejects(studio.load(), interrupted ? /Interrupted/ : /could not be verified/);
    assert.equal(storage.getItem(key), source);
  }
});

test("native empty studio is editable without creating persisted data on load", async () => {
  const studio = createStudioStorage({ local: memoryLocal, async native<T>(command: string) {
    assert.equal(command, "read_studio");
    return { state: null, revision: 0, recoveredFromLastGood: false } as T;
  } });
  const { state, revision } = await studio.load();
  assert.equal(revision, 0);
  assert.equal(state.drafts.length, 1);
  assert.equal(state.drafts[0].id, state.activeId);
});

test("a full disk keeps in-memory writing immediately exportable", async () => {
  const state = draftLibrary();
  const storage = memoryLocal();
  storage.setItem = () => { throw new Error("Disk full"); };
  const studio = createStudioStorage({ local: () => storage, withLock });
  assert.deepEqual(await saveStudioSnapshot(studio, state, 0), { status: "unsaved", error: "Not saved: Disk full" });
  assert.equal(storage.getItem(key), null);
  assert.deepEqual(JSON.parse(exportRecoveryJson(state)), state);
  assert.match(exportDraftMarkdown(state.drafts[1]), /Draft two[\s\S]*Unsent notes/);
  assert.equal(formatBackupFilename(new Date("2025-03-14T09:00:00Z")), "ghostwriter-backup-2025-03-14.json");
});

test("two windows cannot overwrite the same draft at the same browser revision", async () => {
  const storage = memoryLocal();
  const a = createStudioStorage({ local: () => storage, withLock });
  const b = createStudioStorage({ local: () => storage, withLock });
  const original = emptyStudio();
  assert.equal(await a.write(original, 0), 1);
  const first = await a.load();
  const second = await b.load();
  first.state.drafts[0].canvas = "First window edit";
  second.state.drafts[0].canvas = "Second window edit";
  assert.deepEqual(await saveStudioSnapshot(a, first.state, first.revision), { status: "saved", revision: 2 });
  assert.match((await saveStudioSnapshot(b, second.state, second.revision) as { error: string }).error, /^Not saved: CONFLICT:/);
  assert.equal((await b.load()).state.drafts[0].canvas, "First window edit");
  assert.match(exportRecoveryJson(second.state), /Second window edit/);
});

test("a stale editor cannot remember a preference another window already dismissed", async () => {
  const storage = memoryLocal();
  const a = createStudioStorage({ local: () => storage, withLock });
  const b = createStudioStorage({ local: () => storage, withLock });
  const initial = draftLibrary();
  const state = { ...initial, jobs: initial.jobs.map((job) => ({ ...job, status: "proposed" as const })) };
  await a.write(state, 0);
  const current = await a.load();
  const stale = await b.load();
  const saved: string[] = [];
  const remember = async (text: string) => { saved.push(text); };
  const verify = async (editor: typeof a, snapshot: typeof stale) =>
    (await saveStudioSnapshot(editor, snapshot.state, snapshot.revision)).status === "saved";
  await savePreferenceAfterStudioCheck(() => verify(a, current), () => remember("A current preference"));
  const beforeDismiss = await a.load();
  await a.write({ ...beforeDismiss.state, jobs: [] }, beforeDismiss.revision);
  await assert.rejects(savePreferenceAfterStudioCheck(() => verify(b, stale), () => remember("A dismissed preference")), /Preference not saved/);
  assert.deepEqual(saved, ["A current preference"]);
  assert.deepEqual((await b.load()).state.jobs, []);
});

function memoryRecords(initial: { samples: unknown[]; generations: unknown[] }) {
  let data = initial;
  return {
    read: async () => structuredClone(data),
    write: async (next: typeof initial) => { data = structuredClone(next); },
  };
}

test("web full backup restores old and new drafts, revisions, attachments and voice data into empty storage", async () => {
  const source = memoryLocal();
  const state = draftLibrary();
  source.setItem(key, JSON.stringify({ ...state, revision: 4 }));
  source.setItem("gw.apikey.v1", JSON.stringify("never-export-this-key"));
  source.setItem("gw.settings.v1", JSON.stringify({ temperature: 0.3, onboardingComplete: true, openaiApiKey: "embedded-secret" }));
  const profile = { markdown: "Voice profile", meta: { sourceSampleIds: ["sample"], lastMachineHash: null } };
  source.setItem("gw.profile.v1", JSON.stringify(profile));
  const corrections = { events: [{ id: "correction", draft: "Draft", rewrite: "Preferred edit" }],
    digest: { markdown: "Writing preferences", sourceCorrectionIds: ["correction"], generatedAt: 1 } };
  source.setItem("gw.corrections.v1", JSON.stringify(corrections));
  const records = {
    samples: [{ id: "sample", meta: { id: "sample", name: "A writing sample" }, content: "Voice sample contents" }],
    generations: [{ id: "legacy", finalText: "Archived writing", meta: { accepted: true } }],
  };
  const exported = await createWebBackup(source, memoryRecords(records), withLock).exportBundle();
  assert.doesNotMatch(exported, /never-export-this-key|embedded-secret|openaiApiKey|gw\.apikey/);
  const target = memoryLocal();
  const targetRecords = memoryRecords({ samples: [], generations: [] });
  const restore = createWebBackup(target, targetRecords, withLock);
  const tampered = JSON.parse(exported);
  tampered.payload += " ";
  await assert.rejects(restore.importBundle(JSON.stringify(tampered)), /checksum mismatch/);
  assert.equal(target.length, 0);
  assert.deepEqual(await restore.importBundle(exported), { drafts: 2, samples: 1, corrections: 1, hasProfile: true, hasSettings: true });
  const restored = await createStudioStorage({ local: () => target, withLock }).load();
  assert.equal(verifyStudioCopy(state, restored.state), true);
  assert.equal(restored.revision, 1);
  assert.deepEqual(await targetRecords.read(), records);
  assert.deepEqual(JSON.parse(target.getItem("gw.settings.v1")!), { temperature: 0.3, onboardingComplete: true });
  assert.deepEqual(JSON.parse(target.getItem("gw.profile.v1")!), profile);
  assert.deepEqual(JSON.parse(target.getItem("gw.corrections.v1")!), corrections);
});

test("empty backups have no draft or settings side effects, and failed IndexedDB restore rolls back local writes", async () => {
  const source = memoryLocal();
  const target = memoryLocal();
  const records = memoryRecords({ samples: [], generations: [] });
  const exporter = createWebBackup(source, records, withLock);
  const restore = createWebBackup(target, records, withLock);
  assert.deepEqual(await restore.importBundle(await exporter.exportBundle()), {
    drafts: 0, samples: 0, corrections: 0, hasProfile: false, hasSettings: false,
  });
  assert.equal(target.length, 0);
  source.setItem(key, exportRecoveryJson(draftLibrary()));
  const failing = createWebBackup(target, { ...records, write: async () => { throw new Error("IndexedDB full"); } }, withLock);
  await assert.rejects(failing.importBundle(await exporter.exportBundle()), /IndexedDB full/);
  assert.equal(target.length, 0);
});

test("restoring corrections replaces matching IDs and keeps newer unmatched corrections", async () => {
  const source = memoryLocal();
  const target = memoryLocal();
  const records = memoryRecords({ samples: [], generations: [] });
  const key = "gw.corrections.v1";
  const digest = { markdown: "", sourceCorrectionIds: [], generatedAt: 0 };
  source.setItem(key, JSON.stringify({ events: [{ id: "shared", rewrite: "Backed up" }, { id: "old", rewrite: "Restored" }], digest }));
  target.setItem(key, JSON.stringify({ events: [{ id: "shared", rewrite: "Existing" }, { id: "new", rewrite: "Keep me" }], digest }));
  const backup = await createWebBackup(source, records, withLock).exportBundle();
  assert.equal((await createWebBackup(target, records, withLock).importBundle(backup)).corrections, 2);
  assert.deepEqual(JSON.parse(target.getItem(key)!).events, [
    { id: "shared", rewrite: "Backed up" }, { id: "new", rewrite: "Keep me" }, { id: "old", rewrite: "Restored" },
  ]);
});

test("a verified backup can replace corrupt studio bytes without accepting stale editor revisions", async () => {
  const source = memoryLocal();
  const target = memoryLocal();
  const records = memoryRecords({ samples: [], generations: [] });
  const state = draftLibrary();
  source.setItem(key, exportRecoveryJson(state));
  const backup = await createWebBackup(source, records, withLock).exportBundle();
  const restore = createWebBackup(target, records, withLock);
  const storage = createStudioStorage({ local: () => target, withLock });
  target.setItem(key, '{"revision":4,"drafts":null}');
  await assert.rejects(storage.load(), /could not be opened/);
  await restore.importBundle(backup);
  assert.equal((await storage.load()).revision, 5);
  await assert.rejects(storage.write(state, 4), /CONFLICT/);
  target.setItem(key, '{"revision":4,"drafts":');
  await restore.importBundle(backup);
  assert.equal(verifyStudioCopy(state, (await storage.load()).state), true);
});

test("web backup includes author-scoped profiles without exporting credentials", async () => {
  const source = memoryLocal();
  const target = memoryLocal();
  const records = memoryRecords({ samples: [], generations: [] });
  const author = "gw.voice-profile.v2:author:ben-thompson";
  const profile = { fingerprint: "sample", profile: { summary: "A synthetic voice" } };
  source.setItem(author, JSON.stringify({ ...profile, apiKey: "excluded-profile-value" }));
  source.setItem("gw.voice-profile.v2:author:ben-thompson:apiKey", JSON.stringify("excluded-key-value"));
  const backup = await createWebBackup(source, records, withLock).exportBundle();
  assert.doesNotMatch(backup, /excluded-profile-value|excluded-key-value/);
  assert.equal((await createWebBackup(target, records, withLock).importBundle(backup)).hasProfile, true);
  assert.deepEqual(JSON.parse(target.getItem(author)!), profile);
});

test("web backups preserve Unicode author slugs and names containing secret", async () => {
  const source = memoryLocal();
  const target = memoryLocal();
  const records = memoryRecords({ samples: [], generations: [] });
  const authors = ["gw.voice-profile.v2:author:竹", "gw.voice-profile.v2:author:secret-writer"];
  const profile = { fingerprint: "sample", profile: { summary: "Author writing" } };
  for (const author of authors) {
    source.setItem(author, JSON.stringify({ ...profile, profile: { ...profile.profile, clientSecret: "synthetic-credential" } }));
  }
  source.setItem("gw.voice-profile.v2:secret", JSON.stringify({ value: "synthetic-credential" }));
  const backup = await createWebBackup(source, records, withLock).exportBundle();
  assert.doesNotMatch(backup, /synthetic-credential|clientSecret/);
  await createWebBackup(target, records, withLock).importBundle(backup);
  for (const author of authors) assert.deepEqual(JSON.parse(target.getItem(author)!), profile);
  assert.equal(target.getItem("gw.voice-profile.v2:secret"), null);
});

test("Settings restore accepts a raw recovery export, even before IndexedDB is available", async () => {
  const target = memoryLocal();
  const state = draftLibrary();
  const restore = createWebBackup(target, {
    read: async () => { throw new Error("IndexedDB unavailable"); },
    write: async () => { throw new Error("IndexedDB unavailable"); },
  }, withLock);
  await assert.rejects(restore.importBundle(JSON.stringify({ ...state, drafts: [] })), /could not be opened/);
  assert.equal(target.length, 0);
  const restored = await restore.importBundle(exportRecoveryJson(state));
  assert.deepEqual(restored, { drafts: 2, samples: 0, corrections: 0, hasProfile: false, hasSettings: false });
  assert.equal(verifyStudioCopy(state, (await createStudioStorage({ local: () => target, withLock }).load()).state), true);
});
