# 设置分层解析（settings-layers）

> 性质：域深设计——「会话 → 工作区 → Agent → 全局 → 缺省」设置取值链的分层模型、解析词汇与读取器契约；消费方只写候选与缺省，取数与归因归单源。
> 状态：现行 · cr-1561 2026-12-03 · cr-1586 2026-12-04（读取器 Agent 层契约面收窄为 `ctx.agents.get`——宿主 `AgentsEditService` 无 `settingsOf`，首条 QQ 消息掀翻宿主；宿主 agents 行补 `get`）· cr-1688 2026-12-10（`chain` 增 `normalize` 逐层归一——全局层 onAsk 开放 allow-full 后，同一单元键的 Agent / 全局两层值域分叉）· cr-1759 2026-12-15（`normalize` 收成单函数——Agent 层并入四档后各层值域分叉消解，唯一消费方两层同一归一）· cr-1803 2026-12-17（增**工作区层**：会话 → 工作区 → Agent → 全局 → 缺省——会话挂载工作区的登记条目内嵌 `settings`，经 `ctx.workspace.conversationSettings(cid)` 软取；`chain` 增 W 候选、`unit` 三层合成、新增 `workspaceUnit`；`unit` 无 agentId 改按在场层合成）· cr-1811 2026-12-17（`settingsOf` 口接工作区层：agents 面 `settingsOf(id, unit, conversationId)` 第三参——壳垫片 / 主线服务同序合成，W 取法收 `workspaceSettingsOf` 单源；10 处单层消费点穿会话键）· cr-1812 2026-12-17（普查补漏三处：file-snapshots 档位〔`VersionCall` 自带会话键〕/ subagent 深度 / browser 连接模式〔进程级资源按冷启动会话取〕）· cr-1981 2026-12-24（消费点 `ac-shell-rows/src/auto-title.ts` `titleModel`：三层原值 `workspaceUnit` / `agentUnit` / `globalUnit`——值是 model + provider 二元组，按层整体采用不走 `chain`）
> 读者：要读任何一层设置（approval / timezone / archive 预算 / 行单元配置…）的消费方作者；新增设置键或新设置消费点前读。

## 一、设计目标

| 项 | 内容 |
|---|---|
| 根因 | 四层链在 ~20 个包各写一份（`ctx.get` 软取样板 + 首见判定 + 回落缺省 + 归因文案），全局层读取口三次走散：cr-1202（timers-row 死键 `agents.settings`）、cr-1203（workspace-files 同款）、cr-1290（壳垫片 `settingsOf` 无全局层——消费方各自绕读） |
| 目标 | 一个词汇（层 / 候选 / 命中）+ 一个解析口（`pickLayered`）+ 一个读取器（`settingLayers`）；层名全仓同形——veto 归因文案单源 |
| 归位 | 纯库（`packages/ac-agents-core/src/settings-layers.ts`，零 cordis 依赖）——R0b 三问：无独立消费方、无独立装载意义 → 不立服务行；宿主服务与壳垫片同一份代码 |

## 二、分层模型

| 层 | 载体 | 读取面 | 进入链的条件 |
|---|---|---|---|
| 会话 | `meta/conv-settings/<cid>.json`（conv-settings 域；**扁平字符串键，与单元键不同名**——approval ↔ permission-gate.onAsk） | `convSettings.effective(cid)`（无人桶恒 `{}`，cr-1083） | 有会话键且给了 `sessionKey` |
| 会话快照 | `sessions/<uuid>/session.json` 的 approval（子任务 / 入向任务会话固化发起会话意愿，cr-1393 / cr-1495） | `conversation.readSessionSnapshot(uuid)`——消费方软取（仅 approval 一键、按 `origin` 分流、subagent 臂未设即终局 ask——不入读取器） | `origin` ∈ {subagent, inbound} |
| 工作区层（cr-1803） | `meta/workspaces.json` 登记条目 `settings.<unit>`（与 `AgentConfig.settings` 同形；会话挂载 = `meta/sessions/<cid>.json` 的 `workspaceId`） | `ctx.workspace.conversationSettings(cid)`（壳 `WorkspaceShim` / 宿主 `workspace` 薄面行同形——cid → wsId → 条目，解析单源 `ac-ledger` `conversationWorkspaceOf`）；agents 面 `ctx.agents.settingsOf(id, unit, cid)` 同层取（cr-1811） | 会话挂载了工作区且条目有该单元（未挂载 / 未登记 / 服务缺席 = 该层空） |
| Agent 差异层 | `agents/<id>/<unit>.json` 单元文件 | `ctx.agents.get(id).settings[unit]`（宿主 `AgentsEditService.get` / 壳 `AgentsShim.get` 同形——agents 面唯一要求，cr-1586） | 有 `agentId`（无身份 / 未知 id = 无 Agent 层） |
| 全局层 | `config.json` 顶层 `settings` 域 | `ctx.config.get('settings')` | 恒在（config 行缺席 = 该层空） |
| 缺省 | 行 options / 行内常量 | 消费方自持 | —— |

