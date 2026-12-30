# 系统告警通道调研与优化方案（alert-channel-improvement）

- 时间：2026-12-31 00:40–01:00（+08:00）
- 触发：风栗 12-31 00:39 反馈「告警通道得改进优化一下，之前设计得太过简单」；今晚实例为同一会话（conv `01a2c6ca-6e96-7d1c-8a2b-dcbe6ab27526`）在 `zai-coding-cn` 上 23:29 / 23:39 连续两次 run 异常中止（ETIMEDOUT → alert #86 / #88），每条单独投判定会话、判定会话读会话后手动 resolve 闭卷；前一天同型 #82 / #84（ECONNRESET）。
- 口径：判定会话已收到用户口径——GLM(`zai-coding-cn`) 慢/不稳属已知常态噪声，不劝换模型。
- 范围：**只读调研 + 方案设计**（未改代码、未开 CR、未 push）。
- 证据坐标：`packages/ac-alerts/src/*`、`packages/ac-inbound-row/src/{service,config,face}.ts`、`packages/ac-shell-rows/src/system-status.ts`、`apps/host/timer-health-check.ts`、`docs/design/platform/alert-channel.md`、数据根 `workspace/home/meta/alerts.jsonl`（89 行全量）、`workspace/home/reception/sessions/01a224ab-…/messages.jsonl`（判定会话实录）、`workspace/home/config.json`（`inbound` 与 `settings`）。

---

## 一、现状：告警枢轴怎么工作

### 1.1 枢轴与装配

| 关注点 | 位置 |
|---|---|
| 告警枢轴服务行 | `packages/ac-alerts/src/service.ts`（`AlertsService`；装配 `apps/catalog/profile/host.yml` 行 `alerts` / `alerts-face`） |
| 归类纯函数 | `packages/ac-alerts/src/classify.ts`（复用 `ac-error-core` 的 `classifyLlmErrorText`） |
| 去重 / 冷却 / 折叠 | `packages/ac-alerts/src/backoff.ts`（`AlertLedger`，`(kind, subject)` 为键） |
| 配置与缺省 | `packages/ac-alerts/src/config.ts` + `global-config.ts`（`settings.alerts.{enabled,routes,cooldowns,maxPerHour}`，缺省值即兜底常量） |
| 契约 / 事件 | `contract.ts`（`AlertKind = quota \| auth \| rate-limit \| run-error \| shell-crash`）、`events.ts`（`alert/raised` 帧，经 `ac-wire-format` 直转前端） |
| 判定者闭卷工具 | `packages/ac-alerts/src/face.ts`（`resolve_alert{alert_id, note}`，`gate.agents = inbound.reception.agentId`） |
| 入向通道 system 虚拟通道 | `packages/ac-inbound-row/src/service.ts` `deliverSystem` / `systemChannelReady`；`config.ts` 缺省 `allowFrom:['system']`、`mergeWindowMs` 缺省 1200ms |
| 运行态证据 | `meta/alerts.jsonl`（append-only，宿主单写者）、`reception/sessions/<conv>/messages.jsonl` |
| 文档正本 | `docs/design/platform/alert-channel.md`（cr-1984 / cr-2015） |

### 1.2 事件源（谁会产生告警）

| 源 | 采集点 | 归类 | 主体 subject | 缺省路由 |
|---|---|---|---|---|
| run 收束 error（`run/settled` 投影行，`post-office/frame-projected`） | `service.onFrame` → `signalOfRunSettled` | `classifyLlmErrorText`：`LLM HTTP 401/403`→`auth`；`429`（耗尽文案）→`quota`，否则 `rate-limit`；`402`/余额文案→`quota`；`5xx`/`408`→`SERVER`；其余 HTTP 4xx→`INVALID`；**无 `LLM HTTP` 前缀 → `UNKNOWN`** | 额度三词 = `provider`；其余（SERVER / INVALID / UNKNOWN）一律 `run-error`，= `agentId` | `quota/auth/rate-limit` = notify-only；`run-error` = judge |
| 宿主监护事件（`host/supervise-event`） | `service.onSupervise` → `signalOfSupervise` | `declared-dead(heartbeat-lost)` / `shell-exit`（非 0、非 42） / `circuit-broken` → `shell-crash` | `agentId` | judge |
| timer-health | **不进告警枢轴**——`apps/host/timer-health-check.ts` 发现未解释空窗只写 `system-events.jsonl` 全局系统事件 `kind=timer-health`，进各 Agent 的 `[系统状态]` 注入（例：#88 判定 run 的注入里可见「23:37 [系统事件] timer-health」） | — | — | — |
| 其它 | 无。net-monitor（DNS / 无网卡）、180s 无进展超时、流 `finish_reason=error`、model 路由失败都只是 `run/settled` 文案，统一落 `run-error` | | | |

