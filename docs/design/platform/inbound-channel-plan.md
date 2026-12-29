# 入向通道行与前台路由层设计（inbound channel & reception）

> 性质：域深设计——QQ/微信等外部 IM 消息进入 AgentChat 的通道机制与前台路由层的完整形态
> 状态：现行 · cr-1356 2026-11-27（演进批：outbound 独立段、reply/notify、非阻塞时序、前台归位宿主；前身 cr-1355）· cr-1399 2026-11-28（对照源码重评估：配对键改 conversationId + run 绑定、dispatch new 复用 spawnToTarget、终稿捕获宿主观察面、低权要求定义——前置端点会话统一 cr-1364~1396 已落地）· cr-1400 2026-11-28（P1 落地：ac-inbound-core 纯库——契约 + 配对状态机 + 分片 + 白名单 + 退避，35 用例全绿）· cr-1592 2026-12-05 任务账归通道行、cr-1595 命名统一 ticket（§4.3；决策见 [superagent-architecture.md](superagent-architecture.md)）· cr-1596 2026-12-05 dispatch→会话链契约化（§5.3 漂移修正；见 [dispatch-session-contract.md](dispatch-session-contract.md)）· cr-1601 / cr-1602 / cr-1603 2026-12-05 InboundMessage 增作者类型 / 线程键（§4.1）、`custody` 配置（§8）、`inbound/tickets` 按线程查询（§9）· cr-1604 2026-12-05 timer 投判定会话（§2.3 服务面 `deliverTimerWakeup`：通道共享键 + queue + 委派账同卷）· cr-1607 2026-12-05 事件源适配器纯库（§3 适配器行 / §4.1 拉取式与作者类型映射）· cr-1613 2026-12-06 看护配置改相位阈值（§8 `custody` 行）· cr-1610 2026-12-06 ask 去挂起（§4.1 origin 行）· cr-1622 2026-12-06 对账补结（§4.2 硬性约束「pending 关闭」行、§7.1 / §7.2 终稿帧丢失的恢复路径）· cr-1623 2026-12-06 判定条目落驱动信封 id（§4.2 约束行）· cr-1861 2026-12-19 timer 投判定会话段随全局定时任务退役（`inbound.deliverTimerWakeup` 撤）· cr-1900 2026-12-20 判定会话全局一条（[reception-global-session-plan.md](reception-global-session-plan.md) 落地：判定者是职位——`inbound.reception` 全局块、通道级判定者键与 `userIsolation` 退役、跨源不并批、通道与判定会话生命周期解耦；§2.2 / §2.3 / §5.1 / §5.2 / §7.4 / §8 / §11）· cr-1902 2026-12-20 路由模板 `model` 物化（§8 `route.templates`——模板级模型选择：新会话按模板指定模型跑，承接 P1.5 ③ 快照面；连接 / 清单校验在派发闸③）· cr-1908 2026-12-21 通道出口显式配置（§3 事件源出向 / §4.1 `send` 可选面 / §7.4 出口路由 / §8 `egress`）· cr-1913 2026-12-21 适配器注册面与扩展点（§3：`ctx.inbound.registerAdapter` + 宿主面插件行 + `settleAdapters` 收束时序）· cr-2168 2026-12-29 设置面（§8 判定职位四键声明化 + 通道清单专属编辑器 ac-client-ui-inbound / §9 `inbound/channels` 读面：每条配置通道的运行态与未启原因）· cr-2169 2026-12-29 判定职位系统指定面（§5.1 低权双判据退役——只校存在性、工具面恒系统清单；§8 reception 块 `tools` / `workspace` 退役、判定工作区 <数据根>/reception-workspace 自动登记）
> 读者：实施 ac-inbound-core / ac-inbound-row / 前台路由层的开发者；配置通道的运营者（启用步骤见 [inbound-enablement.md](inbound-enablement.md)；设计条款 → 代码落点对照见 [inbound-implementation-map.md](inbound-implementation-map.md)）

## 名词表

| 名词 | 定义 | 备注 |
|---|---|---|
| 通道（channel） | 一个外部 IM 平台的接线实例（如一个 QQ bot） | 行配置的一个条目 |
| 适配器（adapter） | 平台协议实现（QQ 官方 bot / 微信 / …） | 纯库，实现 ChannelAdapter 契约 |
| 前台（reception） | 宿主侧通道域的判定职能：入站消息的语义判定与分派，兼任务记账（§4.3） | 非任何 Agent 实体；系统已有 ac-router（纯转发包）为真实实体，本域不复用该词 |
| 判定 Agent（reception agent） | 执行判定 run 的 Agent，全局块 `inbound.reception.agentId` 指定（cr-1899：判定者是**职位**不是 Agent——一个职位一份，通道只带入口属性） | 可热切换（重校验 + 重登记）；判定历史与任务账都不随行（归宿主侧两本账 + 全局判定会话 uuid 不变）；用完即弃的工作台 |
| 判定 run | 一次轻量 run：读 pending 表与会话近况，产出 dispatch 决策或直答 | 每条入站消息一次 |
| 目标会话（target session） | 任务实际执行的会话（single/pair/g） | 现有会话类型，零通道知识 |
| 路由模板（route template） | 运营者预定义的会话配置组合（模型/思考/实验键/approval 档缺省） | dispatch 的 new 形态参数 |
| 配对表（pairing table） | 宿主数据根、通道行私有的持久化状态：requestId → {来源三元组, 目标 conversationId, 绑定 runId?, 状态} | 前台连续性与多任务配对的唯一事实源；requestId 是本表主键，但终稿配对经 conversationId + runId（§4.2） |
| 配对状态机（pairing state machine） | 配对表条目的状态转移语义 | 按 requestId 多任务并存 |
| 任务账（ticket ledger） | reception 的第二本账：ticketId → {scope, status, round, decision, dispatches[], blockers[]}，管理任务生命周期与派活成员 | 业务账，可摘——摘除不影响 IM 链路；`ac-ticket-core` 纯库 + 通道行装配，与配对表互不读字段（§4.3） |
| 来源三元组 | channel + openid + msgRef（被动回复锚） | outbound 回程路由键 |
| pending | 已投递、终稿未回的分派 | 判定 run 的输入之一 |
| run 绑定（run binding） | pending 与目标会话内具体 runId 的对应关系，由 run-started 帧的 runMeta 回传建立 | 终稿归属的确定性依据（§4.2）；steer 形态无绑定 |
| 档位上限（maxApprovalTier） | 通道可路由会话的 approval 档上限 | 按投递源区分（IM 源 allow-sandbox） |
| 死信（dead letter） | 判定无法产出分派时的降级回复 | 告知用户改用显式指令，记日志 |

## 1. 设计目标

把「外部平台消息」变成「会话投递」，把「会话终稿」变成「平台消息」：
以可装配、可配置的行形态实现，取代旁路进程形态。

与现有入向源的关系：

| 现有形态 | 触发源 | 方向 |
|---|---|---|
| ac-timer-core + 宿主 timers 行 | 时间 | 单向（无回复） |
| ac-source-core（fs-source） | 文件系统 | 单向（无回复） |
| 本设计（inbound） | 外部 IM | 双向（驱动 + 回复闭环） |

双向闭环要求「回复哪条消息」的配对状态与「收到哪条消息」同处一行——
入向与出向不拆行。

## 2. 总体结构

三层结构，前台归位宿主后各层职责：

```
宿主侧：通道行（机制全量）
  适配器收发 · 白名单 · 退避 · 分片 · 配对表（含判定历史）· 任务账（可摘，§4.3）
  判定投递（deliver → 判定 Agent 的壳 run）· outbound 回程路由
壳侧（任意 Agent）：
  判定 run（轻量、可热切判定者、用完即弃）· 目标会话 run（照常）
```

