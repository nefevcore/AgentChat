# UI 行册与 Slot 树实装（webui 治理事实源）

> 性质：治理事实源——UI 行册与 Slot 树实装对照（域行 ↔ 席位 ↔ 贡献）。
> 状态：**现行**（源码快照 2026-10-27 复核；cr-703 单轨布局后首次重写；行/席口径由「行表 + vite 插件发现」改为 **manifest 通道制**）· cr-1008 2026-11-11 整理批检阅归位 · cr-1771 2026-12-16 `settings:section` 增分区 `meta.group`（左树分块，order 收为组内序；常用区 order 定序）· cr-1778 2026-12-16 退役 ui-run-nodes（会话节点面板——多视图切换〔cr-1750〕覆盖 run 导航；aux-sidebar#run-nodes(27) 撤）· cr-1799 2026-12-17 会话头窄屏折叠（新数据席 `conversation:header-menu`——视图选择器与各域动作钮收进溢出菜单，动作行按 `ui.narrow` 自隐；header-widget 拆 subagent-chip(12)）· cr-1869 2026-12-19 会话页右键菜单（`conversation:header-menu` 第二宿主 ConversationContextMenu，清单与溢出菜单并源 HeaderMenuItems；会话头新增刷新钮）+ aux 占满态（`ui.auxMaximized`——AuxActivityBar「占满（含主区）/ 收起」动作簇）· cr-1956 2026-12-23 AuxActivityBar 动作簇移栏顶（「收起」+「占满」；cr-1869 立于栏底）且两钮仅展开态可见、收起态 visibility 隐藏占位（承 cr-1955：簇高度恒定，选区钮居中不漂）；`toggleAuxMaximized` 收起态隐式展开退役为 no-op· cr-1958 2026-12-23 AuxActivityBar 栏底对称占位（与栏顶簇等高，`--aux-ab-cluster-h` 单源）——选区钮居中参照回到整栏中点· cr-1890 2026-12-19 前台会话入口（新席 `conversation:composer-hint`〔composer 工具栏左段 chip 位〕+ 补记 cr-765 既有席 `inject-card:view`；`ui-tickets` 自 aux-sidebar#tickets(26) 改 primary-sidebar:domain#reception + inject-card:view#im-inbound + header-widget#speaker(5) + composer-hint#context(1)；活动栏第四钮 `reception`，域面板 `meta.badge` 供徽章）· cr-1896 2026-12-20 面板入口策略泛化（`primary-sidebar:domain` 贡献新 `meta.enter`——进入面板即落本域主区上下文：agents / sessions / reception 三面板声明，壳 PrimarySidebarHost 经 createPanelEntryRunner 执行〔启动链后调 / 各轮串行 / 进面板先收覆盖层 / 同面板重挂载只重跑落点〕；cr-1893 前台特例收编）· cr-1897 2026-12-20 会话列表面板入口策略改按会话身份定域归属（判定 / 任务会话属前台域不留），落点「实义草稿 → 上一次用户会话 → fresh」· cr-1911 2026-12-21 退役 `ui-tickets` header-widget#speaker(5)（前台 / 任务身份徽章 SpeakerChip——左栏前台树 / 会话列表已陈述会话身份，会话头右侧只留 cr-1792 控件组；行剩三席）· cr-1996 2026-12-24 会话头「刷新」扩为页内全量对账（三入口同一 refreshPage：首屏收敛 + 名册重取 + `rpc.reconcile` 广播换代恢复链——会话列表 / 群 / runs / jobs / 子 Agent / 票 / goal / 装配视图 / pending 交互各域重拉）。
> 读者：改席位 / 动前端行装载关系的人（本文数字随代码同步，冲突时以源码为准）。
> **事实源**（本文一切数字取自下列四源；与源码冲突时以源码为准）：
> （cr-920 注记：通道清单事实源已迁 packages/ac-client-ui-*/package.json `ac.faces.web`，`apps/ui/channel/` 已退役——下文 channel 口径为历史时点记录。）
> 1. **行集** = `apps/catalog/row-catalog.json`（**65 行**〔宿主 25 + 壳 40〕，**无 ui 行**——ui 域行 cr-701 已撤；cr-1008 复核：`apps/ui/channel/` 已退役，通道清单事实源 = `packages/ac-client-ui-*/package.json` 的 `ac.faces.web`，webui 基座源文档 `apps/catalog/profile/webui.yml` 31 行；校验门 `apps/ui/tests/seats-gate.test.ts` 与 `apps/ui/tests/channels-domain.test.ts`）；
> 2. **装载面** = `packages/ac-client-ui-*/client/index.ts` 的 `slots.declare / register / inject` 调用面；各行包 `src/index.ts` 已零功能化（cr-1117：declareClient 声明注册表随旧链退役，图成员 = 行存在性，extension 自述保留）；
> 3. **边界账本** = `scripts/dep-cycles.yml`（R6/R7 白名单，只减不增；**当前边表 0 条**）+ `scripts/check-deps.mjs`（守卫；相位表 = 各行包 `package.json` 的 `agentchat.client.phase`——锚点待修，见 §3.4 疑点）；
> 4. **装载链路**（**cr-923 webui-v3 已重造，本节为 2026-10-27 时点记录；现行口径以 webui-v3.md 为准**）= 宿主 `apps/ui/src/webui-row.ts`（`GET /api/ui/boot-graph`：`assembleBootGraph` 扫 `<dataRoot>/plugins/` 的 manifest 单源）+ 浏览器 `apps/ui/client/boot.ts`；通道产物 = `apps/ui/scripts/build-channel.mjs`（`pnpm build:channels`）。现行 v3：webui 行（`apps/ui/src/webui-row-v3.ts`）产 wire 投影（活 fiber 集），前端 `boot-v3` 按 wire 装载。
>
> **复核命令见 §4 注 12**。本文不改装载语义（装配行序无装载语义，`phase` 才有）。
>
> **过程档案（已归档，勿当现状读）**：`../archive/webui/webui-slot-tree.md`（v1 调研树 + ~230 建议名词表）、`../archive/webui/webui-component-tree.md`（前端组件树）、`../archive/webui/webui-plugin-ownership.md`（薄层归属地图 v2 / DSH 对照）——其有效结论已压缩为本文附录 A/B/C 并按源码校正。
> **另档**：`webui-mobile-render-perf-plan.md`（cr-258 立项的待实施计划，独立保留）；`../archive/webui/m30-slot-semantics-refinement-plan.md`（M30 席位语义收口实录 = 席位语义裁决原文，已归档）；`../archive/platform/first-run-onboarding-plan.md`（首启向导实施记录，已归档）。

> ✅ 已销账（cr-1116）：插件库 / 工具面板文案已对齐现行装配模型（cordis.yml × cordis.patch.yml 措辞全面退役，改「出厂装配 × 行偏好 host-rows.json、恒冷生效」口径；停用/急救数据面自退役的 plugin/patch-* 重接 rows/list|set|reset）。原疑点（2026-10-27 审查）见 Note 归档根 docs-review-2026-10-27/findings-C-ui.md

---

## 0. 阅读指南

- **§1 行册**：30 前端包（base 6 + domain 24）+ 28 通道产物（域 27 + markdown-render）+ 行形态统一契约 + 基建三包 / webui 本体边界。
- **§2 Slot 树**：节点 = 席位（21 席：layout 13 / settings 3 / conversation 4 / tool 1），叶 = `NULL`（扩展位）或具体贡献（组件 + 条目 id + order）。
- **§3 归属（换轴视图）**：3.1 声明表 / 3.2 贡献表（行 → 席位#条目）/ 3.3 依赖矩阵 / 3.4 白名单边界（R6/R7）。
- **§4 注记与裁决链**：14 条注记，含被取代方案的历史裁决（不删结论，只标「谁取代谁、为什么」）；注 12 = 复核命令。
- **标记约定**（树与表通用）：`k:single` / `k:list` = 席位 kind；`elect` = 选举席（解析面按谓词或显式键选举，不经 SlotOutlet 叠加）；`scope=session` = store 座位实例轴（`entry.store` 工厂 × scopeKey=conversationId）；`pub` = 第三方可声明；`data` = 数据席（宿主渲染条目，贡献只供 `meta.def`）；`(n)` = 条目 order（缺省 100）；`[包]` = 贡献方行包；`〔注 n〕` = §4 注记。