## 三、三类合成语义

| 语义 | 口 | 适用 |
|---|---|---|
| 单元原值整体首见（二元组） | `pickLayered(reader.chain(unit, 'model', …), accept = model 非空)`——取首个合法候选所在层的**整份原值**（model + provider 一起），不跨层拼接 | `auto-title` 标题模型 / 连接（cr-1981）：provider 限定它那层登记的 model，Agent 层只填 model 不继承全局 provider；全缺回落调用方传入的 run 路由模型（缺省非常量）。下一个二元组消费方（审查行）照此，不按字段拼 |
| 标量键首见合法值 | `pickLayered(reader.chain(unit, key, { sessionKey }), accept?, 缺省, 缺省层名?)` | approval.onAsk / timezone / archive 档键 / inbound.enabled——非法值跳层继续向下（cr-1091 落盘即真相，垃圾值天然回落） |
| 单元对象合成 | `reader.unit(unit)` 或 agents 面 `ctx.agents.settingsOf(id, unit, conversationId)`（壳 `AgentsShim` / 主线 `AgentsService`，cr-1811）——两者同序：全局层打底 → 工作区层覆盖 → Agent 层覆盖（deepMerge；读取器各层原值自取不经服务口，服务口 W 取法同源 `workspaceSettingsOf`） | 行单元配置（shell-tools / memory / skill / mcp…）——逐字段校验回落缺省由消费方自持 |

`pickLayered` 规则：按特异性自外向内取首个 `accept` 非 undefined 的候选；`accept` 缺省 = 非 undefined 即合法（0 / false / '' 是合法值，不按 falsy 判）；全不命中回落缺省并归因到缺省层名。**各层值域不同时，归一放候选构造处，不放 accept**——否则归一需要知道层，又回到手写链。候选归一经 `chain` 的 `normalize`（cr-1688 曾按层分给；cr-1759 Agent 层并入四档后分叉消解，收成单函数对链上每个候选同款应用）：归一函数只看值、返回 undefined 即跳层，层名仍由读取器单源产出。

## 四、读取器契约（`settingLayers(env, scope)`）

`SettingEnv` = cordis `Context.get` 同形（`get(name, strict?)`）——宿主 / 壳通用，零 cordis 依赖；`scope = { agentId?, conversationId? }`。全部服务软取（`strict=false`）：任一服务缺席 = 该层空、链继续向下（最小单测树与宿主直调面同降级）。每次调用现取不缓存——配置轴 = 文件 / config 服务，与 `settingsOf` 直读同源。