判定职能在宿主与壳之间的分工：判定智能租用任意 Agent 的 run，
机制状态恒在宿主。判定 run 是一次普通 run（投递驱动），产出 dispatch
决策或直答；配对表与出向路由不依赖任何 Agent 的存在。

### 2.1 时序（非阻塞）

宿主到壳的投递命中跨壳路径：deliver 即返 kind:'sent'（受理），run 的
收束由终稿事件异步通知——等待者恒为宿主的配对状态机，不是任何 run：

```
宿主（通道行）              判定 Agent 壳                 目标 Agent 壳
──────────────             ─────────────                 ─────────────
收 QQ msg → 白名单
投递判定消息 (sent) ──────► 判定 run 起跑
                           dispatch 工具调用 ◄── 行内三闸+spawnToTarget/deliver
                           ← dispatch 回执（受理凭据 {requestId, conversationId}）
                           说话（直答/ack）/ 收束
run-started 帧(runMeta.requestId) ── 绑定 pending.run
终稿事件(conversationId+run) ──回发 QQ
                           （run 已结束，与目标无涉）   目标 run 起跑…
run-started 帧 ── 绑定 pending.run         ◄── 目标 run 起跑
终稿事件(conversationId+run) ──回发 QQ + 关 pending ◄── 目标 run 收束
```

推论：

| 推论 | 内容 |
|---|---|
| dispatch 非阻塞 | 工具回执 = {requestId, conversationId} 受理凭据，非任务结果 |
| 判定 run 不等待目标 | 判定 run 结束时 pending 仍在飞；等待者是配对状态机（事件消费者） |
| 并发天然成立 | 多 pending 各自独立，无互相等待 |
| 通道知识不出宿主 | 判定/目标会话均无通道词汇；来源知识全在配对表。通道行经投递 meta 带的 requestId 是本表主键，不是通道词汇（目标会话零解读） |
| 终稿归属确定性 | pending 经 run-started 帧（透传投递 meta）绑定到具体 runId，run/settled 按 run 归属——多源驱动同一会话不靠时间戳或宁漏不误（§4.2） |

### 2.2 可摘除性

摘通道行：外部消息无人收发，判定 Agent 退化为普通 Agent（WebUI 直聊），
配对表与任务账一同冻结。摘判定 Agent（换人）：改全局块 `inbound.reception.agentId`
热生效（重校验 + 重登记刷新注册表），判定会话 uuid、判定历史与任务账在宿主侧不随行。
摘任务账（§4.3）：收发 / 判定 / 派活 / 回发不变。任一目标会话摘除不影响其他目标；
通道启停 / 热重载不碰判定会话（cr-1899 生命周期解耦——零通道在场判定会话仍在）。

### 2.3 账本三态与前台会话契约（cr-1437 / cr-1438）

**账本三态**（会话账的记账形态由通信形态决定）：

| 通信形态 | 方向性 | 记账形态 |
|---|---|---|
| 对等 a~b（user⇄agent 直聊） | 逐消息翻转（双方都可发起） | 两端各一 `sessions/<a~b>`，收发混记——各持一本即正确终态 |
| 委托（subagent） | 会话级固定（父发起/子承接） | 父 `delegations/<uuid>` + 子 `sessions/<uuid>` 按角色分流 |
| 通道（IM/timer） | 会话级固定 **且发起方无域** | **显式注册双端位置**（cr-1437 表）——位置不可从域推导 |

显式注册的作用域原则：**只补「位置不可推导」的场景**（发起方无域）；可推导场景（对等/委托）保持隐式契约不动。

**前台（reception）与入住 Agent 能力无关**——判定者可随意替换。支撑
替换的两个固化面：

**能力面固化**：判定会话的工具面由系统清单 `DEFAULT_RECEPTION_TOOLS`
（`ac-inbound-row/src/config.ts`；cr-2169 前可经全局块 `inbound.reception.tools`
配置，cr-1899 前住通道配置 `receptionTools`）经首投信封 meta.tools 固化到
会话快照（见 §5.1）——即使入住 Agent 不装载任何前台能力，判定会话内恒有
前台工具面。

**工作记忆固化**：上下文随会话走、不随 Agent 走。推论：**前台会话是
全局唯一且长滚动的会话**（cr-1899：键 = 恒定 uuid，`meta/inbound-reception.json`
形态 `{ "reception": "<uuid>" }`——换判定者不裂、通道启停不碰；此前每通道一条、
`userIsolation` 时每 openid 一条）。落盘契约：

- **reception 域 = 通道两端账本全集**（cr-1438 双端账本）：
  `reception/sessions/<uuid>/`（前台端——判定投递/run 轨迹/终稿）+
  `reception/delegations/<uuid>/`（通道端——入向消息 + 出向回执同卷，
  通道作为发起方的通信卷宗；通道行经 ExternalLedgerWriter 纯库面记账，
  fail-soft 与收发解耦）；
- 寻址经重定向表 `meta/session-redirects.json`（uuid → 双端目录，
  **只增不改**——跨进程单源，宿主通道行写 / 各壳读，mtime 前进即重读）；
- 换判定者 = 零迁移：新判定者的壳查表命中同一真身目录，账本/快照/
  归档连续；
- 寻址单源 `resolveDir(role, uuid)`（ac-ledger）：重定向表命中即表值，
  否则布局根拼 uuid。布局根按角色可配（sessionRootOverride /
  delegationRootOverride——物理目录架构调整的统一改点）；归档/inbox
  恢复/idle 探针等扫描面经 sessionRoots() 并入重定向域根——长滚动
  会话的归档压缩防线天然穿透（对两端账本都生效）。

**timer 委派账（cr-1438 场景 3 修复）**：机制发起的投递同样开委派卷——
timer 唤醒投 `<agent>~<agent>` 自会话时，开卷 `agents/<agent>/
delegations/<agent>~<agent>`（发起方 timer 无域，与接收方同域）。
此前全系统 delegations 无任何自会话键卷——双端账本在 timer 链断链。

长滚动的配套：宿主归档压缩对判定会话照常生效（上下文有界）；配对表
的判定摘要供给判定者换人后的连续性（§5.2）。

## 3. 分层与包

| 层 | 包 | 内容 | 依赖 |
|---|---|---|---|
| 纯库 | ac-inbound-core | 通道契约类型、配对状态机（requestId 多任务并存）、文本分片、白名单匹配、退避策略计算 | 零 cordis |
| 行 | ac-inbound-row | 宿主装配：适配器收发；判定投递；终稿事件订阅 → outbound 路由；dispatch/conversations/reply/notify 工具与路由模板物化；RPC 面 | cordis |
| 适配器 | ac-im-qqbot / ac-im-wechat / ac-event-source … | 平台协议 | 纯库，实现 ChannelAdapter |

适配器是数据不是行：新增 IM 平台 = 新增适配器包，不改行。

