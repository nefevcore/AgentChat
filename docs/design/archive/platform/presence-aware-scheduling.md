# 行程感知调度（presence-aware scheduling）域深设计

> 性质：域深设计——「用户在场度」作为一等公民状态的模型、冲突裁决与三层消费面（归因 / 调度 / 通知）终态规格
> 状态：已冻结归档 · cr-1478 2026-11-30（本体重定位被推翻：本体应为用户日程而非在场度——被 docs/design/platform/schedule-domain.md 取代）
> 读者：实施 P0～P2 的开发者；排查定时断档的运营者

---

## 0. 结论速查

| 草案开放点 | 裁决 | 出处 |
|---|---|---|
| 在场度状态住哪 | **`meta/presence.json` 落盘 + 宿主内存快照（presence 行持有）；文件为主、内存为缓存** | §2.1 |
| 调度改造路径 | **`tripPolicy`（条目级策略）**——`gates` 保持纯时间门；兜底缺省 `keep` | §2.2 |
| 冲突裁决 | **事实优先 + 修正预期**（机器行为 > 人工声明；声明窗可被事实截断） | §1.2 |
| 通知暂存策略 | **outbox 语义内存攒批**（per-target 摘要队列，宿主进程内），不落盘 | §2.3 |
| 是否接日历 API | 暂不接 | §1.4 |
| 推断层 | P2 再议 | §1.4 |
| 与 `ac-env-pulse` 关系 | **不复用注入通道；共用 `ac-system-events` 事件日志**（新增 kind 行） | §2.4 |
| 声明链路（用户→Agent→全局写口） | **trip 工具挂 `risk: ask`**（审批卡确认）+ 写口收敛 presence 行；读面全开放 | §2.5 |

一句话总纲：**presence 行 = 归因参照系（P0，立即可做）+ 状态源（P1，策略消费）**，两层互不绑架——归因只读声明与电源事件，调度只读 fusion 快照。

## 1. 状态模型与冲突裁决

### 1.1 trip 声明与 presence 事实

两套词汇，**分开持久、不互译**：

```
trip（声明——预期）          presence（事实——观察）
  from, until  ISO 窗           online      机器可用
  expectOnline  bool|null        offlineSince  离线起点
  expectReachable bool|null      reachable   网络可达
  tz  覆盖时区                  lastUserAt  用户最后交互
  note 一句话                   declaredTrip  当前生效的 trip 引用
                               observedWindows  近期电源/离线窗（观察历史）
```

| 面向 | 数据 | 落点 | 写口 |
|---|---|---|---|
| 声明（预期） | trips 数组 | `meta/presence.json` | `trip` 工具（远端 declare/clear，risk ask——§2.5；声明面走 agents 编辑面单写者） |
| 事实（观察） | 快照字段 | `meta/presence.json`（含历史窗，供重启后判 EXPECTED-TRIP） | presence 行（宿主，机器采集） |
| 事件流 | kind 为 presence 的行 | `meta/system-events.jsonl` | 声明/翻转时 append |

**为什么声明与事实同文件**：fusion 求值（§1.2）需要两者在同一时刻的联合视图；分文件 = 两个写者 + 一致性对账，成本远高于收益。写者上界恒为 2（presence 行机器面 + agents 编辑面声明面，后者全系统单写者，`agents/<id>/entries/` 与 `config.json` 均属其管辖），无新写者。

**为什么不是 `agents/user/entries/presence.json`**：用户不是 Agent（用户会话无会话状态机）；presence 观察面与 agent 域无关；timer 记账先例（`meta/timer/`）与 `meta/inbound-pairings.json`（通道状态）证明「系统机制状态归 `meta/`」是既有口径。

### 1.2 融合与冲突裁决

fusion 快照（presence 行方法 `snapshot()`，纯派生——truth 值永不落盘）：

```
evaluate(at) —— 对任意时刻求值（自检读历史，调度读当下）
  online     := 宿主进程活着（恒 true——代码在跑）且不在待机窗内
  reachable  := netMonitor.online（无行则 undefined，判定面降级见 §1.3）
  trip       := 生效中声明（from ≤ at ≤ until），无声明则 null
  truth      := machine-truth if observedWindow 覆盖 at else declare  // 事实优先
  expectOnline  := truth.expectOnline（trip 缺场时缺省 true）
  expectReachable := truth.expectReachable（同上）
  confidence := declared | observed（机器窗覆盖 at 时）| unknown
```

