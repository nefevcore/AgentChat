# 全局配置声明契约（global-config-declaration）

> 性质：域深设计——实例级全局配置键的元数据单源（owning 包自述）、构建期聚合投影，与设置「通用」节的声明驱动渲染；附全仓全局配置点普查与分流裁决。
> 状态：现行 · cr-1684 2026-12-10；cr-1686 2026-12-10 增 `enumLabels` 候选文案、下拉绑现值；cr-1688 2026-12-10 `settings.permission-gate.onAsk` 开放 `allow-full`；cr-1690 2026-12-10 字段 `section` 面板路由——权限审批缺省处置迁入「默认会话设置」节；cr-1692 2026-12-10 同节并列「工具审批」新会话初值行（会话键，非本契约——分界见 §四 / §七）；cr-1694 2026-12-10 权限审批缺省处置迁回「通用」节；cr-1698 2026-12-10 字段 `section` 面板路由机制整体退役——实例级配置项一律渲染在「通用」节
> 读者：要新增或修改 `config.json` 实例级配置键的行包作者；要给「通用」面板加配置点的人。

## 一、设计目标

| 项 | 内容 |
|---|---|
| 根因 | 全局配置键的元数据（键路径 / 标签 / 类型 / 缺省 / 生效时机）无源：UI 各处写死（cr-1097 GeneralSection 的 devMode），或按键面并集 + 现值推断控件（cr-1682）；键改名的 CR 会静默打断面板。声明者可在壳进程、面板在宿主——运行时注册表扫描跨进程不可达（extension-catalog RPC 随 cr-1682 退场即此因） |
| 目标 | 一个契约（`GlobalConfigGroup` / `GlobalConfigField`，住 ac-extension-core）+ 一个声明面（`package.json` `ac.globalConfig` 指向包内声明模块）+ 一个聚合器（ac-rowset-core `aggregateGlobalConfig` → `row-catalog.json` 顶层 `globalConfig`）+ 一个读面（`config/schema` RPC）+ 一个泛化渲染（「通用」节声明驱动聚合 + 字段行 `DeclaredConfigField`，零键清单） |
| 归位 | 契约 = 纯类型（行包 type-import）；聚合 = 行集目录纯库（与 `ac.rows` / `ac.configDomains` 聚合同居）；读面 = 宿主 web RPC；渲染 = settings 前端行（设置域 owning）。「读面在哪，声明就归谁」——新增配置点不改面板 |

## 二、与相邻配置面的分界

| 面 | 载体 | 声明 / 编辑面 | 说明 |
|---|---|---|---|
| 行内 config | `agent.patch.yml` / `<proc>.patch.yml` 条目 `config` | `ac.rows[].configKeys`（键面校验）+ 插件与装配的详情·配置抽屉 | 行实例的装载配置 |
| per-Agent 设置单元 | `agents/<id>/<unit>.json` + `config.json` `settings.<unit>`（全局默认层） | `ExtensionMeta.fields` 自述 / `settingsOf` 合成 / 插件与装配·Agent 基座（[settings-layers.md](settings-layers.md)） | 随 Agent 变化 |
| **实例级全局配置键** | `config.json` 点路径 | **本契约** → 设置「通用」节 | 不随 Agent / 行实例变化 |
| 领域对象 | `llmProviders` / `searchProviders` / `timer.tasks` / `events.disabled` / 凭据 | 专属节：模型管理 / 搜索引擎 / 全局定时 / 事件治理 RPC / 凭据库侧信道 | 各有管理器，不按键声明 |

## 三、终态规格

### 3.1 契约词汇（`packages/ac-extension-core/src/index.ts`）

| 字段 | 取值 | 说明 |
|---|---|---|
| 组 `id` | 单段词（字母 / 数字 / `_` / `-`） | 跨包唯一；惯例 = 设置单元名 |
| 组 `label` / `description` / `order` | — | 面板组标题 / 说明 / 排序轴（升序，缺省 100） |
| 字段 `key` | 点路径 ≥ 2 段 | 首段 = `config.json` 顶层可写域（如 `settings.fileSnapshots.maxBytes`） |
| 字段 `type` | `string` / `text` / `number` / `boolean` / `list` / `json` / `file` | 控件类型；`list` = 字符串数组（每行一项），`file` = 路径字符串；无 `password`（config.json 不落机密） |
| `enum` | 非空去重 `string[]` | 仅 `type: 'string'`——渲染下拉 |
| `enumLabels` | `{ 值: 文案 }` | 仅带 `enum` 的 `string` 字段——下拉选项显示文案（键 ⊆ `enum`、文案非空；未覆盖的候选回落裸值；cr-1686） |
| `min` / `max` / `step` | 有限数 | 仅 `type: 'number'` |
| `default` | 与类型自洽的值 | 键缺失时行实现的兜底值——**声明直接引用实现侧同一常量** |
| `effect` | `immediate`（缺省）/ `new-shell` / `restart` | 保存后的生效语义提示（行实现自持，声明只陈述） |
| `pattern` | 正则源串 | 非空值须匹配；空串语义由 `description` 陈述 |

