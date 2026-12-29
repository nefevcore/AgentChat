# 会话压缩 V3：注入驱动整理轮 + session_digest 结构化提交（compaction-v3-injection）

> 性质：域深设计——压缩机制 V2（cr-1160）之后对「整理轮驱动方式」与「概要提交协议」的重设计（用户裁决 2026-11-21）。
> 状态：现行（B1-B6 已实施 · cr-1190 2026-11-21；实施偏差见 §8）· cr-1189 2026-11-21 · 承接 cr-1160（P1-P4 骨架保留）/ cr-1188（archive/completed 发射链保留）· cr-1632 2026-12-07 续修（排队形态指令行回放位 / 等待窗判据换 exact run / restart_shell 续跑定序，§8 #9-11）· cr-1637 / cr-1638 2026-12-07 总结内容引导换轴（保留正确的行动轨迹为主线；请求指令与提交回执的篇幅建议值 / 精炼提示一并退役，§2.4 / §8 #12）· cr-1645 2026-12-07 续修（引导注入行压缩后在场按回放口径 + recordsFor 时刻维键名笔误，§8 #13）· cr-1701 / cr-1702 2026-12-11 续修（总结换轴为交接快照——重写而非续写、按接续需要取舍；整理轮残留不占保留尾部、随本代压缩出清，§2.3 / §2.4 / §8 #14-15）· cr-1754 / cr-1755 2026-12-15 续修（总结长度失控护栏 maxDigestChars；旧代摘要行随代物理归档，§2.2 / §2.3 / §2.4 / §8 #16-17）· cr-1858 2026-12-19 续修（触发检测移到每轮收束点 turn-settled——轮间让位：整理信 priority 插队头、整理轮自身收束点落边界，取代链尾触发与轮询等待窗，§2.8 / §8 #18）· cr-1876 2026-12-19 续修（归档预算与模型上下文窗口对齐——生效上限 = min(配置, 模型窗口)：窗口来源 连接池 contextWindow 手配 / 超限 400 自学习 / 未知假定 256K；超限事实作为资源事实触发器不受滞回约束，§2.8 / §7 / §8 #19）· cr-1888 2026-12-19 续修（boot 自愈 archiveAll 退役——触发面收敛为每轮收束点 + 续跑注入 settle 钩子 + 手工归档，逐会话；§8 #20）· cr-1940 / cr-1941 2026-12-22 续修（提交闭环的宿主桥缺口——run_code 冒泡 × archive 单源读取叠加致总结静默丢失；归档可观测性——壳 logger warn/error 落 stderr、archive/completed 带 reason；§8 #21-22）· cr-1942 2026-12-22 续修（整理轮前缀稳定——撤销 cr-1938 的契约轮冻结失效，载体声明写进归档请求行；§8 #23）· cr-1982 2026-12-24 续修（session_digest 开放非整理轮自主压缩——恒可见进基线面、两形态同一入口、四闸、发起 run 的行不进物理回收集；§2.2 / §4 / §8 #24）· cr-1989 2026-12-24 续修（空闲压缩——大会话空闲约 54 分钟、供应商前缀缓存过期前发起整理轮；窗口 [54, 60) 有界、候选只认壳内存里见过的会话、每 tick 至多 1 个、复用 requestArchive 闸门；壳 idle-exit 探针第 ⑤ 条续命；§2.9 / §8 #25）· cr-1990 2026-12-24 续修（空闲压缩起始 54 → 45，窗口 [45, 51) 贴实测保留下界收口——用户裁决；§2.9）· cr-2006 2026-12-24 续修（跨压缩代 run 步级出清——裁决 ⑥ 修正：回放与估算按步粒度 shadow、边界对齐步末不拆 tool 对、图片附件计入估算；§2.2 / §6 V4 / §8 #26）· cr-2177 2026-12-29 续修（自主形态退役最小上下文闸——值不值得压由 Agent 按任务判断〔GUIDELINES_DIGEST 段软引导，cr-2175 立段〕；空账本前置拒绝防假回执；§2.2 / §4 / §6 V4 / §8 #27）· cr-2176 2026-12-29 续修（请求行落账即发 context-injected 直播帧 + 读侧恒归口整理轮——请求卡与「正在整理」态不再等重拉；§2.3 / §8 #28）· cr-2178 2026-12-29 续修（system_status context 仪表与归档触发同口径——此前只数发言行，20 万 token 会话报 1.5 千；§8 #29）。
> 读者：动 ac-shell-rows archive 行 / ac-conversation 注入面 / ac-ledger 压缩事件 / session-index 入账白名单的人；实施前必读。

---

## 0. 结论速查

V3 换掉 V2 的两个环节，其余骨架（阈值检测、compaction 单事件、双维边界、物理回收解耦、三口径收敛）原样继承：

| 环节 | V2（cr-1160，现行） | V3（本稿） |
|---|---|---|
| 整理轮驱动 | `reviewRun` 机制投递面（archive-review 三不标记 + settleMechanismFor + 前端隐藏查表——cr-1188 刚补齐的整套特殊面） | **会话内注入行 + 普通 deliver run** |
| 概要提交 | 亲写 summary.md（已实证不可靠）→ 回退终稿文本 +「此前，」启发式形态校验（P3） | **`session_digest` 工具参数 = 结构化提交、零格式门槛**；无提交不压缩（本代无新概要态） |
| 触发检测 | token 阈值单机制（after-run 钩子内联） | **机制注册式**（§2.8）——token 阈值为缺省，可注册扩展场景（如 news~news 按回检任务次数） |

两条用户裁决（2026-11-21）贯穿全稿：

1. **摘要全文住注入行**——compaction 事件只做边界 + stats，不携带摘要全文（单一事实源）。
2. **工具命名 `session_digest`**——独特语义词形，避开常规用词（summary/summarize）防 Agent 会话内误调用（cr-1982 起会话内开放使用——误调用面改由自主形态闸兜底（cr-2177 起三闸 + 空账本前置），§2.2 / §4）。

## 1. 动机（V2 实施后的三处实证病灶）

### 1.1 writer 归档实跑（2026-11-21，user~writer，v1 会话）

| 事实 | 后果 |
|---|---|
| 提示词要求「写入本会话概要文件 summary.md（会话目录）」，writer 把概要写到了自己工作区 `summary/user~writer.md`（其工作区本就有同名目录） | 亲写路径语义对 Agent 不自明——「会话目录」是平台词，Agent 的世界只有工作区相对路径 |
| 亲写 miss → 回退终稿文本，终稿以「归档整理完成。」开头 → `summaryCommittable` 拒收 → summary=undefined | v1 路径 `compactFor` 概要不动——归档段写好、summary.md 永不生成，**归档后的会话回放无概要头，早期上下文凭空蒸发** |
| 整理 run 本身健康（12 步 finish=ok，memory/DONE/TODO 认真整理） | 病灶不在 Agent 能力，在提交协议——提取靠猜、路径靠猜，两头不可靠 |

### 1.2 V2 遗留的结构性重量

| 病灶 | 现行实现 | 代价 |
|---|---|---|
| reviewRun 机制面整套特殊路径 | archive-review 三不标记 / settleMechanismFor 特殊收束 / 前端 archiveReviewing 查表 + 壳侧 hiddenReviewRuns 过滤（cr-1188）/ runMeta 透传链 | 一套只为「隐藏机制 run」存在的平行机制面，每处帧链改动都要跟着维护 |
| 摘要提取靠启发式 | 「此前，」开头 + 元文本黑名单（P3） | 只能拒收、不能纠偏；拒收后 v1 会话直接丢概要（§1.1） |
| fs 依赖 | 亲写 summary.md 路径要求 write/fs 工具在场 | 最小行集 Agent（无 fs 行）整理轮必然走回退链——而回退链就是启发式 |

### 1.3 用户方案的对拍结论（2026-11-21 会话）

注入驱动 + 工具提交与 V2 骨架同构（阈值→整理轮→剪裁→新起点不变），实质变化集中在驱动与提交两层。工具化提交是 P3 的根治版：cr-1160 「不强制 LLM 结构化输出」的裁决理由（强结构化改 loop 面）对工具调用不成立——工具参数本来就是结构化面，零 loop 改动。注入驱动则让 reviewRun 族特殊面整体退役。

## 2. 终态规格

### 2.1 流程总览

