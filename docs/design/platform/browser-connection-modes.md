# browser 连接模式与登录态（browser-connection-modes）

> 性质：域深设计——browser 工具如何连上浏览器（launch / profile / endpoint 三态）与各自的连接所有权；「需要登录的站点绕不过去」的裁决面。
> 状态：现行 · cr-1798 2026-12-17 成文（[browser-cdp-plan](../archive/platform/browser-cdp-plan.md) M4「登录态持久 profile」的落地档案；伴生扩展路线见 §六）；cr-1814 2026-12-17 增 `headless` 显式开关（登录后后台运行）。
> 读者：改 `ac-browser` / `ac-cdp-core` 连接与生命周期代码的人；要给 Agent 配置登录态的操作者。

## 一、设计目标

| 项 | 内容 |
|---|---|
| 根因 | 每代浏览器 = 全新 `--user-data-dir` + headless + 关闭即删目录（cr-1707 按代目录）——登录态无处落（无痕）、无人能登录（无界面）、落了也留不住（删目录）。三者叠加，登录站点在 browser 工具面前恒不可达 |
| 目标 | 一个「连接模式」设置，按**连接所有权**分三态：一次性（现状）/ 持久登录 profile / 外接浏览器——后两者带登录态；所有权语义决定 teardown 能做什么（关进程 / 删目录 / 只断连接） |
| 归位 | 模式解析 = 纯函数（`resolveConnection`，per-Agent 设置覆盖行 options 基线）；所有权收尾 = 纯库两函数（`closeBrowserSettled` / `detachExternalBrowser`）；设置声明 = `agentConfig` 单元 `browser`（[global-config-declaration](global-config-declaration.md) §八）；不新增服务、不新增行、不新增事件 |

非目标（显式缩水，勿顺手恢复）：不借用用户日常 Chrome 默认 profile（Chrome 136+ 默认目录静默忽略调试端口——伴生扩展是唯一路径，§六）；不做 cookie 导入（localStorage 令牌 / 设备绑定站点失效，且凭据落文件）；不做浏览器上下文隔离（cookie / storage 按 Agent 共享——页面按会话隔离到标签页粒度为止，见 [browser-interaction-loop](browser-interaction-loop.md) §3.3）；不隐藏 endpoint 模式用户自己开的调试口（那是用户的暴露面，文档陈述不代管）。

## 二、三种连接模式

| 模式 | 浏览器来源 | 缺省有界面 | 所有权 | teardown | 登录态来源 |
|---|---|---|---|---|---|
| `launch`（缺省） | 本进程 spawn，`browser-profile/p-<pid>-<序号>/`（cr-1707） | 否 | 全拥有：进程 + 目录 | 关闭协议 + 删目录 | 无（一次性） |
| `profile` | 同目录在役即复用，否则 spawn；`browser-profile/login-<agentId>/` | **是**（人要能在窗口里登录；`headless` 可改） | 拥有进程、**不拥有数据** | 关闭协议，目录留存 | 该 profile 的 cookie / localStorage |
| `endpoint` | 用户自启的浏览器（`--remote-debugging-port` + 自定义 `--user-data-dir`），经浏览器级 ws 端点直连 | 由用户 | 只拥有连接 + 自己开的标签页 | `Target.closeTarget` + 断 ws；**永不 `Browser.close`、不杀进程** | 该浏览器的 profile |

目录按 Agent 锚定：一 Agent 一壳（`activation.lock` 单例）一 `BrowserService` 实例 = 单拥有者，同目录不存在两个控制方。

## 三、终态规格

### 3.1 设置面（per-Agent 单元 `browser`）

| 字段 | 形状 | 说明 |
|---|---|---|
| `mode` | enum `launch` / `profile` / `endpoint`，缺省 `launch` | Agent 设置「行配置 → 浏览器行 → 连接模式」下拉；全局默认层同键（派生组落「浏览器」节，节声明随组同居） |
| `endpoint` | string，`^wss?://\S+$`，留空 = 未设置 | endpoint 模式的浏览器级 ws 地址（该浏览器 `/json/version` 的 `webSocketDebuggerUrl`） |
| `headless` | boolean，留空 = 按模式缺省（profile 有界面，其余无界面） | **登录后后台运行**（cr-1814）：窗口不显示、浏览器在后台跑。登录态是磁盘上的 profile，不依赖窗口在场——典型用法是「有界面登录一次 → 打开此项 → 之后 Agent 带登录态后台操作」。`true` 任何模式都无界面、`false` 任何模式都有界面（调试）；endpoint 模式下无意义（浏览器由用户保持打开） |