**适配器注册面与扩展点（cr-1913）**：行提供 `ctx.inbound.registerAdapter(id, factory)`
服务面（对齐 `ctx.llm.register` 形态——注册随调用方 fiber 生命周期，行卸载自动撤注册并
停掉用它的通道；重名 fail-loud，内置 qqbot / webui / system 是同一注册面的第一个提供者
——system = 系统内部源的虚拟通道，告警枢轴经 deliverSystem 入站，cr-2015）。
第三方适配器经**宿主面插件行**注册：插件 manifest 声明 `permissions: ['host']` +
`provides.inboundAdapters: ['<id>']` + 一条 `rows` 条目（`requires: ['inbound']`），
经插件面板 staging 审批卡**人签勾选 host**安装（对话免审路径对 host 位恒拒——
assembly-governance §二）→ 宿主 boot 把它当 host 树行动态装载（出厂行 ACTIVE 后、
适配器面收束前）→ apply 内 `ctx.get('inbound', false)?.registerAdapter(...)`。
**收束时序**：inbound 行构造早于插件行装载，构造期遇未知适配器不判死；宿主 boot 装完
插件行后调 `inbound.settleAdapters()`——配置里仍指向未知适配器的通道 = 配置错误，
**此处** fail-loud（throw → 装配终检拦，与 llm-pool 未知协议 D4 同口径）；热更期
未知适配器 = error + 通道跳过续命。文案指路「装提供该适配器的插件」。
挂载示例见 `apps/host/tests/e2e-host-face-plugin.test.ts`（测试用假适配器——识别 /
启停 / 免审拒 / 偏好停用四条路径）。企微 / 飞书本身不在本裁决内实现。


事件源（CI / 代码托管 / 环境事件）同一原则但形态是**拉取式**（cr-1607）：
`ac-event-source` 按周期向 provider 要一批事件，游标落盘、断点续拉；事件映射
成 `InboundMessage` 后走行侧同一条入站处理序（白名单 → 交互 → 幂等 → 强度
Gate → 线程直通 → 判定）。装配经行既有 `adapterFactories` 注入点挂载——
无用户身份时 `from.id` 就是事件源身份（配成与通道 id 同词，如 `git`）。
出向：事件源适配器不实现 `send`（无出向能力即契约）→ 行侧解析出口 `none`
（终稿只落通信卷）；要送达人在通道配置 `egress: { channel, openid }` 显式
声明转送目标（§7.4 出口路由，cr-1908）。

## 4. 通道契约（ac-inbound-core）

### 4.1 适配器接口

```ts
interface ChannelAdapter {
  readonly id: string;
  start(opts: {
    onMessage(msg: InboundMessage): void;
    onFatal(code: number, reason: string): void;
    log(line: string): void;
  }): Promise<void>;
  send?(to: Recipient, text: string, msgRef?: string): Promise<SendResult>;  // 可选面（cr-1908）：不实现 = 无出向能力 → 行侧出口 none
  stop(): void;
}

interface InboundMessage {
  channel: string;
  from: { id: string; name?: string };
  text: string;
  attachments?: Array<{ kind: 'image' | 'file'; url: string; mime?: string }>;
  msgId: string;
  at: number;
  raw?: unknown;
  author?: 'human' | 'bot';   // cr-1601：'bot' = inferred 触发——只登记 observed 票、不起判定 run；缺省按人
  thread?: string;             // cr-1602：平台结构化关联键（话题 / PR / issue）——同键后续消息直通所属票
}
```

两个可选字段的供给面（cr-1607）：IM 适配器按平台能力标注（qqbot 两者都不标——
QQ 事件无可靠 bot 标志、C2C 无话题键）；**事件源适配器**（`ac-event-source`）恒标注
`author`（缺省机器作者 `'bot'`；平台能指认人为作者——如 code hosting 的 push / PR——
映射 `'human'`），并把 PR / issue 号映射 `thread`。事件源是拉取式：provider 交出
不透明游标，适配器落盘（`<dataRoot>/meta/inbound-eventsource-cursors.json`）后
断点续拉——先投递后推进游标，崩溃窗口退化为至多重投（行侧按 `msgId` 幂等去重）。

出向能力是适配器声明的事实（cr-1908）：`send` 可选——事件源、WebUI 运营者前台适配器
不实现，行侧据此解析通道出口（`resolveEgress`：配置 `egress` 优先，缺省有 `send` →
`self`、无 → `none`）。适配器不得用假 `send`（恒 ok / 恒 fail）伪装能力：前者让出向
账本记下没发生的送达，后者让每次出向都走「发送即败 → undelivered 积压 → 补发循环」
（cr-1908 前事件源的实况——人触发的 CI 事件过强度 Gate 后，每张票的收束白烧两轮判定 run）。

出向富媒体（`OutboundMedia`，cr-2145）：`{kind, url? | path?, filename?}`——`url` 是公网
可访问地址（平台拉取转存），`path` 是本机文件绝对路径（行侧校验在数据根或已登记工作区根内，
realpath 防符号链接逃逸，交适配器读文件自行上传）。qqbot 适配器走单聊上传
`POST /v2/users/{openid}/files`（本地 ≤5MB `file_data` base64 直传、>5MB 官方分片上传、
URL 转存）拿 `file_info`，再以 `msg_type=7` 发送；`kind` 映射 `file_type` 1/2/3/4。
入向图片仍由行侧转存为内容寻址快照（`files/<判定者>/_tmp`）并作为多模态附件挂进判定信封。

### 4.2 配对表与状态机

配对记录结构（宿主数据根，通道行私有持久化）：

```
requestId（qqb-<msgId> / wxb-<msgId> / webui- 前缀按通道铸造）
  → {
      来源三元组: { channel, openid, msgRef },
      目标: conversationId,
      绑定: runId?（run-started 帧回传后填入；steer 形态恒空）,
      状态: pending | awaiting_answer | settled | sent | expired | cancelled（settled 原名 completed——cr-1620 撞名消解；cancelled = 人撤回，cr-1600）
      判定摘要: 分派依据（判定 Agent 换人后的连续性供给）
    }
```

状态转移：

```
pending ──run-started 帧（conversationId 命中 + meta.requestId 命中）──► 填 runId
   │
   ├─ 已绑 runId ──run/settled(run===runId)──► settled ──分片发送──► sent
   ├─ 未绑 runId 的 steer 形态（判定声明「并入 P<n>」）：不独立关闭，随被并入的 pending 一起走
   ├─ 目标 run 命中 ask/approval → awaiting_answer
   │   （问题/审批卡经通道转发，用户回复经 interaction/reply 回投，续走 pending）
   └─ 超时（pendingTimeoutMs）→ expired（告知用户，可「继续」重查）
判定终稿回发（reply-qqb-* 命中）不改变 pending 状态——与 pending 关闭解耦

归属规则（多源驱动同一会话）：run/settled 只按 (conversationId, run) 精确命中已绑 pending；
同会话内非本表触发的 run（WebUI 直聊续投 / timer 唤醒）其 runId 未被任何 pending 绑定——
其终稿**不回发**，静默忽略。绑定前竞态窗（dispatch 登记到 run-started 到达之间）
若有外来 run 抢先：按 meta.requestId 命中绑定，外来 run 不携带该键即不绑。
```

硬性约束：

