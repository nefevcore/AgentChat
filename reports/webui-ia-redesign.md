# WebUI 页面信息架构盘点与重设计（webui-ia-redesign）

- 时间：2026-12-31 00:49–01:xx（+08:00）
- 触发：风栗 00:49 提问「随着这些功能面板越来越多，webui 也快堆不下了……所以页面应如何重新设计」
- 口径：**只读调研 + 设计**。未改代码、未开 CR、未派子活、未操作运行中的 UI（因此无新截图，佐证采样为**结构清单 + 代码坐标**）。
- 代码基线：`fix/0.9.1-batch` @ `e41ee781`（含今晚批次新增的 quota 日消耗面板、usage `byDayModelHour` 等；工作区 `ws-mtoc7l26-yfif` 当前代码即此树）。
- 核心证据：`packages/ac-client-ui-layout/client/{AppFrame,ActivityBar,AuxActivityBar,AuxSidebarHost,MobileTabBar,MobileMoreSheet}.vue`、`uiStore.ts`、`auxSidebarViews.ts`；各 `packages/ac-client-ui-*/client/index.ts` 的席位注册；`packages/ac-client-ui-settings/client/{sectionTree.ts,components/SettingsPanel.vue}`；`apps/catalog/profile/webui.yml`、`apps/catalog/row-catalog.json`；`apps/ui/client/mobile-face.ts`。

---

## 0. 结论速查

1. **「堆不下」不是某一页卡片太多，而是三处结构性堆积**：
   - **入口膨胀**：右侧辅助活动栏（aux rail）已经挂 **11 个选区**（其中 **8 个无 `available` 谓词恒显**），40px 宽竖列**没有溢出滚动**，11 个按钮 + 上下动作簇需要约 **652px** 视口高度；再加上左侧活动栏 9 个控件、设置左树 **22 个叶**（200px 列，需滚）、移动端「更多」Sheet 四段叠 15+ 行——每新增一个功能，默认都是「再往 rail / 设置树 / 更多里加一项」。
   - **单页堆叠**：Token 用量（4 KPI + 2 tab + 3 组图/榜）、模型额度（连接行 × 计划徽章 × 等级徽章 × 读数 × 窗口条 × 重置行 × 今日/昨日/峰谷日消耗）、运行跟踪（5 组树节点）、前台（判定会话 + 通道根 + Agent 任务根 + 4 桶）、会话头 5 个 widget + dock 最多 8 张卡——信息层级没有「聚合层 / 明细层」之分，什么都往首屏放。
   - **常驻 vs 按需没有区分**：System Prompt、文件编辑、模型额度、Token 用量、定时任务、日程全部是**全局常驻导航项**，但它们其实是「当前会话上下文」或「低频查看」；`available` 谓词只有 preview/search/group 三个用到。
2. **推荐档位：中改（B）**，分三期落地（B1 吸收小改 A 的导航分区与折叠 → B2 概览页 + 资源合并 → B3 运维区整合 + 移动端 IA 调整）。预计 **22–30 人日**（单人 4–6 周；可拆并发）。
   - **小改 A（5–8 人日）** 只能把「溢出」藏进折叠/更多，半年后还会再满，不能解决「没有概览/没有分层」。
   - **大改 C（45–70 人日）** 要打开预留席（`menu-bar` / `bottom-panel` / `status-bar`）并重做 `AppFrame` 布局与导航模型，当前需求证据（终端/输出）并不成立（终端只是工具结果卡，不是常驻面板），性价比低、回滚难，不建议现在做。
3. **必须做的合并/降级/隐藏裁决（详见 §4）**：
   - **并**：Token 用量 + 模型额度 → 一个「资源」面板（呈现合并、数据/行不合并；额度做第二个 tab，懒加载）。
   - **不并数据、同区**：前台票（tickets）与告警——票是**待办队列**（有票号、分桶、等人、需人回应），告警是**事件账**（去重/冷却/聚合、判定者 `resolve_alert` 闭卷）；只同归「运维/状态」区，在概览页各占一张相邻卡片。
   - **降级为上下文面（按需出现、默认折叠）**：System Prompt、文件编辑、文件预览、网络搜索、群聊信息、工作区树（右侧逻辑分组「上下文」）。
   - **降级入口**：进程监控从活动栏常驻按钮 → 概览「主机健康」卡 / 运维区子页；设置左树 `capability`（10 叶）与 `system`（3 叶）默认折叠。
   - **收拢**：会话头 `jobs-chip` + `subagent-chip` 二并一（可选、B 期后段）；会话 dock 的 `todo`/`goal`/`queue` 折叠成单行摘要，行动卡（interaction/form/panel/approval）置顶常显。

---

## 1. 现状盘点

### 1.1 装配总览（数字）

| 维度 | 现值 | 证据 |
|---|---|---|
| webui 前端行（含主题） | **36 行** | `apps/catalog/profile/webui.yml` 全部 `- id:`（generated；事实源各包 `package.json ac.faces.web`） |
| 左活动栏控件 | 头像 + 3 个主面板入口 + 主题 + 1 个插件动作（monitor）+ 设置 + 更多 = **9** | `ActivityBar.vue:122-178` |
| 主侧边栏域面板 | **4**：`agents` / `sessions` / `reception` / `tracking`（旧值兜底） | `uiStore.ts:79`；`primary-sidebar:domain` 四个贡献（`ui-agents`、`ui-singles`、`ui-tickets`、`ui-runview`） |
| 主区视图（`main` 选举） | **3**：`monitor`(30) / `tracking` 矩阵(50) / `chat` 兜底(100) | `ui-monitor/client/index.ts:48-62`、`ui-runview/client/index.ts:529-542`、`ac-client-ui-layout/client/index.ts:187-198` |
| 会话视角（`main:perspective`） | **5**：`subagent`(9) / `pair`(10) / `talk`(20) / `group`(30) / `single`(40) | 各域行 `main:perspective` 注册 |
| **右 aux 选区（rail）** | **11 个选区 / 9 个行贡献**（conversation 2、workspace 2，其余各 1） | 见 §1.3-E 表 |
| 会话头 widget（`conversation:header-widget`） | **5 个**：jobs-chip(10) / subagent-chip(12) / token-gauge(20) / agent-actions(30) / single-actions(30)（后两者按会话形态自隐）；另有视图选择器、刷新钮、压缩反馈 chip | `conversation` / `jobs` / `subagent` / `agents` / `singles` 的 `client/index.ts`；`ConversationHeader.vue:165-256` |
| 会话 dock（`conversation:dock-widget`） | **8 张卡**：run-status(5) / interaction(10) / form(12) / panel(13) / approval(20) / queue(30) / todo(40) / goal(50) | `ui-conversation/client/index.ts:336-375`；`ui-todo:44-50`；`ui-goal:38-44` |
| 设置左树 | **22 叶**（域行 12 叶 ∪ 声明目录 12 节，2 节同 id 去重）；三区：main 9 / capability 10 / system 3 | `sectionTree.ts`；`SettingsPanel.vue:58-65`；域行注册见 §1.3-F |
| overlay 席位 | **6**：文件预览(90) / 建群(95) / usage 意图宿主(96) / 版本(97) / 首启向导(98) / 设置(100) | 各包 `overlay` 注册；`AppFrame.vue:155-158` 注释 |
| 活动栏「更多」菜单 | 2 项硬编码（数据备份 / 检查更新）+ 1 项席位贡献（新手引导） | `ActivityBar.vue:181-199`；`ui-onboarding/client/index.ts:33-46` |
| 移动端底部 tab | 3 + 更多：会话 / Agent / 运行 / 更多 | `MobileTabBar.vue:25-29` |
| 移动面允许表 | 22 行在表（进 + 降级）；tickets / usage / timer / schedule / monitor / onboarding / inbound / llm-pool / search-pool / plugin-registry / storage / fs / shell / run-code / browser 等被裁 | `apps/ui/client/mobile-face.ts:24-33`；`reports/mobile-face-plan-draft.md` §二 |

### 1.2 桌面骨架（AppFrame，VSCode 同款词汇）

```
[activity-bar 48px] [primary-sidebar 260px] [main flex:1] [aux-sidebar 280–880px + AuxActivityBar 40px]
        │                     │                    │                    └─ 11 个选区（11 个 rail 按钮）
        │                     │                    └─ main 选举：chat(100) / tracking 矩阵(50) / monitor(30)
        │                     └─ primary-sidebar:domain 选举：agents / sessions / reception / tracking
        └─ ActivityBar：头像 / Agent 列表 / 会话列表 / 前台 / 主题 / 插件动作(monitor) / 设置 / 更多
overlay：6 个全局覆盖层；骨架预留席 menu-bar / bottom-panel / status-bar 已 declare 占名但无 outlet
```
证据：`AppFrame.vue:96-163`；`ac-client-ui-layout/client/index.ts:68-224`。

