# run 生命周期收口与 runState 分桶设计（run-state-conversation-buckets）

> 性质：域深设计——run 的相位模型收敛为「排队 / 思考 / 执行」三态，等人不再是 run 的状态；壳侧 run-state 快照按会话分桶并带相位，经宿主透传至 `runs/snapshot`；任务看护改按相位判定。
> 状态：现行 · cr-1609 2026-12-06 成文 · cr-1610 ~ cr-1615 2026-12-06 实施完毕（分批 A–F，各批偏差见 §5.2 实施注；计划档已归档 [archive/session/run-state-conversation-buckets-plan.md](archive/session/run-state-conversation-buckets-plan.md)）。
> 读者：动 `ac-shell-conversation` runState / `apps/host` 编排面与轮询器 / `runs/snapshot` 读面 / `ac-ask-questions` / 任务看护（`ac-inbound-row` custody）/ 运行矩阵与跟踪面板的人。

## 〇、一句话

**run 只在三件事之间切换：排队、等模型、跑工具。所有「等人」都变成会话的待办事实——发起即返、run 收束、结果到达时投信唤起新 run。**

| 问 | 答 |
|---|---|
| 要解决什么 | ① 等人的 run 吊着不收束，外面看和「没开始」一样；② 停滞看护靠账本修改时间猜「卡死」，一步跑得久就被误判，三次即自动撤回 |
| 怎么解 | ① 去掉 run 的等人态（ask 提问后收束）；② run 的相位由壳显式报出，看护按相位判定 |
| 谁受影响 | 壳 `runState()`、宿主 `peek()` 与轮询器、`runs/snapshot` 载荷、看护、运行矩阵与跟踪面板、`ask_questions` |
| 不动什么 | 审批卡在有人会话的等待（保留，见 §5.4）；持久账本；`run/settled` 帧的双源对账 |

## 一、现状与根因（成文时的基线——已随 cr-1610 ~ cr-1615 实施改写，留作动机记录）

### 1.1 等人态的来历

`ask_questions` 最初的设计是一条直线：调用工具 → 返回「已发起提问」→ 模型可继续执行不受影响的操作 → run 收束 → 用户回答到达时唤起。

「挂起重构」（归档档 `docs/design/archive/session/ask-questions-suspension-plan.md`，标 2026-02-00，实际随 2026-10-26 批量提交入库）把它改成：模型停在自然停点时，若本 run 有未答复的提问，run **不收束**，由 `loop/run-idle` 吊住等人，回答后同 run 续走。

那次重构的动机是「正常等待」与「崩溃后恢复」两条路径合一。结果是恢复路径没有减少，反而多出一整套挂起期的对账：

| 后续修补 | 内容 |
|---|---|
| cr-580 | 宿主重启后 pending 提问无从恢复，run 挂死占门 |
| cr-636 / cr-747 | answered 交互的跨壳重放、二次唤醒 |
| cr-734 | 待答提问需扫盘拉壳，否则成死信 |
| cr-729 | 子 Agent 挂起提问对父不可见，父子互等 |
| cr-1148 | 无人会话加 10 分钟无回音期限 |

根因一句话：**「等人」被做成了 run 的状态，于是 run 的生命周期、恢复、观测全都要为它开特例。**

### 1.2 看护误判的根因

看护的停滞判据是「会话账本超过 `stallMs`（缺省 10 分钟）没有新写入」。账本只在一步**结束后**才写，所以一步跑得久（全量测试、构建、等子 Agent）与真卡死同形。三级阶梯按票本轮计：第 1 次提醒执行会话、第 2 次升级判定会话、第 3 次起自动撤回（票落 cancelled、中断在飞 run，终态不可续投）。

壳其实知道自己每个 run 在干什么，但 `runState()` 只报四个字段（会话、runId、开始时间、排队数），宿主看不到相位，看护只能猜。

### 1.3 无人会话的两条等人路径（现状核实）

