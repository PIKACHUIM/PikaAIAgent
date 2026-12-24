# PRD：Sahayi 云端 Agent 管理平台

> 状态：产品方向已确认，技术细节按执行前评审
>
> 本文定义产品需求，不定义具体 UI 代码和具体实现细节。

## 1. 产品概述

### 1.1 产品名称

当前正式名称：`Sahayi`。

后续如果品牌策略需要仍可改名，但当前阶段：

- 代码仓库和内部模块统一使用 `Sahayi`；
- 用户可见名称通过品牌配置提供；
- 不把协议名和内部资源 ID 绑死在一次改名上；
- Sahayi 的产品定位是云端管理多种 Manager Client 和执行 Agent。

### 1.2 产品愿景

让手机、平板、PC 和 Web 都成为 Manager Client。每个 Manager Client 既可以直接提供基本对话、CLI/聊天模式，也可以管理本机或远程的其他 Manager Client，再由这些客户端管理实际执行任务的 Agent。

用户不需要理解每个工具的私有协议，也不需要为每个 Agent 单独维护远程入口。平台通过统一的会话、任务、审批、产物、工作区和用量模型，提供一致体验；无法结构化接入的工具至少通过终端级兼容运行。不同 Manager Client 的能力可以有差异，必须通过 Capability 和兼容等级明确展示。

### 1.3 产品结构

```text
Manager Client：手机 / 平板 / PC / Web
          │
          ├── 直接 Agent 模式：基本对话 / CLI / 聊天模式
          │
          ├── 管理其他 Manager Client
          │       ├── Sahayi
          │       ├── Kettu
          │       ├── Ovis
          │       └── Orca
          │
          └── 管理 Manager Client 下的 Agent
                  ├── Codex / Claude Code / CodeBuddy
                  ├── WorkBuddy / OpenCode / Pi
                  └── 其他 CLI / ACP / App Server Agent

服务器：Workers + Go Server/Relay
Agent 会话：消息、工具调用、审批、文件、终端、产物、用量
```

## 2. 用户与组织模型

### 2.1 平台（Organization）

平台是一个组织级租户，由管理员管理：

- 用户；
- 角色和权限；
- 模型 API 来源；
- 模型目录和价格；
- 计费规则；
- 组织级客户端策略；
- OIDC 登录；
- 外部聊天渠道；
- 插件、主题、Skill 和市场策略；
- 审计、保留和安全策略。

### 2.2 用户

用户登录后可以根据角色：

- 查看组织允许的管理客户端；
- 添加和管理自己的设备；
- 连接 Sahayi、Kettu、Ovis、Orca；
- 管理本人的 Agent 会话；
- 管理个人 API、模型偏好、Skill、Rules、MCP；
- 查看额度、用量、账单和任务历史；
- 通过手机处理审批；
- 通过 QQ、微信、企业微信、飞书、Telegram 等渠道收发任务消息。

### 2.3 管理员

管理员可以：

- 创建、禁用和分组用户；
- 配置 OIDC Provider；
- 配置 API 来源、模型、倍率、额度和限流；
- 配置平台计费与套餐；
- 配置可用的管理客户端和 Connector；
- 配置组织默认权限和安全策略；
- 查看组织级用量、审计和故障；
- 管理插件市场、Skill 市场和主题市场审核状态；
- 配置聊天渠道和机器人权限；
- 处理充值、退款、风控和人工确认。

## 3. 核心对象

| 对象 | 定义 | 归属 |
|---|---|---|
| Organization | 组织租户 | 平台 |
| User | 登录身份和计费主体 | 组织 |
| Role | 访问和操作权限集合 | 组织 |
| Provider | 模型 API 来源或订阅来源 | 组织/用户 |
| Model | 可用模型及价格/能力 | Provider |
| Node | 运行管理客户端或 Agent 的设备 | 用户/组织 |
| Manager Client | Sahayi/Kettu/Ovis/Orca 等 Agent 管理客户端 | Node |
| Runtime | 一个可控制的 Agent 管理运行时 | Manager Client |
| Agent | 实际执行进程 | Runtime |
| Workspace | 项目目录、Git Worktree 和上下文集合 | 用户/组织 |
| Session | Agent 可恢复会话 | Agent |
| Turn | Session 中的一次用户输入和执行回合 | Session |
| Task | 可调度、可取消、可重试的工作单元 | 用户/组织 |
| Approval | 工具或 Agent 请求的人工许可 | Task/Turn |
| Artifact | Agent 产生的文件、Diff、报告、预览、PR 或链接 | Task/Workspace |
| Skill | 可复用技能包 | 用户/组织/市场 |
| Rule | Agent 执行约束和项目规则 | Workspace/用户/组织 |
| MCP Server | Agent 外部工具服务 | 用户/组织/Workspace |
| Plugin | 平台或管理客户端扩展 | 平台/客户端 |
| Channel | QQ/微信/企业微信/飞书/TG 等外部消息入口 | 用户/组织 |
| Usage Record | 请求、Token、额度和成本记录 | User/Organization |

