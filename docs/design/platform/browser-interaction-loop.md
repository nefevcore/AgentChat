# browser 感知-动作环与协作原语（browser-interaction-loop）

> 性质：域深设计——browser 工具的 LLM 可见动作面（22 个 action）如何映射到人机协作工作流：目标定位与可达性判定、页面按会话隔离、弹窗跟随、登录态跨源检查点、结果回显纪律。
> 状态：现行 · cr-1813 2026-12-17 成文（评估与裁决明细见 `cr/logs/cr-1813.md`；连接所有权两态见 [browser-connection-modes](browser-connection-modes.md)，执行层协议映射见 [browser-cdp-plan](../archive/platform/browser-cdp-plan.md)）；cr-1815 2026-12-17 文本定位排序修正（trim / 精确先于可见性 / 固定列克隆）；cr-1831 2026-12-18 新增 `resize`（运行时改视口——移动端调试；只动自建页）；cr-1954 2026-12-23 有界面三处根修（auto-attach 恒放行 / 有界面不套仿真视口 / login 幂等沿用当前页）+ `action:steps` 批量别名与参数 schema 顶层·步级单源。
> 读者：改 `ac-browser/src`（动作面 / 门禁 / risk）或 `ac-cdp-core/src`（page / perceive）的人；写 browser 工具调用指引的 Agent。

## 一、设计目标

| 项 | 内容 |
|---|---|
| 根因 | 账本实测（2026-11-12 起）：eval 是 click 的 6 倍、read 的 40 倍——不是 Agent 偷懒，是结构化路径有硬伤把它逼进 inject 层：scroll 方向反（CDP `yDistance` 正值 = 向上）、elements 视口过滤用文档坐标（首屏以下整体不可达）、selector 点击离屏元素假成功、`type` 追加不清空、async IIFE 静默 `{}`、confirm 被静默取消、新标签页不跟随、`logs` 不带 requestId。三层门禁设计的门没错，是它门禁的低层不够用 |
| 目标 | observe / manipulate 层自有完整感知-动作环（定位 / 可达性 / 页面管理 / 诊断），eval 回到「确实要跑 JS」的本职；登录态模式（cr-1798）的交接与信任有配套原语 |
| 归位 | 协议原语（定位器 / 重解析 / 历史导航 / 附着）= `ac-cdp-core` 纯库；动作语义 / 会话页隔离 / 检查点 = `BrowserService`；risk 自评 = `index.ts` 纯函数（与执行面共用 `resolveOpenUrl` / `originOf` / `isLoopback` 单源）。不新增服务、不新增行、不新增事件 |

非目标（显式缩水，勿顺手恢复）：不做 screencast 实时画面（M4「UI 实时观察」另立 CR）；不做 per-conversation 浏览器上下文（cookie / storage 仍按 Agent 共享——页面隔离到标签页粒度为止）；不做 ref 世代号（backendNodeId 当帧重解析已覆盖失稳，世代号是它的冗余表达）；不做内嵌 LLM 的 act/extract（cdp-plan §2 非目标延续）；`resize`（cr-1831）不做设备仿真——只改设备度量，UA / 触摸 / DPR 不动。

## 二、协作工作流 → 原语映射

| 工作流 | 修复前断点 | 现行原语 |
|---|---|---|
| W1 开发验证（主力：localhost 自查） | 量布局 / 查可见性 / 按文字找 / 滚到位全靠 eval | `query`（rect / 可见 / 遮挡 / 禁用）、`elements all/coords`、`scroll`（方向正确 + `scrolled` 如实）、`click text:`、`back/forward/reload`、`resize`（移动端尺寸 / mobile 模式，cr-1831） |
| W2 信息浏览（长页） | 首屏以下不可达；长文只读前半；弹窗外链不跟随 | `elements all` + ref 点击自动滚入；`read offset/nextOffset`；auto-attach 弹窗跟随 |
| W3 登录态操作（cr-1798） | `wait` 30s 上限、交接期间窗口被回收；「去哪个站」无检查点；人机同页 ref 静默过期 | `wait` 上限 10 分钟 + 等待期间挂起空闲回收；跨源 open → `ask`；ref 当帧重解析、节点脱离即报错 |
| W4 人看 / 人指点 | 批量截图无预览；「右上角那个按钮」只能猜 | `screenshot annotate`（ref 编号框叠加）+ 批量步可预览；`elements coords` |

