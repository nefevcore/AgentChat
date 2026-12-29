# 全局配置声明契约（global-config-declaration）

> 性质：域深设计——实例级全局配置键的元数据单源（owning 包自述）、构建期聚合投影，与设置「通用」节的声明驱动渲染；附全仓全局配置点普查与分流裁决。
> 状态：现行 · cr-1684 2026-12-10；cr-1686 2026-12-10 增 `enumLabels` 候选文案、下拉绑现值；cr-1688 2026-12-10 `settings.permission-gate.onAsk` 开放 `allow-full`；cr-1690 2026-12-10 字段 `section` 面板路由——权限审批缺省处置迁入「默认会话设置」节；cr-1692 2026-12-10 同节并列「工具审批」新会话初值行（会话键，非本契约——分界见 §四 / §七）；cr-1694 2026-12-10 权限审批缺省处置迁回「通用」节；cr-1698 2026-12-10 字段 `section` 面板路由机制整体退役——实例级配置项一律渲染在「通用」节；cr-1757 2026-12-15 组级 `section` 路由 + 节声明 `globalConfigSections`——实例级配置按域归节（权限审批 / 文件 / 记忆归档 / 入向通道 / MCP 服务器 / 远程设备），通用只留跨域项（开发者模式 / 时区）；cr-1759 2026-12-15 审批 Agent 层并入四档（§四 permission-gate 行值域说明）；cr-1760 2026-12-15 **per-Agent 单元字段进声明面**（§八：`agentConfig` 契约 + 派生全局组 + Agent 设置「行配置」分区；`ExtensionMeta.fields` 退役，cr-1684「per-Agent 全局默认层不进声明面」裁决作废）；cr-1762 2026-12-15 基座视图写读分离修复（「行内 config」与「全局默认层」两个载体正名，§二分界表）；cr-1763 2026-12-15 「Agent 行为」目录派生节退役——五单元按域各归 + 枚举 / 布尔补「缺省」徽章（§七裁决表）；cr-1764 2026-12-15 补齐 group / subagent / fs-tools 单元声明（协作与委派节；fs-tools.versioning 全局层键名统一——`settings.fileVersions.versioning` 分叉收编）；web-tools per-Agent 读取面退役；cr-1771 2026-12-16 节声明与域行叶增分区 `group`（§3.1 / §3.5——左树常用区置顶，order 收为组内序）；cr-1793/1794 2026-12-16 issue 功能退役（`issue-tools` 单元与「ISSUE 反馈」节摘除，存量 `settings.issue-tools.*` 旧字段忽略）；cr-1798 2026-12-17 补 `browser` 单元（连接模式 / 外接端点）与新节「浏览器」；cr-1981 2026-12-24 补 `auto-title` 单元（会话命名模型 / 连接——辅助功能模型进声明面，派生组归「模型管理」节；§8.5）；cr-2168 2026-12-29 入向通道节三分：总开关 + 判定职位四键声明化（原 `json` 整块）、通道清单 `inbound.channels` 退出声明面归专属编辑器（§二 领域对象 / §四 / §七）；cr-2169 2026-12-29 判定职位 `tools` / `workspace` 两键退出声明面（系统指定——§二 普查表 inbound 行）
> 读者：要新增或修改 `config.json` 实例级配置键或 per-Agent 单元字段的行包作者；要给设置面板加配置点 / 设置节的人。

## 一、设计目标

| 项 | 内容 |
|---|---|
| 根因 | 全局配置键的元数据（键路径 / 标签 / 类型 / 缺省 / 生效时机）无源：UI 各处写死（cr-1097 GeneralSection 的 devMode），或按键面并集 + 现值推断控件（cr-1682）；键改名的 CR 会静默打断面板。声明者可在壳进程、面板在宿主——运行时注册表扫描跨进程不可达（extension-catalog RPC 随 cr-1682 退场即此因） |
| 目标 | 一个契约（`GlobalConfigGroup` / `GlobalConfigField`，住 ac-extension-core）+ 一个声明面（`package.json` `ac.globalConfig` 指向包内声明模块）+ 一个聚合器（ac-rowset-core `aggregateGlobalConfig` → `row-catalog.json` 顶层 `globalConfig`）+ 一个读面（`config/schema` RPC）+ 一个泛化渲染（「通用」节声明驱动聚合 + 字段行 `DeclaredConfigField`，零键清单） |
| 归位 | 契约 = 纯类型（行包 type-import）；聚合 = 行集目录纯库（与 `ac.rows` / `ac.configDomains` 聚合同居）；读面 = 宿主 web RPC；渲染 = settings 前端行（设置域 owning：泛化渲染器一份 + 左树叶合并）。「读面在哪，声明就归谁」——新增配置点 / 设置节不改面板 |

## 二、与相邻配置面的分界

| 面 | 载体 | 声明 / 编辑面 | 说明 |
|---|---|---|---|
| 行内 config（行装载 config） | `agent.patch.yml` / `<proc>.patch.yml` 条目 `config` | `ac.rows[].configKeys`（键面校验）+ 插件与装配的详情·配置抽屉（cr-1762 起：进声明面的单元在抽屉**只读**——参数配置归设置面板；未声明单元保留编辑） | 行实例的装载配置（cordis options 基线）。**不是**设置分层读取器读的全局默认层（`config.json settings.<unit>`）——cr-1682 起 UI 把它错叫「全局默认」，用户在错的载体上改、消费方读不到（cr-1762 修复：正名 + 声明单元只读） |
| per-Agent 设置单元 | `agents/<id>/<unit>.json` + `config.json` `settings.<unit>`（全局默认层）+ `meta/workspaces.json` 条目 `settings.<unit>`（工作区层，cr-1803） | **本契约 §八**（`agentConfig` 声明 → Agent 设置「行配置」分区 scope=agent + 全局设置派生组 scope=global，cr-1760；设置「工作区设置」节 scope=workspace，cr-1803）/ `settingsOf` 合成（[settings-layers.md](settings-layers.md)） | 同一单元键住三层——同一份声明三个 scope |
| **实例级全局配置键** | `config.json` 点路径 | **本契约** → 设置通用 / 域节（组级路由，cr-1757） | 不随 Agent / 行实例变化 |
| 领域对象 | `llmProviders` / `searchProviders` / `events.disabled` / 凭据 / `inbound.channels`（cr-2168） | 专属节：模型管理 / 搜索引擎 / 事件治理 RPC / 凭据库侧信道 / 入向通道（前端行 ac-client-ui-inbound 清单 + 表单，经 `config/set` 整值写；运行态读面 `inbound/channels`） | 各有管理器，不按键声明——数组 of 对象（每项约二十键、嵌套路由 / 看护）声明契约的点路径标量键表达不了 |