### 1.3 各区域页面/面板清单（入口 · 内容 · 谁看）

#### A. 左活动栏（全局一级入口）

| 控件 | 类型 | 入口动作 | 谁用/场景 | 证据 |
|---|---|---|---|---|
| 头像 | Agent 配置 | `openAgentSettings(VIEWER)` | 所有者（改自己配置） | `ActivityBar.vue:122-124` |
| Agent 列表 | 主侧边栏面板 `agents` | `openPrimaryPanel('agents')` | 所有者/判定者（找 Agent、群、私聊） | `ActivityBar.vue:128-131` |
| 会话列表 | 主侧边栏面板 `sessions` | `openPrimaryPanel('sessions')` | 所有者（看独立会话；默认面板） | `ActivityBar.vue:135-138`；`uiStore.ts:86-88` |
| 前台（reception） | 主侧边栏面板 `reception`（`ui-tickets` 贡献） | `openPrimaryPanel('reception')`；徽章=等人中票数 | 判定者/所有者：入站 IM 工单 + 等人票 + Agent 任务票 | `ActivityBar.vue:140-146`；`ui-tickets/client/index.ts:36-56` |
| 主题切换 | 动作 | `toggleTheme()` | 所有人 | `ActivityBar.vue:156-159` |
| 插件动作位 | `activity-bar:plugin-actions` 数据席，当前 1 项：进程监控 | 开关主区 `monitor` 视图 | 所有者/排障（低频） | `ui-monitor/client/index.ts:29-45`；`ActivityBar.vue:162-167` |
| 全局设置 | overlay `settings` | `openGlobalSettings()` | 所有者/管理员 | `ActivityBar.vue:169-171`；`ui-settings/client/index.ts:99-102` |
| 更多 | 菜单 | 数据备份 / 检查更新 / 新手引导 / 插件贡献 | 所有人（低频） | `ActivityBar.vue:173-199` |

#### B. 主侧边栏（4 个面板）

| 面板 | 贡献行 | 内容 | 谁看 |
|---|---|---|---|
| Agent 列表 `agents` | `ui-agents` | Agent/群名册 + 新建 + 入口策略落 Agent 直聊 | 所有者、判定者 |
| 会话列表 `sessions` | `ui-singles` | 独立会话（含归档）；`meta.enter` 默认落最近/新建 | 所有者（桌面默认首屏） |
| 前台 `reception` | `ui-tickets` | 置顶判定会话 + 通道根→票叶（等人中/进行中/待续投/已收束 4 桶）+ 「Agent 任务」根（按 Agent 分组 lead 票）；60s 兜底轮询 + 事件重拉 | 判定者、所有者运营 |
| 运行跟踪 `tracking`（兜底） | `ui-runview` | 桌面主入口已迁到 aux 选区；此贡献只为窄屏抽屉/旧 `ui.primaryPanel` 值 | 窄屏/迁移兜底 |

#### C. 主区视图

| 视图 | order | 内容 | 谁看 |
|---|---|---|---|
| `chat`（PerspectiveHost，keepAlive） | 100 | 会话页：转录 + 输入 + 会话头 + 会话 dock；内部按视角选 talk/group/single/pair/subagent | 所有人（最高频） |
| `tracking` 运行矩阵 | 50 | 大画布：会话对 × 运行态；从运行跟踪面板「矩阵快照」进入 | 所有者监控多会话并行 |
| `monitor` 进程监控 | 30 | summary 4 卡（up/degraded/down/off）+ 进程表（host/system/shell）+ 服务表 + 最近系统事件（40 条）+ 重启动作 | 所有者排障（极低频） |

#### D. 会话页内部（头 + dock）

- 头：`title` + 预设 chip + 视图选择器 + 刷新钮 + **5 个 slot widget** + 压缩反馈 chip；窄屏动作收进 `HeaderOverflowMenu`（含重命名/归档/Agent 配置/删除等）。证据：`ConversationHeader.vue:135-256`。
- dock：8 张卡按 order 排列（见 §1.1），待办行动卡（interaction/form/panel/approval）在上，状态/追踪卡（run-status/queue/todo/goal）在下。证据：`ui-conversation/client/index.ts:331-375`。

#### E. 右 aux 侧栏（11 个选区，本次「堆不下」的主现场）

| order | id | 标题 | 行 | 舒适宽 `comfyWidth` | `available` | 内容 | 谁用/场景 |
|---|---|---|---|---|---|---|---|
| 10 | `tracking` | 运行跟踪 | ui-runview | 默认 280 | 恒显 | 运行中/排队中/等人中/后台任务/子Agent 5 组树 + 矩阵入口；徽章 = 运行+排队+等人会话数 | 所有者/判定者：看谁在跑、谁等人 |
| 12 | `file-edits` | 文件编辑 | ui-conversation | 880 | **恒显** | 本会话触及文件清单 + 版本链 + diff | 开发/审计会话（低频上下文） |
| 14 | `prompt` | System Prompt | ui-conversation | 520 | **恒显** | 本会话装配的提示词分段对照 | 开发/调试（低频上下文） |
| 20 | `usage` | Token 用量 | ui-usage | 840 | 恒显 | 范围筛选（7/30/90/全部/自定义）+ 4 KPI + 总览/协作 2 tab + 模型份额图 + 占比条 + 排行 + 负载热力图 + 协作弦图 | 所有者：看花了多少、谁在花 |
| 22 | `quota` | 模型额度 | ui-quota | 420 | 恒显 | 每个模型连接：计划/等级徽章 + 余额/窗口剩余% + 进度条 + 重置倒计时 + DeepSeek 今日/昨日/峰谷日消耗 | 所有者：看余额与限流窗口 |
| 30 | `timers` | 定时任务 | ui-timer | 默认 280 | 恒显 | 当前 Agent 的定时器纵览（唯一入口；`/timer` 命令直达） | 所有者/Agent 自动化 |
| 32 | `schedule` | 日程 | ui-schedule | 420 | 恒显 | 月历（日号/黄历/事项点）+ 日视图时间轴 + 此刻门禁效果（只读） | 所有者：行程/门禁 |
| 40 | `workspace` | 工作区 | ui-workspace | 默认 280 | 恒真兜底（无 rail 谓词） | 工作区树（目录/文件） | 所有人：看文件/点预览 |
| 42 | `preview` | 文件预览 | ui-workspace | `'half'` | 有 tab 才露 | 多 tab 预览（代码/图片/Office/HTML） | 上下文相关 |
| 44 | `search` | 网络搜索 | ui-web | 480 | 有 tab 才露 | 多 tab 搜索结果 | 上下文相关 |
| 46 | `group` | 群聊信息 | ui-group | 默认 280 | 有活跃群才露 | 群信息/成员/管理 | 群语境相关 |

证据：各包 `client/index.ts`；`auxSidebarViews.ts:45-77`；`AuxActivityBar.vue:45-91`；`uiStore.ts:399-422`（`applyAuxPanelWidth` 按 `comfyWidth` 重整宽度）。

**恒显 = 8 个**（tracking 10 / file-edits 12 / prompt 14 / usage 20 / quota 22 / timers 30 / schedule 32 / workspace 40）；条件显 = 3 个；最多同屏 11 个按钮。

#### F. 设置左树（22 叶）

分区词汇只有三档：`main`（常用）/ `capability`（能力与行为，缺省）/ `system`（系统）——`sectionTree.ts:36`。

| 分区 | 叶（label，id，序） |
|---|---|
| main（9） | Agent 设置 `agents`(10)、通用 `general`(11)、工作区设置 `workspaceSettings`(11)、默认会话设置 `sessionDefaults`(12)、模型管理 `llmPools`(13)、通知 `notifyPrefs`(13)、搜索引擎 `searchPools`(14)、只读会话模式 `readonlyMode`(14)、辅助模型 `auxModels`(14) |
| capability（10） | 命令与执行 `execution`(13)、权限审批 `permission`(14)、文件 `files`(15)、记忆归档 `archive`(16)、技能 `skill`(17)、浏览器 `browser`(18)、协作与委派 `collab`(19)、MCP 服务器 `mcp`(21)、入向通道 `inbound`(22)、内部告警 `alerts`(23) |
| system（3） | 插件与装配 `pluginAssembly`(40)、存储管理 `storage`(90)、远程设备 `remote`(95) |

