/** @typedef {"unconfigured" | "quota_exhausted" | "temporary_outage" | "auth_error" | "invalid_request" | "unknown"} DraftingErrorKind */
/** @typedef {"ready" | "unconfigured" | "quota_exhausted" | "temporary_outage"} ReadinessStatus */
/** @typedef {{ status: ReadinessStatus, source: "personal_key" | "hosted_service" | "none", retryable: boolean, code: string | null, message: string | null }} DraftingReadiness */
/** @typedef {{ name?: unknown, status?: number | null, code?: unknown, error?: unknown, message?: unknown, retryable?: unknown }} ErrorDetails */

/** @param {unknown} input */
function details(input) {
  return input && typeof input === "object" ? /** @type {ErrorDetails} */ (input) : {};
}

/** @param {unknown} value */
function nonblank(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** @param {string | null} message */
function statusFromMessage(message) {
  const status = message?.match(/\bHTTP ([45]\d\d)\b/i)?.[1];
  return status ? Number(status) : null;
}

/**
 * @param {unknown} input
 * @returns {{ kind: DraftingErrorKind, retryable: boolean, code: string | null, message: string }}
 */
export function classifyDraftingError(input) {
  const data = details(input);
  const text = nonblank(typeof input === "string" ? input : data.error) ?? nonblank(data.message);
  const status = typeof data.status === "number" ? data.status : statusFromMessage(text);
  const code = nonblank(data.code);
  const message = text ?? (status ? `Ghostwriter proxy returned HTTP ${status}.` : "Ghostwriter could not complete this request.");
  if (data.name === "AbortError") return { kind: "unknown", retryable: false, code, message };
  /** @type {DraftingErrorKind} */
  let kind = "unknown";
  if (code === "unconfigured" || code === "invalid_config") kind = "unconfigured";
  else if (code === "quota_exhausted" || code === "service_quota_exhausted") kind = "quota_exhausted";
  else if (code === "auth_error" || code === "invalid_api_key") kind = "auth_error";
  else if (code === "invalid_request") kind = "invalid_request";
  else if (code === "temporary_outage") kind = "temporary_outage";
  else if (status === 429 || /daily (?:Ghostwriter|drafting) limit|OpenAI spend limit|quota (?:exhausted|has been reached)/i.test(message)) kind = "quota_exhausted";
  else if (/drafting service is not configured|invalid Ghostwriter proxy URL|proxy URL must use HTTPS/i.test(message)) kind = "unconfigured";
  else if (status === 401 || status === 403 || /OpenAI rejected your API key/i.test(message)) kind = "auth_error";
  else if (status === 400 || status === 413 || status === 415 ||
    /invalid generation (?:parameters|operation)|request is too large|larger than your Ghostwriter token allowance|exceeds Ghostwriter/i.test(message)) kind = "invalid_request";
  else if (status === 408 || (status !== null && status >= 500 && status <= 599) ||
    /could not (?:reach|read response from) the Ghostwriter proxy|did not return a draft|temporarily (?:unreachable|unavailable)|could not complete this request\. Please try again|failed to fetch|networkerror|load failed/i.test(message)) kind = "temporary_outage";
  return { kind, retryable: kind === "temporary_outage" || data.retryable === true, code, message };
}

export class DraftingError extends Error {
  /** @param {unknown} input */
  constructor(input) {
    const { kind, retryable, code, message } = classifyDraftingError(input);
    super(message);
    this.name = "DraftingError";
    this.kind = kind;
    this.retryable = retryable;
    this.code = code;
    const status = details(input).status;
    this.status = typeof status === "number" ? status : statusFromMessage(message);
  }
}

/** @param {string} baseUrl @param {string} pathSegment */
export function validatedProxyUrl(baseUrl, pathSegment) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Invalid Ghostwriter proxy URL.");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(url.hostname);
  const allowed = (url.protocol === "https:" && Boolean(url.hostname)) || (url.protocol === "http:" && loopback);
  if (!allowed || url.username || url.password || url.href.includes("?") || url.href.includes("#")) {
    throw new Error("Ghostwriter proxy URL must use HTTPS (or HTTP on localhost).");
  }
  if (!/^[\w-]+$/.test(pathSegment)) throw new Error("Invalid generation operation.");
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}/${pathSegment}`;
}

/**
 * @param {{ baseUrl: string, deviceId?: string | null, fetchImpl?: typeof fetch, timeoutMs?: number }} options
 * @returns {Promise<DraftingReadiness>}
 */
export async function checkProxyReadiness({ baseUrl, deviceId, fetchImpl = fetch, timeoutMs = 5000 }) {
  if (!baseUrl.trim()) {
    return { status: "unconfigured", source: "none", retryable: false, code: "unconfigured", message: "Drafting service is not configured in this build." };
  }
  let url;
  try {
    url = validatedProxyUrl(baseUrl, "health");
  } catch (error) {
    return { status: "unconfigured", source: "none", retryable: false, code: "invalid_config", message: classifyDraftingError(error).message };
  }
  const source = "hosted_service";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: "GET", headers: deviceId ? { "X-Ghostwriter-Device": deviceId } : undefined,
      cache: "no-store", redirect: "error", signal: controller.signal,
    });
    const body = await response.json().catch((error) => {
      if (!(error instanceof SyntaxError)) throw error;
      return null;
    });
    const code = nonblank(body?.code);
    const message = nonblank(body?.error);
    if (response.status === 429 || code === "quota_exhausted" || code === "service_quota_exhausted" ||
      (response.ok && body?.status === "quota_exhausted")) {
      return { status: "quota_exhausted", source, retryable: false, code: code ?? "quota_exhausted", message: message ?? "Drafting service quota has been reached." };
    }
    if ((response.status === 503 && code === "unconfigured") ||
      (response.ok && (body?.status === "unconfigured" || code === "unconfigured"))) {
      return { status: "unconfigured", source, retryable: false, code: code ?? "unconfigured", message: message ?? "Drafting service is not configured." };
    }
    if (response.ok && body?.ok !== false && (body?.status == null || body.status === "ready") && code !== "temporary_outage") {
      return { status: "ready", source, retryable: false, code: null, message: null };
    }
    return { status: "temporary_outage", source, retryable: true, code: code ?? "temporary_outage", message: message ?? "Drafting service is temporarily unavailable. Try again." };
  } catch {
    return { status: "temporary_outage", source, retryable: true, code: "temporary_outage", message: "Drafting service is temporarily unreachable. Check your connection and try again." };
  } finally {
    clearTimeout(timer);
  }
}
