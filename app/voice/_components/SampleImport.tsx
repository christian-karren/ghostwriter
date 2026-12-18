"use client";

import { useEffect, useId, useRef, useState } from "react";
import { addSample, hydrateSamples, isTauriEnv, listVoices, loadSamples } from "../_lib/storage";
import { refreshScopedProfile } from "../_lib/profile";
import { articleContent, authorSlug, detectFormat, existingEmailBodies, sampleImportContent, splitWriting } from "../_lib/sampleImport.mjs";
import { hasLeadingMailHeaders, isMbox, parseSentMail, senderAddresses } from "../_lib/sentMail.mjs";
import { extractPdfText, isPdfFile } from "../_lib/pdf";
import { FORMATS } from "../_lib/scopedVoice.mjs";
import type { WritingFormat } from "../_lib/types";
import { Banner, Card, FieldLabel, GhostButton, PrimaryButton, inputClass, textareaClass } from "./ui";

type Entry = { id: string; name: string; content: string; format: WritingFormat; sent?: boolean; sourceDate?: number };
const accepted = ".txt,.md,.markdown,.pdf,.eml,.mbox";

const MAX_URL_BYTES = 2 * 1024 * 1024;

async function readBoundedText(response: Response, limit: number): Promise<string> {
  if (!response.body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).length > limit) {
      throw new Error("That page is too large to import (2 MB limit).");
    }
    return text;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        throw new Error("That page is too large to import (2 MB limit).");
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

async function readUrl(url: string) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Enter a valid https:// article URL.");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
    throw new Error("Only https:// URLs without credentials can be imported.");
  }
  const response = await fetch(parsed.toString(), { credentials: "omit", signal: AbortSignal.timeout(12000) });
  if (!response.ok) throw new Error("Could not read the URL.");
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_URL_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new Error("That page is too large to import (2 MB limit).");
  }
  const html = await readBoundedText(response, MAX_URL_BYTES);
  if (!response.headers.get("content-type")?.includes("html")) return { name: parsed.toString(), content: html };
  const document = new DOMParser().parseFromString(html, "text/html");
  const article = document.querySelector("article, main");
  if (!article) throw new Error("No readable article found.");
  const sourceDate = Date.parse(document.querySelector('meta[property="article:published_time"]')?.getAttribute("content") ?? "");
  return { name: document.title || parsed.toString(), content: articleContent(article),
    sourceDate: Number.isFinite(sourceDate) ? sourceDate : undefined };
}

function reviewedContent(entry: Entry) {
  return entry.sent ? entry.content : sampleImportContent(entry.content, entry.format);
}