**冲突裁决规则**（cr-1473 §3.1 的机制化）：

| 情形 | 判定 | 修正动作 |
|---|---|---|
| 声明 in-trip，无机器反证 | 采声明（expected） | 无 |
| 声明 in-trip，机器在线且用户活跃 | **声明照采**（在线不等于在场——机器开着你可能在打电话） | 无（在线是调度必要条件，非在场充分条件） |
| 无声明，机器合盖/待机窗覆盖 at | 采机器（observed） | 无 |
| 声明窗结束，机器仍离线 | truth 按机器（offlineSince 未清） | **记 presence 事件一帧**（「声明已结束但用户仍离线」——运营可查，P0 不告警） |

fusion 不回写 trips 数组（声明只由 declare/clear 改写）；「修正声明」落在事件流——**声明是输入，事件是审计，truth 永远现算**。这消除了草案 §7-1 的「宿主换代即失 vs 落盘一致性」矛盾：落的是输入与观察，不是派生值。

### 1.3 摘行降级（插槽-插头）

| 摘除的行 | 后果 | 降级 |
|---|---|---|
| presence 行 | 无采集、无 trip 工具、无 EXPECTED-TRIP 判定 | timer-health 回落 cr-1459 判定面（读不到 `meta/presence.json` 即旧行为） |
| net-monitor 行 | reachable = undefined | 调度只看 expectOnline；通知走缺省即发（不积压） |
| env-pulse 行 | 无 run 注入 | 事件照记（宿主挂点）——良定义降级同 cr-1182 |
| timer 条目无 tripPolicy | keep（缺省） | 现行为 |

**timer 判定链与 presence 是软耦合**：timer-health 与 arm 通过文件读 + 软取，presence 行缺席不炸、不静默丢信息（读不到 = 判定面退回电源窗解释，行为等同 cr-1459）。

### 1.4 隐私上界

| 层级 | 隐私敏感度 | 误判代价 | 裁决 |
|---|---|---|---|
| 手动声明 | 低 | 低 | **做**（P0/P1 主体） |
| 机器行为推断 | 中 | 中 | **做**（powerEvent/netMonitor 已有源，归观察层不归声明层） |
| 日历 API | 高 | 高 | **暂不接**（草案 §5.3 硬约束继承） |

P2 推断层只允许产出「向用户提议声明」，不允许直接写 truth——推断层永远不成为 fusion 的第三输入（与 §1.2 两层裁决相容）。

## 2. 三层消费面

### 2.1 P0：归因参照系（timer-health 读 trip）

**改 4 处，全部只读——不改任何现有行为：**

| # | 改动点 | 内容 |
|---|---|---|
| 1 | `scripts/timer-health.cjs` | 窗口读 `meta/presence.json`（新 helper loadTrips）；新增 `EXPECTED-TRIP` 判定——空窗重叠 trip 窗（重叠时长不低于空窗 50% 或 10min 下限，与电源窗判据同构）时：**抵扣 ASLEEP、不出 issues、行内标 expected-trip**；行尾新增 `EXPECTED-TRIP <n> 天 @<from>~<until>` |
| 2 | `apps/host/timer-health-check.ts` | `TimerHealthReport` 类型加 tripWindows 投影；needsAttention 判据不变（trip 解释的不进 issues） |
| 3 | `ac-system-events` | `renderSystemEvent` 增 presence case（trip 声明/结束人读句） |
| 4 | 测试 | `apps/host/tests/timer-health-check.test.ts` 增用例：**回放草案 §8 的 11-27~11-30 误诊链**——trip 窗覆盖断档则无 issues |

**验收硬标准（沿用草案 §8.2 教训）**：归因工具的验收不是「能跑通」，是**拿已知答案回放**——fixture 造 trip 声明 + audit 断档，断言输出 EXPECTED-TRIP 而非 UNDER-FIRE。电源窗双源不一致（12:54 vs 13:08）在 fixture 里显式覆盖。

### 2.2 P1：调度面（tripPolicy）

**裁决：路径 B（tripPolicy），gates 不动。**判据与草案一致：门是过滤（通过/不通过），「trip 期怎么办」是策略（跳过/延后/补跑/加密）——语义不同层。另有一个草案未点破的**纯度根因**：`gatesPass` 是确定性纯函数，全仓三处消费（timers 行 fire、timer-face preview、测试）；塞进状态门 = 每处签名都加「presence 快照注入」参数，纯度破坏是全调用面的，收益不成比例。

