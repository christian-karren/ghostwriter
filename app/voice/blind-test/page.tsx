"use client";

import { useEffect, useState } from "react";

import { Banner, Card, FieldLabel, PageHeader, PrimaryButton, SecondaryButton, textareaClass } from "../_components/ui";
import { arrangeReplies, fooled, foolRate, type BlindResult, type Choice } from "../_lib/blind.mjs";
import { useData } from "../_lib/DataProvider";
import { generateText } from "../_lib/openai";
import { hydrateSamples } from "../_lib/storage";
import { draftReply, replySystemPrompt } from "../_lib/voicePipeline.mjs";

const HISTORY_KEY = "gw.blind-results.v1";

export default function BlindTestPage() {
  const { settings, samples, profile, corrections } = useData();
  const [incoming, setIncoming] = useState("");
  const [reply, setReply] = useState("");
  const [pair, setPair] = useState<ReturnType<typeof arrangeReplies> | null>(null);
  const [flagged, setFlagged] = useState<string[]>([]);
  const [results, setResults] = useState<BlindResult[]>([]);
  const [answer, setAnswer] = useState<BlindResult | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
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
      const heldOut = reply.trim().replace(/\s+/g, " ");
      const fullSamples = (await hydrateSamples(samples)).filter((sample) => sample.content.trim().replace(/\s+/g, " ") !== heldOut);
      const result = await draftReply({
        incoming,
        systemPrompt: replySystemPrompt(fullSamples, fullSamples.length === samples.length ? profile?.profile : undefined, corrections.digest),
        temperature: settings.temperature,
      }, generateText);
      setPair(arrangeReplies(reply.trim(), result.text, Math.random() < 0.5));
      setFlagged(result.flagged);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not draft a reply.");
    } finally {
      setPending(false);
    }
  }

  function choose(choice: Choice) {
    if (!pair || answer) return;
    const result = { timestamp: Date.now(), choice, real: pair.real };
    const next = [...results, result];
    setAnswer(result);
    setResults(next);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch {
      setError("Could not save this result on this device.");
    }
  }

  const rate = foolRate(results);
  return (
    <div className="pt-14 pb-16 space-y-8">
      <PageHeader eyebrow="Voice check" title="Can you spot your own reply?" description="Compare a Ghostwriter draft with a real reply you sent. Ghostwriter drafts from the incoming message and your existing voice guidance. For a fair test, pick a reply you haven't used as a sample or revision." />
      {error && <Banner tone="error">{error}</Banner>}
      {!pair ? (
        <Card className="space-y-5">
          <form className="space-y-5" onSubmit={(event) => { event.preventDefault(); void compare(); }}>
            <div className="space-y-2">
              <FieldLabel htmlFor="incoming">Incoming message</FieldLabel>
              <textarea id="incoming" className={textareaClass} rows={5} value={incoming} disabled={pending} onChange={(event) => setIncoming(event.target.value)} />
            </div>
            <div className="space-y-2">
              <FieldLabel htmlFor="real-reply">Your real reply</FieldLabel>
              <textarea id="real-reply" className={textareaClass} rows={5} value={reply} disabled={pending} onChange={(event) => setReply(event.target.value)} />
            </div>
            <PrimaryButton type="submit" disabled={pending || !incoming.trim() || !reply.trim()}>
              {pending ? "Drafting…" : "Compare replies"}
            </PrimaryButton>
          </form>
        </Card>
      ) : (
        <section className="space-y-4" aria-label="Reply comparison">
          <p className="text-sm text-muted">{answer ? "Answer revealed" : "Which reply did you write?"}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            {(["A", "B"] as const).map((label) => (
              <Card key={label} className="min-w-0 space-y-4">
                <h2 className="font-medium">Reply {label}{answer && (answer.real === label ? " · Yours" : " · Ghostwriter")}</h2>
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{pair[label]}</p>
                {!answer && <SecondaryButton onClick={() => choose(label)}>I wrote {label}</SecondaryButton>}
              </Card>
            ))}
          </div>
          {!answer ? (
            <SecondaryButton onClick={() => choose("unsure")}>I can&apos;t tell</SecondaryButton>
          ) : (
            <div className="space-y-4" aria-live="polite">
              <Banner tone="success">{answer.choice === "unsure" ? "You couldn’t tell them apart." : fooled(answer) ? "You picked the draft." : "You spotted your real reply."}</Banner>
              {flagged.length > 0 && <Banner tone="info">Flagged as AI-sounding: {flagged.map((phrase) => `“${phrase}”`).join(", ")}</Banner>}
              <SecondaryButton onClick={() => { setAnswer(null); setPair(null); setIncoming(""); setReply(""); setError(""); }}>Try another reply</SecondaryButton>
            </div>
          )}
        </section>
      )}
      <Card className="space-y-3">
        <h2 className="font-medium">Fool rate: {rate === null ? "Not yet measured" : `${rate}%`}</h2>
        <p className="text-sm text-muted">The share of tests where you picked the draft or couldn&apos;t tell. Only your guesses and results are stored on this device.</p>
        {results.length > 0 && (
          <ol reversed className="max-h-44 space-y-1 overflow-auto text-sm text-muted">
            {results.map((result, index) => (
              <li key={`${result.timestamp}-${index}`}>
                {new Date(result.timestamp).toLocaleDateString()} · {result.choice === "unsure" ? "Couldn’t tell" : fooled(result) ? "Picked the draft" : "Picked your reply"} · {foolRate(results.slice(0, index + 1))}% so far
              </li>
            )).reverse()}
          </ol>
        )}
      </Card>
    </div>
  );
}
