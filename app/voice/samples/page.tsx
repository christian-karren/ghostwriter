"use client";

import { useEffect, useMemo, useState } from "react";

import {
  deleteSample,
  hydrateSamples,
  updateSample,
} from "../_lib/storage";
import { useData } from "../_lib/DataProvider";
import { SampleImport } from "../_components/SampleImport";
import { FORMATS, sampleFormat } from "../_lib/scopedVoice.mjs";
import { formatRelativeTime } from "../_lib/time";
import type { SampleMeta, WritingFormat } from "../_lib/types";
import {
  Banner,
  Card,
  Eyebrow,
  GhostButton,
  Hint,
  PageHeader,
  PrimaryButton,
  SecondaryButton,
  inputClass,
  textareaClass,
} from "../_components/ui";

const PREVIEW_LEN = 320;

export default function SamplesPage() {
  const {
    samples,
    profile,
    profileSyncing,
    profileSyncError,
    refreshSamples,
    regenerateProfile,
  } = useData();

  const [hydrated, setHydrated] = useState<Map<string, string>>(new Map());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editContent, setEditContent] = useState("");
  const [editLoading, setEditLoading] = useState(false);
  const [editFormat, setEditFormat] = useState<WritingFormat>();

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const ids = samples.map((s) => s.id);
      const missing = ids.filter((id) => !hydrated.has(id));
      if (missing.length === 0) return;
      const metaToHydrate = samples.filter((s) => missing.includes(s.id));
      const hydratedSamples = await hydrateSamples(metaToHydrate);
      if (cancelled) return;
      setHydrated((prev) => {
        const next = new Map(prev);
        for (const s of hydratedSamples) {
          next.set(s.id, s.content);
        }
        return next;
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [samples, hydrated]);

  async function handleDelete(id: string) {
    if (!confirm("Delete this sample?")) return;
    await deleteSample(id);
    if (editingId === id) setEditingId(null);
    setHydrated((prev) => {
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
    await refreshSamples();
  }

  async function startEdit(s: SampleMeta) {
    setEditingId(s.id);
    setEditName(s.name);
    setEditFormat(sampleFormat(s));
    if (s.extractedPath) {
      setEditContent("");
      setEditLoading(false);
      return;
    }
    setEditLoading(true);
    const cached = hydrated.get(s.id);
    if (cached !== undefined) {
      setEditContent(cached);
      setEditLoading(false);
      return;
    }
    const [full] = await hydrateSamples(samples.filter((x) => x.id === s.id));
    setEditContent(full?.content ?? "");
    setEditLoading(false);
  }

  async function saveEdit() {
    if (!editingId) return;
    const sample = samples.find((s) => s.id === editingId);
    const isPdf = !!sample?.extractedPath;
    await updateSample(editingId, {
      name: editName,
      format: editFormat,
      text: isPdf ? undefined : editContent,
    });
    setEditingId(null);
    setHydrated((prev) => {
      const next = new Map(prev);
      if (!isPdf) next.set(editingId, editContent);
      return next;
    });
    await refreshSamples();
  }

  const totalWords = useMemo(
    () => samples.reduce((acc, s) => acc + s.wordCount, 0),
    [samples],
  );

  return (
    <div className="pt-8 pb-24 space-y-12">
      <PageHeader
        eyebrow="Samples"
        title="Your writing library."
        description="Anything you've written that sounds like you. The more you add, the sharper the voice match. A few thousand words across multiple pieces is the sweet spot."
      />

      <section
        className="space-y-5 reveal"
        style={{ animationDelay: "80ms" }}
      >
        <div className="flex items-baseline justify-between gap-4">
          <div className="space-y-2">
            <Eyebrow>Voice profile</Eyebrow>
            <p className="text-[14px] text-muted leading-[1.6] max-w-[60ch]">
              A distilled description of your voice, updated automatically whenever
              your samples change.
            </p>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {profile && !profileSyncing && (
              <span className="mono text-[11px] text-faint tracking-wide">
                {formatRelativeTime(profile.generatedAt)}
              </span>
            )}
            {profileSyncing && (
              <span className="inline-flex items-center gap-1.5 text-[11px] text-violet">
                <span className="h-1.5 w-1.5 rounded-full bg-violet animate-pulse" />
                Distilling…
              </span>
            )}
            {profile &&
              !profileSyncing &&
              samples.length > 0 &&
              !profile.userEdited && (
                <GhostButton
                  onClick={() => {
                    regenerateProfile().catch((err) =>
                      console.error("regenerate profile failed", err),
                    );
                  }}
                >
                  Regenerate
                </GhostButton>
              )}
          </div>
        </div>
        <Card className="space-y-5">
          {!profile && samples.length === 0 && (
            <p className="text-[14px] text-muted leading-relaxed">
              Add samples below and a voice profile will be distilled automatically.
            </p>
          )}
          {!profile && samples.length > 0 && !profileSyncError && (
            <p className="text-[14px] text-muted italic leading-relaxed">
              Reading your samples…
            </p>
          )}
          {profile && (
            <>
              {profile.userEdited && (
                <Banner tone="warn">
                  This profile was edited by hand in voice/profile.md. Auto-updates
                  paused. Delete the file (in your data folder) to resume.
                </Banner>
              )}
              <p className="text-[15px] leading-[1.7] whitespace-pre-wrap text-ink/90">
                {profile.profile}
              </p>
            </>
          )}
          {profileSyncError && (
            <>
              <Banner tone="error">Couldn&apos;t refresh voice profile: {profileSyncError}</Banner>
              {!profile && <GhostButton onClick={() => void regenerateProfile().catch(() => {})}>Retry</GhostButton>}
            </>
          )}
        </Card>
      </section>

      <SampleImport onSaved={refreshSamples} />

      <section
        className="space-y-5 reveal"
        style={{ animationDelay: "320ms" }}
      >
        <div className="flex items-baseline justify-between gap-4">
          <div className="space-y-2">
            <Eyebrow>Library</Eyebrow>
            <p className="text-[14px] text-text-hi">
              <span className="font-medium text-text-hi">
                {samples.length} {samples.length === 1 ? "piece" : "pieces"}
              </span>
              {totalWords > 0 && (
                <span className="text-text-mid">
                  {" · "}
                  {totalWords.toLocaleString()} words total
                </span>
              )}
            </p>
          </div>
        </div>

        {samples.length === 0 && (
          <Card className="text-center py-12">
            <p className="text-[14px] text-text-low">No samples yet.</p>
          </Card>
        )}

        <ul className="space-y-3">
          {samples.map((s) => {
            const isEditing = editingId === s.id;
            const fullText = hydrated.get(s.id) ?? "";
            const preview = fullText.slice(0, PREVIEW_LEN);
            const isPdf = !!s.extractedPath;

            if (isEditing) {
              return (
                <Card as="li" key={s.id} className="space-y-3">
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    className={inputClass}
                  />
                  <select aria-label="Writing format" className={inputClass} value={editFormat ?? ""}
                    onChange={(event) => setEditFormat(event.target.value as WritingFormat)}>
                    {!editFormat && <option value="" disabled>Unclassified</option>}
                    {FORMATS.map((format) => <option key={format}>{format}</option>)}
                  </select>
                  {isPdf ? (
                    <Hint>
                      This sample was extracted from a PDF. You can rename it but the
                      text is read-only here. Edit the source file directly if needed.
                    </Hint>
                  ) : editLoading ? (
                    <Hint>Loading content…</Hint>
                  ) : (
                    <textarea
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      rows={12}
                      className={textareaClass}
                    />
                  )}
                  <div className="flex items-center gap-2">
                    <PrimaryButton onClick={saveEdit} disabled={editLoading}>
                      Save
                    </PrimaryButton>
                    <SecondaryButton onClick={() => setEditingId(null)}>
                      Cancel
                    </SecondaryButton>
                  </div>
                </Card>
              );
            }

            return (
              <Card
                as="li"
                key={s.id}
                className="space-y-3 transition-shadow duration-200 hover:shadow-bloom"
              >
                <div className="flex items-baseline justify-between gap-4">
                  <h3 className="text-[16px] font-medium tracking-[-0.012em] text-text-hi">
                    {s.name}
                    <span className="ml-2 text-xs text-muted">{sampleFormat(s) ?? "unclassified"} · {s.voiceId && s.voiceId !== "self" ? s.voiceId.replace(/^author:/, "").replace(/-/g, " ") : "My voice"}</span>
                    {isPdf && (
                      <span className="ml-2 inline-block mono text-[10px] text-text-low uppercase tracking-wider">
                        pdf
                      </span>
                    )}
                  </h3>
                  <span className="mono text-[11px] text-text-low shrink-0">
                    {s.wordCount.toLocaleString()} words
                  </span>
                </div>
                <p className="text-[13.5px] text-text-mid leading-relaxed whitespace-pre-wrap">
                  {preview || (
                    <span className="text-text-low">Loading preview…</span>
                  )}
                  {fullText.length > preview.length && (
                    <span className="text-text-low">…</span>
                  )}
                </p>
                <div className="flex items-center gap-4 pt-1">
                  <GhostButton onClick={() => startEdit(s)}>Edit</GhostButton>
                  <GhostButton
                    onClick={() => handleDelete(s.id)}
                    className="!text-rose-300/70 hover:!text-rose-200"
                  >
                    Delete
                  </GhostButton>
                </div>
              </Card>
            );
          })}
        </ul>

        {totalWords > 0 && totalWords < 1000 && (
          <Hint>
            Voice matching gets noticeably better past 1,000 words. Keep adding.
          </Hint>
        )}
      </section>
    </div>
  );
}
