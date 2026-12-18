"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { recordCorrection, shouldLearnFromEdit } from "../_lib/corrections";
import { useData } from "../_lib/DataProvider";
import { finishDraft, newDraft, parseStudio, removeDraft, STUDIO_KEY, type StudioDraft, type StudioState } from "../_lib/studioState";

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
    if (!stateRef.current) return;
    const next = fn(stateRef.current);
    stateRef.current = next;
    persist(next);
    setState(next);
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

  useEffect(() => {
    const job = state?.jobs.find((j) => j.status === "pending");
    if (!job || learning.current || saveError) return;
    learning.current = true;
    setLearningId(job.id);
    void (async () => {
      try {
        const result = await recordCorrection({ id: job.id, request: job.request, draft: job.draft, rewrite: job.rewrite,
          format: job.format, voiceId: job.voiceId });
        change((s) => ({ ...s, jobs: s.jobs.map((j) => j.id === job.id
          ? { ...j, status: "done", lessons: result.correction.lessons.length, error: result.digestError } : j) }));
        setNotice(result.digestError ? "Lessons saved; the memory summary could not update. View memory for details."
          : `Learned ${result.correction.lessons.length} style ${result.correction.lessons.length === 1 ? "rule" : "rules"} from your edits.`);
        await refreshCorrections();
      } catch (error) {
        change((s) => ({ ...s, jobs: s.jobs.map((j) => j.id === job.id
          ? { ...j, status: "failed", error: error instanceof Error ? error.message : String(error) } : j) }));
      } finally { learning.current = false; setLearningId(null); }
    })();
  }, [state, saveError, change, refreshCorrections, learningId]);

  const edit = useCallback((id: string, fn: (draft: StudioDraft) => StudioDraft) => {
    change((s) => ({ ...s, drafts: s.drafts.map((d) => d.id === id ? fn(d) : d) }));
  }, [change]);

  const create = useCallback(() => {
    change((s) => { const draft = newDraft(); return { ...s, activeId: draft.id, drafts: [draft, ...s.drafts] }; });
  }, [change]);

  return <Context.Provider value={{ state, active: state?.drafts.find((d) => d.id === state.activeId) ?? null,
    saveError, loadError, learningId, notice, memoryOpen, setMemoryOpen, change, edit, create,
    remove: (id) => { change((s) => removeDraft(s, id)); setNotice("Draft deleted. Learned voice guidance is unchanged."); },
    select: (id) => change((s) => ({ ...s, activeId: id })),
    finish: (id, done = false) => change((s) => finishDraft(s, id, shouldLearnFromEdit, done)),
    retrySave: () => { if (stateRef.current) { persist(stateRef.current); setState({ ...stateRef.current }); } },
  }}>{children}</Context.Provider>;
}

export function useStudio() {
  const value = useContext(Context);
  if (!value) throw new Error("StudioProvider is missing.");
  return value;
}
