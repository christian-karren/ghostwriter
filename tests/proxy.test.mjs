import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createBudget } from "../server/budget.mjs";
import { createOpenAI, DEFAULT_RATES } from "../server/openai.mjs";
import { createProxy } from "../server/proxy.mjs";
import { EMAIL_RESPONSE_FORMAT, EMAIL_FORMAT_TOKENS } from "../shared/email-format.mjs";

test("accounts for pending reservations; actual token usage and UTC reset control the cap", () => {
  let utc = Date.UTC(2025, 0, 1, 23);
  const budget = createBudget({ dailyRequests: 3, dailyTokens: 100, maxSpend: 100, rates: DEFAULT_RATES, now: () => utc });
  const first = budget.reserve(["ip", "device-1"], { input: 40, output: 40 });
  assert.match(budget.reserve(["ip", "device-2"], { input: 20, output: 1 }).error, /daily/);
  first.settle({ input: 10, output: 5 });
  assert.ok(budget.reserve(["ip", "device-2"], { input: 20, output: 1 }).settle);
  assert.ok(budget.reserve(["ip", "device-2"], { input: 2, output: 1 }).settle);
  assert.match(budget.reserve(["ip"], { input: 1, output: 1 }).error, /daily/);
  utc += 60 * 60 * 1000;
  assert.ok(budget.reserve(["ip"], { input: 1, output: 1 }).settle);
});

test("global reservations survive a restart and block future spend", (t) => {
  const directory = mkdtempSync(join(homedir(), ".ghostwriter-budget-test-"));
  t.after(() => rmSync(directory, { recursive: true }));
  const options = { dailyRequests: 100, dailyTokens: 1000, maxSpend: 0.0002, rates: DEFAULT_RATES, path: join(directory, "usage.json") };
  const first = createBudget(options);
  assert.ok(first.reserve(["device"], { input: 100, output: 90 }).settle);
  const restarted = createBudget(options);
  assert.match(restarted.reserve(["other"], { input: 100, output: 10 }).error, /spend limit/);
});

test("budget readiness checks exact daily and lifetime thresholds without reserving", () => {
  let utc = Date.UTC(2025, 0, 1);
  const rates = { input: 1, output: 1 };
  const usage = { input: 130, output: 1 };
  const budget = createBudget({ dailyRequests: 3, dailyTokens: 131, maxSpend: 262 / 1e6, rates, now: () => utc });
  assert.deepEqual(budget.check(["device"]), { ok: true });
  assert.ok(budget.reserve(["device"], usage).settle);
  assert.equal(budget.check(["device"]).code, "quota_exhausted");
  assert.deepEqual(budget.check(["other"]), { ok: true });
  utc += 86_400_000;
  assert.deepEqual(budget.check(["device"]), { ok: true });
  assert.ok(budget.reserve(["device"], usage).settle);
  assert.equal(budget.check(["other"]).code, "service_quota_exhausted");
});

test("local health returns 429 when positive spend or tokens cannot cover the smallest draft", async (t) => {
  for (const [code, dailyTokens, maxSpend] of [
    ["quota_exhausted", 131, 1],
    ["service_quota_exhausted", 1000, 131 / 1e6],
  ]) {
    const budget = createBudget({ dailyRequests: 3, dailyTokens, maxSpend, rates: { input: 1, output: 1 } });
    let calls = 0;
    const generate = async () => {
      calls++;
      return { text: "Synthetic draft.", usage: { input: 1, output: 1 } };
    };
    const proxy = createProxy({ budget, generate, log: () => {} });
    proxy.listen(0, "127.0.0.1");
    t.after(() => proxy.close());
    await once(proxy, "listening");
    const url = `http://127.0.0.1:${proxy.address().port}`;
    assert.equal((await fetch(`${url}/health`)).status, 200);
    const draft = await fetch(`${url}/draft`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ systemPrompt: "x", userPrompt: "x", maxOutputTokens: 1 }),
    });
    assert.equal(draft.status, 200);
    const capped = await fetch(`${url}/health`);
    assert.equal(capped.status, 429);
    assert.equal((await capped.json()).code, code);
    assert.equal(calls, 1);
  }
});

