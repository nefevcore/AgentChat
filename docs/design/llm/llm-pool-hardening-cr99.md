# 模型池加固记录（llm-pool-hardening-cr99）

> 性质：域深设计——模型池（`ac-llm-pool`）加固记录：三脆弱点 + 三缺口的修法与边界裁决（cr-99，2026-10-01）。
> 状态：现行 · cr-99 2026-10-01；cr-1008 2026-11-11 批 4 检阅经代码核实（`replaceMeta` / `intentSignatureOf` / `TRANSPORT_KEYS` / `resolveByModels` 均在位；缺口① `llm/pool-references` 后端注册仍缺，见 ① 注记）；cr-1631 2026-12-07 健康面补首字延迟遥测（§③）；cr-1881 2026-12-19 缺口② 收口（发现端点容量回写——协议库 listModels 返回对象化 + 池表单 contextWindow 编辑面，§②）；cr-2007 2026-12-24 健康面分类修正（429 形态的配额耗尽判 QUOTA，§③）；cr-2008 2026-12-24 增补 §⑤ 连接并发额度闸（池条目 `maxConcurrent` → LlmService 按连接排队限流；额度变更经 replaceMeta 不重挂）；cr-2009 2026-12-24 §⑤ 升级为宿主级跨壳仲裁（host-face slot 机制帧 + SlotArbiter，宿主不可达回落本地闸）；cr-2010 2026-12-24 模板额度缺省（GLM 系 5 / DeepSeek 128）；cr-2040 2026-12-26 增补 §⑥ 连接说明 description（运营者书写 → 注册 meta → `list_models` connections）；cr-2112 2026-12-27 增补 §⑦ 提供商额度透出（`list_models` quota 块——ac-quota 纯库壳侧复用，与 `quota/check` RPC 同源）。文件名 CR 号为历史既名（规范 §一.4），原样保留。
> 读者：动模型池、路由消歧、传输键或连接健康面的开发者。

背景：模型池设计评估（对齐 pi-ai 对照）识别出三个真实缺口与三个结构性
脆弱点。本批全量修复——设计骨架（连接池 = 唯一事实源）经评估确认保持，
不动结构只补强度。

## 脆弱点修复

### A. 观测状态与连接意图同体（伤害链：发现回写 → 热重挂 → close 杀在途流）

修法：意图/观测双签名 + replaceMeta 通道。`LlmService.replaceMeta(name, meta)`
原位更新注册元数据（不撤挂不 close）；`intentSignatureOf` 剔除纯展示性观测
字段（modelMeta 的 hidden 位——最高频观测回写），其余变化仍走撤/挂。

边界裁决：models 清单与 vision 位留在意图签名。vision 探测位改变
effectiveVision（物化门控在实例上）——必须重挂才生效；宁可多挂，不可门控
过期。发现缓存刷新若带新 vision 位会重挂（小概率、语义正确），纯清单扩容
与 hidden 切换不重挂。cr-2008 增补：并发额度 `maxConcurrent` 同走 replaceMeta 通道——它是闸的
参数、不在 provider 实例上，调额度不该 close 在途流（§⑤）。

### B. 传输层键靠约定剥离（每加一键 × 4 协议库 = 静默 400 面）

修法：`TRANSPORT_KEYS` + `stripTransportKeys` 单源（住 ac-openai-completions，
其余三库依赖或复制语义——分层纪律：协议库不依赖 ac-llm）。各库序列化边界
兜底过滤；显式解构保留（第一道防线），单源过滤是第二道。

### C. 路由的注册序是隐式全局状态（config 键序悄悄决定路由）

修法：`resolveByModels` 同名命中收集全部 provider，字典序最小者胜 +
logger.warn 报歧义（提示 name@model 显式引用）。路由结果不再依赖注册序。

## 缺口修复

### ① 改名/删除的引用完整性（缺口①，bug 级）

修法：`llm/pool-references` RPC（agents 名册扫 provider@model 引用），
PoolManager 删除确认弹窗与改名守门消费——列出引用方清单再决策，静默断路
变可见提示。引用不自动迁移（字面量引用语义保持——迁移需用户确认，留待
真实诉求）。

