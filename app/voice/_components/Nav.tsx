"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMobileNav } from "./MobileNav";

const BASE = process.env.NEXT_PUBLIC_BASE_PATH || "";

export function Nav() {
  const { openHistory } = useMobileNav();
  const pathname = usePathname();
  const writing = pathname?.startsWith("/voice/generate");
  const profiles = pathname?.startsWith("/voice/profiles");
  return <header className="studio-topbar">
    <Link href="/voice/generate" className="studio-brand">
      <Image src={`${BASE}/ghostwriter.png`} alt="Ghostwriter" width={40} height={40} priority className="h-10 w-10 object-contain" />
      <span className="font-wordmark">GHOSTWRITER</span>
    </Link>
    <nav className="studio-primary-nav" aria-label="Main navigation">
      <Link href="/voice/generate" aria-current={writing ? "page" : undefined}>Write</Link>
      <Link href="/voice/profiles" aria-current={profiles ? "page" : undefined}>Voice profiles</Link>
    </nav>
    <Link href="/voice/settings" className="studio-settings-link">Settings</Link>
    <button className="studio-mobile-menu" aria-label={profiles ? "Open voice profiles" : "Open writing library"} onClick={openHistory}>☰</button>
  </header>;
}
