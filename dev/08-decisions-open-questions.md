# 决策记录：Sahayi 平台方向

> 状态：产品方向已确认，进入技术拆解与分阶段实现
>
> 本文记录用户已确认的 D-001 至 D-012。后续只能对实现细节、许可证、第三方接口稳定性和安全性做技术评审；如发现不可实现或合规阻塞，必须单独提出，不得静默改变产品结构。

## 1. 已确认决策

### D-001：正式名称

正式名称确定为：`Sahayi`。

后续可以继续做品牌、Logo、域名和视觉优化，但代码、文档、客户端和服务器统一以 Sahayi 为当前正式产品名。

### D-002：四类客户端支持方式

Sahayi、Kettu、Ovis、Orca 是四个同级兼容的 Manager Client。

它们需要提供相同的核心管理入口，但允许实际能力存在差异：

- 客户端注册和身份；
- 在线状态；
- Agent/Runtime 发现；
- Session 读取和发送；
- 任务、审批、停止和恢复；
- 工作区、终端和产物；
- 事件和重连。

不同能力必须通过 `Capability`、兼容等级、版本和限制说明展示，不能伪造不存在的能力。

### D-003：服务器部署方式

Workers 和 Go Server/Relay 是分开的部署形态，不要求同时部署：

```text
托管部署：Cloudflare Workers + D1/DO/R2
自托管部署：Go Server + Go Relay + PostgreSQL/S3
```

接受 Workers 缺少部分 Go Server 能力，例如：

- 本地进程控制；
- 本机终端；
- 文件系统；
- 系统级服务；
- 需要长驻进程的本地 Connector。

这些差异通过 `server_capabilities` 明确返回；Worker 不支持的能力显示为 `unsupported`，不能伪装为完整支持。

### D-004：E2EE 默认模式

采用默认 A：

```text
默认 E2EE，用户/组织可以修改为云端可读或混合模式
```

隐私模式：

```text
E2EE
Cloud Readable
Hybrid
```

用户或组织可以修改，但必须：

- 受组织策略和权限控制；
- 显示会话、工作区和历史数据影响；
- 写入审计；
- 允许后续回退；
- 不承诺已被云端读取的明文自动消失。

### D-005：Connector 优先级

Kettu Connector 优先实现可用闭环，但其他管理客户端也必须纳入兼容体系：

```text
第一优先：Kettu Plugin Bridge
并行契约：Sahayi / Ovis / Orca
随后：Codex / Claude Code / CodeBuddy / Herdr / Magpie / CC Switch
```

Kettu 优先不代表只支持 Kettu，也不代表把其他 Connector 永久后置。

### D-006：NSGo 迁移策略

采用立即切换：

- Sahayi 的主客户端直接切换到 NSGo；
- Web 使用 NSGo Web 目标；
- Windows/macOS/Linux/Android/iOS 共用 NSGo 领域逻辑和 UI 设计 Token；
- 现有 React/Tauri 只作为迁移期回退版本；
- 后续不再以 React/Tauri 继续扩展 Sahayi 主客户端能力。

### D-007：Magpie 集成深度

目标是完整支持 Magpie，而不只是“发现本地 Magpie”：

- 优先集成或复用 Magpie 核心功能；
- 支持 Provider、订阅、模型目录；
- 支持路由组、额度耗尽切换、故障转移和意图路由；
- 支持 OpenAI/Anthropic/Gemini 等协议转换；
- 支持用强模型指挥弱模型；
- 支持用量和路由决策可视化；
- 让用户不必额外下载 Magpie 客户端。

技术上先做许可证、依赖和嵌入边界评估：

1. 可独立引用的核心模块优先内置；
2. 不适合嵌入时使用本地 Magpie Connector；
3. 不直接写入 Magpie 私有配置和密钥文件；
4. 不把未经公开的 Magpie 私有结构当成稳定协议。

### D-008：CC Switch 集成深度

目标不是简单对接 CC Switch，而是直接复用 CC Switch 的主要功能：

- Provider；
- MCP；
- Skills；
- Prompts；
- Claude Code/Codex 等 Agent 配置切换；
- Local Routing；
- API 格式转换；
- 故障转移；
- 配置回填。

优先复用 CC Switch 可独立引用的核心模块。若许可证、依赖或架构不允许嵌入，则：

- 在 Sahayi 内实现等价核心能力；
- 通过官方 `ccswitch://` 深链接作为兼容回退；
- 不直接写 `cc-switch.db` 或其他私有数据库；
- 不要求用户额外安装 CC Switch 才能使用 Sahayi 的主要模型管理能力。

### D-009：聊天渠道

目标范围是全部常见渠道，不以只支持一个平台作为最终目标：

- QQ；
- 微信；
- 企业微信；
- 飞书；
- Telegram；
- 其他常见 Bot/机器人平台。

原则：

- 参考成熟 Bot、Channel Adapter 和开源实现；
- 优先复用成熟协议和机器人框架；
- 不重复造底层消息平台轮子；
- Sahayi 只负责账号绑定、权限、Session/Task 映射、审批和审计；
- 高风险操作必须跳转到安全审批界面，不能只靠聊天文字确认。

