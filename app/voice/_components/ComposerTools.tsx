"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import type { buildContextPreview } from "../_lib/contextPreview.mjs";
import type { WritingFormat } from "../_lib/types";
import { Icon, IconButton } from "./Icon";

const formats = [{ id: "email", name: "Email" }, { id: "tweet", name: "Post / thread" }, { id: "blog", name: "Blog post" }] as const;

type ContextPreview = ReturnType<typeof buildContextPreview>;

function ExampleList({ examples, sourcesHref }: { examples: ContextPreview["examples"]; sourcesHref: string }) {
  return examples.length ? examples.map((example) => <details key={example.id}>
    <summary>{example.name}</summary><p>{example.excerpt}</p>
  </details>) : <Link href={sourcesHref}>Add voice examples</Link>;
}

export function ComposerTools({ voiceId, format, voices, voiceLocked, formatLocked, onVoice, onFormat, onAttach, onBlank, uploading, busy, contextPreview, tightenExamples, contextError, sourcesHref }: {
  voiceId: string; format: WritingFormat; voices: { id: string; name: string }[];
  voiceLocked: boolean; formatLocked: boolean; onVoice: (id: string) => void; onFormat: (format: WritingFormat) => void;
  onAttach: () => void; onBlank?: () => void; uploading: boolean; busy: boolean;
  contextPreview?: ContextPreview; tightenExamples?: ContextPreview["examples"]; contextError: boolean; sourcesHref: string;
}) {
  const [menu, setMenu] = useState<"voice" | "format" | "context" | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const name = voices.find((v) => v.id === voiceId)?.name ?? "My voice";
  const formatName = formats.find((f) => f.id === format)?.name;
  function close(restore = true) { setMenu(null); if (restore) trigger.current?.focus(); }

  useEffect(() => {
    if (!menu) return;
    if (menu === "context") popup.current?.focus();
    else popup.current?.querySelector<HTMLElement>("button, a")?.focus();
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setMenu(null); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [menu]);

  return <div className="studio-composer-tools" ref={root} onBlur={(event) => {
    // Safari may blur to no element before clicking an internal button.
    // Outside pointer events already dismiss the menu; only close for a known focus target.
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setMenu(null);
  }} onKeyDown={(event) => {
    if (!menu) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
    if (menu !== "context" && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const items = Array.from(popup.current?.querySelectorAll<HTMLElement>("button, a") ?? []);
      if (!items.length) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement as HTMLElement);
      items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    }
  }}>
    <div className="studio-control-anchor">
      <IconButton label={`Voice: ${name}${voiceLocked ? " (fixed for this draft)" : ""}`} disabled={voiceLocked || busy} aria-expanded={menu === "voice"} aria-controls={`${id}-voice`} aria-haspopup="dialog"
        onClick={(e) => { trigger.current = e.currentTarget; setMenu(menu === "voice" ? null : "voice"); }}>
        <span className={`studio-voice-mark ${voiceId === "self" ? "" : "is-author"}`}>{voiceId === "self" ? <Icon name="user" size={18} /> : name.split(/\s+/).map((p) => Array.from(p)[0]).slice(0, 2).join("")}</span>
      </IconButton>
      {menu === "voice" && <div className="studio-popover" ref={popup} id={`${id}-voice`} role="dialog" aria-label="Choose voice">
        <p>Voice</p>{voices.map((voice) => <button type="button" key={voice.id} aria-pressed={voice.id === voiceId} onClick={() => { onVoice(voice.id); close(); }}>
          <Icon name="user" size={17} /><span>{voice.name}</span>{voice.id === voiceId && <Icon name="check" size={16} />}
        </button>)}
        <Link href="/voice/profiles"><Icon name="wave" size={17} /><span>Manage profiles</span><Icon name="arrow" size={16} /></Link>
      </div>}
    </div>
    <div className="studio-control-anchor">
      <IconButton label={`Format: ${formatName}${formatLocked ? " (fixed for this draft)" : ""}`} icon={format} disabled={formatLocked || busy} aria-expanded={menu === "format"} aria-controls={`${id}-format`} aria-haspopup="dialog"
        onClick={(e) => { trigger.current = e.currentTarget; setMenu(menu === "format" ? null : "format"); }} />
      {menu === "format" && <div className="studio-popover" ref={popup} id={`${id}-format`} role="dialog" aria-label="Choose format">
        <p>Format</p>{formats.map((item) => <button type="button" key={item.id} aria-pressed={item.id === format} onClick={() => { onFormat(item.id); close(); }}>
          <Icon name={item.id} size={18} /><span>{item.name}</span>{item.id === format && <Icon name="check" size={16} />}
        </button>)}
      </div>}
    </div>
    <span className="studio-tool-divider" />
    <IconButton label={uploading ? "Reading files…" : "Attach context (PDF, text or Markdown)"} icon="clip" disabled={busy || uploading} onClick={onAttach} />
    {onBlank && <IconButton label="Open blank document" icon="blog" disabled={busy || uploading} onClick={onBlank} />}
    <div className="studio-composer-scope">
      <span>{name} · {formatName}</span>
      <button type="button" className="studio-context-toggle" aria-expanded={menu === "context"} aria-controls={`${id}-context`} aria-haspopup="dialog"
        title="What will the model see?" onClick={(e) => { trigger.current = e.currentTarget; setMenu(menu === "context" ? null : "context"); }}>
        {contextPreview?.label ?? "Context preview"}
      </button>
    </div>
    {menu === "context" && <div className="studio-popover studio-context-preview" ref={popup} id={`${id}-context`} role="dialog" tabIndex={-1} aria-label="What will the model see?">
      <h3>What will the model see?</h3>
      {contextPreview ? <>
        <section>
          <h4>{tightenExamples ? "Voice examples for your instructions" : "Voice examples"}</h4>
          <ExampleList examples={contextPreview.examples} sourcesHref={sourcesHref} />
        </section>
        {tightenExamples && <section>
          <h4>Voice examples for Tighten selection</h4>
          <ExampleList examples={tightenExamples} sourcesHref={sourcesHref} />
        </section>}
        <section>
          <h4>For this draft only</h4>
          {contextPreview.draftOnlyAttachments.length ? contextPreview.draftOnlyAttachments.map((item) => <details key={item.id}>
            <summary>{item.name} · {item.chars.toLocaleString()} characters</summary><p>{item.excerpt}</p>
          </details>) : <p>No files attached.</p>}
        </section>
        <section>
          <h4>Saved for future drafts</h4>
          {contextPreview.savedPreferences.guidance && <p>{contextPreview.savedPreferences.guidance}</p>}
          {contextPreview.savedPreferences.lessons.length > 0 && <ul>{contextPreview.savedPreferences.lessons.map((lesson, index) => <li key={index}>{lesson}</li>)}</ul>}
          {!contextPreview.savedPreferences.guidance && !contextPreview.savedPreferences.lessons.length && <p>No saved preferences for this voice and format.</p>}
        </section>
      </> : <p role="status">{contextError ? "Could not load voice examples." : "Loading voice examples…"}</p>}
    </div>}
  </div>;
}