## 4. 用户场景

### 4.1 远程查看和推进

用户在手机上看到电脑上的 Orca 里有一个 Claude Code 会话等待审批，打开审批卡并批准；电脑上的 Agent 继续执行，手机收到完成通知。

### 4.2 多管理客户端统一管理

用户有两台电脑：一台运行 Kettu，一台运行 Ovis；当前使用的手机/平板/PC Sahayi Manager Client 展示两个远程 Manager Client，并能按能力选择会话、终端、工作区或审批操作。Sahayi 自身也可以直接开启基本对话或 CLI/聊天模式，成为一个 Agent 执行入口。

### 4.3 本地模型网关统一

用户在 Sahayi Manager Client 中直接使用集成的 Magpie 核心能力配置多个订阅和模型路由；如果当前平台环境不适合嵌入，则通过本地 Magpie Connector 兼容原生 Magpie。模型目录、路由组、额度耗尽切换和“强模型指挥弱模型”策略统一出现在 Sahayi 中；云端不读取本地订阅密钥。

### 4.4 CC Switch 能力复用

用户在 Sahayi Manager Client 中直接使用 CC Switch 的配置管理能力，包括 Provider、MCP、Skill、Prompt 和支持的 Agent 配置切换。优先复用 CC Switch 的核心模块或官方扩展边界，使用户不必额外下载安装 CC Switch；若许可证、运行时或架构不允许嵌入，则降级为内置等价能力 + 官方 `ccswitch://` 深链接导入，而不是直接写入 CC Switch 私有数据库。

### 4.5 GitHub 项目管理

用户通过 Agent 读取 GitHub Issue，创建独立 Worktree，交给 Agent 修复，查看 Diff，运行测试，创建 PR，接收 CI 状态，并在手机上审批 push 或合并相关动作。

### 4.6 Cloudflare 运营

用户授权 GitHub 和 Cloudflare，Agent 可以在限定 Workspace 和项目范围内查看部署、读取日志、创建预览部署或更新配置；任何写操作都必须按策略要求审批。

### 4.7 聊天渠道脱离 App

用户在企业微信或飞书中向机器人发送“查看项目 A 的测试失败”，机器人回复摘要，并提供继续对话、打开审批和查看产物的安全链接。高风险动作不能只靠聊天文本自动批准。

### 4.8 强模型指挥弱模型

用户选择一个强模型作为 Coordinator，将任务拆成多个子任务：需求分析、代码实现、测试、文档。低成本模型处理检索和机械任务，强模型处理规划、审查和最终汇总；所有子任务仍受额度、权限和工作区隔离约束。

## 5. 功能需求

### 5.1 组织与登录

| ID | 需求 | 优先级 | 验收 |
|---|---|---|---|
| PRD-AUTH-001 | 平台支持邮箱/密码或现有认证方式 | P0 | 用户可登录并刷新会话 |
| PRD-AUTH-002 | 管理员可配置一个或多个 OIDC Provider | P0 | 通过 OIDC 完成登录并映射组织/角色 |
| PRD-AUTH-003 | 支持组织级用户禁用和会话撤销 | P0 | 被禁用用户的访问令牌失效 |
| PRD-AUTH-004 | 登录、授权、设备配对都记录审计事件 | P0 | 可按用户和时间查询 |

### 5.2 组织、用户和计费

| ID | 需求 | 优先级 | 验收 |
|---|---|---|---|
| PRD-BILL-001 | 管理员配置模型 API 来源和模型 | P0 | 用户只能看到允许的模型 |
| PRD-BILL-002 | 用户拥有额度、倍率和用量记录 | P0 | 请求前检查额度，请求后记录用量 |
| PRD-BILL-003 | 支持充值、兑换码、套餐和人工确认 | P1 | 订单状态可追踪且幂等 |
| PRD-BILL-004 | 支持组织、用户、API Key、模型、工作区、会话级额度、成本上限和限流 | P0 | 每层可独立设置预算/策略，超额请求被拒绝并给出原因 |
| PRD-BILL-005 | 用量按组织、用户、API Key、客户端、Agent、模型、工作区、会话和渠道聚合 | P0 | 可看日报、月报、明细和成本归因 |
| PRD-BILL-006 | 会话开始前提供成本预览，参考 Kettu 的模型/上下文/预计用量展示 | P0 | 用户能看到预计成本、预算余额、限额和风险提示 |
| PRD-BILL-007 | 计费和限额参考 sub2api 的 Provider、Key、模型倍率、用户和组织管理思路 | P1 | 同一模型通过不同 API Key 的成本和策略可区分 |

