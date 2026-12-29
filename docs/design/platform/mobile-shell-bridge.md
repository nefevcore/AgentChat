# 移动壳桥契约（mobile shell bridge）

> 性质：域深设计——Android 壳（MainActivity）与 WebView 前端之间的版本化 ShellBridge 契约、协议分层、通知直通、更新链路与多宿主原生状态
> 状态：现行 · cr-2146～cr-2161 2026-12-29
> 读者：维护 `mobile/`、`apps/ui`、`ac-client-ui-layout`、`ac-remote-link`、`ac-wire-mux` 与调试真机壳桥/通知/更新/协议的开发者

## 一、设计目标

把「壳 ↔ 前端」从**裸 window 全局 + 三路高频 evaluateJavascript 轮询**（ready 500ms / theme 1s / notify 1s）升级为**版本化、事件化、可协商**的单一契约；同时把通知链路下沉到原生直出、把更新链路补成 HTTPS 清单 + 应用内下载校验安装闭环。不改变「WebView 加载同一份 webui dist」的路线（不做 Flutter 重写，不复制第三方 AGPL 代码）。

## 二、ShellBridge 契约（v1，cr-2146）

### 2.1 统一信封

```json
{ "v": 1, "id": "web-1", "type": "shell/notify", "data": { "title": "…", "body": "…", "tag": "…" } }
```

- 同构实现：Kotlin 纯协议 `mobile/transport/src/main/kotlin/agentchat/noise/ShellBridge.kt`；TS 纯协议 `packages/ac-wire-format/src/shell-bridge.ts`。
- 浏览器侧单例运行时：`packages/ac-client-ui-layout/client/shellBridge.ts`（经 `ac-client-ui-layout/client/api` 共享面暴露；宿 host main bundle 单实例）。
- 壳侧胶水：`mobile/transport/src/main/kotlin/agentchat/noise/android/ShellBridgeHost.kt`（`addJavascriptInterface` 暴露 `window.AgentChatShell.post(raw)`，同步返回应答信封；native→web 经 `evaluateJavascript` 调 `window.__agentchatShellReceive(env)`）。

### 2.2 握手与能力协商

| 方向 | type | data | 语义 |
|---|---|---|---|
| web → native | `shell/handshake` | `{ versions: [1], caps: [...] }` | 协商共同版本（交集最大）；无交集回 `shell/error` |
| native → web | `shell/ack` | `{ version, caps, platform, appVersion, versionCode }` | 握手应答 / 调用回执（`{ok:true}`） |
| either | `shell/error` | `{ code, message }` | `bad-request` / `unsupported-version` / `unknown-type` |

### 2.3 web → native 调用（白名单）

| type | 触发点 | 替代的旧路径 |
|---|---|---|
| `shell/ready` | `apps/ui/client/main.ts` 装配尾 `shellBridgeReady()` | 500ms 轮询 `__agentchatBootReady`（现 10s 兜底） |
| `shell/theme` | `ThemeCore` 的 `theme-changed` 事件被 `shellBridge` 监听 → `shellBridgeTheme(dark)` | 1s 轮询 `html.dark`（现 10s 兜底） |
| `shell/notify` | `notifyBridge.notifyUser`（未授权 Web Notification 时） | 1s 轮询 `__agentchatNotifyQueue`（现 10s 兜底） |
| `shell/open-update` | 预留（更新入口） | — |
| `shell/handshake` | 模块装载 / 首次调用 | — |

### 2.4 native → web 事件（白名单）

`shell/event` 的 `data.event` ∈ `ready` / `theme` / `link-state` / `lifecycle` / `back` / `notify` / `network`；`data.payload` 携带载荷。

当前推送点：`ready`（就绪）、`link-state`（`RemoteSession.state` 投影 online/reconnecting）、`lifecycle`（onStart/onStop foreground/background）。返回键仍保留同步 `__agentchatBack()` 查询（600ms 超时兜底，不做异步往返）。

### 2.5 兼容与降级

- 旧全局 `__agentchatBootReady` / `__agentchatNotifyQueue` / `__agentchatBack` 保留：旧壳/旧前端混跑可用，壳侧轮询已降频为 10s 崩溃自愈兜底。
- 桥缺席（桌面浏览器 / 旧 APK）：`shellBridge*` 出口返回 `false`，调用方走原降级路径，不抛错。

## 三、通知原生直通（cr-2148）

