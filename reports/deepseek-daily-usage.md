# DeepSeek 今日用量分析与「日消耗」指标方案评估

> 性质：调研报告（-report）——2026-12-30 DeepSeek 渠道用量统计 + 额度面板「日消耗」指标可行性评估
> 状态：现行 · 2026-12-30（只读分析产出，不改业务代码、不提交改动；0.9.0 发版冻结期）
> 读者：风栗 / 后续实施「DeepSeek 日消耗」指标的开发者

## 目录

- [0. 结论速览](#0-结论速览)
- [1. 口径与分母（先看）](#1-口径与分母先看)
- [2. 今日 DeepSeek 用量（2026-12-30 00:00–12:18 +08:00）](#2-今日-deepseek-用量2026-12-30-00001218-0800)
- [3. 分布与结构（今日）](#3-分布与结构今日)
- [4. 三日同口径对比](#4-三日同口径对比)
- [5. 方案评估：额度面板加 DeepSeek「日消耗」指标](#5-方案评估额度面板加-deepseek日消耗指标)
- [6. 附录：对账记录与未做的事](#6-附录对账记录与未做的事)

---

## 0. 结论速览

- **今日（截至 12:18:03 +08:00）DeepSeek 渠道（按量 `deepseek-flash`）**：**141 run / 1,914 次模型调用（steps） / 输入 493,861,949 tok（缓存命中 485,585,664 = 98.32%，未命中 8,276,285） / 输出 1,718,307 tok / 估算费用 ¥41.06**。
- **费用已超昨日全天**：昨日（12-29 完整日）¥32.58、前日（12-28 完整日）¥21.01；今日仅过 12.3 小时已达 ¥41.06（超昨日全天 +26%，超前日全天 +95%）。今日 78.9% 成本落在高峰时段（09:00–12:00），86.0% 成本来自 `__creator__`（10:00–11:00 多轮长上下文交互）。
- **口径**：+08:00 自然日；输入 = `promptAccumulated`（Σ 每步上下文，= cacheHit + cacheMiss），输出 = `completion`；费用按官方峰谷价逐 run 估算（高峰 = 工作日 09:00–12:00 / 14:00–18:00，价为空闲 2 倍）；今日非节假日，无节假日口径风险。
- **分母/数据完整性**：主源 `workspace/home/usage/usage-*.jsonl`（69 个文件、2026-10-22 至 2026-12-30 UTC 日切片）；今日窗取 `usage-2026-12-29.jsonl` + `usage-2026-12-30.jsonl` 共 **146 行**（其中 deepseek 141 行 + glm-5.4 5 行），与 4,692 个会话消息文件里的 `run-end` **逐对对账 0 差**（141 / 493,861,949 完全一致）。窗口内（12-28/12-29/12-30）无缺档；历史缺档（usage 缺 UTC 2026-11-06；日更台账缺 12-27 等）不在对比窗内，详见 §1.4。
- **能不能加「日消耗」指标**：**能，且不需要新数据源**。现有额度面板（WebUI/移动端同一套 `ac-client-ui-quota`）只走 `quota/check` RPC → `ac-quota` 适配器；DeepSeek 适配器只调 `/user/balance`（**无日用量字段/无用量接口**）。平台侧 `ac-usage` 已有今日聚合（`byDay` / `byDayModel` / `byDayHour`，`usage/tokens` RPC 已暴露），缺的只是**按渠道模型过滤 + 峰谷价计费 + 今日/昨日对比**的派生态。建议在 `ac-usage` 加纯计费函数与日×模型×小时聚合（或 `dailyDeepSeekSummary` 查询），宿主新增轻量 RPC `usage/quota-daily`，`ac-client-ui-quota` 面板在 DeepSeek 余额行下展示今日费用/token/run/对比；供应商 API 不参与。
- **0.9.0 冻结影响**：改动会触及宿主侧 `ac-usage` / `ac-host-webui`（需 `restart_host`）与前端行 `ac-client-ui-quota`（需 `build:channel` + `webui:build` + `restart_host`），**不能进 0.9.0 已定版本**；建议 v0.9.0 tag/push 后开新 CR 排 0.9.1（约 1 人日），并避开正在只读排查的移动端额度面板显示 bug 同一文件冲突（前后端可先落宿主侧，面板改动排在其后或合并）。

---

## 1. 口径与分母（先看）

### 1.1 时区与截止

- 全文统一 **+08:00（Asia/Shanghai）自然日**。
- 今日统计窗口：**2026-12-30 00:00:00 ≤ run 收束时间 ≤ 2026-12-30 12:18:03 +08:00**。
- 数据是活的：12:18:03 之后仍在持续写入（本分析会话自身的 run 从 12:19 起，已按截止时间排除，不计入今日数字）。`usage-2026-12-30.jsonl` 最后一行在截止时为 `12:18:02.144 +08:00`。
- usage 文件按 **UTC 日**切片（文件名日期 = UTC 日）；+08:00 自然日会跨两个文件：
  - 今日 00:00–07:59 落在 `usage-2026-12-29.jsonl`（UTC 12-29 16:00–24:00）
  - 今日 08:00–12:18 落在 `usage-2026-12-30.jsonl`（UTC 12-30 00:00–04:18）

### 1.2 字段口径（沿用日更）

| 量 | 字段 | 说明 |
|---|---|---|
| run 数 | 每条 usage 记录 = 1 run（按 `(agent, runId)` 去重取首行，与 `ac-usage` 回放口径一致） | 今日 0 重复 |
| 调用次数 | `usage.steps` | ReAct 步数 = 模型调用次数；今日 `stepCache` 条目数合计 1,914，与 `steps` 完全一致 |
| 输入 token | `usage.promptAccumulated` | 该 run 每步上下文之和（Σ 每步 prompt）；今日验算 `cacheHit + cacheMiss == promptAccumulated` 恒成立 |
| 缓存命中 token | `usage.cacheHit` | 输入中命中缓存的部分（命中率 = hit / (hit+miss)） |
| 缓存未命中 token | `usage.cacheMiss` | 输入中未命中的部分 |
| 输出 token | `usage.completion` | 模型生成量 |
| 费用 | 见 §2.2 | 逐 run 按收束时刻所属时段套官方单价 |

**⚠ 日期/模型口径陷阱（沿用 USAGE.md）**：
- 输入不是 `usage.prompt`（末步上下文），而是 `promptAccumulated`；`prompt` 只用于看单次上下文大小。
- **模型大小写是计费边界的唯一区分**：`deepseek-flash`（全小写）= DeepSeek 官方按量；`DeepSeek-Flash`（首字母大写）= MiniMax go 订阅（成本记 0，**不属于 deepseek 渠道**）。今日窗口未出现 `DeepSeek-Flash`，也未出现 `deepseek-v4-pro`；deepseek 渠道只有 `deepseek-flash`。

### 1.3 数据源与对账

| 源 | 覆盖 | 今日窗口结果 | 与主源差异 |
|---|---|---|---|
| **主源：`workspace/home/usage/usage-*.jsonl`** | 69 个文件（2026-10-22 → 2026-12-30 UTC 日切片）；全量扫 69 个文件后按 +08:00 日窗筛选 | 今日窗 146 行：deepseek-flash 141 + glm-5.4 5 | — |
| 会话 `run-end`（`agents/*/sessions/*/messages.jsonl` + `archive/history_*.gz` + `meta/session-redirects.json` 重定向目录） | 4,692 个文件（含 1 个重定向会话） | 今日窗 146 行有 usage 的 run-end：deepseek-flash 141 / 493,861,949 pacc；glm-5.4 5 / 8,142,898 pacc | **0 行 / 0 token 差** |
| 日更台账 `workspace/home/files/admin/memory/usage-ledger.jsonl` | 2026-11-22 → 2026-12-28（36 天） | 无 12-29、12-30 行（19:15 日更尚未到）；最后一行 12-28 与本次重算完全一致（总 run 165、输入 306,452,505、¥21.0114；其中 deepseek 99 run / 187,900,528 / ¥21.0114） | 12-28 对账 0 差（仅缺 4 条零 token error 行，日更脚本过滤 `pacc>0` 故 run 165 vs usage 169） |

- 今日唯一非 completed run：`10:37:18 __creator__ inbound`，`finish=error`，33 步、输入 3,225,339、费用 ¥0.5468（已含在总量内，token 是真实消耗）。
- 结构化对账：usage 今日 146 行中的 deepseek 141 行、pacc 493,861,949、输出 1,718,307、hit 485,585,664、miss 8,276,285、steps 1,914，与会话 run-end 汇总**逐字段相同**。无缺行、无重复、无把缺档当 0。

### 1.4 缺档声明（别把缺档当 0）

本次统计窗（12-28 / 12-29 / 12-30）**无缺档**，但全量分母上有以下历史缺口，如实列出：

1. **usage 文件集**：2026-10-22 → 2026-12-30 共 70 个 UTC 日，实有 69 个文件，**缺 2026-11-06（1 天）**；不影响本次三日窗。
2. **日更台账**：起点为 2026-11-22（设计如此，此前无台账行）；台账区间内**缺 2026-12-27**（12-28 日更暂停，12-27 从未分析；对应 `analysis/briefs/2026-12-28.md` 亦缺，`briefs/2026-12-27.md` 存在 = 分析 12-26 的日报）。12-29 与 12-30 尚未到 19:15 日更时刻，台账暂无行——本报告直接以 usage 文件集 + 会话对账重算，未把缺行当 0。
3. 今日是**不完整日**（0:00–12:18，12.3/24 小时）；与昨日/前日全天对比时必须注明口径，§4 同时给了「昨日/前日 00:00–12:18 同时段切片」作可比参照。

---

## 2. 今日 DeepSeek 用量（2026-12-30 00:00–12:18 +08:00）

### 2.1 总量

| 指标 | 数值 |
|---|---:|
| run 数 | **141**（completed 140 / error 1） |
| 调用次数（steps） | **1,914** |
| 输入 token（`promptAccumulated`） | **493,861,949**（493.86M） |
| 　其中缓存命中（cacheHit） | **485,585,664**（485.59M，**98.32%**） |
| 　其中缓存未命中（cacheMiss） | **8,276,285**（8.28M） |
| 输出 token（completion） | **1,718,307**（1.72M） |
| 输入+输出 | **495,580,256**（495.58M） |
| **估算费用** | **¥41.0635（≈ ¥41.06）** |
| 平均每 run | 13.57 步 · 3,502,567 输入 tok · ¥0.291 |
| 涵盖模型 | `deepseek-flash`（141 run）；无 `deepseek-v4-pro`、无 `DeepSeek-Flash` |

### 2.2 费用口径与峰谷拆解

**单价表（¥/百万 token，DeepSeek 官方价目表，沿用日更脚本 2026-11-26 取的版本）**：

| 项 | 空闲时段 | 高峰时段 |
|---|---:|---:|
| 缓存命中输入 | ¥0.02 | ¥0.04 |
| 缓存未命中输入 | ¥1.0 | ¥2.0 |
| 输出 | ¥4.0 | ¥8.0 |

- **高峰时段** = 北京时间 **周一至周五（不含法定节假日）09:00–12:00、14:00–18:00**；其余（含周末、法定节假日全天）为空闲，价格为高峰的 **1/2**。
- **今日（2026-12-30 周三，非节假日）**：00:00–09:00 空闲；**09:00–12:00 高峰**；12:00–12:18 空闲（14:00 后高峰不在截点内）。
- **逐 run 计费**：每个 run 按其**收束时间戳**（`timestamp` 转 +08:00）判定峰/闲，整个 run 的 hit / miss / completion 按该时段单价计。这是日更脚本 `context-usage-analysis.py` 的现行口径，本报告用同一公式重算（12-28 重算 ¥21.0114 与台账记录 ¥21.0114 完全一致，校验通过）。

**按时段拆（关键数字）**：

| 时段 | run 数 | 费用 | 占费用比 |
|---|---:|---:|---:|
| 高峰（09:00–12:00） | 73 | **¥32.4045** | **78.9%** |
| 空闲（00:00–09:00 + 12:00–12:18） | 68 | **¥8.6590** | 21.1% |
| **合计** | **141** | **¥41.0635** | 100% |

**按成本构成拆（逐 run 累加，已含分时段）**：

| 构成 | 费用 | 占比 |
|---|---:|---:|
| 缓存命中输入 | ¥16.3672 | 39.9% |
| 缓存未命中输入 | ¥13.4972 | 32.9% |
| 输出 | ¥11.1990 | 27.3% |
| **合计** | **¥41.0635** | 100% |

**误差方向与替代价（读费用时注意）**：

- 若**全部按空闲价**粗估 = ¥24.86；若**全部按高峰价**粗估 = ¥49.72；按时段拆分后实际 ¥41.06。说明「不拆时段直接拿 token × 单价」会有 ±20% 级偏差（今日 79% 成本在高峰，整体偏贵）。
- **跨时段边界的 run 整单按收束时刻计价**：如 11:55 开始、12:05 收束的 run 整单按空闲价（略低估），08:55 开始、09:05 收束的 run 整单按高峰价（略高估）。边界附近通常几分钟量级，属日更既有已知近似；今日无 14:00 后区间，主要边界是 12:00。
- 法定节假日未建模（今日非节假日，无影响；若跨节假日需手工传入 `--holidays`，否则会被高估 2 倍）。
- 官方单价的时点：取 2026-11-26 价目表；若官方调价会有同向漂移。**本费用为估算，不是官方账单**；DeepSeek 账户余额快照最近一次为 12-29 19:18（+08）¥763.95，今日尚无余额落盘可做余额差分校验。

### 2.3 小时分布（今日，全部为 deepseek-flash）

| 小时 (+08) | 时段 | run | 调用次数 | 输入 tok | 输出 tok | 费用 |
|---|---|---:|---:|---:|---:|---:|
| 00 | 空闲 | 14 | 69 | 8,667,012 | 47,657 | ¥0.648 |
| 01 | 空闲 | 4 | 72 | 27,847,390 | 63,392 | ¥1.335 |
| 05 | 空闲 | 2 | 33 | 1,903,668 | 33,081 | ¥0.231 |
| 06 | 空闲 | 2 | 19 | 1,445,085 | 17,027 | ¥0.124 |
| 07 | 空闲 | 26 | 227 | 23,214,725 | 175,926 | ¥1.670 |
| 08 | 空闲 | 12 | 265 | 48,806,723 | 197,721 | ¥2.846 |
| **09** | **高峰** | 30 | 247 | 41,873,891 | 236,513 | **¥6.410** |
| **10** | **高峰** | 20 | 462 | 163,252,378 | 416,849 | **¥13.257** |
| **11** | **高峰** | 23 | 416 | 132,869,736 | 428,080 | **¥12.737** |
| 12 | 空闲（仅 00–18 分） | 8 | 104 | 43,981,341 | 102,061 | ¥1.805 |
| **合计** | — | **141** | **1,914** | **493,861,949** | **1,718,307** | **¥41.064** |

> 02–04 时无 run（正常空闲，不是缺档）。10–11 两小时贡献 296.1M 输入（60% 今日输入）与 ¥25.99 费用（63% 今日费用）。

---

## 3. 分布与结构（今日）

### 3.1 按 Agent

| Agent | run | 调用次数 | 输入 tok | 输出 tok | 命中 tok | 未命中 tok | 费用 | 费用占比 | 峰/闲 run |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| `__creator__` | 34 | 1,360 | 456,605,671 | 1,252,561 | 449,490,560 | 7,115,111 | **¥35.315** | **86.0%** | 19 / 15 |
| `admin` | 78 | 256 | 17,489,871 | 191,370 | 17,014,272 | 475,599 | ¥2.210 | 5.4% | 35 / 43 |
| `news` | 19 | 231 | 15,179,188 | 203,665 | 14,906,112 | 273,076 | ¥2.212 | 5.4% | 11 / 8 |
| `quant` | 3 | 21 | 1,745,199 | 24,642 | 1,636,352 | 108,847 | ¥0.480 | 1.2% | 3 / 0 |
| `tester` | 3 | 9 | 709,914 | 12,796 | 579,840 | 130,074 | ¥0.386 | 0.9% | 3 / 0 |
| `neko` | 3 | 35 | 1,992,092 | 33,175 | 1,887,744 | 104,348 | ¥0.318 | 0.8% | 1 / 2 |
| `nana` | 1 | 2 | 140,014 | 98 | 70,784 | 69,230 | ¥0.142 | 0.3% | 1 / 0 |
| **合计** | **141** | **1,914** | **493,861,949** | **1,718,307** | **485,585,664** | **8,276,285** | **¥41.063** | 100% | 73 / 68 |

### 3.2 按任务类型（`origin`）

| origin | run | 调用次数 | 输入 tok | 输出 tok | 费用 | 费用占比 |
|---|---:|---:|---:|---:|---:|---:|
| `inbound`（用户/入站消息触发） | 84 | 1,523 | 461,185,138 | 1,322,092 | **¥34.175** | 83.2% |
| `archive`（归档整理轮） | 23 | 27 | 6,980,134 | 122,411 | ¥3.078 | 7.5% |
| `timer`（定时任务） | 19 | 277 | 17,970,753 | 205,976 | ¥2.571 | 6.3% |
| `dream`（做梦/记忆整理） | 7 | 52 | 3,003,816 | 51,264 | ¥0.718 | 1.7% |
| `direct`（用户直答） | 8 | 35 | 4,722,108 | 16,564 | ¥0.521 | 1.3% |
| **合计** | **141** | **1,914** | **493,861,949** | **1,718,307** | **¥41.063** | 100% |

### 3.3 会话与单 run Top

**费用最高的会话（Top 5）**：

| 会话键 | run | 调用次数 | 输入 tok | 费用 |
|---|---:|---:|---:|---:|
| `01a2c493-9e6a-763c-9c6b-fc7174fab4d3`（`__creator__`） | 17 | 879 | 356,663,483 | **¥27.738（67.5%）** |
| `01a2c42c-8595-7968-8679-2601dc2d2eb4`（`__creator__`） | 2 | 164 | 38,200,307 | ¥1.852 |
| `01a2c29d-6312-7107-ab22-fd733b36697e`（`__creator__`） | 3 | 85 | 30,241,111 | ¥1.644 |
| `news~news` | 19 | 231 | 15,179,188 | ¥2.212 |
| `01a224ab-f29e-760d-a35c-cccae9a87962`（`admin` QQ 入站） | 64 | 178 | 10,129,716 | ¥1.407 |

**最贵单 run（Top 8，全部为 `__creator__` inbound）**：

| 收束时刻 | Agent / origin | 步数 | 末步上下文 prompt | 输入 tok | 输出 tok | 费用 |
|---|---|---:|---:|---:|---:|---:|
| 10:00:11 | `__creator__` / inbound | 108 | 867,772 | 75,966,896 | 110,212 | **¥5.351** |
| 10:30:32 | `__creator__` / inbound | 195 | 549,998 | 57,022,836 | 170,567 | **¥4.409** |
| 11:51:52 | `__creator__` / inbound | 82 | 736,406 | 49,031,966 | 81,607 | ¥3.885 |
| 09:41:22 | `__creator__` / inbound | 83 | 505,285 | 27,345,350 | 64,050 | ¥2.479 |
| 11:31:49 | `__creator__` / inbound | 71 | 605,849 | 33,398,284 | 57,880 | ¥2.352 |
| 11:40:34 | `__creator__` / inbound | 75 | 449,399 | 20,696,208 | 99,707 | ¥2.308 |
| 11:59:42 | `__creator__` / inbound | 93 | 409,254 | 19,585,049 | 86,897 | ¥2.105 |
| 12:07:49 | `__creator__` / inbound | 76 | 631,783 | 41,394,926 | 65,760 | ¥1.569 |

> 读法：今日费用高度集中在 `__creator__` 的长上下文交互 run（单 run 输入 19–76M、上下文 409k–868k）+ 上午高峰价（09–12 点 ×2）。`admin` 有 78 run 但只有 17.5M 输入（多为短入站/归档），费用 5.4%。

---

## 4. 三日同口径对比

### 4.1 完整日/截至时点主表（仅 DeepSeek 渠道按量：`deepseek-flash`）

| 日期 | 星期 | 窗口 | run | 调用次数 | 输入 tok | 输出 tok | 命中 tok（命中率） | 未命中 tok | 费用 | 高峰/空闲 run | 高峰费用 / 空闲费用 |
|---|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 12-28 | 一 | 全天 | 99 | 1,057 | 187,900,528 | 909,032 | 182,722,304（97.24%） | 5,178,224 | **¥21.0114** | 43 / 56 | ¥17.0851 / ¥3.9262 |
| 12-29 | 二 | 全天 | 266 | 2,268 | 311,709,528 | 2,218,740 | 300,480,384（96.40%） | 11,229,144 | **¥32.5763** | 65 / 201 | ¥12.9252 / ¥19.6511 |
| **12-30** | **三** | **00:00–12:18** | **141** | **1,914** | **493,861,949** | **1,718,307** | **485,585,664（98.32%）** | **8,276,285** | **¥41.0635** | **73 / 68** | **¥32.4045 / ¥8.6590** |

### 4.2 同时段可比切片（00:00–12:18，去「半天 vs 全天」误读）

| 日期 | run | 调用次数 | 输入 tok | 输出 tok | 费用 |
|---|---:|---:|---:|---:|---:|
| 12-28 00:00–12:18 | 68 | 850 | 162,583,621 | 740,407 | ¥17.0966 |
| 12-29 00:00–12:18 | 112 | 886 | 181,130,669 | 859,927 | ¥14.0533 |
| **12-30 00:00–12:18** | **141** | **1,914** | **493,861,949** | **1,718,307** | **¥41.0635** |
| 今日 vs 昨日同时段 | +25.9% | +116.0% | +172.7% | +99.8% | **+192.2%** |
| 今日 vs 前日同时段 | +107.4% | +125.2% | +203.8% | +132.0% | **+140.2%** |

### 4.3 解读（给风栗评估「一天作业量」）

- **今日半日已明显放量**：12:18 时点输入 493.9M = 昨日全天 311.7M 的 **158%**、前日全天 187.9M 的 **263%**；费用 ¥41.06 = 昨日全天 ¥32.58 的 **126%**、前日全天 ¥21.01 的 **195%**；run 数 141 = 昨日全天 266 的 **53%**（run 少但单 run 重得多：今日均 3.50M 输入/run，昨日均 1.17M、前日均 1.90M）。
- **涨幅主因不是 run 变多，而是单 run 上下文与高峰占比**：今日 `__creator__` 长上下文交互多轮（会话 `01a2c493…` 17 run 输入 356.7M、占今日费用 67.5%），且 73/141 run（79% 费用）落在 09–12 高峰档；昨日虽 run 多（266），但高峰仅 65 run（40% 费用），且 201 run 在空闲档。
- **付费面扩大**：今日全平台输入 502.0M 里 deepseek 付费占 **98.4%**（glm-5.4 仅 5 run / 8.1M，走订阅 ¥0）；昨日全平台 1,011.3M 输入里 deepseek 只占 **30.8%**（glm-5.4 699.6M 订阅免费）；前日 deepseek 占 **61.3%**（glm 118.6M）。今天几乎全部作业都落到 DeepSeek 按量渠道，成本自然抬头。
- 不宜线性外推全天：今日 14:00–18:00 仍是高峰档、22:15 还有日更等定时任务；若下午沿用上午节奏，全天费用可能显著高于 ¥41（仅作风险提示，不是预测值）。

---

## 5. 方案评估：额度面板加 DeepSeek「日消耗」指标

### 5.1 现有额度面板数据从哪来（只读核查结论）

**调用链**：

1. 前端面板 `packages/ac-client-ui-quota/client/QuotaPanel.vue` → `quotaApi.ts` 的 `fetchQuota()` → RPC **`quota/check`**。
   - 移动端同一套行：`apps/ui/client/mobile-face.ts` 的 `MOBILE_FACE_ROWS` 包含 `ac-client-ui-quota`（降级装载），面板组件与 RPC 同源；改面板即同时覆盖移动端/WebUI。
2. 宿主 `packages/ac-host-webui/src/face-ops.ts` 的 `registerQuota`（L1569–1590）：
   - 从 `config.llmProviders` 枚举连接池条目 → 凭据走池侧信道 `POOL:<name>` → 调纯库 `ac-quota` 的 `checkQuota()`。
3. 纯库 `packages/ac-quota/src/`：
   - `adapters/deepseek.ts`：只调 `GET https://api.deepseek.com/user/balance`（`Authorization: Bearer <key>`），归一为 `QuotaDoc{ provider:'deepseek', kind:'balance', balances:[{currency, amount, granted, toppedUp}], windows:[], details:{isAvailable} }`。**文件头注释明写「无窗口、无用量接口（用量只能靠本地账本）」**。
   - `adapters/zhipu.ts` / `adapters/minimax.ts`：查订阅窗口（5h / 周 / 月工具），只返回百分比与重置时刻，也**没有日用量字段**。
   - `types.ts` 的 `QuotaDoc` 无日用量/费用字段；`QuotaPanel.vue` 对 `kind==='balance'` 只渲染余额金额（`docHeadline`），`levelOfDoc` 对余额类恒为 `ok`；`quotaApi.ts` L23 注释明确「余额类按日耗外推归后续」——日耗指标本就是已知待做项。
   - admin 笔记 `workspace/home/files/admin/memory/note/quota-provider-apis.md` §1（2026-12-22 实测）同样记录：DeepSeek `/user/balance` 只有 `is_available` + `balance_infos[]`（金额字符串），**无窗口、无用接口**。

**结论**：**供应商 API 不返回日用量字段**（DeepSeek 没有）；额度面板目前拿不到也展示不了日消耗。现有 `quota/check` 只适合余额/订阅窗口快照，不应指望它出日用量。

### 5.2 平台侧有没有现成的今日用量聚合

**有，且已在宿主侧可用**：

- `packages/ac-usage/src/index.ts`（`UsageService`）在宿主进程经 `packages/ac-host-rows/src/usage-row.ts` 装配：
  - 内存聚合维度：`byAgent` / `byModel` / `byDay` / `byDayModel` / `byDayHour` / `byConversation` / `byPair` / `byDayPair` / `bySelfSession` / `totals`。
  - 日/小时桶按展示时区切分，缺省 `DEFAULT_TZ = 'Asia/Shanghai'`（`ac-core-utils/src/time-keys.ts`）——与 +08:00 自然日口径一致。
  - 数据源 = `usage/*.jsonl` 回读 + 实时 `usage.report` 帧 + 宿主 boot 对账回填（`usage-row.ts` 的 `reconcileUsage`），与本次报告主源同源；也支持宿主未装配 usage 时的显式报错（`usage/tokens` throw「usage 服务未装配」）。
- `packages/ac-host-webui/src/face-ops.ts` 的 `registerUsage`（L427–450）已暴露 RPC **`usage/tokens`**，返回 `byAgent/byModel/byDay/byDayHour/byDayModel/byDayPair/byConversation/byPair/bySelfSession/totals`。
- 前端 `ac-client-ui-usage` 已在消费 `usage/tokens`，有按日/区间筛选（页面上已能看到今日 token 统计）。

**现成聚合缺什么**：

1. **没有费用**：`ac-usage` 只算 token / runs / steps / cache hit；DeepSeek 峰谷价与费用公式目前只存在于 admin 本地脚本 `workspace/home/files/admin/scripts/context-usage-analysis.py`（`PRICES`/`is_peak`/`cost()`；`fee-analysis.cjs` 调它出昨日费用），平台源码里没有定价常量或费用函数。
2. **没有渠道/模型 × 小时联合维度**：`byDayModel` 是日 × 模型（无小时，不能拆峰谷价）；`byDayHour` 是日 × 小时（无模型，会和 glm 混在一起）。要准确算「DeepSeek 付费模型今日费用（按峰谷拆）」需要 run 级或日×小时×模型联合聚合。
3. **没有 provider 字段**：usage 流水只存 `model`（不存 `provider`），DeepSeek 渠道只能按模型名精确约定识别：`deepseek-flash` / `deepseek-v4-pro`（全小写）计费；**`DeepSeek-Flash`（首字母大写）是 MiniMax go 订阅，必须排除**；不能 `lower()` 后一锅端。
4. **没有今日/昨日对比字段**：`byDay` 有每日数据，前端可自己取今天+昨天两条做差；但「昨日同时段」需要按小时截断（`byDayHour` 仅整小时桶，无法精确到分钟）。

### 5.3 落地结论与建议实现

**结论：能加。数据源用本地 usage 聚合，不用供应商 API，不需要新数据源。**

理由：DeepSeek API 无日用量字段（只余额）；本地 usage 流水有 run 级 token + 时间戳，能按峰谷价精确估算，且已与账本对账（今日 0 差）；平台已有内存聚合与 RPC 基础设施，新增的只是派生计算与展示。

**推荐分层（遵守插槽-插头、纯库/宿主/前端归位；不改动源码，仅方案）**：

| 层 | 文件（拟改） | 改动内容（拟） |
|---|---|---|
| 纯计算 | `packages/ac-usage/src/pricing.ts`（新增，纯函数零 cordis） | `DEEPSEEK_PRICES`（与日更脚本同口径：flash 空闲/高峰 hit 0.02/0.04、miss 1/2、out 4/8；v4-pro 0.15/0.30、4.5/9、13.5/27）；`isPeakCnyTime(ts)`（Asia/Shanghai 周一至周五 09–12、14–18，可传入节假日集合）；`isDeepSeekBilledModel(model)`（精确小写：`deepseek-flash` / `deepseek-v4-pro`，排除 `DeepSeek-Flash`）；`estimateRunCostCny(...)` / `format` 辅助。 |
| 聚合 | `packages/ac-usage/src/index.ts` | 增加 `byDayModelHour()`（新 Map `byDayModelHourMap`，在单源 `mergeIntoMaps` 里同时入桶：`${day}\|${hour}\|${model}`，回读/实时/补录同路径自动生效）；或直接新增查询方法 `dailyModelUsage(date)` 返回按渠道模型聚合并分峰/闲的摘要。`UsageDayModelHourAggregate extends UsageAggregate + {date, hour, model}`。**不改存储文件格式，不改 `LoopRunUsage`**。 |
| 宿主 RPC | `packages/ac-host-webui/src/face-ops.ts` | 新增轻量 RPC **`usage/quota-daily`**（与 `usage/tokens` 同文件、同样从 `ctx.get('usage')` 取，未装配时显式报错）：入参可选 `{date?: 'YYYY-MM-DD'}`，返回 `{ timezone:'Asia/Shanghai', generatedAt, today: DeepSeekDailySummary, yesterday: DeepSeekDailySummary }`；`DeepSeekDailySummary = { date, runs, steps, inputTokens, outputTokens, cacheHitTokens, cacheMissTokens, cacheHitRate, costCny, peakRuns, offPeakRuns, costPeakCny, costOffPeakCny }`。只算 `isDeepSeekBilledModel` 的模型。可选：另给 `yesterdaySamePeriod`（按 `byDayHour` 截到当前小时，整小时口径注明）。**不改 `ac-quota` 的 `QuotaDoc` 契约**（保持 provider API 快照语义；`list_models` 的 quota 块不受影响）。 |
| 前端数据面/视图 | `packages/ac-client-ui-quota/client/quotaApi.ts` | 新增 `QuotaDailySummary` 类型（镜像宿主返回）、`fetchQuotaDaily(rpc)`、格式化函数（`fmtCny`、`fmtTokens`、`fmtPctChange`）；视图模型：今日费用/token/run/命中和、昨日对比、峰谷拆分、超过阈值档位（可选）。RPC 失败展示 `—`/「日消耗读取失败」而非 0（沿用三态不把失败当零的原则）。 |
| 前端面板 | `packages/ac-client-ui-quota/client/QuotaPanel.vue` | 对 `doc.kind==='balance'`（当前即 DeepSeek）在余额读数下增加日消耗区块，例如：`今日消耗 ¥41.06 · 141 run · 495.6M tok（命中 98.3%）` / 副行 `峰 ¥32.40 · 闲 ¥8.66 · 昨日全天 ¥32.58（今日/昨日）`；`load()` 并行拉 `fetchQuota` 与 `fetchQuotaDaily`，日消耗失败不阻塞余额显示。移动端/WebUI 同组件自动生效（`MOBILE_FACE_ROWS` 已含 `ac-client-ui-quota`）。 |
| 测试 | `packages/ac-usage/tests/usage.test.ts`（聚合+定价+大小写模型过滤/节假日/跨边界）；`packages/ac-host-webui/tests/face-quota.test.ts` 或新 `face-usage-daily.test.ts`（RPC 形状/usage 未装配报错/对账）；`packages/ac-client-ui-quota/tests/quota-api.test.ts` + `quota-panel.test.ts`（视图模型/失败态/summary 渲染） | 逐项覆盖。 |
| 构建/生效 | 改了 `ac-client-ui-quota/client/*` → **`pnpm --filter ac-ui-app build:channel` + `pnpm webui:build` 必须成对跑**，再 `restart_host`（通道 rev 清单需宿主重扫）；改了宿主侧 `ac-usage` / `ac-host-webui` → `restart_host`；按技能验证阶梯补 `pnpm typecheck && pnpm test:unit && pnpm check:deps` + 全量 `pnpm test`（触及行集/装配链）+ 定向 lint。 | 发版冻结解除后执行。 |

**展示什么（建议最小可用集）**：

1. **今日**：消耗金额（¥）、run 数、模型调用次数（steps）、输入/输出 token、缓存命中率；可选峰/闲占比。
2. **对比**：昨日全天同口径（标明「昨日全天」）；若要「环比昨日同时段」，需明确按 `byDayHour` 整小时截断的近似口径（例如「昨日 00:00–12:00」），不要假装分钟级精确。
3. **可撑天数**（可选第二阶段）：余额 ÷ 近 7 日日均消耗（`byDay` 已有 7 日数据，可用 `ctx.usage.byDay()` 算；与 admin 巡检脚本 `deepseek-balance-check.cjs` 的 `burnAvgPerDay` 同口径）。这一项能顺带把余额类 `levelOfDoc` 恒 ok 的短板补上（warn ≤5 天 / crit ≤2 天，参照 admin 判据），但涉及阈值口径需你拍板。

**可选增强（不阻塞首版）**：

- 在 `usage` 流水行与 `UsageReportPayload` 里补 `provider` 字段（来源 `run-end` 已带 provider 的新行），把渠道归属从「模型名大小写约定」升级为显式字段；这是存储/契约面变更，建议单独 CR、保持旧行兼容（旧行回落模型名判据）。
- 若未来要同时给 zhipu/minimax 展示「今日消耗」，可复用同一 `usage/quota-daily` 扩展为按 model 返回（它们是订阅、费用记 0，展示 token 量即可）。

### 5.4 与已知额度面板显示 bug 排查的关系

- 已知另有会话只读排查移动端额度面板显示疑点（zai/minimax 5h 都显示 100%、addon 周额度已用尽等）。**本报告不重复诊断该 bug，也不改 `zhipu.ts`/`minimax.ts`/窗口判读逻辑**。
- 本方案只在 DeepSeek `kind==='balance'` 分支追加本地日消耗区块，逻辑上与订阅窗口无关；但 `QuotaPanel.vue` / `quotaApi.ts` 是该排查的同文件，**若那边最后需要改同一文件，应合并或串行，避免并发改同一前端行**。可以先落宿主侧（`ac-usage` + `ac-host-webui`，与 bug 排查零文件重叠）。

### 5.5 0.9.0 发版冻结影响与排期建议

- 仓库当前 `package.json` 版本 **0.9.0**，`reports/release-0.9.0-checklist.md` 记录「代码侧 0.9.0 已可发，剩 push main + tag v0.9.0 等用户动作」。**冻结期内不改任何源码**，本报告合规（仅新增本报告文件）。
- 本需求若要落地：
  - 必须改宿主侧（`ac-usage` / `ac-host-webui`）→ 装载代码不热更新，**需 `restart_host`**；
  - 改前端行（`ac-client-ui-quota/client/*`）→ 必须 **`build:channel` + `webui:build` 成对构建 + `restart_host`**；
  - 会触及宿主行 / 装配链与前端通道产物，**不适合塞进已定版的 0.9.0**（增加发版前重跑全量测试 + 重启验证风险，且当前 0.9.0 已全绿待发）。
- **排期建议**：v0.9.0 tag/push 完成、解冻后立 CR（估计 1 人日：纯定价+聚合+RPC+单测 0.5d，面板+双构建+验证 0.5d），随 **0.9.1 / 下一个小版本**发布；若想更早看到消耗，短期可先由 admin 在现有日更/费用面里加「今日 so far」输出（不改平台源码；属于运营脚本，不阻塞发版）。与移动端额度显示 bug 排查：宿主侧先做，前端面板改动排在其收口后/合并做。

---

## 6. 附录：对账记录与未做的事

### 6.1 本次只读核查覆盖的文件

- 数据：`workspace/home/usage/usage-*.jsonl`（69 个文件，全量扫窗）；`workspace/home/agents/*/sessions/*/messages.jsonl` + `archive/history_*.gz`（4,692 个文件，含重定向会话 `meta/session-redirects.json` 1 个）；`workspace/home/files/admin/memory/usage-ledger.jsonl`（36 天存量，尾部 12-28 对账）；`workspace/home/files/admin/memory/quota/deepseek-balance-{history.jsonl,state.json}`（最近余额快照 2026-12-29T11:18:55Z ¥763.95，仅参考）。
- 代码（只读）：`packages/ac-quota/src/{types.ts,index.ts,adapters/deepseek.ts,adapters/zhipu.ts,adapters/minimax.ts}`；`packages/ac-host-webui/src/face-ops.ts`（`registerQuota` / `registerUsage`）；`packages/ac-usage/src/index.ts`；`packages/ac-host-rows/src/usage-row.ts`；`packages/ac-client-ui-quota/client/{QuotaPanel.vue,quotaApi.ts,QuotaPanelHost.vue}`；`packages/ac-client-ui-quota/src/index.ts`；`apps/ui/client/mobile-face.ts`；`packages/ac-core-utils/src/time-keys.ts`；`workspace/home/files/admin/memory/note/quota-provider-apis.md`；`workspace/home/files/admin/scripts/context-usage-analysis.py`、`fee-analysis.cjs`；`reports/release-0.9.0-checklist.md`。
- 凭据：未读取/未输出任何 API key；仅确认额度适配器通过池侧信道取凭据。

### 6.2 对账摘要

| 项 | 结果 |
|---|---|
| 今日 usage vs 会话 run-end（deepseek） | 141 run / 493,861,949 pacc / 1,718,307 output / 485,585,664 hit / 8,276,285 miss / 1,914 steps **完全一致** |
| 今日 usage 行数 | 146 行 = deepseek 141 + glm-5.4 5；无重复 `(agent,runId)`；无缺失 |
| 12-28 重算 vs 日更台账 | 总 165 run / 306,452,505 输入 / ¥21.0114 完全一致；其中 deepseek 99 run / 187,900,528 / ¥21.0114（台账 run 165 与 usage 169 差 4 条零 token error 行，token/费用为 0 不影响） |
| 12-29 重算 vs 会话 run-end（deepseek） | 266 run / 311,709,528 pacc 完全一致 |
| usage 文件集缺档 | 缺 UTC 2026-11-06（1 天，历史，不在三日窗） |
| 日更台账缺档 | 缺 2026-12-27（已知暂停未分析）；12-29/12-30 未到 19:15 日更时刻（本报告直读 usage 补算，未当 0） |

### 6.3 本任务明确没做的事

- 未修改任何源码、未提交、未运行生成器/构建/测试，未重启任何进程；除本报告 `reports/deepseek-daily-usage.md` 外未新建/修改任何文件。
- 未重复排查移动端额度面板显示 bug（zai/minimax 5h=100%、addon 周额度耗尽等疑点），仅确认本方案与它无逻辑冲突并建议同文件改动串行/合并。
- 未用供应商余额接口做今日账单校验（最近余额快照停在 12-29；且余额接口无日用量）。
