# 模型池加固记录（llm-pool-hardening-cr99）

> 性质：域深设计——模型池（`ac-llm-pool`）加固记录：三脆弱点 + 三缺口的修法与边界裁决（cr-99，2026-10-01）。
> 状态：现行 · cr-99 2026-10-01；cr-1008 2026-11-11 批 4 检阅经代码核实（`replaceMeta` / `intentSignatureOf` / `TRANSPORT_KEYS` / `resolveByModels` 均在位；缺口① `llm/pool-references` 后端注册仍缺，见 ① 注记）；cr-1631 2026-12-07 健康面补首字延迟遥测（§③）；cr-1881 2026-12-19 缺口② 收口（发现端点容量回写——协议库 listModels 返回对象化 + 池表单 contextWindow 编辑面，§②）；cr-2007 2026-12-24 健康面分类修正（429 形态的配额耗尽判 QUOTA，§③）。文件名 CR 号为历史既名（规范 §一.4），原样保留。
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
与 hidden 切换不重挂。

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

## 遗留（未入活清单——待挂 gap-backlog 或单独立项）

- per-route 重试策略（transientRetry 仍服务级全局量）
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