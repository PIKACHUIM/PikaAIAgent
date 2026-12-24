# 云端 Agent 管理平台与 NSGo 跨端客户端方案

> 本文为早期合并版方案，详细拆分版请以 [`dev/README.md`](../dev/README.md) 及其文档集为准。
>
> D-001 至 D-012 已在 [`dev/08-decisions-open-questions.md`](../dev/08-decisions-open-questions.md) 固化；本文保留为历史合并版，不作为最新执行顺序的唯一依据。
>
> 状态：产品方向已确认，技术细节按 `dev/` 文档执行
>
> 日期：2026-12-25
>
> 本文是产品、架构和实施顺序方案，不代表已经批准执行。确认前不应据此进行大规模源码改造。

## 1. 目标与范围

### 1.1 产品目标

建设一个云端 Agent 控制平台，配套一个安装在用户电脑或服务器上的本地 Node，并使用 NSGo 逐步提供 Web、Windows、macOS、Linux、Android 和 iOS 客户端。

平台需要能够从云端和手机管理：

- 自建的 Codex、Claude Code、CodeBuddy 等 Agent；
- Herdr、Ovis、Orca、Kettu 等第三方 Agent 管理器或运行时；
- 多台电脑、多个工作空间和多个 Agent 会话；
- 长时间运行任务、审批请求、任务取消、恢复和历史记录；
- 多 Agent 团队、并发任务、工作区隔离和任务交接。

### 1.2 核心定位

本项目不是：

- 单纯的聊天网页；
- 只支持一种模型的对话应用；
- 把第三方客户端源码直接复制进来的聚合客户端；
- 通过逆向第三方私有 Relay 来接管第三方会话；
- 只支持本机当前窗口的远程桌面工具。

本项目是：

```text
云端 Control Plane
        +
本地 Agent Node
        +
统一 Runtime / Connector 协议
        +
NSGo 原生跨端客户端
```

### 1.3 优先级

执行顺序确定为：

1. 优先建设云端管理平台和统一控制协议；
2. 先用 NSGo 完成管理平台 Web PoC；
3. 再用同一套 NSGo 代码构建桌面和移动客户端；
4. 分阶段接入自建 Agent 和第三方管理器；
5. 最后迁移终端、编辑器、Diff、文件和复杂工作区能力。

现有 React/Tauri 客户端在迁移期间保留作为回退版本，但不再把它作为最终跨端 App 的技术方向。

## 2. 已完成的参考项目调研

参考仓库已放置在项目内的隔离目录，仅用于阅读和技术对照：

```text
.codebuddy/reference-repos/
├── nsgo
├── orca
├── kettu
├── ovis
├── ovis-nsh
├── herdr
└── herdr-core
```

这些仓库不应直接进入产品构建，也不应把其完整源码复制到 `packages/` 或新的应用目录中。正式实现时应通过公开 API、CLI、SDK、插件或明确许可的独立适配层接入。

### 2.1 NSGo

本地参考：

- `.codebuddy/reference-repos/nsgo/README.md`
- `.codebuddy/reference-repos/nsgo/base/nav.go`
- `.codebuddy/reference-repos/nsgo/core/theme.go`
- `.codebuddy/reference-repos/nsgo/i18n/i18n.go`
- `.codebuddy/reference-repos/nsgo/base/terminal/terminal.go`
- `.codebuddy/reference-repos/nsgo/base/editor/api.go`

已确认的方向：

- Go 作为应用逻辑、响应式状态和布局层；
- 各平台使用对应的原生视图后端；
- Web 使用 WebAssembly/DOM 目标，不是 Tauri/Electron 网页壳；
- 支持 Windows、macOS、Linux、Android、iOS 和 Web；
- 有导航、主题、国际化、通知、编辑器和终端组件；
- `terminal`、`editor`、`diff` 等开发工具能力需要单独做跨平台验收；
- NSGo 当前仍处于快速演进阶段，必须锁定版本并通过 PoC 评估 API 稳定性；
- 官方文档要求 Go `1.27.5+`，当前项目环境需要单独验证工具链。

### 2.2 Orca

本地参考：

