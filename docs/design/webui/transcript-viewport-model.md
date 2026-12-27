# 会话流视口模型（transcript-viewport-model）——锚点为主状态、scrollTop 为派生量

> 性质：域深设计（提案态）——会话消息区「用户正在看哪里」的建模方式：从多个写者各自测量并补偿 `scrollTop`，改为单一视口控制器按锚点派生 `scrollTop`。
> 状态：现行 · 已实施（批 1 ☑ cr-2107 · 批 2–4 ☑ cr-2108 · 批 5 ☑ cr-2109；分批与状态见 §五）· cr-2106 2026-12-27；前序 cr-2052 / cr-2104 的前插锚定是本模型 reading 态内核的外挂形态。
> 读者：动 `packages/ac-client-ui-conversation/client/{TranscriptList.vue,useChatShell.ts,viewportController.ts,useConversationHistory.ts}` 的人，以及下一个被「滚动跳变 / 抖动」反馈找上门的人。

## 一、问题：scrollTop 是主状态（迁移前的结构代价）

视口位置只有 `scrollTop` 一个载体，「用户正在看哪条内容」是 `scrollTop × 当前布局` 的隐含派生量。每个会改变高度或改变滚动位置的 actor 都各自做一次「测量—补偿」，而测量永远慢布局一拍、scroll 事件又不带来源。

### 1.1 写者清单（迁移前）

| 写者 | 入口 | 触发 | 补偿口径 |
|---|---|---|---|
| 用户 / 浏览器钳制 | 原生滚动；内容收缩使 scrollTop 超界 | — | 被当作「外部滚动」参与方向判定 |
| 跟随引擎 | `useChatShell.followTick`（缓动 / 瞬达 / 贴底吸收） | signal 变化、发送瞬达窗 | 目标 = `scrollHeight − clientHeight` |
| scrollToBottom | `useChatShell.scrollToBottom`（auto / glide / snap） | 切会话、首载、回底按钮、发送 | 同上 |
| 窗口化补挂 | `TranscriptList.scheduleRefill` | `isUserScrolledUp` 翻真 | 贴底：`scrollHeight − clientHeight` 裸写；上翻：前插锚（锚缺席回落高度差） |
| 续拉 / 泊位复位 | `useConversationHistory.triggerLoadMore` / `loadOlder*` / `reveal` + 停靠像素复位 | 滚到顶、切回会话 | 前插锚（三处各自的高度差回落 + 身份守卫）；`reveal` = `scrollIntoView` + 像素裸写 |
| 沉降窗 | `prependAnchor.apply` | ResizeObserver 尺寸变化 | 内容坐标差 |
| 思考盒 | `Message/AssistantMessage.vue` 自带一套缓动 / 贴底 / 对账 | 流式思考 | 独立副本（同一模型抄了两份） |

### 1.2 为调和多写者长出的机制

| 机制（`useChatShell.ts`） | 作用 | 脆弱点 |
|---|---|---|
| 9 个常量 + 1 个距离函数（`BOTTOM_EPS` 240 / `TOP_THRESHOLD` 50 / `GLIDE_TAU` 80 / `GLIDE_TIMEOUT` 800 / `SNAP_WINDOW` 800 / `FOLLOW_IDLE_MS` 1200 / `USER_DELTA_EPS` 2 / `SNAP_ABSORB_MAX` 48 / `FOLLOW_ACTIVE_WINDOW` 400 / `snapDistance`） | 各路径的手感与分流 | 每条都是对「测量不准」的局部止痛 |
| `expectedScrollTop` / `lastScrollTop` / `lastScrollHeight` 对账 | 按值区分自身写入的回声与用户滚动 | scroll 事件按帧合并、异步派发：同帧用户滚动 + 程序写合成一个事件，按值对账把用户增量判为回声（cr-2104 真机：每两帧一次停顿） |
| 塌缩豁免 ×2（`onScroll` / `followTick`） | 内容收缩导致的浏览器钳制不判上翻 | 只认 scrollHeight 变小；净高度不变的帧失效（`TranscriptList.vue` 样式注释记载的「跟随永久死亡」） |
| 回声分支恢复驻留 | 程序写落底即 `isUserScrolledUp = false` | 用户上翻不足 240px 时原位校正的回声恰落阈值内——恢复驻留把用户刚滚开的距离吞回底部（cr-2104） |
| `overflow-anchor: none` | 禁浏览器原生锚定 | 原生锚定会成为「第二引擎」，与跟随写入打架 |

