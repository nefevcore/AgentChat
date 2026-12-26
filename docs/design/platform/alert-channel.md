# 内部告警通道（alert-channel）

> 性质：域深设计——告警源 → 入向通道 → 判定者分派 / 仅记账 的现行规格与代码映射。
> 状态：现行 · cr-1984 2026-12-24 · cr-2015 2026-12-25 路由改入向通道（撤 system-events 注入与独立判定会话）
> 读者：改告警枢轴（ac-alerts）、监护事件出口、入向通道 system 入站口（ac-inbound-row deliverSystem）或宿主能力面工具的人。

## 一、设计目标

| 目标 | 落点 |
|---|---|
| 事实已在、无人消费的告警源被接住 | 额度 / 鉴权 / 限流 / run 异常中止（run-end 行文案）、壳崩溃 / 判死 / 熔断（监护编排事件） |
| 需要解释与处置的告警有人看 | **进入入向通道**：judge 路由的告警经 system 虚拟通道走 IM 同一条入站链进判定会话，由判定者 dispatch_task 分派给某个会话处理——架构档分界线「无人在场的触发源必经判定」（superagent-architecture §2.2） |
| 告警不放大故障 | (kind, subject) 去重 + 冷却阶梯；额度类默认仅记账；判定会话撞额度即降级；每小时判定信上限；判定会话上的收束不自激 |
| 不污染各 Agent 的上下文 | 告警**不**写 system-events / [系统状态] 注入（cr-2015 撤 cr-1984 形态）；只记账 + `alert/raised` 帧供面板消费 |

裁决正本：`workspace/home/files/__creator__/research/alert-channel.decisions.md`（发起方六点，2026-12-24；⑦ 2026-12-25 改判——告警进入入向通道由 reception 判断会话处理，不写系统状态上下文）。提案与源码依据：同目录 `alert-channel-proposal.md`。

## 二、终态规格

### 2.1 告警源与归类

| 源 | 采集点 | 归类（`ac-alerts/src/classify.ts`） | 主体 subject |
|---|---|---|---|
| run 收束 error | 宿主订阅 `post-office/frame-projected` 的 `run/settled` 投影行（与 inbound 行同一观察面） | 文案分类 `ac-error-core classifyLlmErrorText`（解析协议库统一前缀 `LLM HTTP <status>:` 后复用 `classifyLlmHttpStatus`）→ quota / auth / rate-limit；SERVER / INVALID / 非 HTTP 文案 → run-error | 额度类三词 = provider（N 个 Agent 同挂同主体一卷）；run-error = agentId |
| 监护编排事件 | `apps/host/supervise.ts` `onEvent` → orchestrator `onSuperviseEvent` → boot `ctx.emit('host/supervise-event')` | declared-dead(heartbeat-lost) / shell-exit(code≠0 ∨ signal；42 = restart_shell 有意重启除外) / circuit-broken → shell-crash | agentId |

不告警：completed / interrupted / max-steps / veto；idle-exit；adopted / respawned；**判定会话上的收束行**（枢轴 `service.onFrame` 按 `inbound.isReception(conv)` 判——判定 run 的失败不是新闻，回环防线；其 error 只作降级回锚）。

### 2.2 去重 / 冷却 / 复位（`ac-alerts/src/backoff.ts`）

| 事件 | 条件 | 效果 |
|---|---|---|
| raised | 键 (kind, subject) 无开卷 | count 1 / level 0，处置一次 |
| repeat | 距上次处置 < ladder[level] | count++ / lastAt 前移，只记账 |
| escalated | 冷却过期后复现 | level 进位（末位封顶），再处置一次 |
| degraded | 判定会话收束 error ∧ 文案为 QUOTA/AUTH | 最近投入向通道的告警 judgeDegraded：此后只 notify-only（已降级不重复记账） |
| resolved | 健康信号 / 判定者登记处置 | 闭卷；同键再出 = 新卷（level 归 0） |

冷却窗从**上次处置时刻**起算（从 lastAt 起算会被持续失败流滑动成永不进位）。健康信号：额度类 = 同 provider 的 completed 收束；run-error / shell-crash = 同 agent 的 completed 收束；shell-crash 另加脱离重拉链的 adopted（respawned→adopted 链上的 adopted 不算健康——崩溃重拉风暴会每次闭卷再开卷）。

### 2.3 路由与投递

| 路由 | 条件 | 动作 |
|---|---|---|
| notify-only | 缺省额度类三词；或 judge 被截流（入向通道行缺席 / system 通道未配置或已停 / 本卷已降级 / 本小时判定信达 maxPerHour） | 账行 + `alert/raised` 帧 |
| judge | 缺省 run-error / shell-crash；或 `settings.alerts.routes.<kind> = 'judge'` 显式开启 | 另经入向通道入站：`inbound.deliverSystem(判定信, { msgId: 'alert-<alertId>-<level>' })` |

