<div align="center">
  <img src="./assets/branding/sahayi-logo.svg" width="112" height="112" alt="Sahayi" />

  <h1>Sahayi</h1>

  <p><em>可自托管的 AI 工作台：对话、生成、Agent 与计费一体化</em></p>

  <p>
    <img src="https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white" alt="Cloudflare Workers" />
    <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white" alt="React 19" />
    <img src="https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri&logoColor=white" alt="Tauri 2" />
    <img src="https://img.shields.io/badge/deploy-self--hosted-6353F5" alt="Self-hosted" />
  </p>

  <p>
    <a href="#项目简介">项目简介</a> ·
    <a href="#功能一览">功能</a> ·
    <a href="#工作流">工作流</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#计费与网关">计费与网关</a> ·
    <a href="#部署">部署</a> ·
    <a href="#注意事项">注意事项</a> ·
    <a href="./README.en.md">English</a>
  </p>
</div>

## 项目简介

Sahayi 是一个可自托管的 AI 工作台。云端是一个跑在 Cloudflare Workers 上的 Hono 服务加 React 控制台，用户端与管理后台共用同一个站点；客户端用 Tauri 2 打包到 Windows、macOS、Linux、Android 与 iOS，只开放用户态。

它把日常会用到的 AI 能力收在同一个入口：

- **对话与工具**：多会话流式对话、模型切换，内置联网搜索、网页抓取与生图，并与 MCP 工具共用一套调用循环；
- **生成与素材**：OpenAI 兼容生图、MiniMax / Grok 异步视频，以及可上传、解压、从 GitHub 归档导入的工作空间；
- **团队与自动化**：Agent 团队、Skills / Rules、笔记 / 任务 / 记忆 / Cron 自动化；
- **账号与计费**：邮箱验证码登录、微元计费、`/v1` OpenAI 兼容网关、套餐 / 兑换码 / 易支付 / NowPayments。

上游接入有三种方式，互相独立：

- **免登录**：本地直连任意 OpenAI 兼容服务，自填 Base URL 与 Key；
- **sub2api**：登录 sub2api，拉取并切换 Key，按 Key 启停模型；
- **Sahayi 云端**：登录后同步云端模型与额度，统一走 `/v1` 网关计费。

> 自托管意味着数据库、对象存储、上游渠道与收款账号都由你自己准备。仓库提供完整实现与部署流程，不附带任何模型额度。

## 功能一览

| 模块 | 能力 |
| --- | --- |
| **对话** | 多会话、流式输出、模型切换、Markdown 与代码高亮 |
| **内置工具** | 联网搜索（`BRAVE_API_KEY`）、网页抓取、生图；与 MCP 工具共用调用循环，按权限分级执行 |
| **接入方式** | 免登录直连、sub2api Key 切换、Sahayi 云端额度，共用同一套对话界面 |
| **生图与视频** | OpenAI 兼容生图、MiniMax / Grok 异步视频任务，进度由 Cron 推进 |
| **工作空间** | 上传文件、解压 zip、从 GitHub 归档导入、浏览与下载 |
| **本地工作区** | 桌面端在受限目录内浏览/编辑文件、执行 PATH 命令或显式 Shell 命令，可为任务创建 git worktree；移动端与浏览器不可用 |
| **Skills / MCP** | Skills、Rules、MCP 与 SkillHub；启用内容注入 system prompt，MCP 工具参与对话 |
| **工作台** | 笔记、任务、记忆、自动化（Cron） |
| **Agent 团队** | 多角色拆解目标、分批并行执行、计划预览、异步进度与取消、记录运行结果与费用 |
| **充值** | 套餐、自定义金额、兑换码、订单记录；管理员可手动确认到账 |
| **管理后台** | 仪表盘、用户与余额、分组倍率、渠道与模型、套餐 / 兑换码、用量日志、站点设置、支付订单 |

<details>
<summary><strong>几个耦合规则</strong>（点击展开）</summary>

