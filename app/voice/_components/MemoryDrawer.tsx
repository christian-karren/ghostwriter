"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { preferenceScopes } from "../_lib/corrections";
import { useData } from "../_lib/DataProvider";
import { voiceTraits } from "../_lib/voiceTraits.mjs";
import { saveCorrectionsDigest, deleteCorrection, loadCorrections } from "../_lib/storage";
import { useStudio } from "./StudioProvider";

export function MemoryDrawer() {
  const { memoryOpen, setMemoryOpen, state, active, notice, learningId, proposeEdit, confirmProposal, dismissProposal, purgeLearningCopy } = useStudio();
  const { samples, profile, corrections, refreshCorrections } = useData();
  const ref = useRef<HTMLDialogElement>(null);
  const [digest, setDigest] = useState("");
  const guidanceBaseline = useRef("");
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (memoryOpen) { guidanceBaseline.current = corrections.digest; setDigest(corrections.digest); ref.current?.showModal(); }
    else ref.current?.close();
    // Opening takes a snapshot so refreshes do not overwrite an in-progress edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memoryOpen]);

  async function saveDigest() {
    setBusy(true); setError(""); setFeedback("");
    try {
      await saveCorrectionsDigest({ markdown: digest, sourceCorrectionIds: corrections.corrections.filter((c) => !c.format).map((c) => c.id), force: true });
      guidanceBaseline.current = digest;
      await refreshCorrections();
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  async function forget(id: string) {
    if (digest !== guidanceBaseline.current) {
      setError("Save or discard your guidance changes before forgetting lessons.");
      return;
    }
    setBusy(true); setError(""); setFeedback("");
    try {
      await deleteCorrection(id);
      const purged = await purgeLearningCopy(id);
      setFeedback(purged ? "Preference forgotten and its learning copy was removed. Your draft document is unchanged."
        : "Preference forgotten. Retry saving the studio to remove the learning copy from device storage. Your draft document is unchanged.");
      const latest = await loadCorrections();
      // Forget is an explicit memory change. Refresh the untouched editor too,
      // so saving it later cannot resurrect guidance derived from deleted rules.
      guidanceBaseline.current = latest.digest;
      setDigest(latest.digest);
      await refreshCorrections();
    }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  }

  const proposed = state?.jobs.filter((j) => j.status === "proposed") ?? [];
  const legacy = state?.jobs.filter((j) => j.status === "pending" || j.status === "failed") ?? [];
  return <dialog ref={ref} className="studio-memory" aria-labelledby="memory-title" onClose={() => setMemoryOpen(false)}
    onClick={(event) => { if (event.target === event.currentTarget) setMemoryOpen(false); }}>
    <div className="studio-memory-inner">
      <header><h2 id="memory-title">Voice &amp; memory</h2>
        <button onClick={() => setMemoryOpen(false)} aria-label="Close voice and memory">×</button></header>
      <section><div className="studio-section-heading"><h3>Writing samples</h3><Link href="/voice/samples" onClick={() => setMemoryOpen(false)}>Manage samples →</Link></div>
        <p>{samples.length} {samples.length === 1 ? "sample" : "samples"} · {samples.reduce((n, s) => n + s.wordCount, 0).toLocaleString()} words</p>
        <div className="studio-sample-chips">{samples.slice(0, 6).map((s) => <span key={s.id}>{s.name}</span>)}</div>
      </section>
      {profile?.profile && <section><h3>Your voice profile</h3><p className="studio-memory-prose">{profile.userEdited ? profile.profile : voiceTraits(profile.profile).join("\n")}</p></section>}
      <section><div className="studio-section-heading"><h3>Proposed preferences</h3>
        {active?.voiceId === "self" && <button disabled={busy || !!learningId} onClick={() => {
          setError(""); setFeedback(""); proposeEdit(active.id);
        }}>Remember this edit</button>}</div>
        <p>Edits stay in their drafts unless you choose to remember a preference.</p>
        {proposed.map((job) => <PreferenceProposal key={job.id} summary={job.summary ?? "You edited this draft."}
          before={job.before ?? job.draft} after={job.after ?? job.rewrite} proposedRule={job.proposedRule ?? ""}
          format={preferenceScopes[job.format].plural} disabled={busy || !!learningId} saving={job.id === learningId}
          onRemember={async (rule) => { setError(""); setFeedback(""); await confirmProposal(job.id, rule); }}
          onDismiss={() => { setError(""); setFeedback(""); dismissProposal(job.id); }} />)}
        {legacy.map((job) => <div key={job.id} className="studio-lesson-set">
          <p className="text-sm">An edit queued by an earlier version. It will not be learned automatically.</p>
          <button className="studio-button" disabled={busy || !!learningId}
            onClick={() => { setError(""); setFeedback(""); dismissProposal(job.id); }}>Only this draft</button>
        </div>)}
        {proposed.length === 0 && legacy.length === 0 && <p className="studio-muted">No proposed preferences.</p>}
      </section>
      {(feedback || notice) && <p role="status" className="text-sm">{feedback || notice}</p>}
      <section><h3>Learned from your edits</h3>
        {corrections.corrections.length === 0 && <p className="studio-muted">No saved preferences yet.</p>}
        {corrections.corrections.map((c) => <div key={c.id} className="studio-lesson-set">
          <div className="studio-section-heading"><span className="studio-overline">{c.format ? preferenceScopes[c.format].label : "General"} · {new Date(c.createdAt).toLocaleDateString()}</span>
            <button disabled={!state || busy || !!learningId} aria-label={`Forget preferences from ${c.request.slice(0, 40)}`} onClick={() => void forget(c.id)}>Forget</button></div>
          <ul>{c.lessons.map((lesson, i) => <li key={i}>{lesson}</li>)}</ul>
          <details className="mt-3 text-xs">
            <summary className="cursor-pointer">View source edit</summary>
            <SourceEdit before={c.draft} after={c.rewrite} />
          </details>
        </div>)}
      </section>
      <section><h3>General guidance</h3><p>Applies across voices and formats.</p>
        <textarea aria-label="Editable writing guidance" value={digest} onChange={(e) => setDigest(e.target.value)} rows={7} placeholder="What should Ghostwriter always remember about your writing?" />
        <button className="studio-button" onClick={() => void saveDigest()} disabled={busy || !!learningId}>{busy ? "Saving…" : "Save guidance"}</button>
        {digest !== guidanceBaseline.current && <button className="studio-button" disabled={busy || !!learningId} onClick={() => {
          guidanceBaseline.current = corrections.digest; setDigest(corrections.digest); setError("");
        }}>Discard guidance changes</button>}
      </section>
      {error && <p role="alert" className="studio-error">{error}</p>}
    </div>
  </dialog>;
}

function PreferenceProposal({ summary, before, after, proposedRule, format, disabled, saving, onRemember, onDismiss }: {
  summary: string; before: string; after: string; proposedRule: string; format: string; disabled: boolean; saving: boolean;
  onRemember: (rule: string) => Promise<void>; onDismiss: () => void;
}) {
  const [rule, setRule] = useState(proposedRule);
  const [error, setError] = useState("");

  async function remember() {
    setError("");
    try { await onRemember(rule); }
    catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  }

  return <div className="studio-lesson-set text-sm">
    <p>{summary}</p>
    <SourceEdit before={before} after={after} />
    <label className="mt-3 block">Proposed rule
      <textarea value={rule} onChange={(event) => setRule(event.target.value)} disabled={disabled} rows={2} />
    </label>
    <div className="flex flex-wrap items-center gap-2">
      <button className="studio-button" disabled={disabled} onClick={onDismiss}>Only this draft</button>
      <button className="studio-button" disabled={disabled || !rule.trim()} onClick={() => void remember()}>{saving ? "Remembering…" : `Remember for ${format}`}</button>
    </div>
    {error && <p role="alert" className="studio-error">{error}</p>}
  </div>;
}

function SourceEdit({ before, after }: { before: string; after: string }) {
  return <dl className="mt-2 space-y-2 text-xs">
    <div><dt className="studio-overline">Before</dt><dd className="whitespace-pre-wrap break-words">{before || "Nothing"}</dd></div>
    <div><dt className="studio-overline">After</dt><dd className="whitespace-pre-wrap break-words">{after || "Nothing"}</dd></div>
  </dl>;
}