| 路径 | 无人会话的现状 |
|---|---|
| 审批卡 | **不开卡**：`respondersOf` 判无人 → 直接拒绝工具调用（`packages/ac-permission-gate/src/index.ts`）。拒绝文案已说明「无人可批、未预授权」 |
| `ask_questions` | 开提问并带 10 分钟期限；超时关闭，注入「用户未响应」让模型自行决断 |

审批「不开卡」是既定裁决（一次 run 上百次工具调用，逐次审批不可行），本设计维持。`ask_questions` 的 10 分钟期限随挂起态一并退役（§5.2）。

## 二、相位模型

```
queued ──▶ thinking ⇄ acting ──▶ settled(ok | interrupted | error | max-steps)
```

| 相位 | 含义 | 合法停留 | 对看护的含义 |
|---|---|---|---|
| `queued` | 在会话队列里，未起 run | 受消费方活性约束 | 排队过久是真信号 |
| `thinking` | 模型调用在途 | 分钟级 | 超过阈值可怀疑挂死（先对账再介入） |
| `acting` | 工具执行中（带工具名、发起时刻） | **无上限** | 时间不构成信号，只看内容是否循环 |
| `settled` | 已收束 | 终态 | — |

规则：

1. 每个相位自带 `since`（进入时刻）。「静默多久」= 当前相位已持续多久，不再由账本修改时间推断。
2. **没有 `waiting` 相位。** 等人不是 run 的状态，是会话的属性，由会话桶的 `pending` 表达（§3.1）。
3. 工具自带的限时等待（`send_agent wait`、子 Agent `await`，缺省 60 秒）属于 `acting`：有上限，是工具执行的一部分。
4. 同一步可并发多个工具（上限 5），「当前工具」是一组不是单个。

## 三、快照形状

### 3.1 壳侧应答与宿主镜像

```ts
run-state → {
  bootId,
  busy,
  conversations: [{
    conversationId,
    run?: {
      runId, startedAt,
      phase: 'thinking' | 'acting',
      since,                 // 进入当前相位的时刻
      step,                  // 已完成步数
      tools: [{ name, startedAt }],   // phase = acting 时非空
    },
    queue: [{ id, enqueuedAt, source }],   // 排队中、未起 run
    pending: [{              // 该会话未答复的交互（等人事实，不挂在 run 上）
      id, kind: 'ask' | 'approval', since,
    }],
  }],
  recentSettled: [...],      // 对账尾巴，不变
}
```

按会话分桶的依据：架构原则规定会话态按 conversationId 对桶键寻址，队列、run、等人都属于会话。一个会话至多一项，`run` 缺席表示该会话此刻只有排队或等人。

### 3.2 RPC 载荷（`runs/snapshot`）

```ts
{
  digest, generatedAt,
  conversations: [...],      // 会话元信息，不变
  activity: [{               // 取代 running[]
    agentId, conversationId, handle,
    run?:    { runId, startedAt, phase, since, step, tools },
    queue:   [{ id, enqueuedAt, source }],
    pending: [{ id, kind, since }],
  }],
  groups: [...], usageTotals
}
```

分桶一贯到底（用户裁决）：壳 → 镜像 → RPC 载荷同形，不在中途拍平。运行矩阵与跟踪面板随批迁移。

### 3.3 宿主侧透传

`peek()`（`apps/host/orchestrator.ts`）对回执逐字段重建，是宿主对自身内存的保护，保留；抄写清单扩到新形状。镜像类型 `RunStateSnapshot` 单源化——目前 `orchestrator.ts`、`apps/host/boot.ts`、`packages/ac-host-webui/src/face-ops.ts` 各手写了一遍三字段形状，统一引用一处。

这类抄写漏字段不报错、测试若不断言新字段即全绿，计划档为此单列验证目标。

### 3.4 指纹

`runs/snapshot` 的 digest 目前对活跃集只取 `agentId@会话#开始时间`。相位、工具名、`since`、排队 id、等人 id 进指纹（它们只在转移时变）；`step` 不进（否则每步推整份载荷）。

## 四、分层与归位