test("local health reports readiness without generation or quota writes", async (t) => {
  for (const configured of [true, false]) {
    const budget = createBudget({ dailyRequests: 1, dailyTokens: 10_000, maxSpend: 1, rates: DEFAULT_RATES });
    let calls = 0;
    const generate = async () => {
      calls++;
      return { text: "Synthetic draft.", usage: { input: 10, output: 5 } };
    };
    const proxy = createProxy({ budget, generate, configured, log: () => {} });
    proxy.listen(0, "127.0.0.1");
    t.after(() => proxy.close());
    await once(proxy, "listening");
    const url = `http://127.0.0.1:${proxy.address().port}`;
    const origin = { Origin: "http://localhost:3000" };
    const health = () => fetch(`${url}/health`, { headers: origin });
    const preflight = await fetch(`${url}/health`, { method: "OPTIONS", headers: origin });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get("Access-Control-Allow-Methods"), "GET, POST");
    const initial = await health();
    assert.equal(initial.headers.get("Access-Control-Allow-Origin"), origin.Origin);
    assert.equal(initial.headers.get("Cache-Control"), "no-store");
    assert.equal(initial.status, configured ? 200 : 503);
    assert.deepEqual(await initial.json(), configured ? { ok: true, status: "ready" } : {
      ok: false, status: "unconfigured", code: "unconfigured", retryable: false, error: "Drafting service is not configured.",
    });
    assert.equal((await health()).status, initial.status);
    assert.equal(calls, 0);
    const draft = () => fetch(`${url}/draft`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ systemPrompt: "Write.", userPrompt: "Reply.", maxOutputTokens: 50 }),
    });
    assert.equal((await draft()).status, configured ? 200 : 503);
    if (configured) {
      const exhausted = await health();
      assert.equal(exhausted.status, 429);
      assert.deepEqual(await exhausted.json(), {
        ok: false, status: "quota_exhausted", code: "quota_exhausted", retryable: false,
        error: "Your daily Ghostwriter limit has been reached. Try again tomorrow (UTC).",
      });
      const denied = await draft();
      assert.equal((await denied.json()).code, "quota_exhausted");
    }
    assert.equal(calls, Number(configured));
  }
});

test("proxy invokes stubbed OpenAI once and refuses a new device on the same capped IP", async (t) => {
  const budget = createBudget({ dailyRequests: 1, dailyTokens: 10_000, maxSpend: 1, rates: DEFAULT_RATES });
  const logs = [];
  const calls = [];
  const generate = createOpenAI({
    key: "stub-key",
    fetchImpl: async (_url, { body }) => {
      calls.push(JSON.parse(body));
      return Response.json({ choices: [{ message: { content: "hey there" }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 3 } });
    },
  });
  const proxy = createProxy({ budget, generate, log: (entry) => logs.push(JSON.parse(entry)) });
  proxy.listen(0, "127.0.0.1");
  t.after(() => proxy.close());
  await once(proxy, "listening");
  const url = `http://127.0.0.1:${proxy.address().port}`;
  const request = (route, device) => fetch(`${url}/${route}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Ghostwriter-Device": device },
    body: JSON.stringify({ systemPrompt: "Write.", userPrompt: "Please reply.", maxOutputTokens: 50 }),
  });
  const first = await request("draft", "00000000-0000-4000-a000-000000000001");
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { model: "gpt-4.1-mini", text: "hey there", finishReason: "stop" });
  assert.equal((await request("rewrite", "00000000-0000-4000-a000-000000000002")).status, 429);
  assert.equal(calls.length, 1);
  assert.equal(logs[0].input, 12);
  assert.equal(logs[0].output, 3);
  assert.ok(logs[0].estimatedCost > 0);
});

test("an explicit upstream rejection releases spend and token reservations", async (t) => {
  const budget = createBudget({ dailyRequests: 10, dailyTokens: 200, maxSpend: 0.0002, rates: DEFAULT_RATES });
  let calls = 0;
  const generate = createOpenAI({
    key: "stub-key",
    fetchImpl: async () => ++calls === 1
      ? new Response(null, { status: 401 })
      : Response.json({ choices: [{ message: { content: "hey" } }], usage: { prompt_tokens: 10, completion_tokens: 1 } }),
  });
  const proxy = createProxy({ budget, generate, log: () => {} });
  proxy.listen(0, "127.0.0.1");
  t.after(() => proxy.close());
  await once(proxy, "listening");
  const send = () => fetch(`http://127.0.0.1:${proxy.address().port}/draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ systemPrompt: "Write.", userPrompt: "Reply.", maxOutputTokens: 50 }),
  });
  assert.equal((await send()).status, 502);
  assert.equal((await send()).status, 200);
  assert.equal(calls, 2);
});