## 三、终态规格

### 3.1 契约词汇（`packages/ac-extension-core/src/index.ts`）

| 字段 | 取值 | 说明 |
|---|---|---|
| 组 `id` | 单段词（字母 / 数字 / `_` / `-`） | 跨包唯一；惯例 = 设置单元名 |
| 组 `label` / `description` / `order` | — | 面板组标题 / 说明 / 排序轴（升序，缺省 100） |
| 组 `section` | 单段词 | 渲染落点节 id（缺省 = 「通用」节）；须指向节声明内的 id——gen 引用闸（cr-1757） |
| 字段 `key` | 点路径 ≥ 2 段 | 首段 = `config.json` 顶层可写域（如 `settings.fileSnapshots.maxBytes`） |
| 字段 `type` | `string` / `text` / `number` / `boolean` / `list` / `json` / `file` / `model` | 控件类型；`list` = 字符串数组（每行一项），`file` = 路径字符串；`model` = 模型池引用——值是 `name@model` 单键字符串（与 Agent 模型同一引用语法），控件是按连接分组的池模型下拉，选项由池域前端行向设置基座注册的选项源提供（settings 持插槽、llm-pool 持池知识，依赖方向 llm-pool → settings 不可反；池域行缺席退化为文本输入，cr-1987）；无 `password`（config.json 不落机密） |
| `enum` | 非空去重 `string[]` | 仅 `type: 'string'`——渲染下拉 |
| `enumLabels` | `{ 值: 文案 }` | 仅带 `enum` 的 `string` 字段——下拉选项显示文案（键 ⊆ `enum`、文案非空；未覆盖的候选回落裸值；cr-1686） |
| `min` / `max` / `step` | 有限数 | 仅 `type: 'number'` |
| `default` | 与类型自洽的值 | 键缺失时行实现的兜底值——**声明直接引用实现侧同一常量** |
| `effect` | `immediate`（缺省）/ `new-shell` / `restart` | 保存后的生效语义提示（行实现自持，声明只陈述） |
| `pattern` | 正则源串 | 非空值须匹配；空串语义由 `description` 陈述 |
| `placeholder` | 非空字符串 | 仅 `type: 'model'`：下拉「未设置」项的文案——陈述不配置时生效的是什么（如「会话模型（与对话同一路由）」）；Agent scope 的下拉首项是「继承」，不用此文案（cr-1987） |

节声明 `GlobalConfigSection`（cr-1757；声明模块可选导出 `globalConfigSections`）：

| 字段 | 取值 | 说明 |
|---|---|---|
| 节 `id` | 单段词 | = 组 `section` 引用键；既有域节沿用其选举键（如 ui-remote 的 `remote`） |
| 节 `label` / `description` / `order` | — | 左树叶词条 / 节头说明（壳画）/ 组内叶序（与域行叶同轴合并排序，缺省 100；组间先后归 `group`） |
| 节 `group` | `main` / `capability`（缺省）/ `system` | 左树分区（cr-1771）：常用区置顶、叶字重加粗；其余区以分隔线相接、不画区名。与域行叶 `meta.group` 同一词汇——分区归属由贡献方自述，壳只持块序与呈现 |

目录投影 = 组条目（组 + `owner` 声明包目录名——溯源锚）+ 节条目（节 + `owners` 声明包并集）。

### 3.2 声明面

- `package.json` `ac.globalConfig: { "module": "./src/global-config.ts" }`——发现面单源；模块导出 `globalConfig: GlobalConfigGroup[]` 与 / 或 `agentConfig: AgentConfigGroup[]`（§八；两者至少其一，聚合闸），可选导出 `globalConfigSections: GlobalConfigSection[]`（本包组所路由到的节）。缺省通用节的组无需节声明；目标节是既有域节（前端行已贡献叶）的**也须声明**且词条同词——节声明是摘掉域行后的兜底叶来源（声明组仍可达）；多包共享一节各自声明同一份（每包自足可独立摘除，聚合闸深相等防走散）。
- 模块纪律：只做 type 导入与引实现侧常量；被引模块须纯数据 / 纯库（构建期 gen 链直接 import，不得有装载副作用）。缺省值不写字面量。
- 读键一侧同引声明模块导出的键名常量（单源）：如 `ac-host-rows` 导出 `DEV_MODE_CONFIG_KEY`，`apps/host/boot.ts` 拉壳链引用。

### 3.3 聚合与投影（`packages/ac-rowset-core/src/global-config.ts`）

`aggregateGlobalConfig(repoRoot)` 扫 `packages/*/package.json` → 动态 import 声明模块 → 形状闸 → `{ groups, sections, units }`；`scripts/gen-row-catalog.mjs` 并入 `row-catalog.json` 顶层 `globalConfig` / `globalConfigSections` / `agentConfig`（`readCatalog` 透传；`build-bundle` 随行拷贝——运行时零扫描）。gen 即红的闸：

| 闸 | 判据 |
|---|---|
| 声明 | `ac.globalConfig` 白名单 `{ module }`；模块路径 = 包内 `./src/<file>.ts` |
| 形状 | 组 / 字段词汇白名单；`key` 点路径；`enum` 在 `string` 上；`enumLabels` 须带 `enum`、键 ⊆ `enum`、文案非空；数值约束在 `number` 上 |
| 缺省自洽 | `default` 与 `type` / `enum` / `min-max` / `pattern` 一致、JSON 可序列化 |
| 撞名 | 跨包组 `id`、字段 `key` 唯一 |
| 可写域 | 字段 `key` 首段 ∈ `ac.configDomains` 聚合集（「声明了却写不进去」是 cr-1168 同类缺口） |
| 节引用 | 组 `section` 必须指向节声明内的 id——两遍校验（节声明可住他包）；拼错 / 漏导出 = 该组面板不可达，构建期拦 |
| 节一致 | 同 id 节声明跨包 / 包内深相等（共享一节走散 = 两套叶） |
| 至少其一 | 声明模块须导出 `globalConfig` 或 `agentConfig` 至少其一（§八） |
| 单元撞名 | 跨包撞单元名 / 组内字段重名 |
| 形状分闸 | 字段词汇按形状分白名单：全局字段不得带 `agentDescription`、单元字段不得带 `key`（键位由聚合器合成） |

排序稳定：组 `order` 升序 → `owner` → `id`；节 `order` → `id`。新鲜度由 `ac-rowset-core/tests/base-docs.test.ts` 锁定（JSON 投影 == 现算聚合）。

### 3.4 读面与写面

