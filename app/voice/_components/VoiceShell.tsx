"use client";

import { usePathname } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { DataProvider } from "../_lib/DataProvider";
import { checkDraftingReadiness, type DraftingReadiness } from "../_lib/openai";
import { AccountGate } from "./AccountGate";
import { Atmosphere } from "./Atmosphere";
import { MobileNavProvider } from "./MobileNav";
import { Nav } from "./Nav";
import { StudioProvider, type ExitStatus } from "./StudioProvider";
import { StudioSidebar } from "./StudioSidebar";
import { MemoryDrawer } from "./MemoryDrawer";
import "./studio.css";
import "./restrained.css";
import "./icon-led.css";

export function VoiceShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const isOnboarding = pathname?.startsWith("/voice/onboarding") ?? false;
  const [readiness, setReadiness] = useState<DraftingReadiness>();
  const [attempt, setAttempt] = useState(0);
  const [checking, setChecking] = useState(false);
  const exitStatus = useRef<ExitStatus>("saved");
  const exitDialog = useRef<HTMLDialogElement>(null);
  const [exitError, setExitError] = useState<"clean" | "unsaved" | null>(null);

  const confirmExit = useCallback(() => {
    const previous = exitStatus.current;
    if (previous === "quitting") return;
    exitStatus.current = "quitting";
    void invoke("confirm_exit").catch(() => {
      exitStatus.current = previous;
      setExitError(previous === "saved" ? "clean" : "unsaved");
    });
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (exitStatus.current === "unsaved") event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    const subscription = listen("studio-exit-requested", () => {
      if (exitStatus.current === "quitting") return;
      setExitError(null);
      if (exitStatus.current === "saved") confirmExit();
      else if (exitDialog.current && !exitDialog.current.open) exitDialog.current.showModal();
    });
    void subscription.catch(console.error);
    return () => { void subscription.then((unlisten) => unlisten(), () => {}); };
  }, [confirmExit]);

  useEffect(() => {
    let current = true;
    setChecking(true);
    void checkDraftingReadiness().then(
      (result) => { if (current) setReadiness(result); },
      () => {
        if (current) setReadiness({
          status: "temporary_outage", source: "none", retryable: true, code: null,
          message: "Could not check drafting availability.",
        });
      },
    ).finally(() => { if (current) setChecking(false); });
    return () => { current = false; };
  }, [attempt, pathname]);

  const warning = readiness && readiness.status !== "ready" && (
    <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-neutral-200 bg-amber-50 px-4 py-2 text-sm text-neutral-800">
      <p role="status">{readiness.message ?? "AI drafting is unavailable."} You can still write and export manually.</p>
      {readiness.retryable && <button type="button" className="underline" disabled={checking} onClick={() => setAttempt((value) => value + 1)}>
        {checking ? "Checking…" : "Retry"}
      </button>}
    </div>
  );

  return (
    <>
      <AccountGate>
        <DataProvider>
          <Atmosphere />
          {isOnboarding ? (
            <div className="flex min-h-dvh flex-col">
              {warning}
              {children}
            </div>
          ) : (
            <StudioProvider exitStatus={exitStatus}>
              <MobileNavProvider>
                <Nav />
                <Suspense fallback={null}><StudioSidebar /></Suspense>
                <main className={pathname?.startsWith("/voice/generate") ? "studio-main" : pathname?.startsWith("/voice/profiles") ? "studio-profiles-main" : "studio-secondary-main"}>
                  {warning}
                  {children}
                </main>
                <MemoryDrawer />
              </MobileNavProvider>
            </StudioProvider>
          )}
        </DataProvider>
      </AccountGate>
      {exitError === "clean" && <p role="alert">Could not quit. Your writing is still open.</p>}
      <dialog ref={exitDialog} aria-labelledby="unsaved-exit-title" aria-describedby="unsaved-exit-description"
        className="m-auto w-[min(28rem,calc(100%-2rem))] rounded-2xl bg-white p-6 text-neutral-900 shadow-xl backdrop:bg-black/40">
        <h2 id="unsaved-exit-title" className="text-lg font-semibold">Your latest edits are not saved</h2>
        <p id="unsaved-exit-description" className="mt-2 text-sm">Copy or export them before quitting.</p>
        {exitError === "unsaved" && <p role="alert" className="mt-2 text-sm text-red-700">Could not quit. Your edits are still open.</p>}
        <div className="mt-5 flex flex-wrap gap-2">
          <button type="button" className="rounded-full bg-neutral-900 px-4 py-2 text-sm text-white"
            onClick={() => exitDialog.current?.close()}>Keep editing</button>
          <button type="button" className="rounded-full border border-neutral-300 px-4 py-2 text-sm"
            onClick={confirmExit}>Quit without saving</button>
        </div>
      </dialog>
    </>
  );
}