生效时机 = 下次浏览器启动（惰性拉起：`close` 或空闲回收后的首次调用现读设置）——运行中的一代不中途切换。取值链含工作区层（cr-1812）：`settingsOf(agent, 'browser', cid)`，cid = 发起本次冷启动的会话；同 Agent 其余会话沿用已拉起的那一代（一壳一实例 = 单拥有者），不做按会话隔离。行 options 基线：`mode` / `cdpEndpoint` / `headful`（装配轴，测试与 CLI 直连形态用）；`agentId` 由 `ac-shell-rows rowOptionsFor` 注入（设置读取 + 持久目录锚），无身份时不读设置。

### 3.2 解析序（`resolveConnection`，纯函数）

`mode` = 设置值（合法）> 行 options 显式 `mode` > 给出 `cdpEndpoint` 即 `endpoint` > `launch`；非法设置值回落基线并 warn（fail-soft，不砸 boot）。`endpoint` = 设置值（非空）> `cdpEndpoint`。`headful` = 设置 `headless`（布尔，取反）> 行 options 显式 `headful` > 模式缺省（`profile` 有界面）；非布尔设置值回落并 warn。endpoint 模式缺端点 fail-loud 指路设置面。

### 3.3 在役复用（`launchBrowser({ reuse: true })`）

目录的 `DevToolsActivePort` 在场、其浏览器仍应答且 ws 路径逐字相符 → 直连不 spawn（Chrome 单例：同目录再 spawn 只会在旧实例里多开一个窗口）。硬退壳留下的同目录浏览器由此被本壳**接管**（此后 teardown 照常关闭协议；强制树杀前的身份核验认 `--user-data-dir=` 命令行，与拉起时同参）。无在役浏览器时先删陈旧端口文件再 spawn——否则探活轮询先读到死端口空转到超时。

### 3.4 外接收尾（`detachExternalBrowser`）

只收自己开的标签页（`Target.closeTarget`，best-effort）+ 断 ws。`Browser.close` 是拥有者的权利：对不属于自己的浏览器发它 = 关掉用户的浏览器。

### 3.5 数据根分层

`browser-profile/` 家目录内两种耐久性：`p-*` 第三层运行态（按代回收，随时可丢）；`login-*` 第一层附件（登录态——必须备份，[data-root-layers](../assembly/data-root-layers.md)）。`sweepStaleProfiles` 只认 `p-<pid>-<序号>` 名形，`login-*` 天然不在按代回收之列。

## 四、与代码的映射点

| 文件 | 职责 |
|---|---|
| `packages/ac-browser/src/defaults.ts` | 单元名 / 模式枚举 / 缺省常量（入口与声明模块同引的纯数据） |
| `packages/ac-browser/src/global-config.ts` | `agentConfig` 声明（单元 `browser`：`mode` / `endpoint`） |
| `packages/ac-browser/src/browser.ts` | `resolveConnection` 解析 + `doBoot` 三态分支 + `teardown` 按所有权收尾 |
| `packages/ac-cdp-core/src/launch.ts` | `launchBrowser({ reuse })`、`loginProfileDir`、`detachExternalBrowser` |
| `packages/ac-shell-rows/src/index.ts` | `rowOptionsFor(dataRoot, agentDir, agentId)` → `browser: { dataRoot, agentId }` |
| `packages/ac-host-rows/src/data-root-audit.ts` | `browser-profile` 分层注释（`login-*` 必须备份） |
| 测试 | `ac-browser/tests/browser-connection.test.ts`（解析 + fake ws 所有权）、`browser-modes.integration.test.ts`（真实浏览器三态）、`ac-cdp-core/tests/launch-reuse.integration.test.ts`（在役复用） |

## 五、安全姿态与已知限制