| 面 | 口 | 说明 |
|---|---|---|
| 读目录 | `config/schema` → `{ groups, sections, units }` | 宿主 web-api 注册时读一次目录（静态投影）；旧档缺席 = 空数组 |
| 读现值 | `config/get` | 掩码后的全量 config |
| 写 | `config/set { key, value }` | 点路径单键写——只动声明的那个键 |
| 恢复缺省 | `config/delete { key }` | 删键后行实现回落自家兜底常量；变空的祖先对象随删清理（`config-face` `removeConfigKey`——路径建对象的逆操作，空单元对象会被「已启用单元」读面当成在场；顶层域保留） |

### 3.5 面板行为（声明驱动节 `DeclaredGroupsSection`——通用 / 目录派生节 / 域行节追加；字段行 `DeclaredConfigField`）

| 项 | 规格 |
|---|---|
| 数据 | 组件按 `props.section` 过滤 `config/schema` 的组 + `config/get` 并行加载（缺省 = 无 section 的组 → 通用）；目录 RPC 失败 = 错误态；零组 = 空态。面板壳 `useSettings` 同拉 schema 供左树叶合并与「当前节是否追加路由组」判据 |
| 组 / 行 | 多字段组画组标题（label + owner 徽章）；单字段组不画标题，组名与字段名不同时作前缀（「定时任务 · 时区」）；组名与所在节同名时不加（节头已是该词——「权限审批」节内不画「权限审批 · …」，cr-1757） |
| 控件 | 布尔 = 开关行（kit `.ui-switch` 配方）；其余 = kit `FieldRow` + `SettingField`（声明 → `FieldMeta` 映射；`file` 走文本输入）；绑定值走 `controlValueOf`——即时型绑现值（未设置回落声明缺省），文本型绑草稿 |
| 提交 | 布尔 / 枚举选择即写；文本类失焦提交（数值空 = 删键；格式闸不过 = toast + 回显现值；与现值相同 = 空操作） |
| 默认态 | 键在场 = 已设置（出现「恢复缺省」）；显式值 ≠ 声明缺省 = 非默认（左主色分栏条） |
| 反馈 | 保存 / 恢复缺省 → toast（带生效时机文案）；在途写期间控件禁用 |
| 落点 | 组按 `section` 路由（cr-1757）——三形态：无 section = 通用节（settings 行的 `settings:section` 席位条目，自带本组件；只留跨域项）；声明节无域行认领 = 目录派生叶、整节本组件；域行贡献了叶 = 域组件在上、本组件追加其后（如「远程设备」：设备管理面 + 远程链路组；壳传 class 收紧顶距）。左树叶 = `mergeSectionLeaves`（域行叶 ∪ 目录节叶：同 id 域行优先、order 同轴稳定）→ `groupSectionLeaves` 分块（cr-1771：常用 → 能力与行为 → 系统；order 只是组内序，未认领分区的叶落次级区）。全仓对账门 `packages/ac-client-ui-settings/tests/declared-field-write.test.ts`（写入单实现 / 既有域节不直连 `config/set` / 字段级无 `section` / 组 section 指向节目录 + 落点分布锁 / 「默认会话设置」节不消费声明目录） |

## 四、全仓全局配置点普查与分流（cr-1684）

### 已声明——声明节承载（通用 / 域节，组级路由 cr-1757）

| 键 | 读面 | 原 UI | 声明包 | 节 |
|---|---|---|---|---|
| `settings.devMode` | 宿主拉壳链（`apps/host/boot.ts` → 壳 env） | GeneralSection 写死 | ac-host-rows（宿主侧配置声明的包级落点） | 通用 |
| `settings.timers.timezone` | ac-host-rows timers（宿主） | 无 | ac-host-rows | 通用（区域设置性质——跨域，用户裁决） |
| `settings.permission-gate.onAsk` | ac-permission-gate（壳）设置链第三层——四档：allow / allow-full〔全权放行，cr-1688〕/ ask / deny | 无 | ac-permission-gate（cr-1690 曾路由到「默认会话设置」节，cr-1694 迁回通用节，cr-1757 迁「权限审批」节）。「默认会话设置」节另有「工具审批」**新会话初值**行（cr-1692：浏览器本地 `sessionDefaults`，首条消息写会话键 `approval`——非本契约键）；本项是链上全局兜底，对带 Agent 层覆盖（`agents/<id>/permission-gate.json`——cr-1759 起同值域四档）的模式 / Agent 被遮蔽 | 权限审批（目录派生叶） |

| `settings.fileSnapshots.maxBytes` / `maxAgeDays` | ac-file-snapshots（壳）/ ac-host-rows singles GC（宿主） | 无 | ac-file-snapshots | 文件（共享节：快照 / 版本链 / 采集源三组） |
| `settings.fileVersions.maxBytes` / `versioning` | ac-file-snapshots（壳） | 无 | ac-file-snapshots | 文件 |
| `source.fs.roots` / `cadence` | ac-source-core（宿主） | 无 | ac-source-core（与 ac-file-snapshots 各声明同一份「文件」节） | 文件 |
| `settings.archive.*`（上限 / 触发比例 / 保留比例 + 三机制桶） | ac-archive-core 解析单源（壳 / 宿主） | 无（Agent 级在 Agent 编辑器） | ac-archive-core | 记忆归档（目录派生叶） |
| `settings.inbound.enabled` / `inbound.reception.{agentId,timezone}` | ac-inbound-row（宿主） | 无（cr-2168 前 `reception` 是 `json` 整块——用户手写 JSON；cr-2169 起 `tools` / `workspace` 两键退役——由系统指定，不进声明面） | ac-inbound-row（同时补注册 `inbound` 可写域；两组：`inbound` 单字段无组头、`inbound-reception` 两字段带「判定职位」组头） | 入向通道（域行叶——ac-client-ui-inbound 在场时用其叶并追加两组；摘掉即目录派生叶） |
| `settings.mcp.enabled` / `file` | ac-mcp（壳） | 无（旧 MCP 设置 UI 已退场） | ac-mcp | MCP 服务器（目录派生叶） |
| `settings.remoteLink.relayUrl` / `tlsPin` | ac-remote-link（宿主） | 远程设备节内联编辑器（cr-1757 退役） | ac-remote-link | 远程设备（既有域节——ui-remote 叶在场，声明组追加其后；节声明 = 摘掉 ui-remote 后的兜底叶） |

### 专属节承载——不进声明面

