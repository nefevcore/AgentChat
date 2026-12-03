# 交接：群/IM 视图 user 账本直读 + 双域 ts 口径 + 委托桶私信（2026-12-03，cr-1547…1554）

> 下会话入口：创造模式（有 `restart_host` / `restart_shell` 工具面）。先读本文，再按需读 `cr/logs/cr-1547.md` … `cr-1554.md`。设计档：`docs/design/webui/dual-view-session-plan.md` 状态板 P7–P9。

## 0. 一句话现状

**域分工契约落地**：IM 视图 = user 账本（`agents/user/sessions/<id>/`，投递事实流）；轨迹视图 = agent 账本（终稿 + journal 步）。群视图改纯 IM 语义、user 域对群恒落双向行、群契约重申、系统状态注入门控、双域 timestamp 口径统一、委托会话可私信用户。代码 + 测试 + 台账全部完成，**全仓 `test:unit` 532/532、typecheck / lint / check:deps 全绿**。工作区 **66 文件未提交**（HEAD = `0e96eb98`），其中 4 个 CR 非本线（见 §5）。

## 1. 本线各 CR（按序）

| CR | 做了什么 | 关键裁决 |
|---|---|---|
| **1547** | 群 `group/history` 与 1v1 `view:'im'` 共用 `assembleUserImView`（单域读 user 账本）；`foldUserIm` 替代白名单/排除法双模；`GroupMessageView` 收成纯 IM 行；user 域补群写面（`UserStub.writeOutbound` + 群扇出补投 user 端点 + ask 作答出站行） | 群视图接受**纯 IM 语义**（思维链归「成员轨迹」下钻）；**不迁移**存量；**终稿不进群 IM 账本**（终稿 ≠ 投递事实，N 成员 × 每条消息 = N 倍噪声） |
| **1550** | `GROUP_CONTRACT_TEXT` 解冻重申：「群里说话只有一条路 send_group；终稿 ≠ 群消息；沉默 = 不写终稿不空转」；`ac-env-pulse` 注入门控 = `restart_host`/`restart_shell` 工具面在场 | 引导文本**没丢**，是 cr-712 终稿回投期间「直接输出不会发到群聊」为假、模型习得直答，cr-1547 纠回后须重申；广播抑制扩散**不做**（设计行为） |
| **1551** | `e2e-rsi` adopt 改 `waitForFingerprintRoot` 轮询 + `.catch(reject)` | 测试竞态，产品侧 `orchestrate.ts` 无此问题 |
| **1552** | 三处测试改正断言谓词轮询（负断言保留固定等待）→ 牵出**真缺陷**：`postReply` 终稿回信直发不经 `deliver()` 打戳，user 域入站行 ts 回落落行时刻 → 满载下答一被排到问二之后。修法 = **终稿时刻单源**（同一 `finalTs` 作终稿行 timestamp 与回信 `sentAt`；`writer.settle` 接受显式 timestamp）；群侧 `groups-row`/`GroupShim.send` 同补 | 「单跑过 = flaky」是懒惰结论；同一事件两域同一时刻必须用**同一个值**，不能两次 `Date.now()`。顺手清 4 处既有 lint 债（`89d02ea5` 清空抑制表后裸露） |
| **1554** | a~b 委托会话里 `send_agent(to:user)` 放行——落 `pairKey(from,user)`，与 `self~self` 同语义；`DIRECT_IM_CONTRACT` 注入面扩到委托桶（文案如实：终稿送达发起方、私信送达 1v1）；群在册语境仍排除 | **用户推翻 cr-1339**：「a~b 调用 send_agent(to:user) 等同于主动发送消息给 user，正如 self~self 自会话」。我曾误判为「既有设计」 |

## 2. 运行时状态

