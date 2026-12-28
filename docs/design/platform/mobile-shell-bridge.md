# 移动壳桥契约（mobile shell bridge）

> 性质：域深设计——Android 壳（MainActivity）与 WebView 前端之间的版本化 ShellBridge 契约、通知直通与更新链路
> 状态：现行 · cr-2146 / cr-2147 / cr-2148 2026-12-29
> 读者：维护 `mobile/`、`apps/ui`、`ac-client-ui-layout`、`ac-remote-link` 与调试真机壳桥/通知/更新的开发者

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

- Kotlin JVM：`gradlew -p mobile/transport test`（ShellBridgeTest / UpdateCoreTest：Range 续传、sha256 失败清残片、幂等复用）。
- Android 编译：`gradlew -p mobile/app/android compileDebugKotlin`。
- 前端：`pnpm typecheck`、`pnpm webui:typecheck`、定向 vitest（shell-bridge / notify-bridge / remote-link notify）；改动通道包时成对跑 `pnpm --filter ac-ui-app build:channel` 与 `pnpm webui:build`。
- 宿主侧核心端改动（ac-remote-link / ac-host-webui）经 `restart_host` 生效；真机验收项（键盘/Sheet/返回键/后台保活/通知直推/更新安装）见 `remote-client-relay-plan.md` §9.3（待设备）。
