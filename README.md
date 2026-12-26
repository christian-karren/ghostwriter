# Ghostwriter

Ghostwriter is a standalone Mac writing studio. Add examples of your writing in **Voice profiles**, then choose a voice and format in **Write** to draft or revise emails, posts, and other writing.

## Build and install on macOS

On a Mac, install [Node.js](https://nodejs.org/) 22.18 or newer and [Rust](https://rustup.rs/), then install the Xcode command-line tools with `xcode-select --install` if needed. From the repository, run:

```bash
npm ci
npm run tauri:build
```

The build writes `Ghostwriter.app` and a `.dmg` under `src-tauri/target/release/bundle/`. Open the disk image, drag **Ghostwriter** into **Applications**, and launch it.

The desktop app requires Google sign-in. Set `GHOSTWRITER_GOOGLE_CLIENT_ID` and `GHOSTWRITER_GOOGLE_CLIENT_SECRET` (a Desktop app OAuth client, see [hosted service setup](server/cloudflare/README.md#google-sign-in)) when building; without them the app cannot be used. Each account gets its own folder under `accounts/` in app data and starts empty. Writing saved by builds without sign-in stays where it was and is not shown.

Building and installing the app does not configure AI drafting. A signed-in app without a drafting service supports manual writing and export, but cannot draft or analyze sources unless the build was configured with a hosted service or you add the optional OpenAI key. A hosted build uses the HTTPS URL supplied as `NEXT_PUBLIC_GHOSTWRITER_PROXY_URL` at build time and does not require a personal API key. No hosted endpoint is deployed by this repository.

**Settings → AI drafting → Optional OpenAI key** overrides the service with a direct OpenAI connection. The key stays in macOS Keychain. The override uses `gpt-4.1-mini`, with a $3.50 cumulative estimated spend cap and a 100-request / 200,000-token UTC-day cap persisted in app data.

Drafts, samples, and preferences are saved on the device. When Ghostwriter requests drafting, analysis, or learning, it can send the relevant text, such as instructions, drafts, attachments, sample excerpts, or edits, to OpenAI through the configured service or the direct connection.

## Browser development

Install dependencies with `npm ci` (Node.js 22.18 or newer), run `npm run dev`, and open [http://localhost:3000/voice/](http://localhost:3000/voice/). If you want to make paid model requests, run the local proxy in a separate terminal with `OPENAI_API_KEY` supplied by your environment or secret manager:

```bash
npm run proxy
```

The proxy listens only on loopback, on port 8787 by default. For native development, `npm run tauri:dev` starts the app with the Next.js development server.

### Proxy configuration

- `NEXT_PUBLIC_GHOSTWRITER_PROXY_URL`: frontend and native Rust build-time URL. The browser and native debug builds default to `http://127.0.0.1:8787`; native release builds have no default URL. Set `GW_PROXY_PORT` and `GW_ALLOWED_ORIGINS` on the local proxy if using different ports or origins. Native proxy requests permit HTTPS or loopback-only HTTP and do not follow redirects.
- `GW_MODEL`: defaults to `gpt-4.1-mini`. For other compatible chat models, also set `GW_INPUT_USD_PER_M` and `GW_OUTPUT_USD_PER_M`.
- `GW_DAILY_REQUESTS` and `GW_DAILY_TOKENS`: defaults to 100 calls and 200,000 combined tokens per UTC day. Device IDs are anonymous, with an IP ceiling to prevent resets from bypassing the local cap. Draft, profile and rewrite calls all count.
- `GW_MAX_SPEND_USD`: defaults to $3.50 across requests and restarts; `GW_USAGE_FILE` defaults to `.ghostwriter-usage.json`. Use one proxy process per ledger. The proxy reserves an upper estimate before forwarding, then reconciles with the API's reported tokens; unresolved requests retain the reservation. Usage logs do not contain drafts, prompts, or keys.

The local caps are not authentication. Do not expose the proxy publicly or publish a build pointing to a hosted key until ongoing spend is approved and genuine shared-service identity and quotas are in place.

## Checks and build scripts

Run `npm run lint`, `npm test`, `npm run build`, and `cargo test --locked --manifest-path src-tauri/Cargo.toml`. Build the frontend before running the Rust tests so the Tauri context can read `out/`.

- `scripts/copy-pdfjs-worker.mjs` runs during `npm ci` and copies the installed PDF.js worker to `public/`.
- `npm run build` writes the static frontend to `out/`. `npm run build:web` builds for the `/ghostwriter` base path and runs `scripts/sync-web-export.mjs` to replace the tracked Pages export in `docs/`. Run it only when intentionally refreshing that export.

## Evaluation

- `node eval/voice.mjs eval/corpora/manifest.json --dry-run` validates a local manifest offline. Use synthetic or explicitly permitted examples. The manifest contains a `voiceId`, training `samples` with `source`, `format`, and `content`, and held-out `cases` with `id`, `format`, `source`, `brief`, and `real`.
- `node eval/enron.mjs --dry-run` fetches the public Enron dataset to check training and held-out splits. It needs network access but no API key and makes no model calls.

Dry runs do not measure writing quality. Paid runs require both `--allow-paid` (without `--dry-run`) and `OPENAI_API_KEY`. Keep local manifests and generated drafts or profiles under the ignored `eval/corpora/` directory. The Enron run compares voice-matched replies with a simple reply prompt and uses a separate $3.50 estimated spend cap and a locked ledger at `~/.ghostwriter-enron-usage.json` by default.

The historical voice comparisons have cache prerequisites. In phase C, first run with `--baseline-only` using a checkout with the frozen baseline commit available; the candidate run reads `phase-c-baseline.generated.json` alongside the same manifest. In phase D, run `--phase-d` without `--strong-draft` first to generate `phase-d-profile.generated.json`, which the strong-draft run reads.