不告警：`completed` / `interrupted` / `max-steps` / `veto`；`idle-exit`；`adopted` / `respawned`（`adopted` 若脱离重拉链则作为健康信号）；**判定会话上的收束行**（`inbound.isReception(conv)` 判——回环防线；其 error 仅用于 `judgeDegraded` 回锚，仅认 QUOTA/AUTH）。

### 1.3 告警 id 与去重键

- **去重键**：`alertKeyOf(kind, subject) = kind + '|' + subject`（`backoff.ts:17`）。对 `run-error` 就是 `run-error|__creator__`——**不含 provider、不含错误签名、不含会话**。额度类按 provider（N 个 Agent 同挂合并）；`run-error` 按 agent（同一 agent 不同会话/不同 provider/不同错误全部合并进同一开卷）。
- **alertId**：`'al-' + issueRequestId()`（UUID v4 随机），在**开卷**时签发；`resolved` 后同键再出是**新卷、新 alertId、level 归 0**（`backoff.ingest` 仅在 `open` Map 里找当前卷）。
- **状态机**（`AlertLedger.ingest`）：
  - `raised`：无开卷 → 签发 id、`count=1`、`level=0`、`dispatchedAt=now`，处置一次；
  - `repeat`：距上次处置 < `ladder[level]`（缺省 5m/15m/1h/6h）→ `count++`、`lastAt` 前移，**只记账不处置**；
  - `escalated`：冷却过期后复现 → `level` 进位封顶、再处置一次；
  - `resolved`：健康信号（`reason:'healthy'`）或判定者 `resolve_alert`（`reason:'judge'`）→ 闭卷；
  - `degraded`：判定会话收束 error ∧ QUOTA/AUTH → 最近投递的卷 `judgeDegraded`，此后只 notify-only。
- 账行里 `AlertRecord` 只存最近一次的现场字段（`agentId/conv/run/provider/detail`），**不保留多次发生的列表**；`alert/raised` 帧在 raised / escalated / degraded 时发（repeat 不发）。
- 关键盲点：**闭卷即失忆**。冷却窗从「上次处置时刻」起算且**只对开卷生效**；`resolved` 后立刻再失败，直接 `raised` 新卷（level 0、无任何抑制窗）。

### 1.4 投递路由

| 路由 | 条件 | 动作 |
|---|---|---|
| notify-only | 缺省额度三词；或 judge 被截流（入向通道行缺席 / system 通道未配置或已停 / 本卷 `judgeDegraded` / 本小时判定信 ≥ `maxPerHour`=6） | 只写账 + `alert/raised` 帧 |
| judge | 缺省 `run-error` / `shell-crash`，或 `settings.alerts.routes.<kind>='judge'` 显式开启 | `inbound.deliverSystem(判定信, { msgId: 'alert-<alertId>-<level>' })` |

- 判定信正文（`service.letterOf`）：`[系统告警 #seq] 类 · 主体`、首次/最近/累计次数/第几次通知、`agent/conv/run/provider`、错误文案（≤500 字）、处置说明 + `alert_id=…`。
- 入站链：system 虚拟通道（`adapter:'system'`）→ 白名单（缺省 `['system']`）→ 幂等（`msgId = alert-<alertId>-<level>`，同卷同级重投被配对表去重）→ 判定信 `origin:'inbound'`，投给全局判定 Agent（`inbound.reception.agentId` = `admin`）。**告警信与 IM / WebUI 消息共用同一判定会话、同一本任务账。**
- 判定输入附 system 分支指引（`ac-inbound-row/src/service.ts:1648-1657`）：可 `dispatch_task` / `send_reply` / 直接作答，处置后 `resolve_alert{alert_id}` 闭卷，不向来源提问。
- **出口（egress）**：当前 `workspace/home/config.json` 里 system 通道配了 `egress:{channel:'qq-main', openid:'70EBBE…8141'}`（= redirect 到运营者 QQ）；`webui` 通道未配 egress（= none，只落通信卷）；`qq-main` 为 self。即判定者每次对告警的终稿/`send_reply` 都会**主动转送到运营者 QQ**。
- 其它路由参数：`maxPerHour=6` 全局闸只统计成功入站的判定信；`mergeWindowMs` 缺省 1200ms（system 通道未显式配置）——对 10 分钟量级的复现完全无效。

### 1.5 `resolve_alert` 与「健康信号自动闭卷」

- `resolve_alert`：宿主能力面工具，门控 = 入向判定者；`alert_id` 显式必给（run meta 无告警锚）；回执带 `resolved` 行 + 当前全部 `open[]`；`reason='judge'`。
- 健康自动闭卷（`service.onHealthy` / `onSupervise` + `healthyFor`）：
  - 任意 `run/settled` `finish==='completed'` → 对所有开卷告警判 `healthyFor`：`quota/auth/rate-limit` 看 `view.provider === subject`；`run-error/shell-crash` 看 `view.agent === subject`。
  - `adopted` 且**脱离重拉链**（不在 `respawnPending` 里）→ 闭卷该 agent 的 `shell-crash`。
  - 注意：健康判定**先于** `isReception` 过滤执行——判定会话自身的 completed 也会触发复位；`run-error` 按 agent 匹配意味着**同 agent 另一个无关会话的一次 completed** 就会把本卷闭掉（例：#841af 0.33 分钟即 healthy 闭卷），而同一个出问题的会话继续坏着也不影响它已闭卷；反之如果该 agent 没有别的 completed run，就永远等不到 healthy，只能靠判定者手动闭。