- 金额一律用「微元」整数存储，1 元 = 1,000,000，只在展示时换算，避免浮点误差。
- 扣费先消耗订阅额度、再扣余额，同时写用量日志与账本；支付回调按订单幂等发放。
- 上游渠道 Key 用 AES-GCM 加密；用户 API Key 只保存 SHA-256 与 `sk-sahayi-` 前缀，明文只在创建时出现一次。
- 内置工具与 MCP 工具走同一条工具调用循环，权限分级决定当前会话可用的工具。
- 启用的 Rules / Skills 会注入 system prompt，关闭后下一轮请求立即失效。
- 视频任务是异步的：先落库，再由 Cron（每 6 小时）推进状态。
- 桌面端本地工作区把文件与命令限制在应用数据目录内：普通执行只接受 PATH 程序名，Shell 模式需显式输入，git worktree 建在 `.worktrees/` 下。

</details>

## 工作流

1. **部署云端**：准备 D1（或 PostgreSQL）与 R2（或 S3），配置 secrets，执行迁移并部署 Worker。
2. **建立管理员**：注册第一个账号，或用 `ADMIN_EMAIL` 指定邮箱，它会自动获得管理员权限。
3. **配置上游**：在「管理后台 → 渠道 / 模型」添加上游、测试连通性、设置价格与能力。
4. **接入客户端**：按需选择免登录、sub2api 或 Sahayi 云端；桌面端可再打开本地工作区。
5. **日常使用**：对话、生图与视频、Agent 团队、工作空间与工作台。
6. **运营**：套餐与兑换码、订单确认、用量与余额核对。

## 快速开始

### 源码构建

要求：Node.js 22、pnpm 10、Rust（仅桌面端）、Wrangler 账号（仅部署）。

```bash
git clone https://github.com/PIKACHUIM/Sahayi.git
cd Sahayi
pnpm install

pnpm --filter workers db:migrate:local
pnpm dev:workers     # http://127.0.0.1:8787
pnpm dev:frontend    # http://localhost:5173
```

`dev:workers` 与 `dev:frontend` 各开一个终端；根目录的 `pnpm dev` 用 `&` 并行启动，只在 bash 下可用。

注册的第一个用户（或 `ADMIN_EMAIL` 对应邮箱）会自动成为管理员。

### 调试（VS Code）

仓库内置 `.vscode/launch.json`、`.vscode/tasks.json`，装好依赖后按 `F5` 选择配置即可。

<details>
<summary><strong>可用配置与任务</strong></summary>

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

</details>

### 首次使用

1. 进「管理后台 → 渠道 / 模型」添加上游与模型，否则对话与生成没有可用模型。
2. 设置价格与分组倍率；需要充值则先建套餐或生成兑换码。
3. 客户端按免登录、sub2api 或 Sahayi 云端接入。
4. 生图与视频要确认所选模型具备对应能力。

## 计费与网关

- 金额以「微元」整数存储，1 元 = 1,000,000。
- 用户按分组倍率计价，管理员固定 1.0；余额与订阅额度都为空时会拒绝请求。
- `/v1` 是 OpenAI 兼容网关，用 `sk-sahayi-` 开头的用户 Key 鉴权，支持 `/v1/models`、`/v1/chat/completions`、`/v1/images/generations` 与 `/v1/videos/generations`。
- 上游调用失败会按渠道做故障转移，成功后才扣费并写用量日志。

```bash
curl https://<你的域名>/v1/chat/completions \
  -H "Authorization: Bearer sk-sahayi-..." \
  -H "Content-Type: application/json" \
  -d '{"model":"<模型名>","messages":[{"role":"user","content":"hello"}],"stream":true}'
```

## 环境变量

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
2. 应用远端迁移：`pnpm --filter workers db:migrate:remote`（PostgreSQL 用 `pnpm --filter workers db:migrate:pg`）
3. 配置 secrets：`cd packages/workers && npx wrangler secret put JWT_SECRET`（其余变量同理）
4. 部署：`pnpm --filter workers deploy`
5. 首次访问 `/setup` 初始化管理员（数据库无用户时登录页会自动跳转；配置 `SETUP_TOKEN` 后需填写初始化令牌）
6. 冒烟：`bash scripts/smoke-prod.sh https://<你的域名>`