| 约束 | 依据 |
|---|---|
| 配对主键 = requestId（投递 <前缀>-<msgId> 词形）；**终稿配对经 (conversationId, runId)**——run/settled 帧不携带 requestId（`ac-wire-format/ledger-projection.ts` runSettledFrame 只投影 agent/conversationId/run/finish/text），requestId 经投递 meta 透传到 run-started 帧（`apps/shell/boot.ts` loop/run-started → runMeta）完成 run 绑定 | 附录 A #1/#2：delivered 投影归一与时间戳兜底误发实测；cr-1399 源码核实：requestId 配对在现行帧面上不可实现 |
| 绑定键 = 投递 meta 内的 requestId（行内执行体写入 `meta.inboundRequestId`，随信封 payload.meta → LoopRunRequest.meta → run-started 帧 runMeta 全程透传） | 三段透明通道均现成（conversation.deliver options.meta / loop.run meta / boot run-started 帧 runMeta），零核心改动 |
| 多任务并存：键为 requestId，非 per-openid 单任务 | 单窗口多任务并行场景（文件+新闻） |
| 回程乱序 = 预期行为 | 目标终稿各自配对回发，与消息到达序无关 |
| pending 关闭唯一条件 = 已绑 run 的 run 收束（`run/settled` 帧；或对账补结回读账本收束切片、按收束帧同形重放——同一收束路径，cr-1622） | 判定终稿回发/判定 run 收束均不关闭（ack 与结果异步双回）；未绑 run 的 pending 只有超时一条路——例外：条目带驱动信封 id（派活条目 cr-1600 / 判定条目 cr-1623）且 run-end 行也带（cr-1618）时按它结构命中，由收束兜底 / 对账补结补绑（cr-1622） |
| 未绑定 run 的终稿不回发 | 多源驱动同一会话：外来 run 不携带 meta.requestId，不绑不回发——宁漏不误由结构保证，非时间戳启发式 |
| 判定终稿 text 为空 = 不回发 | 无事可报（上下文碎片类消息） |
| 超时驱动 = 行内定时器 | receptionTimeoutMs / pendingTimeoutMs 由宿主行计时，不在任何 run 内（原 runTimeoutMs 桥接同步模型废弃） |

### 4.3 任务账（reception 的第二本账）

配对表管消息，任务账管任务——同属通道行、同根不同卷、互不读字段：

| | 配对表（消息账） | 任务账（业务账） |
|---|---|---|
| 主键 | requestId | ticketId（dispatch 时铸造，随信封 `meta.ticketId` 跨壳） |
| 管什么 | 消息 ↔ run ↔ 回程；送达事实（notifiedAt / notifiedRun / lastReplyText） | 任务生命周期与派活成员（`dispatches[]`：requestId / conversationId / runId / outcome）；跨消息、跨会话、跨轮 |
| 持久化 | `meta/inbound-pairings.json` | `meta/inbound-tickets.json`（`ac-ticket-core` `TicketTable`） |
| 缺席时 | 通道行不成立 | IM 链路不变：记账失败照投，判定输入退化为仅 pending 表 |

跨账关联只经三个键：requestId（派活条目身份）、(conversationId, runId)（帧结算，两账各写各的）、ticketId（配对条目原样留存，供取消时定位未起派活）。判定投递的输入 = pending 表 + 近期路由摘要 + 任务账投影。规则见 [superagent-architecture.md](superagent-architecture.md) §四，交付项见 [superagent-tickets-plan.md](superagent-tickets-plan.md)。

## 5. 前台路由层（宿主侧判定职能）

### 5.1 前台归属

前台不是 Agent 实体，是宿主侧通道域的判定职能：

| 项 | 归属 |
|---|---|
| 判定智能（判定 run） | 壳内判定 Agent（全局块 `inbound.reception.agentId`，可热切） |
| 判定历史/配对状态/出向路由 | 宿主配对表（不随判定 Agent 切换而迁移） |
| 任务账 | 宿主通道行内（§4.3），可摘 |
| 通道知识（来源三元组等） | 宿主通道行（判定/目标会话零通道词汇） |
| 判定会话 uuid | 全局一条（cr-1899）：`ensureReception` 读全局块 → 判定 Agent 存在性校验 → 工作区登记保障（cr-2169）→ 铸 / 采用 → 重定向表 → `session.register`（rebind 刷新注册表 agentId）；零通道在场仍在场（运营者可从 WebUI 进去说话） |

判定 Agent 的要求：**存在**即可——行集不设限（cr-2169：工具面由系统固化，见下）。
判定投递为轻量 run（receptionTimeoutMs 上限）。
全局块缺席 / `agentId` 不存在 → **全部通道拒启** + 一条 error
（首启；热更 warn + 保留旧职位，通道照常）——fail-closed 不变，校验全局一次不按通道。

低权的承载面（cr-1399 源码核实；cr-1437 双判据；cr-2169 收敛为系统指定）：判定会话的
工具面收窄经**首投信封 meta.tools → 会话快照固化**（effectiveConfigOf
合成覆写 config.rows——cr-1403 P1.5 ③ 铺设的通道），清单恒为 `DEFAULT_RECEPTION_TOOLS`
（`config.ts` 纯模块，不含任何执行面工具——安全不变量由清单自身守住，单测守门）。
cr-1437 的双判据（① Agent 行集不含工作类行 / ② 显式配置 tools 豁免①）随 `tools` 键退役：
判定会话工具面既然恒由系统清单固化、与入住者行集无关，Agent 级行集要求就没有安全增量——
任意 Agent（含高权 admin）入住判定会话，能力面恒定。安全等价：注入攻击进入判定会话，
工具面仍只有分派/会话/回复/通知——越界后果上限 = 消息投错会话。
`ensureReception` 校验（首启 + 热切换判定者，全局一次不按通道）。系统固化面是前台
「可随意换判定者」的承载面。

判定工作区同样由系统指定（cr-2169，原 `reception.workspace` 退役）：`ensureReception`
就绪时物化 `<数据根>/reception-workspace/` 并在 `meta/workspaces.json` 补固定 id
`ws-reception-workspace` 条目（在场即沿用运营者改过的 name / path，不覆写）；手册 skill 放其
`skills/`，同时是判定会话的沙箱允许根。登记失败 → warn + 本次不挂靠（职位不因工作区缺席拒启）。

不引入：新会话键形（super/bot/core/root-*）、全权身份、root Agent 概念、
以 Agent 实体为载体的前台。理由：权限决定权恒在配置层（授权工件恒禁
自写，cr-1217 面2）；前台绑定 Agent 实体会导致切换前台 = 换账本 +
改装载面（判定历史随 Agent 碎裂、工具面随行装配耦合）。

判定 Agent 切换（`inbound.reception.agentId` A→B，配置热更生效——校验不过保留旧职位 + warn）：

| 面 | 处理 |
|---|---|
| 配对表 | 不动（前台连续性事实源） |
| 判定会话 | uuid 不变（职位换人不换会话）；`session.register` 带 `rebind:true` 重登记——singles 行刷新注册表 / 视图 agentId（前台树、取消协作按它反查；origin 等身份字段仍首见固化，cr-1899） |
| 判定上下文 | 切换后首个判定投递附 pending 表 + 近期路由摘要 + 任务账投影（deliver 的 history/meta 通道注入） |
| 新判定者 | 任意存在的 Agent（行集不设限，cr-2169）；判定 run 用完即弃，账本只留过程记录 |

判定投递的投递面（cr-1399 源码核实）：

| 项 | 规则 |
|---|---|
| 投递路径 | 宿主行组 Envelope → post-office dispatch（宿主→壳信封投递面；P2 开工前勘察一次，确认宿主行的调用入口——`ac-host-rows/groups-row.ts` 的 `writer.deliver` 是账本直写种子行，**不是**投递先例） |
| 会话键 | 全局一条 uuid 会话（cr-1899；`meta/inbound-reception.json` `{ reception }`，登记 origin `agent:inbound-global`）——**不可用 sender='user'**（落 `user~判定Agent` 对桶，污染人与该 Agent 的直聊） |
| origin | 新词 `'inbound'`（RunOrigin + SESSION_ORIGINS 两处）：作为会话身份词使判定会话的来信轮不可达——cr-1889 起判据是 `humanReachOf(uuid, { sessionOrigin:'inbound', source:'event' }) = 'none'`（键形 + 会话身份 + 本轮说话人三事实派生，取代 `respondersOf(uuid,'inbound')=false` 的「用机制词答应答」）：ask_questions 的提问走 peer 代答路由（cr-1366）——cr-1610 起提问后 run 即收束、回答唤起新 run，无「永久挂起」；运营者从 WebUI 介入同一会话（source=user ∧ meta.origin direct）→ 确证可达（修 H2），判定者仍可分辨来信与运营者指令（source 不同）。未入 SESSION_ORIGINS 则会话身份为未知 → source=event 轮不可达 / source=user 轮未确证（挂 noReply deadline） |

