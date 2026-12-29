# 移动端「面」与功能目录草案

> 性质：实施计划草案（-plan，草稿）——移动端功能目录（进 / 不进 / 降级）与「按端选面」机制可行性；裁决后迁 `docs/design/platform/` 定稿。
> 状态：目录已裁决（2026-12-29 用户裁决 tickets / onboarding 不进、system 进），机制方案待立项 · cr-2193 2026-12-29
> 读者：裁决移动端产品面的人（项目所有者）；实施 `apps/ui` 壳装载与移动范式的人。

## 0. 结论速查

1. 真机基线（`docs/design/platform/mobile-realdevice-verify-2026-12-29.md`）表明渲染不是瓶颈；用户的「功能太多 / 页面逻辑不适用」是 **信息架构与功能密度**问题，解法是缩小移动端携带的面，不是换渲染技术。
2. 「按端选面」**可以在壳侧实现且不动 wire 契约**：`apps/ui/client/boot-v3.ts` 在 `fetchWire()` 之后按移动面允许表过滤行（含 inject 闭包），被排除的行包不取、不执行、不占席位。判定键用壳桥存在（`window.AgentChatShell`）而非屏宽。
3. 36 行的目录草案见 §二：核心 ≈ 14 行、降级 ≈ 8 行、不进 ≈ 12 行；不确定项标「待核」。
4. 顺序：壳侧允许表（特性开关、可回退）→ 真机对照测量 → 行数确认后把「移动面」下沉为 `ac.faces.web` 声明（wire 带 `mobile` 位，gen 链同步）→ 原生只留给面缩小后仍重的一两个面。

## 一、问题与路线

| 路 | 做法 | 代价 / 边界 | 判定 |
|---|---|---|---|
| A 原生 App 自带移动 IA（dsh-go 同款） | Compose 手写核心面；长尾跳 WebView | 第二栈；行 UI 无法原生（dsh-go 为此自造声明式桥，且只覆盖插件面板） | 后置：面缩小后仍重的面再做（R11） |
| **B 移动面（本草案）** | 同一 Vue 栈、同一 wire，壳侧按端过滤行 + 移动 IA | 仍 WebView 渲染（本机 60fps 已够）；需维护允许表 | **推荐先做** |
| C 独立移动优先前端 | 第二份 Vue 入口 | 第二份前端要养，行组件复用靠纪律 | 不做（B 覆盖其收益） |
| D 整体重写 | — | 报告 §6 不建议 | 不做 |

## 二、功能目录草案（按 wire 行；`ac-client-` 前缀省略）

判定：进 = 移动面装载；降级 = 装载但只保留只读 / 折叠形态（需行内媒体查询或面感知）；不进 = 不装载（其席位消失，依赖方按既定降级）。

| 行 | 席位 | 移动端价值 | 判定 | 备注 |
|---|---|---|---|---|
| ui-conversation | aux-sidebar / dock-widget / header / perspective / final-view / settings | 转录与输入 = 主功能 | **进** | |
| ui-singles | header-menu / header-widget / perspective / primary-sidebar | 单会话域 | **进** | |
| ui-agents | header-menu / header-widget / primary-sidebar / settings | Agent 列表与切换 | **进** | |
| ui-group | aux-sidebar / perspective / overlay | 群 = 社交核心 | **进** | |
| ui-ask | inject-card:view | 问答卡 / 审批 = 手机高价值 | **进** | |
| ui-panel | panel:view / tool-card | 交互面板（审批类） | **进** | |
| ui-markdown-render | （无席位，渲染依赖） | 转录渲染 | **进** | |
| ui-tool | tool-card:result-view | 工具卡通用渲染 | **进** | 其他工具行的降级落点 |
| ui-subagent | perspective / tool-card / header | 子 Agent 视图 | **进** | |
| ui-runview | aux-sidebar / main / perspective / primary-sidebar | 运行跟踪（已做移动页） | **进** | |
| ui-jobs | header-widget | 后台任务入口 | **进** | |
| theme-midnight | （主题） | 主题 | **进** | |
| ui-todo | dock-widget / tool-card | 任务进度 | 降级 | dock 折叠只读；展开态返回键 cr-2192 |
| ui-goal | dock-widget / tool-card | 目标进度 | 降级 | dock 只读 |
| ui-workspace | aux-sidebar / overlay / settings | 图片预览 / 文件查看 | 降级 | 只留预览面，设置节不进 |
| ui-settings | overlay / settings:section | 设置面板 | 降级 | 移动面只渲染精简节（F2 cr-2201：默认会话设置 / 工作区设置两节在行内按 mobileFace 不注册；通知 / 只读 / 远程设备 / 通用 / Agent 设置保留——「更多」头像行直达 Agent 设置） |
| ui-remote | settings:section | 设备页 | 降级 | 只读：状态 / 审计；配对走原生面板 |
| ui-fs / ui-shell / ui-run-code / ui-browser | tool-card | 桌面工具结果富视图 | 不进（F2 改，cr-2201） | 纯工具卡行：不装载即退回 ui-tool 通用卡（点名缺席降级语义）；原判「降级」但无其他席位 |
| ui-web | tool-card / aux-sidebar | 网页搜索卡 + 搜索侧栏 | 降级 | 卡与侧栏保留（搜索结果卡手机可读） |
| ui-quota | aux-sidebar | 额度 | 降级 | 只读小卡或并入「更多」 |
| ui-tickets | primary-sidebar / inject-card / composer-hint | 入向工单 | 不进 | 用户裁决 2026-12-29；工单域桌面专属 |
| ui-onboarding | activity-bar:more-menu / overlay | 新手引导向导 + 「更多」里的「新手引导」项 | 不进 | 用户裁决 2026-12-29；「更多」Sheet 本体不归此行（它只贡献「新手引导」一项），不进只少一项 |
| ui-system | overlay | 版本对话框等系统弹层 | 进 | 用户裁决 2026-12-29 |
| ui-plugin-registry | settings:section | 插件管理 | 不进 | 桌面管理面 |
| ui-llm-pool / ui-search-pool | settings:section | 模型池 / 搜索池配置 | 不进 | 桌面管理面 |
| ui-inbound | settings:section | 入向通道配置 | 不进 | 桌面管理面 |
| ui-desktop-storage | settings:section | 桌面存储 | 不进 | |
| ui-monitor | activity-bar / main | 监控 | 不进 | |
| ui-schedule / ui-timer / ui-usage | aux-sidebar | 日程 / 定时 / 用量 | 不进 | 首版不进，按需再开 |
| ui-skill | （无席位，数据面） | 技能清单 RPC 客户端 | 进 | 零 UI 成本；消费方经 `client/api` 种子静态 import，装不装载无差别，保守进 |

