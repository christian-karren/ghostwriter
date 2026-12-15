"use client";

import { invoke, isTauri } from "@tauri-apps/api/core";
import type { ChatTurn } from "./types";
import { generateWithVoiceRetry, voicePatternRates } from "./voiceRetry.mjs";
import { applyEmailIdentity, hasDraftPlaceholder, type inferEmailIdentity } from "./emailIdentity.mjs";

const BASE_URL = (process.env.NEXT_PUBLIC_GHOSTWRITER_PROXY_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");
const DEVICE_KEY = "gw.device.v1";

type TransportOptions = {
  operation?: "draft" | "profile" | "rewrite";
  systemPrompt: string;
  temperature?: number;
  maxOutputTokens?: number;
} & ({ userPrompt: string; messages?: never } | { messages: ChatTurn[]; userPrompt?: never });

type GenerateOptions = TransportOptions & {
  styleRates?: ReturnType<typeof voicePatternRates>;
  draftOutput?: { format?: "email" | "tweet" | "blog"; emailIdentity?: ReturnType<typeof inferEmailIdentity>; emailInstruction?: string };
};

type GenerateResult = {
  text: string;
  finishReason: string;
  model: string;
};

function deviceId() {
  try {
    const existing = localStorage.getItem(DEVICE_KEY);
    if (existing) return existing;
    const id = crypto.randomUUID();
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    return null;
  }
}

export async function generateText({ styleRates, draftOutput, ...request }: GenerateOptions): Promise<GenerateResult> {
  const userInput = request.messages?.filter(({ role }) => role === "user").map(({ content }) => content).join("\n") ?? request.userPrompt;
  const send = async (input: TransportOptions) => {
    const result = await sendOnce(input);
    if (!draftOutput) return result;
    const text = draftOutput.emailIdentity ? applyEmailIdentity(result.text, draftOutput.emailIdentity, userInput, draftOutput.emailInstruction ?? userInput) : result.text;
    if (hasDraftPlaceholder(text, draftOutput.format === "blog")) throw new Error("Draft contained placeholders. Your current draft is unchanged; try again with more detail.");
    return { ...result, text };
  };
  return styleRates && request.messages
    ? generateWithVoiceRetry({ ...request, messages: request.messages }, send, styleRates)
    : send(request);
}

async function sendOnce({ operation = "draft", ...request }: TransportOptions): Promise<GenerateResult> {
  if (isTauri()) {
    try {
      return await invoke<GenerateResult>("generate_text", { input: request, operation, deviceId: deviceId() });
    } catch (error) {
      throw new Error(typeof error === "string" ? error : "Ghostwriter could not complete this request.");
    }
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const device = deviceId();
  if (device) headers["X-Ghostwriter-Device"] = device;

  const response = await fetch(`${BASE_URL}/${operation}`, {
    method: "POST",
    headers,
    body: JSON.stringify(request),
  }).catch(() => {
    throw new Error("Could not reach the Ghostwriter proxy. Check that it is running.");
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.text) {
    throw new Error(result?.error || `Ghostwriter proxy returned HTTP ${response.status}.`);
  }
  return result;
}
