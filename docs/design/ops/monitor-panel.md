# 进程监控面板（monitor panel）

> 性质：域深设计——WebUI 进程监控面板：宿主 / supervisor / Agent 壳 / 挂载服务的只读运行时观测，左活动栏入口 + 主区展示。
> 状态：现行 · cr-2124 2026-12-28；cr-2125 2026-12-28 增 §2.4 重启面；cr-2129 2026-12-28 §3.1/3.3 与顶栏主入口互斥；cr-2139 2026-12-28 §2.4 补信任边界
> 读者：扩展受监控进程种类、排查运行时进程状态、或动 monitor/snapshot 契约的人。

## 一、设计目标

一屏看全 AgentChat 实例的运行时进程面：

- **进程**：`host`（当前宿主进程）、`system`（supervisor 监护层，存在时）、每个 Agent 的 `shell`（持 activation.lock 的活壳 / 拉起中的壳 / 熔断壳）。
- **挂载服务**：宿主侧 web-server（端口 / WS 连接数）与入站通道；壳侧网络监控（net-monitor）、MCP 服务器（mcp）、后台任务（jobs）；以及每个进程的累计重启 / 装载失败等诊断面。
- **最近系统事件**：`meta/system-events.jsonl` 尾部（host-boot / shell-start / rowset-changed 等）。

三条硬约束：

1. **只读且不拉起**：数据面绝不触发 `ensureAgent` / 壳 spawn；探针只连活锁的 transportHint，连不上就如实降级。
2. **OS 无关**：壳的内存 / CPU 由壳进程在 `probe` 控制帧里自报（`process.memoryUsage()` / `process.cpuUsage()`），宿主侧不做 `ps` / `tasklist` 平台分支。
3. **可摘除**：前端行摘掉后入口与视图消失、壳与宿主功能不受影响；宿主 RPC 缺席时面板就地 `FeedbackNotice` 报错。

## 二、数据面：`monitor/snapshot`（宿主 RPC）

宿主 `ac-host-webui` 的 `monitor-face.ts` 注册 `monitor/snapshot`（挂在 `registerOpsFace` 末尾，与 `runs/snapshot` / `system/version` 同属宿主 RPC 补全面）。

### 2.1 回执形状

```ts
interface MonitorSnapshot {
  generatedAt: string;   // ISO
  dataRoot: string;
  summary: { total: number; up: number; degraded: number; down: number; off: number };
  items: MonitorItem[];
  events: MonitorEvent[]; // 尾部 40 条，时间升序
}

interface MonitorItem {
  id: string;                 // 'host' | 'system' | 'shell:<agentId>' | 'service:<kind>:<key>'
  kind: 'host' | 'system' | 'shell' | 'service';
  label: string;
  status: 'up' | 'degraded' | 'down' | 'off';
  parent?: string;            // 挂载服务归属的进程 id（'host' | 'shell:<agentId>'）
  pid?: number;
  startedAt?: string;
  uptimeMs?: number;
  heartbeatAt?: string;       // 心跳时刻（锁 mtime / supervisor 心跳 mtime）
  heartbeatAgeMs?: number;
  memory?: { rssMb?: number; heapUsedMb?: number; heapTotalMb?: number };
  cpuPercent?: number;        // 相邻两次快照的 CPU 增量占比（首拍缺省）
  detail?: Record<string, unknown>;
  error?: string;
}
```

状态词表（UI 文字 + 颜色双通道）：

| status | 含义 | 典型情形 |
|---|---|---|
| `up` | 正常 | 宿主自身；supervisor 双证据齐；壳 pid 活 ∧ 心跳租约在效 ∧ probe 应答 |
| `degraded` | 降级但仍在 | 壳心跳租约超限；probe 无应答；插件装载失败 > 0；拉起中；supervisor 仅一项存活证据 |
| `down` | 异常 / 不可用 | 锁残留但 pid 已死；壳连续崩溃熔断 |
| `off` | 未运行 / 未启用 | supervisor 缺席（fg 直跑形态）；MCP 已配置未建连（懒建连）；无运行中任务的 jobs 面 |

