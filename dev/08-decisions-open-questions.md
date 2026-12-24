# 决策记录与待确认问题

> 状态：需要用户确认
>
> 本文是执行前的决策闸门。未确认的内容不能被实现阶段当作既定需求。

## 1. 已明确的产品方向

以下来自用户明确要求，作为当前方案基线：

| 决策 | 当前结论 |
|---|---|
| 当前项目名 | `Sahayi` 是当前工作名，后续可以重新命名 |
| 文档位置 | 详细方案放在 `dev/` |
| 产品优先级 | 先做云端管理平台，后续做自建 App |
| 兼容客户端 | Sahayi、Kettu、Ovis、Orca 是四个兼容的 Agent 管理客户端 |
| 结构 | 手机/平板/PC 用户管理端 → 服务器 → 管理客户端 → Agent → 会话 |
| 平台模型 | 平台/组织 → 用户 → 管理客户端 → Agent |
| 能力方向 | 参考 Kettu、Sahayi、Orca，并增加 GitHub、Cloudflare、MCP、Skill、Rules、产物、定时任务、市场、用量和聊天渠道 |
| 模型管理 | 支持 Magpie、CC Switch 等模型切换管理能力 |
| 调度逻辑 | 支持强模型指挥弱模型完成子任务 |
| 第三方约束 | 禁止重复造轮子，禁止修改 Kettu/Orca 源码，优先插件等方式接入 |
| UI 方向 | 美观、主题、插件、市场和多端一致 |

## 2. 必须确认的产品决策

请在评审后给每项一个选择或修改意见。

### D-001：正式名称

当前工作名是否继续使用到第一阶段完成？

```text
推荐：继续使用 Sahayi 作为内部项目名和第一阶段可见名，正式品牌名后置。
```

影响：包名、域名、客户端显示名、协议字段和文档引用。

### D-002：四类客户端的“相同支持”

“相同支持”采用以下定义是否正确？

```text
相同的核心管理入口和协议：客户端注册、Agent 发现、Session、输出、发送、停止、审批、工作区、事件和状态。
具体客户端不具备的能力由 Capability 明确降级，而不是伪造支持。
```

影响：前端抽象、Connector、测试和用户预期。

### D-003：服务器部署优先级

```text
A. Cloudflare Workers 托管优先
B. Go Server 自托管优先
C. Cloudflare + Go Server 混合优先
```

推荐：C。Workers 做默认 Control Plane，Go Server/Relay 提供自托管和本地长连接能力。

### D-004：E2EE 默认模式

```text
A. 默认 E2EE，用户可选云端可读
B. 默认云端可读，组织可选 E2EE
C. 由组织管理员强制决定
```

推荐：A；企业组织可由管理员强制 B 或 A。

### D-005：第一批客户端 Connector

```text
A. Sahayi + Herdr + Codex/Claude/CodeBuddy
B. 同时完成 Sahayi/Kettu/Ovis/Orca 四端
C. 先只做 Sahayi，第三方后置
```

推荐：A 作为可交付 MVP，同时建立 Kettu/Ovis/Orca Connector 骨架和兼容契约；不建议四个客户端一开始同时做到完整交互。

### D-006：NSGo 迁移策略

```text
A. 立刻替换 React/Tauri
B. NSGo Web PoC 与 React/Tauri 并行
C. 先继续 React/Tauri，NSGo 最后迁移
```

推荐：B。管理平台优先，但保留当前客户端回退。

### D-007：Magpie 集成深度

```text
A. 仅本地发现和模型目录同步
B. 加上本地模型调用和路由决策可见
C. 远程控制 Magpie Provider/订阅配置
```

推荐：B。不要直接写 Magpie 配置文件；C 需要 Magpie 官方稳定远程 API 后再评估。

### D-008：CC Switch 集成深度

```text
A. 只提供 ccswitch:// Provider 深链接
B. 增加 MCP/Prompt/Skill 深链接
C. 直接同步 CC Switch 数据库
```

推荐：B；禁止 C。

### D-009：聊天渠道范围

第一期是否同时支持：

```text
QQ / 微信 / 企业微信 / 飞书 / Telegram
```

推荐：先做一个 Channel Adapter 和一个渠道 PoC，再批量复制；不建议第一期五个平台同时上线。

### D-010：GitHub 和 Cloudflare 写权限

```text
A. 第一阶段只读
B. 写入必须审批
C. 默认允许工作区范围内写入
```

推荐：A → B 分阶段。任何部署、push、PR、merge、密钥和删除动作不允许默认无审批。

### D-011：平台与管理客户端的边界

是否确认：

```text
服务器负责组织、用户、模型、计费、策略、事件和索引；
Manager Client 负责本地 Agent 管理、工作区、终端和执行；
手机/平板/PC 是用户管理端，不等于某一种 Manager Client。
```

推荐：确认。

### D-012：组织与用户计费

```text
A. 只做组织级额度
B. 组织 + 用户额度
C. 组织 + 用户 + Workspace + Agent/Model 细粒度预算
```

推荐：先 B，协议预留 C。

## 3. 重要的撤销条件

以下情况出现时必须暂停扩展范围并重新评审：

- 第三方没有稳定公开接口，只能逆向；
- 许可证边界不允许分发 Connector；
- E2EE 与云端审计需求冲突但没有组织策略；
- NSGo 终端/编辑器跨平台体验无法达到验收；
- Connector 能力无法保持幂等和事件顺序；
- 任何写操作无法提供审批、审计和回滚；
- 统一 UI 导致真实能力差异被隐藏；
- 为兼容第三方而需要复制其主体源码；
- 服务器和 Node 的权限边界无法双重校验。

## 4. 用户确认格式

可以直接回复：

```text
D-001：保留 Sahayi 作为工作名
D-002：确认
D-003：C
D-004：A
D-005：A
D-006：B
D-007：B
D-008：B
D-009：先做企业微信
D-010：A → B
D-011：确认
D-012：B
```

也可以只指出需要修改的条目。