### D-010：GitHub 和 Cloudflare 写权限

GitHub、Cloudflare 等写权限可控制，采用权限模式和范围策略：

```text
Always Ask
Accept Edits
Plan
自动
Don't Ask
Bypass Permissions
Full Access
```

权限模式必须结合：

- Organization；
- User；
- API Key；
- Manager Client；
- Agent；
- Workspace；
- Session；
- GitHub Repository；
- Cloudflare Account/Project。

规则：

- `Plan` 只读和规划；
- `Accept Edits` 允许受限工作区编辑；
- `Always Ask` 对高风险动作逐次审批；
- `自动` 由组织/Workspace 策略判断；
- `Don't Ask` 不代表绕过硬性拒绝；
- `Bypass Permissions` 和 `Full Access` 默认隐藏或禁用；
- push、PR、merge、部署、密钥修改、删除等操作可独立控制；
- 所有模式切换和写操作必须审计。

### D-011：平台与 Manager Client 的边界

修正定义：

手机、平板、PC、Web 都是 Manager Client，不再单独称为“用户管理端”。

一个 Manager Client 可以：

1. 直接充当 Agent，提供基本对话、CLI/聊天模式和任务入口；
2. 管理本机 Agent，例如 Codex、Claude Code、CodeBuddy；
3. 管理远程设备上的 Agent；
4. 管理其他 Manager Client，例如 Sahayi、Kettu、Ovis、Orca；
5. 通过服务器访问组织、用户、模型、计费、权限、工作区和审计。

服务器仍然负责：

- Organization/User/Role/OIDC；
- Provider/Model/Usage/Billing；
- 策略和权限；
- Node/Manager Client/Runtime 注册；
- Session/Task/Approval/Event；
- Relay、推送、渠道和审计。

Manager Client 负责：

- 本机/远程管理操作；
- Agent 和会话；
- 工作区、终端和产物；
- 直接对话和 CLI/聊天模式；
- 其他 Manager Client 的连接和控制；
- 本地 Connector。

### D-012：组织与用户计费

采用 C：细粒度预算和成本控制。

参考 sub2api 的组织、用户、Provider、API Key、模型、倍率和用量管理，新增 Workspace 和 Session 层：

```text
Organization
  → User
    → API Key
      → Provider / Model
        → Workspace
          → Session
```

每层支持：

- 额度/预算；
- 倍率；
- 请求次数；
- Token；
- 并发数；
- 单次任务成本上限；
- 时间窗口；
- 允许的 Provider/Model；
- 超额后的拒绝、降级或审批。

会话发起前参考 Kettu 的成本提示设计，展示：

- 当前模型和 Provider；
- 预计输入/输出 Token；
- 预计成本区间；
- Organization/User/API Key/Workspace/Session 剩余预算；
- 可能触发的模型降级、审批或拒绝。

## 2. 当前实现状态和仍需技术确认

产品方向已锁定，但以下实现状态必须如实标注：

- Manager 连接现已使用 X25519 握手和 AES-GCM 应用层会话帧；Kettu 本机插件另有 loopback secret；
- 旧的文件/会话兼容帧仍可能是明文，不能把所有历史远程路径统称为 E2EE；
- UI 会根据节点 Connector/协议能力显示真实的应用层加密状态；
- Kettu v1 审批 ID 与会话 ID 无可靠关联，Sahayi 只提示回原管理器确认，不伪造允许/拒绝；
- Workers 和 Go Server 的能力差异通过 capabilities 返回，不支持的功能不能伪装成功。

以下不是重新决策，而是执行前的技术验证：

1. Magpie 核心模块的可嵌入边界、许可证和依赖；
2. CC Switch 核心模块的可嵌入边界、许可证和依赖；
3. Kettu Plugin API 可覆盖的会话、审批和网络能力；
4. Ovis/Orca 当前版本的公开 SDK/CLI 稳定性；
5. QQ、微信、企业微信、飞书、Telegram 的成熟 Bot Adapter 选择；
6. NSGo 当前版本对终端、编辑器、Diff、推送和后台恢复的实际支持；
7. Workers 和 Go Server 的能力差异矩阵；
8. E2EE 与组织审计、云端搜索、计费明细之间的取舍；
9. GitHub/Cloudflare 最小权限和审批策略；
10. 组织/用户/API Key/模型/Workspace/Session 预算的计费落库方案。

## 3. 执行闸门

下一阶段可以开始，但必须遵守：

- 先建立 Runtime/Manager Client/Capability/Event/Approval/Cost 契约；
- 先实现 NSGo Sahayi Manager Client Shell；
- Kettu Connector 作为第一优先级外部 Connector；
- Magpie 和 CC Switch 先做核心复用评估，再决定嵌入方式；
- 不修改 Kettu/Orca 源码；
- 不把第三方私有数据库或私有 Relay 当成正式协议；
- 任何 GitHub/Cloudflare 写操作都必须受权限模式控制；
- 每阶段完成可运行验收后再扩大范围。
