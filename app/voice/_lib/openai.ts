"use client";

import { invoke, isTauri } from "@tauri-apps/api/core";
import type { ChatTurn } from "./types";
import { generateWithVoiceRetry, isAbortError, throwIfAborted, voicePatternRates } from "./voiceRetry.mjs";
import { hasDraftPlaceholder, type inferEmailIdentity } from "./emailIdentity.mjs";
import { renderStructuredEmail } from "./emailDraft.mjs";
import { MAX_BODY_BYTES } from "../../../shared/request-limits.mjs";
import { checkProxyReadiness, DraftingError, validatedProxyUrl, type DraftingReadiness } from "./draftingReadiness.mjs";

export { DraftingError, classifyDraftingError, type DraftingReadiness } from "./draftingReadiness.mjs";

const BASE_URL = process.env.NEXT_PUBLIC_GHOSTWRITER_PROXY_URL ?? "http://127.0.0.1:8787";
const DEVICE_KEY = "gw.device.v1";

export { isAbortError };

type TransportOptions = {
  operation?: "draft" | "profile" | "rewrite";
  systemPrompt: string;
  temperature?: number;
  maxOutputTokens?: number;
  responseFormat?: "email";
  signal?: AbortSignal;
} & ({ userPrompt: string; messages?: never } | { messages: ChatTurn[]; userPrompt?: never });

type GenerateOptions = TransportOptions & {
  styleRates?: ReturnType<typeof voicePatternRates>;
  draftOutput?: { format?: "email" | "tweet" | "blog"; emailIdentity?: ReturnType<typeof inferEmailIdentity>; emailInstruction?: string; emailContext?: string };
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

export async function checkDraftingReadiness(): Promise<DraftingReadiness> {
  return isTauri()
    ? invoke<DraftingReadiness>("check_drafting_readiness", { deviceId: deviceId() })
    : checkProxyReadiness({ baseUrl: BASE_URL, deviceId: deviceId() });
}

export async function generateText({ styleRates, draftOutput, ...request }: GenerateOptions): Promise<GenerateResult> {
  const send = async (input: TransportOptions) => {
    const result = await sendOnce(draftOutput?.emailIdentity ? { ...input, responseFormat: "email" } : input);
    if (!draftOutput) return result;
    if (draftOutput.emailIdentity && /^(length|max_tokens)$/i.test(result.finishReason)) throw new Error("The email was too long to finish. Your current draft is unchanged; ask for a shorter email.");
    const text = draftOutput.emailIdentity ? renderStructuredEmail(result.text, draftOutput.emailIdentity, draftOutput.emailInstruction ?? "", draftOutput.emailContext) : result.text;
    if (hasDraftPlaceholder(text, draftOutput.format === "blog")) throw new Error("Draft contained placeholders. Your current draft is unchanged; try again with more detail.");
    return { ...result, text };
  };
  return styleRates && request.messages
    ? generateWithVoiceRetry({ ...request, messages: request.messages }, send, styleRates, request.signal)
    : send(request);
}

async function sendOnce({ operation = "draft", signal, ...request }: TransportOptions): Promise<GenerateResult> {
  throwIfAborted(signal);
  const body = JSON.stringify(request);
  if (new TextEncoder().encode(body).byteLength > MAX_BODY_BYTES) {
    throw new DraftingError({
      code: "invalid_request",
      error: `This request exceeds Ghostwriter’s ${MAX_BODY_BYTES / 1024} KiB limit. Shorten your instructions or draft, or remove some attached context.`,
    });
  }
  if (isTauri()) {
    let requestId: string | undefined;
    const cancel = () => {
      if (requestId) void invoke("cancel_generate_text", { requestId }).catch(() => undefined);
    };
    try {
      if (signal) {
        requestId = await invoke<string>("register_generate_text");
        signal.addEventListener("abort", cancel, { once: true });
        if (signal.aborted) {
          cancel();
          throwIfAborted(signal);
        }
      }
      const result = await invoke<GenerateResult>("generate_text", {
        input: request, operation, deviceId: deviceId(), ...(requestId && { requestId }),
      });
      throwIfAborted(signal);
      return result;
    } catch (error) {
      throwIfAborted(signal);
      if (isAbortError(error)) throw error;
      if (error === "generation_cancelled") throw new DOMException("Canceled", "AbortError");
      throw new DraftingError(error);
    } finally {
      signal?.removeEventListener("abort", cancel);
      if (!signal?.aborted) cancel();
    }
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const device = deviceId();
  if (device) headers["X-Ghostwriter-Device"] = device;

  let url: string;
  try {
    if (!BASE_URL.trim()) throw new Error("Drafting service is not configured in this build.");
    url = validatedProxyUrl(BASE_URL, operation);
  } catch (error) {
    throw new DraftingError(error);
  }
  const response = await fetch(url, {
    method: "POST",
    headers,
    cache: "no-store",
    redirect: "error",
    body,
    signal,
  }).catch((error) => {
    throwIfAborted(signal);
    if (isAbortError(error)) throw error;
    throw new DraftingError({
      code: "temporary_outage", error: "Could not reach the Ghostwriter proxy. Check that it is running.",
    });
  });
  const result = await response.json().catch((error) => {
    if (isAbortError(error)) throw error;
    return null;
  });
  throwIfAborted(signal);
  if (!response.ok || !result?.text) {
    throw new DraftingError({
      status: response.status,
      code: result?.code ?? (response.ok ? "temporary_outage" : undefined),
      error: result?.error,
      retryable: result?.retryable,
    });
  }
  return result;
}