## 三、终态规格

### 3.1 动作目录（LLM 可见）

observe 层（tier 1）：

| action | 入参 | 出参要点 |
|---|---|---|
| open | url, waitMs? | `{url,title,consoleErrors,failedRequests,excerpt?,marker}`——excerpt 为正文摘要（fail-soft） |
| read | maxLen?, offset? | `{url,title,text,length,total,nextOffset?}` |
| elements | all?, coords? | `{count,elements[],marker,truncated?}`——行形 `[n] <tag role> name [disabled] [offscreen] [@x,y]`；视口模式上限 100 / all 模式 300 |
| query | selector \| text, exact?, limit? | `{total,matches:[{tag,text,rect,inView,visible,disabled?,covered?}]}` |
| scroll | direction, amount? | `{scrollY,pageHeight,scrolled,note?}` |
| resize | width?, height?, mobile? | `{width,height,mobile,innerWidth,innerHeight}`——不带参数恢复缺省（后台 = 1280×720 仿真；有界面窗口 = 清除仿真、页面跟随窗口尺寸，回显 `followsWindow:true`，cr-1954）；mobile:true 按手机处理 viewport meta；只对自建标签页生效（tabs select 附着的用户页拒绝）；旧索引失效 |
| wait | ms? \| text \| selector | `{found,text\|selector,waitedMs}` 或 `{waited}` |
| back / forward / reload | — | `{moved,url,title}` / `{url,title}` |
| screenshot | name?, fullPage?, annotate? | `{file,relPath,annotated?,hint?}` |
| logs | since?, kind?, level? | console 条目含 `kind`（console/exception/log/dialog）；network 条目含 `requestId` / `type` |
| response_body | requestId, maxLen? | `{body,truncated}` |
| tabs | select? \| closeTab? | `{tabs:[{index,title,url,active,attached}]}` / `{selected,url,title}` / `{closedTab}` |
| close | — | `{closed}` |

manipulate 层（tier 2）：click / hover / type / press——定位三选一（ref / selector / text；type 不支持 text），`force:true` 跳过禁用与遮挡校验；`type` 缺省替换（`append:true` 追加）；`press` 支持修饰键组合；click / type / press / scroll / resize / back / forward / reload 可带 `withElements:true` 带回新索引。

inject 层（tier 3）：eval（awaitPromise 缺省开；js 为纯 JS）。

### 3.2 目标定位与可达性（click / hover / type 单源）

解析序：

| 路径 | 机制 | 失稳形态 |
|---|---|---|
| ref | 条目携带 `backendNodeId` → `DOM.scrollIntoViewIfNeeded` + `DOM.resolveNode` → `Runtime.callFunctionOn` 取 CSS 路径 → 页内定位器取视口 rect | 节点脱离文档 → 「已失稳——elements 重取」 |
| selector | 页内定位器 `querySelectorAll`（非法选择器报 `selector 不合法`） | 无匹配 → `selector 无匹配` |
| text | 遍历 `body *`（可点容器内的子节点跳过），文本归一（空白折叠 + trim——`<button><span> 开机 </span></button>` 的 textContent 是 `" 开机 "`）：精确 = 4 分 > 子串 2（`exact:true` 只认精确）。排序：**精确 > 可见性**（可见在视口 > 可见离屏 > 不可见）> 面积小者；**表格固定列克隆**（祖先类名含 fixed + table/column/right/left——element-plus / antd 把「操作」列克隆到右侧固定区，真身在主表）与**容器**（tr / td / div …，不是点击目标）恒降到最低档。离屏真身由 click 侧 `scrollIntoView({inline:'center'})` 横向滚入 | 无匹配 → `页面中没有文本 "…"` |

