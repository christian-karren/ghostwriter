"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

export default function SamplesPage() {
  const router = useRouter();
  useEffect(() => { router.replace("/voice/profiles"); }, [router]);
  return <p className="py-8">Writing samples are now in <Link href="/voice/profiles" className="underline">Voice profiles</Link>.</p>;
}
