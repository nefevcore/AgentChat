# 标准控件库（webui-kit）：提案 → 定案 → 落地全记录

> 性质：设计契约档——标准控件库的选型契约与陈列对照。
> 状态：现行（cr-116 提案 → cr-157 定案 → cr-269 合并成档 · 2026-10-27 复核订正事实源指针）· cr-1008 2026-11-11 整理批检阅归位。
> 读者：写前端组件 / 选控件 / 改 tokens 的人（现状以 packages/ac-webui-kit 源码为准）。

> 本文合并 cr-116 提案（2026-10-02 制定）与 cr-157 定案（2026-10-03 落地、
> DatePicker 增补 cr-254/260 于 2026-10-05）两份文档——两轮已完成，本文转为
> **kit 设计契约档（现行有效，勿归档）**（cr-269 文档治理轮合并，2026-10-06；2026-10-27 复核订正事实源指针）。kit 现状以
> `packages/ac-webui-kit`（包名 `@agentchat/webui-kit`）源码为准；**陈列页 `src/webui/design/gallery.html` 已随旧树退役（全仓 0 命中）**，契约锁 = `apps/ui/tests/contrast-tokens.test.ts`。

## 一、两轮裁决链（谁取代谁）

| 轮次 | 时间 | 裁决 | 状态 |
|---|---|---|---|
| cr-116 提案 | 2026-10-02 | 删减（2 组件 + 4 死形态 + 1 死出口）+ 合并三原语（BusyRing/CollapseRow/DockCard）+ 组合形态归位业务行 | 已落地 |
| cr-121 契约增补 | 2026-10-02 | 对比度定档（三判据）+ 焦点/动效/命中区/可达性四类契约入 kit | 已落地 |
| cr-157 定案 | 2026-10-03 | 表单层（fx-*）与业务层（bx-*）19 族形态标准件化——kit 只有底座/反馈/浮层/结构四层的散乱根因收口 | 已落地 |
| cr-254/260 | 2026-10-05 | DatePicker 表单标准件增补（原生 date 弹层不可定制，自建月历弹层归 kit） | 已落地 |

后续视觉演进（cr-125~131 徽章/行/忙指示收敛、cr-135 色彩丰度、cr-169 表单
迁标准件、cr-214~217 Token 面板链）不在本文范围，见 cr-log.md。

## 二、cr-116 提案（现行有效部分——消费面数据与判定已落地）

### 2.1 webui-kit 出口与消费强度（2026-10-02 实测；2026-10-27 复核：kit 现 46 文件 / 36 `.vue`，后加件 Select / Input / DatePicker / Tabs / DocTabs / Segmented / OptionRow / Progress / Breadcrumb / IconAction / ConfirmBody / Chip / FieldRow / SearchInput / PasswordInput / Textarea / Checkbox / Slider 均未入本表）

| 控件 | 消费面 | 判定（已执行） |
|---|---|---|
| Icon | 46 文件 | 保留（底座） |
| Modal / Button / Avatar / StarAvatar / starColor / Sheet / PullToRefresh / formatDurationMs / formatFileSize / formatRelativeTime / StatusDot / Tooltip / FeedbackNotice / ToastHost+toast() | 各 1-39 文件 | 保留 |
| RingProgress | — | 退役（cr-1799：唯一消费方 TokenGauge 改图标格象形 + 环外百分比读数，组件删除；cr-1800 象形位定为 TokenGauge 内联 16px 进度环——单消费方小定制字形不复活通用件） |
| ThinkingIcon | 2026-11-26 起零直接消费（cr-1338 头部思维链开关退役） | 组件文件保留（icons.ts `chain` 名内部消费）；独立导出已撤 |
| StarCard / PulseTrace | **0** | **已删除**（零消费预留原语） |

### 2.2 删减清单（已全部执行）

