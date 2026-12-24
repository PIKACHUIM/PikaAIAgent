# PRD：Sahayi 云端 Agent 管理平台

> 状态：待确认
>
> 本文定义产品需求，不定义具体 UI 代码和具体实现细节。

## 1. 产品概述

### 1.1 产品名称

当前工作名：`Sahayi`。

后续允许重新命名，但在正式品牌确认前：

- 代码仓库和内部模块继续使用 `Sahayi`；
- 用户可见名称通过品牌配置提供；
- 不把产品名、协议名、包名、域名绑死在一次改名上；
- 新名称必须符合“云端管理多种 Agent 管理客户端和执行 Agent”的实际用途。

### 1.2 产品愿景

让用户从手机、平板、PC 或 Web 统一管理多台设备上的 Agent 管理客户端，再由这些管理客户端管理实际执行任务的 Agent。

用户不需要理解每个工具的私有协议，也不需要为每个 Agent 单独维护远程入口。平台通过统一的会话、任务、审批、产物、工作区和用量模型，提供一致体验；无法结构化接入的工具至少通过终端级兼容运行。

### 1.3 产品结构

```text
用户管理端
  手机 / 平板 / PC / Web
          │
          ▼
服务器
  Workers + Go Server/Relay
          │
          ▼
管理客户端
  Sahayi / Kettu / Ovis / Orca
          │
          ▼
Agent
  Codex / Claude Code / CodeBuddy / WorkBuddy / OpenCode / Pi ...
          │
          ▼
会话
  会话消息、工具调用、审批、文件、终端、产物、用量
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

用户有两台电脑：一台运行 Kettu，一台运行 Ovis；Sahayi 管理端展示两个管理客户端，并能按能力选择会话、终端、工作区或审批操作。

### 4.3 本地模型网关统一

用户在 Magpie 中配置多个订阅和模型路由，Sahayi Node 发现本地 Magpie，读取模型目录并将其提供给本地 Agent；云端不读取 Magpie 的密钥文件。

### 4.4 CC Switch 一键导入

用户在 Sahayi 平台选择“导入到 CC Switch”，平台生成用户专属的 `ccswitch://` 深链接，用户确认后将 Provider、模型、API 地址和可选用量查询脚本导入 CC Switch。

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
| PRD-BILL-004 | 管理员可设置用户/组织额度和限流 | P1 | 超额请求被拒绝并给出原因 |
| PRD-BILL-005 | 用量按组织、用户、客户端、Agent、模型和渠道聚合 | P1 | 可看日报、月报和明细 |

### 5.3 管理客户端接入

| ID | 需求 | 优先级 | 验收 |
|---|---|---|---|
| PRD-CLIENT-001 | 平台能注册 Sahayi、Kettu、Ovis、Orca | P0 | 四种客户端显示为同级对象 |
| PRD-CLIENT-002 | 客户端上报版本、在线状态和 Capability | P0 | 能力变化后平台动态更新入口 |
| PRD-CLIENT-003 | 客户端断线后自动重连并恢复事件序列 | P0 | 重连不重复执行已确认命令 |
| PRD-CLIENT-004 | 客户端凭证可单独撤销 | P0 | 撤销后只能重新配对 |
| PRD-CLIENT-005 | 平台显示客户端降级原因 | P1 | 版本、权限或能力不足可见 |
| PRD-CLIENT-006 | 不改第三方源码，通过插件/SDK/CLI/公开协议接入 | P0 | Connector 有来源、版本和许可记录 |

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
| PRD-WORK-005 | 支持 Cloudflare 项目、部署和日志操作 | P1 | 写操作有审批和审计 |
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
| PRD-MODEL-003 | 支持 Magpie 作为本地模型网关 | P1 | Node 探测 `/api/hello`，读取 `/v1/models` |
| PRD-MODEL-004 | 支持 CC Switch 的 Provider/MCP/Skill/Prompt 深链接导入 | P1 | 用户确认后唤起 `ccswitch://` |
| PRD-MODEL-005 | 支持路由组、故障转移和额度耗尽切换 | P1 | 记录每次实际路由决策 |
| PRD-MODEL-006 | 支持强模型 Coordinator/弱模型 Worker 路由 | P1 | 可配置模型角色、预算和降级策略 |
| PRD-MODEL-007 | 不直接写 Magpie 配置文件或 CC Switch SQLite | P0 | Connector 通过公开接口或用户确认流程操作 |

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
```

### 6.3 高风险动作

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
- 默认 E2EE；
- 权限策略在服务器和 Node 双重校验；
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
- Codex、Claude Code、CodeBuddy 的本地 Connector；
- Herdr 基础 Connector；
- 会话读取、发送、停止、审批；
- 工作区、Git 状态、Diff；
- Provider/Model/Usage 基础管理；
- Skill、Rules、MCP 基础管理；
- 主题、语言、通知基础能力。

### P1

- Orca Connector；
- Ovis SDK Connector；
- Kettu Plugin Bridge；
- GitHub PR/Issue；
- Cloudflare；
- 产物；
- 定时任务；
- 模型路由和故障转移；
- Magpie Connector；
- CC Switch 深链接；
- QQ/微信/企业微信/飞书/TG 渠道；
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