---

## 1. 行册（30 前端包 + 28 通道）

**统一形态**：`package.json`（`ac` 字段单源：`ac.faces.web{entry,seats,isolated,theme}`——cr-901 v2.1 起包即插件）+ `src/index.ts`（宿主半边保留 `ctx.webui.declareClient` 声明——现役装载不经此路，处置待裁）+ `client/`（插件半边 = `clientPlugin({inject,apply})`）+ `tests/`（宿主半边 node / client 半边 jsdom 分文件 + 双向摘除用例；薄行无独立 tests，覆盖走消费方测试族）。

- **三处同名纪律**：boot graph 条目名 = 行 id = `ExtensionMeta.name` = `ui-<域>`；包名即身份（`ac-client-ui-<域>`，D19）。
- **「可摘除」的限定语**：**boot graph 层成立**（通道停产 → 贡献面消失，席位于宿主不残废）；**物理摘包会断 webui 构建**——base 行 5 条历史 R7 运行时边仍在代码中（§3.4），需先消边。
- 依赖方向纪律由 `check-deps` 的 R6/R7 强制（base↛domain 新边一律红灯；R6 覆盖 `.ts`/`.vue` 同权重；白名单只减不增）。
- 行规模（2026-10-27 复核 `.vue` 计数）：31 包 client 半边 **113 个 `.vue`**；文件数与体量待按 `packages/` 重算；最重仍为 ui-conversation（体量 / 文件数按 `packages/ac-client-ui-conversation` 重测）。

### 1.1 基础六件（phase: `base`）

boot graph 内按 **phase → 行 id 字典序**装载：**ui-conversation → ui-layout → ui-renderer → ui-settings → ui-theme → ui-tool**。该次序直接解释 register 姿势分布（注 8）：conversation 先于 layout 装载，故其对 layout 所辖席位（overlay / main:perspective / aux-sidebar）的贡献必须走 `slots.inject`；settings 在 layout 之后，可直接 `register` overlay。

| 包 | 行 id | 职责 | 声明席位数 |
|---|---|---|---|
| `ac-client-ui-conversation` | ui-conversation | 会话域：ctx.sessions（FeedCore/ChatCore）+ talk 视角 + 会话头 / 溢出菜单 / dock / 消息视图四席声明 + settings:section#sessionDefaults(12) + queue·approval·interaction dock 与 token-gauge 头部、System Prompt·文件编辑 aux 选区出厂贡献 + ConversationView 四形态内核族（TranscriptList/ComposerDock）+ 设置「默认会话设置」节（sessionDefaults 数据面 cr-1689；只有新会话初值——不消费声明目录：字段级路由 cr-1698 退役、组级路由 cr-1757 只到通用 / 域节） | 5 |

| `ac-client-ui-layout` | ui-layout | 应用壳：root 席 + AppFrame + 全骨架席位声明（13 席）+ 视角 / 主面板 / 选区选举解析面 + 左栏两壳（活动栏 / 主侧边栏）+ 辅助活动栏 + uiStore | 13 |
| `ac-client-ui-renderer` | ui-renderer | 渲染地基：vueRenderer / slotRender + SlotOutlet / SlotOutletItem 族 + markdown 管线（useMarkdown / abap-hljs）+ logger + ScrollableViewport（零席位贡献） | 0 |
| `ac-client-ui-settings` | ui-settings | 设置面板纯壳：左树（叶自 `settings:section` 贡献 ∪ 声明目录节派生 `mergeSectionLeaves`，按分区 `group` 分块 `groupSectionLeaves`——cr-1771）+ 全局配置保存编排 + schema 引擎 + 设置 UI kit（SettingField / ConfirmDialog / 声明字段行共用件 DeclaredConfigField）+ 声明驱动节 `DeclaredGroupsSection`（通用节〔跨域项〕+ 目录派生节 + 域行节追加路由组——组级 `section` 路由 cr-1757；字段级路由 cr-1698 退役）+ 3 席声明 + overlay 出厂贡献；外域数据面 import 清零 | 3 |
| `ac-client-ui-theme` | ui-theme | 主题行：tokens 双主题 + themeStore（零席位贡献） | 0 |
| `ac-client-ui-tool` | ui-tool | 工具卡席位宿主：`tool-card:result-view` 声明 + toolLabel / toolIcon / toolResultViews 解析面 + 选举语义（零内联卡） | 1 |

### 1.2 域行（phase: `domain`，25 行；表内即 25 行，含 ui-onboarding / ui-tickets）

| 包 | 行 id | 职责 | 主要贡献（席位#条目） |
|---|---|---|---|
| `ac-client-ui-agents` | ui-agents | 名册身份面 + agent 数据面单宿主（rosterApi）+ 编辑编排 useAgentSettings | primary-sidebar:domain#agents；settings:section#agents(10)；conversation:header-widget#agent-actions(30)；conversation:header-menu#agent-settings(30) / #agent-delete(31) |
| `ac-client-ui-browser` | ui-browser | 浏览器工具卡 | tool-card:result-view#browser |
| `ac-client-ui-desktop-storage` | ui-desktop-storage | 桌面壳「存储管理」节（壳层桥消费；无桥自摘） | settings:section#storage(90) |
| `ac-client-ui-fs` | ui-fs | fs 工具卡 ×2（write 走 Label 直达预览，cr-465） | tool-card:result-view#read / #edit |
| `ac-client-ui-goal` | ui-goal | goal 域（goalApi / useGoalTracking） | tool-card:result-view#goal；conversation:dock-widget#goal(50) |
| `ac-client-ui-group` | ui-group | 群域投影 + 群写侧（groupApi）+ 群信息面板 | overlay#create-dialog(95)；main:perspective#group(30)；aux-sidebar#group(45) |
| `ac-client-ui-jobs` | ui-jobs | 后台任务清单（jobBoard 域投影） | conversation:header-widget#jobs-chip(10) |
| `ac-client-ui-llm-pool` | ui-llm-pool | 模型池管理 + 池写 / 探测 / 发现面（poolApi） | settings:section#llmPools(20) |
| `ac-client-ui-plugin-registry` | ui-plugin-registry | 插件库 + 插件数据面（pluginApi） | settings:section#pluginLibrary(40) |
| `ac-client-ui-remote` | ui-remote | 远程设备设置节（设备列表 / 吊销 / 配对；remote-link P1） | settings:section#remote(95) |
| `ac-client-ui-run-code` | ui-run-code | run_code 程序卡 | tool-card:result-view#run_code |
| `ac-client-ui-runview` | ui-runview | 运行矩阵域（fetchRuns 族；client-only 行首例） | main#tracking(50)；primary-sidebar:domain#tracking；aux-sidebar#tracking(20)；main:perspective#pair(10) |
| `ac-client-ui-schedule` | ui-schedule | 用户日程月历（只读：事项落格 + 此刻门禁效果 + 本月事项；schedule/list RPC，ScheduleView 单源 ac-schedule-core；写口仍是 schedule 工具——cr-2144） | aux-sidebar#schedule(32) |
| `ac-client-ui-search-pool` | ui-search-pool | 搜索引擎池管理（searchPoolApi；无后端池服务，后端无池行） | settings:section#searchPools(30) |
| `ac-client-ui-shell` | ui-shell | shell 工具卡 ×2 | tool-card:result-view#bash / #pwsh |
| `ac-client-ui-singles` | ui-singles | 独立会话（ctx.singleBoard） | primary-sidebar:domain#sessions；main:perspective#single(40)；conversation:header-widget#single-actions(30)；conversation:header-menu#single-rename(30) / #single-archive(31) |
| `ac-client-ui-skill` | ui-skill | 技能目录数据面（skillsApi；纯数据行，零席位贡献） | — |
| `ac-client-ui-subagent` | ui-subagent | 子 Agent 卡 + 子会话视角 + 域投影（ctx.subagentBoard）+ 会话头子Agent chip | tool-card:result-view#subagent；main:perspective#subagent(9)；conversation:header-widget#subagent-chip(12) |
| `ac-client-ui-system` | ui-system | 版本 / 备份（systemApi） | overlay#version-dialog(97) |
| `ac-client-ui-onboarding` | ui-onboarding | 首启向导（五步覆盖层：用户/模型/搜索/Agent/导览；首启 localStorage 标记一次 + 未配模型跳过确认） | overlay#wizard(98)；activity-bar:more-menu#onboarding(10) |
| `ac-client-ui-tickets` | ui-tickets | 前台会话入口（cr-1890；cr-1900 判定会话全局一条；cr-1979 lead 票根）：主侧边栏前台树（置顶判定会话 + 通道根 → 票叶 + 「Agent 任务」根 → 按 Agent 分组的 lead 票〔只读〕；inbound/tickets + tasks/list 常驻——事件触发重拉 + 60s 兜底）+ 入站消息气泡 + 输入上下文 chip | primary-sidebar:domain#reception（meta.badge = inbound 等人中数 → 活动栏第四钮徽章）；inject-card:view#im-inbound（placement timeline）；conversation:composer-hint#context(1) |
| `ac-client-ui-timer` | ui-timer | 定时器视图 + 定时数据面（timerApi） | aux-sidebar#timers(30) |
| `ac-client-ui-todo` | ui-todo | todo 域 | tool-card:result-view#todo；conversation:dock-widget#todo(40) |
| `ac-client-ui-usage` | ui-usage | Token 用量（usageApi） | overlay#panel(96)；aux-sidebar#usage(15) |
| `ac-client-ui-web` | ui-web | web 工具卡 + 网络搜索面板 | tool-card:result-view#web_search；aux-sidebar#search(12) |
| `ac-client-ui-workspace` | ui-workspace | 工作区 / 文件面（fileApi 上传登记） | overlay#file-preview(90)；aux-sidebar#preview(10) / #workspace(40) |