### 1.6 现状无分级 / 无聚合 / 无静默 / 无统计

- 只有 5 个 kind + 2 个路由，没有「要不要打扰人」的 severity/level 概念（level 是冷却阶梯位，不是严重度）；
- 聚合只有「开卷内的 repeat 计数」，且 `repeat` 不通知、结卷后归零；
- 没有静默窗（quiet window / suppression）、没有跨卷 reopen、没有聚合摘要信；
- 没有按 provider / agent 维度的统计（仅 `system_status` 的 `host` 分区会尾部折叠 `alerts.jsonl` 读开卷数与前若干条 item；`alert/raised` 帧前端**不消费**）；
- `timer-health` 不走告警通道，只进系统状态注入。

---

## 二、今晚实例与实测数据（按头痛点说话）

### 2.1 今晚 #86 / #88 时间线（`meta/alerts.jsonl` + 判定会话实录）

| 时刻（+08:00） | 事件 |
|---|---|
| 23:29:41.556 | `run-error` raised，alert `al-5cb087e8`，agent `__creator__`，conv `01a2c6ca-…`，provider `zai-coding-cn`，detail `fetch failed ← ETIMEDOUT:`；route=judge，`dispatchedAt=23:29:41` |
| 23:29:43–44 | system 通道入站，判定会话（admin）起 run `run-inbound-4249b1a7`；上下文 ≈ 70K token；调 `read_conversation` 读整个 conv，再调 `resolve_alert` |
| 23:29:56.976 | `resolved` `reason=judge`（开卷→闭卷 **15.4s**）；判定者在同一轮回了一条给运营者的说明（经 system egress redirect 发到 QQ：「告警 #86 已登记闭卷……单次上游瞬时故障，我不代派」） |
| 23:39:31.320 | 同 conv、同 provider、同错误签名再次 `run-error` raised，alert `al-d88b5d5d`（**因为 #86 已 resolved，这是全新卷：新 id、level=1 归 0、count=1**） |
| 23:39:34–36 | 再次入站判定会话，起 run `run-inbound-6103489b`，再读一次 `read_conversation`，再 `resolve_alert` |
| 23:39:43.455 | `resolved` `reason=judge`（**12.1s**）；又回一条近乎重复的 QQ 说明（「同一个会话又在 zai-coding-cn 上因 ETIMEDOUT 中断……今晚连续超时两次，属于上游瞬……」） |

判定会话上下文与消耗（`reception/sessions/01a224ab-…/messages.jsonl`，usage.total 累计值）：
- #84 后累计 66,534；#86 两次模型步 → 71,605（**+5,071 token**，2 次 LLM 调用，prompt ≈ 70K 全量回放）；#88 → 76,522（**+4,917 token**）。两条告警合计 ~10K token、4 次 LLM 调用、2 次全量会话读、2 条给运营者的 QQ 消息。
- 判定会话的结论两次都是同一句「单次上游瞬时故障，不代派，已闭卷」——**这是确定性的模板答案**，不需要 LLM 每次重新读会话下判断。

### 2.2 全量账统计（`alerts.jsonl` 89 行，自 12-20 起）

| 维度 | 数字 |
|---|---|
| 事件行 | raised 37 / repeat 11 / escalated 7 / resolved 34 |
| resolved 缘由 | **judge 22** / healthy 12 |
| 按 kind（含全部行） | `run-error` 70、`quota` 10、`rate-limit` 7、`auth` 2 |
| raised 路由 | judge 28 / notify-only 9 |
| raised run-error 错误签名（30 条） | `finish_reason=error` 9、`180s 无进展超时` 6、`ETIMEDOUT` 6、`ECONNRESET` 3、`net-monitor` 3、`CONNECT_TIMEOUT` 2、其它 1（model 路由失败） |
| run-error provider 分布 | zai-coding-cn 13、deepseek 10、zai-coding-cn-addon 6、无 provider 1 |
| raised 主体 top | `__creator__` 19、`__standard__` 5、`zai-coding-cn-addon` 4、`news` 3 |
| judge 闭卷耗时 | 22 条中 21 条 < 5.6 分钟（中位 ~0.3 分钟，全是「看一眼→瞬时故障→闭卷」）；healthy 闭卷里额度类可挂 68–2322 分钟 |

