# 前台（reception）会话入口 WebUI 开工计划（reception-web-entry-plan）

> 性质：实施计划——WebUI 端前台入口：活动栏第四面板、左栏前台树（判定会话 + 票叶，票行钻会话）、主区会话视图（人工介入 / 决策卡作答 / 补充材料注入）、入站消息用户气泡、退役 aux 注意力面板。
> 状态：现行 · cr-1878 2026-12-19 立项（设计定稿 cr-1875 / 原型 cr-1870；前置 run-origin-vocabulary-plan cr-1882）· **cr-1890 2026-12-19 B1–B3 实施完毕**（落地偏离见文末「实施记录」；§2.3 介入判据按前置 cr-1889 落地事实改读会话身份）· cr-1892 2026-12-20 票叶去执行者名 / 钻取条目改会话标题（§2.2、§七 I15）· cr-1898 2026-12-20 channel:webui 运营者前台虚拟通道（§2.3 chip 分形、§2.4 介入语义、§七 I16）· cr-1900 2026-12-20 判定会话全局一条（[reception-global-session-plan.md](reception-global-session-plan.md) §2.7：树 = 置顶判定会话 + 通道根；进面板落单 uuid；chip 按 webui 通道在场判；§七 I17）· cr-1911 2026-12-21 会话头身份徽章退役（§2.3 / §六 改写，§七 I18）· cr-1979 2026-12-24 lead 票根「Agent 任务」（§2.2 树加根 / 组两行、账停用行补注；§七 I19：I15 agentId 死字段收口）
> 读者：实施 B1–B3 的开发者；评估「前台在 WebUI 里长什么样」的人。

## 〇、一句话

**活动栏进前台面板 → 左栏一棵树（置顶判定会话 + 通道根 → 票）→ 点票进任务会话 → 在同一会话视图里介入 / 作答 / 注入。全部复用 `main:perspective#single`，零新视角、零新会话组件。**

## 一、背景与用户裁决

### 1.1 裁决链（2026-12-19，cr-1870 → cr-1875）

| # | 用户裁决 | 落点 |
|---|---|---|
| 1 | 活动栏新增入口 | `ListPanelId` 加 `'reception'`，与 agents / sessions / tracking 并列 |
| 2 | 左栏 = 票 + 会话的二级树，类似工作区树 | 根 = 前台（通道），叶 = 判定会话 + 票（SessionList 工作区树同配方） |
| 3 | 票是一等叶、会话从票钻 | 票行不展开会话叶；单派活直接打开，多派活出钻取浮层 |
| 4 | 右侧 = 前台会话；点左栏会话右侧同步进入 | 进面板缺省落判定会话；选中票 → 该任务会话。**cr-1893 落地**（cr-1890 实施漏项）：面板挂载 = 进前台——主区可渲染会话（`board.activeSingle`）不属于前台（判定会话 ∪ 票的派活会话）时 `selectSingle(第一棵有判定会话的根)`；已在前台则不动。两道就绪闸：判定会话索引在场 + `board.loaded`（开页时面板随 boot 挂载，快照先于 singles-boot 到达——未 loaded 时 `selectSingle` 对前缀外会话静默返回），落点推迟一宏任务让 `openDefaultSingle` 启动恢复链先跑完（否则被 `restoreLastSingle` 顶回上次会话）。落点经 `fetchSingle` 异步到达（~300–800ms）。**cr-1896 泛化**：落点逻辑迁至 `ac-client-ui-tickets/client/panelEntry.ts`，经壳 `primary-sidebar:domain` 贡献的 `meta.enter` 契约执行（与 Agent 列表 / 会话列表三面板同一机制）——就绪闸改为 `await` 两刷新（票账快照 + singles 列表，共享在途航班）落定，启动链时序由壳显式承接（不再 `setTimeout` 猜微任务序），进面板壳先收主区覆盖层（主栏收起再展开的重挂载只重跑落点、不收覆盖层）；落前清 Agent / 群选中（互斥） |
| 5 | 入站消息渲染为特殊用户气泡 | `inject-card:view` 注册 `im-inbound` 专用卡 |
| 6 | 区分运营者消息与入站消息 | 三种用户侧气泡：我 / 入站 / 介入（§2.3） |
| 7 | 退役 aux 注意力面板 | 删 `ac-client-ui-tickets` 的 aux 贡献，扩展为 primary-sidebar 贡献 |

