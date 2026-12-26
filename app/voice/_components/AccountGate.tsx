"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

import { setAccountScope } from "../_lib/accountStorage.mjs";

type Account = { id: string; email: string };
type AuthStatus = { configured: boolean; account: Account | null; error: string | null };
type Phase = "loading" | "web" | AuthStatus;

const AccountContext = createContext<Account | null>(null);

/** The signed-in Google account; null in the browser build. */
export const useAccount = () => useContext(AccountContext);

/** The desktop app shows no writing until someone signs in. */
export function AccountGate({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("loading");
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    const status = await invoke<AuthStatus>("auth_status");
    setAccountScope(status.account?.id ?? "");
    setPhase(status);
  }, []);

  useEffect(() => {
    if (!isTauri()) setPhase("web");
    else void load().catch((error) => setError(String(error)));
  }, [load]);

  async function signIn() {
    setWaiting(true);
    setError("");
    try {
      await invoke("sign_in");
      router.replace("/voice");
      await load();
    } catch (error) {
      setError(String(error));
    } finally {
      setWaiting(false);
    }
  }

  async function signOut() {
    setError("");
    try {
      await invoke("sign_out");
      await load();
    } catch (error) {
      setError(String(error));
    }
  }

  if (phase === "web") return children;
  if (phase !== "loading" && phase.account && !phase.error) {
    return <AccountContext.Provider value={phase.account}>{children}</AccountContext.Provider>;
  }
  return <div className="flex min-h-dvh flex-col items-center justify-center gap-4 px-6 text-center">
    <h1 className="text-lg font-medium tracking-tight">Ghostwriter</h1>
    {phase !== "loading" && (phase.account
      ? <>
        <p role="alert" className="max-w-md text-sm text-red-700">Could not open writing for {phase.account.email}. {phase.error}</p>
        <button type="button" className="rounded-full bg-neutral-900 px-4 py-2 text-sm text-white"
          onClick={() => void signOut()}>Sign out</button>
      </>
      : phase.configured
      ? <div className="flex gap-2">
        <button type="button" disabled={waiting} className="rounded-full bg-neutral-900 px-4 py-2 text-sm text-white disabled:opacity-60"
          onClick={() => void signIn()}>{waiting ? "Finish in your browser…" : "Sign in with Google"}</button>
        {waiting && <button type="button" className="rounded-full border border-neutral-300 px-4 py-2 text-sm"
          onClick={() => void invoke("cancel_sign_in")}>Cancel</button>}
      </div>
      : <p className="text-sm">Google sign-in is not configured in this build.</p>)}
    {error && <p role="alert" className="max-w-md text-sm text-red-700">{error}</p>}
  </div>;
}