结论：**近九成（30/37）开卷是上游瞬时网络/流错误，全部打进 `run-error` 一锅，全部走 judge，判定者几乎全部秒关**。这就是「设计得太过简单」的实锤。

### 2.3 痛点清单

| # | 痛点 | 今晚实例 / 数据 |
|---|---|---|
| P1 | **上游瞬时故障与真平台故障混为一类**：分类只按 `LLM HTTP <status>` 前缀，非 HTTP 文案（ETIMEDOUT / ECONNRESET / 180s 超时 / 流中止 / net-monitor / DNS）全落 `UNKNOWN` → `run-error`，与「model 路由错 / 配置错」等真问题同路由；且 `SERVER / INVALID / UNKNOWN` 三个 `LlmErrorTextKind` 在归类里被压扁成同一词 | #86/#88 都是 `fetch failed ← ETIMEDOUT:`，落到 `run-error` 后直接 judge |
| P2 | **同源短时重复不聚合**：去重键 `run-error|agentId` 太粗（不含 provider / 错误签名 / 会话），而闭卷即失忆——**跨卷零记忆**，冷却阶梯只对开卷生效；判定者秒关后 10 分钟内再犯就是一张全新告警信 | #86 23:29 → #88 23:39（9m51s，同 conv / 同 provider / 同签名）开了两个 alertId，冷却 5m 没起任何作用；全量 37 次 raised 中至少 6 对属于同 provider 同签名 10 分钟内复现（#82/#84、#86/#88、#55、#68–76 等） |
| P3 | **每条都单独叫醒判定会话、还逼它读会话上下文**：每卷一次入站 = 判定会话一次全量上下文 run（~70K token prompt + 2 步），判定者还得调 `read_conversation` 才能说清「跑了几步、卡在哪、要不要续派」；答案几乎总是「单次上游瞬时」 | #86 / #88 各起一次判定 run（+5,071 / +4,917 token，4 次 LLM 调用），读两次同一个会话；#84 同类再来一次 |
| P4 | **判定终稿经 system 通道 redirect 直接发运营者 QQ**：每条告警换一条近重复的 QQ 消息，内容还是「已闭卷 / 瞬时故障」；#86 与 #88 两条内容 80% 重复 | 23:29:59、23:39:45 运营者 QQ 各收到一条说明；无人值守时段也照样发 |
| P5 | **健康自动闭卷覆盖面弱且语义不准**：`run-error` 按 agent 判健康——同 agent 任何会话的 completed 就能关卷（可能误关仍在坏的会话），而坏 agent 没别的 completed run 时永远等不到 healthy；且没有「安静 N 分钟自动闭卷」的兜底 | 12/34 靠 healthy，22/34 靠判定者手动；#841af 0.33 分钟就被 healthy 关；#68–72 写了 5 次只有 healthy（4.48 分钟）；quota 类一挂 68–2322 分钟 |
| P6 | **缺分级 / 静默窗 / 聚合摘要 / 维度统计**：没有「该不该打扰人」的 severity；没有 per-key 静默窗或 reopen 窗口；没有「N 次同类 → 一条摘要」；没有按 provider / agent 的成功率、次数、耗时的任何汇总（`system_status.host` 只看开卷尾部）；`alert/raised` 帧前端无人消费；`alerts.jsonl` 无轮转 | 运营者问「GLM 今晚到底抖了几次 / 哪个 provider 在拖后腿」——目前只能肉眼翻 89 行 jsonl |
| P7 | **timer-health 等旁路告警不进同一账本**：定时断档只写 system-events（进 `[系统状态]` 注入），和告警账本分家，无统一视图/统计 | #88 的注入里就有「23:37 [系统事件] timer-health」，但 `alerts.jsonl` 与告警通道里没有它 |
| P8 | **配置键太粗**：`routes` 只有 5 个 kind × 2 路由；不能「zai-coding-cn 的 ETIMEDOUT 先静默、30 分钟超阈值再摘要」；`cooldowns`/`maxPerHour` 都是全局单组 | `config.json` 里 `settings.alerts` 根本没配，全靠缺省 |

---

## 三、优化方案（三档）

> 设计原则对齐仓内既有裁决：仍守「系统只记账不拆解」（不自动重启 / 不切 provider）；仍走入向通道与判定者（无人在场的触发源必经判定的架构分界线不变）；仍以 `meta/alerts.jsonl` 为唯一事实。改动集中在 `ac-alerts`（枢轴），尽量不碰入向链核心。

### 3.0 先定规则：分类 · 分级 · 阈值（三档共用同一分类模型）

在现有 `kind` 之上加两个正交字段：

- **`origin`（归属）**：`upstream`（上游/网络/模型服务侧）/ `platform`（平台内部：壳崩溃、判死、熔断、路由/配置错）/ `account`（额度、鉴权——需运营者动作）。
- **`severity`（要不要打扰人）**：`info`（只记账）/ `warn`（摘要给判定者）/ `actionable`（给运营者 / 升级）。

