"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { accountStorage } from "../_lib/accountStorage.mjs";
import { saveConfirmedPreference } from "../_lib/corrections";
import { useData } from "../_lib/DataProvider";
import { createOrResumeDraft, dismissLearningJob, exportDraftMarkdown, exportRecoveryJson, finishDraft, proposeEditForDraft,
  purgeLearningJob, removeDraft, STUDIO_KEY, type StudioDraft, type StudioState } from "../_lib/studioState";
import { downloadJson, savePreferenceAfterStudioCheck, saveStudioSnapshot, studioStorage } from "../_lib/studioStorage";

type StudioContext = {
  state: StudioState | null;
  active: StudioDraft | null;
  saveError: string;
  saveStatus: "saved" | "saving" | "unsaved";
  loadError: string;
  learningId: string | null;
  notice: string;
  memoryOpen: boolean;
  setMemoryOpen: (open: boolean) => void;
  change: (fn: (state: StudioState) => StudioState) => void;
  edit: (id: string, fn: (draft: StudioDraft) => StudioDraft) => void;
  create: () => void;
  remove: (id: string) => void;
  select: (id: string) => void;
  finish: (id: string, done?: boolean) => void;
  proposeEdit: (draftId: string) => void;
  confirmProposal: (jobId: string, rule: string) => Promise<void>;
  dismissProposal: (jobId: string) => Promise<void>;
  purgeLearningCopy: (id: string) => Promise<boolean>;
  retrySave: () => void;
  copyActiveDraft: () => Promise<void>;
  exportRecovery: () => void;
  reloadStudio: () => Promise<void>;
};
const Context = createContext<StudioContext | null>(null);

export type ExitStatus = "saved" | "unsaved" | "quitting";