证据：10 个域行 `settings:section` 注册（`ui-agents` 10、`ui-conversation` 12/13/14、`ui-llm-pool` 13、`ui-search-pool` 14、`ui-inbound` 22、`ui-plugin-registry` 40、`ui-desktop-storage` 90、`ui-remote` 95、`ui-settings` 11、`ui-workspace` 11）+ `apps/catalog/row-catalog.json` 的 `globalConfigSections` 12 节。左树宽 200px、`overflow-y:auto`（`SettingsPanel.vue:411`）。移动面只保留精简节（`ui-conversation` / `ui-workspace` 的节在 `mobileFace` 下不注册；`ui-conversation/client/index.ts:445` 附近）。

#### G. 覆盖层（6）与移动端

- overlay：文件预览（90，实为 `ui-usage` 意图宿主零渲染）、建群（95）、usage 意图宿主（96）、版本（97）、首启向导（98）、设置（100）。
- 移动端：`MobileTabBar` 3 tab + 更多；`MobileMoreSheet` 四段 = 头像行 → 常用项（跟随系统/暗色/亮色/全局设置/面开关/数据备份/检查更新 = 7 行）→「面板」区（主面板贡献：reception；aux 选区全量：当前移动面装载的选区 ~5 个）→ 插件动作 → 新手引导。证据：`MobileMoreSheet.vue:99-191`；`MobileTabBar.vue:25-29`；移动面门控见 `apps/ui/client/mobile-face.ts:24-33`。

### 1.4 「堆不下」具体在哪（三类病灶）

**病灶 1：导航项膨胀（入口层）**
- **右 aux rail 无分组、无折叠、无滚动**：`AuxActivityBar.vue:106-110` 的 `.aux-ab-rails` 是 `flex:1; min-height:0; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:4px`，**没有 `overflow-y:auto`**；按钮 36×40（`:122-133`），栏顶动作簇 86px + 栏底对称占位 86px（`:99,117`）。11 个按钮时最低需要 `86+86 + 11×40 + 10×4 = 652px`，在 768p 笔记本（浏览器内容区约 620–660px）或 720p 窗口直接溢出/裁切。恒显 8 个也需 `86+86+8×40+7×4 = 520px`，加条件项就满。
- **左侧活动栏的插件动作位是开放集合**：`activity-bar:plugin-actions` 是数据席，任何插件装一个 `sidebar-action` 就多一个常驻按钮（`activityBarActions.ts:56-75`）；当前 monitor 占 1 个，无上限、无分组。
- **设置左树 22 叶平铺**：200px 宽列、每叶约 30px（padding 6px + `--fs-md`）+ 2 条分隔线 + 块间距，22 叶 ≈ 690px；`.sp-panel` 高 82vh（900px 屏约 738px，扣 header/footer 约 100px 后约 638px）→ **首屏装不下，必须滚动**；且只有 3 个分区，capability 一组就 10 叶。
- **移动端「更多」Sheet 四段叠加**：常用 7 行 + 主面板区（移动面当前只有 reception 1 项，但 `primary-sidebar:domain` 可增）+ 辅助面板 5 项 + 插件动作 + 新手引导；每加一个区域行就多一行，无分组折叠。
- **面板「加出来」的速度**：本批次 `fix/0.9.1-batch` 只新增了数据/面板细节（quota 今日日消耗、usage `byDayModelHour`），入口没变——但过去每加一个能力域（usage、quota、timer、schedule、file-edits、prompt）都是**在 `aux-sidebar` 追加一个 `order`**，设计上唯一的增长位就是这根 rail。

**病灶 2：单页卡片/图层堆叠（内容层）**
- **Token 用量**（`TokenUsage.vue:265-353`）：头部（标题+范围+覆盖区间+刷新）→ 4 KPI（输入/输出/请求/速率，各带副行）→ 2 tab → 总览：模型份额（折线 + 占比条 + 排行）+ 负载分布（热力图）；协作：弦图 + 复选框。840px 宽下仍是长滚动。
- **模型额度**（`QuotaPanel.vue:104-151`）：每个连接一行里再套 3 层（名字/计划/等级 → 余额或窗口摘要 → 窗口块〔标签|进度条|剩余%|重置时刻〕→ DeepSeek 再挂日消耗两行〔今日/昨日/峰值/闲时/命中率〕）。420px 宽里信息密度很高。
- **运行跟踪**（`RunTrackingPanel.vue:349-440+`）：5 组树（运行中/排队中/等人中/后台任务/子 Agent），每组再分运行/终态，每行有头像/标题/时长/停止钮。
- **前台**（`ReceptionPanel.vue:155-236`）：判定会话置顶 + 通道根（计数 等人/总）+ Agent 任务根 → Agent 组 → 4 桶（等人中/进行中/待续投/已收束）→ 票叶（钻会话）；再加底部统计。
- **会话头**：视图选择器 + 刷新 + jobs chip + subagent chip + token gauge + agent/single actions + 压缩反馈，窄屏才收进溢出菜单。**会话 dock** 最多 8 张卡可同时在场。
- **设置「通用」节**：`DeclaredGroupsSection` 把无 section 组（`devMode`、`timers`）渲染为 FieldGroup 列表，另有目录节 `alerts` 独占一大节（5 组 7 字段，含路由覆盖/冷却阶梯/每小时上限）。

**病灶 3：配置/低频项与主界面常驻入口混层**
- 设置面板本身独立（overlay，不塞主界面）是**正确**的，问题不在「设置混进主界面」，而在：
  1. **低频查看类**（usage/quota/timers/schedule）与**上下文类**（prompt/file-edits）共用一个「右栏常驻按钮」位，没有「常驻导航」与「上下文按需」之分；
  2. 设置左树的「域大件节」（Agent 设置、工作区设置、模型管理、插件与装配——各自带列表/表单双栏）与「声明目录节」（一组字段表的泛化渲染）**混排在同一棵树**里，用户不知道点进去是「编辑器页」还是「字段表」；
  3. 告警没有任何 WebUI 读面：配置在设置 `alerts` 节，通知走判定会话入站信，`alert/raised` 帧已广播（`ac-alerts/src/events.ts:20`、`ac-wire-format/src/bridge-events.ts:198`）但前端无消费者；`system_status` 工具的 host 分区已有 `alertsOpen()` 聚合（开卷数/分级/来源/近 24h/items，`ac-shell-rows/src/system-status.ts:81-148`），WebUI 未消费。

### 1.5 现有骨架中可直接复用的机制（不推倒重来的依据）

- **席位 + 选举**：`main`（keyed 选举）、`primary-sidebar:domain`（`ui.primaryPanel × meta.panel`）、`aux-sidebar`（显式选区优先 + `active()` 回落，`auxSidebarViews.ts:137-148`）、`main:perspective`、`settings:section`——所有面板都是行贡献，**重组 IA 不需要改行包内部**，主要动 layout/settings/少数行注册。
- **`rail` 资产**：`available()`（可见谓词）、`badge()`（数字/文本徽章）、`comfyWidth`（舒适宽）、`keepAlive`——已经具备「按需出现 + 宽度自适」的原语，只是没有分组和折叠。
- **`badgeTextOf`** 已统一 0/null 不渲染、>99 封顶（`auxSidebarViews.ts:154-170`）——折叠组可以复用「聚合徽章」。
- **移动面允许表** `MOBILE_FACE_ROWS` 已存在（`apps/ui/client/mobile-face.ts`），移动 IA 调整只需改表 + 移动壳组件。
- **骨架预留席** `menu-bar` / `bottom-panel` / `status-bar` 已 declare 占名（`ac-client-ui-layout/client/index.ts:121-136`）——大改时可开口，但当前无 outlet、无消费方。
- **`overlay` 弹层**：设置/版本/预览/向导等已有统一覆盖层机制，适合承载「明细二级页/抽屉」。

---

## 2. 重设计方案

### 2.1 设计目标（与不做的）

目标：
1. **一级导航只有 4–5 个区**，且每个区有清晰职责（看全局 / 干活 / 运营 / 资源 / 上下文），新增功能默认落到某个区的**二级页、卡片或折叠组**，而不是新增一个常驻按钮。
2. **概览页（Dashboard）做「聚合首屏」**：关键指标卡片 6–8 张，每张 = 一个数字/状态 + 一行副文 + 点击直达明细；回答「现在系统怎么样、有没有等我回应的」。
3. **明细与配置降级**：低频查看与上下文面板从「常驻 rail」降为「分组折叠 / 上下文按需出现 / 二级页」；配置仍只在设置面板（不搬回主界面），但设置左树分组可折叠、可搜索。
4. **运营信息归一区**：等人票 / 运行中 / 排队 / 后台任务 / 子 Agent / 告警 / 待答审批 → 「运维/状态」区，概览页只放汇总卡。
5. **桌面与移动同一 IA 词汇**：移动端 bottom tab 用同一级区名，More sheet 只留低频项；桌面窄窗（≤768）沿用现有窄屏抽屉/全屏 Sheet 机制；手机面（`mobileFace`）继续按行裁剪，不强行把桌面管理面塞进手机。

