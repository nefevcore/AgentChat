# 判定会话全局化（reception 全局单会话）

> 性质：实施计划——判定会话从「每通道（userIsolation 时每 openid）一条」收敛为全局一条：职位属性上提、入口属性留通道、跨源不并批、通道与判定会话生命周期解耦、前台树改形。
> 状态：现行 · cr-1899 2026-12-20 计划成文 · **cr-1900 2026-12-20 B1–B4 实施完毕**（落地偏离与核对项结论见文末「实施记录」）· cr-1911 2026-12-21 §2.7 `SpeakerChip` 行整体退役（会话头身份徽章，§七 I10）· cr-2169 2026-12-29 I8 取代（`tools` 键退役、判据①②一并退役——只校存在性）
> 读者：动 `ac-inbound-row` 判定会话键形 / `ac-client-ui-tickets` 前台树 / 通道配置 schema 的开发者。

## 一、背景与裁决

### 1.1 现状

| 事实 | 出处 |
|---|---|
| 判定会话键 = 通道 id（`userIsolation` 时 `channel:openid`），首见铸造持久化到 `meta/inbound-reception.json`（map） | `packages/ac-inbound-row/src/service.ts` `receptionConvOf` / `loadReceptionConvs` |
| 出向已是行级统一件：一张配对表、一个终稿订阅，按来源三元组反查通道运行时 | [inbound-channel-plan.md](inbound-channel-plan.md) §7.4；`replyToSource` / `dispatchNew` / `convOfRecord` |
| 判定者属性（`receptionAgentId` / `receptionTools` / `receptionWorkspace` / `timezone`）住在通道配置；低权校验按通道跑 | `packages/ac-inbound-row/src/config.ts` `InboundChannelConfig`；`startChannel` |
| 判定投递恒 `delivery:'steer'`——同源连发并入在途 run；`reply` / `dispatch` 的回程锚 = run 身份 `meta.inboundRequestId`，工具参数无 requestId | `deliverReception`；`packages/ac-inbound-row/src/face.ts` `executeReply` / `executeDispatch` |
| 前台树 = 通道根 → 判定会话叶 + 票叶 | `packages/ac-client-ui-tickets/client/ticketsApi.ts` `buildReceptionTree` |

### 1.2 裁决（用户 2026-12-20）

| # | 冲突 | 裁决 |
|---|---|---|
| 1 | 会话是单 agent / 单工具面 / 单工作区载体，多通道各配判定者会互相覆盖 | 判定者是**职位**不是 Agent：职位属性上提为全局 `inbound.reception` 块，入口属性留通道；「每通道换判定者」退役 |
| 2 | steer 跨源并批 → B 通道消息注入 A 通道 run，dispatch / reply 全锚 A 的来源 | **方案 a：跨源不并批**——判定投递的 delivery 现算：判定会话上的 pending 判定条目全属本通道才 steer，否则 queue。否决方案 b（工具参数加 requestId）：dispatch / reply 与入向通道强耦合，隐患更大 |
| 3 | `userIsolation` 失去意义 | 退役。写面隔离（openid × allowedTargets）归行内闸面、读面历史共享需正面设计——不在本计划，另立 CR |
| 4 | 以 uuid 集合为判据的面 | 逐点改单 uuid（§2.5） |
| 5 | 前台树形状 | 判定会话置于树之上；树 = 通道根 + 票叶（§2.7） |
| 6 | 通道启停 / 热重载牵动判定会话 | 解耦：判定会话生命周期绑全局块，与通道启停无关（§2.4） |
| 7 | 上下文与安全半径 | 接受为成本：连续性本就外置（配对表摘要 + 任务账 + 记忆时间线），不依赖模型记忆；不为它做设计 |
| 8 | 存量 | 当前两条判定会话，其一为测试——升级前删除；留下的那条直接采用为全局 uuid（零迁移） |

## 二、终态规格

### 2.1 配置面：职位 vs 入口

| 归属 | 字段 | 理由 |
|---|---|---|
| 全局 `inbound.reception` | `agentId`（必填）、`tools?`、`workspace?`、`timezone?` | 判定者的人格与能力面、手册工作区、读面时区——一个职位一份 |
| 通道（不动） | `id` `adapter` `enabled` `allowFrom` `credentialsRef` / `credentials` `receptionTimeoutMs` `pendingTimeoutMs` `maxReplyChars` `maxRepliesPerPending` `workspaceMenu` `mergeWindowMs` `mergeMax` `digestMode` `ticketLedger` `custody` `route` | 入口属性：信任面（白名单 / 三闸 / 档位上限）、平台特性（分片上限 / 连发合并 / 被动窗口）、从哪个入口进来能派到哪 |

