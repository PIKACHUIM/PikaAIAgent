# Pika AI

Pika AI 是一个可自托管的 AI 工作台：云端为 Cloudflare Worker + Web 控制台（用户态 + 管理后台），桌面与移动端为 Tauri 客户端（仅用户态）。支持多种上游接入方式、按额度计费、生图/视频、Skills/MCP、工作空间、Agent 团队与支付充值。

<p align="right"><a href="README.en.md">English</a></p>

## 功能

### 用户侧

- 对话：多会话、流式输出、模型切换、Markdown / 代码高亮
- 内置工具：联网搜索（`BRAVE_API_KEY`）、网页抓取、生图；与 MCP 工具共用工具调用循环，按权限分级执行
- 三种连接模式
  - 免登录：本地直连任意 OpenAI 兼容服务，自配 Base URL 与 Key
  - sub2api：登录 sub2api，拉取并切换 Key，按 Key 启停模型
  - Pika 云端：登录后同步云端模型与额度，统一走 `/v1` 网关计费
- 生图与视频：OpenAI 兼容生图、MiniMax / Grok 异步视频任务，任务进度由 Cron 推进
- 工作空间：上传文件、解压 zip、从 GitHub 归档导入、浏览与下载
- 本地工作区（桌面端）：在受限目录内浏览/编辑文件、执行 PATH 命令或显式 Shell 命令，并可为任务创建 git worktree；移动端与浏览器不可用
- Skills / Rules / MCP / SkillHub：启用的规则与技能注入 system prompt，MCP 工具参与对话
- 工作台：笔记、任务、记忆、自动化（Cron）
- Agent 团队：多角色拆解目标、并行执行、记录运行结果与费用
- 充值：套餐购买、自定义金额、兑换码、订单记录；管理员可手动确认到账
- 主题（浅色/深色/跟随系统）与中英文切换

### 管理侧

- 仪表盘统计、用户管理、余额调整、分组倍率
- 上游渠道 CRUD 与连通性测试、模型与价格 CRUD
- 套餐、兑换码、用量日志、站点设置
- 支付订单查看与手动确认；支持易支付（zpay）与 NowPayments 回调

## 技术栈

| 层 | 选型 |
| --- | --- |
| 前端 | React 19、React Router 7、Chakra UI v3、TanStack Query、zustand |
| 客户端 | Tauri 2（Windows / macOS / Linux / Android / iOS） |
| 后端 | Cloudflare Workers、Hono、REST + SSE |
| 数据 | Kysely 双驱动：D1（默认）/ PostgreSQL |
| 存储 | R2，或任意 S3 兼容对象存储（aws4fetch） |
| 鉴权 | JWT（短期 access + refresh），用户 API Key 仅存 SHA-256 |
| 计费 | 金额统一用「微元」整数（1 元 = 1,000,000） |

## 目录

```
packages/
  workers/    # Hono Worker：/api/*、/v1/*、Cron
  frontend/   # React Router SPA + Tauri 外壳
docs/         # 截图与说明
```

## 本地开发

要求：Node.js 22、pnpm 10、Rust（仅桌面端）、Wrangler 登录（仅部署）。

```bash
pnpm install
pnpm dev:workers     # http://127.0.0.1:8787
pnpm dev:frontend    # http://localhost:5173
```

首次启动 Worker 前应用本地迁移：

```bash
pnpm --filter workers db:migrate:local
```

注册的第一个用户（或 `ADMIN_EMAIL` 对应邮箱）会自动成为管理员。

### VS Code 调试

仓库内置 `.vscode/launch.json`、`.vscode/tasks.json`，装好依赖后按 `F5` 选择配置即可：

| 配置 | 作用 |
| --- | --- |
| `Worker: 启动并调试` | 起 `wrangler dev`（8787，inspector 9229）并附加断点，可调试 `packages/workers/src` 下的 TS |
| `Worker: 附加（已运行）` | 复用已经在跑的 `wrangler dev` |
| `前端: Chrome 调试（自动启动）` | 起 5173 并打开 Chrome，React 源码断点可用 |
| `前端: Node 调试（dev server）` | 调试 react-router 的 SSR 侧 |
| `桌面端: Tauri 调试（CodeLLDB）` | 需 CodeLLDB 扩展；先起 5173，再以 debug 版启动 `app.exe` |
| `桌面端: 附加 WebView2（9222）` | 配合任务 `tauri: dev (webview debug)` 调试客户端内嵌页面 |
| `全栈: Worker + 前端` | 一次启动 8787 与 5173，并同时附加 Worker 断点与 Chrome |