```
run 收束点（conversation/turn-settled——链跑每轮 await 发：门仍由本 run 持有、下一批未取，cr-1858）
  → 触发检测（机制注册式——见 §2.8；token 阈值是缺省机制，可注册扩展场景）
  → 【新】落压缩请求注入行（source='archive-review-request'，见 §2.3）
  → 【新】普通 deliver 唤醒压缩轮（门空闲直达 run；busy 时排队——收束点触发 priority 插队头，链跑下一轮先跑它）
  → Agent 整理，调 session_digest(text)（结构化提交；工具面守卫见 §2.2）
  → 压缩轮收束点（同一事件，run 前缀判整理轮）→ 【新】从 run 事实捞 session_digest 调用参数——链跑 await 此步，边界落定后才跑下一轮
      捞到 → 落摘要注入行（source='archive-summary'，全文住此——单一事实源）+ compaction 事件（边界+stats）
      没捞到 → 「无新概要压缩」：compaction 事件照落（边界+stats），摘要注入行不落——回放头沿用上一代摘要
  → 物理回收（独立 shadowed 水位触发——现行 V2 P1 解耦语义，不动）
回放（下次 run）：
  fold 双维边界过滤（现行谓词不动）→ 摘要注入行天然在新代头部（context 行，非 shadowed）
```

### 2.2 session_digest 工具

| 设计点 | 裁决 |
|---|---|
| 命名 | `session_digest`（用户裁决）——独特词形防误调用；不用 summary/summarize/recap 等高频会话用词 |
| 注册方 | 独立能力行 `session-digest`（ac-shell-rows，cr-1932 自 archive 骨架行迁出——archive 行零工具面）；摘除 = archive precheck 跳过整理轮直接落边界、自主压缩不可用（载体回执如实拒绝） |
| 参数 | `{ text: string }`——总结全文。**不设格式门槛**（无意图词/开头要求）；长度不引导、只有失控护栏（超 `maxDigestChars` 拒收，cr-1754；见 §2.4） |
| description | 引导位（cr-1982）：何时压（阶段收口后 / 大任务前，时机由模型判断）、压缩后信息边界（本轮剩余步全量；下一轮起 = 总结 + 最近消息 + 本 run 压缩点之后的步骤——之前的整步出清、不拆工具对，cr-2006）、压前落盘（要留的写进 todo / 文件 / 记忆——出清的细节不可回读）、会被拒绝的情形 |
| 可见性 | **恒可见进基线面**（cr-1982，tc-none 除外）：discover 不读 run meta——run 事实不进 tools 数组（run-level-slots §5.1 判据），整理轮里它在基线 → 零额外前缀失效；此前「仅整理轮可见」的 via 门退役 |
| **两形态同一入口** | run meta `deliverable.via === 'session_digest'` 命中 = 整理轮形态：只返 `submit`（loop 按 stop:true 收束，run-end 落 submission）——现状零变化；未命中 = 自主形态（cr-1982）：`archive.compactNow` 当场走 `archiveAndRebuild` 同一边界写入路径（compaction 事件 + 摘要行 + 回收判定），返普通回执**不带 submit 键**（无契约 run 带它 = 提交即收束）——run 继续跑完，run-end 不落 submission，`staleDigestOf` 不回捞。下一 run 起回放 = 新摘要 + keep 尾部 + 本 run 压缩点之后的步骤（cr-2006：跨边界 run 按步出清） |
| **自主形态三闸 + 空账本前置** | ① 归档编排在途（pending）② 10 分钟冷却（`lastCompactionAt`，与收束点触发同一锚）③ text 空 / 超长（护栏两形态同源）；前置 = 账本为空拒绝（`archiveAndRebuild` 对空账本直接返回、总结无处落——放行 = 假回执，是「不能」不是「不值得」）。cr-2177 退役 cr-1982 的最小上下文闸（活跃估算 ≤ 2×keepBudget）：固定倍数与任务体量无关，值不值得压由 Agent 按任务判断（GUIDELINES_DIGEST 段软引导「上下文还小就不必压」）——闸拒绝 = ok:false + 原因与数字、无副作用；整理轮形态不受闸限制。会话类型不特判（任务 / 子 Agent / 判定会话同开） |
| 整理轮识别 | run meta `deliverable`（cr-1480 → cr-1931 投递契约）：授权随 run 生灭；自主形态的发起 run 以 `keepRun` 传入 archiveAndRebuild——其行不进本次物理回收集（fold 的 run 伪行由主日志事实重建，`readDomainFacts` 不读归档段，§8 #24） |

| requiresInteraction / 权限 | 不需要（机制工具，无敏感面） |

### 2.3 两条注入行（新 context 行 source 词汇）

| 词汇 | 语义 | 落点 | 回放 |
|---|---|---|---|
| `archive-review-request` | 压缩请求（注入指令文本） | 阈值触发时落账；**落账即发 `session/context-injected` 直播帧**（同锚 injectionId = requestId、同 run 键 = 整理轮 id——前端挂占位轮 + 点亮「正在整理」，§8 #28） | 只服务其驱动的整理轮（§8 #1）；整理轮收束、压缩落地后随本代出清——按时刻判，不看 seq（§8 #15） |
| `archive-summary` | 摘要全文（Agent 整理产物，单一事实源） | 压缩轮收束、digest 捞到时落账（compaction 事件之后——新代首行） | **最新一代进回放**（context 行；非 shadowed——天然落在新代头部，取代 V2「fold 摘要置首」特判）；旧代被下一代边界 shadow 后随代物理归档（cr-1755，§8 #17） |

回放头变化：V2 `foldSummaryOf` 从 compaction 事件取摘要置首 → V3 摘要即注入行，fold 正常遍历自然置首（该行在边界之后落账，永不被 shadow）。`foldSummaryOf` 保留为存量兼容读（v2 单事件摘要 / v1 summary.md），不再服务新代。

### 2.4 概要提交协议（P3 的 V3 形态）

```
提交 = 压缩轮 run 事实里的 session_digest 调用参数（唯一提交面）
校验（用户裁决 2026-11-21 同日：松绑——工具参数已是显式提交意图，格式门槛无存在必要）:
  意图词（「此前，」开头）—— 不校验（V2 启发式整体退役，连软断言也不留）
  长度 —— 不引导（cr-1638）：提交回执恒为「已收录」，不带篇幅建议值或精炼提示；
           建议值机制（digestTokenCap，缺省 4k token，per-Agent settings['archive']）随之退役
  体量 —— 不设目标数字，靠请求指令的取舍规则约束（cr-1701）：总结是接续工作的交接快照——重写而非
          续写（不原样搬运旧总结、同一件事只留最新状态）、按「之后是否还需要」取舍、篇幅与未完成的
          工作量相称（不与历史长度相称）
  护栏 —— 失控拒收（cr-1754）：text 超 maxDigestChars（archive.json / 全局 settings.archive 可配，
          缺省 24000 字）→ ok:false 拒收，理由带上限值与取舍指令（模型重写后重提）；回捞路径
          （digestFromRun）超限同样视同缺席。护栏不是目标值——请求指令与工具描述仍不写数字
兜底:
  无 digest 调用 = 「无新总结压缩」（合法态）：边界照落、总结行不落、回放头沿用上一代
  禁止回退「从终稿文本猜」——启发式提取随 V2 P3 退役
```

松绑理由：结构化提交（工具调用）已是 Agent 的显式意图表达，不存在「误把汇报当摘要」的提取歧义（V2 病根）；格式校验在提交面结构化后只剩防御幻觉的价值，而幻觉由内容自证（Agent 自己下次回放要读），不需要平台把关。长度（cr-1637 / cr-1638 改）：请求指令与提交回执都不引导精炼——总结以保留正确的行动轨迹为主线、完整先于精炼，篇幅引导会让模型为压篇幅丢弃可复现的操作细节；回放开销靠内容筛选约束（既有总结只带入仍有效的部分、弯路只记教训），实测膨胀再裁。cr-1701 续修（实测膨胀已至，§8 #14）：「尽可能完整保留 + 既有总结仍有效的内容带入」被读成只增不减，故把「完整」收窄到未收口的工作、已收口的压成结论与去处，并明写重写语义（新总结整体取代旧总结）。

### 2.5 机制面退役清单

| 退役项 | 现行位置 | 退役后替代 |
|---|---|---|
| `reviewRun` + 三不标记投递 | ac-shell-conversation `service.ts`（meta.archive-review） | 普通 deliver（注入行为入站消息） |
| `settleMechanismFor` / `settleMechanism` | ac-ledger writer/service | 压缩轮走普通 settle（终稿落账）——整理轮的汇报文本本身进会话流（透明性） |
| 整理 run 前端隐藏（archiveReviewing + markArchiveReview） | ac-client-ui-conversation feed-core | 注入卡可见（透明性裁决）——压缩轮在会话流里可见为「收到压缩请求 → 整理 → 提交摘要」 |
| 壳侧 hiddenReviewRuns 过滤 | apps/shell boot.ts（cr-1188） | 随压缩轮走普通 run 语义，流式帧正常广播（会话流可见整理过程） |
| runMeta 透传链 | ac-envelope-core stream.ts + stream-bridge.ts（cr-1188） | **保留**——archive-review 旗标退役后无消费方，但通道留作后续机制旗标通用面（不拆） |
| 亲写 summary.md 路径（fs 探测 + mtime 判新鲜） | ac-shell-rows archive.ts | 整段删除——提交面唯一化（session_digest） |
| `summaryCommittable` 启发式校验 | ac-archive-core | 退役为 §2.4 软断言（warn 日志） |

