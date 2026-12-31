# QQ 回复「【补发】」链路分析：为什么会等用户下一条消息才补发

- 分析时间：2026-12-30 12:40–12:5x（+08:00）
- 触发：风栗 12:40 QQ 反馈——12:38 发了一个疑问表情后，QQ 紧接着冒出一条「【补发】此前未能送达的回复：F3 和 LHC 都有结果了：…」（截图 `workspace/home/files/admin/_tmp/48ed3e55c9ba.jpg`）。期望：回复应尽快送达，而不是等下一条用户消息才补。
- 范围：只读分析（未改源码、未提交）；AgentChat 主仓 0.9.0 发版冻结中。
- 结论性质：机制性问题（cr-1466 引入的设计选择）+ 两个可复现的次生缺陷（补发文案前缀叠加、多片部分失败重发重复片）。

---

## 一、结论速览

1. **这条补发不是「补发逻辑延迟了」，而是「原始终稿发送失败后根本没有自动重试」**：12:28:55 终稿直答出向调用 QQ `sendC2C` 返回 `fetch failed`（Node fetch 网络层错误），`sendOutbound` 把失败记到配对条目的 `undelivered` 字段后直接 return；**没有任何定时重试 / 退避**。
2. **补发只在 `onInbound` 入口挂了一个钩子**：该用户**下一条入站消息**（带平台 `msg_id`，即新鲜被动锚）到达时，在投递这条新消息之前先 `await flushUndelivered(...)`，用新消息的 `msg_id` 走被动回复窗口把积压的未送达出向逐条补发。所以「何时补」= 用户何时再发消息；12:38:58 的表情消息就是这个触发点。
3. **为何补发紧贴在表情之后、像对表情的回复**：`flushUndelivered` 在 `onInbound` 白名单校验后、本轮判定投递前**同步 await**，而判定者对表情的回复还要起 run/等模型（12:39:06 才发出）；于是用户视觉顺序是「我发表情 → 机器人立刻弹出【补发】→ 7 秒后才是针对表情的回复」。
4. **今天不是孤例**：10:00:19 也发生同一签名——`fetch failed` → 配对条目留 `undelivered` → 10:10:37 用户新消息到达才补发成功（间隔 10 分 18 秒）。两次都是网络瞬时故障（非 QQ 平台 4xx 拒收）。
5. **优化方向**：给未送达出向加后台自动重试（短延迟 + 指数退避 + 上限，利用原入站 `msg_id` 的 60 分钟被动窗口，并保留「下一条入站」作兜底）；同时修两个次生 bug（补发再失败会叠加【补发】前缀；多片发送第 N 片失败会整段重发已成功的片）并加并发/幂等护栏。
6. **冻结影响**：改动面在 IM 投递核心（`ac-inbound-core` / `ac-inbound-row` / 可选 `ac-im-qqbot`），与 0.9.0 发版冻结**直接冲突**（0.9.0 已 bump + 全量测试/预检通过，只差 push/tag）。**不建议在冻结期改码**，按新 CR 排入 0.9.1（或风栗拍板的发后热修）；本次只出报告。

---

## 二、12:12–12:40 投递时间线（+08:00）

数据来源：宿主日志 `workspace/home/.runtime/logs/host-2026-12-29T16-32-09-446Z.log`（下称 host.log）、配对表 `workspace/home/meta/inbound-pairings.json`、宿主源码。