> ⚠️ 疑点（2026-10-27 审查，cr-1008 批 4 复核**仍成立**）：`llm/pool-references` 在现宿主无注册——全仓仅前端 `packages/ac-client-ui-llm-pool/client/poolApi.ts:44` 调用；旧 `src/ac-web-api` 注册面已随 cr-703 删除，新宿主未补，引用清单恒空。见 Note 归档根 `docs-review-2026-10-27/findings-F-misc.md`（疑点 L-A；与 [rpc-transitional-audit.md](../platform/rpc-transitional-audit.md) 待复核项呼应）。

### ② 容量元数据（缺口②窄版）

修法：`PoolModelEntry.contextWindow`（手配声明；正整数收）。经 modelMeta →
stats 透出（观测面）。发现端点容量回写（协议库 listModels 返回对象化）留
待实测需要——本批只落数据面与归一。

收口（cr-1881 2026-12-19；cr-1876 把窗口接进归档预算后，手编 config.json
成了唯一入口）：

| 面 | 实现 |
|---|---|
| 协议库 | 四库 `listModels` 返回 `{ id, contextWindow? }`，归一单源 `modelEntriesOf` 住 ac-openai-completions（空 id 剔除 / 同 id 首个胜 / 默认字符串序）；容量键逐家：OpenAI 兼容 `context_length`（OpenRouter / Cerebras）/ `context_window`（Groq）/ `max_model_len`（vLLM / SGLang）/ `max_context_length`（LM Studio）/ `meta.n_ctx_train`（llama.cpp），Gemini `inputTokenLimit`；Anthropic / Ollama 清单端点不暴露（Ollama 运行窗口由 num_ctx 决定、与训练窗口不同，不猜） |
| 宿主发现面 | `ac-host-webui` face-ops 按连接 protocol 直构协议库探测（此前自写 openai-compat 形态 GET /models + Bearer：anthropic / gemini / ollama 原生协议连接「读取模型」恒 404，连接 headers / authHeader〔Azure api-key 形态〕不带）；ac-llm-pool `PROTOCOLS.listModels` 免注册探测位自 cr-696 后无调用方，一并清退。回包 `models` 仍是裸名清单（既有消费方口径不变）+ 新增 `modelMeta` |
| 回写语义 | `llm/models` 既有项只补缺不覆盖（手配是刻意声明——网关侧收紧 / 纠正）；端点新名字带窗口落 `{model, contextWindow}`，不带落裸名 |
| 前端 | `poolModelEntries` 归一保留 `contextWindow`（此前保存池表单会抹掉手配窗口——标志重建只带 vision/hidden/manual）；`mergeDiscoveredModels` 为「读取模型」归并单源（注册路径缓存回写整表保留 / 草稿以端点为准、手工条目与未保存的元数据改动保留）；PoolEntryForm 模型行「窗口」徽章（格式化 K/M，点击内联编辑：回车 / 失焦提交，清空移除，非法文本不改） |

### ③ 连接健康面（缺口③）

修法：`LlmService.lastErrors`（provider → {kind, at, message}），dispatch 最终
失败时记录（LlmHttpError 结构化分类，其余 UNKNOWN），`LlmProviderStats.lastError`
透出。前端徽章消费（AUTH=换 key / RATE_LIMIT=稍后 / QUOTA=充值）待 UI 批次。

分类修正（cr-2007）：`classifyLlmHttpStatus` 对 429 先看「耗尽」强信号——zai 1310「已达到每周/每月使用上限」、
OpenAI insufficient_quota（exceeded your current quota）、余额 / 欠费类判 QUOTA（不重试、告警归额度类〔主体 provider〕、
`list_models` 标不健康连接）；裸 `quota` 不算——Gemini 每分钟配额的 429 文案「Quota exceeded for metric … per minute」
是限流不是耗尽，仍 RATE_LIMIT。非 429 路径的文案兜底不变，两条路径共用 `QUOTA_TEXT`（补「使用上限」）。

