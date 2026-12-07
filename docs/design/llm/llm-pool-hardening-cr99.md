# 模型池加固记录（llm-pool-hardening-cr99）

> 性质：域深设计——模型池（`ac-llm-pool`）加固记录：三脆弱点 + 三缺口的修法与边界裁决（cr-99，2026-10-01）。
> 状态：现行 · cr-99 2026-10-01；cr-1008 2026-11-11 批 4 检阅经代码核实（`replaceMeta` / `intentSignatureOf` / `TRANSPORT_KEYS` / `resolveByModels` 均在位；缺口① `llm/pool-references` 后端注册仍缺，见 ① 注记）；cr-1631 2026-12-07 健康面补首字延迟遥测（§③）。文件名 CR 号为历史既名（规范 §一.4），原样保留。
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

### ③ 连接健康面（缺口③）

修法：`LlmService.lastErrors`（provider → {kind, at, message}），dispatch 最终
失败时记录（LlmHttpError 结构化分类，其余 UNKNOWN），`LlmProviderStats.lastError`
透出。前端徽章消费（AUTH=换 key / RATE_LIMIT=稍后 / QUOTA=充值）待 UI 批次。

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
- 发现端点容量回写（listModels 返回对象化）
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