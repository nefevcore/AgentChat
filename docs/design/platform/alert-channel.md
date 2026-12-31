# 内部告警通道（alert-channel）

> 性质：域深设计——告警源 → 分级/聚合 → 四出口（入向通道判定 / 运营者 / 升级 / 仅记账）的现行规格与代码映射。
> 状态：现行 · cr-1984 2026-12-24 · cr-2015 2026-12-25 路由改入向通道 · cr-2227 2026-12-31 方案 B 分级/聚合/路由改造
> 读者：改告警枢轴（ac-alerts）、监护事件出口、入向通道 system 入站口（ac-inbound-row deliverSystem）或宿主能力面工具的人。

## 一、设计目标

| 目标 | 落点 |
|---|---|
| 事实已在、无人消费的告警源被接住 | 额度 / 鉴权 / 限流 / run 异常中止（run-end 行文案）、壳崩溃 / 判死 / 熔断（监护编排事件） |
| 上游瞬时噪声不打搅判定与运营者 | origin/sig 分类 + `upstream\|provider\|sig` 聚合卷 + 30min 安静窗 + provider 覆盖（`zai-coding-cn` 常态噪声全程 silent） |
| 需要解释与处置的告警有人看 | **进入入向通道**：非 silent 出口的**聚合摘要信**经 system 虚拟通道走 IM 同一条入站链进判定会话，由判定者 dispatch_task / send_reply / 静默闭卷 |
| 告警不放大故障 | 阈值分级（digest 3 次 / escalate 10 次）+ 平台/账号类冷却阶梯；安静窗 + 健康信号自动闭卷；reopen 窗同 id 续卷；判定会话撞额度即降级；每小时判定信上限；判定会话上的收束不自激 |
| 不污染各 Agent 的上下文 | 告警**不**写 system-events / [系统状态] 注入；只记账 + `alert/raised` 帧（带 severity / count）供面板与 `system_status.host` 消费 |

裁决正本：`workspace/home/files/__creator__/research/alert-channel.decisions.md`（cr-1984 / 2015）；方案 B 方案档：`reports/alert-channel-improvement.md`（2026-12-31，风栗批复）；实现 CR cr-2227 2026-12-31。

## 二、终态规格（cr-2227 方案 B）

### 2.1 告警源、归类与分级（`ac-alerts/src/classify.ts` + `policy.ts`）

| 源 | 归类（kind） | origin | sig | 主体 subject | 缺省出口 / severity |
|---|---|---|---|---|---|
| run 收束 error：`LLM HTTP 402` / 余额文案 / 429-耗尽 | quota | account | QUOTA | provider | **operator** / actionable |
| run 收束 error：`LLM HTTP 401/403` | auth | account | AUTH | provider | **operator** / actionable |
| run 收束 error：`LLM HTTP 429` 非耗尽 | rate-limit | upstream | HTTP_429 | provider | **silent** → 阈值（3 次 digest / 10 次 escalate） |
| run 收束 error：`LLM HTTP 5xx` / 408 | run-error | upstream | HTTP_5XX | provider | silent → 阈值 |
| run 收束 error：`LLM HTTP 4xx`（INVALID） | run-error | platform | HTTP_INVALID | agentId | judge-digest / warn |
| 非 HTTP 文案：网络瞬时码（ETIMEDOUT / ECONNRESET / ECONNREFUSED / EPIPE / DNS / UND_ERR_* / NET_OFFLINE / FETCH_FAILED，`ac-error-core transientNetworkCodeOfText` 单源） | run-error | upstream | 该码 | provider | silent → 阈值 |
| 非 HTTP 文案：`180s 无进展` 等超时 | run-error | upstream | LLM_TIMEOUT | provider | silent → 阈值 |
| 非 HTTP 文案：`finish_reason=error` 流中止 | run-error | upstream | STREAM_ERROR | provider | silent → 阈值 |
| 非 HTTP 文案：model 路由失败 | run-error | platform | ROUTE | agentId | judge-digest / warn |
| 其余未知（模型返回空响应等） | run-error | platform | UNKNOWN | agentId | judge-digest / warn |
| 监护：declared-dead(heartbeat-lost) / shell-exit(非 0、非 42、signal) | shell-crash | platform | HEARTBEAT_LOST / SHELL_EXIT | agentId | judge-digest / warn |
| 监护：circuit-broken | shell-crash | platform | CIRCUIT_BROKEN | agentId | **escalate** / actionable |

