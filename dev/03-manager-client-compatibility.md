# 管理客户端兼容协议：Sahayi / Kettu / Ovis / Orca

> 状态：产品方向已确认，技术细节按执行前评审
>
> 本文定义四种兼容管理客户端在 Sahayi 平台上的共同契约、等级、适配方式和验收规则。

## 1. 目标

Sahayi 平台不把 Kettu、Ovis、Orca 当作“外部 Agent”，而把它们和 Sahayi 放在同一层：

```text
Manager Client
├── Sahayi
├── Kettu
├── Ovis
└── Orca
```

每个 Manager Client 下面可以挂：

```text
Manager Client
├── Workspace
├── Agent Runtime
├── Session
├── Terminal
├── Approval
├── Artifact
└── Task
```

平台对四种客户端提供相同的管理入口，但实际按钮以 Capability 为准。

## 2. 兼容等级

### Level 0：发现

可以报告：

- 客户端名称、版本、平台；
- 在线状态；
- 本地或远程地址；
- 许可证和来源；
- 支持的协议版本。

### Level 1：只读管理

可以：

- 列出工作区、Agent、Session；
- 读取会话摘要和输出；
- 读取终端画面；
- 查看文件、Diff、Git 状态；
- 接收状态事件。

### Level 2：交互管理

在 Level 1 基础上支持：

- 发送消息；
- 发送终端输入；
- 中断和停止；
- 恢复会话；
- 回答 Agent 问题；
- 响应审批。

### Level 3：工作区管理

支持：

- 创建工作区；
- 创建 Worktree；
- 文件读写；
- Git branch/commit/push/PR；
- 终端创建和分屏；
- 产物生成和预览。

### Level 4：编排管理

支持：

- 启动多个 Agent；
- Agent Team；
- 子任务依赖；
- 交接和等待；
- 调度和自动化；
- 强模型 Coordinator / 弱模型 Worker。

平台必须展示兼容等级，而不是把所有客户端都显示为“完整支持”。

## 3. 统一客户端注册

```json
{
  "manager_client_id": "client_01J...",
  "provider": "sahayi",
  "display_name": "我的 Windows 工作机",
  "version": "0.1.0",
  "platform": "windows",
  "node_id": "node_01J...",
  "transport": "pika-node-wss",
  "protocol_version": "manager-client.v1",
  "capability_schema_version": "capability.v1",
  "compatibility_level": 4,
  "status": "online",
  "last_seen_at": "2026-12-25T00:00:00Z",
  "capabilities": []
}
```

## 4. 统一 Capability

### 4.1 客户端能力

```text
client.identity
client.health
client.event.stream
client.runtime.discovery
client.session.discovery
client.workspace.discovery
client.approval.forward
client.artifact.forward
client.upgrade.info
```

### 4.2 Agent 能力

```text
agent.session.list
agent.session.read
agent.session.start
agent.session.resume
agent.session.send
agent.session.fork
agent.session.interrupt
agent.session.stop
agent.session.delete
agent.event.stream
agent.approval.request
agent.approval.respond
agent.tool.call
agent.context.inspect
```

### 4.3 工作区能力

```text
workspace.list
workspace.create
workspace.open
workspace.close
workspace.file.read
workspace.file.write
workspace.file.delete
workspace.terminal.read
workspace.terminal.write
workspace.terminal.create
workspace.git.status
workspace.git.diff
workspace.git.commit
workspace.git.push
workspace.git.worktree.create
workspace.git.worktree.delete
```

### 4.4 平台扩展能力

```text
integration.github
integration.cloudflare
integration.mcp
integration.skills
integration.rules
integration.artifacts
integration.automations
integration.channels
integration.marketplace
integration.usage
```

## 5. Sahayi Manager Client

### 5.1 定位

Sahayi 是本项目自建的 Manager Client，负责：

- 连接 Sahayi 服务器；
- 管理本机 Agent；
- 管理第三方 Manager Client 的外部连接；
- 提供统一会话、审批、工作区和产物 UI；
- 作为插件宿主；
- 作为模型路由和市场入口；
- 后续支持 NSGo Web、Windows、macOS、Linux、Android、iOS。

### 5.2 最终客户端技术

目标使用 NSGo：

- Web 使用 NSGo Web 目标；
- 桌面使用 NSGo 原生目标；
- Android/iOS 使用 NSGo 移动目标；
- 不把 Tauri WebView 作为最终 App 架构；
- 现有 React/Tauri 仅作为迁移期回退和功能验证客户端。

### 5.3 Sahayi 首期能力

```text
Level 4
├── 本机 Agent 管理
├── 远程节点管理
├── Codex / Claude Code / CodeBuddy
├── Herdr Connector
├── Session / Approval / Task
├── Workspace / Git / Diff
├── Skills / Rules / MCP
├── Provider / Usage
└── 基础 Artifact / Automation
```

## 6. Kettu Connector

### 6.1 接入方式

使用 Kettu 官方 Plugin API，开发独立的 Sahayi Connector Plugin：

```text
Kettu Plugin
     │
     ├── sessions.list
     ├── sessions.get / summary
     ├── sessions.read / content
     ├── sessions.start
     ├── sessions.send
     ├── sessions.stop
     ├── session.output
     ├── session.turnEnded
     └── requests.answer
```

### 6.2 权限边界

- 插件只获得用户同意的权限；
- 插件不能绕过 Kettu 的会话和审批授权；
- localhost/私网访问需要用户在 Kettu 中允许 `network.custom`；
- Headless 模式下不可假设所有 UI 能力存在；
- 插件停止或 Kettu 退出时应主动断开连接；
- 连接 Pika Cloud 使用插件自己的设备绑定和短期 token。

### 6.3 版本和许可