不做（避免「为追新而无根据」）：
- 不引入第二套前端框架/组件库/设计系统；不重写 Vue 栈（与 `reports/mobile-face-plan-draft.md` §一 结论一致）。
- 不把终端/控制台/底部面板当必做项：当前「终端」只是工具结果卡（`ac-client-ui-shell` 的 `ToolResultTerminal`，`ToolResultTerminal.vue:113`），没有常驻终端会话；底部面板仅作为大改档的可选项。
- 不把设置项搬进主界面做「快捷设置」；不改数据模型（票/告警/用量/额度各自账本与 RPC 不动，只有呈现层合并）。
- 不为「统一」而合并数据语义不同的面板（见 §4）。
- 不做移动端独立前端/原生重写（沿用「按端选面」已有路线）。

### 2.2 目标信息架构（分层）

```
一级区（桌面左活动栏 4 项 + 设置齿轮；移动端 4 tab）：
  ① 概览 Overview       —— 聚合首屏（新 main 视图 / 新一级入口）
  ② 会话 Sessions        —— 主侧边栏：Agent/群 ∥ 独立会话；主区：会话（talk/group/single/pair/subagent）
  ③ 运维 Ops            —— 一级区：前台票 / 运行跟踪（清单 + 矩阵入口）/ 告警 / 后台任务与子 Agent / 待答与审批
  ④ 资源 Resources       —— 一级区：Token 用量 ∥ 模型额度（含今日日消耗）∥（可选）定时任务 + 日程
  ⑤ 上下文（不占一级入口）—— 右侧 aux 的「上下文」分组，按需出现：工作区树 / 文件预览 / 文件编辑 / System Prompt / 网络搜索 / 群聊信息
  ⚙ 设置                —— 底部齿轮：全局设置（左树三区 + 折叠 + 搜索）+ Agent 设置（头像直达）
```

各一级区职责与落点：

| 一级区 | 解决的问题 | 桌面落点 | 移动端落点 | 归属行（不改数据归属） |
|---|---|---|---|---|
| 概览 | 「先看全局」；把运行/等人/额度/用量/告警/定时聚合成 6–8 张卡 | 新 `main` 视图（order 约 40，active = `ui.overviewOpen`）；从活动栏第 1 位进入 | 底部 tab「概览」（取代现「运行」tab；运行明细收进概览卡/运维页） | 新前端行 `ac-client-ui-overview` + 各域行贡献 `overview:card` |
| 会话 | 最高频工作区保持原位；不把概览塞进会话 | 原 `primary-sidebar`（agents/sessions）+ `main:perspective` 不动 | tab「会话」（+ Agent 列表仍可直达） | 现有 `ui-agents` / `ui-singles` / `ui-conversation` / `ui-group` |
| 运维 | 把散在 3 处的运营信息收成一个区：前台票（左栏已占）、运行跟踪（右栏）、告警（无面板）、后台任务/子 Agent（右栏+头 chip）、待答（dock/runview 等人中） | 左活动栏第 3 项 → 主侧边栏 `ops` 面板（分段：票 / 运行 / 告警 / 作业）；点击条目仍在主区 drill（matrix/pair/subagent/conversation） | tab「运维」= 整页分段（运行/票/告警）；桌面专属的票域按 `mobile-face` 裁决保留桌面（见 §2.6） | `ui-tickets`（票）、`ui-runview`（运行/作业）、新增告警只读面（读 `alerts.jsonl` 折叠或复用 `system_status` 逻辑） |
| 资源 | 把「花了多少 / 还能用多久 / 何时自动跑」放一起，入口从 4 个降为 1 个 | 左活动栏第 4 项 → 主区「资源」页（或 aux 选区「资源」双 tab）；原 `usage`/`quota` 选区 id 保留为别名 | 移动端：More → 资源（quota 已在允许表；usage 视成本决定是否进面） | `ui-usage` + `ui-quota`（呈现容器）；`ui-timer`/`ui-schedule` 同页「调度」tab（可选） |
| 上下文 | 低频上下文不再占常驻导航；随会话/选中对象出现 | 右侧 aux 分组「上下文」（默认折叠，组头显示可用项数徽章）；prompt/file-edits 增加 `available` 谓词 | 移动端 More →「上下文」分组（现状已类似，只做分组折叠） | 现有 `ui-workspace` / `ui-conversation` / `ui-web` / `ui-group`，只改注册元数据 |
| 设置 | 22 叶不滚一次看不完；域节与目录节混排 | 设置 overlay 不动；左树三区可折叠 + 顶部搜索框（按 label/section 过滤）+ 域节/声明节用图标区分 | 现状精简节保持 | `ui-settings`（`SettingsPanel.vue`、`sectionTree.ts`） |

### 2.3 概览页（Dashboard）卡片建议

新席位 `overview:card`（list，order；`meta: { id, title, span?: 1|2, priority? }`）由概览行声明，各域行用 `slots.inject` 贡献卡片；壳只做网格布局（`grid-template-columns: repeat(auto-fit, minmax(280px, 1fr))`），零域知识。

| 卡片 | 关键读数 | 数据源（现有） | 点击落点 | 贡献行 |
|---|---|---|---|---|
| 运行与等待 | 运行中 N · 排队 M · 等人 P | `ctx.runs.snapshot`（runview 域投影已有 single polling；或概览行直接读 `runs/snapshot`） | 打开 `ops` 面板的「运行」分段 / 矩阵 | `ui-runview` |
| 入向票 | 等人中 X · 总 Y（按通道/Agent 任务两行） | `inbound/tickets` + `tasks/list`（`ticketsStore` 已常驻轮询） | 打开 `ops` 面板「票」分段（reception 树） | `ui-tickets` |
| 模型额度 | 各连接剩余/余额 + 告急徽章 | `quota/check`（已有 RPC；`ac-client-ui-quota/client/quotaApi.ts`） | 打开「资源」面板「额度」tab | `ui-quota` |
| 今日消耗 | 今日 ¥X · N run · 命中率 · 较昨日 ±% | `usage/quota-daily`（已有 RPC，`face-ops.ts:451`） | 打开「资源」面板「额度」tab（DeepSeek 段）或「用量」 | `ui-quota` / 概览行直读 |
| 今日 Token | 输入/输出/请求 + 7 日趋势迷你图 | `usage/tokens?days=7`（已有 RPC，`face-ops.ts:428`） | 打开「资源」面板「用量」tab | `ui-usage` |
| 未结告警 | 开卷 N（按分级/来源）+ 近 24h 事件 | 需新增只读面：`alerts/summary`（或把 `system-status.ts` 的 `alertsOpen()` 逻辑抽纯库，宿主注册 RPC）；短期可先显示 `alert/raised` 帧驱动的本地未结数 + 判定会话入口 | 打开 `ops` 面板「告警」分段 / 判定会话 | 概览行或新 `ac-client-ui-alerts` |
| 定时与日程 | 最近 N 个待触发 timer + 今日/明日日程 | `timers/list`（timer 行）/ `schedule/list`（schedule 行） | 打开「资源·调度」tab | `ui-timer` / `ui-schedule` |
| 系统健康 | 进程/服务 up·degraded·down 摘要 + 壳数量 | `monitor/snapshot`（已有 RPC，`monitor-face.ts`） | 打开 `monitor` 主视图（运维区子页） | `ui-monitor` |

刷新策略：卡片各自订阅自身域投影/轮询（沿用现有 runview 轮询、tickets 60s 兜底、quota 进入时拉取）；概览页只挂载可见卡片（离开即停轮询，`main` 视图 volatile）。

### 2.4 二级页与抽屉

- **运维区「票」**：复用现有 `ReceptionPanel`（树结构本身已经够用：置顶判定会话 + 通道根 + Agent 任务根 + 4 桶）；只把它从「左活动栏第三个独立主面板」改为 `ops` 面板内的「票」分段（或保留独立入口但归到运维组，见 §3.2）。
- **运维区「运行」**：复用 `RunTrackingPanel`（5 组树）；矩阵快照仍打开 `main` 的 `tracking` 视图。
- **运维区「告警」**（新，只读）：列表 = 开卷告警（kind/subject/severity/level/count/lastAt/来源）+ 近 24h 事件统计；数据从新 RPC 或 `system_status` 抽出的纯库读取；不提供 resolve（resolve 归判定者工具 `resolve_alert`，UI 只读+跳判定会话）。
- **资源区「额度」**：`QuotaPanel` 原样作为 tab 内容（420 宽→在 840 面板中自适应）；进入 tab 时才拉 `quota/check`（外部 API 可能慢），避免拖慢用量首屏。
- **资源区「用量」**：`TokenUsage` 原样作为 tab 内容（保留 2 个子 tab 总览/协作）。
- **上下文**：右侧 aux 的「上下文」分组默认折叠成一个组头；点击展开后列齐可用项（工作区/预览/文件编辑/Prompt/搜索/群信息），每项仍走现有选区机制与 `comfyWidth`。
- **设置**：左树三区可折叠；`capability` 与 `system` 默认折叠（展开状态持久化到 localStorage）；左树顶部加搜索框（对 `label`/`section` 过滤）；域大件节（Agent 设置/工作区设置/模型管理/插件与装配）与声明目录节加小图标区分。无需新增 `SettingsSectionGroup` 词汇的前提下先做折叠；后续要子分组再扩类型（`ac-extension-core` 的 `SettingsSectionGroup`，需同步 `sectionTree.ts` 与测试）。

