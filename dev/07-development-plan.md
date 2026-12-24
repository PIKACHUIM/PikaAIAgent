# 开发计划：管理平台优先，NSGo Manager Client 立即切换

> 状态：产品方向已确认，技术细节按本文执行前再评审
>
> 计划以可运行验收为结束条件，不以“代码写完”为结束条件。

## 1. 总体策略

```text
阶段 0：需求和协议锁定
阶段 1：服务器 Control Plane
阶段 2：NSGo Manager Client 立即切换（Web/桌面/移动共享代码）
阶段 3：四类 Manager Client 兼容基础
阶段 4：Kettu 优先 + 自建 Agent Connector
阶段 5：Ovis/Orca/Herdr 与生态集成
阶段 6：多 Agent 编排和渠道
阶段 7：NSGo 全平台能力补齐
阶段 8：生产化、能力补齐和旧客户端退场
```

核心原则：

- 先稳定管理平台领域模型和协议；
- NSGo Manager Client 立即切换，不再把 React/Tauri 作为后续主线；
- 先让四个兼容管理客户端有统一对象和状态；
- Kettu Connector 优先，但 Ovis、Orca、Sahayi 必须并行保留兼容契约；
- Workers 和 Go Server 是可替代部署形态，分别验证能力，不要求同时部署；
- 不修改 Kettu/Orca 源码；
- 每阶段可以独立验证和回滚；
- 现有 React/Tauri 只作为迁移期间回退版本。

## 2. 阶段 0：需求和协议锁定

### 目标

将用户已经确认的产品方向固化为实现约束，并把仍需技术审查的内容单独列出。

### 已确认

- 正式名称：`Sahayi`；
- 手机/平板/PC/Web 都是 Manager Client；
- Manager Client 可以直接对话、运行 CLI/聊天模式、管理 Agent，也可以管理其他 Manager Client；
- Workers 和 Go Server 是分开部署的可替代形态；
- 默认 E2EE，但组织/用户可以修改隐私模式；
- Kettu Connector 优先，同时保留 Ovis/Orca/Sahayi 兼容；
- NSGo 立即切换为主客户端技术；
- Magpie 优先完整集成/复用核心能力；
- CC Switch 优先直接复用核心功能，受许可证/架构限制时再用官方 Connector/深链接；
- 常见聊天渠道全部纳入目标范围，优先复用成熟 Bot/Adapter 生态；
- GitHub/Cloudflare 写权限按权限模式、组织/用户/Workspace/Session 策略控制；
- 计费和成本控制细化到组织、用户、API Key、模型、Workspace、Session。

### 阶段 0 产物

```text
dev/01-product-requirements.md
dev/02-system-architecture.md
dev/03-manager-client-compatibility.md
dev/08-decisions-open-questions.md
requirements-lock.md
```

### 验收

产品方向已经确认；后续只对实现细节、许可证、第三方 API 稳定性和跨平台能力做技术评审，不重新推翻上述结构，除非发现安全、许可证或不可实现性阻塞。

## 3. 阶段 1：服务器 Control Plane

### 目标

让 Workers + Go Server 具备统一的组织、用户、客户端、Runtime、Session、Task、Approval 和 Event 基础。

### 工作项

1. 定义领域 ID 和资源关系；
2. 建立 Organization/User/Role/OIDC 数据模型；
3. 建立 Node/ManagerClient/Runtime/Connector 注册模型；
4. 建立 Capability schema；
5. 建立 Session/Turn/Task/Approval/Event 模型；
6. 建立事件 sequence、幂等和断点续传；
7. 建立 API/WS 协议版本；
8. 保持现有 API 兼容或提供迁移层；
9. 增加管理员模型管理和组织策略接口；
10. 增加基础用量和审计。

### 验收

```text
API 可以创建组织、用户、Node、Manager Client、Runtime
客户端可以上报 Capability
事件可以 ACK、保存、重连补偿
Session/Task/Approval 状态迁移有测试
组织权限不能越界
```

## 4. 阶段 2：NSGo Manager Client 立即切换

### 目标

用 NSGo 立即实现 Sahayi 的主 Manager Client，Web、桌面、平板和手机共享同一套 Go 领域逻辑、主题、语言、导航和 API 客户端。现有 React/Tauri 只作为迁移期回退，不再继续扩展为主线。

### 工作项