### 5.2 判定模型

每条入站消息恒过一次判定 run（轻量，可配小模型）。无路由缓存、
无 TTL、无确定性关联捷径——单窗口多任务的归属判定是语义判定，
结构化捷径在交错话题下系统性误投。

判定输入（宿主侧装配进投递）：pending 表（哪些分派在飞、各落哪个
会话——**全通道**一张表，每行带 `[通道 id]` 标签，cr-1899：判定者统管全部入口）+ 近期路由摘要
+ 任务账投影（§4.3 全量，票行带通道标签；账停用时无此项）。判定提示仍按**来源**通道分措辞
（webui 运营者前台 vs IM——看的是信从哪来，不是会话）。判定 run 内可调 conversations 工具补读会话
近况。判定空间四维，对应 deliver 现成语义（ConversationDeliverOptions
的 delivery——cr-1542 取代 lane/placement）：

| 判定 | 场景 | 落点 |
|---|---|---|
| 补充材料 | 「这文件是昨晚改的版本」（pending 任务追加说明） | continue + delivery=steer（注入活跃 run） |
| 同目标新任务 | 文件任务在跑，又来一个文件任务 | continue + delivery=queue（run 结束后消费；缺省） |
| 异目标新任务 | 文件在跑，来「帮我看下今天新闻」 | new/其他会话，独立 conversationId 立即开 run |
| 窗口对话 | 闲聊 / 元指令 / ack | 判定 run 终稿直接回（零 dispatch） |

判定并发无需新机制：判定 Agent 的会话是普通会话，conversation 服务的
串行化门与 steer 队列原生处理连续入站（同 run 连续消费、连续 dispatch）。

判定投递的 delivery 现算（cr-1899 方案 a「跨源不并批」）：判定会话全局一条后，
steer 会把本通道消息注入**他通道**的在途判定 run（dispatch / reply 全锚错的来源）——
`judgeDeliveryOf(channelId)`：判定会话上 pending 判定条目（含未绑 run 的——关掉「已投递、
run-started 帧未到」竞态窗）**全部** `source.channel === channelId` 才 `steer`，否则 `queue`。
无 run 在飞时 queue 与 steer 同形（立即起 run）；同源连发并批走缓冲键（按通道）不受影响。
入站判定（`deliverReception`）与结束通知 / 重试 / 看护升级三封信（`requestDigest` / `sendTicketLetter`，
锚 = 票 / 条目的来源通道）两个投递点同用。

### 5.3 工具面

判定与目标会话可见的通道工具（宿主行贡献，host-face 模式注册，
cr-1121 先例——壳侧零通道依赖调用）：

| 工具 | 参数 | 行内执行 |
|---|---|---|
| dispatch | {continue: conversationId} / {new: agentId, template?, title?} / {pair: agentId}，text | 三闸（§6.2）→ `new` 形态走**宿主侧等价链**（cr-1399 设计为复用壳内 spawnToTarget，cr-1404 落地为宿主等价链——spawnToTarget 在壳内、宿主不可达）：铸 uuid + `session.register` 登记（origin = `agent:<receptionAgentId>`、channel = `<channelId>@<openid>`，[dispatch-session-contract.md](dispatch-session-contract.md) C4）+ 投递带 `meta.inboundRequestId`；`continue` 形态映射到 DeliverOptions（delivery 由判定给出）。两形态投递 meta 均带 `inboundRequestId`（§4.2 绑定键）→ 配对登记 → 返回受理凭据 {requestId, conversationId}（非阻塞）。**会话铸造 / 登记身份 / 配对时序的完整契约见 [dispatch-session-contract.md](dispatch-session-contract.md)**（C1：投递前 conversationId 已确定，对桶缺省对 dispatch 禁用） |
| conversations | （读面） | roster 摘要 + 各会话近况预览；token 预算硬上限（对齐 Claude Code subagent descriptions 15k 预算纪律——供给面超限即告警） |
| reply | text | 锚定触发本 run 的入站来源：执行体取本 run 投递链 requestId → 配对表反查来源三元组 → 路由发送。无 channel 参数（防跨源误发）。本 run 无入站来源则拒绝 |
| notify | text, channel? | 显式指定通道收件人（恒白名单成员）；channel 缺省查该会话最近入站来源 |

reply/notify 分工：reply 承担对话内中间出向（进度汇报、长任务期间的
分段汇报——承接桥接 PROGRESS_EVERY 职责，由 Agent 自主判断时机而非
定时间隔）；notify 承担无入站 run 的主动推送（timer 唤醒的任务完成
通知、跨端提醒）。终稿回发不经工具——交付保证是机制，不依赖模型
自觉调用（Agent 忘调 reply 不影响终稿交付）。

reply 边界（行内执行体）：

| 边界 | 规则 |
|---|---|
| 来源校验 | 本 run 无入站投递（WebUI 直聊/timer/机制 run）→ 拒绝（fail-closed，工具描述写明） |
| 频控 | 单 pending 内 reply 次数上限（通道配置 maxRepliesPerPending） |
| 内容过滤 | 过 redact（信息出口不豁免敏感过滤） |

刻意不提供的面：

| 不给 | 理由 |
|---|---|
| 会话创建工具（singles/create） | 模板物化在行内执行体（受信层）完成，模型面只见 template id；会话创建本体走宿主侧等价链（受信层调用，模型不可直达——契约见 [dispatch-session-contract.md](dispatch-session-contract.md)） |
| 权限/档位选择参数 | 授权键恒运营者；模型选择空间即授权空间 |
| 工作类工具（判定 Agent 面） | 判定层无执行职责；越界后果上限 = 消息投错会话 |
| 路由记忆 | 判定每轮现算（输入 = pending 表 + 路由摘要，宿主注入）；跨任务历史不承载 |

### 5.4 回复与出向（判定 run 终稿）

判定 run 终稿 = 窗口回复（直答/ack/死信告知），经 outbound 统一出口
回发（配对键 reply-<判定投递id> 命中）。发送条件与解耦规则见 §4.2
约束表。

## 6. 安全边界

IM 通道 = 把 AgentChat 完整控制面暴露给公网。六道闸：

### 6.1 白名单 fail-closed

allowFrom 空 = 全拒；非白名单消息丢弃 + 记日志，不回任何内容。

### 6.2 路由三闸（dispatch 行内执行体）

| 闸 | 内容 |
|---|---|
| 目标白名单 | route.allowedTargets：可路由会话/Agent 清单（可配全量） |
| 档位上限 | 目标会话 approval 档超上限即拒路由（fail-closed） |
| 模板物化 | new 会话的授权键从模板取（运营者预定义），模型不可传权限参数 |

档位上限按投递源（知情面）区分：

| 投递源 | 上限 | 依据 |
|---|---|---|
| WebUI（super 入口等） | 不设上限 | 人在场，审批卡原位弹、逐条知情 |
| IM（QQ 等） | allow-sandbox | 审批卡是转发文本（知情面弱化）；持久预授权与远程驱动语义冲突（cr-1248 层位语义） |

### 6.3 IM 审批恒单次 scope

转发审批卡的答复形态固定单次（不进 run 级批准缓存）——远程面一次
批准不放大为整轮全免。审批卡 payload 原样透传完整 args（含全命令）——
知情面不摘要。

