"use client";

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { recordCorrection, shouldLearnFromEdit } from "../_lib/corrections";
import { useData } from "../_lib/DataProvider";
import { createOrResumeDraft, exportDraftMarkdown, exportRecoveryJson, finishDraft, removeDraft, STUDIO_KEY, type StudioDraft, type StudioState } from "../_lib/studioState";
import { downloadJson, saveStudioSnapshot, studioStorage } from "../_lib/studioStorage";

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
  retrySave: () => void;
  copyActiveDraft: () => Promise<void>;
  exportRecovery: () => void;
  reloadStudio: () => Promise<void>;
};
const Context = createContext<StudioContext | null>(null);

export function StudioProvider({ children }: { children: ReactNode }) {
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

  const persist = useCallback((next: StudioState, durable = false) => {
    const generation = ++saveGeneration.current;
    setSaveStatus("saving");
    const saving = pendingSave.current.then(async () => {
      if (!durable && generation !== saveGeneration.current) return false;
      const result = await saveStudioSnapshot(studioStorage(), next, revision.current);
      if (result.status === "saved") revision.current = result.revision;
      if (generation === saveGeneration.current) {
        setSaveError(result.status === "unsaved" ? result.error : "");
        setSaveStatus(result.status);
      }
      return result.status === "saved";
    });
    pendingSave.current = saving.then(() => undefined);
    return saving;
  }, []);

  const change = useCallback((fn: (state: StudioState) => StudioState) => {
    if (!stateRef.current) return;
    const next = fn(stateRef.current);
    if (next === stateRef.current) return;
    stateRef.current = next;
    persist(next);
    setState(next);
  }, [persist]);

  const applySnapshot = useCallback((snapshot: Awaited<ReturnType<ReturnType<typeof studioStorage>["load"]>>) => {
    revision.current = snapshot.revision;
    stateRef.current = snapshot.state;
    setState(snapshot.state);
    setLoadError("");
    setSaveError("");
    setSaveStatus("saved");
    setNotice(snapshot.recoveredFromLastGood ? "Opened the last good copy of your saved writing. Check it before continuing." : "");
  }, []);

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

  // Warn only when the latest text has not reached durable storage.
  useEffect(() => {
    if (saveStatus === "saved") return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [saveStatus]);

  useEffect(() => {
    const job = state?.jobs.find((j) => j.status === "pending");
    if (!job || learning.current || saveStatus !== "saved") return;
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
  }, [state, saveStatus, change, refreshCorrections, learningId]);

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
    finish: (id, done = false) => change((s) => finishDraft(s, id, shouldLearnFromEdit, done)),
    retrySave: () => { if (stateRef.current) persist(stateRef.current); },
    copyActiveDraft: async () => {
      const current = stateRef.current;
      const draft = current?.drafts.find((d) => d.id === current.activeId);
      if (!draft) throw new Error("There is no open draft to copy.");
      await navigator.clipboard.writeText(exportDraftMarkdown(draft));
    },
    exportRecovery: () => {
      const raw = stateRef.current ? exportRecoveryJson(stateRef.current) : localStorage.getItem(STUDIO_KEY);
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
