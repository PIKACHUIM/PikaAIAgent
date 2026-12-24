# 系统架构：Sahayi Control Plane 与多管理客户端

> 状态：产品方向已确认，技术细节按执行前评审
>
> 目标：让 Sahayi、Kettu、Ovis、Orca 作为同级 Agent 管理客户端接入同一个云端控制面，同时支持每个管理客户端下挂多个 Agent 和会话。

## 1. 架构原则

1. **控制面与执行面分离**：服务器管理身份、策略、状态和事件；Manager Client 执行本地/远程管理动作，也可以直接作为基本 Agent 入口。
2. **管理客户端同级**：Sahayi、Kettu、Ovis、Orca 都是 Manager Client，能力可以有差异，必须用 Capability 协商和兼容等级展示。
3. **Agent 不等于管理客户端**：Codex、Claude Code、CodeBuddy 等是实际执行进程；Manager Client 管理这些 Agent，也可以管理其他 Manager Client。
4. **Workers 和 Go Server 是分开的部署形态**：一次部署选择 Cloudflare Workers 或 Go Server/Relay，不要求两者同时上线；二者共享领域协议，但允许 Worker 缺少 Go 的本地终端、进程和系统能力。
5. **不改第三方源码**：通过插件、SDK、CLI、OpenRPC、ACP、公开 HTTP/WS 或官方深链接接入。
6. **能力驱动 UI**：客户端能力、版本、权限、网络状态决定可见操作。
7. **事件优先**：所有长任务、审批、流式输出和重连都基于可持久化事件和序列号。
8. **最小权限**：控制权限、文件权限、终端权限、组织权限和渠道权限分离。
9. **隐私模式可配置**：默认使用 E2EE，但组织/用户可以切换云端可读模式；模式变更必须有权限和审计。
10. **禁止重复造轮子**：已有成熟项目能力优先通过 Connector 或可嵌入核心复用，平台只补统一控制面和缺口。

## 2. 逻辑分层

```text
┌───────────────────────────────────────────────────────────┐
│ Manager Clients                                             │
│ NSGo Web/Desktop/Mobile + direct Agent mode + external     │
└───────────────────────────────┬───────────────────────────┘
                                │ HTTPS / WSS / Push
┌───────────────────────────────▼───────────────────────────┐
│ Cloud Control Plane                                       │
│ Auth · Org · Policy · Client Registry · Runtime Registry  │
│ Sessions · Tasks · Approvals · Artifacts · Usage · Audit  │
│ Marketplace · Channels · Billing · Event Gateway          │
└───────────────────────────────┬───────────────────────────┘
                                │ encrypted relay frames
┌───────────────────────────────▼───────────────────────────┐
│ Server Transport                                          │
│ Cloudflare DO Relay / Go Relay / self-hosted server       │
└───────────────────────────────┬───────────────────────────┘
                                │ outbound WSS / local IPC
┌───────────────────────────────▼───────────────────────────┐
│ Manager Clients                                            │
│ Sahayi / Kettu / Ovis / Orca                               │
└───────────────────────────────┬───────────────────────────┘
                                │ connector / SDK / CLI / plugin
┌───────────────────────────────▼───────────────────────────┐
│ Agent Runtimes                                             │
│ Codex / Claude Code / CodeBuddy / WorkBuddy / OpenCode...  │
└───────────────────────────────────────────────────────────┘
```

## 3. 服务器组成

### 3.1 Cloudflare Workers

继续作为默认托管控制平面：

- 认证、刷新、OIDC 回调和组织用户；
- 用户、组织、角色和策略；
- Provider、Model、计费、额度和用量；
- Manager Client/Node 注册和配对；
- Session、Task、Approval、Artifact 元数据；
- API Gateway 和模型协议适配；
- Durable Object WebSocket Relay；
- D1/ PostgreSQL 持久化；
- R2 产物和加密文件；
- Cron、Webhook、聊天渠道事件；
- 管理后台 API。