可达性三判（`assertReachable`）：不可见（display:none / visibility:hidden / 零尺寸）→ 拒；禁用 → 拒（force 跳过）；`elementFromPoint(cx,cy)` 未命中本元素或其后代 → 「被遮挡（顶层元素 …）」→ 拒（force 跳过）。离屏、或被遮挡的元素先 `scrollIntoView({block:'center', inline:'center'})` 再取 rect 重判（横向滚动容器 / 固定列克隆的常态：克隆在视口、真身在右侧滚动区外）；仍被遮挡且目标在克隆里 → 回退主表真身（同文本、非克隆）；仍遮挡 → 报错（克隆场景附指路：试 selector 定位主表列）。`query` 的 matches 带 `clone:true` 标记克隆条目。

### 3.3 页面管理（会话 → 标签页栈）

| 项 | 规格 |
|---|---|
| 隔离粒度 | `convTabs: conversationId → targetId[]`（末项 = 活动页）；`lastElements` 按会话存；无 conversationId 的调用落 `_` 桶 |
| 浏览器 | 仍是一壳一代（cr-1798 所有权语义不变）；多会话共享浏览器、各有活动页 |
| auto-attach | boot 末 `Target.setAutoAttach(autoAttach, waitForDebuggerOnStart:false, flatten)`；新 page target **恒先 `Runtime.runIfWaitingForDebugger`**（cr-1954：Edge 对浏览器级 auto-attach 的新 target 扣住等放行——事件回报 `waitingForDebugger:false` 不可信；不放行 = window.open 弹窗停在 about:blank、opener 的同步调用永不返回）；打开者是某会话活动页（`openerId` ∈ `createdTargets`）→ 弹窗跟随切为该会话活动页；否则只登记（`tabs` 可见、`select` 可附着）不抢 |
| 附着 | `CdpPage.attach(client, sessionId, targetId, options)`：与 open 同一域启用链（Page/Runtime/Network/Log/DOM）；弹窗与自建页同一视口策略（后台 = 仿真视口；有界面 = `viewport:null` 跟随窗口，cr-1954），用户已开标签页恒 `viewport:null`；locale / 时区覆盖对 window.open 弹窗报 `already in effect` 视为已到位（弹窗继承 opener 的覆盖，Chromium 按 target 记该状态）；设备度量参数单源 `deviceMetricsParams`，运行时 `setViewport`（resize）同此边界；登记后 `where()` 刷 url（attach 窗口期事件未路由） |
| tabs | 列表过滤浏览器内部页（edge:// / chrome://），按 targetId 排序确定化；`select:n` 附着 + 切换（栈内已有则提到栈顶）；`closeTab:n` 关闭 |
| 自建 target 窗口期 | `pending` 集合 + `creating` 计数：auto-attach 对自建 target 的镜像会话延后到 `flushDeferred`，防重复附着；`adopting` 集合：attach 在途的 target 不重复附着（同一弹窗会再收到 opener 会话镜像的第二次 attachedToTarget） |
| 起始页收编（cr-2037） | launch 自己拉起的浏览器自带一个 about:blank 起始页（cr-2022 顶掉 Edge 的 newtab）；boot 末 `setAutoAttach` 也在自建窗口期（`creating`>0）——既有 page 的会话先进 `deferred`，从中认出起始页（page / about:blank / 无 opener）按自建页同款视口附着、登记 `createdTargets` + 预备页，首个 `openPage` 消费它而非 `createTarget`（有界面 login 窗口不再多一个空白页签，headless 少一个渲染进程）；页面销毁即弃（`dropPage`）；reuse 在役浏览器 / endpoint 不收编；附着失败 = 本代照旧自建 |
| teardown | 外接：`detachExternalBrowser(client, ours)` 只收 `createdTargets`（含弹窗）——用户自己开的页不动 |

### 3.4 检查点（risk 面）

