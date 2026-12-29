# dsh-go 架构调研与 AgentChat 移动端优化分析

> 性质：调研报告（-report）——开源 dsh-go 架构拆解、AgentChat 移动端现状对照与优化建议
> 状态：现行 · 2026-12-29（只读调研产出，不改业务代码、不提交改动）
> 读者：规划 / 实施 AgentChat 移动端（`mobile/` 与 `ac-remote-link` 等相关域）的开发者

## 目录

- [0. 结论速查](#0-结论速查)
- [1. 调研对象确认与资料来源](#1-调研对象确认与资料来源)
- [2. dsh-go 架构拆解](#2-dsh-go-架构拆解)
- [3. AgentChat 移动端现状](#3-agentchat-移动端现状)
- [4. 对照与可借鉴点](#4-对照与可借鉴点)
- [5. 优化建议（按优先级）](#5-优化建议按优先级)
- [6. 不建议照搬的部分](#6-不建议照搬的部分)
- [7. 推进路径与验证口径](#7-推进路径与验证口径)

---

## 0. 结论速查

1. **dsh-go 是 DeepSeek Harness（DSH）的社区非官方多端客户端**（主仓 `ccch1mneyyy/dsh-Go`），Flutter/Dart 实现，覆盖 Android / iOS / 鸿蒙 / 桌面；它不是 DSH 引擎本身，而是「原生 UI + 纯 Dart 协议客户端（`dsh_client`）+ 多传输（本机 / SSH / DSH Remote）+ 本机运行时托管（Android PRoot Ubuntu + Node）」的分层框架。主体 AGPL-3.0，`sdk/`、`examples/` 为 MIT；品牌与素材不在开源授权内。
2. **最值得借鉴的不是它的功能清单，而是四条结构设计**：
   - **Carrier 抽象**：`DshConnection → DshCarrier → DshRpc/DshMux → DshClient`，本机 HTTP/WS、SSH 端口转发、Noise 隧道都收敛成同一个 `DshClient`，业务层不感知传输；
   - **连接世代 + 逻辑流（mux）协议**：`/api/remote.mux` 单 WS 上 `open/item/end/cancel` 逻辑流，`$events` 首帧 `ready`；重连后不重放旧帧，靠 `session/follow` 的 **snapshot + cursor + seq 严格连续 + assistant revision** 对账；
   - **宿主为唯一状态源 + 客户端纯投影**：会话记录、inbox、运行态都在 Host；客户端只做 `ChatTranscript` 折叠、`SendMode`（now/steer/queue/interrupt）、`requestId` 幂等、同步完成前限制控制操作；
   - **声明式插件桥**：App 不执行插件代码，Host 的 `dsh-go-bridge` 暴露 `contributions / views / invoke / stream`，带 `rev` / ETag / JSON Merge Patch / 白名单 effect，Flutter 只渲染与调用。
3. **AgentChat 移动端现状**是另一条路线：Capacitor 6 + WebView 加载**同一套 webui dist**，Kotlin 原生半边负责 Noise XK/KK、relay 连接、Keystore 身份、生物识别、回环桥（loopback HTTP+WS），核心端 `ac-remote-link` 出站连哑中继 `ac-relay-server`。优势是桌面/手机一份前端、安全模型完整（丢机可吊销、E2E、Keystore 信封加密）；短板是**纯远程（无本机宿主）、单宿主、单传输、WebView 绑定（壳↔前端靠 window 全局标志 + 三路 1s/500ms 轮询）、RPC 只有一元请求/响应且 HTTP 代理整包 base64（4 MiB 上限 413）、无逻辑流/取消/分片/流式、更新链路仍是「点一下开浏览器」且清单地址在真机被明文策略拦截**。
4. **优先级最高的建议**（详见 §5）：
   - **P0**：R1 统一移动壳桥协议并事件化三路轮询；R2 修复并补齐版本更新链路（HTTPS/信任锚 + 应用内下载校验安装）；R3 设备页等收尾项事件驱动；R4 核心端 `remote/notify` 原生直通通知。
   - **P1**：R5 抽出 Carrier/Rpc/Mux/Client 分层与逻辑流；R6 大载荷分片/Range/流式/取消；R7 follow/resync 协议升级（generation + snapshot + seq/revision）；R8 多宿主 + SSH/局域网直连可选传输；R9 移动端状态持久化与离线体验；S1 远程设备治理（审计/提醒/高风险方法拒转评审）。
   - **P2**：R10 Android 本机运行时可行性 spike（PRoot/Node）；R11 渐进式原生 UI/双 UI 模式；R12 E2E 加密分享/回放等延伸能力。
5. **不要照搬**：companion/酒馆/桌宠/手机操控等产品壳层；不要因 dsh-go 用 Flutter 就整体重写 WebView 前端；不要在 R5/R6 之前上 WebRTC/多传输大工程；不要复制 AGPL 代码或品牌素材。

---

## 1. 调研对象确认与资料来源

### 1.1 同名项目消歧

公开 GitHub 上至少有两个名为 `dsh-go` / `dsh-Go` 的项目：

| 仓库 | 定位 | 与本任务关系 |
|---|---|---|
| `https://github.com/ccch1mneyyy/dsh-go`（页面标题 `ccch1mneyyy/dsh-Go`；搜索结果亦出现 `ByronAsh/dsh-Go` 镜像/重定向条目） | **DeepSeek Harness 的社区非官方多端客户端**（README 自述：Android/iOS/HarmonyOS/Windows/macOS/Linux；「DeepSeek Harness 装进口袋：手机本机运行，也能遥控你的电脑」），Dart/Flutter 为主 | **本报告的主调研对象**（移动端语境吻合） |
| `https://github.com/JopenChen/dsh-go` | 纯 Go、进程内的 DeepSeek Harness Agent 实现/参考实现（`pkg/session` 事件溯源、`pkg/tools` 流水线、30+ 能力包），定位「参考实现与学习素材」，非移动客户端 | 同名不同物；非移动端，本报告只在消歧中提及，不展开 |

> 结论：按「参考 dsh-go 改进 AgentChat 移动端」的任务语境，**对象确定为 `ccch1mneyyy/dsh-go`（DSH Go 客户端）**。下文「dsh-go」均指该项目。

### 1.2 资料来源与可信度

| 来源 | 用途 | URL |
|---|---|---|
| 项目 README（中文/英文） | 定位、平台、功能、构建、许可 | https://github.com/ccch1mneyyy/dsh-Go/blob/main/README.md |
| 仓库架构与代码地图 `docs/architecture.md`（339 行，约 78.6 KB） | 目录地图、六条数据流、三端原生对照、桥路由家族、按功能找文件矩阵 | https://github.com/ccch1mneyyy/dsh-Go/blob/main/docs/architecture.md |
| DeepWiki 仓库索引与问答 | 对 `dsh_client` / `dsh_remote` / Android 运行时 / 插件桥 / 会话与发送 pipeline 的细节追问 | https://deepwiki.com/ccch1mneyyy/dsh-Go |
| 第三方报道（阿里云开发者社区） | 使用形态交叉印证（本机 PRoot Ubuntu、远程 SSH/DSH Remote、非官方声明） | https://developer.aliyun.com/article/1783451 |
| AgentChat 本仓源码与设计文档 | 现状事实基线 | `mobile/`、`packages/ac-remote-link/`、`packages/ac-relay-server/`、`docs/design/platform/remote-client-relay-plan.md`、`docs/design/webui/webui-mobile-render-perf-plan.md` 等 |

**调研局限（如实说明）**：

- 本次未克隆/逐行通读 dsh-go 全部源码；架构结论以仓库文档 + README + DeepWiki 问答为主，DeepWiki 为 AI 生成摘要，可能存在细节偏差；关键结构点已用 `docs/architecture.md` 原文交叉印证。
- DeepWiki 明确标出的不确定项：① 无法确认 Android PRoot 内 Node/DSH 每个 worker 的具体线程拓扑；② 「LAN gateway」在文档中与 README 的「bundled Node 22 and encrypted LAN gateway」存在表述歧义——可确认的是 `dsh_remote` 设计了 WebRTC LAN/P2P/TURN transport，而当前用户指南称发布版实际走 Relay（未启用 LAN/P2P/TURN 直连）。报告不把这些不确定项写成确定事实。
- dsh-go 处于高速迭代（2026-12 仍有大量提交），下文描述截至 2026-12-29 公开页面所见。
- 许可提醒：dsh-go 主体 AGPL-3.0，`sdk/`、`examples/` MIT，名称/标识/吉祥物不在授权内；借鉴**架构思路**而不复制代码与素材。

---

## 2. dsh-go 架构拆解

### 2.1 定位与总体分层

dsh-go 一句话：**Flutter 多端客户端 + 纯 Dart 协议栈 + 平台原生宿主 + 上游 DeepSeek Harness 引擎**。引擎（DSH，基于 Cordis/Node）仍然负责真正的会话、模型调用与工具执行；App 负责界面、状态投影、平台能力、连接适配与本机运行时生命周期。

```
┌─────────────────────────────────────────────────────────────────────┐
│ Flutter 共享层（app/lib + packages/）                                │
│  UI（app/lib/ui/, 按域分目录）                                       │
│    ↓ Riverpod 手写 Notifier/AsyncNotifier（app/lib/state/）          │
│  Domain（chat_state / sessions_state / connection_state / plugins…） │
│    ↓                                                                 │
│  纯 Dart 包：dsh_client（RPC/Mux/Transcript）                         │
│             dsh_remote（账号/Relay/WebRTC/Noise/RemoteTunnelCarrier） │
│             dsh_tavern（酒馆，独立） / dartssh2（SSH，vendored）       │
└──────────────┬───────────────────────────────┬──────────────────────┘
               │ MethodChannel/EventChannel    │ HTTP + WS /api/*
               │ (dsh/runtime, phone, update…) │ (直连 / SSH 转发 / Noise 隧道)
┌──────────────▼──────────────┐   ┌─────────────▼──────────────────────┐
│ 三端原生宿主                 │   │ DSH 引擎运行时（本机或远程 Host）    │
│ Android Kotlin / iOS Swift  │   │ 上游 DSH + runtime/patches/ 补丁链   │
│ OHOS ArkTS                  │   │ + dsh-go-bridge (/dsh-go/v1/*)      │
│ 引擎生命周期、前台服务、     │   │ + dsh-media                         │
│ 无障碍/Shizuku、自更新       │   │（Android: PRoot Ubuntu+Node 独立进程│
└─────────────────────────────┘   │  iOS: 同进程 NodeMobile；OHOS: N-API│
                                  └────────────────────────────────────┘
云端：Cloudflare Worker（share/更新/市场/统计）、gateway-relay（零知识盲中继）
```

关键目录职责（摘自 `docs/architecture.md` §1）：

- `app/lib/`：Flutter 界面、状态、领域；`ui/` 按功能域分目录；`state/` 跨页状态单一 owner；`ui/` 以外不依赖 `ui/`。
- `packages/dsh_client/`：**纯 Dart** 的 DSH Web API 客户端，不依赖 Flutter；本机 HTTP/WS 和实现 `DshCarrier` 的远程通道都能接入。
- `packages/dsh_remote/`：远程账号与安全传输（Server REST、Host 目录、身份 pin、Relay/WebRTC、Noise IK、`RemoteTunnelCarrier`）。
- `runtime/`：DSH 运行时构建、锁版本、补丁链（`runtime/patches/series` + 哈希锁）、Android PRoot/direct/tawcroot、iOS/OHOS 特化运行时、`runtime/bridge/dsh-go-bridge/`（Cordis 插件，暴露 `/dsh-go/v1/*`）。
- `app/android/`、`app/ios/`、`app/ohos/`：三端原生宿主（Kotlin / Swift / ArkTS）。
- `sdk/plugin-kit/`、`examples/plugins/`、`market/`：原生插件作者工具包、示例、市场目录。
- `services/share-worker/`、`services/gateway-relay/`：云端分享/下载/市场/统计，以及独立零知识网关盲中继。

### 2.2 进程、线程与并发模型

| 维度 | 事实 | 备注/边界 |
|---|---|---|
| Flutter/Dart 客户端 | UI 与 Riverpod 状态运行在 Flutter Dart 执行环境；连接、RPC、事件消费用 `Future` / `Stream` / 定时器组织 | 没有证据表明为每个 Host 或会话起独立进程/线程 |
| Android 引擎 | App 进程（Flutter + Kotlin）与 **PRoot Ubuntu 用户态中的 Node+DSH 进程分离**；通过 `dsh web --host 127.0.0.1 --port … --no-open` 启动，Kotlin 从输出解析 launch token 交给 Dart | 默认 PRoot；可选的 Direct / tawcroot 路径，失败自动回退 PRoot；Safe Mode 固定回 PRoot |
| iOS 引擎 | 同进程 NodeMobile（`--jitless`），可选 iSH Linux guest | 平台差异由原生宿主封装 |
| HarmonyOS 引擎 | 同进程 N-API `libdsh_host.so` → `libnode.so`（`--jitless`）+ 虚拟进程；可选 TinyEMU Linux | 同上 |
| 原生 ↔ Dart 通道 | `dsh/runtime`（安装/启动/停止/重置调用）+ `dsh/runtime/events`（状态/进度/日志推送）；**原生 `RuntimeController.status()` 是引擎状态事实源，Dart 只是镜像**；另有 phone / speech / notify / update / files 等按域分组的通道 | 平台间能力差异通过降级处理 |
| Android 保活/生命周期 | `DshService` 前台服务（special-use），持有 `PARTIAL_WAKE_LOCK`，网络变化时更新 guest DNS；引擎退出后自动恢复有次数/时间窗限制；**不做开机自启、定时拉活、双进程互保、强停复活**；服务重建只在存在有效启动快照时尝试恢复 | 官方文档明确「尽力而为，不保证进程永久存活」，且恢复不代表恢复已中断的 shell 内存/任务/自动续跑 |
| 并发/加密 | `dsh_remote` 文档指出 Noise 加密是同步纯 Dart 运算，运行在调用 isolate；代码中导入 `dart:isolate` 但不足以证明所有 SSH 操作都在独立 isolate | 报告不据此推断「全后台线程化」 |
| 冷启动优化 | Android `MainActivity` 创建时 `LaunchStart` 按自动启动偏好与运行状态**提前请求引擎，与 Flutter 初始化并行**；随后 `RootGate` 发现已在启动不重复启动 | 依赖用户开启「打开 App 时自动启动」 |

**对 AgentChat 的启发**：dsh-go 的进程边界清晰——**原生层管运行代/生命周期，Dart 只是镜像；引擎是外部进程；客户端单进程多连接**。AgentChat 当前是「WebView 进程内跑前端 + Kotlin 同进程持链路 + 远端宿主」，没有设备本机引擎，状态 owner 在原生 `SessionHolder`/`RemoteSession`，前端通过回环桥间接观测；这一点上架构更简单，但壳↔前端缺少唯一、版本化的状态投影契约（见 §3）。

### 2.3 通信协议与 Carrier 抽象

#### 2.3.1 客户端分层

`DshClient` 的层次（DeepWiki + `packages/dsh_client`）：

```
DshConnection（HTTP/WS 物理连接、认证）
  → DshCarrier（物理传输抽象：unary call + openLink → DshMuxLink）
    → DshRpc（一次请求/响应，校验 endpoint，返回 RpcOk / RpcError）
    → DshMux（一条 link 上多逻辑流 MuxStream、$events ready、世代、重连、pending）
  → DshClient（业务 API：session/prompt、watch/follow、providers、plugins…）
```

三种 Host 连接全部落到同一 `DshCarrier`：

1. **本机**：`LocalConnectionController` 等原生 `dsh/runtime` 上报地址与 token → `DshHttpCarrier`（`127.0.0.1:3080`）。token 登录换 cookie；后续 HTTP/WS 复用 cookie。客户端不加 Origin，Host 校验 loopback/trusted Host 头。
2. **SSH**：`SshHostLink`（`app/lib/remote/ssh/ssh_link.dart`）验证主机指纹 → 建 SSH → 启动/复用远端 `dsh web` → 经 `direct-tcpip` 转发到远端 `127.0.0.1:<DSH port>`，本机监听 loopback 临时端口（`local_forward.dart`）→ 仍交给普通 `DshHttpCarrier`。分 Managed（可启动/复用受管远端）与 Attach only（只建隧道，用户提供端口与 token）。重连期间本地 forward 端口保持不变。
3. **DSH Remote**：账号 REST 登录、Host 列表、身份 pinning；控制 WebSocket 做 hello/协商/鉴权/信令；数据面经 Relay 或 WebRTC DataChannel（设计支持 LAN/P2P/TURN，中文指南称当前版本经 Relay）；**Noise_IK_25519_ChaChaPoly_SHA256** E2E；Host 身份指纹首连确认后 pin，身份密钥变化 fail-closed；`RemoteTunnelCarrier` 实现 `DshCarrier`，上层仍用 `DshClient`；一次只连一台远端 Host；远端方法受 Host 插件 allowlist 限制。

#### 2.3.2 基础协议

| 层 | 协议/帧 |
|---|---|
| HTTP RPC | `POST /api/<namespace>/<method>`，请求 `{type:"client-request", rpcId, method, payload}`，响应 `{type:"server-response", …}`；**业务失败通常仍是 HTTP 200，由 `result.ok:false` 表示**，传输拒绝才用 HTTP 错误码。区分 `DshRemoteException`（业务错误）与 `DshCarrierRefusedException`（管道故障） |
| WebSocket mux | `/api/remote.mux`，每条消息一个 JSON 帧；客户端 `open` / uplink `item` / `end`（半关闭）/ `cancel`，服务端 `item` / `end` / `error`；每帧带 `streamId` |
| 连接世代 | 每条新 link 先开内部 `$events` 流，首条 item 必须是 `ready`（含 `clientId`、`host.home`）；接受后创建 `MuxGeneration(++counter, clientId, home)`，发送尚未打开的逻辑流；世代号从 1 递增；旧 link 的帧被忽略；ready 超时默认 15s |
| 断线重连 | 退避上限 500ms→1s→2s→4s→8s→10s（每次延迟取上限的 50%–100% 随机）；HTTP 401/403 或 carrier 明确拒绝 → `unauthorized` 停止自动重试，需显式 `reconnect()`；**不做通用帧重放**；未完成 waterfall 请求按相同 `eventId` 重投，已 settle 请求不重放 |
| 会话 watch/follow | 每次 follow 先等 mux ready → 绑定该世代打开 `session/follow` 流；首帧必须是 `SessionSnapshotEvent`（含 durable event `cursor`）；客户端保留 `_lastSeq`：快照与上次序号有缺口先 `session/page` 分页补齐（每页 ≤500、`beforeSeq` 向前翻、最后反转升序），`seq <= _lastSeq` 丢弃，`seq > _lastSeq + 1` 先补历史；assistant 流另有 `revision` 连续性检查（下一帧须为当前 revision+1，跳号 resync）；连续 resync 达 6 次以 `DshProtocolException` 结束；可恢复传输错误另有最多 6 次失败门槛 |
| Host 请求事件 | Host 审批/提问先接收当前 pending 列表再订阅事件流；以 `eventId` 集合避免重复转发；新世代 ready 给重投请求 grace 窗口，未重新出现的旧请求作为取消事件撤回 |
| 认证 | 本机 launch token → cookie；WebView 兜底可用 URL token；SSH 主机指纹；Remote 身份 pin + Noise |

#### 2.3.3 移动端到宿主的数据流

```
ChatScreen → ChatController.send()
  → DshClient.prompt(sessionId, text)（POST /api/session/prompt）
  → 下行：引擎 $events → DshMux（ready）→ DshClient.watch() →
     ChatTranscript.apply()（按 seq 合并、投影 inbox）→ ChatState → ChatList / ChatRowsCache
```

流式性能红线（架构文档明示）：`ChatScreen.build` 只 watch 单个 select 元组，全量 `ChatState` 仅在 `ChatList.build` watch；`ChatRowsCache` 只在 draft 变化时不清 `_built`；抽屉滑动时聊天不得重建。

### 2.4 会话与状态管理

- **事实源在 Host**：会话记录、队列、运行状态由 DSH Host 保存裁定；Flutter 客户端只做订阅、投影、乐观显示与控制调用。
- **按 session 粒度**：`ChatController` 是 `autoDispose.family(sessionId)`，持有 `ChatTranscript`、待发送提示、运行/同步状态、该会话事件订阅；收到 snapshot 后才标记同步完成，**同步未完成时限制控制操作**，避免拿过期视图发消息或停止错误回合。
- **会话列表/选中**：`SessionsController` 通过 Host 列表与 Host 事件维护；`CurrentSessionController` 保存选中的 sessionId，按 Host 身份区分；恢复时先等 active Host 确定，避免把某 Host 的 sessionId 误用于另一 Host。
- **本地持久化边界**：`SharedPreferences` 只存偏好、最后选中的 sessionId / Host key 等轻量状态；会话列表本地 cache 仅用于展示与断连期间，**不含 cwd / 原始字段 / inbox / 权限投影，不保留过期 running 状态**；历史加载走 Host `session/page` 分页。
- **发送 pipeline**：
  1. `send()` 先产生 `requestId` 与本地 optimistic pending bubble；附件先 stage/upload 再发 prompt；发送结果因断线未知时**保留相同 requestId 重试**，Host 去重。
  2. 空闲时所有模式按 `now` 开新回合；回合运行时 `now` 转 `steer`。`steer` 进 `next-step` inbox 供运行中的 agent 下一步读取；`queue` 进 `next-turn` 等当前回合结束。**「插话」是向 agent inbox 注入提示，不是直接改写已写好的历史。**
  3. `interrupt` 先 cancel 当前回合再以 queue 发送；若停止失败、原回合仍在跑则降级为 steer 并提示。
  4. Host 接受的提示先留在 inbox，离开 inbox 后 DSH 才写入 `user/message`；客户端把其他设备发来的 inbox 项映射成 pending bubble 并标注 `next-step` / `next-turn`；`session/updateQueue` 可删除或转为 steer，Host 自动产生的提示不允许移动/撤回。
- **双 UI 共享同一会话**：官方 DSH Web 把当前会话存 `localStorage['dsh.sessions.current']`；dsh-go 在 WebView 注入 `dsh_web_state.js` **只读取并监听**该键，经 `DshAppState` channel 回传 sessionId；Flutter 更新 `currentSessionProvider`，切到 Web 时 `WebHome`/`DshWebLink` 打开对应 sessionId。两边同步的是「同一个 Host session ID」，记录本身由 Host 共享，不复制聊天数据。

### 2.5 UI 分层与 Android 原生宿主

- **UI 分层**：单一 `MaterialApp`；`RootGate` 按初始化判据进入三模式外壳（工作 / 伙伴 / 酒馆）；页面放 `app/lib/ui/` 域目录，使用 `AppPage`（`app/lib/ui/shell/page_frame.dart`）；跨页状态放 `app/lib/state/`；路由分散式（页面自行 `Navigator.push`），仅深链（`app/lib/links/page_links.dart`）、设置索引（`settings/index/spots.dart`）、功能目录（`features/feature_catalog.dart`）有集中表。
- **两种持久化 UI 模式**：Flutter 原生 UI 与嵌入 App 的官方 DSH Web 共享当前 Host 与会话；Web 模式是真实 WebView 页面（含 Android 移动布局适配注入，避免与官方抽屉重复叠加）；可从原生打开当前 Host 网页版，也可从网页请求跳到原生功能。
- **Android 运行时托管**：
  - 打包：`runtime/build-runtime.sh` 生成 Android ABI 的 Ubuntu 24.04 用户态、Node、DSH 与桥插件资产；PRoot 等可执行文件经 `jniLibs` 随 APK；运行时压缩包 + manifest 解压到 App 私有目录，由原生安装器管版本升级。
  - 启动：`DshProcess` 从 manifest 取参数，拼 rootfs/tmp/端口/环境变量/bind mount；命令 `dsh web --host 127.0.0.1 --port … --no-open`；从输出识别 token 交给 Dart。
  - 兼容路径：默认 PRoot；Direct（需用户启用，清理 PRoot fake hard links，绕过 syscall 开销但有 seccomp/加载器兼容风险）；tawcroot 优先于 Direct；Safe Mode 固定回 PRoot；失败记录回退原因。
  - 分层升级：`RuntimeInstaller.kt` + `EngineUpgrade.kt` 事务替换引擎层并保留用户 `/root`；`ENGINE_PATHS` 必须与构建脚本一致。
  - 补丁链：`runtime/patches/series` 有序应用、双哈希锁（`pins.json`），未验证的 DSH 版本不能构建。
  - bridge 插件：`dsh-go-bridge` 是独立 Cordis 插件，经 overlay/patch 加载；本机生成 `/etc/dsh-app/dsh-web.patch.yml`，远端由插件包 `dsh.bundle.patch` 注入。
  - 手机操控：`PhoneGuest` 独立 guest overlay，写 relay + patch 文件给 `dsh web` 加载，把引擎 MCP 工具调用桥到 Kotlin 执行能力（`PhoneCore`/`SafetyGate` → 无障碍/OCR/Shizuku/ADB/shell），**与 dsh-go-bridge 原生插件协议不是一套**。
- **双端/多端**：一套 Flutter 代码 + 三端原生宿主；iOS/鸿蒙各有自己的运行时宿主与通道覆盖清单（`tooling/ios/CHANNEL_COVERAGE.md`）。

### 2.6 插件/扩展机制

dsh-go 里有三类容易混淆的「插件」：

| 类型 | 运行位置 | 协议/机制 |
|---|---|---|
| DSH 引擎 Cordis 插件 | Host / 引擎内 | 官方 DSH 插件体系；`dsh-go-bridge` 本身就是一个 Cordis 插件，挂 `/dsh-go/v1/*` 路由族 |
| 原生插件（dshGo） | Host 上的 npm 包（`package.json` 的 `dshGo` 清单） | 桥暴露 `capabilities / inventory / occupancy / contributions / views / invoke / assets / stream / media / files / plugin-config`；统一错误 `{error:{code,message}}`，未知路由 404 `route-not-found` 作为旧桥降级判据 |
| App 侧消费 | Flutter（`app/lib/plugins/native/`、`state/plugins/`、`ui/plugins/`） | **不执行插件代码**：读 contributions（ETag/`If-None-Match` → 304）；`GET /views/<pkg>/<id>` 拿视图+初始数据+`rev`；单条主机级 WS 按 `{pkg,id,scope}` 订阅，收整份或基于 `rev/base` 的 JSON Merge Patch；`POST /invoke` 返回经校验的 effect 数据，App 只执行白名单效果；`stream` 支持延迟结果；后台 60s 关 WS，回前台带旧 `rev` 重连补拉 |

另有：`sdk/plugin-kit/`（schema、校验器、视图解析 JS 孪生、测试宿主）、`market/`（市场目录源码 + Schema 审核）、MCP 作为 Host 侧 Cordis 插件（stdio / Streamable HTTP；手机操控里的 `McpServer` 是反向 MCP server，向 DSH 暴露手机工具）。

**设计要点**：桥的能力列表只描述协议实现，不代表插件已启用；插件视图、调用与资源都有 revision/capability 协商；**权限与启停状态归 Host，App 只保留本地「已关闭 surface / 是否同意 wants」偏好**。

### 2.7 移动端与远程接入的其他能力

- **多端在线**：App 启动首次选择「This phone / Remote host / Tavern only」；远程模式可不安装本机运行时；Host 列表与活动 Host 统一收口到 `activeConnectionProvider`。
- **应用内更新**：`AppUpdateController` 每日检查、发行源/镜像回退、增量 patch 或整包 APK、下载续传（`.part` + HTTP Range + 3 次退避）、SHA-256 校验、系统/特权安装路径；**版本 + APK 文件名 + SHA-256 绑定为同一 offer**；特权更新有 pending journal/reconcile，成功 RPC 不等于安装成功，需原生状态与安装版本证据确认。
- **分享/回放**：`.dshgo`、离线 HTML、Markdown、托管链接；托管链接在手机端生成随机 32B AES key，gzip 后 AES-256-GCM 加密，链接形态 `https://host/c/<id>#k=<key>`（key 在 fragment，不上行路径）；下载后 App 解密再回放；限制解压明文 64 MiB、blob 20 MiB。注意这是**静态加密分享**，不是实时会话流加密。
- **其他**：手机操控（三端各自的权限门/无障碍/Shizuku/CoreDevice/系统操作）、语音/TTS/ASR、附件、MCP、模型渠道共享、设备 Hub 等；属于产品功能面，不是移动端基础架构的核心借鉴项。

---

## 3. AgentChat 移动端现状

> 事实基线：本仓 `main` 工作树（2026-12-29 读取；工作树存在其他在途改动，本报告未触碰）。关键设计文档：`docs/design/platform/remote-client-relay-plan.md`（域总文档，含开放项 §9）、`docs/design/webui/webui-mobile-render-perf-plan.md`、`packages/ac-remote-link/src/*`、`mobile/**`。

### 3.1 总体形态与数据流

```
┌──────────────────────────── Android 单 App（Capacitor 6） ───────────────────────────┐
│ MainActivity（BridgeActivity）                                                       │
│   · 配对面板 / 连接覆盖层 / 扫码 / SAS / 生物识别门 / 通知 / 更新提示条               │
│   · 三路轮询：awaitBootReady(500ms)、startThemeWatch(1s)、startNotifyWatch(1s)        │
│   · 返回键：evaluateJavascript(window.__agentchatBack()) + 600ms 超时 → moveTaskToBack│
│                                                                                      │
│ RemoteLinkService（前台服务 dataSync，IMPORTANCE_MIN 常驻通知，START_NOT_STICKY）     │
│   └─ SessionHolder.session: RemoteSession（单例）                                     │
│        · KeystoreIdentity：Android Keystore AES-GCM 信封加密 X25519 身份文件          │
│        · PairingStore：corePubkey / relayUrl / tlsPin / deviceId / scopes / port     │
│        · RelayClient：OkHttp WebSocket 出站 relay；Noise XK（配对）/ KK（重连）       │
│        · LoopbackBridge：Ktor CIO 监听 127.0.0.1:<port>（缺省 27182，被占回退随机）   │
│            HTTP（静态 dist + /api/* 代理） + WS /ws（ws/ready, rpc/call, rpc/result） │
│        · 后台保活：ONLINE/CONNECTING 时 PARTIAL_WAKE_LOCK + 前台服务；其余即断        │
│        · 网络切换 NetworkCallback 主动换链；重连退避 1s→15s，总上限 10 分钟 → ERROR  │
│                                                                                      │
│ WebView（加载 http://127.0.0.1:<port>/）                                              │
│   └─ 同一份 apps/ui/dist（sync-webui.mjs 写入 www + android assets/public）           │
│        · WebUI 通过同源 JS 推导 ws://127.0.0.1:<port>/ws                             │
│        · 移动范式：底部 tab / root-push / 全屏 Sheet / 返回键栈 / adjustResize…      │
│        · window 全局桥：__agentchatBack / __agentchatNotifyQueue+Dirty / BootReady     │
└─────────────────────────────────────────────────────────────────────────────────────┘
                 │ 出站 wss（Noise XK/KK，密文帧 {n, ct}）
                 ▼
        ac-relay-server（哑中继：房间=两方管道，无持久化，统一 room-unavailable）
                 ▲
                 │ 出站 wss
┌──────────────── 核心端 PC（AgentChat host）────────────────┐
│ ac-remote-link（远程链路行，inject webServer）              │
│   · 身份密钥（X25519）与设备注册表（meta/remote/）          │
│   · 配对状态机（qrUri + exp 5min + SAS 核对）              │
│   · RelayConnection 管理、心跳、`remote/paired`/`resync`   │
│   · forwardRpc：全放行（cr-105 裁决）；deliver 强制          │
│     sender/source='user'；拒绝 monitor/restart；            │
│     session/history limit≤8 + lite；大 records 截断          │
│   · http/read（GET）、http/static（GET）、http/write（通用）│
│     → 回环 HTTP 投给本机 web-server；body base64url；       │
│     请求/响应上限 4 MiB（超限 413）；可选 gzip 协商位        │
│   · 事件下行：createBridgeCatalog 目录 + WireBatcher(100ms) │
│     + LlmDeltaBatcher；仅下发带 read 档的设备               │
└────────────────────────────────────────────────────────────┘
```

### 3.2 源码要点（现状证据）

| 模块 | 关键事实 |
|---|---|
| `mobile/app/package.json` / `capacitor.config.json` | Capacitor 6；`appId=com.agentchat.mobile`；`androidScheme=http`、`cleartext=true`、`allowNavigation=["127.0.0.1"]`；`webContentsDebuggingEnabled` 仅 debug 由 MainActivity 打开 |
| `mobile/app/android/.../MainActivity.kt` | 配对面板用原生 View 手写；启动后 `gateAndLoad()` → 生物识别 → `RemoteLinkService.start`；监听 `SessionState` 状态流，ONLINE 且端口变化时 `loadUrl`；`awaitBootReady` 轮询 `window.__agentchatBootReady`（500ms / 60s 超时）；`startThemeWatch` 轮询 `document.documentElement.classList.contains('dark')`（1s）；`startNotifyWatch` 轮询 `window.__agentchatNotifyQueue` + `__agentchatNotifyDirty`（1s，同 tag 10 分钟去重）；`onBackPressed` 经 `evaluateJavascript` 询问 `__agentchatBack()`；`checkForUpdate` 拉 `BuildConfig.UPDATE_MANIFEST_URL`，有新版本 `showUpdateBar` → `Intent.ACTION_VIEW` 打开浏览器；`onStop` 停轮询、`session.onAppBackground()`；`onStart` 恢复保活与自愈 |
| `mobile/transport/.../RemoteSession.kt` | Noise XK/KK 状态机驱动；KK 单次 10 轮、握手 3s 超时、间隔 4s，外层退避 1s→15s（±20% 抖动），总上限 `RECONNECT_GIVE_UP_MS=10min`；`epoch` 代数防 `stop()` 后在途重试残余；旧链 `onClose` 用 `relay === rc` 身份校验；网络切换回调主动 `onClose + cancel` 换链；状态流广播 `remote/link-state`（只有 ONLINE/CONNECTING/ERROR 发帧）；入站分发：`remote/resync` 转 WebView、`remote/paired` 消费落库、其余透传下行 |
| `mobile/transport/.../LoopbackBridge.kt` | 与 `ac-web-server` 同构的 loopback：`/ws` 连接即发 `ws/ready {protocol:1, connId, serverStartedAt}`；上行只接受 `rpc/call`（注入 `supportsGzip:true`）；下行 `rpc/result` 先照顾桥自身 `pendingRpc`（解 gz 后）再广播；`/api/*` 任意方法代理到 `http/read`（GET）或 `http/write`（非 GET，超时 120s）；静态面优先 `http/static`，断链/确定性失败回落本地 dist，**超时不回落**（防哈希断代）；`inflightHttp` 合并同 (method,path) 在途请求防重发风暴 |
| `mobile/transport/.../RelayClient.kt` | OkHttp WebSocket；`pingInterval=15s`；应用层 `{op:"ping"}` 25s（relay 60s 无 ping 踢）；`join/joined/room-unavailable/peer-arrived/peer-left/frame/ping/pong`；KK 3s 超时短重试；`lastM1` 遇到 `peer-arrived` 重发；`earlyFrames` 缓存 transport 赋值前到达的帧；TLS 可带证书 sha256 pin，证书层信任所有（认证在 Noise） |
| `mobile/transport/.../Noise.kt` | 与 `packages/ac-noise-core` 一致的 Noise_XK/KK_25519_ChaChaPoly_SHA256；SAS = SHA256(handshake_hash) 前 4 字节 → 8 位数字；传输帧 `{n, ct}`，接收侧强制 `n` 严格递增（拒重放/乱序）；Android API ≤32 无 X25519 KeyPairGenerator 时走纯实现 `X25519Pure` |
| `KeystoreIdentity.kt` / `BiometricGate.kt` | Keystore 生成不可导出 AES-256-GCM 密钥对 64B（公钥‖私钥）信封加密落盘；生物锁为 `BIOMETRIC_WEAK`，无硬件/未录入时**显式记日志后放行**；`BuildConfig.DEBUG` 跳过生物锁为了自动化 |
| `PairingStore.kt` | SharedPreferences 存非机密：`corePubkey`、`relayUrl`、`tlsPin`、`deviceName`、`deviceId`、`scopes`、`biometricLockEnabled`、`bridgePort`；仅单核心端 |
| `WebuiAssets.kt` / `scripts/sync-webui.mjs` | APK assets/public 内置 webui dist；按 `webui-version.txt` 幂等释放到 `filesDir/webui`；同步脚本同时写 `www` 与 `android assets/public` 并做 index 引用自洽校验 |
| 核心端 `packages/ac-remote-link/src/service.ts` / `index.ts` / `http-bridge.ts` | 见上数据流；RPC 全放行 + deliver 改写 + `RPC_FORWARD_DENY={monitor/restart}`；`MAX_PROXY_BODY_BYTES=4MiB`（http-bridge.ts 注释：relay 单帧 8MiB，base64 4/3 膨胀，取 4MiB 留余量；**大文件分片是已知后续项**）；RPC 应答 >2KB 且协商 gzip 才压；`MAX_REMOTE_RESULT_BYTES=300KB` 截断 records；事件批器防 30 帧/秒 relay 闸 |
| `packages/ac-relay-server/src/index.ts` | `maxFrameBytes: 8 MiB`、`roomDailyBytes: 1 GiB`、单 IP 并发 ≤5、全局房间 ≤10k、join 频控等；无持久化 |
| 前端移动范式（`ac-client-ui-layout` 等） | Phase①② 已落地（底部 tab、root/push、全屏 Sheet、返回键栈、safe-area、adjustResize、触摸基线、color-mix 回退）；`webui-mobile-render-perf-plan.md` 记录 P2 窗口化 / P3 rAF 合帧已由 session-render-pipeline 实施（cr-1286/1287），P1 StarAvatar 降级与 P5 首开关键路径仍未做，P4-3 虚拟滚动裁决不做 |
| 已知开放项（`remote-client-relay-plan.md` §9） | 9.1 设备页仍 `RemoteDevices.vue` 2s 轮询（后端 `remote/device-*` 事件已就绪）；9.3 Phase③ 真机验证轮待设备；9.4 设置面板未 Sheet 化；9.5 color-mix 残量（上限已降到 9）；9.6 M4 多设备审计/登录提醒/30 天不活跃提醒均未实施；9.7 服务器侧运维遗留 |

### 3.3 已有能力清单

☑ Noise XK 扫码配对 + SAS 人工比对 + 核心端确认下发 deviceId/scopes；☑ Noise KK 断线重连（房间派生、占座会合、退避重试、10 分钟上限）；☑ 哑中继零知识（无存储、统一错误码、限流限额、自签 TLS + pin 可选）；☑ Keystore 信封加密设备身份 + 生物识别门 + 丢机可吊销；☑ 回环桥同构（WebView 零改动加载同一 webui）；☑ 移动端 WebUI 栈式导航/全屏 Sheet/返回键消费链；☑ 双向 gzip、RPC 帧压缩、HTTP 在途合并、静态资源 ETag/immutable 协商、本地 dist 离线兜底；☑ 事件批器（100ms WireBatcher + LlmDeltaBatcher）；☑ `remote/resync` 重连对账信号 + `requestId` 幂等准入（cr-250）；☑ 链路断线横幅 `remote/link-state`；☑ 前台服务保活 + 网络切换主动换链 + 回前台自愈；☑ 系统通知（WebView 队列 + 壳轮询）；☑ 版本清单检查与提示（但仅跳浏览器）；☑ 单宿主远程控制，核心端多设备注册表/吊销/配对 UI。

### 3.4 结构性短板（按域归类）

1. **传输与部署形态**
   - **纯远程、无本机宿主**：手机必须连一台 PC 核心端 + relay；没有 dsh-go 那种「手机本机运行」或「SSH/局域网直连」路径。
   - **单宿主**：`PairingStore` 只有一套 `corePubkey/relayUrl/deviceId`；无法在多台电脑间切换，也无法按宿主隔离状态。
   - **强依赖 relay**：核心端不出站到 relay 即不可用；同局域网也只能走公网 relay（延迟、流量、单点）。
2. **WebView 绑定与壳↔前端契约**
   - 壳与前端靠**裸 window 全局变量 + evaluateJavascript 轮询**通信：`__agentchatBootReady`（500ms 轮询）、`document.documentElement.classList` 主题（1s 轮询）、`__agentchatNotifyQueue/__agentchatNotifyDirty`（1s 轮询）、`__agentchatBack()`（返回键同步求值）。无版本协商、无能力声明、无事件通道；旧/新版本偏差只能靠约定。
   - 前台服务持链路、通知却依赖 WebView 内的 JS 队列 + 壳 1s 轮询；WebView 被系统冻结/淘汰时通知可靠性下降，后台无谓耗电。
   - 用户可见状态/偏好（主题等）留在 WebView localStorage，origin 按端口分区；端口被占回退随机后若来不及恢复会换分区，WebView 数据清理也会丢。
3. **协议能力**
   - 只有一元 `rpc/call → rpc/result` 请求/响应与事件帧，**无逻辑流/取消/进度**；`/api/*` 与静态面全部整包 base64url 过 JSON RPC，单帧上限 4MiB（超限 413 并注明「大文件分片是已知后续项」）；无法流式下载/上传、无 Range 续传。
   - 重连对账是粗粒度单帧 `remote/resync`，具体对账逻辑散在前端（`resync-converge`、`restore-pending-flight`）；传输层没有 generation/cursor 概念，缺少 dsh-go 那种「按 seq 连续、快照补齐、revision 校验、超限 resync」的强不变量。
   - 错误模型：RPC 错误是字符串 `error`，业务错误与传输错误区分不如 `{ok:false,error}` / `DshRemoteException` 显式；大结果靠截断与 limit 钳制（工程止血）而非分页协议。
4. **更新与运维**
   - 构建默认 `UPDATE_MANIFEST_URL = http://47.110.63.135/downloads/manifest.json`，但 `network_security_config.xml` 的 `cleartextTrafficPermitted` 只放行 `127.0.0.1/localhost/192.168.1.6`——**真机生产构建的更新检查会因明文策略失败**（注释已自述 fail-closed）。`verifySha256` 已有纯函数与测试但生产路径未使用；`showUpdateBar` 仅 `ACTION_VIEW` 打开下载链接，无应用内下载、续传、校验、安装、进度。
   - 无设备审计日志、登录/新设备提醒、30 天不活跃复审（M4 开放项）。
5. **原生能力与 UI**
   - 除扫码/通知/生物锁/返回键外，缺少统一原生能力面（分享、文件选择、相机/图片、语音、剪贴板、生命周期/主题/网络事件等）；前端行无法声明式消费原生能力。
   - 低端机 WebView 渲染性能天花板实锤（`webui-mobile-render-perf-plan.md` 基线：空闲 23fps、每秒 ~10 次 52ms long task、软件光栅）；P1/P5 等仍开放；设置面板未 Sheet 化；真机验收轮待设备。
6. **移动端可维护性**
   - `MainActivity.kt` 814 行同时承担配对 UI、状态覆盖层、通知、主题、更新、生命周期；`RemoteSession.kt` 535 行承载状态机、重连、桥、保活、网络、分发；缺少独立「壳桥契约」与可测试协议库；JVM 测试覆盖 Noise/Relay/VersionCheck/LoopbackBridge，但 UI/生命周期胶水层主要靠真机。
   - 没有类似 `dsh_client` 的**独立客户端 SDK**：协议消费散在 webui 前端包与 Kotlin 桥之间，未来做原生 UI 或其他客户端需要重新拼协议层。

---

## 4. 对照与可借鉴点

| 维度 | dsh-go | AgentChat 移动端现状 | 可借鉴结论 |
|---|---|---|---|
| 客户端分层 | `DshConnection → Carrier → Rpc/Mux → Client`；纯 Dart 包，不依赖 UI；本机/SSH/Remote 同一客户端 | Kotlin 传输半边只管隧道 + 回环桥；协议消费在前端 webui 包里；无独立客户端层 | **抽出协议分层与 Carrier 抽象**，为多传输与原生 UI 打地基（R5） |
| 协议 | HTTP RPC + `/api/remote.mux` 逻辑流（open/item/end/cancel）；`$events` ready；世代；snapshot+seq+revision；6 次 resync 上限 | loopback HTTP+WS 转发既有 webui 协议；`ws/ready` 只有 protocol/connId；`remote/resync` 单帧触发前端对账；一元 RPC | 上**逻辑流 + generation + follow 快照/序号/revision 不变量**；先保兼容再演进（R5/R7） |
| 大载荷 | 1 MiB 分块判断能力、只读端点可重读、附件/文件分通道、隧道端点分类 | `/api/*` 全量 base64 JSON 单帧，4 MiB 上限 413；无 Range/进度/取消 | **分片 + Range + 流式 + 取消**，替代整包 RPC（R6） |
| 连接形态 | 本机 / SSH / DSH Remote（Relay 或 WebRTC 设计）；一主机一次连接 | 仅 Relay；单宿主 | **多宿主 + SSH/局域网直连可选**（R8）；Relay 保留兜底 |
| 状态归属 | Host 唯一事实源；客户端只投影；同步完成前限制控制；`requestId` 幂等；inbox 抽象 | 方向一致：核心端账本 + 前端对账 + `requestId` 幂等 + 占座/退避；但传输层无强不变量、对账散前端 | 保留现状方向；**把对账不变量下沉到协议层**（R7） |
| 本地持久化 | SharedPreferences 仅偏好/最后 session；列表 cache 有边界；按 Host 键隔离 | webui localStorage（端口=origin）+ PairingStore 单宿主 | **移动关键状态迁原生结构化存储/按宿主隔离**（R9）；webui 缓存仍需脱敏（R9） |
| 壳桥/插件 | 声明式 `contributions/views/invoke/stream` + `rev`/ETag/JSON Merge Patch/白名单 effect；能力协商 | `window.__agentchat*` 全局 + 三路轮询；无能力协商 | **先把壳桥协议化、事件化**（R1）；再考虑声明式原生能力面（R1/R11） |
| 后台/通知 | 原生 `DshService` 持运行时与唤醒锁；状态事实源在原生；网络回调更新 DNS | `RemoteLinkService` 持链路；通知依赖 WebView 队列 + 壳 1s 轮询 | **通知由核心端事件 + 原生链路直出**（R4）；壳桥事件化去轮询（R1） |
| 本机引擎 | Android PRoot Ubuntu+Node+DSH；事务升级；LaunchStart 并行冷启动；token 认证 | 无 | **P2 可行性 spike**（R10），不先承诺 |
| UI 形态 | Flutter 原生主 UI + 官方 Web UI 可切换，同一 session 共享 | 仅 WebUI + 原生壳；移动范式已重做 | **渐进原生 UI，不做大爆炸重写**（R11）；先客户端协议层 |
| 更新 | 增量/整包、Range 续传、SHA-256、offer 绑定、journal/reconcile | 清单检查（真机明文被拦）+ 跳浏览器；`verifySha256` 未接线 | **补齐更新闭环**（R2） |
| 分享/回放 | `.dshgo`/HTML/MD + E2E 加密托管链接（fragment key） | 无移动侧导出/分享 | 可选延伸（R12） |
| 安全 | Noise IK + 主机身份 pin fail-closed + 远端方法 allowlist | Noise XK/KK + QR pk + TLS pin + Keystore 信封 + 生物锁 + 设备吊销；RPC 全放行（用户裁决 cr-105） | 保留现有更强项；**补设备审计/提醒与高风险方法拒转评审**（S1）；不要复活已裁决退役的逐方法白名单 |
| 移动适配 | 三端原生 + 多模式外壳 | Android-only + Capacitor 6 WebView；单 App 硬约束 | 不引入额外 App；若做本机运行时也须单 APK 内 |

---

## 5. 优化建议（按优先级）

> 每条含：改什么 / 为什么 / 怎么落地 / 依赖 / 风险。优先级 P0（低风险高回报，可先做）→ P1（结构性，中期）→ P2（战略/重投入）。所有建议都是**架构参照**，不复制 dsh-go 的 AGPL 代码。

### P0-1（R1）统一移动壳桥协议，事件化三路轮询

- **改什么**
  - 新增版本化的「移动壳桥」契约（命名如 `ShellBridge`）：`handshake`（协议版本 + 能力列表 `caps`）、`native → web` 事件（`ready`/`theme`/`link-state`/`lifecycle`/`back`/`notify`/`network`）、`web → native` 调用（`notify`/`setStatusBar`/`requestUnlock`/`openScanner`/`share`/`pickFile`/`update`），统一 JSON 信封 `{v, id, type, data}`。
  - 用桥事件替换 MainActivity 的三路定时器：webui `main.ts` 装配完成后主动 `bridge.ready()`；主题切换由 `ThemeCore` 主动上报；通知由 `notifyBridge` 直接 `bridge.notify(payload)`；返回键保留同步查询或改为桥调用 + 超时兜底。轮询降级为「桥不可用时 / 崩溃自愈」的 10s 兜底。
  - 顺手把 `RemoteDevices.vue` 的 2s 轮询改为消费 `remote/device-*` 事件，保留 10s 低频兜底（对应总文档 §9.1）。
- **为什么**
  - 三路高频轮询每次调 `evaluateJavascript`，在低端 WebView 上争抢主线程、增加耗电；主题轮询还存在 ≤1 周期「先亮后暗」闪烁；壳桥无契约导致壳/前端只能同时升级，无法灰度。
  - dsh-go 的插件桥与原生通道都是**能力协商 + 事件流**，而不是轮询 DOM/全局变量；AgentChat 前端行本身就是插件化，缺的是一条正式的「壳能力插槽」。
- **怎么落地**
  1. 新增 Kotlin `ShellBridge`（可作为 Capacitor 插件，或 `WebView.addJavascriptInterface` + `evaluateJavascript` 推送；需评估 Capacitor `notifyListeners` 复用）。契约文档住 `docs/design/platform/`，测试住 `mobile/transport`（JVM 可测的信封/能力协商）。
  2. 前端新增 `ac-client-ui-mobile-shell`（或先落 `ac-client-ui-layout`/`ac-client-ui-conversation` 的小模块）：能力探测（`window.AgentChatShell` 或 Capacitor Plugin 存在才用），保留旧全局变量写路径作为兼容。
  3. `apps/ui/client/main.ts` 装配尾调用 `ready`；`ThemeCore` 切换处上报；`notifyBridge.ts` 优先桥调用、失败回落队列；`historyFlag.ts` 保持兼容。
  4. `RemoteDevices.vue` 监听 `remote/device-*`（`ac-wire-format/src/bridge-events.ts` 已有四事件），降频轮询。
- **依赖**：`MainActivity.kt`、`RemoteLinkService`、`apps/ui/client/main.ts`、`ThemeCore`（前端主题）、`notifyBridge.ts`、`historyFlag.ts`、`RemoteDevices.vue`、`ac-wire-format` 事件目录。
- **风险**：WebView 重载/壳升级前后版本偏差 → 能力协商 + 旧路径兜底；evaluateJavascript 在页面销毁期不回调 → 超时；不要把桥做成第二套状态源（链路状态仍以 `SessionState` 为唯一源）。

### P0-2（R2）修复并补齐版本更新链路

- **改什么**
  1. **先修现网失效**：默认 `UPDATE_MANIFEST_URL` 是 `http://47.110.63.135/downloads/manifest.json`，而 `network_security_config.xml` 仅放行 loopback/`192.168.1.6` 明文 → 真机 `checkForUpdate()` 必然失败（只记日志）。要么清单迁 HTTPS（或使用 `https://raw.githubusercontent.com/...` 等可信 HTTPS 源），要么在清单源与下载面之间采用「HTTPS 信任锚 + 下载面 HTTP」方案并显式配置放行；同时确保 manifest 字段含 `versionCode/sha256/size`。
  2. **应用内更新**：OkHttp 下载到 `filesDir/updates/<version>.apk.part`，`Range` 续传、进度通知、完成后按 manifest `sha256 + size` 校验（复用 `VersionCheck.kt` 的 `verifySha256`），再用 FileProvider + `PackageInstaller`/`ACTION_VIEW` 拉起安装（需 `REQUEST_INSTALL_PACKAGES`）；把「version + 文件名 + sha256」绑成一次 offer，失败回退整包重下。
  3. 后续可选增量（bsdiff/patch）与镜像回退。
- **为什么**
  - 当前移动端更新实际上断链（明文策略拦截 + 跳浏览器无校验）；dsh-go 的更新流程已经证明「清单校验、续传、offer 绑定、状态持久化」是移动端必备运维面，且 AgentChat 已有下载面 quota gate + manifest 生成脚本，缺的只是客户端闭环。
- **怎么落地**
  - 改 `mobile/app/android/app/build.gradle` 默认 manifest URL 为 HTTPS（或 `-PupdateManifestUrl` 注入）；更新 `network_security_config.xml` 与文档。
  - 新增 `AppUpdater.kt`（状态机：idle/checking/downloading/verifying/installing/error），与 `VersionCheck.kt` 拆分纯逻辑/I/O；`MainActivity` 顶部条改为进度/操作面板；通知 channel 复用「消息提醒」之外的独立更新 channel。
  - 服务端 `packages/ac-relay-server`/`scripts/gen-manifest.mjs` 已生成 `sha256/size/versionCode` 则直接消费；没有则补齐。
- **依赖**：`VersionCheck.kt`、`MainActivity.kt`、`AndroidManifest.xml`（`REQUEST_INSTALL_PACKAGES`）、`network_security_config.xml`、下载面 manifest 生成脚本、FileProvider 配置。
- **风险**：Android 安装权限需用户授权（`Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES` 引导）；系统仍会校验 APK 签名（debug 签名包不能覆盖 release 包，需保证分发签名稳定）；HTTP 下载面须与可信 HTTPS 清单哈希绑定；存储空间与断点续传的并发写。

### P0-3（R4）通知链路原生直通（降低对 WebView 存活的依赖）

- **改什么**
  - 阶段 A（可随 R1 一起做）：WebView 前台/可见期由 `notifyBridge` 通过壳桥直接推送通知请求，去掉 1s 轮询。
  - 阶段 B（核心端 + 原生）：核心端 `ac-remote-link` 在关键触发点（Agent 私信、直答 run 收束、交互卡开启等）向在线设备下发轻量 `remote/notify` 帧（`{title, body, tag, conversationId, kind}`）；`RemoteSession.dispatch()` 识别 `remote/notify` 直接交 `MainActivity`/通知模块发系统通知；WebUI 侧保留应用内提示与「是否已在前台/当前会话」判定，或由核心端仅对非活跃会话下发。
  - 设置项：通知总开关、锁屏隐藏内容（脱敏）、按会话静音；同 tag 去重（复用现有 tag 策略）。
- **为什么**
  - 现状通知依赖「WebView 内 JS 收到事件写 `__agentchatNotifyQueue` → 壳 1s 轮询」；WebView 后台被节流/进程被回收时链路虽在原生侧存活，但通知链路可能失效；且 1s 轮询浪费电。dsh-go 把状态/通知的可靠面放在原生层，WebView/Flutter 只是渲染。
- **怎么落地**
  - `RemoteSession.dispatch()` 增加 `remote/notify` 分支（像 `remote/paired` 一样在原生消费，不转发 WebView）；抽出 `NotificationPresenter.kt` 给 `MainActivity` 与 `RemoteLinkService` 共用；核心端在 `ac-remote-link/service.ts` 的 `broadcastEvent` / 个别业务触发点发射新事件（注意 `REMOTE_DOWNLINK_EVENTS` 白名单与 `read` 档过滤、事件批器保序）；避免与 WebView 通知重复——原生发通知后通过桥告诉 WebView 已送达，或核心端只发 `remote/notify` 一种路径。
- **依赖**：`ac-remote-link/src/service.ts`、`ac-wire-format/src/bridge-events.ts`、`RemoteSession.kt`、`MainActivity.kt`、`notifyBridge.ts`。
- **风险**：双路径重复通知；事件目录扩展后的安全/隐私（锁屏明文）；relay 帧频控（`WireBatcher` 已 100ms 合批，通知帧应原生直发保时延）；Android 13 通知权限与厂商后台限制。

### P0-4（R3）移动端开放项收尾（小步快跑）

- **改什么**
  - 对应 `remote-client-relay-plan.md` §9：9.1 设备页事件驱动（可并入 R1）；9.4 `SettingsPanel` 窄屏 Sheet 化（按真机反馈）；9.5 color-mix 棘轮继续下调；9.3 真机验证清单执行（键盘/tab/Sheet/返回键逐层退出/后台保活 5 分钟/relay 无 1006 风暴）。
  - 顺手清理重复文档事实：`docs/design/archive/platform/` 已被总文档吸收的旧描述不再引用。
- **为什么**：成本低，且真机验证能提前暴露壳桥/通知改动的问题。
- **依赖**：`packages/ac-client-ui-remote`、`apps/ui`、`mobile/` 真机。
- **风险**：低。

---

### P1-1（R5）抽出协议分层（Connection / Carrier / Rpc / Mux / Client）与逻辑流

- **改什么**
  - 把「WebView ↔ loopback bridge ↔ relay ↔ core」这条链路中散落的协议逻辑整理成**纯库、可单测、与 UI 无关**的分层：
    - `Carrier`：本机回环（WebView/原生）、Relay 隧道（未来 SSH/LAN 同接口）；`call(endpoint, args)` + `openLink()`。
    - `Rpc`：一元请求/响应，显式区分业务错误与传输错误（可升级为 `{ok, value | error:{code,message}}` 信封）。
    - `Mux`：一条 WS 上多逻辑流（`open/item/end/cancel` + `streamId`），`$events` 首帧 `ready`，连接世代（generation）与超时重连。
    - `Client`：会话 watch/follow（snapshot + cursor + seq + revision）、请求幂等、能力协商。
  - 先兼容旧帧：`ws/ready` 增加 `protocolVersion`/`caps`；新 mux 帧与旧 `rpc/call`/`rpc/result` 可协商共存；旧核心端 → 回落现有路径。
- **为什么**
  - 现状协议消费散在前端各包（`ac-client-ui-conversation/chat-core.ts` 等）+ Kotlin 桥；没有独立 SDK，无法支持原生 UI、CLI/其他客户端、多传输；也不利于把可靠性不变量写成测试。dsh-go 的 `dsh_client` 是纯 Dart 包并复用三种传输，是最值得抄的骨架（只抄结构）。
- **怎么落地**
  1. 纯 TS 包（建议名 `ac-wire-mux` 或 `ac-client-protocol`；遵守「协议实现/重算法住纯库包」的机制归位）：定义帧类型、generation、流状态机、backoff/reconnect、错误分类、能力协商；写单测与故障注入（断线/重复帧/乱序/旧世代帧）。
  2. Kotlin 侧在 `mobile/transport` 实现同样的 mux 帧处理（或仅做透传：mux 由前端/原生哪侧终结需先定；若 WebView 直连 WS，则 Kotlin 桥只透传逻辑流帧即可）。
  3. `ac-remote-link` 与 `LoopbackBridge` 增加逻辑流路由；保留现有 `rpc/call`、`http/read|write|static` 兼容层。
- **依赖**：`mobile/transport`（LoopbackBridge/RelayClient/RemoteSession）、`packages/ac-remote-link`、`packages/ac-wire-format`、前端 `chat-core`/`feed-core`、`apps/ui`。
- **风险**：协议升级兼容（旧 APK/旧核心端混跑）；TS/Kotlin 双实现漂移（需共享测试向量 + 跨端测试）；改动面横跨核心端与移动端，需版本协商与灰度。

### P1-2（R6）大载荷分片 / Range / 流式 / 取消

- **改什么**
  - 在 R5 的逻辑流基础上，为 `/api/*` 与文件资源提供 `http/stream`（GET/POST）：按 ≤256 KiB–1 MiB 分块传输（尽量避免 base64，或在现有 relay JSON 帧约束下用 base64url 分块 + 序号），支持 `Range`/断点续传、上传进度事件、取消流、超时重试；保持旧 `http/*` 接口给旧壳。
  - 针对移动端常见大头：会话历史分页（已有 limit/截断，改协议化分页）、附件/图片上传下载、静态 chunk 首次拉取。
- **为什么**
  - `http-bridge.ts` 明确 4 MiB 上限（超限 413）且注释「大文件分片是已知后续项」；整包 base64 在移动网络下浪费带宽与内存，还会因 relay 8 MiB 帧上限撞线；dsh-go 的做法是端点分类 + 分块能力协商 + 只读可重读/结果未知不重放，可直接对照。
- **怎么落地**
  - `ac-remote-link/http-bridge.ts` 增加流式/分块分支；`LoopbackBridge.kt` 的 `proxyToSelf` 改为流式转发（Ktor CIO 支持流）；`ac-relay-server` 保持哑转发；前端 fetch/upload 调用层适配分块与进度 UI。
- **依赖**：R5（或可先用临时 `http/chunk` RPC 做分期）、`http-bridge.ts`、`LoopbackBridge.kt`、`ac-relay-server` 限额、前端上传/预览组件。
- **风险**：低端机内存与 base64 编解码峰值；分块乱序/重传/取消的流状态机复杂度；relay 单房间日流量 1 GiB 限额与流量成本；需要端到端幂等（重复分块不重复落地）。

### P1-3（R7）Follow / resync 协议升级

- **改什么**
  - 把「重连后前端自己拉历史对账」升级为协议级不变量：
    - `ws/ready` 带 connection/generation 号；
    - 核心端在设备上线/重握手后发送结构化 `remote/sync`（或 watch 首帧快照）：包含会话游标/最新 seq、未决交互列表、运行态；
    - 事件帧带 seq/cursor；客户端丢弃旧 generation 帧、按 seq 严格递增应用；缺口用历史分页补齐；assistant 流式批帧带 revision，跳号触发 resync；
    - 连续 resync 次数上限（dsh-go 为 6）与 grace window 撤回过期 pending 请求。
  - 保留现有 `remote/resync` 作为过渡触发。
- **为什么**
  - 现状 `remote/resync` 无载荷，对账靠前端 `resync-converge` 与 `restore-pending-flight` 自行拼；弱网/后台切换/多设备同时操作时，丢帧、重复审批、状态错位只能靠补丁；dsh-go 的 snapshot/seq/revision 语义在长会话与多端场景更稳。
- **怎么落地**
  - `ac-remote-link/src/service.ts` 的 `sendResync` 扩展载荷或新增 `remote/sync`；`ac-wire-format` 事件帧补充 seq 包装；前端 `chat-core.ts`/`feed-core.ts` 接入优先级与去重；`ac-session` 提供历史分页 RPC（已有 `session/history`）。
- **依赖**：`ac-remote-link`、`ac-wire-format`、`ac-session`/`ac-web-api`、`ac-client-ui-conversation`、`ac-client-ui-layout`。
- **风险**：与现有前端对账双轨期出现重复/漏帧；事件帧加字段需兼容旧前端；大历史补齐的流量（已有 lite view 与 limit 可复用）。

### P1-4（R8）多宿主 + 可选传输（SSH / 局域网直连）

- **改什么**
  - **多宿主**：`PairingStore` → `HostRegistry`（每宿主一条：hostId、指纹、relayUrl、tlsPin、deviceId、scopes、bridgePort、显示名、最后活跃），当前活动 hostId 持久化；按宿主隔离会话选中、主题/缓存（localStorage 分区或路径前缀）、通知 tag；配对面板/设备页加宿主列表与切换。
  - **SSH 传输（可选）**：集成 Android SSH 客户端（如 Apache MINA sshd / sshj，注意依赖体积与许可证），验证 Host Key 指纹后 `direct-tcpip` 转发到核心端 `127.0.0.1:<web-server port>`，本机 loopback 临时端口交给现有 LoopbackBridge；分「Managed（拉起/复用远端 `dsh web`）」与「Attach only（用户给端口/token）」。
  - **局域网直连（可选、需评审安全模型）**：核心端在用户显式开启时提供 LAN 端点（或二维码带 LAN 地址），手机 Noise KK over TLS/TCP 直连；不替代 relay，只是降低延迟/省流量。注意与现行「核心端默认不监听 LAN」的信任边界冲突，必须默认关闭 + 显式授权 + Noise 双向认证 + 设备可吊销。
- **为什么**
  - 单宿主/单 relay 限制了真实使用：家里/公司两台电脑、无 relay 部署、同网段高延迟等；dsh-go 用统一 carrier 支持多宿主与 SSH/Remote 双栈，证明协议层复用可行。
- **怎么落地**
  - 先做多宿主（不引入新传输）：`RemoteSession` 多实例管理器（`HostManager`），`SessionHolder` 改为当前 host 视图；`RemoteLinkService` 管多链路或按需切换；`PairingStore` 迁移旧单条数据。
  - SSH 先做只读/聊天基础 RPC 的 spike（一条本地转发 + WebView 加载 loopback），不先承诺全功能；评估依赖大小与维护性。
- **依赖**：`PairingStore`、`RemoteSession`、`RemoteLinkService`、`LoopbackBridge`、`ac-remote-link`（配对 QR 字段/多设备注册）、`ac-client-ui-remote`、webui 状态键。
- **风险**：多链路并发与房间席位（relay 每房两方）、状态分区（localStorage origin 按端口需规划）、SSH 库体积/许可/算法支持、LAN 监听改变安全边界、NAT/防火墙；不建议与 R5/R6 同时上，避免面过大。

### P1-5（R9）移动端状态持久化与离线体验

- **改什么**
  - 把移动关键状态从 WebView localStorage 迁到原生结构化存储（或做启动/关闭时备份恢复）：当前宿主、最近会话 ID、主题、通知偏好、桥端口；按宿主 key 隔离；敏感内容（会话正文、token）不落 WebView 明文缓存。
  - 新增受限的会话列表本地缓存（只存标题/更新时间/未读数等展示字段，脱敏，不含 cwd/inbox/权限；断连时展示并标注离线）。
  - 深链/通知点击直达会话（`agentchat://conversation/<id>` 或壳桥参数）。
- **为什么**
  - 现状 localStorage 按 `http://127.0.0.1:<port>` 分区，端口回退会换分区；WebView 数据清理/系统回收会丢；dsh-go 的原则是「会话正文不本地权威保存，只存偏好与受限列表缓存，并按 Host 键隔离」。
- **依赖**：`MainActivity`、`PairingStore`/新 HostRegistry、`ThemeCore`、`ac-client-ui-conversation` 会话状态、bridge port 策略。
- **风险**：迁移旧 localStorage 的兼容；隐私（缓存脱敏、锁屏通知内容）；多宿主切换时的状态错配。

### P1-6（S1）远程设备治理与安全加固

- **改什么**
  - 设备审计日志（`meta/remote/audit` 或结构化日志）：deviceId、方法类别、时间、结果/大小；注意不记录内容与密钥。
  - 新设备配对/异常登录提醒：`remote/device-paired`、连接建立事件推送到桌面/手机通知；30 天未活跃提醒（M4 开放项）。
  - 复核 `RPC_FORWARD_DENY`：把「配置/装卸插件/系统关机」等高风险方法纳入拒转或要求二次确认（不要复活 cr-105 已退役的逐方法 scopes 白名单；可提供**可选**的只读会话模式开关）。
  - 核心端 Host 身份密钥轮换/更换流程（换 PC 重配时的 UI 引导）；设备页显示设备公钥指纹。
  - 可选：Keystore 密钥用户认证绑定（`setUserAuthenticationRequired(true)`）用于身份解密——需权衡后台重连与生物锁 UX，先评审。
- **为什么**
  - 手机丢失/设备被夺的爆炸半径治理目前只有吊销与生物锁；dsh-go 的远端方法 allowlist + 身份 pin fail-closed 提供了对照；AgentChat 的远程 RPC 几乎全放行（用户裁决），补审计与可观测风险较低、收益直接。
- **依赖**：`ac-remote-link`（device-registry/service/events/index）、`ac-client-ui-remote`、`mobile` 通知/生物锁。
- **风险**：审计文件体量与隐私；通知重复/打扰；改变既有权限裁决前需用户确认（不要擅自收紧）。

### P2-1（R10）Android 本机运行时可行性 spike（「口袋 AgentChat」）

- **改什么**：探索单 APK 内打包 Node 22 arm64 + 最小 rootfs（PRoot 或 Node 嵌入式方案），在本机启动 AgentChat host/shell + webui，WebView 走本地回环；原生层做运行时安装/启动/停止/升级与状态镜像；提供「本机/远程」模式选择（默认仍远程）。
- **为什么**：dsh-go 已证明 PRoot Ubuntu+Node 在 Android 免 root 可跑，且「手机本机运行」对隐私、离线、低延迟价值明显。AgentChat 是 Node 22 + cordis 多进程（host/shell），理论上可移植，但工程量与风险远大于前面各项。
- **怎么落地（先 spike，定门槛再立项）**
  1. 验证 Node 22 arm64 在 PRoot 下启动并跑通 `apps/host` + `apps/shell`（先禁用非必要行、固定数据根 `files/`）；记录启动耗时/内存/发热。
  2. 验证两种进程模型：PRoot 用户态（dsh-go 路径）vs 嵌入式 Node（NodeMobile/N-API，若可行）；验证 `activation.lock`、`child_process`、`fs`、`bash` 工具在 Android 沙箱内的行为。
  3. 打包与升级：运行时压缩包 + manifest + 事务替换（参考 dsh-go 的分层升级/保留用户数据）；APK 体积与 ABI 分 flavor。
  4. 安全：本机 web-server 仅绑 127.0.0.1，token 鉴权；沙箱/审批沿用现有体系；工具在 PRoot 内的权限边界需独立评审。
- **依赖**：打包脚本、Node 运行时/PRoot（注意 PRoot GPL 等许可与体积）、`apps/host`/`apps/shell` 平台兼容性、数据根与进程监督、移动壳平台通道。
- **风险**：APK 体积可能数百 MB；PRoot 性能与 Android 新版本 seccomp/加载器兼容（dsh-go 需 Direct/tawcroot 回退与 Safe Mode）；续航/发热；工具执行安全；双进程模型在移动端被系统回收；维护成本高。**结论前只做 spike，不做产品承诺。**

### P2-2（R11）渐进式原生 UI / 双 UI 模式

- **改什么**：在 R5 的客户端协议层就绪后，用原生（Android-only 倾向 Compose；跨端规划则 Flutter）逐步承接少数高价值界面：配对/连接状态、会话列表、通知/审批、输入框/语音；与 WebUI 通过 sessionId 同步（类似 `dsh_web_state.js` 只同步选中会话，不复制数据）；WebUI 保留为完整兜底。
- **为什么**：低端机 WebView 渲染性能已实测受限（23fps 基线、长任务），原生能拿到手势/键盘/语音/分享/文件等系统体验；dsh-go 「原生 UI + 官方 Web UI 同一会话切换」证明不必二选一。但 AgentChat WebUI 功能面很大，整体重写不现实。
- **怎么落地**：先做 R5 纯客户端层；选 1–2 个页面做试点（如配对/连接页与会话列表）；用特性开关灰度；度量口径复用 `webui-mobile-render-perf-plan.md` 的 CDP 探针。
- **依赖**：R5 协议层、`apps/ui` 共享状态/主题令牌、Android 工程。
- **风险**：两套 UI 维护与功能漂移；团队技术栈（Vue/TS vs Kotlin/Compose）切换成本；用户预期。**在 R5 之前不建议启动。**

### P2-3（R12）分享/回放等延伸能力

- **改什么**：会话导出/分享（Markdown/HTML/离线包）、E2E 加密托管回放链接（AES-256-GCM，key 放 URL fragment，主机只见密文）、系统分享面板（通过 R1 壳桥调用原生）。
- **为什么**：dsh-go 的 `.dshgo` / 加密回放链接是移动端「社交型 Agent」的自然能力，AgentChat 定位 Agent 社区，未来有分享需求；且实现可复用现有会话账本/回放。
- **依赖**：会话导出 RPC（核心端）、`ac-client-ui-conversation`、壳桥/原生分享、可能的托管 Worker。
- **风险**：隐私泄露（分享前预览、脱敏、撤销）；服务端存储合规；优先级低于基础链路。

---

## 6. 不建议照搬的部分

| dsh-go 做法 | 为什么不建议直接搬到 AgentChat |
|---|---|
| Flutter 重写整个移动前端 | AgentChat WebUI 功能面大、行插件体系深，已有移动范式与桌面同源红利；整体重写成本高、双轨漂移风险大。先抽协议层，再选少数界面原生化（R11） |
| companion / 酒馆 / 桌宠 / 鲸岛 / 手机操控 | 产品方向不同（AgentChat 是 Agent 社区 + 桌面宿主），这些是 dsh-go 的差异化产品壳，不是移动端基础架构 |
| DSH Remote 的「远端方法 allowlist」 | AgentChat 已由用户裁决 cr-105 退役逐方法 scopes 白名单（「配对是本人扫码建立的信任」），不要以借鉴为名复活；只做高风险方法拒转（现有 `RPC_FORWARD_DENY`）与**可选**只读模式 |
| 一上来做 WebRTC/TURN/多传输 | 先有 R5/R6 的协议与流式能力，再谈传输多样性；否则复杂度爆炸且收益有限 |
| 本机 PRoot 运行时作为近期目标 | 体积/性能/兼容/安全风险都大，先 spike 验证再决策（R10） |
| 复制代码/素材/名称 | dsh-go 主体 AGPL-3.0、品牌素材不在授权内；只借鉴公开架构思路，不复制实现 |

---

## 7. 推进路径与验证口径

### 7.1 建议排期（按依赖关系）

| 阶段 | 内容 | 说明 |
|---|---|---|
| 第 1 批（P0） | R1 壳桥事件化 + R2 更新链路 + R3 收尾 + R4 通知（阶段 A，阶段 B 可视核心端排期） | 低风险、可在 2–4 周内分批交付；先清掉「明文拦截更新」与高频轮询 |
| 第 2 批（P1 协议） | R5 协议分层/逻辑流 → R6 大载荷分片/Range/流式 → R7 follow/resync 不变量 | R5 是后续所有结构项的地基；先兼容旧帧、灰度协商 |
| 第 3 批（P1 扩展） | R8 多宿主 → SSH/局域网直连 → R9 状态持久化 → S1 治理 | 多宿主先于新传输；安全裁决先行 |
| 第 4 批（P2 探索） | R10 本机运行时 spike；R11 原生 UI 试点；R12 分享 | 先写 spike 报告/门槛，不直接进产品 |

### 7.2 验证口径

- **移动壳/前端改动**：JVM 单测（`mobile/transport` 可测模块）+ `gradlew compileDebugKotlin`/`assembleDebug`；前端改 `ac-client-ui-*`/`apps/ui` 按仓库验证阶梯跑 `pnpm typecheck`、`pnpm test:unit`、`pnpm webui:typecheck`、`pnpm --filter ac-ui-app build:channel` 与 `pnpm webui:build` **成对构建**（见技能文档：共享说明符模块改动尤其注意），真机 `chrome://inspect` 复测。
- **协议/核心端改动**（`ac-remote-link`、`ac-wire-format`、`ac-relay-server`）：`pnpm test` 全量 + 定向 vitest；新增故障注入用例（断线/重复/乱序/旧世代帧/分块重传）；本地全链路复现沿用总文档附录 C.1（本地 relay + loopback host/client 双件套）。
- **性能与耗电**：复用 `webui-mobile-render-perf-plan.md` 的 CDP 探针口径（rAF 直方图/long task/CPU profile），并统计壳 `evaluateJavascript` 调用次数（R1 前后对比，目标：空闲期从 ~3 次/秒降到事件驱动近零）。
- **更新链路**：真机验证清单——HTTPS 清单可达、manifest 字段完整、Range 续传、sha256 不匹配丢弃、安装权限引导、签名覆盖安装成功。
- **文档纪律**：本报告是只读调研产出，未改业务代码、未登记 CR、未提交；落实建议时按仓库 CR 制度逐项登记并按改动面执行验证阶梯。

---

### 附：外部来源链接汇总

1. dsh-go 仓库（主）：https://github.com/ccch1mneyyy/dsh-go
2. dsh-go README（英文）：https://github.com/ccch1mneyyy/dsh-Go/blob/main/README.md
3. dsh-go 架构文档：https://github.com/ccch1mneyyy/dsh-Go/blob/main/docs/architecture.md
4. DeepWiki 索引：https://deepwiki.com/ccch1mneyyy/dsh-Go
5. DeepSeek Harness（官方引擎，README 致谢）：https://github.com/deepseek-ai/deepseek-harness
6. ds-harness-remote（dsh-go 兼容的远程协议项目）：https://github.com/liguobao/ds-harness-remote
7. 同名但不同物：JopenChen/dsh-go（纯 Go 进程内 Agent 实现）：https://github.com/JopenChen/dsh-go
8. 第三方介绍（交叉印证）：https://developer.aliyun.com/article/1783451
9. AgentChat 本仓事实源：`docs/design/platform/remote-client-relay-plan.md`、`docs/design/webui/webui-mobile-render-perf-plan.md`、`docs/design/archive/platform/mobile-ui-paradigm-plan.md`、`mobile/**`、`packages/ac-remote-link/**`、`packages/ac-relay-server/**`、`packages/ac-client-ui-remote/**`、`apps/ui/client/main.ts`。