### 2.2 收集口径（各 item 源）

| item | 数据源 | 要点 |
|---|---|---|
| `host` | 宿主进程自身 + `.runtime/host-facts.json` + `profile/{host,shell}.yml` | pid / uptime / 内存 / CPU 增量；port、WS 连接数（`ctx.get('webServer')`）、基座版本戳、数据根 |
| `system` | `ac-supervisor-core` `probeSystemAlive(runtimeLockPath(repoRoot), dataRoot)` | 双证据：`<repo>/.runtime` 锁 pid 活 ∧ `<data>/.runtime/system-heartbeat` mtime 新鲜；心跳首行 ISO 作 startedAt；两项仅一项在场 → degraded，皆无 → off |
| `shell:<agentId>` | `agents/<id>/activation.lock`（`readActivationLock`）+ stat mtime + 宿主 `shellPort.handles()/spawningIds()` + 直连 `manageRoundTrip(lock.transportHint, {ctrl:'probe', detail:true}, 700ms)` | 只看盘上锁 / 拉起中 / 熔断三类；pid 存活 + 心跳租约（`LOCK_DEADLINE_MS`）判 up/degraded/down；`boot-graph.json` 行数与 `boot-progress.json` 装载失败进 detail；handle 的 `isBroken()` = 熔断 down；probe 应答核对 bootId / pid，失配或超时不算应答 |
| `service:web-server` | host 行 `detail`（同拍派生，不重读事实 / webServer） | 端口 / 当前 WS 连接数 |
| `service:inbound:<id>` | 宿主 `ctx.get('inbound').status()` | 入站通道运行时清单（adapter / egress / pending） |
| `service:net:<agentId>` | 壳 probe `detail.net`（ctx.get('netMonitor').status()） | online=false → degraded；含 interfaces / virtualInterfaces / dnsDisabled |
| `service:mcp:<agentId>:<name>` | 壳 probe `detail.mcp`（ctx.get('mcp').listServers()） | enabled=false 或未建连 → off（懒建连非故障）；connected → up |
| `service:jobs:<agentId>` | 壳 probe `detail.jobs`（ctx.get('jobs').list(agentId)） | 有记录才成条；running > 0 → up，否则 off |

系统事件读 `meta/system-events.jsonl` 尾部 64KB 的最后 40 个合法行，经 `ac-system-events` `renderSystemEvent` 渲染人读句。

### 2.3 开销与护栏

- 快照短缓存：默认 600ms + 单飞（同数据根并发调用共用一个 Promise）；多标签页同时轮询不放大探测。
- 壳探测全量并发 `Promise.all`，单壳 700ms 超时（外层计时覆盖 connect 段——`manageRoundTrip` 内层竞速只包 request 往返，慢管道上 connect 挂住时内层不启动）；只对「锁 pid 存活」的壳发 probe。
- CPU 百分比 = 相邻快照 CPU 累计值增量 / 墙钟增量（宿主用 `process.cpuUsage()`；壳用 probe 上报的累计 `userMs + systemMs`）；首拍缺省不显示。
- probe 帧只读、无副作用：`{ ctrl: 'probe' }` 保持身份回显（锁接管探针面），`capRestart: true` 作为重启能力位；`detail: true` 才附带 `memory/cpu/uptime/node` 与 `detail.net/mcp/jobs`；老壳只回 `{bootId,pid}` 时按 lock-only 展示，不报错。

### 2.4 重启面：`monitor/restart`

参数 `{ target }`：`host` 或 `shell:<agentId>`。回执 `{ accepted, target, kind, mode, note }`。