不告警：completed / interrupted / max-steps / veto；idle-exit；adopted / respawned（脱离重拉链的 adopted 作为健康信号）；**判定会话上的收束行**（`inbound.isReception(conv)` 判——回环防线；其 error 仅作 `judgeDegraded` 回锚，只认 QUOTA/AUTH）。

### 2.2 聚合 / 阈值 / 安静窗 / reopen（`backoff.ts` + `policy.ts`）

| 机制 | 规则 |
|---|---|
| 聚合键 | upstream：`upstream\|provider\|sig`（跨会话/跨 agent 聚合为一卷；occurrences 保留最近 8 条发生记录、convs 记录影响会话≤16）；其余：`kind\|subject` |
| 事件 | raised 首见（签 alertId） / repeat 窗内复现（count++、occurrences 追加，不处置） / escalated upstream 阈值进位或非 upstream 冷却过期（再处置一次） / reopened 闭卷后 reopen 窗内同键复现（**同 alertId 续卷**，不换新 id，默认抑制通知——跨新阈值才再处置） / resolved 闭卷 / degraded 判定降级 |
| upstream 阈值 | `count ≥ digestThreshold`（缺省 3）→ judge-digest（warn，level 1）；`count ≥ escalateThreshold`（缺省 10）→ escalate（actionable，level 2）；`providerOverrides.<provider>.silentTransient=true`（缺省 `zai-coding-cn`）→ 全程 silent（只记账计数，永不叫判定/不打扰人） |
| 非 upstream | 冷却阶梯 `cooldowns`（缺省 5m/15m/1h/6h，从上次处置时刻起算）驱动再处置；exit/severity 见 §2.1 |
| 安静窗 | upstream：lastAt 起 ≥ `upstreamWindowMs`（缺省 30min）→ resolved(quiet)；platform/account：≥ `platformQuietMs`（缺省 10min）→ resolved(quiet)。宿主周期扫描 30s（unref；fiber 卸载清理）+ 事件 / open 时惰性扫描 |
| reopen 窗 | 闭卷后 `reopenWindowMs`（缺省 30min）内同键复现 → reopened 同 id；窗外 → 新开卷新 id |
| 健康闭卷 | upstream 卷看同 provider 的 completed 收束；quota/auth/rate-limit 看同 provider；platform run-error/shell-crash 看同 agent 的 completed；shell-crash 另加脱离重拉链的 adopted |
| 判定登记 | `resolve_alert{alert_id,note}` 立即 resolved(judge)；reopen 窗内复现续同 id（默认不再通知） |

### 2.3 四出口与投递（`service.ts` + `config.ts`）

| 出口 | 触发 | 动作 |
|---|---|---|
| silent | upstream 默认 / silentTransient / 阈值未达 / 截流（入向通道缺席、system 通道未就绪、本卷 judgeDegraded、本小时判定信 ≥ `maxPerHour`=6）/ 显式 `routes.<kind>=silent`（旧值 `notify-only` 归一） | 只写账 + 帧（raised/escalated/reopened/degraded） |
| judge-digest | platform 告警（壳崩溃 / 未知错 / 4xx 配置错）/ upstream 到 digestThreshold | 经入向通道 `deliverSystem(摘要信, { msgId: 'alert-<alertId>-<level>' })`；信内指示：**无需动作时直接 resolve_alert 静默闭卷，不要 send_reply、不要向运营者推送；摘要已含现场，无需 read_conversation** |
| operator | account（quota / auth） | 判定信指示：send_reply 向运营者发一句告知（无需 dispatch_task），然后 resolve_alert 闭卷 |
| escalate | upstream 到 escalateThreshold / circuit-broken | 判定信指示：升级需人介入——send_reply 告知运营者并视情 dispatch_task 分派诊断，处置后 resolve_alert 闭卷 |

