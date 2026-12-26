const CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const MAX_TOKEN_LENGTH = 4096;
const REFETCH_AFTER_MS = 60_000;

const decode = (part) => Uint8Array.from(atob(part.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const parse = (part) => JSON.parse(new TextDecoder().decode(decode(part)));

/** Returns a verifier that resolves to the Google account ID, or null for an unacceptable token. */
export function createGoogleVerifier(fetchImpl = fetch) {
  let keys = new Map();
  let fetchedAt = 0;
  let expiresAt = 0;

  async function publicKey(kid, now) {
    if (now >= expiresAt || (!keys.has(kid) && now - fetchedAt >= REFETCH_AFTER_MS)) {
      const response = await fetchImpl(CERTS_URL);
      if (!response.ok) throw new Error("Could not load Google's signing keys.");
      const { keys: list } = await response.json();
      keys = new Map(list.map((key) => [key.kid, key]));
      const maxAge = Number(response.headers.get("Cache-Control")?.match(/max-age=(\d+)/)?.[1] ?? 3600);
      fetchedAt = now;
      expiresAt = now + maxAge * 1000;
    }
    return keys.get(kid);
  }

  return async function verify(authorization, clientId, now = Date.now()) {
    const token = authorization?.match(/^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/)?.[1];
    if (!token || token.length > MAX_TOKEN_LENGTH) return null;
    const [header, payload, signature] = token.split(".");
    let head, claims, signed;
    try {
      head = parse(header);
      claims = parse(payload);
      signed = decode(signature);
    } catch {
      return null;
    }
    if (head?.alg !== "RS256" || claims?.aud !== clientId || !ISSUERS.has(claims.iss) ||
      !(claims.exp * 1000 > now) || claims.email_verified !== true ||
      typeof claims.sub !== "string" || !claims.sub) return null;
    const jwk = await publicKey(head.kid, now);
    if (!jwk) return null;
    const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
    const key = await crypto.subtle.importKey("jwk", jwk, algorithm, false, ["verify"]);
    const valid = await crypto.subtle.verify(algorithm, key, signed, new TextEncoder().encode(`${header}.${payload}`));
    return valid ? claims.sub : null;
  };
}
