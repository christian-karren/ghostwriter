"use client";

import { useEffect, useState } from "react";

import { Banner, Card, FieldLabel, PageHeader, PrimaryButton, SecondaryButton, inputClass, textareaClass } from "../_components/ui";
import { arrangeReplies, blindDraftInput, fooled, foolRate, type BlindResult, type Choice } from "../_lib/blind.mjs";
import { generateText } from "../_lib/openai";
import { listVoices } from "../_lib/storage";
import { prepareDraftRequest } from "../_lib/prompt";
import { scrubForFormat } from "../_lib/styleGuard";
import { FORMATS } from "../_lib/scopedVoice.mjs";
import type { WritingFormat } from "../_lib/types";

const HISTORY_KEY = "gw.blind-results.v1";

export default function BlindTestPage() {
  const [voiceId, setVoiceId] = useState("self");
  const [format, setFormat] = useState<WritingFormat>("email");
  const [voices, setVoices] = useState<Awaited<ReturnType<typeof listVoices>>>([]);
  const [incoming, setIncoming] = useState("");
  const [reply, setReply] = useState("");
  const [pair, setPair] = useState<ReturnType<typeof arrangeReplies> | null>(null);
  const [results, setResults] = useState<BlindResult[]>([]);
  const [answer, setAnswer] = useState<BlindResult | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void listVoices().then(setVoices).catch(() => setError("Could not read your voices."));
    try {
      const stored = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
      if (Array.isArray(stored)) setResults(stored);
    } catch {
      setError("Could not read your test history.");
    }
  }, []);

  async function compare() {
    setPending(true);
    setError("");
    try {
      const request = await prepareDraftRequest({ voiceId, format, ...blindDraftInput(format, incoming, reply) });
      const result = await generateText(request);
      setPair(arrangeReplies(reply.trim(), scrubForFormat(result.text, format), Math.random() < 0.5));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not draft a reply.");
    } finally {
      setPending(false);
    }
  }

  function choose(choice: Choice) {
    if (!pair || answer) return;
    const result = { timestamp: Date.now(), choice, real: pair.real, voiceId, format };
    const next = [...results, result];
    setAnswer(result);
    setResults(next);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch {
      setError("Could not save this result on this device.");
    }
  }

  const scope = results.filter((result) => (result.voiceId ?? "self") === voiceId && (result.format ?? "email") === format);
  const rate = foolRate(scope);
  return (
    <div className="pt-14 pb-16 space-y-8">
      <PageHeader eyebrow="Voice check" title="Can you spot the original?" description="Compare a Ghostwriter draft with a real email, tweet, or blog excerpt. Pick an original that was never used as a sample or revision." />
      {error && <Banner tone="error">{error}</Banner>}
      {!pair ? (
        <Card className="space-y-5">
          <form className="space-y-5" onSubmit={(event) => { event.preventDefault(); void compare(); }}>
            <div className="grid gap-3 sm:grid-cols-2">
              <div><FieldLabel htmlFor="blind-voice">Voice</FieldLabel>
                <select id="blind-voice" className={inputClass} value={voiceId} disabled={pending} onChange={(e) => setVoiceId(e.target.value)}>
                  {!voices.length && <option value="self">My voice</option>}
                  {voices.map((voice) => <option key={voice.id} value={voice.id}>{voice.name}</option>)}
                </select></div>
              <div><FieldLabel htmlFor="blind-format">Format</FieldLabel>
                <select id="blind-format" className={inputClass} value={format} disabled={pending} onChange={(e) => setFormat(e.target.value as WritingFormat)}>
                  {FORMATS.map((item) => <option key={item}>{item}</option>)}
                </select></div>
            </div>
            <div className="space-y-2">
              <FieldLabel htmlFor="incoming">{format === "email" ? "Incoming message" : "Writing brief"}</FieldLabel>
              <textarea id="incoming" className={textareaClass} rows={5} value={incoming} disabled={pending} onChange={(event) => setIncoming(event.target.value)} />
            </div>
            <div className="space-y-2">
              <FieldLabel htmlFor="real-reply">Original writing</FieldLabel>
              <textarea id="real-reply" className={textareaClass} rows={5} value={reply} disabled={pending} onChange={(event) => setReply(event.target.value)} />
            </div>
            <PrimaryButton type="submit" disabled={pending || !incoming.trim() || !reply.trim()}>
              {pending ? "Drafting…" : "Compare drafts"}
            </PrimaryButton>
          </form>
        </Card>
      ) : (
        <section className="space-y-4" aria-label="Reply comparison">
          <p className="text-sm text-muted">{answer ? "Answer revealed" : "Which is the original?"}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            {(["A", "B"] as const).map((label) => (
              <Card key={label} className="min-w-0 space-y-4">
                <h2 className="font-medium">Draft {label}{answer && (answer.real === label ? " · Original" : " · Ghostwriter")}</h2>
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{pair[label]}</p>
                {!answer && <SecondaryButton onClick={() => choose(label)}>Original is {label}</SecondaryButton>}
              </Card>
            ))}
          </div>
          {!answer ? (
            <SecondaryButton onClick={() => choose("unsure")}>I can&apos;t tell</SecondaryButton>
          ) : (
            <div className="space-y-4" aria-live="polite">
              <Banner tone="success">{answer.choice === "unsure" ? "You couldn’t tell them apart." : fooled(answer) ? "You picked the draft." : "You spotted the original."}</Banner>
              <SecondaryButton onClick={() => { setAnswer(null); setPair(null); setIncoming(""); setReply(""); setError(""); }}>Try another comparison</SecondaryButton>
            </div>
          )}
        </section>
      )}
      <Card className="space-y-3">
        <h2 className="font-medium">Fool rate: {rate === null ? "Not yet measured" : `${rate}%`}</h2>
        <p className="text-sm text-muted">The share of tests where you picked the draft or couldn&apos;t tell. Only your guesses and results are stored on this device.</p>
        {scope.length > 0 && (
          <ol reversed className="max-h-44 space-y-1 overflow-auto text-sm text-muted">
            {scope.map((result, index) => (
              <li key={`${result.timestamp}-${index}`}>
                {new Date(result.timestamp).toLocaleDateString()} · {result.choice === "unsure" ? "Couldn’t tell" : fooled(result) ? "Picked the draft" : "Picked the original"} · {foolRate(scope.slice(0, index + 1))}% so far
              </li>
            )).reverse()}
          </ol>
        )}
      </Card>
    </div>
  );
}
