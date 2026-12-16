"use client";

import { invoke, isTauri } from "@tauri-apps/api/core";

const LOCAL_PROXY = "http://127.0.0.1:8787";
const BASE_URL = (process.env.NEXT_PUBLIC_GHOSTWRITER_PROXY_URL || LOCAL_PROXY).replace(/\/+$/, "");

function starleeProxyUrl() {
  try {
    const url = new URL(BASE_URL);
    if (["http:", "https:"].includes(url.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
      return url.origin + url.pathname.replace(/\/+$/, "");
    }
  } catch {
    return LOCAL_PROXY;
  }
  return LOCAL_PROXY;
}

export type StarleeSave = {
  id: string;
  title: string;
  url: string | null;
  site: string | null;
  author: string | null;
  savedAt: string | null;
  summary: string | null;
};
export type StarleeArticle = Omit<StarleeSave, "summary"> & { text: string };

async function readStarlee<T>(command: string, route: string, input: Record<string, unknown>): Promise<T> {
  if (isTauri()) {
    try {
      return await invoke<T>(command, input);
    } catch (error) {
      throw new Error(typeof error === "string" ? error : "Could not read from Starlee.");
    }
  }
  const response = await fetch(`${starleeProxyUrl()}/starlee/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    cache: "no-store",
    redirect: "error",
    body: JSON.stringify(input),
  }).catch(() => { throw new Error("Could not reach the local Ghostwriter proxy. Check that it is running."); });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new Error(result?.error || "The local proxy could not read from Starlee.");
  return result;
}

export async function listStarleeRecent({ days, limit }: { days?: number; limit?: number } = {}) {
  const result = await readStarlee<{ items: StarleeSave[] }>("starlee_recent", "recent", { days, limit });
  if (!Array.isArray(result.items)) throw new Error("Starlee returned an unreadable list.");
  return result;
}

export async function getStarleeArticle(id: string) {
  const article = await readStarlee<StarleeArticle>("starlee_get_article", "article", { id });
  if (article.id !== id || typeof article.title !== "string" || typeof article.text !== "string") {
    throw new Error("Starlee returned an unreadable article.");
  }
  return article;
}