勘误注记：cr-1890 时判定会话每通道一条（`userIsolation` 时每通道每用户一条），v3 把前台升格为树根、多通道长出多棵同形；**cr-1899 起判定会话全局一条**（`inbound.reception` 全局职位块）——树改形为「置顶判定会话 + 通道根」（§2.1 / §2.2），用户最初的「判定会话只有一个」成为事实。

### 1.2 现状事实（实施前核对）

| 事实 | 出处 |
|---|---|
| 判定会话映射 `receptionConvs: Map<key, uuid>` 是 inbound 行私有 | `ac-inbound-row/src/service.ts` L2084 / L2144——WebUI 不知「哪条是前台」 |
| `inbound/tickets` list 回执 = `{disabled, tickets, omitted}` | 同 L2766–2783 |
| 票 ↔ 会话关联 = `dispatches[].conversationId` | `superagent-architecture.md §2.2` |
| 任务会话 `SingleMeta.origin = agent:<receptionAgentId>` + `channel` | `dispatch-session-contract.md §四` |
| 判定会话 `session.json.origin = 'inbound'`（cr-1403）；singles 注册表是否收录取决于 `receptionWorkspace` 是否配过（`hookReceptionWorkspace`） | `ac-inbound-row/src/service.ts` L2440 |
| 运行跟踪面板跳任务会话 = `singlesBoard.selectSingle(id)`（首页外经 `singles/get`） | `ac-client-ui-runview/client/RunTrackingPanel.vue` L277 |
| 入站消息行 = `role:context, source:'im-inbound', payload{channel, platform, openid, name?, platformMessageId?, direction:'in'}` | `ac-inbound-row/src/service.ts` L2241–2261 |
| 注入卡按 kind 选举专用视图（问答卡 `durable-interaction` 是第一例） | `ac-client-ui-conversation/client/injectCardViews.ts` |
| aux tickets 选区 `id:'tickets', order:26` | `ac-client-ui-tickets/client/index.ts` L26–46 |

## 二、终态规格

### 2.1 壳

```
活动栏 [头像][Agent][会话][前台 ●1][…]
主侧边栏（primary-sidebar:domain panel=reception）
  A 判定会话 · admin   暂无票              ← 置顶（全局一条，cr-1899）= 中枢
  📁 运营者前台                  0/2      ← 根 = 通道（入口；webui 根置顶）
  📁 QQ 群机器人                1/5      ← 等人 / 共
     ▾ 等人中                   1      ← 唯一强调的分段（warn 色）
       🎫 排查 CI 红灯…      待答
     ▾ 进行中                   2
       🎫 更新 README 安装步骤…
       🎫 重构 WebUI 设置面板  ↗       ← 多派活票：点出钻取浮层
     ▸ 待续投                   1
     ▸ 已收束                   1      ← 缺省折叠
主区（main:perspective#single）
  判定会话 / 任务会话（同一 ConversationView single 形态）
```

### 2.2 树结构规则

| 节点 | 规则 |
|---|---|
| 置顶 | 判定会话（全局一条，cr-1899：判定者头像 + `agent:inbound-global` 身份；`reception[]` 恒 ≤ 1 条，职位不可用则缺席）——点 = `selectSingle(reception[0].conversationId)`；固定置顶于树之上，不再挂根下 |
| 根 | 通道一棵（入口；`channels[]` ∪ 票面出现但不在场的 `scope.channel`——后者 `running:false`，通道已删的票有根可归）；票按 `scope.channel` 归根（`userIsolation` 隔离根退役）；webui 根名「运营者前台」置顶；计数 = 等人中 / 总票数；hover 动作 = 通道设置（预留，可先不画） |
| 根（Agent 任务） | cr-1979：lead 票（Agent 自己的任务账，superagent-tickets-plan §七——与 inbound 账**并列不合并**，账的边界在 `buildReceptionTree(snap, leads)` 签名上可见）一棵「Agent 任务」根，排在通道根之后；lead 票为空 / 读面（`tasks/list`）不可用 → 不画；计数 = 等人（lead 口径）/ 总票数 |
| 组 | 根下按发起 Agent（`leadId`）分组：头像 + 名册名（不可辨回落 id），可折叠；组内复用桶与票叶——**等人按账分叉**：lead 票 `¬cancelled ∧ blockers` 即等人（done 仍等人可见，壳 `TicketStore.active()` 同口径），inbound 票仍 `working ∧ blockers`；叶只读（不画 stop / retry——撤回权在 lead Agent 的 `stop_subagent({ticket})`，面板无对应 RPC） |
| 桶 | 等人中（warn 色标签 + 展开缺省）/ 进行中 / 待续投（recoverable）/ 已收束（done + cancelled + observed，缺省折叠）——桶头 SessionList `.bucket-head` 同配方；桶块住 `ReceptionBuckets.vue`（通道根 / lead 组共用） |
| 票叶 | 30px 单行：decision（单行省略，title 全文带状态 / 轮次 / 时间）+ 多派活「N 条会话」；等人中叶琥珀底 + `待答` 徽章；hover 动作 = 撤回（stop，working/recoverable）/ 重试（retry，recoverable/done）。**不显示执行者名**（cr-1892：worker 预设名「创造模式」等对票无信息量，读作「模式徽标」——见 §七 I15） |
| 钻取 | `dispatches.length === 1` → 直接打开该 conversationId；多派活 → `useAnchoredMenu` 浮层列会话（在飞 primary 点 / ok 绿点 / failed 红点），条目主标签 = 会话标题（singles 域 `board.titleOf` 单源；未装载回落「会话 <id 尾>」）· 结局 · 轮次，点条目打开 |
| 账停用 | `disabled:true` → 树只画置顶判定会话 + 通道根 + 一行说明（Agent 任务根不受 inbound 开关影响，照画）；空态文案见原型（零通道在场 → 只有置顶判定会话；`reception[]` 空 + 零根 → 「未配置入向通道」） |