### 2.6 首轮压缩的上下文膨胀缓解

首轮（无既有摘要、活跃代巨大）压缩轮 prompt 可能撞模型上限。裁决：**注入指令写明「基于当前上下文与既有概要整理，不必逐条回读」**；不做 history 策略截断（V3 首批不做，观察首轮实测再裁——记入 §5 开放问题）。

### 2.7 术语分层（用户裁决 2026-11-21 同日）

机制现存三词（归档 / 压缩 / 总结）语义重叠混用——前端符号 `compressSession` 配「归档」文案、`compressPending` 与 `pendingArchiveConv` 并存、「压缩」与归档段的 gzip 物理压缩撞词。裁决：**不消灭词汇，分层定界**——三词各管一层，互不越界：

| 层 | 中文词 | 英文锚 | 覆盖面 | 边界 |
|---|---|---|---|---|
| 编排层（用户可见） | **归档** | archive | 机制总称、UI 入口与全部文案、行/RPC/编排符号（archive 行 / session/archive / archive/completed / pendingArchiveConv） | 不用于指逻辑边界或摘要产物 |
| 机制层（技术文档） | **压缩** | compaction | 逻辑边界事件、阈值口径、代（generation）、设计稿标题 | 不出 UI；不与 gzip 物理压缩混指（物理面叫「物理回收」） |
| 整理层 | **总结** | digest | 整理轮、摘要产物、session_digest 工具、注入行 source（archive-summary 的用户语 = 总结） | 「概要」仅存于存量词汇（summary.md / foldSummaryOf 兼容窗），新面不再产生 |

自洽叙述：用户发起**归档** → Agent 整理并写**总结** → 系统落**压缩**边界 + 旧消息物理回收进 `archive/` 段。

落实面（随 B1/B3 批顺手做，不单开批）：

- B1：注入行指令与 session_digest description 用「归档整理」「总结」措辞；
- B3：前端符号统一 `compressSession` → `archiveSession` 族（符号改动，行为零变）；UI 文案统一「归档」系；
- 词汇例外（不改）：`compaction` 事件 / `compactFor` / `foldSummaryOf` 等已定型技术符号；存量 summary.md 文件名。

### 2.8 触发机制注册式（用户裁决 2026-11-21 同日）

V2 触发 = token 阈值单机制（after-run 钩子内联 `activeTokensOf(uuid) <= threshold`）——会话形态多样（news~news 自会话定时任务堆机制行、编辑型会话长文少消息），单一 token 口径不总适用。V3 改**机制注册式**：

```
archive 行持有触发器注册表（shell 内服务面）：
  registerTrigger({ id, description, appliesTo(uuid): boolean, shouldTrigger(ctx): boolean })
  ctx = { uuid, activeTokens, runCount 自上次压缩, lastRunAt, …可扩展 }

缺省注册：token-threshold（activeTokens > thresholdOf(budgets)——现行口径平移）
扩展例：run-count（news~news 场景——自上次压缩累计 run 数 > N 触发，适合机制行多而 token 计量失真的自会话桶）

eval 时机：每轮收束点（conversation/turn-settled，链跑 await——门仍由本 run 持有、下一批未取；cr-1858）——遍历注册表，任一触发器命中即进入压缩流程（同一会话同拍至多一次）；命中 → 整理信 priority 插队头，链跑下一轮先跑整理轮，其收束点落压缩边界后再跑原排队的下一轮
```

| 设计点 | 裁决 |
|---|---|
| 注册面形态 | 沿 registerPromptSection / registerToolMode 范式（cr-881/cr-1104 先例）——ctx.archive.registerTrigger，注册随行 fiber 归属自动回收 |
| appliesTo | 会话键谓词——触发器自声明适用面（如 run-count 注册器只 appliesTo 自会话桶 a~a）；缺省全适用 |
| ctx 数据面 | 首版字段：activeTokens（现行口径）/ runCountSinceCompaction（fold 读 compaction 事件计数）/ lastRunAt。新字段按需加（注册式扩展点即在此） |
| 多触发器 | OR 语义（任一命中即触发）；同拍去重（pending 标记已在） |
| 手工触发 | session/archive RPC（cr-1188 受理语义）不经过触发器——用户显式指令恒直达 |
| 与阈值口径的关系 | token-threshold 仍是缺省注册——「三口径收敛」（V2 P4/C5 根修）语义不变，只是从「唯一机制」变「机制之一」 |

### 2.9 空闲压缩（cr-1989 2026-12-24）

**动机**：供应商隐式前缀缓存（z.ai 实测）空闲保留 51–78 分钟；大会话（活跃估算 200K–370K）空闲超过保留窗后，下一次用户 run 要付一次全文未命中。收束点触发器只看「超不超阈」——一个 300K 的会话在 1M 预算下可以一直不压缩，直到缓存过期后由用户付全价。空闲压缩 = **在缓存仍热时主动发起整理轮**：整理轮的全文读取走缓存价，边界落后下一 run 从小前缀起步（实测：缓存仍热时压缩〔缺省 45 分起，cr-1990〕，下一 run 只 miss 新前缀 29–48K，而非 200–370K）。

**不是触发器注册**（不走 §2.8 的 `shouldTrigger`——收束点只在一轮结束时求值，而空闲压缩恰恰要在**没有 run** 的时刻发起），而是 archive 行自带的一条独立节拍：

```
活动锚：lastActivityAt[uuid] = { at, activeTokens }——收束点 triggerCtxOf 写（活跃估算本来就在此算，
        不多读账本）；压缩收束 completedOf 重锚为 0 token（刚压缩过 = 不是候选）。
tick（60s，unref，随 fiber 回收）：遍历活动锚 → idleCompactDue 命中 → requestArchive(uuid)（非 priority，
        队尾——不插用户 run 的队）→ break。每 tick 至多 1 个整理轮。
续命：idleCompactPending()——存在 enabled ∧ activeTokens ≥ minTokens ∧ now − at < afterMin + windowMin 分
      的会话 → 壳 idle-exit 探针第 ⑤ 条阻止收割（壳 15 分钟 idle-exit，45 分钟的定时器若无续命永远不会响）。
```

| 设计点 | 裁决 |
|---|---|
| 参数 | `settings.archive.idleCompactEnabled`(bool, true) / `idleCompactAfterMin`(45；cr-1990 自 54 调低——按实测保留下界 51 分倒推，窗口 [45, 51) 贴下界收口) / `idleCompactWindowMin`(6) / `idleCompactMinTokens`(200000)——归档声明面（ac-archive-core global-config）同组，取值序与归档预算同口径（Agent 层 archive.json → 全局层 → 缺省）；无会话层（壳进程级节拍） |
| 窗口语义 | 空闲 ∈ [afterMin, afterMin + windowMin) 才触发；**上界是红线**——出窗永不触发（缓存已过期，整理不再省；陈旧会话天然排除）。tick 顺带清掉出窗的锚（表有界） |
| 红线 A：不扫目录 | 候选只认本壳内存里见过的会话（收束点载荷新增的活动锚）——**绝不**枚举 sessions/ 或会话清单找候选。cr-1888 的事故面（阈值变 → 全量重评 → 集中整理轮 → 31 并发 429 全灭）不得以任何形式复活；壳换代丢内存态 = 本次不触发（best-effort，下一次收束点重新建锚） |
| 红线 B：窗口有界 | 见上；参数调大只平移窗口，不改变「出窗永不触发」 |
| 红线 C：闸门不绕 | 走 `requestArchive` 唯一编排入口——在途合并（pending）/ 冷却（COMPACTION_COOLDOWN_MS 10 分）/ 整理轮并发闸（reviewInFlight / reviewQueue）全部生效；`idleCompactDue` 自身也判 pending 与冷却（纯函数可单测，不等编排拒绝）。每 tick 至多发起 1 个：多会话同拍达窗时逐分钟错开 |
| 自然收口 | 整理轮是 run → 收束点更新活动锚；成功后活跃估算变小（< minTokens）→ 不再 pending、不再触发 → 15 分钟后正常 idle-exit。失败（review-failed）→ 冷却锚 + 重锚 → 最早再过一个完整 afterMin 才可能重试（有界，不叠加失败） |
| 可观测 | 命中时壳 stderr 一行 `[archive] 空闲压缩（cr-1989）：<uuid8> 活跃估算 N token，空闲 M 分——趁缓存过期前整理`（info 级 logger 不落 stderr，cr-1941 口径） |