- 通道级 `receptionAgentId` / `receptionTools` / `receptionWorkspace` / `userIsolation` 退役：解析期**告警并列出被忽略的键**，不静默（防「配了以为生效」）。
- 全局块缺席 / `agentId` 不存在 / 低权校验不过 → **全部通道拒启** + 一条 error（今天是每通道各 warn 一条；fail-closed 不变）。
- 设置面板：`ac-inbound-row` 的 `globalConfig` 声明模块（`src/global-config.ts`）增 `reception` 节；通道节删上述四键。

### 2.2 会话键形

| 项 | 终态 |
|---|---|
| 键 | 单值。`meta/inbound-reception.json` 形态 `{ "reception": "<uuid>" }` |
| 迁移 | 读到旧 map 形态：恰一条 → 采用为全局 uuid（重定向表、两本账、归档、注册表全部继续有效）；多条 → warn 列出全部 + 铸新（旧会话不删，留作历史会话） |
| 登记 origin | `agent:inbound-global`——前缀 `agent:inbound-` 命中即前台（`sessionRoleOf` 零改动）；`channel` 字段不写 |
| 数据位置 | 不变：`reception/sessions/<uuid>/` + `reception/delegations/<uuid>/`，寻址经重定向表 |

### 2.3 交付规则（方案 a）

单源 helper `judgeDeliveryOf(channelId)`：查配对表里 `conversationId === 判定会话` 且 pending 的判定条目——**全部** `source.channel === channelId` 才 `'steer'`，否则 `'queue'`。

| 为什么这样判 | 说明 |
|---|---|
| 判定条目 ≈ 在飞判定 run | 判定条目在判定 run 收束时关闭；steer 注入的信封条目经驱动信封 id 由收束兜底 / 对账补结补绑关闭（cr-1618 / cr-1622） |
| 未绑条目也算 | 关掉「已投递、run-started 帧未到」的竞态窗——此时 steer 仍会被壳注入刚起的异源 run |
| 无 run 在飞时 queue 无害 | 会话空闲时 queue 与 steer 同形（立即起 run） |
| 同源连发仍并批 | 缓冲键本就按通道（`bufferKeyOf`），不受影响 |

两个投递点同用：`deliverReception`（入站判定）与 `sendTicketLetter`（结束通知 / 重试 / 看护升级三封信，锚 = 票的来源通道）。

### 2.4 生命周期解耦

| 面 | 终态 |
|---|---|
| 行 `start()` | `reload()` 之前 `ensureReception()`：读全局块 → 低权校验 → 铸 / 采用 uuid → 写重定向表 → `session.register` → `verifyRedirectIntegrity`（全局一次） |
| `startChannel` | 删低权校验、删铸造、删 `verifyRedirectIntegrity`；`ChannelRuntime.receptionConv` 字段删 |
| 全局块热更（`config/changed`） | 判定者 / 工具面 / 工作区变更 → 重校验 → 通过则更新并**重新登记**（刷新注册表 agentId）；不通过保留旧值 + warn（沿用今天判定者切换语义） |
| 通道停用 / `inbound/reload` | 不碰判定会话 |
| 零通道在场 | 判定会话仍存在且登记（运营者可从 WebUI 进去说话）；webui 通道缺席时 `deliverInbound` 回落直投不经账——行为不变 |
| 配对条目的 `receptionTimeoutMs` | 仍取收到消息的通道 cfg |

核对项（实施时确认）：`session.register` 对已登记 id 是否更新 `agentId`——「首见固化」若是注册表语义，需 singles 行提供更新面，否则 `receptionIndex` / `agentOfConversation` 读到旧判定者。

### 2.5 uuid 集合判据 → 单 uuid