| 检查点 | 条件 | 处置 |
|---|---|---|
| 本地文件（cr-1712） | 任一 open 目标归一后 `file:` | `ask` |
| 登录态跨源（cr-1813） | `carriesIdentity()`（持久 profile——缺省开启，仅 ephemeral 除外）× 目标 origin ≠ 当前页 origin × 非本机 × 非 file | `ask` |
| 开登录窗口（cr-1816） | `action === 'login'` | `ask`（开可见窗口 = 请用户介入） |

分工：risk 只回答「要不要弹审批卡」，粒度落在导航（open）；页内动作归层级门禁（observe ⊂ manipulate ⊂ inject）。本机地址（localhost / 127.0.0.1 / [::1]）不设卡——开发验证是主工作流。首次目的地（尚无当前页）同样 ask：登录态下去哪一站由操作者点头。

### 3.5 结果回显纪律

steps 回显不带 `params`（摘要从结果字段派生：`clicked` / `typed` / `pressed` / `url`）；`withElements` 的索引回带由调用方决定（token 成本显式）；open 的 excerpt 200 字、read 默认 8000 / 上限 20000 + offset 分页；logs 文本 400 / URL 200 截断。

## 四、与代码的映射点

| 文件 | 职责 |
|---|---|
| `packages/ac-cdp-core/src/page.ts` | `CdpPage.attach` / `goHistory` / `reload` / `locate`（页内定位器）/ `pathOfBackend`（ref 重解析）/ `annotate`·`unannotate` / `press`（修饰键）/ `scroll`（方向）/ `setViewport`（运行时改视口，cr-1831）/ `evalExpr`（awaitPromise 缺省开）；dialog 事件入缓冲；`frameNavigated` 跟踪 `url` |
| `packages/ac-cdp-core/src/perceive.ts` | `extractElements(doc, viewport, {all,max})` 视口坐标（bounds − scrollOffset）/ 交互性（标签 / onclick / tabindex≥0 / 交互 role / cursor:pointer）/ `backendNodeId` 条目；`serializeElements(refs,{coords})`；`signatureOf`；`extractText(doc,maxLen,offset)` |
| `packages/ac-cdp-core/src/protocol.ts` | `CdpSnapshotDocument.scrollOffsetX/Y`、`layout.styles`、`CdpFlatNodes.backendNodeId`、`CdpTargetInfo.openerId` 词汇 |
| `packages/ac-browser/src/browser.ts` | 会话页管理（convTabs / pages / sessions / createdTargets / pending）、auto-attach 与弹窗跟随、`resolveTarget` + `assertReachable`、`runUnlocked` 19 动作、`carriesIdentity` / `currentOrigin` 读口 |
| `packages/ac-browser/src/index.ts` | `ACTION_TIER`（query / back / forward / reload / resize 归 observe）、schema、`crossOriginWithIdentity` risk 自评、steps 回显 |
| `packages/ac-client-ui-browser/client/ToolResult/ToolResultBrowser.vue` | query 结果块、back/forward/reload 元信息、steps 摘要改读结果字段、截图预览（单动作 / 批量共用，按 relPath 记状态） |
| 测试 | `ac-cdp-core/tests/perceive-viewport.test.ts`（坐标系 / 交互性 / FORM / offset）、`page-input.test.ts`（修饰键 / awaitPromise / scroll / attach / setViewport）、`ac-browser/tests/browser-origin.test.ts`（跨源 / tabs select / resize 不动用户页 / wait 轮询，fake ws）、`browser-actions.integration.test.ts`（真实浏览器全链路） |

## 五、裁决记录