### 1.3 边界与本体（原「薄壳」）

- **基建三包**（纯库 / 运行时，不占行、不可摘除）：`ac-client-slots`（SlotCore 纯核 + SlotStoreAxis）、`ac-client-runtime`（ClientContext / SlotRegistry / clientRuntime）、`@agentchat/webui-kit`（设计原语：46 文件 / 36 个 `.vue`，2026-10-27 复核）。
- **webui 本体** = `apps/ui`（包名 `ac-ui-app`）：`src/` 服务半边（`webui-row.ts` / `webui-graph.ts` + `assets/` + `shims/`）+ `client/`（`boot-v3.ts` / `isolated-host-v3.ts`（isolated 档 srcdoc 宿主，cr-934）/ `module-system.ts` / `seeds-v3.ts` / `main.ts` / `rpc-host.ts` / `rpc-wire.ts`）+ `themes/`。装配序列第④步 = `client/boot-v3.ts` 的 wire 装载（webui-v3 cutover）；旧 `isolated.ts` / `isolated-runtime.ts` / `isolatedView.ts` / `ui-plugin-iframe.html` 已随 cr-934 物理删除。
- **相关不占行包**：~~`ac-webui`~~（**cr-1117 物理退役**——`ctx.webui` 声明注册表消费端点随旧链 cr-933/934 删除，包零装配零 importer）、`ac-webui-extensions`（第三方 UI 声明词汇表纯数据包；LEGACY_SLOT_CATALOG 单源锚点在役——settings/slotCatalog 深路径 + ac-plugin-core 安装校验双消费，行已退役，见裁决链）。

> ✅ 已销账（cr-1117）：32 个 `packages/ac-client-ui-*/src/index.ts` 已零功能化（declareClient 死面清除，extension 自述保留——plugin/extension-catalog 活消费）；宿主半边测试改写为「装载/卸载零副作用 + extension 形状锁」。原疑点（2026-10-27 审查）见 Note 归档根 docs-review-2026-10-27/findings-C-ui.md

---

## 2. Slot 树

树按 AppFrame 渲染层级排布；席位 schema 与贡献面由 §3 两表核对。

```text
root 〔k:single·factory——layout 出厂占用 webui-base-layout.app-frame(0)，封印后拒绝动态注册〕
└─ AppFrame [ui-layout]
   │  〔页面骨架词汇 = VSCode 布局同款：[menu-bar 顶部菜单栏·预留] /
   │   [activity-bar][primary-sidebar] / [main][aux-sidebar] / [bottom-panel·预留] /
   │   [status-bar·预留] + overlay 覆盖层〕
   ├─ activity-bar 〔k:list〕→ ActivityBarHost [ui-layout]
   │  ├─ activity-bar:plugin-actions 〔k:list·data·pub〕
   │  │     └─ NULL（第三方插件动作位——/ui-plugin/ 通道落点）〔注 1〕
   │  └─ activity-bar:more-menu 〔k:list·data·pub〕（cr-301：更多菜单项位——两项硬编码之外的数据化追加面）
   │        └─ 「新手引导」重播项 [ui-onboarding]
   ├─ primary-sidebar 〔k:list〕→ PrimarySidebarHost [ui-layout]
   │  └─ primary-sidebar:domain 〔k:list·elect——按 ui.primaryPanel × meta.panel 选举，
   │     与外层 primary-sidebar outlet 分离防叠加；meta.enter = 面板入口策略（cr-1896）：
   │     进入面板（开页首进 / 活动栏切换）壳先收主区覆盖层再调一次，域行把主区落
   │     本域缺省上下文——可异步等自身数据就绪；同面板重挂载只重跑落点、不收覆盖层〕
   │     ├─ agents    → AgentListHost（meta.panel=agents；meta.enter → Agent 直聊：上次 Agent 可恢复则恢复 / 名册首位，client/panelEntry.ts）[ui-agents]
   │     ├─ sessions  → SessionListHost（meta.panel=sessions；meta.enter → 会话列表域：主区在用户会话〔origin 缺席 / user〕不动 / 前缀外重物化；判定 / 任务会话属前台域不留——落实义草稿 → 上一次用户会话〔域内记录 agentchat.lastUserSingle〕→ fresh，SingleBoardService.enterDefault，cr-1897）[ui-singles]
   │     ├─ reception → ReceptionPanel（meta.panel=reception；meta.badge → 活动栏第四钮徽章，cr-1890；meta.enter → 判定会话，client/panelEntry.ts，cr-1893 → cr-1896；cr-1979 树加「Agent 任务」根〔lead 票按 Agent 分组、只读〕）[ui-tickets]
   │     └─ tracking  → RunTrackingPanel（meta.panel=tracking；无入口策略——进面板不动主区）[ui-runview]

   ├─ main 〔k:list·elect——主区视图选举：active() 谓词 × order 小者先〕
   │  ├─ perspective-host(100) → PerspectiveHost（恒真兜底；keepAlive 保活）[ui-layout]
   │  │  └─ main:perspective 〔k:list·elect·pub〕
   │  │     ├─ subagent(9)  → SubagentConversationView [ui-subagent]
   │  │     ├─ pair(10)     → ConversationView（readonly 只读形态）[ui-runview]
   │  │     ├─ talk(20)     → ConversationView（1v1）[ui-conversation]
   │  │     ├─ group(30)    → ConversationView(group) [ui-group]
   │  │     ├─ single(40)   → ConversationView(single) [ui-singles]
   │  │     └─ NULL（第三方主区视图扩展位）
   │  ├─ tracking(50) → RunTracking（volatile——离开即卸载，轮询随卸载停）[ui-runview]
   │  └─ NULL（第三方主区视图扩展位——未来全屏设置页 / 看板等）
   ├─ aux-sidebar 〔k:list·elect——辅助侧边栏区域（第四区域本身）
   │  │  选举 = 显式选区 ui.auxPanel 优先、active() 回落 × def.order 小者先；
   │  │  rail 按钮序 = def.order；选区缺省 volatile（keepAlive 旗标留作扩展位）；
   │  │  无当选选区且无 rail 按钮（行卸载）→ 区域整体消失〕
   │  ├─ preview(10)    → FilePreviewPanelHost [ui-workspace]
   │  ├─ search(12)     → WebSearchPanelHost [ui-web]
   │  ├─ usage(15)      → TokenUsagePanelHost（keepAlive）[ui-usage]
   │  ├─ tracking(20)   → RunTrackingSidebarHost（keepAlive；rail badge=运行中会话数）[ui-runview]
   │  ├─ file-edits(24) → FileEditsPanelHost（keepAlive）[ui-conversation]
   │  ├─ timers(30)     → TimersPanelHost（keepAlive）[ui-timer]
   │  ├─ prompt(35)     → SystemPromptPanelHost（keepAlive）[ui-conversation]
   │  ├─ workspace(40)  → WorkspaceTreeHost（恒真兜底选区；def 自带 rail 资产）[ui-workspace]
   │  ├─ group(45)      → GroupDrawer（available=群视角有活跃群才露按钮）[ui-group]
   │  └─ NULL（选区扩展位——与 workspace 同级：大纲 / 检查器等未来竞争）
   ├─ overlay 〔k:list——全局覆盖层；order 显式定序，缺省 100〕
   │  ├─ file-preview(90)   → FilePreviewHost [ui-workspace]
   │  ├─ create-dialog(95)  → CreateGroupHost [ui-group]
   │  ├─ panel(96)          → TokenUsageHost [ui-usage]
   │  ├─ version-dialog(97) → VersionHost [ui-system]
   │  ├─ wizard(98)        → WizardOverlay（首启向导——首启一次 + 更多菜单重播）[ui-onboarding]
   │  ├─ webui-base-settings.panel(100 缺省) → SettingsOverlayHost [ui-settings]
   │  └─ NULL（第三方弹窗贡献位——z-index 配额 / 四态回落见 ownerProps）〔注 2〕
   └─ menu-bar / bottom-panel / status-bar 〔k:list——骨架预留：declare 占名、无 outlet〕
```

