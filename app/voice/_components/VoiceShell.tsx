"use client";

import { usePathname } from "next/navigation";
import { Suspense, useEffect, useState, type ReactNode } from "react";

import { DataProvider } from "../_lib/DataProvider";
import { checkDraftingReadiness, type DraftingReadiness } from "../_lib/openai";
import { Atmosphere } from "./Atmosphere";
import { MobileNavProvider } from "./MobileNav";
import { Nav } from "./Nav";
import { StudioProvider } from "./StudioProvider";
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
    <div className={isOnboarding ? "fixed inset-x-4 top-4 z-50 mx-auto max-w-xl" : ""}>
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-neutral-200 bg-amber-50 px-4 py-2 text-sm text-neutral-800">
        <p role="status">{readiness.message ?? "AI drafting is unavailable."} You can still write and export manually.</p>
        {readiness.retryable && <button type="button" className="underline" disabled={checking} onClick={() => setAttempt((value) => value + 1)}>
          {checking ? "Checking…" : "Retry"}
        </button>}
      </div>
    </div>
  );

  return (
    <DataProvider>
      <Atmosphere />
      {isOnboarding ? (
        <>{warning}{children}</>
      ) : (
        <StudioProvider>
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
  );
}
