import { createOpenAI, DEFAULT_RATES, OpenAIHttpError } from "../openai.mjs";
import { EMAIL_FORMAT_TOKENS } from "../../shared/email-format.mjs";
import { MAX_BODY_BYTES } from "../../shared/request-limits.mjs";
import { createGoogleVerifier } from "./google-auth.mjs";

const ROUTES = new Set(["/draft", "/profile", "/rewrite"]);
const UNCONFIGURED = { code: "unconfigured", retryable: false, error: "Drafting service is not configured." };
const OUTAGE = { code: "temporary_outage", retryable: true, error: "Ghostwriter could not complete this request. Please try again." };
const SPEND_EXHAUSTED = { code: "service_quota_exhausted", error: "The service's OpenAI spend limit has been reached." };
const DAILY_EXHAUSTED = { code: "quota_exhausted", error: "Your daily Ghostwriter limit has been reached. Try again tomorrow (UTC)." };
const SIGN_IN = { code: "auth_error", retryable: false, error: "Sign in with Google to use drafting." };
const encoder = new TextEncoder();
const json = (status, body) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const invalid = (status, error) => json(status, { code: "invalid_request", retryable: false, error });
const unconfiguredHealth = () => json(503, { ok: false, status: "unconfigured", ...UNCONFIGURED });
const positive = (value, fallback, integer = true) => {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(number) || number <= 0 || (integer && !Number.isSafeInteger(number))) throw new Error("Invalid service limits.");
  return number;
};
const cost = ({ input, output }) => Math.ceil((input * DEFAULT_RATES.input + output * DEFAULT_RATES.output) * 1000);

export function limits(env) {
  const spend = Math.floor(positive(env.GW_MAX_SPEND_USD, 3.5, false) * 1e9);
  if (!Number.isSafeInteger(spend)) throw new Error("Invalid service limits.");
  return {
    requests: positive(env.GW_DAILY_REQUESTS, 10), tokens: positive(env.GW_DAILY_TOKENS, 100_000),
    ipRequests: positive(env.GW_IP_DAILY_REQUESTS, 100), ipTokens: positive(env.GW_IP_DAILY_TOKENS, 200_000), spend,
  };
}

async function readInput(request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return { status: 415 };
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return { status: 413 };
  const reader = request.body?.getReader();
  if (!reader) return { status: 400 };
  let size = 0;
  const chunks = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) { await reader.cancel(); return { status: 413 }; }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    const { systemPrompt, userPrompt, messages, temperature = 0.7, maxOutputTokens = 2048, responseFormat } = payload ?? {};
    const valid = messages === undefined ? typeof userPrompt === "string" && !!userPrompt.trim() :
      userPrompt === undefined && Array.isArray(messages) && messages.at(-1)?.role === "user" && messages.every((turn) =>
        ["user", "assistant"].includes(turn?.role) && typeof turn.content === "string" && !!turn.content.trim());
    if (typeof systemPrompt !== "string" || !systemPrompt.trim() || !valid || (responseFormat !== undefined && responseFormat !== "email") ||
      !Number.isFinite(temperature) || temperature < 0 || temperature > 1 ||
      !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 8192) return { status: 400 };
    return { input: { systemPrompt, ...(messages === undefined ? { userPrompt } :
      { messages: messages.map(({ role, content }) => ({ role, content })) }), temperature, maxOutputTokens, ...(responseFormat ? { responseFormat } : {}) } };
  } catch { return { status: 400 }; }
}

export function estimate(input) {
  return { input: encoder.encode(input.systemPrompt).length + 128 + (input.responseFormat === "email" ? EMAIL_FORMAT_TOKENS : 0) + (input.messages?.reduce((sum, turn) =>
    sum + encoder.encode(turn.content).length + 32, 0) ?? encoder.encode(input.userPrompt).length), output: input.maxOutputTokens };
}

const MIN_USAGE = estimate({ systemPrompt: "x", userPrompt: "x", maxOutputTokens: 1 });