- Kettu 主体为 AGPL-3.0，不能复制主体代码进入 Sahayi；
- Connector 应作为独立实现，保留插件 API 许可和版权要求；
- 兼容矩阵记录 Kettu 最低版本和 API 版本；
- 不接管或逆向 Kettu Relay。

## 7. Ovis Connector

### 7.1 接入方式

优先使用 Ovis SDK：

```ts
createOvisClient({ url, token })
```

管理：

- machines；
- workspaces；
- terminals；
- sessions；
- tasks；
- events。

如 SDK 不适合 Go Node，则实现等价的公开 HTTP/WS Connector，不依赖内部实现文件。

### 7.2 Ovis 与 Herdr

Ovis 建立在 Herdr 运行时之上，但 Sahayi 不应依赖 Ovis 内部 `herdrRpc` 封装。需要管理持久终端时：

- 若连接 Ovis，优先使用 Ovis 对外 API；
- 若直接连接 Herdr Core，使用 `hc` OpenRPC/JSON-RPC；
- 两者的 Connector 适配器分开维护。

### 7.3 能力降级

Ovis 对不同 Agent 的结构化聊天能力可能不同：

- Claude Code：可提供结构化会话；
- 其他 Agent：可能只有终端级能力；
- 平台必须展示真实兼容等级；
- 终端始终作为可回退入口。

## 8. Orca Connector

### 8.1 接入方式

优先使用文档化 Orca CLI 和运行时：

```text
orca status --json
orca worktree ps --json
orca worktree create --json
orca terminal list --json
orca terminal read --json
orca terminal send --json
orca terminal wait --json
orca orchestration ...
```

Connector 可以：

- 通过本机 Unix Socket/Windows Named Pipe 连接正在运行的 Orca；
- 通过 `orca serve` 连接 headless runtime；
- 通过官方 remote runtime/paired connection 进行远程操作；
- 只依赖 CLI 文档和稳定 JSON envelope。

### 8.2 不依赖的内容

- 不直接调用内部 RPC 方法；
- 不读取 Orca 私有数据库；
- 不逆向 Orca Relay；
- 不把 Orca 的 UI 复制到 Sahayi；
- 不修改 Orca 源码。

### 8.3 版本策略

Orca CLI 是快速演进接口：

- 记录 Orca 版本和命令能力；
- Connector 启动时做命令探测；
- JSON 解析失败时降级为终端或只读发现；
- 不让单个 Orca 版本故障影响其他客户端。

## 9. 四端相同支持矩阵

“相同支持”定义为相同的核心管理契约，不是每个客户端内部都实现完全相同的 UI。

| 能力 | Sahayi | Kettu | Ovis | Orca |
|---|---:|---:|---:|---:|
| 客户端注册 | ✓ | 插件 | SDK/API | CLI/Runtime |
| 在线状态 | ✓ | ✓ | ✓ | ✓ |
| Agent 发现 | ✓ | ✓ | ✓ | ✓ |
| Session 列表 | ✓ | ✓ | ✓ | ✓ |
| Session 读取 | ✓ | ✓ | ✓ | ✓ |
| 发送消息 | ✓ | 取决于权限 | ✓ | 取决于运行时 |
| 停止/中断 | ✓ | 取决于权限 | ✓ | ✓ |
| Approval | ✓ | 受插件权限限制 | ✓ | 取决于 Agent |
| 终端读取 | ✓ | Kettu 能力范围内 | ✓ | ✓ |
| 终端写入 | ✓ | Kettu 能力范围内 | ✓ | ✓ |
| Workspace | ✓ | ✓ | ✓ | ✓ |
| Worktree | ✓ | 取决于工作台 | ✓ | ✓ |
| Artifact | ✓ | 取决于 Kettu | 取决于 Ovis | ✓ |
| Automation | ✓ | 取决于 Kettu | 取决于 Ovis | ✓ |
| Usage | 平台原生 | 插件可上报 | API 可上报 | CLI/事件可上报 |
| Plugin/Skill/Rules | ✓ | Kettu 自身边界 | Ovis/Agent 边界 | Orca/Agent 边界 |
| GitHub/Cloudflare | 平台原生 | 通过插件/Agent | 通过 Agent | 通过 Agent/工具 |

“取决于”必须在客户端详情中显示具体原因，不能伪装成相同能力。

## 10. Connector 生命周期

```text
发现
  ↓
握手
  ↓
版本协商
  ↓
Capability 上报
  ↓
健康检查
  ↓
事件订阅
  ↓
会话控制
  ↓
断线
  ↓
重连 / 重新握手 / 降级
```

Connector 必须实现：

- `health`；
- `version`；
- `capabilities`；
- `last_event_sequence`；
- `reconnect_backoff`；
- `auth_expired`；
- `permission_denied`；
- `unsupported`；
- `busy`；
- `stale_session`。

## 11. Connector 测试要求

每个 Connector 必须有：

1. 版本探测测试；
2. 鉴权成功/失败测试；
3. Capability 解析测试；
4. Session 列表/读取测试；
5. 发送、停止、中断测试；
6. Approval 测试；
7. 事件断点续传测试；
8. 断线重连测试；
9. 版本不匹配降级测试；
10. 凭证不进入日志测试；
11. 许可证和来源记录；
12. 不修改第三方源码的构建检查。

## 12. 兼容声明模板

每个客户端在平台注册时提供：

```yaml
provider: orca
version: 0.x
protocol: cli-json
level: 3
capabilities:
  - agent.session.list
  - agent.session.read
  - workspace.terminal.read
  - workspace.terminal.write
limitations:
  - "部分结构化会话只支持终端回退"
source: https://github.com/stablyai/orca
license: MIT
verified_at: 2026-12-25
```