| 路径 | 触发 | 出口 |
|---|---|---|
| 壳桥 `shell/notify` | WebView 存活期（`notifyBridge.notifyUser`） | `NotificationPresenter.show` |
| 核心端 `remote/notify` 帧 | `ac-remote-link` 监听 `post-office/frame-projected`（私信 / run 收束）与 `durable-interaction/opened` | `RemoteSession.dispatch` 原生消费 → `NotificationPresenter.show`（不转 WebView，不依赖 WebView 存活） |
| 旧队列 10s 兜底 | 旧壳兼容 | `NotificationPresenter.show` |

- `remote/notify` 载荷：`{ title, body, tag, conversationId?, kind: message|run-settled|interaction }`；只发 `read` 档在线设备，不经 WireBatcher 批窗。
- 去重：`NotificationPresenter` 同 `tag` 10 分钟窗口去重（两路径同 tag = 前端 dialogId 同构：`pair:agent|user` / `single:<uuid>`）。
- 噪音过滤：群 `g-*`、自会话 `a~a`、Agent⇄Agent 对桶不下发通知。

## 四、更新链路（cr-2147）

| 环节 | 实现 |
|---|---|
| 清单信任锚 | `BuildConfig.UPDATE_MANIFEST_URL` 默认 HTTPS（`-PupdateManifestUrl` 可覆盖）；`isTrustedManifestUrl` 拒绝非 loopback 的 http 并显式提示 |
| 下载面 | `network_security_config.xml` 仅显式放行 `47.110.63.135` 明文域（HTTPS 清单 sha256 锁定字节，MITM 换包过不了校验） |
| 应用内下载 | `AppUpdater.download`：`filesDir/updates/<versionCode>-<version>.apk.part`；HTTP Range 续传（206 追加 / 200 覆盖 / 416 丢弃重来）/ 进度回调 / 取消 |
| 校验 | `verifySha256(InputStream, expected)` 流式接线；失败删 `.part` 防污染，可重试；最终文件命中校验则幂等复用 |
| 安装 | `AppUpdateInstaller`：`REQUEST_INSTALL_PACKAGES` 未授权引导设置页；FileProvider `updates/` + `ACTION_VIEW(application/vnd.android.package-archive)` |
| UI | 顶部提示条状态机：可下载 → 下载中 % → 校验通过点击安装 → 失败显示原因可重试（不再只 `ACTION_VIEW` 跳浏览器） |

## 五、与代码的映射点

| 关注点 | 文件 |
|---|---|
| 壳桥纯协议（Kotlin） | `mobile/transport/src/main/kotlin/agentchat/noise/ShellBridge.kt` |
| 壳桥 Android 宿主 | `mobile/transport/src/main/kotlin/agentchat/noise/android/ShellBridgeHost.kt` |
| 壳桥浏览器运行时 | `packages/ac-client-ui-layout/client/shellBridge.ts`（导出经 `client/api.ts`） |
| 壳桥纯协议（TS） | `packages/ac-wire-format/src/shell-bridge.ts` |
| 主装配 ready 上报 | `apps/ui/client/main.ts` |
| 通知发口 | `packages/ac-client-ui-conversation/client/notifyBridge.ts` |
| 通知核心端下发 | `packages/ac-remote-link/src/{notify.ts,service.ts,index.ts}` |
| 通知原生直出 | `mobile/transport/src/main/kotlin/agentchat/noise/android/{NotificationPresenter.kt,RemoteSession.kt,RemoteLinkService.kt}` |
| 更新下载/校验 | `mobile/transport/src/main/kotlin/agentchat/noise/{VersionCheck.kt,UpdateCore.kt}`、`android/AppUpdateInstaller.kt`、`MainActivity.kt` |
| 设备页事件驱动 | `packages/ac-client-ui-remote/client/RemoteDevices.vue` |

## 六、验证口径

- Kotlin JVM：`gradlew -p mobile/transport test`（ShellBridgeTest / UpdateCoreTest：Range 续传、sha256 失败清残片、幂等复用；WireMuxTest；HostRegistryStateTest）。
- Android 编译：`gradlew -p mobile/app/android compileDebugKotlin`。
- 前端：`pnpm typecheck`、`pnpm webui:typecheck`、定向 vitest（shell-bridge / notify-bridge / remote-link notify / follow-guard / ac-wire-mux / stream-bridge）；改动通道包时成对跑 `pnpm --filter ac-ui-app build:channel` 与 `pnpm webui:build`。
- 宿主侧核心端改动（ac-remote-link / ac-host-webui）经 `restart_host` 生效；真机验收项（键盘/Sheet/返回键/后台保活/通知直推/更新安装）见 `remote-client-relay-plan.md` §9.3——首轮 2026-12-29 已跑（实录 `mobile-realdevice-verify-2026-12-29.md`，探针 `sandbox/wv-cdp.mjs` 可按 perf-plan §五口径复测）。相机依赖 CameraX ≥ 1.4（16KB 页对齐，cr-2190）；APK 内 .so 的 zip 16KB 对齐仍待 AGP ≥ 8.5.1。

