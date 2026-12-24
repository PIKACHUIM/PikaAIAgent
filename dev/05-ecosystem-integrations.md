# 生态与集成方案

> 状态：产品方向已确认，技术细节按执行前评审
>
> 原则：优先使用公开 API、SDK、CLI、插件和深链接，不重复实现第三方已有能力，不修改 Kettu/Orca 源码。

## 1. 集成分类

```text
模型与路由
├── Magpie
├── CC Switch
├── OpenAI-compatible Provider
├── Anthropic-compatible Provider
└── 本地模型服务

Agent 管理客户端
├── Kettu
├── Ovis
├── Orca
└── Sahayi

Agent 执行器
├── Codex
├── Claude Code
├── CodeBuddy
├── WorkBuddy
├── OpenCode
├── Pi
└── 其他 CLI / ACP / App Server

项目与云服务
├── GitHub
├── GitLab（后续）
├── Cloudflare
├── Cloudflare Workers/D1/R2/DO
└── 其他 MCP/API 服务

上下文与扩展
├── MCP
├── Skill
├── Rules
├── Plugin
├── Theme
└── Artifact

外部渠道
├── QQ
├── 微信
├── 企业微信
├── 飞书
└── Telegram
```

## 2. Magpie

### 2.1 定位

Magpie 是本地模型网关和 Agent 模型选择器，不是远程 Agent 管理器。Sahayi 的目标不是只检测 Magpie，而是优先在 Manager Client 内复用 Magpie 的核心能力；如果核心模块不能以兼容许可证和可维护方式嵌入，再提供本地 Magpie Connector。

它适合解决：

- 多个订阅和 API 来源统一；
- 模型目录统一；
- 路由组、额度耗尽切换和意图路由；
- OpenAI Chat/Responses、Anthropic Messages、Gemini 等协议转换；
- 通过插件接入 Provider；
- 统计用量和路由决策。

### 2.2 Sahayi Connector

本地 Node 发现：

```text
GET http://127.0.0.1:<port>/api/hello
GET http://127.0.0.1:<port>/v1/models
```

默认端口参考 `3425`，但必须支持配置端口。

读取模型：

- `id`；
- `display_name`；
- `owned_by`；
- reasoning 能力；
- context window；
- max output tokens；
- modalities。

调用路径：

```text
OpenAI Client      http://127.0.0.1:<port>/v1
Anthropic Client   http://127.0.0.1:<port>
Gemini Client      http://127.0.0.1:<port>
```

会话关联可使用 `X-Magpie-Session` 和路由查询接口，前提是版本支持。

### 2.3 集成策略

按以下顺序评估：

1. 复用 Magpie 可独立引用的核心模块；
2. 保留 Magpie 的 Provider、订阅、路由组、故障转移、意图路由和用量语义；
3. 将 Magpie 的 UI 配置映射到 Sahayi 的 Provider/Model/Routing 页面；
4. 如果无法嵌入，则通过官方 CLI、Gateway API 或本地 Connector 完整接入；
5. 任何嵌入都必须通过许可证、依赖和安全审查。

Sahayi 不为“模型池、故障转移、路由组、意图路由”重新发明另一套互相冲突的规则；平台统一展示和审计，底层优先复用 Magpie 能力。

### 2.4 强模型指挥弱模型

Sahayi 复用 Magpie 的路由组、Provider 和模型能力，并在其上增加 Coordinator/Worker 编排：

```text
Coordinator
├── 选择任务类型
├── 判断是否需要强模型
├── 生成子任务
└── 汇总结果

Worker
├── 快速检索
├── 测试执行
├── 格式化
├── 代码机械修改
└── 低成本总结
```

可使用 Magpie 的路由组作为本地模型入口，也可以由 Sahayi Server 的 Coordinator 调度不同模型/Provider。

必须记录：

```text
coordinator_model
worker_model
routing_policy
routing_reason
fallback_chain
budget_before
budget_after
```

### 2.5 禁止事项

- 不直接写 Magpie `settings.json`；
- 不直接修改 Magpie provider 文件；
- 不上传本地订阅密钥；
- 不假定 Magpie 提供远程配置写入 HTTP API；
- 不把 Magpie 当作 Agent 会话管理器。

如果需要平台接入自己的 Provider，应优先开发 Magpie Plugin 或通过用户手动配置。

## 3. CC Switch

### 3.1 定位

