"use client";

import Link from "next/link";
import { useState } from "react";

import {
  Banner,
  Card,
  Eyebrow,
  GhostButton,
  Hint,
  PageHeader,
  SecondaryButton,
} from "../_components/ui";
import { useStudio } from "../_components/StudioProvider";
import { consolidateDigest, preferenceScopes } from "../_lib/corrections";
import {
  clearCorrections,
  deleteCorrection,
  saveCorrectionsDigest,
} from "../_lib/storage";
import { useData } from "../_lib/DataProvider";
import { formatRelativeTime } from "../_lib/time";
import type { Correction } from "../_lib/types";

export default function CorrectionsPage() {
  const { corrections: log, refreshCorrections } = useData();
  const { state, learningId, purgeLearningCopy } = useStudio();
  const [status, setStatus] = useState<{
    state: "idle" | "rebuilding" | "forgetting" | "error";
    message?: string;
  }>({ state: "idle" });
  const [expandedId, setExpandedId] = useState<string | null>(null);

  async function handleRebuildDigest() {
    if (!hasGeneralPreferences) {
      setStatus({
        state: "error",
        message: "No general preferences to consolidate.",
      });
      return;
    }
    setStatus({ state: "rebuilding" });
    try {
      const corrections = log.corrections.filter((c) => !c.format && (c.voiceId ?? "self") === "self");
      const digest = await consolidateDigest({ corrections });
      await saveCorrectionsDigest({
        markdown: digest,
        sourceCorrectionIds: corrections.map((c) => c.id),
        force: log.digestUserEdited ?? false,
        machine: true,
      });
      await refreshCorrections();
      setStatus({ state: "idle" });
    } catch (err) {
      setStatus({
        state: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async function handleDelete(id: string) {
    if (!state || !confirm("Forget this preference? Your draft document will stay unchanged.")) return;
    await forgetPreferences([id], () => deleteCorrection(id));
  }

  async function handleClearAll() {
    if (!state || !confirm("Forget all saved preferences and clear the digest? Your draft documents will stay unchanged.")) return;
    await forgetPreferences(log.corrections.map((c) => c.id), clearCorrections);
  }

  async function forgetPreferences(ids: string[], remove: () => Promise<void>) {
    setStatus({ state: "forgetting" });
    try {
      await remove();
      const purged = (await Promise.all(ids.map(purgeLearningCopy))).every(Boolean);
      if (expandedId && ids.includes(expandedId)) setExpandedId(null);
      await refreshCorrections();
      setStatus({
        state: purged ? "idle" : "error",
        message: purged ? "Preferences forgotten and their learning copies removed. Your draft documents are unchanged."
          : "Preferences forgotten. Retry saving the studio to remove the learning copies from device storage. Your draft documents are unchanged.",
      });
    } catch (error) {
      setStatus({ state: "error", message: error instanceof Error ? error.message : String(error) });
    }
  }

  const hasCorrections = log.corrections.length > 0;
  const hasDigest = log.digest.trim().length > 0;
  const hasGeneralPreferences = log.corrections.some((c) => !c.format && (c.voiceId ?? "self") === "self");
  const busy = status.state === "rebuilding" || status.state === "forgetting";
  const forgetDisabled = !state || !!learningId || busy;

  return (
    <div className="pt-14 pb-16 space-y-12">
      <PageHeader
        eyebrow="Voice & memory"
        title="Saved writing preferences"
        description="Remember an edited draft’s proposed rule only when you want Ghostwriter to use it again. Confirmed rules apply to your personal voice in the format you chose."
      />

      <section className="space-y-3">
        <div className="flex items-baseline justify-between gap-4">
          <div className="space-y-1">
            <Eyebrow>Active digest</Eyebrow>
            <p className="text-[13px] text-muted leading-relaxed max-w-prose">
              General guidance is separate from format-specific preferences. You
              can edit it directly in Voice &amp; memory.
            </p>
          </div>
          {log.digestUpdatedAt > 0 && (
            <span className="font-mono text-[11px] text-muted shrink-0">
              {formatRelativeTime(log.digestUpdatedAt)}
            </span>
          )}
        </div>
        <Card className="space-y-4">
          {log.digestUserEdited && (
            <Banner tone="warn">
              You&apos;ve edited voice/corrections.md by hand. Rebuilding the digest
              will overwrite your edits (the previous version is backed up under
              voice/.history/).
            </Banner>
          )}
          {hasDigest ? (
            <p className="text-[14.5px] leading-relaxed whitespace-pre-wrap text-foreground/90">
              {log.digest}
            </p>
          ) : (
            <p className="text-[14px] text-muted leading-relaxed italic">
              No general guidance yet.
            </p>
          )}
          {hasCorrections && (
            <div className="flex items-center gap-2 pt-1 flex-wrap">
              {hasGeneralPreferences && <SecondaryButton
                onClick={handleRebuildDigest}
                disabled={busy}
              >
                {status.state === "rebuilding" ? "Rebuilding…" : "Rebuild digest"}
              </SecondaryButton>}
              <GhostButton disabled={forgetDisabled} onClick={handleClearAll}>Forget all preferences</GhostButton>
            </div>
          )}
          {status.state === "error" && status.message && (
            <Banner tone="error">{status.message}</Banner>
          )}
          {status.state === "idle" && status.message && <p role="status">{status.message}</p>}
        </Card>
      </section>

      <section className="space-y-3">
        <div className="space-y-1">
          <Eyebrow>History</Eyebrow>
          <p className="text-[14px] text-foreground/80">
            <span className="font-medium">
              {log.corrections.length}{" "}
              {log.corrections.length === 1 ? "saved edit" : "saved edits"}
            </span>
            {log.corrections.length > 0 && (
              <span className="text-muted">
                {" · "}
                {log.corrections.reduce((a, c) => a + c.lessons.length, 0)} lessons total
              </span>
            )}
          </p>
        </div>

        {!hasCorrections && (
          <Card className="text-center py-10">
            <p className="text-[14px] text-muted">
              No saved preferences yet. Head to{" "}
              <Link
                href="/voice/generate"
                className="text-foreground underline underline-offset-4"
              >
                Generate
              </Link>
              , edit a draft, then decide whether to remember the proposed preference in Voice &amp; memory.
            </p>
          </Card>
        )}

        <ul className="space-y-3">
          {log.corrections.map((c) => (
            <CorrectionCard
              key={c.id}
              correction={c}
              expanded={expandedId === c.id}
              forgetDisabled={forgetDisabled}
              onToggle={() => setExpandedId(expandedId === c.id ? null : c.id)}
              onDelete={() => handleDelete(c.id)}
            />
          ))}
        </ul>

        {hasCorrections && (
          <Hint>
            Format-specific preferences are kept out of the general digest and
            used only for matching personal drafts.
          </Hint>
        )}
      </section>
    </div>
  );
}

function CorrectionCard({
  correction,
  expanded,
  forgetDisabled,
  onToggle,
  onDelete,
}: {
  correction: Correction;
  expanded: boolean;
  forgetDisabled: boolean;
  onToggle: () => void;
  onDelete: () => void;
}) {
  const shortRequest =
    correction.request.length > 96
      ? correction.request.slice(0, 96) + "…"
      : correction.request || "(no request recorded)";

  return (
    <Card as="li" className="space-y-3">
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="text-[14px] font-medium tracking-tight2 truncate">
          {shortRequest}
        </h3>
        <span className="font-mono text-[11px] text-muted shrink-0">
          {correction.format ? preferenceScopes[correction.format].label : "General"} · {formatRelativeTime(correction.createdAt)}
        </span>
      </div>
      <div>
        <p className="text-[12px] text-muted uppercase tracking-eyebrow mb-2">
          {correction.lessons.length}{" "}
          {correction.lessons.length === 1 ? "lesson" : "lessons"}
        </p>
        <ul className="space-y-1.5">
          {correction.lessons.map((lesson, i) => (
            <li
              key={i}
              className="text-[13.5px] text-foreground/85 leading-relaxed pl-4 relative"
            >
              <span className="absolute left-0 top-[8px] inline-block h-1 w-1 rounded-full bg-accent" />
              {lesson}
            </li>
          ))}
        </ul>
      </div>
      {expanded && (
        <div className="space-y-4 pt-2 border-t border-hairline">
          <div className="space-y-1.5">
            <p className="text-[11px] text-muted uppercase tracking-eyebrow">
              Before
            </p>
            <p className="text-[13px] text-foreground/75 leading-relaxed whitespace-pre-wrap">
              {correction.draft || "Nothing"}
            </p>
          </div>
          <div className="space-y-1.5">
            <p className="text-[11px] text-muted uppercase tracking-eyebrow">
              After
            </p>
            <p className="text-[13px] text-foreground/90 leading-relaxed whitespace-pre-wrap">
              {correction.rewrite || "Nothing"}
            </p>
          </div>
          {correction.note && (
            <div className="space-y-1.5">
              <p className="text-[11px] text-muted uppercase tracking-eyebrow">
                Your note
              </p>
              <p className="text-[13px] text-foreground/80 leading-relaxed italic">
                {correction.note}
              </p>
            </div>
          )}
        </div>
      )}
      <div className="flex items-center gap-4 pt-1">
        <GhostButton onClick={onToggle}>
          {expanded ? "Hide source edit" : "View source edit"}
        </GhostButton>
        <GhostButton
          onClick={onDelete}
          disabled={forgetDisabled}
          className="!text-red-600 dark:!text-red-400 hover:!text-red-700 dark:hover:!text-red-300"
        >
          Forget
        </GhostButton>
      </div>
    </Card>
  );
}