`packages/workers/wrangler.jsonc` 里的 `database_id` 必须指向你自己的 D1 库（创建方式：`npx wrangler d1 create sahayi`），Worker 名称为 `sahayi`。`/api/*` 与 `/v1/*` 由 Worker 处理，其余路径回退到前端静态资源。登录页与初始化页的「服务器地址」可改为任意 Sahayi 云端，选择会写入浏览器 localStorage。

<details>
<summary><strong>上线前检查</strong>（点击展开）</summary>

- **发信**：验证码优先走 Cloudflare Email Service 的 `send_email` 绑定（`EMAIL`），其次 `PLUNK_API_KEY`；两者都没有时验证码只打印到 Worker 日志（`npx wrangler tail`），正式用户无法完成注册。
- **管理员**：数据库为空时访问 `/setup` 创建首个管理员（无需邮箱验证码，可用 `SETUP_TOKEN` 保护）；之后可用 `ADMIN_EMAIL` 指定管理员邮箱，普通注册仍需邮箱验证。
- **模型**：首次登录后到「管理后台 → 渠道 / 模型」添加上游渠道与模型，否则对话与生成无可用模型。
- **域名**：`workers.dev` 域名在部分网络下不可直连，建议绑定自有域名的 Custom Domain（需 DNS 编辑权限）。
- **健康检查**：`/api/health` 会探测 D1，返回 `"db":"ok"` 才代表数据库连通。

</details>

<details>
<summary><strong>Cloudflare Email Sending 配置</strong></summary>

当前 `52pika.com` 已开通 Email Sending，`wrangler.jsonc` 中已声明绑定与发件人，无需第三方 API Key：

```jsonc
"vars": { "MAIL_FROM": "noreply@52pika.com" },
"send_email": [{ "name": "EMAIL", "allowed_sender_addresses": ["noreply@52pika.com"] }]
```

换域名时：`cd packages/workers && npx wrangler email sending enable <domain>`（自动写入 SPF/DKIM/MX），把 `MAIL_FROM` 与 `allowed_sender_addresses` 改成新域名后重新部署；用 `npx wrangler email sending settings <domain>` 确认 `Enabled: true`、`DKIM selector: cf-bounce`。

已验证：生产环境注册接口发出的验证码邮件携带 `d=52pika.com` DKIM 签名，`dkim=pass`、`dmarc=pass`，验证码可直接用于 `/api/auth/verify` 完成注册。

</details>

## 客户端打包

```bash
cd packages/frontend
pnpm tauri build          # 当前平台
pnpm tauri android build  # Android（需 Android SDK/NDK）
pnpm tauri ios build      # iOS（需 Xcode 与签名）
```

桌面端没有同源后端，默认接口地址内置为 `https://aiwork.524228.xyz`；构建时用 `VITE_API_URL`（或仓库变量 `VITE_API_URL`）可覆盖，登录页也能临时改成任意 Sahayi 云端。

<details>
<summary><strong>各平台要求与 CI</strong>（点击展开）</summary>

**iOS**：要求 `@tauri-apps/cli` ≥ 2.5.0。2.3.x 生成的 Xcode 工程把模拟器架构写成 `arm64-sim`，在 Xcode 16.3+ 会报 `clang: error: version '-sim' in target triple ... is invalid`。旧工程需删除 `src-tauri/gen/apple` 后重新执行 `pnpm tauri ios init`。

**Android**：本机构建环境（已按此版本验证通过）为 JDK 21、Android SDK `platforms;android-34` + `build-tools;34.0.0`、`ndk;27.0.12077973`。

```bash
export JAVA_HOME=/path/to/jdk-21
export ANDROID_HOME=/path/to/android-sdk
export NDK_HOME="$ANDROID_HOME/ndk/27.0.12077973"
cd packages/frontend && pnpm tauri android build --apk
```

产物在 `src-tauri/gen/android/app/build/outputs/apk/universal/release/`。没有 `src-tauri/gen/android/keystore.properties` 时，release 变体回落到 debug 签名，APK 可直接安装；上架应用商店请在该目录创建 `keystore.properties`（已被 gitignore），字段为 `storeFile` / `storePassword` / `keyAlias` / `keyPassword`。