| 层 | 拥有 | 暴露 |
|---|---|---|
| `ac-agent-loop` | 相位词表与转移（它知道自己在调模型、跑工具、在自然停点） | 同步读 `phaseOf(conversationId)`，服务方法 |
| `ac-shell-conversation` | 会话桶：队列、门、在途 run、本壳交互 | `runState()` 把四者合成一份，经 admin 帧应答 |
| 宿主编排面与轮询器 | 镜像 | 每 2 秒整份替换，字段透传 |
| `runs/snapshot` | 读面 | `activity[]` |
| 看护（`ac-inbound-row`） | 策略 | 经注入端口读镜像，按相位规则判定 |

选同步读而不是再发一个相位事件：相位是循环的状态而不是通知。让壳去订阅多个细粒度事件再折叠一遍，等于在远离定义的地方复述定义。既有细粒度事件（`loop/step-started`、`tool/started` 等）照旧，它们服务流式桥与账本。

## 五、等人：收束后唤起

### 5.1 `ask_questions` 回归直线

| | 改前 | 改后 |
|---|---|---|
| 提问后 | 模型可继续；停下时若有未答复提问则 run 挂起 | 模型可继续；停下即收束 |
| 回答到达时 run 仍在跑 | 步边界注入（不变） | 步边界注入（不变） |
| 回答到达时 run 已挂起 | 同 run 续走 | —（不存在此态） |
| 回答到达时 run 已收束 | 投答案进会话，唤起新 run（late-reply，不变） | 同左，成为唯一路径 |
| 无人会话 10 分钟期限 | 有 | 退役（run 不吊着） |

代价：模型不能在同一 run 内「先问、停、等答案、接着干」。它要么不停（继续干不依赖答案的活，回答到达走步边界注入），要么收束后由回答唤起。工具返回文案改为「提问已发起；本 run 收束后，回答到达会自动唤起继续」。

### 5.2 退役清单

| 项 | 位置 | 处置 |
|---|---|---|
| 挂起等待监听器 | `packages/ac-ask-questions/src/index.ts` `loop/run-idle` 订阅（约 100 行） | 删 |
| `loop/run-idle` 接缝 | `packages/ac-agent-loop/src/{events,service,contract}.ts` | **退役**：唯一住户离开后是零住户接缝，留着即下次腐化入口 |
| 无人会话期限 | `noReplyDeadlineMs` / `NO_REPLY_TIMEOUT_MS` 的 ask 侧使用 | 删 |
| `suspending` 集合 | 三态分流里的「挂起」一态 | 删。实施注 cr-1610：`openByRun` 登记表一并退役——挂起监听器离开后其唯一清理点消失，「在场」不再等于「活着」；`agentLoop.steer()` 的返回值即活性判定（run 在跑步边界注入 / 已收束 late-reply 唤醒），且等人归属会话而非发起它的 run |
| run_code 预算冻结 | `packages/ac-run-code/src/tool.ts` 冻结段 | 保留——豁免源现在只剩审批卡（§5.4） |
| 子 Agent `asking` 状态 | `packages/ac-shell-subagent/src/service.ts` `awaitReplyThenAsk` / `pendingAskOf` | 退役：子一提问即收束，父拿到的是带「已提问待答复」的终稿而非 `asking`。实施注 cr-1610：`pendingAskOf` 保留作 `answer` 的交互 id 定位（工具 schema 无 interaction_id 参数，父无从得知）与 brief 引导载荷（state=idle 带 interaction_id / questions） |

全仓 `loop/run-idle` 挂靠核实（2026-12-06）：源码仅 `ac-ask-questions` 一处订阅，其余为循环侧发出点、契约测试与注释。

### 5.3 等人成为会话事实后的消费者

| 消费者 | 改动 |
|---|---|
| 任务账 | `blockers[]` 归属由「该会话在飞且已绑 run 的派活」改为「该会话最近的派活」——run 收束后等人仍在 |
| 注意力面板 / 判定输入 | 「等人」直接读会话的 `pending`，带等了多久 |
| 前端 | 提问卡与会话绑定而非与 run 绑定（现状已是按会话恢复，影响小） |