## 3. 与代码的映射点（实施批切分）

| 批 | 改动面包 | 内容 |
|---|---|---|
| B1 | ac-shell-rows archive.ts | `session_digest` 工具注册（pending 标记守卫）+ 请求注入落行 + digest 捞取（run 事实读面）+ reviewRun 调用改普通 deliver + **触发器注册面**（§2.8：registerTrigger + token-threshold 缺省注册平移） |
| B2 | ac-ledger | `archive-review-request`/`archive-summary` context 行词汇（若需 writer 侧词表）+ `settleMechanism` 退役标记（存量读兼容保留） |
| B3 | ac-client-ui-conversation | archiveReviewing 查表退役 + 注入卡形态适配（archive-review-request 请求卡 / archive-summary 摘要卡）+ archive/completed 收口不变 |
| B4 | ac-session-index | 摘要注入行入账白名单（archive-summary 行进 records 但带机制标记——或直接排除出 ts_num 聚合，沿 cr-1160 §2.4 聚合白名单先例） |
| B5 | 退役清理 | hiddenReviewRuns（boot.ts）/ settleMechanismFor 消费面 / summaryCommittable 调用点——全仓求证后移除 |
| B6 | docs | session-design.md §3.4 并入 V3 结论 + 本档状态行更新 |

依赖序：B1 → B2 → B3/B4 并行 → B5 → B6。B1 是核心（工具 + 注入 + 捞取闭环），可独立验证。

## 4. 明确不做（裁决存档）

| 不做 | 理由 |
|---|---|
| 摘要双写（注入行 + compaction 事件全文） | 单一事实源（用户裁决 1）——双写两份真相走散是红线 |
| 无 digest 时从终稿文本猜摘要 | 启发式提取正是 V2 病灶（§1.1）；「无新概要压缩」是更诚实的态 |
| 压缩轮 history 策略截断 | 首批不做——注入指令引导优先，实测撞限再裁（§2.6） |
| `session_digest` 会话内开放使用 | 原裁决：工具面守卫硬闸——仅压缩轮生效（防会话中被名字诱骗误调用）。**cr-1982 转采纳**：恒可见进基线面 + 自主形态闸（编排在途 / 10 分钟冷却 / text 护栏；cr-2177 退役最小上下文闸、增空账本前置）+ 冷却锚与滞回窗防循环；误调用由闸拒绝（回执带原因与数字）兜底，会话类型不特判 |
| 触发时机改 idle-exit / 会话关闭 | 保持 run 收束 + 阈值（V2 语义）——壳退出后无人跑压缩轮，且下次唤醒可能已爆 |
| 摘要分级 / 分层记忆 | 沿 V2 §4 裁决不变 |

## 5. 开放问题（实施时裁）

| # | 问题 | 备注 |
|---|---|---|
| Q1 | 首轮压缩实测是否撞模型上限 | news~news 型会话（70 万 token 活跃代）验证；撞限则补 history 截断或分代整理 |
| Q2 | archive-summary 行的 token 计量 | 是否计入 activeContextTokens（倾向计——它是新代头部事实）；口径与 est_tokens 同源 |
| Q3 | 存量 v2 会话（compaction 事件带摘要）的读面 | foldSummaryOf 兼容读已覆盖；新代起不再产生事件摘要 |
| Q4 | 压缩轮被用户 steer 插话 | deliver 排队语义应已覆盖；验证用例锁定（cr-1632 收口：排队形态的回放位由驱动行绑定保证，见 §8 #9；cr-1560 起整理轮独占一 run 不被合并） |

## 6. 测试标准与验证目标

### 测试标准（过程门）

每批按改动面走验证阶梯（typecheck / test:unit / check:deps / 定向 lint；涉前端加 webui:typecheck + build:frontend；契约面 pnpm test 全量）。

### 验证目标（目的态断言）

| # | 断言 | 判据 |
|---|---|---|
| V1 | 结构化提交闭环 | 压缩轮收束后摘要注入行落账且全文 = digest 参数；compaction 事件无 summary 字段 |
| V2 | 无提交退化 | Agent 不调 digest → 边界照落、摘要行缺席、回放头 = 上一代摘要 |
| V3 | 透明性 | 压缩轮在会话流可见（请求注入卡 + 摘要卡）；前端无隐藏机制 run 残留 |
| V4 | 载体守卫 | 整理轮形态 submit（授权随 run meta 生灭）；非整理轮 = 自主形态——闸拒绝无副作用（回执带原因与数字）；裁决 ⑥（cr-2006 修正）：在途 run 的行不进物理回收集；下一 run 回放**按步出清**——边界内的整步（tool-call 与 result 同出）不在、边界后的步完整、不拆 tool 对（`stepShadowMapOf` / `snapBoundaryToStep`） |
| V4b | 触发器注册式 | 注册 run-count 触发器（appliesTo 自会话桶）→ 命中触发；token 阈值缺省行为与 V2 等价（回归）；手工 RPC 不经触发器 |
| V5 | fs 无关性 | 最小行集 Agent（无 fs 行）完整走通压缩闭环 |
| V6 | 存量兼容 | v1（summary.md）/ v2（事件摘要）会话回放头不回退；新代摘要注入行正常置首 |
| V7 | 索引口径 | archive-summary 行不污染 ts_num 聚合；activeContextTokens 含摘要行（若 Q2 裁定计入） |

## 7. 裁决链