| 裁决 | 依据 |
|---|---|
| ref 失稳用 backendNodeId 当帧重解析，不做世代号 | cdp-plan §10 原拟「backendNodeId 缓存 + 世代失效标记 + 级联重解析」；实测 `DOM.resolveNode` 对脱离节点即报错，重解析本身就是校验——世代号与级联链（hash → xpath → AX）是对它的冗余近似，且 DOMSnapshot 不含 backendNodeId 之外的稳定指纹 |
| 坐标在 perceive 层换算到视口系 | DOMSnapshot 的 bounds 是文档坐标、`scrollOffsetY` 同在文档上——相减是纯函数可单测；click 侧仍按 backendNodeId 重取（两次快照之间可能滚动），索引坐标只作截图标注与 `coords` 回显 |
| 交互性增认 cursor:pointer | 框架 addEventListener 挂的点击在 DOM 属性上不可见；`computedStyles:['cursor']` 一次请求即覆盖 Vue/React 应用的大半可点目标，代价是一个样式值 |
| 文本定位排序：精确先于可见性；克隆与容器降到最低档（cr-1815） | Agent 实测反馈（AutoDL / element-plus）：「开机」精确命中 button 但在视口外，而 tr / 容器只是子串命中却在视口——可见性优先会让离屏真身永远排在容器之后；固定列克隆在视口里可点但点的是「看」的那份，真身才是意图目标 |
| 页面按会话隔离到标签页粒度，不做浏览器上下文隔离 | 一壳一实例（activation.lock）多会话并行是既有形态；标签页级隔离消除索引互踩与页面互抢，cookie 共享与「并行任务共享登录态」限制（browser-connection-modes §五）一致 |
| 弹窗跟随按 opener 归属，用户自开标签页只登记 | 跟随是工作流需要（OAuth / target=_blank）；用户手开的页不是 Agent 的活动页，抢过来 = 人机互踩 |
| auto-attach 的 target 恒先 `runIfWaitingForDebugger`，不信事件回报的 waitingForDebugger（cr-1954） | 真机矩阵（Edge 159）：浏览器级 auto-attach 开启时 window.open 弹窗被扣住、opener 同步调用不返回（click / eval 一起超时）——`waitForDebuggerOnStart:false` 与事件 `waitingForDebugger:false` 都不改变它，立即 detach 也不放行；唯一解是 runIfWaitingForDebugger。非等待态下 no-op，恒发无代价（Playwright 同款） |
| 有界面不套仿真视口（cr-1954） | login 交接窗是给人用的：页面跟随窗口尺寸是用户对「窗口」的全部预期（反馈：窗口拉大缩小页面不动）；仿真视口是给后台 Agent 的确定性布局（elements 坐标 / 截图）——按形态分流，resize 显式给尺寸仍可仿真 |
| login 已是有界面时不重拉；url 可省略沿用当前页（cr-1954） | 重拉 = 整窗重开 + 页面重新加载，用户填到一半的表单与 SPA 内存态全丢（反馈「页面回到更早的默认页面」）；窗口已在，剩下的事只是切前台 |
| 登录态检查点落在 risk 面的导航粒度 | 层级门禁是行为级（能做什么），「去哪个站」是数据级（去哪）；前者不能表达后者，后者用 risk 弹卡一次即可，页内动作不重复弹 |
| wait 轮询改 Node 侧 | 原 MutationObserver 注入受单命令超时（35s）约束；交接要等几分钟。Node 侧 250ms 轮询 + `evalExpr` 单次短求值，`waitedMs` 如实回报 |
| `type` 缺省替换 | 账本语义：`type` 的调用意图九成是「填入此值」；追加是显式 `append:true` |
| steps 回显裁 params | 结果字段已含摘要（clicked / typed / pressed / url）；逐条回显参数只是重复上下文，批量 20 步时尤甚 |

## 六、未采纳 / 后续路线

| 路线 | 裁决 |
|---|---|
| `handoff` 独立动作（挂起回收 + 通知用户） | 并入 `wait`：条件等待期间已挂起空闲回收、上限 10 分钟；需要更长等待再评估 |
| WebUI 侧 screencast 实时画面 | M4「UI 实时观察」；需事件目录（browser/* 事件）与前端行配套，另立 CR |
| endpoint 模式下 `tabs` 附着用户已开页 | 已落地（`select:n`，不覆盖视口）；与用户操作的互斥（人正在点的页被 Agent 接管）未裁决——当前靠 `attached` 标记可见 |
| 跨源检查点扩展到 click 导致的导航 | 页内点击跳转的 origin 不可预知（短链 / 重定向）；审批只能在动作前——先观察，登录态下的误跳再议 |