### 6.4 敏感内容过滤

终稿/reply/notify 出向前过滤凭据/密钥类输出（redact 单源复用）。

### 6.5 已知不可控项

消息内容明文经过平台服务器。无法以架构解决，用户知情。

### 6.6 平台已知缺口（通道上线前置条件，独立立项）

| 缺口 | 现状 | 通道层缓解 |
|---|---|---|
| shell 通道写授权工件 | authzWriteViolation 文本级 best-effort，变量拼接可绕（executor 注释自认已实测可绕、可靠封堵需独立立项）；full 档跳过命令级沙箱 | 档位上限（§6.2）把 full 档会话从 IM 可路由面摘除 |
| update_agent_profile settings 禁写键清单不全 | 仅拦 security / permission-gate（cr-1262）；settings['shell-tools'].extraLowRisk 是审批放宽面，语义属授权工件，可自写后免卡执行 | 独立小修（键清单扩充），与本设计解耦 |

## 7. 进程归属与终稿捕获

### 7.1 进程归属

| 面 | 进程 | 说明 |
|---|---|---|
| 通道行（含配对表/outbound） | 宿主 | 适配器收发、判定投递编排、终稿事件消费、出向路由、配对状态持久化（宿主数据根） |
| 判定 run / 目标 run | 壳 | 现有 ReAct 循环 |
| 终稿事件 | 壳发射 | ledger append 投影 run/settled 帧（同批终稿 message 行的 text）→ 壳 uplink 旁带 → 宿主 stream-bridge 投影 → **emit 钩子（P2 前置新增）** → 通道行 |

壳重启丢失在途 run：post-office outbox at-least-once 承载投递；配对状态
已落盘。终稿帧丢失（宿主重启窗口 / 壳连接中断——帧不重放）由行内对账补结
回读账本收束切片、按帧同形重放（cr-1622，60s 扫首位，≤60s）；壳崩溃致账本
无 run-end 行的仍走 expired 路径（用户「继续」重查）,

### 7.2 终稿捕获：事件驱动（否定轮询）

源码事实：

| 事实 | 出处 |
|---|---|
| loop/after-run 携带完整 result.text 与 request.conversationId | ac-agent-loop events.ts + LoopRunResult 契约 |
| run/settled 帧由 ledger append 直接投影，text 随帧（缺席 = 重拉权威） | ac-wire-format ledger-projection.ts |
| 前端广播目录已退役 loop/after-run（cr-976），帧面 = run/settled | ac-wire-format bridge-events.ts |

宿主通道行按 (conversationId, runId) 配对过滤——runId 来自 run-started 帧
的 runMeta（§4.2 绑定键）。

**宿主侧观察面（cr-1399 源码核实——P2 前置小改）**：`ledger/event-appended`
在**壳**发射（`ac-ledger/service.ts`），宿主不 append 账本，订阅不到；帧到
宿主的落点 = `ac-post-office/stream-bridge.ts` `streamFrameToFrontend`，投影后
`send` 回调直通 `webServer.broadcast`，**中间没有宿主行可 `ctx.on` 的事件面**。
解法：在 stream-bridge 投影处加一个 emit（after-* 通知事件，宿主行订阅）——
改的是宿主侧装载行源码，生效需 restart_host。这是 §7.2 唯一的宿主核心改动，
其余全部复用现有透明通道。

会话历史查询（session/history RPC）仅作补投兜底（expired 后「继续」重查），
不作主路径。终稿帧丢失的主路径恢复是行内对账补结（cr-1622）：读会话账本
文件里的收束切片（终稿行 + run-end 行），按收束帧同形重进同一收束路径。

实施前提（P2 验证项）：壳 uplink 的 ledger 帧全量经宿主广播——结构上成立
（`ac-post-office/post-office.ts` 注释已承认旁带 stream 帧在壳连接上混走），
验证方式：P2 开工时先加 emit 钩子，用探针确认非 WebUI 触发的壳 run 其
run-started / run/settled 帧宿主可观察；若某壳的帧不广播，该壳终稿配对
静默断链（pending 永不到 settled）。

### 7.3 awaiting_answer 事件源

durable-interaction 事件（ask/opened + approval 卡）+ interaction/list 轮询
兜底（桥接已验证两者）。分派目标的 pending ask/审批卡路由回发起
该任务的来源（openid）——按配对表来源三元组反查，与终稿回发同一路由。

### 7.4 outbound 回程路由

outbound 是通道行内**行级统一件**（不按通道拆分）：一张配对表、一个
终稿事件订阅，按来源三元组分发到各适配器（分片参数 per-channel 取值）。

消费者全集：

| 回程消息 | 触发 | 路由依据 |
|---|---|---|
| 判定终稿（直答/ack/死信） | 判定 run 收束 | 判定投递同样带 `meta.inboundRequestId` → run-started 绑定 → run/settled 按 run 命中（与目标终稿同一机制） |
| 目标终稿（任务结果） | 目标会话 run 收束 | (conversationId, runId) 命中已绑 pending（§4.2）→ dispatch 登记时的来源三元组，目标会话本身不知来源存在 |
| ask 转发 | 目标 run 命中 ask_questions | 配对表 pending 来源 |
| 审批卡转发 | 目标 run 命中权限门 ask | 同上，恒单次 scope（§6.3） |
| reply 工具出向 | 目标/判定 Agent 主动调 | 本 run 投递链反查（§5.3）→ 来源通道出口路由（边界规则「出口路由」行） |
| notify 工具出向 | Agent 主动调 | 显式 channel / 会话最近入站来源 |
| 结束通知 → 判定会话 | 派活收束（任务账在场时） | 投判定会话一封信（ticketId + 结局），由判定者决定续投或向来源汇报；落点 = 全局判定会话（cr-1899；cr-1627 的 per-openid 落点退役），delivery 同判定投递规则（`judgeDeliveryOf` 按条目来源通道） |

边界规则（多源并存）：

| 规则 | 内容 |
|---|---|
| 多源驱动同一会话 | 终稿归触发 run 的投递（requestId 铁律）；非触发方 pending 走 expired + 重查。宁漏不误——误发是跨平台污染 |
| WebUI 源回程自渲染 | WebUI 触发的 run 不需要出向投递（用户本来在看会话）；唯一走 outbound 的 WebUI 场景 = 跨端提醒（notify 显式指定） |
| 出口路由（cr-1908） | 每条出向按**来源通道的出口**路由，不默认「来源通道能发」。出口 = 配置 `egress` × 适配器能力，通道启动时解析一次（`resolveEgress`）、全部出向点经 `sendRouted` 消费：`self`（回本通道来源 openid，被动锚按来源条目）/ `none`（无出口——终稿 / reply 只落通信卷并记 `egress:'none'`，不发送、不积压、不补发；ask 不转发不入队，待答卡可答；结束通知文案不要求 reply，改指引 notify 显式指定）/ `redirect`（转送到 `{ channel, openid }`——恒主动消息，来源通道的被动锚对目标无意义；目标通道运行时与白名单在发送时判，不满足 → undelivered 带原因，目标通道该收件人下一条入站时用其新鲜锚补发；交互挂起键 = 出口收件人，答案从目标通道回来；账本 payload 记 `via`）。`notify` 在 none 通道兜底到来源时明确拒绝（显式 channel + openid 照常）、在 redirect 通道兜底到出口收件人；`inbound/send` 直发是适配器级、不经出口路由 |

## 8. 配置面