### 3.2 Go Server

提供自托管和长连接能力：

- `sahayi-server`：自托管 Control Plane；
- `sahayi-relay`：独立 WebSocket Relay；
- `sahayi-node`：本地节点和 Connector Host；
- 终端、工作区、文件、Git 和 Agent 进程管理；
- 与 Herdr Core、Ovis、Orca、Magpie 等本地接口连接；
- 在无法使用 Cloudflare 的环境提供等价能力。

Go Server 和 Workers 共享：

- 领域对象语义；
- 事件类型；
- 认证/授权模型；
- Node/Client/Runtime/Session 协议；
- 错误码和幂等规则。

不要求两个实现的内部数据库或框架完全一致。

### 3.3 部署选择

Workers 和 Go Server/Relay 是两种可替代的服务器部署形态，不要求同时部署：

```text
托管模式：Cloudflare Workers + D1/DO/R2
自托管模式：Go Server + Go Relay + PostgreSQL/S3
混合接入：客户端按组织配置连接其中一种服务器
```

部署差异必须通过 `server_capabilities` 对外声明。Go Server 可以提供本地进程、终端、文件和系统级能力；Worker 不能直接访问用户机器，因此缺少这类能力时必须显示为 `unsupported` 或由 Node 补齐，不能伪装成同等支持。

## 4. 领域上下文

### 4.1 Identity Context

负责：

- Organization、User、Role、OIDC、Session Token；
- 组织成员映射和设备信任；
- 登录/登出/撤销/审计。

### 4.2 Client Context

负责：

- Node；
- Manager Client；
- Connector；
- 版本；
- Capability；
- 在线状态；
- 配对和撤销。

### 4.3 Execution Context

负责：

- Runtime；
- Agent；
- Workspace；
- Session；
- Turn；
- Task；
- Tool Call；
- Approval；
- Event。

### 4.4 Resource Context

负责：

- Provider；
- Model；
- API Key；
- Usage；
- Quota；
- Billing；
- Model Routing；
- Cost Preview；
- Budget Policy；
- Coordinator/Worker Routing；
- Organization/User/API Key/Workspace/Session limits。

### 4.5 Ecosystem Context

负责：

- Skill；
- Rule；
- MCP；
- Plugin；
- Theme；
- Marketplace；
- External Channel。

### 4.6 Project Context

负责：

- GitHub Repository；
- Issue；
- Pull Request；
- Worktree；
- CI；
- Cloudflare Project；
- Artifact。

## 5. 核心关系

```text
Organization 1 ── N User
Organization 1 ── N Provider
User         1 ── N Node
Node         1 ── N ManagerClient
ManagerClient 1 ── N Runtime
Runtime      1 ── N Agent
Agent        1 ── N Session
Session      1 ── N Turn
Turn         1 ── N Event
Turn         1 ── N Approval
Workspace    1 ── N Session
Task         1 ── N Turn
Task         1 ── N Artifact
```

## 6. 事件驱动模型

### 6.1 事件封装

```json
{
  "event_id": "evt_01J...",
  "sequence": 1842,
  "organization_id": "org_01J...",
  "node_id": "node_01J...",
  "manager_client_id": "client_01J...",
  "runtime_id": "runtime_01J...",
  "agent_id": "agent_01J...",
  "session_id": "session_01J...",
  "task_id": "task_01J...",
  "type": "session.output.delta",
  "version": 1,
  "created_at": "2026-12-25T00:00:00Z",
  "payload": {}
}
```

### 6.2 事件类型

```text
node.connected
node.disconnected
client.discovered
client.capabilities.changed
runtime.started
runtime.stopped
runtime.health.changed
session.started
session.resumed
session.output.delta
session.message.completed
turn.started
turn.completed
tool.started
tool.output.delta
tool.completed
approval.requested
approval.responded
task.progress
task.succeeded
task.failed
task.canceled
artifact.created
artifact.updated
workspace.changed
usage.recorded
```