| 日期 | 裁决 | 取代关系 |
|---|---|---|
| 2026-11-20 | cr-1160 V2：P1-P4（单事件 / 双维边界 / 启发式提交协议 / 索引首席） | 取代 cr-974 §2.3 压缩三态 |
| 2026-11-21 | cr-1188 受理语义 + archive/completed 发射链 + archive-review 透传 | 修 V2 实施的运行时断点（保留，V3 沿用其广播链） |
| 2026-11-21 | **本稿 V3**：注入驱动 + session_digest 结构化提交；摘要全文住注入行；工具命名裁决 | 取代 V2 的驱动面（reviewRun 族）与提交面（P3 启发式）；P1/P2/P4 骨架与三口径收敛不动 |
| 2026-11-21 同日 | 提交协议松绑（无意图词校验 / 长度不限 + 提示引导）+ 触发检测改机制注册式（token 阈值为缺省，可扩展 run-count 等场景）+ 术语分层（归档/压缩/总结） | §2.4 / §2.8 / §2.7 增补 |
| 2026-11-21 | cr-1190 B1-B6 实施收口（见 §8 实施注记） | 本档状态行更新 |
| 2026-12-07 | cr-1637 / cr-1638：总结内容引导换轴——以保留正确的行动轨迹为主线、完整先于精炼；请求指令与提交回执的篇幅建议值 / 精炼提示退役，`digestTokenCap` 随之退役 | §2.4 长度条款改写；§8 #12 |
| 2026-12-11 | cr-1701 / cr-1702：总结换轴为交接快照（重写而非续写、按接续需要取舍、篇幅与未完成工作量相称）；整理轮残留不占保留尾部、随本代压缩出清（`rowShadowedBy` 的 `residue` 规则 + run 级判据 `archiveReviewRunShadowed`） | §2.3 / §2.4 改写；§8 #14-15 |
| 2026-12-15 | cr-1754：session_digest 长度失控护栏——text 超 `maxDigestChars`（ArchiveBudgets 新字段，per-Agent archive.json / 全局可配，缺省 24000 字）拒收并给取舍指令；回捞路径超限视同缺席。取舍规则约束体量的裁决不变，护栏只兜失控面 | §2.2 / §2.4 增补；§8 #16 |
| 2026-12-15 | cr-1755：旧代 archive-summary 行随代物理归档——物理回收过滤不再豁免摘要行，只有未被 shadow 的最新一代（回放头）留主日志；compaction 事件与其 run-end 仍永留 | 取代 §8 #3「摘要行永留主日志」；§2.3 改写；§8 #17 |
| 2026-12-19 | cr-1858：触发检测移到每轮收束点 `conversation/turn-settled`（轮间让位——链跑 await、门仍持有、下一批未取）：命中 → 整理信 priority 插队头 → 链跑下一轮先跑整理轮 → 整理轮自身收束点落压缩边界 → 再跑原排队的下一轮；编排拆请求段 / 收束段两个承诺；500ms 轮询等待窗退役 | §2.1 流程 / §2.8 eval 时机改写；§8 #18 |
| 2026-12-19 | cr-1876：归档预算与模型真实上下文窗口对齐——生效上限 = min(配置上限, 模型窗口)；窗口来源 连接池 `models[].contextWindow` 手配 / run 撞超限 400 自学习（报错解析精确值，解析不到记活跃估算上界；持久化 `agents/<id>/archive-model-windows.json`）/ 未知假定 256K；手配与学习取 min、配置压不过物理窗口、会话级与机制桶同钳；超限 400 收束 = 资源事实直接命中触发器（不受滞回约束，压缩后消费）；宿主 session/tokens 仪表分母同调 | §2.8 触发 ctx 增 `overflow`；§8 #19。此前 `maxContextTokens` 是归档侧单方声明（缺省 100 万），与模型窗口零对齐——手配 `contextWindow` 只进前端徽章、400 不回写预算：窗口 < 配置时三触发器基准全部高于物理上限，永不命中（自定义内网模型 ~200K 永久 400 循环，2026-10-08 用户反馈；承诺「探测失败默认 256K」自此落地） |
| 2026-12-24 | cr-2006：跨压缩代 run 步级出清——裁决 ⑥「轨迹必须完整」修正：其真病因是在飞 run 行被物理回收致伪行缺步（由回收集排除在飞 run 解），不在回放侧整轮放行；`trajectoryOfFacts` / `replayProjection` 按步粒度 shadow（整步在边界内才出清、inject 按 seq）、`runShadowedOf` 同判、边界写入对齐步末（`snapBoundaryToStep`，在飞末步无上界）、图片附件按张计入估算。现场 01a2a82f：自主压缩回执 61220→45157，下一 run 真实 prompt 158280→158394（零效果）| §2.2 / §6 V4 改写；§8 #24 残余收口、#26 |
| 2026-12-24 | cr-1982：session_digest 开放非整理轮——discover 去 `deliverable.via` 门恒可见进基线面（run 事实不进 tools 数组，整理轮零额外前缀失效）；execute 两形态同一入口（via 命中 = 整理轮 submit 现状零变化 / 未命中 = `archive.compactNow` 自主压缩，同 `archiveAndRebuild` 边界写入路径，outcome `self-summary`，回执不带 submit 键——run 不收束）；四闸：编排在途 / 10 分钟冷却 / 活跃估算 ≤ 2×keepBudget / text 护栏；发起 run 以 `keepRun` 传入——其行不进本次物理回收集；reviewPrompt 调用方式收敛两形态（延迟面分支退役） | §2.2 改写；§4「会话内开放使用」转采纳；§6 V4 改写；§8 #24 |
| 2026-12-29 | cr-2177：自主形态退役最小上下文闸（活跃估算 ≤ 2×keepBudget）——用户裁决：固定倍数与任务体量无关，阶段收口时值不值得压由 Agent 按任务判断（GUIDELINES_DIGEST 段软引导「上下文还小就不必压，留给收束点自动归档」，cr-2175 立段）；补可行性前置：空账本拒绝（总结无处落，不给假回执）。冷却锚 + 滞回窗防循环不变 | §2.2 / §4 / §6 V4 改写；§8 #27 |

## 8. 实施注记（cr-1190，B1-B6 落地时的裁量与偏差）

