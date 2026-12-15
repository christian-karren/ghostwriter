"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMobileNav } from "./MobileNav";
import { useStudio } from "./StudioProvider";

const BASE = process.env.NEXT_PUBLIC_BASE_PATH || "";

export function Nav() {
  const { openHistory } = useMobileNav();
  const { active, setMemoryOpen } = useStudio();
  const pathname = usePathname();
  const writing = pathname?.startsWith("/voice/generate");
  return <nav className="studio-topbar" aria-label="Main navigation">
    <Link href="/voice" className="studio-brand">
      <Image src={`${BASE}/ghostwriter.png`} alt="Ghostwriter" width={40} height={40} priority className="h-10 w-10 object-contain" />
      <span className="font-wordmark">GHOSTWRITER</span>
    </Link>
    <div className="studio-topbar-center"><span>{writing ? "Writing studio" : "Your voice"}</span><span aria-hidden>/</span><span>{writing ? active?.title ?? "Untitled draft" : "Ghostwriter"}</span></div>
    <button className="studio-topbar-memory" onClick={() => setMemoryOpen(true)}>My voice <span aria-hidden>◈</span></button>
    <button className="studio-mobile-menu" aria-label="Open writing library" onClick={openHistory}>☰</button>
  </nav>;
}
