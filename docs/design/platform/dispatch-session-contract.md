# dispatch→会话链契约（dispatch-session-contract）

> 性质：域深设计——dispatch（判定分派）到 conversation（目标会话）之间会话生命周期的显式契约：铸造、登记身份、配对时序。ticket 不入本档（剥离 ticket 契约仍成立）；引用方见 §七。
> 状态：现行 · cr-1596 2026-12-05 成文（把代码事实升为契约；origin / channel 双字段裁决）；cr-1597 2026-12-05 落地批落地；cr-1600 2026-12-05 预留插入点落位（票据登记，superagent-tickets-plan §3.0）；cr-1607 2026-12-05 channel 词形补事件源实例（B7 `ac-event-source`，§四 / §七）。
> 读者：动 dispatch 执行体 / session.register / 配对表的人；评估「会话从哪来、归谁、经哪条通道」的人。

## 〇、一句话

**会话先在：dispatch 投递之前，会话已铸造、已登记、身份已定。** conversationId 由发起方铸造，不是投递的返回值。

## 一、动机

「会话怎么诞生」在 dispatch 链上全是代码事实，没有一份设计背书：

| 环节 | 代码事实 | 设计层 |
|---|---|---|
| conversationId 谁铸 | 发起方本地铸 `issueConversationId()`——inbound / WebUI（singles/create 幂等锚，cr-894）/ subagent 三处同模式 | 无 |
| 何时铸 | `dispatchNew` L2252，投递前 40 行 | 无（行序巧合，非承诺） |
| 登记 | `session.register` desk 帧：幂等、首见固化 | 半份（实现级注释） |
| origin 语义 | `agent:qq`——通道 id 借用 agent 位 | 无 |
| 配对时序 | L2272 配对登记先于 L2291 投递 | 无 |
| 会话诞生路径 | 显式（session.register）与隐式（对桶 / 账本首信）并存 | 无 |

仅有的描述还漂了：inbound-channel-plan §5.3 写「复用壳内 spawnToTarget 链、origin:task、不另写会话创建」，现码是宿主侧等价链、origin 词形不同、已另写（cr-1399 设计 → cr-1404 落地分叉，未回写设计）。契约化后：换实现、加校验、插步骤（将来的票登记）都不影响引用方。

## 二、五条契约

| # | 契约 | 内容 |
|---|---|---|
| C1 | **会话先在** | dispatch 任何形态投递前持有 conversationId；`deliver` 的对桶缺省（pairKey 推导）**对 dispatch 禁用**——dispatch 是代理投递（判定者代用户派活），必须显式目的地 |
| C2 | **发起方铸 id** | conversationId 由发起方本地铸造（`ac-envelope-core` `issueConversationId`），无需全局协调；三处投递方同模式 |
| C3 | **登记即入册** | `session.register` 幂等、首见固化；会话身份（agentId / origin / participants / workspace / channel）在登记时定；身份字段的任何重建面必须保全（cr-1534 教训：丢身份字段即被收编进用户会话） |
| C4 | **origin / channel 双字段** | 见 §四 |
| C5 | **配对先于投递** | 信封出宿主前 pending 已登记（宁漏不误的支撑）；信封 `payload.meta` 是透传扩展点——requestId 与票据 id（cr-1600）同路 |

## 三、dispatch 事务序

```
new 形态：      三闸 → 铸会话（issueConversationId + session.register）→ 配对登记 → 投递
continue 形态：  三闸 → 配对登记 → 投递（会话已在，判定者给键）
```

失败归宿：铸会话失败 = dispatch 拒（回执报错，判定者可换目标）；配对登记失败 = 照投，终稿走 expired 路径；投递失败 = 配对 settle（现有语义）。**插入点：铸会话与配对登记之间**——票据登记（superagent-tickets-plan §3.0）的落位，cr-1600 已落位：`TicketTable.register` 在此调用，ticketId 随信封 `meta` 与配对条目下发；记账失败照投无票（fail-soft），语义拒绝（续投已撤回 / 越 scope 的票）= dispatch 拒、零副作用。本契约自身不含票据概念——扩展的失败归宿由各自模块定义，事务序不变。