### 2.3 三种用户侧气泡（同一右侧位）

| 气泡 | 判据 | 形态 |
|---|---|---|
| 我（普通发言） | 用户发言 ∧ 会话身份 = 用户自己开的会话（注册表 `meta.origin` 缺席 / `user`——cr-1890 改读会话身份，见 §七 I1） | 现行 UserMessage（primary-light） |
| 入站（IM 用户经通道） | 注入卡 kind `im-inbound`（context 行 source） | raised 底 + `--primary-border-soft` 描边；发送者行 `<通道图标> <平台名> · <openid 尾> · <时间>`；气泡内 chip `入站 · msg <platformMessageId 尾>`；**不折叠**；附件走 ContextInjectCard 同款图片面 |
| 介入（运营者对非自己发起的会话说话） | 用户发言 ∧ 会话身份 ∈ {reception, task}——注册表 `meta.origin` 以 `agent:` 开头（`agent:inbound-<key>` = 判定会话；cr-1890 改读会话身份：cr-1889 后所有 WebUI 发言恒 `origin:'direct'`，来由词不再区分介入，见 §七 I1） | raised 底 + warn 描边；发送者行 warn 色 `介入 · 不经判定`（判定会话）/ `介入 · 注入任务`（任务会话） |

输入卡上下文 chip（cr-1899：判定会话全局一条，不再按 origin 的通道键判——看 webui 通道是否配置）：判定会话 = webui 通道在场 info「直达判定者 · 派活进账」/ webui 通道缺席 warn「介入 · 不经判定 · 不进账」；任务会话 = 「→ tk-xxx · steer」+「作答 = 替用户答复」。底部 dock 最多一张（决策请求）。会话头不画身份徽章（cr-1911 退役 SpeakerChip——左栏前台树置顶判定会话 / 票叶 → 任务会话已陈述身份，头部右侧只留 cr-1792 控件组；判定会话身份由头部标题「判定会话 · <判定者>」承载）。

### 2.4 介入语义（不改架构不变量）

| 动作 | 数据面 | 说明 |
|---|---|---|
| 对判定会话发消息（webui 通道缺席） | `conversation/deliver` 普通 user 发言（origin `direct`，source `user`） | 人在场不经判定（架构档 §三边界表）；驱动一次判定 run；不进任务账（cr-1898：对 IM 判定会话的介入 = 替 IM 用户查询 / 纠偏；运营者自己的任务要进账 → 配置 webui 通道——下行） |
| 对判定会话发消息（webui 通道在场，channel:webui） | `conversation/deliver` → `isWebuiReception`（webui 运行时在场 ∧ 会话 = 全局判定会话，cr-1899）→ `inbound.deliverInbound`（入站链：白名单 / 幂等 / 配对登记 / 判定信带入站锚，cr-1898） | 经判定（与 IM 消息同一条链）；dispatch 可用、派活进任务账（票 scope = webui × operator）；出向落本会话通信卷——终稿 / reply / 结束通知产出运营者在此读；决策卡不转发（WebUI 待答卡作答） |
| 任务会话作答 | `interaction/reply` | 替用户答复 ask_questions；blocker 出账 |
| 任务会话发消息 | `conversation/deliver` delivery steer / queue | 补充材料注入本任务；不回前台不记账 |
| 撤回整票 | `inbound/tickets stop` | 账面 cancelled + 在飞 run 中断（左侧树 hover） |