常用任务（`Ctrl+Shift+B` 或命令面板 `Tasks: Run Task`）：`dev: full stack`、`dev: workers (inspector)`、`dev: frontend`、`db: migrate local`、`typecheck`、`test`、`tauri: dev`。

Worker 断点依赖 `wrangler dev --inspector-port 9229` 暴露的 CDP 端口，改端口时要同步改 `launch.json`。`wrangler dev` 把 Worker 打包到 `.wrangler/tmp/dev-*/index.js` 并附带 sourcemap，断点请打在 `packages/workers/src` 的源码上。

### 客户端白屏排查

在 IDE 的沙箱终端（如 Agent 会话）里直接启动 `app.exe` 时，如果窗口纯白、且进程列表里没有 `msedgewebview2.exe --type=renderer`，通常是终端把未签名的注入 DLL 塞进 WebView2，被 Windows Code Integrity 拒绝。改用系统启动器打开即可绕开注入：

```powershell
powershell -File scripts/start-client.ps1
```

脚本通过 `explorer.exe` 启动 `packages/frontend/src-tauri/target/release/app.exe`，与从开始菜单双击等价。

### 环境变量

在 `packages/workers/.dev.vars`（本地）或 `wrangler secret put`（线上）配置：

| 变量 | 说明 |
| --- | --- |
| `JWT_SECRET` | 必填，JWT 签名密钥 |
| `ENCRYPTION_KEY` | 建议填写，64 位 hex，用于加密上游渠道 Key |
| `ADMIN_EMAIL` | 可选，首个管理员邮箱 |
| `CORS_ORIGINS` | 可选，逗号分隔的允许来源 |
| `STORAGE_DRIVER` | `d1`（默认）或 `postgres` |
| `DATABASE_URL` | PostgreSQL 直连串（`STORAGE_DRIVER=postgres` 时） |
| `STORAGE_BACKEND` | `r2`（默认）或 `s3` |
| `S3_ENDPOINT` / `S3_REGION` / `S3_BUCKET` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` / `S3_PUBLIC_URL` | S3 兼容存储配置 |
| `PAYMENT_PUBLIC_URL` | 支付回调使用的公网地址 |
| `ZPAY_PID` / `ZPAY_KEY` / `ZPAY_GATEWAY` | 易支付商户配置，网关默认 `https://zpayz.cn/submit.php` |
| `NOWPAYMENTS_API_KEY` / `NOWPAYMENTS_IPN_SECRET` | NowPayments 配置 |
| `MAIL_FROM` | 验证码发件人，默认 `noreply@52pika.com`（见 `wrangler.jsonc` 的 `vars`） |
| `PLUNK_API_KEY` | 可选，Cloudflare Email Service 不可用时的第三方发信兜底 |
| `BRAVE_API_KEY` | 联网搜索 |
| `BROWSER_URL` | 可选，外部浏览器渲染服务 |

## 测试与类型检查

```bash
pnpm typecheck   # workers + frontend
pnpm test        # vitest：计费、加密、MD5、易支付签名、连接模式与 SSE 解析
```

## 部署

1. 构建前端：`pnpm build:frontend`
2. 应用远端迁移：`pnpm --filter workers db:migrate:remote`
3. 配置 secrets：`cd packages/workers && npx wrangler secret put JWT_SECRET`（其余变量同理）
4. 部署：`pnpm --filter workers deploy`
5. 冒烟：`bash scripts/smoke-prod.sh https://<你的域名>`

`packages/workers/wrangler.jsonc` 中的 `database_id` 需填入真实 D1 数据库 ID（占位值会导致部署失败）。
`/api/*` 与 `/v1/*` 由 Worker 处理，其余路径回退到静态资源。

上线前检查：