- `.codebuddy/reference-repos/orca/src/cli/cli-main.ts`
- `.codebuddy/reference-repos/orca/src/cli/specs/index.ts`
- `.codebuddy/reference-repos/orca/src/cli/terminals/terminal.ts`
- `.codebuddy/reference-repos/orca/src/cli/workspaces/worktree.ts`
- `.codebuddy/reference-repos/orca/src/cli/orchestration/`
- `.codebuddy/reference-repos/orca/docs/ARCHITECTURE.md`

Orca 提供文档化 CLI 和本机运行时能力，例如：

- `orca status --json`；
- worktree 管理；
- terminal list/read/send/wait；
- agent launch；
- orchestration；
- 远程 Orca Server 和配对运行时。

本项目应通过 Orca 的公开 CLI 或运行时接口建立 `Orca Connector`，不依赖其内部 RPC 实现细节，也不解析 Orca 私有 Relay。

### 2.3 Kettu

Kettu 适合通过官方插件边界接入，而不是复制 Kettu 主体代码。

可关注的插件能力包括：

- 会话列表、摘要和内容读取；
- 启动、发送、停止会话；
- 会话输出和完成事件；
- 用户权限请求和有限审批转发；
- 通过插件网络权限访问外部服务。

约束：

- 本机或私网地址需要插件显式网络权限和用户配置；
- 插件不能绕过 Kettu 的用户授权；
- Kettu 主体使用 AGPL-3.0，不能默认按 MIT 使用；
- 适配应独立实现为 Pika Connector Plugin，不复制 Kettu 主体源码；
- 不伪装成 Kettu 手机端，不逆向其 Relay。

### 2.4 Ovis 和 Ovis NSH

Ovis 具备：

- `@ovis/sdk`；
- HTTP/WS 控制面；
- sessions、tasks、machines、terminals；
- 基于 Herdr 的本地运行时；
- 手机和浏览器连接能力。

优先使用 Ovis SDK 或公开 HTTP/WS 接口建立 `Ovis Connector`。

`ovis-nsh` 是 Ovis/Herdr 的原生客户端实现，不应当作为独立 Agent Runtime。它可用于参考协议、连接和原生 UI 实现，但不建议把整套客户端直接合并到本项目。

### 2.5 Herdr 和 Herdr Core

Herdr Core 提供 OpenRPC/JSON-RPC 控制层，能够管理持久终端、附加流、输入输出和事件。

本地参考：

- `.codebuddy/reference-repos/herdr-core/schema/README.md`
- `.codebuddy/reference-repos/herdr/README.md`

Herdr 适合作为第一批本地终端和 Agent Runtime 底座，因为它提供了相对明确的协议边界。优先使用 `hc` / Herdr Core 的公开控制接口，不直接依赖 Ovis 内部封装。

## 3. 总体架构

```text
┌────────────────────────────────────────────────────┐
│                 NSGo 客户端                         │
│  Web / Windows / macOS / Linux / Android / iOS     │
└──────────────────────┬─────────────────────────────┘
                       │ HTTPS + 加密事件通道
                       ▼
┌────────────────────────────────────────────────────┐
│              Pika Cloud Control Plane              │
│ Auth · Nodes · Runtime · Sessions · Tasks          │
│ Approvals · Teams · Audit · Billing · Notifications │
└──────────────────────┬─────────────────────────────┘
                       │ WSS / Relay
                       ▼
┌────────────────────────────────────────────────────┐
│                   Pika Node                        │
│  Node identity · reconnect · capability discovery  │
│  connector lifecycle · local permission boundary   │
└───────┬──────────┬──────────┬──────────┬───────────┘
        │          │          │          │
        ▼          ▼          ▼          ▼
     Codex      Claude     CodeBuddy   Herdr
                                           │
                          ┌────────────────┼──────────────┐
                          ▼                ▼              ▼
                        Ovis             Orca           Kettu
```

### 3.1 云端 Control Plane

云端负责：

- 用户、组织和角色；
- 节点和设备注册；
- Runtime 与能力索引；
- Session、Turn、Task、Event 的持久化；
- 审批请求分发；
- Agent Team 编排；
- 运行历史、审计和用量；
- 推送通知；
- API Key 和连接配置；
- 计费与套餐。

云端不应默认直接执行用户电脑上的命令，也不应默认拥有用户工作区明文访问权限。

### 3.2 本地 Pika Node

Node 是用户电脑或服务器上的常驻进程，负责：