### 5.4 审批卡：保留，独立缺陷另排

有人会话的审批等待走在工具执行链里（权限门拦截 → 开卡 → 工具调用吊着 → 批准后执行），与 `run-idle` 无关，是 `acting` 相位。**本设计不动它。**

核实出的独立缺陷（不在本批，后续排期）：run 被中断或壳重启后，审批卡没人关闭——`askApproval` 的等待面不监听中断信号，卡继续挂在前端，点批准会写入答案但无 run 消费。彻底解法是「可恢复续跑」（中断在等审批处，批准后续跑）——设计见 [approval-resume.md](approval-resume.md)（cr-1643，设计成文，实施未开始）。

### 5.5 late-reply 作答行的展示数据面与回并（cr-1737 续修）

§5.1 把 late-reply 变成唯一唤醒路径后暴露的缺口：两条作答路径只有 steer 带展示数据面（`injectMeta = { injectSource, label, payload }` → 消费点落账 + 直播帧），late-reply 的事件信封只有正文——落裸机制行（`source:event`），前端无数据面，把给模型看的全文当事件分隔行直出；且提问行与作答行无关联键（账本只追加不更新），原提问卡永远「等待中」（01a26887 现场）。

| 层 | 裁决 |
|---|---|
| 工具行 | 作答展示数据面两路同一份：steer 作 injectMeta；late-reply 经 `deliver({ origin, display })` 随事件投递。`display = { injectSource, label, payload }`，payload 含 `interactionId`（提问行 payload 同键——两行的唯一对账依据） |
| 会话服务 | `display` 走信封 `payload.display` 透明通道（不进 run meta）；`inboundRowOf` 读回随 context 行落盘：`source` 仍是机制词 event（LLM 回放 / 轮边界语义不变），展示数据面在旁键 `injectSource` / `label` / `payload`；带展示数据面的事件行**落账即发** `session/context-injected`（与 silent 便签同款——直播期就并卡，不等收束重拉） |
| 账本投影 | 事件行 ViewRow.`source = injectSource ?? 'event'`（ViewRow.source 的契约即「卡片注册 match 键」）+ label / payload 随行 |
| 直播帧两跳 | `context-injected` 帧从壳事件到前端要过两跳白名单重建（壳 `apps/shell/boot.ts` 的 `contextInjectedFrameOf` + 宿主 `ShellStreamBridge` 的 meta 子集透传）——展示数据面的每个键两跳都要进名单，漏一处即整键剥落（payload 首版就丢在这里）。两跳各有字段清单测试锁 |
| 前端 | `buildTurns` 问答回并：作答行不另出卡 / 分隔行，收尾把 `{ answers, outcome }` 补丁写到同 `interactionId` 的**已挂载**提问卡上（挂载路径对卡做展开拷贝——原地改发起卡对象到不了轮上）。专用卡未注册（ac-client-ui-ask 摘除）或提问卡不在窗口 → 作答行独立成卡（回落，不丢「已回答」事实） |
| 用户气泡 | user 域作答出站行（cr-1547）携带 `payload = answerPayload(record)`；转录视图渲染 QA 两行专用气泡（多题画线分隔），正文 `answerLines` 不变（IM 视图 / 复制文本） |

## 六、看护按相位判定

| 相位 | 判据 | 动作 |
|---|---|---|
| `pending` 非空 | 等人 | **不判停滞**（结构上不可能误判，取代原「等人豁免」的配置查询） |
| `acting` | 只做循环内容检测（同一错误重复 / 同一步骤连续同参同果） | 命中才介入；时长无关 |
| `thinking` | 相位持续超阈值 | 怀疑挂死 → 先对账 → 仍如此才介入 |
| `queued` | 排队时长超阈值 | 升级给判定会话，赶在配对表过期（30 分钟）之前 |

账本修改时间判据整段删除。循环检测命中后计数清零的机制保留。

### 6.1 第三级降为只通知（用户裁决）

中断丢失的是上下文与半截状态，等待只多花时间，两者损失不对等——与 cr-1608（预算闸退役）同一原则。