## 三、分批切分

| 批 | 改动面 | 测试标准 | 验证目标 |
|---|---|---|---|
| **B1 壳与读面** | `ac-client-ui-layout`：`ListPanelId` 加 `'reception'`（`uiStore.loadPrimaryPanel` / `ActivityBar` emit 类型 / `MobileTabBar` tabs）；`primary-sidebar:domain` def 增 `badge?: () => number \| string \| null`（壳安全求值渲染到活动栏钮，与 aux `rail.badge` 同契约）。`ac-inbound-row`：`inbound/tickets` list 回执增 `reception: Array<{ key, conversationId, agentId, channel, openid? }>` + `channels: Array<{ id, adapter, running }>`。存量判定会话补登记：boot 时对 `receptionConvs` 全量跑一次 `hookReceptionWorkspace`（已幂等）或新增 `session.register` 仅登记（无 workspace 时也要进 singles 注册表——需 singles-row `singles/create` 之外的登记面，评估后定） | `pnpm typecheck && pnpm test:unit && pnpm check:deps`；`npx vitest run packages/ac-inbound-row packages/ac-client-ui-layout`；动壳装载行 → `pnpm test` 全量 | ① 活动栏第四钮可切面板，持久化键 `agentchat.primaryPanel='reception'` 刷新保持；② `inbound/tickets` list 回执带 `reception[]`，与 `receptionConvs` 一一对应；③ 未配 `receptionWorkspace` 的存量判定会话在 `singles/get` 可见 |
| **B2 前端行** | `ac-client-ui-tickets`（扩展，不新增包）：新增 `ReceptionPanel.vue`（树）+ `ReceptionLeaf.vue`（票叶）+ `DrillMenu.vue`（多派活浮层）；`client/index.ts` 改贡献：删 `aux-sidebar` 注册，加 `primary-sidebar:domain`（meta.panel='reception''，badge = 等人中数）；新增 `InboundBubble.vue` + `registerInjectCardView('im-inbound', …)`；新增 `SpeakerChip.vue`（`conversation:header-widget` order 5：前台 / 任务身份徽章）+ `InterveneContextChip.vue`（`conversation:dock-widget` order 1 或 ChatInput 内嵌——按 dock 三态契约取舍）；`UserMessage.vue` 增 `variant: 'operator'` prop（判据 §2.3 介入行）。删 `TicketsPanel.vue` / `TicketsPanelHost.vue`；`package.json` `ac.faces.web.seats` 去 `aux-sidebar` 加四席。docs：`ui-rows-and-slots.md` §2 树撤 `aux#tickets(26)`、§1.2 行册改贡献面；`superagent-architecture.md` G6 落点改写 | `pnpm webui:typecheck`；`pnpm --filter ac-ui-app build:channel` + `pnpm webui:build`（双构建配对）；`npx vitest run packages/ac-client-ui-tickets`（tickets-view 纯逻辑测试扩树排序 / 钻取分组） | ① 单通道共享态一棵树；等人中桶置顶展开；② 点单派活票 → 主区切该任务会话（`activeSingleId` 命中）；多派活票 → 浮层列会话；③ 入站消息渲染为右侧气泡（双主题过目），发送者行 / chip 在场；④ 判定会话运营者发言渲染介入气泡（依赖 cr-1877 批 A 的发言行 origin）；⑤ aux rail 无「任务」钮；`agentchat.auxPanel='tickets'` 存量值不报错（选举回落） |
| **B3 验证与生效** | `restart_host`（inbound 读面改了 + 通道 rev 重扫 cr-1330）；真机走查 | 双主题 × 单通道 / 多通道 / 账停用 / 空态；等人中决策卡作答闭环；票钻会话；介入气泡 | 走查清单全过；`cr-git check` 绿 |

## 四、原型与截图

- v3 定稿：`sandbox/prototype/reception-view-v3.html`（v1 全量 / v2 克制版保留对照）
- 截图：`workspace/home/screenshots/reception-v3-{judge-dark,drill-dark,waiting-light}.png`
- 视觉规范：kit 令牌 / `.ui-row` / `.ui-badge` / DockCard 配方复刻；根 30px 文件夹行、叶 30px 缩进 28px（SessionList `.ws-node` / `.ws-children .list-item` 同款）

## 五、依赖与开放项