- 邮箱验证码优先使用 Cloudflare Email Service 的 `send_email` 绑定（`EMAIL`），其次 `PLUNK_API_KEY`；两者都未配置时验证码只打印到 Worker 日志（`npx wrangler tail`），正式用户无法完成注册。
  当前 `52pika.com` 已开通 Email Sending，`wrangler.jsonc` 中已声明绑定与发件人，无需第三方 API Key：

  ```jsonc
  "vars": { "MAIL_FROM": "noreply@52pika.com" },
  "send_email": [{ "name": "EMAIL", "allowed_sender_addresses": ["noreply@52pika.com"] }]
  ```

  换域名时的步骤：`cd packages/workers && npx wrangler email sending enable <domain>`（自动写入 SPF/DKIM/MX），把 `MAIL_FROM` 与 `allowed_sender_addresses` 改成新域名后重新部署；用 `npx wrangler email sending settings <domain>` 确认 `Enabled: true`、`DKIM selector: cf-bounce`。
  已验证：生产环境注册接口发出的验证码邮件携带 `d=52pika.com` DKIM 签名，`dkim=pass`、`dmarc=pass`，验证码可直接用于 `/api/auth/verify` 完成注册。
- 首个注册用户自动成为管理员；之后可用 `ADMIN_EMAIL` 指定管理员邮箱。
- 首次登录后到「管理后台 → 渠道 / 模型」添加上游渠道与模型，否则对话与生成无可用模型。
- `workers.dev` 域名在部分网络下不可直连，建议绑定自有域名的 Custom Domain（需 DNS 编辑权限）。
- `/api/health` 会探测 D1，返回 `db":"ok"` 才代表数据库连通。

## 客户端打包

```bash
cd packages/frontend
pnpm tauri build          # 当前平台
pnpm tauri android build  # Android（需 Android SDK/NDK）
pnpm tauri ios build      # iOS（需 Xcode 与签名）
```

iOS 构建要求 `@tauri-apps/cli` ≥ 2.5.0：2.3.x 生成的 Xcode 工程把模拟器架构写成 `arm64-sim`，在 Xcode 16.3+ 会报 `clang: error: version '-sim' in target triple ... is invalid`。若旧工程已生成，删除 `src-tauri/gen/apple` 后重新执行 `pnpm tauri ios init`。

Android 本机构建所需环境（已按此版本验证通过）：JDK 21、Android SDK `platforms;android-34` + `build-tools;34.0.0`、`ndk;27.0.12077973`。

```bash
export JAVA_HOME=/path/to/jdk-21
export ANDROID_HOME=/path/to/android-sdk
export NDK_HOME="$ANDROID_HOME/ndk/27.0.12077973"
cd packages/frontend && pnpm tauri android build --apk
```

产物在 `src-tauri/gen/android/app/build/outputs/apk/universal/release/`。没有 `src-tauri/gen/android/keystore.properties` 时，release 变体回落到 debug 签名，生成的 APK 可直接安装；上架应用商店请在该目录创建 `keystore.properties`（已被 gitignore）指向自有 keystore，字段为 `storeFile` / `storePassword` / `keyAlias` / `keyPassword`。

Windows 上 `tauri android build` 需要「开发者模式」才能建立符号链接。未开启开发者模式时，可先手动编译四个 ABI 并打包：

```bash
cd packages/frontend/src-tauri
# 每个 ABI 设置对应 LINKER/CC/AR 后执行，例如 arm64：
#   CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER=$NDK_HOME/toolchains/llvm/prebuilt/windows-x86_64/bin/aarch64-linux-android24-clang.cmd
cargo build --release --target aarch64-linux-android
cp target/aarch64-linux-android/release/libapp_lib.so gen/android/app/src/main/jniLibs/arm64-v8a/
cd gen/android && ./gradlew :app:assembleUniversalRelease \
  -x :app:rustBuildUniversalRelease -x :app:rustBuildArm64Release \
  -x :app:rustBuildArmRelease -x :app:rustBuildX86Release -x :app:rustBuildX86_64Release
```