CC Switch 是本地配置管理器和本地路由/聚合工具。Sahayi 的目标是直接复用 CC Switch 的主要功能，让用户不必为了模型、MCP、Skill、Prompt 和 Agent 配置切换再单独安装一个 CC Switch。

负责：

- Claude Code、Codex、Gemini CLI 等工具的 Provider 切换；
- MCP、Skills、Prompts 管理；
- Local Routing、API 格式转换、故障转移；
- Session 阅读；
- 用量和额度展示；
- 云同步；
- `ccswitch://` 深链接导入。

### 3.2 复用策略

按以下顺序实现：

1. 评估 CC Switch 的 Rust 核心、配置模型和可独立复用模块；
2. 在 Sahayi Manager Client 内直接提供 Provider、MCP、Skill、Prompt、Agent 配置切换；
3. 保留 CC Switch 已有的配置回填、Local Routing、格式转换和故障转移语义；
4. 对不能嵌入的部分，使用官方深链接/CLI/插件作为适配层；
5. 通过许可证和依赖审查后再确定采用源码模块、独立进程还是 Connector。

不允许为了“直接复用”而写入 CC Switch 私有 SQLite 或绕过用户确认。内置实现必须能在没有 CC Switch 单独安装的情况下工作。

### 3.3 官方深链接回退

当核心模块不能嵌入时，Sahayi 采用：

1. 生成用户专属 `ccswitch://v1/import?...` 深链接；
2. 用户点击；
3. CC Switch 展示导入确认；
4. 用户确认导入；
5. 平台只记录导入发起和结果不可见状态；
6. 如需状态回写，依赖明确的官方同步或后续公开 API。

可导入：

- Provider；
- MCP；
- Prompt；
- Skill Repository。

深链接必须：

- 由登录用户后端生成；
- 不把组织级长期密钥放进公开页面；
- 对 Key、Endpoint、配置内容做安全检查；
- 不自动跳转触发导入；
- 明确用户确认步骤；
- 防止重复点击造成重复 Provider。

### 3.4 限制

- CC Switch 本身不是稳定的远程 API；
- 不能依赖本地路由端口作为云端控制接口；
- 不直接写 `~/.cc-switch/cc-switch.db`；
- 不直接改 `live-state.json`；
- 云同步数据不能在没有加密密钥时默认读取。

## 4. GitHub

### 4.1 目标能力

- 绑定 GitHub App 或 OAuth；
- 读取组织、仓库、Issue、PR、Review、CI；
- 创建工作区和 Worktree；
- 从 Issue 创建 Agent Task；
- 将 Agent 结果生成 PR；
- 将 CI 失败回传 Agent；
- 发送评论和修复建议；
- 手机审批 push、PR、merge 等写操作。

### 4.2 权限

优先 GitHub App，按仓库安装：

```text
contents: read/write（按组织策略）
issues: read/write
pull_requests: read/write
checks: read
metadata: read
actions: read（需要时）
```

不默认申请整个组织所有权限。

### 4.3 Agent 工作流

```text
Issue
  ↓
创建 Task
  ↓
创建隔离 Worktree
  ↓
Agent 分析和实现
  ↓
运行测试
  ↓
生成 Diff/Artifact
  ↓
用户审查
  ↓
创建 PR
  ↓
CI 失败 → Agent 修复
```

## 5. Cloudflare

### 5.1 目标能力

- 绑定 Cloudflare Account/Token；
- 读取 Workers、Pages、D1、R2、Durable Objects、日志和部署状态；
- 创建预览部署；
- 查看错误和请求；
- 触发部署或回滚；
- 生成 Wrangler 配置建议；
- 将部署结果保存为 Artifact。

### 5.2 安全策略

- Token 使用 Secret Store；
- 不将完整 Token 注入 Agent prompt；
- 按 Account/Project 限制；
- 读写分离；
- 部署、删除、密钥修改必须审批；
- Cloudflare API 操作需要完整审计。

## 6. MCP

### 6.1 管理

平台统一维护 MCP Registry：

```text
MCP Server
├── name
├── source
├── version
├── transport
├── tools
├── permissions
├── secrets
├── workspace_scope
└── health
```

支持：

- stdio；
- HTTP；
- SSE（仅兼容旧服务）；
- OAuth；
- 远程 MCP；
- 本地 MCP。

### 6.2 同步策略

```text
Organization MCP
    ↓ policy
User MCP
    ↓ workspace selection
Manager Client
    ↓ connector
Agent
```