| # | 项 | 状态 |
|---|---|---|
| 1 | [run-origin-vocabulary-plan.md](../session/run-origin-vocabulary-plan.md) 批 1 + 批 2 | **前置**——介入气泡判据（发言行 origin）与权限门「人在场」靠它 |
| 2 | 判定提示词认识「运营者介入」 | 随 B1：`face.ts` system 加一句「本轮输入若来自 WebUI 运营者（source=user ∧ origin=direct），按指令执行，不要再次判定意图、不要 reply 回 IM 用户」；正文头标注方案（user 域原文 / agent 域带前缀）待裁 |
| 3 | 判定会话 singles 登记 | 存量未配 workspace 的判定会话不在注册表——B1 内决定补登记面 |
| 4 | 窄屏 | 前台面板在 MobileTabBar 是否占 tab（建议：进「更多」sheet 不占 tab） |

## 六、代码映射点

| 面 | 落点 |
|---|---|
| 活动栏第四面板 | `packages/ac-client-ui-layout/client/{uiStore.ts,ActivityBar.vue,MobileTabBar.vue}` |
| 面板 badge | `PrimarySidebarHost.vue` + `activityBarActions.ts`（badge 求值与 auxBadgeText 并源） |
| 树 / 叶 / 钻取 | `packages/ac-client-ui-tickets/client/{ReceptionPanel,ReceptionLeaf,DrillMenu}.vue`（新） |
| 票→会话 | `singlesBoard.selectSingle`（`ac-client-ui-singles/client/index.ts` L658）/ `setSingleContext`（首页外兜底） |
| 入站气泡 | `ac-client-ui-tickets/client/InboundBubble.vue` + `registerInjectCardView` |
| 介入气泡 | `ac-client-ui-conversation/client/Message/UserMessage.vue` variant prop |
| inbound 读面 | `packages/ac-inbound-row/src/service.ts` `ticketsRpc` |
| 浮层条目标签 | `ReceptionPanel.vue` `drillLabelOf`（`board.singles` + `board.titleOf`——ac-client-ui-singles client 单源） |

> 变更登记：cr-1878 2026-12-19 立项（裁决链 cr-1870 / cr-1875；前置 cr-1877）；cr-1890 2026-12-19 实施（§七）；cr-1891 2026-12-20 钻取浮层样式修复（`useAnchoredMenu` 漏解构 `{ style }`——浮层贴 body 下沿落视口外）；cr-1892 2026-12-20 票叶去执行者名 + 浮层条目改会话标题（§2.2 票叶 / 钻取行改写，§七 I15）；cr-1893 2026-12-20 入口策略落地（§1.1 #4 落地细则——面板挂载即进前台，cr-1890 实施漏项）；cr-1896 2026-12-20 入口策略泛化到壳 `meta.enter` 契约（§1.1 #4——前台 / Agent 列表 / 会话列表三面板同一机制，组件内落点块迁出为 `client/panelEntry.ts`）；cr-1898 2026-12-20 channel:webui 运营者前台虚拟通道（§2.3 chip 分形、§2.4 介入语义、§七 I16——取代 cr-1895 的来源解析方案）；cr-1900 2026-12-20 判定会话全局一条（§2.1 / §2.2 树改形、§2.3 chip 判据、§2.4 介入语义、§七 I17）；cr-1911 2026-12-21 会话头身份徽章退役（§2.3 / §六 改写，§七 I18）；cr-1979 2026-12-24 lead 票根「Agent 任务」（§2.2 树加「根（Agent 任务）」/「组」两行、账停用行补注；§七 I19）。

## 七、实施记录（cr-1890 2026-12-19）

三批同 PR 落地；与本档规格的偏离（均为实现期核出的规格缺口或前置事实变化，按本档精神处置）：