| 错误签名（从 `detail` 经 `ac-error-core` 派生，不写第二份正则） | origin | 缺省 severity / 路由 |
|---|---|---|
| `ETIMEDOUT` / `ECONNRESET` / `UND_ERR_CONNECT_TIMEOUT` / DNS / net-monitor（`isTransientNetworkError` 词表，`ac-error-core` 已有） | upstream | info → **notify-only（记账 + 聚合）**；同键 30min 内 ≥3 次 → warn → **聚合摘要给判定者一次** |
| `LLM 响应超时（180s 无进展）`、流中止 `finish_reason=error`、`HTTP 5xx` / `408` | upstream | 同上 |
| `HTTP 429` 非耗尽（限流，可重试） | upstream（provider 级） | info → notify-only；按 provider 聚合，≥5 次/30min → warn 摘要 |
| `HTTP 429` 耗尽 / `402` / 余额文案（`QUOTA`） | account | actionable → notify-only 记账 + **运营者摘要（带重置时间）**；不叫判定会话 |
| `HTTP 401/403`（`AUTH`） | account | actionable → 运营者摘要（凭据失效需人） |
| `shell-crash`：`declared-dead(heartbeat-lost)` / `shell-exit` 非 0 / `circuit-broken` | platform | `heartbeat-lost`/`shell-exit`：warn → judge（聚合后）；`circuit-broken`：**actionable → 直接升级运营者** |
| 非 HTTP 且非以上（model 路由失败、配置错、未知） | platform | warn → judge（首个即投，不静默） |

- 实现落点：`classify.ts` 新增 `errorSignatureOf(detail): { origin, severity, sig }`（复用 `classifyLlmErrorText` + `ac-error-core` 的瞬时网络词表 `isTransientNetworkError`/内部码集）；`AlertKind` 保留向后兼容（账行旧数据仍可折叠），新字段在 `AlertRecord` 追加。
- 明确口径：**GLM(`zai-coding-cn`) 慢/不稳 = 已知常态噪声**——在 `settings.alerts` 支持 per-provider 覆盖（如 `providerOverrides: { 'zai-coding-cn': { transientSilent: true, warnThreshold: 5, windowMs: 30*60_000 } }`），该 provider 的上游瞬时**默认全程 info，不进判定、不推 QQ**，只在 WebUI 面板 / 日报里计数；不劝换模型。

### 3.1 档 A：最小改动（只动 `ac-alerts`，约 1–2 人日）

**目标**：把「上游瞬时」从 judge 路由里摘出去 + 同源 30min 聚合 + 安静窗自动闭卷；不新增 UI、不改入向链、不改基座行（若只加配置键且进 `global-config.ts` 需重跑 `gen-row-catalog`）。

| 改动点 | 内容 |
|---|---|
| 归类（`classify.ts`） | `signalOfRunSettled` 增加 `sig`（错误签名）与 `origin`；`run-error` 拆出 `origin:'upstream'` 子类；`UNKNOWN` 且是瞬时网络/超时/流中止 → origin=upstream |
| 去重键（`backoff.ts`） | 新增 `alertKeyOf` 变体：upstream 类键 = `upstream|<provider>|<sig>`（30min 聚合窗内合并为一个卷，记录 `occurrences[]`（ts/conv/run/agent 的环形缓冲，如最近 8 条）与 `convs[]` 去重列表）；`count` 为窗内累计。非 upstream 类保持 `(kind, subject)` |
| 聚合窗与闭卷 | ① 首次 `raised`；窗内每次复现 = `repeat`（count++、occurrences 追加，不通知）；② **安静窗自动闭卷**：定时器/惰性检查「距 lastAt ≥ `quietWindowMs`（缺省 30min）」→ `resolved(reason:'quiet')`；③ **跨卷记忆**：`resolved` 后保留 `recentClosed` 表（key→lastAlertId/closedAt/quiet 窗），窗内同键再发 → **reopen 同 alertId**（`event:'reopened'`, count++、level 保持），不签发新 id；④ 健康信号：upstream 卷改为「同 provider 出现 completed 且之后无新错误」→ healthy 闭卷（替代现在按 agent 的粗匹配，避免跨会话误关）；⑤ 判定者 `resolve_alert` 照旧可用（立即闭卷，并进入 reopen 静默窗） |
| 路由（`config.ts`/`service.ts`） | upstream 缺省 `notify-only`（只记账 + `alert/raised` 帧），**不唤醒判定会话**；`shell-crash`、非 upstream 的 `run-error`、`circuit-broken` 保持 judge；`routes` 兼容旧 5 键，新增 `routesByOrigin` / `providerOverrides` |
| 判定信 | `letterOf` 增补聚合摘要段：`累计 N 次（首次… 最近…）｜影响会话 M 个｜最近 5 次时刻/会话/运行`，正文直接带齐判定所需事实，并写明「摘要已含现场，无须再读会话；仅当需要确认是否续派时才 read_conversation」 |
| 测试 | `ac-alerts/tests`：classify 新签名表、backoff reopen/安静窗/聚合计数、service 完整链路（upstream 不投判定 / 阈值摘要 / reopen 同 id / healthy 按 provider）；e2e `apps/host/tests/e2e-host-alerts.test.ts` 补两条 |