| 方法 | 返回 | 缺席降级 |
|---|---|---|
| `workspaceUnit(unit)` | 工作区层单元原值（归因需要分层时用；cr-1803） | 未挂载 / 未登记 / 无单元 / 面无该方法 → undefined |
| `session()` | conv-settings 决策面（effective） | 无会话键 / 服务缺席 → `{}` |
| `agentUnit(unit)` | Agent 差异层原值（归因需要分层时用） | 无 agentId / 单元缺席 → undefined |
| `globalUnit(unit)` | 全局层单元原值 | config 缺席 / settings 非对象 → undefined |
| `globalPath(path)` | 全局层点路径值（与 `ConfigService.get` 点路径同语义，中途非对象 → undefined） | 同上 |
| `unit(unit)` | 合成单元（纯函数 `settingsOf` / `deepMerge`：全局层打底 → 工作区层覆盖 → Agent 层覆盖，cr-1803 起按**在场层**合成）；非对象单元值 → undefined（对象守卫内置） | 各层缺席即跳过；agents 面缺席 / 未知 id → 不取 Agent 层 |
| `chain(unit, key, { sessionKey?, normalize? })` | 标准候选序列（层名同形；`normalize` 对链上每个候选同款应用——未传 = 原值透传）：会话键 > 工作区 > Agent > 全局 | 各层空即候选值 undefined（候选恒在位——层名稳定） |

`recordOf(v)`：对象守卫词汇（普通对象原样，其余 → undefined）——消费方持原值层（`agentUnit` / `globalUnit`）时用。

层名（归因文案单源）：

| 层 | 文案 |
|---|---|
| 会话 | `会话键 <sessionKey>（<cid>）` |
| 工作区 | `工作区设置（<cid> 挂载工作区 settings.<unit>.<key>）` |
| Agent | `Agent 设置（agents/<agentId>/<unit>.json）` |
| 全局 | `全局 config（config.json settings.<unit>.<key>）` |
| 缺省 | `缺省`（可自述来源：`'缺省（四层均未配置）'` / `'行缺省'`） |

## 五、与代码的映射点

| 文件 | 职责 |
|---|---|
| `packages/ac-agents-core/src/settings-layers.ts` | 词汇 + `pickLayered` + `settingLayers` + `recordOf`；单测 `tests/settings-layers.test.ts` |
| `packages/ac-core-utils/src/workspaces.ts` | 工作区登记表读写面（cr-583）；cr-1803 条目 `settings` 字段 + `updateWorkspace` 按单元 patch（对象 = 替换 / null = 删）+ `workspaceOf` / `workspaceUnitOf` / `workspaceSettingsOf` 读口；单测 `tests/workspaces.test.ts` |
| `packages/ac-ledger/src/user.ts` | `conversationWorkspaceOf` / `conversationWorkspaceUnitOf`：cid → 条目 / 单元纯读面（宿主行与壳垫片共用单源）；单测 `tests/user-workspace.test.ts` |
| `packages/ac-host-rows/src/workspace-row.ts` | 宿主 `workspace` 薄面行（host.yml 基座行 `workspace`，cr-1803）——与壳 `WorkspaceShim` 同形的 `conversationSettings` 读口；此前宿主树无此面 = 宿主消费点看不到 W 层（归因错层）；单测 `tests/workspace-row.test.ts` 以读取器联调锁定 |
| `packages/ac-host-webui/src/web-api.ts` | `PATCH /api/workspaces/:id` 增 `settings` 写口（形状闸 fail-loud）——设置「工作区设置」节的落盘面 |
| `packages/ac-shell-rows/src/shims.ts` `AgentsShim.settingsOf` | cr-1561 补全局层（读 `ctx.config`——shell.yml 恒装 config 行）：壳侧 `settingsOf` 消费方与主线同形；此前恒 undefined（cr-1290 事故背景）。cr-1811 补工作区层（第三参 `conversationId`，W 取法 `workspaceSettingsOf` 单源；主线 `AgentsService.settingsOf` 同改保持同形）——settingsOf 单层消费点自此可见 W 层 |
| `packages/ac-host-rows/src/agents-row.ts` `AgentsEditService.get` | 宿主 agents 面的 Agent 层消费口（cr-1586 补——与 `has` 同为主线契约面镜像；此前读取器假定宿主面有 `settingsOf`，宿主进程内取 Agent 层即 TypeError）；`agents-row.test.ts` 以读取器联调锁定 |
| 设置面板（编辑面，非消费面；cr-1760） | 同一单元键的两个层由同一份字段声明渲染：Agent 层 = Agent 设置「行配置」分区（`raw.units` 草稿 → `agents/update-config` `patch.settings[unit]`），全局层 = 全局设置派生组（`config/set`）；写后各层原值即本读取器的输入——契约见 [global-config-declaration.md §八](global-config-declaration.md) |