Windows 上 `tauri android build` 需要「开发者模式」才能建立符号链接。未开启时先手动编译各 ABI 再打包：设置对应的 `CARGO_TARGET_<ABI>_LINKER`、`CC_<abi>`、`AR_<abi>`，以及 `WRY_ANDROID_PACKAGE=com.sahayi.app`、`WRY_ANDROID_LIBRARY=app_lib`、`TAURI_ANDROID_PROJECT_PATH=<绝对路径>/src-tauri/gen/android`，把 `libapp_lib.so` 复制进 `gen/android/app/src/main/jniLibs/<abi>/`，最后执行 `./gradlew :app:assembleUniversalRelease` 并排除 `rustBuild*Release` 任务。

**GitHub Actions**：

- `.github/workflows/ci.yml`：类型检查、单元测试与前端构建
- `.github/workflows/release.yml`：打 `v*` 标签后构建 macOS（arm64/x64）、Linux、Windows 安装包，用 `gh release upload` 挂到草稿 Release。两个 macOS 矩阵项都跑在 `macos-15-intel`：本仓库账号无法供给 arm64 托管 runner（`macos-14` / `macos-15` 会以 `The configuration 'macos-14-arm64-us-default' is not supported` 直接取消），Intel 机器上交叉编译 arm64 目标正常
- `.github/workflows/android.yml` / `ios.yml`：手动触发。Android 工作流自行下载 SDK 34、build-tools 34.0.0 与 NDK 27 并产出 APK（`ANDROID_HOME` 与 `ANDROID_SDK_ROOT` 必须指向同一目录）。iOS 工作流跑在 `macos-15-intel`、选用 26 之前的 Xcode，用 `--target x86_64` 产出未签名模拟器 `.app`：Tauri CLI 2.5 的 `xcode-script` 在 Intel 主机上只编译 `x86_64-apple-ios` 静态库，而 xcodegen 生成的工程默认 `ARCHS = (arm64, x86_64)`，arm64 那半边必然 `ld: library 'app' not found`；工作流因此在 `ios init` 之后把 `ARCHS` 收敛为 `(x86_64)` 再构建
- `.github/workflows/deploy.yml`：手动触发，校验 D1 绑定、构建前端、执行远端迁移、部署 Worker 并跑 `scripts/smoke-prod.sh`（需配置 `CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`，可选 `PROD_URL`）

本地构建产物统一归档到仓库根目录 `dist/`（已被 gitignore）：`sahayi-windows-<ver>-setup.exe`、`sahayi-windows-<ver>.msi`、`sahayi-windows-<ver>-portable.exe`、`sahayi-android-<ver>.apk`、`sahayi-macos-<ver>-arm64.dmg`、`sahayi-macos-<ver>-x64.dmg`、`sahayi-ios-<ver>-simulator.zip`。

</details>

## 目录结构

```text
packages/
├─ workers/            Hono Worker：/api/*、/v1/*、Durable Object 中继、Cron 与数据库迁移
│  ├─ src/routes/      认证、对话、Agent、媒体、支付、网关、远程设备、管理后台
│  ├─ src/services/    计费、上游、工具循环、MCP、媒体任务、Agent 编排、远程中继
│  └─ migrations/      D1 / PostgreSQL 迁移
├─ frontend/           React 19 控制台与 Tauri 2 客户端
│  ├─ app/routes/      对话、设备工作台、Agent、媒体、技能、工作台、管理后台
│  ├─ app/components/  远程文件/对话/工作区配置、聊天与通用 UI 组件
│  └─ src-tauri/       Tauri 外壳、图标与移动端工程
├─ golang/             Go 节点、自托管中心与中继
│  ├─ cmd/sahayi-node/   设备节点：Herdr/Ovis 终端接入、工作区配置、运行时对话
│  ├─ cmd/sahayi-server/ 自托管中心：认证、计费、网关、设备配置
│  ├─ cmd/sahayi-relay/  独立 WebSocket 中继
│  └─ internal/relay/  中继核心逻辑
├─ protocol/           远程工作台 OpenAPI 与事件协议
└─ nodejs/             Node.js 后端预留目录（暂无实现）
assets/branding/       品牌图标（SVG / PNG）
docs/                  截图
scripts/               冒烟、性能测试与客户端启动脚本
.github/workflows/     CI（含真实 Herdr/Ovis 校验）、发布与部署
```

