"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { saveConfirmedPreference } from "../_lib/corrections";
import { useData } from "../_lib/DataProvider";
import { createOrResumeDraft, dismissLearningJob, finishDraft, parseStudio, proposeEditForDraft, purgeLearningJob, removeDraft, STUDIO_KEY, type StudioDraft, type StudioState } from "../_lib/studioState";

type StudioContext = {
  state: StudioState | null;
  active: StudioDraft | null;
  saveError: string;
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
  dismissProposal: (jobId: string) => void;
  purgeLearningCopy: (id: string) => boolean;
  retrySave: () => void;
};
const Context = createContext<StudioContext | null>(null);

export function StudioProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<StudioState | null>(null);
  const stateRef = useRef<StudioState | null>(null);
  const [saveError, setSaveError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [learningId, setLearningId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [memoryOpen, setMemoryOpen] = useState(false);
  const learning = useRef(false);
  const { refreshCorrections } = useData();

  const persist = useCallback((next: StudioState) => {
    try { localStorage.setItem(STUDIO_KEY, JSON.stringify(next)); setSaveError(""); return true; }
    catch { setSaveError("Changes are only in this window. Device storage is full or unavailable; copy or export your draft before closing. Delete unneeded drafts from the library to free space."); return false; }
  }, []);

  const change = useCallback((fn: (state: StudioState) => StudioState) => {
    if (!stateRef.current) return false;
    const next = fn(stateRef.current);
    stateRef.current = next;
    const saved = persist(next);
    setState(next);
    return saved;
  }, [persist]);

  useEffect(() => {
    // A studio is one durable document store. Hold a browser-wide writer lease
    // instead of allowing an old window to replace a newer window's drafts.
    let mounted = true;
    let release: (() => void) | undefined;
    if (!navigator.locks) {
      setLoadError("This browser cannot protect concurrent editing. Open Ghostwriter in a current browser or the desktop app. Your saved writing is unchanged.");
      return;
    }
    void navigator.locks.request(STUDIO_KEY, { ifAvailable: true }, async (lock) => {
      if (!mounted) return;
      if (!lock) {
        setLoadError("Your writing studio is open in another window. Use that window, or close it and reload this one. Your saved writing is unchanged.");
        return;
      }
      try {
        const next = parseStudio(localStorage.getItem(STUDIO_KEY));
        stateRef.current = next;
        setState(next);
        await new Promise<void>((resolve) => { release = resolve; });
      } catch (error) { setLoadError(error instanceof Error ? error.message : String(error)); }
    }).catch(() => { if (mounted) setLoadError("Could not safely open your writing studio. Reload this window to try again; your saved writing is unchanged."); });
    return () => { mounted = false; release?.(); };
  }, []);

  // Warn only when the latest text has not reached durable storage.
  useEffect(() => {
    if (!saveError) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saveError]);

  async function confirmProposal(jobId: string, rule: string) {
    const job = stateRef.current?.jobs.find((j) => j.id === jobId && j.status === "proposed");
    if (!job) throw new Error("This proposal is no longer available.");
    if (learning.current) throw new Error("Wait for the current preference to finish saving.");
    learning.current = true;
    setLearningId(job.id);
    try {
      await saveConfirmedPreference({
        id: job.id, request: job.request, draft: job.before ?? job.draft, rewrite: job.after ?? job.rewrite,
        voiceId: job.voiceId, format: job.format, rule,
      });
      const saved = purgeLearningCopy(jobId);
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
    return change((s) => purgeLearningJob(s, id));
  }

  function dismissProposal(jobId: string) {
    if (learning.current) return;
    const saved = change((s) => dismissLearningJob(s, jobId));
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
    saveError, loadError, learningId, notice, memoryOpen, setMemoryOpen, change, edit, create,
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
    retrySave: () => { if (stateRef.current) { persist(stateRef.current); setState({ ...stateRef.current }); } },
  }}>{children}</Context.Provider>;
}

export function useStudio() {
  const value = useContext(Context);
  if (!value) throw new Error("StudioProvider is missing.");
  return value;
}