| 时刻 | 事件 | 证据 |
|---|---|---|
| 12:12:36 | 风栗消息（`qq-mainb-ROBOT1.0…cd38…`）经判定者派活：`qq-maind-37d33a85-c874-45e0-a34b-89d18eb11f03`（票 `eefc9951`，第 7 轮续投），worker run `run-inbound-dispatch-119f48bc-446d-4f87-9f39-3170fede2c93` 起跑 | host.log L650-655；pairings 该条目 `createdAt=1798603956621` |
| 12:28:45 | worker 终稿命中：`qq-maind-37d33a85…`（steer 并入 0 条）→ 条目 `settledAt=1798604925140`（约 12:28:45.140）；通道 `digestMode=always` → 走结束通知给判定会话（`requestDigest`，不携终稿全文） | host.log L693-694；pairings `runId`/`settledAt` |
| 12:28:46 | 判定会话（admin）通知 run 收束（`run-inbound-digest-d957101b…`） | host.log L695、697 |
| 12:28:55 | 「通知 run 直答收尾（run 对账）：qq-maind-37d33a85…」→ `flushDigestByRunText` 直接 `void this.sendOutbound(hit.requestId, hit.source, text)`（判定者未调 `send_reply`，其终稿即给用户的内容） | host.log L696；`service.ts:2306-2325` |
| 12:28:55 后瞬时 | `sendOutbound` → `sendParts` → QQ 适配器 `sendC2C` 抛回 `{ok:false, error:'fetch failed'}` → `sendParts` 包装为「通道 qq-main 发送第 1/1 片被拒：fetch failed」→ `markUndelivered(requestId, text, reason)`，条目 status 仍为 settled/completed，不重试、不调度 | `service.ts:1921-1956`（catch 处 `markUndelivered` + `persist` + `return`）；`ac-im-qqbot/src/index.ts:419-449`；原始拒收原因由 12:38:58 补发成功日志回显 |
| 12:30:34–12:30:37 | QQ 网关收到服务端 4009「连接过期」→ 2s 后重连并 RESUMED。**发生在发送失败约 99 秒之后**，且出向走 REST（`fetch`）与网关 WS 独立，仅作网络抖动旁证 | host.log L700-705 |
| 12:38:58 | 风栗发疑问表情（新消息 `qq-mainb-ROBOT1.0…ZTcaPiJ…`，`createdAt=12:38:58`）→ `onInbound` 白名单通过 → **先 `await flushUndelivered(rt, openid, msg.msgId)`** → 用该表情的 `msg_id` 作新鲜被动锚 + `forceRef`，发送「【补发】此前未能送达的回复：\n」+ 原终稿 → 成功 → `markSent` + `clearUndelivered`，日志「**补发成功（qq-maind-37d33a85…，原拒收：通道 qq-main 发送第 1/1 片被拒：fetch failed）**」 | host.log L707；`service.ts:1053-1061`、`1983-1995`；pairings 该条目 `status=sent`、`sentAt` 12:38:58、`undelivered` 已清 |
| 12:38:59 | 表情消息登记判定 run 绑定（`run-inbound-1e4d0d11…`） | host.log L708 |
| 12:39:06 | 判定者针对表情的回复发出（同一条表情 `msg_id` 的下一个 `msg_seq`）：「你发了个疑问表情——我上一条太干巴了…」 | host.log L709-710；pairings 12:38:58 条目 `sentAt=12:39:06` |

**同类复现（今天上午）**：
- `qq-maind-b64fea1a-2bd0-4406-8f07-4b829105414e`：`createdAt 09:43:27` → `settledAt 10:00:11` → 10:00:19 通知 run 直答收尾 → 发送同样 `fetch failed` 落 `undelivered` → 直到用户 10:10:37 发新消息才「补发成功（…原拒收：…fetch failed）」（host.log L473；pairings）。
- 两次间隔 2 小时 18 分，故障类型完全一致（网络层 `fetch failed`，不是 400 超窗/429 配额拒收）。

---

## 三、全链路与根因

### 3.1 链路图（终稿路径，digestMode=always 缺省）