- **Button**：soft 变体收编进 ghost（soft 仅 2 处 vs ghost 26 处，hover 态全同）——`variant` 收窄为 `primary | ghost | danger`。
- **Avatar**：square 形态零消费裁除，恒为圆形。
- **Sheet**：full 形态与 keepAlive 形态零消费裁除（cr-157 增 right 抽屉形态）。
- **StatusDot**：idle 态与 ok 同色同逻辑且零消费，status 收窄为 `thinking | running | ok | err | offline`。
- **toast**：toastInfo 具名出口零消费裁除（info 经 `toast(text, {tone:'info'})` 仍可达）。

### 2.3 合并原语（已全部入 kit）

- **BusyRing**：琥珀忙指示单源化——原 4 组件 + main.css 各自复制同一 recipe（13px 环 + 琥珀 border-top + 0.8s 旋转），收敛为单原语（size prop）。
- **CollapseRow**：工具卡行 × 思考卡行同构收敛（icon 位 ⇄ 忙指示切换 + 单行截断标题 + 左竖线 + 限高视口 + 吸底跟随）。
- **DockCard**：5 处 dock 卡外壳 recipe 收敛（eyebrow + 标题 + 收起/关闭 + dock 密度）。

### 2.4 组合形态（归位业务行，不进 kit）

消息气泡、输入卡、会话头、审批/提问/排队 dock 卡、工具结果卡——组合方式
标准化但语义耦合深，保留在各业务行包（强迁违反「最少抽象」）。

## 三、cr-121 契约增补（已落地）

### 3.1 对比度定档三判据

1. **徽章 tint 底是最坏底**——状态徽章 / `.tt-*` 标签 / 星色必须按「本色 × 自身 tint 底」校验，而非裸底。
2. **能力标签色相必须双档**：暗底取 300/400 档、亮底取 700/800 档——单值色相不可能同时过两种底。
3. **星色是文字色**（首字/图标）+ 自身 14% tint 底：两个主题各自取档；用户白金色不参与哈希但同样校验。

（具体色值档位表见 cr-121 评审记录，已沉淀进 tokens.css——令牌现值以源码为准。）

### 3.2 四类契约

| 奙约 | 内容 |
|---|---|
| 焦点 | `--focus-ring / -width / -offset` + tokens.css 全局 `:focus-visible`；「input 透明覆盖」形态由 row.css 把环画到可见元素 |
| 动效 | `--motion-scale`：一切时长 `calc(Xs * var(--motion-scale))`，`prefers-reduced-motion` 归零；StarAvatar 运行光环按既有裁决豁免 |
| 命中区 | 统一 `--hit-min`（详见 cr-121） |
| 可达性 | 交互件双通道（title + aria-label）等（详见 cr-121） |
| 对比度 | 8 契约测试锁定（contrast 契约面在 kit 测试） |

## 四、cr-157 表单层/业务层标准件定案（已落地）

> 背景：`webui/gallery.html` 业务区陈列暴露散乱根因——kit 只有底座/反馈/浮层/结构四层，
> 表单层（fx-*）与业务层（bx-*）的 recipe 在各 ac-client-ui-* 包内各自抄写（同名 dd-menu 两处、
> tabs 五套、chip 两套、seg 三套、confirm 三套、树行两套……），视觉细节随每次抄写漂移。
> cr-125~131 收敛了徽章/行/忙指示；本批收敛剩余 19 族形态。

### 4.1 新增 kit 组件（base/，纯展示零依赖）