`llmProviders` → 模型管理；`searchProviders` → 搜索引擎；`events.disabled` → 事件治理 RPC；池条目 `api_key` → 凭据库侧信道；`inbound.channels` → 入向通道节的通道清单编辑器（cr-2168：ac-client-ui-inbound——表单只管常用键，其余键经「高级」JSON 原样携带；整值写回的掩码由 config-face `preserveMasked` 原位换回现值——现值按点路径取，数组元素按 id 配对、删改重排不串；读面 `maskSecrets` 改后缀匹配，`credentials.clientSecret` 这类驼峰凭据键同样打码）。（`timer.tasks` → 全局定时已随全局定时任务退役，cr-1861。）

### per-Agent 设置单元——进声明面（cr-1760，取代 cr-1684「不进声明面」裁决）

同一单元键 `settings.<unit>.<name>` 在链上住三个层（Agent 差异层 `agents/<id>/<unit>.json` / 工作区层 `meta/workspaces.json` 条目 `settings.<unit>`〔cr-1803〕/ 全局默认层 `config.json settings.<unit>`）：owning 包在声明模块导出 `agentConfig: AgentConfigGroup[]`（§八），聚合器收进目录 `agentConfig` 并**派生**每组一份全局组——全局默认层有了声明驱动的编辑面（此前「插件与装配」抽屉是唯一编辑面，且写读载体分离——见 cr-1762）。已声明 11 单元（节落点按域各归，cr-1763 / cr-1764）：`shell-tools` / `run-code`（→「命令与执行」）/ `memory`（→「记忆归档」）/ `skill`（→「技能」）/ `group` / `subagent`（→「协作与委派」）/ `fs-tools`（→「文件」）/ `mcp`（→「MCP 服务器」）/ `permission-gate`（→「权限审批」）/ `browser`（→「浏览器」，cr-1798——连接模式 / 外接端点）/ `auto-title`（→「模型管理」，cr-1981——会话命名的模型 / 连接）。不进声明面（专属行承载）：`security`（沙箱允许路径——Agent 设置专属行 cr-1732）/ `persona`（人格文档分区承载 AGENTS.md；persona.json text/file 是装配内联兜底）。**退役**：`web-tools` per-Agent 键（UI 2026-09-03 退役，读取面 cr-1764 一并清——缺省源归「搜索引擎」池页，不复活）；`issue-tools` 单元与「ISSUE 反馈」节（cr-1794 随 issue 功能退役一并摘除；存量 `settings.issue-tools.*` 旧字段忽略不销毁）。注：`collab` 不是单元——是 `messaging-tools` 行的工具前缀，其 settings 键为 `group`。

### 未纳入（缺口或裁决）

| 项 | 处置 |
|---|---|
| `sap-adt` 顶层段（17 键引擎配置；缺省在 schemastery schema 内，非具名常量） | 域未注册可写、无 UI——后续按需声明（`json` 型整段或逐键）并注册 `ac.configDomains` |
| env 级开关（`AGENTCHAT_DATA_ROOT` / `ORPHAN_REAP` / `NO_BRANDED_EXE` / `MOCK_DELAY_MS` / `GITHUB_TOKEN` …） | 部署环境变量，不进面板 |
| 前端设备本地偏好（主题 / 日志级别 / 代码换行等 localStorage 项） | 设备 UI 状态，非实例配置；UI 行若要实例级持久化，可同样经本契约声明 `ui.*` 键（`ui` 域已由 ac-client-ui-settings 注册） |
| 遗留无读者域（顶层 `llm` / `ui` / `session`——在册可写、零读面） | 待清理裁决 |

## 五、与代码的映射点

| 文件 | 职责 |
|---|---|
| `packages/ac-extension-core/src/index.ts` | 契约：`GlobalConfigField` / `GlobalConfigGroup` / `GlobalConfigEntry` / `AgentConfigField` / `AgentConfigGroup` / `AgentConfigEntry`（§八） |
| `packages/ac-rowset-core/src/global-config.ts` | 声明解析 / 模块导入 / 形状与缺省自洽闸 / 聚合（含 `validateAgentConfigGroups` + 派生全局组）；单测 `tests/global-config.test.ts` |
| `packages/ac-rowset-core/src/rowset.ts`、`disk.ts` | `RowsetCatalog.globalConfig` 与读面透传 |
| `scripts/gen-row-catalog.mjs` | 投影并入 `globalConfig`（gen 即红） |
| `packages/ac-host-webui/src/web-api.ts` | `config/schema` RPC |
| `packages/*/src/global-config.ts` | 各 owning 包声明模块（§四清单） |
| `packages/ac-shell-rows/src/aux-model.ts` | 辅助功能模型引用纯解析（`resolveAuxModel`：工作区 > Agent > 全局 > run 路由模型，值按层整体采用）；单测 `tests/aux-model.test.ts`（§8.5） |
| `packages/ac-client-ui-settings/client/generalModel.ts` | 声明 → 控件映射 / 取值 / 默认态 / 提交类型闸（纯函数）；单测 `tests/general-model.test.ts` |
| `packages/ac-client-ui-settings/client/components/DeclaredGroupsSection.vue` | 声明驱动节：按 `props.section` 过滤目录组泛化渲染（通用 / 目录派生节 / 域行节追加三形态挂载） |
| `packages/ac-client-ui-settings/client/sectionTree.ts` | 左树叶派生：`deriveSectionLeaves`（域行叶）+ `mergeSectionLeaves`（∪ 目录节叶，同 id 域行优先、order 同轴）+ `groupSectionLeaves`（按分区 `group` 分块，cr-1771） |
| `packages/ac-client-ui-settings/client/components/SettingsPanel.vue` | 面板壳：叶合并 + 分块渲染（常用区字重加粗 / 区间分隔线，cr-1771）+ 节选举三形态（域行节 + 追加 / 目录派生节 / 插件页签） |
| `packages/ac-client-ui-settings/client/useSettings.ts` | 壳层 schema 状态（`schemaGroups` / `schemaSections`——叶合并与追加判据的数据源） |
| `packages/ac-client-ui-settings/client/components/DeclaredConfigField.vue` | 声明字段行（控件 / 提交 / 默认态 / 反馈） |
| `packages/ac-client-ui-settings/client/configWriter.ts` | 声明键单键写编排（串行化 + 回读现值 + 反馈） |
| `packages/ac-client-ui-settings/client/settingsApi.ts` | `getGlobalConfigSchema`（groups / sections / units）/ `setConfigKey` / `deleteConfigKey` |
| `packages/ac-client-ui-settings/client/components/DeclaredUnitFields.vue` | §八 草稿态声明渲染器（一个单元的字段行：三态 / 继承首项 / 恢复继承）——scope=agent / workspace 两个面板共用（cr-1803 自 ui-agents `AgentUnitFields` 下沉泛化） |
| `packages/ac-client-ui-settings/client/components/SettingsListFormLayout.vue` + `settingsListForm.css` + `settingsForm.css` | 「清单 + 表单」双栏节壳（cr-1803 UI 收口三：自 ui-agents `AgentSettingsHost` 抽出——开合 / 滚动面 / 清单列 / 选择条 / 空态 + 表单体语义样式〔表单头 / 分区 / 横幅 / 清单行 / 能力配置单元段〕单源；Agent 设置与工作区设置两节只传 items / activeId 与插槽〔行 / 表单体 / 域动作〕）。壳不贡献壳层 `meta.description`——`.sp-main` 是 block 滚动面，画了节头即节根 100% 溢出 |
| `packages/ac-client-ui-workspace/client/WorkspaceSettingsHost.vue` + `workspaceSettings.ts` | 设置「工作区设置」节宿主（套壳——取数 / 选中 / 草稿 diff → 按单元 PATCH / 守护）与草稿纯函数；对拍单测 `tests/workspace-settings.test.ts` |
| `packages/ac-client-ui-inbound/client/channelModel.ts` + `inboundApi.ts` + `InboundChannelsHost.vue` + `ChannelForm.vue` | 入向通道节的通道清单编辑器（cr-2168）：盘上原值 ↔ 表单草稿一对逆函数（未管理键原样携带；缺省不落键）+ rpc 读面（`inbound/channels` 运行态 / `config/get` 原值 / `agents/list` 名册）与整值写（`config/set inbound.channels`）；清单行画每条通道的运行态与未启原因 |
| `packages/ac-client-ui-agents/client/AgentPane.vue` | 「行配置」分区（折叠组 × 已装备行）+「工具审批」行按声明渲染 |
| `packages/ac-client-ui-agents/client/rosterApi.ts` | `getAgentConfig` 按单元名清单物化 `raw.units` + `unitsSaved` 快照；`saveAgentConfig` 的 units diff → `patch.settings` |
| `packages/ac-client-ui-agents/client/useAgentSettings.ts` | `loadMeta` 取 `schema.units` + 全局层 `settings`；`loadAgent` 传单元清单；保存携带快照 |