### 2.5 折叠与默认态规则（通用）

1. **rail 分组**：给 `AuxSidebarPanelDef` 增加可选 `railGroup?: 'runtime' | 'resource' | 'plan' | 'context'`（或从 order 段推导：10–14 运行时 / 20–22 资源 / 30–32 计划 / 40+ 上下文）。`AuxActivityBar` 按组渲染分隔线，**每组最多展示 N 个（如 runtime 3 + resource 1 + context 1 = 前 5 个）**，其余收进「更多面板」弹出层（复用 `MobileMoreSheet` 的列表样式，含徽章）；组头可折叠，展开态持久化。
2. **`available` 优先于 `order`**：能按上下文判定的面板不再常驻（`file-edits`：当前会话有文件改动/快照时出现；`prompt`：仅会话页语境，放「上下文」组内，随组折叠；`preview`/`search`/`group` 已有谓词）。
3. **徽章聚合**：折叠组头/「更多」按钮显示组内非零徽章之和（沿用 `badgeTextOf` 的封顶口径），保证「等人中」类信号不会因折叠丢失。
4. **概览卡优先级**：告急项（告警、等人票、额度告急）在 `priority` 高的位置/带状态墨色；正常态只显示数字，不显示大片绿色。
5. **设置折叠**：`capability`/`system` 默认折叠，`main` 默认展开；折叠状态 localStorage；搜索时自动展开命中区。

### 2.6 桌面与移动端适配

**桌面（>768px）**
- 左活动栏：`概览 / 会话 / 运维 / 资源` 4 项 + 底部 `主题 / 设置 / 更多`；`monitor` 从常驻插件动作位撤下（收进「更多」或运维区）；`activity-bar:plugin-actions` 保留为第三方扩展位但默认进「更多」溢出（最多 1 个直出）。
- 主侧边栏：`会话` 区保留 `agents`/`sessions` 两面板（可选合并为顶部两段切换，减少一次思考）；`运维` 区用新面板 `ops` 承载分段；`reception` 的 `meta.enter` 逻辑（进面板落判定会话）迁到 `ops` 的「票」分段入口策略。
- 右 aux：默认只有「上下文」组（折叠态）；从概览卡打开「资源」时，优先走**主区「资源」页**（宽屏阅读 840px 图表更舒服），窄屏/小窗口可走 aux 选区。
- 保留：`MainViewHost` 的 keepAlive/volatile 选举语义；点概览/资源即「显式导航」应递增 `navSeq` 以让 matrix/monitor 等覆盖层让位（现有 `uiStore.openPrimaryPanel` 已这样做）。

**移动端（≤768 / 手机面 `mobileFace`）**
- 底部 tab 建议：`会话` / `概览` / `运维` / `更多`（4 项）。当前「运行」tab 被「概览」吸收（概览卡「运行与等待」→ 运维页的「运行」分段）；「Agent」入口并入「会话」tab 顶部分段或保留为概览/会话内跳转（需交互走查定稿）。
- 移动面允许表（`apps/ui/client/mobile-face.ts`）需同步：新增 `ac-client-ui-overview` 进；若概览卡要显示告警/用量，需把告警只读行/usage 行加入允许表，或在概览行内直调 RPC（推荐后者，避免为一张卡加载整行）。注意现有裁决：`ui-tickets` 桌面专属不进（`reports/mobile-face-plan-draft.md:49`），所以移动概览的「等人」读数应取 runview 的「等人中」桶（移动面已装 `ui-runview`），不要把 tickets 拉进移动面。
- 「更多」Sheet：四段改为三组可折叠：`常用`（设置/主题/备份/更新/面开关）→ `面板与工具`（当前允许表内的 aux 选区：工作区/预览/搜索/quota/群信息等，带徽章）→ `扩展`（插件动作/新手引导）。折叠态持久化。

### 2.7 需要新增/修改的机制面（不碰数据层）

| 机制 | 改动 | 说明 |
|---|---|---|
| `overview:card` 席位 | 新增（概览行声明，各域行 `slots.inject` 贡献） | 非公开第三方席（不进 `slotCatalog` 公共白名单）即可；概览行自身 `ac.faces.web` 声明进 webui.yml 生成链 |
| `aux-sidebar` def | 增加可选 `railGroup`（与 `available`/`badge`/`comfyWidth` 同处 `auxSidebarViews.ts`） | 缺省按 order 段推导，旧注册零改动 |
| `ui-store` | 增加 `overviewOpen` / `resourceTab` / `opsTab` 与 `navSeq` 联动；`openPrimaryPanel` 面板集合扩为 `agents|sessions|ops|resources`（保留旧值别名映射） | `openTokenUsage` / `sendAuxIntent('usage'|'quota')` 保留为打开资源页对应 tab 的别名 |
| 新前端行 `ac-client-ui-overview` | `package.json ac.faces.web` + manifest + `overview:card` 席 + `main` 视图注册 + `activity-bar` 入口 | 生成 `apps/catalog/profile/webui.yml` 与 `row-catalog.json`（禁手改，跑 gen 脚本） |
| 告警只读面 | `ac-host-webui` 新增 `alerts/summary`（复用/抽取 `alertsOpen()` 纯逻辑）或概览行直读帧 + 首次 RPC | 需宿主重启；`alert/raised` 帧已可直达前端（`bridge-events.ts`），可作为增量刷新 |
| `primary-sidebar:domain` `ops` 面板 | 新面板贡献（可由新 `ac-client-ui-ops` 行或 `ui-tickets` 扩展承载；推荐新纯前端行 + `ops:panel` 子席，票/运行/告警各自贡献分段） | 与「一功能一行」一致，行卸载即该分段消失 |
| 资源面板 | 新 aux 选区 id `resources`（或主区视图）由 `ui-usage` 行扩展/新容器承载；`ui-quota` 提供 `QuotaPanel` 组件给同面板 tab（走 `./client/api` 公开面） | 需扩 `ac-client-ui-quota/client/api.ts` 导出面板组件或视图模型；注意跨行依赖方向（container → quota/usage） |

---

## 3. 三档实施

### 档 A：小改（导航分区 + 折叠）—— 5–8 人日

**改什么**
1. `aux-sidebar` def 增加 `railGroup`（可缺省推导）；`AuxActivityBar.vue` 按组显示分隔线、组头折叠、超过 5 个收进「更多面板」弹出层（带徽章，复用 `badgeTextOf`）；`uiStore` 持久化展开状态。
2. 给 `prompt`、`file-edits` 加 `available` 谓词（按当前会话是否有文件改动/是否会话页）；`preview`/`search`/`group` 已有，保持。
3. `SettingsPanel.vue` 三区分块改为可折叠（默认 `main` 展开、其余折叠）+ 分区计数 + 顶部过滤框；`sectionTree.ts` 补 `count` 派生（不改分区词汇）。
4. `MobileMoreSheet.vue` 四段改三组可折叠（常用/面板与工具/扩展）；`MobileTabBar` 暂不动。
5. 左侧活动栏插件动作位超过 1 个时后续项进「更多」菜单（当前仅 monitor，暂不触发；先立规则）。

**动的前端包/组件**
- `packages/ac-client-ui-layout`：`auxSidebarViews.ts`、`AuxActivityBar.vue`、`AuxSidebarHost.vue`、`uiStore.ts`、`MobileMoreSheet.vue`、`ActivityBar.vue`、`activityBarActions.ts` + 测试（`aux-election.test.ts`、`activity-bar.test.ts`、`ui-store.test.ts`）
- `packages/ac-client-ui-conversation`：`client/index.ts`（两个 `available` 谓词与可选 `railGroup`）
- `packages/ac-client-ui-settings`：`sectionTree.ts`、`components/SettingsPanel.vue`、`settingsForm.css` + 单测
- 无新增行、无 webui.yml 生成物变更（除若有 order 调整）；无需宿主动。

