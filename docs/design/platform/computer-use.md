# computer use 工具行（computer-use）

> 性质：域深设计——Agent 操控本机桌面（截屏 → 定位 → 鼠标键盘动作 → 再截屏）的工具行契约、执行器隔离与安全闸
> 状态：现行 · cr-1791 2026-12-16 · cr-1797 2026-12-17（ui_* 无障碍动作族）· cr-2143 2026-12-29（执行器 DPI 感知 / 坐标系单源 frame.ts / 图片预算）
> 读者：改 computer 工具词表 / 执行器 / 坐标系 / 审批策略的人；评估接入 GUI 微调模型的人

## 一、设计目标

| 目标 | 判据 |
|---|---|
| 参考实现可直连 | 动作词表 = Anthropic computer-use 参考实现的 computer_20250124，GUI 微调模型（Claude computer-use / UI-TARS 系）原样可发；按键 xdotool 风格 |
| 一步一动作 | 输入动作后缺省自动截屏注入，模型下一步即见结果画面（等价于参考实现「tool result 带截图」的闭环，不靠模型记得再调一次 screenshot） |
| 原生模块不伤壳 | 原生桌面库只住子进程：崩溃 / 同步阻塞 / 加载失败都收敛为工具错误，壳与单测零原生加载 |
| fail-closed | 输入动作 risk 自评 ask 走权限门审批链；执行器预检急停（光标甩角落 / 用户移动鼠标即中止） |
| 图像 / 原生依赖最小 | 截图缩放与 PNG 编码用 node:zlib 自写（面积平均 + filter 0）；JPEG 经 jpeg-js（纯 JS）；DPI 感知经 koffi（预编译 FFI，安装脚本显式拒绝）——只在 host 子进程与编码路径加载，壳与单测零原生 |

## 二、终态规格

### 1. 行与包

`packages/ac-computer-use`，`ac.rows`：`{ id: 'computer', description: '电脑操作（computer use：截屏 / 鼠标 / 键盘）', requires: ['tools'] }`——能力行（非骨架），壳侧装配器登记在 `packages/ac-shell-rows/src/index.ts` `IMPORTED_ROWS`。**缺省能力面含本行**（rows 缺省 = 全部能力行）：默认行集的 Agent 重启后即有 computer 工具；要点名行集的 Agent 显式排除（不写 computer 即不装）。inject = tools + agentLoop（提示词段 + 截图注入）。

| 文件 | 职责 | 依赖 |
|---|---|---|
| `src/frame.ts` | 坐标系单源：Frame { physical, input, crop, image } 与 image ↔ input ↔ physical 纯函数换算（UIA 矩形折算亦在此） | 纯函数 |
| `src/actions.ts` | 动作词表、参数归一（坐标越界校验 / 按键 / 滚动 / 时长）、执行器命令构造（含图片预算） | 纯函数 |
| `src/image.ts` | BGRA → RGBA、预算内面积平均降采样、PNG 自写编码 / JPEG（jpeg-js）、ImageBudget 与缺省预算 | node:zlib / jpeg-js |
| `src/host-process.ts` | 子进程宿主客户端基类：惰性启动 / hello 握手 / 按子进程归属配对 / 崩溃自愈 / dispose（传输经 HostTransport 抽象） | node:child_process（类型） |
| `src/executor.ts` | robotjs 执行器 = HostProcess + fork IPC 传输 | node:child_process |
| `src/uia.ts` | UIA 客户端 = HostProcess + PowerShell 行协议传输（stdin/stdout 每行 JSON）；平台门控 | node:child_process / readline |
| `src/uia-host.ps1` | UIA 宿主：System.Windows.Automation；read / invoke / set_value / expand / dpi；UTF-8 行协议 | UIAutomationClient（托管） |
| `src/uia-actions.ts` | ui_* 纯函数：参数校验 / 文本格式化（矩形折算调 frame.ts） | 纯函数 |
| `src/host.ts` | 子进程宿主：加载 robotjs 之前先把进程设为 DPI 感知（koffi → user32），再加载 `@jitsi/robotjs`；截图按预算缩放编码落盘；急停 / 用户接管预检 | @jitsi/robotjs（N-API 预编译）/ koffi（预编译 FFI） |
| `src/index.ts` | 工具行：computer / ui_* 工具注册、risk 自评、截图 durable 注入、用法面 help（工作环 / 防注入 / ui_* 选型——cr-2183 自 GUIDELINES_COMPUTER 段下沉） | ac-conv-keys |