```json
{
  "inbound": {
    "reception": { "agentId": "admin", "workspace": "ws-reception-workspace" },
    "channels": [
      {
        "id": "qq",
        "adapter": "qqbot",
        "enabled": true,
        "allowFrom": ["<openid>"],
        "receptionTimeoutMs": 120000,
        "pendingTimeoutMs": 1800000,
        "maxReplyChars": 1400,
        "maxRepliesPerPending": 5,
        "credentialsRef": "POOL:QQBOT",
        "route": {
          "defaultTarget": { "pair": "admin" },
          "allowedTargets": "*",
          "maxApprovalTier": "allow-sandbox",
          "templates": {
            "work": { "model": "zai-coding-cn@glm-5.3", "approval": "ask" },
            "sandbox": { "approval": "allow-sandbox" }
          }
        }
      },
      {
        "id": "git",
        "adapter": "event-source",
        "allowFrom": ["git"],
        "egress": { "channel": "qq", "openid": "<openid>" }
      }
    ]
  }
}
```

| 键 | 语义 |
|---|---|
| reception（全局块，cr-1899） | 判定职位——一个职位一份：`agentId`（必填；缺席 / 不存在 → 全部通道拒启）、`timezone?`（判定读面时区）。热切换重校验 + 重登记；判定工具面与工作区由系统指定（cr-2169）：`tools` / `workspace` 键退役（解析期告警列键、值被忽略——工具面恒 `DEFAULT_RECEPTION_TOOLS`，工作区恒 <数据根>/reception-workspace 自动登记）；通道级 `receptionAgentId` / `receptionTools` / `receptionWorkspace` / `timezone` / `userIsolation` 已退役（同） |

| receptionTimeoutMs / pendingTimeoutMs | 判定 run 超时 / 分派任务过期（取代原 runTimeoutMs 桥接同步模型）；行内定时器驱动 |
| maxRepliesPerPending | 单 pending 内 reply 工具次数上限（防刷屏） |
| egress | 出口（cr-1908）：缺省按适配器能力（有 `send` → self；无 → none）；`false` = none（出向只落通信卷）；`{ channel, openid }` = redirect（转送到另一通道的固定收件人，主动消息，收件人须在目标通道白名单）。非法形态 / 指向自身通道 → 诊断 + 通道跳过（fail-closed）；目标通道未运行 / 收件人不在白名单在 reload 时 warn、发送时落 undelivered（§7.4） |
| ticketLedger.enabled | 任务账开关（缺省 true）；false = 不记账、判定输入退化为仅配对表，IM 链路不变（§4.3） |
| custody | 任务看护（cr-1603，tickets-plan §3.5）：`enabled`（缺省 true）/ `loopRepeats`（缺省 3）/ `budgetTokens`（票跨轮累计观测阈值，**缺省 0 = 不限**——cr-1608：缺省不判越线不介入，显式正值也只登记 + 日志，不投信不终止）/ `thinkingMs`（模型调用相位超时，缺省 10 分钟）/ `queuedMs`（派活排队未起 run 的超时，缺省 10 分钟——cr-1613：按宿主壳状态镜像的相位判，账本写入时长判据 `stallMs` 退役）；数值 0 = 关该检测 |
| credentialsRef | 凭据一律走凭据服务，不落明文（相对桥接读 push.json 的实质改进） |
| route.defaultTarget | 缺省路由（判定可推翻——缺省非规则） |
| route.allowedTargets | 目标白名单："*" = 全量会话；清单形态 = 显式列举 |
| route.maxApprovalTier | 档位上限（§6.2） |
| route.templates | 路由模板（cr-1499 完整派活契约：`approval`/`workspace`/`agent`/`digest`/`outputLimit`；cr-1902 增 `model`——模板级模型选择：`name@model` 或裸模型名随派活信封 meta 落新会话快照，只从模板取、无显式参数，连接不在模型池 / 模型不在连接清单 fail-closed）：显式派发参数优先、模板补缺；非法/越权/不存在字段 fail-closed；`conversations.templates` 只读面暴露字段与诊断 |

settings 分层（对齐平台既有）：

| 层 | 语义 |
|---|---|
| 行 config | 通道定义与默认值 |
| 全局层 settings.inbound.enabled | 总开关（热生效） |
| Agent 层 settings.inbound.* | 该 Agent 是否接受通道消息 |

## 9. RPC 面

| 面 | 用途 |
|---|---|
| inbound/list | 通道状态（连接/退避/最后消息时间/pending 表快照；出口路由摘要 `egress`——cr-1908） |
| inbound/send | 主动推送（不经判定 run 的运营者直发） |
| inbound/reload | 热重载某通道 |
| inbound/tickets | 任务账读面与控面：按 scope 列 ticket（等人置顶；`thread` 参数按线程键过滤，cr-1602）、stop / retry；账停用返回 disabled |
| inbound/channels | 设置面板读面（cr-2168，前端行 ac-client-ui-inbound 消费；写面走 `config/set inbound.channels`）：已注册适配器 id / 通道级行为参数缺省（表单 placeholder 单源）/ 每条**配置**通道的运行态与未启原因（已停用 / 职位不可用 / 总开关关 / 适配器未知或撤注册 / 凭据不可用——与 inbound/list 只列在跑运行时不同）/ 解析诊断 / 生效判定职位 / 总开关 |

（reply/notify 工具面见 §5.3。）

## 10. 与现有桥接的差异

| 维度 | 现有桥接（旁路进程） | 行形态 |
|---|---|---|
| 配置 | 手改 config.json | config schema + 热生效 + UI |
| 启停 | 杀进程 | settings 开关 |
| 多 Agent | 单个固定 agentId | 判定 run（判定者可热切）+ per-目标会话 |
| 并发任务 | per-openid 单任务 Map | requestId 多任务并存 |
| 判定 | 时间戳兜底（仅专用会话可用） | 每条判定 run 语义判定 |
| 等待模型 | 同步轮询循环（runTask deadline） | 事件驱动（deliver 即返，配对状态机异步消费） |
| 回程 | 单通道单回程路径 | outbound 行级统一路由（来源三元组多平台分发） |
| 进度汇报 | PROGRESS_EVERY 定时间隔 | reply 工具（Agent 自主判断时机） |
| 凭据 | 明文读 push.json | credentialsRef → 凭据服务 |
| 可观测 | 日志文件 | inbound/list + 事件面 |
| 主动推送 | 无 | reply/notify 工具 |
| 测试 | 端到端手测 | 纯库单测（状态机/分片/白名单/判定契约） |
| 部署 | 独立进程 + 守护 + 自启 | 随宿主装载，无额外进程 |

## 11. 开放决策点（遗留）

| # | 问题 | 倾向 |
|---|---|---|
| 1 | 单行多通道 vs 每通道一行实例 | 单行多通道：配置面统一 + outbound 是行级统一件（§7.4——拆行则每个行各自订阅同一帧流，回程路由被切碎） |
| 2 | 图片处理：拒收提示 vs 下载转存后喂 read_image | 下载转存（QQ 官方图是鉴权 URL，可行；注意附录 A #6 纯图片消息 text 为空） |
| 3 | 多用户共享前台（家庭/团队） | 判定会话全局一条（cr-1899），`userIsolation` 退役——写面隔离（openid × allowedTargets）归行内闸面、读面历史共享需正面设计，另立 CR |

| 4 | IM 审批将来是否开放 allow-always | 若开放，落点仅 allowlist 档（约等于 allow-sandbox），永不入 full |