- 改动面：`packages/ac-alerts/src/{contract,classify,backoff,config,service,global-config}.ts` + `packages/ac-alerts/tests/*`（+ 若动 `global-config.ts` 则 `node scripts/gen-row-catalog.mjs` 与 `host.yml` 版本戳不用动——globalConfig 走聚合投影）。
- 对今晚实例的效果：#86 与 #88 合并为一条 `upstream|zai-coding-cn|ETIMEDOUT` 卷（count=2，occurrences 两条 conv 相同），**不投判定会话、不读会话、不发 QQ**；30 分钟无新错自动 `quiet` 闭卷；若 30 分钟内同类 ≥3 次才发一条带摘要的判定信。
- 工作量：~1–2 人日；风险低，回滚只需恢复缺省路由。

### 3.2 档 B（推荐）：A + 分级路由 + 聚合摘要 + 判定降载 + 运营者视图（约 3–5 人日）

**目标**：把「告警 → 判定 → 运营者」做成有分级、有阈值、有摘要、可统计的通道，判定会话只读摘要、只在真需要判断时被叫醒。

| 面 | 内容 |
|---|---|
| 分级与阈值 | severity 三档（info/warn/actionable）进 `AlertRecord` 与 `alert/raised` 帧；阈值规则进 `settings.alerts`（`rules`: 每类 origin/sig 的 `firstRoute`、`digestThreshold`（次数/窗口）、`escalateThreshold`、`quietWindowMs`、`reopenWindowMs`、`providerOverrides`）；缺省见 §3.0 |
| 聚合去重键与窗口 | upstream：`origin|provider|sig`，**30min 滑窗**合并（窗从首现起或安静窗定义：采用「同键 30min 内合并、每 30min 至多一封摘要」）；记录 `occurrences[]`、`convs[]`、`count`；`repeat` 不发帧（或节流发）；窗末/安静窗发**一封聚合摘要** |
| 自动闭卷 | ① 安静窗（`quietWindowMs` 30min，upstream；platform 10min）到期且期间无复现 → `resolved(reason:'quiet')`；② 健康复位：同 provider / 同 agent 的 completed（且该卷 lastAt 之后）→ `resolved(reason:'healthy')`，upstream 卷只按 provider 判、避免误关；③ `circuit-broken` / `auth` 不自动闭卷（等人）；④ 判定者 `resolve_alert` 即关 + 进 `reopenWindowMs` 静默（窗内同键复现 reopen 同 alertId，不新开卷、不再投信，除非跨过 escalate 阈值） |
| 判定会话只读摘要 | ① 摘要信正文（`letterOf`）固定带：归类/分级/签名、累计与时间线（最近 5 次：时刻、conv、run、agent、耗时若可得）、影响面、默认建议动作（「已知常态噪声，仅存档」/「疑似平台故障，请判断」/「需运营者介入：…」）；② 提示词写明「本信为聚合摘要，现场已齐，不许为确认瞬时而 read_conversation；仅当涉及是否续派任务时才读该会话」；③ 明确「若判定为无需动作：只调 `resolve_alert` 即可，**不要 send_reply / 不产出给运营者的终稿**」（呼应 P4） |
| 收件路由策略 | 四条出口：`silent`（只落账 + 帧 + 面板计数，**不上行**）→ 缺省 upstream info；`judge-digest`（聚合摘要进判定会话，判定者默认静默闭卷，需动作才 `dispatch_task` / `send_reply`）；`operator`（运营者摘要——经 system 通道 egress redirect 或 WebUI 运营者前台，**只对 account/platform actionable 与跨阈值的持续故障**；一封摘要里列 N 条，不是 N 封）；`escalate`（`circuit-broken`、`auth`、持续 1h 以上的 provider 级失败 → 直接进运营者通道 + 判定会话，标记需人介入）。`maxPerHour` 保留为全局兜底闸，但按出口分开计数（判定信 / 运营者信） |
| 与现有 `resolve_alert` / 健康信号衔接 | `resolve_alert` 接口不变（`alert_id`、`note`），回执 `open[]` 增带 severity/count/occurrences 摘要；新增可选 `resolve_alert{scope:'key'}` 或按 alertId 即可（reopen 同 id 让 id 稳定）；健康信号闭卷写 `reason:'healthy'` / 新增 `'quiet'`（`AlertRecord.reason` 联合扩一值，向后兼容读）；`judgeDegraded` 保留 |
| timer-health 并入 | 可选（低耦合）：`ac-alerts` 新增一个源 `system-events` 或让 `timer-health-check` 发一个 `alert/signal`（`kind:'timer-health'`, origin platform, info）；缺省 notify-only 只入账，和 run-error 共用账本与统计。若不想碰 `apps/host`，档 B 可先留到档 C |
| 统计与视图 | ① `system_status` 的 `host` 分区加聚合：开卷数按 severity/provider 分组、近 24h 各 provider 的 raised/repeat/resolved 计数、最近 5 条开卷（含 count/severity）；② 新增只读派生 `meta/alerts-stats.json`（宿主启动时/每日汇总，或按需现算——单写者仍是宿主）；③ `alert/raised` 帧带 severity/count（前端现在不消费，档 B 可只做 WebUI 一个只读「内部告警」小面板：开卷列表 + 按 provider/agent 计数，档 C 完整做）；④ 日志：宿主日志按「状态迁移」打一行结构化（`[alerts] raised|reopen|escalated|resolved(reason) key=… count=… severity=…`），letter 保持短；`alerts.jsonl` 保留 append-only（统计可现算，轮转放档 C） |
| 测试 | `ac-alerts` 单测（规则表/阈值/安静窗/reopen/路由四出口/摘要信文案）+ `ac-inbound-row` 若改 system 分支提示词（`receptionText` 增「聚合摘要默认不回复」）+ `apps/host/tests/e2e-host-alerts.test.ts` 全链（含「#86/#88 式同源两次 → 零判定信、仅账本聚合」用例）+ `system-status` 用例 |

