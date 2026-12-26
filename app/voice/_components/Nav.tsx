"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMobileNav } from "./MobileNav";
import { Icon, IconButton } from "./Icon";

const BASE = process.env.NEXT_PUBLIC_BASE_PATH || "";

export function Nav() {
  const { openHistory } = useMobileNav();
  const pathname = usePathname();
  const writing = pathname?.startsWith("/voice/generate");
  const profiles = pathname?.startsWith("/voice/profiles");
  const settings = pathname?.startsWith("/voice/settings");
  return <header className="studio-topbar">
    <Link href="/voice/generate" className="studio-brand">
      <Image src={`${BASE}/ghostwriter.png`} alt="Ghostwriter" width={40} height={40} priority className="h-10 w-10 object-contain" />
      <span className="font-wordmark">GHOSTWRITER</span>
    </Link>
    <nav className="studio-primary-nav" aria-label="Main navigation">
      <Link href="/voice/generate" aria-label="Write" title="Write" aria-current={writing ? "page" : undefined}><Icon name="pen" /></Link>
      <Link href="/voice/profiles" aria-label="Voice profiles" title="Voice profiles" aria-current={profiles ? "page" : undefined}><Icon name="wave" /></Link>
      <Link href="/voice/settings" aria-label="Settings" title="Settings" aria-current={settings ? "page" : undefined}><Icon name="settings" /></Link>
    </nav>
    <IconButton className="studio-mobile-menu" label={profiles ? "Open voice profiles" : "Open writing library"} icon="panel" onClick={openHistory} />
  </header>;
}