1. 验证 Go `1.27.5+` 和锁定的 NSGo 版本；
2. 创建独立 Go 模块 `apps/console-nsgo`；
3. 登录和 OIDC 回调页面；
4. Manager Client Shell 和右上角图标工具栏；
5. 五组一级导航；
6. 工作台、Agent、工作空间、节点、工具；
7. 本机/远程 Manager Client 切换；
8. Sahayi 直接对话和 CLI/聊天模式入口；
9. Agent/Session 列表；
10. 设置、主题和语言；
11. 事件流、审批卡和成本预览；
12. Web/Windows/Android 最小构建和自动化测试。

### 验收

用户可以：

```text
登录
查看组织/额度/预算
看到本机和远程 Manager Client
切换 Sahayi/Kettu/Ovis/Orca
直接开始基本对话
看到 Runtime/Agent/Session
创建或恢复 Session
看到实时事件和审批
查看预计成本和当前权限模式
切换主题和语言
```

## 5. 阶段 3：四类 Manager Client 兼容基础

### 目标

将 Sahayi、Kettu、Ovis、Orca 作为同级对象注册到云端，并允许任一 Manager Client 管理其他 Manager Client。

### 工作项

- 统一 Manager Client manifest；
- 注册 provider/version/platform/protocol；
- 统一在线状态和心跳；
- Capability 上报和版本协商；
- 连接诊断；
- 断线和重连；
- 只读发现接口；
- 兼容等级展示；
- Kettu Plugin Bridge skeleton（优先）；
- Ovis SDK Connector skeleton；
- Orca CLI Connector skeleton；
- Sahayi Node Connector skeleton；
- Manager Client → Manager Client 管理关系和权限。

### 验收

四种客户端都可以在平台的“节点 → 管理客户端”中显示为同级对象，且详情页显示：

- 名称；
- 版本；
- 平台；
- 在线状态；
- Connector 来源；
- 兼容等级；
- Capability；
- 限制和错误原因；
- 当前可被哪些 Manager Client 管理。

## 6. 阶段 4：Kettu 优先与自建 Agent Connector

### 优先级

Kettu Connector 先实现可用闭环，同时不阻塞 Sahayi/Ovis/Orca 的兼容接口和后续 Connector。

### P0 Connector

```text
Kettu Plugin Bridge
Codex
Claude Code
CodeBuddy
Herdr Core
```

### 工作项

- Node 身份和本地密钥；
- 配对和撤销；
- 进程发现；
- Connector 生命周期；
- 版本协商；
- Session list/read/start/resume/send/stop；
- Stream Event；
- Approval；
- Workspace 和 Git 状态；
- 终端级回退；
- 本地权限策略；
- 本地日志脱敏。

### 验收

在一台开发机上：

```text
启动 Node
配对服务器
发现 Codex/Claude Code/CodeBuddy/Herdr
从 NSGo Manager Client 选择 Agent
创建/恢复 Session
发送消息
收到流式输出
处理审批
停止任务
断线后恢复
```

## 7. 阶段 5：第三方 Connector 和生态

### 5.1 Orca

使用公开 CLI/Runtime：

- `status`；
- worktree；
- terminal；
- agent launch；
- orchestration；
- serve/remote runtime。

验收：至少达到 Level 2，支持 Agent/Session/Terminal 的发现和交互。

### 5.2 Ovis

使用 SDK/公开 HTTP/WS：

- machines；
- workspaces；
- sessions；
- terminals；
- tasks；
- events。

验收：达到 Level 2；对不支持结构化聊天的 Agent 明确降级到终端。

### 5.3 Kettu 扩展验证

阶段 4 已发布独立 Pika Connector Plugin 的基础闭环；本阶段继续补齐：

- sessions list/read/start/send/stop；
- output/turn events；
- approval bridge；
- plugin permission；
- client pairing。

验收：不修改 Kettu 源码，不逆向 Relay，插件可由用户安装并撤销。

### 5.4 Magpie

优先完整复用/集成 Magpie 核心能力：

- Provider、订阅和模型目录；
- 路由组、额度耗尽切换和意图路由；
- 本地 Gateway 和协议转换；
- 用量和路由决策；
- Coordinator/Worker 使用 Magpie 路由组；
- 若核心不能嵌入，再实现 `/api/hello`、`/v1/models` 和本地 Connector；
- 不读取或写入未公开的密钥文件。

