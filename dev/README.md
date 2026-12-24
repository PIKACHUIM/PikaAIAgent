# Sahayi 产品与工程方案文档集

> 当前项目正式名称：`Sahayi`
>
> 状态：产品方向已确认，技术细节按执行前评审
>
> 文档集版本：`v0.2-draft`
>
> 这些文档描述的是目标产品、架构、设计、兼容协议和开发计划，不代表已经批准完成实现。

## 1. 先读什么

| 顺序 | 文档 | 用途 |
|---|---|---|
| 1 | [产品需求](./01-product-requirements.md) | 明确用户、对象、功能、权限、计费和验收标准 |
| 2 | [系统架构](./02-system-architecture.md) | 明确管理端、服务器、管理客户端和 Agent 的边界 |
| 3 | [兼容客户端协议](./03-manager-client-compatibility.md) | 明确 Sahayi、Kettu、Ovis、Orca 的统一支持契约 |
| 4 | [交互与视觉设计](./04-ui-ux-design.md) | 明确导航、主题、语言、跨端布局和界面状态 |
| 5 | [生态与集成](./05-ecosystem-integrations.md) | 明确 GitHub、Cloudflare、MCP、Skill、Rules、市场和聊天平台 |
| 6 | [安全与运维](./06-security-operations.md) | 明确身份、组织权限、密钥、E2EE、审计、备份和发布 |
| 7 | [开发计划](./07-development-plan.md) | 明确阶段、依赖、里程碑、验收和不做事项 |
| 8 | [决策与实施约束](./08-decisions-open-questions.md) | 集中记录已确认决策、技术评审项和可撤销约束 |

## 2. 统一术语

### 2.1 Manager Client（管理客户端）

手机、平板、PC、Web 都是 Manager Client。一个 Manager Client 既可以：

- 直接充当 Agent，提供基本对话、CLI、聊天模式和任务入口；
- 管理本机或远程的 Codex、Claude Code、CodeBuddy 等 Agent；
- 管理本机或远程的其他 Manager Client，例如 Kettu、Ovis、Orca、Sahayi；
- 作为用户使用服务器控制面、节点、工作区和模型能力的操作端。

设备形态不是架构层级。手机/平板/PC 不再被定义为独立的“用户管理端”，而是同一个 Manager Client 能力在不同平台的实现。

### 2.2 兼容 Manager Client

负责管理 Agent、会话、工作区和其他 Manager Client 的客户端或工作台。第一批明确兼容四类：

```text
Sahayi  自建管理客户端
Kettu   第三方 Agent 工作台
Ovis    第三方 Agent 管理客户端
Orca    第三方 Agent/工作区管理客户端
```

四类管理客户端在平台中是同级对象，不把 Kettu/Ovis/Orca 当作“后端 Agent”。

### 2.3 Agent

实际执行任务的进程或运行时，例如：

```text
Codex
Claude Code
CodeBuddy
WorkBuddy
OpenCode
Pi
其他 CLI / ACP / App Server Agent
```

### 2.4 会话（Session）

一个 Agent 的可恢复对话上下文。它可以由管理客户端创建、读取、发送消息、暂停、恢复、分支或停止。

### 2.5 服务器

本项目的服务器由两部分组成：

```text
Cloudflare Workers：云端控制平面、认证、API、计费、事件中继、D1/R2/DO
Go Server/Relay：自托管控制面、节点服务、长连接和中继能力
```

两者提供相同的核心领域协议，部署形态可以不同。

## 3. 目标拓扑

```text
Manager Client：手机 / 平板 / PC / Web
        │
        ├── 直接 Agent 模式：基本对话 / CLI / 聊天模式
        │
        ├── 管理本机或远程的 Manager Client
        │       ├── Sahayi
        │       ├── Kettu
        │       ├── Ovis
        │       └── Orca
        │
        └── 管理 Manager Client 下的 Agent
                ├── Codex
                │       └── 会话 1 / 会话 2
                ├── Claude Code
                │       └── 会话 3
                └── CodeBuddy
                        └── 会话 4

服务器：Workers + Go Server/Relay 为所有 Manager Client 提供控制面和连接能力
```

## 4. 硬约束

1. 当前正式名称是 `Sahayi`；后续如需品牌改名，必须通过独立迁移决策，不能在功能开发中大面积改动内部协议和资源 ID。
2. `Sahayi`、`Kettu`、`Ovis`、`Orca` 是四个同级兼容管理客户端，使用同一套核心管理契约和 Capability 语义描述，但允许实际能力有差异。
3. 不修改 Kettu 或 Orca 的源码，不维护私有长期分叉，不逆向其私有 Relay。
4. 第三方优先通过插件、SDK、CLI、公开 HTTP/WS、OpenRPC、ACP 或官方深链接接入。
5. Magpie 和 CC Switch 优先采用可复用的核心能力或官方扩展边界；若嵌入/复用受许可证或架构限制，必须保留独立 Connector，不直接写第三方私有数据库。
6. 平台前端不得为每种 Agent 做一套完全独立页面，必须以统一会话、任务、审批、产物和能力模型渲染。
7. 默认按最小权限和端到端加密设计；云端可读模式必须可以由组织/用户策略修改。
8. 禁止重复实现第三方已经成熟的能力，优先适配并复用其公开能力。
9. Sahayi 客户端立即切换到 NSGo 目标架构；不再把 React/Tauri 作为后续主线，但迁移期间保留回退版本。

## 5. 参考代码

参考仓库保存在 `.codebuddy/reference-repos/`，只用于调研和协议对照：

```text
nsgo       Apache-2.0
orca       MIT
kettu      AGPL-3.0（插件 API 需单独遵循官方许可边界）
ovis       MIT
ovis-nsh   MIT
herdr      Apache-2.0
herdr-core Apache-2.0
```

参考仓库不参与本产品构建，不复制第三方主体代码。

## 6. 当前实现基线

现有目录仍保留：

- `packages/workers`：Hono Worker、认证、对话、Agent、远程设备、中继、计费和管理后台；
- `packages/golang`：节点、自托管服务和 Relay；
- `packages/frontend`：当前 React 19 / Tauri 2 过渡客户端；
- `protocol`：远程工作台协议预留；
- `scripts`：开发、测试和客户端启动脚本。

目标是先稳定服务器领域协议和管理平台，再逐步替换客户端实现。

## 7. 评审规则

用户确认前：

- 只修改 `dev/` 方案文档和必要的设计资产；
- 不大规模修改 `packages/`；
- 不接入第三方生产凭证；
- 不向 Kettu/Orca 发送自动化控制请求；
- 不把参考仓库加入产品依赖。

用户确认后：

1. 先建立需求锁定记录；
2. 再建立 API/事件/Capability 契约；
3. 再按开发计划分阶段执行；
4. 每阶段必须有可运行验收和回滚/降级路径。