计数（2026-12-29 用户裁决后；F2 cr-2201 调整）：进 14 + 降级 7 + 不进 15 = 36 行，待核 0；移动面装载 21 行（含降级），首版可只开 14 行核心试水。

## 三、「按端选面」机制可行性（WebUI v3）

事实（`docs/design/webui/webui-v3.md` §4.3 / `apps/ui/client/boot-v3.ts`）：wire = 宿主活 fiber 集投影，`GET /api/ui/wire` 全量、无客户端参数；壳按拓扑序逐行物化 → `ctx.plugin` → 席位渲染；`inject` = 依赖行；`wire/graph` 重拉后走同一装载路径。

| 方案 | 改动面 | 优 | 劣 |
|---|---|---|---|
| **B1 壳侧允许表**（推荐首版） | `boot-v3.ts`：`fetchWire()` 与 reload 路径后插 `selectFace(rows)`——按允许表过滤 + inject 闭包（依赖被排除行者一并排除）；允许表 `apps/ui/client/mobile-face.ts`；判定键 = `window.AgentChatShell` 存在 | 零契约变更、特性开关可回退、桌面向零改动 | 允许表与行声明分离（会漂移） |
| B2 行声明下沉 | `ac.faces.web.mobile: false` → wire 行带 `mobile` 位（webui-row-v3 flush 投影）→ 壳按位过滤；gen 链与 `row-catalog` 同步 | 声明单源（包 package.json `ac` 字段），与架构原则一致 | 动 wire schema + 宿主侧 + gen；需升基座版本戳 |

必核项（实施前）：

1. 席位贡献降级：被排除行的席位（如 `aux-sidebar` 拥有者）缺席时，其余行对该席位的贡献是否静默等待而非报错（webui-v3 §4.2「点名缺席降级」语义延伸到席位）。
2. 种子面不受影响：被排除行经 `<pkg>/client/api` 提供的共享模块住主 bundle 种子，与行是否装载无关（`shared-modules.ts`）；需对拍 `host-module-table`。
3. `inject` 闭包正确性：wire 已拓扑序，单遍扫描可完成；`rowsById` 同步过滤。
4. 移动 IA 不在行过滤范围：底部 tab / Sheet / 返回栈归 `ac-client-ui-layout` 移动范式（Phase①②），保持现状。

## 四、分批与验证目标

| 批 | 内容 | 测试标准 | 验证目标 |
|---|---|---|---|
| F1 | B1 壳侧允许表（开关 `mobileFace`，缺省关）+ inject 闭包 + 单测 | `pnpm webui:typecheck`、apps/ui 单测、成对构建 | 开关开时移动端首开经中继取回的行包数量下降 ≥ 50%（Resource Timing 对照 `mobile-realdevice-verify-2026-12-29.md` §三） |
| F2 ✅ 2026-12-29（cr-2201） | 目录裁决落表（本草案 §二定稿）+ 降级行的窄屏形态：面单源进 ui-layout（face.ts）；设置两节行内不注册；fs/shell/run-code/browser 改不进；「更多」面开关；dock 返回键（cr-2192） | 同上 + 真机走查 | 移动端设置左树只剩精简节；转录内工具卡退回通用卡可读 |
| F3 | B2 声明下沉（`ac.faces.web.mobile` → wire）+ gen 链 | `node scripts/gen-row-catalog.mjs`、`pnpm test` 全量 | 允许表退役；桌面 wire 字节不变（无 mobile 位时缺省 true） |
| F4（可选） | 原生承接 1–2 个面（仅当 F2 后仍有不达标面） | — | 报告 R11 口径 |

## 五、不做的事

- 不为移动端复制一份前端（C）；不引入 Flutter（第三栈）；不预先造声明式视图协议（dsh-go 的 `/dsh-go/v1` 桥是先有原生才被迫发明，且只覆盖插件面板）。
- 不改 relay / 回环桥链路：首开行包经中继的成本在 F1 后自然下降；若仍显著，再评估把移动面行包随 APK 预置（`sync-webui` 扩 `ui-asset/`，桥侧「本地已有同 rev 优先」）。