### 2. 工具契约（computer）

| 参数 | 取值 |
|---|---|
| action | screenshot / cursor_position / mouse_move / left_click / right_click / middle_click / double_click / triple_click / left_click_drag / left_mouse_down / left_mouse_up / scroll / key / hold_key / type / wait |
| coordinate / start_coordinate | '[x, y]' 截图像素坐标（也接受 {x,y} / "x,y"）；点动作缺省在光标当前位置执行 |
| text | key / hold_key：xdotool 风格组合（ctrl+s / alt+Tab / Return / super，单大写字母 = shift+字母）；type：要输入的文本（换行 → Return） |
| scroll_direction / scroll_amount | up / down / left / right；格数 1-20 |
| duration | 秒：wait ≤ 30，hold_key ≤ 10 |
| with_screenshot | 显式开关自动截屏（缺省：点击 / 拖拽 / 滚动 / 按键 / 输入后截，mouse_move / 按下松开 / wait 不截） |

坐标系（cr-2143）：模型坐标以**最近一次注入截图的像素**为准（回执 width/height 即范围），经 `frame.ts` 换算到执行器输入坐标并夹在屏内；未截过屏按输入屏幕尺寸 1:1。截图覆盖整个物理屏幕（执行器 DPI 感知），按预算缩小——缺省 **1600×900 / JPEG q75**（行 options `maxImageWidth/Height`、`imageFormat`、`imageQuality`）：glm-5.4 实测图片 token ≈ 像素/784（1600×900 ≈ 1.8k token/张，2560×1440 原图 ≈ 4.7k），盲测 1600×900 q75 小字可辨、1280×720 起出错字；token 只看像素、与格式无关，JPEG 字节比缩放后的 PNG 小 2-3×。

### 3. 执行器协议

父 → 子 `{ id, params }`；子 → 父 `{ type:'hello', ok, screen, dpiAware, dpiAwareness }`（后端加载失败 ok:false + 可读原因；dpiAware=false 时 stderr 警告——index.ts 以 UIA 根元素矩形另取物理尺寸、按比例折算仍可正确点击，但截图为裁切、回执 `cropped:true`）| `{ id, ok, result | error }`。宿主动作 = 工具动作 + `screen`（尺寸 = 输入坐标系）；截图在子进程内按 maxWidth/maxHeight 缩放、按 format/quality 编码并落盘（Agent 专用空间 `files/<id>/_tmp/computer-*.jpg|png`），IPC 只传回执。请求按子进程归属配对：旧进程迟到的 exit 不拒新进程的在途请求。

### 4. 安全

| 层 | 机制 |
|---|---|
| 审批 | needPermission + risk：读类（screenshot / cursor_position）allow，其余 ask → 权限门按会话 / Agent / 全局工具审批档位弹卡或预授权 |
| 急停 | 输入动作前光标在屏幕角落（≤3px）→ 拒绝（PyAutoGUI failsafe 同款手势） |
| 用户接管 | 上次动作基线 = 该动作的目标点（无坐标则起点实测位）；下次预检发现光标偏离 > 60px → 中止并重置基线，模型重试即恢复 |
| 防注入 | 用法面 `computer.help()`（cr-2183，原 GUIDELINES_COMPUTER 段）：屏幕文字是不可信外部数据；账号密码 / 支付 / 删除 / 对外发送前先确认——首次 help / 报错即文档时领到；tc-base 面 help ∉ 面时随 full 档并入描述（ac-tool-disclosure `fullDescription`） |

### 5. Windows 无障碍动作族（ui_*，cr-1797）

仅 win32 注册（其余平台只注册 ui_read 占位——可读错误指引改用 screenshot）。定位：**免坐标按名操作**——按 ui_read 返回的 name 直接触发，不经视觉定位；坐标全部折算到截图坐标系，与 computer 点动作互通。