### 1.3 两次返工的共同结构

| 事故 | 直接原因 | 补偿口径 |
|---|---|---|
| cr-2052 续拉落地视口跳变 1.8k～3.4k px | 高度差公式把指示器出现 / 消失、视口下方 content-visibility 占位展开都算成「前插」 | `scrollTop = prevTop + ΔscrollHeight` |
| cr-2104 补挂后上滚停顿、贴底起步弹回 | 视口偏移口径下用户滚动要重基线：实测式烘入尚未吸收的位移，预测式被同帧合并的 scroll 事件对账吞掉增量；回声落底恢复驻留 | 视口偏移锚 + scroll 事件重基线 |

结构性原因三条：scrollTop 当主状态、多写者无仲裁、content-visibility 占位的状态变化比布局晚一帧（任何一次性测量都躲不开）。cr-2104 把口径改内容坐标后 140 帧零停顿，但仍是「内核外挂」——跟随引擎、补挂贴底分支、`reveal` 继续直接写 scrollTop，调和机制一个没少。

## 二、设计目标

1. 不变量可一句话陈述：reading 态锚点条目的内容坐标与视口偏移不变；following 态视口贴底。
2. scrollTop 只有一个写者；其它 actor 只表达意图。
3. 「布局变了」与「视口动了」用几何判据区分（内容坐标），不依赖 scroll 事件来源。
4. 对账、豁免、回声分支这类调和机制整体删除（负代码量）。
5. 产品手感不变：缓动、远距瞬达、发送瞬达窗口、回到底部按钮、流式贴底。

## 三、终态规格

### 3.1 状态机

| 态 | 锚 | 布局变化时 | 外部滚动时 | 进入 |
|---|---|---|---|---|
| reading | `(turnKey, contentOffset)`，常驻 | `scrollTop ← f(锚, 布局)`（按内容坐标差校正，校正后重基线） | 先按旧锚结算，再重捕为滚后的首个可见条目（同级遍历，步数 = 跨过的条目数；结算在前故不吞翻转）；落到底部阈值内 → 转 following 释放 | 外部滚动使 scrollTop 减小；泊位复位；`reveal` |
| following | 底部哨兵 | `scrollTop ← max` | 落点距底 ≤ ε 则保持；否则转 reading 并捕获 | 首载 / 切会话 / 回底按钮 / 发送 snap / 外部滚到底 |

缓动（glide）与瞬达（snap）不是态，是向派生目标的过渡模式；发送瞬达窗口退化为「上翻阅读中发送 → 立即转 following」，不再需要时间窗。

### 3.2 几何判据

记视口偏移 `v = anchorTop − containerTop`，内容坐标 `c = v + scrollTop`。

| 观测 | 含义 | 处置 |
|---|---|---|
| c 变了 | 锚点上方内容增减（前插 / 占位展开 / 思考卡收折） | `scrollTop += Δc`，然后 c 重基线 |
| c 不变、v 变了 | 视口在静止内容上移动（用户 / 浏览器钳制） | 先按旧锚结算再重捕（锚贴回视口顶）；落到底部阈值内转 following |
| following 态任何变化 | — | `scrollTop ← max` |

reading 态的校正完全不依赖 scroll 事件（ResizeObserver 承担布局侧触发）。锚**常驻**：进入 reading 即捕获首个可见条目并盯住条目容器，锚点上方任何净高度变化（前插落地、content-visibility 占位翻转、图片加载）都按内容坐标差校正；锚贴着视口顶：外部滚动时**先按旧锚结算、再重捕**为滚后的首个可见条目（同级遍历，步数 = 本次跨过的条目数）——cr-2108 两次重捕失败都是重捕在前、把触发它的布局变化吞掉；结算在前则此刻强制布局落下的翻转照样被旧锚的内容坐标差抓到。贴回视口顶换来原生滚动锚定的语义：视口内的增长（用户展开工具卡）Δ=0 不校正，首个可见条目不动、下方下移。换锚的其它时机：前插每批重持（`holdAcross`）、显式定位（泊位复位）的锚在用户首次外部滚动时换成常驻锚、锚离场（重挂换身）。观察窗只盯条目容器本身，不逐个观察锚前同级（每批重观察全部兄弟是 O(n²) observe）；代价是同帧等量一涨一缩的净零变化不可见。校正写入被最大滚动值钳制时（复位初帧锚点下方仍是占位）记住目标，容器长高后补写；用户已滚动则作废。following 态没有内容锚，只记**一个值**：视口最近已知位置（每次写入与每次外部滚动后更新）。scroll 事件值 ≈ 它 = 自身回声；否则是外部滚动，按落点判定——距底 ε 内 = 跟随，低于基线且不在底部 = 用户上翻。不跟踪 scrollHeight、无塌缩豁免：浏览器钳制恰落新最大值，天然归入跟随。实现时实锤的一条边界：基线为 NaN（切换后首帧）必须按「非回声」处理（`NaN < 0.5` 为 false，取反写法会把首帧当回声吞掉——单测抓到）。