test("proxy validates and preserves multi-turn drafting input", async (t) => {
  const reservations = [];
  const budget = {
    reserve(_ids, usage) {
      reservations.push(usage);
      return { settle: () => ({ cost: 0, total: 0 }) };
    },
  };
  const upstream = [];
  const generate = createOpenAI({
    key: "stub-key",
    fetchImpl: async (_url, { body }) => {
      upstream.push(JSON.parse(body));
      return Response.json({ choices: [{ message: { content: "Reply" } }], usage: { prompt_tokens: 12, completion_tokens: 2 } });
    },
  });
  const proxy = createProxy({ budget, generate, log: () => {} });
  proxy.listen(0, "127.0.0.1");
  t.after(() => proxy.close());
  await once(proxy, "listening");
  const messages = [{ role: "user", content: "First" }, { role: "assistant", content: "Draft" }, { role: "user", content: "Révise" }];
  const send = (input) => fetch(`http://127.0.0.1:${proxy.address().port}/draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ systemPrompt: "Style", maxOutputTokens: 50, ...input }),
  });
  assert.equal((await send({ messages })).status, 200);
  assert.equal((await send({ messages, userPrompt: "Conflicting" })).status, 400);
  assert.equal((await send({ messages: [{ role: "system", content: "Invalid" }, ...messages] })).status, 400);
  assert.deepEqual(upstream.map((request) => request.messages), [[{ role: "system", content: "Style" }, ...messages]]);
  assert.deepEqual(reservations, [{ input: 246, output: 50 }]);
  assert.equal((await send({ messages, responseFormat: "email" })).status, 200);
  assert.deepEqual(upstream.at(-1).response_format, EMAIL_RESPONSE_FORMAT);
  assert.deepEqual(reservations.at(-1), { input: 246 + EMAIL_FORMAT_TOKENS, output: 50 });
  assert.equal((await send({ messages, responseFormat: "arbitrary" })).status, 400);
  assert.equal(upstream.length, 2);
});

test("proxy rejects oversized request bodies with 413 without calling OpenAI", async (t) => {
  let called = false;
  const budget = createBudget({ dailyRequests: 10, dailyTokens: 10_000, maxSpend: 1, rates: DEFAULT_RATES });
  const proxy = createProxy({
    budget,
    generate: async () => { called = true; return { text: "", finishReason: "stop", model: "gpt-4.1-mini", usage: { input: 1, output: 1 } }; },
    log: () => {},
  });
  proxy.listen(0, "127.0.0.1");
  t.after(() => proxy.close());
  await once(proxy, "listening");
  const oversized = JSON.stringify({ systemPrompt: "Style", userPrompt: "a".repeat(300 * 1024), maxOutputTokens: 50 });
  const response = await fetch(`http://127.0.0.1:${proxy.address().port}/draft`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: oversized,
  });
  assert.equal(response.status, 413);
  assert.equal(called, false);
});