- 改动面：`ac-alerts`（主体，新增 `rules.ts`/`stats.ts` 纯域 + `service/backoff/classify/config/global-config/face/events`）、`ac-inbound-row/src/service.ts` 提示词小改、`ac-shell-rows/src/system-status.ts` 聚合段、`apps/host/tests/e2e-host-alerts.test.ts`；若进 `globalConfig` → `gen-row-catalog`；不新增基座行（`alerts`/`alerts-face` 行内扩展）。
- 对今晚实例的效果：两条 ETIMEDOUT 全程 silent 记账，0 判定 run、0 token、0 QQ 消息；运营者可在面板/system_status 看到 `zai-coding-cn / ETIMEDOUT ×2（conv 01a2c6ca）`；若夜里累计到阈值才发出一封摘要，判定者只看摘要、默认静默闭卷。
- 工作量：~3–5 人日（其中测试与 e2e ~1–1.5 天）；风险中低（动到入向提示词与 globalConfig 生成物，需按验证阶梯跑全量）。

### 3.3 档 C：完整（长期，约 1–2 周）

**目标**：把告警通道做成可持续运营的健康观测面（metrics + policy + UI + 日报），并补齐旁路源与治理。

| 面 | 内容 |
|---|---|
| 策略引擎 | `ac-alerts-policy` 纯库（或 `ac-alerts/src/policy.ts`）：声明式规则表（按 origin/sig/kind/provider/agent 匹配 → severity/route/阈值/安静窗），支持 per-provider/agent 覆盖（`zai-coding-cn` 常态噪声策略、`deepseek` 默认策略）；热更（`config/changed`）；规则自检（配置误写诊断并入 `system_status`） |
| 指标与统计 | 滚动窗口（1h/24h/7d）按 provider / agent / 错误签名 / 会话的：失败次数、成功率（completed / error）、告警开卷数、mean time to resolve；落 `meta/alerts-stats.json` 或按需实时算（账本仍唯一事实，stats 是可重建投影）；提供查询工具/WebUI 接口 |
| 聚合摘要 | 每 30min（或安静窗）一封聚合摘要（按 provider 聚合的 `N 次同类` + 影响会话列表 + 建议动作）；可选每日/每周运营者摘要（定时 → system 通道或 WebUI 通知）；「N 次同类 → 一条带计数」成为一等公民（不是只有阈值触发） |
| 完整分级与升级链 | `info → warn → actionable → escalated` 显式流转；升级条件（次数/时长/影响面：≥K 个会话、≥K 个 agent、持续 ≥T 分钟）；`circuit-broken`/`auth`/provider 全挂直接 actionable；可选「升级延迟（需人工确认）」与「静默时段（如用户不在场时只落卷，回来再摘要）」——与 `schedule` 的 busy/available 语义衔接可作扩展位 |
| 旁路源并入 | timer-health、net-monitor、quota-low 预警、job 连续失败等统一成 `alert/signal` 源，全部进同一账本与统计；`system-events` 告警类可只保留为「已由告警通道消化的残影」或直接下线 |
| 判定会话契约化 | 「只读摘要而非重读长会话」从提示词纪律升级为契约：告警信自带 `summary` 结构（含 run 步数/耗时若可从 `run-end`/ledger 投影取到，见注），判定输入不再鼓励 `read_conversation`；给判定者一个只读 `alert_summary{alert_id}`（或 `system_status` host）取详情 |
| UI | WebUI 运营者面板：告警页（开卷列表按 severity/provider 分组、每条展开 occurrences、一键静默/闭卷[仍走 resolve_alert 门控或运营者通道]）、状态徽章（未闭 actionable 数）、按 provider/agent 的 24h 趋势；`alert/raised` 帧带 severity 驱动 Badge/Toast；通知偏好（哪些升 QQ、哪些只 WebUI） |
| 运维治理 | `alerts.jsonl` 轮转/归档（按月或按大小）、`alerts-stats.json` 重建命令、按 provider 的错误预算告警（如 30min 内 15% 失败率才 warn）；文档 `docs/design/platform/alert-channel.md` v2 更新 |

