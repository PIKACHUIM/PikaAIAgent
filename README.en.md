# Pika AI

Pika AI is a self-hostable AI workspace: a Cloudflare Worker + web console (user and admin surfaces) in the cloud, with Tauri desktop and mobile clients for end users. It supports multiple upstream providers, credit-based billing, image/video generation, Skills/MCP, workspaces, agent teams and payments.

<p align="right"><a href="README.md">中文</a></p>

## Features

### User surface

- Chat: multiple conversations, streaming output, model switching, Markdown / code highlighting
- Built-in tools: web search (`BRAVE_API_KEY`), page fetching and image generation; shares the MCP tool loop with permission tiers
- Three connection modes
  - Guest: connect directly to any OpenAI-compatible endpoint with your own base URL and key
  - sub2api: sign in to sub2api, list and switch keys, toggle models per key
  - Pika Cloud: sign in to sync cloud models and credits, metered through the `/v1` gateway
- Image and video: OpenAI-compatible image generation, MiniMax / Grok async video jobs advanced by Cron
- Workspaces: upload files, extract zips, import GitHub archives, browse and download
- Local workspace (desktop): browse/edit files, run PATH or explicit shell commands and create per-task git worktrees inside a confined directory; unavailable on mobile and in the browser
- Skills / Rules / MCP / SkillHub: enabled rules and skills are injected into the system prompt; MCP tools participate in chat
- Workbench: notes, tasks, memories, automations (Cron)
- Agent teams: multi-role goal decomposition, parallel execution, run history and cost
- Billing: plans, custom top-up, redeem codes, order history; admins can confirm payments manually
- Light/dark theme and Chinese/English switching

### Admin surface

- Dashboard, user management, balance adjustment, group multipliers
- Upstream channel CRUD with connectivity test, model and price CRUD
- Plans, redeem codes, usage logs, site settings
- Payment orders and manual confirmation; zpay and NowPayments callbacks

## Stack

| Layer | Choice |
| --- | --- |
| Frontend | React 19, React Router 7, Chakra UI v3, TanStack Query, zustand |
| Clients | Tauri 2 (Windows / macOS / Linux / Android / iOS) |
| Backend | Cloudflare Workers, Hono, REST + SSE |
| Data | Kysely with D1 (default) or PostgreSQL |
| Storage | R2 or any S3-compatible bucket (aws4fetch) |
| Auth | JWT access + refresh; user API keys stored as SHA-256 only |
| Billing | Integer micro-CNY (1 CNY = 1,000,000) |

## Layout

```
packages/
  workers/    # Hono Worker: /api/*, /v1/*, Cron
  frontend/   # React Router SPA + Tauri shell
docs/         # screenshots and notes
```

## Local development

Requirements: Node.js 22, pnpm 10, Rust (desktop only), a Wrangler login (deploy only).

```bash
pnpm install
pnpm dev:workers     # http://127.0.0.1:8787
pnpm dev:frontend    # http://localhost:5173
```

Apply local migrations before the first Worker start:

```bash
pnpm --filter workers db:migrate:local
```

The first registered user (or the `ADMIN_EMAIL` account) becomes an admin.

### Debugging in VS Code

`.vscode/launch.json` and `.vscode/tasks.json` ship with the repo; press `F5` and pick a configuration:

| Configuration | What it does |
| --- | --- |
| `Worker: 启动并调试` | starts `wrangler dev` on 8787 with inspector 9229 and attaches, so TypeScript under `packages/workers/src` is debuggable |
| `Worker: 附加（已运行）` | attaches to an already running `wrangler dev` |
| `前端: Chrome 调试（自动启动）` | starts 5173 and opens Chrome with React source maps |
| `前端: Node 调试（dev server）` | debugs the react-router SSR side |
| `桌面端: Tauri 调试（CodeLLDB）` | needs the CodeLLDB extension; starts 5173 and launches a debug build of `app.exe` |
| `桌面端: 附加 WebView2（9222）` | pairs with the `tauri: dev (webview debug)` task to debug the embedded page |
| `全栈: Worker + 前端` | starts both servers and attaches the Worker debugger plus Chrome |

Handy tasks (`Ctrl+Shift+B` or `Tasks: Run Task`): `dev: full stack`, `dev: workers (inspector)`, `dev: frontend`, `db: migrate local`, `typecheck`, `test`, `tauri: dev`.

Worker breakpoints rely on the CDP port opened by `wrangler dev --inspector-port 9229`; keep the port in `launch.json` in sync if you change it. Wrangler bundles the Worker to `.wrangler/tmp/dev-*/index.js` with a source map, so set breakpoints in `packages/workers/src`.

### Blank window troubleshooting

Launching `app.exe` from a sandboxed IDE terminal (for example an agent session) can produce a plain white window with no `msedgewebview2.exe --type=renderer` process: the terminal injects an unsigned DLL into the WebView2 process and Windows Code Integrity blocks it. Start the app through the system launcher instead:

```powershell
powershell -File scripts/start-client.ps1
```

The script starts `packages/frontend/src-tauri/target/release/app.exe` through `explorer.exe`, which is equivalent to double-clicking it in the Start menu.

### Environment

Set these in `packages/workers/.dev.vars` locally, or via `wrangler secret put` in production:

| Variable | Purpose |
| --- | --- |
| `JWT_SECRET` | Required, JWT signing secret |
| `ENCRYPTION_KEY` | Recommended, 64-char hex, encrypts upstream channel keys |
| `ADMIN_EMAIL` | Optional, admin email |
| `CORS_ORIGINS` | Optional, comma-separated allowlist |
| `STORAGE_DRIVER` | `d1` (default) or `postgres` |
| `DATABASE_URL` | PostgreSQL connection string |
| `STORAGE_BACKEND` | `r2` (default) or `s3` |
| `S3_ENDPOINT` / `S3_REGION` / `S3_BUCKET` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` / `S3_PUBLIC_URL` | S3-compatible storage |
| `PAYMENT_PUBLIC_URL` | Public base URL for payment callbacks |
| `ZPAY_PID` / `ZPAY_KEY` / `ZPAY_GATEWAY` | zpay merchant settings (gateway defaults to `https://zpayz.cn/submit.php`) |
| `NOWPAYMENTS_API_KEY` / `NOWPAYMENTS_IPN_SECRET` | NowPayments settings |
| `MAIL_FROM` | Verification mail sender, defaults to `noreply@52pika.com` (see `vars` in `wrangler.jsonc`) |
| `PLUNK_API_KEY` | Optional third-party fallback when Cloudflare Email Service is unavailable |
| `BRAVE_API_KEY` | Web search |
| `BROWSER_URL` | Optional external browser rendering service |

## Checks

```bash
pnpm typecheck   # workers + frontend
pnpm test        # vitest: billing, crypto, MD5, zpay signing, connection modes and SSE parsing
```

## Deploy

1. Build the frontend: `pnpm build:frontend`
2. Apply remote migrations: `pnpm --filter workers db:migrate:remote`
3. Set secrets: `cd packages/workers && npx wrangler secret put JWT_SECRET` (repeat for the rest)
4. Deploy: `pnpm --filter workers deploy`
5. Smoke test: `bash scripts/smoke-prod.sh https://<your-domain>`

The `database_id` in `packages/workers/wrangler.jsonc` must be the real D1 database ID (the placeholder fails the deploy).
`/api/*` and `/v1/*` are served by the Worker; everything else falls back to static assets.

Before going live:

- Verification codes prefer the Cloudflare Email Service `send_email` binding (`EMAIL`) and fall back to `PLUNK_API_KEY`; with neither configured the codes are only printed to Worker logs (`npx wrangler tail`) and real users cannot sign up.
  `52pika.com` already has Email Sending enabled, and `wrangler.jsonc` declares both the binding and the sender, so no third-party API key is needed:

  ```jsonc
  "vars": { "MAIL_FROM": "noreply@52pika.com" },
  "send_email": [{ "name": "EMAIL", "allowed_sender_addresses": ["noreply@52pika.com"] }]
  ```

  For a new domain: `cd packages/workers && npx wrangler email sending enable <domain>` (it writes SPF/DKIM/MX), update `MAIL_FROM` plus `allowed_sender_addresses`, redeploy, then confirm `Enabled: true` and `DKIM selector: cf-bounce` via `npx wrangler email sending settings <domain>`.
  Verified in production: the code mail sent by the signup endpoint carries a `d=52pika.com` DKIM signature (`dkim=pass`, `dmarc=pass`) and the received code completes `/api/auth/verify`.
- The first registered user becomes the admin; afterwards `ADMIN_EMAIL` can pin the admin address.
- Add an upstream channel and models in “Admin → Channels / Models” before chatting or generating media.
- `workers.dev` is unreachable on some networks; bind a Custom Domain on your own zone (needs DNS edit permission).
- `/api/health` probes D1 and only reports `"db":"ok"` when the database is reachable.

## Packaging

```bash
cd packages/frontend
pnpm tauri build          # current platform
pnpm tauri android build  # Android (requires SDK/NDK)
pnpm tauri ios build      # iOS (requires Xcode and signing)
```

iOS builds require `@tauri-apps/cli` >= 2.5.0: 2.3.x generated an Xcode project with the `arm64-sim` architecture, which fails on Xcode 16.3+ with `clang: error: version '-sim' in target triple ... is invalid`. Delete `src-tauri/gen/apple` and re-run `pnpm tauri ios init` if an old project exists.

Android builds were verified with JDK 21, Android SDK `platforms;android-34` + `build-tools;34.0.0` and `ndk;27.0.12077973`:

```bash
export JAVA_HOME=/path/to/jdk-21
export ANDROID_HOME=/path/to/android-sdk
export NDK_HOME="$ANDROID_HOME/ndk/27.0.12077973"
cd packages/frontend && pnpm tauri android build --apk
```

The APK lands in `src-tauri/gen/android/app/build/outputs/apk/universal/release/`. Without `src-tauri/gen/android/keystore.properties`, the release variant falls back to the debug key so the APK is installable; for store releases create that file (gitignored) with `storeFile` / `storePassword` / `keyAlias` / `keyPassword`.

On Windows, `tauri android build` needs Developer Mode for symlinks. Without it, build each ABI with `cargo build --release --target <abi>` (setting `CARGO_TARGET_<ABI>_LINKER`, `CC_<abi>`, `AR_<abi>`, `WRY_ANDROID_PACKAGE=com.pika.ai`, `WRY_ANDROID_LIBRARY=app_lib`, `TAURI_ANDROID_PROJECT_PATH=<abs>/src-tauri/gen/android`), copy `libapp_lib.so` into `gen/android/app/src/main/jniLibs/<abi>/`, then run `./gradlew :app:assembleUniversalRelease` with the `rustBuild*Release` tasks excluded.

GitHub Actions:

- `.github/workflows/ci.yml`: typecheck, unit tests and a frontend build
- `.github/workflows/release.yml`: on `v*` tags, build macOS (arm64/x64), Linux and Windows bundles and attach them to a draft release with `gh release upload` (no `tauri-action` dependency). Both macOS entries run on `macos-15-intel`: this account cannot be provisioned arm64 hosted runners (`macos-14`/`macos-15` are cancelled with `The configuration 'macos-14-arm64-us-default' is not supported`), while cross-compiling the arm64 target on an Intel host works
- `.github/workflows/android.yml` / `ios.yml`: manual; the Android job installs SDK 34, build-tools 34.0.0 and NDK 27 itself and produces an APK (`ANDROID_HOME` and `ANDROID_SDK_ROOT` must point at the same directory or Gradle aborts). The iOS job runs on `macos-15-intel` with a pre-26 Xcode and `--target x86_64` to produce an unsigned simulator `.app`: on Intel hosts Tauri CLI 2.5's `xcode-script` only compiles the `x86_64-apple-ios` static library, while the xcodegen project defaults to `ARCHS = (arm64, x86_64)`, so the arm64 slice always fails with `ld: library 'app' not found`; the workflow therefore pins `ARCHS` to `(x86_64)` after `ios init` (the artifact is an x86_64 simulator bundle, run through Rosetta on Apple Silicon). `arm64-sim` fails on Xcode 26 with `invalid target triple`; device installs still need Apple signing
- `.github/workflows/deploy.yml`: manual, verifies the D1 binding, builds the frontend, applies remote migrations, deploys the Worker and runs `scripts/smoke-prod.sh` (requires `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, optional `PROD_URL`; missing credentials fail fast in the "Check Cloudflare credentials" step)

Android APKs are installable out of the box via the debug-key fallback; iOS builds still require a macOS runner with Xcode and signing certificates.

Archive local artifacts in the repo-root `dist/` folder (gitignored): `pika-ai-windows-<ver>-setup.exe`, `pika-ai-windows-<ver>.msi`, `pika-ai-windows-<ver>-portable.exe`, `pika-ai-android-<ver>.apk`, `pika-ai-macos-<ver>-arm64.dmg`, `pika-ai-macos-<ver>-x64.dmg`, `pika-ai-ios-<ver>-simulator.zip`. iOS output cannot be cross-compiled from Windows.

## API map

| Prefix | Purpose |
| --- | --- |
| `/api/auth` | Signup, email codes, password/code sign-in, refresh, QR login |
| `/api/user` | Profile, balance, usage, subscriptions, redeem, models, API keys |
| `/api/chat` | Conversation CRUD and SSE chat (with MCP tool loop) |
| `/api/agents` | Agent team CRUD, runs, run history |
| `/api/payments` | Plans, orders, zpay/NowPayments callbacks, admin confirmation |
| `/api/media` | Image generation, video jobs, media library |
| `/api/skills` | Skills / Rules / MCP / SkillHub |
| `/api/workspaces` | Workspaces and files |
| `/api/notes` `/api/tasks` `/api/memories` `/api/automations` | Workbench |
| `/api/admin` | Admin console |
| `/v1` | OpenAI-compatible gateway (`sk-pika-` key auth) |

## Security notes

- Upstream channel keys are encrypted with AES-GCM; user API keys are stored only as hashes plus a prefix
- Payment callbacks verify signature and amount; fulfilment is idempotent
- Cloud workspaces only store and browse files; the desktop local workspace confines files and commands to the app data directory: direct execution accepts PATH program names only, shell mode is explicit, and both run with a confined cwd; git worktrees live under `.worktrees/`