```
worker run/settled (onFrame service.ts:1726)
  └─ table.settleRun(...) → out (service.ts:1759)
  └─ digestMode=always → requestDigest(...) (service.ts:1787-1791 → 1832)
        └─ 投【结束通知】给判定会话（不携终稿全文）
判定会话通知 run 收束（onFrame → settleRun 未命中 → flushDigestByRunText:2306）
  └─ table.notifyHit(runKey) 命中 → sendOutbound(requestId, source, text) (2316)
        └─ sendRouted → sendParts (573) → adapter.send (QQ sendC2C:419)
              ├─ 成功：markSent + clearUndelivered (1967-1972)
              └─ 失败：markUndelivered(text, reason) + persist + return (1948-1955)
                        └─ undelivered:{text,error,at} 落配对表（ac-inbound-core:490-494）
【无重试调度】
下一条用户入站（onInbound service.ts:1033）
  └─ 白名单通过 → if (msg.msgId !== '') await flushUndelivered(rt, openid, msg.msgId) (1055-1061)
        └─ 取该 (channel, openid) 的 undelivered 条目（含 redirect 出口，2001-2007）
        └─ 逐条 sendOutbound(requestId, {...source, msgRef:freshRef}, '【补发】此前未能送达的回复：\n'+undel.text, freshRef) (1988)
```

### 3.2 「谁检测到未送达」与失败原因

- 适配器契约是「失败不抛，返回 `{ok:false,error}`」；`sendParts` 统一把 `!r.ok` 转成异常（`service.ts:573-584`），错误串形如「通道 qq-main 发送第 1/1 片被拒：<平台原文/适配器 error>」。
- QQ 适配器 `sendC2C`（`packages/ac-im-qqbot/src/index.ts:419-449`）在 `fetch` 调用（`POST /v2/users/{openid}/messages`）外层 `try/catch`，catch 返回 `err.message`——本次即 undici 的顶层 `fetch failed`。**根因类别**：本机到 `api.sgroup.qq.com`（或取 token 的 `TOKEN_URL`，`fetchToken:148-165` 同样无 catch 包装）的瞬时网络/DNS/连接错误；不是 QQ 返回的 4xx（4xx 会是 `sendC2C 400/429 …`）。
- 两个适配器缺陷会放大问题：
  1. `fetch` 无超时（`fetchToken` 与 `sendC2C` 均未设 `AbortSignal.timeout`）——网络挂住时发送可无限 pending；而 `flushUndelivered` 在 `onInbound` 里被 **await**，会连带卡住新消息的入站处理。
  2. `err.message` 只有 `fetch failed`，undici 的真实原因在 `err.cause.code`（如 `ECONNRESET/ETIMEDOUT/ENOTFOUND`）被丢弃，事后无法判因。
- 另：本次 host.log 中**找不到** `[inbound] outbound 发送失败（…）` 这条 `logger.warn`（10:00、12:28 两次均无），但 `补发成功` 日志能回显「原拒收：…fetch failed」；说明 warn 落盘/过滤存在缺口（或运行包与源码不一致），降低可观测性，建议一并核查。

### 3.3 「失败后进到哪个队列」——不是队列，是配对表条目上的一个字段

- `PairingRecord.undelivered?: { text: string; error: string; at: number }`（`packages/ac-inbound-core/src/index.ts:197-200`，随配对表 `meta/inbound-pairings.json` 持久化，重启不丢）。
- `markUndelivered` 只写字段，**不改 `status`**（仍为 settled/completed）；`clearUndelivered` 在发送成功时清掉（`service.ts:1968`）。
- `prune` 跳过带 `undelivered` 的条目（`ac-inbound-core/src/index.ts:668-675`）——所以待补发事实不会因 24h 终态留痕期被裁掉。
- 没有独立队列文件、没有重试计数、没有 `nextAttemptAt`、没有 worker/timer 消费它。

### 3.4 「为何兜底逻辑要等下一条入站才 flush」

