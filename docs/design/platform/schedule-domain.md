# 用户日程域（schedule domain）设计

> 性质：域深设计——用户日程（可规划的时间结构）作为一等公民状态；timer 归因与调度是其弱耦合消费者（门禁），不是宿主
> 状态：现行 · cr-1478 2026-11-30（取代 presence-aware-scheduling.md——本体重定位，见 §5；问题定性仍溯 cr-1473 草案）；实施 cr-2142 2026-12-28（P0 + P1-a + P1-b 落地，见 §6）；cr-2144 2026-12-29（P1-c 通知降噪 + status 读面免卡 + WebUI 月历第二入口，见 §7——阶梯收口）；cr-2165 2026-12-29（WebUI 月历改标识点 + 黄历标签 + 日视图下钻，见 §8）
> 读者：实施本域的开发者；配置定时门禁与通知降噪的运营者

## 0. 结论速查

| 开放点 | 裁决 |
|---|---|
| 本体 | **用户日程**（可规划时间结构：事件窗 + 属性），非「在场度」 |
| 数据落点 | `meta/schedule.json`（单一全局实例，机器态、单写者） |
| 写口 | `schedule` 工具（唯一写口，risk ask）；**代劳必进工具面，服务行与工具入口行拆分**（不装 face = 纯机器域） |
| 归因 | `timer-health` 加 `EXPECTED-SCHEDULE`（日程窗解释断档，与电源窗判据同构） |
| 调度门禁 | **gates 新增 `{kind:'available'}` / `{kind:'busy'}`**（条目声明门，非全局限流）；`gatesPass` 求值注入 schedule resolver |
| 瞬时可达性 | 归 net-monitor（已有），不进本体 |
| 推断层 | P2 再议（产出只许是「提议声明」，不写 truth） |
| 通知降噪 | 通知面消费门禁语义（读快照），非本域职责 |

## 1. 核心重定位（为什么是日程，不是在场度）

### 1.1 推翻 presence 融合案的三个根因

| # | presence 案的错 | schedule 案的修正 |
|---|---|---|
| 1 | expectOnline/expectReachable 是调度视角直译——把消费者解释当本体字段 | 本体 = 日程事件（什么、何时、性质）；机器态（合盖/待机）是独立观察流，归 net-monitor 与 timer-health 各自消费 |
| 2 | fusion 纯函数把机器窗口 + 声明预融合成 truth——每消费者都要现场解包 | **无融合层**：归因要「日程窗 + 电源窗」联合判读（各自读取）；调度要「门 + net-monitor 实时守卫」——没有任何消费者需要预融合产物 |
| 3 | tripPolicy 四值策略 = 原因/策略/补跑三关切合在调度核心 | 门禁化：条目声明门（gates available/busy）+ 现有 missed 词汇——**零新增调度策略词汇** |

### 1.2 弱耦合契约（摘除语义）

| 摘除的行 | 后果 | 降级 |
|---|---|---|
| schedule 行 | 无日程数据、无工具、无门 resolver | timer-health 回落电源窗解释（读不到 meta/schedule.json = 现行为）；门求值 available/busy 恒直通 |
| net-monitor 行 | net 监控缺席 | 无（本来就独立） |
| env-pulse 行 | 无注入 | 事件照记，kind 开放词汇自渲染 |

契约面最小：timer 侧消费 = **文件读 + resolver 注入**（可选软取，schedule 行缺席不炸不静默丢信息）。schedule 侧不知道 timer 存在。

### 1.3 本体词汇（v1 最小集）

```
meta/schedule.json = { events: [...] }
event = {
  id            声明 id（declare 时发）
  from, until   ISO 窗（天粒度足够；时刻粒度可选）
  kind          travel | work-away | rest | offline | custom（v1 枚举，影响通知与归因文案）
  expectOnline    布尔（机器开）      ← 三属性沿用 cr-1473 草案（已证明必要）
  expectReachable 布尔（人能看）      ←
  tz            覆盖时区（缺省不覆盖）
  note          一句话
}
```

