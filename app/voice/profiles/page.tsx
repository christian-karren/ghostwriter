"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useId, useState } from "react";
import { SampleImport } from "../_components/SampleImport";
import { useStudio } from "../_components/StudioProvider";
import { inputClass, textareaClass } from "../_components/ui";
import { useData } from "../_lib/DataProvider";
import { readScopedProfile, refreshScopedProfile } from "../_lib/profile";
import { profileDraftFormat, profileHref, profileIds, profileName } from "../_lib/profileLibrary.mjs";
import { FORMATS, sampleFormat } from "../_lib/scopedVoice.mjs";
import { deleteCorrection, deleteSample, hydrateSamples, readSample, updateSample } from "../_lib/storage";
import { newDraft } from "../_lib/studioState";
import type { Sample, SampleMeta, WritingFormat } from "../_lib/types";
import "./profiles.css";

const path = "/voice/profiles";
const label: Record<WritingFormat, string> = { email: "Email", tweet: "Post / thread", blog: "Blog post" };
const belongsTo = (sample: SampleMeta, id: string) => (sample.voiceId ?? "self") === id;
const documentCount = (count: number) => `${count} document${count === 1 ? "" : "s"}`;
const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export default function ProfilesPage() {
  return <div className="profiles-page">
    <Suspense fallback={<p role="status">Loading profiles…</p>}><Profiles /></Suspense>
  </div>;
}

function Profiles() {
  const params = useSearchParams();
  const { samples, refreshSamples } = useData();
  const router = useRouter();
  const ids = profileIds(samples);
  const voiceId = params.get("voice");

  if (params.get("new") === "1") return <>
    <Breadcrumb name="New profile" />
    <header className="profiles-heading"><div><h1>New author profile</h1>
      <p>Add writing by the author. The first saved source creates the profile.</p></div></header>
    <SampleImport targetVoice="new" onSaved={async (id, complete) => {
      await refreshSamples();
      if (complete) router.replace(profileHref(id));
    }} />
  </>;

  if (voiceId && ids.includes(voiceId)) return <ProfileDetail key={voiceId} voiceId={voiceId}
    voiceTab={params.get("tab") === "voice"} sources={samples.filter((s) => belongsTo(s, voiceId))} />;
  return <>
    <header className="profiles-heading"><div><h1>Voice profiles</h1>
      <p>Manage the writing each voice draws from.</p></div>
      <div className="profiles-actions">
        <Link className="profiles-button profiles-quiet" href="/voice/blind-test">Blind Test</Link>
        <Link className="profiles-button" href={path + "?new=1"}>New author profile</Link>
      </div>
    </header>
    {voiceId && <p className="profiles-empty" role="status">That profile has no saved sources or could not be found.</p>}
    <ul className="profiles-list">
      {ids.map((id) => <li className="profiles-row" key={id}>
        <div className="profiles-identity">
          <ProfileMark voiceId={id} />
          <div><Link className="profiles-name" href={profileHref(id)}>{profileName(id)}</Link>
            <p className="profiles-meta">{id === "self" ? "Personal" : "Author"} · {documentCount(samples.filter((s) => belongsTo(s, id)).length)}</p></div>
        </div>
        <WriteButton voiceId={id} sources={samples.filter((s) => belongsTo(s, id))} />
      </li>)}
    </ul>
  </>;
}

function Breadcrumb({ name }: { name: string }) {
  return <nav aria-label="Breadcrumb" className="profiles-crumb"><Link href={path}>Voice profiles</Link><span aria-hidden="true">/</span><span aria-current="page">{name}</span></nav>;
}

function ProfileMark({ voiceId }: { voiceId: string }) {
  const initials = profileName(voiceId).split(/\s+/).filter(Boolean).slice(0, 2).map((part) => Array.from(part)[0]).join("");
  return <span className="profiles-mark" aria-hidden="true">{initials}</span>;
}

function WriteButton({ voiceId, sources, primary = false }: { voiceId: string; sources: SampleMeta[]; primary?: boolean }) {
  const studio = useStudio();
  const router = useRouter();
  return <button className={`profiles-button${primary ? " profiles-primary" : ""}`} disabled={!studio.state}
    aria-label={`Write with ${profileName(voiceId)}`} onClick={() => {
      const draft = { ...newDraft(profileDraftFormat(sources)), voiceId };
      studio.change((state) => ({ ...state, activeId: draft.id, drafts: [draft, ...state.drafts] }));
      router.push("/voice/generate");
    }}>Write <span aria-hidden="true">↗</span></button>;
}