| 组件 | 归一对象（现居副本） | API 要点 |
|---|---|---|
| Chip | ChatInput file-chip、UserMessage user-file-chip | icon/name/removable/dim；remove 钮命中区 --hit-min |
| Dropdown | ChatInput dd-*、TagChoice tc-option | 无状态容器：trigger slot + menu slot；配方类 .ui-dd-* |
| Tabs | AgentPane agent-tab、TokenUsage tab-bar(竖)、brw-log-tab | items/v-model/variant: line(下划线)/pill(竖栏) |
| DocTabs | FilePreviewPanel fpp-tab、WebSearchPanel wsp-tab | 可关闭文档页签（icon+title+close+add 钮位） |
| Segmented | RunTracking range-toggle、TokenUsage/FileEditsPanel seg-control | items/v-model；凹槽+浮起激活块 |
| OptionRow | InteractionBar ib-option、ChatInput 选项 | 单/多选行（radio/checkbox 语义、selected 态、序号位） |
| PickTag | CreateGroupDialog label-badge、PluginLibraryPane 筛选 | 隐式多选标签钮（cr-327 退役：归一对象未迁移，零消费死件） |
| Progress | TokenUsage progress-track、AgentList 用量条 | value/tone；细进度条 |
| Breadcrumb | EntryPickerModal entry-crumbs | items(label/cur) + click emit |
| IconAction | 9 处 -x / close-x 小关闭钮 | icon=x/chevron-*；视觉 16px、命中 `--hit-min`（`tokens.css:46`） |
| ConfirmBody | 3 处 delete-dialog + Sheet 内容区 | 标题/描述/左钮/右钮语义槽 |
| TreeRow（未成组件） | 归一为 `row.css` 的 `.ui-row--tree` 变体（工作区树 / runview 树行） | 两级缩进；展开钮与行内 actions 住各域组件 |
| DatePicker | （cr-254/260 新增） | 自建月历弹层：ui-dd 同语言 + Teleport fixed 锚定 + 方向键可达；200px 定宽 7×24 日格、月↔年两级视图 |

（Sheet 增 `side: bottom|right`——右抽屉形态 GroupDrawer 迁此，宽 320、滑入 ≤200ms。）

### 4.2 不进 kit 的业务形态（语义耦合，维持原位）

tc-pill 三段胶囊（启停+档位双触发）、TokenGauge（内联 16px 进度环 + 百分比读数组合，cr-1800）、QR 框、resize 手柄、
member 网格、drawer 分节列表——组合件/域语义，强迁必改行为。

### 4.3 落地记录（Phase A/B/C 全批 + DatePicker）

- **Phase A**：12 组件 + dropdown.css + row.css --tree/--pool 变体 + Avatar badge + badge.css 角标全局配方 + Sheet side=right 全部落地；index.ts/package.json 出口齐。
- **Phase B**：画廊新增「7.5 标准件层」（9 陈列格，双主题截图过目）；业务层瘦身为真业务形态；注入清单 14→25 组件 + dropdown.css，preview-kit-sync 测试锁同步（该测试已随 gallery 退役删除，cr-703 覆盖审计 DROP）。
- **Phase C**：conversation（dd 族→ui-dd 配方 65 处、file-chip→Chip、ib-option→OptionRow、user-file-chip→Chip dim）、workspace（wtn→ui-row--tree、fpp-tab→DocTabs、entry-crumbs→Breadcrumb）、agents（agent-tab→Tabs、tc-option→ui-dd 配方、unread-badge→ui-avatar-badge）、usage（tab-bar→Tabs pill、seg-control→Segmented、progress-track→Progress）、runview（range-toggle→Segmented）、web（wsp-tab→DocTabs）、browser（brw-log-tab→Tabs）、group（delete-dialog→ConfirmBody）、singles（archive→ConfirmBody）、desktop-storage（confirm→ConfirmBody left）、layout/jobs（角标→ui-avatar-badge，#ef4444 硬编码 5 处全数退役）。
- **判定修正**：FileEditsPanel「seg」命中为 diff segment 数据词（非分段器）不迁；PoolManager/SearchPool 池行 cr-125 已迁 ui-row 横排带行内 actions（--pool 纯展示变体为画廊陈列形态，业务无消费者）。
- **验证**：pnpm typecheck / webui:typecheck / test:unit（2342 passed）/ check:deps / 定向 eslint / contrast 8 契约 / preview-kit-sync / tag-choice 选择器同步 / activity-bar-unread——全绿（历史验证记录；锁的现址：对比度 → `apps/ui/tests/contrast-tokens.test.ts`，preview-kit-sync 已不存在）。