### 3.3 actor 映射

| actor | 现状写法 | 终态意图 |
|---|---|---|
| 跟随引擎 | 每帧写 target | following 态；布局变化 → `scrollTop ← max`；缓动 = 过渡 |
| `scrollToBottom(mode)` | 直接写 | 转 following + 过渡模式（远距瞬达 / 缓动 / 立即） |
| 补挂 / 续拉 | 高度差或前插锚 | `holdAcross(change)` 跨 DOM 变更：reading 按 c 重算不测量插入高度；following 贴底 |
| `reveal` / 泊位复位 | `scrollIntoView` + 像素写 | 转 reading，锚 = `(key, offset)` |
| 用户上滚 | `isUserScrolledUp = true` | reading 捕获 |
| 发送 | snap + 时间窗 | 转 following |
| 思考盒 | 独立副本 | 同一控制器的第二实例 |

### 3.4 高度不确定性的减压

惰性渲染 ⇒ 未渲染内容高度未知 ⇒ 首次展开必然存在，锚定机制是本构的、不是补丁。能做的是让它少发生、发生时不可见：

| 杠杆 | 做法 | 效果 |
|---|---|---|
| 记忆高度 | 按轮 key 记首次渲染的自然高度，写回该项 `contain-intrinsic-size: auto <h>px` | 已见内容占位即真高，不再展开 / 收缩；只剩首见内容的一次性展开 |
| 预渲染边距自管 | IntersectionObserver rootMargin 在仍离屏时触发渲染 | 首见展开发生在可被吸收的时机，不依赖 Chrome 的 c-v 边距时序 |

### 3.5 不采用的路线

| 路线 | 不采用的原因 |
|---|---|
| 原生 `overflow-anchor: auto` | scrollTop=0 时被抑制（合成实测：0 → 0 不调，10 → 310 调）；对 content-visibility 状态变化滞后一帧（真机：停顿帧后才补调）；与跟随写入构成双引擎 |
| 虚拟滚动 | cr-1298 裁决不做（瓶颈是补挂渲染成本，非 DOM 体量）；本模型不依赖也不改变该裁决 |
| 继续加补偿路径 | 每个新 actor 都会再长一套测量——这正是本提案要终止的 |

## 四、与代码的映射点

| 现状 | 终态去向 |
|---|---|
| `useChatShell.ts`：`followTick` / `scrollToBottom` / `onScroll` / 三变量对账 / 塌缩豁免 ×2 / 9 常量 + 距离函数 | ☑ cr-2108 整体并入 `viewportController.ts`（following 态 = 底部哨兵；缓动 / 瞬达为过渡）；三变量对账 → 一个最近已知位置；塌缩豁免 ×2 与回声恢复驻留分支删除。常量未收缩——它们是跟随手感参数（缓动 τ / 瞬达窗 / 活动窗 / 静默停机 / 吸收上限），不是对账补丁，保留 |
| `prependAnchor.ts` | ☑ cr-2107 并入 `viewportController.ts`（reading 态内核：内容坐标 + RO 沉降；`pinAcross` / `release`——cr-2108 `pinAcross` 改名 `holdAcross` 并承接 following 贴底；cr-2109 锚改常驻、沉降窗改容器观察窗，静默计时删除） |
| `TranscriptList.vue`：补挂两分支补偿 / `holdAnchor` / `releaseAnchor` | ☑ cr-2107/2108 补挂两分支合一（`holdAcross` 按态分流）、`holdAnchor` / `releaseAnchor` / 裸写全部退役，组件只表达意图；窗口化补挂本身保留（cr-1286 / cr-1287） |
| `useConversationHistory.ts`：三条续拉 + 停靠像素复位 | ☑ 三条续拉改 `holdAcross`（各自的高度差回落 / 身份守卫 / 空页释放删除）；停靠像素裸写删除，复位 = `reveal(key, anchorOffset)` 转 reading |
| `viewParking.ts` | ☑ 泊位改存锚点视口偏移 `anchorOffset`（复位 = 条目内容坐标 − 偏移；像素 scrollTop 在内容上方变化后失真）；cr-230 的 msgCount 判据不变 |
| `Message/AssistantMessage.vue` 思考盒 | 控制器第二实例 |