- `flushUndelivered` 只有一个调用点：`onInbound` 内（`service.ts:1055-1061`），且前置条件 `msg.msgId !== ''`。
- 设计动机写在 cr-1466（`cr/logs/cr-1466.md`）与代码注释（`service.ts:1975-1982`）：QQ 主动消息受配额/窗口限制，**把用户下一条消息带来的新鲜 `msg_id` 当作唯一可靠的被动回复锚**；原条目的 `source.msgRef` 在失败时通常已超窗或被判过期，`forceRef` 显式绕开原条目的窗口判定（`sendOutbound:1941`；`passiveRefOf:547-550`，窗口 `PASSIVE_WINDOW_MS = 60min`，`service.ts:273`）。
- 现有定时器只有 `sweepExpired`（60s 周期，`service.ts:634`）：负责 pending 过期告知（`expire`）与通知链路两级超时（`sweepDigesting`，各 10 分钟，`service.ts:2277-2298`），**不扫描 `undelivered` 出向、不重试**。也就是说：失败后没有任何退避/重试，完全依赖用户再次发言。
- 结果：用户不发言 = 永远不补（直到其下一条消息，或 60 分钟后原锚彻底失效只能再走主动消息——仍可能被配额拒）。

### 3.5 次生缺陷（读码发现，现有测试未覆盖）

1. **补发再失败会叠加「【补发】」前缀**：`flushUndelivered` 把带前缀的整串传给 `sendOutbound`（`service.ts:1988`），而 `sendOutbound` 失败时把传入的 `text` 原样写回 `markUndelivered`（`service.ts:1953`）。第二次失败后 `undelivered.text` 已含一层「【补发】此前未能送达的回复：\n」，下一次 flush 再拼一层 → 前缀层层叠加。现有用例 `service.test.ts:3710`（补发再被拒）只断言了 `error` 刷新与恢复后发送成功，未断言 `undelivered.text`。
2. **多片部分失败会重发已成功片**：`sendParts` 逐片发送，第 2 片失败时第 1 片已送达；`markUndelivered` 记的是整段 `text`，补发/重试会从第 1 片重发 → 用户收到重复的第 1 片（QQ 的 `(msg_id,msg_seq)` 去重只在复用同 seq 时生效，重试会分配新 seq）。长终稿分片场景才会触发，但正是最需要补发的场景。
3. **并发 flush 无互斥**：`onInbound` 的 `await flushUndelivered` 没有 per-record 在飞锁；用户短时间内连发两条（或平台重投）时，两次 `onInbound` 都可能读到同一 backlog 并各发一次。`flushUndelivered` 在幂等去重之前执行（`service.ts:1055` 在 1064-1087 的 msgId 去重之前），平台同 msgId 重投也会先触发一次 flush。
4. **补发与被补发对象共享同一条入站消息的被动配额**：补发片与判定者对当前消息的回复都用最新 `msg_id` 的 `msg_seq` 序列（`passiveRecipient` `nextSeq`，QQ 被动上限 5 条/消息）；积压多时可能挤占本条回复额度（cr-1466 残余已提，本次未触发）。

### 3.6 与 07:25「判定串行 / 超时告知」的关系（同包不同链）

- 07:25:17 入站 `qq-mainb-…PASvkt…` → 07:25:18 run 绑定 `run-inbound-5e186c1b…`；该 run 07:27:30 才收束（耗时 132s）。期间 `sweepExpired` 在 **07:27:18**（`receptionTimeoutMs=120000` 到点）把该条目判 `expired`（判定）并向用户发「这条消息没能及时处理（超时）」；随后 07:27:27 判定者的 `dispatch_task` 迟到落地、07:28:06 给出了真正的方案答复（见 host.log 07:25-07:30；pairings 中两条 `expired` 07:25:17 / 07:26:25，以及 07:27:27 派活 `qq-maind-7fc9fc12…`、07:29:49 续投 `qq-maind-344e902a…`）。
- 这是**判定会话串行 + steer 阻塞导致判定 run 超过 120s 接收超时**的链路：`judgeDeliveryOf`（`service.ts:1499-1511`）在判定会话有在飞判定 run 且同源时选 `steer`，消息并入慢 run；`sweepExpired`（`service.ts:2229-2264`）不看 run 是否其实仍在跑，到点即发超时告知。
- 与本次「补发」链路**不是同一条因果链**，但同属 `ac-inbound-row` 的「用户侧送达/告知语义」：一个把迟到的结果补发错位，一个把仍在跑的任务误报超时。建议后续在同一个 CR 里一起排（至少统一通知语义与去重），但修复点不同。