### 5.3 管理客户端接入

| ID | 需求 | 优先级 | 验收 |
|---|---|---|---|
| PRD-CLIENT-001 | 平台能注册 Sahayi、Kettu、Ovis、Orca | P0 | 四种客户端显示为同级对象 |
| PRD-CLIENT-002 | 客户端上报版本、在线状态和 Capability | P0 | 能力变化后平台动态更新入口 |
| PRD-CLIENT-003 | 客户端断线后自动重连并恢复事件序列 | P0 | 重连不重复执行已确认命令 |
| PRD-CLIENT-004 | 客户端凭证可单独撤销 | P0 | 撤销后只能重新配对 |
| PRD-CLIENT-005 | 平台显示客户端降级原因 | P1 | 版本、权限或能力不足可见 |
| PRD-CLIENT-006 | 不改第三方源码，通过插件/SDK/CLI/公开协议接入 | P0 | Connector 有来源、版本和许可记录 |
| PRD-CLIENT-007 | 手机、平板、PC、Web 均可作为 Manager Client，直接对话或管理其他 Manager Client/Agent | P0 | 同一账户可从任一设备切换本机、远程客户端和 Agent |

### 5.4 Agent 和会话

| ID | 需求 | 优先级 | 验收 |
|---|---|---|---|
| PRD-AGENT-001 | 列出管理客户端下的 Agent 和工作区 | P0 | 可按节点、客户端、项目筛选 |
| PRD-AGENT-002 | 创建、读取、继续、停止和恢复会话 | P0 | 结构化 Agent 支持完整流程 |
| PRD-AGENT-003 | 无结构化协议时提供终端级兼容 | P0 | 可读取输出、发送输入和中断 |
| PRD-AGENT-004 | 展示流式消息、工具调用、文件变化和状态 | P0 | 事件按序显示 |
| PRD-AGENT-005 | 支持会话分支/Fork | P1 | 分支保留父会话引用 |
| PRD-AGENT-006 | 支持 Agent Team/DAG 编排 | P1 | 子任务有独立状态、预算和结果 |
| PRD-AGENT-007 | 支持强模型 Coordinator 调度弱模型 Worker | P1 | 路由规则、预算和子任务关系可查 |
| PRD-AGENT-008 | 支持按模型、供应商、价格、速度和能力选择 Agent | P1 | 模型选择可解释 |

### 5.5 工作区和代码协作

| ID | 需求 | 优先级 | 验收 |
|---|---|---|---|
| PRD-WORK-001 | 管理工作区和 Git Worktree | P0 | 可创建、查看和删除隔离 Worktree |
| PRD-WORK-002 | 读取文件、Diff、Git 状态和测试结果 | P0 | 会话与工作区关联 |
| PRD-WORK-003 | 文件写入和命令执行必须经过权限策略 | P0 | 无授权不执行 |
| PRD-WORK-004 | 支持 GitHub Issue、PR、评论和 CI 状态 | P1 | Token 按最小权限保存 |
| PRD-WORK-005 | 支持 Cloudflare 项目、部署和日志操作 | P1 | 写操作按权限模式控制并有审批和审计 |
| PRD-WORK-006 | 支持产物预览、下载、分享和生命周期 | P1 | 产物权限与工作区一致 |

### 5.6 Skills、Rules、MCP 和插件市场

| ID | 需求 | 优先级 | 验收 |
|---|---|---|---|
| PRD-ECO-001 | 用户可安装、启用、禁用和更新 Skill | P0 | Skill 来源和版本可见 |
| PRD-ECO-002 | 支持 Workspace Rules、User Rules 和 Organization Rules | P0 | 冲突有优先级和提示 |
| PRD-ECO-003 | 支持 MCP Server 配置和健康检查 | P0 | 凭证不出现在普通日志 |
| PRD-ECO-004 | 支持平台插件和客户端插件 | P1 | 插件权限、版本和来源可审计 |
| PRD-ECO-005 | 支持 Skill/Plugin/Theme 市场 | P1 | 市场项具备作者、版本、许可和风险状态 |
| PRD-ECO-006 | 禁止未经确认执行安装包中的任意脚本 | P0 | 安装前展示权限和来源 |