| 面 | 现状 | 终态 |
|---|---|---|
| `isReceptionConversation(rt, conv)`（自激闸 `continueGates` + pending 表排除自身） | 共享键 ∪ `channel:openid` 前缀集合 | `conv === this.receptionConv`，`rt` 参数删 |
| `convOfRecord` / `convOfNotify` / `receptionConvOfSender` | 按 openid 另铸 | 恒返回 `this.receptionConv` |
| `isWebuiReception(conv)` | webui 运行时在场 ∧ 是其判定会话 | webui 运行时在场 ∧ `conv === this.receptionConv`（语义不变：发言是否走入站链看 webui 通道是否配置） |
| `receptionIndex()` | map 全表 | 单条 `{ key: 'global', conversationId, agentId }` |
| `channelIndex()` | 带 `receptionAgentId` / `userIsolation` | 两字段删 |
| `status()` | 每通道 `receptionConversationId` | 字段保留、值恒为全局 uuid（读面兼容） |
| `isReception(conv)`（归档接待档 cr-1556） | map 值集 | 单值比较——语义不变 |
| `verifyRedirectIntegrity(cfg)` | 按通道前缀筛 | 全局一次，不按通道 |

### 2.6 判定输入

| 段 | 终态 |
|---|---|
| pending 表 | 全通道（`pendingSummary()` 不按通道过滤），每行加 `[通道 id]`；排除判定会话自身条目照旧。`PENDING_TABLE_LIMIT` 是否上调按实测 |
| 任务账投影 | 全量（`forScope(undefined, undefined, limit)`），票行带通道标签 |
| 判定提示 | 仍按**来源**通道分措辞（`rt.cfg.adapter === WEBUI_CHANNEL`）——看的是信从哪来，不是会话 |
| 时区 | 全局块 `timezone` → `settings〔timers〕.timezone` → `Asia/Shanghai` |

### 2.7 前台树（`ac-client-ui-tickets`）

| 项 | 终态 |
|---|---|
| 结构 | 判定会话固定置顶于树之上（今天的「运营者前台置顶」席位）；其下 = 通道根 + 票叶 |
| 根 | `channels[]` ∪ 票面出现但不在场的 `scope.channel`（`running:false`）；webui 根名「运营者前台」照旧 |
| `reception[]` | 保留数组形态、恒 ≤ 1 条——`WireReception.channel` 改可选 |
| `meta.enter`（`panelEntry.ts`） | 落单 uuid；「优先落运营者前台」分支退役 |
| `InterveneContextChip` | 不再按 origin 的通道键判：webui 通道在场 → 「直达判定者 · 派活进账」；否则 warn「介入 · 不进账」 |
| `SpeakerChip` | 通道标签改取消息行 payload 的通道字段（根不再对应唯一通道）——cr-1911 整体退役（§七 I10） |

### 2.8 升级步骤（运营者）

1. 删测试判定会话：对应通道配置条目、`reception/sessions/<uuid>/`、`reception/delegations/<uuid>/`、`meta/session-redirects.json` 该条、`meta/sessions/<uuid>.json`。
2. `meta/inbound-reception.json` 修剪到留下的那一条（或留给 loader 采用）。
3. 通道级 `receptionAgentId` → `inbound.reception.agentId`；删 `userIsolation`。

## 三、分批切分

| 批 | 内容 | 主要文件 | 测试标准 | 验证目标 |
|---|---|---|---|---|
| B1 配置 + 键形 | `inbound.reception` 全局块（解析 / 告警退役键）；`reception.json` 单值 + 迁移；`receptionConv` 单值；§2.5 全部判据点；判定输入全通道 | `ac-inbound-row/src/config.ts` `service.ts` `global-config.ts`；`ac-inbound-core` 配对表查询 | `pnpm typecheck && pnpm test:unit && pnpm check:deps`；`npx vitest run packages/ac-inbound-row`；定向 eslint | 两通道同判定者 → 配对表 `conversationId` 同一 uuid；`inbound/tickets` 的 `reception[]` 恒 ≤ 1；通道级残留键启动有 warn；旧 map 单条采用 / 多条 warn + 铸新 |
| B2 交付 + 生命周期 | `judgeDeliveryOf` + 两投递点；`ensureReception`；`startChannel` 瘦身；热更重登记 | `service.ts` | 同上 + `pnpm test` 全量（装配链） | 通道 A 判定 run 在飞时通道 B 消息 `delivery:'queue'`、同源第二条 `steer`；三封判定信同规则；零通道在场判定会话已登记；`inbound/reload` 不改判定会话 uuid；全局块非法 → 全部通道拒启 |
| B3 前台树 | §2.7 | `ac-client-ui-tickets/client/*` | `pnpm webui:typecheck`；`pnpm --filter ac-ui-app build:channel`；`npx vitest run packages/ac-client-ui-tickets` | 树 = 置顶判定会话 + 通道根；票按 `scope.channel` 归根、通道已删的票有根；进面板落单 uuid；chip 语义按 webui 在场与否 |
| B4 文档 + 测试锁 | §四 / §五 | `docs/design/platform/*`、`CHANGELOG.md` | `node cr/cr-git.mjs check` | 三份设计档无双轨叙事；userIsolation 用例全部反转或删除 |