```text
ConversationView 四形态内核（main:perspective 各视角共用骨架——同组件 props 切换 = 原地 patch）：
├─ conversation:dock-widget 〔k:list·scope=session——composer 上方 dock 卡列；
│  │  ownerProps：refreshPattern=tool/after-execute · loop/after-run；triState=true〕
│  ├─ interaction(10) → InteractionBar（ask_questions 决策 dock）[ui-conversation]
│  ├─ approval(20)    → ApprovalBar（提权审批 dock）[ui-conversation]
│  ├─ queue(30)       → QueueDockHost（store 座位实例轴）[ui-conversation]
│  ├─ todo(40)        → TodoDockCard [ui-todo]
│  ├─ goal(50)        → GoalDockCard [ui-goal]
│  └─ NULL（群 / pair 视角整列隐藏；第三方 dock 卡扩展位）
├─ conversation:header-widget 〔k:list——会话头动作区；ownerProps = form / agentId /
│  │  conversationId / single，贡献按形态自取自 gate；窄屏动作钮自隐（cr-1799）〕
│  ├─ jobs-chip(10)      → ConversationJobsChip（后台任务）[ui-jobs]
│  ├─ subagent-chip(12)  → ConversationSubagentChip（子Agent 调用；会话域清单）[ui-subagent]
│  ├─ token-gauge(20)    → TokenGauge（16px 进度环 + 百分比占用读数 + 详情弹层 + 归档入口）[ui-conversation]
│  ├─ agent-actions(30)  → AgentHeaderActions（Agent 配置 + 删除确认随件内迁；窄屏只留弹窗）[ui-agents]
│  └─ single-actions(30) → 独立会话动作族 [ui-singles]
├─ conversation:header-menu 〔k:list·data·pub——会话头菜单项位（cr-1799 窄屏溢出菜单；cr-1869 起会话页右键菜单同源消费）：宿主 HeaderOverflowMenu（触发器锚定）/ ConversationContextMenu（指针锚定）共用清单 HeaderMenuItems（刷新〔cr-1996：首屏收敛 + 页内全量对账〕→ 视图组 → 本席项按 order 追加）；贡献供 meta.def = 静态描述子 | owner 上下文求值函数
│  （null = 本形态不画），onClick 经各域总线转交挂载中的动作组件执行〕
│  ├─ agent-settings(30) / agent-delete(31) → [ui-agents]
│  └─ single-rename(30) / single-archive(31) → [ui-singles]
├─ conversation:composer-hint 〔k:list——composer 工具栏左段 chip 位（cr-1890）；ownerProps = form /
│  │  conversationId / single，贡献按形态自取自 gate；三态契约同 dock：null/空 = 不渲染〕
│  └─ context(1) → InterveneContextChip（运营者前台 · 直达判定者 · 派活进账 / 介入 · 不经判定 · 不进账 / → tk-xxx · steer）[ui-tickets]
├─ message:final-view 〔k:list·elect·pub——keyed final 视图，按 match / priority 选举〕
│  ├─ user / assistant → 内建 id（走 TurnDisplayItem 内建分支；注册 component 为 stub）
│  └─ NULL（第三方经 registerMessageView 注册；未命中回落内建 assistant 视图）
└─ inject-card:view 〔k:list·elect·pub——keyed 注入卡视图（cr-765）：精确 kind → priority 选举；未命中回落通用 ContextInjectCard；
   注册 def 可声明 placement: 'turn'（缺省，挂 agent 轮）/ 'timeline'（时间线独立位，cr-1890）〕
   ├─ durable-interaction → AskCard [ui-ask]
   ├─ im-inbound（timeline）→ InboundBubble（入站消息右侧气泡）[ui-tickets]
   └─ NULL（第三方 registerInjectCardView 注册）

settings 树（SettingsPanel 壳内，非 root 子树）：
├─ settings:main-view 〔k:list·pub——settings-tab:global 别名；sortedSettingsTabs 解析面〕
│  └─ NULL（第三方全局设置页签位；出厂节叶自 settings:section 贡献派生）〔注 4〕
├─ agent-pane:tab 〔k:list·pub——settings-tab:agent 别名；sortedAgentSettingsTabs 供 AgentPane——
│  cr-1700 起每条渲染为表单列的独立分区，席名与契约不变〕
│  └─ NULL（Agent 设置表单列的第三方扩展分区位）
└─ settings:section 〔k:list·elect——按 selectedNode × meta.section 选举；
   │  叶序 = 贡献顶层 order（组内序）；分区 = meta.group〔cr-1771：main 常用 / capability 缺省 / system 系统——
   │  左树按区分块：常用区置顶字重加粗，其余以分隔线相接、不画区名〕；
   │  左树叶自席位条目派生（壳零出厂叶硬编码）；
   │  meta.description〔可选〕= 内容区节头说明（cr-1716——壳画「节名 + 说明」，未贡献不画节头）〕
   ├─ agents(10)〔main〕          → AgentSettingsHost（label：Agent 设置）[ui-agents]
   ├─ general(11)〔main〕         → DeclaredGroupsSection（label：通用——声明目录里无 section 的组）[ui-settings]
   ├─ sessionDefaults(12)〔main〕 → SessionDefaultsSection（label：默认会话设置）[ui-conversation]
   ├─ llmPools(13)〔main〕        → LlmPoolsHost → PoolManager（label：模型管理）[ui-llm-pool]
   ├─ searchPools(14)〔main〕     → SearchPoolsHost → SearchPoolManager（label：搜索引擎）[ui-search-pool]
   ├─ pluginAssembly(40)〔system〕 → BaseAssemblyHost（label：插件与装配；cr-1682 自「插件库」更名）[ui-plugin-registry]
   ├─ storage(90)〔system〕       → StorageHost（label：存储管理；桌面壳桥自探活，无桥自摘）[ui-desktop-storage]
   └─ remote(95)〔system〕        → RemoteDevices（label：远程设备）[ui-remote]

tool-card:result-view 〔k:list·elect·pub——非 DOM 席位：精确名 → 正则族 → priority 选举〕
├─ bash / pwsh → ToolResultTerminal [ui-shell]
├─ read → ToolResultCode / edit → ToolResultEdit [ui-fs]（write 不占卡——Label 直达预览）
├─ web_search → ToolResultWeb [ui-web]
├─ browser → ToolResultBrowser [ui-browser]
├─ subagent → ToolResultSubagent [ui-subagent]
├─ run_code → ToolResultRunCode [ui-run-code]
├─ todo → ToolResultTodo [ui-todo]
├─ goal → ToolResultGoal [ui-goal]
└─ 未命中 → 文本渲染回落（宿主默认）〔注 3〕
```

