# 记忆时间线 v3（四型 + 问题链 + 索引式快照）

> 性质：域深设计——ac-memory / ac-memory-core 的现行形态规格：条目四型、问题链字段、快照三段布局、状态限期、整理轮动作；取代 archive/platform/memory-timeline-plan.md 中的单轴时间线 + 尾部快照。
> 状态：现行 · cr-2172 2026-12-29
> 读者：改记忆行（ac-memory*）、给 Agent 写记忆指引、或做记忆整理（dream / backfill）的人与 Agent。

## 一、设计目标

存量形态（单轴时间线、按最近注入）在三位记忆大户上的实证失败（`sandbox/sim-review/news-v3-simulation.md`）：新会话快照只装最近 2–8 条且几乎都是运行日志，规则零在场（news #766 写于 12-01、12-06 一天犯 4 次纯属不在场）；时间线混住四种生命周期不同的东西，约七成条目不是规则；规则散落无链，同一根因写四次犯四次；正本在 note / 台账，记忆只剩复述。

v3 的三条目标：

| 目标 | 手段 |
|---|---|
| 写口选型 | `kind` 四型决定条目的生命周期与注入策略 |
| 挂链 | 规则按根因归 `thread`（含外部体系 id），修订 / 观察 / 收编都挂同链，原件不改不删 |
| 在场 | 新会话快照 = 身份块 + 问题簿（一链一行）+ 最近记录；规则靠索引行常驻 |

SIM（Self-Improvement Memory，arXiv:2611.18856）的「问题 → 尝试 → 验证」结构只落在规则一型上；身份 / 记录 / 状态与它无关。

## 二、终态规格

### 2.1 四型

| 型 | 内容 | 生命周期 | 注入 | 整理轮可做 |
|---|---|---|---|---|
| identity | 关系名册、协作关系、偏好（自我身份与铁律住 persona / AGENTS.md，不重复） | 几乎不变 | 恒在（最近若干条，≤min(600 tok, 25%)） | 不动 |
| rule | 教训、口径、判据、纪律、约定 | 假设 → 验证 → 版本 → 机制化 / 废弃 | 问题簿一行 + grep 全链 | 归链、补预期、验证、提名机制化 |
| record | 研究轮次、事件、运行日志、世界知识 | 只增 | 零注入（运行日志形态不进最近段） | 合并同事件 |
| state | 进行中的事 | 限期（`until`） | 未过期进最近段 | 过期沉降（forget） |

### 2.2 条目头字段（`ac-memory-core` parse / mint / mintForgotten 三处对称）

既有 `at | origin | seq | peers`；新增全部可选，旧条目免迁移：

| 字段 | 语义 | 备注 |
|---|---|---|
| `kind` | identity / rule / record / state | 缺省按正文标签推导：复合标签取 `·` 前首段；档案/名册/偏好→identity，教训/约定/判据/口径/纪律/规则/原则/机制→rule，待办→state，其余→record |
| `thread` | 问题链 id：`#N`（本时间线开启条 seq）或外部体系 id（cr-N / ISSUE-N / §21.x / 原则 N / goal id） | 不加 ext: 前缀——既有写法即命名空间 |
| `links` | 收编进本链的既有条目 seq 列表 | backfill 唯一通道；被收编条目无显式 kind 时取收编条的型 |
| `observe` | `<target> hit|miss|partial` | miss = 复发；缺省 hit；target 填链 id |
| `expect` | 适用条件 / 预期 | 有 expect 无 observe = 验证欠账 |
| `summary` | 一行索引句（根因 → 规则） | 索引行首选；observe 条目的 summary 不盖规则句 |
| `fix` | `mechanism` = 已固化进脚本 / 字段 / 守门 | 索引行沉底 |
| `env` | 成立环境（模型名@行集指纹） | ≠ 当前 = 待重验 |
| `until` | state 过期时刻（ISO；写 YYYY-MM-DD = 该本地日终） | 缺省 = 今天 + stateTtlDays |
| `ref` | 跨 Agent 条目引用 `<agent>#<seq>` | 整理轮跨 Agent 去重用 |

字段值禁 `|`（分隔符）、`-->`（头结束）、换行——铸造时净化（`|`→`/`，`-->`→`--›`）；值内允许 `>`（头解析懒惰匹配到行尾 `-->`）。