| # | 点 | 实施 | 与本稿的差异说明 |
|---|---|---|---|
| 1 | archive-review-request 行回放档 | **wrapper（进回放）**，非「不进回放」 | 压缩轮 run 的驱动 = 机制信 + history 复读——none 档会让压缩轮看不到指令（空跑）。§2.1 兜底「机制请求非会话事实」由压缩边界 shadow 出清承担（请求行落边界前，随代进归档段——archive-row.test V1 断言锚定） |
| 2 | 摘要头单源规则 | archive-summary 行在场时 system 头（v2 事件摘要跨代回落）**不再另发**；行本体以 wrapper 档进回放、天然置首 | 本稿 §2.3 预期「摘要行进回放」但未显式写明 system 头停发规则——不补此规则会与 v2 存量摘要双份（V6 用例锁定） |
| 3 | 摘要行永留主日志 | ~~isCompactionRow 排除面扩展到 archive-summary 行~~（cr-1755 取代，见 #17：只留最新一代） | 实施发现：摘要行若随代进归档段，foldDigestOf（读主日志 contexts）在下一代物理回收后失明——回放头蒸发。原裁决摘要行同 compaction 事件永留主日志；但 foldDigestOf 本就只认未 shadow 行，旧代行留主日志对回放无益、只线性撑大文件 |
| 4 | 编排超时语义 | 等待窗（timeoutMs + 60s 宽限；cr-1858 起等整理轮自身收束点事件，不再轮询 run-end），**不 abort** run | 本稿闸②「超时 abort」随 reviewRun 退役失去执行面（普通 run 的 signal 不在编排方手里）；超窗 = 兜底落边界，run 自然收束后落账的 digest 行属下一代语境（回放头由边界时刻维保护） |
| 5 | runMeta 透传通道 | 保留（boot.ts），archive-review 消费方随 §2.5 退役 | 同本稿 §2.5 裁决 |
| 6 | 整理轮事实与会话增长 | 整理轮 = 普通 run（终稿/工具结果/机制信落账）——这些行计入下一代 shadowed 集 | §1 未显式讨论；后果 = 第二轮压缩的 shadowed 估算偏大（多搬一轮整理轮事实，语义无害——它们确属旧代） |
| 7 | session-index 请求行 | archive-review-request 行 est_tokens 不计（机制行非会话载荷）；摘要行计入 | Q2 裁定计入的实施面 |
| 8 | 整理 hint「整理工作文件」条目 | **删除**（cr-1190 续修，writer 实证驱动） | 主线 ac-archive 时代遗物：TODO 归 todo 工具、知识库归 memory 行，归档轮插手 = 双事实源 + 每轮固定 2-3 步开销（DONE.md 滚至 268KB 无出清机制——Agent 自己标 "historical ledger, keep"）。归档轮职责收窄至总结提交 + 边界（V3 单一事实源原则的自然延伸） |
| 9 | busy 排队形态的指令行回放位 | **驱动行绑定**（ac-ledger `foldLlmReplay`，cr-1632）：context 行的 requestId 是某 run 的信封 id（`run-<requestId>`）= 该 run 的入站指令——活动 run 读 → 时间线末；已收束 → 紧邻其轨迹之前（仅当自身位与轮位锚之间夹着别的轮末位才重排，直达形态零漂移） | §2.1 称「排队/steer 语义免费」不成立：请求行在请求时刻落账，撞 busy 时在途 run 的轨迹锚在其终稿行（晚于请求行）——指令被整段轨迹压在前头，整理轮消费时模型把上一终稿当对话末尾、不调 session_digest（01a24c1b 现场：restart_shell 续跑轮在途 → 归档请求排队 → 整理轮 1 步空转 → 51.5 万 token 无总结出清）。写面不动（请求行即入站行的设计保留），读侧按「行是哪个 run 的入站」定位 |
| 10 | 整理轮等待窗判据 | **exact run**：`run-<requestId>` 自身的 run-end 行（cr-1632；cr-1858 起由整理轮自身收束点事件直接承载——见 #18） | §2.1/本表 #4 的等待窗原按时刻启发式猜（cr-1480「任一请求后收束的 run」+ cr-1510 在途快照排除）：无关 run 的收束被误认成整理轮完成 → 边界先落 → 请求行被本代边界 shadow。cr-1543 合并消费 + cr-1560 独占组键后整理信封恒是自己那轮的驱动信封（直达 / 排队后链跑消费 / 崩溃恢复重投三形态同构），runId 确定——按会话状态判，两代时刻补丁退役 |
| 11 | restart_shell 续跑 × 归档的定序 | **按会话状态定序**（`apps/shell/boot.ts` `restartedNoteDelivery` settle 钩子 = `archive.maybeArchive`，cr-1632）：达阈 → 整理轮直达起跑、落边界后再注入「已重启」续跑；未达阈 → 立即续跑 | §4「触发时机保持 run 收束 + 阈值」在 restart 兑现轮有例外：兑现轮不发 run-settled（交新壳 archiveAll 自愈，cr-1527）→ 自愈与续跑注入同挂 inboxRecovery 彼此无序：续跑先起跑即 #9 的排队形态；归档先起跑则续跑注入（steer）并进整理轮——「边总结边续跑」。`requestArchive` 随之改**收束承诺**语义（同会话并发请求合并到同一次编排；此前后到者静默即返，调用方分不清「已收束」与「在途」） |
| 12 | 总结内容引导 | **保留正确的行动轨迹为主线 + 篇幅引导整体退役**（cr-1637 请求指令 / cr-1638 提交回执）：`reviewPrompt` 新增专条——如实依据前面会话实际发生的内容，以行动轨迹为主线尽可能完整保留其中正确的部分（做了什么 / 具体怎么做 / 结果如何确认），写到「之后的你不必重新摸索即可照此接续」的粒度，篇幅以轨迹完整为先；弯路与被否决的做法一句话记教训；既有总结里仍有效的内容带入（旧摘要行随本次归档被 shadow——`foldDigestOf` 只认最新未 shadow 行）。`session_digest` 的 `text` 参数说明同轴；提交回执恒为「已收录」（cr-1638）——超建议值的「偏长，下次可更精炼」提示退役，`digestTokenCap` / `SUMMARY_TOKEN_CAP` / `digestCapOf` 随之删除 | §2.4 原设「超建议值时回执带引导提示」（提示引导而非门槛）——引导精炼与轨迹保留目标相悖：模型为压篇幅丢弃可复现的操作细节，回执提示会让下一代总结回到压缩取舍。请求指令的「建议 N token 内」与回执提示一并退役，长度面不再有任何引导 |
| 13 | 引导注入行的压缩后在场 | **在场判定按回放口径**（cr-1645，ac-skill 目录 / ac-memory 快照 / ac-datetime 时间锚）：一次性注入行的私有锚（指纹 / 水位 / 小时锚——cr-1863 前为日锚）只判「变没变」，「模型手里还有没有」另问回放读面（`session.records`，cr-1191 起滤压缩边界）——锚命中但读面无对应行即重注（技能目录同字节比对 / 记忆无本 Agent 行 = 视为无锚 → 快照重定基线 / 回放无 datetime 行 = 视为未锚）；读面缺席回落锚-only。附带修 `recordsFor` 时刻维键名笔误（`{ ts }` → `{ timestamp: ts }`，cr-1191 遗留：无 seq 的 v1 行此前一律放行，与回放口径分叉） | 边界 shadow 掉的不只是会话事实，还有「引导材料」（技能目录 / 长期记忆快照 / 当日日期）——§2.1 的回放头只保障摘要行。cr-1191 只修了走 recordsFor 的消费方（已加载技能去重）；私有锚三通道各自为政，锚不随账本出清 → 压缩后永久失忆（现场：01a2500c boundary 452 出清 seq=3 目录行，下一代 run 自述「系统提示没有 <available_skills>」；editor~user 快照同形态）。重注落新代尾——压缩本已整段失效前缀，零边际 KV 代价 |
| 14 | 总结的体量语义 | **交接快照：重写而非续写**（cr-1701）：请求指令换轴——① 总结是写给之后的自己的交接快照，价值在「够接续」不在「记了多少」；未收口的工作写到可照着接续的粒度（cr-1637 目标不变），已收口的只留一行结论 + 去处，例行事务只留异常 / 变化 / 教训；② 新总结整体取代既有总结，不原样搬运、不在末尾追加，同一件事只留最新状态；③ 篇幅与未完成的工作量相称、不与历史长度相称；④ 分节清单（进行中的工作 / 待办与下一步 / 要求与决定 / 教训 / 已收口事项 / 背景事实，空节省略）借自 DeepSeek Harness 压缩提示词的 checkpoint 结构；⑤ 不写整理动作本身。`session_digest` 的 `text` 参数说明同轴 | §2.4 的「实测膨胀再裁」已至：「尽可能完整保留 + 既有总结仍有效的内容带入」被读成只增不减——全量扫描 71 份活跃总结 p50 1837 / p90 3397 token，news~news 237 代滚至 95,192 token（自会话桶阈值 6 万），其总结自述「上一份全部有效内容原样带入」、为提交超长全文自建脚本分片。不回到篇幅建议值（cr-1638 裁决不变）——体量靠取舍规则，不靠数字 |
| 15 | 整理轮残留的压缩后在场 | **随本代压缩出清，且不占保留尾部**（cr-1702）：残留 = 请求行（`archive-review-request`）+ 整理轮自身的行与伪行（`isArchiveReviewResidue`，词汇与 run 前缀单源 ac-ledger-core）。逻辑出清走 `rowShadowedBy` 的 `residue` 规则（落在压缩收束时刻之前即出清，不看 seq）与 run 级判据 `archiveReviewRunShadowed`（起步不晚于某代压缩收束 → 整轮出清；步事件已搬走时回落收束时刻）——LLM 回放 / 回放计量（`replayProjection`）/ `recordsFor` / 物理回收集四处同谓词。分割时残留不进 `splitForArchive` 的输入（保留预算全给真实的近期对话），也不计入 boundary（推高 = 连带 shadow 掉预算内的真实尾行）。例外：活动 run 自己的入站指令行不出清（超窗兜底后整理轮仍在途——指令就是本轮任务）。会话视图不变（透明性裁决照旧） | 本稿与 #1 只约定「请求行随压缩边界出清」，但边界取自归档集、残留在保留尾部（时间线末尾），带 seq 的行只按 seq 判 → 残留永不出清：80 个压缩会话 62 个的请求行压缩后仍活跃。残留 ≈ 总结全文 + 指令，倒取预算时先吃掉保留窗口（自会话桶窗口 5400 token：quant~quant 压缩后活跃上下文 = 残留 3285 token + 真实近期对话 198 token）——真正的近期对话被归档，活跃上下文 = 整理指令 + 含总结全文的调用 + 回执 + 摘要行。修后与 ac-session-index 的 generation 口径（按文件序入账代）对齐——此前宿主侧仪表不计残留、壳侧回放计残留 |

| 16 | 总结长度的失控面 | **护栏不引导**（cr-1754）：`ArchiveBudgets.maxDigestChars`（per-Agent archive.json / 全局 settings.archive 可配，缺省 24000 字）；`session_digest` 提交超限 → `ok:false` 拒收，理由带当前字数、上限与取舍指令（已收口压一行 / 例行并一句 / 稳定内容指向文件 / 同一件事只留最新态）；回捞面 `digestTextOf` 超限视同缺席（无新总结压缩，回放头沿用上一代）。请求指令与工具描述仍不写数字 | #12/#14 的「体量靠取舍规则」对正常总结有效，对失控总结无兜底：news~news 12-10 单代 23.6 万字 ≈ 15 万 token，单独超过自会话硬上限，整理轮当日花掉全天 51% token。全库 750 代摘要 p50 0.7 万 / 非 news p90 1.1 万 / 非 news 最大 2.4 万——24000 不误伤任何正常总结（≈ 缺省自会话桶软阈值 15%），拦住全部失控代。不回到请求指令写建议值（#12 裁决不变）：模型写超了才从拒收理由知道线在哪 |

