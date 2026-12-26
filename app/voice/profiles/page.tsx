"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useId, useState } from "react";
import { SampleImport } from "../_components/SampleImport";
import { Icon, IconButton } from "../_components/Icon";
import { useStudio } from "../_components/StudioProvider";
import { inputClass, textareaClass } from "../_components/ui";
import { useData } from "../_lib/DataProvider";
import { extractVoiceProfile, invalidateScopedProfile, readScopedProfile, refreshScopedProfile } from "../_lib/profile";
import { profileDraftFormat, profileHref, profileIds, profileName, readinessSummary, sourceChangedForAnalysis } from "../_lib/profileLibrary.mjs";
import { FORMATS, isProfileStale, sampleFormat } from "../_lib/scopedVoice.mjs";
import { deleteCorrection, deleteSample, hydrateSamples, loadProfile, loadSamples, readSample, saveProfile, updateSample } from "../_lib/storage";
import { newDraft } from "../_lib/studioState";
import { voiceTraits } from "../_lib/voiceTraits.mjs";
import type { Sample, SampleMeta, WritingFormat } from "../_lib/types";
import "./profiles.css";

const path = "/voice/profiles";
const label: Record<WritingFormat, string> = { email: "Email", tweet: "Post / thread", blog: "Blog post" };
const belongsTo = (sample: SampleMeta, id: string) => (sample.voiceId ?? "self") === id;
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
    <header className="profiles-heading"><h1>New author profile</h1></header>
    <SampleImport targetVoice="new" onSaved={async (id, complete) => {
      await refreshSamples();
      if (complete) router.replace(profileHref(id));
    }} />
  </>;

  if (voiceId && ids.includes(voiceId)) return <ProfileDetail key={voiceId} voiceId={voiceId}
    voiceTab={params.get("tab") === "voice"} sources={samples.filter((s) => belongsTo(s, voiceId))} />;
  return <>
    <header className="profiles-heading"><h1>Voice profiles</h1>
      <div className="profiles-actions">
        <Link className="studio-icon" aria-label="New author profile" title="New author profile" href={path + "?new=1"}><Icon name="plus" /></Link>
      </div>
    </header>
    {voiceId && <p className="profiles-empty" role="status">That profile has no saved sources or could not be found.</p>}
    <ul className="profiles-list">
      {ids.map((id) => <li className="profiles-row" key={id}>
        <div className="profiles-identity">
          <ProfileMark voiceId={id} />
          <div><Link className="profiles-name" href={profileHref(id)}>{profileName(id)}</Link>
            <p className="profiles-meta">{readinessSummary(samples.filter((s) => belongsTo(s, id)))}</p></div>
        </div>
        <WriteButton voiceId={id} sources={samples.filter((s) => belongsTo(s, id))} />
      </li>)}
    </ul>
  </>;
}

function ProfileMark({ voiceId }: { voiceId: string }) {
  const initials = profileName(voiceId).split(/\s+/).filter(Boolean).slice(0, 2).map((part) => Array.from(part)[0]).join("");
  return <span className="profiles-mark" aria-hidden="true">{voiceId === "self" ? <Icon name="user" size={19} /> : initials}</span>;
}

function WriteButton({ voiceId, sources, primary = false }: { voiceId: string; sources: SampleMeta[]; primary?: boolean }) {
  const studio = useStudio();
  const router = useRouter();
  return <button className={`profiles-button studio-icon${primary ? " profiles-primary" : ""}`} disabled={!studio.state}
    title={`Write with ${profileName(voiceId)}`}
    aria-label={`Write with ${profileName(voiceId)}`} onClick={() => {
      const draft = { ...newDraft(profileDraftFormat(sources)), voiceId };
      studio.change((state) => ({ ...state, activeId: draft.id, drafts: [draft, ...state.drafts] }));
      router.push("/voice/generate");
    }}><Icon name="pen" /></button>;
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
    <header className="profiles-heading"><div className="profiles-identity"><ProfileMark voiceId={voiceId} />
      <div><h1>{name}</h1><p>{readinessSummary(sources)}</p></div>
    </div><WriteButton voiceId={voiceId} sources={sources} primary /></header>
    <nav className="profiles-tabs" aria-label="Profile section">
      <Link aria-label="Documents" title="Documents" aria-current={!voiceTab ? "page" : undefined} href={profileHref(voiceId)} scroll={false}><Icon name="folder" /></Link>
      <Link aria-label="Voice & preferences" title="Voice & preferences" aria-current={voiceTab ? "page" : undefined} href={profileHref(voiceId, "voice")} scroll={false}><Icon name="style" /></Link>
      <IconButton className="profiles-tab-add" label={importing ? "Close import" : "Add writing"} icon={importing ? "close" : "clip"} aria-expanded={importing} onClick={() => { setImporting(!importing); if (voiceTab) router.push(profileHref(voiceId)); }} />
    </nav>
    <div hidden={voiceTab}>
      <Documents voiceId={voiceId} sources={sources} importing={importing} openId={openId} setOpenId={setOpenId} />
    </div>
    {voiceTab && <Evidence voiceId={voiceId} sources={sources} selectDocument={selectDocument} />}
  </>;
}