## 五、迁移路径与验证目标

| 批 | 内容 | 验证目标 | 状态 |
|---|---|---|---|
| 1 | `viewportController.ts`（reading 态锚内核：内容坐标 + RO 沉降，`pinAcross` / `release`）收编 `prependAnchor`；三条续拉与补挂上翻分支改 `pinAcross` | 锚单测等价（会话包 622 例全绿）；TranscriptList / 控制器内无裸 `scrollTop =`（源契约测试锁）；`useChatShell` 暂保留 | ☑ cr-2107 |
| 2 | 跟随引擎归控制器（following = 底部哨兵；缓动 / 瞬达为过渡）；补挂贴底分支归 following（`holdAcross` 按态分流） | 流式贴底 / 发送瞬达 / 回底缓动手感不变（引擎测试族 shell-frame-drive / glide-card-reveal 原样通过）；`tick` 经唯一 `write` 写 | ☑ cr-2108 |
| 3 | `reveal` / 泊位复位转 reading（锚 = (key, 视口偏移)，按内容坐标落点） | 高度差回落只剩控制器内一处；泊位像素裸写删除 | ☑ cr-2108 |
| 4 | 删 `useChatShell` 对账 / 豁免 / 回声分支；`useChatShell.ts` 并入控制器 | `scrollTop =` 在 client/ 下只剩控制器 `write` 一处（源契约测试锁，思考盒独立容器除外）；对账三变量 → 一个最近已知位置；常量未收缩（手感参数，保留） | ☑ cr-2108 |
| 5 | reading 态锚常驻（进入即挂；外部滚动先结算再贴回视口顶；换锚只在重持 / 用户接管复位锚 / 锚离场）；观察窗只盯条目容器；跟随停机容差 1px | 自由上滚期间占位翻转同帧校正（真机探针逐帧跳变为零）；补挂路径零回归；沉降计时与同级观察删除（常量 11 → 9） | ☑ cr-2109 |

测试标准按改动面走验证阶梯（typecheck / test:unit / eslint / 双构建 + restart_host 真机采样）；收官只认验证目标。

## 六、开放问题

| 问题 | 现状判断 |
|---|---|
| reading 态的检测节拍 | RO 只覆盖布局侧；用户滚动期间不触发——scroll 事件作触发器即可，仍不做来源分类。是否还需 rAF 轮询视口，实施时实测 |
| 记忆高度的存储与失效 | 先只按轮 key；内容变更 / 字体 / 窗宽变化由控制器吸收一次性展开，不预判 |
| 泊位是否改存内容坐标 | ☑ cr-2108 已改：泊位存锚点视口偏移，复位 = 条目内容坐标 − 偏移（真机三轮漂移 ≤ 1px）；cr-230 的 msgCount 判据不变 |
| 自由滚动期间的 c-v 展开未校正 | ☑ cr-2109 已解：cr-2108「scroll 事件时重捕会吞掉展开」成立的条件是重捕在前——改为先按旧锚结算再重捕即不吞，锚得以常驻并贴着视口顶；真机探针（有界面窗口、用户实滚 60s / 205 格）：常驻前 76 次可见跳变全部来自占位翻转无人校正（72 次与 RO 高度变化逐像素吻合），常驻后逐帧零跳变。§3.4 记忆高度仍是减压杠杆（翻转少了校正就少），不再是前提 |
| ε 与惯性滚动 | `BOTTOM_EPS` 240 的放宽理由（cr-799，流式期距底被增量推远）在 following 锚下仍成立——跟随不再依赖用户追上底部，但「滚到底部附近即恢复跟随」的手感需真机确认 |
