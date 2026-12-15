"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { useData } from "../_lib/DataProvider";
import { saveCorrectionsDigest, deleteCorrection, loadCorrections } from "../_lib/storage";
import { useStudio } from "./StudioProvider";

export function MemoryDrawer() {
  const { memoryOpen, setMemoryOpen, state, change, learningId } = useStudio();
  const { samples, profile, corrections, refreshCorrections } = useData();
  const ref = useRef<HTMLDialogElement>(null);
  const [digest, setDigest] = useState("");
  const guidanceBaseline = useRef("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (memoryOpen) { guidanceBaseline.current = corrections.digest; setDigest(corrections.digest); ref.current?.showModal(); }
    else ref.current?.close();
    // Opening takes a snapshot; background learning must not overwrite an in-progress edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memoryOpen]);

  async function saveDigest() {
    setBusy(true); setError("");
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
    setBusy(true); setError("");
    try {
      await deleteCorrection(id);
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

  const failed = state?.jobs.filter((j) => j.status === "failed") ?? [];
  return <dialog ref={ref} className="studio-memory" aria-labelledby="memory-title" onClose={() => setMemoryOpen(false)}
    onClick={(event) => { if (event.target === event.currentTarget) setMemoryOpen(false); }}>
    <div className="studio-memory-inner">
      <header><div><p className="studio-overline">The voice behind your drafts</p><h2 id="memory-title">Voice &amp; memory</h2></div>
        <button onClick={() => setMemoryOpen(false)} aria-label="Close voice and memory">×</button></header>
      <section><div className="studio-section-heading"><h3>Writing samples</h3><Link href="/voice/samples" onClick={() => setMemoryOpen(false)}>Manage samples →</Link></div>
        <p>{samples.length} {samples.length === 1 ? "sample" : "samples"} · {samples.reduce((n, s) => n + s.wordCount, 0).toLocaleString()} words of evidence</p>
        {samples.length === 0 && <p>Add a few things you actually wrote. Drafting works without them, but it won’t yet sound like you.</p>}
        <div className="studio-sample-chips">{samples.slice(0, 6).map((s) => <span key={s.id}>{s.name}</span>)}</div>
      </section>
      {profile?.profile && <section><h3>Your voice profile</h3><p className="studio-memory-prose">{profile.profile}</p></section>}
      {failed.length > 0 && <section><h3>Edits waiting to be learned</h3><p>Your writing is safe. Learning couldn’t finish; retry when drafting is available.</p>
        {failed.map((job) => <div key={job.id} className="studio-failed-job"><p>{job.error}</p><button className="studio-button" disabled={!!learningId}
          onClick={() => change((s) => ({ ...s, jobs: s.jobs.map((j) => j.id === job.id ? { ...j, status: "pending", error: undefined } : j) }))}>Retry learning</button></div>)}
      </section>}
      <section><h3>Learned from your edits</h3><p>Finishing a draft teaches meaningful changes, not typos. Remove an unhelpful lesson set anytime.</p>
        {corrections.corrections.length === 0 && <p className="studio-muted">No lessons yet. Edit a draft, then Copy, Export or Mark done.</p>}
        {corrections.corrections.map((c) => <div key={c.id} className="studio-lesson-set">
          <div className="studio-section-heading"><span className="studio-overline">{c.format ?? "General"} · {new Date(c.createdAt).toLocaleDateString()}</span>
            <button disabled={busy || !!learningId} aria-label={`Forget lessons from ${c.request.slice(0, 40)}`} onClick={() => void forget(c.id)}>Forget</button></div>
          <ul>{c.lessons.map((lesson, i) => <li key={i}>{lesson}</li>)}</ul>
        </div>)}
      </section>
      <section><h3>General guidance</h3><p>Hand-edit your shared writing guidance. Automatic learning won’t overwrite it.</p>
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