三属性保留：草案 §3.2 分叉（异地办公不降频 / 飞行攒着补）靠它们区分。kind 枚举是通知文案与归因标签的稳定锚，**不做调度判断**（判断看门）。语义边界：日程是「用户的计划」；非计划状态（已待机、已断网）是观察，不进日程——观察归 net-monitor 与 timer-health 电源窗。

## 2. 三消费面

### 2.1 P0 归因面（timer-health）

| # | 改动点 | 内容 |
|---|---|---|
| 1 | `scripts/timer-health.cjs` | 窗口读 meta/schedule.json（helper loadScheduleEvents）；**EXPECTED-SCHEDULE** 判定：空窗重叠日程窗（重叠时长不低于空窗 50% 或 10min 下限，与电源窗判据同构）→ 不进 issues、行内标 expected-schedule、汇总行尾 EXPECTED-SCHEDULE |
| 2 | `apps/host/timer-health-check.ts` | TimerHealthReport 加 scheduleWindows 投影；needsAttention 判据不变 |
| 3 | `ac-system-events` | renderSystemEvent 增 schedule case（声明/撤销人读句） |

验收 = 拿已知答案回放（cr-1473 §8 误诊链 fixture 化：11-28 开车 / 11-29 待机 / 11-30 现代待机 + 电源窗双源不一致显式覆盖）。

### 2.2 P1 调度面（available / busy 门）

**timer 与日程的耦合面 = 一个门词汇 + 一个 resolver 注入。**gates 保持时间门语义族（「此刻该不该投」的日历/日程知识）：

```
gates: [{ kind: 'available' }]   // 仅日程窗内可投（用户在场窗口）
gates: [{ kind: 'busy' }]       // 日程窗内不投（差旅静默——其余时间照投）
```

与 workday/holiday 同族，求值语义不同：workday/holiday 查节假日库（静态日历知识），available/busy 查日程文件（动态用户数据）。求值注入同机制：`gatesPass(gates, at, tz, resolver)` 的 resolver 扩展为 `{ isWorkday, isAvailable }`——schedule 行缺席时 isAvailable 恒 true（缺省直通，软取降级）。

| 需求 | gates 表达 | 与现有词汇组合 |
|---|---|---|
| 差旅静默（窗内不投） | `[{kind:'busy'}]` | + `missed:'catchup-all'` = 期外逐格补齐 |
| 仅在场窗口投 | `[{kind:'available'}]` | |
| 差旅期加密 | 无新词 | 拆条目或 jitter 词汇既有 |
| 缺省（无门） | 无门 = 日程无关，照投 | 现行为 |

**撤销 tripPolicy**（cr-1475 四值策略词汇）——其全部语义经 gates + missed 组合表达（defer ≈ busy 门 + catchup-once 补跑，boost ≈ 拆条目，keep = 无门）。

### 2.3 P1 入口面：进不进 Agent 工具面，与代劳形态

**裁决：代劳必进工具面。**论证（机制归位表的推论）：

1. 「Agent 代劳设置」的本体 = **自然语言 → 结构化声明的语义翻译**（「11-27 到 11-30 在呼市」→ from/until/kind/expect 三属性）——这步只能发生在 run 内（模型能力），别处做不出。
2. run 内产生结构化写副作用的**唯一通道**是工具调用——消息终稿是自然语言，落不了结构化数据；不进工具面 = Agent 只能口头复述行程，写盘无人做。
3. 人肉路径（用户自己编辑 `meta/schedule.json`）对非开发者用户不成立；WebUI 直改（后续增量）也只是第二入口，不消解 Agent 入口。

「不进」的方案全部走不通（对照表——这也是显式评估过的分叉）：

