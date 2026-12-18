"use client";

import { useEffect, useState } from "react";

import { isTauriEnv, openDataDir, saveSettings } from "../_lib/storage";
import { useData } from "../_lib/DataProvider";
import { hasOpenAIKey, removeOpenAIKey, saveOpenAIKey } from "../_lib/backends/desktopKey";
import type { Settings } from "../_lib/types";
import {
  Card,
  PageHeader,
  SecondaryButton,
  inputClass,
} from "../_components/ui";

function OpenAIKeySettings() {
  const [key, setKey] = useState("");
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    hasOpenAIKey()
      .then(setConfigured)
      .catch((err) => setError(typeof err === "string" ? err : "Could not check your API key in Keychain."))
      .finally(() => setBusy(false));
  }, []);

  async function updateKey(remove: boolean) {
    setBusy(true);
    setError("");
    try {
      if (remove) await removeOpenAIKey();
      else await saveOpenAIKey(key);
      setConfigured(!remove);
      setKey("");
    } catch (err) {
      setError(typeof err === "string" ? err : "Could not update your API key in Keychain.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-[12px] text-muted">
        Stored in macOS Keychain. Overrides Ghostwriter’s drafting service.
      </p>
      <p role="status" className="text-[12px] text-muted">
        {configured === null
          ? (busy ? "Checking Keychain…" : "Key status unavailable")
          : (configured ? "API key saved" : "No API key saved")}
      </p>
      <label htmlFor="openai-key" className="block text-[12px]">OpenAI API key</label>
      <input
        id="openai-key"
        type="password"
        autoComplete="off"
        spellCheck={false}
        className={inputClass}
        value={key}
        disabled={busy}
        onChange={(event) => setKey(event.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <SecondaryButton disabled={busy || !key.trim()} onClick={() => updateKey(false)}>
          {configured ? "Replace key" : "Save key"}
        </SecondaryButton>
        {configured && (
          <SecondaryButton disabled={busy} onClick={() => updateKey(true)}>Remove key</SecondaryButton>
        )}
      </div>
      {error && <p role="alert" className="text-[12px] text-muted">{error}</p>}
    </div>
  );
}

export default function SettingsPage() {
  const { settings, refreshSettings } = useData();
  const [draft, setDraft] = useState<Settings>(settings);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [isDesktop, setIsDesktop] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    setIsDesktop(isTauriEnv());
  }, []);

  async function update(patch: Partial<Settings>) {
    const next = { ...draft, ...patch };
    setDraft(next);
    setSaveError("");
    try {
      await saveSettings(next);
      await refreshSettings();
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1200);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Could not save settings.");
    }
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
        <p className="text-[12px] text-muted">Drafting uses Ghostwriter’s service. No API key needed.</p>
        {isDesktop && <details><summary className="text-[12px] cursor-pointer">Optional OpenAI key</summary><OpenAIKeySettings /></details>}
        {saved && <span className="text-[11.5px] text-accent">Settings saved</span>}
        {saveError && <p role="alert" className="text-[12px] text-muted">{saveError}</p>}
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
            <SecondaryButton
              onClick={() => {
                setSaveError("");
                void openDataDir().catch((error) => {
                  setSaveError(error instanceof Error ? error.message : "Could not open data folder.");
                });
              }}
            >
              Open data folder
            </SecondaryButton>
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
                  "noopener,noreferrer",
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