## 六、反模式与已知债

**反模式**（发现即改）：面板或视图写死键清单 / 键路径字面量（声明之外的第二份键名）；声明模块引入口模块或带装载副作用；缺省值写字面量而不引实现常量；声明未注册域的键（gen 即红）；手改 `row-catalog.json`；在共用件之外直连 `config/set` 渲染声明字段（含既有域节自画声明键编辑器）；组 `section` 指向未声明节 / 共享节多包声明走散（gen 即红）；**同键双手写**（单元字段派生组之外再手写 `globalConfig` 组——gen 即红）；Agent 面板组件直连 `agents/update-config` 写声明单元键（写口单实现 = `rosterApi`）；Agent 面板自持某单元的专属词面（审批词面退役先例）；给 `ExtensionMeta` 加回 `fields`（cr-1760 退役——字段声明住 `agentConfig`）；**同区内 order 撞值 / 跨区比大小**（cr-1771 起 order 只是组内序、组间先后归 `group`——不同区的叶撞值不再影响呈现；同区内仍一轴混排目录节与域行叶且无构建期检测：cr-1757 首轮 20–24 撞模型管理 20、cr-1764 inbound 20 撞 llmPools 20 均属此类。新节先认领分区，再避开同区已占用的 order）；**在壳内写节 id → 分区的映射**（分区随节声明 / 席位 `meta.group` 自述——壳持映射即「树叶壳内硬编码」还魂）。

**已知债**：第三方已装包不进仓库目录聚合（声明面随构建期聚合——经 installed 反向适配进目录留后续批）。（远程设备节内联编辑器已随 cr-1757 退役——配置面 = 声明组追加在本节，声明之外的键名字面量与校验正则清零。）未声明单元的基座抽屉编辑（行装载 config）仍按现值类型推断控件——那是装配轴的配置，不进本契约；若某行既要装配 config 又要 per-Agent 参数，应分别声明 `ac.rows[].configKeys`（装配键面）与 `agentConfig`（参数面）。

## 七、裁决记录

| 裁决 | 依据 |
|---|---|
| 契约住 ac-extension-core（不新包、不住 ac-config） | 行包均已 type-import 该包（`ExtensionMeta` 先例）——零新增依赖边；纯类型、零 cordis |
| 声明 = `package.json` 指向包内模块（非内联 JSON） | 缺省值须引用实现兜底常量——值进不了 JSON；config-chain（cr-1037）同款形态 |
| 构建期聚合进目录顶层（非运行时注册表扫描） | 声明者可在壳进程、面板在宿主；bundle 形态无 `packages/` 源可扫；与 `ac.rows` / `ac.configDomains`（cr-1199）同口径 |
| devMode 声明归 ac-host-rows | 读面 = 宿主拉壳链（`apps/host` 非包）；包级落点取宿主行装配表，`apps/host` 已依赖该包 |
| 单键点路径写（非整域读改写） | cr-1098 整域 replace 事故面；点路径写无读改写竞态 |
| 不并行开设插槽通道 | 现有配置点全部有 owning 包可声明，UI 行同样可声明（`ui` 域）——单实现抽象不预埋 |
| 补注册 `inbound` 可写域 | 读面在哪写面归谁注册（cr-1168 / cr-1199）；声明的键必须可写（gen 闸） |
| 字段 `section` 面板路由机制退役，实例级配置项一律渲染在「通用」节（cr-1698） | 机制零使用且带来混淆面：cr-1690 把权限审批缺省处置路由进默认会话设置节 → cr-1692 该节新增「工具审批」初值后两个审批项并列 → cr-1694 迁回通用节，路由机制自此无任何字段使用（用户裁决退役）。两种设置分置两节：实例级配置（服务端 `config.json`、对现有会话与无人会话生效）归通用节；新会话初值（浏览器本地、只对新会话生效）归默认会话设置节。契约字段 / 聚合闸 / 路由纯函数 / 回落分流 / 节内分块一并移除；要给某设置节加实例级配置项 = 在该节自有渲染里做，不走声明目录路由 |

