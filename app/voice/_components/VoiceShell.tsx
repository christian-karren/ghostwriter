"use client";

import { usePathname } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import { DataProvider } from "../_lib/DataProvider";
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

  return (
    <DataProvider>
      <Atmosphere />
      {isOnboarding ? (
        children
      ) : (
        <StudioProvider>
          <MobileNavProvider>
            <Nav />
            <Suspense fallback={null}><StudioSidebar /></Suspense>
            <main className={pathname?.startsWith("/voice/generate") ? "studio-main" : pathname?.startsWith("/voice/profiles") ? "studio-profiles-main" : "studio-secondary-main"}>{children}</main>
            <MemoryDrawer />
          </MobileNavProvider>
        </StudioProvider>
      )}
    </DataProvider>
  );
}