首字延迟遥测（cr-1631）：`LlmProviderStats.ttft`（`LlmTtftStats`）——
dispatch 按尝试计时，请求发起 → 首个有效载荷片到达；按 provider 入滚动
窗口（`TTFT_WINDOW` = 最近 64 次），透出 lastMs / p50Ms / p95Ms（最近秩）/
samples / at。边界裁决：

| 问题 | 裁决 |
|---|---|
| 计时起点 | 本次尝试的请求发起——不含拦截链、失败尝试与退避等待（失败尝试无首字；重试归调用编排域，混入会把网络抖动记成 provider 慢） |
| 首字判定 | 首个有效载荷片（非空正文 / 推理 / 工具分片），非首块 chunk——Anthropic `message_start` 的 `{usage}` 片先于任何内容到达，空响应的收尾片亦然 |
| 粒度 | provider（连接）级，与 lastError 同键——同一连接多模型混成一个分布 |
| 生命周期 | 随 provider 名存活、重挂不清（与 lastError 同款：历史诊断信息，窗口滚动自然淘汰）；不落盘，进程内快照 |

### ④ 同名模型静默歧义（缺口④）

由脆弱点 C 修复覆盖（字典序 + warn）。

### ⑤ 连接并发额度闸（增补，cr-2008 → cr-2009 跨壳仲裁）

根因：子 Agent 行此前按「在飞任务数」限流（`settings.subagent.maxConcurrent`，cr-1963）——限错了
对象。并发的真实约束在提供商 / 账号侧：同一账号的 GLM 只有个位数并发、DeepSeek 可到数百；按任务数
限流在低并发连接下照样超额（只剩 429 退避兜底），在高并发连接下又人为压到 3。任务数闸随本增补退役，
限流对象改为**连接**。

修法：池条目 `LlmPoolEntry.maxConcurrent`（正整数；缺省 = 不限）→ 注册行 `desiredProviders` 解析
进 `Desired` → `metaOf` 透传 `LlmRegisterMeta.maxConcurrent` → `LlmService.dispatch` 在解析连接
后、取 provider 实例前取名额；超额请求排队（FIFO），整个重试流占一个名额，流结束 / 失败即释放
（finally；消费方提前 break 经 generator.return() 触发同一出口）并移交队首。

跨壳仲裁（cr-2009）：本地闸是进程内信号量，多壳共用同一连接时总量 = Σ各壳——cr-2008 的显式缩水在此
收口。宿主进程内的 `SlotArbiter`（`ac-host-face-core`，纯库）按连接记在途与 FIFO；壳经 host-face
协议的 slot-* 机制帧取 / 还名额（不是模型工具、不进契约与工具路由，宿主行内直接处理）。
`LlmService` 只认 `LlmSlotArbiter` 接口（`setSlotArbiter` 注册，归属注册方 fiber）——桥接住在壳侧
骨架管道行 `host-face-client`（`HostFacePipe.slotArbiter`）：限流是 `maxConcurrent` 的正确实现而非
可选能力面，随骨架行恒装。组合序：本地闸先取（节流本壳对宿主的请求数）→ 再向宿主取；释放先还宿主
再还本地。模板推荐额度（cr-2010）：`LlmProviderTemplate.maxConcurrent`——GLM 系三个模板 5、
DeepSeek 128，新建连接时带入表单（可改；存量连接不动）。