| 实例级项不改成新会话初值，新会话初值另开一行（cr-1692） | 两种语义都要：实例级兜底约束现有会话与无人会话（链第三层）；新会话初值落会话键（链第一层——压过模式 / Agent 审批设置，委派子任务继承）。动机实测：实例级选全权放行后，默认预设等带 Agent 层 `onAsk=allow` 的模式仍按沙箱档放行——被更特异层遮蔽，用户所见「新会话非所选档位」 |
| 组级 `section` 路由到域节 + 节声明随组同居（cr-1757） | 通用节混杂记忆归档 / 文件快照 / 入向通道等域配置——只有开发者模式真正跨域（用户裁决拆分；时区按区域设置性质留通用）。与 cr-1698 退役的字段级路由不同：字段级把实例级项混进「默认会话设置」节（该节契约 = 只有新会话初值，故易混）；组级路由的目标是域节，无此混淆面。节是声明而非席位贡献：叶词条 / 叶序单源于 owning 包，摘掉域行后声明组仍可达（兜底叶）；共享节（文件）多包各声明同一份——每包自足可独立摘除，聚合闸深相等防走散；引用闸两遍（声明可住任意包） |
| per-Agent 单元字段进声明面：`agentConfig` 契约 + 派生全局组（cr-1760，取代「per-Agent 全局默认层不进声明面」） | 三套手工面各写一份字段形状：`ExtensionMeta.fields`（8 个包自述，运行时零消费——extension-catalog RPC 随 cr-1682 退场）/ `ac.rows[].configKeys`（只有键名，基座视图按现值类型推断控件——无标签 / 说明 / 枚举文案）/ 本契约手写组。用户裁决：Agent 设置要「既好看又好用」且不制造两种可配置项实现——正解是让 Agent 层复用同一份声明与同一个渲染器（换 scope），而非在面板再手写一套。同一单元键住两层是数据面早已统一的事实（两条写口 `agents/update-config` / `agents/assembly/update` 都落 `<unit>.json`），声明面跟上即可 |
| 派生全局组而非手写两份（cr-1760） | 全局默认层编辑面与 Agent 层字段声明必须同源——聚合器据 `agentConfig` 派生 `GlobalConfigEntry`（key = `settings.<unit>.<name>`，带 `unit` 标记）并入 `groups` 过同一道撞名 / 可写域 / 节引用闸；同键不得再手写 `globalConfig` 组（gen 即红 + 指路文案）。`mcp` / `permission-gate` 原手写组随之退役 |
| Agent scope 是草稿模型，不复用 DeclaredConfigField 的即写编排（cr-1760） | Agent 面板是「统一保存」（raw 草稿 → `saveAgent` 一次 patch），与全局设置的「单键即写 + 回读」模型不同。`DeclaredConfigField` 的写编排（`configWriter`：串行化 + 回读 + toast）对草稿态是错配——强行复用要在组件内分叉两套提交语义。取法：ui-agents 自持草稿态渲染器 `AgentUnitFields`（复用 ui-settings 的声明纯函数 `fieldMetaOf` 族 + `SettingField` 原子——视觉语言同源），写口仍单实现（`rosterApi.saveAgentConfig` 的 units diff）。写编排的「单实现」在两端各自成立：全局 = `DeclaredConfigField`，Agent = `rosterApi` |
| 声明模块引纯常量模块而非入口模块（cr-1760） | 声明模块被构建期 gen 链 import——入口模块（`index.ts`）顶层有 cordis 面值 import（`ac-agents` / `ac-sandbox-core` 等），拖入运行时依赖违反「被引模块须纯数据 / 纯库」。缺省常量下沉 `defaults.ts`（纯数据）供入口与声明模块同引——shell-tools / memory / run-code 三包 |
| 行为参数单元归「Agent 行为」节（cr-1760 评审 Q1）→ **按域各归**（cr-1763 用户裁决） | cr-1760 把五个单元归一个目录派生节，节名「Agent 行为」+ 节说明「此处是全局默认层」被用户读成「兜底项不该可改」——用户心智里「默认值」是设置链最后一级（会话级 → Agent 设置 → 全局设置 → 默认值），全局 / Agent 设置两级可改，默认值只在 placeholder 位展示。全局设置里这节**本就可改**（它是全局默认层，不是代码兜底），是节名与文案把「全局默认层」和「代码兜底值」两个概念搅在一起。修法：① 节按域各归（命令执行 / 程序化执行 → 「命令与执行」；记忆 → 并入「记忆归档」；技能 → 「技能」；ISSUE → 独立节），目录派生节退役；② 枚举 / 布尔控件此前无 placeholder，未设置时直接显示兜底值、用户分不清「兜底」还是「自设」——补「缺省」徽章（`isDefaultState`：键缺席且有声明缺省）；数字 / 文本已有「缺省 N」placeholder 不动 |
| 字段词汇按形状分白名单（cr-1760 评审 M2） | 一张表服务两种形状有洞：全局字段误写 `agentDescription` 会落进目录（只有派生路径剥它）；单元字段误写 `key` 被合成覆盖而非 fail-loud。`validateField(shape)` 各自白名单——错形键即红 |
| 保存后刷新单元 diff 基线（cr-1760 评审 H1） | Agent 面板保存不重拉配置；`unitsSaved` 若停在装载时快照，「删键保存 → 加回原值再保存」会被陈旧基线判为未改动而静默丢失。`saveAgentConfig` 按服务端 patch 语义回放已发补丁回传 `unitsAfter`，编排层据此刷新基线；快照 `structuredClone` 与草稿不共享引用 |
| 声明字段加 `agentDescription`（可选，cr-1760） | 同一字段在两个面板的措辞按 scope 分述（审批 onAsk：全局说明讲「对未单独配置的全体 Agent 生效」、Agent 说明讲「对本 Agent 的全部会话生效；委派子任务不继承」）——一份值域 + 两份说明，比两份声明少一个走散面。派生全局组剥除该键 |
| 基座视图对声明单元只读 + 行装载 config 正名（cr-1762） | cr-1682 基座视图的「配置 / 全局默认」钮写 `shell.patch.yml` 行条目 config（cordis options 基线），Agent 视图却按 `config.json settings.<unit>` 展示「继承」——写面与消费面载体分离，用户以为改了全局默认而消费方读不到。两个载体各有正当语义（装配 config vs 设置分层全局层），不能合并；修法 = 正名 + 分工：声明单元的参数配置归设置面板（cr-1760 两个 scope），基座对其只读；未声明单元保留行装载 config 编辑（装配轴唯一 UI 面）。不做「把钮改写 config.json」——那会让基座视图承担第二个设置面的职责 |
| 设置左树按分区分块，分区随节声明 / 席位 meta 自述（cr-1771） | cr-1757 后左树 17 叶单轴平铺：目录节挑了 13–22 段，首配必需的「模型管理」（order 20）落到第 11 位；Agent 设置 / 通用 order 同为 10，先后靠注册序。根因 = `order` 一个数兼管「主次」与「组内序」，且三个叶源（域行 / 目录节 / 插件页签）共用一条轴而无约定。分区进声明（`group`，缺省 capability）：常用区必须显式认领，新节不再挤占常用位；延续「树叶不在壳内硬编码」——壳只持块序与呈现。呈现不折叠、不画区名（用户裁决）：17 叶三块靠分隔线即可辨主次，可折叠组多一层交互与折叠态记忆，不值 |
| 辅助功能模型单元名取行 id `auto-title`，不立概念单元 `aux-models`（cr-1981） | Agent 面板「行配置」分区只列 `rows.includes(unit)` 的单元（未装备的行不跑，配置无意义）——仓库既有 10 单元名全部 = 行 id；概念单元在 Agent 层不可达，除非扩契约（组级 `rows` 消费行清单——单元 ↔ 行多对多）。单消费方不预埋（最少抽象）：审查行落地时按同形态立自己行的单元，解析器按单元原值取、与单元名无关 |
| 缺省不是常量的单元不设 `default`，缺省语义写进 `description`（cr-1981） | `default` 契约 = 行实现的兜底常量本体（面板据此画 placeholder「缺省 X」/ 非默认态 / 恢复缺省参照）；标题模型未配置时的回落是 run 路由模型——每会话不同，无常量可引。写哨兵串进 `default` 会让「显式值 = default」的非默认判定失真；文本字段无「缺省」徽章（枚举 / 布尔才有），用户从说明位读缺省语义 |
| 入向通道节三分：判定职位按键声明、通道清单归专属编辑器（cr-2168） | 判定职位是四个实例级标量键（一个职位一份、全部通道共用）——此前以 `json` 整块声明，用户在面板手写 `{"agentId":…}` 等于把配置文件搬进面板；拆成四个字段行即得控件 / 缺省徽章 / 单键写，零前端代码（`json` 型只配真正小而扁平、不值得拆键的对象）。通道清单是领域对象数组（每项约二十键、嵌套路由模板 / 看护、项数不定）——声明契约只有点路径标量键，表达不了「数组 of 对象」，按 §二「领域对象各有管理器」归专属编辑器（与 searchProviders 同一条 `config/set` 整值写路，域行不写声明键）。两处配套：① 写面整值回传的掩码经 config-face `preserveMasked` 原位换回现值（否则第三方适配器自定义凭据键在一次保存里静默丢失；数组元素按 id / name 配对，删改重排不串）；② 读面 `inbound/channels` 把「配了没起」的原因（已停用 / 职位不可用 / 总开关关 / 适配器未知或撤注册 / 凭据不可用）送到面板——此前只在日志，保存后「没反应」无从判断 |

