"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { isTauri, invoke } from "@tauri-apps/api/core";
import { useStudio } from "../_components/StudioProvider";
import { useData } from "../_lib/DataProvider";
import { buildDraftRequest } from "../_lib/prompt";
import { buildContextPreview, buildTightenPreview } from "../_lib/contextPreview.mjs";
import { draftAttachmentContext, draftExampleQuery, TIGHTEN_SELECTION_INSTRUCTION } from "../_lib/draftContext.mjs";
import { generateText, isAbortError } from "../_lib/openai";
import { extractPdfText, isPdfFile } from "../_lib/pdf";
import { draftVoiceOptions } from "../_lib/profileLibrary.mjs";
import { diffRevision } from "../_lib/revisionDiff.mjs";
import { hydrateSamples } from "../_lib/storage";
import { scrubForFormat } from "../_lib/styleGuard";
import { acceptSuggestion, cancelDraftSubmission, discardSuggestion, exportName, submitDraft } from "../_lib/studioState";
import type { CanvasSelection, Sample, WritingFormat } from "../_lib/types";
import { countWords } from "../_lib/words";
import { ComposerTools } from "../_components/ComposerTools";
import { Icon, IconButton } from "../_components/Icon";

const FORMATS: { id: WritingFormat; name: string }[] = [
  { id: "email", name: "Email" }, { id: "tweet", name: "Post / thread" }, { id: "blog", name: "Blog post" },
];
const latestRequests = new WeakMap<ReturnType<typeof useStudio>["edit"], Map<string, AbortController>>();