### 2.3 链派生（`deriveThreads`，纯函数，每次读时现算）

根 id 优先级：被他条 `links` 收编 > 显式 `thread` > `observe` 目标 > 正文合并 / 更正 / 取代 / 接 / 承 `#N` > 自开（`#seq`）。引用链传递到根（A 承 B、B 更正 C ⇒ 同归 C），环与悬空按字面 id 归组；同一条目被多条链头收编时以 seq 最大的链头为准（后写覆盖先写——拆分清单形链头时新链自然接管成员）；links 指向已沉降 seq 时静默跳过。链统计：miss / hit / partial 计数、最新成员、是否单例（`linked`）。

### 2.4 快照（`renderSnapshot`，缺省 `layout: index`）

| 段 | 内容 | 预算 |
|---|---|---|
| 统计行 | 条数 · 跨度 · 规则 N 链（未链 U）· 记录 · 状态 | 含在总预算 |
| 【身份】 | identity 型最近若干条（运行日志形态与超预算长条不进） | ≤ min(600, 25%) |
| 【问题簿】 | 规则一链一行，按优先级：✗ 多 > 欠账 > 其余；机制化沉底 | 至 50%（+身份余量） |
| 【最近】 | record 与未过期 state，运行日志形态（时刻开头）不进 | 余量 |

索引行形态由链决定：规则形（根因 → 规则 · ✗n ✓m · 待验证 / 机制化）/ 指针形（→ 正本路径 + 版本戳）/ 机械兜底（无 summary 时首句截 90 字 + 正本指针）。delta 只滤过期状态，形态不变。`layout: legacy` 回退纯尾部最近 M 条。

### 2.5 写口与设置

- `memory_write` 新参数即 2.2 字段；`requireKind`（缺省关）开时不带 kind 拒写，关时按标签推导并在回执提示。
- `memory_grep` 新过滤 kind / thread，翻页 before / after（seq 窗口；溢出注记直接给 `before:<最小 seq>`）。
- 设置（`settings.memory`，声明面 `ac-memory/src/global-config.ts`）：`maxTokens` / `layout` / `requireKind` / `stateTtlDays` / `dream.*`。
- 指引（MEMORY_GUIDE，PromptSection）：四型 + 写规则两问（违反的是哪条既有链；预期是什么）。

### 2.6 整理轮（dream）

触发：间隔 ∧（新增 ≥N ∨ 条目超阈 ∨ **未链规则 ≥12 ∨ 验证欠账 ≥5**）。动作按优先级：归链 → 补预期与索引句 → 验证欠账 → 机制化提名（✗≥3 且已固化才标）→ 环境重估 → 合并与沉降（规则链原件不 forget）→ 跨 Agent 去重 → 纠错。指令给方向不给硬规则，限额 20 步 / 20 操作——首轮 backfill 须靠任务书，dream 磨长尾。

## 三、与代码的映射点

| 规格面 | 代码 |
|---|---|
| 字段解析 / 铸造 / 链派生 / 快照 / grep | `packages/ac-memory-core/src/index.ts`（`parseTimeline` `mintEntry` `deriveThreads` `renderSnapshot` `renderIndexLine` `grepEntries`） |
| 写口 / 状态 TTL / requireKind / forget 头行重建 / 注入布局 | `packages/ac-memory/src/index.ts` |
| 整理轮触发与指令 | `packages/ac-memory/src/dream.ts` |
| 设置声明与缺省 | `packages/ac-memory/src/global-config.ts` `defaults.ts` |
| 测试 | `packages/ac-memory-core/tests/memory-core.test.ts` `packages/ac-memory/tests/memory.test.ts` |

## 四、落地记录与判据

- 试点 tester（383 条）：规则链 187 → 20、未链 128 → 4，索引行即「根因 → 规则」形；推广第一批六个 Agent 自收到任务书起 2–3 分钟内完成首轮，未链全部 ≤4。
- 推广中实锤并修复：头注释值内 `>` 整头失配（条目并入前一条正文）；observe 条目的 summary 盖掉规则句；grep 无翻页。
- 验收看三件事：规则在场率（触发条件命中的 run 里相关规则是否在上下文）、复发率（miss / observe）、注入噪声比（记录型在注入中占比）——前两者待各 Agent 的 observe 积累。