function ProfileDetail({ voiceId, voiceTab, sources }: { voiceId: string; voiceTab: boolean; sources: SampleMeta[] }) {
  const router = useRouter();
  const [importing, setImporting] = useState(false);
  const [openId, setOpenId] = useState<string>();
  const name = profileName(voiceId);
  const selectDocument = (id?: string) => {
    setOpenId(id);
    setImporting(!id);
    router.push(profileHref(voiceId), { scroll: false });
  };
  return <>
    <Breadcrumb name={name} />
    <header className="profiles-heading"><div className="profiles-identity"><ProfileMark voiceId={voiceId} />
      <div><h1>{name}</h1><p>{voiceId === "self" ? "Personal" : "Author"} · {documentCount(sources.length)}</p></div>
    </div><WriteButton voiceId={voiceId} sources={sources} primary /></header>
    <nav className="profiles-tabs" aria-label="Profile section">
      <Link aria-current={!voiceTab ? "page" : undefined} href={profileHref(voiceId)} scroll={false}>Documents</Link>
      <Link aria-current={voiceTab ? "page" : undefined} href={profileHref(voiceId, "voice")} scroll={false}>Voice &amp; preferences</Link>
    </nav>
    <div hidden={voiceTab}>
      <Documents voiceId={voiceId} sources={sources} importing={importing} setImporting={setImporting} openId={openId} setOpenId={setOpenId} />
    </div>
    {voiceTab && <Evidence voiceId={voiceId} sources={sources} selectDocument={selectDocument} />}
  </>;
}

function Documents({ voiceId, sources, importing, setImporting, openId, setOpenId }: {
  voiceId: string; sources: SampleMeta[]; importing: boolean; setImporting: (value: boolean) => void;
  openId?: string; setOpenId: (id?: string) => void;
}) {
  const { refreshSamples } = useData();
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState(false);
  async function remove(source: SampleMeta) {
    if (!window.confirm(`Remove “${source.name}” from this voice profile?`)) return;
    setError(""); setRemoving(true);
    try {
      await deleteSample(source.id);
      if (openId === source.id) setOpenId();
      await refreshSamples();
    } catch (error) { setError(errorText(error)); }
    finally { setRemoving(false); }
  }
  return <section className="profiles-section" aria-label="Documents">
    <div className="profiles-toolbar">
      <button className="profiles-button" aria-expanded={importing} onClick={() => setImporting(!importing)}>{importing ? "Close import" : "+ Add writing"}</button>
    </div>
    {importing && <SampleImport targetVoice={voiceId} onSaved={refreshSamples} />}
    {error && <p className="profiles-error" role="alert">{error}</p>}
    {sources.length ? <ul className="profiles-list">{sources.map((source) => {
      const format = sampleFormat(source);
      return <li key={source.id}>
        <div className="profiles-row">
          <button className="profiles-source" aria-expanded={openId === source.id}
            onClick={() => setOpenId(openId === source.id ? undefined : source.id)}>
            <span aria-hidden="true" className="profiles-document-icon">▤</span>
            <span><strong>{source.name}</strong><small className="profiles-meta">{format ? label[format] : "Unclassified"} · {source.wordCount.toLocaleString()} words</small></span>
          </button>
          <button className="profiles-button profiles-quiet" disabled={removing} aria-label={`Remove ${source.name}`} onClick={() => void remove(source)}>Remove</button>
        </div>
        {openId === source.id && <SourceEditor id={source.id} />}
      </li>;
    })}</ul> : <div className="profiles-empty"><h2>No documents yet</h2>
      <p>{voiceId === "self" ? "Add something you wrote." : `Add writing by ${profileName(voiceId)}.`}</p></div>}
  </section>;
}