---

## 四、优化方案（按优先级）

### P0 —— 后台自动重试（消除「等用户下一条消息」）

**目标**：终稿/告知发送失败后，由平台自己在后台重试，不等用户发言。

1. **扩展 `undelivered` 字段为可重试状态**（`ac-inbound-core/src/index.ts`）：
   ```ts
   undelivered?: {
     text: string;          // 原始正文（不带【补发】前缀——见 P1）
     error: string;
     at: number;            // 首次失败时刻
     attempts?: number;     // 已尝试次数（首败记 0 或 1）
     nextAttemptAt?: number;// 下次允许重试时刻
     terminal?: boolean;    // 不可重试（如 400 msg id expired / 永久 4xx）
   }
   ```
   随表持久化（`fromJSON` 坏形状丢弃），`prune` 继续豁免。
2. **在 `InboundService` 加「未送达重试扫描」**：复用 60s `expireTimer` 或在 `sweepExpired` 里加一段 `sweepUndelivered()`：
   - 遍历所有 `undelivered && !terminal && now >= nextAttemptAt` 的条目（按 `source.channel/openid` 分组）；
   - 每次尝试用 `passiveRefOf(rec.source, rec.createdAt)` 拿原入站被动锚（60 分钟窗口内都有效）调用发送；**不依赖用户新消息**；
   - 指数退避：例如 5s → 15s → 45s → 2min → 5min → 10min（上限 6~8 次或到被动窗口边界 `PASSIVE_WINDOW_MS`）；`nextAttemptAt` 持久化，重启不重置计数；
   - 分类可重试性：网络类（`fetch failed`/超时/5xx/429）可退避重试；`400 msg id expired`（原锚过期）或已超 60 分钟窗口 → 标 `terminal` 或等待下一条入站（现有 flush 兜底保留）；重试成功 → `markSent` + `clearUndelivered` + 日志；
   - 立即短延迟首次重试可在 `sendOutbound` catch 内 `setTimeout` 触发一次（不阻塞调用方），周期扫描兜底。
   - 注意：定时扫描必须走**同一个发送入口**（`sendParts` / `sendRouted`）与同一配额计数（`nextSeq`），避免和 `flushUndelivered`、`send_reply` 竞态。
3. **QQ 适配器加 fetch 超时与原因保留**（`ac-im-qqbot/src/index.ts`）：
   - `fetch` 加 `signal: AbortSignal.timeout(10_000)`（`sendC2C` 与 `fetchToken`）；catch 里把 `err.cause?.code` / `cause?.message` 拼进 error（如 `fetch failed(ECONNRESET)`），便于判可重试与排障；
   - `sendC2C` 的 `r.status` 分类写到 error（已有 `sendC2C 4xx` 前缀），可在行侧按正则分类。
4. **核清 host 日志缺失的 `[inbound] outbound 发送失败` warn**：确保失败分支可观测（本次两次失败只靠后来「补发成功」日志反推出原因为 `fetch failed`）。

**改动文件**：`packages/ac-inbound-core/src/index.ts`、`packages/ac-inbound-row/src/service.ts`（新增 `sweepUndelivered` + 重试入口）、`packages/ac-im-qqbot/src/index.ts`；测试 `ac-inbound-row/tests/service.test.ts`、`ac-inbound-core/tests/inbound-core.test.ts`。
**工作量**：约 1.5–2.5 人日（含测试与真机回归）。

### P1 —— 去重 / 幂等 / 文案与顺序

