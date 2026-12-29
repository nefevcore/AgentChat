# 移动端真机验证轮实录（2026-12-29）

> 性质：验证清单（-verify）——移动端 §9.3 真机轮首轮（USB 调试 + WebView CDP 探针驱动）逐项判定与性能基线。
> 状态：已实施待归档（剩余项回 `remote-client-relay-plan.md` §9.3 跟踪）· cr-2191 2026-12-29
> 读者：维护 `mobile/` 与移动范式（`ac-client-ui-layout` 等）的开发者；下一轮真机复测的对照基线。

## 一、范围与接机

| 项 | 值 |
|---|---|
| 设备 | Redmi 25053RT47C（onyx）/ Android 17（SDK 37）/ arm64 / 1280×2772 @520dpi |
| WebView | com.google.android.webview 150.0.7871.181（Chrome 150）——与 2026-09-28 Redmi K20 轮（WebView 92，`archive/session/m3-realdevice-checklist.md`）不是同一量级 |
| APK | debug 0.1.0（versionCode 1000）；sync-webui `my8njbo5-4`（apps/ui/dist 2026-12-29 19:41，含 cr-2189）；相机依赖 CameraX 1.4.2（cr-2190） |
| 配对态 | 已配对本机宿主；每次冷启 → `KK 重连成功` ≈1s（桥端口 27182），全轮无断链 |
| 驱动 | adb（`input keyevent` / `screencap` / `logcat`）+ WebView CDP 探针 `sandbox/wv-cdp.mjs`（rAF 直方图 / longtask / 滚动态 / 资源计时 / 可信触控）；产物截图 `sandbox/rd-*.png` |

## 二、逐项判定（§9.3 清单 + 本轮新发现）

| # | 项 | 判定 | 证据 |
|---|---|---|---|
| 1 | 安装与首启 | ☑ | `adb install -r` Success（保配对数据）；首启无 crash；KK 重连 <1s |
| 2 | 键盘 adjustResize | ☑ | 聚焦编辑器后 `innerHeight` 806→531（CSS px），输入框完整可见于键盘上方；`input text` 回显正常 |
| 3 | 返回键逐层退出 | ☑ | 键盘态 BACK → 只收键盘（innerHeight 回 806，草稿保留）；再 BACK → 退回会话列表；根页 BACK → moveTaskToBack |
| 4 | 底部 tab | ☑ | 会话 / Agent / 运行 三页渲染正常（会话按工作区分组、Agent 含群组、运行跟踪含后台任务与子 Agent）；「更多」= 全屏 Sheet |
| 5 | Sheet 返回层级 | ☑ | 「更多」Sheet 打开态 BACK → 只关 Sheet，停留原 tab |
| 6 | 流式呈现（WebView 内） | ☑ | 直播中的 run 在手机端实时显示步数 / 用时 / 工具卡 / 注入图片缩略（本会话即测试床） |
| 7 | 后台保活 + 通知直通（cr-2148） | ☑ | HOME 后进程存活、链路不断；`收到信令 remote/notify`（logcat）；通知栏出现分组通知（测试私信 + admin / news），FGS 通知「已连接 · 后台保活中」 |
| 8 | 回前台自愈 | ☑ | 同 pid，tab 状态保留，无需重连 |
| 9 | 更新检查（cr-2147） | ◐ | 应用内检查生效：清单 404 → 明示「检查失败（HTTP 404）」不崩；HTTPS 清单仍未部署（§9.7 用户动作） |
| 10 | 16 KB 页对齐 | ☑ cr-2190 | 首启系统弹「ELF 对齐失败：`lib/arm64-v8a/libimage_processing_util_jni.so` LOAD 区段未对齐」→ CameraX 1.3.3→1.4.2；`sandbox/elf-align.mjs` 验证 PT_LOAD p_align=0x4000；重装后不再弹 |
| 11 | 任务 dock 展开态 × 返回键 | ☐ cr-2192 | dock 展开时 BACK 直接退出会话（展开态未注册返回栈） |
| 12 | 多设备并发在线 | ☐ | 单机，未验（仍待第二台设备） |
| 13 | 相机扫码运行时（CameraX 1.4.2） | ☐ | `ScanActivity` 非导出，adb 直拉被拒；仅编译通过 + ELF 对齐；需从配对面板「扫码」人工验一次 |
| 14 | 16 KB **zip** 对齐 | ☐ | AGP 8.2.1 / Gradle 8.2.1 只按 4KB 页对齐 APK 内未压缩 .so；16KB 设备直接映射需 AGP ≥ 8.5.1（本机 build-tools 34 的 zipalign 无 `-P 16`，未能量测） |

## 三、性能基线（`webui-mobile-render-perf-plan.md` §五口径）

| 场景 | fps（4s rAF） | p95 | >34ms 帧 | longtask | DOM 节点 | 备注 |
|---|---|---|---|---|---|---|
| 会话列表 · 空闲 | 60.3 | 17ms | 0 | 0 | 843 | K20 轮基线 23fps（软件光栅化）在本机不复现 |
| 长会话 · 空闲（转录 25165px） | 60.3 | 17ms | 0 | 0 | 4313（397 code / 23 img） | |
| 长会话 · 持续滚动（60px/帧） | 59.3 | 17ms | 1（56ms） | 1（81ms） | — | 回顶重挂载一次 |

链路与首开（Resource Timing 直采）：

| 指标 | 值 | 含义 |
|---|---|---|
| 中继 RTT 底 | ≈110ms（404 探针） | 每次未命中缓存的核心端取回都要付 |
| `/api/workspaces`（2KB） | 冷 1007ms → 热 111–202ms | RPC 经 relay 往返 |
| 行包首开（经中继） | conversation `index.js` 1203ms；各 `style.css` 277–349ms | APK 只内置主 bundle；行包由宿主 `http/static` 供 |
| 二次冷启 | 68/68 行包命中 WebView 缓存（transferSize 0） | revision URL 缓存语义成立；首开成本每个 rev 付一次 |

结论：本机渲染不是瓶颈（空闲 / 滚动 60fps、零长任务）。「慢」的来源是 (a) 首开行包经中继（秒级）与 (b) 每次 RPC ≈110ms+ 往返——均为链路项，原生 UI 不会改善；功能密度是另一维度（见 `reports/mobile-face-plan-draft.md`）。

## 四、测试基建与坑

- 探针：`sandbox/wv-cdp.mjs`（targets / probe / scrollprobe / eval / evalfile / tap）；`sandbox/elf-align.mjs`（ELF64 PT_LOAD 对齐）。可按 perf-plan §五收编为 `scripts/perf-probe/`。
- `adb shell input tap` 对底部 tab 与 ProseMirror 编辑器不生效（零时长触控），列表行与普通按钮可用；改用 CDP `Input.dispatchTouchEvent`（`wv-cdp.mjs tap <cssX> <cssY>`）即正常。
- 开发者选项「选择调试应用」指向本 App 时，设置页回前台会触发 `set debug app` 杀进程（logcat `KillReason: set debug app`）——不是 App 崩溃；驱动测试期间把设置页离开开发者选项即可。
- 系统弹窗按钮边界以 `uiautomator dump` 为准（截图估读偏差可达数百像素）。
- **AGP 增量打包留洞**：同一天多次增量 `assembleDebug`（依赖集 / webui 变化）后 APK 33.7MB，字节账显示 `classes2.dex` 前有 10MB 零填充（旧 dex 区段残留）；`gradlew clean assembleDebug` 后 20.8MiB、空洞 0.01MB。分发前一律 clean 构建（`sandbox/apk-account.mjs` 可查空洞）。
