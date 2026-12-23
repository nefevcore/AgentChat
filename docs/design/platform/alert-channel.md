# 内部告警通道（alert-channel）

> 性质：域深设计——告警源 → 内部入向 → 判定会话 / 仅记账 → 通知或自修的现行规格与代码映射。
> 状态：现行 · cr-1984 2026-12-24
> 读者：改告警枢轴（ac-alerts）、监护事件出口、system-events 注入或宿主能力面工具的人。

## 一、设计目标

| 目标 | 落点 |
|---|---|
| 事实已在、无人消费的告警源被接住 | 额度 / 鉴权 / 限流 / run 异常中止（run-end 行文案）、壳崩溃 / 判死 / 熔断（监护编排事件） |
| 额度耗尽不再静默 | 零 LLM 广播：system-events `alert` 行进各 Agent 下一次 run 的 [系统状态] 注入 + `alert/raised` 前端帧（本期只登记目录） |
| 需要解释与处置的告警有人看 | 投判定会话（判定 Agent 上的独立会话，origin `alert` 事件信封）起 run 诊断 / 通知 / 登记处置 |
| 告警不放大故障 | (kind, subject) 去重 + 冷却阶梯；额度类默认仅记账；判定 run 撞额度即降级；每小时判定信上限；告警 run 自身免疫 |

裁决正本：`workspace/home/files/__creator__/research/alert-channel.decisions.md`（发起方六点，2026-12-24）；提案与源码依据：同目录 `alert-channel-proposal.md`。

## 二、终态规格

### 2.1 告警源与归类

| 源 | 采集点 | 归类（`ac-alerts/src/classify.ts`） | 主体 subject |
|---|---|---|---|
| run 收束 error | 宿主订阅 `post-office/frame-projected` 的 `run/settled` 投影行（与 inbound 行同一观察面） | 文案分类 `ac-error-core classifyLlmErrorText`（解析协议库统一前缀 `LLM HTTP <status>:` 后复用 `classifyLlmHttpStatus`）→ quota / auth / rate-limit；SERVER / INVALID / 非 HTTP 文案 → run-error | 额度类三词 = provider（N 个 Agent 同挂同主体一卷）；run-error = agentId |
| 监护编排事件 | `apps/host/supervise.ts` `onEvent` → orchestrator `onSuperviseEvent` → boot `ctx.emit('host/supervise-event')` | declared-dead(heartbeat-lost) / shell-exit(code≠0 ∨ signal；42 = restart_shell 有意重启除外) / circuit-broken → shell-crash | agentId |

不告警：completed / interrupted / max-steps / veto；idle-exit；adopted / respawned；`origin === 'alert'` 的 error 收束行（告警判定 run 的失败不是新闻——回环防线；run-end 行 origin 经 `ledger-projection` 直通进帧）。

### 2.2 去重 / 冷却 / 复位（`ac-alerts/src/backoff.ts`）

| 事件 | 条件 | 效果 |
|---|---|---|
| raised | 键 (kind, subject) 无开卷 | count 1 / level 0，处置一次 |
| repeat | 距上次处置 < ladder[level] | count++ / lastAt 前移，只记账 |
| escalated | 冷却过期后复现 | level 进位（末位封顶），再处置一次 |
| degraded | 判定 run 收束 error ∧ 文案为 QUOTA/AUTH | 本卷 judgeDegraded：此后只 notify-only |
| undelivered | 判定信重投超限 | 只记账 |
| resolved | 健康信号 / 判定会话登记处置 | 闭卷；同键再出 = 新卷（level 归 0） |

冷却窗从**上次处置时刻**起算（从 lastAt 起算会被持续失败流滑动成永不进位）。健康信号：额度类 = 同 provider 的 completed 收束；run-error / shell-crash = 同 agent 的 completed 收束；shell-crash 另加脱离重拉链的 adopted（respawned→adopted 链上的 adopted 不算健康——崩溃重拉风暴会每次闭卷再开卷）。

### 2.3 路由与投递

| 路由 | 条件 | 动作 |
|---|---|---|
| notify-only | 缺省额度类三词；或 judge 被截流（无判定 Agent / 判定 Agent 不在场 / 邮局缺席 / 本卷已降级 / 本小时判定信达 maxPerHour） | 账行 + system-events `alert` + `alert/raised` 帧 |
| judge | 缺省 run-error / shell-crash；或 `settings.alerts.routes.<kind> = 'judge'` 显式开启 | 另投判定会话：`po.dispatch(makeEventEnvelope{origin:'alert', delivery:'queue', payload.meta{alertId,kind,subject,seq}})` |