入站口 = **system 虚拟通道**（`inbound.channels[]` 里 `adapter: 'system'` 的通道，cr-2015）：与 webui 运营者通道同形（无连接、无 send），入站经 `InboundService.deliverSystem` 直送 `onInbound`——白名单（allowFrom 缺省 `['system']`，入口封闭：只有宿主内部源从它进来）/ 幂等（msgId = alertId × level，同卷同级重投被配对表去重）/ 配对登记（来源 = 通道 × system）/ 判定信带入站锚（origin `'inbound'`，`meta.inboundRequestId = <通道>b-alert-<alertId>-<level>`）。判定输入按 system 分支给行为约束：由判定者判断交给谁处理（dispatch_task new / continue）、只需知会则 notify / send_reply（出口按通道 egress：缺省 none 只落判定会话通信卷，可 redirect 到 IM 收件人）、处置后 resolve_alert 闭卷、来源无人在场不向来源提问；dispatch_task / resolve_alert 不在场时对应提示不出现（cr-1419 同款）。

投递归通道：入站后的 at-least-once 由 inbound 行缓冲盘 / 邮局 outbox 承担，枢轴不重投。判定者 = `inbound.reception`（职位，cr-1899）——告警与 IM / WebUI 源同一会话、同一套分派闸面、同一本任务账；判定者分派出的 worker 失败仍告警（run-error|worker 另开卷，受阶梯与 maxPerHour 约束——有界放大）。

### 2.4 记账

`meta/alerts.jsonl` append-only（宿主单写者）：每行一个 AlertRecord（seq / ts / event / alertId / kind / subject / count / firstAt / lastAt / level / route / dispatchedAt / 现场字段 / judgeDegraded / reason）。折叠 = 同 alertId 末行胜出、resolved 闭卷；boot 折叠尾段重建开卷状态（ledger fold 同构）。处置 / 降级通知时刻另发 `alert/raised` 帧（ws-bridge 目录直转前端；前端本期不消费）。

### 2.5 修复边界 v1

判定者能做的 = 自身工具面只读诊断 + dispatch_task 分派 + notify / send_reply + `resolve_alert{alert_id, note}` 登记处置（宿主能力面贡献行 alerts-face，gate.agents = inbound.reception.agentId；alert_id 显式必给——判定信由 inbound 行铸造、run meta 无告警锚，告警信正文末尾带 `alert_id=…`；不在卷 id 拒绝）。不自动重启、不切 provider——系统只记账不拆解。扩展位：job 连续失败升级、quota-low 主动预警、前端 Badge / Toast。

## 三、与代码的映射点

| 关注点 | 位置 |
|---|---|
| 域契约（AlertKind / AlertRecord / AlertsConfig / 监护事件镜像） | `packages/ac-alerts/src/contract.ts` |
| 归类纯函数 | `packages/ac-alerts/src/classify.ts`（文案分类单源 `packages/ac-error-core/src/index.ts` classifyLlmErrorText） |
| 去重 / 冷却 / 折叠 | `packages/ac-alerts/src/backoff.ts` |
| settings.alerts 解析与缺省 | `packages/ac-alerts/src/config.ts`；面板声明 `packages/ac-alerts/src/global-config.ts`（节「内部告警」） |
| 枢轴服务（源订阅 / 路由 / 记账 / 经入向通道投递 / 降级 / 热更） | `packages/ac-alerts/src/service.ts`（入向通道消费面 = use-time 软取 `ctx.inbound`，结构子集 InboundLike） |
| resolve_alert 贡献行 | `packages/ac-alerts/src/face.ts` |
| 事件目录 | `packages/ac-alerts/src/events.ts`（alert/raised）、`apps/host/events.ts`（host/supervise-event） |
| 监护事件出口 | `apps/host/supervise.ts` SuperviseOptions.onEvent；`apps/host/orchestrator.ts` onSuperviseEvent；`apps/host/boot.ts` 接线（reap 前 `alerts.stop()`） |
| system 入站口 | `packages/ac-inbound-row/src/system-adapter.ts`（适配器 / 发送者词）；`service.ts` deliverSystem / systemChannelReady / receptionText 系统分支；`config.ts` allowFrom 缺省 |
| 前端帧目录项 | `packages/ac-wire-format/src/bridge-events.ts` alert/raised |
| 内置适配器保留字 | `packages/ac-plugin-core/src/reserved.ts` BUILTIN_INBOUND_ADAPTER_IDS（qqbot / webui / system） |
| 装配 | `apps/catalog/profile/host.yml` 行 alerts / alerts-face；`packages/ac-host-rows/src/index.ts` HOST_ROW_FACTORIES + rowOptionsFor（dataRoot） |

验证：`packages/ac-alerts/tests`（归类 / 账本 / 配置 / 服务全链〔入向通道替身〕/ 贡献行）；`packages/ac-inbound-row/tests/system-channel.test.ts`（deliverSystem 入站链 / 文案分支 / 幂等 / 白名单缺省 / 通道缺席）；`apps/host/tests/e2e-host-alerts.test.ts`（真宿主 boot：行集派生、402 一行零判定、三 Agent 同挂一卷、监护事件→入站链→真邮局 outbox→判定会话 run-end 回环免疫、无 system 通道退化、关闭即静默）。

运营者接入：`inbound.channels` 加一条 `{ "id": "alerts", "adapter": "system" }`（可配 `egress: { channel, openid }` 转送到 IM、`route.allowedTargets` 限制可分派目标）；未配置 = judge 路由退化为仅记账。