export function SampleImport({ onSaved, allowAuthors = true, targetVoice }: {
  onSaved: (voiceId: string, complete: boolean) => Promise<void>;
  allowAuthors?: boolean;
  targetVoice?: string;
}) {
  const id = useId();
  const [files, setFiles] = useState<File[]>([]);
  const [paste, setPaste] = useState("");
  const [sender, setSender] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const [selectedVoice, setVoice] = useState(targetVoice ?? "self");
  const voice = targetVoice === "new" ? selectedVoice : targetVoice ?? selectedVoice;
  const [name, setName] = useState("");
  const [voices, setVoices] = useState<Awaited<ReturnType<typeof listVoices>>>([]);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [status, setStatus] = useState<{ error?: boolean; text: string; existingVoice?: string }>();
  const pastedMail = isMbox(paste) || hasLeadingMailHeaders(paste);
  const needsSender = files.some((file) => /\.(eml|mbox)$/i.test(file.name)) || pastedMail;

  useEffect(() => {
    if (!allowAuthors || targetVoice) return;
    let active = true;
    void listVoices().then((next) => { if (active) setVoices(next); }).catch(() => {});
    return () => { active = false; };
  }, [allowAuthors, targetVoice]);

  async function prepare() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setStatus(undefined);
    const items: Entry[] = [];
    const errors: string[] = [];
    const add = (name: string, content: string, sent = false, forced?: WritingFormat, sourceDate?: number) => {
      const pieces = sent ? [content.trim()].filter(Boolean) : splitWriting(content);
      if (!pieces.length) throw new Error("No extractable writing; scanned PDFs need text first.");
      pieces.forEach((part, index) => items.push({
        id: crypto.randomUUID(), name: pieces.length > 1 ? `${name} (${index + 1})` : name,
        content: part, format: sent ? "email" : forced ?? detectFormat(part), sent, sourceDate,
      }));
    };
    const readMail = async (raw: string | Uint8Array) => {
      const saved = voice === "new" ? [] : await hydrateSamples((await loadSamples())
        .filter((sample) => (sample.voiceId ?? "self") === voice));
      const existing = existingEmailBodies([...saved, ...entries.filter((item) => item.sent), ...items.filter((item) => item.sent)]);
      const messages = await parseSentMail(raw, senderAddresses(sender), { existing });
      if (!messages.length) throw new Error("No new messages matched the sending address.");
      for (const message of messages) add(message.name, message.content, true, undefined, message.sourceDate);
    };
    for (const file of files) {
      try {
        if (file.size > 64 * 1024 * 1024) throw new Error("File exceeds 64 MB.");
        if (/\.(eml|mbox)$/i.test(file.name)) await readMail(new Uint8Array(await file.arrayBuffer()));
        else if (isPdfFile(file)) add(file.name, await extractPdfText(file));
        else if (/\.(txt|md|markdown)$/i.test(file.name) || /^text\//.test(file.type)) add(file.name, await file.text());
        else throw new Error("Unsupported file type.");
      } catch (error) { errors.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    const value = paste.trim();
    if (value) {
      if (value.split(/\s+/).every((part) => /^https?:\/\/[^\s]+$/i.test(part))) {
        if (isTauriEnv()) errors.push("The desktop app cannot import article URLs. Paste the article text instead.");
        else for (const url of value.split(/\s+/)) {
          try { const article = await readUrl(url); add(article.name, article.content, false, "blog", article.sourceDate); }
          catch { errors.push(`${url}: Could not read directly. Paste the article text instead.`); }
        }
      } else {
        try {
          if (pastedMail) await readMail(value);
          else add("Pasted writing", value);
        } catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
      }
    }
    setEntries((previous) => [...previous, ...items]);
    setFiles([]);
    setPaste(errors.length ? paste : "");
    if (errors.length) setStatus({ error: true, text: errors.join(" · ") });
    setBusy(false);
    running.current = false;
  }

  async function save() {
    if (running.current) return;
    const slug = authorSlug(name);
    const voiceId = voice === "new" ? `author:${slug}` : voice;
    if (voice === "new" && !/[\p{L}\p{N}]/u.test(slug)) {
      setStatus({ error: true, text: "Enter an author name containing a letter or number." });
      return;
    }
    running.current = true;
    setBusy(true);
    setStatus(undefined);
    let saved = 0;
    try {
      const matching = (await loadSamples()).filter((s) => (s.voiceId ?? "self") === voiceId);
      if (voice === "new" && matching.length) {
        if (targetVoice === "new") {
          setStatus({ error: true, text: "An author profile with this name already exists.", existingVoice: voiceId });
          return;
        }
        setVoices(await listVoices());
        throw new Error("An author voice with this name already exists. Select it or enter a different name.");
      }
      const savedSamples = await hydrateSamples(matching);
      const existing = new Set(savedSamples.map((s) => s.content.trim()));
      const existingEmail = existingEmailBodies(savedSamples);
      for (const item of entries) {
        const content = reviewedContent(item);
        if (!content) throw new Error(`${item.name}: no authored text remains. Remove it or change its format.`);
        if (!existing.has(content) && (item.format !== "email" || !existingEmail.has(content))) {
          await addSample({ name: item.name, kind: item.sent ? "sent" : voiceId === "self" ? "own" : "liked",
            bytes: new TextEncoder().encode(content), mimeType: "text/plain", format: item.format, voiceId, sourceDate: item.sourceDate });
          existing.add(content);
          if (item.format === "email") existingEmail.add(content);
          saved++;
        }
        setEntries((previous) => previous.filter((entry) => entry.id !== item.id));
      }
      setVoices(await listVoices());
      if (voice === "new") setVoice(voiceId);
      if (saved) await onSaved(voiceId, true);
      setStatus({ text: saved ? `Saved ${saved} writing sample${saved === 1 ? "" : "s"}.` : "No new writing samples." });
    } catch (error) {
      if (saved) {
        if (voice === "new") {
          setVoice(voiceId);
          await listVoices().then(setVoices).catch(() => {});
        }
        await onSaved(voiceId, false).catch(() => {});
      }
      setStatus({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
      running.current = false;
    }
  }

  async function build() {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      const samples = await hydrateSamples((await loadSamples()).filter((s) => (s.voiceId ?? "self") === voice));
      const profile = await refreshScopedProfile(voice, samples);
      setStatus({ text: profile.core || "Add writing samples before building a profile." });
    } catch (error) {
      setStatus({ error: true, text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
      running.current = false;
    }
  }

  return <Card className="space-y-3">
    {(targetVoice === "new" || (!targetVoice && allowAuthors)) && <div className="space-y-2">
      {!targetVoice && <>
      <FieldLabel htmlFor={`${id}-voice`}>Add to voice</FieldLabel>
      <select id={`${id}-voice`} className={inputClass} value={voice} disabled={busy}
        onFocus={() => void listVoices().then(setVoices).catch(() => {})} onChange={(event) => setVoice(event.target.value)}>
        <option value="self">My voice</option>
        {voices.filter(({ id }) => id !== "self").map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        <option value="new">New author voice…</option>
      </select>
      </>}
      {voice === "new" && <input className={inputClass} aria-label="Author name" placeholder="Author name" value={name} disabled={busy} onChange={(event) => {
        setName(event.target.value);
        if (status?.existingVoice) setStatus(undefined);
      }} />}
      {voice !== "self" && voice !== "new" && <GhostButton onClick={() => void build()} disabled={busy}>Build author profile</GhostButton>}
      {targetVoice === "new" && voice !== "new" && <GhostButton disabled={busy} onClick={() => { setVoice("new"); setStatus(undefined); }}>Change author</GhostButton>}
    </div>}
    <label className="dropzone block cursor-pointer px-4 py-6 text-center" htmlFor={`${id}-files`}
      onDragOver={(event) => event.preventDefault()} onDrop={(event) => {
        event.preventDefault();
        if (!busy) setFiles((old) => [...old, ...Array.from(event.dataTransfer.files)]);
      }}>
      Drop files or browse · TXT, Markdown, PDF, EML, MBOX
      <input id={`${id}-files`} className="sr-only" type="file" multiple accept={accepted} disabled={busy}
        onChange={(event) => {
          const selected = Array.from(event.target.files ?? []);
          setFiles((old) => [...old, ...selected]);
          event.target.value = "";
        }} />
    </label>
    {files.map((file, index) => <div key={index}>{file.name} <GhostButton disabled={busy} onClick={() => setFiles((old) => old.filter((_, i) => i !== index))}>Remove</GhostButton></div>)}
    <FieldLabel htmlFor={`${id}-paste`}>Paste writing or a link</FieldLabel>
    <textarea id={`${id}-paste`} className={textareaClass} rows={3} value={paste} disabled={busy} onChange={(event) => setPaste(event.target.value)} />
    {needsSender && <div><FieldLabel htmlFor={`${id}-sender`}>Sending email addresses</FieldLabel>
      <input id={`${id}-sender`} className={inputClass} value={sender} disabled={busy} onChange={(event) => setSender(event.target.value)} /></div>}
    <GhostButton disabled={busy || (!files.length && !paste.trim()) || (needsSender && !senderAddresses(sender).size)} onClick={() => void prepare()}>{busy ? "Working…" : "Review imports"}</GhostButton>
    {entries.length > 0 && <div className="space-y-2">
      {entries.map((entry) => <div className="flex flex-wrap items-center gap-2" key={entry.id}>
        <span title={reviewedContent(entry).slice(0, 240)}>{entry.name}</span>
        <select aria-label={`Format for ${entry.name}`} value={entry.format} disabled={busy}
          onChange={(event) => setEntries((previous) => previous.map((item) => item.id === entry.id ? { ...item, format: event.target.value as WritingFormat } : item))}>
          {FORMATS.map((format) => <option key={format}>{format}</option>)}
        </select>
        <GhostButton disabled={busy} onClick={() => setEntries((old) => old.filter((item) => item.id !== entry.id))}>Remove</GhostButton>
      </div>)}
      <PrimaryButton disabled={busy || (voice === "new" && !name.trim())} onClick={() => void save()}>Save {entries.length} sample{entries.length === 1 ? "" : "s"}</PrimaryButton>
    </div>}
    {status && <Banner tone={status.error ? "error" : "info"}><div>
      {status.text}
      {status.existingVoice && <GhostButton disabled={busy || !entries.length} onClick={() => {
        if (!status.existingVoice) return;
        setVoice(status.existingVoice);
        setStatus({ text: "The reviewed batch is ready to save to the existing author profile." });
      }}>Use existing profile</GhostButton>}
    </div></Banner>}
  </Card>;
}
