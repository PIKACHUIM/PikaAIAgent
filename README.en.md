<div align="center">
  <img src="./assets/branding/sahayi-logo.svg" width="112" height="112" alt="Sahayi" />

  <h1>Sahayi</h1>

  <p><em>A self-hosted AI workspace for chat, generation, agents and billing</em></p>

  <p>
    <img src="https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
    <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white" alt="React 19" />
    <img src="https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/deploy-self--hosted-6353F5" alt="Self-hosted" />
  </p>

  <p>
    <a href="#introduction">Introduction</a> ·
    <a href="#features">Features</a> ·
    <a href="#workflow">Workflow</a> ·
    <a href="#quick-start">Quick start</a> ·
    <a href="#billing-and-gateway">Billing</a> ·
    <a href="#deploy">Deploy</a> ·
    <a href="#notes">Notes</a> ·
    <a href="./README.md">中文</a>
  </p>
</div>

## Introduction

Sahayi is a self-hostable AI workspace. The cloud side is a Hono service on Cloudflare Workers plus a React console, with the user surface and the admin console on the same origin. Tauri 2 packages the client for Windows, macOS, Linux, Android and iOS, exposing the user surface only.

Everything you would reach for on a daily basis lives behind one entry point:

- **Chat and tools** — multiple conversations, streaming output, model switching, plus web search, page fetching and image generation sharing one tool loop with MCP.
- **Generation and assets** — OpenAI-compatible image generation, MiniMax / Grok async video jobs, and workspaces that accept uploads, zips and GitHub archives.
- **Teams and automation** — agent teams, Skills / Rules, notes, tasks, memories and Cron automations.
- **Accounts and billing** — email-code sign-in, micro-unit billing, an OpenAI-compatible `/v1` gateway, plans, redeem codes, zpay and NowPayments.

Upstreams can be connected in three independent ways:

- **Guest** — talk to any OpenAI-compatible endpoint directly with your own base URL and key.
- **sub2api** — sign in to sub2api, list and switch keys, toggle models per key.
- **Sahayi Cloud** — sign in to sync cloud models and credits; every request is metered through `/v1`.

> Self-hosting means the database, object storage, upstream channels and payment account are yours to prepare. The repo ships the implementation and deployment path, not model credits.

## Features

| Module | Capability |
| --- | --- |
| **Chat** | Multiple conversations, streaming output, model switching, Markdown and code highlighting |
| **Built-in tools** | Web search (`BRAVE_API_KEY`), page fetching and image generation; shares its tool loop with MCP and runs under permission tiers |
| **Connection modes** | Guest direct connect, sub2api key switching, Sahayi Cloud credits — all on the same chat UI |
| **Image and video** | OpenAI-compatible image generation and MiniMax / Grok async video jobs advanced by Cron |
| **Workspaces** | Upload files, extract zips, import GitHub archives, browse and download |
| **Local workspace** | Desktop only: browse/edit files, run PATH commands or explicit shell commands and create per-task git worktrees inside a confined directory |
| **Skills / MCP** | Skills, Rules, MCP and SkillHub; enabled content is injected into the system prompt and MCP tools join the chat |
| **Workbench** | Notes, tasks, memories and Cron automations |
| **Agent teams** | Multi-role goal decomposition, batched parallel execution, plan preview, async progress and cancellation, run history and cost |
| **Billing** | Plans, custom top-up, redeem codes, order history; admins can confirm payments manually |
| **Admin console** | Dashboard, users and balances, group multipliers, channels and models, plans and codes, usage logs, site settings, payment orders |

<details>
<summary><strong>How the pieces fit together</strong> (click to expand)</summary>

- Money is stored as integer micro-units, 1 CNY = 1,000,000, and converted only for display — no floating point drift.
- Charges consume subscription quota first and balance second, writing both a usage log and a ledger entry; payment callbacks fulfil orders idempotently.
- Upstream channel keys are encrypted with AES-GCM; user API keys are stored as SHA-256 plus the `sk-sahayi-` prefix, with the plaintext shown once at creation.
- Built-in tools and MCP tools run through the same loop; permission tiers decide which tools a conversation may use.
- Enabled Rules / Skills are injected into the system prompt and stop applying on the next turn once disabled.
- Video jobs are asynchronous: the row is created first, then Cron advances the state every 6 hours.
- The desktop local workspace confines files and commands to the app data directory: direct execution accepts PATH program names only, shell mode must be typed explicitly, and git worktrees live under `.worktrees/`.

</details>

## Workflow