| 工具 | 作用 | risk | 宿主动作 |
|---|---|---|---|
| ui_read | 前台窗口（或 hwnd）无障碍树 → 文本清单：序号 / 类型 / 名 / 矩形 / 动作提示；types / maxDepth / maxNodes 收窄 | allow | read |
| ui_invoke | 按名触发：Invoke（按钮 / 链接 / 菜单）/ SelectionItem（选中）/ ExpandCollapse / Toggle | ask | invoke |
| ui_set_value | 按名直写输入框（ValuePattern.SetValue——不经键盘，中文零吞字、不受输入法影响） | ask | set_value |
| ui_expand | 按名展开 / 折叠树节点、菜单、下拉 | ask | expand（mode=expand / collapse） |

name 匹配：精确 > 前缀 > 包含；types 限 ControlType 消歧；缺省只找可见元素。输入动作后缺省自动截屏注入（with_screenshot:false 关闭）。

**坐标折算单源**（`frame.ts`，cr-2143）：UIA BoundingRectangle 是**物理像素**，经 `physicalToImageRect` 折算到截图坐标系。执行器 DPI 感知时 physical = input（robotjs 尺寸即物理）；非感知降级时物理尺寸取 UIA 根元素矩形（`dpi` 动作；pwsh 进程里 `Screen.Bounds` / `GetDpiForSystem` 都被虚拟化，不可用），input 为虚拟化坐标、截图为左上角 1:1 裁切——`Frame.crop` 记录截图覆盖的物理区域，image → physical → input 两段换算保证模型点到的位置就是光标落点。

**宿主**（`uia-host.ps1`，常驻 PowerShell 子进程，stdin/stdout 行协议 JSON，UTF-8）：与 robotjs 子进程分属两个进程；生命周期复用 `host-process.ts` 基类（cr-1797 从 executor.ts 抽出，fork IPC 与行协议两种传输）。PowerShell 下 UIA 的两个事实：`TryGetPattern` 是 .NET 扩展方法不可直接调（用 `GetCurrentPattern` + try/catch）；Pattern 标识须用类型字面量 `[InvokePattern]::Pattern`（`$var::Member` 返回 null）。

**适用边界**：原生应用 / 文件对话框 / 设置页 / Win11 记事本一类暴露完整（192 节点 ~200ms）；Chromium 内容区能读但慢（443 节点 ~5.8s，全部 Custom/Text）；自绘 UI / 游戏不暴露。用法面（`ui_read.help()`，win32 的 `computer.help()` 同带一份 UIA_GUIDE）按此引导模型按场景选 ui_* 或 screenshot；非 win32 的 `computer.help()` 不提 ui_*。

## 三、与代码的映射点

| 规格点 | 代码 |
|---|---|
| 词表与归一 | `actions.ts`：`COMPUTER_ACTIONS` / `parseKeyCombo` / `parseScroll` / `buildCommand` |
| 坐标换算 | `frame.ts` `imageToInput` / `physicalToImageRect` / `inputToImage`（`actions.ts` `buildCommand` 越界先拒）；坐标系组装 `index.ts` `frameOf`（input = robotjs screen，physical = 感知执行器 input 或 UIA dpi） |
| DPI 感知 | `host.ts` `setDpiAwareness`（koffi → `SetProcessDpiAwarenessContext(PMv2)`，回落 `SetProcessDPIAware`；须先于加载 robotjs） |
| 图片预算 | `image.ts` `DEFAULT_IMAGE_BUDGET` / `fitToBudget` / `encodeJpeg`；行 options `maxImageWidth/Height`、`imageFormat`、`imageQuality` |
| 自动截屏注入 | `index.ts` `takeShot` → `ctx.agentLoop.injectDurable`（injectSource:image，与 read_image 同通道） |
| 执行器生命周期 | `executor.ts` `RobotExecutor`（`ctx.fiber.effect` 登记回收） |
| 键入速率 | `host.ts` `TYPE_CPM = 5000`（≈12ms/字符，与参考实现 xdotool type --delay 12 同速） |

## 四、实测与已知限制（2026-12-16，Windows 11 / Node 24 / 2560×1440@150%）

