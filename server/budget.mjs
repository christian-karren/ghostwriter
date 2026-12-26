import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { EMAIL_FORMAT_TOKENS } from "../shared/email-format.mjs";

const SPEND_EXHAUSTED = { code: "service_quota_exhausted", error: "The server's OpenAI spend limit has been reached." };
const DAILY_EXHAUSTED = { code: "quota_exhausted", error: "Your daily Ghostwriter limit has been reached. Try again tomorrow (UTC)." };

export function tokenCost(usage, rates) {
  return (usage.input * rates.input + usage.output * rates.output) / 1_000_000;
}

export function estimateUsage(request) {
  return {
    input: Buffer.byteLength(request.systemPrompt) + 128 + (request.responseFormat === "email" ? EMAIL_FORMAT_TOKENS : 0) +
      (request.messages?.reduce((total, { content }) => total + Buffer.byteLength(content) + 32, 0) ??
        Buffer.byteLength(request.userPrompt)),
    output: request.maxOutputTokens,
  };
}

const MIN_USAGE = estimateUsage({ systemPrompt: "x", userPrompt: "x", maxOutputTokens: 1 });

export function createBudget({ dailyRequests, dailyTokens, maxSpend, rates, path, now = Date.now }) {
  let state = { spent: 0, day: "", users: {} };
  if (path) {
    try {
      state = JSON.parse(readFileSync(path, "utf8"));
      if (!Number.isFinite(state.spent) || state.spent < 0 || !state.users || typeof state.day !== "string") {
        throw new Error("Invalid proxy usage ledger.");
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  function save(next) {
    if (path) {
      writeFileSync(`${path}.tmp`, JSON.stringify(next), { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    }
    state = next;
  }

  function check(identities) {
    if (state.spent + tokenCost(MIN_USAGE, rates) > maxSpend) return { ok: false, ...SPEND_EXHAUSTED };
    const day = new Date(now()).toISOString().slice(0, 10);
    const users = day === state.day ? state.users : {};
    if (identities.some((key) => {
      const count = users[key] ?? { requests: 0, tokens: 0 };
      return count.requests + 1 > dailyRequests || count.tokens + MIN_USAGE.input + MIN_USAGE.output > dailyTokens;
    })) return { ok: false, ...DAILY_EXHAUSTED };
    return { ok: true };
  }

  function reserve(identities, estimated, requestRates = rates) {
    const day = new Date(now()).toISOString().slice(0, 10);
    const users = day === state.day ? { ...state.users } : {};
    const keys = [...new Set(identities)];
    const tokens = estimated.input + estimated.output;
    const cost = tokenCost(estimated, requestRates);
    if (state.spent + cost > maxSpend) return { ...SPEND_EXHAUSTED };
    for (const key of keys) {
      const count = users[key] ?? { requests: 0, tokens: 0 };
      if (count.requests + 1 > dailyRequests || count.tokens + tokens > dailyTokens) {
        return { ...DAILY_EXHAUSTED };
      }
      users[key] = { requests: count.requests + 1, tokens: count.tokens + tokens };
    }
    save({ day, users, spent: state.spent + cost });

    let settled = false;
    return {
      settle(actual) {
        if (settled) throw new Error("Usage already settled.");
        const users = { ...state.users };
        if (state.day === day) {
          for (const key of keys) {
            const count = users[key];
            if (count) {
              users[key] = { ...count, tokens: Math.max(0, count.tokens - tokens + actual.input + actual.output) };
            }
          }
        }
        const actualCost = tokenCost(actual, requestRates);
        save({ ...state, users, spent: Math.max(0, state.spent - cost + actualCost) });
        settled = true;
        return { cost: actualCost, total: state.spent };
      },
    };
  }

  return { check, reserve };
}
