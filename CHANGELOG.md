# Changelog

All notable changes to AgentChat are documented in this file.

---

## [Unreleased]

## [0.9.0] - 2026-12-31

### 0.9.0 批次摘要（0.8.16 之后，cr-1980..cr-2238）
- **移动端远程链路**：R1 版本化 ShellBridge 契约与事件化壳桥（cr-2146）· R2 HTTPS 清单 + 应用内 Range 续传下载 + sha256 校验安装（cr-2147）· R4 通知原生直通（cr-2148）· R8 多宿主注册表 + 原生宿主切换（cr-2154/2157）· R5 ac-wire-mux 分层与 MuxServer 逻辑流（cr-2152/2158）· R6 分片/Range/流式/取消与上传进度（cr-2153/2159）· R7 FollowGuard 不变量与 resync（cr-2151）· R9 原生按宿主状态与前端消费面（cr-2155/2160）· S1 设备审计/30 天不活跃/登录提醒/只读会话模式（cr-2150/2156/2161）· 真机 16KB ELF 对齐修复（cr-2190）与真机验证轮实录（cr-2191）。
- **移动端「面」**：F1 壳侧按端过滤 wire 行（cr-2195）· F2 面判定单源 + 降级行面感知 + 「更多」面开关（cr-2201）· 任务 dock 展开态返回键（cr-2192）· 窄屏 Agent 列表重进空白页修复（cr-2199）· 窄屏会话列表点「新增」无导航修复（cr-2203）。
- **用户日程域**：P0/P1 数据面 + 调度门 + 通知攒批 + WebUI 月历/日视图（cr-2142/2144/2165/2166/2167）。
- **入向/记忆/平台**：QQ 通道图片能力（cr-2145）· 入向通道设置面与判定职位收敛（cr-2168/2169）· 记忆 v3 四型选型 + 问题链 + dream（cr-2172）· 内部告警通道（cr-1984/2015）· 前缀快照/压缩步级出清（cr-2006/2041）· 宿主级连接并发仲裁（cr-2009）。
- **对话与 WebUI**：会话搜索增强——扩展/清空钮 + 居中弹层全文搜索（cr-2200）· 正文图片点击预览 + 弹层查看器（cr-2171）· 正文裸相对图片重写（cr-2170）· IM 视图 ask 作答透传（cr-2194）· 注入卡/链栏/步骤懒加载修复（cr-2176/2184/2186/2188）· 声明式延迟面（cr-2182/2183）· 系统提示去重与 SDK 投影签名折叠（cr-2180/2181）· fs-tools 图片指引与 ENV_WORKDIR 环境变量路径收敛（cr-2196/2197/2198）· todo 工具条目键名 / 状态别名执行层容错（cr-2230）。
- **发版前修复批（12-30/31）**：智谱端点流式工具调用 tool_stream 方言（cr-2229）· QQ 终稿补发自动重试 + 入向表情结构化与 WebUI emoji 渲染（cr-2215/2217）· ledger 注入卡链路——零时刻注入行锚定 / 运行态计时锚 / 直播卡按锚保留 / 落盘确证投影 context/journaled（cr-2214/2216/2221/2222/2223/2224/2225/2226）· 告警通道分级 / 聚合 / 路由方案 B 两步（cr-2227/2228）· 会话删除级联补清 meta 残留 + 会话 GC（cr-2231/2232）· 额度面板打磨 + DeepSeek 日消耗面板（cr-2218/2219）。
- **测试与发版卫生**：boot.test 沙箱数据根按进程隔离 + 宿主锚 env 渗漏防线（cr-2202）· 发版预检卫生批——锁同步 / e2e-bundle 载荷 / 测试时序 / headful 遮挡后台化（cr-2205/2206/2207/2209）· 塔机 Linux 预检机 + 56 个 Linux 专属测试失败根修（cr-2210/2211）· 发版阻塞排查与 adt npm 切换准备（cr-2213）· 发版口径 B（fix/0.9.1-batch 并入 0.9.0）+ 移动端 m0.2.0 随发 + abap-adt 引擎切 npm 0.13.0（cr-2234/2238）· 预检满载时序假红批 / cr-2232 遗留 typecheck 修正（cr-2235/2236/2237）。

### Fixed（Linux / macOS 数据根路径过长时 ipc socket 无法监听——超 sockaddr_un 上限回落 tmpdir 短哈希目录，cr-2241）
- ipc（`ac-envelope-core` `socketPathFor`）：<dataRoot>/ipc/<agentId>.sock 规范路径字节长 ≥ 104（Linux 108 / macOS 104 取最严）时 listen 报 EINVAL（宿主 / 邮局起不来；GitHub runner 深 checkout 路径 + 测试沙箱即撞限，v0.9.0 首轮 publish CI 19 个 e2e 文件全红）→ 回落 <tmpdir>/ac-ipc-<uid>-<sha1(<dataRoot>/ipc)[0:12]>/<agentId>.sock，listen / connect 同函数同参同地址，回落目录 0700；Windows named pipe 形态不变。
- 构建与 CI：根 `build:frontend` 配对 `build:channel`（CI「构建前端」此前只建主包，通道产物漂移门必红，cr-2244）；desktop.yml 打包步改 `node node_modules/electron-builder/cli.js` 直调（npx 在 windows 腿经 PATH 命中 pnpm sh 垫片时 cli.js 解析到仓库根 MODULE_NOT_FOUND），失败改 `cmd || rc=$?` 形态让诊断块在 `bash -e` 下真能跑（cr-2242）；mobile m0.2.0 HTTPS 信任锚 `downloads/mobile/manifest.json` 入库（cr-2243）。

### Changed（ac-sap-adt 引擎改走 npm `@nefevcore/abap-adt-core@^0.13.0`——工具面对齐发布版，cr-2234 / cr-2238）
- 依赖：pnpm-workspace `overrides` 三条 `file:dist-tarballs/*.tgz` 退役（.gitignore 拦的本地制品让干净检出 / CI `install --frozen-lockfile` 必红——cr-2213 查明的发版阻塞），`ac-sap-adt` core 依赖 → `^0.13.0`，`minimumReleaseAgeExclude` 补三件套；adt 仓 v0.13.0 经 publish.yml OIDC 发布（protocol → mock → core → dsh-plugin）后锁文件重生成。
- 工具面（引擎发布版 1558148..v0.13.0 两轮整并，数量仍 37 = 33 专用 + 4 fs_ops 门面）：新增 `adt_call` / `adt_keyword_doc`；`adt_dumps` / `adt_gateway_errors` → `adt_log_read`（+trace / sqlm 源）；`adt_transport_diff` → `adt_transports{diff:true}`；`adt_element_info` / `adt_format` → `adt_object_read{part}`；`adt_system_info` +compatibility、`adt_object_types` +classificationTypes / BDEF / RAP 面。保留字表 `BUILTIN_TOOL_NAMES` 按发布版精确对齐（陈旧 3 项退役、新增 3 项补入——reserved-consistency 单向对账）；`apps/catalog/tool-catalog.json` 重生成（93 工具 / 30 事件 / 13 声明）；`ac-sap-adt` 测试改为承载工具在场 + 退役名不再注册。
- 移动端独立版本线 `mobile/app` 0.1.0 → 0.2.0（m0.2.0，versionCode 派生 2000）随本版发布；HTTPS 信任锚 `downloads/mobile/manifest.json` 待 m0.2.0 出包后部署。

### Added（会话 GC——按最近活动自动清理超龄用户会话，ac-gc 收集器、缺省关闭，cr-2232）
- 需求与缺省：会话是第一层真值，清不清历史是用户的决定——`settings.sessionGc.enabled` 缺省 **false**（单测锁），`maxIdleDays` 缺省 90（宽于快照 GC 的 30：会话比快照贵，宁可多留）；已归档会话同样清理（归档 = 软删，用户已表达不要它出现在列表）；不新增 RPC / 面板（dryRun 报告形态 `removed / bytes / kept / scanned` 已就位，预览面板另立 CR）。
- 落位：收集器住宿主 singles 行、注册进 ac-gc 底座（cr-2122：回收判据归产物的主人，底座只管调度 / dryRun / 报告 / 错误隔离；ac-gc 反向依赖 ac-host-rows 会成环，故不由底座内置）；可选依赖走 `ctx.inject(['gc'], …)` 作用域 fiber——gc 行缺席 singles 行照常激活（回收 fail-soft）、gc 后到自动补挂、摘除即撤登记（不写进 `inject: []`，硬依赖会让摘 gc 行拖死整个会话清单）。删除 = `singles/delete` 同一路径（`dropConversationSidecars(ledgerDirs)` 级联 + 逐会话 `removed` 广播 + 注册表摘条一轮批写一次）；附件随之成孤儿交媒体收集器按引用回收，指向已删会话的定时任务由 timers 行 `conversationAlive` 按「会话消亡」跳过；不碰 usage 流水（与手动删除同口径，cr-2231 对账口径同样适用）。
- 判据：超龄 = 最近活动（视图 `lastActivity` → `updatedAt` 回落，无视图取账本摘要）距今 > `maxIdleDays` 天，闭边界不删、活动时刻判不出 = 保留；范围 = 清单注册表内用户会话（origin 缺席 / `user`，含已归档与空会话），任务会话 / 判定会话 / 群成员流 / 对桶 / `sub_*` 各有机制生命周期不在此列；两道判——驻留视图粗筛（零盘读）→ 候选 `buildEntry` 回源重算复核（视图可能 stale），复核仍超龄才删；盘上已消失的候选只摘注册表条目（不计 removed、不广播）。
- 配套与测试：`ac-host-rows/src/session-gc.ts` 纯判定面（`SESSION_GC_DEFAULTS` / `sessionGcSettingsOf` / `sessionGcDue` / `SESSION_GC_COLLECTOR`），`singles-row.ts` `settingsUnit` 小助手（gcSnapshots 与会话收集器共用配置读面）；设置声明新节 `sessions`「会话」（order 12）+ 组 `sessionGc`，row-catalog 重生成（22 组 / 13 节）；文档 data-gc §2.5 / data-root-layers / host-shell-row-manifest。测试：session-gc 3 + singles-row 新 describe 8（在册 / 缺省关闭 / 级联 + 广播 + 重启不复活 / 任务与判定会话豁免 / dryRun / 回源复核 / 边界与非法形状）+ 真 cordis wiring 2（gc 后到补挂 / 摘除撤登记 / 无 gc 行照常激活）+ e2e-host-web 16；全量 `pnpm test` 两轮各 6948/6949——首轮唯一红是 `config/schema` 节清单锁（新节在 order 12 头位，已补进期望），复跑唯一红 `ac-ledger/tests/cr1437-resolve.test.ts` 为存量抖动（重定向表缓存按 mtimeMs 判新鲜，同 worker 相邻用例同毫秒覆写即命中陈旧表；单跑两遍绿），另议不在此修。

### Fixed（会话删除级联补清 meta 域残留——conv-settings 全键 + 前缀快照，副本身份清单单源，cr-2231）
- 现场（12-29 对账，admin 日报）：账本 479 行 vs usage 490 行，+1 行来自 `__creator__` 一个 interrupted run 的会话被用户在 WebUI 硬删——磁盘上只剩 `meta/conv-settings/<id>.json`（mtime 恰为删除时刻：`singles/delete` 里 `conv().set(id, {model:null})` 只删 model 键、其余键留着）与 `meta/prefix-snapshots/<id>.json`（41 KB，删除路径根本不碰）；账本从 `messages.jsonl` run-end 行读不到已删会话 ⟹ 幻影差（usage 流水宿主侧独立写，不受删除影响）。
- 根因：「一个会话键在 `agents/*/sessions/<key>/` 账本之外还有哪些按会话键寻址的副本身份」没有单源清单——`singles/delete` / agent 删除级联 `cleanupAgentTraces` / `group/delete|leave` 三条路径各抄一份，新增的 meta 域（conv-settings 的非 model 键、singles 前缀快照）没有登记口，漏项即永久残留。
- 修法：`ac-conv-settings`（owning 包）新增纯模块 `src/paths.ts`——落点词汇（新位 `meta/conv-settings/`、兼容窗旧位 `<root>/conv-settings/`）+ `assertConversationId` + `dropConvSettings(root, id)`（全键清除 = 两落点一并删，幂等；只做路径安全校验），服务 `set()` 全空分支改走它并源；`ac-host-rows` 新增 `src/conversation-cascade.ts` = 副本身份清单单源 `dropConversationSidecars(dataRoot, cid, store, {ledgerDirs})`——账本目录（含 journal-only 孤儿域）/ `meta/sessions` 登记 / conv-settings 两落点 / 前缀快照 / 未读计数 / 工具文件快照，返回 `{dirs, metaFile, snapshots}` 供回执统计；三条删除路径改走它（`singles/delete` 不再依赖 convSettings 服务在场——测试桩 `ctx.get` 恒 undefined 正是漏测原因；`cleanupAgentTraces` 每会话键补清 conv-settings + 前缀快照；`group/delete` 群键 gid 补清 conv-settings（此前不碰）、成员流键 `gid~m` 同清单，`group/leave` 同形）；`package.json` 补声明 `ac-conv-settings`（index.ts 早已 import，此前靠 hoisting），pnpm-lock 的 importer 段随后续提交同步（声明依赖漏锁与 cr-2205 同款，frozen-lockfile 必红）。
- 裁决与测试：conv-settings 删除走 owning 包导出的纯 fs 函数而非服务句柄（agent 级联是零 cordis 纯库；服务无内存缓存，文件删除 ≡ `set()` 全空；已删会话无人订阅 `conv-settings/updated`）；`dropConvSettings` 不拒空白键（删除面唯一硬约束是路径遍历，服务读写面保持原词法）；历史存量孤儿不在本 CR 内清除（数据根删除不可逆，另行裁决）。测试：ac-conv-settings 10（两落点 / 幂等 / 遍历 fail-loud）、singles-row 59（delete 后新旧两位 + 前缀快照 + 他人会话不动）、agent-cascade 4、groups-row 7（delete 清群键 / 成员流键 conv-settings）、e2e-host-web 16（含 delete 后 conv-settings 文件不在场）、ac-file-snapshots 52 ✓；typecheck / check:deps ✓（R3 新增违例已消）。

### Changed（todo 工具条目键名 / 状态别名执行层容错——write 回传 adjusted 供模型自纠，cr-2230）
- 现场（用户 2026-12-31）：某 Agent 调 todo 时把条目正文写成 `title`（schema 是 `content`）被拒，自述「The todo schema uses content not title. Let me fix.」——白费一轮往返 + 一次重推理。
- 调研（9 家 harness：Claude Code 新旧 / OpenAI Codex / Gemini CLI / OpenCode / Kilo Code / Qwen Code / Cursor / Copilot CLI / Goose）：本仓 `{ content, status: 四态 }` + 整表替换已是多数派（与 OpenCode 逐字一致），`title` 不是任何专用工具的条目键——schema 不动；真正该对齐的是容错（Claude Code 官方文档明说执行前修复相近键名）。
- 改动：`ac-todo` 新增 `CONTENT_ALIASES`（content / title / description / step / text / subject / task，规范键优先、首见非空者胜）、`STATUS_ALIASES`（done→completed、deleted / canceled→cancelled、in-progress / inProgress→in_progress）、`normalizeItem(raw, i, adjusted)`（字符串条目 → content）；`TodosService.write` 返回 `{ items, adjusted }`，工具 write 分支仅在归一发生时附 `output.adjusted`（规范调用输出字节不变）；工具 description / 参数 schema 未改，持久形态恒为规范 `{ content, status }`，无迁移。
- 裁决与测试：执行层容错而非改名（`content` 是业界多数派，改 `title` 反而脱离主流）；回显 adjusted 而非静默修复（工具结果是模型的读通道，一行 `todos[i].title→content` 让模型下轮自纠，且只在发生时出现）；`deleted` → `cancelled`（整表替换下「删除」= 省略该条，显式 deleted 最接近的是 cancelled）；不引入 id / priority / activeForm（UI 专属 / YAGNI，额外键已被忽略不拒）、不加 `blocked` 状态、不加「单 in_progress」指引（与 cr-958 允许多项并行相悖）。测试：ac-todo 23/23（原 17 + 新 6：正文别名 / 状态别名 / 规范键优先与空白回落 / 多别名声明序 / 字符串条目 / 别名全缺·非对象·blocked 仍拒）；eslint 0 错；typecheck / check:deps ✓；全量 `test:unit` 749 文件 / 6763 用例全绿。

### Fixed（智谱端点流式工具调用加 tool_stream 方言——大参数生成期零 data 事件撞 180s 无进展超时，cr-2229）
- 现场（`zai-coding-cn` / glm-5.4，2026-12-31）：两次 run 在准备「写 ~1450 行文件」时以 `LLM 响应超时（180s 无进展：建连、响应头或流式数据）` 收束——中止步只有 `step/reasoning` 行、没有 `step/tool-call` 行（ac-ledger 对步内每个 toolCall 都落行）⟹ abort 前连 tool_calls 的 id / name 启动帧都没收到；计时器按每条 data 事件刷新而同流 reasoning 此前正常到达 ⟹ 不是解析器吞帧，是上游零 data 事件。
- 根因：智谱网关缺省把 tool_calls 参数整段缓冲（含 JSON 校验）后一次性下发，流式需显式 `tool_stream: true`（官方「工具流式输出」文档 + GLM-5.4 迁移指南示例同带 `stream=True, tool_stream=True`；GLM 工具调用原生是 `<tool_call>…` 标记文本，OpenAI 风格增量由网关解析翻译，逐片与否是网关实现选择）；会话内实测 ~70–87 tok/s，1450 行 ≈ 15–20k token → 参数生成期 180–285s 静默 → 必撞协议层 180s 无进展超时（`ac-openai-completions` DEFAULT_TIMEOUT_MS）。
- 修法（`ac-openai-completions`）：`toolStreamDialect(baseUrl)` 按官方域（bigmodel.cn / zhipuai.cn）判定（与 thinkingWireForm 同源，连接级事实）；`stream().buildBody` completions 分支 + 请求带 tools + 调用方未显式给 → 注入 `tool_stream: true`（spread 序让 bodyParams 后置胜出）；400 处置链改为 ① max_tokens 改名 → ② tool_stream 摘键重试（文案含 tool_stream 才触发）→ ③ 媒体降级（继承 ② 的摘键状态）。裁决：厂商方言归适配器 URL 门控、不做 pool 配置项（代理 / 本地栈是否认此键未知 → 只认官方域 + 400 回退兜底）；responses 分支不注入；不改无进展超时语义。
- 验证：定向 ac-openai-completions 7 文件 83/83（注入 / 无 tools 不注入 / 显式值不覆盖 / 非智谱域零影响 / 400 摘键重试 / 无关 400 不重试）；全量 `test:unit` 749 文件 / 6757 用例全绿。运行时实证：探针（300 行工具调用、tool_stream=on）HTTP 200、末片 reasoning 后 0.078s 到 `tool_header`、3,328 个 `tool_args` 分片 → 网关接受且生效（排除 400 回退路径）；agent 路径端到端单次 write 73,131 字节 / 29,560 token / 工具调用阶段 ≈ 387s 远超 180s 看门狗未触发 ⟹ 参数逐片到达坐实。其他供应商账本核查（3,247 会话 / 18,115 个带 reasoning 的工具调用步）：DeepSeek / MiniMax 参数流式时长随大小线性，无需改动。已知边界：另见一次 reasoning 中途被截 + 140s 零 data 后服务端终止（finish_reason=error）——不是参数缓冲，是服务端生成中途掉线，仅一次、未复现，待观察；400 回退路径纯库无日志，可观测性另议。

### Added（告警通道方案 B 第二步——timer-health 旁路源并入告警账 + 统计投影与只读 RPC + 进程监控页只读告警面板，cr-2228）
- 范围：只推告警通道线（第一步 cr-2227），不动 WebUI 信息架构重设计（待拍板）。
- timer-health 并入告警账（同一套 origin / severity / policy）：`AlertKind` 增 `'timer-health'`（定时面断档）；`signalOfTimerHealth({issues, keys, windowHours})` → origin platform / sig `TIMER_GAP` / subject timer，detail 带条数 + 前 5 条目摘要；`baseExitOf` 对 timer-health 裁 silent / info（只入账，不叫判定、不推运营者）；`service.timerHealth(input)`（issues≤0 / disabled 不记）与 `timerHealthHealthy()`（自检通过健康复位开卷）；`timer-health-check` 增 `onIssue` / `onHealthy` 回调（fail-soft），boot 经 `ctx.get('alerts', false)` 软取——行缺席只写系统事件不悬空；原全局系统事件 `kind='timer-health'` 保留（各 Agent「系统状态」注入不变）。
- 统计投影 + RPC + WebUI：新纯函数 `buildAlertStats(rows, now)` → totals（事件计数 + 闭卷缘由）/ open（同 alertId 末行胜出折叠：by_severity / by_origin / by_kind / by_provider / items≤20）/ last_24h / last_7d / daily（最近 7 个本地日历日桶，新→旧）；`stats()` 从全量账行现算，构造与每次 append 后刷新派生文件 `meta/alerts-stats.json`（fail-soft；账本仍是唯一事实，可随时重建）；宿主只读 RPC `monitor/alerts`（行缺席或异常 → `{available:false}`）；进程监控页在进程表 / 挂载服务之后、最近系统事件之前插「内部告警」只读小节（开卷表 + 开卷与近 24h 摘要 + 近 7 日报），随 2s 轮询拉取、失败只降级该小节；只读，闭卷 / 静默仍走判定者 `resolve_alert` 门控。
- 口径与测试：`alerts.jsonl` 保持 append-only **不做轮转**；「日报」= 7 个日历日桶，不做定时推送（定时运营者摘要属 C 档）；global-config 节与 routes 描述补 timer-health 与统计投影说明，row-catalog 重生成；alert-channel.md §2.4 / §2.5 / 映射表 / 验证段。测试：ac-alerts classify（signalOfTimerHealth）/ service（timer-health 入账 / 健康复位 / 开关 + 统计投影与文件）/ 新 stats.test（折叠 / 窗口 / 日报桶）、ac-host-webui monitor-face 三态、ac-client-ui-monitor monitor-api（fetchMonitorAlerts / topCounts / fmtCounts / 词表）；定向 ac-alerts + ac-client-ui-monitor + monitor-face + timer-health-check + e2e-host-alerts 10 文件 / 89 用例全绿；`test:unit` 全绿；typecheck / check:deps / 定向 eslint / webui:typecheck ✓。

### Changed（系统告警通道分级 / 聚合 / 路由改造——方案 B：origin/sig 分类 + 30min 聚合卷 + 四出口，cr-2227）
- 现场（2026-12-31）：同一会话在 `zai-coding-cn` 两次 ETIMEDOUT 各开一卷、各叫醒判定会话（~70K 上下文各 +~5K token）、各发一条重复运营者 QQ；全量账 89 行里 raised 37（run-error 30，多为瞬时网络 / 超时 / 流错误），judge 闭卷 22 条几乎全秒关「瞬时故障」——此前只有「raised → 叫判定 / 推运营者」一档。
- 契约与分类（`ac-alerts`）：`AlertOrigin`（account / upstream / platform）/ `AlertSeverity` / `AlertExit` 四出口（silent / judge-digest / operator / escalate）；`AlertRecord` 增 origin / sig / severity / occurrences[] / convs[]，event 增 `reopened`，reason 增 `quiet`；`AlertsConfig` 增 `rules` / `providerOverrides`，`routes` 改显式按类覆盖（旧值 judge→judge-digest / notify-only→silent 归一）。`classify.ts`：run/settled 文案 → origin + sig（QUOTA / AUTH=account；429 / 5xx / 超时 / 流中止 / 瞬时网络码=upstream；4xx 配置错 / 路由错 / 未知=platform；监护事件 HEARTBEAT_LOST / SHELL_EXIT / CIRCUIT_BROKEN），`healthyForAlert` 按 provider 健康；`ac-error-core` 新增 `transientNetworkCodeOfText`（与 `isTransientNetworkError` 同一份 TRANSIENT_NETWORK_CODES 单源）。
- 策略与服务：`policy.ts`（新）安静窗 / reopen 窗 / upstream 阈值档（digest 3 / escalate 10；provider silentTransient 恒 0）/ 非 upstream 基础出口与 severity / occurrences·convs 追加器（上限 8 / 16）；`DEFAULT_RULES`（upstreamWindowMs 30m、digestThreshold 3、escalateThreshold 10、platformQuietMs 10m、reopenWindowMs 30m）+ `DEFAULT_PROVIDER_OVERRIDES`（`zai-coding-cn: { silentTransient: true }`——常态噪声全程 silent，显式 false 可关）；`backoff.ts` 聚合键 `upstream|provider|sig`（其余 kind|subject）、raised / repeat / escalated / reopened 状态机、闭卷记忆 + reopen 同 id、reopened 缺省抑制通知（跨阈值才再处置）；`service.ts` 安静窗周期扫描（30s unref）+ 惰性扫描、`gateExit` 四出口截流（判定不可用 / judgeDegraded / maxPerHour → silent）、摘要判定信（severity / origin / sig、累计 / 影响会话、最近 5 条时间线、出口指令；judge-digest 指示静默闭卷不推运营者、无需 read_conversation）、状态迁移日志 `[alerts] <event>`、degraded → silent。
- 配套与测试：判定提示 system 分支补 judge-digest 默认静默闭卷（operator / escalate 才 send_reply / dispatch_task）；`ac-shell-rows` `system-status` `alertsOpen` 增 by_severity / by_origin / recent_24h 与条目 severity / origin / sig / route / convs；global-config 面板字段 + row-catalog 重生成；设计档 `docs/design/platform/alert-channel.md` 更新为方案 B 规格。测试：ac-alerts classify / backoff / service 重写扩充（含同源两次 → 一卷 count=2 零判定信用例）、e2e-host-alerts 更新（upstream 瞬时 silent / 402 operator / 壳崩溃 judge-digest / 无 system 通道退化）；typecheck / check:deps（基线 149 项无新增）/ 定向 eslint / `test:unit` 全绿。C 档剩余：`alerts.jsonl` 轮转、定时运营者摘要。

### Fixed（注入卡链路：孤儿卡漂尾 → 直播卡闪没回归 → 落盘确证投影 context/journaled 取代 500ms 定时重拉——帧先于落盘的结构修，cr-2221 / cr-2222 / cr-2223 / cr-2224 / cr-2225 / cr-2226）
- 现场（判定会话 2026-12-30，cr-2221）：回复之后挂着 6 张「时间信息 / 系统状态变化 / 技能目录 / 长期记忆增量注入」卡，刷新不消失。诊断：持久化投影本身是对的，但账本有 6 条「run 没有任何承载行」的注入行，来自两个 LLM 连接失败、零步收束的 error run（before-run 材料落了账，无步 / 回复行）；这些 inject 行投影的 `agent_id` 是域目录名 `reception`（`projectInject` 取 `rf.domain`）而轮主是 `admin` → `buildTurns` 归属永不匹配、`runsInWindow` 刻意不认零步 run → 剥键 → `pendingInjects` 无人认领 → 收尾漂挂会话末轮链尾（cr-1482 锁的「剥键挂后续轮头」只对 `agent_id` 为 system / a 的夹具成立）。另一条落账路径：datetime / skill / memory-delta 走 `loop/inject-consumed` 钩子「先 emit 帧，再 `void journalInject(...).catch(() => {})`」——落账失败静默不可追溯。修法：`fold.ts` `speechAgentOfRun` 前移 + 新增 `sessionAgentOf`（读 `meta/sessions/<uuid>.json`.agentId，fail-soft），inject 行 `agent_id` = 同 run 发言行 agentId ?? 会话登记 agentId ?? 存储域名（与盲区行同口径）——真实账本 6 条孤儿行全部归 `admin`，卡回到 12-28 / 12-29 各自后续轮头；ac-ledger 消费点落账失败 `.catch(() => {})` → `logger.warn`（直播帧已发不阻断，但落账行是刷新后卡片的唯一载体，丢账须可追溯）。同 CR 曾加的「run 死窗口（runId 为空）降级直落会话级 context 行」后经 cr-2226 证实为死代码。
- 前端容忍层（cr-2222 / cr-2223 最终形态）：cr-2221 的前端半（`streamingTail` 按 run 键剔卡 + `DialogFeed.runId`）把帧先于落盘、重拉时权威行尚未可见的直播卡当孤儿吞掉——新会话「系统状态变化」卡闪现即消失、隔一会儿回来（`d.runId` 又是有损键：恢复快照不经 run-started、隐藏机制轮的 run-started 会覆盖登记）；直播尾过滤没有真实受益者却违反「宁重不丢 / 缺键不猜」既有口径 → 整体撤销（cr-2222，删锁错误行为的测试、新 5 例直播卡存活）。cr-2223 改为有锚直播事件行（role event + persistedMsgId）按锚保留：历史有同锚行则让位（历史行自带正文），否则无论 run 在途与否都保留（含直播尾之外更早轮的同类行），`inFlight` 门不再决定卡的生死，500ms 去抖只剩「正文何时到」的延迟语义；口径变更：run 收束后账本无同锚行的直播卡不再在收束重拉时消失（落账失败场景本就该可见可追溯）。真机复验：注入卡 605ms 出现，跨 500ms 重拉与首步 delta 全程在场、正文到位。
- 设计 + 结构修 + 校准（cr-2224 / cr-2225 / cr-2226）：设计稿 `docs/design/session/context-journaled-projection.md` 裁决三方向——cr-976「inject 行不投影」的前提「与直播帧同锚同时发射」不成立（帧在 fsync 前、正文按 `INJECT_INLINE_MAX_BYTES` 裁）→ 投影 inject / 会话级 context 行；`ac-wire-format` `projectLedgerAppend` 对 `type:'inject'` / `role:'context'` 行逐行投影 `context/journaled` 帧（anchor = message_id ?? injectionId ?? jinj- 式，与 fold 同式；content / attachments / label / origin / payload / seq / ts 随帧），前端命中同锚直播行即补 `contextContent`（缺席时）/ `files`，未命中 no-op；`session/context-injected` 撤 `scheduleSettlementReload`（注入帧触发的 500ms 去抖重拉退役，去抖定时器 `_settleReloadTimer` 随之退役），`loadInjectBodies` 降为丢帧兜底，cr-2223 的 `strayAnchored` 保留为对账兜底——注入帧不再触发任何 RPC，正文常态由 journal 帧按锚补入。cr-2226 探码证实生产主路径 runId 恒非空（壳 `driveRun` 在 loop 前已铸 `'run-' + requestId`；`agentLoop.run` 生产调用方只有壳与 ac-bench）——cr-2221 的 `''` 兜底不可达：`ac-agent-loop` 铸号条件 `=== undefined` → `!request.runId`（空串视同缺席，run 身份恒非空成为显式不变量），ac-ledger 消费点守卫 `!runId` 早退、`runId === ''` 的 deliverRow 三元分支删除；壳侧 `recordContext`「run 不活跃 → 直落会话级 context 行」是合法无 run 态（迟到作答 / 空闲期上下文），保留且经 cr-2225 投影同样得到推送。
- 测试与实证：ac-ledger cr2221 注入死窗口 3 例（cr-2226 改写为「空 run 不发帧、journalInject / deliverRow 均不被调」）+ fold 零步 run 归属 1 例；ac-client-ui-conversation cr2222 直播卡存活 5 例 + cr2223 新会话注入卡 5 例（真实帧序 × 账本三态 / 兄弟轮收束即时重拉 + 无载体 + 账本只见用户行 → 保留，改前精确红）+ `inject-live-expand` 整文件按新语义重写（材料帧零 RPC / journal 帧到帧吸收 / 点开载入卡 = 丢帧兜底 / 不覆盖不翻倍 / 未命中不建行）+ `inject-absorb` 触发改显式 `loadInjectBodies`；ac-wire-format `p3-ledger-projection` 黄金对拍加 context 帧；ac-agent-loop 新增「runId 空串 → 铸号」。定向 ac-wire-format + ac-post-office 117/117、ac-client-ui-conversation 718/718、ac-ledger + ac-agent-loop 121/121；全量 `pnpm test`（unit + integration）6908/6909——唯一红 `ac-web-server` CORS 用例临时端口撞 undici 禁用端口表，单跑 23/23 绿，判抖动。运行时：页内抓 WS 下行两帧 `context/journaled`（seq / anchor / run 键 / 全文）到窗，新会话注入卡正文同拍在场、64 拍连续在场无闪没；>4096 B 卡的吸收路径未在真机复现（单测覆盖）。残余：首轮重拉后分区同时持有本地用户行（无锚）与账本用户行（同 id 带锚）——轨迹视图渲染为单气泡视觉无异常，候选另立 CR；`INJECT_INLINE_MAX_BYTES` 成为第二正文源，候选退役为「直播帧不带正文、journal 帧恒带」。

### Added（DeepSeek 日消耗面板——ac-usage byDayModelHour + 定价模块 + usage/quota-daily RPC，cr-2219）
- 纯定价模块 `ac-usage/src/pricing.ts`（新）：`DEEPSEEK_PRICES`（flash / v4-pro 峰谷价，¥/百万 token）、`isDeepSeekBilledModel`（精确小写，排除 DeepSeek-Flash 订阅渠道）、上海自然日 / 工作日 09–12 / 14–18 峰谷判定（可传节假日集合）、`estimateRunCostCny`、`summarizeDeepSeekDay`。
- 聚合 `ac-usage/src/index.ts`：`byDayModelHourMap` + `byDayModelHour()`（`mergeIntoMaps` 单源入桶，回读 / 实时 / 补录同路径）；`deepSeekDaily(date?, now?)` → `{ timezone, generatedAt, today, yesterday }`（runs / steps / input / output / cacheHit / cacheMiss / cacheHitRate / costCny / peakRuns / offPeakRuns / costPeakCny / costOffPeakCny）。
- 宿主 `face-ops.ts` 新 RPC `usage/quota-daily`（date 可选 YYYY-MM-DD；usage 未装配 / 版本过旧 / 日期非法 fail-loud）；前端 `quotaApi.ts` 镜像契约 + `fetchQuotaDaily` + `fmtCny` / `fmtTokens` / `fmtPctChange`，`QuotaPanel.vue` `load()` 并行拉 quota/check 与 usage/quota-daily（日消耗失败不阻塞余额，失败态如实显示），deepseek 余额行下挂今日费用 / token / run / 缓存命中率 + 昨日全天对比 + 峰 / 闲拆分。
- 测试：ac-usage `usage-daily`（定价 / 峰谷 / 汇总 / 服务聚合）、ac-host-webui `face-usage-daily`（RPC 协议与 fail-loud）、ac-client-ui-quota quota-api / quota-panel（数据面 / 格式化 / 面板渲染与失败态）——7 文件 45 用例 ✓；typecheck / webui:typecheck / check:deps ✓。

### Fixed（额度面板三处打磨——MiniMax 未用 5h 窗「首次使用起算」/ exhausted 时弱化另一窗口「剩 100%」/ zhipu 非法 remaining 容错，cr-2218）
- MiniMax 未用 5h 窗口显示「首次使用起算」：`QuotaWindow` 增可选 `resetsHint`；`ac-quota/adapters/minimax.ts` 对 `five_hour && usedPct<=0 && !exhausted` 置 `resetsAt=null + resetsHint='首次使用起算'`（end_time 随查询时刻漂移，不报漂移时刻）；`ac-quota/index.ts` `fmtWindow` 与 `QuotaPanel.vue` `windowResetText` 优先渲染 resetsHint。
- exhausted 时弱化同连接另一窗口「剩 100%」：`QuotaPanel.vue` 新增 `isMutedWindow(doc, w)`（同连接存在 exhausted 且该窗口非 exhausted 且 remainingPct≥100 → `.is-muted` opacity .5）。
- zhipu 非法 remaining / percentage 容错：`ac-quota/adapters/shared.ts` 新增 `finiteNum`（null / 空串 / 非数 / 非有限 → null）；`zhipu.ts` `remaining` 仅严格解析为有限数 ≤0 才 `exhausted`（此前 null / `''` 经 `num()` 变 0 被误判耗尽），percentage 非法时回落 currentValue / usage 精算。
- 测试：`npx vitest run packages/ac-quota packages/ac-client-ui-quota` 4 文件 29 用例 ✓。

### Added（QQ 入向表情：名称美化 + 结构化 faces[] 落账 + WebUI 按 faceId 渲染 emoji，cr-2217）
- 契约 `ac-inbound-core`：`InboundFace{faceType, faceId, name?}`；`InboundMessage.faces?`。
- 规范化 `ac-inbound-row/src/text.ts`：`normalizeInboundText` 返回 `{ text, changed, faces }`——ext 名称优先，缺 ext 时按 `FACE_ID_NAMES`（faceId 32→疑问 等）名称美化兜底，否则 `[表情:faceType=N]`；文本仍保持 `[表情:名称]`（不破判定会话既有假设）。
- 落账与投递 `service.ts`：`recordChannelInbound` 记规范化文本（WebUI 不再显示 `<faceType=…>` 原始标记），payload 带 `faces[]` 与 `rawContent`（原始 content 可回溯）；投递消息带 `faces`（面向判定文本不变）。WebUI `ac-client-ui-tickets/client/InboundBubble.vue` 按 `payload.faces` / 文本 token 渲染分段，已知 faceId / 名称映射 Unicode emoji（零外链），未知回退原 `[表情:名称]` 文本。
- 测试：`ac-inbound-row/tests/text.test.ts`（faces 结构化 / faceId 兜底 / 混排顺序）。

### Fixed（运行态计时锚——runStartAt 缺席且非本端发送在途时不回落陈旧 viewer 消息，cr-2216）
- 现场：判定会话 dock 显示「正在执行工具… 260h39m9s」——该会话仅 2 条 viewer 行、末条 12-19 15:11Z，与 260h39m 分毫吻合；无未收束 run、无 partial 行（由 cr-2214 顺带发现，另修）。
- 根因：`ac-client-ui-conversation/client/runStatus.ts` `deriveRunStatus` 计时锚 `sinceMs = max(lastViewerTs, runStartAt ?? 0)`；`runStartAt` 只在 `run-started` 帧置（发送路径不置），切档 / 刷新后该帧不重放、在途靠权威 stats 或直播帧点亮时缺席，锚一律回落末条 viewer 消息——对机制 run / 切档进来的会话，那是几天前的消息。
- 修法（关系型判据，不引入阈值）`clockAnchorOf(d)`：`runStartAt` 在场 → `max(末条 viewer ts, runStartAt)` 既有口径不变（机制 run 钉启动时刻；排队 / 插话后到消息取发送时刻）；缺席 → 末条 viewer 行只有在「其后没有任何已落账行」时才是当前 run 的起点（本端刚发送的行后面只会跟直播占位 / 工具行——无服务端锚 `persistedMsgId`，本地行刻意不设；切档进来的旧 viewer 行后面是整段落账行）→ 无锚 `sinceMs=0`，dock 不出时钟（`elapsedText` 既有 `<=0 → ''` 守卫）。`RunStatusDialog.rawMessages` 补 `persistedMsgId?: string`。
- 测试：`run-status-dock.test.ts` +2（切档旧 viewer 行后有落账行 → sinceMs 0，且 runStartAt 在场时 max 口径不变；本端刚发送帧丢失窗口 → 仍锚 viewer ts），既有 7 例依赖 viewer 锚的用例不动；ac-client-ui-conversation 123 文件 / 706 用例全绿；eslint 零告警；webui:typecheck ✓。

### Fixed（QQ 终稿补发自动重试——定时扫描 + 指数退避 + 原 msg_id 复用，cr-2215）
- 现场：终稿 / 告知发送失败后仅写 `PairingEntry.undelivered` 即返回，无自动重试；补发唯一入口是 `onInbound` 的 `flushUndelivered`（用户下一条消息才触发），且存在前缀叠加、多片部分失败重发、并发 flush 无锁、文案无原回复时刻等问题（`reports/qq-reply-resend-analysis.md`）。
- `ac-inbound-core`：`UndeliveredRecord` 增 `attempts / nextAttemptAt / terminal / partsSent`；`UNDELIVERED_BACKOFF_MS`（5s→15s→45s→2m→5m→10m）/ `UNDELIVERED_MAX_ATTEMPTS=6` / `isUndeliveredTerminalError`；`markUndelivered` 幂等刷新（保留首败时刻与原文，attempts 递增、退避排期，永久拒收 / 上限标 terminal）；`markUndeliveredTerminal` / `dueUndelivered(now)` / `allUndelivered()`；`fromJSON` 兼容旧形态补默认值；snapshotOf 深拷贝 undelivered。
- `ac-inbound-row`：新增 `sweepUndelivered`（挂 60s `sweepExpired` 节拍）按退避复用原 msg_id 自动重试（60 分钟被动窗内；出窗标 terminal 等入站兜底）；统一 `deliverUndelivered`（原始正文不叠前缀，文案 `【补发·原回复 HH:MM】`，按 `partsSent` 续发未送达片，与入站 flush 共用 `resendInFlight` 并发锁）；`sendParts` 错误挂已成功片数；`sendOutbound` 失败日志带尝试次数与原因。`ac-im-qqbot`：`fetchToken` / `sendC2C` 加 `AbortSignal.timeout(10_000)`；`errTextWithCause` 保留 `err.cause.code/message`（fetch failed 真实原因）。
- 测试：ac-inbound-core `inbound-core.test.ts`（重试状态 / 退避 / terminal / 旧形态兼容）+ ac-inbound-row `service.test.ts`（自动重试复用原 msg_id、再败不叠前缀、未到点不发、400 expired 停试、出窗停试、多片续发不重复、文案与既有补发用例更新）。

### Fixed（视图投影零时刻注入行以 run 主行时刻为锚——去 Date.now() 兜底，迁移段注入卡不再沉底固化，cr-2214）
- 现场：用户报「判定会话与自会话底部固化了一堆注入上下文」（news~news 自会话尾部 20+ 条「热点轮巡（30m）」注入卡）。
- 根因（持久化投影 bug）：`ac-ledger/src/fold.ts` `foldViewRecords` 两段契约打架——注入事件投影对无时刻事实的 inject 行（`timestamp: 0`，v1→v2 迁移边对无盖戳 `journal-inject` 行的落值）以 `ev.timestamp || Date.now()` 兜底（注释意图「视同 now，注入卡挂其 run 首位」，假设推入序决定位置），而函数末尾按 `deliveredAt ?? timestamp` 做全序稳定归并（假设时刻决定位置）——`Date.now()` 恒为最大键 → 每次投影都排到整个时间线末尾，且两次投影行时刻不同（非确定）。数据面实证（news~news）：`history_125.jsonl.gz`（11-09 迁移段）含 952 条 `timestamp: 0` 行（609 run-end / 322 step / 21 inject），21 条 inject 各挂 10-23 的 timer run、注入桶在主循环确实推到发言行之前，却被末尾排序甩到最末；其余 1787 条 inject 行带真实时刻不受影响。
- 修法：抽 `lastEventTsOf(rf)`（run 末事实时刻，盲区段原内联逻辑同源）；在 `replay` 上建 `runAnchorOf`（run 主投影行排序键 `deliveredAt ?? timestamp`，盲区 run 回落末事实时刻）；注入事件投影 `timestamp: ev.timestamp || runAnchorOf.get(ev.run) || 0`——同键 + 稳定序 = 注入卡紧贴其 run 主行之前，run 无锚落 0（sortKey 既有「无时刻行守尾」口径）。真实账本实测：21 条迁移注入行全部回到 10-23 各自 run 位置、21/21 紧贴 assistant 行之前，两次投影逐行同时刻；`timestamp===0` 与未来时刻行均 0；判定会话无回归。
- 测试：`fold.test.ts` 新增「零时刻注入行继承 run 主行时刻」两例（有锚紧贴 / 无锚守尾，均断言两次投影同时刻）；`view.test.ts` 旧契约锁（原断言「0 视同 now → 落时间线末」正是本 bug）改为「紧贴其 run 终稿之前，不排头不沉底」；`npx vitest run packages/ac-ledger` 292/292；typecheck / check:deps ✓；eslint 改动文件零告警。判定会话现场的 6 张卡是另一根因（持久化投影里 context 卡排序正确，卡是在途 run 的直播卡 + 260h 计时锚）→ cr-2216 / cr-2221。

### Fixed（发版预检与 CI 卫生——cr-2205/2206/2207/2209/2210/2211/2213）
- cr-2205 pnpm-lock 同步：ac-computer-use 移除 ac-agents 依赖（cr-2183 漏锁）导致 `install --frozen-lockfile` 预检失败。cr-2206 `scripts/e2e-bundle.mjs`：`agents/create` 载荷由平铺 `{ name }` 改为现行契约 `{ config: { name } }`（发版预检第 6 步失败；脚本未随契约变更同步）——dist 宿主 → RPC → 信封 → dist 壳 → 账本终稿 → 可退全链通过。cr-2207 `agent-settings-panel` 人格弹窗关闭等待改轮询（固定 30ms 满载假红）；发版预检全量稳定。
- cr-2209 有界面浏览器「视口跟随窗口」红点（cr-2177 登记为既有环境残留）根修：headful 启动后被 Chromium 原生遮挡计算判为 occluded（本机锁屏 / LogonUI 在场 → `document.visibilityState === 'hidden'`，渲染器不再接收窗口尺寸变更——`Browser.setWindowBounds` 后 `getWindowBounds` 已回报 900×600 → 1100×700 而页面 `innerWidth/innerHeight` 恒 878×509）；`ac-cdp-core/src/launch.ts` headful 分支追加 `--disable-backgrounding-occluded-windows`（headful 契约是页面跟随窗口几何 viewport:null，窗口被遮挡 / 锁屏时不该把页面后台化、停止视口指标同步；探针对照 `--disable-features=CalculateNativeWinOcclusion` 同效），无界面分支不变，未改测试判据。修后该集成件单跑 + 后台连跑 4 次 5/5 轮 6/6 绿；ac-browser + ac-cdp-core 19 文件 106 用例全绿；typecheck 绿。
- cr-2210 塔机（spire-tower）局域网 Linux 预检机（#ops #ci）：补 `release-preflight --wsl` 之外的 Linux 真环境 + 干净安装两档，不接 GitHub Actions runner——用户目录装 Node v24.24.0（官方 tar.xz 校验 sha256）+ pnpm 12.4.1（与根 packageManager 一致），不动 sshd / ufw / 系统服务；工作树 rclone sync（必须含 `dist-tarballs/`——.gitignore 拦的本地制品，pnpm-lock 的 file: 依赖指向它）；新增 `scripts/remote-preflight.ps1`（同步 → `ssh tower-lan`〔可 `-HostAlias tower` 走隧道〕→ 六步 install --frozen-lockfile / check:deps / build:frontend / test / build:bundle / e2e-bundle，日志实时回传落 `sandbox/remote-preflight-<stamp>.log`；`-SkipIfBusy` 缺省开——zero_train / SpireHost 进程、tmux train 会话、GPU 利用率 >30% 或显存 >500MiB、1 分钟负载 ≥2.0、可用内存 <1536MB 任一命中 exit 3；Windows 无 rsync → rclone sftp + base64 传远端 bash）。首跑：4/6 test 56 failed（707 passed）、6/6 e2e-bundle boot 超时——全部 Linux 专属、Windows 本机全绿（→ cr-2211）；同时发现发版风险：pnpm-lock overrides 指向 `file:dist-tarballs/*.tgz`，GitHub checkout 无该目录 → CI `install --frozen-lockfile` 必红（→ cr-2213）。已知不覆盖：桌面三腿 electron-builder、移动端 APK、npm publish 等发布动作（设计如此）。cr-2213 发版阻塞排查（方案 A）：dist-tarballs 改走 npm——adt 源仓 0.13.0 待发工作树就地本地提交（未 push）并修 `.github/workflows/publish.yml` 两处 OIDC 阻断（setup-node 的 `registry-url` 写空 `_authToken` → 删；显式 `npm install -g npm@11` + `hash -r`——node 24 自带 npm < 11.5 即 E401），adt `pnpm test` 461/461；本机 npm token E401、无法 publish 0.13.0（待有效 token 或走 adt CI OIDC）。AgentChat 主分支保持本地 dist-tarballs 可安装，切换改动备在分支 `prep/adt-npm-0.13.0`（删 overrides 三条、`ac-sap-adt` core 依赖 → `^0.13.0`、`.gitignore` 删 `/dist-tarballs/`、README 改写、`minimumReleaseAgeExclude` 补三件套；lock 待 0.13.0 发布后 `--lockfile-only` 重生成）；main 经中继 push，不打 v0.9.0 tag（0.13.0 未就位时 CI install 必红）。
- cr-2211 Linux 预检根修（塔机复跑 56 → 24 → 6 → 全绿）：① **POSIX unix socket 父目录不自动建**（主因，56 个测试文件 + e2e-bundle）——`ac-envelope-core` `listenIpcConns` 直接 `server.listen(<dataRoot>/ipc/<id>.sock)` 不 mkdir，Linux bind `EACCES`（Windows named pipe 不走文件系统故恒绿）→ 抽 `ensureSocketParent(address)`（非 named pipe 才 `mkdir -p`，沿用 umask）供 `listenIpcConns` 与 `apps/shell/boot.ts` 共用，再抽 `prepareListenAddress`（父目录物化 + 存活探针确认死端才 unlink 陈旧 socket——POSIX 下 `*.sock` 不随进程消失、SIGKILL 后重拉同址 EADDRINUSE，活端不抢址）；`ipc/` 入数据根分层契约（boot doctor 不再报未知顶层项）。② `ac-host-rows/tests/workspaces.test.ts` 硬编码 `C:\proj\my-app` 断言 basename——测试假设问题，改宿主 `path.join` 构造（产品侧用宿主 `path.basename` 是对的）。③ `ac-webui-core/src/manifest.ts` 路径逃逸判定 `path.isAbsolute` 在 POSIX 不认盘符——新增 `isAbsPath`（`path.isAbsolute` 或 `/^[A-Za-z]:[\\/]/` 或 `/^[\\/]/`），entry / styles / channelImports 共用，两平台收严为同一判据（Windows 原行为不变）。④ `ac-durable-interaction/src/store.ts` 混用时钟——`makeRecord` 用单调 `nextStamp()`、update / act / reply / close 与事件 `at` 用裸 `Date.now()`，快机上后写行 updatedAt 反而小 1ms → reload「保留较新投影」把旧 pending 当新态（Linux 必现、Windows 慢被掩盖）→ 全走 `nextStamp()`。⑤ 测试侧平台 / 环境假设：POSIX sun_path 108 字节上限（auto-title endpoint 名收短）、`ac-computer-use/tests/uia.test.ts` 显式 `platform:'win32'`、`browser-gate` steps 别名用例不再要求真 Chromium、`ac-sandbox-core` 引号内正则改 `${WS_ROOT}/a`、UI 行装载异步趟竞态改轮询 `/api/ui/wire`、满载时序宽容（timers-row / inbound-row waitUntil 3–5s → 8–10s、session-index SQLite 重用例 30s、budget-freeze 墙钟 150→300ms、orchestrate-deadline 抖动阈值 2s→5s、timers once 用例 +1000ms、inbound 窗口外用例相对年龄正则）。⑥ tool-catalog 跨平台快照：旧生成器「克隆补缺」把 pwsh 文案克隆给 bash、`ui_*` 仅 win32 注册在 Linux 缺席 → 按目标平台最小真装配取定义（shell-tools 分别 win32 / linux、computer-use 显式 `platform:'win32'`），rows 取并集排序定值，重跑 `gen-tool-catalog.mjs`。验证：本机定向 17 文件 / 95 tests 全绿、typecheck 通过；塔机复跑六步全绿（769 文件全过）。

### Fixed（窄屏会话列表点「新增」无导航——createSession 只开草稿位不 push 会话页，cr-2203）
- 现场（用户 2026-12-30）：手机上点「新建会话」无反应 / 失败。复现（headless 手机视口 `?face=mobile` + 394×806）：点「新增」前 `narrow=true, mobileMainOpen=false`；点后 `freshRow=true, freshCard=true`——草稿 / fresh 会话视图已渲染，但 `mobileMainOpen` 仍 false（`.mobile-main` 无 open）：fresh 卡渲染在隐藏的 push 层，用户看不到任何变化；控制台 0 错误、0 失败请求。
- 根因：`SessionList.vue` `createSession()` 只调 `singlesBoard.startDraft()`（开草稿位，零 RPC），没有 `pushMainIfNarrow()`；同文件 `selectSingle()` 有「清 Agent / 群组选中 + exitOverlays + push」四步。窄屏 push 导航（cr-703 移动范式）落地时只接了「进入已有会话」一条入口，新建入口漏接——存量缺口，不是 cr-2199 / 2200 / 2201 的回归（`createSession` 自始无 push）；宿主 `singles/create` 未被触及（草稿位阶段零 RPC，首条消息才落盘）。
- 修法：`createSession()` 在 `startDraft` 之后补齐与 `selectSingle` 同口径四步——`roster.activeAgentId=''` / `groupSvc.deselectGroup()` / `ui.exitOverlays()` / `pushMainIfNarrow()`；桌面语义不变（push 在宽屏 no-op；选中互斥与进入独立会话一致）。
- 验证：单测 `ac-client-ui-singles/tests/create-session-narrow.test.ts`（源码静态对拍：两入口四步齐备且在 startDraft 之后）；draft-single 39 条照过；eslint / webui:typecheck 过。headless 手机视口（成对构建后）：点「新增」→ `mobileMainOpen=true`、`.mobile-main open`、fresh 卡 + 编辑器可见、无工作区门禁、composer 可输入、0 console error。**真机未验证**（用户手机已拔，待接回后确认「点新增 → 进 fresh 页 → 首条消息落盘」）。

### Docs（报告与设计稿入库——cr-2204 / cr-2208 / cr-2212 / cr-2220 / cr-2224 / cr-2233）
- cr-2204 `reports/dsh-go-mobile-analysis.md`（dsh-go 架构拆解 + AgentChat 移动端现状对照 + 优化建议 R1–R12）原样入库；cr-2208 `reports/release-0.9.0-checklist.md`（0.9.0 发版盘点清单状态回填：已完成 / 剩余需拍板 / 已弃用 + 验证记录）；cr-2233 发版前报告入库——`reports/ci-taic-tower-eval.md`（塔机 CI 评估）/ `qq-reply-resend-analysis.md`（QQ 补发分析）/ `qq-inbound-face-emoji.md`（QQ 表情调查）/ `deepseek-daily-usage.md`（DeepSeek 日用量）/ `webui-ia-redesign.md`（WebUI 信息架构重设计设计稿）+ cr-2202 复验记录补记；cr-2212 评估报告：git→GitHub 本地中继 `scripts/git-github-relay.cjs` 实测验收（ls-remote 5/5、push --dry-run 鉴权通过；凭据进程内取、不打印不落盘）+ 判定会话「中途 send_reply + 终稿」双发只读结论（平台机制符合设计，`sendOutbound` 仅精确相等去重；不做「本 run 已 send_reply 即抑制终稿」硬抑制，最小改动 = 口径文案）；cr-2220 落地该口径文案强化（判定输入终稿须知 + `send_reply` 工具描述补「若给用户的最终答复已用 send_reply 发完，终稿留空」，ac-inbound-row 定向 39 用例 ✓）与 relay 落地步骤；cr-2224 设计稿 `docs/design/session/context-journaled-projection.md`（上下文材料落盘确证投影：三方向裁决——方向 1 / 2 实施 cr-2225 / cr-2226、方向 3 seq 预铸不做），事实源 session-design §7 / render-contract 同步。

### Added（自主压缩：session_digest 开放非整理轮——恒可见进基线面 + 两形态同一入口 + 四闸，cr-1982）
- 问题：压缩节奏只归收束点阈值触发（cr-1858），Agent 自己判断「阶段收口 / 大任务前该压了」时没有入口——载体 `session_digest` 的 discover 与守卫同源读 `deliverable.via`，非整理轮调用只会被拒（「仅在归档整理轮可用」）。裁决（发起方 2026-12-24）：恒可见进基线面；最小上下文闸 = 活跃估算 ≤ 2×keepBudget；不注入用量信号；任务 / 子 Agent / 判定会话同开；reason 词 `self-summary`；验证点 ⑥ 必做。
- 设计：discover 去 via 门（只留 toolMode 判据——run 事实不进 tools 数组，整理轮里它在基线 → `splitDeferredFace` 不拆、零额外前缀失效）；execute 两形态同一入口：text 护栏（空 / 超长）两形态同源 → via 命中 = 整理轮 `submit`（现状零变化）/ 未命中 = 自主形态——`archive.compactNow(uuid, runId, text)`：四闸（归档编排在途 / 10 分钟冷却〔与收束点触发同一 `lastCompactionAt` 锚，常量并源 `COMPACTION_COOLDOWN_MS`〕/ 活跃估算 ≤ 2×keepBudget / text 护栏）→ 登记 pending → `archiveAndRebuild` 同一边界写入路径（compaction 事件 + archive-summary 行 + 回收判定）→ `completedOf`（outcome `self-summary`：冷却锚 + 广播，滞回窗按新代计）→ 返普通回执**不带 submit 键**（无契约 run 带键 = 提交即收束）——run 继续跑完，run-end 不落 submission，`staleDigestOf` 不回捞。回执带出清行数与前后估算，文案点明「本轮剩余步全量 / 下一轮起只剩总结 + 最近消息 + 本 run 轨迹 / 出清不可回读、压前落盘」。
- 裁决 ⑥ 坐实与修法：在途 run 前半步事件行落在压缩边界内且物理回收发生时，发起 run 的行会被搬进归档段（初测 8 步只剩 6 步的 content 行）——fold 的 run 伪行由主日志 run 事实重建（`readDomainFacts` 不读归档段）。根因在 `recycleRows` 只按行级 shadow 判定；修法 = `archiveAndRebuild` 增可选 `keepRun`，回收集排除发起 run 的行（逻辑出清照旧，run 收束后的下一次压缩照常出清）。
- 配套：description / text 说明重写（时机 / 信息边界 / 压前落盘 / 拒绝情形）；`reviewPrompt` 调用方式由三形态收敛两形态（延迟面 invoke 分支随载体进基线退役）；ac.rows 描述 + row-catalog / tool-catalog 重生成；ac-agents / ac-run-code-core 两处纯注释校正。设计正本：run-level-slots §四「载体 discover」行改恒可见 + 两形态、§5.1 延迟面用例只剩契约指名的 submit；compaction-v3 §2.2 改写、§4「会话内开放使用」由否决转采纳、§8 #24。
- 测试：archive-row +6（自主形态闭环 / 裁决 ⑥ 轨迹完整 / 四闸 / archive 缺席 / 互动〔冷却 + 滞回 + staleDigestOf〕/ 引导与可见性），既有 V4 / cr-1914 / cr-1480 / V1 四条按新行为改写；typecheck / check:deps / eslint 0；定向 87 文件 787 用例绿。
- 残余（报告注明）：ac-invoke 工具描述仍以「归档整理轮的 session_digest」举例（模型可见、进冻结前缀，未动）；既有流程的同类缺步面——run 收束后的下一次压缩若边界落在该 run 中段，早期行被回收而伪行仍活跃（候选修法：回收集排除未出清 run 的行，另立 CR）。

### Fixed（browser 有界面窗口三处根修 + steps 批量别名——cr-1954）
- 现场（2026-12-23 用户实测反馈四条）：① 调 steps 批量「没有 steps 工具」；② login 弹出的登录窗里页面不随窗口大小调整；③ 窗口里点会开新页的按钮 / 链接，弹出的是空白页；④ 显式展示页面只能 login，且 login 后页面回到更早的默认页（像被刷新）。
- 根因（真机矩阵探针，Edge 159）：② attach 恒套 1280×720 仿真视口，有界面窗口里页面布局与窗口尺寸脱钩；③ 浏览器级 auto-attach 开启时 Edge 扣住新 target 等 `Runtime.runIfWaitingForDebugger`——`waitForDebuggerOnStart:false` 与事件回报的 `waitingForDebugger:false` 都不改变它，window.open 弹窗停在 about:blank、opener 的同步调用永不返回（整页冻结）；叠加弹窗继承 opener 的 locale 覆盖，`CdpPage.attach` 对它 `setLocaleOverride` 报 already in effect 即抛出、弹窗不被登记跟随；④ 每次 login 都 teardown → 重开整窗 → 导航到 Agent 复述的 url，页面状态全丢；① `steps` 只是参数不是 action，模型按描述「steps 批量依次执行」填 `action:'steps'` 即被 enum 拒，且 `steps.items` 是手抄的 8 参数子集（buildCmd 透传 30 个，schema 不认）。
- 修法：`wireEvents` 对 attachedToTarget 的 page target 恒先 runIfWaitingForDebugger（非等待态 no-op）+ `adopting` 在途守卫；`CdpPage.attach` 对 locale / 时区的 already in effect 视为已到位、新增 `clearViewport`；服务记本代 `headful`，有界面下自建页与弹窗 `viewport:null`（跟随窗口），resize 不带参数回到跟随窗口（回显 `followsWindow`）；login 已是有界面时不重拉（原窗原页切前台，url 给了才导航）、url 可省略沿用当前页、重拉前 `snapshotRestore` 各会话页、重拉后 `restorePages` 恢复（与 background 同一恢复面）；adoptPage 登记后 `where()` 刷 url；`action` enum +`steps` 别名（无数组如实报错），参数 schema 抽 `ACTION_PARAMS` 顶层与步级单源、`buildCmd` 键清单同源派生。
- 顺带根修一处既有竞态（运行时复验暴露）：`wireEvents` 的 ws `close` 回调读 `this.client?.closed` 判「意外断线」，而 `reboot` 的 teardown 先置 `client = null`、boot 已把 `this.client` 换成新一代——旧 ws 的 close 迟到即把刚起来的新一代 teardown 掉（background 后报「会话不可用」）。改比对闭包捕获的 client 是否仍是当前代。
- 测试：真浏览器 +2（有界面：窗口 +200/+100 → 视口同幅变化 / window.open 弹窗真导航且 opener 不冻 / resize 回跟随 / background 带弹窗重拉恢复；login 无 url 无当前页 fail-loud）+ 既有弹窗段补 window.open、login→background 段补二次 login（pid 不变、window 变量保留）；fake ws +1（waitingForDebugger:false 仍先放行且先于附着链）；gate +1（action=steps 别名）。typecheck / test:unit 5739 / check:deps / 定向 eslint 全绿；tool-catalog 重生成。
- 文档：browser-interaction-loop §3.1 / §3.3 / §五，browser-connection-modes §3.3b / §五 / §七。

### Added（tc-base 渐进暴露轴：invoke 能力行——整理轮 KV 前缀不再因载体进面重置，cr-1951）
- 问题：cr-1942 稳住了整理轮的 system（冻结前缀），但 tc-base 面还有另一半——`request.tools` 在 system 之后、history 之前序列化，也是 KV cache 前缀的一部分。载体 `session_digest` 按 run meta（`deliverable.via`）进 discover 面 → 整理轮 tools 数组比基线多一项 → 其后整段 history 缓存失效，且整理轮恰在上下文最满时发生（最贵的一次 miss）。progressive-disclosure-plan §2.5 判据「搜索即改 request.tools 没有盈利区间」的被动形态。
- 设计（run-level-slots §5.1）：面拆两层——`request.tools`（与无 run 事实基线逐字节一致）+ `request.deferred`（延迟面：只因 run meta 才被发现的工具——整理轮 `session_digest` / 非任务会话上契约指名的 `submit`）。拆分单点 `ac-agents` `splitDeferredFace(face, baselineDiscovered)`（基线 = 同上下文去掉 meta 再跑发现步；会话身份照算，任务会话的 submit 不拆）；前提 `invoke ∈ 面`——行未装 / 受限面没收窄到则不拆、载体照旧进 tools（fail-safe：前缀失效一次不丢功能）。tc-programmatic 请求面是入口集 → 不拆，SDK 桥口径不变（cr-1936 / 1942）。
- 新包 `ac-invoke`（能力行 `invoke`，discover tc-base only，与 help 同口径）：延迟面的执行通道——`invoke({ name, args })` → `ctx.tools.execute`，身份 / 因果链 / 契约 meta / 面上下文原样继承（载体守卫与权限门与宿主同判），内层按宿主桥接子调用落账（`runCodeSubcall` + `<宿主id>#1`，run_code 子调用同形），submit 冒泡先盖子调用名 via（loop 不覆盖，消费方按 `deliverable.via` 校验对得上）；可达集 = `call.deferred` 唯一权威，常驻面工具拒绝并指路直接调，未知名最近名，参数错误报错即文档（内层入口校验）。
- 配套：契约 `ToolCall.deferred` / `LoopRunRequest.deferred`；loop 透传 + 越面闸可达集 = 请求面 ∪ 延迟面（按名直调载体照常执行，真越面纠错文案点名延迟面）+ `carrierReachable` 读延迟面（否则整理轮无提交会被误判 carrier-absent）；`helpFace` = face ∪ deferred（目录态列得出、全文取得到）；archive `reviewPrompt` 调用方式按模型实际看见的面分三形态指路（invoke 在列表 / 载体直接在列表 / 程序化 SDK 桥）。
- 装配：保留字表 +`invoke`；`ac-shell-rows` IMPORTED_ROWS 接入；三模板补 `invoke` 行（紧随 help）；存量 agent 补装脚本 `sandbox/rollout-rows-cr1951.mts`（幂等、.bak 留一代，cr-1932 先例同形）；row-catalog 重生成（80 行）。
- 测试：ac-invoke +4（能力行 / 继承与 via / 可达集四态 / 报错即文档·卸载·载体拒绝）、ac-agents +2（splitDeferredFace / INVOKE_NAME）；rowset-core 计数 80 = 31 + 49、能力行 30；typecheck / check:deps 全绿。

### Changed（会话头退役前台 / 任务身份徽章——与左栏前台树重复，cr-1911）
- 前台相关会话（判定会话 / 任务会话）的会话头右侧不再画身份徽章（判定会话「前台」、任务会话「任务」或「票短 id + 票状态」）——左侧前台树置顶判定会话、票叶 → 任务会话已陈述同一信息，头部右侧只留 cr-1792 统一的控件组（视图下拉 / 刷新 / 任务 chip / 占用环 / 更多菜单）。实现：`ac-client-ui-tickets` 撤 `conversation:header-widget#speaker(5)` 贡献（删 `SpeakerChip.vue`，行剩三席，webui.yml v13）；会话身份仍由标题「判定会话 · <判定者>」、介入气泡、输入上下文 chip 承载。信息损失点：票状态不再在头部常显（前台树叶仍在）；无票任务会话头部不再标「任务」。

### Added（anthropic 协议库鉴权头可配 + 视觉探测按协议分发——cr-1909 真机缺口，cr-1910）
- 缺口：cr-1909 真机发现 GLM Coding Plan 的 Anthropic 兼容网关（`open.bigmodel.cn/api/anthropic`）只认 `Authorization: Bearer`，对标准 `x-api-key` 回 401「未收到 Authorization」——anthropic 库只有 `x-api-key` 一種头，走池配置只能靠连接 `headers` 塞明文 key 绕过（违反凭据不进 headers 纪律）。
- `ac-anthropic-completions`：`AnthropicOptions.authHeader?: 'x-api-key' | 'authorization'`（缺省官方 `x-api-key`；`authorization` → `Bearer <key>`）——stream / listModels / probeVision 三面同一 `authHeaders` 拼装。与 openai 库「任意头名 + 裸值」不同：值域窄为两值，因为 authorization 头的 key 必须带 Bearer 前缀才有意义。新增 `probeVision`（1×1 PNG base64 image 块 + `max_tokens:1` 非流式，2xx true / 400 false / 其余 undefined；不经 stream() 故不触发 cr-1472 自愈）——探测图与 openai 库同一张（`PROBE_IMAGE_URL` 导出共用）。
- `ac-llm-pool`：`ProtocolConnectOptions.authHeader`，非 openai 分支透传（`'authorization'` 才带，其余归一缺省）；`authHeader` 本就在意图签名里（cr-98），改值即重挂。
- 宿主 `ac-host-webui` face-ops：`discoverModels` anthropic 分支带 `authHeader`（Bearer-only 网关「读取模型」不再恒 401）；`llm/probe-vision` 注册路径按协议分发——openai-compat / anthropic 可探测，gemini / ollama 仍 fail-loud（cr-1910 前只认 openai：anthropic 连接的新模型永远标不上视觉 → cr-1909 的物化门控永不命中）。
- 设置模板：新增 `zai-coding-cn-anthropic`（智谱 GLM Coding Plan Anthropic 协议入口，带 `protocol` + `authHeader: 'authorization'`）；`authHeader` 字段注释补 anthropic 语义。
- 真机（GLM Anthropic 兼容端点，`sandbox/cr1909-anthropic-vision-probe.mts`）：`authHeader: 'authorization'` 路径发图 HTTP 200 答 "Red"；`listModels` Bearer 路径 200 / 13 条；`probeVision('glm-5.3-flash')` true。**已知边界**：该网关对文本模型（glm-4.5-air / glm-5.2）静默吞 image 块回 200（同网关 openai 协议对同模型回 400「取值范围 ['text']」）——anthropic 协议探测在此类网关上恒 true，结论不可信；用户可在池里手改 vision 标志纠偏（库注释已记）。
- 测试：ac-anthropic-completions +3（缺省 x-api-key / 三面 Bearer / probeVision 三态 + 不触发自愈）、ac-llm-pool +1（三连接头形态对拍）、ac-host-webui +2（anthropic 探测分发 + Bearer / `llm/models` 注册路径 Bearer）；typecheck / check:deps / 定向 eslint 全绿；前端 `build:channel` + `webui:build` 成对重跑（`settingsApi.ts` 经 `api.ts` 进宿主共享模块面）。


### Fixed（anthropic 协议下 Claude 看不到图——attachments 物化缺席 + 键漏进请求体，cr-1909）
- 现场（2026-10-12 用户反馈）：anthropic 协议（池条目 `protocol: 'anthropic'`）的 Claude 模型收不到用户图片。根因：`ac-anthropic-completions` 只在类型上声明 `attachments?: unknown[]`，`toAnthropicMessages` 对 user 消息「string content 直传」——视觉门控物化/剥离整个缺席：图片静默丢弃，且 `attachments` 键随消息漏进请求体（`stripTransportKeys` 只剥顶层传输键）；池侧注释明示「视觉门控/媒体物化为 openai 协议专属面」，`visionModels` / `resolveMedia` 根本不下发。
- 修法（根因是物化骨架只住 OpenAI 库私有面）：抽成协议无关单源 `materializeAttachments`（住 ac-openai-completions，与 sseDataEvents / stripTransportKeys 同款分层裁决 cr-39 D1 / cr-99 B——协议库不依赖 ac-llm）：视觉门控、剥离、cr-1472 坏引用跳过、单条 50 上限溢出行、cr-98 20MiB 物化封顶、「已跳过」/「不可用」占位文案全部同源，块形状由各库 `toBlock` 回调按自家线格式落。OpenAI 库改为薄委托（请求体字节不变，79/79 回归）；Anthropic 库新增 `visionModels` / `resolveMedia` 选项 + `toAnthropicBlock`：image → `{type:'image', source}`（http 引用走官方 `source.url`——Messages API 自 2024 起支持 URL 源，本库不代取转 base64；workspace 物化的 data: URL 拆 `source.base64 {media_type, data}`，媒体类型不在 jpeg/png/gif/webp 清单 → 格式不支持占位）、file → 仅 PDF 有原生 `document` 块（url / base64 源 + title）、video → 不支持占位；取不到数据 → cr-1470 不可用占位（与 OpenAI 库同文案）。Anthropic 侧同时补 cr-1472 同款 400 媒体自愈（带媒体 400 → 标记坏引用剔除重试一次；成功坐实后续跳过，仍失败撤回标记抛原错；无媒体 400 不触发）。
- 池（ac-llm-pool）：非 openai 协议的 `PROTOCOLS.create` 连接参数增 `visionModels` + `resolveMedia`（`ProtocolConnectOptions`），与 openai 分支 / `metaOf` 同一份 `effectiveVision`——`visionOf()` 查询口与适配层物化门控单源对齐；gemini / ollama 库暂不消费（忽略即纯文本路径，fail-closed）。契约注释（ac-llm contract.ts）同步两协议块形状。
- 真机（GLM Coding Plan 的 Anthropic 兼容端点 `open.bigmodel.cn/api/anthropic` + `glm-5.3-flash`，探针 `sandbox/cr1909-anthropic-vision-probe.mts`）：程序生成 96×96 纯红 PNG 经 resolveMedia → `image:base64/image/png` 块、`attachments` 不进体，HTTP 200，模型答 "Red"，usage 归一正常。注：该网关只认 `Authorization: Bearer`（标准 `x-api-key` 回 401「未收到 Authorization」）——走池配置时需连接 `headers` 带 authorization（凭据注入面仍只进 `x-api-key`，anthropic 库的 authHeader 选项另立 CR）；api.anthropic.com 官方端点与 `source.url` 形态本次仅单测覆盖（本机无 Anthropic 凭据）。
- 测试：ac-anthropic-completions +9（base64 块 / url 源 / 非视觉·未配置剥离且键不漏体 / 非 user 剥离 / 不可用占位 / svg 格式占位 + 词表外过滤 / PDF document 四形态 / 50 上限溢出 / cr-1472 自愈四段）、ac-llm-pool +1（anthropic 条目 visionModels 透传 + visionOf 对拍）、ac-openai-completions 79/79 回归；typecheck / check:deps / 定向 eslint 全绿。


### Changed（判定会话全局一条——判定者是职位不是 Agent，通道级判定者键与 userIsolation 退役，cr-1900；计划 cr-1899）
- 判定会话从「每通道（userIsolation 时每 openid）一条」收敛为**全局一条**：`inbound.reception` 全局块（`agentId` 必填 / `tools?` / `workspace?` / `timezone?`）承载职位属性，通道只带入口属性；通道级 `receptionAgentId` / `receptionTools` / `receptionWorkspace` / `timezone` / `userIsolation` 退役（解析期告警列键、值被忽略）。块缺席 / agentId 不存在 / 低权校验不过 → 全部通道拒启 + 一条 error（首启；热更 warn 保留旧职位）。
- 生命周期解耦（`ensureReception`，reload 首位）：读块 → 低权校验 → 铸 / 采用 uuid → 重定向表 → `session.register`——零通道在场判定会话仍在（运营者可从 WebUI 进去说话）；通道启停 / `inbound/reload` 不碰它；判定者热切换 = uuid 不变 + 重登记（singles 行 `session.register` 增 `rebind: true` 更新面——刷新注册表 / 视图 agentId，origin 等身份字段仍首见固化）。
- 键形迁移：`meta/inbound-reception.json` 单值形 `{ "reception": "<uuid>" }`；旧 map 恰一条自动采用（零迁移），多条 warn 列出全部 + 铸新（旧会话留作历史）；登记 origin `agent:inbound-global`。uuid 集合判据逐点改单 uuid（`isReception(conv)` 单源；`receptionConvs` / `receptionConvOf` / `convOfRecord` 等退役）。
- 跨源不并批（方案 a）：判定投递的 delivery 现算 `judgeDeliveryOf(channelId)`——判定会话上 pending 判定条目（含未绑 run 的）全部同通道才 `steer`，否则 `queue`；入站判定 + 结束通知 / 重试 / 看护升级三封信两个投递点同用。判定输入改全通道 pending 表（行带 `[通道 id]`）+ 全量任务账投影（票行带通道标签）；`PendingSummary` / `TicketProjection` 增 `channel`。同通道不同用户的连发按通道缓冲合并。
- 前台树（ac-client-ui-tickets）：判定会话固定置顶于树之上（`reception[]` 恒 ≤ 1 条，`WireReception.channel` 改可选），树 = 通道根（`channels[]` ∪ 票面 scope，不在场 `running:false`）+ 票叶按 `scope.channel` 归根；进面板落单 uuid（「优先落运营者前台」退役）；`InterveneContextChip` 改按 webui 通道在场判；`SpeakerChip` 去通道标签；`WireChannel` 去 `receptionAgentId` / `userIsolation`。
- 设置面板：`ac-inbound-row` globalConfig 增「判定职位」字段，通道清单描述去判定者键；`row-catalog.json` 同步重生成。
- 测试：ac-inbound-row 反转 / 新增（全局块缺席 / 低权拒启 / 残留键 warn / 迁移单条·多条 / 零通道在场 / 热切换重登记 / 跨源不并批四段 / 全通道 pending·任务账 / 三封判定信同规则）；singles-row rebind；session-role `agent:inbound-global`；tickets-view 树 / 入口 / 索引面。设计档：reception-global-session-plan §七 实施记录、inbound-channel-plan §2.2 / §2.3 / §5.1 / §5.2 / §7.4 / §8 / §11、superagent-architecture §〇、reception-web-entry-plan §2 / §七 I17、inbound-enablement、inbound-implementation-map、superagent-tickets-plan、dispatch-session-contract。
- 升级步骤（运营者，reception-global-session-plan §2.8）：删测试判定会话 → `inbound-reception.json` 修剪到一条 → 通道级 `receptionAgentId` 改 `inbound.reception.agentId`、删 `userIsolation`。

### Fixed（归档收尾面跨壳代回捞 + 整理轮失败 / 首代空转不落边界——cr-1876 换代集中压缩事故，cr-1883 / cr-1884 / cr-1885 / cr-1887；存量回退 cr-1886）
- 现场：cr-1876 换代把 ~330 个存量会话推入归档范围（未声明 contextWindow 按 256K 钳位），boot 全量扫首秒 31 个整理轮并发 → 供应商 429；收尾面两处结构缺口被同时踩中：① 整理轮以 error 收束与「正常收束无提交」不可辨，一律落边界——47 个会话零总结出清（46 首代，41 个已物理回收）；② restart_shell 续跑的整理轮在新壳无 waiter，收束点直接 return——≥36 个会话「总结已提交」却无 compaction / archive-summary 行。
- cr-1883：`settleReview` 不再以进程内 waiter 为前置——收束点到达即从 run 事实回捞 digest 落边界（waiter 只负责 resolve 等待方），`settledReviews` 去重恰好一次，收束点只认账本里有的 run（伪键 / 未起跑无事可收）；`staleDigestOf` 加后续内容守卫（整理轮之后又有真实对话的旧 digest 不回捞，改投新整理轮）。
- cr-1884：整理轮非 completed 收束（429 / 超时 / 中止）**不落边界**、进冷却、`archive/completed archived=0` 收口前端 pending；超窗兜底撞在途轮不记收口，留给真实收束点。
- cr-1887：首代（无上一代摘要可沿用）整理轮空转同样不落边界——cr-1632「无提交退化是合法态」限定为有东西可沿用；无新总结压缩时把当前回放头原样重落到新代首行（此前「沿用上一代」在逻辑层就断了——上一代摘要行落在本代边界之前即被 shadow，第二代回放头 null）；整理轮并发闸 `MAX_REVIEW_IN_FLIGHT = 1`（请求段 FIFO 排队，cr-1884 前还各落一次零总结边界）。
- cr-1885：未读计数不计压缩合成 run `<ts>-compaction-<uuid>`（cr-1880 只排了整理轮半边——每次归档还给用户会话 +1）；词汇单源 `COMPACTION_RUN_INFIX` / `isCompactionRun` 住 ac-ledger-core。
- 存量回退（cr-1886）：47 个零总结出清会话回退 compaction 边界（备份后机械手术：41 个从 `history_N.jsonl.gz` 还原行、与 keep 行按 seq 稳定归并；6 个仅逻辑边界），fold 读面核验 47/47 回到事故前形态。
- 测试：ac-shell-rows +7（跨壳代续跑整理轮收尾 / 后续内容守卫 / error 收束不落边界 / 超窗兜底撞在途轮 / 并发闸 / 首代不落·二代沿用三段）；ac-ledger +1（`isCompactionRun`）；e2e-stream cr-1880 用例补「压缩合成 run 未 +1」。设计档 `compaction-v3-injection.md` §8 #20。

### Changed（退役 boot 自愈 archiveAll——归档触发面收敛为逐会话，cr-1888）
- cr-1527 引入的 boot 自愈 `archiveAll`（inbox 恢复后全量扫本域会话）退役：cr-1883 后续跑整理轮在自身收束点收尾，未被续跑的余量由 `requestReview` 入口的 stale digest 回捞兜底，全量扫只剩「阈值变 → 全量重评 → 集中整理轮」的事故面（12-19 换代实锤）。`archiveAll` 函数、cr-1629 评估缓存（`agents/<id>/archive-verdicts.json`）、字节剪枝助手随之整体退役（无生产调用方，cr-1861 同款不留死面）。boot 时唯一主动判达阈的面 = `restartedNoteDelivery` 的 settle 钩子（cr-1632）。
- 测试：⑥⑦ 改为逐会话形态（maybeArchive / 收束点触发 uuid 会话），⑧ 评估缓存用例退役；cr-1752 / cr-1876 用例的判定断言改走 `triggerDue` / `triggerHit`（此前经 archiveAll 报告读判定）。数据根存量 `archive-verdicts.json` 为派生缓存，可删。


### Added（模型池上下文窗口配置面——读取清单自动回写窗口 + 池表单窗口编辑，cr-1881）
- 现场：cr-1876 把连接池 `models[].contextWindow` 接进归档预算钳位后，该字段只能手编 config.json（池表单无编辑面），且**保存池表单会抹掉手配窗口**——前端 `poolModelEntries` 归一与视觉/隐藏标志重建只带 vision/hidden/manual，contextWindow 在归一化时被丢弃，`saveEntry` 再把无标志条目压回裸名。
- 发现自动回写（cr-99 缺口②「listModels 返回对象化」收口）：四协议库 `listModels` 返回 `{ id, contextWindow? }`（归一单源 `modelEntriesOf`）；容量键逐家——OpenAI 兼容 `context_length`（OpenRouter / Cerebras）/ `context_window`（Groq）/ `max_model_len`（vLLM / SGLang）/ `max_context_length`（LM Studio）/ `meta.n_ctx_train`（llama.cpp）、Gemini `inputTokenLimit`；Anthropic / Ollama 清单端点不暴露（Ollama 运行窗口由 num_ctx 决定，不猜）。宿主 `llm/probe-models` / `llm/models` 回包 `models`（裸名，既有消费方不变）+ `modelMeta`；`llm/models` 回写只补缺不覆盖手配（手配 = 刻意声明），新名字带窗口落对象形态。
- 发现按协议分发：宿主此前自写 openai-compat 形态 `GET <base>/models + Bearer`，anthropic / gemini / ollama 原生协议连接「读取模型」恒 404、连接 headers / authHeader（Azure api-key 形态）不带——改按连接 protocol 直构协议库 `listModels`（端点 / 鉴权头 / 响应形状单源在协议库），probe 路径随草稿透传 protocol / authHeader / headers；ac-llm-pool `PROTOCOLS.listModels`（cr-696 后无调用方）清退。
- 池表单：模型行新增「窗口」徽章（格式化 K/M、title 带精确数；点击内联编辑，回车 / 失焦提交，清空移除，非法文本不改）；读取模型经 `mergeDiscoveredModels` 归并单源（注册路径缓存回写整表保留 / 草稿以端点为准、手工条目与未保存的元数据改动保留）；`poolModelHasMeta` 为保存时裸名 / 对象形态的分界。
- 测试：协议库 4 处（容量键逐家 / models[] 兼容形态 / inputTokenLimit / 条目形态）、ac-host-webui 3 处（协议分发 + 鉴权头 + headers 透传 / 回包 modelMeta / 回写补缺与手配不覆盖）、ac-client-ui-llm-pool 9 处（归一保留 / 归并两路径 / 格式化 / probe 回包 / 表单 DOM：徽章显示·内联编辑·ESC·非法·保存保留窗口）。设计档 `llm-pool-hardening-cr99.md` §② + `compaction-v3-injection.md` §8 #19。

### Fixed（未读徽章不计归档整理轮——cr-1876 换代后集中压缩把会话徽章刷成 99+，cr-1880）
- 现场：cr-1876 换代后一批存量会话集中进入压缩，88 个归档整理轮（`run-archive-run-*`，其中 86 个以 429 限额收束）经 `run/settled` 源各给所在用户会话 +1 未读——整理轮是机制维护面、不是给用户的回复，用户「99+ 清理不过来」。
- 修法：宿主未读计数源挂点（`host-web.ts` run/settled → `bumpUnread`）加 `!isArchiveReviewResidue({ run })`（`ac-ledger` 词汇单源，`ARCHIVE_REVIEW_RUN_PREFIX` 判）——账本侧本就按 residue 出清整理轮（cr-1702），未读是同一语义的前端面。独立私信与群轴源挂点不经整理轮（整理轮只走事件信封），无需改。测试：e2e-stream 新增负路径真链（对照同会话普通 run 照计，整理轮收束后计数不变）。

### Fixed（归档预算与模型真实上下文窗口对齐——自定义模型零配置下不再永久 400 循环，cr-1876）
- 现场（2026-10-08 用户反馈，承诺未落地）：自定义内网模型实际 ~200K 上下文，归档预算 `maxContextTokens` 缺省 100 万 → 阈值 50 万；活跃 token 远低于阈值即 400，压缩归档从未触发。根因：预算是归档侧的单方声明，与模型窗口之间零对齐——连接池手配的 `contextWindow` 只进前端徽章不进预算、400 超限事实不回写预算；模型窗口 < 配置值时，token 阈值 / 账本字节 / 硬上限三个触发器的折算基准全部高于物理上限，永不命中。
- **生效上限 = min(配置上限, 模型窗口)**：`resolveArchiveBudgets` 链尾新增 `modelWindow` 钳位（会话级 / 机制桶 / Agent / 全局各层语义不变，配置压不过物理窗口）。窗口来源（新纯库 `ac-archive-core/src/model-window.ts`）：① 连接池手配 `config.json → llmProviders.<连接>.models[].contextWindow`；② **400 超限自学习**（被动探测——标准 API 无上下文窗口查询口，把 run 的超限 400 当探测结果）：run 以 error 收束且错误文本命中超限特征（OpenAI / DeepSeek / vLLM / Anthropic / Gemini / GLM / Ollama / 中文网关）→ 解析报错里的窗口数值；解析不到记「窗口 < 本次活跃估算」上界；按会话模型归属持久化到 `agents/<id>/archive-model-windows.json`（幂等合并、原子落盘、跨壳代生效）；③ 两者皆无 → 假定 256K（承诺落地）。手配与学习取 min（手配可能是网关侧刻意收紧、学习可能是手配写错的事实纠正——两个方向只有 min 安全）。
- **超限事实触发器**：最新压缩代之后最近一次 run 以超限 400 收束（`TriggerCtx.overflow`）→ 直接命中、不受滞回约束——与硬上限 / ledger-bytes 同属「估算判据失效时的兜底」族：估算不含系统提示 / 工具定义，400 时活跃估算可能低于学到的窗口，模型亲口拒绝比任何估算都硬。压缩后该事实随代消费（失败 run 属压缩前代），boot 自愈面不重触发。学习先于判定（收束点 `triggerDue` 与 `archiveAll` 同序）：400 的那次评估即读到钳位后的预算——「配置上限 > 真实上限 → 400 后下一 run 前归档触发」由此兑现。400 处零改动（ac-llm / 协议库不动）。
- 会话生效模型读面：`conversation.modelRefFor(uuid)`（driveRun 的 run 生效模型同一求值点——会话模型 > Agent 配置 + 池回落；不含话语信封逐信显式 model 覆盖，已知偏差）。宿主 `session/tokens` 仪表分母同调（同一合成函数，宿主侧自算模型解析——两进程各自算自己那份）。
- **对现有 1M 模型用户的影响**：未声明 `contextWindow` 的 Agent 预算从 100 万降到假定 256K（阈值 50 万 → 12.8 万，归档更早）。恢复 1M 行为 = 在连接池该模型条目声明 `contextWindow: 1000000`（事实的正确归属是模型条目；池表单暂无该字段编辑面——手编 config.json，补 UI 另立 CR）。机制桶（自会话 / 群成员流 / 接待会话 12 万）< 256K，不受假定影响。
- 已知边界：冷却窗（10 分钟）内的超限 400 不重触发（与循环归档止损闸既有裁决一致，窗后首个收束点再评）；整理轮自身 400 仍是「无总结压缩」（§2.6 / Q1 不变）；学习记录 per-Agent（D4 域内写），跨 Agent 共享待宿主侧登记面。
- 设置面板「记忆归档 → 上下文上限」说明文案同步（生效值 = 配置与模型窗口的较小值、窗口三来源、大窗口模型请声明 contextWindow）；`row-catalog.json` 重生成。设计档 `compaction-v3-injection.md` §7 裁决链 + §8 #19。测试：ac-archive-core 7 例（超限文案逐家识别与解析 / 学习合并 / 手配查询 / 合成 / 钳位链）、ac-shell-rows 3 例（400 解析窗口 → 学习 + 下一 run 前归档触发；解析不到记上界 + 滞回窗内照样触发；手配 / 学习 / 配置 / 桶 / 不可辨五向）、ac-shell-conversation 1 例（modelRefFor）、ac-host-webui 1 例（仪表分母钳位四向）。

### Changed（browser 缺省 headless + 登录态持久目录缺省化 + login/background 动作——cr-1816）
- **流程翻转**：此前「持久登录 profile」是显式开启的 profile 模式、且缺省有界面；现在**缺省即持久**（`launch` 落 `browser-profile/login-<agentId>/`，跨会话 / 跨重启复用）、**缺省 headless**；Agent 需要登录态时走 `login → background`：`login url`（有界面重拉、导航、置交接态挂起空闲回收；risk `ask`）→ Agent 告诉用户并结束回合 → 用户登录 → `background`（cookie flush 确认 → 无界面重拉 → 恢复各会话页面）。`profile` 模式退役为 `launch` 别名（存量设置读到即归一并 warn）；行 options `ephemeral:true` 保留按代一次性目录（测试 / 不留痕迹，不暴露到设置面）。
- 登录态是磁盘上的 profile 而非进程态：会话 A 登录 → 浏览器回收 / 系统重启 → 同 Agent 的会话 B 首次调用即带登录态（纯 session cookie 除外）；目录维持数据根（不随会话挂载的工作区走——登录态是 Agent 对站点的身份，不是项目产物；截图同样统一 `<dataRoot>/screenshots/`）。
- `carriesIdentity()` 语义随缺省调整：除 ephemeral 外恒真——跨源检查点对所有持久 profile 生效。
- 结果卡：login / background 元信息与摘要。文档：connection-modes 改两态（§二 / §3.1 / §3.2 / 新 §3.3b 窗口形态切换 / §3.5 / §五 / §七——cr-1814 的「缺省有界面」裁决被取代）；interaction-loop §3.4 检查点表。测试：modes 集成件改 cr-1816 语义（持久跨代 / profile 归一 / headless=false / login→background 全流程 / endpoint 存活），按代目录隔离的集成件改 `ephemeral`。

### Fixed（browser 文本定位排序——Agent 实测 AutoDL / element-plus 反馈，cr-1815）
- `exact:true` 对 `<button><span> 开机 </span></button>` 报「没有文本」：文本比较改空白折叠 + trim。
- 子串 `text` 定位「精确优先」未兑现：`hover text=开机` 选中 DOM 序在前的 `display:none` 过滤器 `li:开机中`。排序改为 **精确命中 > 可见性**（可见在视口 > 可见离屏 > 不可见）> 面积小者——精确先于可见性是必要的：「开机」精确命中 button 但在视口外，tr / 容器只是子串命中却在视口，可见性优先会让离屏真身永远排在容器之后。
- 固定列克隆（element-plus 把「操作」列克隆到右侧固定区，真身在主表横向滚动区外）：`locate` 识别祖先类名含 fixed + table/column/right/left 的克隆条目（`query` 带 `clone:true`），克隆与 tr / td / div 容器恒降到最低档；click 侧离屏或被遮挡先 `scrollIntoView({inline:'center'})` 横向滚入再重判，仍遮挡且在克隆里 → 回退主表真身；仍遮挡 → 报错附指路。
- 顺带：`nameOf` 对无直接文本子节点的元素回退完整文本（`<button><span>开机</span></button>` 此前在 `elements` 索引里无名）；`run()` 的 args 缺省 `{}`。测试：固定列夹具集成件（`browser-fixed-column.integration.test.ts`）两例 + actions 集成件 trim 用例；设计档 §3.2 / §五 同步。

### Added（browser 连接模式增 headless 显式开关——登录后后台运行，cr-1814）
- 现场：`profile` 持久登录模式把「有界面」与「持久」绑死（`headful = 显式选项 > mode === 'profile'`）——登录一次后想让 Agent 在后台带着登录态干活、不弹窗打扰，只能改设置重来。两者本是正交属性：登录态是磁盘上的 `login-<agentId>/` profile，不依赖窗口在场。
- 设置单元 `browser` 增 `headless` 布尔字段（per-Agent + 全局默认层同一份声明）：留空 = 按模式缺省（profile 有界面，其余无界面——不改任何既有行为）；`true` = 任何模式无界面（「有界面登录一次 → 打开此项 → 之后后台运行」）；`false` = 任何模式有界面（调试）。解析序：设置 `headless` > 行 options 显式 `headful` > 模式缺省（`defaultHeadful`）；非布尔回落并告警。endpoint 模式下无意义（浏览器由用户保持打开），解析仍一致不砸 boot。生效时机沿既有口径：下次浏览器启动。
- 文档：browser-connection-modes §二表 / §3.1 设置面 / §3.2 解析序 / §五安全姿态（暴露面不变；登录失效时人工切回有界面）/ §七裁决。测试：resolveConnection 两例 + 真实浏览器集成一例（profile + headless 无界面拉起、目录留存）。

### Changed（browser 感知-动作环修复 + 人机协作原语补齐——cr-1813）
- 根因（账本实测 2026-11-12 起）：eval 是 click 的 6 倍、read 的 40 倍——结构化路径有硬伤把 Agent 逼进 inject 层。修复：`scroll` 方向反（CDP `yDistance` 正值 = 向上，页顶 down 是 no-op）→ 翻转 + 锚视口中心 + `scrolled:false` 如实报；`elements` 视口过滤误用文档坐标（首屏以下整体不可达）→ bounds − scrollOffset 换算视口系，`all:true` 列离屏、`coords:true` 带 `@x,y`；selector 点击离屏元素假成功 → 自动 scrollIntoView + 可见 / 禁用 / 遮挡（`elementFromPoint`）三判，不再假成功；ref 失稳无校验 → 条目携带 backendNodeId，click 时当帧重解析（节点脱离即报错）；`type` 追加不清空 → 缺省替换（`append:true` 追加）；`press` 不支持修饰键 → `Control+A` / `Shift+Tab` 等（Ctrl 组合映射编辑命令）；async IIFE 静默 `{}` → `evalExpr` 缺省 awaitPromise；`logs` network 条目不带 requestId → 带 `requestId` / `type`；confirm 被静默取消 → 自动取消事实以 `kind=dialog` 入 console；新标签页不跟随 → `Target.setAutoAttach` 弹窗跟随（按 opener 归属到会话）+ `tabs select:n / closeTab:n`（外接浏览器里用户已开的页可附着，不覆盖视口）；`read` 整树跳过 FORM → 只跳 script/style 类，`offset/nextOffset` 分页。
- 新原语：`query`（selector / 可见文本 → rect / 可见 / 遮挡 / 禁用，observe 层）；`click / hover` 按 `text` 定位（精确优先、`exact` 只认精确）；`wait` 按 `selector` 等待 + Node 侧轮询（条件等待缺省 10s、上限 10 分钟、等待期间挂起空闲回收——交接等登录等得起）；`back / forward / reload`；变更类动作 `withElements:true` 带回新索引（cdp-plan §5 兑现）；`screenshot annotate:true` 叠加当前索引的 ref 编号框。
- 页面按会话隔离（`convTabs`：会话 → 标签页栈）：一壳一实例多会话并行时各有活动页，元素索引按会话存——旧实现单 page + 服务级索引互相覆盖。
- 登录态跨源检查点（cr-1798 配套）：profile / endpoint 模式下 `open` 到与当前页不同 origin 的非本机地址 → risk `ask`（导航粒度；本机开发地址不设卡；页内动作仍归层级门禁）。
- 交互性扩展：`elements` 增认 role=button 族 / tabindex≥0 / cursor:pointer（框架 addEventListener 挂的点击在 DOM 属性上不可见）；条目带 `[disabled]` / `[offscreen]`。
- 结果卡：query 结果块、back/forward/reload 元信息、steps 摘要改读结果字段（回显不再带 params）、批量步截图可预览。
- 文档：`docs/design/platform/browser-interaction-loop.md`（新，动作面 / 定位与可达性 / 页面管理 / 检查点 / 裁决）；browser-connection-modes §一 / §五 / §六 同步。测试：perceive-viewport / page-input / browser-origin（fake ws）/ browser-actions（真实浏览器全链路）新增 21 例。

### Removed（前端右侧边栏「会话节点」面板退役——多视图切换覆盖 run 导航，cr-1778）
- 现场：右侧边栏「会话节点」选区（cr-230，`ac-client-ui-run-nodes`）把当前会话每条用户消息列为节点（首行摘要 + 相对时间 + 运行中标记），点击定位主区该消息。会话头视图选择器（轨迹 ⇄ IM，cr-1326 dual-view / cr-1750 归一为单一 Select）上线后，run 导航在主区线性流内即完成；侧栏面板的信息面是消息流的子集，第二套 run 骨架无独立价值——用户裁决退役。
- 退役：`packages/ac-client-ui-run-nodes` 整包删除（aux-sidebar#run-nodes(27) 选区注册 + RunNodesPanel + 宿主半边 extension 自述 + 测试）；`apps/catalog/profile/webui.yml` 经 `gen-webui-base.mjs` 重生成（v7 → v8，32 → 31 行）；根 / `apps/ui` 依赖与 lockfile 同步；`channels-domain` 包词表 31 → 30（域 27 → 26）、`seats-audit-v3` 标题同步；`dep-violations-baseline.json` 删 `R4|ac-ui-app→ac-client-ui-run-nodes` 存量项；插件装配视图行标签表删 `run-nodes`。
- 连带退役：`uiStore` revealIntent 定位意图通道（`revealIntentSeq` / `revealIntent` / `sendRevealIntent` + `ConversationView` 消费 watch——cr-230 为面板而立，面板是唯一发送方）；kit `milestone` 图标（面板 rail 是唯一消费方）。**保留**：`TranscriptList.reveal` 与 `data-item-key` 锚——视图停靠原位复位（viewParking）仍消费，注释改述为该消费方。
- 文档：`ui-rows-and-slots.md` 行册 / Slot 树 / 贡献表 / 依赖矩阵同步（30 包 / 域行 24 / 28 通道）+ 裁决链第 8 条；`ui-tree.md`、`host-shell-decisions.md`、根 README（29 → 28 通道）同步。

### Added（预设 Agent 头像：三预设模板自带头像 + 读侧回落，cr-1739）
- 现场：三个内置预设（标准模式 / 创造模式 / ABAP开发模式）在会话列表、会话头、消息轮一律是中性 bot 占位，开场身份下拉是固定的 sparkles 图标——预设不进名册（cr-607），前端 `getAgentAvatar` 只查名册，`agents/<预设 id>/` 下即便放了 `avatar.*` 也永不可见；预设又无设置入口，头像没有任何落地通路。
- 头像：三枚 SVG 徽记随模板分发（`ac-host-rows/templates/<键>/avatar.svg`），贴 WebUI「扁平 × 中性底 × 语义色」语言——纯色圆盘 + 奶油白图形 + 一枚四角星签名，按 15~40px 圆形裁切实际渲染尺寸设计：标准模式 = 主色靛蓝 + 对话气泡（星形镂空）；创造模式 = 暖橙 + 拼图块（插件）+ 金色星；ABAP开发模式 = SAP 蓝 + 尖括号（代码）+ 金色星。主体按质心居中（cr-1753 光学居中修正：栅格化量质心定稿——气泡框体中心对齐画布中心、尾把下垂；拼图块质心 ≈ (128,128)、星置顶钮右侧；此前按含尾把 / 星的外接框居中，气泡主体偏上约 12px、拼图偏下左约 22 / 9px）。
- 读侧：生效头像路径单源 `effectiveAvatarPathOf`——数据根活体优先，预设 id（`__<key>__`）无活体回落模板自带；`agents/presets` 注入 `hasAvatar`/`avatarVersion`（与 `agents/list` 并源 `avatarFieldsOf`），头像静态路由同口径；前端名册 `getAgentAvatar` 名册未命中回落预设目录，输入区开场身份下拉的预设行与触发钮改显预设头像（无头像回退 sparkles 图标，旧观感不变）。不物化进数据根：出厂默认恒跟模板走，用户自传/手放的数据根头像盖过它，删除只删活体。

### Fixed（browser profile 全平台共享 ⟹ 并发 EPERM 与互杀：ISSUE-47 根修，cr-1707）
- 现场：`browser` 工具的 Chrome profile 目录恒为 `browser-profile/`（全平台唯一），而每个 Agent 各有一个壳进程——别的壳持有浏览器期间（含最后一次调用后的 5 分钟空闲回收窗），本方启动开路的「清空 profile」即 `EPERM`；报错没有出口，模型转而按 `browser-profile` 匹配去「清理遗留 Edge」，共享路径下别人的活会话与自己的残留无法区分，于是互杀。台账重建：12-04 两个 run 互杀 80 例 / 40.7 分钟，12-07、12-08、12-09 复发（含硬退壳留下的孤儿浏览器持有目录的形态）。
- 根因：目录按平台命名，生命周期却归单个服务实例所有——cr-1250 只断了进程内两代竞态，跨进程这一面从未覆盖。
- 修法：每代浏览器一个专属目录 `browser-profile/p-<拥有者 pid>-<序号>/`（ac-cdp-core `profileHomeDir`），目录与所有者一一对应，启动不再清空；收尾只删自己那一代（`removeProfileSettled`——删到稳定为止，浏览器关闭途中会写回 profile）。每次启动前回收已无拥有者的遗留目录（`sweepStaleProfiles`）：拥有者 pid 仍存活且目录未老化的不碰；否则浏览器仍在应答时，核对端口文件记录的 ws 路径与应答逐字相等（端口被别的浏览器复用时绝不关错人）后经 CDP 优雅关，再删目录。`killTree` 对已退出的启动器 pid 不再树杀（pid 可被系统复用）。

### Fixed（browser 启动探活对 Fetch 禁用端口恒败：浏览器已就绪却判「探活超时」，cr-1708）
- 现场：调试口 `--remote-debugging-port=0` 由 OS 随机分配，恰落 Fetch 规范的禁用端口（如 6666）时全局 `fetch` 恒报 `bad port`——2026-12-11 集成测试现场：Edge 正常监听 `127.0.0.1:6666`，探活 30s 超时并把已启动的浏览器留成孤儿。
- 修法：`/json/version` 探活（启动握手与遗留回收共用）改走 `node:http`。

### Changed（账本时刻键统一：timestamp ISO→epoch ms + 轨迹行 ts→timestamp，cr-1589）

- 现场：账本行时刻词汇「三词两型」——`message`/`context` 行 `timestamp`（ISO 串）、轨迹行（step/* · inject · run-end · compaction*）`ts`（epoch ms）；全仓 27 处 `Date.parse` 往返，`sentAt`（ms）→ `toISOString()` → 读面再 parse。根因：三个时刻词由三个 CR 各自引入，没有「账本时刻词汇表」单源。
- 修法：一词一型——账本行时刻唯一键 `timestamp: number`（epoch ms）。写面（壳入站/出站/终稿行、群自留言、user 桩、writer 缺省）直赋 ms；读面（fold 单源 / session-chain / doctor / 归档估算 / 会话索引 / 判定读面）删 `Date.parse` 往返直接比较；`orderKeyOf = deliveredAt ?? timestamp`（无效值哨兵退役）；wire `PSessionRecord.timestamp: number`，前端删 `typeof number` 防御分支；归一化边界 `msOf` 把缺时刻的早期裸行归 0。词汇表单源与裁决：`docs/design/session/ledger-time-key-unification-plan.md`（cr-1591）；ts 判定清单与不动项见 `cr/logs/cr-1589.md`。
- 行为修正（执行中回归实锤）：`reconcileUndelivered` 止行判据前置到行龄门之前——时刻键统一后轨迹行也带 `timestamp`，门在前会让逆扫越过本代终稿、把上一代已消费入站行当死信重投。
- 存量：ISO 串行经 `scripts/migrate-ledger-time-keys.mjs`（cr-1590）一次性迁移；会话指针索引 `records` 表的 ts 文本列退役（旧 schema 打开即弃重建——兼作迁移后字节偏移失效的重建触发）；第三方写面经 `deliverTimestampOf` 兜底 ISO 串一版（下一版删）。

### Added（账本时刻键迁移脚本：migrate-ledger-time-keys，cr-1590）
- `node scripts/migrate-ledger-time-keys.mjs [--root <数据根>] [--dry-run] [--backup <目录>] [--yes] [--verbose]`：扫 `agents/ · viewer/ · reception/` 下全部账本卷（messages.jsonl + archive/history_N.jsonl〔.gz〕），逐行变换 `appendedAt→deliveredAt` / 轨迹行 `ts→timestamp` / `timestamp` ISO→epoch ms（原位重写，行序键序不动，幂等）；dry-run 零写入、`--backup` 先拷贝、逐文件原子写 + 写后自检、非法 timestamp fail-loud（该文件不写、退出码 1）。自测 `packages/ac-ledger/tests/migrate-time-keys-script.test.ts`。重启换代后须再跑一遍收尾旧代进程写的行（幂等）。
### Fixed（前端展示序 ≠ 落账序：排队信被抬到在途 run 终稿之前，cr-1588）
- 现场：run 在途时用户再发一条（排队信），它按 cr-1345 在**消费点**落账（文件序在上一轮 run 收束之后），但 timestamp 继承发送时刻（cr-1485 时刻单源）——读面按 timestamp 排序，展示序成了 `[问一, 问二, 答一, 答二]`：答一看起来像在回答问二，LLM 回放的因果也反了。
- 根因：行进账本时有两套序（发言时刻 / 落账序），权威因果序（append-only 文件序）跨域不可比（各域 seq 空间独立），此前投影只能用发言时刻近似——排队信是唯一让它失准的场景。
- 根因：账本行有两个不容混的时刻——**发言时刻**（`timestamp`，继承信封 sentAt，cr-1485 双写对齐）与**进入会话的时刻**（落账位次）。过去只存前者，落账序靠 append-only 文件序表达，而文件序跨域（user 域 / agent 域两份文件）不可比，读面只能用发言时刻近似——排队信是唯一让两者分歧的行。
- 修法：`LedgerRow.deliveredAt`（送达时刻，epoch ms）**只在「发言时刻早于进入因果流」的两处写点携带**（`ac-shell-conversation.deliverQueuedRow`——busy 排队信 run 收束后补落；steer 落空转投补落——cr-1591 补齐）；读面排序键 `deliveredAt ?? timestamp`（`orderKeyOf`：`foldUserReplay` / `foldSession` / `foldViewRecords` / `foldLlmReplay` / 前端 `toHistoryMessages` / `mergeHistoryPage` / `mergeTimeOrdered`）。**writer 不无差别打戳**——写入时刻 ≠ 语义位置（迁移/物化/恢复等事后补写若打 now 会整段排到时间线末尾，e2e 现场撞出）。跨域去重按消息键归集该键（两份副本只有接收方带）。
- 键名收口（cr-1591）：送达时刻键定名 `deliveredAt`（初版键名描述的是被否掉的「写入时刻」概念——裁决见 `cr/logs/cr-1588.md`「命名裁决」）；排序键函数 `atOf` → `orderKeyOf`（返回排序键而非时刻，且与 `ac-inbound-row` 私有 `atOf` 同名异物）。
- timestamp 仍是发言时刻（sentAt 单源不破，时间显示不变）；其余行恒缺席 deliveredAt → 回落 timestamp（行为逐字节不变，零迁移）。
- 测试：`ac-ledger/view.test.ts` 新增 5 例（投影 / LLM 回放 / 存量回落 / 写面只随显式声明落键 / 跨域去重归集）、`ac-client-ui-conversation/turn-keyed-grouping` 新增 1 例、`ac-shell-conversation/service.test.ts` 新增 1 例（steer 落空转投行带 deliveredAt）；`ac-ledger/project.test.ts` 排序用例按新口径重写（原例锁定「排序键 = 时间戳」，拆为落账序 + 存量回落两例）。
- 与 cr-1544 的关系：cr-1544 裁决「排队行按 sentAt 落在轮前、因果由 mergedCount 标注补回」——该标注只覆盖**合并消费**（N 条进一个 run）；链跑（排队信开新 run）无标注，视觉错位无补偿。本 CR 不改 timestamp（不破时刻单源），只把排序键换成落账时刻，排版即正确，标注仍保留。

### Fixed（load_skill 同 run 多次加载重复注入，cr-1587）
- 现场：同一 run 内先 `load_skill(a)`、再 `load_skill(b)`，第二步注入体是 `a+b` 全量重拼——a 的正文在上下文中出现两份（`before-step` 每步按 pending 集合全量拼接，未区分已注入者；durable 注入本就进工作数组、由后续步自然继承）。
- 修法：pending 清单加 `__injected__` 记账，`before-step` 只拼本 run 新增技能；`injectDurable` 未被受理（无活跃 run）时不记账，下步重试、`after-run` 清账。回归：inject-dedup 新增「load a → 注入 a；再 load b → 只注入 b；无新增不再注入」用例（突变验证旧全量重拼下必红）。

### Removed（前端思维链显示/隐藏全局开关退役——IM 视图档取代，cr-1338）
- 「思维链：显示中/已隐藏」全局 switch（头部 ThinkingIcon 按钮 + `uiStore.showThinking` + localStorage `agentchat.showThinking`）整链删除：IM 视图档（cr-1326 dual-view）已覆盖同需求（投递事实流视角），第二套控制源退役。渲染消费点同步简化：TurnDisplayItem 删 `hiddenChainMode` 专属分支与 `visibleSteps` 门控（链体恒按 meaningfulSteps 渲染）；AssistantMessage 删 `thinkingVisible` 门控（思考区恒按内容在场渲染）；头部类名 `thinking-switch` 让位 `view-switch`（视图档开关独占样式族）。ThinkingIcon 组件文件保留（icons.ts `chain` 名内部消费），kit 独立导出面撤销。
- 测试：ui-store.test.ts 删 showThinking 持久化用例（键已废）。文档：dual-view-session-plan.md §六、webui-standard-controls.md §2.1、webui-style.md icons 节同步。

### Fixed（邮局 dispatch 失败静默吞 + ipc 无超时：done-reply 回信永挂、三壳 busy 泄漏「假运行中」，cr-1046）
- 现场：「运行跟踪」三个会话（designer~news / neko~neko / news~news）运行中十余小时——run 早已 settle（同 run 同时在 runs 与 recentSettled），news 积压 20 封轮巡信无人消费。三层根因叠加：① 子 Agent 完成回执唤醒的 run，终稿 `postReply(to=user)` 信封 uuid 沿用原会话键，邮局 registry 参与者校验判 conflict（[designer,news] 已登记 vs [news,user] 换集）→ dispatch throw；② `listenIpc` 的 onFrame reject 静默吞错不回帧（注释自称「发送方超时重发兜底」但该超时从未实现）；③ `IpcClient.request` 无超时。三层叠加 = postReply 永挂 → `driveRun` finally 永不执行 → `activeRuns` 泄漏、busy 永真、链跑队列死寂。
- 修法断根三处：① `ipc.ts` onFrame 失败（含同步 throw——原裸调直接炸 data handler）回 `__ipcReject` 错误帧 + request 识别转 reject + 缺省 15s 超时（`timeoutMs` 覆盖；orchestrator manageCall 显式传管理帧拍长，防长帧误杀）；② `postReply` 投 user 的通知 uuid 改 `pairKey(agentId,'user')` 对桶键（user⇄agent 通道语义正确；1v1 会话两键同值行为不变，registry 防线语义不动）；③ 回归锚 ipc-cr1046（错误帧/超时/谓词穿透 4 例）+ registry-cr1046（conflict 防线不放宽 3 例）+ service cr-1046（对桶键 e2e）。
- 传输层面自此闭环：任何 dispatch 失败可达发送方，`sendEnvelope` 的 10×2s 重试面真正生效。

### Fixed（发送看门狗误杀活 run：独立会话步边界空窗闪「连接可能已中断」，cr-999）
- 两根因：① single 分区权威键取 `feed.activeAgentId || sessionId`——进入独立会话时 roster 选中被显式清空（SessionList.selectSingle 互斥），回落 sessionId 匹配 `conversation/stats` 的 agentId 恒 miss，30s 采样落进步边界空窗（after-step 已关占位、下一步 delta 未到、hasLive=false）即误杀活 run + 弹红条 6s + 强制重拉，下一帧 delta 到达又自愈——「偶尔闪现又恢复」的全部形态；② stats RPC 失败按断链杀，网络瞬断同样闪红条，而悬挂探针/Dock 对账同场景均不定罪。修复：① single 键改 `singleMeta` 激活时登记的目标 Agent（agentKeyOf 同口径）；② RPC 失败不定罪、重新武装下一轮（真死 run 由探针 3min + Dock 20s 静默判死兜底收敛，行为不弱化）。回归：`send-watchdog-single-key.test.ts` 3 例（权威命中不杀 / 双空仍杀 / 拒答不杀），突变验证旧代码 2 红新代码全绿。

### Fixed（workspace/open-local 忽略会话上下文，cr-827）
- 本地打开此前相对路径恒按数据根解析，忽略 agentId/conversationId——挂载工作区的会话里文件编辑卡/预览的「本地打开」全部报「文件不存在」。定位与守卫对齐读面单源 resolveWorkspaceFile（数据根快路径 → 会话挂载工作区/Agent 基准两段推导，与 /api/workspace/raw、workspace/open-dir 同族语义）；绝对路径行为不变。

### Removed（run_code 程序卡内「工具调用」时间线退役，cr-764）
- 卡内逐条时间线（图标+工具名+简述+相对耗时条，超 8 条折叠）移除——每个子调用已由紧随程序卡的 subcall 平铺卡完整展示（图标/参数/结果/运行态），卡内再列一遍即冗余。卡内保留执行摘要徽章行：调用计数（ok/calls）、串行数、机器耗时（computeMs，title 含墙钟/冻结区间）；「被拒」徽章一并保留——denied 子调用（before-execute 被 veto，无 started/after-execute 帧即无 subcall 卡）的前端唯一可见面。数据面零改动（summary.trace 协议形状与后端收集不变，卡内不再渲染）。

### Added（运维日志面补齐，cr-740）
- 控制台输出格式化（cr-742）：cordis logger 行 label 20 宽对齐（logger-console 行 options 注入）；宿主/编排面手写诊断行统一 `HH:mm:ss [I|W|E] [src] msg` 格式（新 `host-log.ts` 出口——host/orchestrator/shell:agent 三来源可辨）；壳 spawn 加 `--no-warnings` 消 strip-types ExperimentalWarning 固定噪音（每次 boot 两行）。
- shell-*.log 运维优化（cr-741）：stderr 落盘行宿主侧盖 ISO 时标（跨日志时间线对齐——neko 锁拒绝刷屏那类现场可直接按时刻排查）；「[shell] boot 完成/失败」生命周期常态行不再刷宿主控制台（每次拉壳一行的噪音——现场已在日志）；reportStderr 死参数（恒 true 的 toConsole）随判定内聚删除。
- 壳 run 节拍上线：bootShell 订阅 loop/run-started + loop/after-run → stdout TSV run.started / run.settled（guardian 识别的既有信号，此前无生产者——.runtime/logs 里只有进程生死，无任何运行时活动记录）。字段：started = runId/conversationId/source/model；settled = runId/conversationId/finish/steps/totalTokens/elapsedMs（error run 尾带截断压平的 error 文本）。
- 宿主监护面转发 + 落盘：superviseShell 新增 onRunbeat 钩子（缺省静默丢弃），orchestrator 缺省接线滚动落 dataRoot/.runtime/logs/runbeat-<agent>.log（cap 512KB，宿主侧盖时标）——per-Agent 活动量/失败率/耗时一眼可读。
- 产品 supervisor（根 supervisor.mjs）宿主 stdio 由 inherit 改 tee：终端照常转发 + 每代宿主落 dataRoot/.runtime/logs/host-<ts>.log（对齐沙箱版先例）——终端关闭/滚屏后宿主诊断现场仍在。

### Fixed（shell-tools 任务日志流 EPERM 崩壳根修，cr-718）
- 前台命令超时 handoff 转后台时，任务日志 `fs.createWriteStream`（落 `%TEMP%`）未挂 error 监听——本机 `%TEMP%` 被杀软/沙箱瞬时拒写（EPERM）时异步 `'error'` 无监听 = unhandled event，**直接带崩整个壳进程**（10-24~27 `shell-__creator__` 日志 33 次同栈崩溃、94 次 exit=1 的现场根因；cr-665 当时核实「产品路径无 %TEMP% 写点」漏了任务日志这处）。修：`openHandoffLog` 同步预开 fd（打不开同步抛，回退 kill 语义不产生无监听流）+ error 吸收面（日志尽力而为，流级失败停写不崩壳）。
- 同域加固：后台路径 `openSync` 加瞬时占用（EACCES/EBUSY/EPERM）有界重试——cr-705/fsx 同款口径，同一环境根因的第二写点。
- 任务日志落点可注入（`ShellToolsRowOptions.logDir`）：壳 boot 装配锚数据根 `.runtime/tmp`（leftovers B3 方向）——%TEMP% 被持续拒写的环境下后台任务恒不可用（本机实测：修复验证期间后台任务因 `%TEMP%` 拒写直接启动失败，logDir 注入后经集成用例验证可用）；缺省仍 `os.tmpdir()`，行为对未注入方零变化。
- 新增回归锚 `tests/handoff-log.test.ts`：目录当日标在 Windows 上「开成功、写入时异步报错」正是崩溃现场的时序形态，旧实现下该用例直接崩 worker。

### Changed（全仓重组为单轨布局：packages/apps 收编，src/preview 双轨消除，cr-703）
- 活包全部迁入 `packages/`（src 71 + preview 49），四个应用（host/shell/ui/catalog）迁入 `apps/`；旧 `src/` 与 `preview/` 目录删除，双轨叙事终结。
- 测试套件合并：unit/integration 同一 vitest 配置（`VITEST_PROFILE` 分档），preview:* 脚本退役。
- 发布产物三入口（`dist/agentchat.mjs` 宿主 / `dist/shell.mjs` 壳 / `dist/worker.mjs` run_code worker）+ `AGENTCHAT_HOME` 资产锚（`apps/host/anchors.ts` 单源解析）。
- 遗留清单与裁决见 `docs/design/platform/cr-703-followups.md`（P0/P1/P2 与验收）。

### Fixed（连续跑测试 EPERM 根修 + 宿主 close 壳收割，cr-705）
- host e2e 数据根从相对路径 `sandbox/`（chdir 后落入 `workspace/test/w<N>/`——global setup 清理面撞 detached 壳句柄必 EPERM）改为 `mkdtemp` 绝对路径（`apps/host/tests/e2e-admin-preview.test.ts`、`e2e-title.test.ts`）。
- `bootHost().close()` 逐句柄收割 supervisors 拉起的壳（优雅停 + 强杀兜底）——此前 close 只停监护循环不杀壳，测试残留进程持句柄。
- vitest global setup 的数据根清理加 EPERM/EBUSY 有界重试 + 占用者诊断提示。

### Removed（cr-703 收尾卫生批）
- preview 数据备份 `sandbox/backup-2026-10-26-from-preview/`（802MB）：逐 agent 与 `workspace/home` 比对无内容差异（38 目录全同），确认无增量信息后删除。
- `scripts/remote-loopback-host.ts`：import 的 `ac-app` 自 cr-696 已不存在，脚本自那时起不可运行且无消费者——删除（`remote-loopback-client.ts` 保留作为对已部署 relay 的客户端探针；git 历史可找回）。

> 注：`packages/ac-retired-types` 曾在判死名单（静态 grep 零 import），实删后 typecheck 红方知 `ac-workspace` 经**模块增强**（declare module 的 ctx.agentStore/session 类型面）隐式消费——判死回滚，包保留（模块增强不显式 import，「全仓 grep 零消费」对这类形态失效，判死纪律再添一例）。

### Fixed（壳 bundle CLI 门在 .mjs 形态恒假——bundle 壳零输出直退，cr-706）
- `apps/shell/boot.ts` 的自举门 `endsWith('boot.ts')` 在 `dist/shell.mjs`（esbuild 产物）下永假，壳 bundle 被拉起后静默 exit 0——npm 包/桌面形态的壳 spawn 链从未真正跑通过。改为与宿主同款的 `path.resolve` 等价比较，dev/bundle 双形态通吃。
- 新增 `scripts/e2e-bundle.mjs` 全链 e2e（dist 宿主 → WS RPC → 建 Agent → 信封投递 → dist 壳 spawn → mock 回执落账 → 优雅退），并挂进 `release:preflight` 末步——CI 无等价面，本地预检是唯一拦截面。
- `release:preflight --clean` 的 node_modules 清理仍扫已删除的 `src/` 目录（cr-703 布局后直接抛错），改为扫 `packages/`+`apps/`+`desktop/`。

### Fixed（上下文注入行双面修复：刷新后整条消失 + 直播期位置漂移，cr-707）
- **现象（用户实测）**：① 直播——「已收到用户回复」注入卡在续跑若干步后漂到倒数第二，而不是停在注入时刻的步界；② 刷新——「已发起提问 / 已收到用户回答」两个注入上下文整条不可见。
- **根因一（刷新丢失）**：注入行只落 agent 域账本（journal → settlement 物化 `source:'inject'`），而 UI 读面 `session/history` 只投影 viewer 终稿层 + steps；`derive.ts` 显式跳过 `segment`/`inject` 行，注入行从未进入前端输入。且 `journalInject` 只写 content——`label`（UI 文案）与 `injectionId`（注入身份）只进事件，刷新即丢，无法与直播行对齐。
- **根因二（直播漂移）**：`recordContext` 先 `await journalInject`（磁盘 IO）再发事件——续跑帧（step-started/delta）可超车，注入行被后续步顶到后面；叠加 `mergeHistory` 首屏恒 `[...历史块, ...直播尾]`，每次合并把直播期的注入行整体押到历史块之后（逐步后移）。
- **修复**：① `JournalInject`/物化注入行随行携带 `label`/`injectSource`/`injectionId`，物化 `message_id` = injectionId（与直播行 `persistedMsgId` 同锚）；② 壳侧 `recordContext` 缺省铸 `injectionId`、**事件先发后落盘**、label/来源/ts 同源落账；③ 宿主 `session/history` 把 agent 域注入行（物化行 ∪ 在途 journal 行）投影为 `context` 行（label 文案 + 正文展开体 + 原 ts），插在同 run 终稿/步行之前；④ 前端 `mergeHistory` 首屏改 `mergeTimeOrdered` 时间序归并（`mergeHistoryPage` 双键去重按注入锚吃掉重复）。
- **验证**：`packages/ac-ledger` +1（物化行身份/文案/原 ts/真序位）、`ac-shell-conversation` +1（事件锚 + 物化同锚同文案）、`ac-host-webui` +1（session/history context 行投影）、`ac-client-ui-conversation` +4（时间序归并 / context 行→注入卡落回段行之间 / 同锚去重）；真实历史会话隔离数据根活体读面复验通过；typecheck / webui:typecheck / test:unit / check:deps / test:integration / `pnpm test` 全量（2430）全绿。

### Fixed（独立会话整行前端面消失根修：行 client 半边 default 出口被误判死代码删除，cr-487）
- **现象**：`ui-singles` 行整片前端面静默消失——独立会话列表（主侧边栏 sessions 面板）、独立会话视角（single，order 40）、会话头动作族（归档等）全部不出现；浏览器 console 仅一行 `[boot-graph] 行 "ui-singles" client 模块缺省导出插件（default apply）——跳过`。
- **根因**：cr-459（10-15）精简按「全仓 grep 零消费」判死，删掉 `ac-client-ui-singles/client/index.ts` 的 `export default singlesClientPlugin;`——全仓 10 个消费点确实全走具名出口。但真正的消费方是 **boot graph 的动态 import 装载面**：`bootGraph.ts` 的 `loadEntry` 只认 `mod.default.apply`，具名出口再全也不算装载面，静态 grep 永远扫不到这条边。全仓 31 个 `ac-client-ui-*` 行 client 半边中，唯此一处缺 default 出口。
- **修复**：恢复 default 出口（附契约 why 注释：此出口是装载面本体、grep 判死会漏），并补两道回归锁——① 真装载器路径回归（fake 图 + 真 `rowClientLoaders` 动态 import 装载 ui-singles，断言 `ctx.singleBoard` 与三处席位真实落位、且无「缺省导出插件」warn——现居 `apps/ui/tests/boot.test.ts`）；② 跨行结构锁（逐行断言行 client 入口具 `export default <标识符>`，注释剔除后静态扫零模块求值——cr-703 布局后由 cr-706 在 `apps/ui/tests` 重建，见下）。
- **判死纪律补注**：行 client 半边入口的 default 出口属**外部装载契约面**，「全仓 grep 零消费」不构成死代码证据；同类入口（boot graph 动态装载的模块入口）判死前须查动态 import 消费面。

### Fixed（子 Agent 发起后父⇄子自动互答停不下来：防自激预算改信封权威 + 回信直投，cr-710）
- **现象（用户实测）**：agent 发起 subagent 后，父会话与子 Agent 会话反复跑 run、LLM 调用停不下来；数据根账本可见 `run-reply-` 前缀逐跳累加（`__creator__`⇄`sub-vu8n98` 21:42–21:47 连跑 3 轮/侧）。
- **根因（两处）**：① `ac-shell-conversation` 的唤醒裁决用的是 `ConversationMachine` **内存计数器**（壳代起 3、run 收束 -1），而信封携带的 `budget`（协议 A1/F-8：类 TTL/hop-count）只用于 inbox 判定——壳换代 / restart / idle 收割后计数归零，互答链每代重获满额；② 子壳以 `<parent>--<child>` 端点注册 ipc，但回信用裸子 id 寻址，宿主可达表恒缺席 → `ensureHook` 为裸 id 自动物化一个同 id 的顶层**幽灵身份**（`agents/sub-*/config.json` 仅 `{id}`），回信误投给幽灵并让互答跨身份延续。
- **修复**：① 唤醒许可改**信封 budget 权威**（`plan({ budget })` 取 `budgetAfterReceive` 结果，机器不再自持计数器、`runSettled` 不再扣预算）；user 直发重置满额仍走 `budgetAfterReceive` 单源。② `ConversationService.postReply` 命中本壳在管子 Agent（句柄 ∪ 物化清单）时经 `subagents.deliverToChild` 直投其 ipc——在管句柄直投，父壳换代后按子壳 `activation.lock` 的 transportHint 直投；子壳已退出则丢弃并留 stderr，不再投邮局拉起幽灵身份。③ async spawn 的忙态收敛：`markSettled` 在回信直投/`await` 命中新终稿时回落 `busy` 并 emit `settled`——此前只有 sync/stop/exit 清忙，子 Agent 看板常亮 running（会话「看起来不结束」）。
- **验证**：`state.test`（信封 2→1→0 逐跳收敛 + 新机器重放同额度）+ `ac-shell-conversation/tests/service.test.ts`（budget=0 零 LLM 调用、换代重放同款；子 Agent 回信直投不触邮局）+ `ac-shell-subagent/tests/service.test.ts`（在管句柄直投 / 换代活锁直投）新增回归锁；typecheck / check:deps / test:unit / test:integration 全绿。

### Fixed（子 Agent 完成回执落点修正：不再唤醒父⇄子会话，结果回到发起会话，cr-711）
- **现象（用户提问）**：subagent 首轮终稿结束后，为什么没有作为回复注入发起的 `agent⇄user` 会话，而是唤起了 `agent⇄subagent` 会话并继续互答？
- **根因**：子壳终稿走 R-2「终稿回复 = 一次普通 send」，信封 `uuid = parent~child`、`sender = 子`；父壳只认 `env.uuid` 当会话键，于是唤醒对桶并再回信。发起会话键从未被捕获（subagent 工具 `execute` 只取 `args`，丢弃 `call.conversationId`），也没有完成通知通道（对照 `notifyLateReply`/旧 job-wakeup 的正确形态）。
- **修复**：① 任务信封 `payload.replyConversation` 携带工具调用所在会话键，子壳 `postReply` 原样回带；② 父壳收信识别「本壳在管子 Agent」= **完成回执**，不进会话机（对桶只落账），把终稿作为一条来自子 Agent 的消息转投发起会话（`replyTo=user`，本壳终稿面向用户、不回投子 Agent；通知 requestId 幂等防重启重放）；③ 通知 `entry` 加 `budget`/`notice` 入参，`makeEnvelope` 补 `replyTo` 初始化缺口；④ 工具提示语改为「完成后结果会自动回到本会话」。
- **验证**：新增回归锁——完成回执对桶零 run + 发起会话一轮 + 重放幂等 + sync/waitMs 不重复通知 + 任务信封 replyConversation 往返；真父壳/子壳/邮局 e2e（`sandbox/repro-subagent-completion.ts`）PASS（子 1 轮 / 对桶父 0 轮 / 发起会话父 1 轮 / 无幽灵身份）。
- **附带报告**：`docs/design/archive/session/collab-delivery-gaps.md`——`send_agent`（`agents.has` / `session.history` / deliver 不看 `to` 三处断点）与 `send_group`（壳内无 group 服务 + 成员流串键/回声链）现状与待裁决方案；本轮未改。

## [0.8.16] - 2026-10-08

### Fixed（Agent 创建缺 id 报错根修，cr-307）
- **现象**：引导页（首启向导第 4 步）创建 Agent 报「缺少 agent id」无法完成。
- **根因**：后端 `agents/create` 契约要求 create 必带 id，但三个前端创建面（引导页 AgentStep / AgentList 快建 / 设置面板）均不传 id——AgentList「留空自动生成 UUID」的承诺从未在服务端落地。
- **修复**：服务端 create 缺 id 时自动派生——name 生成 slug（如「My 助手 Bot」→ `my-bot`，纯中文名不可 slug 时 `agent-<时间戳>` 兜底），撞已存在 id 自动追加 `-2`/`-3` 后缀。三处创建面一次修复，前端零改动。

## [0.8.15] - 2026-10-08

### Added（移动端 AgentChat Remote 首发发布链，cr-306）
- **mobile.yml 工作流**：`m*` tag 独立触发（与桌面 `v*` 互不干扰）——webui 构建 → sync-webui 双落点 → cap sync → gradle assembleDebug → APK 上传下载服务器 `/downloads/mobile/<ver>/`，`gen-manifest --product mobile` 生成独立 `mobile-manifest.json`（--keep 3 防膨胀）。APK 为 debug 签名（v1 阶段未做发布证书）。
- **gen-manifest 产物线维度**：`--product desktop|mobile`（缺省 desktop 行为不变）+ `--base-url`（mobile 线 url 直出下载面绝对地址——安卓更新条直接打开）+ `--out`。

### Changed（下载页重构：仅最新版 + 双下载项 + 平台默认判定，cr-306）
- 不再列出旧版本——每产物线只展示最新版；`--keep 3` 已在服务器侧退役旧目录，页面与保留策略对齐。
- 左右双下载卡：桌面端 AgentChat / 移动端 AgentChat Remote（窄屏单列堆叠）。
- 桌面卡按访客平台默认选中 Windows/macOS/Linux（UA 判定，iPad 归 macOS 下载），平台段控可切换；主按钮 + 全部安装包折叠清单（sha256 复制保留）。
- 下载页风格与项目统一：webui-kit tokens.css 双主题令牌子集（深空 Nebula / 晨曦 Aurora，系统偏好自动切换）——靛蓝主色、卡片层级、圆角三档、焦点环。
- 服务器侧：nginx 增 `/mobile/manifest.json` 别名；CSP script hash 随新页更新。

### Changed（ac-sap-adt 引擎升级 @nefevcore/abap-adt-core 0.11.0 → 0.12.0，cr-225）
- **依赖**：`ac-sap-adt` 的 `@nefevcore/abap-adt-core` `^0.11.0` → `^0.12.0`（0.x 下 `^` 不跨 minor，需显式改 specifier）；`pnpm-workspace.yaml` 供应链豁免三行（core/mock/protocol）追加 `0.12.0`；lock 同步为 registry 条目。
- 纯引擎换代零适配改动：typecheck + check:deps + 域 20 测试 + reserved 占名对账 2 例全绿（工具面 32 个不变）。插件本体（独立仓库）已同步发版。

### Fixed（Token 用量柱状图四修：堆叠实装 + 轴刻度/间距 + 顶部圆角，cr-217）
- **堆叠从未生效（根因取证：canvas 像素采样）**：`barPaths` 各段画的是 0→累计值的完整矩形，而 uplot 序列绘制序 = 数组正序——后画序列把先画序列整段盖掉，双图（按消耗/按模型）实际只显示末段单色柱。修法：每段画自己的区间 [prevCum, cum]（新增 cumPrev 矩阵），零值段跳过。
- **重复日期（近 7 日实发）**：类目少时 uplot 生成 0.5 步长小数刻度，`Math.round` 后相邻刻度撞同一类目索引 → 同一日期连显两次。修法：values 里非整数刻度置空。
- **轴标签与柱体重叠**：axis gap 0→4，柱底与日期标签留出呼吸空隙。
- **顶部圆角**：堆顶段上缘两角 r=3 圆角（arcTo，柱宽过窄自动收缩），下缘直角与下方段无缝衔接。
- **堆叠顺序勘误（当日二修）**：uplot 数组正序 = 绘制序 = **视觉自下而上**（首项画堆底、末项画堆顶）——初版 `isTop` 误判数组首项为堆顶，圆角画到了堆底段上缘。已改末序列判定，并连带修正模型视图序列排布（「其他」垫底 = 数组首位，named 段往上）与 tooltip 行序（倒序遍历，列表第一行 = 堆顶段）。
- **第二图 tooltip 错层**：`renderChartTipAt` 里 `chartInstance ?? modelChartInstance` 恒取主图，「按模型」图悬停显示的是「按消耗」的数据（弹层标题都是日期+缓存三段）。修法：tip 回调改为携带各自图表实例 `(u2, idx)`，闭包绑定。
### Fixed（Token 用量面板：数值单位与图表日期轴两修，cr-216）
- **B 档约化**：`formatNumber` 补十亿档（2 位有效数字 + 尾零修剪）——8685M 级总量原显示 `8282.3M`，现 `8.28B`；K/M 档顺带修剪 `1.0K` 式尾零。
- **日期轴叠压**（根因取证）：uplot 1.6 轴刻度画在 canvas 上（非 DOM），组件里 `.u-x .u-valu` 斜排样式针对不存在的类名从未生效；`09-01` 式标签（≈33px）在 panel 窄容器（230px/7 刻度 ≈ 30px/格）互相叠压成「日期错乱」观感。修法 = 标签去前导零（`9-1` ≈ 20-26px，余量充足；tooltip 保持完整日期），axis size 回落 30，死样式清理并留注（防后人再走 CSS 斜排弯路）。

### Changed（Token 用量面板控件 kit 化，cr-215）
- **标准件替换**：日期范围下拉（两形态）迁 kit `Select`（弹层与全站下拉同语言，键盘可达）；自定义日期输入迁 `Input type=date`；「应用」按钮迁 `Button primary sm`；「包含 user / self 流量」勾选（两形态）迁 `Checkbox`；panel 头刷新钮（⟳ 文本钮）迁 `Button ghost sm` + loading spinner（与 modal footer 同语言）；panel 页签条迁 `Tabs line`（`:deep` 覆盖均分两格）。
- **配方清理**：`.range-select`/`.range-date`/`.range-apply`/`.tup-refresh`/自建页签条与 `.cloud-toggle` 的 input 样式全部退役（态样式由 kit 自持），面板只保留布局类。

### Fixed（用量弦图：切换统计范围不重绘——by_pair 补日期维度，cr-214）
- **根因**：弦图数据源 `by_pair` 是后端全历史聚合（无日期维度），前端 `filterUsageRange` 只过滤 `by_day`/`by_day_llm`——切统计范围后 `by_pair` 不变，`renderCloud` 的 cloudKey 守卫正确判定「数据未变」跳过重绘（柱状图会变、弦图纹丝不动）。守卫没错，错的是数据面缺维度。
- **修复**：对齐 `byDayModel` 范式补交叉维——`ac-usage` 新增 `byDayPair()`（行级 day × 端点对分桶；端点对分类自 `byPair` 提取为单源 `classifyPair`），`usage/tokens` RPC 透出 `byDayPair`；前端 `filterUsageRange` 按窗口从 `by_day_pair` 行求和重建 `by_pair`（total 降序同后端口径）。旧后端无此维时 `by_pair` 保持全量近似不误杀。cloudKey 指纹纳入 `by_day_pair`。
- **范围语义**：`by_day_pair` 在账号有全历史流水的部署上随 boot 回读重建——历史数据的弦图范围过滤同样生效。

### Changed（文件编辑面板：diff 行三列底色统一 + 上下文行主色，cr-93）
- **底色统一**：cr-91 的符号列加深（0.2）/行号列减弱（0.1）独立底色退役——行底色（add 绿 0.13 / del 红 0.14）铺满三列，分界线保留切块但色带连续，去割裂感。
- **上下文行正文**：灰三级弱化（tertiary + opacity 0.75）改 `--color-text-primary` 主色（与「当前内容」视图同基准）——深底上可读性优先。

### Fixed（文件编辑面板：diff 三列解析容错 CRLF——\r 残留致正则失配全落 ctx 容错分支，cr-92）
- **现象**：CRLF 文件（如 CHANGELOG.md）的 diff 行整行落 `fe-ctx` 容错分支（符号/行号列空、正文含 `+ 12 ` 前缀整串、无行色）——cr-90 三列解析在 Windows 行尾文件上失效。
- **根因**：`split('\n')` 后行尾残留 `\r`，`.` 不匹配 `\r` 且 `$` 锚不中 → `DIFF_LINE_RE` 失配。旧单列渲染 `\r` 不可见故从未暴露。
- **修复**：解析入口剥行尾 `\r` + 正则尾部 `\r?` 双保险；可选捕获组缺席时 `String(m[3])` 归空串（`- 5\r` 形态行号后无内容）。

### Changed（文件编辑面板：diff 三列成块视觉增强，cr-91）
- **成块着色**：cr-90 三列拆分后各列仍无独立视觉——现符号列/行号列/正文列成块：符号列底色随行变色且加深（add/del 各自色系 0.2）、行号列弱同色底（0.1）+ 与正文列间 1px 分界线、行底色加浓（0.13/0.14）。视觉上「符号块 | 行号块 | 正文块」三段分明，增删行一眼可辨。「当前内容」视图（plain）三列均无 diff 着色。

### Changed（文件编辑面板：diff 行三段分块——符号/行号/内容三列，cr-90）
- **三列渲染**：diff 行从「`+ 12 内容` 一整串」拆为独立三列——符号列（`+`/`-`，12px 定宽）、行号列（右对齐 + 弱化着色 + 右距，`user-select:none` 防复制误选）、正文列（flex:1）。解析层（`parseDiffLine` 正则拆分）记忆化一次完成，模板三 `<span>` 直出。「当前内容」视图符号列恒空（cr-89 语义保持）；`...` 折叠分隔行与截断提示行跨列占位（正文列起）。纯函数层输出形态不变。

### Added（文件编辑面板：diff 自动换行开关 + 「当前内容」视图去 diff 着色，cr-89）
- **自动换行**：抬头工具行新增换行 icon 开关（`wrap-text`，缺省关 = 横向滚动；on 态主题色高亮——预览页 `fpt-icon-btn.on` 同形态同语义）——深行 diff 对照免横向拖动。
- **「当前内容」视图**：全文渲染原为逐行 `+` 前缀（整屏绿字绿底难读）——解析层（`diffLinesByPath`）对 content 视图剥 `+ ` 符号（行号保留）+ `fe-plain` 着色（正文 `--color-text-primary` 常规色、无绿底）；diff 视图（总览/单次编辑）的 +/- 着色不变。纯函数层 `diffOfContent` 输出形态不变（`+ N text` diff 约定 + 单测锁定）。

### Changed（文件编辑面板：编辑时间线退役 + diff 填满高度，cr-88）
- **时间线退役**：抬头工具化（cr-86）后版本下拉（含 #N·时间·动作·±N 文案 + ⟂ 分组）与上一/下一版本步进已完整覆盖「浏览/直达某次编辑」的入口，纵向时间线成为纯冗余——整块移除（模板/CSS/`timelineRowsOf`·`segmentByCallId`·`stepStatByCallId`·`eventLine`·`jumpToStep` 及 `FileEditEvent` 导入）。
- **diff 填满高度**：`.fe-body` 不再整列滚动，`.fe-diff` `flex:1 + min-height:0` 吸收剩余高度、自带滚动（`max-height:360px` 定高退役）；工具行/元信息/提示行按内容收缩。渲染 400 行截断护栏保留。

### Changed（文件编辑面板抬头工具化：折叠卡列表 → 单文件视图，cr-86）
- **形态重构**：面板从「逐文件折叠卡列表」改为「固定抬头工具行 + 单文件视图」——抬头 = 文件下拉（最近编辑序、同基名多文件附目录段消歧）+ 版本下拉（初版→终版 / 当前内容 / 单次编辑 #N，callId 锚定 + ⟂ 分段分组）+ 上一版/下一版本步进 + 本地打开（icon 钮三态）；下方 = 选中文件元信息行（完整路径/徽章/±统计）+ diff + 编辑时间线。折叠卡机制（expanded/toggle/卡头卡体壳）退役。
- **选中态语义**（承袭 2026-09-23 裁决）：默认选中首文件只是初始形态——流式刷新不抢走用户正在看的文件；选中项自清单消失回落首项。版本视图选中态 per-path 记忆保留（切回文件恢复上次视图）。
- **机制层零改动**：lazyDiffs 由「展开卡集合」收敛为「选中文件单员」（更轻）；防抖管线/快照 RPC/时间线/断链提示全保留。
- **测试**：file-edits-live-refresh 第二用例改锁新选中态语义（selected/selectFile/流式不抢选中）；选区注册与 e2e 测试不受影响。

### Fixed（PTC 程序化失效：DeepSeek 越面结构化幻觉直调——loop 请求面硬闸，cr-5）
- **事故**：editor~user 会话（tc-programmatic 覆盖已落盘、请求面收窄为仅 run_code）下，模型稳定无视程序化纪律，逐轮直调 read/glob/memory_grep 等面外工具——run 全程经典模式，run_code 永不出现。
- **根因**（llm-req/resp 两侧探针实锤）：DeepSeek 推理端**不校验 tool_calls 函数名是否在请求 tools 列表内**——750K token 经典直调历史浸泡下，模型模仿历史模式点名面外工具，provider 照单生成结构化调用（provider id 照常铸造）；而执行面（loop → tools.execute → ac-security）只做能力门禁不做请求面校验，越面调用全部放行——「请求面收窄」对 LLM 只是建议面，不是强制面。
- **修复**：`ac-agent-loop` 工具执行点落**请求面硬闸**——LLM 发出的工具名不在 request.tools 且在本 Agent 能力面内（sessionCapsOf ∩ toolAllowedFor，与 router 同口径）= 收窄越面，不执行、回填带引导的纠错结果（面内可用工具清单 + 程序化模式正确入口「请改用 run_code 编排调用」），模型 ReAct 自愈回落（实测引导后正常走 run_code 编排）。放行三支：请求面内 / 不在能力面（admin 自举工具 interrupt 链路既有语义——首版「已注册即拦」误杀 install-plugin 自举，install-flow 集成测试当场抓住后修正）/ run 期间动态进面（插件安装中途启用，注册面−run 起始基线的差集）。request.tools 未定义（全注册面语义）不判定，零行为变化。越面拦截打 warn 日志（run/step/拦截名/面内清单）。`ac-agent-loop` 新增 ac-agents 依赖（sessionCapsOf/toolAllowedFor 单源复用）。
- **测试**：loop.test.ts +2（事故形态复现：幻觉点名 memory_grep → 拦截不执行 + 纠错文案含引导 + 模型收到纠错后续步收束；tools 未定义不判定）。验证：root tsc + check:deps + 全量 unit 2181 + integration 555/556（唯一失败 portb-e2e helper 为先于本次改动的存量问题，stash 对照验证）。

### Added（browser 工具 CDP 直连化——M1–M3 一次落地，src/docs/browser-cdp-plan.md）
- **执行层替换**：browser 工具从「Python + playwright 守护进程」改为 Node 原生 CDP 直连——桌面分发零 Python 依赖（Windows 宿主必装 Edge = Chromium）。三层一次落地：执行层（client/launch）+ 感知层（elements 索引 + click-by-ref + read 正文抽取）+ 诊断层（logs/response_body 环形缓冲 + marker 游标）。
- `ac-cdp-core`（新纯库，零 cordis）：ws 客户端（命令 id 配对天然并发——FIFO 队列退役、flat session 路由、单命令超时不重置连接）；浏览器拉起（Chrome→Edge→PATH 探测链、`--remote-debugging-port=0` + DevToolsActivePort 轮询〔消自选端口竞态〕、树杀 taskkill /T /F、Emulation 一致性初始化 UA/locale/timezone/viewport）；页面会话（诊断环形缓冲只记 method/url/status/耗时——默认不记 header 防 cookie/token 入上下文；弹窗自动 dismiss）；感知（DOMSnapshot 交互元素索引 `[n]` 编号 + 正文密度抽取 markdown 化）。
- `ac-web-tools`：browser.ts v2 保留生命周期骨架（惰性启动/boot 超时/世代计数/dispose 杀进程——C4 语义全保留），「杀 Python」换「树杀 Chrome + 关 ws」；动作级互斥锁（导航/快照原子性）；action 目录 9→17（open/read/elements/click/hover/type/press/scroll/wait/screenshot/logs/response_body/tabs/content/html/eval/close——content/html 为退役别名）；tier 归层：诊断动作（logs/response_body/tabs）全 observe 层——观测不提层。`Network.getResponseBody` 仅 loadingFinished 后可取（协议硬约束，pending 如实拒绝）。
- **Chrome 136+ 硬性不变量落地**：自定义 `--user-data-dir` 不是可选项而是调试端口开关生效的前提（默认目录静默忽略）；profile = workspace 数据根 browser-profile/（ephemeral：boot 清空、dispose 删除）。
- **前端**：ToolResultBrowser 卡新 action 展示——元素索引、日志双分栏（console/network，error 红显）、标签页清单、read/scroll/wait/response_body 摘要行。
- **退役**：browser_daemon.py（分发源 + 运行时副本全删）、workspace 分发逻辑与 browserDaemon 选项、web-tools 的 command/scriptPath 配置面。
- **测试**：ac-cdp-core 18 例（fake CDP ws server：配对/超时/断线/域启用/Emulation 断言/诊断缓冲语义/responseBody 门槛/感知夹具）；web-tools 19 例重写（fake endpoint 注入替换假 daemon，同构手法）；workspace 首启断言调整。验证：root tsc + 全量 unit 2163 例 + integration + smoke + webui:typecheck + check:deps 全绿。
- **真机首测事故修复（Agent 会话实测暴露的三个 fake 盲区）**：① 探测链环境变量键名错误（`PROGRAM_FILES_X86` → 实际 `PROGRAMFILES(X86)`）——真实 Windows 找不到 Edge 落 PATH 兜底，且 spawn ENOENT 不伴随 exit 事件导致 60s 空等超时（error 事件单独监听 fail-fast）；② Edge/Chrome 启动器进程 fork 真浏览器后 code=0 自退是常态——即退判定只对非 0 码报错，关闭改 `Browser.close` 优雅关（killTree 的 pid 此时无效）+ `removeProfile` 重试容忍（Windows 句柄延迟释放）；③ DOMSnapshot 协议形态纠正——真实响应是扁平索引数组（`documents[0].nodes` 平行数组 + 文档级 `layout.{nodeIndex,bounds}` + `textValue` 字段），非嵌套树；按真机抓包重写 perceive（parentIndex 重建树 + layout 倒排 bounds）。真机端到端全通：launch 850ms → navigate → read 正文抽取 → elements 索引 → click-by-ref 真实导航（example.com → iana.org）→ 网络流捕获 → 截图。

### Added（输入框「实验性 → 浏览器」档位钮——browser 会话级授权，独立会话接入通路）
- **动机**：browser 工具的 browser-tier 授权此前只能经 Agent tags 配置（抉择组），独立会话（singles）无便捷入口——会话级档位钮补齐（与提权/工具调用模式两钮同族形态）。
- `ac-conv-settings`：契约新增 `browserTier` 键（'observe' | 'manipulate' | 'inject' | 'disabled'；无键 = 跟随 Agent tags；键面同 toolMode 口径——全形态会话含 singles sid），get/set 白名单同步扩键。
- `ac-web-tools`：分层门禁（tool/before-execute）消费会话覆盖——disabled = 本会话整体禁用（优先于一切）；observe/manipulate/inject = 只升不降的临时授权（Math.max 与 tags 档合成）；门禁错误文案补档位钮指引。
- `webui`（ChatInput）：工具栏重排为「模型 → 提权 → 工具调用模式 → 实验性」；「实验性」钮为**两级菜单**——一级 = 实验项入口（当前仅「浏览器使用」，预留后续实验能力扩展位），二级 = 浏览器五档（默认跟随〔detail 显 Agent tags 实际档〕/只读浏览/交互操作/JS 注入/禁用）；选择即写 conv-settings（失败回滚），挂载/会话切换回读；禁用态删除线警示、授权态强调色。
- **前端目录驱动（实验性菜单去写死）**：键定义扩 UI 元数据（group/label/order/options 值文案——数据面住 owning 包 BUILTIN_KEYS + registerKey）；web-api 新增 `conv-settings/keys` 目录 RPC（只出 group:'experimental' 的 UI 键，tags/catalog 同款软依赖）；ChatInput「实验性」一级菜单改目录渲染——browserTier（保留 Agent tags 联动钩子）与注册扩展键（通用形态：入口 → 跟随项 + enum 档位列表，值文案取 options）统一从目录出，插件 registerKey 的新键**自动出现在菜单**，前端零改动。browserTier 选择**持久化继承**（composePrefs 新键——选择即存偏好，新会话挂载无显式覆盖时回放偏好并落该会话 conv-settings，toolMode 同款继承语义；'' 跟随态合法记录值、新会话不继承）。
- **Fixed（档位不生效 → 键域注册制三层裁决）**：web-api 的 `conv-settings/set` RPC 手抄键清单只透传 model/toolMode，前端写入的 browserTier 在 RPC 边界被静默丢弃（真机首用发现）。三层根治：① **RPC 边界泛透传**——只守形状（patch = plain object、值 = string | null），不再复制键清单；② **键域单源住 conv-settings 服务面**——内置四键表化为数据（BUILTIN_KEYS）+ 统一 isValid 枚举校验（readSettings 回读同校验）；③ **`ctx.convSettings.registerKey` 注册制扩展面**——生态插件行贡献会话覆盖键的正路（值域枚举与内置键同一管线，注册即归属〔fiber.effect——插件卸载自动回收〕，撞名 fail-loud，未注册键静默清除），后续插件的模式键无需改 owning 包源码、零 RPC 改动全链穿通。`ConvSettings` 契约加索引签名尾巴（扩展键以 string 值透出）。测试 +4：注册键写/读/删全链 + 撞名/未注册兜底 + 卸载回收 + RPC 三层穿透。
- **Fixed（会话授权的可见性断层——第二轮真机发现）**：browserTier 落盘正确但无 tags 的 Agent **看不到 browser 工具**（Agent 只能用 pwsh 自救抓网页）——根因：会话授权此前只作用于 web-tools 动作分层门禁（before-execute，在工具已可见之后），而工具**可见面**由 capabilitySetOf（requiredTags 判定）在 router/list_tools 处先行过滤，无 tags 即被滤掉，授权根本到不了执行层。修复：`ConvSettingsKeyDef` 增 **grants**（值→等效能力标签映射——browserTier observe/manipulate/inject → web+observe/…/…+inject，插件键自动同构）；`ac-agents` 新导出 **`sessionCapsOf(ctx, agentId, conversationId)`**（capabilitySetOf + conv-settings grants 注入；**受限调用方兼容**：agents/convSettings 均经 ctx.get(name, false) 软取——受限 ctx 直接属性访问会抛 without-inject，run_code 投影面即此场景）；LLM 工具面五决定点全部换用——router execute、web-api agents/tool-defs、collab-tools list_tools、**ac-run-code 投影源（resolveEffectiveTools——第三轮发现：SDK 投影块手工合成 caps 未走会话注入，标准模式下模型从投影得知的可用工具不含 browser 而拒绝使用）**、ac-security 执行门禁（可见与执行同口径）。测试 +1：无 tags Agent + 会话授权 observe → browser 进工具面且他会隔离。

### Fixed（审查修复：图标注册缺失 / 死 CSS / 快照面与门禁单源收尾）
- **webui-kit 图标注册表补 9 个新用图标名**（flask-conical/puzzle/circle-dot/eye/list/mouse-pointer-2/arrow-down/app-window/circle——ChatInput 实验性菜单与 ToolResultBrowser 动作元信息此前全部兜底成 info 象形）；ChatInput 实验性按钮 disabled 态接线 `browser-disabled` 样式（删除线警示，此前死 CSS）；浏览器档跟随项图标换已注册的 globe。
- **browserTier 写口 bump 快照**：ChatInput 写 conv-settings 成功后 `store.setConvBrowserTier`（同 convToolMode 口径）；TokenGauge 提取 `refetchOverhead()` 并 watch 两快照——面板开着时工具 schema 进/出即时重取固定开销。实验性键目录拉取失败可重试（重开菜单即重试，rpc 暂时性失败不再空到刷新）。
- **ac-web-tools 分层门禁换 `sessionCapsOf` 单源**：grants 注入后 caps 天然含会话 tier 标签，手工 caps 合成 + 三行 Math.max 补偿退役（授权 = grants 并集，语义不变）；ac-agents 由 devDependencies 升 dependencies（值导入）。README convSettings 契约行与包条目同步注册制/browserTier 面。
- **subagent 装配点补 `sessionCapsOf`（第六决定点漏网，审查发现——与本轮 run_code 投影盲区同构）**：子 Agent 信封装配的工具可见面仍用无会话注入的 `capabilitySetOf` 合成，父会话 browserTier 授权进不了派生身份的工具面（无 tags 子 Agent 看不到 browser）。修法一行：`sessionCapsOf(this.ctx, rec.id, item.conversationId)`——loop 步载体出生即带 conversationId，可见面与 ac-security 执行门禁同口径（可见即可执行，无新断层）。测试 +1：无 tags 派生身份 + 会话 browserTier=observe → browser 进子 Agent 工具面；无键会话仍不可见。
- **测试桩契约面修正（修回 89d02ea5 lint 清零后的 4 处 integration 既有红灯）**：rpcStub 的 `runs/snapshot` 空态补三数组（消费方 `s.running.map` 直取无兜底）；clients-runview 三处裸 stub 补 `onEvent` 必填成员（rpc 契约面在 `ac-client-runtime/rpc.ts` 为必填——桩未跟契约走，非产品回归）。

### Fixed（grep/glob 同步 IO 冻结宿主事件循环）
- 根因：fs-search/glob-core 全链同步 IO（readdirSync/readFileSync/readSync）在主线程执行，宽搜索（实测仓库根 1.1 万文件/550MB）把事件循环压成 82s 连续同步块——web-server/ws-bridge 同循环，界面全程无响应。
- `ac-glob-core`：walkFiles 异步化（fs.promises 逐目录让出）；`ac-fs-search`：glob/grep/searchFile/suggestSiblingDir 全部同步 IO 转 async。遍历序/结果集/界顶语义不变；实测 maxEventLoopGap 82s→21ms，大目录墙钟 82s→31s（线程池重叠 IO）。

### Fixed（shell timeout clamp 透明化）
- 根因：传入 timeout 被 maxTimeout 截断时无任何标注——「反复调大 timeout 无效」盲调循环（周样本 19/32 次）。
- `ac-shell-tools`：截断发生时 error 文案与 `timeout_clamped` 字段（requested/effective/max）显式标注；timeout 参数 description 补毫秒单位与缺省/上限说明；`ac-run-code-core` SDK 指引同步（长任务优先 background 显式后台）。

### Changed（todo 工具 action 缺省推定）
- 根因：实测近一周 todo 调用失败样本全部源于同一形态——程序化模式 `tools.todo({ todos })` 直传漏 `action`（不走 schema 门，required 拦不住）被「未知 action」拒绝；携带 todos 的语义无歧义（必为 write），直拒无增益。
- `ac-todo`：execute 层 action 缺省按携带面推定——带 `todos` = write、其余 = read；schema `action` 移出 required，工具 description 同步缺省语义。

---

## [0.8.14] - 2026-09-24

### Added（run 身份贯通——runId/stepId 全链发证，流式帧按键路由）
- **诊断**（`src/docs/feed-identity-overhaul-plan.md`）：渲染重复卡片 / subcall 挂靠异常 / 流式性能三类问题的共同根源 = 各层用位置/名字/内容前缀互相猜测身份。本批按该方案实施根治：run 级事件的稳定身份贯穿全链。
- `ac-agent-loop`：`run()` 入口缺省铸造 `runId` 塞回 request（调用方自带则沿用）；步收束盖 `stepId`（= runId:index）——run-started/after-run 载荷、步级 envelope、llm 流式 meta、ToolCall 全系携带同一值。
- `ac-llm`：`LlmStreamMeta` 增 runId/stepId（dispatch 剥离，不进 provider 请求体）。
- `ac-session`：`SessionStepRecord` 落盘透传 stepId；run 键优先取 loop 的 runId（跨层对账零翻译）；run_code 子调用补行优先记 `call.runId`——前端宿主定位零前缀扫描。
- `ac-run-code`：内部变量 runId 改名 execId（消歧义）；子调用 ToolCall 透传宿主 runId。
- 前端 feed：直播行 stepId 驻留载体 + carrier 索引——delta 帧 O(1) 直达步载体；历史合并同键互认（按键配对取代内容前缀猜测）。
- `ac-singles`：readRecord mtime 元数据读缓存（379 会话 list 从 ~19ms/250ms+ 降到 stat 级）。
- 测试：identity-throughput（键控链路）+ regress-phase-window（相位窗口回退）。

### Fixed（大会话切换卡顿终修——DOM 构建主体）
- **根因**（1.28MB/470 步/923 工具卡会话实测，逐层排查：服务端 records ~50ms / WS 传输 ~50-90ms / 数据管线 ~10ms / **DOM 构建 ~1s+ 主体**）：三层漏网——① turn 层窗口化无效（470 步装在 8 个 run、全会话仅 ~20 turn，INITIAL_WINDOW=24 盖住全部）；② 重挂路径窗口化不触发（watch 无 immediate → 全量单帧挂载）；③ 链折叠只是视觉隐藏（chain-body v-show 照样全量构建 + markdown 渲染——「每次切换都卡」的真正主体）。
- `TranscriptList.vue`：watch immediate（重挂即窗口化）+ fullyMounted 实例级记忆（同实例切回零重建）；首载只挂尾部 24 turn 不自动补挂；用户上翻分帧补挂（16ms 让出主线程）。
- `TurnDisplayItem.vue`：chain-body v-show → v-if——折叠 = 不构建，展开才付费（流式轮恒展开不受影响）。
- scroll-clamp：内容高度变化帧的方向判定豁免——scrollHeight 塌缩被钳制的 scroll 事件不得误判为用户上翻（否则自动跟随被杀 + 视口钉在中部）。
- viewer-anchor-order：首屏合并的未落盘 viewer 消息保护拷贝按时间戳插入（修「首条 user 消息跑到最后」错位）。
- singles 前端（`ac-client-ui-singles`）：`singles/updated` 帧增量合并（mergeUpdate 零 RPC，全量 refresh 只留重连兜底）；create/update/fork/archive 直接用 RPC 返回值激活——拆断「点新建 → 卡 → 进入」串行链。

### Changed（webui 构建提速——@vue-office 三包 UMD 移出 vite 构建图）
- @vue-office/{docx,excel,pptx} 是 UMD 单文件产物（excel 1.6MB、pptx 1.3MB，已 minified），进构建图后每次 build 重新 parse+minify 占约 2/3 时间——**webui build 33s → 11s**。
- `scripts/sync-office-vendor.mjs`：三包 lib/index.js 直拷 `src/webui/public/vendor/`（幂等 MD5 比对；校验 lib 与 lib/v3 一致防 postinstall vue 档切换被绕过）；挂载 webui / webui:build 前置。
- `officeVendor.ts`：浏览器侧动态注入 <script> 读全局（UMD 全局名 vue-office-{docx,excel,pptx}），OfficeView 三处懒加载改走该面；`.gitattributes` 禁 vendor 产物 EOL 归一化。

### Changed（杂项）
- CI 依赖卫生：清 ac-webui-app 冗余 uplot 声明（消费方已迁 ac-client-ui-usage，R4 拦截 0.8.14 首发 CI）。
- useMarkdown：所有实例的 markdown 链接统一补 target=_blank + noopener——SPA 内整页跳转丢会话状态。
- logo.svg：深空渐变底 + 星点装饰（根 + webui public 双处）。

### Changed（ConversationView 拆分精简——conversation-view-split-plan）
- `ac-client-ui-conversation`：762 行/38KB 的四形态会话内核拆为纯组合壳（258 行）+ 四个内聚模块，对外契约（文件路径 / props / expose / RPC / slot 席位）零变化，四个跨包消费方（conversation/group/runview/singles 的 async 引用）零改动：
- `useConversationIdentity.ts`：四形态判定/对话寻址/头部目标/标题徽标/席位与 dock 键的纯 computed 族（含 single 空 agentId = 默认预设兜底、排队座位键 agentId 兜底两条踩坑注释随迁）；
- `useConversationHistory.ts`：三条 load-more 路径 + 全部装载 watch（immediate 三连/取消守卫/8s 超时/群聊无限递归防护等踩坑注释逐字随迁）；TranscriptList expose 面改经 `TranscriptListHandle` 结构化接口声明（.ts 不导 .vue）；
- `useGroupSend.ts`：群发 RPC + 发送锁（10s 兜底解锁 + 卸载清理）；
- `header/ConversationHeader.vue`：头部模板与样式整块平迁（pair 双端点头/思维链开关/`conversation:header-widget` 席位/归档·忙碌反馈 chip 悬挂锚），store/inject 就地取；
- 验证：`pnpm webui:typecheck`（vue-tsc）全绿、`pnpm test:unit` 283 文件/2087 用例与拆前基线一致、lint suppression 按文件随迁对账（ConversationView 5 条 → 主文件 3 + history 2）；方案与裁决记录：`src/docs/conversation-view-split-plan.md`。

### Fixed（macOS arm64 安装包「已损坏」——未签名 bundle 被 Gatekeeper 拦截）
- **现象**：Apple Silicon 用户安装 `AgentChat-0.8.13-arm64.dmg` 报「已损坏，无法打开」；同机装 `AgentChat-0.8.13.dmg`（x64）却可运行。
- **根因**：`desktop/package.json` 的 `mac.identity` 设为 `null`——electron-builder 的 `handleNullIdentity()` 对此**完全跳过签名**（`out/mac/MacTargetHelper.js`，日志 `skipped macOS code signing`），并非退化为 ad-hoc。实测两个 dmg/zip 内 `.app` 均无 `_CodeSignature`（整 bundle 未密封）。arm64 原生执行强制要求有效签名 → 隔离标记（下载所得必带）+ 未密封 → 系统弹「已损坏」（是 Gatekeeper 拦截语，**非文件字节损坏**）；x64 走 Rosetta 2 转译，对 bundle 签名宽容，故同一包能跑；源码自打包产物无隔离标记（没经过下载），故也能跑。
- **修复**：`mac.identity` 改为 `"-"`（ad-hoc 签名，零证书成本）——密封整个 bundle 后降级为常规「未验证开发者」提示，右键「打开」即可（与文档既有指引一致）。hardenedRuntime 缺省 true，electron-builder 自带 entitlements 模板已含 `disable-library-validation`，无需额外配置。彻底免右键需 Developer ID 证书 + 公证（未做）。
- 排查结论：服务器上 0.8.13 全部 6 个产物 sha256 与 manifest 逐一吻合，**排除发布/传输损坏**。

### Added（桌面壳更新面：静默预下载 + 应用内一键安装）
- **壳层静默预下载**（`desktop/main.mjs`）：启动 15s 首查 + 每 4h 复查下载面 manifest，有新版即后台下载安装包（流式单遍 sha256 + size 双校验，异常包绝不进就绪态），下载完成不提醒；暂存区在缺省数据根 `updates/`（断点半包启动时清理；下载器状态机 idle/downloading/ready/failed 可恢复）。新桥路由：`GET /desktop-bridge/update`（状态/进度）、`POST …/update/download`（手动触发，幂等）、`POST …/update/install`（拉起暂存安装包后整壳退场；win=NSIS 向导 / mac=dmg 挂载 / linux=文件管理器定位）。
- **前端版本面板一键安装**（`ac-client-ui-system`）：桌面形态探测壳更新桥——就绪显「安装 vX.Y.Z」（点击后壳退场拉起安装器，向导自动带出原安装目录）、下载中显进度百分比、失败可重试；桥不可达或 manifest 无本平台包时回落「前往下载页」外链（行为同旧版）。
- **CI 发布闸**（`desktop.yml`）：三腿构建后产出 CI 侧 sha256 基准 artifact；manifest 收尾 job 读回服务器已上传字节逐文件比对，不一致即 fail——gen-manifest 不执行，**损坏安装包进不了 manifest/下载面**（用户反馈安装包损坏的发布侧防线；客户端下载侧 sha256 校验为第二道闸）。
- **下载韧性**（断点续传 + 自动重试）：安装包下载改为全程写 `<file>.part`、校验通过才原子改名——任何时刻进程被杀都不会留下「看似就绪实则半包」的文件；传输中断/字节不齐保留 `.part` 并带 `Range: bytes=<已有>-` 续传（sha256 无状态可恢复，续传时把已有前缀重新并入累计哈希），最多 3 次指数退避重试；**哈希不符则丢弃 `.part` 重下**（坏前缀不可续传）。实测下载面支持 Range（`accept-ranges: bytes`，206 Partial Content），断网续传不白下已得字节。
- 测试：`desktop-update.test.ts`（挑包评分/版本比较/下载校验链/异常包 failed 态/install 路由未就绪 400/**断流续传（含 200 回退分支）/哈希不符不续传/重试上限/.part 原子性**）。

### Changed（存储管理节 UI 对齐项目标准风格）
- `ac-client-ui-desktop-storage` 设置节从手写样式迁移至 webui-kit 令牌体系与标准组件（样板 RemoteDevices.vue）：硬编码色值/`--tx2`/`--bg2` 回落全部换成 `--text-*/--line/--bg-*/--primary/--r-*/--space-*` 令牌（双主题自适应）；手搓按钮/确认弹层换成 `Button`/`Modal` 组件；错误提示统一 error-banner 模式（`StatusDot` + `--err` 色彩混合底）；容量格式化复用 kit `formatFileSize`；移除节内重复 `<h3>` 标题（设置面板左树叶已显示节名，全库设置节中唯此一处自带标题）；「自定义」徽章与警示条改令牌化配色。

## [0.8.13] - 2026-09-23
### Fixed（思考重复卡——partial 行物化进主文件，双源同读出两张卡）
- **现象**：UI 同一思考内容两张卡，刷新不消失。
- **根因**：归档重写（rewriteMessages）曾把读侧投影行（partial=true）随 keep 集写回 messages.jsonl，此后与 partials.jsonl 原行双源同读恒出两份。
- **修复**（`ac-session`）：migration v4 清历史残留（重跑 partials-split 语义，幂等）；rewriteMessages 重写即滤 partial 行 + 窗口并入同滤（不再产生新残留）；读侧 merge 双源去重（run+message_id，纵深防御）。

### Fixed（文件版本点分段链——外部写后重放失配即断链，后续版本静默丢失）
- **现象**：文件编辑版本下拉与时间线对不上，git checkout / shell 改写后部分版本消失。
- **根因**：外部写让后续 edit 的 old_str 在重放内容中找不到，旧实现在失配点 break——分叉后的全部版本点静默丢失。
- **修复**（`ac-client-ui-conversation/fileEdits`）：失配点 = 段边界，以磁盘终态逆向回退至失配步为新段基底重启重放（已知事件全部获得版本点，段边界如实标注「外部修改后」）；终版对账收窄到末段。附带：卡片可全部收起不被强制弹回 + 对话切换清收起态 + 头部关闭按钮。

### Fixed（上下文视图增量层退役——error 收束续聊轨迹丢失的根因消除）
- **现象**：run 以 error 收束（网络中断）后同进程续聊，上下文丢失该 run 全部 steps 轨迹（实测第二 run prompt 5.8k vs 首轮 57.8k）。
- **修复**（`ac-conversation`）：删除事件驱动增量投影与 stale 补丁（第二事实源），contextFor 无条件从文件重派生（seed → 群 historyFor → session.history）；链跑轮间亦重派生。回归测试锁 error 收束续聊轨迹完整。

### Fixed（桌面 CSP connect-src 拦死存储桥探活）
- 桌面壳 CSP connect-src 未放行存储桥回环地址，探活恒败 → 存储管理节静默降级隐藏。放行后设置页存储管理节恢复。

### Fixed（下载面 manifest 移除 per-release 日期）
- gen-manifest 每次重算都会把所有版本 date 刷成当天，无法反映真实发布日期；UI 不展示该字段——整体移除（`ac-relay-server/scripts/gen-manifest.mjs` + `ac-web-api` 消费端同步）。

### Added（远程链路 M1+P1——Noise E2E + 设备配对 + scopes 闸门 + 管理面）
- **ac-noise-core**：Noise 协议 E2E 加密纯库；**ac-remote-link**：宿主侧行（设备注册表、配对、SAS 确认、scopes 闸门、relayUrl 三层配置热更，行配置缺省不开——relayUrl 空即静默待机）；**ac-client-ui-remote**：settings 设备管理节。
- **web-server**：进程内 callRpc——远程 rpc/call 与 WS 帧同一条 handleRpc 处理链；**relay-server**：HTTP 面 /healthz + 明文 ws 改走 node:http（https server 对明文握手只会挂起到超时）。
- loopback 全链路复现脚本三件 + M1 实施/交接文档；全链路本地实跑验证（配对、SAS、加密 RPC、重连）。

### Added（singles 自动标题两段式 + 会话重命名）
- 自动标题改两段式：run-started 暂存 → 首个 after-step 结合 Agent 首步思考生成（工具轮里用户消息常常只是「继续」，Agent 的首步理解更贴会话实质）；after-run 兜底截断回落。手改名稳居（有 title 即不再触发）。
- 新增重命名入口：列表行铅笔按钮 + 会话头更多菜单。

### Added（shell 前台命令超时自动转后台 job——handoff）
- 超时处置新增 handoff 并为缺省：超时命令自动转后台 job 继续执行，前台返回已收集输出 + job_id，job 工具接力跟进——长命令不再因前台超时被误杀或需要原样重跑。timeoutAction 行选项 + settings 分层覆盖。

## [0.8.12] - 2026-09-22
### Fixed（run_code bundle 形态回归——worker.mjs 候选在引导链重写中丢失，0.8.11 实测）
- **现象**：桌面/发布形态（dist bundle）下程序化模式 run_code 全挂——「worker 引导文件缺失（dev ./worker.ts 或 bundle ./worker.mjs 均不存在，且无引导快照）——部署形态不完整」。与旧版本安装无关，是 0.8.11 自身回归。
- **根因**：1391f7a1 把 worker 引导从「单点 workerUrl()（dev → bundle → undefined）」重写为多候选链（dev → 内存快照 → 磁盘快照）时，bundle 候选探测被误删——报错文案还保留着误导排查。发布形态无 worker.ts 也无历史快照 → attempts 空 → 假报错「部署形态不完整」。
- **修复**（`ac-run-code/src/tool.ts`）：候选链补回 bundle 候选（dev 之后、快照之前——bundle 是产物非源码，dev 在场时优先；`stripQuery_(new URL('./worker.mjs', import.meta.url))` 存在性探测，对齐 v0.8.10 语义）。bundle 中选是发布形态正常路径，不触发降级告警（bootDegraded 判定排除 bundle）。
- **测试**：入口点收敛为可覆写函数 + `__runCodeTestHooks.overrideWorkerEntries`（模拟部署形态：dev 缺席/bundle 在场）；新增 bundle 形态回归锁用例（esbuild 自包含产物作 bundle 夹具——与 build-bundle 第二入口同构；dev 快照夹具不可用：strip 产物仍含相对 import，落 tmpdir 即断）——63 全绿；typecheck 通过。

### Changed（ask_questions 忙态作答即时注入——对齐 steer 插话语义，2026-09-22）
- **动机（立案 f08798fb）**：ask 挂起重构后答案注入绑定在首个自然停点——模型 ask 后继续忙步（长工具链）时，用户秒答也要等到模型给出终报告后的停点才被消费（现场：答案 8.7s 到达、run 连续 39 分钟不停步、答案压到 03:54 才注入，观感即「run 结束后才收到回答」）。用户 steer 插话能在步边界即时注入，ask 答案不能——不对称。
- **三态分流**（`ac-ask-questions/src/index.ts` replied 监听器单点裁决）：① run 活着且忙步中 → 清登记 + `agentLoop.steer` 步边界即时注入 + `recordContext` 落账（与 idle 注入同正文/同 source/同 label——三路转录形状一致）；② run 活着且挂起中（自然停点 idle await，新增 `suspending` 集合标记）→ 不打扰，idle 监听器事件半边自取（防双投）；③ run 已死 → late-reply deliver 回投重开新 run（原路径不变）。steer 落空（收束竞态/D3 封口后）→ 回落 late-reply deliver，消息一次入账不丢。
- **依赖移位**：`ac-agent-loop` 从 devDependencies → dependencies（`runAddress` 成为运行时依赖）；check:deps 通过。
- **测试**：suspension 集成 +2 例（忙步中作答 → steer 注入续走 + 答案行落账同形状；挂起中作答 → idle 自取无 deliver 双投）；ask-questions 集成 1 例语义反转（登记表在场但 agentLoop 行未装——组合可选回落 deliver）；webui singles 全链路（挂起恢复/late-reply/并发）+ session + run-code budget-freeze 回归全绿；typecheck / lint / check:deps 通过。
### Changed（子Agent 清单含墓碑——已删除条目保留历史入口，2026-09-22）
- **动机**：subagent delete 只打墓碑（会话文件保留、history 可读），但清单面（运行跟踪子Agent 区）不展示墓碑——删除后入口消失，历史无处点进。
- **服务面**（`ac-subagent/src/service.ts`）：`SubagentInfo` 增 `deleted` 投影；`SubagentListOptions.includeDeleted`（缺省隐藏，语义不变）；list 过滤按 opts 放开。
- **RPC**（`ac-web-api`）：`subagents/list` 增 `include_deleted` 参数透传。
- **前端**（`ac-client-ui-subagent/client/board.ts`）：`SubBoardEntry.deleted` 投影；fetchSubagents 默认 `include_deleted: true`（面板要看历史）。面板（`RunTrackingPanel.vue`）：墓碑行徽章「已删除」（暗灰删除线，`subStatusLabel` 增 deleted 词）；行点击照常进只读视角（history 墓碑可读）；running 行防御性排除墓碑。
- **测试**：subagent 集成补墓碑可见性断言（缺省隐藏/includeDeleted 可见 + deleted 投影）；web-api 集成补 include_deleted 用例；前端 board 测试断言请求参数与墓碑投影；jobs 词表用例补 deleted 词。
### Changed（subagent 跨 run 上下文轨迹复放 + 展示面 journal 活投影 + spawn max_steps 入参退役，2026-09-22）
- **动机（多轮失忆修复）**：subagent 跨 run 上下文只回放 agent 行终文本——探查型 run（重工具轻文本，终文本空、全部事实在 steps 工具轨迹里）收束后，下一 run 的 LLM 请求零痕迹（实测：审查任务 run1 30 步探查，run2 模型如实回答「0 次探查、0 条可引证据」，被迫从头重查）。与主会话 2026-09-05 修复的 singles 多轮失忆同病，ac-subagent 的独立回放路径未对齐。
- **轨迹复放**（`ac-subagent/src/service.ts`）：① 内存快路径——executeRun 收束时 `result.steps` 经 `expandSteps` 展开追加（assistant(tool_calls) + 配对 tool 行；末步 content 即终文本，与主会话 replayTrajectory 单源同形）；② 磁盘回放路径——`ensureMessages` 对携带 steps 的 agent 行同样展开（重启后口径一致）；悬空调用（result:null）由 expandSteps 合成配对 tool 行（openai 系不拒单）。无 steps 旧行照旧只回放 content。`expandSteps` 复用 ac-session 导出单源（运行时依赖入 package.json）。
- **展示面 journal 活投影**（对齐普通会话 records()）：`historyRecords` 读 partials.jsonl 在途台账——run 进行中/中断未恢复时步行按 run 聚合为尾段行（`partial:true`，不落盘、不进上下文回放），注入行提升为 injected user 行，直调补行终值覆盖步行 result:null；已收束 run 的 journal 行（崩溃残留窗口）不投影（messages 定稿流权威）。前端 toHistoryMessages 管线零改动（steps 按步展开 + ridBase run 键合成天然兼容）；subcalls.jsonl 档案投影原有（宿主前缀平铺）。运行中点开子会话即可看到实时进度（此前只有收束后内容）。
- **spawn max_steps 退役**：`SubagentRecord.maxSteps`/`SubagentSpawnOptions.maxSteps`/工具参数 `max_steps` 全链移除——agent 极易误设小值（实测 3~15 步）导致探查/审查任务半途 max-steps 收束。步数防线回归 agentLoop 服务端缺省（200 软无限——失控防线语义不变，只是不再暴露给派生方）。存量注册表条目残留 maxSteps 键读侧宽容（loadRegistry 不校验未知键）；此后 spawn 传 max_steps 命中未知参数护栏（报错指路）。
- **测试**：subagent 集成 +3 例（跨 run 轨迹复放〔assistant+tool 对进第二轮上下文〕/重启后同口径/journal 活投影〔partials → partial 段行 + 补行覆盖〕）+ 1 例口径反转（「回放不含 steps」→「回放轨迹展开」）——51 全绿；typecheck / check:deps / web-api·collab-tools 集成（98）通过。

### Changed（运行跟踪「子Agent 调用」清单主源化——对齐独立会话取值链，2026-09-22 实测反馈）
- **动机**：subagent 已持久化（注册表 + 会话落盘跨重启），但面板子Agent 清单仍以进程内 jobBoard（job/started·settled）为主源、subagents/list RPC 作跨重启补丁（watch(allJobs) 低频重拉 + subId 去重合并）——两套数据源拼合、重启后运行历史断档。独立会话（singles）早已是「域事件 → WS 帧 → 域投影」的单源取值链，子Agent 对齐之。
- **域事件**（`ac-subagent/src/events.ts` 新建，owning 包声明合并）：`subagents/updated`（emit · host）——spawn/run 起跑/run 收束/stop/delete 五变更点统一通知，载荷 = list 投影口径 SubagentInfo（displayStatus/runs/lastRun 齐备）。service.ts 对应 emit；index.ts 契约出口补 events type 行；event-catalog 静态测试登记。
- **WS 帧**（`ac-ws-bridge`）：subagents/updated 转发（对齐 singles/updated；type-only import + devDeps）。
- **RPC**（`ac-web-api`）：新增 `subagents/stop`（subId 寻址停止当前推理，实体保留可续聊）——面板子Agent 行 stop 按钮从 jobs/kill（jobId 寻址）迁移的替代面。
- **前端域投影**（`ac-client-ui-subagent/client/board.ts` 新建）：`SubagentBoardService` → `ctx.subagentBoard`（subs/stopping + refresh/stop/ensureStarted；subagents/updated 帧驱动刷新，无轮询）——JobBoardService 同款形态，随 subagent 前端行装载。
- **面板消费**（`RunTrackingPanel.vue`）：子Agent 区整体改走 subBoard 投影——运行中行（displayStatus=running）带 stop（subagents/stop）+ 运行徽章；其余行按 updatedAt 取最近 10 条（跨重启完整，无「jobBoard ∪ 历史」合并与去重）；后台任务区不变（jobBoard 仍管 bash 后台）。jobs 包的 subStatusLabel 词表继续服务徽章文案（done→完成 等六词）。
- **测试**：subagent 集成补 subagents/updated 事件序列用例（spawned→started→settled 时序 + displayStatus 投影 + removed）；web-api 集成补 subagents/stop 用例（running true / 非运行 false）；前端新建 clients-subagent-board.test.ts（fetch/stop 纯函数 + 帧驱动刷新 + 可摘除性 D19）。
### Changed（file-snapshots 上限可配置——settings 全局层 + config/changed 热更，2026-09-22）
- **动机**：2 MiB 缺省上限对部分场景（超大日志/数据文本的 diff 审阅）偏保守——按先例（ac-mcp settings 层 + `config/changed` 热更对账）开放为用户可调项，免重启生效。
- **三层配置**：行 config `maxBytes`（cordis.yml/装配表）→ 全局默认层 `settings.fileSnapshots.maxBytes`（config.json；设置弹窗「插件配置·文件快照」改）→ 缺省 `SNAPSHOT_MAX_BYTES` = 2 MiB。值域 ≥ 0（0 = 关闭上限）；非法值 warn 保持现状。只影响后续首见快照——已落快照（含 skipped 标记）是首见事实，不追溯。
- **声明即注册**：行自述 `extension.fields` 补 `maxBytes`（type number / min 0 / step 1 MiB / default 引用实现常量单源）——A1 注册制目录聚合，设置弹窗按声明渲染数字控件（常显缺省行 + 恢复缺省）；`SnapshotStore.maxBytes` 加 setter（热更对账写入，只影响后续 ensure/readCurrent）。
- **测试**：集成 +1 例四段（构造吸收→config/changed 热更→调大恢复→非法保持→0 关闭）——22 全绿；typecheck / webui:typecheck / check:deps 通过。

### Changed（file-snapshots 快照准入收敛——仅文本文件 + 单文件 2 MiB 上限，2026-09-22）
- **背景**：快照面此前对首见文件无条件全量复制——大文件（构建产物/数据文件/转储）同步复制阻塞写路径、磁盘翻倍、`fileSnapshots/list` RPC 全量回传爆量；二进制文件按 utf-8 读出的内容本就损坏，进了 diff 重建也是废数据。
- **准入双闸**（`ac-file-snapshots/src/store.ts` 纯库）：`ensure` 先 `statSync` 预检——单文件 > maxBytes（缺省 `SNAPSHOT_MAX_BYTES` = 2 MiB，可配 `maxBytes <= 0` 关闭）→ 只落 `skipped:'too-large'` 标记（零全文读）；≤ 上限再读内容做文本嗅探（前 8 KiB 无 NUL/控制符/utf-8 替换符——与 `ac-workspace.readFile` 的 binary 判定同式 + 替换符加固），二进制 → `skipped:'not-text'`。跳过快照不落内容文件（meta 是唯一事实源；旧版空内容文件仍兼容读取）。上限基准：源码/配置/文档 99.9% < 512 KiB，package-lock 级最大常规文本 ~2 MiB；对齐仓内先例（workspace 预览 4 MiB / session tail 8 MiB / grep 预过滤 1 MiB）。
- **语义显式化**：`FileSnapshot.skipped?: 'too-large'|'not-text'` 与「首见不存在 = 新建（content:null，无 skipped）」严格区分——前端 `applySnapshots` 把 `content===null` 解释为会话内新建，跳过快照若复用 null 会把大文件误标为新建。`ac-web-api` 的 `fileSnapshots/list` RPC 回传 skipped 字段；前端跳过快照不接管 partial 断链（回落磁盘兜底/方案 A）。
- **read-current 同闸**：`FileSnapshotsService.readCurrent`（磁盘终版兜底数据源）加同款 statSync 预检 + 文本嗅探——超限/二进制返回 null，跳过兜底而非读出损坏数据。
- **测试**：纯库准入 8 例（二进制/替换符/嗅探窗外控制符/超限零全文读/maxBytes=0 关闭/list 含跳过/looksLikeText 单元/新建无 skipped）+ 前端跳过语义 1 例（skipped ≠ 误判新建，保持 partial）；原 7+5 例全绿（共 21 + 前端 31）；e2e 面板链路、live-refresh、check:deps、双 typecheck 通过。


### Fixed（运行跟踪「子Agent 调用」状态徽章中英混排——跨重启历史行英文直出，2026-09-22 实测反馈）
- **现象**：子Agent 清单同一树里两类行两套语言——jobBoard 终态行显示中文（完成/失败/已终止），跨重启历史-only 行（`subagents/list` 的 displayStatus）却直出英文（done/error/timeout/stopped/idle）——「完成」与「done」并排混排。
- **修复**：`ac-client-ui-jobs/client` 新增 `subStatusLabel`（displayStatus → 中文标签，映射对齐 ToolResultSubagent 旧词表，未知词透传）作单一事实源，三处消费方统一接入：运行跟踪面板历史行徽章改渲染 `subStatusLabel(s.displayStatus)`；子会话视角头部徽章（`SubagentConversationView.vue`）从 `job.status` 英文直出改 `jobStatusLabel` 中文；subagent 工具卡 `STATUS_META` 标签改引同一函数（本地只留色类）。
- **测试**：`webui/tests/jobs.test.ts` 补 subStatusLabel 六词全覆盖 + 未知词透传用例。
### Fixed（subagent 程序化传播二次修正——点名面同样收窄，对齐 router 口径，2026-09-22 三次实测勘误）
- **勘误**：上一轮把「spawn.tools 点名后子 Agent 不用 run_code」定性为模型选择/设计行为——**错误**。router 真实链的 narrowToolsByMode 对任何 tools 入参（点名/全量）无条件收窄：tc-programmatic 下 LLM 面恒为 mode 集；点名工具不丢失——仍在能力面，经 run_code 投影（scope='projection' 能力面直取）程序内 tools.<name>() 照常可调。工具面与程序化模式并非互斥：**程序化继承 = 对工具面自动合成 run_code 单入口，点名工具下沉为程序内子调用**。
- **根因**（`ac-subagent/src/service.ts`）：收窄被「未点名」守卫包裹——点名即跳过程序化传播。修正：收窄移出守卫，mode 对任何面生效（tc-base 档点名集仍直接成为 LLM 面；tc-programmatic 档点名面被 mode 集替换）。
- **tools 参数描述同步**：撤销「点名 = 改选传统工具面」误导，改为「程序化模式随会话传播（与点名无关）：程序化档下 LLM 面恒为 run_code 单入口，点名工具进 SDK 投影程序内可调」。
- **测试**：点名 + tc-programmatic 用例改锁新语义（LLM 面 = [run_code]）——47 全绿；typecheck / test:unit 1964 过。

### Changed（subagent 工具描述引导补强——system 参数可发现性 + tools 语义显式化，2026-09-22 第三次实测反馈）
- **问题 1（system 引导缺失）**：工具顶层 description 与 task 参数描述均未引导 system 参数的使用——小任务语境下 LLM 不会主动翻参数表。三处补强（`ac-subagent/src/service.ts` + `ac-system-prompt/src/index.ts` §9 并行子任务段）：顶层 description 加「任务角色定位/专业人设/输出约束 → system 参数」；task 描述加「角色定位/输出约束放 system 参数（固化人设，勿混进 task）」；系统提示词指引段加同款引导（含示例：代码审查员/数据分析助手）。程序化模式下 SDK 投影按注册面 schema 现算——描述更新自动进投影。
- **问题 2（run_code 未用的定性）**：实测复盘 = 模型选择而非链路故障——主 Agent 在 run_code 程序内 spawn 时显式点名了 tools:[glob,read,grep,hello,list_tools]（工具链路测试任务的合理选择），spawn.tools 优先于程序化传播（既有设计裁决：点名即显式选择）。tools 参数描述已强化：「一旦点名 = 显式改选传统工具面（程序化继承失效，点名集生效）；缺省不传 = 保持同形态协作（默认推荐）」。
- **测试**：system-prompt 基线断言同步（E_SUB 常量）——34 全过；全仓 test:unit 1964 过。

### Fixed（输入框局部选区“剪切→回贴”裂段——内部回贴段融合，2026-09-22 实测二修）
- **根因**（`ac-client-ui-conversation/client/PromptEditor.vue`）：部分选区从 PM 复制出的 HTML 首末段是开放段（带 `data-pm-slice="1 1 …"` 开口标记），而粘贴插入路径 `insertTextAsParagraphs` 无视开口一律按闭合整段块插入——段内局部“剪切→原地粘贴”会把宿主段裂成三段（前后冒出换行）；HTML 归一的行 trim 还会吃掉选区边缘空格。
- **修复**：`pasteText.ts` 新增 `pmSliceDepth`（解析粘贴 HTML 根的 PM 开口深度）；`PromptEditor.handlePaste` 分流——内部源（html 带 `data-pm-slice`）直取 `text/plain`（本编辑器 `clipboardTextSerializer` 出口，单换行、空格原样、零失真）经 `replaceSelection` 段融合插入（开放端与宿主段无缝拼接，PM 原生语义）；外部源（无标记）维持原整段块插入 + HTML 归一不变。
- **测试**（`ac-client-ui-conversation/tests/prompt-paste-slice.test.ts`）：段内中部（含边缘空格）/跨段/含空段/到文档尾的「剪切→原地回贴」往返不变（getText 复原原文）、纯单段子串不裂段、`pmSliceDepth` 各形态解析——7 用例全绿；套件 110 全过，typecheck / webui:typecheck / test:unit 1964 全绿。

### Changed（spawn context 参数退役——表达力由 task + send(message) 完全覆盖，2026-09-22）
- **参数面收敛**（`ac-subagent/src/service.ts`）：移除 spawn 的 context 参数（schema / SubagentSpawnOptions / InboxItem / deliver extra / 首条尾拼逻辑全链删除）。frameTask 退役后 context 只剩「task 尾拼第二段文本」语义——模型侧无差异，背景材料写进 task 或 spawn 后 send(message) 追加等价；人设归 system。旧调用传 context 命中「未知参数」护栏（指路提示，内容不静默丢失）。存量子 Agent 不受影响（context 只参与首条消息构造，spawn 时已落盘）。

### Changed（subagent 人格防污染——frameTask 退役 + spawn system 显式固化，2026-09-22）
- **frameTask 移除**（`ac-subagent/src/service.ts`）：首条任务消息 = 裸文本原文（无「[子任务] 请作为独立子 Agent…」角色框架与「要求」段）；spawn 的 context 参数保留、尾拼 `[上下文]` 段进首条消息。角色定位语义改由 system 参数显式承担，消除框架与父人设的双重人格噪音。
- **spawn(system) 显式固化**：`SubagentSpawnOptions.system` / `SubagentRecord.system`（持久化，跨轮跨重启）；executeRun 装配优先序 = rec.system（显式）> parent.system（继承，缺省不变）。显式在场时派生身份 settings 剥 persona（完全接管人格语义——不与父的 persona 块叠加出双重人格）。工具 schema 加 system 参数（描述注明框架块与 SDK 投影仍自动追加）。
- **程序化模式 SDK 投影**：run_code 投影块经 loop/before-run 按 request.system 尾拼——子 Agent 无论 system 来源（显式/继承/缺省）投影均正确挂载；tc-programmatic 子 run 收窄面（mode 工具集）与显式 system 正交共存（测试锁定）。
- **测试**：spawn(system) 固化/覆盖父人设/重启生效 + tc-programmatic 共存 + frameTask 退役断言（裸文本/无 [子任务] 标记）——套件 47 全绿；test:unit 1957 过。

### Fixed（输入框复制换行翻倍——PromptEditor 复制序列化口径，2026-09-22 实测反馈）
- **根因**（`ac-client-ui-conversation/client/PromptEditor.vue`）：输入框文档模型 = 纯文本段落（Shift+Enter = 恰一个换行），但 PM 默认剪贴板序列化用 `"\n\n"` 块分隔（富文本段距语义）——从输入框复制出的文本每个换行都变空行，复制出去再粘回换行翻倍。
- **修复**：`pasteText.ts` 新增 `clipboardText`（选区 Slice → 纯文本，`getText('\n')` 同构口径：段间单换行、空段 = 空行），PromptEditor 经 `editorProps.clipboardTextSerializer` 注册——copy/cut/拖拽的 text/plain 同一出口全覆盖（粘贴路径此前已单换行归一，现复制/粘贴互逆）。
- **测试**（`ac-client-ui-conversation/tests/prompt-copy.test.ts`）：注册后单换行保持/空行保持（经 `EditorView.serializeForClipboard` 真实复制管线）、未注册默认 `\n\n` 翻倍对照、纯函数与 getText 口径一致——4 用例全绿；套件 103 全过，typecheck / webui:typecheck / test:unit 1957 全绿。

### Changed（frameTask 多轮约定句移除——用户实测观察，2026-09-22）
- **首条任务框架瘦身**（`ac-subagent/src/service.ts` frameTask）：移除「本子 Agent 会话支持多轮……每轮结束时给出明确的当前结论」整句——一次性 spawn（主流用法）下「等待父的补充指示」式结尾是噪音（实测 jess 形态）；保留「[子任务]/任务/[上下文]/要求：独立思考并执行」骨架。send 续聊的增量语义若实测回升「重做任务」问题，按条件态文案回归（不预告、只约束收到时行为）。

### Fixed（子 Agent 会话视角前端两修——群形态分侧 + subcalls 投影挂载，2026-09-22 实测反馈）
- **双侧居左（群形态）**（`ac-client-ui-subagent/client/SubagentConversationView.vue`）：分侧基准 settingsAgentId 从 subId 改传 VIEWER_ID——子会话里父（user 行）与子（agent 行）都是"对方"，全部居左 + 头像/名字标注（群聊同款阅读形态）；此前子回复居右，与「运行跟踪 → 点开子会话」的预期不符。
- **subcalls 投影挂载**（`ac-subagent/src/service.ts` historyRecords）：子 Agent 的 run_code 子调用档案此前只落 subcalls.jsonl 不进展示面（子会话视角的 run_code 卡片下永远没有 subcall 平铺卡）。修复：historyRecords 读后合并 subcalls.jsonl 档案，按 tool_call_id 前缀（宿主 run_code 调用 id）定位、紧随其后平铺注入 steps[].toolCalls（subcall:true——与 ac-session records() 投影同款语义/同款排序键）；浅拷贝注入保重读幂等；孤儿档案静默丢弃。前端 toHistoryMessages 的 subcall 透传链现成（零前端改动自然渲染缩进卡）。
- **测试**：subcall 档案投影（宿主挂载/seq 排序/孤儿丢弃/重读幂等）——套件 45 全绿；typecheck / webui:typecheck / test:unit 1953 全过。

### Fixed（subagent 实测两连修——程序化传播失效 + 沙箱数据根分叉，2026-09-22 实测 9dbcd3be）
- **程序化模式传播失效**（`ac-subagent/src/service.ts` executeRun）：2026-09-22 injection 轴重构后 run_code 挂 `injection:'mode'` 不再进常规能力面，旧实现的 `allowed.includes('run_code')` 守卫恒 false——tc-programmatic 会话 spawn 的子 Agent 静默拿到全量传统工具面（实测复现：主会话程序化档、子 Agent 却用 glob/grep 直查数据根）。修复：收窄判定/合成换 ac-agents 单源 `effectiveToolMode` + `narrowToolsByMode`（与 router 真实 run 同口径）；常规能力面过滤补 `injection !== 'mode'` 分流（对齐 router）；mode 集为空时 warn 不回落（同 router 语义）。
- **子 Agent 沙箱数据根分叉**：子 Agent run 无会话键（账本归 subagents 域——runLogKey 契约），沙箱链 `sandboxWorkdir(子id, undefined)` fallback preset→数据根，而父会话挂载工作区的 Agent 基准是工作区 path——glob/grep/文件读写全体锚错目录（实测：子 Agent 在数据根里 `grep src` 零命中）。修复：spawn 时快照父会话工作区根进 `SubagentRecord.workdir`（持久化——优先序对齐 sandboxWorkdir：会话挂载工作区 > 父显式/沙箱基准），`deriveAgentConfig` 注入派生身份 `settings.security.workdir`——fs/shell/安全复检/提示词展示与父会话同根；无挂载/无会话键行为零变化。
- **测试**（`ac-subagent/tests/subagent.integration.test.ts`）：tc-programmatic 收窄（mode 形态 stub）/tc-base 常规面（mode 工具不混入）/spawn 快照进注册表与派生身份/无挂载回落——44 全绿；typecheck / test:unit 1953 / check:deps 0 错。

### Changed（subagents 域三文件落盘——sessions 域 run journal 裁决对齐，2026-09-22）
- **目录形态**（`ac-subagent/src/service.ts`）：会话存储 `<subId>.jsonl` 单文件 → `<subId>/` 目录三文件（messages=定稿流 / partials=run journal / subcalls=子调用档案），与 sessions 域同构；迁移 v3 `subagents-dir`（单文件 rename 入目录，幂等；读侧另有旧单文件回退兼容，迁移前后均可读）。
- **run journal**：`loop/after-step` 步行（result:null——终值由补行/settlement 携带）+ `journal-inject`（steer 消费点落行，ts 快照）+ `tool-result` 直调补行；事件订阅按 agent=<subId> 寻址。run 进行中的中间态从此可恢复（原「收束一次性落盘」形态崩溃丢思维链）。
- **settlement**（executeRun 收束）：journal 切段物化提升进 messages（注入行=切分点；段行/注入提升行全带 run 键；无切分 = 整 run 单行 + run 键——与三文件化前同形）+ partials 剔除 + run-settled 判别行（原子提交标记）。错误/中断收束一等化：run 做过的推理物化为段行（会话事实）。
- **subcalls.jsonl**：`runCodeSubcall=true` 补行分流永久档案（子 Agent 开 programmatic 时子调用卡片不再随收束消失——UI 回放面）。
- **崩溃恢复**：ensureMessages 触达时 recoverJournal 惰性收口（孤儿 run 投影为中断段行、补行并入终值；幂等）。
- **展示面零改动**：SubagentMessageLine 兼容扩展（新增 run/injected/source 可选键），toHistoryMessages / subagents/history RPC / 前端组件全不动。
- **测试**（`ac-subagent/tests/subagent.integration.test.ts` +5 用例 / `ac-migration-core/tests/migration.test.ts` 断言 v3）：三文件形态 + partials 收束即清 / 崩溃恢复物化 / steer 切段提升行 / 旧单文件回退 / 迁移幂等。套件 42 全绿；全仓 1953 过；typecheck / check:deps 0 错。

### Changed（子代理缺省步数上限 15 → 200——软无限：正常审查/研究任务不可达，仅作失控防线）
- **`DEFAULT_MAX_STEPS` 15 → 200**（`ac-subagent/src/service.ts`）：子代理主用途为审查/研究型长任务，原 15 步缺省对长任务近乎必然触顶强制收束。缺省放宽至 200 = 软无限——正常任务到不了，仅拦截失控循环。工具 schema 描述同步。

### Changed（grep 默认返回收敛——默认内联 50 条 + limit 参数 + total 恒报命中总数）
- **默认页 250 → 50**（`ac-fs-search/src/index.ts`）：宽模式+宽路径的高频形态（画像 §④：单次 1413 命中）默认即触发截断，token 开销大——默认收敛为 50 条，需要更多时显式传参。`GREP_DEFAULT_LIMIT = 50`，`GREP_MAX_MATCHES = 250` 保留为 limit 上限；扫描硬顶 2000 不变。
- **新增 `limit` 参数**（number，[1, 250]，缺省 50）：内联展示条数可调——上限即旧默认值，原全量行为经 `limit: 250` 完整保留。运行时钳制：越界/NaN 回落（≥1 取 floor、上限 250、非法回落默认），参数 schema 同步声明范围。
- **total 语义恒定**：`total` 恒为命中总数（不受 limit 影响，硬顶截断时仍如实），`shown` 为实际内联数（新增进 description 文档）——命中规模信息不因默认页收敛而丢失。
- **截断 note 指引更新**：超限提示新增「可传 limit 提高展示数（最大 250）」动作，与收窄 path/拆分 pattern 并列。
- **测试**（`ac-fs-search/tests/fs-search.test.ts` +3）：默认 50 截断且 total=80/note 含指引；limit 250 全量内联无截断 note；limit 越界钳制（999→250、0→回落默认）。套件 16 全绿；typecheck / check:deps 0 错。

### Changed（版本检查对齐自托管下载面——electron-updater 退役，2026-09-21 分发自托管裁决落地）
- **版本检查双源化**（`ac-web-api/src/version.ts`）：主源改为自托管下载面 `http://47.110.63.135/manifest.json`（国内直连，releases[0] 即最新），失败降级 GitHub Releases API 兜底；任一成功入 TTL 缓存，双败 `checkFailed` 不垫假数据（原语义不变）。`DOWNLOAD_BASE` 常量导出；`system/version-check` 与 simulate 通道的 `latestUrl` 对齐下载主页（旧值 GitHub Releases——桌面安装包已不上传该处，链接失效）。
- **桌面壳退役 electron-updater**（`desktop/main.mjs`）：CI 已改 `--publish never` 后 feed 指向的 GitHub Releases 永远拿不到新版本——换 ~30 行 manifest 检查：拉下载面 manifest 比版本，有新版发系统通知（点击打开下载页），三平台同构提醒制（macOS 行为不变）；fail-soft。`desktop/package.json` 删 `electron-updater` 依赖与 `publish` 配置。
- **文案对齐**：VersionDialog 桌面模式「应用内自动更新」假文案换「下载页获取安装包覆盖安装」；「查看 Release」按钮换中性「获取安装包」（latestUrl 随源而变）。README 桌面版下载段改指下载页。
- **测试**：version.test.ts fetchLatestRelease 用例扩双源（manifest 主源命中不打 GitHub / 兜底 / 双败 / 形状坏走兜底）；集成测试 simulate latestUrl 断言改下载主页。version 8 + port-b 37 + 集成 version 段 4 全绿；typecheck / webui:typecheck / check:deps 0 错。

### Changed（输入框工具栏文案与象形——提权/工具调用模式按钮）
- **提权按钮**：不再显示「提权·完全/提权·沙箱」合成词，按钮文案直接取当前档位名（默认权限/沙箱访问/完全访问——与菜单项 Label 同源对称）；三档象形分化——`shield`（默认）/`shield-half`（沙箱访问：半盾=白名单内半开放）/`shield-off`（完全访问：无盾=不受限），按钮图标随档切换。`shield-half`/`shield-off` 入驻 webui-kit icons（lucide）。
- **工具调用模式按钮**：四档 Label 补全语义——默认工具调用/标准工具调用/程序化工具调用/无工具调用（按钮与菜单同源）；图标按调用方式分化——`settings-2`（默认：跟随 Agent 配置）/`mouse-pointer-click`（标准：逐个直调）/`braces`（程序化：run_code 代码编排，保留）/`message-circle`（无工具：纯对话），按钮图标跟随当前档。`settings-2` 入驻 webui-kit icons（lucide）。旧 `wrench`/`message-square` 引用退役（`message-square` 图标本就未注册，兜底图标误用一并修正）。

### Changed（输入框编辑器转正 tiptap——旧 textarea+overlay 双层面退役）
- **PromptEditor 单层渲染转正**：输入区改 tiptap v3（ProseMirror 纯文本段落 schema），文字与 token 药丸（/技能 @文件/Agent #会话）同 DOM 渲染——旧「透明文字 textarea + 同度量 div 遮罩」双层面的错位根因（编辑控件与 DOM 布局两条排版管线的引擎级差异：kerning/断行点/亚像素取整）在结构上不可能发生。数据面零变化：`getText('\n')` 与旧 v-model 字符串逐字节一致（send/草稿驻留/mention 数据模型不动）；token 检测单源 `mention.ts tokenizeMentionHighlights` 原函数喂 PM Decoration。
- **键盘/IME/粘贴语义保持**：Enter 发送/忙态排队/Cmd+Ctrl 插话等键盘协议经 props 委托回 ChatInput；IME 组合原生处理（组合期不派发 activity——等价旧组合门）；文件粘贴拦截挂附件、纯文本粘贴经 schema 归一（富文本自动降级纯文本）；高度固定 3 整行（63px）+ 内滚 + 隐藏滚动条（与旧 textarea 面同策略）。
- **程序性写入门**（`withoutActivityEcho`）：外部改值（发送清空/草稿恢复/mention 替换）与光标操作期间的 dispatch 回声不触发 mention 重检测——Tab 插入 token 后弹层稳定关闭。
- **退役面**：`.ta-wrap`/`.ta-highlight`/透明文字 textarea/组合镜像（compositionMirror）/滚动同步（syncHighlightScroll）/highlightSegments CSS+JS 约 220 行删除；`mention.ts` 的 `buildHighlightSegments`/`HighlightSegment`（旧 overlay 分段器）删除；localStorage `chatinput:editor` 开关退役（tiptap 为唯一编辑面）。旧实现备份：Note/AgentChat/backups/2026-09-21-chatinput-overlay-retired/（转正前 ChatInput.vue 全文 + 本次 diff）。
- **依赖**：ac-client-ui-conversation 增 @tiptap/core/pm/vue-3 + extension-document/text/paragraph（3.31.3，MIT，静态进 ConversationView chunk：336.76 kB / gzip 106.58 kB）。

### Added（run_code worker 防退化护栏——引导链 + 快照回退，backlog 立项①）
- **引导链三级候选**：dev `worker.ts` → 进程内快照 → tmpdir 磁盘快照（裁决：不做 git HEAD 第四候选——非所有用户装 git；bundle 仅发布形态存在，dev 检出下不依赖）。候选在 ready 握手前 error/非零 exit/exit(0)/10s 握手超时/协议版本错配 → terminate 换下一候选；全部耗尽 → 可诊断错误（附恢复指引）。检测边界仅限 `workerReady=false` 阶段——程序自身错误不触发降级，dev 行为不被护栏遮蔽。
- **快速路径**：spawn 前对 dev 源码做 strip 试擦除，语法坏直接跳过 dev 候选（省一次 spawn 周期）；strip 通过仍可能运行期坏，握手检测兜底。
- **引导快照**：run 顺利收到 done（= worker 机制完整存活证据）即把本次 spawn 读到的 dev 源码擦除后缓存（内存 + tmpdir 磁盘 hash-gated 写入；裁决：tmpdir 可接受——重启丢失只是回到无护栏基线）。时效性闸 = `PROTOCOL_VERSION`（protocol.ts 新常量，ready 消息携带互认）——版本错配拒用快照并告警，防陈旧快照与主线程协议错配。
- **降级可见**：走了快照回退的 run 在 output 顶层附 `bootDegraded` 告警（dev worker 引导失败原因 + 快照可能落后提示 + 修复后自动恢复）；ready 消息被握手探针消费的竞态经 sendInit 幂等补发修正。
- **测试钩子** `__runCodeTestHooks`（setMemSnapshot/seedDiskSnapshot/seedLibStore/libStoreKeys）——事故场景不能真改 worker.ts，以注入形态验证。
- **测试**：run-code 集成 +3（成功 run 刷新快照 / 正常路径零降级告警 / 快照落盘多候选共存不干扰）。dev 坏态全链路验收（手动改坏 worker.ts → 自动降级）留手动清单。run-code 域 81/81 + typecheck 全仓 0 错。

### Changed（run_code lib 注册表自愈——无参清单纯静态化 + 坏条目自动剔除，backlog 立项③）
- **`lib.resolve()` 无参 → 纯静态清单摘要**（裁决 #2：未指定执行函数则不予任何执行）：`{ 名: { kind, size, preview } }`，不执行任何库源码——旧形态全量求值有执行副作用 + 单条坏库炸整次列举两宗罪。具名 `resolve('名')` 仍返回求值本体（使用路径不变）。SDK 投影（DEFAULT_GUIDANCE）与工具描述文案同步。
- **坏条目调用期自愈**：函数形态库值经包裹层——调用爆 ReferenceError 时改写为可读错误（指向 define 闭包陷阱 + 修复指引，`fn.toString()` 不携带闭包环境），并记入 `libRotted` 随 done 带出；主线程从会话级注册表剔除，下 run 起不再注入。try/catch 吞掉异常不遮蔽剔除事实；与「失败 run 不回写」正交（剔除的是存量坏条目，本程序新 define 的回滚语义不变）。`name`/`length` 透传，sync 函数保持同步（Promise 结果挂 .catch 装饰）。
- **行为变更说明**：无参 resolve 旧语义（全量求值对象）的既有测试断言已随语义更新；模型侧引导文案已同步。
- **测试**：run-code 集成 +5（无参摘要形态 / 清单纯静态 vs 具名求值对照 / 坏库可读错误+rot 剔除 / 被吞掉的 ReferenceError 也剔除 / 好库零干扰回归）。
### Fixed（edit 括号配平预检报错定位具体化——字符偏移 → 行号 + 行预览）
- 配平失败原因中的裸字符下标（如「位置 124732」——编辑后内容的偏移量，对人与模型均不可读）换算为「第 N 行第 C 列（该行内容预览）」，行号口径与 read 工具一致；未闭合类错误（栈残留）原先不带任何位置，现指向未闭合开括号/反引号所在行。报错明示坐标按编辑后（被拒绝、未写盘）内容计，避免按现盘文件行号对不上。栈内部记号 'T'/'P' 进文案时转为人话（模板字面量 / 模板占位符）。
- 测试：edit-core +2（多余闭括号指向出错行 / 未闭合开括号指向开启行，均断言文件原状）。

### Added（grep 工具画像治理——09-20 会话画像 §①③④⑤ 四项框架侧优化）
- **grep `fixed: true` 字面量直通（画像 §①——88% 失败单类消灭）**：09-20 会话画像中 grep 失败 25 次里 22 次为同一形态——函数调用式当正则（`close(`、`this.journalStep(` 等括号/点未转义的 "Unterminated group"）。新增 `fixed` 参数：pattern 按原样文本匹配（自动转义全部正则元字符），不做正则解释。参数面经注册表同源投影自动透出 run_code SDK 与顶层工具面（零投影层改动）。既有「转义建议」提示保留为双保险，0 命中分支的提示语同步升级为直接给出 `fixed: true` 等价形式。
- **walk 缺省跳过构建产物目录（画像 §③——产物命中污染）**：`ac-glob-core` SKIP_DIRS 分层化——`SKIP_BASE`（VCS/依赖/缓存，与用户意图无关）+ `SKIP_DIRS`（叠构建产物 dist/release/out/build/coverage/.vite/.cache 等）。缺省跳过；`walkOptions.skipDirs` 整表覆盖（明确要搜产物时传 `SKIP_BASE` 稳定引用）；`walkFiles` 返回 `skippedRoots`（根层被跳过段），glob/grep 结果 note 透出「已跳过构建产物/依赖目录——确需搜产物时 path 直接指向该目录」。动机：画像中无 path 概念搜索的 60+ 文件命中近半落在 dist/desktop/release 等生成物（`durable-interaction` 267 命中/60 文件），真实源码另在 src/ 下，产物命中纯噪声且吃掉 250 内联预算。
- **grep/glob 路径不存在 → 近邻目录建议（画像 §⑤——猜名失误）**：error 附「最近邻目录（是否想搜）」（父目录兄弟中编辑距离 ≤2 的目录名，如 `src/ac-skills` → `src/ac-skill`）。保守设计：只建议同层目录、不自动改写；path 不支持通配（`src/ac-plugin*`）的失误也被覆盖。
- **宽结果 note 增强（画像 §④）**：超过内联上限的提示补充命中文件数与具体收窄指引（收窄 path 到具体包/目录，或拆分交替分支 pattern）——画像中 `inject|注入` 单次 1413 命中/62 文件的形态，提示语直接指向两类收窄手段。
- **测试**：glob-core +2（SKIP 分层断言/skipDirs 覆盖）、fs-search +4（fixed 直通 + 字符类交叉验证/近邻建议命中与无近邻不提示/产物默认跳过 + note 透出 + path 直指产物目录仍可搜）。glob-core 11/11 + fs-search 13/13 + typecheck + check:deps 全绿。
### Fixed（run_code 模板串转义税治理——SDK 投影引导 + 擦除失败修复提示，backlog 立项②）
- **SDK 投影纪律行（方向二）**：`DEFAULT_GUIDANCE` 新增「字符串书写纪律」——模板串内嵌反引号是头号擦除失败源（09-20 画像 §② 占失败 2/3，11-19 三次实证升回该修项）：内嵌反引号须转义（`用 \`pwsh\` 执行`）或改用单/双引号串；多行文本优先 ['行1', '行2'].join('\n') 拼接；模板串内字面 ${ 写 \${。run_code 工具体 code 参数描述同步收编（并存形态下的唯一引导面）。
- **擦除失败修复提示（方向一轻量版）**：worker 程序体与 lib 源码的类型擦除失败不再裸报 parse error——按源码特征附针对性正解（源码含反引号 → 转义示例 + join 拼接建议；含 ${ → 字面量转义指引；无命中保留 enum/命名空间/参数属性通用指引）。
- **测试**：projection +1（纪律文本断言）；run-code 集成 +2（坏形报错带修复提示 + 转义正解可执行自证）。正解自证用例自身踩了「JS 单引号串中 \` 反斜杠被吃」的转义坑（修正为 \\ 后通过）——转义税现场再实证。run-code 集成 50/50 + projection 9/9 + smoke 通过；typecheck 对 run-code 系零错误（ac-session 两处既有错误属另条在途工作流）。
### Changed（ask_questions 挂起重构——loop/run-idle 自然停点拦截，src/docs/ask-questions-suspension-plan.md）
- **工具体退化为发起体**：ask_questions 的 execute 不再内部阻塞等待（原 ~150 行四重等待：replied 事件 + 150ms 轮询 + deadline + signal）——校验归一 → durableInteraction.open（write-ahead 不变）→ session.recordContext(source:'durable-interaction')（run 活跃时落 partials.jsonl journal 注入行，消费点真序提升）→ 即返 `{status:'awaiting_user', interaction_id, questions, notice}`。等待脱离工具执行环境，归系统持有。
- **loop/run-idle（新事件，waterfall/@scope run）**：run 自然停点（无工具调用且 steer 已消费尽）先不收束，领域行可注入材料续走**同 run**（消息数组连续，KV 前缀稳定）。注入位置 = messages 头部（紧邻 system——跨续走前堆栈形态唯一稳定安全位）；续走步不占 maxSteps 预算（budget 计数与步序 index 分离——修复初版 index-- 导致的步序重复、settlement 折叠吞步）；挂起中 abort → interrupted 收束。无监听器时行为与旧版逐字节一致（恒等性测试锁定）。
- **ac-ask-questions idle 监听器**：登记表（id → agent+conversationId）对账本 run 打开的交互——挂起等 replied/closed（+轮询双保险+deadline 自查 close('timeout')），答案经 answerNotice 注入 user 语义位消息续走；超时注入「未响应」通知由模型自行决断。登记表同时在 abort/收尾时清账——late-reply 据此精确判定「run 已死」（替代旧 listRunning 探测）。
- **late-reply 精确化（裁决 #4）**：run 死后作答回投仍走 deliver(sender:'event')，但移除 backfillToolResult 补记——新形态 partial 步行 result=awaiting 标记（非 null），stepsComplete 门天然满足，无需补记。活续走与崩溃恢复产出相同会话转录形状（ask 步 + context 答案行）。
- **ac-run-code 语义（裁决 #2）**：run_code 内调用 ask_questions 即返 awaiting——程序体无法在本 run 拿到答案做分支（接受），notice 文本引导收尾；预算冻结的 ask 分支退役（冻结机制保留给 approval 等挂起交互，budget-freeze 测试改用通用挂起探针验证机制本身）。
- approval 不动（裁决 #3：门禁判定语义，保持挂起形态）。
- 测试：loop +6（run-idle 专项）/ ask-questions 重写 16 + 全链路 4（loop+di+ask 同装配：挂起-作答-同 run 续走/中断/超时/session 缺席降级）/ budget-freeze 重写 5 / singles-refresh 全链路适配（收束行折叠形态断言）。事件目录锁定清单 +loop/run-idle。

### Added（lib DX 增强——直调糖 + 自由变量告警，2026-11-19 会话实证驱动）
- **直调糖**：lib 的属性访问改 Proxy 代理——`lib.已注册名(...)` 与 `lib.resolve('名')(...)` 同通道同结果。Agent 误把 lib 当 tools 用（`lib.add({a,b})` 形态——会话实测确认的高频误用）不再裸炸 `TypeError: lib.add is not a function`：正确调用直接成功，未注册名给带注册指引的错误。保留名集合（define/resolve/then/catch/finally/toJSON/valueOf/toString/constructor）穿透不误炸（防 Promise 探测与 JSON.stringify 误入注册表）。
- **自由变量告警**：`lib.define` 期词法扫描函数体内的自由变量（非参数/非局部声明/非白名单全局）——`lib.define('trap', (s) => s.slice(0, LIMIT))` 这类闭包捕获形态在注册时即返回 warning（`fn.toString()` 只带走源码不带闭包环境，跨程序调用必炸 ReferenceError，而注册/resolve/同程序直调全成功——「测试时好、复用时炸」的静默陷阱在 define 期露头）。告警不拒绝（词法近似，误报可容忍）；SDK 投影同步双形态教学。
- 测试 +5：直调糖等价性 / 闭包捕获告警 / 自包含零误伤 / 保留名穿透 / 未注册指引。run-code 66/66 全绿。

### Fixed（run_code 工具链 DX 五连修——2026-11-19 使用画像 Ⓐ/Ⓑ/Ⓒ + 09-20 追记）
- **edit 行尾归一化 + CR 双写治理（画像 Ⓑ，一级痛点：28% 失配率根因）**：① old_string/new_string 进匹配空间前自动 LF 归一化——模型从 read 复制的文本带 CRLF 不再失配，new_string 的 `\r\n` 不再被写回行尾恢复叠加产出 `\r\r\n`（一次行尾损伤放大成 27 次连环失配的链条在源头切断）；② 读入时修复存量 `\r{2,}\n` 损伤（`repairDuplicatedCr`，结果 `repairedCr` 处数回显）+ 写回终检双向堵截；③ 失配错误附定位线索（old_string 某行与文件第 M 行全等 → 失配在附近其他行；或最接近实际行）与行尾统计诊断——一行线索顶十次盲试。
- **pwsh/bash 结果分类（画像 Ⓐ：统计口径失真 + 模型误判风险）**：退出码非 0 拆两类——`failure_class: "command-feedback"`（命令按预期运行后的非零退出：测试红灯/断言失败/grep 无命中——ok=true，输出与退出码保留在 output，引导语随 note 送达）与 `failure_class: "invocation-error"`（命令未跑起来/语法失败：ParserError/command not found 含中文 PowerShell 本地化形态——ok=false + error）。vitest 红灯反馈环不再计入工具失败统计；SDK 投影同步教学（不要因非零退出码误判链路故障绕路重试）。
- **grep 转义建议（画像 Ⓒ）**：pattern 编译失败或 0 命中且含未转义正则元字符（`async records(` 类函数名直接当 pattern 形态）→ 附转义后的建议 pattern，一条信息修复全部同类失配。
- **lib.define 即时诊断（09-20 追记 Ⓐ）**：value 为对象/数组/数字等非源码形态时当场抛带正确示例的指引（对象无法跨程序传递——注册读取/加工逻辑的函数），不再静默错值到 resolve/调用点才炸。
- **load_skill 注入型语义显式化（09-20 追记 Ⓑ）**：工具 description 标注「返回值只有回执（status:"injected"），正文不进返回值——程序内判定成功看 status，不要把返回值当数据处理」。
- 测试：edit-core +6（CR 双写回归）、shell-foreground +3（分类语义）、fs-search +2（转义建议）、run-code +2（define 诊断）；typecheck 全绿 + 单测 1872 通过（webui port-b 1 例为工作区既有日期敏感失败，与本轮无关）。

### Added（标签配置抉择组——分组内 tag 合一为下拉单选）
- **目录元数据**：`TagDeclaration` / `TagCatalogEntry` 新增 `exclusive`（抉择组名，同组互斥）与 `exclusiveNone`（组内「都不选」缺省词——进目录但不落词，缺席即语义）。三组挂载：access-tier（base-access **显式进目录**补全分组 / sandbox-access / full-access）、tool-mode（tc-none / tc-base / tc-programmatic）、browser-tier（observe / manipulate / inject，ac-web-tools 声明）。
- **前端**：AgentPane 分组区混合渲染——抉择组聚合为「启停胶囊 + 换档弹层」（新组件 `TagChoice.vue`：左半启停开关——on 亮色显当前档、off 幽灵态显缺省档；点击停用回组缺省/启用恢复上次选择或首档；右半 chevron 弹层换档——两行选项、check 选中态、document 点外关闭、单开原则，对标 ChatInput dd-menu 交互模式；组内普通词如 web 照常徽章）。落词单源 `ac-client-ui-agents/client/tagExclusive.ts`：同组至多一词、exclusiveNone 缺省词不写入 tags（wire 形态不变）、tier 族选高层连带写齐全部低层词（browser 组选 manipulate/inject 连带 observe——requiredTags AND 地板）。目录不可用（行未装配）时回落既有徽章形态，行为不变。
- **判定面零改动**：tierOf / toolModeOf / browser 层级门禁（tier=max）全部基于「tags 含某词」原语，不消费 exclusive 元数据——落词一致即语义等价。存量 tags 多词并存的手工编辑旧态反解为 items 序最高词（展示层宽容）。
- **标签短名化**（后续打磨）：描述已足够承载语义，名称收短——label 表三组抉择词/browser 层级词/能力族全部收 2-6 字短名（如 沙箱档/完全访问/程序化/无工具/观察/交互/注入/历史回放）；展示名取值链 = label 表 → description 冒号前段（目录约定首段即短名）→ tag 本名，后端 RESERVED/web-tools 声明的 description 首段同步收短（弹层首行/胶囊启用态文案单源）；普通徽章与回落徽章去掉 tag 本名前缀（只显短名，全信息在 tooltip）。
- **关闭态描述**（后续补强）：无缺省词的组（如 browser-tier）关闭态只显「关闭」二字，组意义与全关后果无处表达——新增 `exclusiveOffDesc` 声明字段（合组一致，声明方提供）。呈现：关闭态胶囊置灰已表达状态，文案直接写描述（无缺省词组 = offDesc，如 browser-tier 的「停用后 browser 工具不可见（observe 是工具可见性地板）；web_search 不受影响」；有缺省词组 = 缺省词自身 description，目录单源）；弹层顶部补「关闭（都不选）」选项（原本只在左半启停，弹层无入口）。
- **点外关闭**（后续修复）：TagChoice 弹层原 document click 监听在设置面板壳内失效——壳层 `sp-panel @click.stop`（SettingsPanel.vue）拦截了冒泡，事件到不了 document（ChatInput 在主视图无此壳层，同款写法恰好能用）。改捕获阶段 `pointerdown` 监听 + `rootEl.contains(target)` 容器判定——捕获从 document 往下走，任何祖先的 `@click.stop` 都拦不住（弹层外点关闭的结构性修法）。新增 `tag-choice.test.ts`（6 例：开合/落词/点外关闭，含「祖先 @click.stop 不阻断关闭」回归用例）。
- **测试**：新增 `tag-exclusive.test.ts`（9 例：聚合/反解/落词规则）与 `tag-choice.test.ts`（6 例：胶囊交互）；tag-registry 测试补 base-access 进目录与 exclusive 透传断言。typecheck 全绿（根 tsc + webui vue-tsc）+ 单测 1843 通过。

### Fixed（桌面壳桥端口三重失效——listen EACCES 整壳崩溃事故）
- **现象**：部分 Windows 用户启动桌面端弹 "A JavaScript error occurred in the main process: listen EACCES 127.0.0.1:3831" 后整壳退出。根因三重叠加：① 桥端口（后端口+1）从不探测验证——Windows Hyper-V/WinNAT 动态排除区可覆盖任意高位口（3830 落块外而 3831 恰落块内即触发）；② `startBridge` 用同步 try/catch 包异步 `listen()`——EACCES 经 error 事件抛出，catch 永远捕不到（虚假防御）；③ 桥 server 无 error 监听 + Electron 主进程无 uncaughtException 兜底 → 默认弹窗整壳崩溃。
- **P0（修虚假防御）**：`startBridge` Promise 化（resolve 实际监听口 / reject listen 错误）+ `srv.once('error')`；编排层 catch 后降级日志——桥起不来 = 设置面板存储节隐藏，其余功能不受影响（真正兑现原注释的"非致命"承诺）。
- **P1（端口防御链）**：桥候选序列 `pickedPort+1 → +4` 逐个试绑（壳层），前端 `bridge.ts` 同序列探测（首个探活成功者胜出并缓存基址）——排除区命中/被占/随机口落保留块边缘等"端口对"耦合故障全部消除。顺带补齐桥 CORS：桥口与页面口不同源，无 CORS 头则浏览器拦死跨源 fetch（此前端口没被占面板也看不见）；仅放行回环 Origin（与 ac-web-server checkRequestOrigin 同口径）。
- **P2（纵深兜底）**：main.mjs 加 `uncaughtException`（留现场落盘 backend.log + 显式错误框 + 杀后端树后退出）与 `unhandledRejection`（落盘不退出）——下一次任何路径的异步异常不再裸弹 Electron 默认框。
- **测试**：新增 `ac-client-ui-desktop-storage/tests/desktop-bridge.test.ts`（5 例：EADDRINUSE reject / 成功 resolve+CORS 应答 / 非回环 Origin 拒绝 / 候选序列顺延）；vitest.config.ts 增 electron alias → `desktop/tests-support/electron-shim.mjs`（测试态垫片，生产打包不经 vitest）。桥测试 5/5 + webui/web-server 定向 490 例 + 根 typecheck 全绿。

## [0.8.10] - 2026-09-18

### Fixed（忙态投递测试断言时序——settleToolMode 异步化后同步断言扑空）
- `chat-core.deliver` 自工具模式继承写落定等待（`await settleToolMode`）引入后，deliver 在微任务后发出——feed-run-busy ×2 / feed-queued-echo ×1 的同步断言扑空（deliverParams undefined）。用例改 async + 双微任务 flush；2292 测试全绿。（v0.8.10 首次 CI 因之失败，本批修复后重发标签。）



### Changed（ac-sap-adt 引擎升级 @nefevcore/abap-adt-core 0.10.0 → 0.11.0）

- **连接自由文本备注**：`adt_create_destination` 增 `description`（manual 与 GUI 导入双模式）——Agent 起名的连接不再需要看名字猜用途；`adt_list_destinations` 面可见；overwrite 保持既有描述（managed 重写不抹手工值）。

- **FUGR/FF 函数解析修正**：函数模块定位改走 search，不再对未知组伪造组 URI（修「FUGR include 编辑 403/404 后反复试探」类弯路的根因之一）。

- 本行为纯引擎换代：工具目录/策略/注册表随引擎下发，零适配层改动；ac-sap-adt 域 20 测试全绿 + 根 typecheck 通过。



### Fixed（run_code lib 引导缺「形态」语义——大结果数据误入注册表撞容量闸后弃用 lib）
- **现象**（7f48aaff 会话实测样本）：92 个程序仅 1 次尝试 lib.define——把 patch 后的 148KB ABAP 源码当数据 blob 塞 lib，撞 64KB 容量闸抛错；此后全会话弃用 lib，同一对象被重读 ~20 次。模型的跨程序数据传递直觉与 lib「函数注册表」定位错位：它不知道该存的是「读取+加工」函数而非数据本体。
- **修复**（三处文案，零行为改动）：① DEFAULT_GUIDANCE 增两条——「lib 存小型工具函数（≤数 KB），勿存大结果数据；大数据传递正解 = 把读取/加工逻辑包成 lib 函数调用时现算」+「同一对象被多程序反复读/改的典型场景」；② worker.ts 容量闸错误信息同步形态指引（撞墙时学到正确姿势而非弃用）；③ 工具卡 description 与 prompt.ts 互斥形态注入各补一句。
- **验证**：run-code 域 57 测试全绿（projection/switch/budget-freeze/run-code）；根 typecheck 零错误；projection.test 断言按 DEFAULT_GUIDANCE 首行动态锁定，不受文案演进影响。

### Changed（文档归整 2026-09-18：28 份收官过程文档移仓库外归档根 + 三级索引重写 + 失效引用修复）

- **归档**：M7-M25 里程碑终稿（11 份）、m15/m16/m17 对账套件（10 件）、WebUI 适配器系列（4 份）、程序化模式三件套+研究报告（4 份）、T0/精简审计（3 份）→ `Dev\Note\AgentChat\docs-stale-2026-09-18\src-docs\`（git 记删除，仓库不再留存过时副本；归档根带 README 清单与回迁规则）。

- **索引重写**：docs/README.md（归档根从失效的 `Dev\docs\AgentChat` 改指 `Dev\Note\AgentChat`，补 2026-09-18 批次与收官判据）；src/README.md 设计档案索引（增标签系统行、补归档根注，文件清单对齐现状）+ 轨道历史注；根 README（v0.6.2→0.8.9、37 包旧口径→119 ac-* 包、文档章节对齐）。

- **失效引用修复 7 处**：session-design / tag-system-report / tags-include-semantics-report ×2 / llm-provider-model-plan ×2 / src/README 里程碑表——全部补归档根指路。

- **解跟踪误入产物**：vitest-out.txt、desktop/release/ 构建副本（补 .gitignore）。


### Fixed（页面/托盘后台化再切回：断线重连被节流拖延、兜底轮询死区、断线窗口漏帧无对账）
- **现象**：切走一段时间再回来（浏览器后台标签 / desktop 托盘隐藏——visibilityState=hidden 期间），要等数秒到数十秒才恢复实时；断线过的会话缺消息，直到手动切会话或最多等一个轮询周期（空闲态 60s）才补上。
- **根因**：浏览器对 hidden 页面的节流是三层叠加——rAF 停摆、定时器 ≥1s（Chrome 后台 5 分钟后强节流至分钟级）、内存换出。前端此前在"可见性恢复"时机零处理：① wire 的重连 setTimeout 在后台被无限拖延，切回也不提前；② runview 兜底轮询的 visible 守卫只跳过 tick 不重排——切回后相位不变，最坏仍要等满一个 interval；③ onOpen 重连恢复链只清占位（loading/流式残留）不补数据——断线窗口丢失的帧无确定性补偿。
- **修复**（三处，均增量逻辑不动渲染管线）：① wire.ts 新增 resumeFromBackground() + 模块级 visibilitychange→visible 监听：断线态跳过退避等待立即重连，退避归零（用户在场 = 服务优先于避让）；② runview 兜底轮询改"后台顺延"——hidden 期 tick 扑空不清 timer，visible 首 tick 即刷 + 重建定时器把相位锚回前台，另在事件刷新 effect 挂 visible 立即 refresh（消"切回后最多再等一个 interval"死区）；③ feed-core onOpen 恢复链补历史对账：对当前活跃对话（direct/group/single 三形态）重拉首屏历史，与切会话同管线（requestId 时序守卫防乱序合并，fingerprint 短路保服务端 unchanged 轻载荷），feed init 补幂等守卫防订阅累积。
- **验收**：webui/tests/visibility-resume.test.ts（8 用例：退避取消与归零、健康连接无操作、hidden 不误触；轮询顺延与立即刷新；三形态对账与无活跃不请求、init 重入守卫）；feed 族/portb-e2e/runview 回归 23 例全绿；webui+根 typecheck 零错误。

### Changed（新建 Agent 选「默认服务商」→ model 落 null，不再物化默认池连接）
- **现象**：新建 Agent 时模型字段默认继承「默认服务商」的模型——创建时点的默认 provider+model 被固化写进档案；之后全局换默认连接，存量 Agent 不跟随；档案核对呈现的是用户从未选择过的模型。
- **根因**：`agents/create` 写口对「未携带 model」物化 defaultPoolConnection（`provider = 池条目名, model = defaultModel`，自定义默认连接无 defaultModel 时回落清单最新项），且无默认连接可解析时前置 fail-closed 拒绝创建。而编辑面「默认」选项的既有语义是 `model: null`（投递侧 router 对 falsy model 回落默认池连接）——同一「默认」承诺在 create/update 两面形态分裂：create 固化、update 引用。
- **修复**：create 未携带 model 且非 virtual → 显式存 null（与 update 面清除同形态），删除物化块与前置校验——解析延迟到投递侧（无默认连接时在投递时 fail-closed，报错位置不变）。全局默认连接热更对所有「默认」Agent 即时生效；档案世界与运行时世界一致。

### Fixed（send_agent 投递虚拟端点静默丢失——入站消息滞留内存不落盘）
- **现象**：Agent 经 send_agent 给用户（虚拟端点）发消息返回 ok，但 UI 全程无感知（无气泡/无未读/刷新也无历史），news 例行简报投递后目标会话文件零写入；偶发——用户恰好随后打开该会话或在其中回复时消息会"复活"。
- **根因**：ac-session 入站入账（router/message-received / conversation/steered）只入队不落盘，落盘依赖后续定向 flush（tool/before-execute / reply-completed 均 flush 发起方桶）。虚拟端点无 LLM run——无 reply-completed、无工具 checkpoint、目标桶再无任何活动，pending 永久滞留内存；此前的"成功"全靠用户读访问/回复触发的兜底 flush（幸存者偏差）。
- **修复**：入账即 flushBestEffort（fire-and-forget，不阻塞 emit 链）——入站消息本身是用户可见副作用，与 tool/before-execute 的"副作用前 durable"同语义。顺带覆盖 agent⇄agent 委托在对方开跑前的崩溃窗口。回归测试锁定（无任何后续 run/读访问时断言文件已有消息行）。

### Changed（思维链吸附过渡柔化——header 渐隐 + 链体顶部模糊带）
- 展开的思维链滚动吸附时（chain-header sticky 于消息区顶），原先纯色底 + 内容硬切边：header 增设 macOS 式纯色渐变遮罩——page 色不透明段延伸至底部 8px 遮蔽余量带（padding 撑高 + 负 margin 抵消，不占布局）后向下渐隐，卷入的链体内容柔化淡出。遮罩常驻 .expanded（header 恒居可视顶，无需 JS 判定吸附态）；未吸附时仅渐变尾端薄扫首卡顶 ~2px（alpha ≤25%），视觉不可辨。

### Fixed（UNIVERSAL_TAGS 静默注入致协作工具对存量 Agent 消失）
- **现象**：升级后存量 Agent 的协作工具（send_agent 等 collab 族）静默消失。
- **根因**：双写口语义分裂——`agents/create`/`agents/update` 写口对「新建且未传 tags」静默补基础族（写口世界有 collab），运行时却按落盘 tags 计算（无 collab）；叠加管理面板 reserved 目录词徽章恒亮展示，管理员核对时看到的是写口世界，掩盖了落盘真相。
- **修复**：写口不再代填（tags 完全以调用方传入为准——基础族预选回归创建面显式传入，`createAgent` 前端签名补 tags 透传）；徽章 on 态改按落盘 tags 计算（reserved=目录恒有此词 ≠ 该 Agent 恒有此标签）。agent-admin 回归测试锁定。

### Fixed（冒烟被机器级 AGENTCHAT_DATA_ROOT 劫持——gpt-4o-mini NO_PROVIDER）
- **现象**：`pnpm smoke` 在设置过 `AGENTCHAT_DATA_ROOT` 的机器上必现 `LlmError: model "gpt-4o-mini" 无法路由到任何 provider`（测试全绿、冒烟独红）。
- **根因**：smoke.ts/smoke-run-code.ts 的「外部 env 已设则尊重之」分支——机器级 env 指向真实数据根（如 `workspace/home`，无 openai 连接）时，冒烟跳过自建三连接 fixture、用真实配置 boot，硬编码的 `gpt-4o-mini` 断言即 NO_PROVIDER；且 probe/会话文件会写进真实数据根。
- **修复**：冒烟数据根无条件锚定 `<repo>/workspace/test`（自清理 + 三连接 fixture），加与 vitest global-setup 同款路径护栏；不再读外部 `AGENTCHAT_DATA_ROOT`。两个脚本（`pnpm smoke` / `node src/ac-app/src/smoke-run-code.ts`）同批修复，实测全绿。

## [0.8.9] - 2026-09-16

### Added（桌面壳数据根可配置——指针链 + 设置面板「存储管理」）
- **指针读取链**（desktop/main.mjs，P1）：`env AGENTCHAT_DATA_ROOT`（调试/CI 覆盖）> 注册表 `HKCU\Software\AgentChat\DataRoot`（预留：安装向导/企业部署写入面，win packaged 形态）> `<appData>/AgentChat/data-root.txt`（设置面板写入面）> 缺省 `<appData>/AgentChat`。指针文件放缺省目录（稳定锚点——logs 恒在此，数据根可换而引导配置不丢）；指针失效 = 回落缺省 + 日志留痕，不 fatal。日志目录恒定缺省目录（迁移后重建）。
- **壳层存储桥**（P2 壳半边）：独立回环 http server（pickedPort+1）——`GET /desktop-bridge/storage`（当前根 + 占用统计）、`POST …/storage/pick`（Electron 原生目录选择——dialog 仅主进程可用，此即桥存在的理由）、`POST …/storage/set`（目标目录必须为空〔防吞并已有社区〕→ 可选迁移〔关后端 → rename 同盘原子 / 跨盘 cp+校验+删源，失败保源〕→ 写指针 → 壳层 relaunch）。仅桌面形态存在；非桌面/桥端口被占 = 前端 fetch 失败 → 设置节自动隐藏。
- **前端行 `ac-client-ui-desktop-storage`**（P2 前端半边）：settings:section 选举席贡献「存储管理」节（StorageHost.vue：位置 + 徽章 + 占用明细 + 迁移选项 + 确认弹层；bridge.ts 同源族端口推导 port+1 + 探活超时）。组合根两表 + ac-app 依赖同步。桥 pickedPort+1 与 vite 3831 理论撞号——仅 Electron 壳内存在（无 vite），无实际冲突。
- **验证**：行单测 2 例 + 全仓 tsc + check-deps + webui:build 全绿。

### Fixed（steer 消息丢失：连续插话时首条被覆盖）
- **现象**：Agent 运行中连续发送两条插话（steer），首条消息从会话流消失，Agent 只看到第二条。
- **根因**：`ac-agent-loop` steer 收集面——连续 steer 写入覆盖竞态，首条未入下一轮注入集。
- **修复**：收集路径改为追加语义，连续 steer 各自保留并依序注入；`steer.test.ts` 扩例锁定；agent-loop 全部测试 + 根 tsc 干净。

### Fixed（ask_questions 选项对象形态归一——[object Object] 消除）
- **现象**：模型发 `{label, description}` 对象形态选项时，前端选项显示为 `[object Object]`。
- **根因**：工具面 `String()` 直转且污染选项照常放行（schema 声明 string[] 但模型不守约是常态）。
- **修复**：后端 `optionText/normalizeOptions` 归一（`{label,description}` → `"label —— description"`，垃圾项丢弃）+ 前端 `pickAskQuestions` 同款双防御 + 回归测试锁定。

### Changed（NSIS 安装向导化——安装位置可选）
- `desktop/package.json` nsis：`oneClick: false` + `allowToChangeInstallationDirectory: true`——运行 exe 进传统安装向导（欢迎页 → 选安装目录 → 快捷方式勾选 → 安装）；`/S` 静默参数仍可用。自 0.8.9 生效。

### Added（工具标签化——47 工具全量 requiredTags 迁移，能力面收敛到标签轴）
- 各工具行注册面声明 `requiredTags`（如 hello/math/timer → `infra`）；工具可见面与执行门禁同源：Agent 无对应标签 = 注册面不可见 + 点名调用被门禁拦（与 subagent 派生身份的 `STRIPPED_TAGS` 剥离联动——delegation/admin 递归与宿主级动作在能力轴上关闭）。约 40 个工具行源文件同步，`ac-plugin-core/reserved` 与 registry 一致性测试锁定。

### Added（edit 写回前语法预检——fail-fast 拒绝结构损坏写盘）
- 新模块 `ac-edit-core/src/syntax-check.ts`：按扩展名 O(n) 校验（.json 严格 parse / .jsonc 剥注释 / 代码类括号配平单遍状态机——字符串/模板/注释/正则感知）。预检失败 = 拒绝写回、文件保持原状，杜绝「interface 未闭合写回 → 下一轮 typecheck 才暴露 → 调用方基于损坏文件连环二次破坏」（docs/edit-tool-incident-report.md §2.3）。基线比对设计：编辑前已损坏的文件放行（修复编辑不被旧伤锁死）；edit-core 测试 +147 行锁定。

### Fixed（subagent 派生身份能力收敛 + 看门狗中止归因）
- **派生身份注册**：spawn/触达时 `ctx.agents.register` 派生条目——preset:true（名册不可见）+ 父 tags 剥 delegation/admin；信封装配 tools 按派生身份能力集终滤（点名不可越权）。此前依赖「未注册 fail-closed」，档位继承下 full 父的子 Agent 可见全部已注册工具。
- **中止归因**：`ac-agent-loop` signal 已中止时的任何抛错归 `interrupted`（user-abort）而非 error——subagent 看门狗超时在 LLM 请求中段 abort 时不再误报 error 语义；`timeout_s` 参数显式化（0 = 不设看门狗）。subagent.test.ts +153 行锁定上述全部。

### Changed（shell-tools 执行器拆分 + Unix→PS 翻译 fail-closed 重写）
- 单平台工具行拆分：`shells.ts`（shell 谱系——pwsh 探测 pwsh→powershell、cmd 不入谱系；bash 纯透传）+ `executor.ts`（执行编排）从 index.ts 拆出（index -470 行）；`unix-translate.ts` 全面重写（+613/-299）：未识别的 flag/谓词/参数组合 → 该段不翻译原样透传（让命令以 Unix 原文失败——报错能对上 Agent 写的东西），终结旧实现「grep -v 反转丢失 / tail -f 丢操作数静默空成功 / find 谓词丢弃扩大搜索 / export $PATH 字面量污染」类静默语义漂移。shell-tools 测试两文件 +389 行锁定。

### Fixed（未读徽章刷新恢复——localStorage 快照水合）
- 新件 `unreadStore.ts`：未读分区计数快照入 localStorage 单键 `agentchat.unread`（客户端 UI 态归 localStorage 裁决，不进后端会话文件），feed-core 工厂期水合；读即抹除（clearUnread/进会话），只记 viewer 可见面。此前纯内存 ref 刷新即全零（「未读徽章刷新后消失」）。`unread-restore.test.ts` 130 行锁定。

## [0.8.8] - 2026-09-16

### Added（群聊未读数字徽章——名册群行 + 活动栏聚合同源）
- **动机**：群聊离线收到的消息无可见提示——Agent 私信有数字徽章，群聊无对等机制。
- **状态机**（feed-core，分区 `unread`）：`group/message-posted` 增量时非 viewer 发言且非当前活跃群 → `unread += 1`；`setActiveGroup` 进入即清零。名册群行挂 `.unread-badge`（>99 封顶）；活动栏聚合改全分区求和（direct + single + group——原口径漏 single 少报）。`unreadAgents` 旧接口语义不变。
- **验证**：`feed-group-unread.test.ts` 4 例 + `activity-bar-unread.test.ts` 扩 1 例；feed/群组/会话相关 13 文件 55 例 + 根 tsc 全绿。

### Changed（ac-sap-adt 引擎升级 @nefevcore/abap-adt-core 0.8.1 → 0.10.0：整合批次收敛工具面 40 → 32）
- **依赖**：`ac-sap-adt` 的 `@nefevcore/abap-adt-core` `^0.8.1` → `^0.10.0`（0.x 下 `^` 不跨 minor，需显式改 specifier；lock 同步为 registry 条目；`pnpm-workspace.yaml` minimumReleaseAgeExclude 白名单补 0.10.0 三件套）。
- **工具面变化（40 → 32）**：引擎 0.9.0 起整合批次（C/D/E 组）——调试器五件套（adt_debug_session/breakpoint/step/inspect/set_variable）合并为单工具 `adt_debug`（九 action 路由：listen/status/detach/setBreakpoint/deleteBreakpoint/step/variables/stack/setVariable）；ATC（adt_list_atc_runs + adt_get_atc_result）、dumps（adt_list_dumps + adt_get_dump）、transports（adt_list_transports + adt_get_transport）各并为一（adt_atc_runs / adt_dumps / adt_transports）；adt_read_textelements 并入 `adt_object_read {part:'textelements'}`。实现全部退位为内部引擎，策略/OCC/锁链不绕过。宿主适配层零改动——结构化缝（fs/credentials/host）与 assembleAdtTools 签名跨两代兼容（使用规约注入本就只认 `adt_` 前缀，代际无关设计按预期成立）。
- **连带同步**：ac-plugin-core `reserved.ts` 占名名单精确对账新注册面（32 adt_*，删 12 退位名 + 4 合并名）；ac-sap-adt 测试 2 处更新（adt_debug_session → adt_debug 策略拒绝断言；目录规模断言 40 → 32）；README/package.json/扩展自述/行头注释/preset 注释文案同步；engine.ts/index.ts 代际注释措辞更正（0.8 → 0.9+ 两代均成立）。
- **验证**：ac-sap-adt 20 例 + reserved-consistency 2 例全绿（boot 全 TREE 对账注册面 === BUILTIN_TOOL_NAMES）。

### Changed（会话列表工作区分批展开：时间分桶 + 桶内分页 + 折叠重置——空间效率优先）
- **动机**：工作区内会话增多后，「展开其余记录」一次展开全部——长列表折叠麻烦、定位困难；且工作区节点折叠再展开后仍记住「展开全部」状态，回到长列表。分桶本身不够省空间：深史桶（如「更早」）可能聚几十上百条，桶一开仍是一面墙。
- **新件 `sessionTimeBuckets.ts`**（ac-client-ui-singles client）：① 分桶纯函数 `bucketByTime`——最近活动按自然日分桶（今天/昨天/三天/一周/两周/一个月/更早；「三天」=2~3 天前、「一周」=4~7 天前……「更早」聚拢一个月外全部深史；桶边界锚本地时区 00:00，降序输入单趟游标 O(n)，空桶不出现）。② 桶内分页状态机（`RevealMap` = group key → bucket key → **显示条数上限**）——桶展开 ≠ 全量铺出：桶头点击 = 展开 `BUCKET_PAGE_SIZE`(5) 条/收起归 0（再展开回一页，不记住「展开很多」）；桶内「展开更多」= 每次追加一页（夹到桶大小，满额闸门消失）。无记录走缺省规则（首桶 + 激活会话所在桶各一页）；一旦有记录显式值是唯一事实源；首次交互以当前缺省上限播种——未被点击的桶视觉不跳变。
- **`SessionList.vue`**：桶住 `treeGroups` computed（随 sessions 变化重算）；桶头行（时间标签 + 条数胶囊，chevron 开合）+ 桶内会话行（前 limit 条）+ 尾部「··· 展开更多（N）」闸门。激活会话所在桶缺省开一页（选中态不被折叠藏掉；无今天会话时首桶顺延）。工作区节点折叠即 `resetGroupReveal` 弃置该组桶展开记录——重开恢复缺省分批态。工作区分组整体折叠态（collapsed）持久化语义不变。
- **验证**：新增 `session-time-buckets.test.ts` 12 例（分桶边界全轴/空桶/首桶顺延/未来时间戳兜底；状态机：缺省回落/桶头开合回一页/播种不跳变/分页追加与满额夹持/小桶夹持/组间隔离/折叠重置幂等）+ `session-list-buckets.test.ts` 6 例（组件级：分桶分页呈现/桶头开合/分页渐进与回退/首桶顺延/折叠重置/未分组同规则——jsdom 孤立挂载，桩 ctx 经 provide(CLIENT_CONTEXT_KEY) 注入）；ac-client-ui-singles 22 例 + 根 tsc 通过。

### Fixed（运行跟踪面板 single 会话显示具体标题——不再拿路由预设的「模式名」冒充会话名）
- **动机**：辅助侧边栏运行跟踪的「运行中」清单里，single 独立会话一行显示的是预设名（如「标准模式」）——`sessionTitle()` 先查 `snapshot.singles`，但客户端域投影 `toRunsSnapshot` 里 `singles: []` 恒为空，逐级回落到 `memberName(r.agentId)`，而 single 会话的运行 Agent 恰是路由目标预设（`__standard__` 等），预设名经 `getAgentName` 的预设目录解析即成「标准模式」。用户在会话列表看到的会话明明有具体标题，运行跟踪却只给模式名，无法分辨是哪个会话在跑。
- **改法**（ac-client-ui-runview `RunTrackingPanel.vue`）：single 分支改查 singles 域投影 `ctx.singleBoard.singles`（含自动生成标题；`singles/updated` 帧驱动刷新，标题生成后即时上屏——矩阵域 `RunsSnapshot.singles` 客户端投影恒空，不参与）；无标题会话与会话列表 `titleOf` 同款回落（`Agent 名 · 创建时间`；空 Agent →「新会话」）。`onMounted` 补拉 `singlesBoard.refresh()`（未开过会话列表时面板直接打开的数据源兜底，对齐 SessionList/ChatInput 既有模式）；域件未装载 → `?.` 静默跳过，可摘除性（D19）不变。
- **验证**：webui 全量 416 例全绿；根 tsc 干净。

### Added（前端 HTTP 面瞬时断网重试——后端 ac-llm 重试语义的前端镜像）
- **动机**：后端 LLM 调用自 2026-09-05 nana 事故后有瞬时网络错误退避重试（`ac-llm` dispatch——首块 chunk 产出前 fetch failed/ECONNRESET 等按 500/1500ms 重试 2 次），WS 面也有断线自动重连（退避 2s→30s + requestId 幂等重发），唯独前端 HTTP 面完全裸奔——网络一抖，`/api/ui/extensions`、`/api/ui/boot-graph` 等拉取直接失败；boot graph 拉取失败还静默返回空图，热通道 diff 会把全部 domain 行的 fiber 真回收（一次抖动拆光行集，代价远高于多等 2s）。
- **改法**（webui `core/api/client.ts`——全项目唯一 fetch 入口）：`request()` 增加瞬时故障退避重试，与后端 ac-llm 同款语义——仅幂等请求（GET/HEAD 且无 body）且仅在响应到达【之前】失败（fetch reject）才重试（缺省 2 次：500ms/1500ms）；非 2xx 应答（含 502/503——服务器已应答，后端重启窗口由 WS 通道重连恢复链兜底）、POST 等非幂等方法（重放可能重复执行）一律不重试；退避等待可被 `init.signal` 中止（中止优先于重试）；每次重试 `console.warn` 留痕。瞬时判定 `isTransientNetworkError` 镜像 `ac-error-core`（cause 链 AbortError 优先短路 / "fetch failed" 外壳 / 瞬时 code 清单——浏览器裸 TypeError 与 undici cause 链双形态），前端零依赖不复刻于本文件。新增 `setApiFetcher` 测试注入口。
- **收编**：两处绕过统一入口的裸 fetch 改走 `request()`——`api/extensions.ts`（扩展清单）、`runtime/bootGraph.ts`（boot graph 拉取；catch 兜底语义不变：重试耗尽仍不可达才空图）。
- **验证**：新增 `webui/tests/api-client-retry.test.ts` 10 例（重试成功/耗尽抛最后一次/退避节奏真实计时下界/POST 与带 body GET 不重试/503 不重试/AbortError 不重试/退避中 signal 中止/warn 留痕计数 + 与后端 `ac-error-core` 同输入对拍锁定双端口径一致防漂移）；webui 全量 416 例全绿；根 tsc 干净（webui vue-tsc 对本改动文件干净——InteractionBar.vue 的 13 个错误为另一在途多选题改动的存量，与本轮无关）。

### Changed（dev 启动去 tsx——Node 原生 TS strip-only 直跑，冷启动 3.2s → 1.2s）
- **动机**：`pnpm dev` 经 `--import tsx` 启动，tsx 的 esbuild 转换无持久缓存——每个新进程重新编译 80+ 行包，是冷启动静默期大头（boot 横幅打印后 ~2.7s 无任何行日志）。实测（同数据根）：tsx 路径 API 可用 @ 3.24s，Node 24 原生 strip-types @ 1.24s，dist bundle @ 0.99s。
- **改法**：仓库本就遵守原生 strip 红线（显式 `.ts` 扩展 / `verbatimModuleSyntax` / 无 enum 参数属性），Node ≥22.18（23.6 的 LTS 回移）type stripping 默认启用，直接去掉 tsx 层——`package.json` dev/dev:supervised/dev:demo/smoke/chat/bench 六脚本、`supervisor.mjs` worker spawn 参数、`bin/agentchat.js` 仓库回退路径（低版本 Node 兜底 tsx 不变）。vitest 不动（测试文件仍走 tsx transform，与运行时加载解耦）。
- **门槛**：engines `>=20` → `>=22.18`（原生 strip 的最低版本；Node 20/21 无此能力，dev 需升级 Node）。
- **附带验证**：NODE_COMPILE_CACHE 实测对该负载无收益（strip 产物小文件 V8 编译本就快，缓存目录读写反增 ~0.15s）——不引入。
- **验证**：`pnpm dev` 三端点全 200 @ 1.50s（隔离数据根探针）；`dev:demo` 完整跑通（e2e 链路 + HMR 热重载 v1→v2，exit 0）；supervisor 原生加载 + 锁协议正常（用户实例持锁时按协议退 78）；全仓 vitest 1936 例全绿 + 根 tsc 干净。

### Fixed（runs/snapshot 轮询整读会话文件堵事件循环——刷新页面 API 秒级排队）
- **动机**：`runs/snapshot` RPC（ac-web-api）每 3s 对全部会话调 `session.tail()` 取名册末条摘要，`tail()` 原实现每轮 `readFileSync` 整读 messages.jsonl 且零缓存——百 MB 级数据根（153 会话/182MB）实测稳态单轮 ~1.2s、进程冷后首轮 ~8s，同步 IO 全程阻塞事件循环：并发到达的 HTTP 请求（`/api/ui/extensions`、`/api/workspaces` 等）全部排队，用户侧表现为「启动完成后再刷新页面也要 5 秒+」。
- **改法**（ac-session）：`tail()` 两级加速——① `tailCache`（mtime/size 门，同 stats/records 缓存模式）：文件未变直接返回缓存投影零读；② 尾窗读取：变化时只读文件尾 8 MiB 窗口找末条完整记录（窗起点在行中时跳过被撕裂的半行），窗内找不到（病态大记录）才全读兜底（`tailFullRead`）。主动失效点对齐既有缓存：setShelf 迁移 / rewriteMessages 重写 / clear 各处同步 `tailCache.delete`。
- **验证**：新增 `ac-session/tests/tail-cache.test.ts` 8 例（命中全等/写后失效/外部直改失效/重写失效/clear 回 undefined/partial 行跳过/大文件尾窗命中/双桶隔离）；ac-session 全部 + ac-web-api 回归 118 例全绿；根 tsc 干净。实测同一数据根副本：稳态轮询 1230ms → 75ms，刷新时并发 HTTP 1048~2462ms → 6~12ms。

### Added（辅助活动栏「运行跟踪」rail 按钮：主题色数字徽章——一眼可见当前运行中会话数）
- **动机**：运行是否在进行要展开面板才能看到——运行中会话数是最常盯的监视量，常驻 rail 按钮上直接给数字（有 run 进行中即可见，无需展开）。
- **契约**（ac-client-ui-layout `auxSidebarViews.ts`）：`AuxSidebarPanelDef.rail` 新增可选 `badge?: () => number | string | null`——徽章数据源随 owning 行声明（壳零域知识）；0 / null / undefined / 空串 = 不渲染，数字 >99 壳封顶「99+」，文本（如「√」）原样透传。
- **壳渲染**（`AuxActivityBar.vue`）：rail 按钮右上角主题色胶囊徽章（`--color-primary` 底白字、`--color-bg-page` 描边 1.5px——同 more-dot/unread-badge 定位语言）；每渲染帧安全求值（badge() 抛错 = 该按钮无徽章 + console.warn，同 available 谓词姿势，不击穿栏）。
- **域行供数**（ac-client-ui-runview）：tracking 选区 `rail.badge` = `ctx.runs.snapshot.running.length`（经根 runtime 解析——本 fiber 未 inject runs，直访会抛被安全求值吞掉）；**行装载即启动 runs 快照轮询**（`ensurePolling` 在 apply 首调用，幂等；此前轮询只随面板挂载启动，收起面板徽章会失活）。fiber 卸载随 RunsClientService 定时器一并回收。
- **连带**：`boot-graph.test.ts` 装载断言更新——装载即拉取后 rpc stub（返回 `{}`）合成空视图（running: []），原「snapshot = null 空态」断言过时。
- **验证**：新增 `webui/tests/aux-badge.test.ts` 2 例（数字渲染/0·null 隐藏/99+ 封顶/文本透传 + 抛错不击穿）+ `clients-runview.test.ts` 补徽章数据源用例（随 snapshot running 数更新、行卸载同灭）；根 tsc + webui vue-tsc 干净；webui 全量测试回归。

### Changed（统一下 Toast 行为——全 UI 唯一瞬时反馈通道，收编 9 处自制实现）
- **动机**：项目没有全局 Toast 原语，各面板自制了 9 处「ref + setTimeout 短暂反馈」——时长 1500/2000/3000/3500/5000ms 五种口径、连续触发互踩（旧定时器清掉新消息或多条刷屏）、两处错误反馈埋在 title 属性里基本不可见、一处（活动栏备份结果）挂在「点击即关」的菜单里随菜单消失。webui-slot-tree ⑥ global 层早已预留 `global:toast` 候选席（宿主先建原语再开口），本轮落原语半件。
- **新件 `toast.ts`**（webui-kit，命令式写口 + 模块级单例栈，零 DOM 依赖）：tone 语义态与 FeedbackNotice 同轴（ok/error/info/busy → 图标/配色派生）；时长按 tone 分级（ok 2s / info 3s / busy 4s / error 5s——错误文本长阅读时间最长；`duration: 0` 永驻手动关）；**同 key 原位刷新**（缺省 key = 文本）：连续触发不叠加不互踩，busy → ok/error 同 key 演进（计时重置）；栈上限 4 条（超出丢最旧）；hover 暂停/恢复（剩余时长快照，resume 续走）。便捷别名 toastOk/toastError/toastInfo/toastBusy；dismissToast/clearToasts 手动管理。
- **新件 `ToastHost.vue`**（webui-kit，渲染半件）：Teleport body 右下角栈，z-index 9500（低于更多菜单 9999 / FilePreview 10000，盖过设置域弹窗 1200），TransitionGroup 进出动效，`role="status" aria-live="polite"`，逐条关闭钮。AppFrame 挂载一次（overlay 席之后），全局唯一渲染点。
- **收编 9 处**（行为统一为 toast；错误展示从 title 兜底升级为直接可见）：① PluginLibraryPane `flash()`（3500ms → toastOk）② SettingsPanel 保存 successMsg（footer 占位互斥 dirty 提示 → toastOk）③ PoolManager ④ SearchPoolManager `saved`（2000ms → toastOk）⑤ FilePreviewTabPane ⑥ FilePreviewModal 本地打开错误（title 3s → toastError）⑦ WorkspaceTree ⑧ SessionList 工作区资源管理器错误（同上）⑨ FileEditsPanel 本地打开错误。**连带修真 bug**：ActivityBar 备份反馈原挂「更多」菜单内的 FeedbackNotice——`onItemClick` 点菜单项即关菜单，备份结果随菜单消失不可见；改 toastBusy → toastOk/toastError 同 key 'backup' 演进，全程可见。
- **不收编面（原地翻转语义，保留各组件自实现）**：复制按钮的图标/文案翻转（AssistantMessage/UserMessage/ToolResultCode/Edit/Write/StagingReviewModal/SystemPrompt 族——反馈点即按钮本身，无脱离上下文需求）；表单内联错误（ExtensionSettingsModal/GroupDrawer/AgentList——错误锚定字段位置）；FeedbackNotice 嵌入式反馈条（ConversationView 投递反馈——就地呈现语义）。
- **验证**：新增 `webui/tests/toast.test.ts` 14 例（时长分级/去重刷新/上限/手动管理/hover 暂停快照续走/ToastHost Teleport 渲染与 aria）；根 tsc + webui vue-tsc 干净；全仓 vitest 1915 例（244 文件）全绿。

### Changed（[路径规则] 行按 access-tier 档位分措辞——单句全局口径在权限轴下失真）
- **动机**：access-tier（`full-access`/`sandbox-access`/缺省 base × `ToolCall.elevation`）落地后，[路径规则] 单句"工作目录与白名单内绝对/相对路径均可；沙箱越界一律拦截"三处失真：① 读不设防（§9.1，read/glob/grep 脱离沙箱只过双黑名单——旧句诱导 Agent 误以为读工作目录外会被拦）；② full 档不受沙箱限制（旧句对 full Agent 是假的）；③ base 有人桶越界写不是"一律拦截"而是审批询问、人批即放行。
- **改法**：ac-system-prompt `buildEnvBlock` 新增 `pathRuleLine(accessTier)`——按本 run 有效档位注入三套措辞（base：均可读写 + 读不设防 + 越界写触发审批/拦截，保留 2026-09-02 反泛化锚"拦截原因是越界而非绝对路径形态"；sandbox：白名单内自由读写含 bash 软边界；full：不受沙箱限制、黑名单仍生效）。档位判定走 `effectiveTierOf(agent, request.elevation)` 单源（ac-agents，与安全行/工具行同源）；agents 能力缺位 = base 措辞（fail 方向一致）。`AssembleInput` 新增 `accessTier`，纯函数与 apply 两级装配。
- **验证**：ac-system-prompt 33 例（新增分档措辞纯函数例 + apply 侧 tags/elevation 装配例）+ ac-agents/ac-security 回归 76 例全绿；根 tsc 干净。旧全局句不再出现于任何档位。

### Added（工作区树展开态跨刷新持久化——刷新后不再全部回到收起态）
- **新件 `workspaceTreePrefs.ts`**（ac-client-ui-workspace client）：各树基准（`c:<sid>` / `a:<agentId>` / `''` 全局——`contextKey` 同源）的展开目录路径集合记入 localStorage 单键 `agentchat.workspaceTreePrefs`（`{ contexts: { [key]: string[] } }`）。写侧去抖 200ms 合帧 + `pagehide` 冲刷兜底；读取逐项 string 校验、损坏/无 localStorage 静默降级空态（与 composePrefs 同款手法——存储面在 import 时捕获，jsdom/node 缺省 undefined）。
- **store 接线（`workspaceTreeStore`）**：基准建册（`setContext` 首触 / `loadDir` 防御兜底）改走 `registeredState(key)` 读回持久化展开集合；`expandDir`/`collapseDir` 变更即时 `saveExpanded` 写回（满集合全量替换）；新增 `restoreExpanded` 恢复链——根层加载后按**深度序**逐层懒加载重铺（父先子后 `findNode` 才可寻；复用 per-path in-flight 守卫，恢复期并发展开归一；幽灵路径（目录已更名/删除）静默忽略）。树数据/滚动位置/activePath 仍是会话内瞬态（懒加载重取 + 滚动随高度变化）。
- **护栏**：单基准 200 条展开路径、全基准 50 条目（超限裁最旧留最新——补丁键重排到尾）。
- **验证**：新增 `tests/workspace-tree-prefs.test.ts` 8 例（prefs 读写/损坏降级/条目护栏 + store 写回/刷新重铺/深度序/孤儿与幽灵路径/per-context 隔离；fetchWorkspaceTree 经 vi.mock 换克隆 fixture——store 会把返回节点挂树，共享引用曾致跨测试污染）+ 行内既有 3 例；根 tsc + webui vue-tsc 干净 + webui 全量 386 例 + webui:build 通过。

### Fixed（主侧边栏会话列表工作区分组折叠态从未持久化——注释承诺的「记住折叠」是句空话）
- **动机**：`SessionList.vue`（single 页主侧边栏）的工作区分组展开/收起态住组件内 `ref(new Set())`——注释写着「记住用户折叠状态」，但无任何持久化：切换活动栏视图（面板卸载 ref 清零）或刷新即全部回到展开。此前一轮「工作区树展开态持久化」改的是辅助侧边栏文件树（`WorkspaceTree`），两处常被混称「工作区树」，用户反馈「没生效」实际指本处。
- **改法**：新件 `sessionTreePrefs.ts`（ac-client-ui-singles client）——折叠分组 key 集合（workspace id + `__ungrouped__`）记入 localStorage 单键 `agentchat.sessionTreePrefs`（string[] 全量替换）；`SessionList` 初值 `loadCollapsed()` 读回、`toggleGroup` 即时 `saveCollapsed` 写回。与 composePrefs/workspaceTreePrefs 同款手法：storage 面 import 时捕获（jsdom/node 缺省 undefined → 静默无持久化）、损坏 JSON 降级空态、200 条护栏；幽灵 key（工作区已删）读取无害，随下次交互自然淘汰。
- **验证**：新增 `tests/session-tree-prefs.test.ts` 7 例（空态/写读往返/全量替换/损坏降级×2/护栏/幽灵 key；node 环境内存桩先于模块 import 注入——与 workspace-tree-prefs.test 同款）；根 tsc + webui vue-tsc 干净；Playwright 端到端：折叠 → 落键 → 刷新回放保持折叠，无页面错误。

---

## [0.8.7] - 2026-09-14

### Changed（ac-sap-adt 引擎升级 @nefevcore/abap-adt-core 0.7.2 → 0.8.1：CRUD 时代 A 组工具退位，fs 风格 adt_object_* 顶替）
- **依赖**：`ac-sap-adt` 的 `@nefevcore/abap-adt-core` `^0.7.2` → `^0.8.1`（0.x 下 `^` 不跨 minor，需显式改 specifier；lock 同步为 registry 条目；`pnpm-workspace.yaml` minimumReleaseAgeExclude 白名单补 0.8.1）。
- **工具面变化（46 → 40）**：引擎 0.8 起 CRUD 时代 A 组 9 名（adt_crud / adt_create_object / adt_read_object / adt_read_structure / adt_write_object / adt_edit_object / adt_write_structure / adt_delete_object / adt_package_content）与 adt_push_object 不再注册（实现退位为内部路由引擎），新增 4 个 fs 风格门面 adt_object_write / read / edit / delete（无 name 调用返回 fs 能力矩阵卡；非法 type 给可读违规）。宿主适配层零改动——结构化缝（fs/credentials/host）与 assembleAdtTools 签名兼容。
- **连带同步**：ac-plugin-core `reserved.ts` 占名名单精确对账新注册面（40 adt_* + 新 4 名，删 10 旧名）；ac-sap-adt 测试 4 处旧名调用换新（含矩阵卡/参数校验断言）+ 目录规模断言 46→40；README/package.json/扩展自述/行头注释等文案同步。
- **验证**：ac-sap-adt 15 例 + reserved-consistency 2 例 + root tsc 干净 + 全量 vitest 1876 例（241 文件）全绿。

## [0.8.6] - 2026-09-13

### Fixed（CI Linux 门禁四连修：v0.8.6 发布测试失败——平台差异与精度撞值）
- **bfcl 样例数据丢失（ENOENT）**：`.gitignore` 无锚定 `data/` 规则（本意忽略仓库根运行时数据根）误伤 `src/ac-bench/data/`——bfcl-sample.json 未入库，CI 上 ac-bench 2 例 ENOENT。修：规则锚定 `/data/`，数据文件入库。
- **Unix 彩色输出命令被沙箱整体误拦**：`bashCommandViolation` 反斜杠归一（`\` → `/`）把 printf 八进制转义 `\033[31m` 变作 `/033[31m`——恰好构成「空白后 / 开头」假 Unix 路径 token（首字符数字不落 Windows 开关豁免），`printf "…\033[31m…"` / `echo -e` 类彩色命令在 Unix 上整体被拦。修：归一前剥 shell 八进制转义（数据非路径）；真路径拦截不受影响（回归用例钉）。
- **单 step 双 ask_questions 排序退化**：`createdAt = Date.now()` 毫秒精度，同一 step 两个提问同毫秒 open 撞值——前端「最新优先」降序路由失效，断言翻车。修：store 单调时钟（同毫秒 +1）保证 createdAt 严格递增（排序语义 = 发生顺序）。
- **close 悬挂测试 Linux 分支越界**：`(cd /tmp && node …&)` 的 `/tmp` 绝对路径被命令级沙箱拦截（该测试目标是 close 兜底非沙箱）。修：Linux 分支孙进程直接以 workdir 为 cwd（Unix rm 不受进程占用目录影响，无 EPERM 面）。
- **验证**：sandbox-core 29 例（+八进制转义回归 1 例）+ durable-interaction 26 例（+单调时钟 1 例）+ ac-bench 16 例 + shell-tools 22 例全绿。
- **教训**：本轮三个失败全是「开发环境 Windows、CI Linux」的平台盲区——Linux 分支的命令字符串从未在本机跑过。后续涉平台分支的测试用例，本地需显式过一遍非常规分支。

### Changed（工作区树文件不再显示大小：UI 列除役 + 服务端 statSync 同除）
- **UI**：`WorkspaceTreeNode` 文件行的 `(xx.xKB)` 尾注与 `.wtn-size` 样式移除——文件大小对浏览决策意义不大，且挤占窄面板里本就紧张的文件名宽度（前端反馈 #4）。
- **服务端全链清理**（`ac-workspace` `tree()`）：`WorkspaceNode.size` 字段移除——同除每个文件一次的 `statSync`（大目录树加载 I/O 减半）；预览头部需要尺寸时由读面（`readFile`）自带，不受影响。前端 `TreeNode`/`WorkspaceNode` 契约面同步收窄。
- **验证**：ac-workspace + ac-web-api 116 例全绿；双 typecheck 干净；webui:build 通过。

### Changed（前端反馈三项：文件编辑/system prompt 按钮对齐预览页 icon 钮形态 + 工作区树 dotfile 口径分流）
- **文件编辑面板「本地打开」**：文字小按钮（"本地打开/打开中…/失败"）改为与预览页 `fpt-icon-btn` 同形态的 icon 按钮（24×22 透明图标钮 + hover 底色 + Tooltip）——`external-link` 常态 / `loader-circle` 旋转中 / `alert-circle` 错误态（title 兜底报错）；不再与文件名/徽章争宽度，卡片头部更紧凑。
- **System Prompt 面板「刷新/复制」**：同款对齐——原带边框文字按钮（图标 + "复制/已复制"）改为 icon 按钮 + Tooltip（`refresh-cw` / 刷新中 spinner / `copy`→`check` 已复制变绿）；与预览页头部动作视觉一致。
- **工作区树 dotfile 口径分流**（`ac-workspace` `tree()`）：dotfile 过滤（`.` 开头不入树）**仅作用于数据根基准**（滤 `.initialized` 等控制面噪音——原设计目的）；树基准为外挂工作区（会话挂载）或 Agent 专用空间（`files/<id>`）时 dotfile **如实入树**——`.dsh`/`.git`/`.gitignore` 等项目内容是用户真实文件，此前被误滤（前端反馈 #3：AgentChat 工作区看不到 `.dsh`）。
- **验证**：ac-workspace 47 例全绿（新增：会话工作区 `.dsh` 目录/`.gitignore` 入树 + `.dsh` 下钻、Agent 专用空间 dotfile 入树、数据根口径不变锚 ×2）；会话行 38 例 + 双 typecheck + webui:build + 视觉基线全绿。

### Fixed（圆角 token 双轨漂移：--radius-* 6/10/14 被 --r-* 4/8/12 无层别名覆盖，改动从未生效——单源统一）
- **根因**：本轮 main.css 已把 `--radius-*` 升至三档语义 6/10/14（`@layer design-tokens` 内），但 `webui-kit/tokens.css` 的业务兼容别名层（**无 @layer、后加载——层样式优先级恒低于无层样式**）仍以 `--radius-*: var(--r-sm/md/lg)` 把值压回 `--r-*` 的 4/8/12——main.css 的圆角升档实际从未生效，两套词表并存且值漂移。
- **修复（单源化）**：`webui-kit/tokens.css` `--r-*` 对齐 6/10/14（全站唯一值源，档位注释入册：6 控件 / 10 中层容器 / 14 大容器气泡；pill `--r-full` 与正圆 50% 另计）；main.css `--radius-*` 改为 `var(--r-*, 6/10/14px)` 别名消费（与既有别名层方向一致，消除反向覆盖）。
- **散落硬编码归位（本轮触及组件）**：FileEditsPanel/SystemPromptPanel/TimersPanel/GoalBar/GroupDrawer/TokenGauge/TokenUsage/ChatInput(.tok)/InputMention/AssistantMessage/UserMessage/ToolResultWrite/ToolResultCode/ToolResultEdit/SessionList/AgentList/WorkspaceTreeNode/ConversationJobsChip/RunTrackingPanel/预览三件套（FilePreviewModal/Panel/TabPane）——3/4/5px 控件级→`var(--radius-sm)`、8/10px 容器级→`var(--radius-md)`；GroupDrawer 成员角标 8px→pill（`--r-full`）；2px 超小指示件（SettingsPanel sp-accent 竖条）与 3px 滚动条 thumb 等非控件元素保留原值；TokenUsage 色点 3px 收敛为 2px（9px 方点内切圆角观感）。kit 词表组件（TokenUsage）用 `--r-*` 直引。
- **视觉基线**：有意重建（全站圆角随 token 升档——按钮 4→6、卡片 8→10 的感观差异 + 04 景 tracking 面板随入口迁移变 aux 侧栏形态）；白名单登记（token 单源统一 + tracking 入口适配两条目）。
- **验证**：根 tsc + webui vue-tsc 干净；webui 全量 388 例（386 过 2 skip）+ 客户端 UI 包 62 例全绿；webui:build 通过，dist 确认 `--r-sm:6px` 单源 + `--radius-sm:var(--r-sm,6px)` 别名链编入；视觉快照回归模式全绿。

### Fixed（视觉快照测试交互路径过时：主活动栏「Agent 运行跟踪」按钮已移除，04 景恒超时）
- **根因**：2026-09-18 入口冗余清理移除了主活动栏 tracking 按钮后，`visual-snapshot.test.ts` 04 景仍点 `[title="Agent 运行跟踪"]`——选择器恒等不到（超时失败，且 UPDATE 重建模式下同样中断）。
- **修复**：拍摄路径改点 `.aux-activity-bar [title="运行跟踪"]`（辅助活动栏 rail，tracking 唯一桌面入口）；面板形态由主侧边栏内嵌变 aux 侧栏右侧展开，04 各主题基线随真实形态重建。白名单登记。
- **验证**：AGENTCHAT_VISUAL=1 回归模式全绿（重建后连续两轮通过）。

### Fixed（助手回复文件引用双重渲染：行内代码路径升级为文件链接，不再灰底芯片内嵌链接芯片）
- **根因**：系统提示要求 Agent 以 markdown 行内代码引用产出路径（`` `src/a/b.ts` `` → 灰底 `<code>` 芯片），而 `useMarkdown.linkifyFilePaths` 的 HTML 标签保护列表缺 `code`，Step 2 路径检测穿透进行内代码再包一层主色 `file-path-link` span——同一路径叠两种视觉效果（外层代码芯片 + 内层链接芯片）。
- **修复**（`ac-client-ui-renderer/client/useMarkdown.ts`）：① 保护列表补 `code`——行内代码是字面语义，内容不再参与路径检测（纯文本路径检测能力不变）；② 新增 Step 4 升级——整段 `<code>` 恰为已知扩展名路径时把 code 本身升级为 `<code class="file-path-link" data-file-path>`（复用既有点击处理与样式，仅保留可点击链接一种效果；`escapeAttr` 属性转义防注入，g 正则 lastIndex 手动复位）。code 内混杂其他文字（`` `见 src/a.ts 文件` ``）保持字面语义不升级。
- **验证**：renderer-client 新增整段升级/混排不升级/无嵌套 span 回归用例，包内 4 例全绿；根 tsc + webui vue-tsc 干净；dist 重建。

### Added（方案 C：会话文件首见快照——存量文件的初版 diff 补全）
- **新行 `ac-file-snapshots`**（ctx.fileSnapshots）：每会话每文件**首次写入前**的磁盘内容快照，存储 `<dataRoot>/file-snapshots/<conversationId 编码>/<absPath 编码>`。核心不变量：`ensure` 幂等——同键首见后绝不二写（文件后续变更在消息流，快照保持首见事实）；首见时不存在 = `existed:false` 标记（会话内新建语义）。纯库 `SnapshotStore` + owning 行（Service），快照失败只 warn 不阻断写路径。
- **写点接入（软依赖可选探测）**：`ac-fs-tools`（write/edit）与 `ac-str-replace-editor`（create/str_replace/insert）五个写路径在 `withFileMutationQueue` 前调 `snapshotBefore`（`ctx.get('fileSnapshots', false)`——本行缺席静默跳过，两工具行零硬依赖）。快照键 = `call.conversationId`（工具执行身份，loop 装配）。
- **RPC `fileSnapshots/list`**（ac-web-api）：按 conversationId 返回快照清单（absPath/content/capturedAt）；行缺席 = 空清单（前端回落方案 A 纯重放）。
- **前端消费**：`fileEdits.ts` 新增 `applySnapshots`/`fileEditsWithSnapshots`——partial 断链文件（存量打头）匹配快照后以「快照底 + 会话内编辑链重放」重建完整初版/终版（快照 content=null 场景 base='' 全量 diff；路径按后缀段匹配对齐相对/绝对路径）。面板拉快照（会话切换 + `loop/after-run` 收束刷新），`partial` 徽章与断链提示在有快照时自然消除。
- **磁盘终版兜底（`applyDiskFinals`/`fileEditsFull` + RPC `fileSnapshots/read-current`）**：无快照匹配的 partial 文件（快照机制上线前已被编辑的存量会话——首编辑早于行装载，快照无从补起）二段兜底——终版 = 磁盘现内容、初版 = 自终版**逆序回退**编辑事件（edit 逆 = new→old、insert 逆 = 删行校验；write 前版不可知 = 停点，`diskBackfill` 软标记提示「自会话内首次可回推点起算」）。批量读上限 200 文件护栏。相对路径（沙箱内）无法寻址不兜底。
- **换行形态对齐（CRLF/LF）**：edit 工具执行面「归一 LF 匹配 + 写回还原行尾」——消息流参数是 LF、磁盘可能是 CRLF，严格 indexOf 匹配必失配（曾致「有 1 条编辑无法在重放中定位」警告与 diff 空）。`applyReplace`/`applyInsert`/`uninsert` 统一经 `alignNewlines`（参数串跟随基底行尾风格对齐后匹配/替换，产物换行随基底）。真实会话验证：22/23 文件出完整 diff（余 1 = 临时文件已删）。
- **boot 装配**：`src/cordis.yml` + `ac-app TREE` 两处加行（fs-tools 与 str-replace-editor 之间）；根 package.json devDependencies 声明。
- **验证**：`ac-file-snapshots` 纯库 7 例 + 工具行集成 5 例（真实 write/edit/str_replace_editor 执行落快照、跨会话独立、无 conversationId 不触发、行缺席不阻断）；fileEdits 快照补全 5 例；装配测试（config-boot/chat 16 例）+ 相关回归 44 例全绿；双 typecheck + webui:build 通过。

### Fixed（文件预览路径推导：Agent 回复的相对/工作区路径按会话与 Agent 基准定位，不再恒「文件不存在或不可读」）
- **根因**：预览链路（消息文件链接 / write 工具卡展开 / 预览 tab）把 Agent 回复中的路径一律按数据根相对解析——Agent 在工作区（`src/app.ts`、`notes/a.md` 等）内作业时回复的相对引用在数据根下不存在，点开恒 404；single 会话挂载工作区同样不可见。
- **服务端读面推导**（`ac-workspace` readFile/resolveFile 新 `context` 参数 + `locateReadable` 单源）：数据根快路径未命中时按基准定位——会话挂载工作区（singles workspaceId → conversationWorkspaceRoot）> Agent 沙箱基准（显式 settings workdir > 专用空间 `files/<id>`，与 sandboxWorkdir 同源优先序）。包含判定复用 ac-sandbox-core 的词法+身份双通道（../ 逃逸照拒、win32 别名词形放行）；敏感遮蔽（.env/凭据/控制面）在基准推导内 fail-closed 同拦；无 context 保持原行为（越界/不存在照抛原错误）。
- **HTTP 面**（`ac-web-api`）：`/api/workspace/file` 与 `/api/workspace/raw` 新增可选 `agentId`/`conversationId` query 透传（readContext 窄化）。基准命中的回显 `path` = 绝对路径（raw 直链/底部路径栏可追溯）。
- **前端载体链**：`ReadContext {agentId, conversationId}` 自 `workspaceFile.ts` 单源——filePreviewContent 候选序前置「原路径 + context」请求（服务端推导）→ 本地 `files/<agentId>/` 前缀回落保留；previewTabs/openTab 携带 context 快照进 tab；uiStore openPreview 三参 + `previewConversationId`/`previewIntentConversationId` 状态；FilePreviewHost/Modal/TabPane/Panel 全链接线。
- **会话链透传**：ConversationView（single = 会话 id；direct = 激活 Agent 对桶键）→ TranscriptList → TurnDisplayItem（previewFile payload 增 conversationId）→ AssistantMessage/UserMessage 文件链接与 ToolMessage 工具卡（agent-id = 工具消息 agent_id、conversation-id = 所在会话）；`ToolResultWrite` 展开读取同 context（Agent 工作区内产出文件可直接预览）。
- **验证**：ac-workspace 新增 3 例（Agent 基准/会话基准+数据根优先/越界与敏感遮蔽）共 33 绿；web-api 新增 query 透传端到端 1 例共 69 绿；webui 379 绿 + client UI 包 50 绿；tsc + vue-tsc 干净；dist 重建。

### Added（macOS 桌面支持：dmg/zip 双架构打包，壳层 darwin 适配）
- **打包**：`build.mac` 块——dmg + zip、arm64 + x64 双架构（非 universal）、`identity: null` 跳过签名；CI matrix 加 `macos-latest + --mac`。壳层仅 darwin 分支适配（activate 恢复主窗口 / autoDownload 关闭只提醒——未签名 Squirrel.Mac 装不上）；Retina 托盘图标（icon@2x 双表示）；README 补 macOS 下载/数据根/未签名首启说明。跨平台基础零改动。

### Added（文件编辑辅助侧边栏面板：会话文件编辑纵览 + 初版↔终版 diff）
- **新选区**（conversation 行）：`webui-base-conversation.file-edits`——辅助活动栏新增「文件编辑」按钮（icon `file-diff`，order 20，rail 恒可见；comfyWidth `'half'` diff 对照半屏；keepAlive 展开态跨让位保留）。点击展开侧边栏 / 二次点击收起（活动栏同款交互）。
- **纯函数层** `client/fileEdits.ts`（零 vue/cordis 依赖，可独立单测）：`extractFileEdits`（消息流 → 编辑事件——直播/历史双形态参数与结果解析、ToolResult `{ok,output}` 解包）→ `replayFiles`（时间序单遍正向重放：write/create 全量置内容、edit/replace 精确替换、insert 按行插入；失败事件跳过、失配计 mismatches 不中断链）→ `diffOfSummary`（初版 vs 终版 unified diff——复用 `ac-edit-core/src/diff.ts` 的 `generateDiffString`，从子路径直接导入避开包入口的 node:fs 依赖浏览器构建问题）。
- **初版/终版语义**：会话内出现过成功全量写入 → 链完整（base = 首次全量写入版，final = 重放终版——覆盖 write 内容全知不构成断链）；唯一断链场景 = 存量文件打头（首事件是编辑，首版磁盘内容不在消息流）→ partial 标记 + partialBase（后续全量写入版）降级提示。diff 生成行格式与 `ToolResultEdit` 工具卡同款（`- 行号 内容` / `+ 行号 内容`）。
- **面板** `FileEditsPanel.vue`：逐文件折叠卡（路径 + 新建/部分徽章 + `+N/-M` 统计 + 编辑次数）→ 展开 = 初版↔终版 diff 视图（增删行着色）+ 编辑事件时间线（时间/动作/Agent 署名/失败划线）；头部统计条（N 文件 · M 次编辑 · 合计 ±）；bash 等间接写不可追踪——底部如实提示；空态引导。
- **全量历史（P2）**：面板挂载时若 `hasMoreHistory` 自动循环 `loadMoreHistory` 拉全（feed 内置 loading 门串行安全）——编辑记录覆盖整个会话（含分页外的早期历史）；group 分区一次性拉全不触发。
- **覆盖工具面**：`write` / `edit`（ac-fs-tools）+ `str_replace_editor` 的 create/str_replace/insert（ac-str-replace-editor）；view 等只读命令、非编辑工具、失败调用（保留列表呈现但不参与重放）。
- **验证**：`tests/fileEdits.test.ts` 11 例（提取双形态/命令归一/新建迭代/存量断链/覆盖链完整/失败跳过/失配计数/多文件/diff 形态）；`webui/tests/clients-file-edits-sidebar.test.ts` 2 例（选区注册 + 意图通道）；相关回归 44 例全绿；tsc + vue-tsc 干净；webui:build 通过。

### Fixed（rail 直点串宽：preview 半屏被 tasks 沿用——宽度形态单源化到选区 def）
- **根因**：`auxWidth` 全局共享，rail 直点（togglePanel → openAux）不重整宽度——用户点过 preview（铺半屏 596/916）后再点「任务·目标」，tasks 直接沿用了 preview 的铺开值。「用户已调宽」与「意图铺开值」在同一变量里无法区分。
- **修复（宽度形态单源化）**：`AuxSidebarPanelDef` 新增 `comfyWidth` 字段（`number` 固定宽 / `'half'` 半屏 / 缺省 = 窄面板 280）——宽度形态是选区固有属性，声明住注册处（preview='half'、usage=840、其余缺省）；uiStore 新增 `applyAuxPanelWidth(panelId)` 按声明统一解析；**壳 togglePanel（rail 直点）与全部意图消费宿主（6 个 Host）统一切到此函数**。`sendAuxIntent` 不再携带宽度参数（意图只指选区）；`applyAuxIntentWidth`/`USAGE_COMFY_WIDTH` 常量/`auxIntentWidth` 字段一并清除。
- **语义**：切换选区 = 按目标选区形态铺开（窄面板 280 / 半屏 / 840）；同选区内收起再展开沿用用户手调宽；手动拖调只在切走时被重整。
- **验证**：aux-yield 更新意图宽度锚（无声明/未知选区回 280）；usage/preview 意图断言走 def 声明仍绿；webui 全量 379 例通过；tsc + vue-tsc 干净；dist 重建（applyAuxPanelWidth/comfyWidth 编入、旧 API 无残留）。

### Changed（无舒适宽选区改默认宽展开：平分策略退役 → 统一 280 缺省宽）
- **改动**：prompt/tasks/timers/tracking/workspace/群信息等无专属舒适宽的选区，展开宽度从「平分主区」改为**缺省宽 280**（与双击把手还原值同源）——窄面板形态更舒服、主区保留最大空间；rail 直点（openAux）也不再平分。
- **意图宽度语义简化**：`applyAuxIntentWidth(null)` = 直接回缺省 280（此前仅在从未调过时平分）；携舒适宽的 preview（半屏）/usage（840）不变。用户普通拖调后收起再展开仍沿用已调宽（普通展开不重置）；意图切选区时按该选区目标形态重整（窄面板选区回 280、图表/预览选区铺开）。
- **验证**：aux-yield 重写 2 例（默认宽展开/沿用 + 意图宽度策略）共 10 例全绿；webui 全量 379 例通过；tsc + vue-tsc 干净；dist 重建。

### Changed（System Prompt 双入口图标统一 + 辅助活动栏按钮重排序）
- **图标统一**：会话头按钮（原 `file-text` 泛文档象形）与 aux rail（原 `file-code` 错用代码文件象形）统一为 **`scroll-text` 卷轴文书**——System Prompt 本质是 Agent 的行为准则文书，卷轴是设定/指令的经典隐喻；与文件预览 tab 的 file-text 拉开区分。新图标注册（webui-kit iconMap）。
- **rail 重排序**（按使用频率 + 功能聚类，order 重排）：
  ```
  10 文件预览（最高频参考）→ 15 Token 用量（高频监视）→ 20 运行跟踪（中频监视）
  → 25 任务·目标 → 30 定时任务（低频）→ 35 System Prompt（低频参考）
  → 40 工作区（兜底，常驻组末位）→ 45 群聊信息（上下文触发组——available 有活跃群才露出，出现时不打乱常驻组）
  ```
  group 从原 order 10 移到 45：它是唯一条件露出的按钮，放最下不打扰常驻序列。
- **验证**：vue-tsc + tsc 干净；相关面 18 例全绿；dist 重建（scroll-text 双入口 + 新 order 编入）。

### Changed（prompt 面板头部标题整型：Agent 名并入标题行——粗体 + 间隔点分隔）
- **改动（两轮迭代）**：灰字区分度不足 → 试 pill 徽章（观感怪）→ 最终 = **同粗体一行以间隔点连接**——`System Prompt · 风栗`（两段均 600 字重、同字号，间隔点用三级灰弱化只做分隔；整行 baseline 对齐、超长截断）。未选中 Agent 时显示「System Prompt · 未选择」。
- **验证**：vue-tsc 干净；dist 重建（新标题样式编入、pill 无残留）。

### Fixed（prompt 双入口行为差异消除：Panel 目标解析实时自算——与会话头同源）
- **差异根因**：会话头按钮 `requestSystemPrompt(agentId)` 精准目标 + agentName 快照；aux Panel 兜底走无参请求（`activeAgent()` 群视角 null → 静默不发起）+ 标题依赖按钮快照（rail 直开时空/旧值）。
- **修复**：Panel 目标解析改为**实时自算**（与会话头 `headerAgentId` 同款：single 承载 Agent 优先〔元数据 agentId + defaultPresetId 兜底〕→ 活跃 1v1 Agent）——标题实时、请求带 agentId（single 视角 sessionId 装配同源）；目标切换（会话切换）自动清空重取（旧 Agent prompt 不残留）；群视角显示明确提示态（不再静默空态）；刷新按钮无目标时禁用。
- **双入口定位**（保留理由）：会话头按钮 = 上下文动作（当前会话直达）；rail = 通用面板（任意时刻查看/复制）。两入口现在行为同源（同目标解析），仅入口位置不同。
- **验证**：vue-tsc 干净；webui + conversation 393 例全绿；dist 重建（实时解析 + 群提示编入）。

### Changed（入口冗余清理：主活动栏 tracking 按钮移除 + settings sys.timer 节撤——单一入口原则）
- **tracking 按钮**：主活动栏（左）运行跟踪按钮移除——辅助活动栏（右）tracking rail 已是唯一入口（左右各一是冗余）；ActivityBar/Host 的 emit/prop 链清理；主侧边栏彻底回归纯导航（agents/sessions 两面板）。窄屏入口 = 辅助活动栏同按钮（aux 栏窄屏仍在场）。
- **settings sys.timer 节撤**：与 aux timers 选区同组件（GlobalTimerHost）纯冗余——定时任务唯一入口 = aux timers 选区。`/timer` 快捷命令改走 `ui.openTimers()`（新增动作：`sendAuxIntent('timers')` 直达选区），不再打开设置面板。
- **冗余排查结论（全景）**：主活动栏其余按钮（头像/agents/sessions/主题/插件动作/设置/更多）与右栏无重叠；settings 其余节（llm-pool/search-pool/plugin-registry/agents 设置）无 aux 对应——均不冗余，保留。
- **验证**：vue-tsc + tsc 干净；webui 全量 374 例全绿（clients-timer 重写为「sys.timer 节缺席」回归锚）；dist 重建（openTimers 编入、tracking 按钮与 sys.timer 注册无残留）。

### Added（aux 生态 A 类五连：A1-A5 全量落地——辅助侧边栏 8 选区生态 + 通用意图通道 + 持久化）
- **A4 持久化**：aux 选区（`agentchat.auxPanel`）与宽度（`agentchat.auxWidth`）写 localStorage——刷新恢复上次选区与分屏比例；展开状态不持久化（保守——避免刷新后突然被占半屏，一键重开）。宽度恢复带合法性钳制（无效值回落默认 280）。
- **A1 prompt 选区**（conversation 行）：会话头 System Prompt 按钮宽屏直达侧栏对照阅读（窄屏维持 Modal）；内容/加载/错误与 modal 同源 chatStore；rail 图标 `file-code`；当选兜底请求补 rail 直开场景。
- **A2 tasks 选区**（conversation 行）：TodoPanel + GoalBar 聚合一屏纵览——当前活跃会话（1v1/single）任务清单 + 长期目标；事件帧驱动刷新（todo write/goal 工具 + loop 收束）；群视角提示态（todo/goal 桶无群形态）。
- **A3 timers 选区**（timer 行）：Agent 定时器（TimerPane 复用 + timer/entries RPC 读写 + 防串台）+ 全局定时任务（GlobalTimerHost 复用）一屏纵览；「到点要发生什么」从设置第三层提到一键可达；rail 图标 `alarm-clock`（新注册）。
- **A5 tracking 选区**（runview 行）：运行跟踪自主侧边栏第三面板迁辅助侧边栏——主侧边栏回归纯导航（agents/sessions），监视类全归右栏；组件复用 RunTrackingPanel（数据/轮询/跳转不变）；活动栏 tracking 按钮改 `auxOpenTracking`（宽屏直达选区 + aux 当选高亮；窄屏回落抽屉面板页）；primary-sidebar:domain 贡献保留（窄屏 + 旧值兜底）；order 9（group 之前——最高频监视面）。
- **通用意图通道（C1 收敛）**：`previewIntent`/`usageIntent` 双轨合并为单一 `auxIntent`（seq + panel id + 可选舒适宽）——`sendAuxIntent(panel, comfyWidth?)` 一处定义；消费宿主（各选区常驻组件）watch 按 panel 分派。**宽度策略**：意图携带选区专属舒适宽——preview 半屏（代码对照需横向空间）、usage 840（图表看全）、prompt/tasks/timers/tracking 不携宽（沿用用户已调宽或初次平分主区）；`applyAuxIntentWidth` 统一钳制应用 + 持久化。
- **验证**：vue-tsc + tsc 干净；webui 全量 374 例（失败断言随意图通道收敛更新，关键面 29/29 全绿）；dist 重建（8 选区/通用意图/双持久化均编入）。

### Changed（durable-interaction jsonl 一周保留期清理：append-only 无限增长修正）
- **sweep（store 层）**：`JsonlDurableInteractionStore` 新增 `sweep()`——按保留期删除过期终态记录（answered/closed，`updatedAt <= now - retentionMs`）并把文件原子折叠为每 id 一行（tmp 写入 + fsync + rename，Windows 兼容先删旧名）。**pending 永不清理**（write-ahead 恢复源）；干净文件（无删除且无冗余行）构造时跳过重写——启动路径只读。构造时自动清一次积压（后端重启即收敛历史文件）。
- **懒触发（service 层）**：写口（open/reply/close）后挂一次性 60s 定时器触发 sweep，摊平密集 ask_questions 轮次（一次折叠 N 次写入）；空闲零定时器（`pnpm dev` 自退前提），dispose 收定时器。
- **配置**：`retentionMs` 缺省 7 天（604_800_000）；`null` = 显式关闭清理（纯 append-only 行为不变）；`sweepDelayMs` 缺省 60s。memory 后端无 sweep 面（返回 0）。
- **验证**：新增 13 例（过期删除/pending 保护/边界 cutoff/多代折叠/未配置只折叠/空投影清文件/干净文件不重写/服务面懒 sweep + 立即档/显式关闭/裸行缺省冒烟/memory 0/崩溃安全重载/dispose 收定时器），包内 25 例 + ac-security 23 例 + webui 重启恢复 e2e 全绿；root tsc 通过。

### Changed（usage panel 默认进「用量统计」+ 分界线单源化：面板自带边框退役，双线消除）
- **默认页签**：panel 形态初始 `activeTab = 'daily'`（用量统计双柱图填满侧栏高度——弦图是正方形 viewBox，侧栏窄高比下上下留白大）；modal 形态维持总览默认。panel 内页签选择常驻保留（切走再回不重置），modal 每次打开回总览不变。
- **双线消除**：主/辅侧边栏各面板自带的边缘边框退役——分界线**单源**于布局骨架 `ResizeHandle` 细线（分界属布局不属面板，VSCode 同款职责划分；面板边框与 handle 线并排曾呈两条线）。移除：AgentList/SessionList/RunTrackingPanel 的 `border-right`，WorkspaceTree/GroupDrawer/FilePreviewPanel 的 `border-left`（WorkspaceTree 窄屏覆盖态保留——独立覆盖层无 handle 在场，需自描边）。
- **验证**：vue-tsc 干净；usage/layout/workspace 10 例通过；dist 重建（三面板根样式无边框确认编入）。

### Fixed（动态 chunk 加载失败误判 entry 崩溃 → 永久退位：主栏「再也看不到」真根因修复）
- **事故链（用户捕获报错锚定）**：`webui:build` 重建 → chunk hash 全变 → 旧页面挂着的 `defineAsyncComponent` loader 请求旧 URL → 404（`TypeError: Failed to fetch dynamically imported module`）→ `EntryErrorBoundary` 捕获 → `reportEntryError` → **abdicate 永久退位** → 出厂条目（layout 注册的 PrimarySidebarHost）永不重注册 → 主栏永久空白（「让位后展开只有占位」事故的完整根因——此前只归因到 stale bundle，未追到退位层）。
- **修复（双层）**：① runtime `reportEntryError` 识别资源性 import 失败（Chrome/Firefox 标准措辞）——**不退位**（warn 放行，条目保留席位，下次渲染重试）；② `main.ts` 挂全局 error 监听：chunk 失败弹原生 confirm「页面资源已更新，点击确定刷新」（原生控件——不依赖可能同样加载失败的组件库；仅提示一次）。真实代码崩溃（非资源性错误）退位语义不变。
- **验证**：新增 `chunk-load-error.test.ts` 3 例（Chrome 措辞豁免/Firefox 措辞豁免/真实崩溃仍退位）；runtime 21 例全绿；tsc + vue-tsc 干净；dist 重建（runtime 豁免逻辑 + main chunk 兜底均编入）。

### Changed（aux 初次展开平分主区：缺省 280 → 主区可用宽一半）
- **平分展开**：`openAux`（含 `toggleAux` 展开路径）检测 auxWidth 仍为缺省值（280——从未拖过/未铺开过）时，取 `(视口 - 88 双活动栏 - 主栏若在场) / 2` 为初始宽（钳 `[MIN_AUX, maxAux()]`）——初次展开即是主区与辅助侧边栏均分的分屏形态，而非挤在边上的窄条。
- **尊重已调状态**：拖过或意图铺开过（宽度非缺省）的展开沿用当前宽，不再重复平分；双击把手仍还原 DEFAULT_AUX（还原后下次展开重新平分）。主栏让位收起后再展开平分时扣除主栏（份额更大）。
- **验证**：aux-yield 新增 2 例（平分/沿用语义 + 让位态扣主栏平分）共 10 例全绿；tsc + vue-tsc 干净；dist 重建。

### Changed（拖拽分界线细化：4px 实条 → 1px 细线，热区不变）
- **视觉降噪**：`ResizeHandle` 从 4px 实底色条改为**热区/视觉分离**——4px 热区保持（拖拽命中最优），视觉由 `::before` 渲染 1px 居中细线（`--color-border-secondary` 弱灰）；hover/拖动细线加亮为主题色并加宽到 2px。三区（主侧边栏/主区/辅助侧边栏）之间的分界不再抢注意力。
- **验证**：vue-tsc 干净；dist 重建（::before 细线样式编入）。

### Changed（aux 面板头部高度对齐会话头：三区顶部齐线，减少视觉割裂）
- **统一头部高度**：辅助侧边栏三个选区的头部统一为 `--layout-header-height`（48px，与主区会话头同源）+ `padding: 0 16px`（与 ConversationView chat-header 同款内距）——usage 面板头（原 padding 7px）、文件预览 tab 条（原 34px 定高）、群聊信息头（原 padding 10px）全部对齐；workspace 树此前已对齐。三区（主侧边栏列表头 / 会话头 / aux 面板头）顶部齐线，底部边框连成一条水平线。
- **验证**：vue-tsc 干净；usage/preview 11 例通过；dist 重建（三处 `--layout-header-height` 均编入）。

### Changed（usage panel「用量统计」页签双图化：总用量 + 按模型同屏上下排布）
- **双图布局**（panel 形态）：原单图 + 缓存/模型切换按钮改为**上下两图各占半高**——上图「总用量」（缓存→未缓存→输出堆叠），下图「按模型」（模型序列堆叠，top 7 + 其他归并）；各带标题小行（主标题 + 弱化副题），侧栏高度下两图一次看全，无需切换。
- **图表构造参数化**：`makeBarChart()` 单构造函数双图共用（canvas/数据/mode/tooltip 各持）；`buildChartDatasets` 加 mode 参数（panel 双图各持固定视角，modal 单图沿用 usageViewMode 切换不变）；tooltip 渲染抽 `renderChartTipAt(tipEl, args)`（双图各持独立 tip 元素，定位/翻转逻辑同源）。
- **modal 形态零变化**：单图 + 缓存/模型切换按钮原样（modelChartCanvas 不在 DOM 自然跳过）。
- **验证**：vue-tsc + tsc 干净；usage 相关 4 例通过；dist 重建（modelChartCanvas/tup-chart-block/makeBarChart 均编入）。

### Changed（区域分界线常显 + usage 面板顶部布局侧栏化重排）
- **分界线**：`ResizeHandle`（主区 ⇄ 侧边栏把手）从 3px 透明改为 4px 常显弱边界线（`--color-border`，VSCode 同款弱分隔）——主区与主侧边栏/辅助侧边栏有稳定视觉分界；hover/拖动仍主题色高亮。
- **usage 面板重排**（panel 形态，适应侧栏窄宽）：
  - 页签条吸顶一行、**两格均分**（总览/用量统计，下划线激活态——替代旧 pill 按钮组）；
  - 工具行：日期筛选下拉占满剩余宽 + 覆盖区间尾随（`2026-09-01~12-01` 紧凑格式）；
  - 摘要改为**统计卡条**（命中/输出/请求/步数四项，标签弱化 + 数值加重，圆角卡片容器，超宽自动换行）；
  - 头部：标题 + 更新时间（右对齐收缩）+ 刷新按钮。
- **验证**：vue-tsc + tsc 干净；usage/aux-yield/preview 19 例全绿；dist 重建（tup-toolbar/统计卡/均分页签 CSS 与 4px 常显把手均编入）。

### Fixed（usage 选区三连修：面板空白（加载永不触发）+ 入口迁辅助活动栏 + 点击铺开舒适宽）
- **空白根因**：panel 形态 `visible` 恒 true（挂载即激活），`watch(visible)` 无 `immediate` → 回调永不触发 → `loadData` 不跑 → `data=null` 且 `loading=false` → 模板三分支（loading/error/data）全不命中 = 白屏。修：watch 加 `{ immediate: true }`（modal 形态初始 false 走 else 分支无副作用）。
- **入口迁移**：活动栏（左栏底部）「Token 用量」按钮移除——统一入口 = 辅助活动栏（右栏）`chart-pie` rail 按钮（选区自带，P2 已注册）；窄屏 Modal 入口经同按钮的宽窄分派维持。ActivityBar/ActivityBarHost 的 openTokenUsage emit 链一并清理。
- **点击铺开舒适宽**：意图消费时 `auxWidth = max(480, min(840, 视口-88-320))`——图表一次看全（840 经验值，小屏自动回落主区保底）；用户随后可拖调（双击把手还原默认 280）。

### Added（P2 辅助侧边栏「Token 用量」选区：监视常驻——活动栏入口宽屏直达侧栏面板）
- **新选区 `usage`**（usage 行注册，aux 第四选区）：宽屏活动栏「Token 用量」点击不再弹 Modal，而是切到辅助侧边栏的常驻用量面板（`variant='panel'` 上下布局：筛选/摘要/页签横排 + 图表填满剩余）；窄屏（≤768）维持 Modal 弹窗。rail 按钮 `chart-pie`（新注册图标）恒可见，二次点击收起区域。
- **状态保留**：`keepAlive: true`——图表/筛选/页签跨选区让位不丢（v-show 常驻）；panel 形态不重置 activeTab（切走再回保持上次视图）。
- **意图通道**：`openTokenUsage` 宽屏写 `usageIntent`（seq 计数）→ `TokenUsageHost`（overlay 常驻组件）watch 消费 → 显式选区 `'usage'` + 展开 aux。**踩坑锚**：意图 watch 不能住行插件（插件级 `watch` 绑死建立时的 active pinia 实例——测试换 pinia 后意图失效），须住常驻组件 setup（app pinia 同实例；同 FilePreviewHost 模式）。
- **组件复用**：`TokenUsage.vue` 加 `variant` prop 双形态（modal 原样 / panel 新增），数据逻辑/图表/chart.js 配置单一源；chart.js `responsive:true` + 弦图 viewBox 等比缩放天然适配侧栏宽度变化。
- **验证**：tsc + vue-tsc 干净；新增 `clients-usage-sidebar.test.ts` 3 例（选区注册/keepAlive/意图消费挂载路径/窄屏 Modal 分派）+ 相关面 23 例全绿；dist 重建（usageIntent/选区条目/panel 形态/chart-pie 均编入）。

### Fixed（代码视图重构为行式布局：wrap 态行号恒与代码对齐 + 展开主栏的 aux 护距）
- **行号跟随（wrap 态）**：原双列布局（行号列/代码列各自 flex）在自动换行开启后，长行折成多视觉行而行号列只按逻辑行排——行号整体漂移。重构为**行式布局**：每行 = `[行号][代码]` 同格（`fpt-code-row`），折行行高自然增长、行号钉行首恒对齐；nowrap 态行号 `position: sticky` 跟随横滚视口左缘（长行滚动行号可见，带底色遮盖穿行代码）。
- **按行高亮切分**（`splitHighlightedHtml`）：hljs 输出整体 v-html 改为按行独立渲染——跨行 `<span>`（块注释/模板串）行尾闭合、行首重开，颜色跨行无损延续且每行是平衡 HTML；纯文本快路径直切。
- **展开主栏的 aux 护距**（`shrinkAuxForPrimary`）：让位期 aux 常停在 70% 上限，用户展开主栏时 primary + aux 总宽可溢出视口（aux 被推出屏幕/主区压没）——`togglePrimary`/`openPrimaryPanel` 展开路径先收缩 aux 至 `视口-88-320-primary`（保 `MIN_AUX` 下限）。
- **排查注记**：用户报「让位后展开主栏占位空白（260px 空条无列表）」后复现不了——定位为 stale bundle（webui:build 重建后未刷新页面：旧 chunk 的异步组件 loader 指向已失效文件名 → 加载失败恒注释占位）。刷新即恢复；护距修复为排查中锚定的真实缺陷一并落地。
- **验证**：vue-tsc + tsc 干净；preview-tabs 8 例（新增 splitHighlightedHtml 跨行标签平衡锚）+ aux-yield 8 例（新增护距收缩锚）全绿；dist 重建（sticky/pre-wrap/fpt-code-row CSS + split 逻辑均编入）。

### Added（goal dock 卡直编面：目标编辑 / 暂停恢复 / 删除——hover 操作区 + 二段式确认）
- **hover 操作区**：GoalBar 条带悬停露出三钮（暂停/恢复 · 编辑 · 删除；触屏 `@media (hover:none)` 恒可见），常驻占位透明待命防条带宽度跳变；写面 props（agentId/conversationId/rpc）缺任一退化为只读形态（无操作钮，历史只读位姿不变）。
- **暂停/恢复**：active/blocked → paused 停轮；paused → active 恢复（服务端清 autoPausedReason 自动暂停标记）。单钮图标随状态切换（pause/play）。
- **编辑弹窗**（ui/Modal 统一外壳）：目标文本 / 备注（空串=清除，域语义）/ 轮次预算（1-200，行内提示已跑轮次与上限自动暂停语义）三字段，打开即取当前值、聚焦目标框；Enter 直提。
- **删除**：危险操作二段式确认（展示目标原文 + 「不入历史、自动推进停止、不可恢复」警示）→ `goal/delete`（桶回无目标态，goal-round 驱动停止）。
- **写面链路**：写经 `goalApi.updateGoal/deleteGoal` → RPC `goal/update`·`goal/delete`（与 Agent goal 工具同一 GoalsService 写口，最终一致）；落定 emit changed → GoalDockCard → `useGoalTracking.refresh` 对账（直编不经 Agent 工具，tool/after-execute 帧不触发——写后主动拉）。rpc error 不静默：条带级失败行内 danger 呈现，弹窗内失败留窗可改可重试。
- **验证**：新增 `webui/tests/goal-bar-edit.test.ts` 5 例（操作区三态/暂停恢复写链/编辑 patch 提交/删除确认与失败呈现/条带级行内错误）；goal 域测试 39 例全绿（goal-bar-edit 5 + goal-tracking 10 + clients-goal 2 + ac-goal 17 + goal-row 5）；root tsc + vue-tsc 干净；dist 重建（操作区/双弹窗/错误反馈均编入）。

### Added（文件预览 pane 头新增：自动换行开关 + markdown 渲染/源码切换）
- **自动换行**：pane 头「换行」按钮（代码类视图显示）——开启后 `pre-wrap` 折行（关闭横滚与行号列，长行内折），per-tab 记忆（`PreviewTab.wrap`）。
- **markdown 渲染 ⇄ 源码**：`.md` 文件 pane 头新增「渲染/源码」切换——默认渲染视图，一键看原始文本（源码态走高亮代码视图 + 行号，与普通代码文件同款）；per-tab 记忆（`viewMode: 'auto' | 'source'`）。
- **状态机**：`previewTabs` store 增 `toggleWrap`/`setViewMode`（写回 tab 对象，tab 间互不牵连）；pane props 透传 + 回调写回（pane 无 tab 写权）。
- **验证**：vue-tsc 干净；preview-tabs 7 例（新增 per-tab 偏好隔离断言）通过；dist 重建（toggleWrap/viewMode/pre-wrap CSS 均编入）。

### Fixed（文件预览行号与代码行错位：空行塌陷 + 两列字号不一 + 尾部换行多一行）
- **根因（三因叠加）**：① 行号列 flex 布局中空行 `<span>` 无内容高度塌 0——每遇空行后续行号上移累积错位（主因）；② 行号列与代码列字号不一（pane 11 vs 12 / Modal 12 vs 13），每行行高差 1.6px 逐步漂移；③ 源码以 `\n` 结尾时 `split` 产生尾部空串——行号列比代码多渲染一行。
- **修复**：空行行号以 `\u00A0`（nbsp）占位（pane/Modal 双形态）；行号列改与代码列同字号同字族（pane 12px / Modal 13px，`line-height: 1.6` 一致）；`codeLines` 滤除尾部空行（`filePreviewContent.ts` composable 单一源，双形态同享）。行号列加 `aria-hidden`。
- **验证**：vue-tsc 干净；preview-tabs 测试 6 例（新增 split 语义回归锚）通过；dist 重建（两形态 nbsp 占位均编入）。

### Changed（辅助侧边栏宽度上限提至视口 70% + 超宽自动让位收起主侧边栏）
- **上限 40% → 70%**：`maxAux()` 动态上限 = `min(视口×70%, 视口-88-320)`——70% 为主额（2560 屏 1792px），第二项保主区 ≥ 320px 软下限（1360px 以下视口自动回落，如 1280 屏实际 872px/68%）；窄屏维持静态 480。
- **超宽让位**：aux 拖过视口 30%（`AUX_YIELD_RATIO`）→ 主侧边栏自动收起（半屏预览/监视时主栏是空间冗余）。**只收不展**：拖回窄宽不自动展开主栏——恢复走用户显式动作（活动栏图标点击展开，`togglePrimary`/`openPrimaryPanel` 均复位 `primaryYielded` 让位标志）。窄屏（≤768 抽屉形态）不适用。
- **验证**：新增 `aux-yield.test.ts` 7 例（阈值收起/只收不展/显式展开复位/阈内不动/窄屏豁免/70% 钳制/大屏 70% 全额）；tsc + vue-tsc 干净；layout/preview/workspace 相关测试全绿；dist 重建（`innerWidth*.7` + 主区保底钳制 + `.3` 阈 + `primaryYielded` 均编入）。

### Added（P1 辅助侧边栏「文件预览」选区：多 tab 并行预览——树/消息点文件不再全屏弹窗）
- **多 tab 面板**（新选区 `preview`，workspace 行注册）：辅助侧边栏第三选区——tab 条（文件名 + × 单关 + 全部关闭）+ 多 pane 并存（v-show 保活，切 tab 不丢滚动）；同路径去重复用、超 8 个 LRU 淘汰最旧非激活 tab；关闭激活 tab 相邻让位、全关自动收起区域；收起面板不清 tab（辅助活动栏按钮重开恢复）。
- **意图通道**（layout 壳零域依赖）：`ui.openPreview` 宽屏（>768）写 `previewIntent`（seq 计数）——workspace 行 `FilePreviewHost` watch 意图 → 开 tab + 显式选区 `'preview'` + 展开 aux；窄屏维持原 Modal 全屏形态（行为零变化）。树点击与消息内文件链路均经此通道，自动获得新形态。
- **内容逻辑单一源**：`filePreviewContent.ts` composable 抽出（类型分派/高亮/Markdown/图片/SVG data URL/fallback 候选路径），Modal 与 pane 双消费；pane 按需取数（首次激活才请求），`previewTabs` 状态住 pinia（选区卸载不丢）。
- **空 tab 按钮隐藏**：`available()` = 有 tab 才露出辅助活动栏按钮（域态驱动，壳零域知识）。
- **验证**：vue-tsc + 根 tsc 干净；新增 `clients-preview-tabs.test.ts` 5 例（选区注册/意图通道宽窄分派/LRU 淘汰/激活让位/收起恢复）+ 既有 workspace/layout/conversation 测试 24 例全绿；dist 重建（previewTabs/previewIntent/选区条目/面板组件均编入）。

### Changed（侧边栏拖动条交互增强：双击还原默认宽度 + 辅助侧边栏拖动上限提至视口 40%）
- **双击还原**：`ResizeHandle` 新增 `@dblclick` → `ui.resetWidth(kind)`——双击任一拖动把手即还原默认宽度（主侧边栏 260 / 辅助侧边栏 280，与初始缺省同源常量 `DEFAULT_PRIMARY`/`DEFAULT_AUX`）；把手加 title 提示「拖动调整宽度，双击还原默认」。双击路径带 `Math.min(default, maxWidth)` 钳制，窄屏下不会把主区挤没。
- **辅助侧边栏更宽**：拖动上限从静态 `MAX_AUX=480` 改为动态 `maxAux()` = 宽屏（>768）`max(480, 视口×40%)`（2560 屏可拉到 1024px，原 480 只占 19%）；窄屏维持 480。
- **主区限制排查结论**：主区（`.main-area`/`.main-view-pane`）为 `flex:1 + min-width:0`——只被压缩、不产生布局挤压，**不限制辅助侧边栏拖动**；唯一约束即上述 JS 上限。推算验证：40% 上限时主区剩余宽度 1280 屏 420px / 1920 屏 804px（均 ≥ MIN_CHAT=320），主区可读性保底仍成立。
- **验证**：根 tsc + vue-tsc 干净；layout/sidebar/workspace/group 包测试 10 例通过；dist 重建并 build:bundle（产物确认 `innerWidth*.4` 动态上限、`onDblclick→resetWidth`、title 文案均编入）。

### Fixed（bash 前台 close 悬挂卡死：命令派生持有管道的后代进程 → 工具永挂、run 卡死、前端"得刷新才恢复"）
- **现象（用户偶然触发）**：工具调用超时后前端无法继续流式输出、须刷新页面恢复。链路排查排除传输层（WS 心跳/重连、RPC 超时只 reject promise、web-server RPC 异常只回错误帧均不断连接）——真因是 run 卡死导致流式帧停止，非 WS 中断。
- **根因（本机复现锚定）**：`ac-shell-tools` 前台 bash 收束依赖 `child.on('close')`，而 close = 进程退出 **且 stdio 管道全关**。命令派生的后代进程（`Start-Process`/dev server/watch 等继承 stdout 管道写端）在直接子进程退出后仍持有管道 → close 永不触发；超时/中断触发的 `killProcessTree`（Windows `taskkill /F /T` 按父子链杀树）对脱离父链的孙进程漏杀 → 管道仍被持有，树杀后 close 依旧不来（复现脚本两阶段实证：exit 已到、close 不来；树杀后仍不来）。工具 Promise 永挂 → `mapLimit` 挂起 → run 永不收束 → 会话串行化门不释放、前端 streaming 永真（watchdog 把未闭合工具行算在途不回落）。触发条件苛刻（须命令派生继承管道且活过命令本身的后代）——"偶然"的由来。
- **修复（ac-shell-tools 前台路径）**：收束逻辑重写为统一 `settle`（幂等）+ `finish` 分离——新增 `child.on('exit')` 起跳 `CLOSE_FALLBACK_MS`（2500ms）宽限计时，close 正常到达则即时收束（原语义零变化）；宽限期内 close 不来 = 管道被活后代持有 → 销毁本端 stdout/stderr 读端强制收束（输出已随 exit 收齐；孙进程后续写已关管道得 EPIPE 自灭）。`error` 路径同经 settle 兜底。
- **测试**：`shell-tools.test.ts` 新增回归锚——孙进程（`Start-Process node -NoNewWindow`，8s 自杀）持有管道场景下工具 3.6s 内正常返回（300ms 命令 + 2500ms 宽限的签名耗时），exit_code 0、输出完整；既有超时/signal/后台 job 13 例不变全绿（shell-tools 14/14、agent-loop 43/43、根 tsc 干净）。

### Changed（工具卡旋转环改琥珀：全前端"忙"指示同色同款——工具卡/思考卡/链栏三环统一）
- **动机（2026-09-18 选型迭代）**：链栏统一后用户决定取消"思考琥珀/执行靛蓝"的颜色分治，全部统一为琥珀。
- **改动**：`ToolMessage.vue` 的 `tool-spin-ring` 边色 `--color-primary` → `--color-warning`（StatusDot 的 thinking/running 双色分治属工坊组件语义，不受影响）；三组件注释同步改为"同色同款统一"表述。
- **验证**：vue-tsc + clients-conversation/clients-tool-cards 11 例通过；dist 重建（产物三环同为 warning 琥珀）。

### Changed（链栏 chain-header 活动指示统一为行首旋转环：尾部琥珀三点 dots 退役）
- **动机（2026-09-18 选型延续）**：用户确认工具卡/思考卡旋转环落地后，要求链栏（chain-header）的执行中指示（label 尾部琥珀三点 dots）同步换为行首运动环，全局统一。
- **改动（TurnDisplayItem.vue 两处 header）**：
  - 可折叠 header（思维链展开形态）：链活动中且非 hover → 行首脑电波图标让位琥珀旋转环（`chain-spin-ring`，与 `think-spin-ring` 同款构造同色——链级语义"Agent 正在忙"，思考是链活动主要形态）；hover 仍显示折叠箭头；尾部 dots 移除；
  - 静态 header（思维链隐藏模式，唯一活动指示）：图标位直接换环（无折叠语义、无 hover 箭头）；
  - `chain-spin-ring` 同步加入 `prefers-reduced-motion` 豁免清单（main.css）——避免重蹈上一条"reduce 下环静止"的坑；旧 `streaming-dots`/`dot-pulse` 样式删除。
- **验证**：vue-tsc + clients-conversation 6 例通过；dist 重建（chain-spin-ring 样式与 keyframes 编入、旧 dots 无残留、豁免清单含新环）。

### Fixed（旋转环在「减少动画」偏好下静止：prefers-reduced-motion 豁免清单未含新环——运动即语义的功能指示被压成 0.01ms）
- **现象（2026-09-18 反馈）**：工具运行时黄色小圈不转动（用户机器开系统级减少动画——浏览器报 `prefers-reduced-motion: reduce`）。
- **根因**：`main.css` 的 reduce 规则把全部动画压至 0.01ms，豁免清单（`.run-spin`/`.ring-spin`/`.dot`/`.loading-dot`——功能性状态指示"运动即语义"）未包含本轮新增的 `tool-spin-ring`/`think-spin-ring`——环静止后与"卡死"不可区分，恰是该豁免机制的存在理由（2026-09-04 反馈同病：chain-header dots 静止）。
- **修复**：两个环类名加入豁免 `:not()` 链。另澄清：用户看到的"黄色"环是思考环（琥珀 `--color-warning`）；工具执行环为靛蓝（`--color-primary`）——颜色分治即设计（思考/执行两种"忙"经颜色区分）。
- **验证**：dist 重建（main.css 产物豁免链含两个环类名）。

### Fixed（思维链内每条消息前冒出机器人图标：AssistantMessage 头像恒渲染 + bot 兜底——链内调用方从不传头像）
- **现象（2026-09-18 反馈）**：思维链中的思考卡片、链内口述正文、最终回复前面都多出一个 32px 机器人图标。
- **根因（404 探测修复的连带回归，未提交工作区改动）**：此前修"预设 Agent 每条消息打一发注定 404 的头像探测请求"时，把 `AssistantMessage.vue` 头像块从 `v-if="senderAvatar"`（有 URL 才渲染）改成**无条件渲染 + `fallback-icon="bot"`**。但思维链内部的调用方（TurnDisplayItem 的思考卡/链内口述/final 回复）**从不传** `senderAvatar`/`senderName`——旧版正好靠"不传就不渲染"工作；恒渲染后 Avatar 兜底链生效（无图无字 → bot 图标），每条链内消息前都多一个图标。轮级头部（turn-avatar）不受影响（那是设计内的恒渲染）。
- **修复**：`v-if="senderAvatar || senderName"`——显式传了才渲染：链内不传 → 无头像位（旧版行为）；纯文本轮传名 → bot 占位保留；头像真挂（URL 失效）仍由 Avatar 内部回退 bot（404 修复的两层语义都不倒退）。
- **验证**：vue-tsc + clients-conversation/tool-label 11 例通过；dist 重建（产物 `key:0` 条件分支形态确认编入）。

### Changed（工具卡/思考卡运行中指示换旋转环：行首图标位 spinner——颜色分治思考琥珀/工具靛蓝）
- **动机（2026-09-18 选型）**：上一条修复让 running 态可见后，用户对 7 种候选样式预览选型「样式 2：旋转环替换行首工具图标」，并要求思考卡片同步同款。
- **改动**：
  - `ToolMessage.vue`：运行中（isRunning）且非 hover → 行首工具图标位换靛蓝旋转环（`--color-primary`，StatusDot running 同色系）；尾部黄灰三点波浪移除（单一指示不重复）。hover 仍显示折叠箭头（交互优先不丢）；
  - `AssistantMessage.vue`：思考相位（isThinkingLive = 流式中且思考文本在场）且非 hover → 行首涟漪图标换琥珀旋转环（`--color-warning`，StatusDot thinking 同色系）；
  - 颜色语义分治：思考=琥珀 / 工具执行=靛蓝——两种「忙」经颜色即可区分（此前 dots 思考/工具同为琥珀系混色）；
  - 链栏（TurnDisplayItem）的 streaming-dots 是整链级活动指示（非项级），保持不动；
  - 环尺寸 13px + 0.5px 边距对齐 14px 图标位，无布局跳动。
- **验证**：vue-tsc + webui 全量 336 例通过；dist 重建（ConversationView CSS 产物含 `spin-ring`/`thinkSpin`，JS 产物含类名绑定）。
- **关联**：样式预览页留档 `workspace/tool-running-styles-preview.html`。

### Fixed（工具 running 态不可见：参数生成阶段纯静默 + 快工具终态同帧吞掉转圈——「只有工具执行完才出现」）
- **现象（2026-09-18 前端反馈）**：前端似乎不存在工具消息的 running 等待状态，观感上只有工具执行完才会出现，怀疑是 step 执行太快。
- **根因（可见窗口双重收窄，机制本身存在）**：链路核对（ws-bridge → feed-core → buildTurns → ToolMessage.vue）确认 running 态机制完整，但两处把可见窗口压没了：
  - ① **参数生成阶段不建卡**：`llm/delta` 工具分片（模型流式生成参数，通常数秒——一个 step 的大头）此前只累积进 `StreamState.tools`，等 `delta-end` 才建占位（2026-09-18 修同名并行错位时的收紧行为）。思考已闭合、正文常空 → 界面纯静默；
  - ② **快工具终态同帧提交**：本地工具（read/glob/math 等）执行毫秒级，`delta-end` → `tool/after-execute` 几乎同批到达，Vue 同一渲染批次提交「建占位 + 写终态」——首帧 paint 出来就是已完成，running dots 在 paint 层面从未存在（用户"太快"的直觉对这部分成立）。
- **修复（两件）**：
  - **参数阶段占位**：首个工具分片（id+name 完整，幻影冲洗片除外）到达即建 preparing 占位卡（`prepareToolCall`，按 index 去重防重放叠卡），label「正在调用工具: X」；`delta-end` 按 preparing 标记 + name 精确配对升级为真 `tool_call_id`（占位行按 prep- 原始 id 精确查找吸收——顺带修掉了升级路径 `lastStreaming` 位置匹配在并行占位下漏升级的隐患）；`onToolStart`/`onToolEnd`/`onToolUpdate` 全链路不变，仍按 tool_call_id 精确归属；
  - **最短转圈（TOOL_MIN_SPIN_MS=300ms）**：`onToolEnd` 数据立即落（content/running/result 即写），仅视觉关停（isStreaming）延迟至占位建立后满 300ms——快工具的 dots 至少可见一瞬。边界事件（after-step 步终值全量替换 / after-run 收束重拉 / 中断 / chat-error / WS 重连）强制 `flushSpinHolds` 收口，不破坏既有「步终即关」「收束即重拉」时序；deadline 一致性核对防重放误关。
- **验证**：新增 `tool-running-visibility.test.ts` 6 例（参数阶段占位可见 + index 去重 + delta-end 升级、并行同名双占位不串位、快工具数据即落 dots 延迟 300ms 关停、慢工具无延迟、边界事件强制 flush、幻影分片不建卡）；`feed-parallel-tools` 适配新语义（X 终值数据即归属、视觉 300ms 后关停——fake timers 驱动）；webui 全量 336 例 + root tsc + vue-tsc + ac-app e2e/chat 7 例全绿。
- **关联**：旧 `onToolcallStart`（无调用方的 preview 词表死代码）一并删除。

### Fixed（Agent 主动发消息（send_agent 等）后点进会话只见该条、历史要刷新才回来：direct 历史 watch 缺 immediate——视角重挂载丢"已就位"选中态）
- **现象（2026-09-12 前端反馈）**：Agent 经 send_agent 等主动向用户发消息，用户点开该会话只能看到这条主动消息，之前的历史全部不可见，刷新页面才恢复。
- **根因（视角重挂载丢变化）**：入站私信本身是健康的——`router/message-received` 帧经 `showInbound` 实时推入 `pair:user|agent` 分区并点亮未读，这正是用户看到的那一条。断点在历史装载：M28 会话区重构后主区是 keyed 选举席（single/group ↔ talk 互切 = ConversationView **整体重挂载**），而用户通常先停在独立会话/群视角再点 Agent——`roster.activeAgentId` 在点击时刻赋值，早于 talk 视角的 ConversationView 挂载；direct 形态的历史装载 watch（`watch(() => roster.activeAgentId.value, …)`）**缺 `immediate: true`**，挂载时选中值已就位、不再是"变化"，watch 不触发 → `loadHistory` 从未发出，分区停留在实时推入的单条入站消息。同文件的 single watch（`props.single?.id`）重构时就带了 immediate，唯独 direct 漏掉。刷新恢复走 `onAgentListResponse → tryRestoreLastAgent → loadHistory` 另一条链，所以刷新能救回——与反馈完全吻合。group watch 缺 immediate 同病（挂载时 group_id 已就位则群历史不加载），一并修复。
- **修复**：`ConversationView.vue` direct watch 补 `{ immediate: true }`；group watch 同步补上（挂载即按当前 group_id 加载）。重复 `loadHistory` 无害——feed 的 requestId 时序守卫（`_historyReq`）丢弃在途旧请求的迟到响应，不产生错误合并。
- **验证**：webui vue-tsc 通过；`singles-reopen` / `clients-conversation` / `portb-e2e` 回归 3 文件 13 例全绿；dist 重建（`ConversationView` 产物验证 `activeAgentId` watch 带 `immediate:!0` 已编入）。

### Added（会话提权水位：机制唤醒统一继承权限——"发起会话时就记录当前 run 的权限"）
- **动机（2026-09-12 用户设计反馈）**：重启后 late-reply 唤醒的 run 丢权限逐工具审批只是个案——**所有机制唤醒（job 完成回投 / 定时器触发 / late-reply / 插件回执回触 / 归档整理）全部丢**：用户快捷提权是 run 级、随消息不持久。单点修 late-reply 是打补丁，应上升到会话级权限记忆。
- **设计（水位 = conv-settings 新键 `elevation`）**：**用户 run 开跑时（deliver 边界）记录当前提权档位**到会话设置（`<root>/conv-settings/<conversationId>.json`，持久化重启不丢）；**机制唤醒（`source='event'` 信封）未显式带档位时自动继承水位**。deliver 边界单点实现——全部唤醒源一处生效，无需逐行改。
- **语义细则**：
  - 水位跟随用户最新选择：用户武装 → 记档；收起快捷提权 → 清水位（下次唤醒不再继承）；
  - 继承降档：水位 full-access 按 sandbox 继承（机制唤醒不放行 full——防伪造不变量；恢复的是"沙箱内自由+白名单写免审批"，越沙箱敏感操作仍走审批=正确行为）。实现要点：直接传 full 会被 `sanitizeElevation` 剥成空（event 上限是【剥除非降级】），必须先降档再进 sanitize；
  - 显式档位优先：唤醒源自带 elevation 时不吃水位；agent 信封（send_agent）恒不继承——Agent 面够不到提权；
  - Agent 自有 tags 档位底座不变：继承的水位不高于 Agent 自有档位时剥除（不降级执行）；单次审批（ac-security approval）不写水位——它是"本次调用"授权非会话级武装；
  - conv-settings 行未装/写失败 → 尽力而为静默（组合可选惯例，不影响投递）。
- **修复中的回归**：effOptions 构造重构时一度把"剥除=显式覆盖 undefined"变成"保留原值"（agent 信封剥除/低档剥除 3 例老用例红了）——已修正并注释钉死语义。
- **验证**：`ac-conversation` 新增「会话提权水位」describe 3 例（写水位→事件唤醒继承（full 降档 sandbox）→用户收起清水位→不再继承；显式优先+agent 不继承；底座剥除不变）+ conv-settings 文件持久化断言；`ac-conv-settings` elevation 键读写/清除；全机制行回归（conversation/durable-interaction/security/job-wakeup/timer/goal）118 例 + root tsc + check-deps R1-R7 通过。
- **关联**：上一轮的 payload.elevation 留痕保留（诊断价值），late-reply 回投不再单独透传（走水位——防双路径漂移）。

### Fixed（late-reply 唤醒 run 未继承原会话提权：重启后逐工具手工审批疲劳）
- **现象（2026-09-12 反馈）**：重启后经 late-reply 唤醒的会话（如 `__standard__` 空会话预设 = base 档）不继承原 run 的提权档位——每个 `needPermission` 工具（bash/write 等）都触发询问提权审批，用户被迫逐个手工批准。
- **根因**：ask_questions 的交互记录不存原 run 的 `call.elevation`（用户输入框快捷提权是 run 级、随消息不持久）；late-reply 回投的 `deliver` 也没传 elevation——`sanitizeElevation(event, undefined)` = 剥除 → 新 run 以 base 档执行。
- **修复（留痕 + 透传）**：① 工具 open 时把 `call.elevation` 存进 `payload.elevation`（落盘随记录持久，重启不丢）；② late-reply 回投时读取留痕并透传 `elevation`。**安全边界不变**：`deliver` 边界 `sanitizeElevation` 对 `source='event'` 信封上限 `sandbox-access`——机制唤醒不放行 full（防伪造不变量），原 full 提权降级为 sandbox 恢复：沙箱内自由 + 白名单路径写免审批（消解绝大部分审批疲劳），越沙箱的敏感操作仍走审批（正确行为）。
- **验证**：`durable-interaction.test.ts` 新增「提权档位留痕与恢复」（open 留痕 full-access / 无提权不留 / 回投透传 sandbox——event 上限裁剪后档位）12 例全绿；root tsc + ac-security 23 例 + e2e 回归通过。

### Fixed（InteractionBar 挂载崩溃：恢复路径下 watch 缺 immediate → drafts 恒空 → 渲染崩溃 → slot 永久退位——"弹窗不出现"的最终根因）
- **现象（2026-09-12 反馈第三轮，控制台实锤）**：`[slots] entry 崩溃退位：conversation:dock-widget#interaction TypeError: Cannot read properties of undefined (reading 'custom') at InteractionBar`——弹窗崩溃后被 slot 错误边界**永久退位**，此后所有提问都不再显示，只能重启后端。
- **根因（时序竞态）**：dock 卡是 `defineAsyncComponent` 异步挂载；【刷新恢复路径】下挂载完成时 `chatStore.interaction` 已非空（`interaction/list` 恢复先到），而初始化 `drafts` 的 `watch(interaction)` **缺 `immediate: true`**——watch 不触发、drafts 恒空数组，模板 `v-model="drafts[index]!.custom"`（非空断言直读）读 `undefined.custom` 崩溃。live 路径（挂载早于提问）不触发，因此该 bug 只在「刷新后/恢复后」的第一次渲染爆发——与用户反馈"一刷新就无法继续回答"完全吻合；退位后新提问也全被吞（slot 注册仍在但渲染崩溃）。
- **修复（双保险）**：① watch 加 `immediate: true`（挂载即同步 drafts——主修复）；② 模板去非空断言改受控写回（`:value="drafts[index]?.custom ?? ''"` + `onCustomInput(e)` 事件写回——即使未来再出现空草稿竞态也只是输入框静默，不再崩溃退位）。
- **验证**：新增 `interaction-mount-crash.test.ts`（SSR 渲染挂载时 interaction 已就位——**反向验证抓到旧代码精确复现用户控制台的 TypeError**；修复后绿）；真浏览器 Playwright e2e（新 dist：live 弹窗 → 作答 → run 收束）绿；webui 全量 64 文件 330 例 + root tsc 通过；dist 重建（`InteractionBar` 产物验证 `immediate:!0` 已编入、崩溃形态清零）。
- **关联**（同日四层修复链，本条为最终根因）：① durable-interaction jsonl 持久化；② late-reply 唤醒；③ 作答可靠投递；④ **本条挂载崩溃**——①②③修的是数据链，④修的是渲染链；四层叠加才是用户看到的全貌。

### Fixed（ask_questions 作答静默丢失：断连窗口 fire-and-forget——"答了没反应/刷新后无法继续/连弹窗都不出现"的共同根因）
- **现象（2026-09-12 反馈两轮）**：Single 会话 Agent 提问后刷新无法继续作答；后续 even live 弹窗也不出现，只能重启后端续会话。数据根取证：`interactions.jsonl` 残留 4 条 pending（含已被用户口头回答的）——**用户的作答从未到达后端**。
- **根因（`respondInteraction` 的 fire-and-forget 投递）**：`rpc.call('interaction/reply').catch(() => undefined)` + **提交即出列**——ws 断连/后端重启的窗口期（dev 下改代码重启、vite 代理闪断、system/restarting）内作答 RPC reject 被吞、弹窗已关、后端 pending 永久残留。三现象同源：作答丢失 → Agent 永久等待 → 「答了没反应」；刷新恢复的正是这条死 pending → 「无法继续回答」；重连窗口期 opened 帧丢失 + 恢复链 timing → 「弹窗不出现」。
- **修复（可靠投递）**：成功才出列——`interaction/reply` 失败时按 1.5s 间隔重试（后端 reply 幂等，duplicate 语义，重试无副作用），约 30s（20 次）仍不通则提示「回答未送达（连接不可用），请稍后重新提交」且**弹窗保留**（作答入口不失联）。`replied` 帧到达（别处已答）仍即时出列，无双弹窗。
- **验证**：`interaction-restore.test.ts` 新增「断连窗口作答不丢」（前两投失败 → 弹窗保留 → 第三投成功出列，三次投递同 id 同答案的幂等重试钉）；`interaction-live-popup.test.ts` 新增 Playwright 真浏览器 e2e（真 dist + live 弹窗出现 → 作答 → run 收束——锁定渲染链无恙，问题只在投递）。webui 63 文件 328 例 + e2e 40 例 + root tsc 通过；dist 已重建（`chat-core` 产物验证含重试逻辑）。
- **关联**（同日早前修复，本条为第三层）：① durable-interaction 缺省 jsonl 落盘（重启丢 pending）；② late-reply 唤醒（run 已死时作答回投重开 run）；③ 本条（作答投递自身的断连可靠性）。

### Fixed（Single 会话 ask_questions 后端重启后无法继续回复：durable-interaction 持久化缺失 + late-reply 唤醒缺位）
- **现象（2026-09-12 反馈）**：Single 会话中 Agent 调 `ask_questions` 发起提问，刷新页面后无法继续回复。用户环境为 0.8.5+ 且**后端重启过**（重开桌面端）。
- **排查**：前端恢复链（`interaction/list` → `pendingInteractions` 列表 → 会话键路由 → InteractionBar 重挂）经全链路 e2e 验证完好；真正的断点在后端——生产装配（`src/cordis.yml` / ac-app TREE）的 `durable-interaction` 行是裸行（无 config），而 `DurableInteractionService.createStore` 的旧缺省是 `memory` 后端：**号称 durable 的挂起交互实际根本不持久化**，后端重启 → 内存清空 → `interaction/list` 返回空 → 前端刷新后弹窗无从恢复（`timeout_ms=0` 永久等待的 Agent run 也已死于重启，双杀）。
- **修复 ①（缺省翻转）**：`createStore` 缺省改走 **jsonl** 落盘（`<root ?? AGENTCHAT_DATA_ROOT ?? './data'>/interactions.jsonl`，与 ac-session 等持久化行惯例对齐——生产裸行即持久化；torn tail 忽略 + last-write-wins 折叠的崩溃恢复本就在 store 实现）；显式 `backend:'memory'` 才走内存（嵌入式/单测隔离）。config 注释同步。
- **修复 ②（late-reply 唤醒）**：注释里声称的"工具超时后收到的回答由宿主以 sender:'event' 信封重新唤醒 Agent"在新架构里从未落地——run 死于重启/中断后，步级部分行残留在会话流、工具永不回填，用户即使作答也无人消费。补齐：`ac-durable-interaction` 行订阅 `durable-interaction/replied`，ask_questions 记录 answered 且该会话**无活跃 run**（`conversation.listRunning` 探测；run 活着则工具自身的事件驱动半边会拿到答案，不回投防双消费）时，经 `conversation.deliver` 以 `sender:'event'` 信封回投答案通知（问题清单 + 用户答案逐条列出），新 run 醒来基于历史 partial 行 + 通知文本继续任务。conversation 行未装 = 无唤醒（组合可选惯例，作答仍落记录）。
- **验证**：`ac-durable-interaction` 新增 4 例（裸行缺省落盘 / 同根重构恢复 / run 已死回投 sender:event 形态 / run 活跃不回投防双消费）；`webui/tests/singles-ask-questions-refresh.test.ts` 新增全链路 e2e 4 例（绑定 Agent 挂起→前端刷新→作答→run 续跑收束；空会话 `__standard__` 同场景；**后端重启（dispose 全 fiber + 同 dataRoot 重 boot）→ pending 持久恢复 → 作答 → late-reply 唤醒新 run 收束文本落盘**；**多条提问并发（同 run 两个 ask_questions）+ 纯前端刷新 → 逐条恢复逐条作答接棒**——列表降序最新先显，答一条 replied 按 id 出列下一条接棒）。root tsc + check-deps R1-R7 + webui 63 文件 326 例通过。
- **产物同步（2026-09-12 追记）**：首轮修复只改了源码未重建发布 bundle——`dist/agentchat.mjs` 仍是旧逻辑（`backend === "jsonl"` 才落盘，缺省 memory），运行打包版的用户命中"刷新即丢"。已 `build:bundle` 重建，产物内 `createStore` 验证为新缺省（memory 显式声明才走内存）。

### Added（输入栏组合偏好持久化：新开会话保持上次选择）
- **动机**（用户反馈）：新开会话时输入栏四项选择（Agent/预设〔模式〕· 模型 · 思考强度〔推理等级〕· 快捷提权〔权限〕）全部回落缺省值——用户每次都要重选一遍。
- **composePrefs 小件**（`ac-client-ui-conversation/client/composePrefs.ts`）：localStorage 单键 `agentchat.composePrefs` 记录四项最后选定值（与 lastContext 同款裁决：唯一读写方 ChatInput + 新建消费方 SessionList，均已有依赖面；结构化类型访问不引 DOM lib；损坏/无 localStorage 面 → 静默无偏好）。合法关闭态 `''`（思考关/未武装）与「未记录」区分——回放时保持而非回落缺省。
- **ChatInput.vue**：思考强度/快捷提权初值回放记录值（无记录保持原缺省 high/`''`；原「视角切换重挂载回到默认」改为回到上次选择——与提权「持续生效直到手动改回」的既有语义对齐）；四项选择函数各写回对应键。
- **SessionList.vue 新建透传**：新建会话时把上次 Agent/模型作为 `singles/create` 参数（服务端已有校验：Agent 不存在/虚拟、provider 未注册即抛错）；校验失败回退空会话创建（过期偏好不阻断新建）。无 Agent/模型偏好时保持原路径（顶部 reuse 复用空白会话语义不动）。effort/elevation 不属会话元数据，由 ChatInput 挂载回放。
- **测试**：`ac-client-ui-conversation/tests/compose-prefs.test.ts` 5 例（无记录 null / 键级合并写 / 关闭态可记录 / wire 宽容〔非法档位与未知键忽略、损坏 JSON → null、空串不记录〕/ 半记录形态）；root tsc + webui vue-tsc + conversation/singles 两行测试 + webui 侧 conversation/singles/port-b 测试面全通过。

### Fixed（在途 run 的空白新会话被 purgeEmpty 误删：别处新建会话后运行中会话消失且事后无记录）
- **现象（2026-09-18 反馈）**：Single 新会话（未选 Agent 的空白形态）发出首条消息正在运行时，在其他工作区「+」新建会话 → 运行中的会话从列表消失，运行结束后也看不到任何记录（元数据与消息流双双丢失）。
- **根因（两级误判叠加）**：① `SinglesService.hasMessages` 以 ac-session `stats()` 的**文件口径**判"有无消息"——首条用户消息 `router/message-received` 入账后只进内存写队列（设计上 message-received 不触发落盘，首次 flush 在 tool/before-execute checkpoint 或收束行），纯文本首 run 全程文件口径恒 0；② `isEmpty` 又不看会话是否在跑。空白新会话（agentId ''，运行时路由默认预设）因此在首 run 进行中被判"空白"，而前端工作区节点「+」走 `singles/create`（带 workspaceId、无 reuse）→ 后端 `create()` 先 `purgeEmpty()` 清理"遗留空白" → 把在跑会话**连元数据带消息流硬删**（`remove()` = rmSync 元数据目录 + `session.clear()` 连在途队列一起作废）。run 照常跑完，但记录已无家可归——列表不再显示、事后也找不回。顶部「新增」（reuse 路径）同判据缺陷：会复用（劫持）在跑会话而非新建。
- **修复**：ac-session 新增只读在途判读口 `hasPending(conversationId)`（写队列非空即真——不 flush 不建队，与 stats/tail 同口径）；ac-singles `hasMessages` 计入在途（顺带使"已有消息锁 Agent"在首 run 进行中即生效——在途首条消息与路由身份绑定，本就该锁）；`isEmpty` 增加在跑守卫——conversation 串行化门在册（`listRunning()` 含该 conversationId）即非空白，覆盖 event 触发（无用户消息）的 run；行未装 fail-open 放行（可选能力惯例）。
- **验证**：ac-singles 新增全链路复现例（挂起 provider 制造"正在运行"窗口：窗口期内其他工作区 create / 顶部 reuse 双路径断言在跑会话存活，放行收束后消息落盘在账）；root `tsc --noEmit` + 全量 vitest 218 文件 1659 例通过。conversation 探测按可选能力姿势防御式调用（`listRunning?.()`——脚本桩无 run 簿记面时 fail-open 放行，行未装同语义）。

### Changed（工作区「选择文件夹」改用系统原生对话框：自研下钻弹窗降级为兜底）
- **动机**（用户反馈）：新增工作区的「选择」弹出的是自研 `EntryPickerModal` 小弹窗（快捷根 → 逐层下钻，480px 列表），不如系统文件浏览器好用——不能搜索、不能贴地址栏路径、无收藏夹。
- **方案裁决（为什么不是浏览器原生）**：`<input webkitdirectory>` / File System Access `showDirectoryPicker()` 都不暴露所选目录的本机绝对路径（浏览器安全模型），而工作区登记需要真实绝对路径（沙箱白名单根）——不可行。宿主 Node 与浏览器同机（本地桌面形态），由服务端唤起系统对话框是唯一拿到绝对路径的路径。仓库早期的 `POST /api/browse/folder`（XP 树形观感修复时代）已在重构中退役，本轮以 workspace 域 RPC 重新落地。
- **后端（纯模块 `ac-workspace/src/native-dialog.ts`）**：win32 = `powershell.exe -EncodedCommand`（UTF-16LE base64 单 argv，免引号/转义/stdin 语义差异）内嵌 C# interop：`IFileDialog` + `FOS_PICKFOLDERS|FOS_FORCEFILESYSTEM`（Vista+ 现代选择器——地址栏/搜索/收藏夹与资源管理器同款）；Add-Type 编译失败或 Pick 抛异常时 catch 回退 `FolderBrowserDialog` 保功能；**用户取消（Show 非 0 → null，非异常）不触发回退——杜绝"取消后又弹一个框"**。标题经环境变量传入（Windows env 天然 Unicode），C# 源恒 ASCII（Add-Type 落临时 .cs 不吃编码差异），stdout 强制 UTF-8（中文路径回传不乱码）。darwin = `osascript choose folder`；linux = zenity → kdialog 候选链（前者 ENOENT 才试后者）。结果三态 `path/cancelled/error`；10 分钟超时兜底杀进程。
- **vtable 槽位序按 SDK 头文件实测校准**：首版凭记忆声明（`SetClientSite` 在前、`GetOptions` 在 `SetOptions` 前）整段错位——GetOptions 实际落到 Unadvise 槽返回 E_INVALIDARG（本机探针实测 OPTS=0 / HRG=0x80070057）。对照 `ShObjIdl_core.h` 真实序重排（SetFileTypes → SetFileTypeIndex → **GetFileTypeIndex → Advise → Unadvise** → SetOptions → GetOptions → … → SetFileName → GetFileName → SetTitle；IFileDialog 无 SetClientSite——文档词条易误导），重排后本机无弹窗探针全绿：GetOptions=0x1808（标准默认组合）、SetOptions 往返 0x1828（文件夹标志生效）、SetFileName/GetFileName 回读一致。
- **服务/RPC**：`WorkspaceService.pickFolder(title)`（薄委托）+ `workspace/pick-folder` RPC（长阻塞——等用户在系统对话框完成操作，服务端 10 分钟兜底）。
- **前端**：`fileApi.pickFolder`（长超时 10min+5s 与服务端兜底对齐——RPC 缺省 60s 会中途掐断）；`SessionList` 「选择」按钮改调原生对话框（进行中按钮防重入 + 「已打开系统文件夹选择对话框，请在系统弹窗中完成选择…」等待提示）；error（平台无选择器/启动失败/超时）自动降级回 `EntryPickerModal` 应用内浏览并点名原因；用户取消静默收场。`EntryPickerModal` 保留：file 模式消费方 `ExtensionSettingsModal` 不受影响 + dir 模式作降级兜底。
- **前台激活（DSH 同款 Alt 点击）+ 取消等待**：首版真机 UI 流仍不可见——Windows 拒绝后台宿主进程 spawn 的对话框抢前台（压在浏览器后面/只闪任务栏），用户等不到弹窗即判"没生效"。参照 DSH `dsh-host-directory-picker-native` 的成熟细节（其注释明言 "synthesizes an Alt press before Show, which matters when a background host spawned the child"）：Show 前合成一次 Alt 按下/释放（`keybd_event` VK_MENU）解除前台锁，对话框可靠置前（本机无弹窗探针验证：编译/槽位往返/注入路径全绿）。前端补「取消等待」恢复口（找不到弹窗时不必干等服务端超时——序号令牌丢弃晚到结果，系统弹窗挂到服务端 10 分钟超时自动关闭），等待提示补"查看任务栏/其他窗口后面"指引。
- **Fixed：`useClientContext()` 在事件处理器内调用恒 undefined——「选择」点击必落兜底自研弹窗（真机三轮"还是不行"的真正根因）**：`useClientContext` = Vue `inject()`，只能在 setup 期调用；首版把调用写进 `chooseWsFolder()` 点击处理器 → `rpc` 永远 undefined → 误判"无 RPC（孤立挂载）"直接打开自研弹窗。修复：setup 顶部一次性取 `rpcFace` 供处理器使用（组件内注释钉住该约束）。**验证升级**（前两轮只验了 RPC 链路、没验点击路径的教训）：Playwright(msedge) 驱动真实页面完整点击路径——「会话列表」→「新增工作区」→「选择」→ 断言等待提示出现 + `.entry-picker` 不弹出 + 「取消等待」恢复，PASS；此后面向 UI 的行为改动默认补该层验证。
- **Fixed：选定文件夹后路径不回写——GetFileName 在文件夹模式不带完整路径**：取结果原用 `GetFileName`（只读"文件名"编辑框文本，`FOS_PICKFOLDERS` 模式下它不是完整绝对路径，空值还会被归一成"用户取消"静默收场）。改走 DSH worker 同款标准路径：`GetResult()`（vtable 槽 20，接口声明延至 SetOkButtonLabel/SetFileNameLabel/GetResult）→ `IShellItem.GetDisplayName(SIGDN_FILESYSPATH=0x80058000)`（IShellItem IID `43826d1e-…`，GetDisplayName 槽 5——槽位/IID/常量均对照 `ShObjIdl_core.h` 核实，与 DSH 槽位表一致）。**双探针验证**：①无弹窗（`SHCreateItemFromParsingName` 直构 IShellItem → GetDisplayName）中文路径全字往返 `C:\…\Temp\探针目录-中文路径测试`（S_OK + UTF-8 无乱码）；②真弹窗实测选定文件夹返回完整绝对路径。测试加"路径回写回归钉"（Pick 体必须走 GetResult→GetDisplayName、禁用 `dlg.GetFileName(`）。
- **线程 DPI 感知（真机 150% 缩放屏弹窗字体发虚）**：powershell.exe 不声明 DPI 感知——高缩放屏上对话框按 96 DPI 渲染再位图拉伸，文字模糊。DSH 同款解法：`SetThreadDpiAwarenessContext` 级联（-4 per-monitor-v2 → -3 per-monitor → -2 system-aware，逐级回退；pre-1607 catch 容忍），`Pick()` 首位调用（先于线程上任何窗口创建，`FolderBrowserDialog` 回退路径同线程受益）。本机探针实测首选 `-4` 即被接受；与 DSH worker 的槽位表交叉验证（SetOptions=9/SetTitle=17）与本仓 SDK 头文件校准序一致。测试加 DPI 级联回归钉；C# 段 ASCII 不变量钉子当场抓住两处误入的 em-dash（防 Add-Type 临时 .cs 编码歧义的设计即此用）。
- **测试**：`src/ac-workspace/tests/native-dialog.test.ts` 16 例——脚本要素（COM GUID/FOS 常量/owner/`-STA`/UTF-8 输出/取消协议）、**vtable 槽位序回归钉**（错序即红）、**前台激活回归钉**（Alt 点击恰在 Show 前）、**DPI 级联回归钉**、取消不双弹门控（`$failed` 而非判空）、here-string 闭标记行首、C# 段 ASCII 不变量、平台命令矩阵（osascript 标题转义/zenity→kdialog 链/不支持平台）、输出分类（四族 path/cancelled/error）、真进程注入编排（选定/取消/ENOENT 候选链/超时杀进程）。ac-workspace 29 例 + ac-web-api 61 例 + root tsc + webui vue-tsc + webui build + 全量 vitest 通过。

### Changed（插件边界评估修复：解唯一运行时环 + 凭据行去 LLM 化 + 环检测进 CI）
- **依据**：admin《AgentChat 插件边界质量与独立性评估报告》（2026-09-05，总评 A-）六项改进建议全量落地。
- **🔴 解环 ac-session⇄ac-group（全仓唯一运行时环）**：`isGroupHint`/`GROUP_HINT_META`（原 ac-group）与 `maxSeqOf`（原 ac-session）下沉新纯库 **ac-core-utils**——收录判据：只收随 owning 行导出会成【运行时环/反向依赖】的最小词汇，域词汇仍归 owning 包（防 grab-bag 化）。五方消费（session/group/conversation/ws-bridge/archive）改经公共层；session 与 group 自此互相零 import（协作只经 ctx.get 服务面 + D11 跨域读写口），停 ac-group 不再连锁炸 ac-session 编译。顺带修复 ac-archive 运行时 import maxSeqOf 原只挂 devDependencies（workspace hoisting 隐式生效，违显式声明红线）。ac-core-utils 补 6 例（含 0 地板语义锁定）。
- **CI 环检测（构建期硬失败）**：`scripts/check-deps.mjs` 新增 **R5 包级运行时循环依赖**规则——TypeScript AST 精确分类运行时值导入（`import type`/全 type 具名导入不计；re-export/动态 import/副作用裸 import 计入），Tarjan SCC 检环（src/ 全工作区包，src/vendor 上游除外；type-only 互引是弱依赖不构成环）。publish.yml 原有 `check:deps` 门槛自动生效，desktop.yml 补同款步骤。故障注入验证：临时环包对 → R5 拦截 exit 1 → 清理 → 通过。
- **ac-credentials 摆脱 ac-llm（凭据行去能力域感知）**：LLM 凭据注入（`resolveLlmApiKey` + `llm/before-chat` 订阅）自 ac-credentials 迁 **ac-llm-pool**（新 `src/credentials.ts`）——凭据降为纯横切存储（src 零内部运行时依赖、不感知任何能力域），方向修正为 LLM 连接域感知凭据服务（`ctx.get` 可选能力，凭据行未装载 = 不注入，provider 构造层 env 兜底）。测试随迁并新增行卸载回收订阅例；注入语义不变（拦截链在路由之前，只补 api_key 传输头）。
- **ac-openai-completions 定位明示**：包头/描述明示「共享协议纯库，**非 provider/插件行**——provider 注册唯一入口 = ac-llm-pool 配置驱动（llmProviders 池），openai/deepseek/glm 适配薄行与池共用本库」（防被当 provider 误用；README 纯库清单同步）。
- **补测（两个被多包依赖零测试纯库 + 九个零测试薄壳）**：ac-text-budget 17 例（token 估算 CJK 0.6/其他 0.3·代理对边界三档·lone surrogate 替换·预算截取 markerMargin 退化）；ac-web-search-core 26 例（tavily/deepseek 请求形状与归一化·parseSourceSummaries/extractAnswer/mapAnthropicResponse 纯函数·serpapi/brave/duckduckgo 工厂；fetch 全 `vi.stubGlobal` 打桩零网络）；九薄壳 apply→注册面→执行→dispose→回收 生命周期冒烟（extension-core 2 / hello 3 / restart 4 / fs-search 5 / str-replace-editor 5 / plugin-gates 4 / webui-extensions 3 例）——78 包独立测试覆盖 88% → 100%。
- 事实源同步：src/README.md 纯库清单 + 布局图（ac-core-utils 新条目、ac-credentials/ac-llm-pool/ac-openai-completions 定位修正）。

### Changed（主输入卡浅影：双主题令牌化，深色底层次感回归）
- **动机**：会话主输入卡 `.chat-input` 的阴影硬编码 `0 1px 3px rgba(0,0,0,.05)`——白底（#fff 卡压 #fff 页）尚可辨，深色底（#1a1a1a 卡压 #1a1a1a 页）上等效不可见，输入区与消息流之间没有分离面。
- **webui-kit（tokens.css）**：新增 `--shadow-input` 令牌进阴影层，双层结构（贴边 contact + 环境光 soft）——aurora（亮）`0 1px 2px rgba(15,23,42,.06), 0 4px 12px rgba(15,23,42,.08)`；nebula（暗）`0 1px 2px rgba(0,0,0,.5), 0 4px 12px rgba(0,0,0,.55)`（深底上纯黑影必须提浓度才等效可见：#1a1a1a 约压到 #0d0d0d，观感对齐亮色 6-8% 灰调）。首版极浅贴边（1px/2px 单层）实测偏浅，按反馈扩为 4px/12px 柔光层。阴影自此单源，不再散落硬编码。
- **webui（ChatInput.vue）**：`.chat-input` 的 `box-shadow` 改引 `var(--shadow-input, 0 1px 2px rgba(0,0,0,.06), 0 4px 12px rgba(0,0,0,.08))`（带亮色双层 fallback，与 SettingField 同款惯例）；边框 / 圆角 / 内距不动，仅阴影一层——浮起可感不抢眼。
- **验证**：`pnpm webui:build` 通过（令牌与引用经构建解析）。
- 生效范围：dev（`pnpm webui`）热更即见；打包版随 `pnpm webui:build` 重建 dist（dist 为 gitignore 产物）。

## [0.8.5] - 2026-09-05

### Fixed（后端流式 OOM：llm/delta 帧全量载荷放大——2026-09-05 桌面端五连崩）
- **事故**：打包版会话历史 ~258k token 时连续五次 `→ loop` 后 40-75 秒内 OOM 崩溃（4GB old space 两次 Mark-Compact 零回收，exit 134；崩溃 run 已完成步的持久化又推大历史，形成连环）。开发环境从未触发——引爆需要 MB 级历史 × 失控长流（180s 无进展超时被持续 chunk 重置、永不刹车）× 慢消费端（Electron 渲染进程逐帧 parse 滞后 → TCP 背压）三条件同时成立。
- **根因**：ac-ws-bridge「事件目录即协议」镜像直转——`llm/delta-*` 帧以 chunk 频率携带完整 `input`（messages/tools 全量上下文，实测 ~1MB/帧 × 50-100 chunk/s），慢消费端把 ws 发送队列滞留成 4GB 活对象。`input.messages`/`tools` 自上线起前端零消费（feed 仅读 meta 兜位）。
- **修复（ac-ws-bridge）**：delta 帧载荷投影 `wireLlmInput`——只保留 `model` + `meta`，messages/tools 绝不进逐 chunk 帧（~1MB → ~200B，约 5000×）；进程内事件契约不变（ac-session/CLI 等仍见全量 input）；`llm/chat-error` 维持直转（频率有界，前端经 input.meta 路由）；后台会话过滤仍读原始 input，语义不变。
- **验证**：ws-bridge 新增 1 例（delta-start/delta/delta-end 三帧载荷瘦身 + messages/tools 不在帧——2026-09-05 OOM 回归锚）；ws-bridge 12/12 + webui-e2e 真链路 + root tsc 通过。

### Added（fatal 自动诊断报告：下次 OOM/abort 进程内自动留档）
- boot.ts 与 bootstrap.ts（dist 打包入口，桌面/npm 同一 bundle）内联启用 `process.report.reportOnFatalError` + `directory=<数据根>/reports`——等价 `NODE_OPTIONS=--report-on-fatalerror --diagnostic-dir`，无需桌面壳注入环境，packaged 与 dev 同权生效；报告由原生侧写出（JS/原生栈 + heap 统计），不占 JS 堆，常态零开销。下次 fatal 直接在数据根 `reports/` 留下可分析现场。

### Fixed（沙箱包含判定误伤同文件别名词形——绝对路径访问自己工作区被拦「连读都拦」）
- **现象（2026-09-18 反馈）**：Agent 汇报「相对路径可读写，绝对路径访问已被沙箱拦截（连读都拦）」——绝对路径指向的就是允许根内（自己工作区/挂载工作区）的文件，read/write/edit/bash 全被拒，相对路径却恒过。
- **根因**：包含判定是**大小写敏感的词法前缀匹配**（`t === r || t.startsWith(r + sep)`，paths.ts 与 bash-scan.ts 各写一份）。win32 文件系统大小写不敏感：同一文件的大小写变体（`C:\USERS\…` 与 `C:\Users\…`）、8.3 短名（`DOCUME~1`）、junction/符号链接词形全部词法失配——相对路径不含根前缀恒过、绝对路径因「拼写」被拦。且 Node 纯 JS `realpathSync` 不展开 8.3 短名，字符串身份比对同样失配。
- **修复（ac-sandbox-core）**：包含判定收敛为单一事实源——`isPathUnder`（词法快路径，大小写按平台惯例：win32 折叠，posix 保留；对齐 DSH dsh-fs-sandbox containment）+ `createRootsContainment`（词法失配时身份回退：目标最近存在祖先的 `realpathSync.native` 规范词形与各根 realpath 精确前缀比对，大小写/8.3/junction 一并收敛；write 新文件的缺失尾段保留拼接）。`createSandboxResolver` 与 `bashCommandViolation` 改用同源判定，fs-tools/fs-search/str-replace-editor/shell 行与 ac-security 复检经既有单一来源自动生效。强度不降：词法命中走 O(1) 快路径不触 fs；身份回退只可能**追加**放行（文件系统身份证明目标确在根内），根外目标（含大小写混淆、指向根外的别名）照拦。
- **拦截消息点名越界路径（2026-09-18 复盘）**：用户实录一条命令混根内 + 根外两个绝对路径——整条被拦正确（fail-closed），但消息只报盘符「（C:）」不报哪个路径越界，Agent 无从分辨、再次泛化「绝对路径都被拦」。三条拦截文案（盘符 / Unix 绝对路径 / `..` 引用）统一为「点名越界路径 + 仅这一个被拦 + 工作目录与白名单内绝对/相对路径均可正常使用」，与系统提示词 [路径规则] 行同口径；去掉「不要写盘符」这类强化误解的措辞。
- **全仓同款词法守卫清查（其余 fs 面）**：两处**硬闸门 + 模型/用户可控绝对路径输入**的同款问题改用同源 `createRootsContainment` 修复——①`ac-sap-adt` SapAdtFs.guard（快照/导出/abaplint 的子树守卫，模型可给绝对路径，大小写变体曾误报 escapes）；②`ac-workspace` resolveIn（tree/readFile/resolveFile 的 files 根守卫，raw 直链面收绝对路径）。清查确认无恙：ac-skill assertInside（白名单名拼在服务端规范根上，大小写不可能分叉）、ac-plugin-core readStagingFile（realpath 双侧归一，结构上安全）、ac-plugin-registry outOfRootWarning（仅建议性警告非闸门）、ac-webui addEntry（入口为插件自述相对路径，逃逸方向判定不受大小写影响）。ac-sap-adt / ac-workspace 补 `ac-sandbox-core` workspace 依赖（纯库零依赖）。
- **验证**：sandbox-core 新增 5 例（isPathUnder 旗标语义 / junction·symlink 别名放行·根外别名照拦·词法真越界不变 / win32 大小写变体放行·兄弟目录大小写混淆仍拦 / bash 扫描同源 / 混合命令消息点名越界路径且根内段单独放行）；sap-adt +1（别名词形放行·子树外与 ../ 照拒）、workspace +1（win32 大小写/junction 别名放行·../ 逃逸照拒）；本机复现 8.3（DOCUME~1）与全大写绝对路径由 DENY 转 OK、`C:/Windows/win.ini` 照拦、混合命令消息精确指向越界的 workspace/default；root tsc + 全量 vitest 139 文件 1305 例通过。

### Changed（QueueDock 排队卡风格对齐 dock 卡族 + dock 列统一纵向节奏）
- **动机**：QueueDock 与同族 dock 卡（TodoPanel/GoalBar/InteractionBar，均在 composer 上方）风格漂移：radius-md vs 族内 radius-lg、bg-subtle vs bg-secondary、10px vs 12px 横向内距、12px 行文 + border-top 分割线 vs 族内 13px 行文 + gap 分隔、表头单段 12px 文案 vs 族内「14px lead + 13px/500 标题 + 12px 摘要 + chevron」结构；且 dock 卡之间（TaskDock ↔ QueueDock ↔ InteractionBar ↔ 输入卡）无纵向间隔，多卡同现时边框贴边框。
- **webui（QueueDock）**：外壳/密度/表头/列表全面对齐 TodoPanel 同构形态——radius-lg 扁平卡 · bg-secondary · `queue-body`（gap 6px · padding 6px 12px）· 表头 = clock lead（14px）+「排队消息」标题（13px/500）+「n 条」计数摘要（12px tertiary，flex 吸收中段）+ chevron（14px，0.2s 旋转）；列表 gap 8px 无分割线、行文 13px、180px 上限滚动；行级动作钮对齐 InteractionBar（22px · radius-sm · dur-fast 过渡），插话警示色保留。单条直渲染行、多条默认收起等交互不变。
- **webui（dock 列纵向节奏）**：TaskDock / QueueDock / InteractionBar 根部统一 `margin-bottom: 6px`（与 `.task-dock` 内部 6px gap 同拍）——任意 dock 卡组合同现时卡间及与输入卡之间恒 6px 间隔，不再贴边。
- **验证**：webui vue-tsc + webui 测试 31 文件 214 例通过；前端 dist 重建。

### Fixed（Agent 运行中发送：排队消息同时出现在会话流导致渲染顺序错乱）
- **现象（2026-09-06 反馈）**：Agent 运行中发送消息，消息成功进入 next-run 队列（QueueDock 展示"n 条排队消息"），但用户气泡同时也立即出现在会话消息流里——插在在途回复中间，"既在队列又在会话流"双现，渲染顺序错乱。
- **根因**：webui chat store `sendMessage` 的忙态分流只改投递形态（busy → `lane:'next-turn'`），本地一律乐观 `feed.append` 用户气泡——排队消息没有"延迟上屏"语义。
- **webui（chat store）**：排队路径（`busyMode==='queue'`）本地不再上屏——消息唯一可见位是 QueueDock；改为在 feed 登记回显待补（键 = 剥离 `[附件]` 行的正文，计数制——同文多条排队各补各的）。插话路径（steer）保持本地立即上屏。
- **webui（feed store）**：新增 `showOwnEcho`——viewer 自己的 `router/message-received` 回显不再无条件跳过：后端消费队列（当前 run 结束后作为独立 run 经 router.send 投递）时按登记补气泡，位置恰在新 run 流式之前（消息从 dock "移入"会话流）；未登记但同文气泡在场（普通发送/重新推理/编辑本地已上屏）→ 跳过；无登记无在场（刷新后消费 / 别处 tab 同账号发送）→ 上屏兜底。正文与历史同规格（尾部 `[附件]` 行剥回 chips）。`appendOwnSteered`（QueueDock ⚡ 插话）同步回退登记并把 preview 剥附件行后上屏；排队投递失败 / dock 行删除同样回退登记（回显不再到来，防同文后续回显误补重复气泡）。
- **验证**：新增 `feed-queued-echo.test.ts` 7 例（排队不上屏+回显补气泡/同文计数/普通发送回显跳过/无登记兜底/附件剥离/插话回退/投递失败回退）；全量 vitest 139 文件 1298 例 + webui vue-tsc + root tsc 通过。

### Fixed（ask_questions 多 Agent 并发提问刷新后失去作答入口——全局单槽列表化）
- **现象（2026-09-06 反馈）**：多个 Agent 同时发起 ask_questions 后刷新页面，前端无法继续作答——除"全局最新"一条外全部 pending 提问永不可见；答完这一条后其余条目也永远弹不出来（后端 `timeout_ms=0` 永久等待 → Agent 卡死）。
- **根因**：webui chat store 的 ask_questions 交互是**全局单槽** `interactionState`——①刷新恢复 `interaction/list {state:'pending'}` 只取 `pending[0]`（全局最新一条）；②live 路径后到的 `durable-interaction/opened` 帧直接覆盖前一条（多 Agent 并发提问即丢）；③作答/别处已答只清空单槽，无机制拉取剩余 pending；④恢复到的"全局最新"若不是当前会话的，InteractionBar 按 agent 门控后当前会话永远弹不出来。
- **webui（chat-ops）**：`AskQuestionsUiState` 增加 `key`（record.key = 会话归属键）与 `created_at`（排序用），`pickAskQuestions` 提取（live 帧与恢复记录两形同源）。
- **webui（chat store）**：单槽 → `pendingInteractions` 列表（按 created_at 降序、按 interaction_id upsert）；`interaction` computed 按当前上下文会话键路由（pair = viewer 对桶 / single = sid 精确匹配，旧载荷无 key 回落 agent 匹配）——切到哪个会话答哪个会话的题，别家更新的提问不再占槽遮挡；`respondInteraction`/`dismissInteraction`/`replied`/`closed` 帧按 id 出列，同会话剩余 pending 自然接棒；重连恢复以快照为真源对账（发出时已在本地、快照没有的 = 离线期间已被答，剔除；恢复在途新到的 live 帧保留）。
- **验证**：新增 `interaction-restore.test.ts` 7 例（全量恢复+按会话路由/作答出列别家不受影响/live 多条共存/replied·closed 接棒/single 串台/旧载荷回落/重连对账）；webui 30 文件 207 例 + 全量 vitest 138 文件 1289 例 + webui vue-tsc + root tsc 通过。


---

# 历史版本归档

完整变更历史按 minor 线归档（主文件滚动保留近期版本，控制随包分发的体积）：

- [CHANGELOG-0.8.md](./CHANGELOG/CHANGELOG-0.8.md)——0.8.0 ~ 0.8.4（M2x 系列）
- [CHANGELOG-0.7-and-older.md](./CHANGELOG/CHANGELOG-0.7-and-older.md)——0.1.0 ~ 0.7.1（早期）