目录投影条目 = 组 + `owner`（声明包目录名——溯源锚）。

### 3.2 声明面

- `package.json` `ac.globalConfig: { "module": "./src/global-config.ts" }`——发现面单源；模块须导出 `globalConfig: GlobalConfigGroup[]`。
- 模块纪律：只做 type 导入与引实现侧常量；被引模块须纯数据 / 纯库（构建期 gen 链直接 import，不得有装载副作用）。缺省值不写字面量。
- 读键一侧同引声明模块导出的键名常量（单源）：如 `ac-host-rows` 导出 `DEV_MODE_CONFIG_KEY`，`apps/host/boot.ts` 拉壳链引用。

### 3.3 聚合与投影（`packages/ac-rowset-core/src/global-config.ts`）

`aggregateGlobalConfig(repoRoot)` 扫 `packages/*/package.json` → 动态 import 声明模块 → 形状闸 → 目录条目；`scripts/gen-row-catalog.mjs` 并入 `row-catalog.json` 顶层 `globalConfig`（`readCatalog` 透传；`build-bundle` 随行拷贝——运行时零扫描）。gen 即红的闸：

| 闸 | 判据 |
|---|---|
| 声明 | `ac.globalConfig` 白名单 `{ module }`；模块路径 = 包内 `./src/<file>.ts` |
| 形状 | 组 / 字段词汇白名单；`key` 点路径；`enum` 在 `string` 上；`enumLabels` 须带 `enum`、键 ⊆ `enum`、文案非空；数值约束在 `number` 上 |
| 缺省自洽 | `default` 与 `type` / `enum` / `min-max` / `pattern` 一致、JSON 可序列化 |
| 撞名 | 跨包组 `id`、字段 `key` 唯一 |
| 可写域 | 字段 `key` 首段 ∈ `ac.configDomains` 聚合集（「声明了却写不进去」是 cr-1168 同类缺口） |

排序稳定：`order` 升序 → `owner` → `id`。新鲜度由 `ac-rowset-core/tests/base-docs.test.ts` 锁定（JSON 投影 == 现算聚合）。

### 3.4 读面与写面

| 面 | 口 | 说明 |
|---|---|---|
| 读目录 | `config/schema` → `{ groups }` | 宿主 web-api 注册时读一次目录（静态投影）；旧档缺席 = 空数组 |
| 读现值 | `config/get` | 掩码后的全量 config |
| 写 | `config/set { key, value }` | 点路径单键写——只动声明的那个键 |
| 恢复缺省 | `config/delete { key }` | 删键后行实现回落自家兜底常量；变空的祖先对象随删清理（`config-face` `removeConfigKey`——路径建对象的逆操作，空单元对象会被「已启用单元」读面当成在场；顶层域保留） |

### 3.5 面板行为（「通用」节 `GeneralSection`——声明驱动聚合；字段行 `DeclaredConfigField`）

| 项 | 规格 |
|---|---|
| 数据 | `config/schema` + `config/get` 并行加载；目录 RPC 失败 = 错误态；零组 = 空态 |
| 组 / 行 | 多字段组画组标题（label + owner 徽章）；单字段组不画标题，组名与字段名不同时作前缀（「定时任务 · 时区」） |
| 控件 | 布尔 = 开关行（kit `.ui-switch` 配方）；其余 = kit `FieldRow` + `SettingField`（声明 → `FieldMeta` 映射；`file` 走文本输入）；绑定值走 `controlValueOf`——即时型绑现值（未设置回落声明缺省），文本型绑草稿 |
| 提交 | 布尔 / 枚举选择即写；文本类失焦提交（数值空 = 删键；格式闸不过 = toast + 回显现值；与现值相同 = 空操作） |
| 默认态 | 键在场 = 已设置（出现「恢复缺省」）；显式值 ≠ 声明缺省 = 非默认（左主色分栏条） |
| 反馈 | 保存 / 恢复缺省 → toast（带生效时机文案）；在途写期间控件禁用 |
| 落点 | 实例级配置项一律在本节渲染（声明目录全量直出）；全仓对账门 `packages/ac-client-ui-settings/tests/declared-field-write.test.ts`（写入单实现 / 目录无 `section` / 「默认会话设置」节不消费声明目录） |

## 四、全仓全局配置点普查与分流（cr-1684）

### 已声明——「通用」面板承载