1. **Deploy the cloud side** — prepare D1 (or PostgreSQL) and R2 (or S3), set secrets, run migrations and deploy the Worker.
2. **Create the admin** — register the first account, or pin the address with `ADMIN_EMAIL`; it becomes an admin automatically.
3. **Configure upstreams** — add channels under “Admin → Channels / Models”, test connectivity and set pricing and capabilities.
4. **Connect a client** — pick guest, sub2api or Sahayi Cloud; desktop can additionally open the local workspace.
5. **Use it** — chat, image and video generation, agent teams, workspaces and the workbench.
6. **Operate** — plans and redeem codes, order confirmation, usage and balance review.

## Quick start

### Build from source

Requirements: Node.js 22, pnpm 10, Rust (desktop only) and a Wrangler login (deploy only).

```bash
git clone https://github.com/PIKACHUIM/Sahayi.git
cd Sahayi
pnpm install

pnpm --filter workers db:migrate:local
pnpm dev:workers     # http://127.0.0.1:8787
pnpm dev:frontend    # http://localhost:5173
```

Run `dev:workers` and `dev:frontend` in separate terminals; the root `pnpm dev` starts both with `&` and only works under bash.

The first registered user (or the `ADMIN_EMAIL` address) becomes an admin.

### Debugging in VS Code

`.vscode/launch.json` and `.vscode/tasks.json` ship with the repo; press `F5` and pick a configuration.

<details>
<summary><strong>Configurations and tasks</strong></summary>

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

</details>

### First run

1. Add an upstream and models under “Admin → Channels / Models”; without them chat and generation have nothing to call.
2. Set prices and group multipliers; create a plan or redeem code if you want top-ups.
3. Connect the client through guest, sub2api or Sahayi Cloud.
4. Confirm the selected models advertise image or video capability before using generation.

## Billing and gateway

- Amounts are integers in micro-CNY, 1 CNY = 1,000,000.
- Users are billed through their group multiplier; admins are fixed at 1.0. A request is rejected when both balance and subscription quota are empty.
- `/v1` is the OpenAI-compatible gateway, authenticated with a user key prefixed `sk-sahayi-`. It serves `/v1/models`, `/v1/chat/completions`, `/v1/images/generations` and `/v1/videos/generations`.
- Failed upstream calls fail over across channels; billing and the usage log only happen after success.

```bash
curl https://<your-domain>/v1/chat/completions \
  -H "Authorization: Bearer sk-sahayi-..." \
  -H "Content-Type: application/json" \
  -d '{"model":"<model-name>","messages":[{"role":"user","content":"hello"}],"stream":true}'
```

## Environment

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
2. Apply remote migrations: `pnpm --filter workers db:migrate:remote` (`pnpm --filter workers db:migrate:pg` for PostgreSQL)
3. Set secrets: `cd packages/workers && npx wrangler secret put JWT_SECRET` (repeat for the rest)
4. Deploy: `pnpm --filter workers deploy`
5. Visit `/setup` to create the first admin (the login page redirects there while the database has no users; set `SETUP_TOKEN` to require a token)
6. Smoke test: `bash scripts/smoke-prod.sh https://<your-domain>`

The `database_id` in `packages/workers/wrangler.jsonc` must point at your own D1 database (`npx wrangler d1 create sahayi`); the Worker is named `sahayi`. `/api/*` and `/v1/*` are served by the Worker, everything else falls back to the frontend assets. The “server address” field on the login and setup pages accepts any Sahayi cloud URL and is persisted in localStorage.

<details>
<summary><strong>Before going live</strong> (click to expand)</summary>

- **Email** — verification codes prefer the Cloudflare Email Service `send_email` binding (`EMAIL`) and fall back to `PLUNK_API_KEY`; with neither configured the codes are only printed to Worker logs (`npx wrangler tail`) and real users cannot sign up.
- **Admin** — with an empty database, visit `/setup` to create the first admin (no email code required; optionally protect it with `SETUP_TOKEN`). Afterwards `ADMIN_EMAIL` can pin the admin address; regular sign-ups still need email verification.
- **Models** — add an upstream channel and models in “Admin → Channels / Models” before chatting or generating media.
- **Domain** — `workers.dev` is unreachable on some networks; bind a Custom Domain on your own zone (needs DNS edit permission).
- **Health** — `/api/health` probes D1 and only reports `"db":"ok"` when the database is reachable.

</details>

<details>
<summary><strong>Cloudflare Email Sending setup</strong></summary>

`52pika.com` already has Email Sending enabled, and `wrangler.jsonc` declares both the binding and the sender, so no third-party API key is needed:

```jsonc
"vars": { "MAIL_FROM": "noreply@52pika.com" },
"send_email": [{ "name": "EMAIL", "allowed_sender_addresses": ["noreply@52pika.com"] }]
```