| # | 不进工具面的候选 | 否决理由 |
|---|---|---|
| 1 | Agent 终稿里带结构化行，宿主侧解析落盘 | 解析自然语言终稿 = 在宿主重做一遍语义翻译，且终稿可被 run 中断/重试，落盘无事务性——把翻译从模型挪到正则，更脆 |
| 2 | 用户手动编辑 `meta/schedule.json` | 非开发者用户不可达；无校验无审批 |
| 3 | 入向消息里带关键字触发宿主拦截 | 关键字 = 把语义判断降级成模式匹配，误触/漏触两头翻车——草案 §1.2「归因失败是缺参照系」的同族错误 |
| 4 | 独立 CLI / HTTP 端点 | 脱离会话语境 = 没有代劳者（模型不在场），只剩又一个表单；且 Agent 无法在对话中核对回执 |

**「进」的正确形态 = 服务行与工具入口行拆分**（不把「要不要让 Agent 代劳」焊死在域实现里）：

| 行 | 职责 | 摘除效果 |
|---|---|---|
| `ac-schedule-row`（服务行） | 写盘 + 读快照 + 门 resolver 装配——不注册任何工具 | 门直通、归因回落、攒批直发（域消费全降级，数据面照旧） |
| `schedule-face`（工具入口贡献行） | `schedule` 工具（declare/clear/status）+ GUIDELINES 段，宿主能力面注册（timer-face 同款） | Agent 无此工具（无法代劳）；服务行与数据面完好 |

拆分的意义：**「进不进工具面」从全局裁决降级为装配决策**——不装 schedule-face 的部署 = 纯机器域（归因/门照常，用户走 WebUI/手编）；装了 = Agent 可代劳。两类部署都不需要改代码。

**写口收敛与权限**：`schedule` 工具是 events 数组的唯一写口（写 `meta/schedule.json` 原子写）；`risk: () => 'ask'`——ac-permission-gate 现成机制，有人会话审批卡（payload 含事件全文 = 知情授权），无人桶（agent~agent 唤醒/群内）按 D7 fail-closed 拒。挂 ask 的理由：影响面跨 Agent（门禁与归因全读它），弹卡一次的成本远低于误写后排障；会话键 approval 四档（cr-1261）可预授权免卡，知情面不变。

**信息面（读面全开放）**：

```
用户（任意会话）说「11-27 到 11-30 我在呼和浩特」
  → Agent run 理解（模型能力）→ schedule(action:'declare', from, until, kind:'travel', ...)
  → 审批卡（知情确认）→ 落盘 + schedule 事件帧（进下次 run 系统状态注入）
  → schedule(action:'status') 回读核对（events + 门禁效果预览）
```

GUIDELINES 指引「用户提到行程/出行/休假时主动 declare」；属性拿不准 → ask_questions 补问（草案 §3.2 分叉类型表）。冲突写：events 允许重叠（都为真声明）；归因两窗都解释（参照系更宽只少误报），门求值按窗口语义独立取值（isAvailable(at) = at 落在任一 expectOnline=true 的事件窗）。不写自动互斥校验；「行程取消了」= clear（按 id 或最新一条）。

**过期**：until 已过不自动删（归因回看历史窗需要）；超 7 天落提醒事件（可 clear），P1 不做自动清理。

### 2.4 P1 通知降噪（轻量）

通知面消费门禁语义：notifySend 前读 schedule 快照 + net-monitor 网络态——expectReachable=false 的日程窗内攒批（宿主内存摘要队列，per-(channel,openid) 上限 20 条，超限丢旧并记事件帧——软降噪可审计）；恢复（窗结束或 reachable 翻 true）合并 flush 一条摘要。攒批不落盘：retry 责任在 ac-post-office outbox（at-least-once），内存队列与 outbox 双写即重复。

### 2.5 与 net-monitor / env-pulse 的关系

net-monitor：**瞬时可达性归它**（已有）——本域不重复建。两词并列：门决定要不要投（预期），net-monitor 决定投了能不能发（实测）。

env-pulse：共用 ac-system-events 事件日志（schedule 事件天然进「[系统状态]」注入——kind 开放词汇）；不共用注入通道本身（水位语义不同层）。

## 3. 落点总表