编译 Rust 时需要 `WRY_ANDROID_PACKAGE=com.pika.ai`、`WRY_ANDROID_LIBRARY=app_lib`、`TAURI_ANDROID_PROJECT_PATH=<绝对路径>/src-tauri/gen/android`。

GitHub Actions：

- `.github/workflows/ci.yml`：类型检查、单元测试与前端构建
- `.github/workflows/release.yml`：打 `v*` 标签后构建 macOS（arm64/x64）、Linux、Windows 安装包，用 `gh release upload` 把安装包挂到草稿 Release（不再依赖 `tauri-action`）。macOS 两个矩阵项都跑在 `macos-15-intel` 上：本仓库所用账号无法供给 arm64 托管 runner（`macos-14`/`macos-15` 会以 `The configuration 'macos-14-arm64-us-default' is not supported` 直接取消），Intel 机器上交叉编译 arm64 目标正常
- `.github/workflows/android.yml` / `ios.yml`：手动触发；Android 工作流会自行下载 SDK 34、build-tools 34.0.0 与 NDK 27 并产出 APK（`ANDROID_HOME` 与 `ANDROID_SDK_ROOT` 必须指向同一目录，否则 Gradle 直接报错）。iOS 工作流跑在 `macos-15-intel`、选用 26 之前的 Xcode，用 `--target x86_64` 产出未签名的模拟器 `.app`：Tauri CLI 2.5 的 `xcode-script` 在 Intel 主机上只会编译 `x86_64-apple-ios` 静态库，而 xcodegen 生成的工程默认 `ARCHS = (arm64, x86_64)`，arm64 那半边必然 `ld: library 'app' not found`；工作流因此在 `ios init` 之后把 `ARCHS` 收敛为 `(x86_64)` 再构建（产物是 x86_64 模拟器包，Apple Silicon 上走 Rosetta 模拟器）。`arm64-sim` 目标在 Xcode 26 会报 `invalid target triple`；装真机需 Apple 签名证书
- `.github/workflows/deploy.yml`：手动触发，校验 D1 绑定、构建前端、执行远端迁移、部署 Worker 并跑 `scripts/smoke-prod.sh`（需配置 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`，可选 `PROD_URL`；缺少凭据时会在「Check Cloudflare credentials」步骤直接报错）

本地构建产物统一归档到仓库根目录 `dist/`（已被 gitignore）：`pika-ai-windows-<ver>-setup.exe`、`pika-ai-windows-<ver>.msi`、`pika-ai-windows-<ver>-portable.exe`、`pika-ai-android-<ver>.apk`、`pika-ai-macos-<ver>-arm64.dmg`、`pika-ai-macos-<ver>-x64.dmg`、`pika-ai-ios-<ver>-simulator.zip`。iOS 产物需要 macOS runner 与 Xcode，本地无法交叉编译。

## 主要 API

| 前缀 | 说明 |
| --- | --- |
| `/api/auth` | 注册、邮箱验证码、密码/验证码登录、刷新、扫码登录 |
| `/api/user` | 资料、余额、用量、订阅、兑换、模型、API Key |
| `/api/chat` | 会话 CRUD 与 SSE 流式对话（含 MCP 工具循环） |
| `/api/agents` | Agent 团队 CRUD、运行、运行记录 |
| `/api/payments` | 套餐、下单、订单、易支付/NowPayments 回调、管理员确认 |
| `/api/media` | 生图、视频任务、媒体库 |
| `/api/skills` | Skills / Rules / MCP / SkillHub |
| `/api/workspaces` | 工作空间与文件 |
| `/api/notes` `/api/tasks` `/api/memories` `/api/automations` | 工作台 |
| `/api/admin` | 管理后台 |
| `/v1` | OpenAI 兼容网关（`sk-pika-` Key 鉴权） |

## 安全说明

- 上游渠道 Key 使用 AES-GCM 加密存储；用户 API Key 只存哈希与前缀
- 支付回调校验签名与金额，订单发放幂等
- 云端工作空间只做文件存储与浏览；桌面端本地工作区把文件与命令限制在应用数据目录内：普通执行只接受 PATH 程序名，Shell 模式需用户显式输入，两者工作目录均被约束，git worktree 创建在 `.worktrees/` 下