| # | 偏离 | 处置 |
|---|---|---|
| I1 | §2.3 介入判据写的是 `origin:'direct'` ∧ `session.origin ∈ {task, inbound}`——前置 cr-1882 撤回 Speaker 轴、cr-1889 落地后：**所有 WebUI 发言恒 `meta.origin:'direct'`**（发信点显式化），来由词不再能区分「介入」；壳侧 `session.json.origin` 也不出宿主进程 | 判据改读**会话身份 = 注册表 `meta.origin`**（`SingleView.origin` 自 cr-1890 透传）：缺席 / `user` → 我；`agent:inbound-<key>` → 判定会话（介入 · 不经判定）；其余 `agent:<id>` → 任务会话（介入 · 注入任务）。归一函数 `sessionRoleOf` 住 ac-client-ui-conversation `client/sessionRole.ts`（气泡 / 身份 chip / 输入 chip 三处同源）。人的可达性（H1 / H2）仍由 cr-1889 的 `humanReachable` 在壳侧保证，前端不参与 |
| I2 | §1.2「实施前核对」漏了一条读面事实：宿主 `conversationDirs` 不认 `meta/session-redirects.json`（cr-1437 寻址契约只有壳 `LedgerService` 与判定者读面认）——**WebUI 对判定会话只见 user 域回信行**，判定 run / 入站消息 / 事件行全部不可见，§2.3 的入站气泡根本无数据 | 根因修：重定向表读面并源 `ac-ledger-core/redirect.ts`（壳 LedgerService / 宿主 conversationDirs / ac-session-index sessionDirs / 判定者 history 四处同源，mtime 键缓存）；`conversationDirs` 并入真身 session 卷（前）与通道通信账 delegation 卷（后；`redirect:'session'` 档给 LLM 回放计量排除通信账）；通信账发言行读侧归位——出向回声 `im-outbound` 不重投（reply / notify 工具事实已在 run 轨迹）、cr-1447 前旧形入站 message 行归一为 context `im-inbound`（payload 降级带 `legacy`）；直落 context 行补透传 payload / attachments（ViewRow 契约本就声明，此前只有 run 归口卡带） |
| I3 | §2.2 入站气泡「`inject-card:view` 注册专用卡」——注入卡挂位只有「挂 agent 轮」一种（锚定 / run 归口 / 链头链尾），没有「时间线独立位」 | `InjectCardViewDef` 增 `placement?: 'turn' \| 'timeline'`（缺省 turn）：timeline 卡在 buildTurns 以 system 空轮占时间线原位（useTurnDisplayItems 降级位逐卡直出），服务端派生的 anchor / run 归口不消费——入站消息是「用户侧事实」不是给模型的材料 |
| I4 | §三 B2 的 InterveneContextChip「`conversation:dock-widget` order 1 或 ChatInput 内嵌——按 dock 三态契约取舍」：dock 是 DockCard 列（卡片级），一行 chip 塞进去体量失真 | 新开 `conversation:composer-hint` 席（ChatInput 工具栏左段 SlotOutlet，ownerProps = form / conversationId / single；三态契约同 dock） |
| I5 | §2.2 票叶「执行者」与 §2.2 钻取浮层「执行者名」——账面派活条目只有 `conversationId`，前端无法解析执行者 | 宿主读侧补：`inbound/tickets` list 回执的派活条目带 `agentId`（注册表 meta 反查，不可辨缺席；账面不存） |
| I6 | §2.2「判定会话恒登记 singles 注册表」——cr-1451 的 `hookReceptionWorkspace` 只在配了 `receptionWorkspace` 时登记 | 改恒登记（`registerReceptionSession`：origin `agent:inbound-<key>`、participants、契约 C4 channel 词形、workspace 可选）+ `reload()` 末尾对 `receptionConvs` 全量补登记（通道已删的存量键回落 meta 既有 agentId，不可辨不登记） |
| I7 | §五 #4 窄屏裁决未定 | 不占底部 tab：`MobileMoreSheet`「面板」区列不占 tab 的 primary-sidebar:domain 贡献（`MOBILE_TAB_PANELS` 单源分界），前台项带徽章与「当前」标 |
| I8 | §2.2 hover 动作「撤回（stop，working/recoverable）」与 B5 面板旧判据「stop 限 observed/working」不一致 | 按本档：`canStop` 含 recoverable（宿主 `ticketStop` 本无状态闸） |
| I9 | §2.2 多派活浮层「`useAnchoredMenu` 浮层」：原型画在叶右侧，kit 组合式只做上 / 下弹 | 用 `useAnchoredMenu` 下弹（与头部动作菜单同形态）+ `useClickOutside` 点外关闭 |
| I10 | §2.2 判定会话叶「运行中」徽章（原型） | 未做——runs 快照只在对桶 / single 活动桶上可寻，判定会话运行态读面待 runs/snapshot 收录 reception 会话后补；叶选中态 / 等人徽章不受影响。判定会话 / 票叶的执行者名经名册解析：判定者「艾吉」、worker 显示注册名 |
| I11 | §五 #2 判定提示词「按指令执行，不要再次判定意图、不要 reply 回 IM 用户」 | GUIDELINES_INBOUND 补句（cr-1890 原口径：本轮无入站来源，`dispatch` / `reply` 不可用，给出建议指令由运营者决定）。cr-1895 曾开放介入 run 的 dispatch（会话身份来源解析），**cr-1898 撤回**：运营者自己的任务改走 channel:webui 运营者前台（见 I16），对 IM 判定会话的介入回到不进账——提示句补一句指向运营者前台。正文头标注方案未裁（未做） |
| I16 | **cr-1898 channel:webui**：运营者坐在电脑前主要经 WebUI 下达任务——「不进账」的限制与使用方式冲突 | 不在 dispatch 上开特例（cr-1895 方案改动面大、票挂 IM 树下语义别扭），把 WebUI 运营者前台建成**虚拟通道**（`webui` 适配器：无连接、send 恒 ok；config `inbound.channels[]` 加 `{id:'webui', adapter:'webui', allowFrom:['operator']}`）；`conversation/deliver` 命中 webui 通道判定会话 → `inbound.deliverInbound`（与 IM 消息同一条入站链：白名单 / 幂等 / 配对登记 / 判定信带入站锚），判定者 dispatch 即登记（票 scope = webui × operator），**dispatch 核心路径零改动**；出向只落判定会话通信卷（im 视图呈现），决策卡不转发（不入挂起队列——下一条发言不被吞作答案），超时 / 停用不告知；判定提示（webui 通道）与结束通知 / 三封判定信按票来源通道改措辞（写终稿给运营者，不要求 reply）。前端：树根「运营者前台」置顶、进面板优先落它、chip「运营者前台 · 直达判定者 · 派活进账」、IM 判定会话 chip 恢复「不进账」。web-api 软取 inbound 行（缺席回落直投） |
| I12 | 真机走查实锤：`registerInjectCardView`（cr-765 既有助手）经根 runtime `clientRuntime()` 注册——`slots.register` 的 effect 挂在根 fiber 上无人 flush，注册静默不发生（48 张入站卡全回落通用卡；ask 行 cr-801 起直调 `ctx.slots.register` 正是绕开了它，助手自此无生产调用方） | 助手改双形态（生产行传贡献方 ctx——注册即归属；无 ctx 形态只剩 runtime 未装配的测试面）修根因；本行仍按 ask 同款直调 `ctx.slots.register('inject-card:view', …)`——seats 对账门（apps/ui seats-gate 静态扫描）只认字面量键。ask 行的死 import 顺手剪除 |
| I13 | §1.2 事实「票 ↔ 会话关联 = dispatches[].conversationId」——任务会话在注册表（`singles/get` 可开），但分向词 `origin` 住注册表条目、不进视图：前端拿到 `SingleSession` 无身份，介入气泡 / 身份 chip / 输入 chip 对存量任务会话全部判成「我」 | `singles/list` / `singles/get` 读面自条目驻留 origin 并入视图（`withOrigin`——缓存视图不随 meta 重建，读时并入存量同样在场）；判定会话缺省标题「判定会话」（`isReceptionSessionOrigin` 单源 ac-agents-core）+ 会话头按身份钉「判定会话 · <判定者>」（存量条目的派生标题是判定者终稿的 markdown 标题） |
| I14 | 原型克制版 v3 的判定会话场景不画「[入向消息]」信封行——那是给判定者的材料（pending 表 / 任务账快照），入站气泡已陈述原文 | TranscriptList 增 `eventFilter`，前台判定会话隐去 `[入向消息 · ` 前缀的事件分隔行（其余事件行照常）。首版把过滤条件写进 `v-else-if` 本身——被滤行落到链尾 TurnDisplayItem（turn 缺席）→ 主区崩溃退位整片空白（真机实锤）；改 `<template v-else-if>` 包分支 + 源码对拍测试锁 |
| I15 | **cr-1892 2026-12-20 用户裁决**：§2.2 票叶「执行者」撤——worker 预设名（「创造模式」「标准模式」）对票无信息量，叶行右侧读作「模式徽标」；钻取浮层条目「执行者名」同病（同票多派活常是同一 worker，两条都叫「创造模式」，不区分）——I5 / I10 的执行者名显示面就此取代 | 票叶去 `executor` prop / 显示 / title 片段 / `.rc-leaf-exec`；面板 `ticketExecutor` 退役，`executorNameOf` 收窄为 `agentNameOf`（只剩判定者用名册）。浮层条目主标签改**会话标题**（`board.singles` + `board.titleOf`——运行跟踪 2026-09-15 反馈同口径：不拿预设名冒充会话名）；不在已装载前缀的老会话回落「会话 <id 尾>」（全量标题需 `singles/get` 预取——跨行引用须经 `<pkg>/client/api` 种子而 singles 无此面，留后续）。**宿主读侧 `withDispatchAgents`（I5）与 `WireDispatch.agentId` / `DrillItem.agentId` 自此无显示消费方**——去留待裁 |

