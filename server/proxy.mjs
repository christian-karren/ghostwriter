import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { createBudget, estimateUsage } from "./budget.mjs";
import { createOpenAI, DEFAULT_MODEL, DEFAULT_RATES, OpenAIHttpError } from "./openai.mjs";
import { createStarleeMcpClient } from "./starleeMcp.mjs";
import { MAX_BODY_BYTES } from "../shared/request-limits.mjs";

const STARLEE_ROUTES = new Set(["/starlee/recent", "/starlee/article"]);
const ROUTES = new Set(["/draft", "/profile", "/rewrite", ...STARLEE_ROUTES]);
const DEFAULT_ORIGINS = "http://localhost:3000,http://127.0.0.1:3000,tauri://localhost,http://tauri.localhost,https://tauri.localhost";

function validate(payload) {
  const { systemPrompt, userPrompt, messages, temperature = 0.7, maxOutputTokens = 2048, responseFormat } = payload ?? {};
  const validInput = messages === undefined
    ? typeof userPrompt === "string" && !!userPrompt.trim()
    : userPrompt === undefined && Array.isArray(messages) && messages.at(-1)?.role === "user" &&
      messages.every((turn) => (turn?.role === "user" || turn?.role === "assistant") &&
        typeof turn.content === "string" && !!turn.content.trim());
  if (typeof systemPrompt !== "string" || !systemPrompt.trim() ||
      !validInput || (responseFormat !== undefined && responseFormat !== "email") ||
      !Number.isFinite(temperature) || temperature < 0 || temperature > 1 ||
      !Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 8192) {
    return null;
  }
  const input = messages === undefined ? { userPrompt } :
    { messages: messages.map(({ role, content }) => ({ role, content })) };
  return { systemPrompt, ...input, temperature, maxOutputTokens, ...(responseFormat ? { responseFormat } : {}) };
}

async function readBody(req) {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
    throw new Error("Request is too large.");
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("Request is too large.");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function identities(req) {
  const device = req.headers["x-ghostwriter-device"];
  const ip = createHash("sha256").update(req.socket.remoteAddress ?? "unknown").digest("hex");
  const keys = [`ip:${ip}`];
  if (typeof device === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(device)) {
    keys.push(`device:${device.toLowerCase()}`);
  }
  return keys;
}

export function createProxy({ budget, generate, origins = DEFAULT_ORIGINS.split(","), log = console.log, starlee = createStarleeMcpClient() }) {
  return createServer(async (req, res) => {
    const send = (status, payload) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(payload));
    };
    const origin = req.headers.origin;
    if (origin) {
      if (!origins.includes(origin)) return send(403, { error: "Origin is not allowed." });
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
    if (!ROUTES.has(req.url)) return send(404, { error: "Route not found." });
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "POST",
        "Access-Control-Allow-Headers": "Content-Type, X-Ghostwriter-Device",
      });
      return res.end();
    }
    if (req.method !== "POST") return send(405, { error: "Use POST." });
    if (req.headers["content-type"]?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return send(415, { error: "Use application/json." });
    }
    let payload;
    try {
      payload = await readBody(req);
    } catch (error) {
      return send(error.message === "Request is too large." ? 413 : 400, { error: "Invalid or oversized JSON request." });
    }
    if (STARLEE_ROUTES.has(req.url)) {
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        return send(400, { error: "Invalid Starlee parameters." });
      }
      const { days, limit, id } = payload;
      const recent = req.url === "/starlee/recent";
      const positiveInt = (value, max) => value === undefined || (Number.isInteger(value) && value >= 1 && value <= max);
      if (recent ? !positiveInt(days, 365) || !positiveInt(limit, 200) : typeof id !== "string" || !id.trim()) {
        return send(400, { error: "Invalid Starlee parameters." });
      }
      try {
        return send(200, recent ? await starlee.listRecent({ days, limit }) : await starlee.getArticle(id.trim()));
      } catch (error) {
        return send(502, { error: error instanceof Error ? error.message : "Could not read from Starlee." });
      }
    }
    const request = validate(payload);
    if (!request) return send(400, { error: "Invalid generation parameters." });

    try {
      const ticket = budget.reserve(identities(req), estimateUsage(request));
      if (ticket.error) return send(429, { error: ticket.error });
      let response;
      try {
        response = await generate(request);
      } catch (error) {
        if (error instanceof OpenAIHttpError && error.status >= 400 && error.status < 500 && error.status !== 408) {
          ticket.settle({ input: 0, output: 0 });
        }
        throw error;
      }
      const { usage, ...result } = response;
      const { cost, total } = ticket.settle(usage);
      log(JSON.stringify({ route: req.url, model: result.model, ...usage, estimatedCost: cost, estimatedTotal: total }));
      if (!result.text) return send(502, { error: "OpenAI did not return a draft." });
      return send(200, result);
    } catch (error) {
      log(error.message);
      return send(502, { error: "Ghostwriter could not complete this request. Please try again." });
    }
  });
}

function envNumber(name, fallback, integer = false) {
  const value = process.env[name] === undefined ? fallback : Number(process.env[name]);
  if (!Number.isFinite(value) || value <= 0 || (integer && !Number.isSafeInteger(value))) {
    throw new Error(`${name} must be a positive ${integer ? "integer" : "number"}.`);
  }
  return value;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) throw new Error("Set OPENAI_API_KEY to run the local proxy.");
  const model = process.env.GW_MODEL || DEFAULT_MODEL;
  const rates = {
    input: envNumber("GW_INPUT_USD_PER_M", model === DEFAULT_MODEL ? DEFAULT_RATES.input : undefined),
    output: envNumber("GW_OUTPUT_USD_PER_M", model === DEFAULT_MODEL ? DEFAULT_RATES.output : undefined),
  };
  const budget = createBudget({
    dailyRequests: envNumber("GW_DAILY_REQUESTS", 100, true),
    dailyTokens: envNumber("GW_DAILY_TOKENS", 200_000, true),
    maxSpend: envNumber("GW_MAX_SPEND_USD", 3.5),
    rates,
    path: process.env.GW_USAGE_FILE || ".ghostwriter-usage.json",
  });
  const port = envNumber("GW_PROXY_PORT", 8787, true);
  const origins = (process.env.GW_ALLOWED_ORIGINS || DEFAULT_ORIGINS).split(",").map((value) => value.trim());
  createProxy({ budget, generate: createOpenAI({ key, model }), origins }).listen(port, "127.0.0.1", () => {
    console.log(`Ghostwriter proxy listening on http://127.0.0.1:${port}`);
  });
}