## 八、per-Agent 单元字段声明（agentConfig，cr-1760）

### 8.1 契约词汇（`packages/ac-extension-core/src/index.ts`）

| 字段 | 取值 | 说明 |
|---|---|---|
| 组 `unit` | 单段词（字母 / 数字 / `_` / `-`） | 跨包唯一；= `AgentConfig.settings` 锚点（历史键不带 ac- 前缀，如 `shell-tools` / `mcp`）；点路径单元（`tool.web_search` 整体键取用）不在本面 |
| 组 `label` / `description` / `order` | — | Agent 面板折叠组头 / 说明 / 排序轴（升序，缺省 100） |
| 组 `section` | 单段词 | **派生全局组**的渲染落点节 id（缺省 = 通用节）；须指向节声明内的 id（gen 引用闸） |
| 字段 `name` | 单段词 | 单元内字段名（`settings.<unit>.<name>` 的末段）；组内唯一 |
| 字段其余 | 与 `GlobalConfigField` 同轴（`label` / `description` / `type` / `enum` / `enumLabels` / `min`-`max`-`step` / `default` / `effect` / `pattern`） | 字段约束复用同一道闸——键位合成 `settings.<unit>.<name>` 过 `validateField`，两个 scope 的字段形状不可能走散 |
| 字段 `agentDescription` | 字符串（可选） | Agent scope 面板的分述说明；缺省同 `description`；派生全局组剥除；workspace scope 不读（取 `description`，cr-1803） |

目录投影 = `AgentConfigEntry`（组 + `owner` 声明包目录名）。

### 8.2 声明面与聚合

- 声明模块（`package.json` `ac.globalConfig` 指向）可选导出 `agentConfig: AgentConfigGroup[]`——与 `globalConfig` / `globalConfigSections` 同居一个模块；两者至少其一（聚合闸）。模块纪律同 §3.2（只 type 导入 + 引纯常量——**不得引入口模块**）。
- `aggregateGlobalConfig`：每组 → ① 入册 `units`（排序 order → owner → unit）；② 派生一份 `GlobalConfigEntry`（`id = unit`、`unit` 标记、`label` / `description` / `order` / `section` 透传、字段 `key = settings.<unit>.<name>`、剥 `agentDescription`）并入 `groups`——与手写组同池过撞组 id / 撞字段键 / 可写域 / 节引用闸。
- 投影：`row-catalog.json` 顶层 `agentConfig`（gen 携带；`readCatalog` 透传；新鲜度锁 `base-docs.test.ts`）；`config/schema` RPC 增 `units` 段。

### 8.3 两个 scope 的渲染

| scope | 面板 | 渲染器 | 读 | 写 | 默认态 |
|---|---|---|---|---|---|
| global | 设置面板各节（派生组按 `section` 路由——命令执行 / 程序化执行归「命令与执行」、记忆归「记忆归档」、技能归「技能」、群聊契约 / 子 Agent 深度归「协作与委派」〔cr-1763 / cr-1764 按域各归，目录派生节退役〕；审批归「权限审批」、MCP 归「MCP 服务器」、fs-tools 归「文件」） | `DeclaredGroupsSection` → `DeclaredConfigField`（既有） | `config/get` | `config/set` / `config/delete` 单键即写 | 键在场 = 已设置；键缺席且有声明缺省 = 走兜底（枚举 / 布尔显示「缺省」徽章——数字 / 文本的 placeholder 已承载此语义） |
| workspace（cr-1803） | 设置「工作区设置」节（ui-workspace `WorkspaceSettingsHost`，`settings:section` order 11——Agent 设置之后）：左清单 = 已登记工作区，右表单 = 全部声明单元平铺段 | `DeclaredUnitFields` scope=workspace（同一渲染器——说明取 `description`、未设置 = 回落 Agent / 全局） | `GET /api/workspaces` 条目 `settings[unit]` → 草稿（`raw` 同款对象单元视图）；继承态说明读全局层现值 | 草稿 vs 落盘按单元 diff → `PATCH /api/workspaces/:id` `settings[unit]`（对象 = 单元整体替换 / null = 删单元——与 Agent 单元文件同款语义） | 键在草稿 = 本工作区覆盖（左条 + 删除覆盖钮）；不在 = 回落 Agent 设置 / 全局 |
| agent | Agent 设置「行配置」分区（已装备行的单元折叠组）+「默认会话设置 → 工具审批」行（`permission-gate` 单元单列） | `DeclaredUnitFields` scope=agent（cr-1803 自 ui-agents `AgentUnitFields` 下沉 ui-settings 泛化——agent / workspace 两个 scope 共用一份；草稿态——复用 ui-settings 声明纯函数 + `SettingField`） | `agents/get-config` 的 `settings[unit]` → `raw.units[unit]`（`rosterApi.getAgentConfig` 按单元名清单物化；缺席 / 非对象不落键 = 继承态） | 草稿 → `saveAgentConfig` 对 `unitsSaved` 快照逐单元 diff → `agents/update-config` `patch.settings[unit]`（字段级 null = 删键 → 回落全局层 / 行缺省；整单元删空 = 单元级 null 删单元文件，cr-1729） | 键在草稿 = 覆盖（左条 + 恢复继承钮）；不在草稿 = 继承——说明位读出「继承全局：X」/「缺省：X」 |