1. **修前缀叠加**：`undelivered.text` 只存原始正文；`flushUndelivered`/重试发送时再拼前缀（或单独传 `kind/prefix`），失败刷新 `error/at/attempts` 时不改正文。顺带在 `sendOutbound` 的「最近 send_reply 雷同」去重比较里用去前缀后的正文。
2. **修多片重发**：`sendParts` 返回已成功片数（或由 `sendOutbound` 记录 `partsSent` 到 `undelivered`），重试只发未成功的片；确保 `msg_seq` 每次分配新号且只对未送达片分配，避免重复送达。
3. **并发互斥**：`flushUndelivered` / 重试扫描按 `requestId` 加在飞集合（`Set<string>` 或 Map），在飞时跳过；仍保证「失败后不循环轰炸」。
4. **【补发】文案与时间**：改为带原时刻的明确标注，如「【补发 · 原回复 12:28】此前未能送达的回复：…」，让用户一眼区分「不是对刚发消息的回应」；也可在文案里附一句「这条是之前发送失败后自动补发的」。不建议删掉【补发】标记（用户需要知道这是延迟到达的旧回复）。
5. **顺序**：`flushUndelivered` 可用 `void` 异步并行（不 `await` 阻塞本条入站），但与判定 run 的回复仍可能同锚；若要严格保证「先补发后新回复」可保持当前 `await`——真正减少这种视觉错位的是 P0 自动重试让该路径成为少数兜底。可选：对纯表情/极短消息（无实质文本）延后 1–2 秒再 flush，让用户先看到对新消息的 ack 或至少不抢在判定之前（收益小、复杂度高，列为可选项）。
6. **失败对用户可见提示**：重试进行中不必打扰；达到上限或判定 `terminal` 时，在下一条入站补发前缀中标「此前多次发送失败」，或在 outbound 账本/诊断面暴露状态；不要把「发送失败」本身当作普通回复发（通道本身可能处于故障）。
7. **补发配额保护**：积压条数超过被动配额余量（QQ 5 条/消息）时按序只发前 N 条，其余留待重试/下一条入站，避免挤占本条回复（cr-1466 残余）。

**工作量**：约 1–1.5 人日（P0 落地后同批做最省）。

### P2 —— 与 07:25 超时告知/判定串行一并治理（独立 CR 候选）

1. `sweepExpired` 在判定条目已绑定在飞 run 且该 run 仍活跃时，不按固定 120s 判「没能及时处理」，改为顺延/静默（run 收束统一走 `settleRun` 或失败文案）；或在判定 run 收束时补结（现有 `sweepReconcile` 已做补结，但超时告知已先发出）。
2. `judgeDeliveryOf` 的 steer 合并策略 + 判定会话串行（慢 run 阻塞新消息）评估，避免让一条消息的判定被前一条拖过 120s。
3. 与 P0 共用「送达/告知状态」口径：超时告知发送失败也落 `undelivered`（已存在），应同享自动重试。

**工作量**：约 0.5–1 人日（不含判定链路重构）。

---

## 五、是否与 0.9.0 发版冻结冲突

- **冲突（不建议冻结期合入）**：
  - 0.9.0 已完成版本 bump、CHANGELOG 归档、全量单测（743 文件/6692 用例）与 `release:preflight` 通过，当前只差 `git push origin main` + `git tag v0.9.0`（见 `reports/release-0.9.0-checklist.md`）。
  - 改进触及 `packages/ac-inbound-core`（持久化字段形状）、`packages/ac-inbound-row`（投递核心 `service.ts`）、`ac-im-qqbot`（适配器），属于核心 IM 链路，需要新增测试、全量回归、typecheck/check:deps 与发版预检重跑；冻结期改会打乱已完成的发版验证链。
  - 且需要**新 CR**（当前台账最新 cr-2213，下一空号约 cr-2214；按 cr 技能登记取号，本文未登记 CR、未改源码）。