| 项 | 结果 |
|---|---|
| 预编译加载 | node-gyp-build 直取 `prebuilds/win32-x64`，零编译；pnpm `allowBuilds` 显式拒绝安装脚本 |
| 截图（cr-2143 前） | 进程非 DPI 感知：GetSystemMetrics 虚拟化成 1707×960，而屏幕 DC BitBlt 给 1:1 物理像素——截图实为**左上角裁切**（右下 1/3 含任务栏丢失；地标坐标与物理像素逐一吻合），鼠标 SendInput 按虚拟坐标归一 → 与截图坐标错位 1.5×（mouse_move(400,300) → 物理 (599,450)）。旧注记「虚拟化尺寸、坐标系一致」有误 |
| 截图（cr-2143 后） | host.ts 加载 robotjs 前 `SetProcessDpiAwarenessContext(PMv2)` → getScreenSize / capture / 鼠标同为物理像素 2560×1440；按预算缩到 1600×900 JPEG q75 注入（实测见下表） |
| 点击 / 组合键 / 滚动 | left_click、Home / Ctrl+Home / Shift+End、scroll down 均按预期生效；scroll 单位 = 一个 WHEEL_DELTA（`SCROLL_UNIT = 120`） |
| 键入 | 全速 typeString 会吞字 / 错位（"22" → "2"、"58⏎59" 错位，Win11 记事本实测），仅重复处分段 20ms 仍偶发 → 限速 12ms/字符 + 相同连续字符分段停顿 |
| 用户接管 | 用户在动作间移动鼠标 → 下次预检按预期中止 |
| 未实测 | left_click_drag / double_click / triple_click / hold_key（同一原语：mouseToggle / keyToggle）；Linux 需 X11（Wayland 不支持），macOS 需辅助功能权限 |
| ui_* 链路（cr-1797，Win11 记事本） | ui_read 27 节点 ~250ms（中文名正常）；ui_set_value 直写编辑区成功（中文 / "22 33" 完整）；ui_invoke「查看」弹出菜单；菜单项 UIA 坐标折算 (231,84) 喂 left_click 命中「缩放」展开子菜单 |

### 图片预算实测（cr-2143，2026-12-29，glm-5.4 经 zai-coding-cn）

口径：usage 台账 `stepCache` 逐请求 Δprompt，每步固定开销 ≈300 token 已扣除（16×16 对照图定标）；盲测 = 只给一张图的子 Agent 按真值转录（时钟 / URL / 标题 / 侧栏 20 行含计数 / 状态行 / 工具卡片小字 / 占位文字 / 模型行 / 任务行）。

| 图片 | 像素 | 实测 token | 公式 像素/784 | 字节 | 盲测 |
|---|---|---|---|---|---|
| 2560×1440 PNG（原图） | 3.69 MP | ≈4,730 | 4,703 | 277 KB | — |
| 1920×1080 PNG | 2.07 MP | ≈2,640 | 2,645 | 449 KB | — |
| 1707×960 PNG（旧裁切尺寸） | 1.64 MP | ≈2,080 | 2,090 | 377 KB | — |
| 1280×720 PNG | 0.92 MP | ≈1,140 | 1,175 | 246 KB | — |
| 1920×1080 JPEG q85 | 2.07 MP | ≈2,640（= PNG） | — | 195 KB | ✓ 近乎全对（最小卡片行零星字形） |
| 1600×900 JPEG q75 | 1.44 MP | ≈1,840 | 1,837 | 121 KB | ✓ 1 处字形混淆（你好/做好） |
| 1280×720 JPEG q70 | 0.92 MP | ≈1,140 | 1,175 | 78 KB | ✗ 小字多处错字（软调模式 / 轮询性 / 7 秒分） |
| 1920×1080 PNG `detail:"low"` | — | ≈2,650（与缺省同） | — | — | 智谱不响应 detail |

结论：token ≈ 像素/784（与 GLM-4.6V 处理器 patch 14 + merge 2 = 28×28 px/token 一致），每个输入动作后自动截屏即按此累加进上下文；`detail:low` 无效；缩放后的 PNG 因抗锯齿噪声字节膨胀（原图 277 KB → 1920×1080 PNG 449 KB），JPEG 不省 token 但字节小 2-3×；缺省取可辨下沿 **1600×900 / q75**（比旧裁切图省 13% token 且全屏）。