### 6.3 事件要求

- 事件必须有稳定 `event_id`；
- 每个 Node/客户端连接有单调 `sequence`；
- 客户端用 `last_sequence` 续传；
- 事件重复到达必须幂等处理；
- 超出保留窗口时返回快照和新的 sequence；
- 事件和状态分离：状态可以由快照重建；
- 事件中不得默认包含 API Key、Cookie、完整环境变量和未脱敏秘钥；
- 大输出使用分块、对象存储或可引用产物，不把无限文本塞进单帧。

## 7. 命令模型

命令统一使用：

```json
{
  "request_id": "req_01J...",
  "idempotency_key": "idem_01J...",
  "actor": {
    "user_id": "user_01J...",
    "client_id": "console_01J..."
  },
  "target": {
    "node_id": "node_01J...",
    "manager_client_id": "client_01J...",
    "runtime_id": "runtime_01J...",
    "session_id": "session_01J..."
  },
  "type": "session.send",
  "policy_context": {
    "approval_policy": "workspace-default"
  },
  "payload": {}
}
```

服务器返回 ACK，最终结果通过事件返回。长任务不能只依赖单个 HTTP 请求阻塞。

### 7.1 核心命令

```text
client.list
client.refresh
runtime.list
runtime.refresh
session.list
session.read
session.start
session.resume
session.send
session.interrupt
session.stop
session.fork
terminal.attach
terminal.input
terminal.resize
file.read
file.write
git.diff
workspace.create
worktree.create
approval.respond
task.cancel
artifact.open
```

## 8. Capability 模型

### 8.1 能力分层

```text
control.session.list
control.session.read
control.session.start
control.session.send
control.session.resume
control.session.fork
control.session.stop
control.session.interrupt
control.approval.request
control.approval.respond
control.event.stream
workspace.file.read
workspace.file.write
workspace.terminal.read
workspace.terminal.write
workspace.git.diff
workspace.git.write
workspace.pr.read
workspace.pr.write
workspace.cloudflare.read
workspace.cloudflare.write
content.artifact.create
content.artifact.publish
ecosystem.skill.install
ecosystem.mcp.configure
ecosystem.plugin.install
```

### 8.2 能力状态

每个 Capability 具有：

```text
supported
requires_user_permission
requires_organization_permission
requires_local_permission
unavailable
unknown
```

UI 必须区别“暂不支持”和“没有权限”，不能只显示灰色按钮。

## 9. 四种 Manager Client 兼容契约

### 9.1 统一最小契约

四种管理客户端必须能提供或明确声明：

1. 身份与版本；
2. 在线/离线状态；
3. Agent/Runtime 列表；
4. Session 列表和摘要；
5. 输出读取；
6. 发送用户输入或终端输入；
7. 停止/中断；
8. 审批请求和响应（若底层支持）；
9. 工作区信息；
10. Capability 报告；
11. 事件或轮询刷新；
12. 断线和重连状态。

### 9.2 差异处理

```text
Level 1：结构化 Agent 协议
Level 2：管理客户端结构化 API
Level 3：终端/屏幕级兼容
Level 4：只读发现
```

同级客户端虽然都支持核心入口，但不允许伪造不存在的能力。比如：

- Kettu 只能通过插件可见的会话权限工作；
- Ovis 通过 SDK/公开 HTTP/WS；
- Orca 通过 CLI/Runtime；
- Sahayi 直接实现完整控制协议。

## 10. Agent Connector

Connector 运行在管理客户端或 Pika Node 内：

```text
Connector
├── provider
├── version
├── transport
├── discover()
├── capabilities()
├── listWorkspaces()
├── listAgents()
├── listSessions()
├── readSession()
├── send()
├── interrupt()
├── stop()
├── subscribe()
└── health()
```

### 10.1 适配策略