- **建议**：
  1. 0.9.0 按既有清单先发（本问题不影响首次发送成功的主路径，仅影响失败后的补偿送达；且 cr-1466 的兜底保证最终可送达）。
  2. 新开 CR 落 P0（自动重试）+ P1（前缀叠加/多片幂等/并发锁/文案时间），作为 **0.9.1** 首发内容；若风栗认为线上体感优先，可考虑发后即做 0.9.1 补丁（改动集中在一个包 + 适配器，风险可控）。
  3. P2（07:25 超时误报/判定串行）另立 CR 评估，不与 P0 混批。

---

## 六、关键代码坐标（行号为当前 HEAD 工作树）

| 文件 | 位置 | 作用 |
|---|---|---|
| `packages/ac-inbound-row/src/service.ts` | 1053-1061 | `onInbound` 唯一 `flushUndelivered` 钩子（要求 `msg.msgId !== ''`；在幂等去重之前） |
| 同上 | 1921-1973 | `sendOutbound`：失败 → `markUndelivered` + `persist` + return（1953）；成功清 `undelivered`（1968） |
| 同上 | 1983-1995 | `flushUndelivered`：拼「【补发】」前缀 + `forceRef` 逐条重发 |
| 同上 | 2001-2007 | `undeliveredBacklog`（含 redirect 出口收件人） |
| 同上 | 2306-2325 | `flushDigestByRunText`（12:28:55 通知 run 直答收尾 → `void sendOutbound`） |
| 同上 | 573-584 / 547-564 | `sendParts`（失败转异常、无部分进度）/ `passiveRefOf` + `passiveRecipient`（60min 窗口 + `nextSeq`） |
| 同上 | 273 / 2229-2264 | `PASSIVE_WINDOW_MS=60min` / `sweepExpired` 60s 周期超时扫描（不处理 undelivered） |
| 同上 | 1499-1511 | `judgeDeliveryOf`（判定会话串行下 steer/queue 判定，与 07:25 相关） |
| `packages/ac-inbound-core/src/index.ts` | 197-200 / 490-507 / 668-675 | `PairingRecord.undelivered` / `markUndelivered`·`clearUndelivered`·`undeliveredFor` / `prune` 豁免 |
| `packages/ac-im-qqbot/src/index.ts` | 148-165 / 419-449 | `fetchToken` / `sendC2C`（裸 fetch 无超时，catch 只回 `err.message`=fetch failed） |
| `packages/ac-inbound-row/tests/service.test.ts` | 3678-3732 | 现有补发用例（未断言再次失败后的 `undelivered.text`） |

---

## 七、证据文件清单

- 宿主日志：`workspace/home/.runtime/logs/host-2026-12-29T16-32-09-446Z.log`
  - L473（10:10:37 补发成功，10:00 同签名失败）
  - L693-697（12:28:45 终稿命中 / 12:28:55 通知 run 直答收尾）
  - L700-705（12:30:34 QQ 网关 4009 重连，仅旁证）
  - L707-710（12:38:58 补发成功 → 表情消息登记 → 12:39:06 对表情的回复）
- 配对表：`workspace/home/meta/inbound-pairings.json`
  - `qq-maind-37d33a85-c874-45e0-a34b-89d18eb11f03`（created 12:12:36，settledAt 12:28:45，sentAt 12:38:58，source msgRef 为 12:12 消息）
  - `qq-maind-b64fea1a-2bd0-4406-8f07-4b829105414e`（10:00:11 settled，10:10:37 才送达）
  - `qq-mainb-…ZTcaPiJ…`（12:38:58 表情消息，12:39:06 判定回复）
- 截图：`workspace/home/files/admin/_tmp/48ed3e55c9ba.jpg`（12:38 表情 + 【补发】文案）
- 历史 CR：`cr/logs/cr-1466.md`（undelivered + 下一条入站补发机制引入）；`cr/logs/cr-2212.md`（判定「双发」评估，相关但不同问题）