| 问题 | 裁决 |
|---|---|
| 超额形态 | 排队等名额，不拒——LLM 调用层没有「模型自行决定等待策略」的语义（harness-bridge-plan D4 的报忙裁决不适用于此）：拒 = 子任务 run 直接 error 收束 |
| 排队中被中止 | 出队、以中止原因拒绝、`llm/chat-error` 如实上报（与退避等待中止同款）；不记 `lastErrors`（中止不是故障） |
| 实例取用时机 | 拿到名额后才取 provider 实例——排队期间连接可能已重挂（撤注册 close 旧实例） |
| 额度变更通道 | 全量签名含 `maxConcurrent`、意图签名不含 → `replaceMeta` 原位生效（不 close 在途流）；调大 / 解除即唤醒排队者（`drain`），同步段内完成无插队窗口 |
| 不变量 | 在途数或额度每次变化后调 `drain`：释放方先减在途再唤醒，被唤醒者的在途由 drain 记（自己不加，避免双计） |
| 作用域 | 进程内闸 + 宿主级仲裁（cr-2009）：同壳子 Agent 全部由本地闸覆盖；跨壳总量由宿主 `SlotArbiter` 准确计 |
| 宿主不可达 | fail-open：仲裁器 `acquire` 返回 undefined，只持本地名额照常放行（宿主缺席 / 重启中不该让模型调用失败——宿主不是模型调用的单点）；warn 一次每次断连期 |
| 壳断连 | 宿主按 peer（socket）归属名额：断连即回收其全部在途名额、撤销其排队（resolve cancelled）→ 他壳放行——壳硬死不会把连接永久占满 |
| 中止竞速 | 壳侧中止即刻拒绝（与宿主准许竞速），不等宿主的「已撤销」回帧（回帧丢失 / 宿主卡住不该让中止挂起）；撤销未赶上准许时归还该名额 |
| 宿主换代 | 仲裁器内存态清零：壳的陈旧 release 不在账 = no-op；换代窗口内在途流不受宿主计（短暂超额由 429 退避兜底） |
| 可观测 | `stats().concurrency = { max, inflight, queued }`（本壳视角；未声明额度的连接缺席）；`list_models` 以 `concurrency_limits` 透出——GUIDELINES_SUBAGENT「并行数按连接额度拿捏」的数据面；池表单「并发上限」字段。跨壳合计在宿主仲裁器内存态，尚未透出（遗留） |
| 测试 | `packages/ac-llm/tests/concurrency-gate.test.ts`（门控 provider：本地闸 + 仲裁器组合——准许 / 不可达 / 宿主侧排队被中止 / 额度通知 / 随 fiber 撤销）；`ac-llm-pool/tests/pool.test.ts` 额度进 meta + 变更不重挂；`ac-host-face-core/tests/slot-arbiter.test.ts` 纯仲裁器；`ac-host-face` 真 ipc 回环分帧 + peer 断连；`ac-host-face-client` 接线（chat 取 / 还、limit 帧、缺席 fail-open、中止 cancel 帧） |

### ⑥ 连接说明（增补，cr-2040）

根因：`list_models` 只给 `name@model` 全形与额度，Agent 自主编排时对连接的来源 / 定位一无所知——朋友本地
部署的辅助小模型与付费主力模型在清单里长得一样，容易误用在关键任务上。

修法：池条目 `LlmPoolEntry.description`（运营者书写：来源 / 定位 / 适用场景与禁忌）→ 注册行 `desiredProviders`
解析进 `Desired` → `metaOf` 以 `LlmRegisterMeta.description` 透传（未写回落机械描述「协议连接 base_url」）
→ `LlmProviderStats.description` → `list_models` 以 `connections: [{ name, description }]` 原样透出。
编辑面 = 池表单「说明」字段（textarea）+ 池列表第三行展示。

| 问题 | 裁决 |
|---|---|
| 变更通道 | 纯观测字段：全量签名含、意图签名不含 → `replaceMeta` 原位生效，不 close 在途流（与 hidden / `maxConcurrent` 同通道） |
| 粒度 | 连接级——来源是连接的属性；同连接内多模型的取舍差异暂不做，需要时按 `models[].note` 同法扩展 |
| 缺省 | 未写回落机械描述（协议 + 地址）——`stats().description` 恒在，诊断面不出现空值 |
| 空值 | 空白串按未写处理（trim 后非空才收）；表单清空保存即删键 |
| 测试 | `ac-llm-pool/tests/pool.test.ts` 说明进 meta + 变更不重挂 + 清空回落；`ac-messaging-tools/tests/list-models.test.ts` connections 只列有说明的连接 |

### ⑦ 提供商额度透出（增补，cr-2112）