**工作量估算**
| 项 | 人日 |
|---|---|
| rail 分组/折叠/溢出 + 持久化 + 测试 | 2–3 |
| `available` 谓词（prompt/file-edits）+ 测试 | 0.5–1 |
| 设置左树折叠 + 计数 + 搜索 | 1.5–2 |
| 移动 More Sheet 分组折叠 | 1 |
| 走查/截图/回归 | 1 |
| 合计 | **6–8** |

**风险与回滚**
- 风险：低。折叠后用户找不到面板（靠组头徽章与「更多面板」缓解）；移动 Sheet 结构变更影响窄屏测试；`railGroup` 推导段与新 order 约定需写进注释/测试防漂移。
- 回滚：无数据/契约改动；单 commit revert 即可；折叠态存 localStorage 键前缀清理。前端行布局改动 → 需成对构建 `build:channel` + `webui:build` + `restart_shell`。

**判定**：**可做，但只作为中改的 B1 前置**——单独做不能解决「没有概览/单页堆叠/入口仍无区分」。

---

### 档 B：中改（概览页 + 二级页重组）—— 22–30 人日（推荐）

**改什么（分三期）**

**B1（= 档 A，6–8 人日）**：导航分区与折叠、`available` 谓词、设置左树折叠、移动 More 分组。

**B2 概览页 + 资源合并（8–11 人日）**
1. 新前端行 `ac-client-ui-overview`：
   - 声明 `overview:card` 席位；注册 `main` 视图 `overview`（order 约 40，`active = ui.overviewOpen`，volatile，离开停轮询）；
   - 注册活动栏入口（`activity-bar:plugin-actions` 或 layout 新主面板入口，order 1，放最上）；`uiStore` 增 `openOverview()`（递增 `navSeq` 让覆盖层让位）；
   - 概览壳：网格布局 + 空态/加载/降级（卡片缺行不报错）。
2. 卡片贡献（按 §2.3）：runview（运行与等待）、tickets（入向票）、quota（模型额度+今日消耗）、usage（今日 Token+趋势）、alerts（未结告警）、monitor（系统健康）、timer/schedule（最近定时与日程，可选先做「最近待触发」）。
   - 告警读面：`ac-host-webui` 注册 `alerts/summary`（抽取 `ac-shell-rows/src/system-status.ts` 的 `alertsOpen()` 到共享纯函数或复制最小查询；返回 open/by_severity/by_origin/recent_24h/items 截断）；概览卡点击跳判定会话或运维「告警」分段。
3. 资源合并：新增 `resources` 容器（方案二选一，推荐 a）：
   - (a) 新 aux 选区 `resources`（或 `main` 视图「资源」）：tab = 用量（TokenUsage 组件）/ 额度（QuotaPanel 组件，进入时懒加载 `quota/check`）+（可选）调度（timers + schedule）。
   - (b) 不改选区结构，只在概览卡与 rail 分组里把 usage/quota 放同组（弱合并）。
   - 旧 `usage`/`quota` 选区 id 保留为别名（`sendAuxIntent('usage')` / `openTokenUsage()` 打开资源页对应 tab），避免 `/timer` 类深链与测试断裂。
4. 生成物：跑 `gen-webui-base`（webui.yml 增行）、`gen-row-catalog`；可能升 `ac-base-version`（webui.yml 头部）；按规范 `build:channel` + `webui:build` + `restart_host`（若动 host-webui）/ `restart_shell`。

**B3 运维区整合 + 会话/头/移动（8–11 人日）**
1. 新前端行 `ac-client-ui-ops`（或由 `ui-tickets` 扩一个 `ops` 面板壳）：注册 `primary-sidebar:domain` `panel: 'ops'`，声明 `ops:panel` 子席；`ui-tickets` 贡献「票」分段（复用 `ReceptionPanel`）、`ui-runview` 贡献「运行」分段（复用 `RunTrackingPanel`）、告警只读分段（新轻组件）或占位提示；分段间用 `Tabs` 或侧栏顶部分段按钮；`meta.enter` 落点策略沿用（默认落判定会话）。
   - 活动栏：`前台` 入口改名为「运维」，原 `reception` panel id 保留别名；`tracking` 旧 primary panel 值映射到 `ops` 的运行分段。
   - `monitor` 从活动栏插件动作撤下 → 概览「系统健康」卡 + 运维分段「系统」子页（保留 `main` 视图注册）。
2. 会话页收敛：dock 折叠策略（todo/goal/queue 折叠为单行摘要，行动卡常显）；可选合并 `jobs-chip` + `subagent-chip` 为单一「作业」chip（带 popover 两段）。
3. 移动端 IA：`MobileTabBar` 改 `会话 / 概览 / 运维 / 更多`（或保留 Agent 入口的等价方案）；`apps/ui/client/mobile-face.ts` 允许表加 `ac-client-ui-overview`（+ 可选 `ac-client-ui-ops` 或复用 runview）；`More` 三组折叠；`uiStore.MOBILE_TAB_PANELS` 同步。
4. 设置：B1 折叠 +（可选）左树搜索；域节/目录节图标区分。

**动的前端包/组件**
- 新增：`packages/ac-client-ui-overview`（含 manifest/package.json `ac.faces.web`、`client/index.ts`、概览壳、卡片插槽）；可选 `packages/ac-client-ui-ops`
- `packages/ac-client-ui-layout`：`uiStore.ts`（新增 openOverview/openOps、别名映射、`ListPanelId` 扩/别名）、`ActivityBar.vue`（入口重排、monitor 让位）、`MobileTabBar.vue`、`MobileMoreSheet.vue`、`AuxActivityBar.vue`、`AuxSidebarHost.vue`、`auxSidebarViews.ts`、`AppFrame.vue`（如需 mains 视图无需改，main 选举已通用）
- `packages/ac-client-ui-runview`：概览卡、运维运行分段、注册迁移
- `packages/ac-client-ui-tickets`：概览卡、运维票分段（`ReceptionPanel` 复用/包壳）、`enter` 策略
- `packages/ac-client-ui-quota`：概览额度卡 + 日消耗卡、`client/api.ts` 导出面板/模型；`ui-quota/client/index.ts` 选区注册调整（或保留由 container 调度）
- `packages/ac-client-ui-usage`：概览 Token 卡、资源容器/用量 tab、`client/api.ts` 导出视图模型
- `packages/ac-client-ui-timer` / `ac-client-ui-schedule`：概览卡（可选）、调度 tab
- `packages/ac-client-ui-monitor`：活动栏注册撤销/改写、概览健康卡
- `packages/ac-client-ui-conversation`：dock 折叠、header chip（可选）、`available` 谓词
- `packages/ac-client-ui-settings`：左树折叠/搜索
- `packages/ac-host-webui`：`alerts/summary` 只读 RPC（+ 若抽 `alertsOpen` 纯函数涉及 `ac-shell-rows` 导出）
- `apps/ui`：`client/mobile-face.ts` 允许表；生成物 `apps/catalog/profile/webui.yml`、`apps/catalog/row-catalog.json`（跑脚本）
- 测试：各包单测 + `apps/ui` 单测 + `ac-rowset-core` webui-base 漂移测试 + e2e 冒烟（概览加载/无行降级/移动 tab）

**工作量估算**
| 期 | 内容 | 人日 |
|---|---|---|
| B1 | 档 A 全部 | 6–8 |
| B2 | 概览行 + 席位 + 壳 + 6–7 张卡 + 告警 RPC + 资源合并/别名 + 生成物 + 构建 | 9–12 |
| B3 | 运维区行/分段整合 + monitor 退常驻 + dock 折叠/头 chip（可选）+ 移动 IA + 设置搜索 + 走查 | 8–11 |
| 合计 | | **23–31**（取整 **22–30 人日**） |

**风险与回滚**
- 风险（中）：
  1. 新行进 wire/webui.yml 涉及生成链与基座版本戳；漏跑 `gen-webui-base` / `gen-row-catalog` 会红（`ac-rowset-core` 漂移测试）。
  2. 跨包公开面：资源容器需要 `ui-quota`/`ui-usage` 的 `./client/api` 扩项（加项安全、删项破坏）；依赖白名单/循环检查（`scripts/dep-cycles.yml`）需过。
  3. 面板搬迁影响深链/测试：`/timer` 快捷命令、`openTokenUsage`、`sendAuxIntent('usage'|'quota'|'timers'|'schedule')`、`openPrimaryPanel('reception'|'tracking')`、移动 face 允许表与 e2e——用「旧 id 保留为别名」+ 全量 grep 消费点缓解。
  4. `quota/check` 外部 API 慢/失败：概览额度卡与资源额度 tab 必须三态（加载/失败/无适配器），且和用量 tab 懒加载隔离。
  5. 任务会话/判定会话的 `enter` 策略（进面板落判定会话）搬迁后易回归——需保留 `createPanelEntryRunner` 语义并补测试。
  6. 概览卡数据源跨行：避免让 overview 行直 import 各域 store（依赖方向），统一走「卡片由域行贡献」。