- 主动连接云端；
- 保存设备身份和节点凭证；
- 探测本机安装的 Runtime；
- 启动和管理 Connector；
- 将本地事件转换为统一事件；
- 校验本地权限；
- 执行用户明确授权的文件、终端和 Agent 操作；
- 处理断线重连、事件补偿和幂等请求；
- 不把第三方凭证上传到云端。

### 3.3 NSGo 客户端

NSGo 客户端只负责：

- 认证；
- 展示节点、Runtime、会话和任务；
- 发送用户动作；
- 展示流式事件；
- 展示审批卡；
- 处理主题、语言、通知和平台交互；
- 在桌面端承载本地能力入口；
- 在移动端适配触控、推送和弱网恢复。

NSGo 客户端不直接为每种第三方 Agent 写专用页面，页面根据 Runtime Capability 动态显示操作。

## 4. 管理平台信息架构

### 4.1 一级导航

建议只保留五个一级入口：

```text
工作台
Agent
工作空间
节点
工具
```

### 4.2 工作台

工作台是登录后的默认首页，展示：

- 当前运行中的任务；
- 待审批请求；
- 最近会话；
- 节点在线状态；
- Runtime 运行状态；
- 最近工作空间；
- 快速新建任务。

### 4.3 Agent

```text
Agent
├── 当前任务
├── 会话
├── 团队
├── 运行记录
└── Agent 模板
```

### 4.4 工作空间

```text
工作空间
├── 项目列表
├── Git Worktree
├── 文件
├── 终端
├── Diff
└── 工作区任务
```

### 4.5 节点

```text
节点
├── 我的节点
├── Runtime
├── Connector
├── 配对设备
├── 中继连接
└── 节点日志
```

示例：

```text
Windows 开发机
├── Herdr
├── Ovis
├── Orca
├── Codex
├── Claude Code
└── CodeBuddy
```

### 4.6 工具

低频能力归入工具中心：

```text
工具
├── Skills
├── MCP
├── 媒体生成
├── 自动化
└── 导入导出
```

## 5. 设置和管理后台

### 5.1 唯一设置入口

设置页面统一分组：

```text
设置
├── 账户
├── 外观与语言
├── 连接与 API
├── 节点与中继
├── Agent 默认权限
├── 通知
├── 用量与账单
├── 安全与隐私
└── 关于
```

### 5.2 连接与 API

原来的“连接设置”移动到：

```text
设置 → 连接与 API
```

内容包括：

- Pika 云端；
- 本地 API；
- sub2api；
- OpenAI 兼容 API；
- 自定义模型；
- API Key；
- 当前连接；
- 网络诊断。

### 5.3 节点与中继

原来的设备管理、中继和节点连接移动到：

```text
设置 → 节点与中继
```

节点的日常操作仍然从“节点”一级导航进入。

### 5.4 用量与账单

原来的充值中心移动到：

```text
设置 → 用量与账单
```

### 5.5 管理后台

管理后台不再同时出现在主菜单和设置页。

推荐仅保留：

```text
账户菜单 → 管理控制台
```

并且仅管理员可见。

未来多租户部署可以拆分为：

```text
app.example.com        用户工作台
admin.example.com      平台管理后台
```

## 6. 顶栏、主题与语言

### 6.1 右上角工具栏

当前“设置 / 主题 / 语言 / 下载客户端”的文字列表应改成右上角图标工具栏：

```text
[节点状态] [搜索] [通知] [主题] [语言] [帮助] [账户头像] [设置]
```

每个图标必须具备：

- Tooltip；
- `aria-label`；
- 键盘焦点；
- 触控最小尺寸；
- 禁用和断线状态；
- 移动端可访问的文字菜单。

用户提供的 `image.png` 当前是菜单截图，不应直接作为产品 Logo。需要在设计实现阶段确认它是：

- 品牌图标；还是
- 用户头像；还是
- 账户菜单的入口图标。

### 6.2 主题 Token

参考 XiaoheiFS 的设计思想，但不直接复制其 Vue 源码。NSGo 使用统一 Theme Token：

```text
ThemeTokens
├── color
├── typography
├── spacing
├── radius
├── controlHeight
├── cardShadow
├── navActiveStyle
├── density
└── motion
```

主题预设建议兼容 XiaoheiFS 的六类：

