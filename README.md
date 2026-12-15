This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

Ghostwriter drafts replies and other writing using your sent writing as style examples.

### macOS app

On a Mac, install [Node.js](https://nodejs.org/) 22.18 or newer and [Rust](https://rustup.rs/), then install the Xcode command-line tools with `xcode-select --install` if needed. From the repository, run:

```bash
npm ci
npm run tauri:build
```

The build writes `Ghostwriter.app` and a `.dmg` under `src-tauri/target/release/bundle/`. Open the disk image, drag **Ghostwriter** into **Applications**, and launch it. Desktop drafting uses the proxy configured at build time with `NEXT_PUBLIC_GHOSTWRITER_PROXY_URL`, forwarding the same device identity and draft/profile/rewrite operations as the browser. No user API key is required. Debug builds default to `http://127.0.0.1:8787`; release builds without a configured service fail closed instead of sending private writing to a local listener. A distributed build needs a deployed HTTPS service. No hosted endpoint is deployed by this repository.

**Settings → AI drafting → Optional OpenAI key** overrides the service with a direct OpenAI connection. That optional key stays in macOS Keychain. The override uses `gpt-4.1-mini`, with a $3.50 cumulative estimated spend cap and a 100-request / 200,000-token UTC-day cap persisted in app data.

### Browser development

Install dependencies with `npm ci` (Node.js 22.18 or newer). Run the local proxy in a separate terminal with `OPENAI_API_KEY` supplied by your environment or secret manager:

```bash
npm run proxy
```

The proxy listens only on `127.0.0.1:8787`. Start the frontend:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000/voice/](http://localhost:3000/voice/). Add your writing under **Voice profiles**, then choose a voice and format in **Write**. Ghostwriter sends your prompts and relevant voice examples to OpenAI through the proxy; drafts and edits stay on this device.

### Proxy configuration

- `NEXT_PUBLIC_GHOSTWRITER_PROXY_URL`: frontend and native Rust build-time URL, defaults to `http://127.0.0.1:8787`. Set `GW_PROXY_PORT` and `GW_ALLOWED_ORIGINS` on the proxy if using different local ports or origins. Native proxy requests permit HTTPS or loopback-only HTTP and do not follow redirects.
- `GW_MODEL`: defaults to `gpt-4.1-mini`. For other compatible chat models, also set `GW_INPUT_USD_PER_M` and `GW_OUTPUT_USD_PER_M`.
- `GW_DAILY_REQUESTS` and `GW_DAILY_TOKENS`: defaults to 100 calls and 200,000 combined tokens per UTC day. Device IDs are anonymous, with an IP ceiling to prevent resets from bypassing the local cap. Draft, profile and rewrite calls all count.
- `GW_MAX_SPEND_USD`: defaults to $3.50 across requests and restarts; `GW_USAGE_FILE` defaults to `.ghostwriter-usage.json`. Use one proxy process per ledger. The proxy reserves an upper estimate before forwarding, then reconciles with the API's reported tokens; unresolved requests retain the reservation. Usage logs do not contain drafts, prompts, or keys.

The local caps are not authentication. Do not expose the proxy publicly or publish a build pointing to a hosted key until ongoing spend is approved and genuine shared-service identity and quotas are in place.

### Checks and evaluation

Run `npm test`, `npm run lint` and `npm run build`; the build writes static files to `out/`. Run `node eval/enron.mjs --dry-run` to check public dataset splits without an API key. To run the paid comparison, remove `--dry-run` with `OPENAI_API_KEY` in the environment. It evaluates three writers, ten held-out replies per writer, comparing the voice pipeline against a simple reply prompt. Its separate ledger (default `~/.ghostwriter-enron-usage.json`) caps estimated spend at $3.50 and makes restarts count towards the same limit.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