策略挂在 TimerEntry 上（与 `missed` 同层——`missed` 先例证明「停机期策略」就是条目级词汇）：

```ts
tripPolicy?: {
  whenAbsent: 'keep' | 'defer' | 'catchup-all' | 'boost'
}
```

| 值 | 语义 | 与 missed 的分工 |
|---|---|---|
| `keep`（缺省） | 照常投递 | 行为面 = 现状，零迁移 |
| `defer` | trip 在场则不投、**唤醒顺延到恢复后一刻** | missed 管「唤醒时机器关着」的补跑；tripPolicy 管「机器开着但用户在 trip 中」的主动调频——同一台机器不同成因 |
| `catchup-all` | 同 `missed: catchup-all` 语义，trip 期栅格不消费 | 显式组合词（缺 catchup-all 时 trip 期照跑） |
| `boost` | trip 期加密（行程提醒类反向需求） | 缺省每 1h 一次栅格加抖，防轮询 |

**语义上界（P1 立法）**：tripPolicy 只影响**时间触发的投递节律**，不按内容判定——语义判断归 run（cr-1164 哑触发层的根本约束）。P2 之前不做「跳过早间类」（那是内容判断，需 per-entry 词表——配置面失控，且「早间类」的分类者也是 Agent 的主观判断）。草案 §3.2 表「降频跳过早间类」的期望行为，在 tripPolicy 下的正确表达是 `defer`（条目创建时由 Agent 按自身语义选策略，而非系统分类条目）。

实现落点（`ac-host-rows/src/timers-row.ts`）：

```
arm() 内两处现算 plan 前插入 evaluateTripPolicy(entry, now)：
  tripPolicy 未声明 → 原 plan（缺省零改动）
  defer：plan.due 前置 trip.until（下一刻 = max(next, trip.until + 5m 缓冲)），
         cause 仍 time；栅格在 trip 内不消费，直至下次 fire 重排
  boost：plan.due 缩到 now + min(next−now, 1h)（抖动 ±5m 防整点轮询）
  catchup-all：missedOf 已覆盖语义——arm 计算的 catchup 格在 trip 窗内照常，
         变化仅在 trip 窗内的栅格不记为 fired（fireInner 记账处查 evaluate）
```

P1 不新增 gates 词汇、不改 `gatesPass` 签名、不新增事件目录（宿主内消费，不进跨进程事件面）。

### 2.3 P1：通知面（攒批 + 延迟）

现状：`notify` 即发即忘（`notifySend` 无暂存）。

裁决：**攒批走宿主内存队列（outbox 语义，不落盘）**。判据：通知的 retry 责任已在 `ac-post-office` outbox（at-least-once，落盘在邮局层）；inbound 攒批再落盘 = 与 outbox 双写语义重复。攒批只在「人不可达但机器在跑」这一窗口有意义——它随宿主生命周期生死，落盘复活后由 outbox 兜底。

```
notifySend 前置快照查询（presence 行软取）：
  expectReachable 不为 false → 直发（现状）
  expectReachable 为 false → 入队（per-(channel,openid) 摘要队列）
    · 恢复（reachable 翻 true 或 trip 结束）→ 合并 flush（一条摘要投出）
    · 上限：每队列 20 条，超出丢最旧并记 presence 事件一帧（fail-loud 留痕，不静默丢）
    · 队列零存活期（宿主重启清空）——跨重启投递由邮局 outbox 兜底
```

**软降噪验证**（草案 §5.2）：每个入队/丢弃动作都落 `meta/system-events.jsonl` 一帧（payload 带 action 与摘要）——不推送不等于无记录，随时可审计。

### 2.4 与 ac-env-pulse 的关系

不复用其注入通道（env-pulse 的水位语义是「自上次活跃后」，与 presence 快照查询语义不同层）；**共用 `ac-system-events`** 事件日志——presence 行在声明/翻转/攒批入队时 append `kind: presence` 行，env-pulse 的 delta 注入天然把它带进下次 run 的「[系统状态]」段（kind 开放词汇的既有容错面：未知 kind 也有可读渲染）。归因（timer-health 子进程）不依赖注入——直接读 `meta/presence.json`。

### 2.5 声明链路：用户 → Agent → 全局写口

trip 是**全局状态**（一个用户一份），而消息入口与 Agent 是多个——「谁有权写、怎么防误写、Agent 怎么知道该写」必须立法，否则做成「任何 Agent 的任何 run 都能改全局在场预期」。