平台不强制把全部 MCP 写进每个工具，只同步用户选择和策略允许的 MCP。

## 7. Skills

### 7.1 Skill 模型

```text
Skill
├── id
├── name
├── source_repo
├── version
├── license
├── author
├── files
├── permissions
├── compatible_agents
└── security_status
```

### 7.2 市场

Skill 市场需要展示：

- 来源和作者；
- 版本；
- License；
- 最近更新；
- 所需权限；
- 是否包含脚本；
- 支持的 Agent；
- 社区评价；
- 安全扫描结果。

安装前必须确认：

- 是否写入文件；
- 是否执行命令；
- 是否联网；
- 是否读取密钥；
- 是否修改 Agent Rules。

## 8. Rules

规则层级：

```text
Platform Policy
Organization Rules
User Rules
Workspace Rules
Manager Client Rules
Agent Rules
Session Instructions
```

需要定义优先级、冲突处理和可见性。低层级规则不得绕过高层级安全策略。

## 9. Plugin 和 Theme

### 9.1 Plugin 类型

```text
Server Plugin
Manager Client Plugin
Connector Plugin
Provider Plugin
Channel Plugin
Skill Plugin
Theme Plugin
```

每种插件都要有 Manifest：

```yaml
id: example.plugin
version: 0.1.0
api_version: plugin.v1
permissions:
  - session.read
  - network.fetch
  - artifact.write
entrypoint: ...
license: MIT
```

### 9.2 Theme

主题只提供设计 Token、图标和资源，不允许任意执行脚本。主题市场项需要记录：

- 预览；
- 作者；
- License；
- 版本；
- 支持的客户端；
- 是否包含远程资源。

## 10. Artifact

Artifact 类型：

```text
markdown
html
image
video
pdf
patch
diff
log
test-report
coverage
pull-request
cloudflare-preview
```

Artifact 要求：

- 绑定 Task/Session/Workspace；
- 记录来源和生成时间；
- 支持预览和下载；
- 支持过期；
- 支持组织权限；
- 默认不公开；
- 公开分享使用短期签名链接。

## 11. 定时任务和自动化

触发器：

```text
cron
GitHub issue opened
GitHub PR opened
GitHub check failed
webhook
manual
chat command
```

自动化必须具备：

- 触发去重；
- 最大并发；
- 最大运行时间；
- 预算上限；
- 失败重试；
- 通知策略；
- 审批策略；
- 禁止的操作列表。

## 12. 聊天渠道

### 12.1 支持目标

- QQ；
- 微信；
- 企业微信；
- 飞书；
- Telegram。

### 12.2 统一 Channel Adapter

```text
receiveMessage
sendMessage
sendCard
sendApproval
verifyWebhook
resolveIdentity
linkAccount
```

渠道消息映射到：

```text
Organization
User
Manager Client
Runtime
Session
Task
Approval
```

### 12.3 安全规则

- 必须先绑定组织账号；
- 私聊和群聊权限分开；
- 群聊不默认暴露代码和会话内容；
- 高风险操作跳转到签名审批页；
- Webhook 签名必须验证；
- 防重放；
- 消息内容不能直接成为管理员命令。

## 13. 市场

平台市场包含：

```text
Provider
Model preset
Skill
Rule pack
MCP Server
Plugin
Theme
Workflow
Connector
```

市场审核元数据：

```text
publisher
license
source repository
version
permissions
security scan
compatibility
release notes
```

## 14. 集成优先级

### P0

- GitHub 只读项目、Issue、PR、CI；
- Cloudflare 只读资源和部署状态；
- MCP 基础管理；
- Skill/Rules 基础管理；
- Magpie 核心能力评估和本地 Connector；
- CC Switch 核心能力评估和官方深链接回退；
- Provider/Model/路由组/成本预览；
- Artifact 元数据和预览。

### P1

- GitHub PR 创建和 CI 修复闭环；
- Cloudflare 预览部署；
- MCP OAuth；
- Plugin 市场；
- Skill 市场；
- Theme 市场；
- 定时任务；
- QQ/微信/企业微信/飞书/Telegram 等常见渠道全覆盖；
- Magpie/CC Switch 内置核心能力或完整 Connector；
- 多渠道统一会话。

### P2

- GitLab；
- Jira/Linear；
- 多渠道统一会话；
- 高级模型市场；
- 跨组织共享市场；
- 分布式 Agent 调度。