- 回滚：
  - B1/B2 相互独立：B1 可单独 revert；B2 以「新行 + 活动栏入口」为开关：摘掉 overview 行（或 `MOBILE_FACE_ROWS` 去掉）即回退到旧入口，原 usage/quota 选区保留 → 最坏 `git revert` + 重新 build/restart。
  - B3 的 `ops` 分段包壳若回归，可把 `primary-sidebar:domain` 切回原 `reception`/`tracking` 贡献（旧 id 映射保留一段时间）。
  - 宿主侧 `alerts/summary` 是只读加项，回滚只需撤 RPC 注册（概览卡降级为「告警不可用」）。

**判定**：**推荐**。理由：直接命中「一级区收敛 + 概览聚合 + 明细降级 + 运维归区」四个目标；全部落在现有 slot/elect/rail 机制上，不改数据模型与壳层布局；B1 一周内可上线止血，B2/B3 可独立验收与回滚。

---

### 档 C：大改（布局框架重做）—— 45–70 人日

**改什么**
1. 打开预留席 `menu-bar` / `bottom-panel` / `status-bar`（`ac-client-ui-layout/client/index.ts:121-136` 已 declare 占名）：顶部全局栏（Agent/工作区切换、全局搜索/命令面板、状态 chip：连接/运行中/等人/告警/额度告警）；底部面板（页签：作业输出/日志、系统事件、进程监控、工具调用详情）；底部状态栏（连接、配额、版本）。
2. 左活动栏改为真正的「一级导航」：4 区（概览/会话/运维/资源）+ 可切换的二级侧边栏；主侧边栏内容随一级区切换（会话区 = agents/sessions；运维区 = 票/运行/告警/作业；资源区 = 用量/额度/调度）。
3. 右 aux 收缩为「上下文检查器」：只保留 prompt / 文件编辑 / 预览 / 群信息 / 搜索，按上下文出现，取消常驻 rail。
4. `uiStore` 区域状态模型重写（导航区 + 二级侧边栏 + 底部面板开合 + 命令面板），`AppFrame.vue` 模板/CSS 重排；`MainViewHost` 仍保留。
5. 移动端：同一 IA 重新映射 bottom tab / 任务切换；可能需要为移动面单独做「概览」与「运维」整页（现有 mobile face 允许表需重排）。

**动的前端包/组件**
- `ac-client-ui-layout`（`AppFrame.vue`、`ActivityBar*.vue`、`PrimarySidebarHost.vue`、`AuxSidebarHost.vue`、`uiStore.ts`、`index.ts` 席位声明 + 新席 `menu-bar`/`bottom-panel`/`status-bar` 的 outlet）
- 几乎全部域行的入口注册（aux 选区/主面板/main 视图/设置节）都要迁移
- `ac-client-webui-kit`（底部面板/页签/命令面板原语）可能扩件
- `apps/ui`（boot/移动面/样式）
- 文档与治理：`docs/design/webui/ui-tree.md`、`docs/design/webui/ui-rows-and-slots.md` 更新（席位表/贡献表）、`gen-webui-base`/`gen-row-catalog`、基座版本戳

**工作量估算**
- 设计定稿 + 原型：5–8 人日
- 布局壳/状态模型/席位开口：10–15 人日
- 域行迁移（36 行里 ~20 行有席位贡献）：12–18 人日
- 移动端重映射：6–10 人日
- 测试/构建/走查/回滚预案：8–12 人日
- 合计 **45–70 人日**（2–3 个月单人，含返工风险）

**风险与回滚**
- 风险（高）：`AppFrame` 是全部前端行的容器，改动面最大；`overlay`/`header-menu`/`mobile-face`/窄屏抽屉/返回键消费链（`AppFrame.vue:69-93`）都要重新对拍；`ui-store` 测试、`aux-election`/`activity-bar`/`settings-row` 等单测大面积改；移动面允许表与行集可能重排；大改期间难以并行开发其他 UI 功能。
- 回滚：只能靠分支/特性开关整体切换（新旧 AppFrame 双实现成本高）；一旦上线出问题只能回退整包。建议只在 B 档运行一年后出现明确新需求（如常驻终端/多任务工作台）再立项。

**判定**：**不推荐现在做**。当前没有支撑它的需求证据（终端只是工具卡、作业在运行跟踪、监控是低频主视图）；先做完 B，积累使用数据（哪些卡片常点、哪些面板从不打开）再决定是否值得开 `bottom-panel`/`menu-bar`。

---

### 档位对比与推荐

| 档 | 改什么 | 入口数变化 | 解决「堆不下」 | 工作量 | 风险/回滚 | 建议 |
|---|---|---|---|---|---|---|
| A 小改 | rail 分组折叠 + 设置折叠 + 移动 More 折叠 + available 谓词 | 一级不变；rail 11→5 直出 + 更多 | 止血，不治本（无概览、单页仍堆） | 6–8 人日 | 低 / 单 commit revert | 作为 B1 先做 |
| **B 中改** | A + 概览页 + 资源合并 + 运维区 + 移动 tab | 桌面 4 一级区 + 设置；rail 折叠成上下文 | 直接命中四目标 | **22–30 人日** | 中 / 每月一档可独立回滚（别名保留） | **推荐** |
| C 大改 | 打开 menu-bar/bottom-panel/status-bar，重排 AppFrame，全行迁移 | 全新工作台 | 彻底，但超出当前需求 | 45–70 人日 | 高 / 只能整包回退 | 不建议现在 |

**推荐：B 中改**（先 B1 一周内上线，B2 概览+资源，B3 运维+移动）。

---

## 4. 面板/入口：该合 / 该降级 / 该藏（逐条判据）

判据统一使用四个维度：**使用频次**（每日/每周/排障时）、**信息层级**（全局总览/队列待办/明细/配置）、**上下文相关性**（是否只跟当前会话/选中对象有关）、**数据模型与形态**（同源/异源、宽窄舒适宽、是否需同时对照）。