## 四、origin / channel 双字段（裁决 cr-1596）

| 字段 | 词形 | 语义 |
|---|---|---|
| `origin` | `agent:<判定者 agentId>`（如 `agent:admin`） | 发起方 = 实际执行判定的代理 Agent（全局块 `inbound.reception.agentId` 配置值——cr-1899 前为通道级 `receptionAgentId`；可热切换）——与 subagent 路径同词形，**不再借通道 id**；换判定者后新会话 origin 随之，旧会话不迁移（首见固化，审计事实） |

| `channel`（新增） | `<channelId>@<openid>`（如 `qq@847A5B`；无用户身份的事件源可只给 `<channelId>`，如 B7 事件源适配器的 `git`——`from.id` = 事件源身份，配成与通道 id 同词即得纯 `<channelId>`，cr-1607） | 经哪条通道、代表哪个远程用户开立——**通道权限处理的预留入口**：按通道档位收权（IM 源 allow-sandbox 类裁决）、按 openid 隔离审计、事件源映射 |

兼容性：存量 `agent:qq`（真机批次）首见固化不覆盖；消费面（face-shell 任务会话判据、singles 清单分向）按 `agent:` 前缀判断，不受影响；新条目起用双字段。

## 五、现状对照

| 契约 | 现码 | 状态 |
|---|---|---|
| C1 | `dispatchNew` 铸 uuid 后、`dispatchContinue` 入口断言 `isExplicitConversationId`——缺席即拒（不登记配对、不投递） | 满足（cr-1597 收紧） |
| C2 | `ac-envelope-core` `issueConversationId`；三处同模式 | 满足 |
| C3 | `ac-host-rows/singles-row` `session.register` 幂等首见固化；channel 随 `identityFieldsOf` 在 title.set / update / archive 重建时保全 | 满足（cr-1597 落地） |
| C4 | `dispatchNew` 登记载荷 `origin: agent:<receptionAgentId>` + `channel`（`channelWordOf`：`<channelId>@<openid>`，openid 缺席只给 channelId） | 满足（cr-1597 落地） |
| C5 | 配对登记先于投递；`meta.inboundRequestId` 透传 | 满足 |

## 六、代码映射点（落地批 cr-1597）

| 改动 | 落点 |
|---|---|
| dispatchNew origin 改 `agent:<receptionAgentId>`、payload 增 channel | ac-inbound-row dispatchNew |
| session.register 接受并持久化 channel | ac-host-rows singles-row L575 |
| `SingleMeta` 增 `channel?`；`identityFieldsOf` 保全 | 同上 |
| C1 收紧：dispatch 路径断言 conversationId 显式在场 | dispatchNew / dispatchContinue |
| 测试：双字段登记 / 存量兼容 / 身份字段保全 | 两行定向 vitest |

不依赖 ticket；两处均为宿主侧装载行，生效需 restart_host（cr-1597 已落地并重启生效）。

## 七、引用方

- [superagent-tickets-plan.md](superagent-tickets-plan.md) §3.0（票登记插入点）——ticket 剥离本档仍成立
- [inbound-channel-plan.md](inbound-channel-plan.md) §5.3（dispatch 工具行）
- 将来：B9 timer 落点
- B7 事件源（cr-1607，`ac-event-source`）：channel 词形复用——无用户身份只给 `<channelId>`（如 `git`）

> 变更登记：cr-1596 成文（C1–C5 契约化代码事实；origin / channel 双字段裁决；修 inbound §5.3 三处漂移）；cr-1597 落地批落地（dispatchNew 双字段 / session.register 持久化 channel / C1 断言 / 身份字段保全）；cr-1600 插入点落位（票据登记 fail-soft，事务序不变）；cr-1607 channel 词形补事件源实例（无用户身份只给 `<channelId>`，如 `git`）。