| I17 | **cr-1900 判定会话全局一条**（[reception-global-session-plan.md](reception-global-session-plan.md) §2.7）：判定者住 `inbound.reception` 全局块，`userIsolation` 退役——「每通道一棵根 + 第一叶判定会话」与「进面板优先落运营者前台」（I16）失去前提 | 树改形：判定会话固定置顶于树之上（`buildReceptionTree` 返回 `{ reception?, roots }`，`reception[]` 恒 ≤ 1 条、`WireReception.channel` 改可选兼容旧宿主）；根 = `channels[]` ∪ 票面 `scope.channel`（不在场 `running:false`），票按 `scope.channel` 归根；进面板落 `reception[0]` 单 uuid（`panelEntry` 去「优先落运营者前台」分支）；`InterveneContextChip` 改按 webui 通道在场判（不再解析 origin 的通道键）；`SpeakerChip` 去通道标签（头部席位读不到消息行——通道按 InboundBubble 行标注，宁可不标不标错——与计划「改取消息行 payload」偏离）；`WireChannel` 去 `receptionAgentId` / `userIsolation` |
| I18 | **cr-1911 2026-12-21 运营者裁决**：§2.3 / §六「身份 chip（SpeakerChip）」——判定会话「前台」/ 任务会话「任务」或「票短 id + 票状态」徽章排在会话头右侧，与左栏前台树（置顶判定会话、票叶 → 任务会话 + 状态）重复，且与 cr-1792 统一后的头部工具条争位 | 整体退役：删 `SpeakerChip.vue` 与 `conversation:header-widget#speaker(5)` 贡献（`ac.faces.web.seats` 四席 → 三席，webui.yml 重生成 v13）；头部右侧只留 cr-1792 控件组（视图下拉 / 刷新 / 任务 chip / Token 环 / 动作钮 / 更多菜单），左侧标题与左栏不动。会话身份仍由标题「判定会话 · <判定者>」、介入气泡、输入上下文 chip（→ tk-xxx · steer）与左栏前台树陈述；`ticketsStore.receptionOf`（本就无消费方）顺手删除。信息损失点：票状态「等人中 / 进行中」不再在头部常显（前台树叶仍在）；无票任务会话（subagent / Agent 开立）前台树不列，身份只剩输入 chip 与介入气泡可辨 |
| I19 | **cr-1979 2026-12-24 lead 票根「Agent 任务」**（通用任务账第二批 C；裁决 D-1 ~ D-11 见 `workspace/home/files/__creator__/research/attention-panel-root.decisions.md`）：新根落本面板树内（D-1——elect 席每 panel 一个贡献，并存只能同包内扩展；零壳 / 基座改动）；lead 票按 `leadId` 子组、排通道根之后、空 / 读面不可用不画（D-2）；徽章只计 inbound 等人（D-3）；等人按账分叉（D-4——§2.2 组行）；叶只读 + 钻会话，不画 stop / retry（D-5）；数据通道 = 事件触发重拉（`subagents/updated` ∪ `durable-interaction/*` ∪ `tasks/updated`，去抖 500ms；`onOpen` / `onEpoch` 经 resyncRetry 退避恢复——两源皆不可用才重试）+ 兜底轮询 15s → 60s（D-6 / D-10）；不新增 `./client/api`（D-7——shared-modules 不触及，无需 webui:build 配对）；lineage 并列呈现不嵌套（D-8）；输入 chip 对 lead 票派活会话同文案（D-9——`ticketOf` 两账并查）。**I15 agentId 死字段收口**（D-11）：`WireDispatch.agentId` / `DrillItem.agentId` / `drillTargetOf` 的 agentId 删除（宿主读侧 `withDispatchAgents` 仍在——后端契约不动，前端不再窄化）。桶块自面板抽成 `ReceptionBuckets.vue`（通道根 / lead 组共用，去模板重复）；inbound 账不可用而 lead 账在场 → Agent 任务照画 + 说明 |

验证：`pnpm typecheck`（改动面 0 错）/ `pnpm webui:typecheck` / 定向 vitest（ac-ledger / ac-ledger-core / ac-session-index / ac-inbound-row / ac-host-rows / ac-client-ui-layout / ac-client-ui-tickets / ac-client-ui-conversation）/ `build:channel` + `webui:build` 双构建；运行时生效：inbound 读面 + 壳账本寻址 + 宿主 web-api 读面均改 → `restart_host` + 壳换代。