**写面唯一收敛**：`trip` 工具（`ac-presence-row` 的 trip-face 贡献行）是 trips 数组的唯一写口；它内部走 agents 编辑面写 `meta/presence.json`——与 timer.json 同一单写者纪律（多 Agent 并发写全局文件 = 丢更新 + 互相覆盖，先例是 agents 编辑面收口的动机本身）。

**权限面：risk 挂 ask**（`ac-permission-gate` 既有机制，零新词汇）：

| 环节 | 机制 | 依据 |
|---|---|---|
| Agent 决定写 | run 语义判断（「用户在说行程」由模型判，不进触发器） | cr-1164 哑触发层同款分工 |
| 工具调用 | `def.risk = () => 'ask'` → 有人会话弹审批卡（payload 含 from/until/expect 三属性全文——**知情授权**）；无人桶（self/agent~agent 唤醒）按 D7 fail-closed 拒绝 | cr-1066 决策序第 5 格 |
| 用户批准 | durableInteraction 审批卡批准 → 写入 → 返回回执 + 下次触发点预览 | 现有审批链 |
| 用户拒绝 | 拒绝即无写入——全局预期不被任何 Agent 单方面改写 | |

写全局状态挂 ask 的理由：影响的不是本 Agent 的条目，而是**全部 26 条定时 + 归因判定 + 通知路由**——影响面跨 Agent，弹卡一次的成本远低于误写的排障成本。会话键 approval 四档（cr-1261）允许用户预授权免卡——知情面不变。

**信息面（怎么帮用户设置）——读面全开放，无需新机制**：

```
用户（任意会话）说「11-27 到 11-30 我在呼和浩特」
  → Agent run：自然语言理解（模型既有能力）
  → trip 工具 declare（from/until/expectOnline/expectReachable/tz 由 Agent 从对话推断，
    拿不准就用 ask_questions 向用户补问——分叉类型表见草案 §3.2）
  → 审批卡（知情确认）→ 落盘 + presence 事件（下次 run 系统状态注入可见）
  → Agent 可用 trip(action:"status") 回读核对（status 含 fusion 快照 + 生效声明 + 观察窗）
```

「Agent 怎么知道有这个工具」：trip 工具描述 + `GUIDELINES` 段（timer-face 同款贡献形态）写明「用户提到行程/出行/休假时主动用 trip 声明」——指引归工具描述，语义判断归 run。

**冲突写（两条并存声明）**：trips 数组允许重叠（先后两条都是真声明）；fusion 求值取**最新一条**（数组尾 = 最新声明）。不做合并/互斥校验——重叠窗内归因判定两窗都解释（更宽的参照系只会少误报不会多误报），调度取最新意图。用户说「行程取消了」= clear（显式按 id 或最新一条）。

**过期信号**：声明过期（until 已过）不自动删——归因面回看历史窗需要它（EXPECTED-TRIP 判定读的就是过期声明）。presence 行 sweep 时给 stale-in-future 超过 7 天的过期声明落一帧事件（提醒可 clear），P1 不做自动清理。

## 3. 落点总表（域深设计必含）

| 件 | 归属 | 落点 | 批次 |
|---|---|---|---|
| trip/presence 词汇 + fusion 纯函数 + 窗口解析 | 纯库 | 新包 `packages/ac-presence-core`（零 cordis 依赖——evaluate/loadPresence/窗口解析/重叠计算） | P0/P1 |
| presence 机器采集 + 快照服务 | 宿主服务行 | 新包 `packages/ac-presence-row`（服务键 presence；netMonitor 软取、postOffice、config；Windows 电源事件读、翻转事件） | P1 |
| trip 声明工具 | 宿主能力面贡献行 | `ac-presence-row` 导出 `makeTripFaceRow()`（trip 工具：declare/clear/status，声明校验过 presence-core；risk 挂 ask——§2.5；经 hostFaceRegistry 注册——timer-face 同款 + GUIDELINES 段） | P1 |
| 归因判定 | 脚本 + 宿主自检 | `scripts/timer-health.cjs`（EXPECTED-TRIP）+ `apps/host/timer-health-check.ts`（投影） | P0 |
| tripPolicy 策略 | 调度核心 | `packages/ac-timer-core/src/index.ts`（词汇+校验）+ `ac-host-rows/src/timers-row.ts`（arm/fireInner）+ `ac-host-face/src/timer-face.ts`（set 参数） | P1 |
| 通知攒批 | 通知面 | `ac-inbound-row/src/service.ts` notifySend 前置快照查询（软取 presence 服务，行缺席直发） | P1 |
| 事件渲染 | 注入通道 | `ac-system-events` renderSystemEvent 增 presence case | P0 |