| 件 | 归属 | 落点 | 批次 |
|---|---|---|---|
| 词汇 + 窗口纯函数 | 纯库 | 新包 `packages/ac-schedule-core`（零 cordis：事件校验/窗口解析/重叠计算） | P0 |
| 归因判定 | 脚本 + 宿主自检 | `scripts/timer-health.cjs` + `apps/host/timer-health-check.ts` | P0 |
| 事件渲染 | 纯库 | `ac-system-events` renderSystemEvent 增 schedule case | P0 |
| 写盘/快照/门 resolver | 宿主服务行 | 新包 `packages/ac-schedule-row`（写盘原子化 + 读快照 + resolver 装配；不注册工具） | P1 |
| Agent 代劳入口 | 宿主能力面贡献行 | `ac-schedule-row` 导出 `makeScheduleFaceRow()`（schedule 工具 declare/clear/status + GUIDELINES；risk ask）——装配决策，不装 = 无代劳 | P1 |
| available/busy 门 | 调度核心 | `packages/ac-timer-core`（门词汇 + 校验 + resolver 接口）+ `ac-host-rows` timers-row（resolver 装配与求值）+ `ac-host-face` timer-face（gates 参数描述） | P1 |
| 通知降噪 | 通知面 | `ac-inbound-row` notifySend 前置快照读 | P1 |

行资格三问（R0b）：schedule-row 写口工具 + resolver 有独立消费方（timer 门禁、归因、notify）成立；摘除有良定义降级（§1.2 表）成立；独立装载有意义（只装归因面不装门）成立。ac-schedule-core 是纯库——不立行。

## 4. 实施阶梯（测试标准 + 验证目标）

| 批 | 内容 | 测试标准 | 验证目标 |
|---|---|---|---|
| P0 | schedule.json 词汇 + timer-health EXPECTED-SCHEDULE + 事件渲染 | `pnpm typecheck && pnpm test:unit && pnpm check:deps` + 定向 lint + `npx vitest run apps/host` | cr-1473 §8 三条已知答案在有日程 fixture 下零 issues；无日程时输出与 cr-1459 逐字节不变 |
| P1-a | ac-schedule-core + ac-schedule-row 工具行 | 同上 + `npx vitest run packages/ac-schedule-core packages/ac-schedule-row` | 摘 schedule 行全链不炸；declare 落盘 + 事件落账；无人桶调 declare 被拒（D7） |
| P1-b | available/busy 门 + resolver 装配 | 同上 + `npx vitest run packages/ac-timer-core` + `pnpm test` 全量（动契约词汇） | 缺省行为逐字节不变（无门无变化）；busy/available 单测覆盖；schedule 行缺席时门直通 |
| P1-c | notify 降噪 | 同上 + `npx vitest run packages/ac-inbound-row` | expectReachable=false 窗内入队可查、恢复合并投出 |

通用红线：动 packages/ 验证阶梯全走仓库根；改 host.yml 基座或 ac.rows → 升 ac-base-version 戳 + `node scripts/gen-row-catalog.mjs`；装载行源码需运行时生效 → restart_host。

## 5. 草案与前身案的承接

cr-1473 草案：问题定性（四次误诊、缺参照系）、三属性、隐私两层上界（声明+机器，不接日历）、推断层后置——全部继承。

cr-1475/1476 presence 案：**推翻**。三个根因见 §1.1（本体错位：presence 是消费者解释非本体；融合层无消费者需要；tripPolicy 是调度核心强耦合）。用户裁决（2026-11-30）：「从一开始方向（meta/presence.json）就错了，应该是让用户日程可规划，timer 只是根据这个规划做门禁，不应该是强耦合的关系」。随整理批归档。

cr-1476 声明链路立法（写权收敛/审批卡/冲突写/过期）——链路本身不依赖本体，**原样继承**（词汇 presence→schedule 改名）。

## 6. 实施记录（cr-2142，2026-12-28）

落地件：`packages/ac-schedule-core`（纯库）、`packages/ac-schedule-row`（服务行 + `makeScheduleFaceRow()` 贡献行）、`ac-timer-core` 门词汇 `available` / `busy` + `GateResolver`、`ac-host-rows` timers 行 resolver 软取注入、`scripts/timer-health.cjs` EXPECTED-SCHEDULE、`ac-system-events` schedule 渲染、host.yml 两行（基座戳 13）。与设计稿的两处实施偏差（语义不变，形态受既有机制约束）：

