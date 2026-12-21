"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import type { WritingFormat } from "../_lib/types";
import { Icon, IconButton } from "./Icon";

const formats = [{ id: "email", name: "Email" }, { id: "tweet", name: "Post / thread" }, { id: "blog", name: "Blog post" }] as const;

export function ComposerTools({ voiceId, format, voices, voiceLocked, formatLocked, onVoice, onFormat, onAttach, onBlank, uploading, busy }: {
  voiceId: string; format: WritingFormat; voices: { id: string; name: string }[];
  voiceLocked: boolean; formatLocked: boolean; onVoice: (id: string) => void; onFormat: (format: WritingFormat) => void;
  onAttach: () => void; onBlank?: () => void; uploading: boolean; busy: boolean;
}) {
  const [menu, setMenu] = useState<"voice" | "format" | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  const name = voices.find((v) => v.id === voiceId)?.name ?? "My voice";
  const formatName = formats.find((f) => f.id === format)?.name;
  function close(restore = true) { setMenu(null); if (restore) trigger.current?.focus(); }

  useEffect(() => {
    if (!menu) return;
    popup.current?.querySelector<HTMLElement>("button, a")?.focus();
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
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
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
  </div>;
}