**席位总数 23**（layout 13 + settings 3 + conversation 6 + tool 1；cr-1890 补记 cr-765 既有席 inject-card:view 并新开 composer-hint）。按渲染形态分：**DOM outlet 7**（root / activity-bar / primary-sidebar / overlay / conversation:dock-widget / conversation:header-widget / conversation:composer-hint）、**解析面选举 8**（primary-sidebar:domain / main / aux-sidebar / main:perspective / settings:section / tool-card:result-view / message:final-view / inject-card:view）、**页签别名解析 2**（settings:main-view / agent-pane:tab）、**数据席 3**（activity-bar:plugin-actions / activity-bar:more-menu / conversation:header-menu）、**骨架预留 3**（menu-bar / bottom-panel / status-bar）。

---

## 3. 归属（换轴视图：声明方 owning / 贡献方 contributing）

判定基准：**owning = 声明方**（`slots.declare` 的那一行）；域行贡献多经 `slots.inject(seat, () => register(...))` 声明存活期效应（**席位在场即注册 / 缺席即等待 / 塌缩或卸载即回收**），例外见注 8。

### 3.1 声明表（23 席 → owner 行）

| 席位 | kind / 修饰 | owner 行 | 渲染 / 解析面 |
|---|---|---|---|
| `root` | single·factory | ui-layout | `renderSlot(root)`（main.ts AcClientRoot；出厂条 `webui-base-layout.app-frame`） |
| `activity-bar` | list | ui-layout | ActivityBarHost（SlotOutlet） |
| `activity-bar:plugin-actions` | list·data·pub | ui-layout | ActivityBar 壳渲染按钮，贡献只供 `meta.def` |
| `activity-bar:more-menu` | list·data·pub | ui-layout | ActivityBar「更多」菜单追加项（cr-301——两项硬编码之后按 order 升序；出厂贡献 = ui-onboarding「新手引导」） |
| `primary-sidebar` | list | ui-layout | PrimarySidebarHost（SlotOutlet） |
| `primary-sidebar:domain` | list·elect | ui-layout | PrimarySidebarHost 选举（`ui.primaryPanel` × `meta.panel`）；`meta.enter` = 面板入口策略（cr-1896——进入面板壳先收覆盖层再调一次，启动链后调 / 串行 / 同面板重挂载只重跑落点不收覆盖层；执行器 `activityBarActions.createPanelEntryRunner`） |
| `main` | list·elect | ui-layout | MainViewHost（`active()` × order 小者先；keepAlive 条目 v-show 保活） |
| `aux-sidebar` | list·elect | ui-layout | AuxSidebarHost（显式选区优先 → `active()` 回落 × def.order）+ AuxActivityBar（rail） |
| `overlay` | list | ui-layout | AppFrame SlotOutlet（order 显式定序） |
| `main:perspective` | list·elect·pub | ui-layout | PerspectiveHost（`active()` × order；四视角同组件 props 切换） |
| `menu-bar` / `bottom-panel` / `status-bar` | list（骨架预留） | ui-layout | 无 outlet——declare 占名（实现时壳重构顶部/底部布局后开口） |
| `settings:main-view` | list·pub | ui-settings | SettingsPanel（`sortedSettingsTabs`；`settings-tab:global` 别名） |
| `agent-pane:tab` | list·pub | ui-settings | AgentPane（`sortedAgentSettingsTabs`；`settings-tab:agent` 别名——cr-1700 起每条渲染为表单列的独立分区） |
| `settings:section` | list·elect | ui-settings | SettingsPanel（`selectedNode` × `meta.section`；左树叶序 = 贡献顶层 order〔组内序〕，分区 = `meta.group`〔cr-1771，可选——缺省 capability〕；`meta.description` = 内容区节头说明〔cr-1716，可选——未贡献不画节头〕） |
| `conversation:dock-widget` | list·scope=session | ui-conversation | ComposerDock SlotOutlet（order；`entry.store` 工厂 × scopeKey=conversationId） |
| `conversation:header-widget` | list | ui-conversation | ConversationView SlotOutlet（order） |
| `conversation:header-menu` | list·data·pub | ui-conversation | HeaderOverflowMenu（窄屏溢出菜单，cr-1799）+ ConversationContextMenu（会话页右键菜单，cr-1869）——两宿主共用 HeaderMenuItems 清单（刷新项〔cr-1996：首屏收敛 + 页内全量对账〕→ 视图组 → 本席项按 order 升序；贡献只供 `meta.def`） |
| `message:final-view` | list·elect·pub | ui-conversation | TurnDisplayItem（match / priority） |
| `inject-card:view` | list·elect·pub | ui-conversation | InjectCardHost（精确 kind → priority；def.placement 决定挂位——cr-1890） |
| `conversation:composer-hint` | list | ui-conversation | ChatInput 工具栏左段 SlotOutlet（cr-1890——ownerProps form / conversationId / single） |
| `tool-card:result-view` | list·elect·pub | ui-tool | ToolMessage（精确名 → 正则族 → priority） |

### 3.2 贡献表（30 包 → 席位#条目）