| # | 面板/入口 | 判定 | 判据 | 落点与做法 |
|---|---|---|---|---|
| 1 | **Token 用量 `usage` + 模型额度 `quota`（含今日日消耗）** | **合（呈现合、数据分）** | 同一决策问题（花了多少/还能用多久），同属低频 glance（用户每天看几次，不是每秒盯）；quota 420px 与 usage 840px 舒适宽不同 → tab 正好解决；入口从 2 降 1。注意两者口径不同（quota 日消耗 = 余额/峰谷计价，usage = token 账本），不可混成一张表 | 资源面板双 tab：`用量`（TokenUsage 原样）/ `额度`（QuotaPanel 原样，进入时懒加载 `quota/check`）；概览页拆两张卡（额度 / 今日 Token+消耗）避免口径混淆；旧 `usage`/`quota` 选区 id 保留别名 |
| 2 | **前台票（tickets/reception）** | **不并数据，归运维区** | 票是**待办队列**：有票号、通道根、等人中/进行中/待续投/已收束分桶、等人需人回应、可钻会话；告警是**事件账**：去重/冷却/聚合/分级、无分桶、由判定者 `resolve_alert` 闭卷。两者唯一共同点是「需要运营注意力」 | 运维区「票」分段（复用 ReceptionPanel）；概览「入向票」卡显示 等人/总 |
| 3 | **告警（alerts）** | **新增只读入口，归运维区；不与票合表** | 当前 WebUI 无读面（配置在设置 `alerts` 节、通知在判定会话、`alert/raised` 帧无消费者、`system_status` 有 `alertsOpen()` 但只给 Agent 工具）；告警是事件账不是待办；解决动作是判定者 `resolve_alert` 而非 WebUI 按钮 | 概览「未结告警」卡（新增只读 RPC `alerts/summary` 或抽 `alertsOpen()` 纯库）；运维区「告警」分段（只读列表 + 跳判定会话）；设置 `alerts` 节保持只放配置 |
| 4 | **运行跟踪 `tracking`** | **保留独立子页，归运维区；不与票合** | 运行跟踪是**实时系统态**（运行中/排队/等人/后台任务/子Agent 5 组树 + 矩阵快照），对象是所有会话；票是任务账（入向/lead）。两者数字有关联（等人中桶 vs 票等人）但维护者/消费者不同 | 运维区「运行」分段（复用 RunTrackingPanel）；概览「运行与等待」卡；矩阵走 `main` 视图 |
| 5 | **System Prompt `prompt` / 文件编辑 `file-edits`** | **降级为上下文面（按需 + 默认折叠）** | 只对本会话/本 Agent 有意义，属于上下文而非全局导航；当前恒显（无 available 谓词），在任何页面都占 rail 位 | 右侧「上下文」组内；`file-edits` 加 available（会话有文件改动/快照才出现）；`prompt` 仅会话页语境出现；组默认折叠 |
| 6 | **文件预览 `preview` / 网络搜索 `search` / 群聊信息 `group`** | **保留按需出现，归上下文组** | 已有 `available` 谓词（有 tab / 有活跃群才露），已经是正确模型；只是和恒显面板混在同一根 rail 上 | 同上，归「上下文」组；组头徽章显示可用项数 |
| 7 | **工作区树 `workspace`** | **保留为上下文组首位（不降为隐藏）** | 高频阅读/找文件（几乎每次会话都可能用），但不需要一级导航；右侧上下文组展开即用 | 「上下文」组第一位；`available` 可恒真但受组折叠控制 |
| 8 | **定时任务 `timers` / 日程 `schedule`** | **合到资源区「调度」（先同组、后考虑并页）** | 同属时间轴/自动化、低频查看；数据源不同（timers per-agent、schedule 全局）——不合并数据；先归资源区同 tab，验证使用后再决定是否并成「调度」单页 | 资源区第三 tab「调度」（timers + schedule 分段）；概览「定时与日程」卡（可选） |
| 9 | **进程监控 `monitor`** | **从活动栏常驻撤下，降为运维区子页 / 概览卡** | 排障时才用（极低频），占活动栏常驻按钮不划算；数据 `monitor/snapshot` 已可画成一张「系统健康」摘要卡 | 概览「系统健康」卡；运维区「系统」分段（或保留 `main` 视图由卡/更多进入）；活动栏插件动作位让给概览/运维一级区 |
| 10 | **会话头 `jobs-chip` + `subagent-chip`** | **可选合并为「作业」chip**（B 期后段，非首期必需） | 二者都描述「本会话派生的运行中作业」，都是零任务自隐、窄屏都收进溢出；同时在场时挤占头部 | 由 `ui-jobs` 或 `ui-subagent` 任一承载聚合 chip（popover 两段），或先保持不动只调整 order；合并需动两行贡献与公共面 |
| 11 | **会话 dock 8 张卡** | **折叠/分级（不合）** | 行动类（interaction/form/panel/approval）需要立刻回应，必须常显置顶；环境追踪类（todo/goal/queue）信息可折叠；run-status 仅运行中显示 | `todo`/`goal`/`queue` 折叠为单行摘要条（点数/进度 + 展开）；`run-status` 仅在连接/思考/流式三态出现；行动卡不变 |
| 12 | **设左树 22 叶** | **折叠 + 搜索（不搬出设置）** | 设置是低频管理面，独立 overlay 是对的；问题是 22 叶平铺超一屏、域大件节与字段表节混排 | 三区可折叠（main 展开/capability/system 折叠）+ 顶部搜索 + 域节/目录节图标区分；B 期不动 `SettingsSectionGroup` 词汇，后续再加子分组 |
| 13 | **移动端「更多」Sheet** | **三组折叠 + 内容减法** | 移动面本来已按允许表裁行（tickets/usage/timer/schedule/monitor 不进），但 More 仍四段平铺；手机端应只保留「常用 + 面板 + 扩展」 | 常用/面板与工具/扩展三组可折叠；概览卡在移动面用 runview 等人中桶，不拉 tickets 行 |
| 14 | **左活动栏 `activity-bar:plugin-actions` 开放位** | **收进「更多」溢出，直出限 1 个** | 第三方插件可无限加常驻按钮（当前 monitor 已占位），无分组无上限 | 规则：直出最多 1 个，其余进「更多」菜单；B 档后该位主要给概览/运维一级区 |

**明确「该藏」的项**：monitor 常驻按钮、prompt/file-edits 常驻 rail 位、设置 capability/system 展开态、移动 More 的非常用项；均不是删除功能，而是降级为折叠/二级页/上下文按需。

---

## 5. 风险与验证口径（实施时）

- **测试门**：`pnpm webui:typecheck`；涉及包单测（`ac-client-ui-layout`、`ac-client-ui-settings`、`ac-client-ui-conversation`、`ac-client-ui-quota`、`ac-client-ui-usage`、`apps/ui`、`ac-rowset-core` 的 webui-base 漂移测试）；`pnpm test` 全量（改生成物后必跑）。
- **生成物纪律**：新增/调整 `ac.faces.web` 行后跑 `scripts/gen-webui-base.mjs`、`scripts/gen-row-catalog.mjs`；`apps/catalog/profile/webui.yml` 与 `row-catalog.json` 禁手改；基座文档改另升 `ac-base-version` 戳。
- **重启纪律**：只改前端行/宿主侧代码 → 成对 `build:channel` + `webui:build`；改宿主侧装载行/`ac-host-webui` → `restart_host`；改壳侧行 → `restart_shell`（依系统提示「安全重启」段）。
- **验收走查（B 档）**：
  1. 桌面 1280×720 与 1440×900：rail 无溢出、组折叠可展开、「更多面板」列出全部选区且徽章正确；
  2. 概览页 6–8 卡片正常/加载/降级三态（摘掉某域行不炸，对应卡消失/空态）；点击每卡落到正确明细/tab；
  3. 资源面板：用量/额度 tab 切换、quota 外部失败不阻塞 usage；`/timer`、`openTokenUsage`、`sendAuxIntent('usage'|'quota')` 旧入口仍可用；
  4. 运维区：票/运行/告警分段、进面板落判定会话、等人票徽章仍出现在活动栏/组头；
  5. 移动面（真机/`?face=mobile`）：4 tab、More 三组、允许表行数不增（或明确增加仅 overview 行）、返回键消费链正常；
  6. 设置：左树折叠/搜索、移动面精简节不退。

---

## 6. 需要风栗拍板的点

1. **档位**：确认走 **B 中改**（B1→B2→B3 分期），还是先只做 A 观察一段时间？
2. **概览页定位**：概览作为「默认落地页」（开箱先看概览，再点会话）还是「可选首屏」（仍默认会话，概览排第一入口）？——建议后者保守，前者体验更好但改变首屏习惯。
3. **资源合并形态**：(a) 独立「资源」主区页（宽屏 840 更舒服，推荐）vs (b) 仍作右侧 aux 选区双 tab（更接近现状，改动小）。
4. **票域是否进移动端**：现有裁决为桌面专属（`mobile-face-plan-draft.md:49`）；B3 移动「运维」tab 若只放运行/告警，是否接受？还是重新考虑手机看等人票？
5. **告警只读面**：是否同意在 `ac-host-webui` 增 `alerts/summary` 只读 RPC（复用 `alertsOpen` 折叠逻辑），还是先只在概览显示 `alert/raised` 帧驱动的未结数 + 跳判定会话？

---

## 附：证据索引（快速回看）

- 布局与导航：`packages/ac-client-ui-layout/client/{AppFrame.vue,ActivityBar.vue,AuxActivityBar.vue,AuxSidebarHost.vue,PrimarySidebarHost.vue,MobileTabBar.vue,MobileMoreSheet.vue,uiStore.ts,auxSidebarViews.ts,activityBarActions.ts,mainViews.ts,perspectives.ts,index.ts}`
- 会话头/dock：`packages/ac-client-ui-conversation/client/{index.ts,header/ConversationHeader.vue,header/TokenGauge.vue,ComposerDock.vue}`
- 右栏各选区：`packages/ac-client-ui-{runview,usage,quota,timer,schedule,workspace,web,group,conversation}/client/index.ts` 与对应 `.vue` 面板
- 设置：`packages/ac-client-ui-settings/client/{sectionTree.ts,components/SettingsPanel.vue,components/DeclaredGroupsSection.vue,index.ts}`、`apps/catalog/row-catalog.json`
- 运营/告警：`packages/ac-client-ui-tickets/client/{index.ts,ReceptionPanel.vue}`、`packages/ac-client-ui-runview/client/{index.ts,RunTrackingPanel.vue}`、`packages/ac-shell-rows/src/system-status.ts`、`packages/ac-alerts/src/{config.ts,events.ts,contract.ts,face.ts}`、`packages/ac-host-webui/src/{face-ops.ts,monitor-face.ts}`
- 行册与移动面：`apps/catalog/profile/webui.yml`、`apps/ui/client/mobile-face.ts`、`reports/mobile-face-plan-draft.md`、`docs/design/webui/{ui-tree.md,ui-rows-and-slots.md}`