- **inject 层级 × 登录态 = Agent 以用户身份操作站点**：模式是操作者在 Agent 设置里的显式决定（缺省一次性），字段说明明示风险；行为门禁仍是 browser 层级（observe ⊂ manipulate ⊂ inject）。
- **登录态跨源检查点（cr-1813）**：profile / endpoint 模式下 `open` 到与当前页不同 origin 的非本机地址 → risk `ask`（审批落在导航粒度，页内动作归层级门禁；本机开发地址不设卡）——「去哪个站」由操作者点头，规格见 [browser-interaction-loop](browser-interaction-loop.md) §3.4。
- **暴露窗口不变**：持久 profile 的浏览器仍按需拉起、空闲回收（cr-1707 口径），调试口绑 127.0.0.1 随机端口、ws URL 不落日志；变的是磁盘多了一份登录态（与用户自己的 Chrome profile 同级别）。`headless` 不改变暴露面（窗口可见与否与调试口 / 登录态落盘无关）。
- **后台运行 × 登录失效**：headless 下页面要求重新登录时 Agent 只能对着登录页——字段说明指引「暂时关闭此项、在窗口里登录后关回」；没有通用的「是否已登录」判定，不做自动切回。
- **纯 session cookie（无过期时间）随浏览器关闭丢弃**：Chrome 行为，不代管；「记住我」类站点的持久 cookie 跨代留存。需要常驻窗口的场景用 endpoint 模式（浏览器由用户保持打开）。
- **endpoint 模式的端点无认证**：用户自开的调试口对本机其他进程同样可达——建议专用 profile 目录（不要用日常默认目录——Chrome 136+ 也开不了）且端口不外露。
- **并行任务共享登录态**：同 profile 的所有会话共用一份 cookie jar，切换账号会互相覆盖（与腾讯 BrowserSkill 同款限制）；页面按会话隔离到各自的标签页，但同一站点仍是同一登录身份。
- **弹窗与新标签页**：页面打开的弹窗 / target=_blank 自动跟随为该会话活动页（cr-1813 auto-attach）；外接浏览器里用户自己开的页只登记不抢，`tabs select:n` 可显式附着。

## 六、未采纳 / 后续路线

| 路线 | 裁决 |
|---|---|
| 伴生浏览器扩展（腾讯 [BrowserSkill](https://github.com/Tencent/BrowserSkill) 路线：MV3 扩展装进日常浏览器，`chrome.debugger` 按 tab 附着 CDP，Agent Window + 借用标签页确认） | 能用日常 profile 的登录态与已开标签页，是「就要用我日常浏览器」硬需求的唯一路径；改动面大（扩展工程 / 分发 / 配对、`ac-cdp-core` 传输抽象、Browser 域映射到 `chrome.tabs/windows`、debugger 权限面评审）——本轮不做，需求出现时另立 CR |
| cookie 导入（导出文件 → `Storage.setCookies`） | 不做：localStorage 令牌 / 设备绑定站点失效，凭据落文件 |
| endpoint 模式附着用户已开标签页（`tabs` select / borrow） | 已落地（cr-1813：`tabs select:n` 附着，不覆盖用户窗口的视口）；与用户正在操作的页面的互斥未裁决——`attached` 标记可见，先观察 |

## 七、裁决记录

| 裁决 | 依据 |
|---|---|
| 三态合为一个「连接模式」而非两个独立特性 | 三态的差别本质是所有权（谁能关进程 / 删目录），同一根因（登录态留不住）的两个面（登不了 / 留不住）分别由 profile（有界面）与 endpoint（复用用户已登录浏览器）覆盖；一个解析函数 + 一处分支，比两套开关少一个走散面 |
| 设置归 per-Agent 单元 `browser`（`agentConfig`），不归行 `configKeys` | 连接模式是 Agent 的行为参数（是否带登录态操作网页），per-Agent 面唯一声明面是 `agentConfig`（cr-1760）；行 options 保留为装配基线（测试 / CLI 直连形态） |
| profile 目录按 Agent 锚定、不按会话 | 壳按 Agent 单例（activation.lock）→ 目录 = 单拥有者，无需跨进程锁；按会话锚会让登录态碎片化且与「登录一次长期复用」相悖 |
| 持久 profile 仍走空闲回收，不做常驻 | browser-cdp-plan §6「勿引入常驻 profile 削弱暴露窗口」——登录态落盘即可跨代复用，常驻只增加暴露面 |
| headless 是显式开关，不改 profile 缺省有界面（cr-1814） | 缺省有界面是首次登录的前提（cr-1798 裁决）；登录后要不要后台是操作者的节奏决定——「有界面」与「持久」本是两个正交属性，此前绑在一起只是因为缺省恰好重合 |
| 复用在役浏览器而非拒绝启动 | 硬退壳留下的同目录浏览器无法被别的壳回收（目录名不在按代回收名形内）；拒绝 = 用户必须手杀进程才能恢复。接管后所有权明确（本壳关闭它） |
| 外接浏览器 teardown 只断连接 | `Browser.close` 对不属于自己的进程是越权——此前测试注入端点路径也会发它（fake 服务器无害，真浏览器会被关掉），本 CR 一并修正 |
| 新开「浏览器」设置节承载派生全局组（能力与行为区，order 18） | 通用节只留跨域项是落点分布锁里的用户裁决（declared-field-write.test.ts ②：通用 = 开发者模式 + 时区）——连接模式是浏览器域参数，落通用违反该裁决；order 18 落在技能 17 与协作与委派 19 之间（cr-1771 避让同区已占用 order） |