### 5.5 CC Switch

优先直接复用 CC Switch 核心功能：

- Provider；
- MCP；
- Skill；
- Prompt；
- Agent 配置切换；
- Local Routing 和故障转移；
- 配置回填；
- 成本/用量可见性。

如果许可证或架构不允许嵌入，回退到：

- Provider 深链接；
- MCP 深链接；
- Skill Repository 深链接；
- Prompt 深链接；
- 用户确认和安全提示；
- 不直接写 SQLite。

### 5.6 GitHub/Cloudflare/MCP/Skill/Rules

先做只读，再做写入审批：

```text
只读发现
→ 关联 Workspace
→ Agent 使用
→ 用户审查
→ 审批写操作
→ Artifact/审计
```

## 8. 阶段 6：多 Agent 编排和外部渠道

### 工作项

- Coordinator/Worker 角色；
- Agent Team；
- DAG 依赖；
- 模型预算；
- 强模型指挥弱模型；
- 失败重试和降级；
- 定时任务；
- GitHub Webhook；
- QQ/微信/企业微信/飞书/Telegram 及常见渠道的复用型 Channel Adapter；
- 推送和审批链接；
- Artifact 市场和工作流。

### 验收

一个任务可以：

```text
Coordinator 分析目标
→ 使用弱模型做检索/测试
→ 使用强模型做方案/审查
→ 创建多个隔离子任务
→ 汇总结果
→ 生成 Artifact/PR
→ 通过手机或聊天渠道请求审批
```

## 9. 阶段 7：NSGo 全平台能力补齐

### 目标平台

- Windows；
- macOS；
- Linux；
- Android；
- iOS；
- Web。

### 工作项

- 桌面窗口、菜单、托盘和快捷键；
- 手机底部导航和安全区；
- 推送；
- 后台恢复；
- 扫码配对；
- 终端和 Diff 组件评估；
- 文件选择和分享；
- 无障碍；
- 更新和签名。

### 验收

各平台必须完成：

- 登录；
- 查看节点和客户端；
- Session；
- Approval；
- Task；
- 主题和语言；
- 断线恢复；
- 通知；
- 最小窗口/手机尺寸；
- 200% 缩放/读屏或平台等价检查。

## 10. 阶段 8：生产化、能力补齐和旧客户端退场

### 工作项

- E2EE 默认启用；
- 云端可读模式和审计；
- 多组织治理；
- OIDC 完善；
- 计费、套餐和充值；
- 备份恢复；
- Connector 自动升级；
- Marketplace 审核；
- 监控和 SLO；
- 灰度发布；
- React/Tauri 功能迁移；
- 旧数据迁移和兼容窗口；
- 产品改名准备。

### 淘汰旧客户端条件

以下全部完成前，不删除现有 React/Tauri：

- NSGo Web 已覆盖核心流程；
- Windows/macOS/Linux 可运行；
- Android/iOS 真机可用；
- P0/P1 Connector 可用；
- 终端/Diff/文件能力有明确降级；
- 主题/语言一致；
- 数据和设置可迁移；
- 断线恢复和审批可靠；
- 生产灰度通过。

## 11. 任务拆分原则

每个开发任务必须包含：

```text
目标
范围
不做什么
依赖
API/事件变更
权限影响
测试
验收步骤
回滚/降级
```

不得将以下内容混成一个无法回滚的大 PR：

- UI 重写；
- 数据库迁移；
- Connector 新增；
- 加密协议变更；
- 发布配置；
- 文档重写。

## 12. 第一批执行任务

确认方案后，第一批只执行：

1. 锁定名称策略和四类 Manager Client 定义；
2. 建立需求锁定记录；
3. 创建协议和领域类型；
4. 设计 Node/Manager Client/Runtime API；
5. 建立 Capability/Event/Approval 测试；
6. 验证 Go/NSGo 工具链；
7. 创建 NSGo 管理平台 Web PoC；
8. 实现右上角图标工具栏；
9. 重做五组一级导航；
10. 归并设置/连接/账单/管理员入口；
11. 建立主题和 i18n Token；
12. 建立 Sahayi Node Connector 接口；
13. 先接本地 Runtime 和 Herdr；
14. 通过 MVP 验收后继续补齐 Ovis/Orca，并扩展 Kettu、Magpie、CC Switch 和聊天渠道能力。