async function hash(text) {
  const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// One SQLite-backed object holds the global pool and installation/IP reservations.
// Each transaction commits before any paid request is sent.
export class QuotaLedger {
  constructor(state, env, fetchImpl = fetch) {
    this.storage = state.storage;
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.verify = createGoogleVerifier(fetchImpl);
  }

  async check(identities, now = Date.now()) {
    const config = limits(this.env);
    const day = new Date(now).toISOString().slice(0, 10);
    const keys = [...new Set(identities)].map((identity) => `quota:${day}:${identity}`);
    const data = await this.storage.get(["spent", ...keys]);
    const spent = data.get("spent") ?? 0;
    if (!Number.isSafeInteger(spent) || spent < 0) throw new Error("Invalid ledger.");
    if (spent + cost(MIN_USAGE) > config.spend) return { ok: false, ...SPEND_EXHAUSTED };
    for (const key of keys) {
      const count = data.get(key) ?? { requests: 0, tokens: 0 };
      const ip = key.includes(":ip:");
      if (count.requests + 1 > (ip ? config.ipRequests : config.requests) ||
        count.tokens + MIN_USAGE.input + MIN_USAGE.output > (ip ? config.ipTokens : config.tokens)) {
        return { ok: false, ...DAILY_EXHAUSTED };
      }
    }
    return { ok: true };
  }

  async reserve(identities, usage, now = Date.now()) {
    const config = limits(this.env);
    const day = new Date(now).toISOString().slice(0, 10);
    const keys = [...new Set(identities)].map((identity) => `quota:${day}:${identity}`);
    const tokens = usage.input + usage.output;
    if (keys.some((key) => tokens > (key.includes(":ip:") ? config.ipTokens : config.tokens))) {
      return { status: 413, code: "invalid_request", error: "This request is larger than your Ghostwriter token allowance. Shorten the context or use fewer writing samples." };
    }
    const charge = cost(usage);
    const id = `reservation:${crypto.randomUUID()}`;
    return this.storage.transaction(async (txn) => {
      const data = await txn.get(["spent", ...keys]);
      const spent = data.get("spent") ?? 0;
      if (!Number.isSafeInteger(spent) || spent < 0) throw new Error("Invalid ledger.");
      if (spent + charge > config.spend) return { ...SPEND_EXHAUSTED };
      const updates = { spent: spent + charge };
      for (const key of keys) {
        const count = data.get(key) ?? { requests: 0, tokens: 0 };
        const ip = key.includes(":ip:");
        if (count.requests + 1 > (ip ? config.ipRequests : config.requests) ||
          count.tokens + tokens > (ip ? config.ipTokens : config.tokens)) {
          return { ...DAILY_EXHAUSTED };
        }
        updates[key] = { requests: count.requests + 1, tokens: count.tokens + tokens };
      }
      updates[id] = { keys, tokens, charge };
      await txn.put(updates);
      return { id };
    });
  }

  async settle(id, usage) {
    return this.storage.transaction(async (txn) => {
      const ticket = await txn.get(id);
      if (!ticket) return false;
      const data = await txn.get(["spent", ...ticket.keys]);
      const updates = { spent: Math.max(0, data.get("spent") - ticket.charge + cost(usage)) };
      for (const key of ticket.keys) {
        const count = data.get(key);
        if (count) {
          updates[key] = { requests: count.requests, tokens: Math.max(0, count.tokens - ticket.tokens + usage.input + usage.output) };
        }
      }
      await txn.put(updates);
      await txn.delete(id);
      return true;
    });
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    const health = path === "/health";
    if (!health && !ROUTES.has(path)) return invalid(404, "Route not found.");
    const method = health ? "GET" : "POST";
    if (request.method !== method) return invalid(405, `Use ${method}.`);
    const unconfigured = () => health ? unconfiguredHealth() : json(503, UNCONFIGURED);
    const clientId = this.env.GOOGLE_CLIENT_ID?.trim();
    if (!clientId) return unconfigured();
    let account;
    try {
      account = await this.verify(request.headers.get("Authorization"), clientId);
    } catch {
      return json(502, health ? { ok: false, status: "temporary_outage", ...OUTAGE } : OUTAGE);
    }
    if (!account) return json(401, health ? { ok: false, ...SIGN_IN } : SIGN_IN);
    const parsed = health ? null : await readInput(request);
    if (parsed && !parsed.input) return invalid(parsed.status, "Invalid or oversized generation request.");
    if (!this.env.OPENAI_API_KEY?.trim()) return unconfigured();
    let ticket;
    try {
      const identities = [`ip:${await hash(request.headers.get("CF-Connecting-IP") || "unknown")}`];
      identities.push(`user:${await hash(account)}`);
      if (health) {
        const check = await this.check(identities);
        return check.ok ? json(200, { ok: true, status: "ready" }) :
          json(429, { ...check, status: "quota_exhausted", retryable: false });
      }
      ticket = await this.reserve(identities, estimate(parsed.input));
      if (ticket.error) return json(ticket.status ?? 429, { error: ticket.error, code: ticket.code, retryable: false });
      const generate = createOpenAI({ key: this.env.OPENAI_API_KEY, fetchImpl: this.fetchImpl });
      const { usage, ...result } = await generate(parsed.input);
      await this.settle(ticket.id, usage);
      return result.text ? json(200, result) : json(502, { ...OUTAGE, error: "OpenAI did not return a draft." });
    } catch (error) {
      // A timeout/5xx/missing usage may still have been charged: retain its reservation.
      if (ticket?.id && error instanceof OpenAIHttpError && error.status >= 400 && error.status < 500 && error.status !== 408) {
        try { await this.settle(ticket.id, { input: 0, output: 0 }); } catch { /* Keep the conservative reservation. */ }
      }
      return json(502, health ? { ok: false, status: "temporary_outage", ...OUTAGE } : OUTAGE);
    }
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const allowed = (env.GW_ALLOWED_ORIGINS || "tauri://localhost,http://tauri.localhost,https://tauri.localhost").split(",").map((s) => s.trim());
    if (origin && !allowed.includes(origin)) return json(403, { code: "auth_error", retryable: false, error: "Origin is not allowed." });
    const path = new URL(request.url).pathname;
    const health = path === "/health";
    if (!health && !ROUTES.has(path)) return invalid(404, "Route not found.");
    let response;
    try {
      if (request.method === "OPTIONS") response = new Response(null, { status: 204 });
      else if (health && request.method === "GET" && (!env.OPENAI_API_KEY?.trim() || !env.GOOGLE_CLIENT_ID?.trim())) response = unconfiguredHealth();
      else response = await env.LEDGER.get(env.LEDGER.idFromName("global")).fetch(request);
    } catch {
      response = json(502, health ? { ok: false, status: "temporary_outage", ...OUTAGE } : OUTAGE);
    }
    const headers = new Headers(response.headers);
    if (origin) { headers.set("Access-Control-Allow-Origin", origin); headers.set("Vary", "Origin"); }
    headers.set("Access-Control-Allow-Methods", "GET, POST");
    headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Ghostwriter-Device");
    return new Response(response.body, { status: response.status, headers });
  },
};