### 5.7 任务、审批、自动化和通知

| ID | 需求 | 优先级 | 验收 |
|---|---|---|---|
| PRD-TASK-001 | 任务支持 pending/running/blocked/succeeded/failed/canceled/unknown | P0 | 状态迁移合法且有时间线 |
| PRD-TASK-002 | 支持人工审批卡和审批策略 | P0 | 高风险操作不能无审批执行 |
| PRD-TASK-003 | 支持定时任务、Webhook 触发和 GitHub 事件触发 | P1 | 触发器有去重和失败重试 |
| PRD-TASK-004 | 支持 QQ、微信、企业微信、飞书、Telegram 等渠道 | P1 | 消息可关联组织/用户/任务 |
| PRD-TASK-005 | 支持推送、站内信和聊天渠道通知 | P1 | 用户可配置通知级别 |
| PRD-TASK-006 | 外部聊天渠道不能绕过组织权限和审批 | P0 | 高风险命令必须回到安全审批界面 |

### 5.8 模型管理和路由

| ID | 需求 | 优先级 | 验收 |
|---|---|---|---|
| PRD-MODEL-001 | 管理员可配置 API 来源、协议、模型、价格和限流 | P0 | 模型目录可供客户端发现 |
| PRD-MODEL-002 | 支持 OpenAI Chat/Responses、Anthropic Messages、Gemini 等协议适配 | P0 | 协议转换可观测且错误可解释 |
| PRD-MODEL-003 | 完整支持 Magpie 的 Provider、订阅、模型目录、路由组、额度耗尽切换和意图路由；优先集成 Magpie 核心能力 | P0 | Sahayi 内可完成 Magpie 的主要配置和路由使用；不能嵌入时自动降级为 Connector |
| PRD-MODEL-004 | 直接复用 CC Switch 的 Provider、MCP、Skill、Prompt 和 Agent 配置切换能力 | P0 | 优先内置/复用核心；受许可证或架构限制时使用官方深链接且不写私有数据库 |
| PRD-MODEL-005 | 支持路由组、故障转移和额度耗尽切换 | P0 | 记录每次实际路由决策和成本 |
| PRD-MODEL-006 | 支持强模型 Coordinator/弱模型 Worker 路由 | P0 | 可配置模型角色、预算、降级策略和任务关系 |
| PRD-MODEL-007 | 保护第三方密钥和私有存储，不直接写 Magpie/CC Switch 私有数据库作为正式协议 | P0 | 通过公开 API、嵌入模块、插件或用户确认流程操作 |
| PRD-MODEL-008 | 支持 API Key-模型、组织、用户、工作区、会话的成本控制 | P0 | 发起任务前可预览并在运行中拦截超预算 |

## 6. 权限模型

### 6.1 角色

最小角色：

```text
platform_owner
organization_admin
billing_admin
workspace_admin
developer
operator
viewer
```

用户还可以拥有 Workspace 级角色。

### 6.2 权限维度

```text
org.read / org.write
user.read / user.write
billing.read / billing.write
provider.read / provider.write
node.read / node.pair / node.revoke
client.read / client.control
runtime.read / runtime.control
session.read / session.send / session.stop / session.fork
terminal.read / terminal.write
file.read / file.write
workspace.read / workspace.write
approval.read / approval.respond
plugin.install / skill.install / mcp.write
channel.read / channel.write
admin.audit / admin.policy
budget.org / budget.user / budget.api_key / budget.model
budget.workspace / budget.session
cost.preview / cost.enforce
```

### 6.3 权限模式

参考用户提供的“权限模式”交互，平台将权限模式做成可切换策略，并允许组织、用户、Workspace、Session 分层覆盖：

```text
Always Ask          每个高风险动作都询问
Accept Edits        允许工作区内编辑，命令/外部操作仍询问
Plan                只规划和读取，不执行写操作
自动                 按组织/Workspace 策略自动判断
Don't Ask           不主动询问，但仍受硬性拒绝规则限制
Bypass Permissions  仅在明确允许的受控环境中显示
Full Access         完整访问，必须具备高权限且可审计
```

要求：