| 键 | 读面 | 原 UI | 声明包 |
|---|---|---|---|
| `settings.devMode` | 宿主拉壳链（`apps/host/boot.ts` → 壳 env） | GeneralSection 写死 | ac-host-rows（宿主侧配置声明的包级落点） |
| `settings.permission-gate.onAsk` | ac-permission-gate（壳）设置链第三层——四档：allow / allow-full〔全权放行，cr-1688〕/ ask / deny | 无 | ac-permission-gate（cr-1690 曾路由到「默认会话设置」节，cr-1694 迁回通用节）。「默认会话设置」节另有「工具审批」**新会话初值**行（cr-1692：浏览器本地 `sessionDefaults`，首条消息写会话键 `approval`——非本契约键）；本项是链上全局兜底，对带 Agent 层覆盖（`agents/<id>/permission-gate.json`）的模式 / Agent 被遮蔽 |
| `settings.fileSnapshots.maxBytes` / `maxAgeDays` | ac-file-snapshots（壳）/ ac-host-rows singles GC（宿主） | 无 | ac-file-snapshots |
| `settings.fileVersions.maxBytes` / `versioning` | ac-file-snapshots（壳） | 无 | ac-file-snapshots |
| `settings.remoteLink.relayUrl` / `tlsPin` | ac-remote-link（宿主） | 远程设备节内联编辑器 | ac-remote-link |
| `settings.timers.timezone` | ac-host-rows timers（宿主） | 无 | ac-host-rows |
| `settings.archive.*`（上限 / 触发比例 / 保留比例 + 三机制桶） | ac-archive-core 解析单源（壳 / 宿主） | 无（Agent 级在 Agent 编辑器） | ac-archive-core |
| `source.fs.roots` / `cadence` | ac-source-core（宿主） | 无 | ac-source-core |
| `settings.inbound.enabled` / `inbound.channels` | ac-inbound-row（宿主） | 无 | ac-inbound-row（同时补注册 `inbound` 可写域） |
| `settings.mcp.enabled` / `file` | ac-mcp（壳） | 无（旧 MCP 设置 UI 已退场） | ac-mcp |

### 专属节承载——不进声明面

`llmProviders` → 模型管理；`searchProviders` → 搜索引擎；`timer.tasks` → 全局定时；`events.disabled` → 事件治理 RPC；池条目 `api_key` → 凭据库侧信道。

### per-Agent 设置单元的全局默认层——不进声明面

`shell-tools` / `memory` / `skill` / `web-tools` / `group` / `subagent` / `security` / `fs-tools` / `persona` / `collab` 等的 `config.json settings.<unit>`：编辑面 = 插件与装配（全局默认 config 芯片 / 详情·配置抽屉），语义归 [settings-layers.md](settings-layers.md)。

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
| `packages/ac-extension-core/src/index.ts` | 契约：`GlobalConfigField` / `GlobalConfigGroup` / `GlobalConfigEntry` |
| `packages/ac-rowset-core/src/global-config.ts` | 声明解析 / 模块导入 / 形状与缺省自洽闸 / 聚合；单测 `tests/global-config.test.ts` |
| `packages/ac-rowset-core/src/rowset.ts`、`disk.ts` | `RowsetCatalog.globalConfig` 与读面透传 |
| `scripts/gen-row-catalog.mjs` | 投影并入 `globalConfig`（gen 即红） |
| `packages/ac-host-webui/src/web-api.ts` | `config/schema` RPC |
| `packages/*/src/global-config.ts` | 各 owning 包声明模块（§四清单） |
| `packages/ac-client-ui-settings/client/generalModel.ts` | 声明 → 控件映射 / 取值 / 默认态 / 提交类型闸（纯函数）；单测 `tests/general-model.test.ts` |
| `packages/ac-client-ui-settings/client/components/GeneralSection.vue` | 通用节：声明驱动聚合渲染（目录全量） |
| `packages/ac-client-ui-settings/client/components/DeclaredConfigField.vue` | 声明字段行（控件 / 提交 / 默认态 / 反馈） |
| `packages/ac-client-ui-settings/client/configWriter.ts` | 声明键单键写编排（串行化 + 回读现值 + 反馈） |
| `packages/ac-client-ui-settings/client/settingsApi.ts` | `getGlobalConfigSchema` / `setConfigKey` / `deleteConfigKey` |

## 六、反模式与已知债

**反模式**（发现即改）：面板或视图写死键清单 / 键路径字面量（声明之外的第二份键名）；声明模块引入口模块或带装载副作用；缺省值写字面量而不引实现常量；声明未注册域的键（gen 即红）；手改 `row-catalog.json`；在共用件之外直连 `config/set` 渲染声明字段。

**已知债**：远程设备节内联编辑器（`RemoteDevices.vue`）仍持 `relayUrl` / `tlsPin` 字面量与校验正则——声明已含 `pattern`，后续可改读 `config/schema`；第三方已装包不进仓库目录聚合（声明面随构建期聚合——经 installed 反向适配进目录留后续批）。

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