## 主要 API

| 前缀 | 说明 |
| --- | --- |
| `/api/auth` | 注册、邮箱验证码、密码/验证码登录、刷新、扫码登录 |
| `/api/user` | 资料、余额、用量、订阅、兑换、模型、API Key |
| `/api/chat` | 会话 CRUD 与 SSE 流式对话（含 MCP 工具循环） |
| `/api/agents` | Agent 团队 CRUD、计划预览、同步/异步运行、取消、运行记录 |
| `/api/remote/v1` | 设备配对、远程工作台与中继连接票据 |
| `/api/payments` | 套餐、下单、订单、易支付/NowPayments 回调、管理员确认 |
| `/api/media` | 生图、视频任务、媒体库 |
| `/api/skills` | Skills / Rules / MCP / SkillHub |
| `/api/workspaces` | 工作空间与文件 |
| `/api/notes` `/api/tasks` `/api/memories` `/api/automations` | 工作台 |
| `/api/admin` | 管理后台 |
| `/v1` | OpenAI 兼容网关（`sk-sahayi-` Key 鉴权） |

## 注意事项

<details>
<summary>点击展开</summary>

- **权限**：管理后台、渠道与支付相关操作仅管理员可见；桌面端本地工作区需要能访问应用数据目录。
- **发信**：没有配置 Email Sending 或 `PLUNK_API_KEY` 时，验证码只出现在 Worker 日志里，注册会卡住。
- **模型**：渠道与模型必须手动配置；模型下线后需要同步停用，否则网关会返回上游错误。
- **域名**：`workers.dev` 在部分网络不可直连，生产建议使用 Custom Domain。
- **桌面端白屏**：在 IDE 的沙箱终端（如 Agent 会话）里直接启动 `app.exe`，若窗口纯白且进程列表中没有 `msedgewebview2.exe --type=renderer`，通常是终端把未签名的注入 DLL 塞进 WebView2，被 Windows Code Integrity 拒绝。改用系统启动器即可绕开：

  ```powershell
  powershell -File scripts/start-client.ps1
  ```

  脚本通过 `explorer.exe` 启动 `packages/frontend/src-tauri/target/release/app.exe`，与从开始菜单双击等价。
- **平台差异**：桌面端在 Windows 上验证最完整；macOS / Linux 的构建、图标与系统集成未做全量实机验证。iOS 产物需要 macOS runner 与 Xcode，本地无法交叉编译。
- **计费**：充值与订单以数据库记录为准；手工确认订单前先核对支付平台流水。

</details>

## 安全说明

- 上游渠道 Key 使用 AES-GCM 加密存储；用户 API Key 只存哈希与前缀。
- 支付回调校验签名与金额，订单发放幂等。
- 云端工作空间只做文件存储与浏览；桌面端本地工作区把文件与命令限制在应用数据目录内：普通执行只接受 PATH 程序名，Shell 模式需用户显式输入，两者工作目录均被约束，git worktree 创建在 `.worktrees/` 下。
- 免登录模式的 Base URL 与 Key 保存在本地，不上传云端；Sahayi 云端模式的请求统一经 `/v1` 网关计量。

## 相关项目

- [Cloudflare Workers](https://developers.cloudflare.com/workers/)：运行时、D1、R2 与 Cron
- [Hono](https://hono.dev/)：Worker 上的 HTTP 框架
- [Tauri](https://tauri.app/)：桌面与移动端客户端外壳
- [React Router](https://reactrouter.com/)：前端路由与 SSR 构建
- [Chakra UI](https://chakra-ui.com/)：组件与主题
- [Kysely](https://kysely.dev/)：D1 / PostgreSQL 查询构建