```text
minimal
tech
executive
gold
cute
glass
```

第一版默认：

```text
executive + 跟随系统
```

主题模式：

```text
跟随系统
浅色
深色
```

### 6.3 多语言

第一批：

- 简体中文；
- 繁体中文；
- English；
- 日本語；
- 한국어；
- Deutsch；
- Español；
- Français。

后续：

- Português；
- Italiano；
- Русский；
- العربية。

策略：

- 默认跟随系统；
- 手动选择持久化；
- 登录后可同步到账号；
- 阿拉伯语支持 RTL；
- Web、桌面和移动端共享文案资源。

## 7. Runtime 与 Connector 协议

### 7.1 Runtime 模型

```text
Runtime
├── id
├── provider
├── version
├── node_id
├── status
├── capabilities
├── workspace_ids
└── last_seen_at
```

Provider 示例：

```text
self
herdr
ovis
orca
kettu
codex
claude-code
codebuddy
```

### 7.2 Capability

统一能力名称：

```text
session.list
session.read
session.start
session.resume
session.send
session.interrupt
session.stop
session.fork
terminal.read
terminal.write
file.read
file.write
git.diff
approval.request
approval.respond
event.stream
workspace.create
worktree.create
```

前端根据能力动态展示操作：

- 有 `session.send`：显示“继续对话”；
- 有 `approval.respond`：显示“批准/拒绝”；
- 有 `file.write`：显示“编辑文件”；
- 只有 `terminal.read`：只显示终端查看；
- 只有 `session.list`：只读管理。

### 7.3 统一事件

```json
{
  "event_id": "evt_xxx",
  "node_id": "node_xxx",
  "runtime_id": "runtime_xxx",
  "session_id": "session_xxx",
  "sequence": 124,
  "type": "approval.requested",
  "created_at": "2026-12-25T00:00:00Z",
  "payload": {}
}
```

协议要求：

- `event_id` 幂等；
- `sequence` 支持断点续传；
- 所有命令有 `request_id`；
- 写操作可去重；
- 任务可取消；
- 任务可恢复；
- 节点断线后可补偿事件；
- 客户端重连后不重复执行命令。

### 7.4 Agent 兼容等级

| 等级 | 能力 | 典型来源 |
|---|---|---|
| Level 1 完整协议 | 流式消息、工具事件、审批、中断、恢复、Fork | Codex App Server、Claude Agent SDK |
| Level 2 结构化适配 | 会话、状态、发送、输出、基础审批 | CodeBuddy ACP、Ovis、Kettu Plugin |
| Level 3 终端兼容 | 终端画面、输入、中断、输出 | 任意 CLI Agent、无公开 API 的工具 |

UI 必须明确显示兼容等级，不能让用户误以为所有第三方 Agent 都有同样完整的结构化体验。

## 8. 连接和安全

### 8.1 推荐连接流程

```text
1. 用户在云端创建节点
2. 云端生成一次性配对码
3. Node 使用配对码换取设备凭证
4. Node 生成长期设备密钥
5. 云端保存设备公钥和权限
6. Node 主动连接云端 WSS
7. 客户端通过云端转发加密帧
8. Node 解密后调用本地 Connector
```

### 8.2 默认安全模式

默认采用端到端加密，云端只保存和转发密文及必要的元数据。

云端可读模式必须由用户主动开启，用于：

- 云端全文搜索；
- 云端摘要；
- 云端审计；
- 云端用量统计；
- 组织级合规分析。

默认 E2EE 模式下，云端不应读取：

- Agent prompt；
- 代码和文件内容；
- 终端完整输出；
- 第三方登录凭证；
- Agent 内部思考或私有上下文。

### 8.3 当前实现需要补强

当前 Relay 仍会解析业务 JSON，生产版应升级为：

```text
设备身份密钥
+ 配对票据
+ 会话临时密钥
+ AEAD 加密帧
+ 序列号和幂等请求
+ 可撤销设备权限
```

## 9. Connector 实施优先级

### P0：自建 Agent

#### Codex

从一次性 `codex exec` 扩展为长期 App Server/SDK 模式：

- Thread；
- Turn；
- Stream Event；
- Approval；
- Interrupt；
- Resume；
- Item Lifecycle。

#### Claude Code

使用 Agent SDK 或受控本地 Connector：