已迁移消费点（cr-1561）：

| 消费点 | 形态 |
|---|---|
| `ac-permission-gate` `onAskOf` | 会话快照臂（subagent / inbound）+ 标准链（会话键 approval 四档 → Agent 层 → 全局层〔持久两层同值域四档——cr-1688 全局、cr-1759 Agent 层并入〕→ 缺省 ask）；会话键候选自构（层名附 full 档标注——多一个存量 allow-sandbox 读侧映射），Agent / 全局经 `chain` 的 `normalize`（同一 `unitOnAsk`） |
| `ac-inbound-row` `tzOf` / `globalInboundEnabled` / `agentAcceptsInbound` | 两层 `??`（通道 config → 全局层）；总开关 + Agent 层是 **AND 组合**非分层链（全局 false 压过 Agent true，inbound-channel-plan §8）——只换取数 |
| `ac-shell-rows/src/archive.ts` `budgetsFor` + `ac-host-webui/src/face-ops.ts` `archiveBudgetOf` | 全局层经 `globalUnit('archive')`；Agent 层两侧保持单元文件直读（配置轴 = 文件文集，同源）；会话级读 **get 非 effective**（运营侧预算，机制桶也生效——有意例外）；解析归 `resolveArchiveBudgets` 单源（ac-archive-core 零依赖，不引本库） |
| `ac-shell-tools` `limitsOf` / `extraLowRiskOf` | `unit('shell-tools')` 合成后逐字段回落基线 |
| `ac-shell-rows/src/auto-title.ts` `titleModel`（cr-1981） | 三层原值（`workspaceUnit('auto-title')` / `agentUnit` / `globalUnit`）→ `resolveAuxModel`（`aux-model.ts` 纯函数）：首层有合法 model 即整体采用该层 model + provider（不跨层拼接——provider 限定它那层登记的 model），全缺回落调用方传入的 run 路由模型（缺省非常量）；配置了的模型再经 `llm.resolveProvider` 判可路由，未知 → warn + 回落 |

未迁且不该迁：单层 `settingsOf` 消费点（memory / skill / mcp / persona / datetime / group 契约 / 垫片 security / file-snapshots 档位 / subagent 深度 / browser 连接…——只读合成单元，无链）——cr-1811/1812 起持会话键即传第三参，W 层经 settingsOf 口可达；`ac-host-rows/src/timers-row.ts` `layerOf`（宿主直读面——`settingsOf` 纯函数 + config 单源读法，cr-1202 已正；无 agents 服务依赖）；`effectiveToolMode`（两层 `??`，直白优先）。

## 六、反模式与已知债

**反模式**（发现即改）：消费方手写 `ctx.get('convSettings' | 'agents' | 'config', false) as …` 取数样板；全局层另开读口（直读 config.json / 自读 `config.get('settings')`——壳垫片已含全局层，绕读失去理由）；各层值域不同的归一放进 accept；用 `settingsOf` 合成值做 Agent 层归因（主线合成含全局层——归因会错层，用 `agentUnit`）；读取器消费面假定某进程没有的服务方法（`agents` 槽在宿主 / 壳是两个实现——契约面只取同形交集，并以宿主行测试联调锁定，cr-1586）。

**已知债**：主线 `AgentsService.settingsOf(id, name)`（恒返回对象——`d ?? {}`）与纯函数 `settingsOf(global, agent, unit)`（原值透传，两层皆空 → undefined）是两份实现，`deepMerge` 亦两份（`ac-config-merge` 跳过 undefined / `ac-agents-core/config.ts` 内联版不跳）——并源前勿单改其一语义（冻结坑守卫测试 `packages/ac-agents/tests/settings-of.test.ts` 锁主线形状）。读取器 `unit()` 自 cr-1586 起只走纯函数——并源不再牵动读取器。cr-1811 起两个服务实现的 W 层同经 `workspaceSettingsOf` 取、同序合成（第三参同形）——两份实现的债不变，W 层不再多一份。

## 七、裁决记录

