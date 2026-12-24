# 安全、隐私与运维方案

> 状态：产品方向已确认，技术细节按执行前评审
>
> 本文是设计基线，不等同于已经完成安全审计。

## 1. 信任边界

```text
用户设备
├── 手机/平板/PC/Web Manager Client
├── Sahayi/Kettu/Ovis/Orca 管理客户端
├── Agent 进程
├── 工作区文件
├── 第三方凭证
└── 本地模型网关

服务器
├── 组织和用户元数据
├── 权限策略
├── 事件中继
├── 加密会话/事件
├── 计费和用量
├── Artifact 元数据
└── 可选云端可读内容

第三方服务
├── GitHub
├── Cloudflare
├── 模型 Provider
├── 聊天渠道
└── 插件/Skill/MCP 来源
```

默认情况下，服务器不应成为用户代码、完整会话和第三方凭证的明文信任边界。

## 2. 身份和组织安全

### 2.1 登录

支持：

- 现有账号体系；
- OIDC；
- 组织级 OIDC Provider；
- Provider 映射 email/domain/group；
- 组织邀请和成员审批；
- MFA/IdP 策略透传。

### 2.2 Token

- Access Token 短期有效；
- Refresh Token 可撤销、轮换和绑定设备；
- OIDC state/nonce/PKCE；
- 不把 Token 放入 URL；
- 不在日志记录完整 Token；
- 外部渠道使用独立短期签名凭证。

### 2.3 组织隔离

所有资源查询必须包含：

```text
organization_id
subject_user_id
resource_owner_id
workspace_scope
```

服务端不能只依赖前端传来的组织 ID，必须从认证上下文和资源关系重新校验。

## 3. 设备和客户端身份

### 3.1 配对

```text
1. 用户登录服务器
2. 生成一次性配对码/二维码
3. 管理客户端显示配对确认
4. 客户端生成设备密钥
5. 服务器保存公钥和设备元数据
6. 服务器签发短期连接票据
7. 客户端主动建立 WSS
8. 用户可在服务器撤销设备
```

配对码：

- 单次使用；
- 短时有效；
- 服务端只保存哈希；
- 绑定组织、用户和预期客户端类型；
- 展示设备名、平台和位置提示；
- 失败次数有限制。

### 3.2 客户端撤销

可单独撤销：

- Manager Client 设备；
- Sahayi 客户端；
- Kettu/Ovis/Orca Connector；
- Agent Connector；
- 聊天渠道绑定；
- OAuth Provider。

## 4. 端到端加密

### 4.1 默认模式

目标默认使用端到端加密，服务器只转发和保存必要密文。当前版本已为 Manager Client 请求加入 X25519 + AES-GCM 应用层会话帧；旧 remote 文件/会话兼容帧仍需按能力标识，不得在 UI 中统一宣称为 E2EE。

```text
Manager Client ⇄ 服务器 Relay ⇄ Manager Client/Node ⇄ Agent
       \\__________ 应用层加密帧 __________//
```

加密层应覆盖：

- Session 内容；
- Agent 输出；
- Tool 输入/输出；
- 文件内容；
- 终端内容；
- 审批上下文中的敏感信息；
- Artifact 内容。

### 4.2 隐私模式可配置

默认使用端到端加密，但隐私模式不是不可修改的固定开关。组织管理员可以允许或强制模式，用户可以在组织允许的范围内切换：

```text
E2EE                服务器只转发/保存密文
Cloud Readable      服务器可以读取会话/事件，用于搜索、审计、摘要和成本分析
Hybrid              会话默认 E2EE，用户明确选择的工作区或 Session 可读
```

模式切换必须：

- 明确显示影响范围；
- 记录审计；
- 需要组织/用户相应权限；
- 不自动解密历史数据；
- 支持回退，但不能承诺已被读取的明文在服务器上自动消失；
- 在成本预览和外部渠道中显示当前隐私模式。

### 4.3 云端可读模式

用户/组织可以主动开启云端可读模式，用于：

- 云端全文搜索；
- 云端摘要；
- 组织审计；
- 用量分析；
- 合规保留；
- 跨设备内容索引。

开启时必须：

- 明确提示信任范围；
- 记录策略变更审计；
- 支持组织强制策略；
- 支持回退到 E2EE；
- 说明已有数据是否仍保留云端明文。

## 5. 密钥管理

### 5.1 密钥类型

```text
用户登录密钥
设备身份密钥
客户端连接密钥
Session 临时密钥
组织加密密钥
Provider API Key
GitHub Token
Cloudflare Token
渠道凭证
插件/MCP Secret
```

### 5.2 存储

- Node 本地使用系统密钥环或加密文件；
- iOS/Android 使用 Keychain/Keystore；
- Web 使用短期会话，不在 localStorage 保存长期密钥；
- Workers Secret/环境变量保存平台级密钥；
- R2/D1 不保存未加密第三方 Token；
- 日志和错误栈脱敏。

## 6. 权限和审批

### 6.1 权限层

```text
平台策略
组织策略
用户角色
工作空间策略
管理客户端策略
Agent 策略
会话指令
```

下层不能绕过上层拒绝。

权限模式必须在服务器策略之上生效，前端不能通过切换模式绕过服务器拒绝。

### 6.2 权限模式

```text
Always Ask
Accept Edits
Plan
自动
Don't Ask
Bypass Permissions
Full Access
```

规则：

- `Always Ask`、`Accept Edits`、`Plan`、`自动`、`Don't Ask` 是普通策略选项；
- `Bypass Permissions` 和 `Full Access` 是高风险选项，默认隐藏或禁用；
- 组织管理员可以禁止或限制模式；
- 每个 Session 记录有效权限模式、来源和变更历史；
- 聊天渠道不能默认授予 `Full Access`；
- 高风险模式必须显示范围、预算、隐私模式和审计提示。