| 行 | 贡献（席位#条目(order)） | 说明 |
|---|---|---|
| ui-layout | root#webui-base-layout.app-frame(0)；main#webui-base-layout.perspective-host(100)；activity-bar#webui-base-layout.activity-bar；primary-sidebar#webui-base-layout.primary-sidebar | 出厂骨架 + 自家 12 席声明（同包 declare→register，直 register） |
| ui-conversation | conversation:dock-widget#interaction(10) / #approval(20) / #queue(30)；conversation:header-widget#token-gauge(20)；aux-sidebar#prompt(35) / #file-edits(24)；main:perspective#talk(20)；message:final-view#内置 user / assistant（BUILTIN_MESSAGE_VIEWS） | 跨包席位一律 `inject` 落位（本行先于 layout 装载） |
| ui-settings | overlay#webui-base-settings.panel（缺省 100） | 自家 3 席声明 + 出厂 overlay |
| ui-tool | —（零贡献：宿主行只有席位声明与解析面） | toolLabel / toolIcon / toolResultViews 解析面 |
| ui-renderer | — | 无席位贡献（渲染地基资产） |
| ui-theme | — | 无席位贡献（tokens / themeStore） |
| ui-skill | — | 无席位贡献（skillsApi 数据面） |
| ui-agents | primary-sidebar:domain#agents；settings:section#agents(10)；conversation:header-widget#agent-actions(30)；conversation:header-menu#agent-settings(30) / #agent-delete(31) | 四处均 `inject` |
| ui-browser | tool-card:result-view#browser | |
| ui-desktop-storage | settings:section#storage(90) | 无桥（非桌面形态）→ 宿主自摘本节 |
| ui-fs | tool-card:result-view#read / #edit | 双卡一行（同后端域；write 直达，cr-465） |
| ui-goal | tool-card:result-view#goal；conversation:dock-widget#goal(50) | |
| ui-group | overlay#create-dialog(95)；main:perspective#group(30)；aux-sidebar#group(45) | aux 选区 available=群视角有活跃群 |
| ui-jobs | conversation:header-widget#jobs-chip(10) | 另含 jobBoard 域投影；子Agent chip cr-1846 迁 ui-subagent（数据源不同域） |
| ui-llm-pool | settings:section#llmPools(20) | |
| ui-onboarding | overlay#wizard(98)；activity-bar:more-menu#onboarding(10) | 两处均 `inject`；首启向导 + 更多菜单重播项 |
| ui-plugin-registry | settings:section#pluginLibrary(40) | |
| ui-remote | settings:section#remote(95) | |
| ui-run-code | tool-card:result-view#run_code | |
| ui-runview | main#tracking(50)；primary-sidebar:domain#tracking；aux-sidebar#tracking(20)；main:perspective#pair(10) | 四轴齐发；让位 watch 随本行 |
| ui-search-pool | settings:section#searchPools(30) | 搜索池无后端池行 |
| ui-shell | tool-card:result-view#bash / #pwsh | 2026-09-16 工具拆分双名，同组件 ToolResultTerminal |
| ui-singles | primary-sidebar:domain#sessions；main:perspective#single(40)；conversation:header-widget#single-actions(30)；conversation:header-menu#single-rename(30) / #single-archive(31) | |
| ui-subagent | tool-card:result-view#subagent；main:perspective#subagent(9)；conversation:header-widget#subagent-chip(12) | perspective order 9 显式居 pair(10) 前（互斥置位，防御序）；chip 承 cr-1799 拆分位，cr-1846 换源 subagentBoard 会话域清单后自 ui-jobs 迁入 |
| ui-system | overlay#version-dialog(97) | |
| ui-tickets | primary-sidebar:domain#reception；inject-card:view#im-inbound；conversation:composer-hint#context(1) | 三处均 `inject`；cr-1890 自 aux-sidebar#tickets(26) 单选区扩展（aux 面板退役）；cr-1911 撤 header-widget#speaker(5)；cr-1979 lead 票根进同面板（席位不变——elect 席每 panel 一个贡献，并存只能同包内扩展；不新增 ./client/api，shared-modules 不触及） |
| ui-timer | aux-sidebar#timers(30) | 定时任务聚合 aux 选区（settings sys.timer 节已撤，见裁决链） |
| ui-todo | tool-card:result-view#todo；conversation:dock-widget#todo(40) | 经 `slots.inject` 落位（注 8；cr-454 后改） |
| ui-usage | overlay#panel(96)；aux-sidebar#usage(15) | |
| ui-web | tool-card:result-view#web_search；aux-sidebar#search(12) | 浏览器族正则 def 已随 daemon 工具名退役（cr-466） |
| ui-workspace | overlay#file-preview(90)；aux-sidebar#preview(10) / #workspace(40) | 裸 register（注 8）；两选区并存同轴竞争 |

### 3.3 依赖矩阵（各行包 `package.json` 运行时依赖；只列 `ac-*` / `@agentchat/*` 非 kit 项）

`✓R6` / `✓R7` = 该边在 `scripts/dep-cycles.yml` 白名单内（**该册当前边表 0 条，下表标记仅作历史裁决记录，见 §3.4 疑点**）；未标 ✓ 的域名依赖 = 非运行时边（type-only）或同相位依赖。

| 行包 | base 依赖 | domain 依赖 |
|---|---|---|
| ui-layout | conversation、renderer、theme（+ slots） | system（`✓R7`） |
| ui-conversation | layout、renderer、tool（+ slots） | agents（`✓R7`）、workspace（`✓R7`）、skill（`✓R7`）、llm-pool（`✓R7`）、singles（仅 `import type`，不计边——注 11） |
| ui-settings | layout（+ slots）、ac-webui-extensions（纯数据包） | — |
| ui-onboarding | settings（+ slots） | agents / llm-pool / search-pool（未见白名单条目） |
| ui-tool / ui-theme / ui-renderer | —（renderer 仅 slots/runtime） | — |
| ui-agents | conversation、layout、settings、theme | llm-pool（`✓R6`）、plugin-registry（`✓R6`）、timer（`✓R6`） |
| ui-browser | — | workspace（`✓R6`） |
| ui-fs | renderer | —（write 卡删除后 workspace 边消化，cr-465） |
| ui-group | conversation、layout | agents（`✓R6`） |
| ui-plugin-registry | settings | workspace（`✓R6`） |
| ui-runview | conversation、layout、theme | agents（`✓R6`）、jobs（`✓R6`） |
| ui-singles | conversation、layout、theme | agents（`✓R6`）、workspace（`✓R6`） |
| ui-subagent | conversation、layout、theme | agents（`✓R6`）、jobs（`✓R6`——`subStatusLabel` 词表共享；cr-1846 chip 的停止动作走本行 subagentBoard，不经 jobs） |
| ui-tickets | layout | conversation（共享面 `/client/api`：registerInjectCardView / sessionRoleOf / media——同相位 domain→base 边，cr-1890） |

| ui-usage | layout、theme | agents（`✓R6`） |
| ui-timer | layout、settings | agents（`✓R6`） |
| ui-run-code | renderer、tool | — |
| ui-system | layout、renderer | — |
| ui-web | layout | — |
| ui-workspace | layout、renderer | — |
| ui-remote | settings | — |
| ui-search-pool / ui-llm-pool | settings | — |
| ui-desktop-storage / ui-goal / ui-jobs / ui-skill / ui-shell / ui-todo | —（仅 runtime） | — |

### 3.4 白名单边界（`scripts/dep-cycles.yml`，历史 20 边：5 R7 + 15 R6；**当前边表 0 条**）

**R7（base → domain，5 条——历史裁决记录）**

| from → to | 判据（M29 P2-1 定谳：RPC 包装 / 纯工具词 / 惰性取用口 = 契约词汇） |
|---|---|
| ui-layout → ui-system | 版本入口动作跨行消费（backupNow / fetchVersion = system 域 RPC 词汇） |
| ui-conversation → ui-agents | rosterAccess 惰性取用口 + rosterApi 直连（TokenGauge / AgentHeaderActions / ChatInput 池清单） |
| ui-conversation → ui-workspace | fileApi 上传登记门面（thin typed wrapper，零域内状态消费） |
| ui-conversation → ui-skill | ChatInput skillsApi（@ 提及的技能清单拉取） |
| ui-conversation → ui-llm-pool | ChatInput 池清单（模型选择数据面） |

10. **子Agent chip 归 subagent 行（cr-1846，2026-12-18）**：cr-1799 拆出的 `subagent-chip` 当时归 ui-jobs、按 jobBoard `kind=subagent` 过滤——但 cr-752 起子 Agent 清单主源已换 `subagents/list`，jobBoard 里再无 subagent 条目，chip 恒不渲染。换源归位：chip 住 ui-subagent（谁的 数据谁供 chip），数据源 = `ctx.subagentBoard.forConversation(会话键)`（`subagents/list` 新增 `conversation` 参数——服务端在截断前过滤，全局限额不再挤掉老会话条目；`subagents/updated` 帧驱动刷新；消费方卸载即 release，投影表随在场会话数有界）。计数口径承 cr-1845（总数恒显、收束退中性档）。同批后端：同壳任务（默认 spawn 形态，`delegations/` 域）纳入宿主清单、发起会话键随 spawn 快照 / `session.register` 落盘、同壳任务 run 起 / 收束补发 `subagents/updated`。

**R6（domain → domain，历史 14 条；与本节的「20 = 5 + 15」自述不符，条目数待定）**：ui-agents → llm-pool / plugin-registry / timer；ui-timer → agents；ui-browser → workspace；ui-group → agents；ui-plugin-registry → workspace；ui-runview → agents / jobs；ui-subagent → agents / jobs；ui-singles → agents / workspace；ui-usage → agents。

**纪律**：白名单**只减不增**（新增边不在册 = 红；边已消化而条目未删 = 红）；每消化一环即删条目，清零即除役白名单机制本身。R6 自 2026-09-11 扩权为 `.ts` / `.vue` 同权重（消 .vue 媒介盲区）。

> ✅ 已销账（2026-11-16 复核）：`scripts/check-deps.mjs` 锚已修正（当前扫全工作区——`pnpm check:deps` 实跑 R1-R7 有输入且报白名单余 0 条），`dep-cycles.yml` 白名单确已清零。原文疑点（2026-10-27 审查，SRC 空扫恒绿）不复存在。

---