For a new domain: `cd packages/workers && npx wrangler email sending enable <domain>` (it writes SPF/DKIM/MX), update `MAIL_FROM` plus `allowed_sender_addresses`, redeploy, then confirm `Enabled: true` and `DKIM selector: cf-bounce` via `npx wrangler email sending settings <domain>`.

Verified in production: the code mail sent by the signup endpoint carries a `d=52pika.com` DKIM signature (`dkim=pass`, `dmarc=pass`) and the received code completes `/api/auth/verify`.

</details>

## Packaging

```bash
cd packages/frontend
pnpm tauri build          # current platform
pnpm tauri android build  # Android (requires SDK/NDK)
pnpm tauri ios build      # iOS (requires Xcode and signing)
```

The desktop app has no same-origin backend, so it falls back to the built-in API base `https://aiwork.524228.xyz`; override it with `VITE_API_URL` at build time (or the `VITE_API_URL` repository variable). The sign-in page can also point at any Sahayi cloud temporarily.

<details>
<summary><strong>Platform requirements and CI</strong> (click to expand)</summary>

**iOS** requires `@tauri-apps/cli` >= 2.5.0. 2.3.x generated an Xcode project with the `arm64-sim` architecture, which fails on Xcode 16.3+ with `clang: error: version '-sim' in target triple ... is invalid`. Delete `src-tauri/gen/apple` and re-run `pnpm tauri ios init` if an old project exists.

**Android** was verified with JDK 21, Android SDK `platforms;android-34` + `build-tools;34.0.0` and `ndk;27.0.12077973`:

```bash
export JAVA_HOME=/path/to/jdk-21
export ANDROID_HOME=/path/to/android-sdk
export NDK_HOME="$ANDROID_HOME/ndk/27.0.12077973"
cd packages/frontend && pnpm tauri android build --apk
```

The APK lands in `src-tauri/gen/android/app/build/outputs/apk/universal/release/`. Without `src-tauri/gen/android/keystore.properties`, the release variant falls back to the debug key so the APK is installable; for store releases create that file (gitignored) with `storeFile` / `storePassword` / `keyAlias` / `keyPassword`.

On Windows, `tauri android build` needs Developer Mode for symlinks. Without it, build each ABI manually (setting `CARGO_TARGET_<ABI>_LINKER`, `CC_<abi>`, `AR_<abi>`, `WRY_ANDROID_PACKAGE=com.sahayi.app`, `WRY_ANDROID_LIBRARY=app_lib`, `TAURI_ANDROID_PROJECT_PATH=<abs>/src-tauri/gen/android`), copy `libapp_lib.so` into `gen/android/app/src/main/jniLibs/<abi>/`, then run `./gradlew :app:assembleUniversalRelease` with the `rustBuild*Release` tasks excluded.

**GitHub Actions**:

- `.github/workflows/ci.yml` — typecheck, unit tests and a frontend build
- `.github/workflows/release.yml` — on `v*` tags, build macOS (arm64/x64), Linux and Windows bundles and attach them to a draft release with `gh release upload`. Both macOS entries run on `macos-15-intel`: this account cannot be provisioned arm64 hosted runners (`macos-14` / `macos-15` are cancelled with `The configuration 'macos-14-arm64-us-default' is not supported`), while cross-compiling the arm64 target on an Intel host works
- `.github/workflows/android.yml` / `ios.yml` — manual. The Android job installs SDK 34, build-tools 34.0.0 and NDK 27 itself and produces an APK (`ANDROID_HOME` and `ANDROID_SDK_ROOT` must point at the same directory). The iOS job runs on `macos-15-intel` with a pre-26 Xcode and `--target x86_64` to produce an unsigned simulator `.app`: on Intel hosts Tauri CLI 2.5's `xcode-script` only compiles the `x86_64-apple-ios` static library, while the xcodegen project defaults to `ARCHS = (arm64, x86_64)`, so the arm64 slice always fails with `ld: library 'app' not found`; the workflow therefore pins `ARCHS` to `(x86_64)` after `ios init`
- `.github/workflows/deploy.yml` — manual; verifies the D1 binding, builds the frontend, applies remote migrations, deploys the Worker and runs `scripts/smoke-prod.sh` (requires `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, optional `PROD_URL`)

Archive local artifacts in the repo-root `dist/` folder (gitignored): `sahayi-windows-<ver>-setup.exe`, `sahayi-windows-<ver>.msi`, `sahayi-windows-<ver>-portable.exe`, `sahayi-android-<ver>.apk`, `sahayi-macos-<ver>-arm64.dmg`, `sahayi-macos-<ver>-x64.dmg`, `sahayi-ios-<ver>-simulator.zip`.

</details>

## Layout

```text
packages/
├─ workers/             Hono Worker: /api/*, /v1/*, Durable Object relay, Cron and migrations
│  ├─ src/routes/       auth, chat, agents, media, payments, gateway, remote devices, admin
│  ├─ src/services/     billing, upstream, tool loop, MCP, media jobs, agent runs, remote relay
│  └─ migrations/       D1 / PostgreSQL migrations
├─ frontend/            React 19 console and Tauri 2 client
│  ├─ app/routes/       chat, device workbench, agents, media, skills, workbench, admin
│  ├─ app/components/   remote files/chat/config, chat and shared UI components
│  └─ src-tauri/        Tauri shell, icons and mobile projects
├─ golang/              Go node, self-hosted center and relay
│  ├─ cmd/sahayi-node/    device node: Herdr/Ovis terminals, workspace config, runtime chat
│  ├─ cmd/sahayi-server/  self-hosted center: auth, billing, gateway, device config
│  ├─ cmd/sahayi-relay/   standalone WebSocket relay
│  └─ internal/relay/   relay core logic
├─ protocol/            remote workbench OpenAPI and event protocol
└─ nodejs/              reserved Node.js backend directory (not implemented yet)
assets/branding/        Brand assets (SVG / PNG)
docs/                   Screenshots
scripts/                Smoke, performance and client launcher scripts
.github/workflows/      CI (including real Herdr/Ovis checks), release and deploy
```

## API map

| Prefix | Purpose |
| --- | --- |
| `/api/auth` | Signup, email codes, password/code sign-in, refresh, QR login |
| `/api/user` | Profile, balance, usage, subscriptions, redeem, models, API keys |
| `/api/chat` | Conversation CRUD and SSE chat (with MCP tool loop) |
| `/api/agents` | Agent team CRUD, plan preview, sync/async runs, cancellation, run history |
| `/api/remote/v1` | Device pairing, remote workbench and relay connection tickets |
| `/api/payments` | Plans, orders, zpay/NowPayments callbacks, admin confirmation |
| `/api/media` | Image generation, video jobs, media library |
| `/api/skills` | Skills / Rules / MCP / SkillHub |
| `/api/workspaces` | Workspaces and files |
| `/api/notes` `/api/tasks` `/api/memories` `/api/automations` | Workbench |
| `/api/admin` | Admin console |
| `/v1` | OpenAI-compatible gateway (`sk-sahayi-` key auth) |

## Notes

<details>
<summary>Click to expand</summary>

- **Permissions** — the admin console, channels and payment actions are admin-only; the desktop local workspace needs access to the app data directory.
- **Email** — without Email Sending or `PLUNK_API_KEY`, verification codes only appear in Worker logs and signup stalls.
- **Models** — channels and models must be configured manually; retire a model in the console when the upstream drops it, otherwise the gateway returns upstream errors.
- **Domain** — `workers.dev` is not directly reachable on some networks; use a Custom Domain in production.
- **Blank desktop window** — launching `app.exe` from a sandboxed IDE terminal (for example an agent session) can produce a plain white window with no `msedgewebview2.exe --type=renderer` process: the terminal injects an unsigned DLL into the WebView2 process and Windows Code Integrity blocks it. Start the app through the system launcher instead:

  ```powershell
  powershell -File scripts/start-client.ps1
  ```

  The script starts `packages/frontend/src-tauri/target/release/app.exe` through `explorer.exe`, equivalent to double-clicking it in the Start menu.
- **Platform coverage** — Windows is the most thoroughly validated desktop target; macOS / Linux builds, icons and system integration are not fully verified on hardware. iOS artifacts need a macOS runner with Xcode and cannot be cross-compiled locally.
- **Billing** — top-ups and orders are authoritative in the database; reconcile against the payment provider before confirming an order manually.

</details>

## Security notes

- Upstream channel keys are encrypted with AES-GCM; user API keys are stored only as hashes plus a prefix.
- Payment callbacks verify signature and amount; fulfilment is idempotent.
- Cloud workspaces only store and browse files; the desktop local workspace confines files and commands to the app data directory: direct execution accepts PATH program names only, shell mode is explicit, both run with a confined cwd, and git worktrees live under `.worktrees/`.
- Guest mode keeps the base URL and key locally and never uploads them; Sahayi Cloud requests are metered through `/v1`.

## Related projects

- [Cloudflare Workers](https://developers.cloudflare.com/workers/) — runtime, D1, R2 and Cron
- [Hono](https://hono.dev/) — HTTP framework on Workers
- [Tauri](https://tauri.app/) — desktop and mobile shell
- [React Router](https://reactrouter.com/) — routing and SSR build
- [Chakra UI](https://chakra-ui.com/) — components and theming
- [Kysely](https://kysely.dev/) — typed queries for D1 and PostgreSQL
