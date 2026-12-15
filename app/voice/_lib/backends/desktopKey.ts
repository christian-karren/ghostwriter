"use client";

import { invoke } from "@tauri-apps/api/core";

export function hasOpenAIKey(): Promise<boolean> {
  return invoke("has_openai_key");
}

export function saveOpenAIKey(key: string): Promise<void> {
  return invoke("save_openai_key", { key });
}

export function removeOpenAIKey(): Promise<void> {
  return invoke("remove_openai_key");
}