## 4. 注记与裁决链

### 4.1 结构注记

1. **〔注 1〕activity-bar:plugin-actions 现为 NULL**：第三方插件动作位。出厂无贡献是预期形态——它是 `/ui-plugin/` 通道（extensions bridge 双轨）的落点，非死席位。
2. **〔注 2〕overlay 的 order 序 = 视觉序锚**（90 → 95 → 96 → 97 → 100 缺省）：新增弹窗行显式定序即可插队，无序竞争；z-index 配额（modal 1200 / installConfirm 1250 / governance 1280 / entryPicker 1300）与弹窗骨架四态回落见席位 ownerProps。
3. **〔注 3〕tool-card:result-view 未命中回落文本渲染**：宿主不残废红线的直接体现——卸任一卡行只损失该工具的富卡，消息流完整。
4. **〔注 4〕settings:main-view / agent-pane:tab 出厂零注册**：出厂节走 settings:section 选举，左树平铺叶亦自其贡献派生（壳零出厂叶硬编码）；两席是第三方扩展页签的别名位。若长期无第三方消费，可评估并席（属「按需开口」纪律，不预裁）。
5. **声明 / 贡献比观察**：20 席全部由 base 行声明，域行零声明、全贡献——「宿主退化为 slot 提供者」的终态判据已达成：域行摘除不损失任何席位存在性，只损失贡献叶；依赖图层面同样成立（base→domain 仅存 5 条定谳契约边）。
6. **工具卡行粒度**：按「后端域 ↔ 卡行」镜像表判定（fs 三卡同行、web 双 def 同行、shell 双名同行），非按卡数机械拆分；若某卡需独立演进，同 id 重注册替换机制天然支持。
7. **conversation 仍是最重行**（2026-10-06 实测：包 ~983KB，client 830KB / 56 文件 / 21 个 `.vue`）：sessions 核心 + ConversationView 四形态内核族——composer 不拆的保守裁决仍生效，进一步拆分需新裁决点。
8. **register 姿势两式（装载时序事实）**：跨包席位贡献多经 `ctx.slots.inject(key, () => register(...))` 声明存活期效应（席位在场即注册 / 缺席即等待 / 声明塌缩或本行卸载即回收）；例外 = **仅 ui-workspace** 用裸 `register`（`packages/ac-client-ui-workspace/client/index.ts` 三处：overlay / aux-sidebar ×2；只消费 base 先行装载已声明的席位，运行时序内安全，但裸 client 测试须先手动 declare 席位）；ui-todo 已于后续批次改为 `inject`（tool-card:result-view / conversation:dock-widget 两处，cr-454）；同包 declare→register（layout / settings / conversation 自家席位）天然时序安全，直 register。
9. **席位语义轴（M30 收口已实施）**：席位词表 = kind（single / list）+ elect（选举扶正，取代旧 priority 特例语义）+ data（数据席）；旧「keyed presentation / 白名单 UISlotId」词汇退役。**useSeatOccupancy 门控原语已除役**（D3 及其后记：随主区 / aux 语义纯化同批）——占用门控内在于选举，源码仅存注释与测试注记（`ac-client-ui-renderer/tests/renderer-client.test.ts`）。
10. **服务端注册表退役（M30 D7 已实施）**：`ctx.uiExtensions` + BUILTIN_SLOTS 白名单删除（`ac-webui-extensions` 行退役；词汇表 slotCatalog 留包转纯库）。第三方 UI 链路 = manifest.ui → `ctx.webui.addEntry` → 浏览器 SlotRegistry；`webui` 行只负责 boot graph 下发 + `/ui-plugin/` 静态路由。
11. **两行的 `agentchat.client` 元数据缺失（遗留项）**：`ac-client-ui-desktop-storage` 与 `ac-client-ui-remote` 的 `package.json` 只有 `agentchat.plugin=true`，无 `agentchat.client{phase}`——其宿主半边 `declareClient` 已正确声明 `phase=domain`，vite 行发现也不依赖该字段，故**运行/装载不受影响**；但 `check-deps` 的相位表（`pkg.agentchat.client.phase`）不含这两行 → 其跨行静态边不受 R6/R7 扫描（当前无违例）。另：`ui-conversation → ui-singles` 仅 `import type`，按纪律不计运行时边（旧组件树文档曾按声明依赖误计 17 条边）。
    > **落地记录（cr-481，2026-10-16）**：desktop-storage 行已补齐 `agentchat.client{platform:'web', entry, phase:'domain'}`（与 skill 行同构）——该行自此入相位表受 R6/R7 扫描。remote 行仍未补，留待其专属审计轮处理。
12. **〔注 12〕复核命令（2026-10-27 口径）**：
    - 席位声明面：`grep -rn 'slots.declare(' packages/ac-client-ui-*/client`
    - 贡献面：`grep -rn 'slots.register(' packages/ac-client-ui-*/client`（配 `slots.inject(` 判存活期效应）
    - 行集：比对 `apps/catalog/row-catalog.json`（应无 ui 行）与 `apps/catalog/profile/webui.yml`（31 行 webui 基座，生成投影由 `scripts/gen-row-catalog.mjs` 同步）
    - 行发现：宿主 `apps/ui/src/webui-row.ts` 的 `assembleBootGraph(pluginsDir)` + 浏览器 `apps/ui/client/boot.ts`（骨架 3 件 in-bundle → 通道逐条装载）
    - 边界：`node scripts/check-deps.mjs`（R6/R7 + 白名单只减不增）——**先修锚点再读结果**（见 §3.4 疑点）
13. **dock 序重排（2026-09-13）已生效**：旧账（todo 10 / goal 20 / queue 30 / interaction 40）作废——现序 = 决策 interaction(10) → 审批 approval(20) → 排队 queue(30) → 任务 todo(40) → 目标 goal(50)（待办行动卡置顶，环境锚点下沉）。
14. **本次复核对旧版账目的修正**（旧版为治理前快照，数字与叶子已过时）：
    - 行数：26 → **30 行**（旧版漏 ui-run-code / ui-desktop-storage / ui-remote / ui-run-nodes 等）；域行口径（20 与 21 两处自相矛盾）统一为 24；**2026-10-27 复核：31 包 / 域行 25 / 席位 20**（本次重写，口径见头部事实源）。
    - 席位叶子：dock 序见注 13；会话头补 single-actions(30)；overlay 撤 system-prompt(88)、增 storage(90) / remote(95)；conversation 增 aux 两选区（prompt 35 / file-edits 24）；aux 新增 search(12) / usage(15) / run-nodes(27) / timers(30) / group(45)；main:perspective 增 subagent(9)；tool-card 增 pwsh / run_code；settings:section 撤 sys.timer(50)、增 storage(90) / remote(95)。
    - **primary-sidebar:domain 三条目不带 order**（旧版 10 / 20 / 40 系误读 `meta.def` 字段）：选举键 = `ui.primaryPanel` × `meta.panel`。
    - 规模数字按 2026-10-27 复核刷新（`apps/ui` 本体 = src 3 文件 + client 7 文件 + 29 通道 + themes；31 包 client 半边 113 个 `.vue`；webui-kit 36 个 `.vue`）。

### 4.2 裁决链（被取代方案的结论保留——历史裁决不是待办）