B1–B3 每批落地后 `restart_host`（宿主侧行）做运行时验证；B3 另按「WebUI 双构建配对」跑 `webui:build`。

## 四、测试锁

反转（`packages/ac-inbound-row/tests/service.test.ts` / `ticket-ledger.test.ts`）：

| 用例 | 处置 |
|---|---|
| service L486「userIsolation：不同 openid → 独立判定会话」 | 改为「不同 openid → 同一判定会话，配对条目 openid 各异」 |
| service L1444「两通道 × 两用户 → 四条独立判定会话」 | 改为「→ 同一判定会话，配对 / 票 scope 各异」 |
| service L1502「自激闸按同通道同用户生效」 | 改为单会话自激闸 |
| service L1536「通道停用 × userIsolation：所有用户的判定条目都终结」 | 改为「通道停用只终结本通道的判定条目」（`expireChannel(cfg.id)` 已按通道） |
| service L2881「不同用户的连发不互相合并」 | 删（合并按通道） |
| ticket-ledger L555「索引键 = channel:openid」 | 改为单条 `key:'global'` |
| ticket-ledger L881「scope 过滤（userIsolation）」 | 改为全量投影 + 通道标签 |
| ticket-ledger L953「结束通知落发件人的判定会话」 | 改为落全局判定会话 |

新增：

| # | 用例 |
|---|---|
| ① | 跨源不并批：A 通道判定 run 已绑 run，B 通道消息 → `delivery:'queue'`；A 第二条 → `steer`；A 条目未绑 run（帧未到）时 B 仍 `queue` |
| ② | 三封判定信（结束 / 重试 / 升级）同规则 |
| ③ | 零通道在场：判定会话已铸造 + 登记 |
| ④ | 全局块缺席 / agentId 不存在 / 含工作类行 → 全部通道拒启 + 一条 error |
| ⑤ | 通道级 `receptionAgentId` 残留 → warn 列键，运行取全局值 |
| ⑥ | 迁移：旧 map 单条采用；多条 warn + 铸新 |
| ⑦ | 热切换判定者 → 注册表 agentId 更新（视 §2.4 核对项） |
| ⑧ | `ac-client-ui-conversation/tests/session-role.test.ts`：`agent:inbound-global` → reception |

## 五、不做与留待

| 不做 | 理由 / 去向 |
|---|---|
| 方案 b（dispatch / reply 加 requestId） | 工具面与入向通道强耦合；需壳侧累加 steer 注入信封 id，跨进程 |
| 用户隔离 | 写面闸归行内闸面（`continueGates` / `dispatchNew` 加 openid × allowedTargets）；读面历史共享要正面设计——另立 CR |
| 通道级判定者差异化 | 职位是全局的；通道只带入口属性 |
| 为上下文半径做设计 | 成本已接受（裁决 7） |

## 六、文档同步

| 档 | 改动 |
|---|---|
| [inbound-channel-plan.md](inbound-channel-plan.md) | §2.3「每通道唯一且长滚动」→ 全局唯一；§5.1 判定 Agent 要求 → 全局块 + 拒启语义；§5.2 判定输入（全通道 pending + 通道标签、交付规则）；§7.4 结束通知落点；§8 配置面；§11 #3 改写为「隔离另立」；状态行追加 cr |
| [superagent-architecture.md](superagent-architecture.md) | §〇「中枢在哪」→ 全局一条；状态行 |
| [reception-web-entry-plan.md](reception-web-entry-plan.md) | 树形改写；L25 勘误注记改为「cr-1890 时每通道一条，cr-1899 起全局一条」 |
| [inbound-enablement.md](inbound-enablement.md) / [inbound-implementation-map.md](inbound-implementation-map.md) | 配置示例、条款 → 落点 |
| `CHANGELOG.md` | 条目 |

## 七、实施记录（cr-1900 2026-12-20）

B1–B4 同批落地。与本文规格的偏离（均为实施期核出的规格缺口或现码事实，按本档精神处置）：