| 级 | 改前 | 改后 |
|---|---|---|
| 一级 nudge | 提醒执行会话 | 不变 |
| 二级 escalate | 投判定会话 | 不变 |
| 三级 | **自动撤回**（两账 cancelled + 中断在飞 run） | **只投升级信**给判定会话，注明「已连续 N 次介入未改善」，由判定者决定是否向用户汇报 |

撤回权留给人：面板手动 stop 的路径不变。`loop` 与相位超时共用一个阶梯计数——都是「这个任务出问题了」的证据，合并意味着持续出问题的任务更早被人看到。

### 6.2 看护读快照的方式

看护经 `rowOptionsFor` 注入的端口读轮询器镜像（与 `shellControl` 同一个接线口）。订阅轮询器即养活它（每 2 秒全量探测所有活壳）；镜像的新鲜度是 2 秒一拍，只在有订阅者时刷新。

## 七、前端迁移（随批）

| 位置 | 改动 |
|---|---|
| `packages/ac-client-ui-runview/client/index.ts` | `running[]` → `activity[]`；矩阵的运行中格与 `runningTotal` 取 `run` 在场的条目 |
| `RunTrackingPanel.vue` | 列表读 `activity`；新增「排队中」与「等人中」分组 |
| `conversation/stats` | 不变（已裁成 `agentId` + `conversationId`） |
| `session/history` 活投影 | 不变（只用 `runId` 门控） |
| 会话状态行（`deriveRunStatus`） | 本批不改；后续可读快照相位取代猜测 |

## 八、与持久账的关系

相位不落盘。壳崩了，在途相位随 run 消失——这是对的，孤儿 run 由账本的「有起无止」识别。等人事实在交互存储里本就有，宿主重启后「等人多久」可从它重建，不新增持久化。

## 九、跨代兼容

新宿主配老壳时相位与分桶缺席，`peek()` 按旧形状回填为无相位的桶；看护遇未知相位**不做任何时间判定**（宁漏不误）。

## 十、裁决记录

| # | 裁决 | 依据 |
|---|---|---|
| 1 | run 无等人态；等人是会话事实 | 用户裁决 2026-12-06：干净的设计 |
| 2 | 分桶一贯到 RPC 载荷 | 用户裁决；运行矩阵与跟踪面板迟早要随架构更新 |
| 3 | `loop/run-idle` 接缝退役 | 唯一住户离开；零住户接缝是腐化入口 |
| 4 | 审批卡在有人会话的等待保留 | 用户裁决：还没到退役的时候 |
| 5 | 无人会话审批不开卡 | 既定裁决，维持 |
| 6 | 看护第三级只通知 | 用户裁决：中断丢得多，等待只多花时间 |
| 7 | 相位由循环同步读暴露，不另发事件 | 相位是状态不是通知 |

## 十一、被取代的裁决

| 档 | 裁决 | 处置 |
|---|---|---|
| `docs/design/archive/session/ask-questions-suspension-plan.md` | 裁决 #5「竞态窗口：同 run 续走」 | 取代——提问后收束，回答唤起新 run（cr-1610 已实施退役） |
| `docs/design/platform/superagent-tickets-plan.md` §3.5 | 停滞判据 = 账本写入时长；三级 = stop | 已于 cr-1613 / cr-1612 改写为相位判据与只通知 |

## 十二、参考

- 任务账与看护现状：`docs/design/platform/superagent-architecture.md` §4.3、`docs/design/platform/superagent-tickets-plan.md` §3.5
- 前端运行状态现状：[run-status-state-machine.md](run-status-state-machine.md)
- run 收敛 checkpoint：[run-lifecycle-checkpoints.md](run-lifecycle-checkpoints.md)
- 看护误判实例：cr-1603（B4 落地）、cr-1608（预算闸退役）；B5 票审批死锁见 cr-1605

> 变更登记：cr-1609 成文；cr-1610 ~ cr-1615 实施（批 A–F：状态行、§5.2 实施注、§十一）；cr-1643 §5.4 指向可恢复续跑设计档。