摘要判定信正文（`letterOf`）：`[系统告警 #seq] 类 · 主体（severity / origin / sig · 出口）`、首次/最近/累计/第几次通知/影响会话数、现场（agent/conv/run/provider）、最近记录（最多 5 条时间线：ts/agent/conv/run/摘要）、错误（≤500 字）、处置指令、`alert_id=…`。**不附带全量会话上下文**。
入站链与 cr-2015 同形：system 虚拟通道（`adapter:'system'`，allowFrom 缺省 `['system']`）→ 白名单 → 幂等（msgId = alertId × level）→ 配对登记 → 判定会话（`inbound.reception`）；判定输入 `receptionText` 的 system 分支（cr-2227 更新）明示 judge-digest 默认静默闭卷、不推运营者、无需 read_conversation。
出口（egress）：当前部署 system 通道 `egress: {channel:'qq-main', openid:…}`（redirect）；仅 judge-digest 静默闭卷时不应再产生运营者 QQ 消息（判定提示与信内指令共同约束）。

### 2.4 记账、统计与日志

`meta/alerts.jsonl` append-only（宿主单写者）：AlertRecord 增 `origin / sig / severity / occurrences[] / convs[]`；`reason` 增 `quiet`；`event` 增 `reopened`；`route` 值域 = 四出口（旧账行 `notify-only` / `judge` 仍可折叠读）。折叠 = 同 alertId 末行胜出、resolved 闭卷并进最近闭卷记忆（reopen 用），boot 回放重建。
状态迁移日志：宿主日志每次落账一行 `[alerts] <event> <alertId> <kind>·<subject> origin=… sig=… severity=… exit=… count=…`。
`alert/raised` 帧：载荷 = 账行（含 severity / count / origin / sig / occurrences），raise / escalated / reopened / degraded 时发出（repeat 不发）。
`system_status.host.alerts`（ac-shell-rows）尾部折叠给开卷数、`by_severity / by_origin` 聚合、`recent_24h`（按 origin / provider 的事件计数）与开卷条目（带 severity / origin / sig / route / count / convs）。
统计投影（cr-2228）：`packages/ac-alerts/src/stats.ts` 纯函数 `buildAlertStats(rows, now)` 从全量账行现算 totals / 开卷折叠（by_severity、by_origin、by_kind、by_provider + items）/ last_24h / last_7d / daily（最近 7 个本地日历日桶）；账本仍是唯一事实，投影可随时重建。宿主启动与每次记账后刷新派生文件 `meta/alerts-stats.json`（单写者仍是宿主；fail-soft）。只读 RPC `monitor/alerts`（`ac-host-webui/src/monitor-face.ts`，委托 `ctx.get('alerts').stats()`；行缺席 → `{available:false}`）；WebUI 进程监控主视图（`ac-client-ui-monitor`）新增「内部告警」只读小节：开卷表（严重度 / 类 / 归属 / 主体 / 签名 / 出口 / 次数 / 会话 / 最近）、开卷与近 24h 摘要、近 7 日报（事件 / 闭卷 · 归属 · provider），随 2s 轮询刷新。
旁路源（cr-2228）：宿主启动自检 `apps/host/timer-health-check.ts` 发现未解释断档（needsAttention）时回调 `onIssue` → `AlertsService.timerHealth({issues, keys, windowHours})` → 信号 `kind:'timer-health', origin:'platform', sig:'TIMER_GAP', subject:'timer'`，缺省出口 silent / severity info 只入账（与 run-error 共用账本与统计；不叫判定、不推运营者）；自检通过回调 `onHealthy` → `timerHealthHealthy()` 健康复位开卷的 timer-health 卷。原全局系统事件 `kind='timer-health'` 保留（各 Agent 的「系统状态」注入不受影响）。
配置（`settings.alerts.*`，经 `ac.globalConfig` 声明进设置面板「内部告警」节）：`enabled` / `routes`（按告警类显式覆盖出口，空 = 按规则）/ `rules`（窗口与阈值）/ `providerOverrides`（缺省 zai-coding-cn silentTransient）/ `cooldowns` / `maxPerHour`。

### 2.5 修复边界

判定者能做的 = 自身工具面只读诊断 + dispatch_task 分派 + send_reply + `resolve_alert{alert_id, note}` 登记处置（宿主能力面贡献行 alerts-face，gate.agents = inbound.reception.agentId）。不自动重启、不切 provider——系统只记账不拆解。已落（cr-2228，第二步）：timer-health 旁路源并入告警账 / `meta/alerts-stats.json` 统计投影与 `monitor/alerts` 只读 RPC / 进程监控页只读告警小节。扩展位（C 档）：policy 引擎 / 每日定时运营者摘要（定时推送）/ 完整告警页与趋势图（WebUI IA 重设计后）/ 账本轮转 / 更多旁路源（net-monitor、job 连续失败）。