- 改动面：`ac-alerts` 大改（新 policy/stats/源适配）+ `apps/host`（timer-health-check 接 signal、stats 定时汇总）+ `ac-host-webui` 读面接口 + `ac-client-ui-*` 新面板行（双构建 `build:channel` + `webui:build`）+ `ac-shell-rows/system-status` + 文档；涉及基座/`ac.rows` 改动按规升版本戳 + `gen-row-catalog`。
- 工作量：~1–2 周（含 UI 与测试）；建议在档 B 落地观测一段时间后再按实际噪声调阈值。

> 注（给档 C 的现场信息补全）：`run/settled` 投影的 `RunSettledView` 目前只有 `agent/conversationId/run/finish/error/provider`，不含步数与耗时；若摘要要带「38.8s / 第 2 步」这类上下文，需要从 `run-end` 帧或会话账本投影里取（判定会话 #86 是靠 `read_conversation` 拿到的）。档 A/B 可先用 `detail` + occurrences 时间戳；要补耗时/步数再加一个只读投影字段，不必让判定者读整个会话。

### 3.4 三档对照速览

| 维度 | 档 A 最小 | 档 B 推荐 | 档 C 完整 |
|---|---|---|---|
| 上游瞬时 vs 真故障分类 | ✅ 拆 origin + sig | ✅ + 规则表/阈值/覆盖 | ✅ policy 引擎 |
| 聚合去重键/窗口 | `upstream\|provider\|sig`，30min | 同左 + 摘要节流 + reopen 窗口 | 同左 + 滑动窗口统计/日报 |
| 自动闭卷 | 安静窗 + provider healthy | 同左 + 分级健康 + 不自动关 actionable | 同左 + 升级链 |
| 判定会话读摘要 | ✅ 信带 occurrences 摘要、提示不重读 | ✅ + 默认静默闭卷（不推 QQ） | ✅ + `alert_summary` 契约面 |
| 分级 / 收件路由 | 仅「upstream 不投 judge」 | info/warn/actionable 四出口 | 全升级链 + 静默时段 + 通知偏好 |
| UI / 统计 | 无（仅帧） | `system_status` 聚合 + 可选小面板 | 完整面板 + 指标 + 日报 |
| timer-health 等旁路 | 不动 | 可选并入 | 统一并入 |
| 改动面 | `ac-alerts`（6 文件）+ 测试 | `ac-alerts` 主体 + inbound 提示词 + system-status + e2e | + apps/host + host-webui + client-ui + 文档 |
| 工作量 | 1–2 人日 | 3–5 人日 | 1–2 周 |
| 今晚 #86/#88 | 合并 1 卷，零判定信 | 静默记账，0 token，0 QQ | 入 dashboard 统计与日报 |

---

## 四、建议落地顺序

1. **先做档 A**（随时可上、低风险）：先让 `ETIMEDOUT / ECONNRESET / 180s 超时 / finish_reason=error / 5xx / CONNECT_TIMEOUT` 这类上游瞬时不再叫醒判定会话、同 provider+签名 30min 聚合成一卷、安静窗自动闭卷；`zai-coding-cn` 的瞬时直接走 silent 语料。
2. **再做档 B**：把分级/阈值/摘要信/四出口与 `system_status` 聚合补上，判定者默认只看摘要、无事不回 QQ；这时再加 timer-health 并入。
3. **档 C** 等档 B 跑几天、有真实计数后再排（避免先造 UI/统计而没有稳定口径）。

## 五、未决/需要拍板的小点

- 聚合键选 `provider+签名`（推荐，运营者视角「哪个通道在抖」）还是 `conv+provider+签名`（会话视角，口径来自反馈里的例子）——建议卷按 `provider+签名`，摘要里按会话分组列出 occurrences（两者兼得）。
- 上游瞬时超阈值时，摘要信要不要自动转运营者（档 B 缺省只进判定会话，判定者视情况再 `send_reply`）——与「不劝换模型」口径一致，默认信息性。
- `reopen` 是否需要通知（档 A 不发帧、档 B 可选发 `reopened` 帧供面板刷新）。
- `quietWindowMs` / 阈值默认值按实测再调（30min / 3 次 / 5 次 / 10 次等均为初始建议）。
