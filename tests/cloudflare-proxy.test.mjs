import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { test } from "node:test";
import worker, { QuotaLedger, estimate, limits } from "../server/cloudflare/worker.mjs";
import { buildScopedProfile, scopedSystemPrompt } from "../app/voice/_lib/scopedVoice.mjs";

class Storage {
  values = new Map();
  tail = Promise.resolve();
  async get(key) { return Array.isArray(key) ? new Map(key.filter((k) => this.values.has(k)).map((k) => [k, structuredClone(this.values.get(k))])) : structuredClone(this.values.get(key)); }
  async put(values) { for (const [key, value] of Object.entries(values)) this.values.set(key, structuredClone(value)); }
  async delete(key) { this.values.delete(key); }
  transaction(callback) {
    const run = this.tail.then(async () => {
      const snapshot = new Map(structuredClone([...this.values]));
      try { return await callback(this); } catch (error) { this.values = snapshot; throw error; }
    });
    this.tail = run.catch(() => {});
    return run;
  }
}

const device = "00000000-0000-4000-a000-000000000001";
const payload = { systemPrompt: "Match this voice.", userPrompt: "PRIVATE_DRAFT", maxOutputTokens: 50 };

test("Worker forwards strict email output mode and reserves its schema overhead", async () => {
  const { EMAIL_RESPONSE_FORMAT, EMAIL_FORMAT_TOKENS } = await import("../shared/email-format.mjs");
  const s = setup();
  const input = { ...payload, responseFormat: "email" };
  assert.equal((await s.ledger.fetch(request("draft", input))).status, 200);
  assert.deepEqual(JSON.parse(s.calls[0][1].body).response_format, EMAIL_RESPONSE_FORMAT);
  assert.equal(estimate(input).input - estimate(payload).input, EMAIL_FORMAT_TOKENS);
  assert.equal((await s.ledger.fetch(request("draft", { ...payload, responseFormat: "arbitrary" }))).status, 400);
  assert.equal(s.calls.length, 1);
});
const response = () => Response.json({ model: "gpt-4.1-mini", choices: [{ message: { content: "A reply." }, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 3 } });
const clientId = "test-client.apps.googleusercontent.com";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key", alg: "RS256", use: "sig" };
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(claims = {}, header = {}, key = privateKey) {
  const body = `${encode({ alg: "RS256", kid: "test-key", ...header })}.${encode({
    iss: "https://accounts.google.com", aud: clientId, sub: "1001", email_verified: true, exp: 4_000_000_000, ...claims,
  })}`;
  return `${body}.${sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
}
const bearer = `Bearer ${token()}`;
const request = (route = "draft", data = payload, headers = {}) => new Request(`https://proxy.example/${route}`, {
  method: "POST", headers: { "Content-Type": "application/json", "CF-Connecting-IP": "192.0.2.1", "X-Ghostwriter-Device": device, Authorization: bearer, ...headers }, body: JSON.stringify(data),
});
function setup(env = {}, upstream = async () => response()) {
  const storage = new Storage();
  const bindings = { OPENAI_API_KEY: "private-test-key", GOOGLE_CLIENT_ID: clientId, ...env };
  const calls = [];
  const fetchImpl = async (...args) => {
    if (String(args[0]).startsWith("https://www.googleapis.com/")) return Response.json({ keys: [jwk] });
    calls.push(args);
    return upstream(...args);
  };
  const ledger = new QuotaLedger({ storage }, bindings, fetchImpl);
  return { storage, bindings, calls, ledger, restart: () => new QuotaLedger({ storage }, bindings, fetchImpl) };
}

test("Worker forwards profile history and returns clean output without retaining prompts or secrets", async () => {
  const s = setup();
  const input = { systemPrompt: "PRIVATE_STYLE", messages: [{ role: "assistant", content: "Old." }, { role: "user", content: "PRIVATE_DRAFT" }], maxOutputTokens: 50 };
  const result = await s.ledger.fetch(request("profile", input));
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { text: "A reply.", model: "gpt-4.1-mini", finishReason: "stop" });
  assert.equal(s.calls[0][0], "https://api.openai.com/v1/chat/completions");
  assert.equal(s.calls[0][1].headers.Authorization, "Bearer private-test-key");
  assert.deepEqual(JSON.parse(s.calls[0][1].body).messages, [{ role: "system", content: input.systemPrompt }, ...input.messages]);
  assert.doesNotMatch(JSON.stringify([...s.storage.values]), /PRIVATE_|private-test-key|192\.0\.2/);
});