| # | 偏离 / 核对项 | 处置 |
|---|---|---|
| I1 | §2.4 核对项：`session.register` 对已登记 id 是「首见固化」（`existing.origin` 在场即返回现状）——判定者热切换的「重新登记」刷不到注册表 agentId | singles 行 `session.register` 增 `rebind: true` 更新面：登记方重绑自己会话的**服务方**（agentId / participants / workspaceId 随判定者走，视图 + 注册表同步 emit），身份字段（origin / channel / system / originConversation）仍固化；同值重登记不写。inbound 行恒带 `rebind`（首登记同链），进程内按 uuid × 判定者 × 工作区去重 |
| I2 | §2.5 两判据面 `isReceptionConversation(rt, conv)` 与 `isReception(conv)` 终态语义完全相同（单 uuid 比较） | 并源：只留公开的 `isReception(conv)`，`rt` 参数与 `receptionConvs` Map / `receptionConvOf` / `receptionConvOfSender` / `convOfRecord` / `convOfNotify` / `cfgOfKey` / `receptionIdentOf` 全部退役；出向 / 入向记账不再传 conv（`recordChannelInbound/Outbound` 内取全局 uuid，未铸跳过） |
| I3 | §2.3 `judgeDeliveryOf` 要按 `source.channel` 判——`PendingSummary` 没有 channel 字段 | `ac-inbound-core` `PendingSummary` 增 `channel`（同一字段兼作判定输入行首的 `[通道 id]` 标签）；`openid` 过滤参数随隔离退役。同款：`ac-ticket-core` `TicketProjection` 增 `channel`（票行「通道 xxx」标签） |
| I4 | §2.6 「`PENDING_TABLE_LIMIT` 是否上调按实测」 | 未上调（20）：全局一张表后行数会随通道数增长，但判定输入的有界性优先；实测拥挤再调 |
| I5 | §四 ①「A 第二条 → steer」在 B 的条目仍 pending 时与 §2.3 规则相抵（pending 的他源条目一律算——正是关「已投递、帧未到」竞态窗的理由） | 测试按 §2.3 规则写：A1 steer → A2 steer（同源）→ B1 queue → A3 **queue**（B1 仍在飞）；B 收束后 A 新条目回 steer。入站判定 / 结束通知 / 重试信三投递点同规则有用例 |
| I6 | §2.7 `SpeakerChip`「通道标签改取消息行 payload 的通道字段」——头部席位 owner 数据只有 `{ form, agentId, conversationId, single }`，读不到消息行 | 去通道标签（只画「前台」，title 注明通道按入站消息行标注——InboundBubble 已带 `payload.channel`）：宁可不标也不标错 |
| I7 | `ChannelRuntime.channelLedger`（startChannel 铸的 ExternalLedgerWriter）从未被读——实际写卷走 `channelLedgerOf` 惰性铸造 | 删除（零冗余）；单卷 writer 改单实例字段，不再按 uuid 建 Map |
| I8 | 判据② 豁免若拿缺省 `DEFAULT_RECEPTION_TOOLS`（本身干净）去校验，等于判据①永不生效 | `ensureReception` 只把**显式配置**的 `block.tools` 交给校验，缺省清单仅用于生效职位（**cr-2169 取代**：`tools` 键退役、清单即系统指定——判据①②一并退役，只校 Agent 存在性；见 [inbound-channel-plan.md](inbound-channel-plan.md) §5.1） |
| I9 | 活数据根升级（§2.8）涉及删会话数据——不可逆 | 不由本 CR 自动执行：restart_host 前与运营者确认（哪条是测试会话、是否修剪 config.json）；loader 对旧 map 多条只 warn 不删 |
| I10 | **cr-1911 2026-12-21**：§2.7 `SpeakerChip` 行（I6 去通道标签后只画「前台」/ 任务会话票短 id + 票状态）——运营者裁决：会话头右侧徽章与左栏前台树重复，退役 | 删 `SpeakerChip.vue` 与 `conversation:header-widget#speaker(5)` 贡献（ui-tickets 四席 → 三席）；详见 [reception-web-entry-plan.md](reception-web-entry-plan.md) §七 I18 |

验证：`pnpm typecheck`（改动面 0 错，存量 5 错在他人在途文件）/ `pnpm webui:typecheck` / `pnpm check:deps` / 定向 eslint 0 错 / `gen-row-catalog`（globalConfig 声明变更）/ `pnpm test:unit` 全量（636 文件 5589 例）/ 定向 vitest ac-inbound-row 309 例、ac-host-rows singles-row、ac-client-ui-tickets、ac-client-ui-conversation session-role；`build:channel` + `webui:build` 双构建；宿主侧行改动 → `restart_host`。
