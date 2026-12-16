"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { isTauri, invoke } from "@tauri-apps/api/core";
import { StarleePicker } from "../_components/StarleePicker";
import { useStudio } from "../_components/StudioProvider";
import { useData } from "../_lib/DataProvider";
import { buildDraftRequest } from "../_lib/prompt";
import { generateText } from "../_lib/openai";
import { extractPdfText, isPdfFile } from "../_lib/pdf";
import { draftVoiceOptions } from "../_lib/profileLibrary.mjs";
import { getStarleeArticle, type StarleeArticle } from "../_lib/starlee";
import { appendStarleeContext, CONTEXT_LIMIT, STARLEE_CONTEXT_PREFIX } from "../_lib/starleeContext.mjs";
import { scrubForFormat } from "../_lib/styleGuard";
import { acceptSuggestion, discardSuggestion, exportName, STUDIO_KEY, STUDIO_STARTERS, withStarter } from "../_lib/studioState";
import type { CanvasSelection, WritingFormat } from "../_lib/types";
import { countWords } from "../_lib/words";

const FORMATS: { id: WritingFormat; name: string }[] = [
  { id: "email", name: "Email" }, { id: "tweet", name: "Post / thread" }, { id: "blog", name: "Blog post" },
];

function download(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a"); link.href = url; link.download = filename;
  document.body.appendChild(link); link.click(); link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function WritingStudio() {
  const { active: draft, state, edit, saveError, loadError, learningId, notice, finish, setMemoryOpen, retrySave } = useStudio();
  const { samples } = useData();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [starleePickerId, setStarleePickerId] = useState<string | null>(null);
  const [attachingStarlee, setAttachingStarlee] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [focus, setFocus] = useState(false);
  const [blankId, setBlankId] = useState<string | null>(null);
  const canvas = useRef<HTMLTextAreaElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const requestInFlight = useRef(false);
  const uploadInFlight = useRef(false);

  useEffect(() => { setSelection(null); setError(""); setFeedback(""); setFocus(false); }, [draft?.id]);
  useEffect(() => { transcript.current?.scrollTo({ top: transcript.current.scrollHeight, behavior: "smooth" }); }, [draft?.turns.length, busyId]);

  async function requestDraft(instruction?: string) {
    if (!draft || requestInFlight.current || uploadInFlight.current) return;
    const request = (instruction ?? draft.composer).trim();
    if (!request) { composer.current?.focus(); return; }
    const snapshot = draft;
    const target: CanvasSelection | undefined = selection ? { ...selection, instruction: request } : undefined;
    requestInFlight.current = true;
    setBusyId(draft.id); setError(""); setFeedback("");
    try {
      const input = await buildDraftRequest({ voiceId: snapshot.voiceId, format: snapshot.format, request,
        context: snapshot.context.filter((c) => !c.id.startsWith(STARLEE_CONTEXT_PREFIX)).map((c) => `# ${c.name}\n\n${c.text}`).join("\n\n"),
        starleeContext: snapshot.context.filter((c) => c.id.startsWith(STARLEE_CONTEXT_PREFIX)).map((c) => c.text).join("\n\n"),
        history: discardSuggestion(snapshot).turns, canvas: snapshot.canvas, selection: target });
      const result = await generateText({ ...input, operation: snapshot.canvas ? "rewrite" : "draft" });
      const text = scrubForFormat(result.text, snapshot.format);
      if (!text.trim()) throw new Error("The model returned an empty draft. Your current text is unchanged; try again.");
      edit(snapshot.id, (current) => {
        const previous = discardSuggestion(current);
        const next = { ...previous, composer: instruction === undefined && current.composer === snapshot.composer ? "" : current.composer, title: current.title === "Untitled draft" ? request.slice(0, 65) : current.title,
          turns: [...previous.turns, { role: "user" as const, content: request }, { role: "assistant" as const, content: text }],
          updatedAt: Date.now(), done: false };
        // First draft appears directly. Every later change is an explicit, rejectable suggestion.
        if (!snapshot.canvas && !current.canvas && !target) return { ...next, canvas: text, baseline: text };
        return { ...next, suggestion: { base: snapshot.canvas, text, instruction: request, selection: target } };
      });
      setSelection(null);
      if (["MAX_TOKENS", "LENGTH"].includes(result.finishReason.toUpperCase())) setError("The model stopped at its length limit. Your draft was kept; ask it to continue.");
      else setFeedback(snapshot.canvas ? "Revision ready to review." : "");
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { requestInFlight.current = false; setBusyId(null); }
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
          if (text.length + attachments.reduce((n, c) => n + c.text.length, 0) > CONTEXT_LIMIT) throw new Error("context limit is 80,000 characters; attach a shorter extract");
          attachments.push({ id: crypto.randomUUID(), name: file.name, text });
        } catch (error) { errors.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`); }
      }
      edit(id, (d) => ({ ...d, context: attachments, updatedAt: Date.now() }));
      if (errors.length) setError(errors.join(" · "));
    } finally { uploadInFlight.current = false; setUploading(false); if (upload.current) upload.current.value = ""; }
  }

  async function attachStarlee(ids: string[]) {
    if (!draft || uploadInFlight.current || requestInFlight.current) return;
    uploadInFlight.current = true;
    setAttachingStarlee(true);
    try {
      const articles: StarleeArticle[] = [];
      for (const id of ids) {
        articles.push(await getStarleeArticle(id));
        appendStarleeContext(draft.context, articles);
      }
      edit(draft.id, (current) => ({
        ...current, context: appendStarleeContext(current.context, articles), updatedAt: Date.now(),
      }));
      setStarleePickerId((id) => id === draft.id ? null : id);
    } finally {
      uploadInFlight.current = false;
      setAttachingStarlee(false);
    }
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

  if (loadError) return <div className="studio-recovery"><h1>Could not open this studio</h1><p role="alert">{loadError}</p>
    <button className="studio-button" onClick={() => {
      let raw = "";
      try { raw = localStorage.getItem(STUDIO_KEY) ?? ""; } catch { raw = ""; }
      download(raw, "ghostwriter-recovery.json");
    }}>Export recovery copy</button></div>;
  if (!draft) return <div className="studio-recovery">Opening your writing studio…</div>;

  const busy = busyId === draft.id;
  const attaching = uploading || attachingStarlee;
  const starleeOpen = starleePickerId === draft.id;
  const failed = state?.jobs.filter((j) => j.status === "failed").length ?? 0;
  const selectedText = selection ? draft.canvas.slice(selection.start, selection.end) : "";
  const hasDraft = !!draft.canvas.trim();
  // Old history had no format metadata. Let the writer correct its inference
  // before editing/revising, without changing the scope of an edited draft.
  const canClassifyArchive = draft.id.startsWith("archive-") && draft.turns.length === 1 &&
    draft.canvas === draft.baseline && draft.segments.length === 0 && !draft.suggestion;
  const sampleCount = samples.filter((s) => (s.voiceId ?? "self") === draft.voiceId && (!s.format || s.format === draft.format)).length;
  const voiceSampleCount = samples.filter((s) => (s.voiceId ?? "self") === draft.voiceId).length;
  const documentOpen = hasDraft || blankId === draft.id;
  const sourcesHref = `/voice/profiles?voice=${encodeURIComponent(draft.voiceId)}`;
  const voices = draftVoiceOptions(samples, draft.voiceId);
  const controls = <div className="studio-format-row">
    <label><select aria-label="Writing voice" value={draft.voiceId} disabled={hasDraft || !!busyId} onChange={(e) => edit(draft.id, (d) => ({ ...d, voiceId: e.target.value }))}>
      {voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
    <label><select aria-label="Writing format" value={draft.format} disabled={(hasDraft && !canClassifyArchive) || !!busyId} onChange={(e) => edit(draft.id, (d) => ({ ...d, format: e.target.value as WritingFormat }))}>
      {FORMATS.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
  </div>;

  return <div className={`studio-workspace studio-restrained ${documentOpen ? "studio-has-document" : "studio-is-new"} ${focus && documentOpen ? "studio-focus" : ""}`}>
    <header className="studio-taskbar">
      <input aria-label="Draft title" value={draft.title} maxLength={100} onChange={(e) => edit(draft.id, (d) => ({ ...d, title: e.target.value, updatedAt: Date.now() }))} />
      {documentOpen && <div className="studio-finish-actions"><button disabled={!hasDraft} onClick={() => void complete("copy")}>Copy</button><button disabled={!hasDraft} onClick={() => void complete("export")}>Export</button>
        <button className="studio-button-primary" disabled={!hasDraft || draft.done} onClick={() => void complete("done")}>Done</button></div>}
    </header>
    {saveError && <div role="alert" className="studio-save-alert">{saveError} <button onClick={retrySave}>Retry saving</button></div>}
    <section className="studio-chat" aria-labelledby="conversation-title" onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); if (!busyId && !uploading) void attach(e.dataTransfer.files); }}>
      <header className="studio-chat-header">{documentOpen ? <><h2 id="conversation-title">Assistant</h2><Link href={sourcesHref}>Sources ({voiceSampleCount})</Link></> : <h1 id="conversation-title">New draft</h1>}</header>
      {!documentOpen && controls}
      {documentOpen && <details className="studio-brief-context"><summary>Context</summary><p>{draft.turns.find((turn) => turn.role === "user")?.content || "No initial context."}</p>
        {draft.context.map((item) => <details key={item.id}><summary>{item.name}</summary><p>{item.text}</p></details>)}</details>}
      {documentOpen && <details className="studio-conversation"><summary>Conversation</summary><div className="studio-transcript" ref={transcript} aria-live="polite" aria-relevant="additions">
        {draft.turns.map((turn, i) => <div key={i} className={`studio-turn studio-turn-${turn.role}`}>
          <span className="studio-overline">{turn.role === "user" ? "You" : "Ghostwriter"}</span>
          <p>{turn.content}</p>
        </div>)}
        {busy && <p className="studio-drafting" role="status"><span className="studio-status-dot has-evidence" />Writing in your voice…</p>}
      </div></details>}
      {documentOpen && !sampleCount && <Link className="studio-missing-sources" href={sourcesHref}>Add {FORMATS.find((f) => f.id === draft.format)?.name.toLowerCase()} samples</Link>}
      <div className="studio-composer-area">
        {selection && <div className="studio-selection"><span>Revising selection · {countWords(selectedText)} words</span><button aria-label="Clear selection" onClick={() => setSelection(null)}>×</button></div>}
        {draft.context.length > 0 && <div className="studio-attachments">{draft.context.map((c) => <span key={c.id}>{c.name}<button aria-label={`Remove ${c.name}`} disabled={!!busyId || attaching}
          onClick={() => edit(draft.id, (d) => ({ ...d, context: d.context.filter((a) => a.id !== c.id) }))}>×</button></span>)}</div>}
        <form onSubmit={(e) => { e.preventDefault(); void requestDraft(); }} className="studio-composer">
          <label className="sr-only" htmlFor="context-dump">Context and writing instructions</label>
          <textarea id="context-dump" ref={composer} rows={documentOpen ? 4 : 8} value={draft.composer} maxLength={30_000} disabled={!!busyId}
            onChange={(e) => edit(draft.id, (d) => ({ ...d, composer: e.target.value }))}
            placeholder={selection ? "How should this passage change?" : documentOpen ? "Ask for a change…" : "What do you want to write? Add context, notes or a rough draft."}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void requestDraft(); } }} />
          <div><div className="studio-context-sources">
            <button type="button" className="studio-attach" title="Attach PDF, text or Markdown" onClick={() => upload.current?.click()} disabled={!!busyId || attaching}>{uploading ? "Reading files…" : "+ Add context"}</button>
            <button type="button" className="studio-attach" aria-expanded={starleeOpen} aria-controls={starleeOpen ? "studio-starlee" : undefined}
              disabled={!!busyId || attaching} onClick={() => setStarleePickerId(starleeOpen ? null : draft.id)}>From Starlee</button>
          </div>
            <button type="submit" className="studio-send" disabled={!!busyId || attaching || !draft.composer.trim()} aria-label={selection ? "Revise selection" : hasDraft ? "Propose revision" : "Write draft"}>{busy ? "Writing…" : selection ? "Revise selection ↑" : hasDraft ? "Suggest edit ↑" : "Draft ↑"}</button></div>
        </form>
        {starleeOpen && <StarleePicker key={draft.id} busy={!!busyId || attaching} attaching={attachingStarlee} onAttach={attachStarlee}
          attached={new Set(draft.context.filter((c) => c.id.startsWith(STARLEE_CONTEXT_PREFIX)).map((c) => c.id.slice(STARLEE_CONTEXT_PREFIX.length)))} />}
        <input ref={upload} className="sr-only" type="file" multiple accept=".pdf,.txt,.md,.markdown" onChange={(e) => { if (e.target.files) void attach(e.target.files); }} />
      </div>
      {!documentOpen && <div className="studio-brief-bottom"><button onClick={() => setBlankId(draft.id)}>Open a blank document</button>
        <details className="studio-starters"><summary>Starting points</summary>{STUDIO_STARTERS.map(({ format, instruction }) =>
          <button key={format} disabled={!!busyId} onClick={() => { edit(draft.id, (d) => withStarter(d, format, instruction)); composer.current?.focus(); }}>{instruction}</button>)}</details>
        {!sampleCount && <Link href={sourcesHref}>Add writing to {voices.find((v) => v.id === draft.voiceId)?.name ?? "this voice"}</Link>}</div>}
    </section>

    {documentOpen && <section className="studio-canvas" aria-label="Editable draft canvas">
      <header className="studio-document-header">{controls}
        {selection && <button className="studio-focus-toggle" disabled={!!busyId} onClick={() => void requestDraft("Tighten this passage, keeping my meaning and voice.")}>Tighten selection</button>}
        <button className="studio-focus-toggle" aria-pressed={focus} onClick={() => setFocus(!focus)}>{focus ? "Show assistant" : "Focus"}</button>
      </header>
      {draft.suggestion && <div className="studio-revision" aria-label="Proposed revision"><div className="studio-section-heading"><strong>{draft.suggestion.selection ? "A revision to your selection" : "A proposed revision"}</strong><span>Your text is unchanged</span></div>
        <p className="studio-revision-instruction">{draft.suggestion.instruction}</p><div className="studio-revision-text">{draft.suggestion.text}</div>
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
    <div className="studio-bottom-status" role="status" aria-live="polite">
      {error ? <span className="studio-error" role="alert">{error}</span> : learningId ? <span>Learning from your edits…</span> : <span>{feedback || notice}</span>}
      {failed > 0 ? <button onClick={() => setMemoryOpen(true)}>{failed} learning {failed === 1 ? "retry" : "retries"} waiting</button> : notice && <Link href={`${sourcesHref}&tab=voice`}>View preferences</Link>}
    </div>
  </div>;
}