已裁决项：终稿捕获事件驱动（§7.2）；权限治理 = 会话键四档 + 审批卡转发，
非新造机制（§6.2/§6.3）；与 ac-source-core 独立——source 单向采集语义不同；
前台归位宿主（§5.1）；判定恒过 run 无捷径（§5.2）；dispatch 非阻塞（§2.1）。
cr-1399 追加裁决：配对键 = requestId 主键 + (conversationId, runId) 终稿配对
（§4.2，requestId 经投递 meta 透传到 run-started 帧完成绑定）；dispatch `new`
复用 spawnToTarget 链（§5.3）；宿主观察面 = stream-bridge 投影处 emit（§7.2）；
`'inbound'` 入 RunOrigin + SESSION_ORIGINS（§5.1）；低权 = Agent 级配置要求，
通道启动校验 fail-loud（§5.1）（cr-2169 起低权改由系统固化的工具面承载——Agent 级行集要求退役，§5.1）。

- cr-1592 追加裁决：任务态 = reception 第二本账，归通道行装配，可摘（§4.3）。
- cr-1595 追加：标识符统一 ticket——`ac-ticket-core` / `meta/inbound-tickets.json` / `inbound/tickets` / `ticketLedger.enabled`（§4.3 / §8 / §9）。
- cr-1596 追加裁决：dispatch→会话链契约化（C1–C5 + origin/channel 双字段，§5.3 三处漂移按现码校正）；正本 = dispatch-session-contract.md。

## 12. 实施阶梯

| 阶段 | 内容 | 测试标准 | 验证目标 |
|---|---|---|---|
| P1 | ac-inbound-core 纯库：契约 + 配对状态机（含 run 绑定步）+ 分片 + 白名单 + 退避 | 状态机全路径单测（多任务并存/乱序回程/awaiting_answer/pending 关闭解耦/**run 绑定与未绑终稿不回发/steer 并入**）；pnpm typecheck、pnpm test:unit、pnpm check:deps | 纯库零 cordis 依赖，可独立单测 |
| P1.5 | 宿主前置小改（三处，均为纯新增）：① `'inbound'` 入 RunOrigin（ac-agent-loop contract.ts）+ SESSION_ORIGINS（ac-agents service.ts）；② stream-bridge 投影处 emit 钩子（ac-post-office，宿主行可 ctx.on）；③ spawnToTarget 签名扩到快照面（model/approval/tools/levels——模板物化的承载面） | 各包定向 vitest + pnpm typecheck；动了契约 → pnpm test 全量；运行时生效需 restart_host（ac-post-office 宿主侧）+ restart_shell（ac-agent-loop/ac-agents 壳侧） | 壳 run 的 run-started / run/settled 帧宿主可观察（§7.2 前提验证）；respondersOf(uuid,'inbound')=false |
| P2 | ac-inbound-row + qqbot 适配器 + 判定 Agent 配置 | 装配链 e2e（pnpm test 全量含 apps/host）；定向 npx vitest run packages/ac-inbound-core | QQ 收发通（直答 + 分派 + 终稿回发 + reply 中间回复）；配置热生效；运行时验证前 restart_host（装载行不热更新） |
| P3 | 路由三闸 + reply/notify + awaiting_answer 转发管线 | 三闸负例单测（白名单外/超档/无模板拒；reply 无源拒绝、频控） | 非白名单全拒零回执；超档 fail-closed；ask/审批卡经 IM 可答；reply 锚定本源 |
| P4 | 多通道并存 + 图片转存 + 多用户映射 | 双通道并存 e2e | 两通道各自收发互不串扰（outbound 按来源三元组分发）；图片可读 |

P1 完全离线（纯库单测，不碰 QQ、不影响现网）。P1 落地 cr-1400、P1.5 落地 cr-1403、
P2 落地 cr-1404、P3 落地 cr-1405、P4 落地 cr-1406（2026-11-29）。

实施完成度注记（2026-11-29）：P1~P4 代码面全部落地并通过全仓测试（518 文件），
运行时装配已验证（宿主能力面含 dispatch/conversations/reply/notify），
真机端到端已闭环（配对表 54 条真机验证记录：直答/分派/终稿回发/图片/表情/连发合并——
cr-1445~1466 真机联调批次；凭据 appId+clientSecret 经通道配置 credentialsRef）。**未做的验证目标**：
审批卡 allow/deny 回投语义（真机）、群会话（g- 键）接通（QQ 群发送 API 依据未定）。
判定 Agent 启动校验已落地（cr-1408/1437 双判据 → cr-2169 收敛为存在性校验 + 系统固化工具面）、reply 出向脱敏已落地（cr-1407 经 ac-sandbox-core makeSecretRedactor 单源）。

## 13. 多平台借鉴注记（调研 2026-11-27）

| 参照 | 采纳 |
|---|---|
| Claude Code subagents | 供给面 token 预算纪律（15k）；定义文件化（路由模板）；黑白名单并存表达 |
| OpenClaw | 仅通道卫生件：身份映射（跨渠道同一发送者）、死信与兜底、审批转发档位纪律（allow-always 恒不越 allowlist 档）。其单智能路由范式不采纳（声明式 binding 表与本平台多智能语义路由冲突） |
| LangGraph supervisor | 无（代码编排范式，非目标形态） |

外部缺省宽松（exec 默认 full、sandbox 关）与本平台 fail-closed 缺省的差异
为有意识选择：本域是公网 IM 入口。

## 附录 A：QQ 桥接实测事实（2026-11-27，重做直接采纳）

| # | 事实 | 不照做的后果 |
|---|---|---|
| 1 | 账本 delivered:"final" → 视图投影后变布尔 true | 用 delivered 过滤会丢全部终稿 |
| 2 | 终稿判据唯一可靠 = requestId === "reply-" + 投递id | 主会话下按时间戳兜底会误发 |
| 3 | 模型名必须带 provider 前缀（zai-coding-cn@glm-5.3） | 裸名取不到 pool:<provider> 凭据 → 401 |
| 4 | 网关退避只在 READY/RESUMED 清零 | ws.on("open") 不等于认证成功 → 恒定 2s 重连 → 触发平台限流（实测 10 小时风暴被封） |
| 5 | 4004 必须强制刷新 token | token 2h 过期，不刷新则无限 4004 |
| 6 | QQ 图片在 attachments[]，纯图片时 content 为空 | 首行 if(!text) return 会静默吞掉 |
| 7 | 时区：toISOString() 是 UTC | 曾致整条时间线误读 8 小时 |
| 8 | interaction/list 顶层字段是 interactions，createdAt 是数字毫秒 | 按 items / Date.parse 解析恒失败 |
| 9 | interaction/reply 的 answer 必须是 {answers:[...]} | 传裸字符串会被拒 |
| 10 | 消息标记（如 [QQ远程] 前缀）+ 注记「勿调 ask_questions」 | Agent 会调用无法作答的交互面板 |

## 附录 B：桥接产物（历史，已退役——cr-1458）

P2 实施时的抽取源是 2026-11-27 的 QQ 桥接脚本（`bridge.mjs` 编排 + `qqgateway.mjs` 网关自实现）。抽取已完成：网关进 `ac-im-qqbot`（附录 A #4 的四道修复随之移植），分片进 `ac-inbound-core.splitText`，interaction 转发进 `ac-inbound-row` §7.3。其时间戳兜底、per-openid 单任务 Map、同步等待循环、PROGRESS_EVERY 定时汇报、push.json 明文凭据五处按设计**不移植**（分别由 §5.2 判定、§4.2 多任务、§2.1 事件驱动、§5.3 reply 工具、§8 credentialsRef 取代）。

脚本目录 `scripts/qq-bridge/` 已于 cr-1458 删除（用户裁决）——它是桥接时代的运行产物（含运行残留 bridge.log / pending.json），与现行行实现并行存在只会制造「改哪一份」的歧义。历史可从 git 追溯（0e8086e1 入库、cr-1458 退役）。