function Documents({ voiceId, sources, importing, openId, setOpenId }: {
  voiceId: string; sources: SampleMeta[]; importing: boolean;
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
      invalidateScopedProfile(voiceId, { preserveCompleted: sources.some((item) => item.id !== source.id) });
      if (openId === source.id) setOpenId();
      await refreshSamples();
    } catch (error) { setError(errorText(error)); }
    finally { setRemoving(false); }
  }
  return <section className="profiles-section" aria-label="Documents">
    {importing && <SampleImport targetVoice={voiceId} onSaved={refreshSamples} />}
    {error && <p className="profiles-error" role="alert">{error}</p>}
    {sources.length ? <ul className="profiles-list">{sources.map((source) => {
      const format = sampleFormat(source);
      return <li key={source.id}>
        <div className="profiles-row">
          <button className="profiles-source" aria-expanded={openId === source.id}
            onClick={() => setOpenId(openId === source.id ? undefined : source.id)}>
            <span aria-hidden="true" className="profiles-document-icon"><Icon name={format ?? "blog"} size={19} /></span>
            <span><strong>{source.name}</strong><small className="profiles-meta">{format ? label[format] : "Unclassified"} · {source.wordCount.toLocaleString()} words</small></span>
          </button>
          <IconButton disabled={removing} label={`Remove ${source.name}`} icon="trash" onClick={() => void remove(source)} />
        </div>
        {openId === source.id && <SourceEditor source={source} voiceId={voiceId} />}
      </li>;
    })}</ul> : <div className="profiles-empty"><h2>No documents yet</h2></div>}
  </section>;
}

function SourceEditor({ source, voiceId }: { source: SampleMeta; voiceId: string }) {
  const { id } = source;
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
        const updated = await updateSample(id, { name: sample.name.trim(), format: sampleFormat(sample), text: sample.extractedPath ? undefined : sample.content });
        if (sourceChangedForAnalysis(source, updated)) invalidateScopedProfile(voiceId, { preserveCompleted: true });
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
  const { profile, corrections, refreshCorrections, refreshProfile } = useData();
  const { setMemoryOpen, purgeLearningCopy } = useStudio();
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
      {sources.length > 0 && !analysis && <button className="profiles-button" disabled={busy} onClick={() => void run(async () => {
        const samples = await hydrateSamples(sources);
        if (personal) {
          const next = await extractVoiceProfile({ samples });
          if (isProfileStale(next, await loadSamples())) throw new Error("Writing sources changed. Analyze sources again.");
          if (!(await loadProfile())?.userEdited) await saveProfile(next, false);
        } else {
          await refreshScopedProfile(voiceId, samples);
        }
        await refreshProfile();
        setAnalysisVersion((version) => version + 1);
      })}>{busy ? "Working…" : "Analyze sources"}</button>}
    </div>
    {error && <p className="profiles-error" role="alert">{error}</p>}
    <div className="profiles-evidence">
      <h2>{label[format]} evidence</h2>
      {examples.length ? <>
        <p className="profiles-meta">{readinessSummary(examples)} · {examples.reduce((total, source) => total + source.wordCount, 0).toLocaleString()} words</p>
        {formatAnalysis && <ul className="profiles-traits">{voiceTraits(formatAnalysis).map((trait) => <li key={trait}>{trait}</li>)}</ul>}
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
              const purged = await purgeLearningCopy(entry.id);
              await refreshCorrections();
              if (!purged) setError("Preference forgotten. Retry saving the studio to remove the learning copy from device storage.");
            });
          }}>Forget</button></div>
        <details><summary>Example edit</summary><p className="profiles-prose"><strong>Before</strong> {entry.draft}</p><p className="profiles-prose"><strong>After</strong> {entry.rewrite}</p></details>
      </li>)}</ul> : null}
    </div> : null}
  </section>;
}