test("all operations share persistent account caps that a new device ID cannot reset", async () => {
  const s = setup({ GW_DAILY_REQUESTS: "2", GW_IP_DAILY_REQUESTS: "2" });
  assert.equal((await s.ledger.fetch(request("draft"))).status, 200);
  assert.equal((await s.restart().fetch(request("profile"))).status, 200);
  const capped = await s.restart().fetch(request("rewrite", payload, { "X-Ghostwriter-Device": "00000000-0000-4000-a000-000000000002" }));
  assert.equal(capped.status, 429);
  assert.match((await capped.json()).error, /daily/);
  assert.equal(s.calls.length, 2);
});

test("concurrent reservations atomically enforce the global pool and survive restart", async () => {
  const s = setup({ GW_MAX_SPEND_USD: "0.0003" });
  const usage = { input: 100, output: 100 };
  const results = await Promise.all([s.ledger.reserve(["device:a"], usage), s.restart().reserve(["device:b"], usage)]);
  assert.equal(results.filter((r) => r.id).length, 1);
  assert.match(results.find((r) => r.error).error, /spend limit/);
  assert.match((await s.restart().reserve(["device:c"], usage)).error, /spend limit/);
  const id = results.find((r) => r.id).id;
  assert.equal(await s.ledger.settle(id, { input: 1, output: 1 }), true);
  const spent = await s.storage.get("spent");
  assert.equal(await s.ledger.settle(id, { input: 0, output: 0 }), false);
  assert.equal(await s.storage.get("spent"), spent);
  assert.ok((await s.restart().reserve(["device:c"], usage)).id);
});

test("pending reservations count against daily tokens and UTC reset does not reset global spend", async () => {
  const s = setup({ GW_DAILY_TOKENS: "100", GW_DAILY_REQUESTS: "2" });
  const before = Date.UTC(2026, 11, 15, 23, 59);
  const first = await s.ledger.reserve(["device:a"], { input: 40, output: 40 }, before);
  assert.match((await s.ledger.reserve(["device:a"], { input: 20, output: 1 }, before)).error, /daily/);
  await s.ledger.settle(first.id, { input: 5, output: 5 });
  assert.ok((await s.ledger.reserve(["device:a"], { input: 20, output: 1 }, before)).id);
  const spent = await s.storage.get("spent");
  assert.ok((await s.ledger.reserve(["device:a"], { input: 40, output: 40 }, before + 120_000)).id);
  assert.ok(await s.storage.get("spent") > spent);
});

test("definite upstream rejection refunds reservation but uncertain failures keep it", async () => {
  let count = 0;
  const s = setup({ GW_MAX_SPEND_USD: "0.0002" }, async () => ++count === 1 ? new Response(null, { status: 401 }) : response());
  assert.equal((await s.ledger.fetch(request())).status, 502);
  assert.equal(await s.storage.get("spent"), 0);
  assert.equal((await s.restart().fetch(request())).status, 200);
  const failed = setup({ GW_MAX_SPEND_USD: "0.0002" }, async () => { throw new Error("private-test-key PRIVATE_DRAFT"); });
  const error = await failed.ledger.fetch(request());
  assert.equal(error.status, 502);
  assert.doesNotMatch(await error.text(), /private-test-key|PRIVATE_DRAFT/);
  assert.equal((await failed.restart().fetch(request())).status, 429);
  assert.equal(failed.calls.length, 1);
});

test("malformed or missing upstream usage cannot refund a possibly billed call", async () => {
  const s = setup({}, async () => Response.json({ choices: [{ message: { content: "Reply" } }] }));
  assert.equal((await s.ledger.fetch(request())).status, 502);
  assert.ok(await s.storage.get("spent") > 0);
});

test("invalid bodies, routes, methods and unavailable credentials never call OpenAI", async () => {
  const s = setup();
  for (const input of [null, {}, { ...payload, messages: [] }, { ...payload, temperature: 2 }, { ...payload, maxOutputTokens: 8193 },
    { systemPrompt: "S", messages: [{ role: "system", content: "No" }] }]) {
    assert.equal((await s.ledger.fetch(request("draft", input))).status, 400);
  }
  assert.equal((await s.ledger.fetch(request("draft", { ...payload, userPrompt: "a".repeat(256 * 1024) }))).status, 413);
  assert.equal((await s.ledger.fetch(request("draft", payload, { "Content-Type": "text/plain" }))).status, 415);
  assert.equal((await s.ledger.fetch(request("unknown"))).status, 404);
  assert.equal((await s.ledger.fetch(new Request("https://proxy.example/draft"))).status, 405);
  const missing = setup({ OPENAI_API_KEY: "" });
  assert.equal((await missing.ledger.fetch(request())).status, 503);
  assert.equal(s.calls.length + missing.calls.length, 0);
  assert.equal(s.storage.values.size, 0);
});