- Session Resume；
- Fork；
- Streaming；
- Interrupt；
- Permission Handler；
- Hooks；
- MCP。

#### CodeBuddy

第一阶段支持：

- CLI；
- ACP；
- JSON 输出；
- Resume；
- 基础审批。

不把 CodeBuddy IDE 内部窗口当成已公开的外部接管协议。

### P1：Herdr 和 Orca

Herdr 作为优先级最高的终端底座，使用 Herdr Core/OpenRPC 控制层。

Orca 使用公开 CLI 或运行时接口：

```text
orca status --json
orca worktree ps --json
orca terminal list --json
orca terminal read --json
orca terminal send --json
orca terminal wait --json
```

Connector 不应依赖 Orca 内部 RPC 实现。

### P2：Ovis 和 Kettu

Ovis 优先通过 `@ovis/sdk`、HTTP/WS 接口接入。

Kettu 优先实现官方插件，通过插件权限连接 Pika Cloud Connector API。

不逆向两者的私有 Relay，不伪装成其官方手机端。

## 10. NSGo 客户端工程结构

建议创建独立 Go 模块，不把 NSGo 混入现有 pnpm 前端：

```text
apps/
└── console-nsgo/
    ├── go.mod
    ├── main.go
    ├── app/
    │   ├── shell.go
    │   ├── navigation.go
    │   ├── theme.go
    │   └── locales/
    ├── domain/
    │   ├── node.go
    │   ├── runtime.go
    │   ├── session.go
    │   └── approval.go
    ├── api/
    │   ├── client.go
    │   ├── auth.go
    │   └── websocket.go
    ├── features/
    │   ├── workbench/
    │   ├── agents/
    │   ├── workspaces/
    │   ├── nodes/
    │   └── settings/
    └── platform/
        ├── desktop/
        ├── mobile/
        └── web/
```

NSGo UI 通过现有 Worker API 访问云端，不重新制造一套后端。

## 11. 分阶段实施路线

### Phase 0：确认和技术基线

交付：

- 确认默认 E2EE 或云端可读模式；
- 锁定 NSGo 版本；
- 验证 Go 和 NSGo 工具链；
- 确认参考项目许可证边界；
- 定义 Runtime、Capability、Event、Approval 类型；
- 决定 Connector 版本协商方式。

不做大规模 UI 改造。

### Phase 1：NSGo 管理平台 Web PoC

交付：

- 登录；
- 工作台 Shell；
- 右上角图标工具栏；
- 五组一级导航；
- 设置重构；
- 主题和语言；
- 节点列表；
- Runtime 列表；
- 基础会话列表。

### Phase 2：本地 Node 和 P0 Connector

交付：

- 设备身份；
- 配对；
- 加密通道基础；
- Runtime 发现；
- Codex；
- Claude Code；
- CodeBuddy；
- 会话流式输出；
- 基础审批和取消。

### Phase 3：Herdr 和 Orca

交付：

- Herdr Connector；
- Orca Connector；
- 终端查看；
- 终端输入；
- 工作区列表；
- Worktree 管理；
- 终端级兼容等级展示。

### Phase 4：Ovis 和 Kettu

交付：

- Ovis SDK Connector；
- Kettu Plugin Bridge；
- 会话读取和发送；
- 权限请求；
- 断线重连；
- 第三方会话能力差异提示。

### Phase 5：多 Agent 编排

交付：

- Agent Team；
- DAG 任务；
- 并发限制；
- 工作区隔离；
- Agent 交接；
- 审批策略；
- 失败重试；
- 取消和恢复；
- 移动端通知。

### Phase 6：跨端完整能力

最后迁移：

- 终端；
- 代码编辑器；
- Diff；
- Git；
- 文件上传下载；
- 媒体预览；
- 桌面窗口菜单；
- 移动端推送和后台恢复。

只有在 NSGo 版本通过各平台验收后，才考虑淘汰 React/Tauri 客户端。

## 12. 第一阶段 MVP

### 管理平台

- 登录；
- 工作台；
- 节点配对；
- 节点在线状态；
- Runtime 发现；
- Agent Session 列表；
- 会话详情；
- 流式输出；
- 发送消息；
- 停止任务；
- 审批卡；
- 基础主题；
- 基础多语言；
- 设置重构。

