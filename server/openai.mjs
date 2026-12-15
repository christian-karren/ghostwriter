import { EMAIL_RESPONSE_FORMAT } from "../shared/email-format.mjs";

export const DEFAULT_MODEL = "gpt-4.1-mini";
export const DEFAULT_RATES = { input: 0.40, output: 1.60 };

export class OpenAIHttpError extends Error {
  constructor(status) {
    super(`OpenAI returned HTTP ${status}.`);
    this.status = status;
  }
}

export function createOpenAI({ key, model = DEFAULT_MODEL, fetchImpl = fetch }) {
  return async function generate({ systemPrompt, userPrompt, messages, temperature, maxOutputTokens, responseFormat }) {
    const response = await fetchImpl("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: systemPrompt },
          ...(messages ?? [{ role: "user", content: userPrompt }]),
        ],
        temperature,
        max_completion_tokens: maxOutputTokens,
        ...(responseFormat === "email" ? { response_format: EMAIL_RESPONSE_FORMAT } : {}),
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new OpenAIHttpError(response.status);
    const data = await response.json();
    const usage = {
      input: data.usage?.prompt_tokens,
      output: data.usage?.completion_tokens,
    };
    if (![usage.input, usage.output].every((value) => Number.isSafeInteger(value) && value >= 0)) {
      throw new Error("OpenAI omitted token usage.");
    }
    return {
      model: data.model ?? model,
      text: data.choices?.[0]?.message?.content?.trim() ?? "",
      finishReason: data.choices?.[0]?.finish_reason === "length" ? "LENGTH" : (data.choices?.[0]?.finish_reason ?? ""),
      usage,
    };
  };
}