function download(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a"); link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function WritingStudio() {
  const { active: draft, state, edit, saveError, loadError, learningId, notice, finish, proposeEdit, setMemoryOpen,
    retrySave, copyActiveDraft, exportRecovery, reloadStudio } = useStudio();
  const { samples, corrections } = useData();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [focus, setFocus] = useState(false);
  const [blankId, setBlankId] = useState<string | null>(null);
  const [progress, setProgress] = useState("");
  const voiceId = draft?.voiceId;
  const voiceSamples = useMemo(() => samples.filter((s) => (s.voiceId ?? "self") === voiceId), [samples, voiceId]);
  const [previewSamples, setPreviewSamples] = useState<{ source: typeof voiceSamples; data: Sample[] | null }>();
  const canvas = useRef<HTMLTextAreaElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const activeRequest = useRef<{ controller: AbortController; cancelSubmission: () => void } | null>(null);
  const requestSeqRef = useRef(0);
  const uploadInFlight = useRef(false);

  useEffect(() => { setSelection(null); setError(""); setFeedback(""); setFocus(false); }, [draft?.id]);
  // New can resume the same unsent draft ID. Restore its empty composer on activation or clearing.
  useEffect(() => { if (!draft?.canvas.trim()) setFocus(false); }, [state, draft?.canvas]);
  useEffect(() => { transcript.current?.scrollTo({ top: transcript.current.scrollHeight, behavior: "smooth" }); }, [draft?.turns.length, busyId]);
  useEffect(() => {
    let stale = false;
    void hydrateSamples(voiceSamples).then(
      (data) => { if (!stale) setPreviewSamples({ source: voiceSamples, data }); },
      () => { if (!stale) setPreviewSamples({ source: voiceSamples, data: null }); },
    );
    return () => { stale = true; };
  }, [voiceSamples]);

  const visibleSamples = previewSamples?.source === voiceSamples ? previewSamples.data : undefined;
  const previews = useMemo(() => {
    if (!draft || !visibleSamples) return undefined;
    const request = draft.composer.trim();
    const input = { samples: visibleSamples, voiceId: draft.voiceId, format: draft.format,
      query: draftExampleQuery(request, selection ? request : undefined, draftAttachmentContext(draft.context)),
      attachments: draft.context, corrections };
    return { composer: buildContextPreview(input), tighten: selection ? buildTightenPreview(input) : undefined };
  }, [draft, visibleSamples, selection, corrections]);
  const contextPreview = previews?.composer;
  const suggestion = draft?.suggestion;
  const revisionDiff = useMemo(() => suggestion ? diffRevision(
    suggestion.selection ? suggestion.base.slice(suggestion.selection.start, suggestion.selection.end) : suggestion.base,
    suggestion.text,
  ) : null, [suggestion]);

  function cancelRequest() {
    const request = activeRequest.current;
    if (!request) return;
    requestSeqRef.current++;
    request.controller.abort();
    request.cancelSubmission();
    activeRequest.current = null;
    setBusyId(null);
    setFeedback("Canceled. Your text is unchanged.");
  }

  async function requestDraft(instruction?: string) {
    if (!draft || activeRequest.current || uploadInFlight.current) return;
    const request = (instruction ?? draft.composer).trim();
    if (!request) { composer.current?.focus(); return; }
    const snapshot = draft;
    const target: CanvasSelection | undefined = selection ? { ...selection, instruction: request } : undefined;
    const controller = new AbortController();
    const seq = ++requestSeqRef.current;
    let requests = latestRequests.get(edit);
    if (!requests) { requests = new Map(); latestRequests.set(edit, requests); }
    const pending = requests;
    pending.set(snapshot.id, controller);
    const isCurrent = () => seq === requestSeqRef.current && !controller.signal.aborted && pending.get(snapshot.id) === controller;
    activeRequest.current = { controller, cancelSubmission: () => {
      if (pending.get(snapshot.id) === controller) {
        edit(snapshot.id, (current) => cancelDraftSubmission(current, snapshot));
      }
    } };
    const voiceName = draftVoiceOptions(samples, draft.voiceId).find((voice) => voice.id === draft.voiceId)?.name ?? "My voice";
    setProgress(snapshot.canvas ? "Revising draft…" : `Writing in ${voiceName}…`);
    setBusyId(draft.id); setError(""); setFeedback("");
    edit(draft.id, (current) => submitDraft(current, request));
    try {
      const input = await buildDraftRequest({ voiceId: snapshot.voiceId, format: snapshot.format, request,
        context: draftAttachmentContext(snapshot.context),
        history: snapshot.turns, canvas: snapshot.canvas, selection: target });
      if (!isCurrent()) return;
      const result = await generateText({ ...input, operation: snapshot.canvas ? "rewrite" : "draft", signal: controller.signal });
      if (!isCurrent()) return;
      const text = scrubForFormat(result.text, snapshot.format);
      if (!text.trim()) throw new Error("The model returned an empty draft. Your current text is unchanged; try again.");
      edit(snapshot.id, (current) => {
        const previous = discardSuggestion(current);
        const next = { ...previous, composer: instruction === undefined && current.composer === snapshot.composer ? "" : current.composer,
          turns: [...previous.turns, { role: "user" as const, content: request }, { role: "assistant" as const, content: text }],
          updatedAt: Date.now(), done: false };
        // First draft appears directly. Every later change is an explicit, rejectable suggestion.
        if (!snapshot.canvas && !current.canvas && !target) return { ...next, canvas: text, baseline: text };
        return { ...next, suggestion: { base: snapshot.canvas, text, instruction: request, selection: target } };
      });
      setSelection(null);
      if (["MAX_TOKENS", "LENGTH"].includes(result.finishReason.toUpperCase())) setError("The model stopped at its length limit. Your draft was kept; ask it to continue.");
      else setFeedback(snapshot.canvas ? "Revision ready to review." : "");
    } catch (error) {
      if (isCurrent() && !isAbortError(error)) setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (pending.get(snapshot.id) === controller) pending.delete(snapshot.id);
      if (activeRequest.current?.controller === controller) { activeRequest.current = null; setBusyId(null); }
    }
  }

  async function attach(files: FileList | File[]) {
    if (!draft || uploadInFlight.current) return;
    const id = draft.id;
    const attachments = [...draft.context];
    const errors: string[] = [];
    uploadInFlight.current = true; setUploading(true); setError("");
    try {
      for (const file of Array.from(files)) {
        try {
          if (!/\.(pdf|txt|md|markdown)$/i.test(file.name)) throw new Error("use PDF, TXT or Markdown");
          if (file.size > 10 * 1024 * 1024) throw new Error("maximum file size is 10 MB");
          const text = isPdfFile(file) ? await extractPdfText(file) : await file.text();
          if (!text.trim()) throw new Error("no readable text; scanned PDFs need OCR first");
          if (text.length + attachments.reduce((n, c) => n + c.text.length, 0) > 80_000) throw new Error("context limit is 80,000 characters; attach a shorter extract");
          attachments.push({ id: crypto.randomUUID(), name: file.name, text });
        } catch (error) { errors.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`); }
      }
      edit(id, (d) => ({ ...d, context: attachments, updatedAt: Date.now() }));
      if (errors.length) setError(errors.join(" · "));
    } finally { uploadInFlight.current = false; setUploading(false); if (upload.current) upload.current.value = ""; }
  }

  async function complete(action: "copy" | "export" | "done") {
    if (!draft?.canvas.trim()) return;
    setError("");
    try {
      if (action === "copy") await navigator.clipboard.writeText(draft.canvas);
      if (action === "export") {
        if (isTauri()) {
          const saved = await invoke<boolean>("export_draft", { text: draft.canvas, filename: exportName(draft.title) });
          if (!saved) return;
        } else download(draft.canvas, exportName(draft.title));
      }
      finish(draft.id, action === "done");
      setFeedback(action === "copy" ? "Copied." : action === "export" ? "Exported." : "Done.");
    } catch (error) { setError(action === "copy" ? "Could not copy. Select the text and copy with your keyboard, or export it instead." : error instanceof Error ? error.message : String(error)); }
  }

  function recover() {
    try { exportRecovery(); setError(""); setFeedback("Recovery copy exported."); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  }

  async function reload() {
    try { await reloadStudio(); setError(""); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  }

  if (loadError) return <div className="studio-recovery"><h1>Could not open this studio</h1><p role="alert">{loadError}</p>
    {error && <p role="alert">{error}</p>}
    {feedback && <p role="status">{feedback}</p>}
    <button className="studio-button" onClick={recover}>Export recovery copy</button>
    <button className="studio-button" onClick={() => void reload()}>Try loading again</button></div>;
  if (!draft) return <div className="studio-recovery">Opening your writing studio…</div>;

  const busy = busyId === draft.id;
  const failed = state?.jobs.filter((j) => j.status === "failed").length ?? 0;
  const selectedText = selection ? draft.canvas.slice(selection.start, selection.end) : "";
  const hasDraft = !!draft.canvas.trim();
  // Old history had no format metadata. Let the writer correct its inference
  // before editing/revising, without changing the scope of an edited draft.
  const canClassifyArchive = draft.id.startsWith("archive-") && draft.turns.length === 1 &&
    draft.canvas === draft.baseline && draft.segments.length === 0 && !draft.suggestion;
  const noExamples = contextPreview?.examples.length === 0;
  const voiceSampleCount = voiceSamples.length;
  const documentOpen = hasDraft || blankId === draft.id;
  const sourcesHref = `/voice/profiles?voice=${encodeURIComponent(draft.voiceId)}`;
  const voices = draftVoiceOptions(samples, draft.voiceId);
  const controls = <ComposerTools key={draft.id} voiceId={draft.voiceId} format={draft.format} voices={voices}
    contextPreview={contextPreview} tightenExamples={previews?.tighten?.examples} contextError={visibleSamples === null} sourcesHref={sourcesHref}
    voiceLocked={hasDraft} formatLocked={hasDraft && !canClassifyArchive} busy={!!busyId} uploading={uploading}
    onVoice={(voiceId) => edit(draft.id, (d) => ({ ...d, voiceId }))}
    onFormat={(format: WritingFormat) => edit(draft.id, (d) => ({ ...d, format }))} onAttach={() => upload.current?.click()}
    onBlank={documentOpen ? undefined : () => setBlankId(draft.id)} />;

  return <div className={`studio-workspace studio-restrained ${documentOpen ? "studio-has-document" : "studio-is-new"} ${!hasDraft ? "studio-no-actions" : ""} ${focus && documentOpen ? "studio-focus" : ""}`}>
    {hasDraft && <header className="studio-taskbar" aria-label="Draft actions">
      <div className="studio-finish-actions">
        <IconButton label="Copy draft" icon="copy" disabled={!hasDraft} onClick={() => void complete("copy")} />
        <IconButton label="Export draft" icon="export" disabled={!hasDraft} onClick={() => void complete("export")} />
        {draft.voiceId === "self" && <IconButton label="Propose a writing preference from this edit" icon="style" onClick={() => proposeEdit(draft.id)} />}
        <IconButton label={draft.done ? "Draft finished" : "Finish draft"} icon="check" disabled={!hasDraft || draft.done} onClick={() => void complete("done")} />
        <IconButton label={focus ? "Show assistant" : "Hide assistant"} icon="chat" aria-pressed={!focus} onClick={() => setFocus(!focus)} />
      </div>
    </header>}
    {saveError && <div role="alert" className="studio-save-alert">{saveError}{" "}
      <button onClick={() => void copyActiveDraft().then(() => setFeedback("Draft copied."),
        () => setError("Could not copy. Export a recovery copy instead."))}>Copy draft</button>{" "}
      <button onClick={recover}>Export recovery</button>{" "}
      {saveError.includes("CONFLICT:") ? <button onClick={() => {
        if (window.confirm("Reload saved drafts and discard unsaved changes in this window?")) void reload();
      }}>Reload saved drafts</button> : <button onClick={retrySave}>Retry saving</button>}
    </div>}
    <section className="studio-chat" aria-labelledby="conversation-title" onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); if (!busyId && !uploading) void attach(e.dataTransfer.files); }}>
      <header className="studio-chat-header">{documentOpen ? <><h2 id="conversation-title"><Icon name="chat" size={18} /><span className="sr-only">Assistant</span></h2><Link className="studio-icon" aria-label={`Voice sources (${voiceSampleCount})`} title={`Voice sources (${voiceSampleCount})`} href={sourcesHref}><Icon name="wave" size={18} /></Link></> : <h1 className="sr-only" id="conversation-title">New draft</h1>}</header>
      {documentOpen && <details className="studio-brief-context"><summary>Context</summary><p>{draft.turns.find((turn) => turn.role === "user")?.content || "No initial context."}</p>
        {draft.context.map((item) => <details key={item.id}><summary>{item.name}</summary><p>{item.text}</p></details>)}</details>}
      {documentOpen && <details className="studio-conversation"><summary>Conversation</summary><div className="studio-transcript" ref={transcript} aria-live="polite" aria-relevant="additions">
        {draft.turns.map((turn, i) => <div key={i} className={`studio-turn studio-turn-${turn.role}`}>
          <span className="studio-overline">{turn.role === "user" ? "You" : "Ghostwriter"}</span>
          <p>{turn.content}</p>
        </div>)}
      </div></details>}
      {documentOpen && noExamples && <Link className="studio-missing-sources" href={sourcesHref}>Add {FORMATS.find((f) => f.id === draft.format)?.name.toLowerCase()} samples</Link>}
      <div className="studio-composer-area">
        {selection && <div className="studio-selection"><span>Revising selection · {countWords(selectedText)} words</span><button aria-label="Clear selection" onClick={() => setSelection(null)}>×</button></div>}
        {draft.context.length > 0 && <div className="studio-attachments">{draft.context.map((c) => <span key={c.id}>{c.name}<button aria-label={`Remove ${c.name}`} disabled={!!busyId || uploading}
          onClick={() => edit(draft.id, (d) => ({ ...d, context: d.context.filter((a) => a.id !== c.id) }))}>×</button></span>)}</div>}
        <form onSubmit={(e) => { e.preventDefault(); void requestDraft(); }} className="studio-composer">
          <label className="sr-only" htmlFor="context-dump">Context and writing instructions</label>
          <textarea id="context-dump" ref={composer} rows={documentOpen ? 4 : 8} value={draft.composer} maxLength={30_000} disabled={!!busyId}
            onChange={(e) => edit(draft.id, (d) => ({ ...d, composer: e.target.value }))}
            placeholder={selection ? "How should this passage change?" : documentOpen ? "Ask for an edit…" : "What are you writing?"}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void requestDraft(); } }} />
          <div className="studio-composer-bottom">{controls}
            <button type="submit" className="studio-send studio-icon" title={busy ? "Writing…" : selection ? "Revise selection" : hasDraft ? "Propose revision" : "Write draft"} disabled={!!busyId || uploading || !draft.composer.trim()} aria-label={busy ? "Writing…" : selection ? "Revise selection" : hasDraft ? "Propose revision" : "Write draft"} aria-busy={busy}><Icon name={busy ? "wave" : "up"} /></button></div>
        </form>
        <input ref={upload} className="sr-only" type="file" multiple accept=".pdf,.txt,.md,.markdown" onChange={(e) => { if (e.target.files) void attach(e.target.files); }} />
      </div>
      {!documentOpen && noExamples && <div className="studio-brief-bottom"><Link href={sourcesHref}>Add writing to {voices.find((v) => v.id === draft.voiceId)?.name ?? "this voice"}</Link></div>}
    </section>

    {documentOpen && <section className="studio-canvas" aria-label="Editable draft canvas">
      <header className="studio-document-header">
        {!hasDraft && <IconButton label={focus ? "Show assistant" : "Hide assistant"} icon="chat" aria-pressed={!focus} onClick={() => setFocus(!focus)} />}
        {selection && <button className="studio-focus-toggle" disabled={!!busyId} onClick={() => void requestDraft(TIGHTEN_SELECTION_INSTRUCTION)}>Tighten selection</button>}
      </header>
      {draft.suggestion && <div className="studio-revision" aria-label="Proposed revision"><div className="studio-section-heading"><strong>{draft.suggestion.selection ? "A revision to your selection" : "A proposed revision"}</strong><span>Your text is unchanged</span></div>
        <p className="studio-revision-instruction">{draft.suggestion.instruction}</p>
        <div className="studio-revision-text">{revisionDiff?.segments.map(({ kind, text, fact }, index) => {
          if (kind === "same") return text;
          const Mark = kind === "add" ? "ins" : "del";
          return <Mark key={index} data-fact={fact ? "true" : undefined}>{text}</Mark>;
        })}</div>
        {!!revisionDiff?.changedFacts.length && <p className="studio-revision-facts">Changed details: {revisionDiff.changedFacts.join(", ")}</p>}
        {draft.canvas !== draft.suggestion.base && <p className="studio-error">You’ve edited since this request. Discard and ask again to preserve your latest text.</p>}
        <div className="studio-revision-actions"><button className="studio-button studio-button-primary" disabled={busy || draft.canvas !== draft.suggestion.base} onClick={() => {
          try { edit(draft.id, acceptSuggestion); setSelection(null); setFeedback("Revision applied."); }
          catch (error) { setError(error instanceof Error ? error.message : String(error)); }
        }}>Apply revision</button><button className="studio-button" disabled={busy} onClick={() => {
          edit(draft.id, discardSuggestion); setFeedback("");
        }}>Keep my draft</button></div>
      </div>}
      <div className="studio-paper-wrap">
        <textarea ref={canvas} className="studio-paper" aria-label="Draft text" spellCheck value={draft.canvas} style={{ fontSize: 19 }}
          onChange={(e) => { setBlankId(draft.id); setSelection(null); edit(draft.id, (d) => ({ ...d, canvas: e.target.value, done: false, updatedAt: Date.now() })); }}
          onSelect={(e) => { const { selectionStart: start, selectionEnd: end } = e.currentTarget; setSelection(end > start ? { start, end } : null); }} />
      </div>
      <footer className="studio-document-footer"><div className="studio-counts">{countWords(draft.canvas).toLocaleString()} words{draft.format === "tweet" && <> · {Array.from(draft.canvas).length.toLocaleString()} characters</>}
        {draft.format === "blog" && hasDraft && <> · {Math.max(1, Math.ceil(countWords(draft.canvas) / 220))} min read</>}</div>
        <button onClick={() => { setFocus(false); requestAnimationFrame(() => composer.current?.focus()); }}>Suggest edit</button>
      </footer>
    </section>}
    <div className="studio-bottom-status">
      <span role="status" aria-live="polite">
        {busyId ? <span className="studio-drafting"><span className="studio-status-dot has-evidence" />{progress}</span> :
          error ? <span className="studio-error" role="alert">{error}</span> : <span>{feedback || (learningId ? "Learning from your edits…" : notice)}</span>}
      </span>
      {busyId && <button className="studio-cancel" type="button" onClick={cancelRequest}>Cancel</button>}
      {failed > 0 ? <button onClick={() => setMemoryOpen(true)}>{failed} learning {failed === 1 ? "retry" : "retries"} waiting</button> : notice && <Link href={`${sourcesHref}&tab=voice`}>View preferences</Link>}
    </div>
  </div>;
}
