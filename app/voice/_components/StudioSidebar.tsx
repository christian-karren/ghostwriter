"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useMobileNav } from "./MobileNav";
import { useStudio } from "./StudioProvider";
import { useData } from "../_lib/DataProvider";
import { listVoices, readGeneration } from "../_lib/storage";
import { conversationTitle, isConversation, newDraft, titleFrom, unsentBriefTitle, type StudioDraft } from "../_lib/studioState";
import { detectFormat } from "../_lib/sampleImport.mjs";
import { Icon, IconButton } from "./Icon";

export function StudioSidebar() {
  const studio = useStudio();
  const { generations, samples } = useData();
  const { historyOpen, closeHistory } = useMobileNav();
  const [search, setSearch] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const writing = pathname?.startsWith("/voice/generate");
  const profiles = pathname?.startsWith("/voice/profiles");
  const [voices, setVoices] = useState([{ id: "self", name: "My voice" }]);
  const drafts = studio.state?.drafts.filter((d) => isConversation(d) && conversationTitle(d).toLowerCase().includes(search.toLowerCase())) ?? [];
  const briefs = studio.state?.drafts.flatMap((draft) => {
    const title = unsentBriefTitle(draft);
    return title && title.toLowerCase().includes(search.toLowerCase()) ? [{ draft, title }] : [];
  }) ?? [];
  useEffect(() => { setSearch(""); }, [profiles]);
  useEffect(() => {
    let current = true;
    listVoices().then((next) => { if (current) setVoices(next); })
      .catch(() => { if (current) setError("Could not load profiles."); });
    return () => { current = false; };
  }, [samples]);

  function openDraft(id: string) {
    studio.select(id); closeHistory(); router.push("/voice/generate");
  }

  function draftRow(draft: StudioDraft, title: string) {
    const active = writing && draft.id === studio.active?.id;
    return <div key={draft.id} className="studio-draft-row"><button onClick={() => openDraft(draft.id)} aria-current={active ? "page" : undefined}
      className={`studio-draft-link ${active ? "is-active" : ""}`}>
      <Icon name={draft.format} size={17} /><span className="studio-draft-title">{title}</span>{draft.done && <Icon name="check" size={14} />}
    </button><IconButton className="studio-draft-delete" icon="trash" label={`Delete ${title}`} onClick={() => {
      if (window.confirm(`Delete “${title}” from this device? Copy or export anything you want to keep first. Learned voice guidance stays in memory.`)) studio.remove(draft.id);
    }} /></div>;
  }

  async function restore(id: string) {
    try {
      const old = await readGeneration(id);
      studio.change((s) => {
        const existing = s.drafts.find((d) => d.id === `archive-${id}`);
        if (existing) return { ...s, activeId: existing.id };
        const draft = { ...newDraft(detectFormat(old.finalText)), id: `archive-${id}`, title: titleFrom(old.request),
          canvas: old.finalText, baseline: old.finalText, turns: [{ role: "user" as const, content: old.request }],
          context: old.source ? [{ id: "archive", name: "Original context", text: old.source }] : [] };
        return { ...s, activeId: draft.id, drafts: [draft, ...s.drafts] };
      });
      closeHistory(); router.push("/voice/generate");
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  }

  return <>
    {historyOpen && <button className="studio-sidebar-scrim" aria-label="Close sidebar" onClick={closeHistory} />}
    <aside className={`studio-sidebar ${historyOpen ? "is-open" : ""}`} aria-label={profiles ? "Voice profiles" : "Writing library"}>
      <div className="studio-library-heading"><h2>{profiles ? "Voices" : "Drafts"}</h2><div>
        <IconButton label={profiles ? "Search profiles" : "Search drafts"} icon="search" aria-expanded={searchOpen} onClick={() => { setSearchOpen(!searchOpen); setSearch(""); }} />
        {profiles ? <Link className="studio-icon" aria-label="New profile" title="New profile" href="/voice/profiles?new=1" onClick={closeHistory}><Icon name="plus" /></Link> :
          <IconButton label="New draft" icon="plus" disabled={!studio.state} onClick={() => { studio.create(); closeHistory(); router.push("/voice/generate"); }} />}
        <IconButton className="studio-sidebar-close" label="Close sidebar" icon="panel" onClick={closeHistory} />
      </div></div>
      {searchOpen && <div><label className="sr-only" htmlFor="draft-search">{profiles ? "Search profiles" : "Search drafts"}</label>
        <input autoFocus id="draft-search" className="studio-search" placeholder={profiles ? "Search profiles" : "Search drafts"} value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") { setSearchOpen(false); setSearch(""); } }} /></div>}
      <div className="studio-sidebar-list">
        {profiles ? <>
          {voices.filter((v) => v.name.toLowerCase().includes(search.toLowerCase())).map((v) => <Link key={v.id} href={`/voice/profiles?voice=${encodeURIComponent(v.id)}`} onClick={closeHistory}
            className={`studio-profile-link ${params.get("voice") === v.id ? "is-active" : ""}`} aria-current={params.get("voice") === v.id ? "page" : undefined}>
            <span className={`studio-profile-mark ${v.id === "self" ? "" : "is-author"}`}>{v.id === "self" ? <Icon name="user" size={17} /> : v.name.split(/\s+/).map((part) => Array.from(part)[0]).slice(0, 2).join("").toUpperCase()}</span>
            <span><strong>{v.name}</strong></span>
          </Link>)}
        </> : <>
        {drafts.map((draft) => draftRow(draft, conversationTitle(draft)))}
        {briefs.length > 0 && <details className="studio-archive"><summary>Unsent notes <span>{briefs.length}</span></summary>
          {briefs.map(({ draft, title }) => draftRow(draft, title))}
        </details>}
        {search && !drafts.length && !briefs.length && <p className="studio-library-empty">No drafts found.</p>}
        {generations.length > 0 && <details className="studio-archive"><summary>Earlier drafts <span>{generations.length}</span></summary>
          {generations.filter((g) => g.request.toLowerCase().includes(search.toLowerCase())).map((g) =>
            <button key={g.id} className="studio-draft-link" onClick={() => void restore(g.id)}>{titleFrom(g.request)}</button>)}
        </details>}</>}
        {error && <p role="alert" className="studio-error">{error}</p>}
      </div>
      <div className="studio-sidebar-bottom studio-mobile-settings"><Link href="/voice/settings" onClick={closeHistory}>Settings</Link></div>
    </aside>
  </>;
}