## 五、裁决链终点与现状

> cr-327 补遗（2026-10-11）：cr-116 判定「已删除」的 StarCard/PulseTrace 当时
> 实未执行（文件俱在、零消费），本轮补删；同批退役 Dropdown 容器件（业务
> 全部自控开合直引 .ui-dd-* 类名）/Label（cr-173 增补件，散表单零消费，配方
> 收回 FieldRow 内联）/PickTag/thought 涟漪图标别名 + 7 个零消费图标。

> cr-1700 补遗（2026-12-12）：Agent 设置面板改「清单 + 表单」单屏双栏，页签分布
> 取消——§4.1 表中 Tabs 的归一对象「AgentPane agent-tab」随之退场（kit Tabs
> 组件不变；消费方余 TokenUsage / 浏览器结果卡 / 插件库 / Agent 基座视图）。

> cr-1760 补遗（2026-12-15）：Agent 设置增「行配置」分区（已装备行的声明单元字段——折叠组头 = 行名 + 单元 id + 覆盖徽章 / 继承态；展开 = FieldGroup compact 装字段行，复用 FieldRow short-control 并排与「非默认左条」语义——与全局设置同一套视觉语言；三态〔继承 / 覆盖 / 恢复〕在说明位读出继承来源值）。字段行装组约束（cr-1699）由渲染器自装 FieldGroup 满足；专属控件行判据（§4.2）沿用：模型池下拉 / 沙箱路径胶囊不进声明面。

> cr-1720 补遗（2026-12-12）：FieldGroup 增 `compact`（紧凑语境——窄栏里的设置表单，
> 首例 Agent 设置的表单列）：短控件行的并排规则按两个容器名任一匹配——缺省名
> `field-group` 阈值 700、紧凑追加名 `field-group-compact` 阈值 520，控件列缺省自
> 240px 收到 200px。阈值进不了变量（容器查询的条件不收 var()），语境只能以容器名
> 区分；两名同步由 `tests/field-group-form.test.ts` 对账。

> cr-1725 补遗（2026-12-12）：FieldGroup 增 `flat`（平铺形态——所在面已是成框容器，
> 首例新建 Agent 弹窗）：组不自框（描边 / 圆角 / 影 / 行间线全免），只承担行归平与
> 行距；行内边距经第五个 `--field-*` 变量 `--field-pad` 归零。适用判据：一个面里只有
> 一个表单时组不承载分组信息——成框的分组列表留给「一页多组」的设置页；弹窗表单用
> 平铺，字段说明不常驻（提示进标签 / 占位符）。

kit 目标形态（底座/反馈/浮层/结构 + 表单层 + 业务层标准件 + 四类契约）已全部落地。
后续控件演进不再经本文——直接以 kit 源码与 `apps/ui/tests/contrast-tokens.test.ts` 契约锁为事实源，新控件入 kit
走正常 CR 流程。

> ⚠️ 疑点（2026-10-27 审查）：本文把 gallery 陈列页定为事实源，但 gallery 已删（全仓 0 命中）、`apps/ui/preview/` 仅余 `sandbox/` 目录（无陈列页）、`packages/ac-webui-kit/tests/` 不存在——kit 自身零测试目录，契约仅由 `apps/ui/tests/contrast-tokens.test.ts` 的 8 断言组守色值面。是补陈列页 / kit 测试还是改文档接受现状，待裁。见 Note 归档根 docs-review-2026-10-27/findings-C-ui.md

---

## 附：合并记录（2026-10-06，cr-269）

- `webui-standard-controls-proposal.md`（cr-116 提案，14.9KB）与
  `webui-standard-controls-cr157.md`（cr-157 定案，6.2KB）合并为本文件。
  两份原件已 `git mv` 至 `docs/design/archive/`（历史可溯）。
- 合并原则：两轮裁决均已落地，过程性「提案 → 评审 → 定案」叙事压缩为裁决链
  一览表 + 现行有效内容分节保留；消费面数据标注实测日期。