行资格三问（R0b）：presence-row 服务插槽有独立消费方（timer 归因/调度、notify、trip-face）成立；摘除有良定义降级（§1.3 表）成立；独立装载是有意义决策（对机器依赖敏感的用户可只装归因面）成立。`ac-presence-core` 是纯库——不立行。

## 4. 实施阶梯（测试标准 + 验证目标）

| 批 | 内容 | 测试标准（过程门） | 验证目标（目的态） |
|---|---|---|---|
| P0 | trip 声明文件 + timer-health EXPECTED-TRIP + presence 事件渲染 | `pnpm typecheck && pnpm test:unit && pnpm check:deps` + 定向 lint + `npx vitest run apps/host`（回放 fixture） | 草案 §8 三条已知答案（11-28 开车 / 11-29 待机 / 11-30 现代待机）在有 trip 声明的 fixture 下**零 issues**；无 trip 声明时输出与 cr-1459 逐字节不变（回归护栏） |
| P1-a | ac-presence-core 纯库 + ac-presence-row 采集行 + trip-face | 同上 + `npx vitest run packages/ac-presence-core packages/ac-presence-row` | 摘 presence 行全链不炸（软取降级）；trip 工具 declare/clear 声明落盘 + 事件落账；**无人桶（agent~agent 唤醒）调 trip declare 被拒（D7），有人会话走审批卡**（§2.5 链路用例） |
| P1-b | tripPolicy（timer-core 词汇 + timers-row arm/fireInner + timer-face 参数） | 同上 + `npx vitest run packages/ac-timer-core` + `pnpm test` 全量（动契约词汇则装配链 e2e 在列） | 缺省 keep：26 条存量条目行为逐字节不变（无 tripPolicy 字段即旧行为）；defer/boost 有单测覆盖 |
| P1-c | notify 攒批 | 同上 + `npx vitest run packages/ac-inbound-row` | unreachable 期 notify 入队可查（事件帧）；恢复后合并投出 |
| P2 | 推断层 | 待评估 | 推断只产出「提议」，不写 truth |

### 通用红线

- 动 `packages/` 验证阶梯全走仓库根；改 `host.yml` 基座或 ac.rows → 升 `# ac-base-version` 戳 + `node scripts/gen-row-catalog.mjs`。
- 装载行源码改动后需运行时生效 → `restart_host`（presence-row / timers-row 均宿主侧）。
- 日期一律真实日历日；CR 先登记后动手。

## 5. 场景矩阵（对草案 §3.2 行程类型表的机制响应）

| 行程类型 | 声明 expectOnline/expectReachable | tripPolicy 消费 | 通知面 |
|---|---|---|---|
| 飞行中 | false/false | defer（唤醒顺延落地后） | 攒批 |
| 高铁 | true/true（间断网由 netMonitor 兜底） | catchup-all（每格有意义） | 攒批（断网窗自动） |
| 自驾 | true/false | keep + `missed: catchup-all`（关键告警经攒批恢复后投） | 攒批 + 事件审计 |
| 异地办公 | true/true | keep（**不降频**——布尔模型会误伤的场景） | 直发 |
| 在家休假 | true/true | defer（内容取舍归 run——Agent 创建条目时选） | 直发/攒批由 reachable 决定 |

矩阵证明：三属性声明 + 条目级策略覆盖草案 §3.2 全部分叉——「异地办公不降频」靠 keep 缺省（非「在家」判定），「飞行攒着落地补」靠 defer + missed 组合。

## 6. 草案承接说明

本文取代 `presence-aware-scheduling-plan.md`（cr-1473）的「待深度分析」状态：其 §1～§5 的问题定性、设计判断与硬约束全部继承为本文裁决依据；其 §7 七个开放决策点已全部裁决（见 §0 速查表）；其 §8 证据链固化为 P0 验收 fixture。P0 落地后随批归档该草案。

补充（cr-1476）：草案未覆盖的「声明链路」（全局状态 × 多 Agent 写口）在 §2.5 立法——用户消息入口任意，写权经审批卡收敛，读面全开放。

（完）