1. **薄层形态三轮裁决**：v1「宿主保留聊天骨架 + 各域挂贡献者」被否 → v2（`../archive/webui/webui-plugin-ownership.md`，对齐 DSH webui 实证）改为「浏览器跑客户端运行时，可视面 100% 按域拆 client-ui 插件包，webui 瘦到运行时 + slot 基建 + 构建入口」 → **D19 改裁**：域 UI 的物理落点 = **各前端行包 `client/` 半边**（当时基础件定「常驻 webui clients/base、不建独立包」） → **M27.2 再进一步**：基础件同样出包（layout / conversation / renderer / settings / theme / tool）——当前态即此。前两轮的判据（数据面归属 / 跨域聚归宿主 / 可摘除性验收）**继续有效**，仅组织形态被后者取代。**终态补充（2026-10-27）**：骨架 3 件 in-bundle（`apps/ui/client/boot.ts` 顶部 import），其余 28 包走 manifest 通道。
2. **服务端 slot 注册表退役**（M30 D7）：`ctx.uiExtensions` + BUILTIN_SLOTS 六槽白名单删除（生产链路零消费）；第三方 UI 走 manifest.ui → `ctx.webui.addEntry` → 浏览器 SlotRegistry。结论保留：服务端不再有权威 slot 白名单，fail-closed 改由 SlotMap 声明账本 + 装载校验承担。
3. **占用门控原语除役**（M30 D3 及后记）：`useSeatOccupancy(key)` 退役——占用门控内在于选举（原手码门控有壳残废风险），不再提供独立原语。
4. **settings `sys.timer` 节撤**（A3）：定时任务聚合 aux 选区是唯一入口（与 aux 面板同组件纯冗余）；`/timer` 快捷命令经 `ui.openTimers` 直达选区。settings:section#sys.timer(50) 条目作废。
5. **会话头 System Prompt 预览撤**（cr-30 窄屏 Modal 退役 + cr-244 头部入口撤）：overlay#system-prompt(88) 与 header-widget#system-prompt 条目一并作废，改 aux-sidebar#prompt(35) 选区（对照阅读；rail 恒可见）。
6. **group:drawer 席位 retired**：群面板迁 aux-sidebar 选区（会话区重构）——席位数不变（换开新席）。
7. **骨架语义定整（2026-09-11）**：main:tracking 专座收编为 main 选举条目；main:workspace → workspace → aux-sidebar 两轮改名；辅助活动栏第二轮成型；`ui-sidebar` 行归并 ui-layout（基础七件 → 六件）。
8. **会话节点面板退役（cr-1778，2026-12-16）**：aux-sidebar#run-nodes(27) 选区与 `ac-client-ui-run-nodes` 行整包删除——面板职能（每 run 用户消息为节点、点击定位主区消息）已被会话头视图选择器（轨迹 ⇄ IM，cr-1326 / cr-1750 归一）与线性消息流覆盖，侧栏第二套 run 导航无独立价值；连带退役 `uiStore` revealIntent 定位意图通道（面板为唯一发送方）与 kit `milestone` 图标（唯一消费方）。`TranscriptList.reveal` / `data-item-key` 锚**保留**——视图停靠原位复位（viewParking）仍消费。历史：面板立于 cr-230，滚动跟随修于 cr-473 / cr-483。
9. **会话头窄屏折叠（cr-1799，2026-12-17）**：≤768px 工具条固定宽件（视图选择器 + 任务 chip + 占用 + 配置 + 更多）挤占标题——**动作类控件**（视图选择器、Agent 配置 / 删除、重命名 / 归档）收进头部唯一「更多」菜单（新数据席 `conversation:header-menu`，`activity-bar:more-menu` cr-301 同构；`meta.def` 可为 owner 上下文求值函数，与会话头 widget 贡献「按 form 自 gate」同纪律；有态面〔确认弹窗〕仍住各行组件，菜单 onClick 经各域总线转交）；**状态类控件**（任务 chip / Token 占用）留任工具条——运行计数要一眼可见，且其弹层锚在自身触发器上。同批：header-widget 任务 chip 拆为后台任务 / 子Agent 两条（原单 chip 双图标并列读作一个控件、一种任务在场时另一种空占位）；Token 占用 26px 环改 16px 图标格象形 + 环外百分比（kit `RingProgress` 唯一消费方消失，随之退役；象形位 cr-1800 定为内联进度环〔环内无字〕，不复活 kit 件）。

---

## 附录 A. 调研档案要点（`../archive/webui/webui-slot-tree.md`，v1 调研 · 建议名口径）

- **方法**：布局骨架与扩展基建由主线通读（App.vue / stores/ui.ts / core/extensions / core/registry / tokens.css / vite.config 等）；约 50 个组件的可视元素由 6 组并行盘点全覆盖。
- **四态模式统一**：loading / error / empty / content——替换型插口必须遵守「未填充时回落宿主默认渲染」。
- **11 条横切约定**（今仍为设计约束）：四态回落 / 弹窗骨架先行统一 / z-index 配额秩序（宿主统一发配额，禁插件自选高位）/ 行点击导航语义宿主所有 / 门控正交性 / 状态词汇宿主固定 / 移动端行为继承（≤768px 左抽屉模式；替换型 slot 须继承对应移动端行为）/ 命令式通道保留 / 启停两层分家不可绕开 / 安全边界不变式（isolated 档不进 slot 注册表等）/ 命名与替换语义（`<域>:<元素>[-<位置>]` param-case；同 id 后注册替换；order 缺省 100 稳定排序）。
- **旧 8 UISlotId 收编映射**（perspective → main:perspective、tool-result → tool-card:result-view、message-view → message:final-view、ws-event → global:event 等）已成永久机制（`core/extensions/slotCatalog` + 安装期词汇校验）；树中其余 **~230 插口为建议名**，按「按需开口」纪律逐个开口，不预裁。

## 附录 B. 组件树要点（`../archive/webui/webui-component-tree.md`）

- **装配链**：main.ts AcClientRoot → `renderSlot(root)` → AppFrame → 各区域宿主 → 席位渲染面。
- **动态挂载点清单**（组件树的「虚线边」；选举 / 排序键以本文 §3.1 与源码为准）：PerspectiveHost / MainViewHost / PrimarySidebarHost / AuxSidebarHost / SettingsPanel / AgentPane / ToolMessage / TurnDisplayItem / ComposerDock / ConversationView / AppFrame / ActivityBar。
- **跨包复用网**（每边的白名单裁决依据 = 该文 §8 组件复用表 + `dep-cycles.yml` 各条 ruling）：ConversationView（conversation，被 group / singles / runview / subagent async 引用——视角 = 跨包引用内核 + 域 props）；ScrollableViewport（renderer → shell / fs 卡）；SettingField / ConfirmDialog（settings → llm-pool / search-pool / agents / plugin-registry）；EntryPickerModal（workspace → singles / plugin-registry）；TimerPane（timer → agents）；ExtToolsPane / ExtensionSettingsModal（plugin-registry → agents）；toolDisplayLabel / toolIconName（tool → conversation）。
- **规模校正（2026-10-06 实测；2026-10-27 复核：113 / 36）**：行包 client 半边 106 个 `.vue`、webui-kit 41 个 `.vue`（旧版记 79 / 13，已过时）；无 `.vue` 的数据 / 资产行 = ui-theme / ui-tool / ui-skill（ui-renderer 仅 2 个 `.vue` 资产）。

## 附录 C. 归属地图与裁决点（`../archive/webui/webui-plugin-ownership.md`，v2 / DSH 对照）

- **DSH 实证四条**：客户端 cordis 运行时（浏览器 fiber 树 + SlotRegistry）；slot 系统（SlotMap 声明合并 + kind/scope/cell 选举 + store 座位 + inject）；壳也是插件（每域一个 client-ui 包）；装配 = 启动图 + lazy 模块表。
- **判据（继续有效）**：判据 A 数据面归属定行；跨域聚归宿主；可摘除性验收。
- **裁决点**：D1 roster 混域（agent / group 分属两行）；D4 运行矩阵独立成行（已落 ui-runview）；D9 设计原语独立包（已落 webui-kit）；修订 D2 / D5 / D6（会话骨架、设置壳、输入区壳由「宿主」降为基础件）；新增 D13（Vue 不换栈——SlotRegistry 框架无关）/ D14（root 单席位纪律）/ D15（内置包与第三方插件同装载通道后的信任分级：内置默认信任，第三方维持现状）；D19（行包 `client/` 半边）见 §4.2 第 1 条。
- **该文 §3.3「域能配对表」的建议包名未采用**（如 ac-client-ui-web-tools / ac-client-ui-edit / ac-client-ui-session-query / ac-client-ui-interaction）——实际落点见本文 §1（web 卡归 ui-web、edit 归 ui-fs、queue / interaction 归 ui-conversation 等）。历史方案，勿按名索包。


