"use client";

import { useState } from "react";

import { isTauriEnv, openDataDir, saveSettings } from "../_lib/storage";
import { useData } from "../_lib/DataProvider";
import type { Settings } from "../_lib/types";
import {
  Card,
  PageHeader,
  SecondaryButton,
} from "../_components/ui";

export default function SettingsPage() {
  const { settings, refreshSettings } = useData();
  const [draft, setDraft] = useState<Settings>(settings);
  const [saved, setSaved] = useState(false);
  const isDesktop = isTauriEnv();

  async function update(patch: Partial<Settings>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    await saveSettings(next);
    await refreshSettings();
    setSaved(true);
    window.setTimeout(() => setSaved(false), 1200);
  }

  return (
    <div className="pt-14 pb-16 space-y-12">
      <PageHeader
        eyebrow="Settings"
        title="Your configuration"
        description={isDesktop
          ? "Your writing data lives in your app data folder."
          : "Your writing data lives in this browser’s storage."}
      />

      <Card className="space-y-2">
        <h2 className="text-[14px] font-medium tracking-tight2">AI drafting</h2>
        <p className="text-[12px] text-muted">
          Ghostwriter sends your request and relevant writing samples to OpenAI through its proxy. You do not need an API key.
        </p>
        {saved && <span className="text-[11.5px] text-accent">Settings saved</span>}
      </Card>

      <Card className="space-y-4">
        <div className="flex items-baseline justify-between">
          <div className="space-y-0.5">
            <h2 className="text-[14px] font-medium tracking-tight2">Temperature</h2>
            <p className="text-[12px] text-muted">
              Lower stays close to your samples. Higher takes more creative risk.
            </p>
          </div>
          <span className="font-mono text-[14px] tabular-nums text-foreground/90">
            {draft.temperature.toFixed(2)}
          </span>
        </div>
        <input
          type="range"
          min={0}
          max={1}
          step={0.05}
          value={draft.temperature}
          onChange={(e) => update({ temperature: Number(e.target.value) })}
          className="w-full accent-[var(--accent)]"
        />
        <div className="flex justify-between text-[11px] font-mono text-muted">
          <span>0.00</span>
          <span>0.50</span>
          <span>1.00</span>
        </div>
      </Card>

      {isDesktop && (
        <Card className="space-y-4">
          <div className="space-y-0.5">
            <h2 className="text-[14px] font-medium tracking-tight2">Your data folder</h2>
            <p className="text-[12px] text-muted">
              Samples, voice profile, revisions, and generation history all live on disk
              as plain files. Edit them in your favorite editor, run git on the folder,
              back them up however you want.
            </p>
          </div>
          <div>
            <SecondaryButton onClick={openDataDir}>Open data folder</SecondaryButton>
          </div>
        </Card>
      )}

      {!isDesktop && (
        <Card className="space-y-4">
          <div className="space-y-0.5">
            <h2 className="text-[14px] font-medium tracking-tight2">Want filesystem access?</h2>
            <p className="text-[12px] text-muted">
              The desktop app keeps your samples, voice profile, revisions, and full
              draft history as plain files you can edit by hand, run git on, and back
              up. The web version stores everything in this browser&apos;s storage.
            </p>
          </div>
          <div>
            <SecondaryButton
              onClick={() => {
                window.open(
                  "https://github.com/christian-karren/ghostwriter/releases/latest",
                  "_blank",
                );
              }}
            >
              Download desktop app
            </SecondaryButton>
          </div>
        </Card>
      )}
    </div>
  );
}