| 17 | 旧代摘要行的去向 | **随代物理归档，只留最新一代**（cr-1755）：物理回收过滤不再豁免 archive-summary 行——被本代边界 shadow 的旧代摘要走通用 `rowShadowedBy` 判定进归档段；最新摘要行落在本代事件之后（seq / timestamp 均晚于边界）恒不被 shadow → 留主日志作回放头。判据与 `foldDigestOf` 同源。边界计算面（`archivedOriginal`）仍排除摘要行（#3 / cr-1190 续修 3 的「boundary 盖过摘要行 = 自 shadow」不变）；compaction 事件与其 run-end 仍永留（逻辑 shadow 的 durable 事实源，每代 170 字节） | #3「摘要行永留主日志」的担忧（物理搬走 = foldDigestOf 失明）只对**最新一代**成立——foldDigestOf 本就跳过 shadowed 行，旧代行在主日志对回放零贡献、只线性撑大文件：news~news 主日志 15MB 里 98.6% 是 354 代摘要行（每代均 23KB）、每天净增 0.5MB，cr-1234 的物理回收闸按存量计量却被永留行绕过。展示口径（cr-1512 `includeArchive`）并归档段——旧代摘要在会话视图里仍可见 |
| 18 | 触发检测的求值时机 | **每轮收束点**（`conversation/turn-settled`，cr-1858）：driveRun 链跑循环每轮 run settle 之后、`runSettled()` 之前，以 `ctx.parallel` 发（await 全部监听方）——门仍由本 run 持有、下一批未取。archive 行在此：非整理 run → 触发检测，命中 → 整理信以 `DeliverOptions.priority` 投递（撞 busy 排队即插队头，`turnQueue.unshift`）→ **await 到入队为止**即返回（链跑放行取下一批：整理轮在队头）；整理 run（run 前缀判）→ 收尾兑现（捞 digest → 摘要行 / 边界 → 广播），链跑 await 它——下一轮起跑即见压缩后回放。编排拆两段两个承诺：`done`（整段收束，`pending` 登记——同会话合并 / boot join 不变）、`enqueued`（请求段完成，收束点 await 它）；收尾由 `reviewWaiters`（runId → resolve）在整理轮收束点兑现，超窗 / 投递失败 / 服务缺席走同一面兜底恰好一次；`waitForReviewRun` 的 500ms 账本轮询退役。收尾失败只记日志不抛（监听抛错会经 parallel 炸断链跑） | §2.8 原写「eval 时机 = run 收束（after-run）」，实施沿革 cr-1510（after-run 早于 settleRun → 机制信撞 busy、等待窗被骗）→ run-end 行 → cr-1527 链尾 `run-settled`（门已空）。但链尾事件「多轮只发末轮」：goal 续轮（ac-goal after-run 投轮 → busy 排队 → 链跑消费）把链跑占满整段目标期，检测整段 starvation——mathematician~mathematician 12-18 实证 19 轮（68→87）1.5 小时 223k → 1.05M 撞模型硬上限 400，阈值 60k 零次触发，链尾才跑的整理轮自身 prompt 1.04M 险些跟着 400（无总结压缩）。不把 `run-settled` 改成每轮发：goal 门收口补位（cr-1695）依赖「链跑已尽」语义，轮中评估会与 after-run 已排队的下一轮重复投递。收束点放 `runSettled()` 之前而非之后：门空了再 deliver 就是 plan=run → 嵌套 driveRun（外层链跑悬着跨整段嵌套链、finally 清门撞嵌套链的门）；整理轮走链跑而非直达：边界在整理轮收束点（链跑 await）落定，没有「下一轮先起跑、边界后落」的竞态。await 的是「入队」不是「编排收束」：后者 = 整理轮等链跑取下一批、链跑等监听返回，死锁（单测首跑即暴露）。手工归档 / archiveAll 不加 priority（门空闲直达；撞 busy 队尾——周期扫描不抢在途轮次，紧急形态由收束点覆盖） |
| 19 | 预算与模型窗口的对齐 | **生效上限 = min(配置, 模型窗口)**（cr-1876）：`resolveArchiveBudgets` 链尾新增 `modelWindow` 钳位——会话级 / 机制桶 / Agent / 全局各层语义不变，只是不能越过物理窗口。窗口合成 `effectiveModelWindow`（ac-archive-core 纯库 `model-window.ts`）= min(连接池手配 `contextWindow`, 400 自学习) → 皆无假定 256K → 模型不可辨（调用方无模型知识）不钳。自学习 = 被动探测：标准 API 无上下文窗口查询口，把 run 的超限 400 当探测结果——`contextOverflowOf` 逐家网关文案识别 + 数值解析（OpenAI / DeepSeek / vLLM「maximum context length is N」、Anthropic「N tokens > M maximum」、Gemini、GLM 1214、Ollama、中文网关），解析不到记「窗口 < 本次活跃估算」上界；按会话模型（`conversation.modelRefFor`——driveRun 同一求值点）归属，merge 幂等、原子落盘。**超限事实触发器**：`TriggerCtx.overflow`（最新压缩代之后最近一次 run 以超限 400 收束）→ `triggerHit` 首判即命中、不受滞回约束——与硬上限 / ledger-bytes 同属「估算判据失效时的兜底」族，模型亲口拒绝比任何估算都硬；压缩后该事实随代消费（失败 run 属压缩前代），boot 自愈面不重触发。学习先于判定（`triggerDue` / archiveAll 同序）：400 的那次评估即读到钳位后的预算，「400 后下一 run 前归档触发」由此兑现。宿主 `session/tokens` 分母同调（宿主无会话服务——两进程各自算自己那份模型解析，与 estimateOf 注释同口径） | 400 处零改动（ac-llm / 协议库不动）——根因是预算与物理事实脱节，不是 400 没被特殊处理；为什么不是只靠钳位：估算不含系统提示 / 工具定义，400 时活跃估算可能低于学习到的窗口（滞回窗内只认硬上限 → 仍不触发）——模型刚拒绝的事实必须自己会说话。为什么缺省假定 256K 而不是改 `DEFAULT_ARCHIVE_BUDGETS`：配置缺省与窗口假定是两个概念——1M 模型用户声明 `contextWindow` 即恢复 1M 行为（min(1M, 1M)），不声明则按假定值提前归档（宁早归档不 400）；机制桶 12 万 < 256K 不受假定影响。已知边界：① 冷却窗（10 分钟）内的超限 400 不重触发（与循环归档止损闸既有裁决一致，窗后首个收束点再评）；② 话语信封逐信显式 model 覆盖的 400 归到会话常态模型（API 调用方专属位）；③ 整理轮自身 400 仍是「无总结压缩」（§2.6 / Q1 不变）；④ 学习记录 per-Agent（D4 域内写），跨 Agent 共享待宿主侧登记面。**配置面（cr-1881 2026-12-19）**：池表单模型行「窗口」徽章内联编辑（点击进入输入，回车 / 失焦提交，清空移除）；读取清单时端点暴露的容量自动回填（OpenAI 兼容 `context_length` / `context_window` / `max_model_len` / `max_context_length` / `meta.n_ctx_train`、Gemini `inputTokenLimit`；Anthropic / Ollama 端点不暴露），既有项只补缺不覆盖手配——此前手编 config.json 是唯一入口，且保存池表单会抹掉手配窗口（前端归一未保留该键），两个缺口一并收口（`llm-pool-hardening-cr99.md` §②） |
| 20 | boot 自愈批量面 | **archiveAll 退役**（cr-1888）：归档触发面 = 每轮收束点（#18）+ 续跑注入 settle 钩子（#11）+ 手工归档，逐会话；cr-1629 评估缓存（`archive-verdicts.json`）与字节剪枝助手随之退役 | cr-1527 引入 boot 自愈 `archiveAll`（inbox 恢复后全量扫本域会话）兜「整理轮跑完、编排随壳换代蒸发」——cr-1883 后续跑整理轮在自身收束点收尾，未被续跑的余量由 `requestReview` 入口 stale digest 回捞，全量扫只剩「阈值变 → 全量重评 → 集中整理轮」的事故面：12-19 cr-1876 换代（未声明 contextWindow 按 256K 钳位）首秒 31 个整理轮并发 → 供应商 429 全灭，收尾面两缺口（cr-1884 失败即出清 / cr-1883 续跑整理轮无人收尾）同时踩中，47 会话零总结出清（存量回退 cr-1886）。长期无 run 的会话不再有 boot 时预归档——下一次用户来消息的 run 收束点即触发（首 run 多付一次超阈上下文，1M 模型无感） |
| 21 | 提交闭环的宿主桥缺口 | **submit 键 = 子调用提交事实，与程序收束形态解耦**（cr-1940）：run_code 宿主桥在程序失败路径（throw / ok:false）照常冒泡子调用已产出的 submit；loop `submissionIndexOf` 不再要求外层 ok；中断路径（墙钟 / 用户中止）仍不冒泡——调用方撤销本轮 | 真机 01a29c9c（cr-1931~1939 换代后首次手工归档）：整理轮 `tools.session_digest` 子调用 ok（1,368 字），程序随后在 `JSON.stringify(text.output).slice` 抛错 → 外层 ok:false 无 submit（cr-1920「失败程序不算交付」）→ run-end 无 submission → `digestOf` 读空 → 首代不落边界（cr-1887 守卫正确拒绝零总结出清）。cr-1920 的前提「失败程序的产出可能是半成品」对 submit 键不成立——键由已成功的子调用产出、宿主侧事实已发生；cr-1931 退役 `digestFromRun` 后它成了唯一提交面，叠加出「提交后任何异常 = 总结静默丢失、无读方」的新故障面 |
| 22 | 归档未发生的可见性 | **壳 logger warn/error 落 stderr + archive/completed 带 reason**（cr-1941）：`installStderrLogExporter`（apps/shell/boot.ts）把 warn/error 以 `[shell] <type> <name>:` 写 stderr——宿主 orchestrate 既有捕获面（shell-<agent>.log 滚动 + 转控制台）；完成广播载荷带 `reason`（summary / carried / stale / carrier-absent / no-summary / review-failed），前端对 no-summary / review-failed 报「归档未完成」（tone error） | 现场：首代不落边界的 warn 在 .runtime/logs 零记录——ConsoleExporter 只写 stdout，宿主 adopted 后 stdout 行订阅面 `onLine()` 零调用方（cr-1129 批 4 后）= 无 sink（cr-1123 计划把它列为「可选优化」的前提「批 4 后自然可见」未成立）；且 cordis 把 WARN 编在 INFO 之上，缺省 INFO 门的 exporter 收不到 warn。前端 `archived===0` 把「归档未发生」与「未超保留水位」同报「记忆整理完成」。载体无 output 键致模型防御式打印必撞 undefined——记待议，不在本 CR |
| 23 | 整理轮前缀稳定 | **载体声明写进归档请求行，契约轮吃冻结段**（cr-1942，取代 cr-1938 的实现形态）：system 冻结字节不动；`reviewPrompt` 第 1 条追加「调用方式」句（`session_digest({ text })` 不在常驻 SDK 索引、本轮直接可调）；删 driveRun 的 `deliverable.via 在场 → frozen = undefined` | cr-1938 现场求值形态实测 cacheHit=0 vs 前轮 11.7K——system 在 history 之前，改 system 任一字节 = 其后整段 history 缓存一并失效，每次归档多付一次 ~15K 全价前缀。可行性：校验面 `projectionFace` 按 call.meta 现算、载体可达，cr-1938 的唯一理由（可见性）由请求行承担。预期命中 ≈ 12.6K（system + history），丢失只剩请求行 + 载体声明 ≈ 1K |
| 24 | 自主压缩的在途 run 轨迹 | **发起 run 的行不进物理回收集**（`archiveAndRebuild` opts.keepRun，cr-1982）：fold 的 run 伪行由主日志 run 事实重建（`readDomainFacts` 不读归档段）；长 run 中途自主压缩时伪行体量 > keep×1.5 → keep 只剩伪行 → 兜底闸取末 20 条真实行 → run 更早的行划入归档集（边界盖过它们）→ 阴影体量超回收闸即搬段 → 下一 run 回放缺前半步（初测：8 步只剩 6 步的 content 行）。keepRun 只排除物理回收，逻辑出清照旧；run 收束后的下一次压缩照常出清 | 裁决 ⑥ 验证点坐实：提案预期「前半由摘要承载、后半由轨迹承载」，发起方裁决改为轨迹必须完整。残余（run 收束后的下一次压缩若边界落在该 run 中段……）由 #26 收口 |
| 26 | 跨压缩代 run 的回放粒度 | **按步出清**（cr-2006，取代 #24 的「轨迹必须完整」回放语义）：`stepShadowMapOf`（ac-ledger-core）——步是最小出清单元，相位行与其 tool-call-result 全部落在同一边界内才整步出清，边界落在步中间 = 整步保留（不拆 tool 对）；`trajectoryOfFacts` 对跨边界 run 按它过滤步、inject 按 seq；`replayProjection` 伪行 steps 同序同判、`runShadowedOf` 整 run 出清 = 每步出清 ∧ 每条 inject 出清（估算 = 注入口径不变量修复）；`archiveAndRebuild` 写边界前 `snapBoundaryToStep` 对齐步末（在飞 run 末步视为无上界），出清计数按对齐后边界重算；图片附件按张计入 `replayTokensOf`（high 1000 / low 256 / original 1600） | 现场 01a2a82f（2026-12-24 自主压缩实测）：单长 run 中途压缩，边界 285 落在 run 中段，下一 run 整轮回放含技能注入与 100 张图——回执「61220 → 45157」而真实 prompt 158280 → 158394，压缩对上下文零效果；模型答 42 被误判为「回放验证通过」（42 在未出清轨迹里随处可见）。三个独立缺口叠加：① 回放以 run 为原子单位（裁决 ⑥）而切点是行级；② 估算器对图片附件失明（100 张 ≈ 84K 真实 token 只计 5.6K 标签文本）；③ 估算剔除了被 shadow 的 inject 行、回放却经轨迹重发（tokensAfter 失真 110K）。「收束点静默应用」方案（边界只在 run 末写）被否：`truncateByTokenBudget` 末单元恒保留，长 run 作为末单元整体进 keep，对本例同样零效果——出清单位必须能落进 run 内，与回放单位对齐到步。已知边界：孤儿 run（无终稿）的槽位仍按末非结果事实 seq 整轮判——以在飞 / 崩溃形态为限，偏保守 |
| 27 | 自主形态最小上下文闸 | **退役**（cr-2177，用户裁决）：活跃估算 ≤ 2×keepBudget 是固定倍数、与任务体量无关——阶段收口时上下文多大算值得压交给 Agent 按任务判断（GUIDELINES_DIGEST 段软引导）；防循环仍靠冷却锚 + 滞回窗。补一道可行性前置：空账本拒绝（`archiveAndRebuild` 对空账本直接返回、总结无处落，放行 = 假回执） | cr-2175 分析：闸③让「压完立刻开大任务再压」恒被拒，且门槛与任务无关；小上下文照常压缩的代价 = 下一轮回放里摘要双份（回放头 + digest 步 tool-call arguments）≈ 2× 摘要——由段内软引导而非闸兜底 |
| 28 | 请求行的直播可见性 | **落账即发帧 + 读侧恒归口**（cr-2176）：`requestReview` 的 `deliverRow` 准入为 true 即 emit `session/context-injected`（source=archive-review-request / label / injectionId=requestId〔= 行 message_id〕/ run='run-'+requestId〔= 整理轮 id〕/ bytes）；fold `drivenRunOf` 对归档请求行不再要求整理 run 已有事实——恒归口（无事实时经 tailContextRows 直落带 run 键） | 请求行是 deliverRow 直落（不经 loop 消费点），此前没有任何直播帧——前端 `archiveReviewing` 注释声称「archive 行落请求行时发射」但实现从未发过：请求卡与「正在整理」态只在下一次重拉（整理轮跑完一步 / 收束）才出现（用户现场 2026-12-29 ABAP 会话）。读侧「run 尚无事实 → 直落卡」是占位轮（cr-2141）之前的裁决——彼时无 run 键的卡才有位置可挂；现在前端尾段占位轮承接 run 键卡，直落形态反而让刷新拍与直播拍不同形。同轮修 cr-2141 占位轮的接替缺口：占位轮在非流式态下创建 → 链栏折叠位初始化为折叠，首步到达后同键复用组件实例、流式链停留在折叠态（链头注入卡与思考过程不可见）——出生于占位形态的轮在流式链首次在场时默认展开，用户手动切换过（停靠位）则尊重。连带修「正在整理」熄灭语义：请求帧带 run 时前端登记整理轮键，熄灭只认该 run 的 run/settled（收束点触发的归档，请求帧之后紧跟触发 run 自己的收束帧——此前任意收束都熄灭，点亮即熄灭）；`archive/completed` 在 feed 侧收口（整理轮缺席形态没有 run/settled 可熄） |
| 25 | 大会话的缓存过期税 | **空闲压缩**（cr-1989，§2.9）：archive 行活动锚（收束点写）+ 60s tick + `idleCompactDue` 纯函数（ac-archive-core `idle-compact.ts`）→ `requestArchive`（非 priority）；壳 idle-exit 探针第 ⑤ 条按 `idleCompactPending` 续命到窗口关闭 | z.ai 隐式前缀缓存空闲保留实测 51–78 分钟；300K 会话在 1M 预算下收束点不触发，缓存过期后用户付全文未命中。在 45 分起（窗口 [45, 51) 贴实测下界收口，cr-1990 自 54 调低）发起整理轮：整理轮全文走缓存价，下一 run 只 miss 新前缀（实测 29–48K）。不做触发器注册（收束点只在 run 结束时求值，而本机制要在无 run 时发起）；不扫目录（cr-1888 红线——候选只认壳内存里见过的会话）；窗口 [45, 51) 有界、出窗永不触发；每 tick 至多 1 个；闸门全复用。壳 15 分钟 idle-exit 是关键约束——无第 ⑤ 条续命定时器永远不会响；续命最长 afterMin + windowMin 分，出窗即放行收割 |
| 29 | 上下文体量仪表 | **system_status context 与归档触发同口径**（cr-2178）：context 分区改走 `estimate.ts` 组合口（账本读面 → replayProjection → replayTokensFor，与 `estimateOf` 同源）——`estimated_tokens.active`（活跃代）/ `total`（全账本）/ `ledger_rows`；v2 步伪行（含 tool-call-result）与机制行皆计。`estimateOf` 内既有的死变量 `foldSession` 调用一并删除 | cr-2177 把「值不值得压」交给 Agent 按任务判断后，Agent 唯一的体量仪表却只数 role=agent 发言行（cr-2031 拆行时的轻量口径）：现场账本 395 行 / 1.47 MB、压缩回执 tokensBefore 203497，仪表报 4 行 / 1460 token——低估两个数量级，据此判断等于盲判。不另修一份估算：阈值 / 回执 / 仪表三处同一组合口，任一处另写必然走散（projection.ts 头注同训） |


