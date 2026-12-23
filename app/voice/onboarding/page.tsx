"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import { SampleImport } from "../_components/SampleImport";
import { saveSettings } from "../_lib/storage";
import { useData } from "../_lib/DataProvider";

const WELCOME_AUTO_ADVANCE_MS = 3000;
const LOGO_SRC = `${process.env.NEXT_PUBLIC_BASE_PATH || ""}/ghostwriter.png`;
const FADE_MS = 160;

type Step = "welcome" | "samples";

function wait(ms: number) {
  return new Promise<void>((resolve) => window.setTimeout(resolve, ms));
}

export default function OnboardingPage() {
  const router = useRouter();
  const { settings, refreshSamples, refreshSettings } = useData();
  const [step, setStep] = useState<Step>("welcome");
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const t = window.setTimeout(() => setVisible(true), 20);
    return () => window.clearTimeout(t);
  }, []);

  async function transitionTo(next: Step) {
    setVisible(false);
    await wait(FADE_MS);
    setStep(next);
    await wait(20);
    setVisible(true);
  }

  async function fadeOutAndNavigate(href: string) {
    setVisible(false);
    await wait(FADE_MS);
    router.replace(href);
  }

  async function finish() {
    await saveSettings({ ...settings, onboardingComplete: true });
    await refreshSettings();
    await fadeOutAndNavigate("/voice/generate");
  }

  const content = (() => {
    if (step === "welcome") {
      return <WelcomeStep onAdvance={() => transitionTo("samples")} />;
    }
    return <SamplesStep onSamplesChanged={refreshSamples} onContinue={finish} onSkip={finish} />;
  })();

  return (
    <div
      className="fixed inset-0 transition-opacity ease-out"
      style={{
        opacity: visible ? 1 : 0,
        transitionDuration: `${FADE_MS}ms`,
      }}
    >
      {content}
    </div>
  );
}

function WelcomeStep({ onAdvance }: { onAdvance: () => void }) {
  const advancedRef = useRef(false);
  const safeAdvance = () => {
    if (advancedRef.current) return;
    advancedRef.current = true;
    onAdvance();
  };

  useEffect(() => {
    const t = window.setTimeout(safeAdvance, WELCOME_AUTO_ADVANCE_MS);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <button
      type="button"
      onClick={safeAdvance}
      className="fixed inset-0 min-h-screen w-full bg-white text-neutral-700 flex flex-col items-center justify-center px-8 cursor-pointer focus:outline-none"
      aria-label="Continue"
    >
      <h1 className="text-[44px] sm:text-[64px] md:text-[72px] font-semibold tracking-tight2 text-neutral-800 text-center leading-[1.02]">
        Welcome to Ghostwriter
      </h1>
      <p className="mt-5 text-[18px] sm:text-[20px] text-neutral-500 text-center">
        Teach AI to write in your voice
      </p>
      <Image
        src={LOGO_SRC}
        alt="Ghostwriter"
        width={260}
        height={260}
        priority
        className="mt-12 w-56 h-56 sm:w-64 sm:h-64 object-contain"
      />
    </button>
  );
}

function SamplesStep({
  onSamplesChanged,
  onContinue,
  onSkip,
}: {
  onSamplesChanged: () => Promise<void>;
  onContinue: () => void;
  onSkip: () => void;
}) {
  const [uploaded, setUploaded] = useState(false);

  return (
    <div className="fixed inset-0 min-h-screen w-full overflow-y-auto bg-white text-neutral-800 flex flex-col">
      <div className="flex items-center justify-end px-8 pt-6 sm:pt-8">
        <button
          type="button"
          onClick={onSkip}
          className="rounded-full border border-neutral-300 px-5 py-2 text-[13.5px] text-neutral-600 hover:text-neutral-900 hover:border-neutral-400 transition-colors disabled:opacity-50 disabled:pointer-events-none"
        >
          Do it later
        </button>
      </div>

      <div className="flex-1 flex flex-col items-center justify-center px-6 pb-12 max-w-2xl mx-auto w-full">
        <h2 className="text-[32px] sm:text-[40px] font-semibold tracking-tight2 text-neutral-800 text-center leading-[1.1]">
          Add a writing sample
        </h2>
        <p className="mt-4 text-[15px] sm:text-[16px] text-neutral-500 text-center max-w-lg leading-relaxed">
          Paste something you wrote or choose a file. You can add more formats and author voices later.
        </p>

        <div className="mt-6 w-full">
          <SampleImport allowAuthors={false} onSaved={async () => { await onSamplesChanged(); setUploaded(true); }} />
        </div>

        <button
          type="button"
          onClick={onContinue}
          disabled={!uploaded}
          className="mt-8 inline-flex items-center justify-center gap-1.5 rounded-full bg-neutral-900 text-white px-6 py-3 text-[14px] font-medium tracking-tight transition-all hover:bg-neutral-800 disabled:opacity-40 disabled:pointer-events-none"
        >
          Continue
          <span aria-hidden className="ml-0.5">→</span>
        </button>
      </div>
    </div>
  );
}