| 偏差 | 设计稿 | 实施 | 缘由 |
|---|---|---|---|
| 审批挂法 | `risk: () => 'ask'` | `HostFaceToolSpec.needPermission: true` | 契约跨 IPC 序列化，函数不能过线；permission-gate 头注释明示「无 risk + needPermission:true ≡ risk:()=>'ask'」（有人会话审批卡 / 无人桶 fail-closed / 会话键预授权三语义全保留）。副作用：`status` 读面同走审批——读面免卡需契约扩可序列化 risk 声明，P1-c 批一并评估 |
| resolver 形状 | `{ isWorkday, isAvailable }` | `{ isWorkday, isAvailable?, isBusy? }` | busy 不能写成 `!isAvailable`：无 expectOnline=true 声明时 isAvailable 恒 false，`busy` 会把全部时间判为差旅静默；两谓词各自缺省直通（available→true / busy→false），行缺席降级语义与 §1.2 表一致 |

日键边界：`from` 当日 00:00、`until` 含当日全天（事件 tz ?? 行默认）；无偏移墙钟时刻 `YYYY-MM-DDTHH:mm` 按事件 tz 解析。timer-health 的日程解释只取 `expectOnline=false` 的窗（机器预期关才解释断档），判据与电源窗同构 `重叠 > min(10min, 空窗一半)`；无日程文件时脚本输出不增任何键。时区墙上时钟内核 `zonedParts` / `zonedWallToUtc` 自 ac-timer-core 私有函数并源至 ac-core-utils（时间词法单源）。

## 7. 实施记录（cr-2144，2026-12-29——P1-c 通知降噪 + status 免卡 + WebUI 月历）

落地件：

| 件 | 落点 | 要点 |
|---|---|---|
| 可达谓词 + 读面投影 | `ac-schedule-core` | `unreachableWindowAt` / `isReachableAt`（多窗重叠取 until 最晚 = 攒批恢复点）；`scheduleViewOf(windows, now)` = 事件（解析窗 ms + ongoing + 人读句）+ gates 三谓词（available / busy / reachable）——status 工具、WebUI、攒批同一投影 |
| status 读面免卡 | `ac-host-face-core` 契约 `allowWhen: { arg, values }` + `ac-host-face-client` tools-row | 可序列化 risk 声明：壳侧合成 `ToolDefinition.risk(args)`（args[arg] ∈ values → allow，其余 / 缺参 → ask，fail-closed）；对账等价判定并入 needPermission / allowWhen（声明漂移即重建）。schedule 工具声明 `allowWhen: { arg: 'action', values: ['status'] }`——§6 偏差 ① 的副作用就此消除 |
| notify 攒批 | `ac-inbound-row/src/notify-hold.ts` + `notifySend` 前置 | `ctx.get('schedule')` 软取（行缺席 = 恒直发）；不可达窗内按 (channel, openid) 入内存队列，回执 `result.held='schedule' / queued / until`；恢复点 = 窗 until（setTimeout 到点）与 `schedule/changed`（撤销 / 改回可达 → 即时 flush）；合并摘要一条（头部条数 + 首末时刻 + 编号条目，单条截 200）；上限 20 / 收件人，超限丢最旧 + `notify-hold` 事件帧（逐条保留、人读句预渲染）；投出失败保队列 60s 重试；三入口（timer / changed / 直发前 flushKey）串行不重投。`inbound/list` 响应新增 `held` 快照（入队可查） |
| 变更通知 | `ac-schedule-row` emit `schedule/changed`（@mode emit @scope host） | persist 后发；消费方只做「变更已发生」的唤醒，快照读面仍走谓词——本行不知道消费方存在 |
| WebUI 月历 | 新包 `ac-client-ui-schedule`（aux-sidebar#schedule(32)，comfyWidth 420）+ `ac-host-webui` face-ops `schedule/list` RPC | Outlook 式只读月历：周一起始 6×7、多日事项逐格 chip（人不可达 = 琥珀状态档左条；进行中 = 主色 tint）、格内溢出 +N、门禁效果行只画有效果的徽章、本月事项清单（行文本 + 状态徽章 + 副行属性）；行缺席 = available:false → 画「未装配」不报错。写口仍是 schedule 工具（WebUI 直改留后续增量） |

