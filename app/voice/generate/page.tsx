"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { isTauri, invoke } from "@tauri-apps/api/core";
import { useStudio } from "../_components/StudioProvider";
import { useData } from "../_lib/DataProvider";
import { buildDraftRequest } from "../_lib/prompt";
import { generateText } from "../_lib/openai";
import { extractPdfText, isPdfFile } from "../_lib/pdf";
import { listVoices } from "../_lib/storage";
import { scrubForFormat } from "../_lib/styleGuard";
import { acceptSuggestion, exportName, STUDIO_KEY, withStarter } from "../_lib/studioState";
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
  const [voices, setVoices] = useState([{ id: "self", name: "My voice" }]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [focus, setFocus] = useState(false);
  const [fontSize, setFontSize] = useState(19);
  const canvas = useRef<HTMLTextAreaElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const requestInFlight = useRef(false);
  const uploadInFlight = useRef(false);

  useEffect(() => { listVoices().then(setVoices).catch(() => {}); }, [samples]);
  useEffect(() => { setSelection(null); setError(""); setFeedback(""); }, [draft?.id]);
  useEffect(() => { transcript.current?.scrollTo({ top: transcript.current.scrollHeight, behavior: "smooth" }); }, [draft?.turns.length, busyId]);

  async function requestDraft(instruction?: string) {
    if (!draft || requestInFlight.current || uploading) return;
    const request = (instruction ?? draft.composer).trim();
    if (!request) { composer.current?.focus(); return; }
    const snapshot = draft;
    const target: CanvasSelection | undefined = selection ? { ...selection, instruction: request } : undefined;
    requestInFlight.current = true;
    setBusyId(draft.id); setError(""); setFeedback("");
    try {
      const input = await buildDraftRequest({ voiceId: snapshot.voiceId, format: snapshot.format, request,
        context: snapshot.context.map((c) => `# ${c.name}\n\n${c.text}`).join("\n\n"),
        history: snapshot.turns, canvas: snapshot.canvas, selection: target });
      const result = await generateText({ ...input, operation: snapshot.canvas ? "rewrite" : "draft" });
      const text = scrubForFormat(result.text, snapshot.format);
      if (!text.trim()) throw new Error("The model returned an empty draft. Your current text is unchanged; try again.");
      edit(snapshot.id, (current) => {
        const next = { ...current, composer: instruction === undefined && current.composer === snapshot.composer ? "" : current.composer, title: current.title === "Untitled draft" ? request.slice(0, 65) : current.title,
          turns: [...current.turns, { role: "user" as const, content: request }, { role: "assistant" as const, content: text }],
          updatedAt: Date.now(), done: false };
        // First draft appears directly. Every later change is an explicit, rejectable suggestion.
        if (!snapshot.canvas && !current.canvas && !target) return { ...next, canvas: text, baseline: text };
        return { ...next, suggestion: { base: snapshot.canvas, text, instruction: request, selection: target } };
      });
      setSelection(null);
      if (["MAX_TOKENS", "LENGTH"].includes(result.finishReason.toUpperCase())) setError("The model stopped at its length limit. Your draft was kept; ask it to continue.");
      else setFeedback(snapshot.canvas ? "Revision ready to review." : "Your draft is ready. Make it yours.");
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
      setFeedback(action === "copy" ? "Copied. Your edits are ready to learn from." : action === "export" ? "Exported. Your edits are ready to learn from." : "Done. Your final draft is saved on this device.");
    } catch (error) { setError(action === "copy" ? "Could not copy. Select the text and copy with your keyboard, or export it instead." : error instanceof Error ? error.message : String(error)); }
  }

  if (loadError) return <div className="studio-recovery"><h1>Could not open this studio</h1><p role="alert">{loadError}</p>
    <button className="studio-button" onClick={() => download(localStorage.getItem(STUDIO_KEY) ?? "", "ghostwriter-recovery.json")}>Export recovery copy</button></div>;
  if (!draft) return <div className="studio-recovery">Opening your writing studio…</div>;

  const busy = busyId === draft.id;
  const failed = state?.jobs.filter((j) => j.status === "failed").length ?? 0;
  const selectedText = selection ? draft.canvas.slice(selection.start, selection.end) : "";
  const hasDraft = !!draft.canvas.trim();
  // Old history had no format metadata. Let the writer correct its inference
  // before editing/revising, without changing the scope of an edited draft.
  const canClassifyArchive = draft.id.startsWith("archive-") && draft.turns.length === 1 &&
    draft.canvas === draft.baseline && draft.segments.length === 0 && !draft.suggestion;
  const sampleCount = samples.filter((s) => (s.voiceId ?? "self") === draft.voiceId && (!s.format || s.format === draft.format)).length;

  return <div className={`studio-workspace ${focus ? "studio-focus" : ""}`}>
    {saveError && <div role="alert" className="studio-save-alert">{saveError} <button onClick={retrySave}>Retry saving</button></div>}
    <section className="studio-chat" aria-labelledby="conversation-title" onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); if (!busyId && !uploading) void attach(e.dataTransfer.files); }}>
      <header className="studio-chat-header"><p className="studio-overline">A little context. Your own voice.</p><h1 id="conversation-title">What are we writing?</h1>
        <p>Rough thoughts in. Something that sounds like you out.</p></header>
      <div className="studio-format-row">
        <label>Format<select aria-label="Writing format" value={draft.format} disabled={(hasDraft && !canClassifyArchive) || !!busyId} onChange={(e) => edit(draft.id, (d) => ({ ...d, format: e.target.value as WritingFormat }))}>
          {FORMATS.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
        <label>Voice<select aria-label="Writing voice" value={draft.voiceId} disabled={hasDraft || !!busyId} onChange={(e) => edit(draft.id, (d) => ({ ...d, voiceId: e.target.value }))}>
          {voices.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></label>
      </div>
      <div className="studio-voice-evidence"><span className={`studio-status-dot ${sampleCount ? "has-evidence" : ""}`} />
        {sampleCount ? `${sampleCount} writing ${sampleCount === 1 ? "sample" : "samples"} behind this voice` : "No samples for this voice yet"}
        <button onClick={() => setMemoryOpen(true)}>{sampleCount ? "View" : "Add writing"}</button></div>
      <div className="studio-transcript" ref={transcript} aria-live="polite" aria-relevant="additions">
        {draft.turns.length === 0 && <div className="studio-chat-empty"><span className="studio-spark" aria-hidden>✳</span><h2>Start anywhere.</h2>
          <p>Paste a thread, drop in your notes, or tell me the thing you can’t quite put into words.</p>
          <div className="studio-starters">{([
            ["email", "Turn these messy notes into an email"], ["tweet", "Help me make a point in a short post"], ["blog", "Find the story in these ideas"],
          ] as const).map(([format, text]) =>
            <button key={format} disabled={hasDraft || !!busyId} onClick={() => { edit(draft.id, (d) => withStarter(d, format, text)); composer.current?.focus(); }}>{text}<span aria-hidden>↗</span></button>)}</div>
        </div>}
        {draft.turns.map((turn, i) => <div key={i} className={`studio-turn studio-turn-${turn.role}`}>
          <span className="studio-overline">{turn.role === "user" ? "You" : "Ghostwriter"}</span>
          {turn.role === "user" ? <p>{turn.content}</p> : <><p>{i === 1 ? "Your draft is on the canvas. Edit it directly, or tell me what to change." : "I’ve proposed a revision. Review it on the canvas before applying."}</p>
            <details><summary>See generated text</summary><p>{turn.content}</p></details></>}
        </div>)}
        {busy && <p className="studio-drafting" role="status"><span className="studio-status-dot has-evidence" />Writing in your voice…</p>}
      </div>
      <div className="studio-composer-area">
        {selection && <div className="studio-selection"><span>Revising selection · {countWords(selectedText)} words</span><button aria-label="Clear selection" onClick={() => setSelection(null)}>×</button></div>}
        {draft.context.length > 0 && <div className="studio-attachments">{draft.context.map((c) => <span key={c.id}>{c.name}<button aria-label={`Remove ${c.name}`} disabled={!!busyId || uploading}
          onClick={() => edit(draft.id, (d) => ({ ...d, context: d.context.filter((a) => a.id !== c.id) }))}>×</button></span>)}</div>}
        <form onSubmit={(e) => { e.preventDefault(); void requestDraft(); }} className="studio-composer">
          <label className="sr-only" htmlFor="context-dump">Context and writing instructions</label>
          <textarea id="context-dump" ref={composer} rows={4} value={draft.composer} maxLength={30_000} disabled={!!busyId}
            onChange={(e) => edit(draft.id, (d) => ({ ...d, composer: e.target.value }))}
            placeholder={selection ? "How should this passage change?" : hasDraft ? "Keep going. What should change?" : "Tell me what’s on your mind…"}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void requestDraft(); } }} />
          <div><button type="button" className="studio-attach" onClick={() => upload.current?.click()} disabled={!!busyId || uploading}>{uploading ? "Reading files…" : "+ Add context"}</button>
            <button type="submit" className="studio-send" disabled={!!busyId || uploading || !draft.composer.trim()} aria-label={selection ? "Revise selection" : hasDraft ? "Propose revision" : "Write draft"}>{busy ? "Writing…" : selection ? "Revise selection ↑" : hasDraft ? "Revise ↑" : "Write draft ↑"}</button></div>
        </form>
        <input ref={upload} className="sr-only" type="file" multiple accept=".pdf,.txt,.md,.markdown" onChange={(e) => { if (e.target.files) void attach(e.target.files); }} />
        <p className="studio-composer-hint">{selection ? "Only the selected passage will be revised." : "PDF, text or Markdown · ⌘ / Ctrl + Enter to write"}</p>
      </div>
    </section>

    <section className="studio-canvas" aria-label="Editable draft canvas">
      <header className="studio-document-header"><div><p className="studio-overline">{FORMATS.find((f) => f.id === draft.format)?.name} <span aria-hidden> / </span> {draft.done ? "Finished" : "Work in progress"}</p>
        <input aria-label="Draft title" value={draft.title} maxLength={100} onChange={(e) => edit(draft.id, (d) => ({ ...d, title: e.target.value, updatedAt: Date.now() }))} /></div>
        <button className="studio-focus-toggle" aria-pressed={focus} onClick={() => setFocus(!focus)}>{focus ? "Show chat" : "Focus"}</button>
      </header>
      <div className="studio-document-toolbar"><div className="studio-document-tools"><span className="font-serif">Newsreader</span><span aria-hidden>│</span>
        <button aria-label="Decrease text size" disabled={fontSize <= 15} onClick={() => setFontSize(Math.max(15, fontSize - 1))}>A−</button>
        <button aria-label="Increase text size" disabled={fontSize >= 26} onClick={() => setFontSize(Math.min(26, fontSize + 1))}>A+</button>
        {selection && <><span aria-hidden>│</span><button disabled={!!busyId} onClick={() => void requestDraft("Tighten this passage, keeping my meaning and voice.")}>Tighten selection</button></>}
      </div><span className="studio-save-status" role="status">{saveError ? "Not saved" : "Saved on this device"}</span></div>
      {draft.suggestion && <div className="studio-revision" aria-label="Proposed revision"><div className="studio-section-heading"><strong>{draft.suggestion.selection ? "A revision to your selection" : "A proposed revision"}</strong><span>Your text is unchanged</span></div>
        <p className="studio-revision-instruction">{draft.suggestion.instruction}</p><div className="studio-revision-text">{draft.suggestion.text}</div>
        {draft.canvas !== draft.suggestion.base && <p className="studio-error">You’ve edited since this request. Discard and ask again to preserve your latest text.</p>}
        <div className="studio-revision-actions"><button className="studio-button studio-button-primary" disabled={draft.canvas !== draft.suggestion.base} onClick={() => {
          try { edit(draft.id, acceptSuggestion); setSelection(null); setFeedback("Revision applied. Your earlier manual edits are kept for learning."); }
          catch (error) { setError(error instanceof Error ? error.message : String(error)); }
        }}>Apply revision</button><button className="studio-button" onClick={() => edit(draft.id, (d) => ({ ...d, suggestion: undefined }))}>Keep my draft</button></div>
      </div>}
      <div className={`studio-paper-wrap ${!hasDraft ? "is-empty" : ""}`}>
        {!hasDraft && <div className="studio-paper-empty" aria-hidden><span>YOUR WORDS, WITHOUT THE BLANK PAGE.</span><h2>A place for your next thought.</h2><p>Give Ghostwriter a little context.<br />Your first draft will appear here, ready to make your own.</p></div>}
        <textarea ref={canvas} className="studio-paper" aria-label="Draft text" spellCheck value={draft.canvas} style={{ fontSize }}
          onChange={(e) => { setSelection(null); edit(draft.id, (d) => ({ ...d, canvas: e.target.value, done: false, updatedAt: Date.now() })); }}
          onSelect={(e) => { const { selectionStart: start, selectionEnd: end } = e.currentTarget; setSelection(end > start ? { start, end } : null); }} />
      </div>
      <footer className="studio-document-footer"><div className="studio-counts">{countWords(draft.canvas).toLocaleString()} words{draft.format === "tweet" && <> · {Array.from(draft.canvas).length.toLocaleString()} characters</>}
        {draft.format === "blog" && hasDraft && <> · {Math.max(1, Math.ceil(countWords(draft.canvas) / 220))} min read</>}</div>
        <div className="studio-finish-actions"><button disabled={!hasDraft} onClick={() => void complete("copy")}>Copy</button><button disabled={!hasDraft} onClick={() => void complete("export")}>Export .md</button>
          <button className="studio-button-primary" disabled={!hasDraft || draft.done} onClick={() => void complete("done")}>{draft.done ? "Done ✓" : "Mark done"}</button></div>
      </footer>
    </section>
    <div className="studio-bottom-status" role="status" aria-live="polite">
      {error ? <span className="studio-error" role="alert">{error}</span> : learningId ? <span>Learning from your edits in the background…</span> : <span>{feedback || notice || "Your draft. Your final say."}</span>}
      {(failed > 0 || notice) && <button onClick={() => setMemoryOpen(true)}>{failed ? `${failed} learning ${failed === 1 ? "retry" : "retries"} waiting` : "View memory →"}</button>}
      {draft.format === "email" && hasDraft && <span className="studio-email-handoff">Copy your finished email into your mail app. Nothing is sent automatically.</span>}
      {!sampleCount && !hasDraft && <Link href="/voice/samples">Add a sample to get closer to your voice →</Link>}
    </div>
  </div>;
}