### 第一批 Connector

```text
self runtime
Codex
Claude Code
CodeBuddy
Herdr
Orca
```

Ovis 和 Kettu 第一阶段完成协议验证和适配层骨架，第二阶段再实现完整会话控制。

### MVP 验收流程

```text
1. 在电脑启动 Pika Node
2. 云端配对 Node
3. 云端看到 Node 在线
4. Node 发现本地 Runtime
5. Web 或手机选择 Runtime
6. 创建或恢复 Agent Session
7. 看到实时输出
8. 收到审批请求
9. 远程批准或拒绝
10. 停止任务
11. 断线重连后继续查看
12. 同时管理多个 Runtime
```

## 13. 非目标和禁止事项

第一阶段不做：

- 一次性全量迁移现有 React/Tauri；
- 同时完成所有第三方 Connector；
- 逆向第三方 Relay；
- 复制 Kettu、Ovis 或 Orca 的完整客户端源码；
- 把第三方私有协议伪装为公开 API；
- 在没有权限模型的情况下开放远程 Shell；
- 在没有幂等和审计的情况下开放远程写文件；
- 将所有会话默认上传并保存为云端明文；
- 在没有真机验证前承诺终端和编辑器在所有平台一致。

## 14. 风险与验证要求

### 14.1 NSGo API 稳定性

NSGo 仍在快速迭代，需要：

- 锁定版本；
- 建立独立 Go 模块；
- 使用 NSGo 官方测试工具；
- 先做 Web、Windows、Android 的最小验证；
- 再验证 iOS、macOS、Linux；
- 不让实验性目标阻塞管理平台主线。

### 14.2 终端和编辑器跨平台差异

必须单独验证：

- 键盘输入；
- 长文本；
- 粘贴；
- 滚动；
- 终端尺寸同步；
- ANSI 输出；
- Diff 选择；
- 文件编辑；
- 移动端软键盘；
- 无障碍；
- 后台恢复。

### 14.3 第三方协议变化

Connector 必须具备：

- provider 版本识别；
- capability 协商；
- 最低版本校验；
- 兼容降级；
- 连接诊断；
- 适配器独立升级；
- 不因第三方升级导致整个 Node 崩溃。

### 14.4 许可证

正式实现前需要保存每个接入项目的：

- LICENSE；
- 依赖许可证；
- 代码来源；
- 是否调用公开 API；
- 是否需要保留版权声明；
- 是否允许分发 Connector；
- 是否存在 AGPL 传染边界。

## 15. 待用户确认的决策

正式执行前需要确认：

1. 是否采用 NSGo 作为最终 Web、桌面和移动客户端技术栈；
2. 是否先做 NSGo Web 管理平台，现有 React/Tauri 作为迁移期回退；
3. 是否采用“工作台 / Agent / 工作空间 / 节点 / 工具”五组导航；
4. 是否将主题、语言、通知、账户和设置全部移到右上角图标工具栏；
5. 是否将连接设置、充值、API Key 和中继统一归入设置；
6. 是否只保留一个管理后台入口；
7. 是否按 Codex、Claude Code、CodeBuddy、Herdr、Orca、Ovis、Kettu 的顺序接入；
8. 是否默认端到端加密，云端可读模式由用户主动开启；
9. 是否允许先实现终端级兼容，再逐步增加结构化会话能力；
10. 是否将参考仓库长期保存在 `.codebuddy/reference-repos/`，并在确认后把该目录加入 Git 忽略规则；
11. 是否接受第一阶段先交付管理平台和协议，而不是立即实现完整自研 App。

## 16. 确认后的第一批执行项

确认后第一批只执行以下内容：

```text
1. 验证 Go 1.27.5+ 和 NSGo 工具链
2. 创建独立 NSGo 客户端模块
3. 实现 NSGo Web 最小 Shell
4. 实现右上角图标工具栏
5. 重做一级导航
6. 合并连接设置、充值和设置逻辑
7. 去掉重复管理后台入口
8. 建立主题 Token 和多语言接口
9. 接入登录和节点列表 API
10. 建立 Runtime / Capability 类型
11. 建立 Node Connector 接口
12. 先接本地 Runtime 和 Herdr
```

在该批次完成并验收前，不扩大到所有第三方 Connector，也不删除现有 React/Tauri 客户端。
