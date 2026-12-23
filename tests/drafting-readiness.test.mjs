import assert from "node:assert/strict";
import { test } from "node:test";

import { checkDraftingReadiness, generateText } from "../app/voice/_lib/openai.ts";
import { checkProxyReadiness, classifyDraftingError, DraftingError, validatedProxyUrl } from "../app/voice/_lib/draftingReadiness.mjs";

test("drafting error classification preserves messages and distinguishes structured and legacy errors", () => {
  const quota = new DraftingError({ status: 429, code: "service_quota_exhausted", error: "Spend limit reached.", retryable: false });
  assert.ok(quota instanceof Error);
  assert.equal(quota.status, 429);
  assert.deepEqual(classifyDraftingError(quota), {
    kind: "quota_exhausted", code: "service_quota_exhausted", retryable: false, message: "Spend limit reached.",
  });
  assert.equal(classifyDraftingError("Your daily Ghostwriter limit has been reached.").kind, "quota_exhausted");
  assert.equal(classifyDraftingError({ status: 503, code: "unconfigured" }).kind, "unconfigured");
  assert.equal(classifyDraftingError(new Error("OpenAI rejected your API key. Update it in Settings.")).kind, "auth_error");
  assert.equal(classifyDraftingError({ status: 413 }).kind, "invalid_request");
  assert.equal(classifyDraftingError({ status: 502 }).retryable, true);
  assert.equal(classifyDraftingError(new Error("Ghostwriter proxy returned HTTP 502.")).kind, "temporary_outage");
  assert.deepEqual(classifyDraftingError(null), {
    kind: "unknown", retryable: false, code: null, message: "Ghostwriter could not complete this request.",
  });
  assert.equal(classifyDraftingError({ error: "Unexpected", retryable: true }).retryable, true);
  assert.deepEqual(classifyDraftingError(new DOMException("Failed to fetch", "AbortError")), {
    kind: "unknown", retryable: false, code: null, message: "Failed to fetch",
  });
});

test("desktop string-only token allowance rejections are not retryable", () => {
  for (const message of [
    "This request is larger than your Ghostwriter token allowance. Shorten the context or use fewer writing samples.",
    "This request exceeds Ghostwriter’s 256 KiB limit.",
  ]) {
    assert.deepEqual(classifyDraftingError(message), { kind: "invalid_request", retryable: false, code: null, message });
  }
});

test("proxy URL validation allows HTTPS and loopback HTTP, but not credentials, queries or fragments", () => {
  assert.equal(validatedProxyUrl(" https://example.test/base/// ", "health"), "https://example.test/base/health");
  for (const base of ["http://localhost:8787", "http://[::1]:8787", "http://127.0.0.2:8787"]) {
    assert.equal(validatedProxyUrl(base, "health"), `${base}/health`);
  }
  for (const base of ["", "not a URL", "http://example.test", "file:///root", "https://user:pass@example.test",
    "https://example.test?", "https://example.test#"]) {
    assert.throws(() => validatedProxyUrl(base, "health"), /proxy URL/);
  }
  assert.throws(() => validatedProxyUrl("https://example.test", "../draft"), /Invalid generation operation/);
});

test("readiness never fetches with missing or invalid configuration", async (t) => {
  const fetchImpl = t.mock.fn();
  for (const [baseUrl, code] of [[" ", "unconfigured"], ["http://example.test", "invalid_config"]]) {
    const { status, source, retryable, code: actual, message } = await checkProxyReadiness({ baseUrl, fetchImpl });
    assert.deepEqual({ status, source, retryable, code: actual }, { status: "unconfigured", source: "none", retryable: false, code });
    assert.ok(message);
  }
  assert.equal(fetchImpl.mock.callCount(), 0);
});

test("readiness sends only a health GET and classifies hosted results", async () => {
  const baseUrl = "https://example.test/proxy/";
  for (const [http, body, status, code] of [
    [200, { ok: true, status: "ready" }, "ready", null],
    [204, null, "ready", null],
    [503, { code: "unconfigured", error: "Not configured." }, "unconfigured", "unconfigured"],
    [429, { error: "Try tomorrow." }, "quota_exhausted", "quota_exhausted"],
    [200, { status: "quota_exhausted", code: "service_quota_exhausted" }, "quota_exhausted", "service_quota_exhausted"],
    [502, { error: "Try again.", retryable: false }, "temporary_outage", "temporary_outage"],
    [200, { status: "temporary_outage" }, "temporary_outage", "temporary_outage"],
  ]) {
    const fetchImpl = async (url, options) => {
      assert.equal(url, "https://example.test/proxy/health");
      assert.equal(options.method, "GET");
      assert.equal(options.cache, "no-store");
      assert.equal(options.redirect, "error");
      assert.equal(options.body, undefined);
      assert.deepEqual(options.headers, { "X-Ghostwriter-Device": "synthetic-device" });
      return body ? Response.json(body, { status: http }) : new Response(null, { status: http });
    };
    const result = await checkProxyReadiness({ baseUrl, deviceId: "synthetic-device", fetchImpl });
    assert.deepEqual({ ...result, message: null }, { status, source: "hosted_service", retryable: status === "temporary_outage", code, message: null });
    if (body?.error) assert.equal(result.message, body.error);
    if (status === "ready") assert.equal(result.message, null);
  }
});

test("readiness returns a retryable outage for network failures and timeouts", async () => {
  const baseUrl = "https://example.test";
  const rejected = async () => { throw new TypeError("Failed to fetch"); };
  const pending = async (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  for (const fetchImpl of [rejected, pending]) {
    assert.deepEqual(await checkProxyReadiness({ baseUrl, fetchImpl, timeoutMs: 5 }), {
      status: "temporary_outage", source: "hosted_service", retryable: true, code: "temporary_outage",
      message: "Drafting service is temporarily unreachable. Check your connection and try again.",
    });
  }
});

test("desktop readiness calls native IPC without sending writing or fetching", async (t) => {
  const ready = { status: "ready", source: "personal_key", retryable: false, code: null, message: null };
  const invoke = t.mock.fn(async () => ready);
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response());
  globalThis.isTauri = true;
  globalThis.window = { __TAURI_INTERNALS__: { invoke } };
  globalThis.localStorage = { getItem: () => "synthetic-device" };
  t.after(() => {
    delete globalThis.isTauri;
    delete globalThis.window;
    delete globalThis.localStorage;
  });
  assert.deepEqual(await checkDraftingReadiness(), ready);
  assert.deepEqual(invoke.mock.calls[0].arguments, ["check_drafting_readiness", { deviceId: "synthetic-device" }, undefined]);
  assert.equal(fetch.mock.callCount(), 0);
});

test("browser generation throws a DraftingError for HTTP errors but preserves aborts", async (t) => {
  const input = { systemPrompt: "Synthetic system.", userPrompt: "Synthetic request." };
  const aborted = new DOMException("Cancelled", "AbortError");
  let count = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (count++) throw aborted;
    return Response.json({ code: "service_quota_exhausted", error: "Spend limit reached.", retryable: false }, { status: 429 });
  });
  await assert.rejects(generateText(input), (error) => error instanceof DraftingError && error instanceof Error &&
    error.kind === "quota_exhausted" && error.retryable === false && error.code === "service_quota_exhausted" &&
    error.status === 429 && error.message === "Spend limit reached.");
  await assert.rejects(generateText(input), (error) => error === aborted);
});