### 6.3 Approval Policy

```text
deny_all
read_only
workspace_write
safe_commands
ask_each_time
ask_by_pattern
trusted_session
admin_only
```

策略判断输入：

- Actor；
- Organization；
- Manager Client；
- Runtime；
- Agent；
- Workspace；
- Command/File/Tool；
- 目标网络；
- 当前任务；
- 来源渠道。

### 6.3 审批不可伪造

- 审批由服务器生成 request ID；
- 响应必须绑定用户、设备和原始请求；
- 过期审批不可使用；
- 已处理审批不可重复执行；
- 聊天渠道只发送安全审批链接或受限卡片；
- 高风险操作必须可查看完整上下文。

### 6.4 预算和成本控制

预算必须支持以下层级：

```text
Organization → User → API Key → Model → Workspace → Session
```

每层可设置：

- 金额上限；
- Token 上限；
- 请求次数；
- 并发数；
- 时间窗口；
- 单次任务上限；
- 超额后的拒绝、降级或审批策略。

成本预览至少显示：

- 当前 Provider/Model；
- 预计 Token 或请求量；
- 预计成本区间；
- 当前 Session/Workspace/User/API Key/Organization 剩余预算；
- 可能触发的模型降级、审批或拒绝。

## 7. 插件、Skill、MCP 安全

### 7.1 安装前检查

展示：

- 来源；
- License；
- 版本；
- 权限；
- 网络目标；
- 文件访问；
- 命令执行；
- 是否读取密钥；
- 是否有安装脚本；
- 最近发布和审计状态。

### 7.2 运行时隔离

- 插件权限声明；
- 网络域名白名单；
- 文件路径范围；
- 工具调用配额；
- CPU/内存/超时限制；
- 崩溃隔离；
- 禁止默认访问组织全量数据。

## 8. 外部渠道安全

QQ、微信、企业微信、飞书、Telegram 统一经过 Channel Adapter：

- 验证 Webhook 签名；
- 校验时间戳和 nonce；
- 防重放；
- 绑定用户与组织；
- 群聊默认只返回脱敏摘要；
- 不在群聊发送完整代码和密钥；
- 高风险操作跳转到客户端审批页；
- 渠道断开可单独撤销。

## 9. 审计

记录：

```text
登录
OIDC 登录
设备配对
客户端注册
权限变化
Provider/Model 变化
Session 创建/恢复/停止
Agent 命令
Tool Call
Approval 请求/响应
文件写入
终端命令
Git push/PR/merge
Cloudflare 部署
插件/Skill/MCP 安装
聊天渠道动作
计费和额度变化
```

审计事件必须包含：

```text
organization_id
user_id
actor_type
client_id
node_id
manager_client_id
runtime_id
session_id
task_id
request_id
result
risk_level
created_at
```

默认不把完整敏感内容写入审计，只保存哈希、摘要和引用。

## 10. 可靠性

### 10.1 连接

- 指数退避重连；
- 票据过期停止重试并要求重新授权；
- 心跳和最后在线时间；
- 断线前未确认的命令标记未知；
- 写操作使用幂等键；
- 重连后基于 sequence 补事件；
- 无法补偿时返回快照并提示可能丢失的时间段。

### 10.2 任务

任务状态：

```text
pending
running
blocked
succeeded
failed
canceled
unknown
```

失败重试必须区分：

- 网络临时错误；
- Provider 限流；
- 权限拒绝；
- Agent 崩溃；
- 用户取消；
- 工作区冲突；
- 不可重试写操作。

### 10.3 备份

- 组织配置定期备份；
- 关键操作前自动备份；
- Artifact 支持生命周期；
- 数据库迁移有回滚策略；
- 设备密钥不能通过普通数据备份恢复；
- E2EE 数据备份必须同时管理密钥恢复流程。

## 11. 监控和 SLO 基线

需要观察：

- API 成功率；
- Relay 连接成功率；
- Node 在线率；
- 事件延迟；
- Session 恢复成功率；
- Approval 延迟；
- Connector 错误率；
- Provider 错误/限流率；
- 任务成功率；
- Artifact 生成失败率；
- 聊天渠道 Webhook 失败率。

任何 SLO 数值需在有真实基线后确认，不先编造绝对目标。

## 12. 发布和回滚

### 12.1 发布顺序

```text
Connector 兼容测试
→ API/事件兼容测试
→ 单租户内部验证
→ 小比例节点灰度
→ 观察错误率和重连率
→ 扩大范围
→ 全量
```

### 12.2 回滚

- Worker 版本可回滚；
- Go Node 保持旧协议至少一个兼容窗口；
- Connector 独立回滚；
- 事件 schema 向后兼容；
- 数据迁移前备份；
- 不因客户端升级强制终止 Agent 长任务；
- 失败版本标记为不可用并阻止继续配对。

## 13. 安全验收清单

- [ ] 组织隔离测试通过
- [ ] OIDC state/nonce/PKCE 测试通过
- [ ] 设备配对单次/过期/撤销测试通过
- [ ] Token 和 Key 日志脱敏
- [ ] E2EE 帧不可被 Relay 直接解析
- [ ] 云端可读模式有明确确认和审计
- [ ] Approval 过期和幂等测试通过
- [ ] 插件权限拒绝测试通过
- [ ] 外部渠道重放攻击测试通过
- [ ] 文件和终端路径边界测试通过
- [ ] GitHub/Cloudflare Token 最小权限
- [ ] 断线重连和事件补偿测试通过
- [ ] 数据库迁移和回滚演练通过