| 目标 | 首选接入方式 | 不允许 |
|---|---|---|
| Codex | App Server/SDK/官方结构化协议 | 只依赖一次性 exec 作为长期会话方案 |
| Claude Code | Agent SDK/官方 CLI/权限回调 | 伪造 IDE 内部协议 |
| CodeBuddy | CLI/ACP/公开文档接口 | 假设 IDE 内部会话可接管 |
| Herdr | Herdr Core OpenRPC/`hc` | 依赖 Ovis 私有内部封装 |
| Orca | 官方 CLI/运行时 | 依赖内部 RPC 实现 |
| Ovis | `@ovis/sdk`、公开 HTTP/WS | 解析 Ovis 私有 Relay |
| Kettu | 官方 Plugin API | 修改/复制 Kettu 主体或伪装官方客户端 |
| Magpie | `/api/hello`、`/v1/models`、CLI | 写 `settings.json` |
| CC Switch | `ccswitch://` 深链接、用户确认 | 写 `cc-switch.db` |

## 11. 服务器 API 分组

```text
/api/auth
/api/orgs
/api/users
/api/oidc
/api/providers
/api/models
/api/billing
/api/usage
/api/clients
/api/nodes
/api/runtimes
/api/sessions
/api/tasks
/api/approvals
/api/workspaces
/api/projects
/api/github
/api/cloudflare
/api/skills
/api/rules
/api/mcp
/api/plugins
/api/marketplace
/api/channels
/api/automations
/api/admin
/api/remote/v1
/v1/chat/completions
/v1/responses
/v1/messages
```

接口设计要求：

- 写操作带 `Idempotency-Key`；
- 长任务使用 Init → Step/Event → Poll/Resume/Cancel；
- 所有资源按组织和用户权限过滤；
- 错误码稳定且包含可操作提示；
- 不把内部第三方响应原样暴露为平台稳定 API；
- API 版本和 Connector 版本分别管理。

## 12. 数据存储建议

### Cloudflare 默认部署

```text
D1 / PostgreSQL
├── identity
├── organizations
├── memberships
├── providers
├── models
├── nodes
├── manager_clients
├── runtimes
├── workspaces
├── sessions
├── tasks
├── approvals
├── events_index
├── usage_records
├── artifacts_metadata
├── channels
└── audit_events

Durable Objects
├── node relay room
├── event ordering
├── per-session stream
└── short-lived locks

R2
├── artifacts
├── encrypted event chunks
├── attachments
└── exports/backups
```

### Go 自托管

默认可以使用 PostgreSQL；本地 Node 使用 SQLite 或文件存储保存设备身份、缓存和断点状态。自托管与 Workers 的领域对象一致，但可使用不同存储实现。

## 13. 部署形态

### 托管模式

```text
Cloudflare Workers + D1/PostgreSQL + DO + R2
                         │
                         └── Node 主动 WSS 出站
```

### 自托管模式

```text
Docker / Binary
├── sahayi-server
├── sahayi-relay
├── PostgreSQL
└── S3/R2 compatible storage
```

### 混合模式

控制面在 Cloudflare，执行节点在用户本地；或者控制面和 Relay 自托管，客户端只访问组织指定的服务器地址。

## 14. 兼容性和版本

每个 Connector 维护：

```text
provider_id
min_version
max_tested_version
protocol_version
capability_schema_version
license
source_url
last_verified_at
```

第三方升级后：

1. 先发现版本；
2. 再协商协议；
3. 能力降级而不是崩溃；
4. 记录诊断；
5. 通过 Connector 独立升级修复。

## 15. 禁止的架构行为

- 不把四种管理客户端硬编码为四套后端；
- 不在云端直接保存第三方登录密码；
- 不把私有 Relay 当作可公开依赖；
- 不在前端绕过服务器权限；
- 不让聊天渠道直接拥有 shell 权限；
- 不把“发现了二进制”当作“已支持完整协议”；
- 不把一次性 CLI 输出当作可恢复会话；
- 不用手工编辑第三方 SQLite 数据库作为正式集成方案；
- 不因为了统一界面而抹平第三方真实能力差异。