## 七、P1 协议与状态能力（cr-2151～cr-2156）

| 项 | 落点 | 现状 |
|---|---|---|
| R7 follow/resync 不变量 | `packages/ac-wire-format/src/follow-guard.ts`（FollowGuard：generation 世代、首帧 snapshot、seq 严格连续、assistant revision 连续性、连续 resync 上限 6、历史分页补齐）；`ac-remote-link` `sendResync` 带 per-device generation/issuedAt；`chat-core` 消费 `remote/resync` 旧世代丢弃、旧空载荷兼容 | 已实施 + 单测（FollowGuard 8 条 + resync-converge 旧世代用例） |
| R5 协议分层/逻辑流 | `packages/ac-wire-mux` 纯库：`Carrier`（call + openLink）→ `RpcLayer`（业务错 RpcRemoteError / 传输错 CarrierError）→ `MuxLayer`（`mux/open|item|end|cancel|error|ready`，世代 ready 15s 超时、旧世代丢弃、链路关闭收束、换代重连）→ `MuxClient`（call/openStream/collectStream/follow 首帧 snapshot）+ `MuxServer`（服务端路由：ready/世代/流上限/取消，cr-2158）；Kotlin 镜像 `WireMux.kt`；`ac-remote-link` 按 type 分流 mux/* 到 per-device MuxServer（未登记 endpoint 回落 forwardRpc）；`LoopbackBridge.kt` 转发 mux/* 上行帧 | 已实施 + 25 TS 测试（含 server 8 条）+ Kotlin 测试；**旧 rpc/call 线形保持兼容**；WebView 前端默认线形仍走 rpc/call，可逐端点切换 Mux |
| R6 大载荷分片/Range/流式/取消 | `ac-remote-link/src/stream-bridge.ts`：`http/stream-open|chunk|cancel`（下游 256KiB 分片、任意序号重拉、Range 透传、TTL 120s、32 会话上限、取消回收）+ `http/upload-open|chunk|finish|cancel`（大上传分片、缺片/重复/大小校验）+ `createHttpStreamMuxHandler`（Mux 逻辑流 `http/stream` 端点：一条流内 256KiB 分片，首片带元数据/末片 done，cr-2159）；`http-bridge` 支持 range 头与 contentRange/acceptRanges；`LoopbackBridge.kt` 413 自动切分片流式、>512KiB 上传走分片、失败 cancel 清理、上传进度 ws 事件 `bridge/upload-progress`；`ac-wire-mux/chunk.ts` 分片/Range/断点/取消纯工具；`ChatInput.vue` 订阅上传进度并在附件按钮显示 % | 已实施 + 单测（stream-bridge 8 条含 mux 端点 + chunk 9 条） |
| R8 多宿主 | `HostRegistryCore.kt`（HostRecord 列表 + activeHostId，hostId=corePubkey sha256 前 12；upsert/select/remove 回落最近活跃/orderedForUi/encode/decode/legacy 迁移）；`HostRegistryStore.kt` + `PairingStore.kt` 迁移旧单宿主键并保持旧属性语义映射活跃宿主；新增 `listHosts/selectHost/removeHost/activeHostId`；bridgePort 按宿主隔离；MainActivity 配对面板宿主列表（切换/移除）+ `RemoteSession.resumeOnline` 按活跃宿主刷新状态投影（cr-2157） | 已实施 + 纯核心测试；**SSH 传输与局域网直连未做**（SSH 需引入依赖并评审体积/许可；LAN 直连需核心端显式监听安全评审） |
| R9 原生状态按宿主隔离 | `HostStateCore.kt`（键白名单 theme/themeId/lastConversationId/lastAgentId/notifyEnabled/notifyHideContent + 值≤2048 字符 + 宿主 key 清洗）；`NativeStateStore.kt`（`filesDir/state/<hostId>.json` 原子写）；壳桥扩展 `shell/state-get|set`（TS/Kotlin 同构）；`shellBridge.ts` 握手回填/镜像全键（theme/themeId/lastContext→lastConversationId+lastAgentId/notify 偏好）；`ac-client-runtime` onLastContextSaved 观察者；`theme-id-changed` 事件；`notifyPrefs.ts` + 设置「通知」节（cr-2160） | 已实施 + 状态存储/壳桥/通知偏好测试 |
| S1 剩余 | `remote/audit` 查询 RPC（最近 limit 条，上限 500）；`isInactiveDevice` 30 天不活跃 + `remote/devices` 返回 `inactive` + 设备页「30 天未活跃」徽章；`remote/device-paired/online` 向除触发者外在线设备发 `remote/notify` 安全提醒；`RPC_FORWARD_DENY` 扩充 config/*、base/layer-set、rows/set|reset、plugin/load|unload|uninstall|approve|reject|stage、market/stage（保留 cr-105 全放行语义，仅挡破坏性管理面）；设备页「设备审计」卡片（remote/audit limit 50，cr-2161）；只读会话模式开关（`readonlyMode.ts` + 设置节 + ChatInput 禁用/发送守卫，cr-2161） | 已实施 + security.test 3 条 + remote-row/readonly-mode 测试；多设备并发在线真机验证仍待设备 |

### 7.0 收尾接线（cr-2157～cr-2161）

- R8 原生宿主列表/切换 UI（cr-2157）：MainActivity 配对面板宿主列表（切换 = selectHost → stop → 重置加载态 → resumeOnline；移除确认 + 回落）；`RemoteSession.resumeOnline` 同步活跃宿主状态投影。
- R5 Mux 端到端（cr-2158）：`MuxServer` + `ac-remote-link` per-device mux 路由（ready 世代、mux/* 分流、未登记 endpoint 回落 forwardRpc）+ `LoopbackBridge` 转发 mux/* 上行；旧 rpc/call 兼容。
- R6 剩余（cr-2159）：`http/stream` Mux 逻辑流端点（一条流分片推送 HTTP 响应）+ 上传分片进度事件 `bridge/upload-progress` 与 ChatInput % 显示。
- R9 前端接线（cr-2160）：原生状态全键回填/镜像（themeId / lastContext / notify 偏好）+ 设置「通知」节 + notifyBridge 尊重偏好。
- S1 剩余（cr-2161）：设备页「设备审计」卡片（remote/audit）+ 只读会话模式开关（设置节 + ChatInput 禁用）。

### 7.2 移动面（cr-2195）

- 壳侧按端裁行：`apps/ui/client/mobile-face.ts`——允许表 = 目录「进 + 降级」21 行（正本 `reports/mobile-face-plan-draft.md` §二；cr-2201 起 fs / shell / run-code / browser 四个纯工具卡行改不进，转录内退回 ui-tool 通用卡），面判定单源 `ac-client-ui-layout/client/face.ts`（`?face=` > localStorage 覆盖 > 本桥 `window.AgentChatShell` 在场 > desktop）；被裁的 15 个桌面管理面行包不经回环桥取回。机制说明见 `webui-v3.md` §4.3.3「按端选面」。
- 不改壳桥契约、不改 wire：面只是壳的渲染决策；首开经中继取回的行包资源 68 → 46（F1，桌面 headless 对照）→ F2 后再少 4 行。
- 降级行的面感知在行内（`mobileFace`）：移动面不注册「默认会话设置」「工作区设置」两节，设置左树只剩通用 / Agent 设置 / 通知 / 只读 / 远程设备；其余窄屏形态仍归行内媒体查询。
- 「更多」Sheet 有面开关（「切换到桌面界面」/「切换到手机界面」：写 localStorage 覆盖 + 整页重载）——手机上也能退回完整桌面面；dock 展开态已消费返回键（cr-2192：先收起再退页）。

### 7.1 R6 线格式（与旧路兼容）

- 旧 `http/read|write|static` 维持 4MiB 单帧上限与语义不变；客户端仅在其返回 413（>4MiB）时自动改用 `http/stream-open` → `http/stream-chunk`×N（失败 `http/stream-cancel`）。
- 上传 body > 512KiB 走 `http/upload-open` → `http/upload-chunk`×N → `http/upload-finish`；旧核心端不认新方法（unknown method）时桥侧回落旧 `http/write`。
- 单帧分片 ≤256KiB base64url（≈342KiB），远低于 relay 8MiB 帧顶；Range 头原样透传，206 的 `Content-Range`/全量 `Accept-Ranges` 经代理应答回传。