test("CORS permits configured app origins and rejects others before ledger access", async () => {
  const s = setup();
  const env = { LEDGER: { idFromName: (name) => name, get: () => s.ledger } };
  const success = await worker.fetch(request("draft", payload, { Origin: "tauri://localhost" }), env);
  assert.equal(success.headers.get("Access-Control-Allow-Origin"), "tauri://localhost");
  const denied = await worker.fetch(request("draft", payload, { Origin: "https://other.example" }), env);
  assert.equal(denied.status, 403);
  const preflight = await worker.fetch(new Request("https://proxy.example/draft", { method: "OPTIONS", headers: { Origin: "tauri://localhost" } }), env);
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("Access-Control-Allow-Headers"), /Authorization.*X-Ghostwriter-Device/);
  assert.equal(s.calls.length, 1);
});

test("Worker health is a read-only CORS route and follows IP quota and configuration", async () => {
  const s = setup({ GW_IP_DAILY_REQUESTS: "1" });
  const env = { ...s.bindings, LEDGER: { idFromName: (name) => name, get: () => s.ledger } };
  const health = (method = "GET") => new Request("https://proxy.example/health", {
    method, headers: { Origin: "tauri://localhost", "CF-Connecting-IP": "192.0.2.1", Authorization: bearer },
  });
  const preflight = await worker.fetch(health("OPTIONS"), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Methods"), "GET, POST");
  const ready = await worker.fetch(health(), env);
  assert.equal(ready.headers.get("Access-Control-Allow-Origin"), "tauri://localhost");
  assert.equal(ready.headers.get("Cache-Control"), "no-store");
  assert.equal(ready.status, 200);
  assert.deepEqual(await ready.json(), { ok: true, status: "ready" });
  assert.equal((await s.ledger.fetch(health())).status, 200);
  assert.equal(s.calls.length, 0);
  assert.equal(s.storage.values.size, 0);
  assert.equal((await s.ledger.fetch(request())).status, 200);
  const state = structuredClone(s.storage.values);
  const exhausted = await worker.fetch(health(), env);
  assert.equal(exhausted.status, 429);
  assert.deepEqual(await exhausted.json(), {
    ok: false, status: "quota_exhausted", code: "quota_exhausted", retryable: false,
    error: "Your daily Ghostwriter limit has been reached. Try again tomorrow (UTC).",
  });
  assert.deepEqual(s.storage.values, state);
  assert.equal(s.calls.length, 1);

  const missing = setup({ OPENAI_API_KEY: "" });
  for (const result of [await worker.fetch(health(), missing.bindings), await missing.ledger.fetch(health())]) {
    assert.equal(result.status, 503);
    assert.deepEqual(await result.json(), {
      ok: false, status: "unconfigured", code: "unconfigured", retryable: false, error: "Drafting service is not configured.",
    });
  }
  assert.equal(missing.storage.values.size, 0);
  assert.equal(missing.calls.length, 0);
});

test("Worker quota checks exact token and spend thresholds across a UTC reset", async () => {
  const usage = { input: 130, output: 1 };
  const s = setup({ GW_DAILY_TOKENS: "131", GW_MAX_SPEND_USD: "0.0001072" });
  const before = Date.UTC(2026, 11, 15);
  assert.deepEqual(await s.ledger.check(["device:a"], before), { ok: true });
  assert.ok((await s.ledger.reserve(["device:a"], usage, before)).id);
  assert.equal((await s.ledger.check(["device:a"], before)).code, "quota_exhausted");
  const next = before + 86_400_000;
  assert.deepEqual(await s.ledger.check(["device:a"], next), { ok: true });
  assert.ok((await s.ledger.reserve(["device:a"], usage, next)).id);
  assert.equal((await s.ledger.check(["device:b"], next)).code, "service_quota_exhausted");
});

test("Worker health returns 429 when positive spend or tokens cannot cover the smallest draft", async () => {
  for (const [code, quota] of [
    ["quota_exhausted", { GW_DAILY_TOKENS: "131" }],
    ["quota_exhausted", { GW_IP_DAILY_TOKENS: "131" }],
    ["service_quota_exhausted", { GW_MAX_SPEND_USD: "0.0000536" }],
  ]) {
    const s = setup(quota);
    const env = { ...s.bindings, LEDGER: { idFromName: (name) => name, get: () => s.ledger } };
    const health = () => worker.fetch(new Request("https://proxy.example/health", {
      headers: { "CF-Connecting-IP": "192.0.2.1", "X-Ghostwriter-Device": device, Authorization: bearer },
    }), env);
    assert.equal((await health()).status, 200);
    assert.equal((await s.ledger.fetch(request("draft", { systemPrompt: "x", userPrompt: "x", maxOutputTokens: 1 }))).status, 200);
    const capped = await health();
    assert.equal(capped.status, 429);
    assert.equal((await capped.json()).code, code);
    assert.equal(s.calls.length, 1);
  }
});

test("reservations use UTF-8 byte upper bounds and invalid limits fail closed", () => {
  assert.equal(estimate({ systemPrompt: "é", messages: [{ role: "user", content: "🌍" }], maxOutputTokens: 50 }).input, 2 + 128 + 4 + 32);
  assert.throws(() => limits({ GW_DAILY_REQUESTS: "NaN" }));
  assert.throws(() => limits({ GW_DAILY_TOKENS: "-1" }));
  assert.throws(() => limits({ GW_MAX_SPEND_USD: "Infinity" }));
});

test("oversized Unicode context gets actionable non-retry advice without consuming quota", async () => {
  const s = setup();
  const input = { ...payload, userPrompt: "日".repeat(34_000), maxOutputTokens: 2048 };
  const rejected = await s.ledger.fetch(request("draft", input));
  assert.equal(rejected.status, 413);
  const { error } = await rejected.json();
  assert.match(error, /Shorten the context or use fewer writing samples/);
  assert.doesNotMatch(error, /tomorrow/);
  assert.equal(s.calls.length, 0);
  assert.equal(s.storage.values.size, 0);
  assert.equal((await s.ledger.fetch(request())).status, 200);
  assert.equal(s.calls.length, 1);
  const ipCapped = setup({ GW_IP_DAILY_TOKENS: "100" });
  assert.equal((await ipCapped.ledger.fetch(request())).status, 413);
  assert.equal(ipCapped.calls.length, 0);
});

test("an exhausted IP cannot hide an oversized installation request", async () => {
  const s = setup({ GW_IP_DAILY_REQUESTS: "1" });
  assert.equal((await s.ledger.fetch(request())).status, 200);
  const before = structuredClone([...s.storage.values]);
  const input = { ...payload, userPrompt: "日".repeat(34_000), maxOutputTokens: 2048 };
  const rejected = await s.ledger.fetch(request("draft", input));
  assert.equal(rejected.status, 413);
  assert.match((await rejected.json()).error, /Shorten the context/);
  assert.equal(s.calls.length, 1);
  assert.deepEqual([...s.storage.values], before);
});

test("default hosted allowance admits a four-exemplar blog and ten-article profile analysis", async () => {
  const s = setup();
  const samples = Array.from({ length: 10 }, (_, index) => ({ id: String(index), format: "blog", content: String(index) + " A concrete example makes an argument legible.".repeat(100) }));
  const blog = { systemPrompt: scopedSystemPrompt({ format: "blog", samples, query: "Write a post" }), userPrompt: "Write a short post.", maxOutputTokens: 8192 };
  const reservation = estimate(blog);
  assert.ok(reservation.input + reservation.output > 20_000, "This normal request cannot fit the original proposed cap");
  assert.equal((await s.ledger.fetch(request("draft", blog))).status, 200);
  await buildScopedProfile(samples, async (input) => {
    const result = await s.ledger.fetch(request("profile", input));
    assert.equal(result.status, 200, "Full source analysis must not be permanently quota-blocked");
    return result.json();
  });
  assert.equal(s.calls.length, 3);
});

test("mixed-profile analysis resumes after the UTC reset without repeating completed calls", async (t) => {
  const s = setup();
  let today = Date.UTC(2026, 11, 15);
  t.mock.method(Date, "now", () => today);
  const samples = [["email", 25], ["tweet", 13], ["blog", 13]].flatMap(([format, count]) =>
    Array.from({ length: count }, (_, i) => ({ id: `${format}-${i}`, format, content: `Synthetic ${format} ${i}.` })));
  let saved;
  const checkpoint = (profile) => { saved = structuredClone(profile); };
  const generate = async (input) => {
    const result = await s.ledger.fetch(request("profile", input));
    const body = await result.json();
    if (!result.ok) throw new Error(body.error);
    return body;
  };
  await assert.rejects(buildScopedProfile(samples, generate, undefined, checkpoint), /daily/);
  assert.equal(s.calls.length, 10);
  today += 86_400_000;
  const result = await buildScopedProfile(samples, generate, saved, checkpoint);
  assert.ok(result.core);
  assert.equal(Object.keys(result.formats).length, 3);
  assert.equal(s.calls.length, 11, "Only the unfinished core request runs after reset");
});

test("individual analysis batches survive multiple daily quota resets", async (t) => {
  const s = setup({ GW_DAILY_REQUESTS: "2" });
  let today = Date.UTC(2026, 11, 15);
  t.mock.method(Date, "now", () => today);
  const samples = Array.from({ length: 36 }, (_, i) => ({ id: String(i), format: "blog", content: `Synthetic article ${i}.` }));
  let saved;
  const checkpoint = (profile) => { saved = structuredClone(profile); };
  const generate = async (input) => {
    const result = await s.ledger.fetch(request("profile", input));
    const body = await result.json();
    if (!result.ok) throw new Error(body.error);
    return body;
  };
  await assert.rejects(buildScopedProfile(samples, generate, undefined, checkpoint), /daily/);
  assert.equal(saved.pending.blog.notes.length, 2);
  today += 86_400_000;
  await assert.rejects(buildScopedProfile(samples, generate, saved, checkpoint), /daily/);
  assert.ok(saved.formats.blog);
  today += 86_400_000;
  assert.ok((await buildScopedProfile(samples, generate, saved, checkpoint)).core);
  assert.equal(s.calls.length, 5, "Three batches, one merge and one core; no repeated paid work");
});

test("drafting and health require a current Google ID token issued to this app", async () => {
  const s = setup();
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const rejected = ["", "Bearer nonsense", "Bearer a.b.c",
    `Bearer ${token({ exp: 1 })}`, `Bearer ${token({ aud: "another-app" })}`, `Bearer ${token({ iss: "https://evil.example" })}`,
    `Bearer ${token({ email_verified: false })}`, `Bearer ${token({ sub: "" })}`, `Bearer ${token({}, { alg: "none" })}`,
    `Bearer ${token({}, { kid: "unknown" })}`, `Bearer ${token({}, {}, other)}`];
  for (const authorization of rejected) {
    const result = await s.ledger.fetch(request("draft", payload, { Authorization: authorization }));
    assert.equal(result.status, 401, authorization);
    assert.equal((await result.json()).code, "auth_error");
    assert.equal((await s.ledger.fetch(new Request("https://proxy.example/health", { headers: { Authorization: authorization } }))).status, 401);
  }
  assert.equal(s.calls.length, 0);
  assert.equal(s.storage.values.size, 0);
});

test("daily quotas follow the Google account, not the token or installation", async () => {
  const s = setup({ GW_DAILY_REQUESTS: "1" });
  const as = (sub, extra = {}) => s.ledger.fetch(request("draft", payload, { Authorization: `Bearer ${token({ sub, ...extra })}` }));
  assert.equal((await as("1001")).status, 200);
  assert.equal((await as("1001", { exp: 3_999_999_999 })).status, 429);
  assert.equal((await as("1002")).status, 200);
  assert.doesNotMatch(JSON.stringify([...s.storage.values]), /1001|1002/);
});

test("a Worker without a Google client ID fails closed", async () => {
  const s = setup({ GOOGLE_CLIENT_ID: "" });
  const env = { ...s.bindings, LEDGER: { idFromName: (name) => name, get: () => s.ledger } };
  assert.equal((await s.ledger.fetch(request())).status, 503);
  assert.equal((await worker.fetch(new Request("https://proxy.example/health"), env)).status, 503);
  assert.equal(s.calls.length, 0);
});

test("unreadable Google signing keys are an outage, never an accepted token", async () => {
  const storage = new Storage();
  const ledger = new QuotaLedger({ storage }, { OPENAI_API_KEY: "k", GOOGLE_CLIENT_ID: clientId }, async () => new Response(null, { status: 500 }));
  assert.equal((await ledger.fetch(request())).status, 502);
  assert.equal(storage.values.size, 0);
});
