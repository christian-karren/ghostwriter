# Hosted drafting service — prepared, not deployed

This adapter runs the existing `gpt-4.1-mini` OpenAI transport on Cloudflare Workers Free. A single SQLite-backed Durable Object atomically reserves the global pool and installation/IP quotas before a paid call, then reconciles reported usage. Restarts do not reset spend. Unknown outcomes retain their reservation. No prompts, drafts, API keys, or raw IP addresses are stored in the quota ledger.

## Cost and limits

Hosting is **$0/month within the Workers Free and SQLite Durable Objects free limits**. Exceeding free allowances can stop service rather than add usage charges on the Free plan; do not upgrade to Paid without approval. Free Workers include 100,000 requests/day and 10 ms CPU/invocation; free Durable Objects include 100,000 requests/day, 13,000 GB-s/day, and 5 GB SQLite storage. See [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/) and [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).

OpenAI is separately paid from the approved budget. Defaults:

| Scope | Requests per UTC day | Combined tokens per UTC day |
| --- | ---: | ---: |
| Installation | 10 | 100,000 |
| IP address | 100 | 200,000 |

The global pool is a **$3.50 cumulative cutoff**, not a monthly allowance. Outstanding requests reserve conservative UTF-8 byte-based input estimates plus maximum requested output, so a large request can be rejected before actual token usage reaches its daily limit. All draft/profile/rewrite calls share caps, including automatic retries. At current configured rates ($0.40/M input, $1.60/M output), the installation token ceiling is at most $0.16/day of model usage, with the global pool taking precedence. Do not change the model without updating reservation prices.

**These are anonymous installation/IP limits, not authenticated per-user quotas.** Resetting an installation ID bypasses its individual counter but not the IP ceiling or global pool. CORS is not authentication. Public production launch needs an identity decision; Chief of Staff must explicitly approve any limited preview before deployment.

## Deployment handoff

Nothing here has been deployed. Tests use a fake transactional storage adapter and mocked OpenAI; the Cloudflare runtime still needs a dry run and live smoke check once an account is connected.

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

4. Use the exact HTTPS URL Wrangler returns. Build the desktop app with `NEXT_PUBLIC_GHOSTWRITER_PROXY_URL` set in the environment of `npm run tauri:build` so both Next and Rust use it. The native client forwards `X-Ghostwriter-Device`, disallows redirects, and permits HTTP only for explicitly configured loopback development. An unconfigured release fails closed; it does not ask the user to bring a key.
5. Test a **fresh install with no Keychain override**: one short real Draft reaches the hosted service and appears in the editable canvas. Check a quota refusal using a stub or isolated test object, not additional paid calls. A Keychain-override test alone is not this proof.

The `v1` migration creates SQLite-backed `QuotaLedger`, supported on Free. Keep that namespace and migration history: replacing it would reset the pool. To pause immediately, remove the Worker route or disable the Worker; do not delete the ledger to reset spend. Raising `GW_MAX_SPEND_USD` requires new spend approval.