判定会话 = 判定 Agent（`settings.alerts.judgeAgentId` ∨ `inbound.reception.agentId`）上的独立 uuid 会话（`meta/alerts-state.json` 持久；`session.register origin agent:alerts-global rebind`——不入 SESSION_ORIGINS，判定 run 无人身份、ask 类 fail-closed）。投递失败（邮局 rejected / 入口闸抛错）按 2/4/8s 同 requestId 单链重投，超限记 undelivered；outbox 落箱是受理（邮局 at-least-once 转投）。

### 2.4 记账

`meta/alerts.jsonl` append-only（宿主单写者）：每行一个 AlertRecord（seq / ts / event / alertId / kind / subject / count / firstAt / lastAt / level / route / dispatchedAt / 现场字段 / judgeDegraded / undelivered / reason）。折叠 = 同 alertId 末行胜出、resolved 闭卷；boot 折叠尾段重建开卷状态（ledger fold 同构）。system-events 同步一条 `alert`（agent 类 per-agent 作用域，额度类全局公告；逐条保留不折叠）。

### 2.5 修复边界 v1

判定会话能做的 = 自身工具面只读诊断 + send_agent 通知 + `alert_resolve{alert_id?, note}` 登记处置（宿主能力面贡献行 alerts-face，gate.agents = 判定者；回锚 = 判定信 `payload.meta.alertId` → run meta → `HostToolIdentity.meta`；无锚 fail-closed）。不自动重启、不切 provider——系统只记账不拆解。扩展位：job 连续失败升级、quota-low 主动预警、前端 Badge / Toast。

## 三、与代码的映射点

| 关注点 | 位置 |
|---|---|
| 域契约（AlertKind / AlertRecord / AlertsConfig / 监护事件镜像） | `packages/ac-alerts/src/contract.ts` |
| 归类纯函数 | `packages/ac-alerts/src/classify.ts`（文案分类单源 `packages/ac-error-core/src/index.ts` classifyLlmErrorText） |
| 去重 / 冷却 / 折叠 | `packages/ac-alerts/src/backoff.ts` |
| settings.alerts 解析与缺省 | `packages/ac-alerts/src/config.ts`；面板声明 `packages/ac-alerts/src/global-config.ts`（节「内部告警」） |
| 枢轴服务（源订阅 / 路由 / 记账 / 投递 / 降级 / 热更） | `packages/ac-alerts/src/service.ts` |
| alert_resolve 贡献行 | `packages/ac-alerts/src/face.ts` |
| 事件目录 | `packages/ac-alerts/src/events.ts`（alert/raised）、`apps/host/events.ts`（host/supervise-event） |
| 监护事件出口 | `apps/host/supervise.ts` SuperviseOptions.onEvent；`apps/host/orchestrator.ts` onSuperviseEvent；`apps/host/boot.ts` 接线 |
| run 成因词 | `packages/ac-agent-loop/src/contract.ts` RunOrigin 'alert'（不入 SESSION_ORIGINS） |
| 收束帧 origin 直通 | `packages/ac-wire-format/src/ledger-projection.ts` |
| 前端帧目录项 | `packages/ac-wire-format/src/bridge-events.ts` alert/raised |
| 零 LLM 广播 | `packages/ac-system-events/src/index.ts` kind alert 渲染 |
| 判定会话前缀 | `packages/ac-agents-core/src/config.ts` ALERTS_SESSION_ORIGIN_PREFIX |
| 装配 | `apps/catalog/profile/host.yml` 行 alerts / alerts-face；`packages/ac-host-rows/src/index.ts` HOST_ROW_FACTORIES + rowOptionsFor（dataRoot / postOffice / desk） |

验证：`packages/ac-alerts/tests`（归类 / 账本 / 配置 / 服务全链 / 贡献行）；`apps/host/tests/e2e-host-alerts.test.ts`（真宿主 boot：行集派生、402 一行零判定、三 Agent 同挂一卷、监护事件→判定信落 outbox→判定会话登记→回环免疫、关闭即静默）。