- 权限模式不是绕过服务器策略的前端开关；
- `Bypass Permissions` 和 `Full Access` 默认隐藏或禁用；
- 高风险模式必须显示风险、作用范围、额度和审计提示；
- 组织策略可以禁止某些模式；
- 每个 Session 显示当前有效模式和来源；
- 聊天渠道不能默认触发 `Full Access`；
- 模式变更需要记录审计并可回滚。

### 6.4 预算和成本控制

预算层级：

```text
Organization
  → User
    → API Key
      → Provider/Model
        → Workspace
          → Session
```

每层都可以配置：

- 预算上限；
- 时间窗口；
- 输入/输出 Token 上限；
- 请求次数；
- 并发数；
- 单次任务成本上限；
- 允许的模型和 Provider；
- 超额后的拒绝、降级或审批策略。

会话开始前显示：

```text
当前模型
预计输入/输出
预计最低/最高成本
当前 Session 预算
Workspace 剩余预算
User/API Key/Organization 剩余预算
可能触发的降级或审批
```

### 6.5 高风险动作

以下动作默认需要审批或更高权限：

- 终端写入；
- shell 命令执行；
- 文件写入/删除；
- Git push、创建 PR、合并 PR；
- Cloudflare 部署、配置和密钥操作；
- 安装插件、MCP、Skill；
- 修改组织模型、计费和权限；
- 通过聊天渠道触发写操作；
- 代表用户登录或交换 OAuth 凭证。

## 7. 非功能需求

### 7.1 可用性

- 长任务不依赖某个页面持续打开；
- 客户端重连后可恢复状态；
- 事件中断后可补偿；
- 支持任务取消和失败重试；
- 任何“未知状态”不得伪装成成功。

### 7.2 安全

- 设备凭证可独立撤销；
- API Key 默认只在 Node/本地安全存储中出现；
- 云端日志脱敏；
- 默认 E2EE，但组织/用户可以切换 Cloud Readable/Hybrid；
- 权限模式和预算策略在服务器、Manager Client 和 Node 双重/多重校验；
- 外部渠道使用短期签名链接和一次性确认；
- 插件和 Skill 安装前展示权限。

### 7.3 性能

目标不是先给出未经测试的绝对数字，而是定义可验证预算：

- 首屏管理平台在标准网络下显示骨架和关键状态；
- 实时事件按序渲染，不因高频输出阻塞主界面；
- 大会话使用分页/虚拟列表；
- 终端输出限制单次帧大小并支持背压；
- 多节点状态更新使用增量事件。

### 7.4 可观测性

每个请求和任务至少关联：

```text
organization_id
user_id
node_id
manager_client_id
runtime_id
agent_id
session_id
turn_id
task_id
request_id
event_id
```

## 8. MVP 范围

### P0 必须

- 组织、用户、OIDC 预留；
- 节点配对、在线状态、撤销；
- Sahayi/Kettu/Ovis/Orca 同级客户端注册模型；
- Runtime/Agent/Session/Task/Approval 统一模型；
- Kettu Plugin Bridge；
- Codex、Claude Code、CodeBuddy 的本地 Connector；
- Herdr 基础 Connector；
- 会话读取、发送、停止、审批；
- 工作区、Git 状态、Diff；
- Provider/Model/Usage 基础管理；
- Skill、Rules、MCP 基础管理；
- 主题、语言、通知基础能力。

### P1

- Ovis SDK Connector；
- Orca Connector；
- GitHub PR/Issue；
- Cloudflare；
- 产物；
- 定时任务；
- 模型路由和故障转移；
- Magpie 核心复用/完整 Connector；
- CC Switch 核心复用/官方深链接回退；
- QQ/微信/企业微信/飞书/Telegram 等常见渠道；
- 市场。

### P2

- 多组织高级治理；
- 复杂 Agent Team/DAG；
- 语义搜索和云端摘要；
- 移动端离线缓存；
- 更多 Agent 和第三方管理客户端；
- 主题创作和社区市场。

## 9. 验收主流程

```text
1. 管理员创建平台并配置一个 Provider/Model
2. 用户通过 OIDC 登录
3. 用户配对一台运行管理客户端的电脑
4. 平台识别 Sahayi/Kettu/Ovis/Orca 之一并展示版本/能力
5. 用户选择一个 Agent 和工作区
6. 用户创建或恢复 Session
7. Agent 输出实时事件
8. Agent 请求审批
9. 用户在手机/PC/聊天渠道中打开安全审批界面
10. 用户批准或拒绝
11. Agent 继续执行并产生 Diff/测试结果/Artifact
12. 用户在平台查看用量、审计和结果
13. 断开客户端后重新连接，Session 和 Task 状态保持一致
```