function SourceEditor({ id }: { id: string }) {
  const { refreshSamples } = useData();
  const [sample, setSample] = useState<Sample>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const fieldId = useId();

  useEffect(() => {
    let active = true;
    void readSample(id).then((result) => { if (active) setSample(result); })
      .catch((error) => { if (active) setError(errorText(error)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [id]);

  return <div className="profiles-editor">
    {sample ? <form onSubmit={async (event) => {
      event.preventDefault();
      setLoading(true); setError(""); setNotice("");
      try {
        await updateSample(id, { name: sample.name.trim(), format: sampleFormat(sample), text: sample.extractedPath ? undefined : sample.content });
        await refreshSamples();
        setNotice("Changes saved.");
      } catch (error) { setError(errorText(error)); }
      finally { setLoading(false); }
    }}>
      <label htmlFor={fieldId + "-name"}>Document title</label>
      <input id={fieldId + "-name"} className={inputClass} required value={sample.name}
        onChange={(e) => setSample({ ...sample, name: e.target.value })} />
      <label htmlFor={fieldId + "-format"}>Writing format</label>
      <select id={fieldId + "-format"} className={inputClass} value={sampleFormat(sample) ?? ""}
        onChange={(e) => setSample({ ...sample, format: e.target.value as WritingFormat })}>
        {!sampleFormat(sample) && <option value="" disabled>Unclassified</option>}
        {FORMATS.map((key) => <option key={key} value={key}>{label[key]}</option>)}
      </select>
      <label htmlFor={fieldId + "-text"}>{sample.extractedPath ? "Extracted text (read-only)" : "Source text"}</label>
      <textarea id={fieldId + "-text"} className={textareaClass} rows={8} value={sample.content} readOnly={!!sample.extractedPath}
        onChange={(e) => setSample({ ...sample, content: e.target.value })} />
      <div className="profiles-actions"><button className="profiles-button profiles-primary" disabled={loading || !sample.name.trim() || (!sample.extractedPath && !sample.content.trim())}>Save changes</button>
      </div>
    </form> : loading && <p role="status">Loading source…</p>}
    {error && <p className="profiles-error" role="alert">{error}</p>}
    {notice && <p className="profiles-meta" role="status">{notice}</p>}
  </div>;
}

function Evidence({ voiceId, sources, selectDocument }: { voiceId: string; sources: SampleMeta[]; selectDocument: (id?: string) => void }) {
  const { profile, corrections, refreshCorrections } = useData();
  const { setMemoryOpen } = useStudio();
  const [format, setFormat] = useState<WritingFormat>(FORMATS.find((key) => sources.some((source) => sampleFormat(source) === key)) ?? "email");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [, setAnalysisVersion] = useState(0);
  const personal = voiceId === "self";
  const analysis = readScopedProfile(voiceId, sources);
  const formatAnalysis = analysis?.formats[format]?.text;
  const examples = sources.filter((source) => sampleFormat(source) === format);
  const preferences = personal ? corrections.corrections.filter((entry) =>
    (entry.voiceId ?? "self") === "self" && (!entry.format || entry.format === format)) : [];
  async function run(action: () => Promise<void>) {
    setError(""); setBusy(true);
    try { await action(); }
    catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  return <section className="profiles-section" aria-label="Voice and preferences">
    <div className="profiles-toolbar profiles-evidence-toolbar">
      <div className="profiles-formats" role="group" aria-label="Evidence format">
        {FORMATS.map((key) => <button key={key} aria-pressed={format === key} onClick={() => setFormat(key)}>{label[key]}</button>)}
      </div>
      {examples.length > 0 && !formatAnalysis && <button className="profiles-button" disabled={busy} onClick={() => void run(async () => {
        await refreshScopedProfile(voiceId, await hydrateSamples(sources));
        setAnalysisVersion((version) => version + 1);
      })}>{busy ? "Working…" : "Analyze sources"}</button>}
    </div>
    {error && <p className="profiles-error" role="alert">{error}</p>}
    <div className="profiles-evidence">
      <h2>{label[format]} evidence</h2>
      {examples.length ? <>
        <p className="profiles-meta">{documentCount(examples.length)} · {examples.reduce((total, source) => total + source.wordCount, 0).toLocaleString()} words</p>
        {formatAnalysis ? <p className="profiles-prose">{formatAnalysis}</p> : <p className="profiles-meta">No saved analysis for these sources yet. You can still inspect the originals.</p>}
        <ul className="profiles-evidence-sources">{examples.map((source) => <li key={source.id}>
          <button onClick={() => selectDocument(source.id)}>{source.name} <span aria-hidden="true">↗</span></button>
        </li>)}</ul>
      </> : <><p>No {label[format].toLowerCase()} samples yet.</p><button className="profiles-button" onClick={() => selectDocument()}>+ Add writing</button></>}
    </div>
    {personal ? <div className="profiles-evidence">
      <h2>Personal preferences</h2>
      <button className="profiles-button profiles-quiet" onClick={() => setMemoryOpen(true)}>Edit shared guidance</button>
      {profile?.userEdited && profile.profile && <details><summary>Hand-edited voice guidance</summary><p className="profiles-prose">{profile.profile}</p></details>}
      {corrections.digest && <details><summary>Shared writing guidance</summary><p className="profiles-prose">{corrections.digest}</p></details>}
      {preferences.length ? <ul className="profiles-list">{preferences.map((entry) => <li className="profiles-preference" key={entry.id}>
        <div className="profiles-preference-header"><ul>{entry.lessons.map((lesson, index) => <li key={index}>{lesson}</li>)}</ul>
          <button className="profiles-button profiles-quiet" disabled={busy} onClick={() => {
            if (window.confirm("Forget these learned preferences?")) void run(async () => {
              await deleteCorrection(entry.id);
              await refreshCorrections();
            });
          }}>Forget</button></div>
        <details><summary>Example edit</summary><p className="profiles-prose"><strong>Before</strong> {entry.draft}</p><p className="profiles-prose"><strong>After</strong> {entry.rewrite}</p></details>
      </li>)}</ul> : <p className="profiles-meta">No learned preferences for this format yet.</p>}
    </div> : <p className="profiles-meta">Author style is based on source documents, not learned edits.</p>}
  </section>;
}