| target | 判定 | 动作 | mode |
|---|---|---|---|
| `host` | 宿主自身 | 经 boot 注入的 `requestHostRestart` 触发 graceful exit 42（保壳保 run；延迟 250ms 让 RPC 回执先冲出）；不写会话通知标记；无钩子 fail-loud | `graceful-restart` |
| `shell:<id>`（活壳，新） | 锁 pid 活 ∧ probe 回 `capRestart: true` | 发控制帧 `{ ctrl: 'restart' }`——复用安全重启链（`conversation.requestRestart` → `restart-ready` → exit 42 → 宿主立即重拉；busy 时本轮 run 自然收束后执行） | `graceful-restart` |
| `shell:<id>`（活壳，旧） | probe 无 `capRestart` | 兜底：发 `{ ctrl: 'system', op: 'shutdown' }` 优雅退出（exit 0）→ 轮询锁释放（缺省 10s）→ 宿主 `ensureAgent` 重拉 | `shutdown-respawn` |
| `shell:<id>`（死态 / 锁残留） | 锁缺失或 pid 死 | 直接宿主 `ensureAgent` 拉起；熔断态原样报错（需宿主重启解除） | `start` |
| `system` | supervisor | 拒绝：由外部监护进程管理，不支持面板重启 | — |

护栏：agentId 词法闸（`[A-Za-z0-9][A-Za-z0-9._-]*`）+ Agent 目录存在性校验；探针 bootId 与锁失配报「换代中请稍后重试」；壳控制通道不可达 fail-loud。

信任边界（cr-2139）：

- `monitor/restart` 是 `registerRpc` 注册面的普通 handler——只收 `params`、不带 caller 身份（注册面契约），RPC 内无法区分本地 WebUI 与远程转发；门禁只能落在调用面。
- 远程转发面（`ac-remote-link` 的 `forwardRpc`）对 `monitor/restart` 一律拒绝（cr-2136）——配对设备不得触发宿主 / 壳重启，与其 scope 无关。
- 本地 WebUI 的确认 Modal 是 UX（防误点），不是安全边界。
- 新增进程级破坏性 RPC（重启 / 停止 / 拉起一类）须同步加入 remote-link 转发拒绝清单。

## 三、前端：入口与展示

### 3.1 席位映射

| 能力 | 席位 / 贡献 | 事项 |
|---|---|---|
| 左活动栏入口 | `activity-bar:plugin-actions` 数据席条目（id `monitor`，order 20） | 按钮点击 = `toggleMonitorView()`；current active 高亮（`meta.def.active`，壳安全求值）；移动端经 `MobileMoreSheet` 同一数据席可达 |
| 主区展示 | `main` 席位 keyed 选举条目 `monitor`（order 30，先于 tracking 50 / chat 100） | `active()` 读本行模块级 `monitorVisible`；volatile（离开即卸载，轮询随卸载停） |
| 与顶栏三主入口互斥 | 顶栏 Agent 列表 / 会话列表 / 前台 | 监控开启时顶栏入口高亮让位（活动栏同一时刻只有一项选中）；点任一顶栏入口自动调监控动作 `onClick` 收起监控——同面板且主栏可见时不再走 `openPrimaryPanel` 的同页收起分支（监控退出同时保留主栏），面板不同则正常切面板并落该面板入口策略 |
| 让位协议 | 本行自有 `watch`：① 选中 Agent / 群 / 独立会话（激活 id 非空变化）→ 关监控回会话；② `ui.navSeq` 显式导航（主面板入口任意点击 / 打开矩阵 / pair / subagent）→ 关监控（兜底移动端 tab 与编程入口） | 与 runview 让位同款；进入监控时 `ui.exitOverlays()` 收矩阵 / pair / subagent（`exitOverlays` 不递增 `navSeq`，不误关自身） |

活动栏插件动作的 `active` 字段是 layout 席位的通用扩展（`ActivityBarActionDef.active?: () => boolean`），壳零域知识、安全求值（抛错 = 不激活）。顶栏入口互斥实现住 layout `ActivityBar`（`activityBarActions.isActivityBarActionActive` / `dispatchPrimaryPanelClick`）：激活态插件动作视为占用主区视图，壳只读 `active()` 契约，不认监控域词汇。

### 3.2 展示布局（主区全宽视图）