- 行配置分区只列**已装备行**的单元（`rows` 含 `unit`——未装备的行不跑，配置无意义）；折叠组头 = 行名 + 单元 id + 「覆盖 N」徽章 / 「继承全局」。
- 枚举下拉在 Agent scope 多一个「继承」首项（选它 = 从草稿删键）；审批行的继承首项文案 = 「跟随全局设置」+ 说明位读出全局层当前值。
- 全局层现值经 `useAgentSettings.loadMeta` 的 `getGlobalConfig` 取 `settings`（继承态说明读出）。

### 8.4 退役与迁移

| 退役 | 去向 |
|---|---|
| `ExtensionMeta.fields`（8 个包） | 5 个迁声明模块 `agentConfig`（shell-tools / memory / skill / run-code / mcp；issue-tools 已随 cr-1794 退役）；2 个死声明删除（persona：`text`/`file` 由人格文档分区承载、`enabled` 无读者；file-snapshots：`maxBytes` 是实例级键非 per-Agent 单元——已在 `globalConfig`） |
| `ac-permission-gate` / `ac-mcp` 手写 `globalConfig` 组 | 改 `agentConfig` 驱动——派生组承载全局层（同键不双手写） |
| `agentVocab` 的 `AGENT_APPROVALS` / `approvalSelectOptions` / `agentApprovalOf` / `approvalVocabOf` / `APPROVAL_FOLLOW` | 审批词面住 `ac-permission-gate/src/global-config.ts` 的 `agentConfig`（值词 / 文案 / 说明一份） |
| `rosterApi` 的 `raw.approval` 专属映射 | 通用 `raw.units` 通道 |
| 基座视图（`AgentBaseView` / `RowDrawer`）的内联 config 编辑按现值推断控件 | cr-1762：声明单元在基座三处（Shell / Agent 视图 + 抽屉）只读（指路设置面板）；Agent 视图内联编辑只认 `configKeys` 声明（不再按两层现值并集推断）；`shell.patch.yml` 行条目 config 正名「行装载 config」（此前错叫「全局默认」——写读分离事故根因） |
| `settings.fileVersions.versioning`（陈旧写档位全局层旧键，cr-1764） | 分叉形态：Agent 层读 `settings['fs-tools'].versioning`、全局层却住 `fileVersions` 组——同一参数两个键名违背「同一单元键住两层」。统一为 `fs-tools` 单元派生组（声明跟随名字锚住 ac-fs-tools，缺省常量本地声明——伴生装配不入 deps，与 ac-file-snapshots 兜底常量的相等由源码对账锁把守）；消费方 `applySettings` 新键优先、旧键兼容读取一个版本期；`maxBytes` 留 `fileVersions`（它是版本链存储参数，非 fs-tools 行为参数） |
| web-tools per-Agent `settings['web-tools']` 读取面（cr-1764） | UI 2026-09-03 已退役（缺省源归全局「搜索引擎」池页）但读取面留着——cr-1764 用户裁决不复活进声明面：`WebToolsSettings` 形状接口 + web_search / web_fetch 两处 `settingsOf(…, 'web-tools')` 一并删除，存量键静默忽略；缺省链收敛为 args → 池条目 → 行配置 → 内置缺省 |

### 8.5 示例：缺省不是常量的单元（`auto-title`，cr-1981）

会话命名（auto-title 行）用什么模型起标题——此前恒用 run 的路由模型（主模型干 24 字的活）。声明住 `packages/ac-shell-rows/src/global-config.ts`：

| 要点 | 做法 |
|---|---|
| 单元 = 行 id `auto-title` | §8.3 行配置分区按已装备行筛单元——未装备 auto-title 行的 Agent 不跑该行、配置无意义，面板自然不列；不立概念单元 `aux-models`（裁决见 §七） |
| 字段 `model` / `provider`（两个 `string`） | 无模型选择类控件（候选 = 模型管理的池条目，运行时数据、构建期声明不可知）。值是二元组，消费方按层整体采用——`resolveAuxModel`：工作区 > Agent > 全局 > run 路由模型；仅填 provider 不算配置；provider 不跨层继承（它限定的是自己那层登记的 model） |
| 缺省 = 「回落会话模型」写进 `description`，不设 `default` | 回落值每会话不同，无实现常量可引；placeholder 由 `default` 派生、文本字段无「缺省」徽章——缺省语义只能由说明位承载（裁决见 §七） |
| 派生组归「模型管理」节（`section: 'llmPools'`，节声明随组同居） | 用户按「哪个模型干什么」找配置——模型域节比通用节可发现；词条 / 分区 / 叶序同 ui-llm-pool 席位条目（域行在场时席位优先，节声明是摘掉域行后的兜底叶） |
| 未知模型 fail-soft | 配置了的模型连接池解析不到 provider（未登记 / 连接已删）→ 消费方 `auto-title.ts` `titleModel` 经 `llm.resolveProvider` 现判 → stderr warn + 回落会话模型（标题是装饰性面，host-shell-decisions D13 判据 ⑤） |

扩展位（cr-1981 记档）：tool 调用安全审查行落地时，审查模型按同形态立该行自己的单元字段（`auxModelOf` / `resolveAuxModel` 按单元原值取，与单元名无关）；整理轮（session_digest）不换模型——它是带工具的完整 run，牵动 frozen prefix / settingsFingerprint，另议。