## 三、与代码的映射点

| 关注点 | 位置 |
|---|---|
| 域契约（AlertKind / AlertOrigin / AlertSeverity / AlertExit / AlertRecord / AlertsConfig / AlertRules / ProviderOverride） | `packages/ac-alerts/src/contract.ts` |
| 归类纯函数（origin / sig） | `packages/ac-alerts/src/classify.ts`（文案分类单源 `packages/ac-error-core/src/index.ts` `classifyLlmErrorText` + `transientNetworkCodeOfText`） |
| 分级 / 阈值 / 出口裁断 | `packages/ac-alerts/src/policy.ts` |
| 去重 / 聚合 / 阈值 / 安静窗 / reopen / 折叠 | `packages/ac-alerts/src/backoff.ts` |
| 统计投影（totals / open / 24h / 7d / daily 日报桶） | `packages/ac-alerts/src/stats.ts`（派生文件 `meta/alerts-stats.json`，service.writeStatsFile） |
| settings.alerts 解析与缺省 | `packages/ac-alerts/src/config.ts`；面板声明 `packages/ac-alerts/src/global-config.ts`（节「内部告警」） |
| 枢轴服务（源订阅 / 阈值 / 四出口 / 记账 / 摘要信 / 安静窗扫描 / 降级 / 热更） | `packages/ac-alerts/src/service.ts`（入向通道消费面 = use-time 软取 `ctx.inbound`，结构子集 InboundLike） |
| resolve_alert 贡献行 | `packages/ac-alerts/src/face.ts` |
| 事件目录 | `packages/ac-alerts/src/events.ts`（alert/raised）、`apps/host/events.ts`（host/supervise-event） |
| 监护事件出口 | `apps/host/supervise.ts` SuperviseOptions.onEvent；`apps/host/orchestrator.ts` onSuperviseEvent；`apps/host/boot.ts` 接线（reap 前 `alerts.stop()`） |
| system 入站口 / 判定提示 | `packages/ac-inbound-row/src/system-adapter.ts`；`service.ts` deliverSystem / systemChannelReady / receptionText 系统分支（judge-digest 静默闭卷指引）；`config.ts` allowFrom 缺省 |
| 前端帧目录项 | `packages/ac-wire-format/src/bridge-events.ts` alert/raised |
| 状态聚合读面 | `packages/ac-shell-rows/src/system-status.ts` alertsOpen（by_severity / by_origin / recent_24h） |
| 旁路源 timer-health | `apps/host/timer-health-check.ts`（onIssue / onHealthy 回调）+ `apps/host/boot.ts`（`ctx.get('alerts')` 接线）+ `packages/ac-alerts/src/classify.ts` signalOfTimerHealth |
| 告警只读 RPC / 面板 | `packages/ac-host-webui/src/monitor-face.ts` `alertsStatsOf` / `monitor/alerts`；`packages/ac-client-ui-monitor/client/{monitorApi.ts,MonitorView.vue}`「内部告警」小节 |
| 装配 | `apps/catalog/profile/host.yml` 行 alerts / alerts-face；`packages/ac-host-rows/src/index.ts` HOST_ROW_FACTORIES + rowOptionsFor（dataRoot） |

验证：`packages/ac-alerts/tests`（归类 / 账本聚合·阈值·安静窗·reopen / 统计投影 / 服务全链含 timer-health 旁路源与统计写盘 / 贡献行）；`packages/ac-error-core/tests`（transientNetworkCodeOfText）；`packages/ac-inbound-row/tests/system-channel.test.ts`；`packages/ac-shell-rows/tests/system-status.test.ts`；`packages/ac-host-webui/tests/monitor-face.test.ts`（monitor/alerts 只读 RPC）；`packages/ac-client-ui-monitor/tests`（告警词表与 monitor/alerts 数据面）；`apps/host/tests/e2e-host-alerts.test.ts`（真宿主 boot：行集派生、upstream 瞬时 silent / account operator 落 outbox、监护事件入站链、无 system 通道退化、关闭即静默）。

运营者接入：`inbound.channels` 加一条 `{ "id": "alerts", "adapter": "system" }`（可配 `egress: { channel, openid }` 转送到 IM、`route.allowedTargets` 限制可分派目标）；未配置 = 非 silent 出口退化为 silent。