export function StudioProvider({ children, exitStatus }: { children: ReactNode; exitStatus: RefObject<ExitStatus> }) {
  const [state, setState] = useState<StudioState | null>(null);
  const stateRef = useRef<StudioState | null>(null);
  const [saveError, setSaveError] = useState("");
  const [saveStatus, setSaveStatus] = useState<StudioContext["saveStatus"]>("saved");
  const revision = useRef(0);
  const pendingSave = useRef(Promise.resolve());
  const saveGeneration = useRef(0);
  const [loadError, setLoadError] = useState("");
  const [learningId, setLearningId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [memoryOpen, setMemoryOpen] = useState(false);
  const learning = useRef(false);
  const { refreshCorrections } = useData();

  const markSaved = useCallback(() => {
    if (exitStatus.current !== "quitting") exitStatus.current = "saved";
  }, [exitStatus]);

  const persist = useCallback((next: StudioState, durable = false) => {
    if (exitStatus.current === "quitting") return Promise.resolve(false);
    const generation = ++saveGeneration.current;
    exitStatus.current = "unsaved";
    setSaveStatus("saving");
    const saving = pendingSave.current.then(async () => {
      if (!durable && generation !== saveGeneration.current) return false;
      const result = await saveStudioSnapshot(studioStorage(), next, revision.current);
      if (result.status === "saved") revision.current = result.revision;
      if (generation === saveGeneration.current) {
        if (result.status === "saved") markSaved();
        setSaveError(result.status === "unsaved" ? result.error : "");
        setSaveStatus(result.status);
      }
      return result.status === "saved";
    });
    pendingSave.current = saving.then(() => undefined);
    return saving;
  }, [exitStatus, markSaved]);

  const change = useCallback((fn: (state: StudioState) => StudioState, durable = false) => {
    if (!stateRef.current || exitStatus.current === "quitting") return Promise.resolve(false);
    const next = fn(stateRef.current);
    if (next === stateRef.current && !durable) return Promise.resolve(false);
    stateRef.current = next;
    setState(next);
    return persist(next, durable);
  }, [exitStatus, persist]);

  const applySnapshot = useCallback((snapshot: Awaited<ReturnType<ReturnType<typeof studioStorage>["load"]>>) => {
    revision.current = snapshot.revision;
    stateRef.current = snapshot.state;
    setState(snapshot.state);
    setLoadError("");
    setSaveError("");
    setSaveStatus("saved");
    markSaved();
    setNotice(snapshot.recoveredFromLastGood ? "Opened the last good copy of your saved writing. Check it before continuing." : "");
  }, [markSaved]);

  const reloadStudio = useCallback(async () => {
    const generation = saveGeneration.current;
    await pendingSave.current;
    const snapshot = await studioStorage().load();
    if (generation !== saveGeneration.current) throw new Error("Your writing changed while loading. Copy or export it before reloading.");
    applySnapshot(snapshot);
  }, [applySnapshot]);

  useEffect(() => {
    let mounted = true;
    void studioStorage().load().then((snapshot) => {
      if (mounted) applySnapshot(snapshot);
    }).catch((error) => {
      if (mounted) setLoadError(error instanceof Error ? error.message : String(error));
    });
    return () => { mounted = false; };
  }, [applySnapshot]);

  async function confirmProposal(jobId: string, rule: string) {
    const job = stateRef.current?.jobs.find((j) => j.id === jobId && j.status === "proposed");
    if (!job) throw new Error("This proposal is no longer available.");
    if (learning.current) throw new Error("Wait for the current preference to finish saving.");
    learning.current = true;
    setLearningId(job.id);
    try {
      await savePreferenceAfterStudioCheck(
        () => change((current) => current, true),
        () => saveConfirmedPreference({
          id: job.id, request: job.request, draft: job.before ?? job.draft, rewrite: job.after ?? job.rewrite,
          voiceId: job.voiceId, format: job.format, rule,
        }),
      );
      const saved = await purgeLearningCopy(jobId);
      const message = saved ? "Preference remembered for future drafts in this format."
        : "Preference remembered. Retry saving the studio to remove the learning copy from device storage.";
      try {
        await refreshCorrections();
        setNotice(message);
      } catch {
        setNotice(`${message} The preference list could not refresh.`);
      }
    } finally {
      learning.current = false;
      setLearningId(null);
    }
  }

  function purgeLearningCopy(id: string) {
    return change((s) => purgeLearningJob(s, id), true);
  }

  async function dismissProposal(jobId: string) {
    if (learning.current) return;
    const saved = await change((s) => dismissLearningJob(s, jobId), true);
    setNotice(saved ? "No preference saved. Your edit stays in this draft."
      : "No preference saved. Retry saving the studio to remove the learning copy from device storage.");
  }

  const edit = useCallback((id: string, fn: (draft: StudioDraft) => StudioDraft) => {
    change((s) => ({ ...s, drafts: s.drafts.map((d) => d.id === id ? fn(d) : d) }));
  }, [change]);

  const create = useCallback(() => {
    change(createOrResumeDraft);
  }, [change]);

  return <Context.Provider value={{ state, active: state?.drafts.find((d) => d.id === state.activeId) ?? null,
    saveError, saveStatus, loadError, learningId, notice, memoryOpen, setMemoryOpen, change, edit, create, reloadStudio,
    remove: (id) => { change((s) => removeDraft(s, id)); setNotice("Draft deleted. Learned voice guidance is unchanged."); },
    select: (id) => change((s) => ({ ...s, activeId: id })),
    finish: (id, done = false) => change((s) => {
      const next = finishDraft(s, id, undefined, done);
      if (next.jobs.length > s.jobs.length) setNotice("Review proposed preferences in Voice & memory. Nothing was remembered.");
      return next;
    }),
    proposeEdit: (id) => {
      change((s) => {
        const next = proposeEditForDraft(s, id);
        setNotice(next !== s ? "Review the proposed preference. Nothing was remembered."
          : s.jobs.some((job) => job.status === "proposed" && job.draftId === id)
            ? "Review the proposed preference below." : "No new edit to propose for this draft.");
        return next;
      });
      setMemoryOpen(true);
    },
    confirmProposal, dismissProposal, purgeLearningCopy,
    retrySave: () => { if (stateRef.current) persist(stateRef.current); },
    copyActiveDraft: async () => {
      const current = stateRef.current;
      const draft = current?.drafts.find((d) => d.id === current.activeId);
      if (!draft) throw new Error("There is no open draft to copy.");
      await navigator.clipboard.writeText(exportDraftMarkdown(draft));
    },
    exportRecovery: () => {
      const raw = stateRef.current ? exportRecoveryJson(stateRef.current) : accountStorage.getItem(STUDIO_KEY);
      if (!raw) throw new Error("No recovery copy could be read. Your saved files have not been changed.");
      downloadJson(raw, "ghostwriter-recovery.json");
    },
  }}>{children}</Context.Provider>;
}

export function useStudio() {
  const value = useContext(Context);
  if (!value) throw new Error("StudioProvider is missing.");
  return value;
}