与 §2.4 的实施偏差（语义不变，受装配事实约束）：

| 偏差 | 设计稿 | 实施 | 缘由 |
|---|---|---|---|
| net-monitor 读面 | 「读 schedule 快照 + net-monitor 网络态」 | 只读 schedule 快照 | net-monitor 住**壳基座**（host.yml 无此行），宿主 inbound 行跨进程读不到；离线时适配器发送本就失败、重投由 post-office outbox 承担——不为读不到的依赖造跨进程耦合 |
| 带附件的 notify | 未区分 | 不攒（直发） | 附件随发语义不可合并进文本摘要 |
| 恢复触发 | 「窗结束或 reachable 翻 true」 | 窗末 timer + `schedule/changed` 事件 | 「翻 true」= 用户 clear / 同 id 改回可达，只有写口知道——emit 事件唤醒消费方，不轮询 |

## 8. 实施记录（cr-2165，2026-12-29——月历格改标识点 + 黄历标签 + 日视图下钻）

用户裁决：格内事项文本在 7 列格宽下永远显示不全，月历改为「有事项即标识」，腾出的格内容纳农历 / 节日 / 节气；点格下钻到单日视图看全文。仍只读（写口不变）。cr-2166 追加：只有有事项的格是按钮（可下钻），空格是静态 div——用户习惯在界面上随意点，不该被空格带进日视图；cr-2167 补：空格保留 hover / 按压高亮与指针手型（有点击反馈），只是不导航。

| 件 | 落点 | 要点 |
|---|---|---|
| 月历格 | `ac-client-ui-schedule/client/SchedulePanel.vue` + `monthGrid.ts` | 格 = 日号 + 黄历短标签 + 事项标识点（人不可达 = 琥珀状态档、进行中 = ok 状态档、其余主色；超 3 枚折 +N）；格是按钮（点格下钻），全文进 title；每格附 `DayCell.almanac`（1900 / 2100 之外 null 不画） |
| 黄历标签 | 新 `client/lunar.ts`（纯函数） | 农历走 `chinese-lunar`（复用 ac-timer-core 的依赖与类型声明，不另引历表）；标签优先级 节日 > 节气 > 初一月名 > 农历日名；节日 = 农历固定表（闰月不过节）+ 除夕（次日为正月初一，不写死日号）+ 阳历固定表 + 星期定日（母亲节 / 父亲节 / 感恩节）；节气 = 寿星通用公式（21 世纪 C 值表 + 例外年修正，2001–2099），2026 年 24 节气对紫金山天文台发布逐条一致。两条库事实已固化进模块：`solarToLunar` 入参须锚本地零点（库按 ceil 计日差，带时刻多算一天）；CJS 单对象导出在 Node ESM 下只能 default 导入 |
| 日视图 | 新 `client/dayGrid.ts`（几何纯函数）+ 面板日视图模板 | 副行（月 · 干支生肖 · 农历 · 今日节日 / 节气）+ 全天段（覆盖整日的窗：整日键 / 多日窗中间日）+ 24 小时时间轴（窗按当日交集裁剪、占当日比例落位、重叠贪心分泳道、今天画此刻线、延续到次日的窗标 24:00）+ 当日事项清单；‹ › 前后日、「今天」、返回月视图落在该日所在月；月清单行点击 = 下钻到事项起始日 |
| 时钟口径 | 面板 | 事项状态（进行中 / 已结束 / 未开始）与 `ongoing` 同出 `ScheduleView.now`（快照钟，缺省回落客户端钟）；今天标记 / 此刻线用客户端钟 |

（完）
