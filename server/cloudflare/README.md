# Hosted drafting service

This adapter runs the existing `gpt-4.1-mini` OpenAI transport on Cloudflare Workers Free. A single SQLite-backed Durable Object atomically reserves the global pool and account/IP quotas before a paid call, then reconciles reported usage. Restarts do not reset spend. Unknown outcomes retain their reservation. No prompts, drafts, API keys, or raw IP or Google account identifiers are stored in the quota ledger.

## Cost and limits

Hosting is **$0/month within the Workers Free and SQLite Durable Objects free limits**. Exceeding free allowances can stop service rather than add usage charges on the Free plan; do not upgrade to Paid without approval. Free Workers include 100,000 requests/day and 10 ms CPU/invocation; free Durable Objects include 100,000 requests/day, 13,000 GB-s/day, and 5 GB SQLite storage. See [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).

OpenAI is separately paid from the approved budget. Defaults:

| Scope | Requests per UTC day | Combined tokens per UTC day |
| --- | ---: | ---: |
| Google account | 10 | 100,000 |
| IP address | 100 | 200,000 |

The global pool is a **$3.50 cumulative cutoff**, not a monthly allowance. Outstanding requests reserve conservative UTF-8 byte-based input estimates plus maximum requested output, so a large request can be rejected before actual token usage reaches its daily limit. All draft/profile/rewrite calls share caps, including automatic retries. At current configured rates ($0.40/M input, $1.60/M output), the per-account token ceiling is at most $0.16/day of model usage, with the global pool taking precedence. Do not change the model without updating reservation prices.

## Google sign-in

Every request, including `/health`, needs a Google ID token (`Authorization: Bearer`) signed by Google, unexpired, with a verified email and `aud` equal to `GOOGLE_CLIENT_ID`. Without `GOOGLE_CLIENT_ID` the service returns 503. Quotas follow the hashed Google account ID. There is no email allowlist: anyone with a Google account and a copy of the app can use the service within these limits.

Sign-in adds no cost. One-time setup in [Google Cloud Console](https://console.cloud.google.com/):

1. Create a project.
2. **APIs & Services → OAuth consent screen**: External; app name, support email and contact email. Request only `openid` and `email`, then publish the app.
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**: application type **Desktop app**. Copy the client ID and client secret.

Set the client ID as `GOOGLE_CLIENT_ID` in `wrangler.jsonc`. Build the app with `GHOSTWRITER_GOOGLE_CLIENT_ID` and `GHOSTWRITER_GOOGLE_CLIENT_SECRET`. Google does not treat an installed app's client secret as confidential, but keep it out of git.

## Deployment

Tests use a fake transactional storage adapter and mocked OpenAI and Google; check the Cloudflare runtime with a dry run and a live smoke check. Deploying a version that requires sign-in stops any build without it.

1. Christian creates a [Cloudflare account](https://dash.cloudflare.com/sign-up) on Workers Free. Chief of Staff connects its deployment credentials to the bot. Do not put a credential in git or the app bundle.
2. After approval, authenticate Wrangler to that account; validate and deploy from the repo root:

   ```sh
   npx wrangler deploy --dry-run --config server/cloudflare/wrangler.jsonc
   ```

3. Store the already approved managed key as a Worker secret (resolved by the shell, not a literal):

   ```sh
   printf '%s' "$OPENAI_API_KEY" | npx wrangler secret put OPENAI_API_KEY --config server/cloudflare/wrangler.jsonc
   npx wrangler deploy --config server/cloudflare/wrangler.jsonc
   ```

4. Use the exact HTTPS URL Wrangler returns. Build the desktop app with `NEXT_PUBLIC_GHOSTWRITER_PROXY_URL` set in the environment of `npm run tauri:build` so both Next and Rust use it, plus the two Google variables above. The native client forwards `X-Ghostwriter-Device`, disallows redirects, and permits HTTP only for explicitly configured loopback development. An unconfigured release fails closed; it does not ask the user to bring a key.
5. Test a **fresh install, newly signed in, with no Keychain override**: one short real Draft reaches the hosted service and appears in the editable canvas. Check a quota refusal using a stub or isolated test object, not additional paid calls. A Keychain-override test alone is not this proof.

The `v1` migration creates SQLite-backed `QuotaLedger`, supported on Free. Keep that namespace and migration history: replacing it would reset the pool. To pause immediately, remove the Worker route or disable the Worker; do not delete the ledger to reset spend. Raising `GW_MAX_SPEND_USD` requires new spend approval.
