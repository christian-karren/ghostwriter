"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { useMobileNav } from "./MobileNav";
import { useStudio } from "./StudioProvider";
import { useData } from "../_lib/DataProvider";
import { readGeneration } from "../_lib/storage";
import { newDraft } from "../_lib/studioState";
import { detectFormat } from "../_lib/sampleImport.mjs";

export function StudioSidebar() {
  const studio = useStudio();
  const { generations } = useData();
  const { historyOpen, closeHistory } = useMobileNav();
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const router = useRouter();
  const pathname = usePathname();
  const writing = pathname?.startsWith("/voice/generate");

  function openDraft(id: string) {
    studio.select(id); closeHistory(); router.push("/voice/generate");
  }

  async function restore(id: string) {
    try {
      const old = await readGeneration(id);
      studio.change((s) => {
        const existing = s.drafts.find((d) => d.id === `archive-${id}`);
        if (existing) return { ...s, activeId: existing.id };
        const draft = { ...newDraft(detectFormat(old.finalText)), id: `archive-${id}`, title: old.request.slice(0, 65),
          canvas: old.finalText, baseline: old.finalText, turns: [{ role: "user" as const, content: old.request }],
          context: old.source ? [{ id: "archive", name: "Original context", text: old.source }] : [] };
        return { ...s, activeId: draft.id, drafts: [draft, ...s.drafts] };
      });
      closeHistory(); router.push("/voice/generate");
    } catch (error) { setError(error instanceof Error ? error.message : String(error)); }
  }

  return <>
    {historyOpen && <button className="studio-sidebar-scrim" aria-label="Close sidebar" onClick={closeHistory} />}
    <aside className={`studio-sidebar ${historyOpen ? "is-open" : ""}`} aria-label="Writing library">
      <button className="studio-new" disabled={!studio.state} onClick={() => { studio.create(); closeHistory(); router.push("/voice/generate"); }}>
        <span aria-hidden>＋</span> New draft <span className="studio-keyhint">↗</span>
      </button>
      <label className="sr-only" htmlFor="draft-search">Search drafts</label>
      <input id="draft-search" className="studio-search" placeholder="Search your drafts…" value={search} onChange={(e) => setSearch(e.target.value)} />
      <div className="studio-sidebar-list">
        <p className="studio-overline">Your writing</p>
        {studio.state?.drafts.filter((d) => d.title.toLowerCase().includes(search.toLowerCase())).map((d) =>
          <div key={d.id} className="studio-draft-row"><button onClick={() => openDraft(d.id)} aria-current={writing && d.id === studio.active?.id ? "page" : undefined}
            className={`studio-draft-link ${writing && d.id === studio.active?.id ? "is-active" : ""}`}>
            <span className="studio-draft-title">{d.title}</span>
            <span className="studio-draft-meta">{d.format === "tweet" ? "Post / thread" : d.format === "blog" ? "Blog post" : "Email"}{d.done ? " · Done" : " · Draft"}</span>
          </button><button className="studio-draft-delete" aria-label={`Delete ${d.title}`} title="Delete draft" onClick={() => {
            if (window.confirm(`Delete “${d.title}” from this device? Copy or export anything you want to keep first. Learned voice guidance stays in memory.`)) studio.remove(d.id);
          }}>×</button></div>)}
        {generations.length > 0 && <details className="studio-archive"><summary>Earlier drafts <span>{generations.length}</span></summary>
          {generations.filter((g) => g.request.toLowerCase().includes(search.toLowerCase())).map((g) =>
            <button key={g.id} className="studio-draft-link" onClick={() => void restore(g.id)}>{g.request.slice(0, 65)}</button>)}
        </details>}
        {error && <p role="alert" className="studio-error">{error}</p>}
      </div>
      <div className="studio-sidebar-bottom">
        <button onClick={() => { studio.setMemoryOpen(true); closeHistory(); }}><span aria-hidden>◈</span> Voice &amp; memory</button>
        <Link href="/voice/blind-test" onClick={closeHistory}><span aria-hidden>◉</span> Blind test</Link>
        <Link href="/voice/settings" onClick={closeHistory}><span aria-hidden>⚙</span> Settings</Link>
        <p>Your writing stays on this device.</p>
      </div>
    </aside>
  </>;
}