| 裁决 | 依据 |
|---|---|
| 纯库归位，不立 `ctx.settings` 服务行 | R0b 三问（host-shell-row-manifest.md）：无人会摘掉设置解析、无独立装载意义 |
| 壳垫片补全局层 = 行为变更（修 bug） | 主线契约「全局默认层 ∪ Agent 差异层」（M24 A1）；permission-gate 注释「两侧同效」是目标；`shell-tools` 的 `ShellToolsSettings` 注释早已写「全局默认层 ∪ Agent 差异层」但壳侧从未生效 |
| 两层链不必套 pickLayered | 直白优先——`??` 一行可读时不引入候选数组 |
| 会话快照臂不入读取器 | 仅 approval 一键 + 按 origin 分流 + subagent 终局语义——通用化无第二消费方 |
| 读取器 Agent 层只要求 `ctx.agents.get`，`unit()` 由读取器自合成（cr-1586） | `agents` 槽的宿主实现（`AgentsEditService`）与壳垫片（`AgentsShim`）唯一同形面是 `get`；依赖 `settingsOf` 等于假定主线 `AgentsService` 仍在位——宿主内 TypeError → 入口未接 → unhandledRejection → 宿主进程退出 |
| 工作区层插在 Agent 之上、全部声明单元进链（cr-1803，用户裁决） | 串行链插任何固定位置都必有一类键错序——Agent 层答「谁在执行」、工作区答「在哪执行」，两类键最优序相反；分支形态（挂了走 W 臂否则走 Agent 臂）会无谓丢失不重叠键集。裁决取最简形态：W 候选恒在位（有值即覆盖 / 并集，无值即短路），序 = 会话 → W → Agent → 全局（进入项目时项目规矩压过 Agent 习惯；W 键集与对象轴键不重叠）；全部单元进链免按单元放开的来回遗漏 |
| 载体 = 登记条目内嵌 `settings`（数据根内，Agent 沙箱不可达） | 安全键（permission-gate 等）亦进链——载体必须在可信数据区；工作区目录内约定文件（`<ws>/.agentchat/`）随仓库走但是不可信输入（克隆仓库自带 + Agent 可写），作第二阶段候选，届时需 trust 门——对链模型零影响（只是 W 层内部多一个来源） |
| `unit` 无 agentId 改按在场层合成（cr-1803） | 旧「无 agentId → undefined」是实现事实非有消费方依赖的契约（三个 `unit()` 消费方都带 agentId）；五层读取器下按在场层合成更自洽——否则有会话无身份的宿主面拿不到全局 ∪ 工作区 |
| `chain` 增 `normalize` 候选归一，不给候选加层种类标记（cr-1688；cr-1759 收成单函数） | cr-1688 时同一单元键的 Agent 层三值 / 全局层四档值域分叉——按下标区分候选 = 隐式耦合链序，候选带层种类枚举 = 为单一消费方扩契约，故归一放候选构造处；cr-1759 用户裁决 Agent 层并入四档，分叉消解，按层分给的形态零分叉消费方——收成单函数（最少抽象：不为已消失的分叉保留机制） |
| 进程级资源按「发起冷启动的会话」取 W 层，不按会话隔离（cr-1812，`ac-browser` 连接模式） | 连接计划（mode / endpoint / headful）在 `doBoot` 定形、一壳一 `BrowserService`——运行中的一代不中途切换（browser-connection-modes §3.1）；W 层只在冷启动那一刻以发起会话键进链，同 Agent 其余会话沿用该代；按会话隔离 = 每会话一个浏览器进程，与「一 Agent 一壳一实例 = 单拥有者」的所有权模型相悖 |
| `settingsOf` 口接工作区层 = 显式第三参 `conversationId`，不做环境态「当前会话」（cr-1811） | cr-1803 只把 W 层接进读取器，agents 面 10 处单层消费点（settingsOf 口）看不到 UI 写入的工作区设置；壳 per-Agent 进程多会话交织、无可靠「当前会话」可隐式取——显式参数零歧义；持会话键即传（call / request 的 conversationId）；两个服务实现同改（已知债守卫：并源前不单改其一语义）；W 取法收 `workspaceSettingsOf` 单源（读取器 / 垫片 / 主线三处同用） |