- **头部工具条**：标题 + 状态汇总 + 更新时间 + 暂停/继续轮询 + 立即刷新 + 关闭（回会话）。
- **概览卡**：宿主内存（含 60 拍 sparkline）、Agent 壳数 / 壳内存（sparkline）、运行中 / 降级 / 异常 / 未运行计数。
- **进程表**：host / system / shell 行——名称 + kind 徽章、状态徽章、PID、运行时长、内存、CPU、心跳龄、操作列、展开箭头；点击展开 key-value 详情（bootId、装载行数、net/mcp/jobs、lock 证据等）。操作列：host / 常规 shell 显示重启钮（`IconAction rotate-ccw`，弹 `Modal + ConfirmBody` 确认，确认后调 `monitor/restart` 并把回执 `note` 出 `FeedbackNotice`）；system / 拉起中壳显示禁用态 + 原因提示（supervisor 外部管理 / 拉起中稍后再试）。
- **服务表**：service 行按 parent 归属展示（Web 服务、入站通道、各壳的网络监控 / MCP / 后台任务）。
- **最近系统事件**：时间 + 人读句（最新在上）。
- 轮询 2s、`document.visibilityState === 'visible'` 才拉；RPC 失败保留上一拍快照并出 `FeedbackNotice` error。

### 3.3 文件映射

| 位置 | 职责 |
|---|---|
| `packages/ac-host-webui/src/monitor-face.ts` | `collectMonitorSnapshot` + `registerMonitorFace`（`monitor/snapshot`） |
| `packages/ac-host-webui/src/face-ops.ts` | `registerOpsFace` 末尾调 `registerMonitorFace` |
| `apps/shell/boot.ts` | `ControlFrame`：probe 帧扩展（identity + capRestart + 可选 detail）与 `restart` 帧（`requestRestart` → exit 42 安全重启链） |
| `apps/host/boot.ts` + `ac-host-webui/{host-web,web-api}.ts` | `requestHostRestart` 钩子（`onRestartRequest('')`）透传到 `FaceOpsDeps` —— 面板 host 重启走既有 graceful exit 42 链路 |
| `packages/ac-client-ui-monitor/` | 前端行：`client/index.ts`（席位注册 + 让位 watch）、`client/monitorState.ts`（模块级开关）、`client/monitorApi.ts`（契约镜像 + 格式化纯函数）、`client/MonitorView.vue`、`client/Sparkline.vue` |
| `packages/ac-client-ui-layout/client/{activityBarActions.ts,ActivityBar.vue,uiStore.ts}` | 活动栏动作 `active` 通用高亮；激活态动作与顶栏三主入口互斥（`dispatchPrimaryPanelClick`）；`uiStore.navSeq` 显式导航序号（行自持覆盖层让位轴） |
| `apps/catalog/profile/webui.yml` | `gen-webui-base` 从 `ac.faces.web` 生成的 webui 基座（自动升戳） |

## 四、扩展点

- **新增受监控的进程 / 服务**：在 `monitor-face.ts` 的 collector 里追加一个 `MonitorItem`（`kind: 'service'` + `parent` 指向 host / shell），UI 自动按分区呈现；壳内新服务经 `probe` 的 `detail` 扩展上报即可（保持纯读、无副作用）。
- **新增字段**：`detail` 是开放 JSON 袋，UI 以 key-value 网格兜底渲染；需要固定列（memory / cpu / uptime）时再提升为顶层字段。

## 五、测试与验证目标

- 宿主单测：临时数据根造锁 / 心跳 / boot-graph / host-facts；覆盖 host/system/shell 三态、探测失配降级、锁残留 down、spawning degraded、服务子项与系统事件尾读。
- 前端单测：行注册（两席席位 + 入口可切换 + active 谓词）、格式化纯函数、活动栏动作 active 透传。
- 验证目标：① `monitor/snapshot` 在真实宿主返回当前 live 壳（含内存 / CPU / 网络 / MCP / jobs）；② 刷新页面后左活动栏可见监控入口，点击后主区展示概览 / 进程 / 服务 / 事件四区；③ 点击 Agent/会话自动让位回会话；④ 摘掉监控行不影响其余功能。