- 宿主已换代到含 cr-1552 的代码（pid 16252，`host-boot` seq 1173）；双域 ts 恒等已在 nana 终稿上实测（两域均 `06:47:59.461Z`）。
- **cr-1554 未生效**：`ac-messaging-tools` 是壳侧行，运行中的壳仍是旧代码。本会话 `restart_shell` 报 unknown tool（`restart` 行是创造预设专属 cr-635）——** 创造模式下第一件事：`restart_shell`**。

## 3. 下一步（优先序）

1. **提交**：66 文件按 CR 拆提交（建议 1547 / 1550+1551+1552 / 1554 三组；1548/1549/1553 归其他会话，`cr/cr-log.md` + `cr-meta.json` 是共享文件需合并处理）。`pnpm-lock.yaml` 变更来自 cr-1550 给 `ac-env-pulse` 加 `ac-agents` 运行时依赖。
2. **观察 cr-1550 契约生效**：在群里发一条，看 news/neko/tester 是否回到 `send_group`（nana 本来就会）。若仍终稿直答，考虑 per-Agent `settings['group'].contractText` 加强。
3. **验证 cr-1554**：换代后在 a~b 委托会话里 `send_agent(to:user)` 应成功落 `pairKey(from,user)`；用户侧 1v1 能看到。

## 4. 遗留（已记台账）

- `ac-inbound-row/tests/service.test.ts` 其余 ~170 处 50-80ms 短窗固定等待未动（短窗、断言同步状态，非 flake 来源）。
- 修前落的 user 域入站行 ts 是落行时刻（不迁移）；读侧纠正需一次性脚本按 requestId 对齐 agent 域 ts。
- `seedMemberStream`（入群种子）仍合并成员流，可改读 user 域群账本。
- 群 live 帧 id 用 `uid('msg')` 而非帧内 `message.id`，重连合并可能双显（既有形态）。
- 存量两个群（愉快玩耍 2553 行、卡牌游戏设计 553 行）在 user 域 IM 视图为空，需等新发言（用户裁决不迁移）。

## 5. 同车非本线的未提交改动

- **cr-1548 / cr-1549**（归档预算 per-conversation 覆盖 / 会话级上限住 conv-settings）——`ac-archive-core`、`ac-shell-rows/archive.ts` 及其测试。
- **cr-1553**（restart_host 完成通知投 user 成死信 + 永久拒收死信分类）——`ac-post-office`、`user-stub.ts` 的 `PermanentDeliveryError`。
- 这三个 CR 的台账在 `cr/logs/`，是否已 done 请看 `cr-meta.json`；提交时不要混进本线。

## 6. 工作方式备忘（用户偏好）

- 偏好根因修复；会直接否决越界改动（终稿广播改道被全退），要我先想清语义归属。
- 要具体数字与实测证据；存量数据不迁移但要知道确切影响面。
- 重视 KV 前缀稳定（短时多 run 可接受）。
- 中文交流，术语保留英文原词（run / user 账 / final / steer）。
- **测试红了别当 flaky 放过**——先负载复现拿诊断，cr-1552 的真缺陷就是这么找到的。

## 7. 现场环境

- 数据根 `workspace/home`；群 id：`g-mthfaf3e-tmx1`（愉快玩耍：news/nana/neko/tester）、`g-mur19lg1-h3yx`（卡牌游戏设计）。`__standard__` 不在任何群里，群探针要成员配合。
- 读 jsonl 用 node 不用 PowerShell `ConvertFrom-Json`（字段全空）；`sandbox/cr-1552-dump.mjs` 是现成的账本 dump 脚本。
- 负载复现：后台跑 `npx vitest run packages/ac-host-rows packages/ac-timer-core packages/ac-post-office packages/ac-ledger-core packages/ac-inbound-row packages/ac-session` 当干扰源，再循环跑目标用例。
- 后台 job id 在宿主换代后会重置/串号，以日志文件为准。
- `pnpm lint` 现在是真零（抑制表已清空）；`npx eslint <文件>` 裸跑会报抑制表外的既有条目——以 `pnpm lint` 为准。