根因：`list_models` 给并发额度（§⑤）与运行期健康态，但提供商 / 账号侧的**用量额度**（预充值余额、
订阅 5h / 周窗口）只在 WebUI 面板可见（cr-1959）——Agent 自主编排选连接时对「窗口将尽 / 余额耗尽」
一无所知，派出去的子任务到首次 LLM 调用才以 QUOTA 收场。cr-1959 裁决「额度是宿主 / WebUI 域能力、
不立 Agent 工具行」不变：不新增工具面，额度作为 `list_models` 的输出块透出——该工具本就是「连接池现状」
的 Agent 读面（模型 / 健康 / 并发 / 说明已在列，用量额度是同一决策的第五个输入）。

修法：`list_models` 复用 `ac-quota` 纯库 `checkQuota`（与宿主 `quota/check` RPC 同一份编排与适配器）——
连接清单取 `llm.stats()` 的 `name + baseUrl`（壳内有池，不必读 config），凭据走壳侧 `credentials` 垫片
`getGlobal(pool:<名>)`（与 llm-pool 凭据注入链同一读面：能调用的连接就能查额度）；输出
`quota: { checkedAt, results, skipped }`，`results` 剔除 `details`（提供商原始响应留档——面板排障用，
Agent 只读归一化读数）。

| 问题 | 裁决 |
|---|---|
| 落位 | 不走宿主 RPC（`quota/check` 是 WebUI 面，壳侧无代理段；壳内已有池 + 凭据两个读面）；不立壳侧行——纯库直调，`ac-messaging-tools` 依赖 ac-quota（立行资格三问皆否） |
| 垫片缺席 / 池空 | 不出 `quota` 块（credentials 垫片随骨架行 ac-shell-rows 恒装，缺席只在裁剪测试面） |
| 时延 | 额度端点是网络调用：工具级预算 8s（`AbortSignal.timeout`；适配器自带 20s 是面板口径）——超时按连接收敛为 status=error，其余连接照常 |
| 三态契约 | 沿用 QuotaDoc live / unavailable / error——Agent 先看 status 再看数值，失败不得读成「剩余 0%」（description 写明） |
| 不缓存 | 每次调用现查（与垫片「每调用现读」同口径）；Agent 选模型时才调用，频率低，不加 TTL 状态 |
| 配套 | GUIDELINES_SUBAGENT 并行度一句带「订阅额度余量」；`tool-catalog.json` 重生成（description 变） |
| 测试 | `ac-messaging-tools/tests/list-models.test.ts`：按连接 host 认适配器并行查、凭据键 `pool:<名>`、无适配器连接不读凭据不发请求、details 不透出、skipped 透出、垫片缺席 / 池空不出块 |

## 遗留（未入活清单——待挂 gap-backlog 或单独立项）

- per-route 重试策略（transientRetry 仍服务级全局量）
- 跨壳额度合计可观测：§⑤ 的宿主 `SlotArbiter` 在途 / 排队是宿主内存态，壳侧 `stats().concurrency` 与
  `list_models` 只见本壳视角——合计透出需 slot-result 回带快照或加 slot-stats 帧，未做
- 健康面前端徽章呈现：运行期健康态（`lastError` / `ttft`）住各壳进程的 `LlmService`；宿主侧 `llm/providers` RPC 自 `config.json` 投影、无 `ctx.llm`（`packages/ac-host-webui/src/face-ops.ts` 的 `registerLlm`），呈现需先补壳→宿主通道
- 改名引用自动迁移（需用户确认交互设计）
- `llm/pool-references` 后端注册（缺口①遗留，见上注记）

## 验证

typecheck ✓ check:deps ✓ 单测 2312 通过（新增 8 用例：消歧 1 / 传输键含于既有 /
观测分离 1 / 健康面 1 / 容量 1 / pool mock 语义更新 4）✓ webui:typecheck ✓
定向 lint ✓ smoke ✓

cr-1631：typecheck ✓ check:deps ✓ `npx vitest run packages/ac-llm`（含 ac-llm-pool）
90 用例全绿（新增 6：`packages/ac-llm/tests/ttft.test.ts`）✓ 全量 `pnpm test` 两轮
均 4643/4644——各 1 例互不相同的负载敏感用例（timers-row 委派账开卷 / sap-adt
bigobject）在全量并发下超时，隔离复跑均通过，与本改动无装载面交集。