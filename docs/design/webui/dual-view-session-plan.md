# 多 Agent 会话双视图设计（dual-view-session-plan）

> 性质：实施计划——多 Agent 会话前端展现的形态泛化与双视图（IM 投递事实投影 × 轨迹 run 因果投影）设计：背景根因 / 终态规格 / 分批切分。
> 状态：已实施 · cr-1324 2026-11-25（设计提案落档；批次 P1-P6 见 §四状态板）· **cr-1547 2026-12-03 域分工收口：IM 视图 = user 账本直读、轨迹视图 = agent 账本（§1.2 / §2.1 / P7）**。
> 读者：动会话读面 / feed 前端 / send_agent 工具面 / user 桩的开发者。

## 一、背景与根因

### 1.1 问题

多 Agent 会话（群聊、agent⇄agent、subagent）的前端展现有两个结构性病灶：

1. **形态特判层积**：存储 / 投递 / 键词法 / fold 投影四层已形态无关（single / pair / 群成员流全是标准桶），但读面三口分立（`session/history`、`fetchPairHistory`、`group/history`——各持合并逻辑），前端 `DialogKind` 三态特判散布（`convergeDialog` / `scheduleSettlementReload` / `showInbound` 的 `kind === 'group'` 早退）。泛化缺口不在地基，在读面与分区。
2. **并行 run 交错**：群聊消息并行投递到各成员流，run 在时序上相互交错。线性时间流把 N 条无因果关系的 run 链压扁成一条伪因果链（A 的第 3 步与 B 的第 2 步之间无因果关系，却按 wall-clock 交织）——混乱是投影选择的失败，不是数据的失败。

### 1.2 关键裁决（设计立场）

群现状 = **IM 视图的原型**：`group/history` 消费投递事实（入站行 + post 行），是「最初的群聊构想」的残余形态——它不是残缺的轨迹视图，是被当成唯一形态的另一种合法投影。由此终态不是「把轨迹塞回群的线性流」，而是**同一日志 × 两档投影可切换**。

**域分工事实（cr-1547 用户裁决 2026-12-03）**：两档投影各对应一本账——**IM 视图 = user 账本**（`agents/user/sessions/<id>/`：出站行 + 入站行，投递事实流）、**轨迹视图 = agent 账本**（`agents/<agent>/sessions/<id>/`：终稿 + journal 步 + 注入卡）。cr-1344/1485 已把 user 域铺成完整投递流（双向恒落），IM 读面由此不再过滤 agent 账本（白名单/排除法双模退役），直读 user 域；群同形——群 IM 账本 = `agents/user/sessions/<gid>/`（user 群发出站行 + 成员**发言**入站行，user 桩唯一写者；**成员终稿不进群账本**——终稿 ≠ 投递事实，cr-712 广播不回投语义维持：N 成员 × 每条消息 = N 倍「保持沉默」噪声，且广播回投易诱发会话风暴），`group/history` 撤成员流合并。双视图 = 两个域的账本，不再是同一账本的两档过滤。

### 1.3 深挖实证（2026-11-25，cr-1324）

| 事实 | 出处 | 对设计的影响 |
|---|---|---|
| `send_agent(to:'user')` 已放行（M18）——工具不拒绝、返回引导语 | `ac-collab-tools/src/index.ts` L277-299 | 无需改工具校验面 |
| 出站行落 **agent 域账本**（`deliverRow`，`agent_id=sender`，requestId 锚） | `ac-shell-conversation/src/service.ts` L471-499 | agent 侧事实已在盘——IM 读面 user 侧无需新落盘 |
| user 桩收信面纯通知（cr-973 起 viewer 停写——「本桩不再写任何消息文件」） | `apps/host/user-stub.ts` 头注 | **消息本体零落 user 侧** = 唯一真实存储缺口 |
| 非回信信封（`payload.run` 缺席）已发 `router/message-received` 直播帧 + 未读 | user-stub `receive` + host-web L167-181 | IM 直播与未读机制已有雏形 |
| `projectUserReplay`（cr-973）user 视角投影：双端账本并读、行时间戳归并——**会吐出 `send_agent(to:'user')` 的出站行** | `ac-ledger/src/project.ts` L77-93（`agent_id !== 'user'` 的 agent 自著行全投） | IM 读面挂点 = 现有单源投影，不是新写 |
| singles 注释与 user-stub 注释矛盾（「写同类目录」vs「不再写」） | `singles-row.ts` L395 vs user-stub 头注 | 注释陈旧面，实施批顺手校准 |

## 二、终态规格

### 2.1 双视图定义

| | IM 视图（缺省·居民视角） | 轨迹视图（上帝视角·开发者） |
|---|---|---|
| 消费行族 | 入站行 / 出站行 / post 行 / error 行 | 步相位行 + run-end + 终稿行 + tool-call 行 |
| 语义 | 投递事实流（谁在何时对谁说了什么） | run 因果轨迹 |
| 账本域 | **user 域**（`agents/user/sessions/<id>/`——cr-1547 直读，`assembleUserImView`） | agent 域（`agents/<agent>/sessions/<id>/` messages + journal） |
| 收敛协议 | **天然无临时态**（投递行 durable 即事实） | 现行全套（run/settled 重拉 + 探针） |
| 交错 | 无（离散消息事件） | run 折叠块收纳（见 2.3） |
| 前端 | 事件到达即追加（群分区现状同款） | 现行 feed 管线不动 |

### 2.2 IM 语义闭环清单（现状 → 缺口）

| IM 语义 | 对应物 | 状态 |
|---|---|---|
| 对等身份 | user 虚拟端点（cr-1175） | ✓ |
| 消息一等 | send_agent(user) 出站行 + user 入站行（镜像投递模式） | ✓ 盘上已有 |
| 1v1 / 群 / sub | pair 桶 / 群扇出 / sub 直投 | ✓ |
| 未读 / 失败 / 撤回 | unreadStore / error 行 / deleteMessage | ✓ |
| IM 读面 | user 域账本直读（`assembleUserImView`——1v1 `view:'im'` 档与群 `group/history` 同一原语） | ✓ cr-1547（cr-1326 排除法 → cr-1332 白名单 → 直读） |
| IM 视图切换 | display 层参数 | **缺** |
| 已读回执 / 在线状态 | — | 可选缺（非阻塞） |

### 2.3 轨迹视图的并行 run 排序语义（R2 搁置项的正面回答）

1. **run 是折叠单元**：跨流排序只发生在锚点级（发言行 / run 开始 / 终稿）；步级事件收纳进块内（块内序 = 成员流内序，天然全序）。交错被限制在块级，块级交错可读（如群里多人同时说话）。
2. **展示排序确定性**：终稿行落账 timestamp 跨壳进程有毫秒抖动——排序锚定法：发言/终稿按时间粗排，**同触发（同扇出 requestId）的兄弟终稿按成员稳定序（成员表序）定序**，消解毫秒抖动。
3. **去重域与排序域分离**：跨流重复的入站行去重保留一份；成员 run 行永不去重、各归各块（现有 `byKey` 逻辑显式化）。

### 2.4 形态 × 视图补齐矩阵

| | IM 视图 | 轨迹视图 |
|---|---|---|
| single / 1v1 | ✓ im 档 = user 域直读（cr-1547） | 已有 |
| 群 | ✓ group/history = user 域群账本直读（cr-1547；写面：user 群发出站行 / 成员发言经 user 桩落 gid 桶 / 群删级联清；终稿不广播——见 §2.5） | ✓ 成员轨迹下钻（cr-1328 P4a；cr-1750 头部同一视图选择器——IM / 成员轨迹分组，下钻头可原地返回） |

### 2.5 行为契约

- **1v1 IM 契约**：IM 视图开（缺省）时注入「回复用户请调用 send_agent(user)」——机制同 GROUP_CONTRACT_TEXT（M26 注入历史尾部触发消息之前）；打扰纪律（频率约束）同 cr-1291 教训入契约。
- **可靠性兜底**：run 收束且零 send_agent(user) → 终稿自动回投为 IM 消息（兼容旧 run）+ 探针监测缺席率；缺席率收敛前不撤兜底。
- **终稿语义重分工**：终稿 = run 工作总结（轨迹回放对象）；消息 = 选择说的话。契约里显式说明，否则轨迹视图读到空壳终稿会怪。**群内推论（cr-1547 用户裁决 2026-12-03）**：成员终稿不进群 IM 流——广播信封不回投（cr-712 语义维持），群账本只收 send_group 发言；N 成员终稿 = N 倍噪声，且广播回投易诱发会话风暴。

## 三、护栏（不做清单）

- 不改存储 schema 语义（行形态不变）。~~user 侧零新落盘~~ **cr-1547 修订**：群 IM 账本落 user 域（user 群发出站行 + 成员路入站行——既有行形态，user 桩唯一写者；1v1 侧仍零新落盘）。
- 不建全局 seq 逻辑时钟（2.3 排序锚定法已覆盖）。
- 不动 LLM 回放形状（`replayTrajectory` 是上下文开关，与视图投影不同名不同义，勿共享词汇）。
- 不做虚拟滚动 / 双端分叉组件（承 cr-1298 裁决）。
- 机制注入（timer/技能/压缩轮）按 `injectSource`/`origin` 判别分流：不进 IM 消息流（防 timer 风暴淹没消息流、机制 run 终稿混入对话）。

## 四、分批切分

### 批次状态板（多会话接力进度事实源——每批开工标 ◐ + 登记该批 CR，收口标 ☑ + 回填 CR 号）

| 批 | 状态 | 内容 | 测试标准 | 验证目标 |
|---|---|---|---|---|
| P1 `group/history` fold 投影扩展 | ☑ cr-1325 2026-11-25 | 群读面成员终稿行经 fold 单源挂 steps/turnId/run/runMs（与 1v1 ViewRow 同构）；入站行恒终稿 | groups-row 新增回归例 + 定向 141 例 + typecheck/lint/deps + 双构建配对 | 群成员思维链/工具卡刷新不丢（cr-1265 §1.3 清账）；im 档/origin 分流归 P2/P4 深化 |
| P2 1v1 IM 读面 | ☑ cr-1326 2026-11-26 | fold 投影档 `view:'im'`（终稿剥 steps/剔注入卡与在途步，键族保留）+ web-api 白名单 + 前端 viewMode/toggleViewMode/头部切换按钮 + pair/single 全链路透传 | fold im 档测试 + feed-view-mode 2 例 + 全包测试 + 双构建 | 1v1 侧 IM 视图可切换；行键族同源（run/turnId 保留——双视图行身份恒同） |
| P3 IM 行为契约 | ☑ cr-1327 2026-11-26 | DIRECT_IM_CONTRACT 段（1v1 viewer 对桶 + send_agent 在场时注入——mid-run 主动通报教育，双轨并存：普通回复仍走终稿直出）；段位 356 登记 SECTION_ORDER；缺席探针裁决不加（契约效果属产品观测非正确性，兜底 = 现状 postReply 机制天然在场） | 契约段判定 3 例 + 全量 3756 例 | 零 send_agent 的 run 终稿仍达 user（postReply 现状保证）；契约教育增量能力不破坏现状回复 |
| P4 群轨迹读口（R2 解冻） | ☑ cr-1328 2026-11-26（P4a）；P4b 群直播过程流留观 | P4a：fetchPairHistory convKey 原序键 + openMemberStream + 群头「成员轨迹…」下拉 → openPairView(gid, member) 只读视角（思维链/工具卡/折叠栏全套复用）；P1 已解历史面（steps 随 group/history 刷新不丢） | member-trace 2 例 + 411 例 + 双构建 | 群成员思维链/工具卡下钻可见（历史面 + 下钻面）；P4b（群内直播过程流）按裁决留观——串台史风险 + P1 历史面已解主诉求 |
| P5 读口泛化收口 | ☑ cr-1329 2026-11-26（定界裁决：本批不做） | 核对结论：pair 读口已并 session/history（fetchPairHistory = 薄包装）；group 合并器保持独立（多流合并语义——不是待并债务）；DialogKind 群特判保留 = P4b 留观的正确事实表达（群无 run 临时态，早退仍正确） | 定界裁决记录 | 群特判退役的前置条件 = P4b；为做而做的泛化违反体量克制（写完即精简原则） |
| P6 语境路由完成体 | ☑ cr-1339 2026-11-26 | send_agent(user) 按 call.conversationId 键形归一落桶：uuid 形 → single 桶直投（修错桶 bug——此前 pairKey 落 1v1 对桶，mid-run 通报静默丢失）；群语境 → fail-loud 引导 send_group；agent~agent 委托桶 → fail-loud 拒绝（用户裁决：中途向用户冒话语义未定义）。send_group group_id 缺省化（群语境缺省当前群）。DIRECT_IM_CONTRACT 判据扩 uuid 形。直播/未读轴同批归一（host-web + 前端 unreadStore——single 桶未读不再误记对桶轴）。**send_user 新工具方案否决**（双通道歧义 + 静态 schema × 多态行为错配）。cr-1342：collab-tools 行升基础行集（预设模板 + 存量 patch）并改名 **messaging-tools** | context-routing 11 例 + direct-im 扩 2 例 + 全仓 unit + 双构建 | single 会话 IM 视图即时可见 mid-run 通报；群内误用显式报错自愈；**委托桶拒绝于 cr-1554 推翻** |

| P7 IM = user 账本（域分工收口） | ☑ cr-1547 2026-12-03 | 1v1 im 档撤白名单/排除法双模 → user 域单域投影（`assembleUserImView`/`foldUserIm`）；群 history 撤成员流合并 → user 域群账本直读（写面补齐：user 群发出站行 `UserStub.writeOutbound` / 成员**发言**经群扇出补投 user 端点落 `agents/user/sessions/<gid>/`〔终稿不广播——`replyTargetOf` 维持 null，cr-712 语义；首稿曾改道 user，用户裁决回退〕/ 群删级联清；群帧+未读归宿主 user 桩桥接面）；ask 作答补 user 域出站行（face-shell `interaction/reply`，正文 `answerLines` 单源）；cr-1325 steps 展开退役（思维链归成员轨迹下钻）；存量无 user 域行会话 im 档为空（无迁移、无回退——轨迹档照常） | fold im 档 3 例 + groups-row 4 例 + e2e-user 群账本 + face-shell 作答 + 前端转换 3 例 + 全仓 unit + 双构建 | 双视图 = 两域账本：IM = user 账、轨迹 = agent 账；`delivered` 不再是 IM 行集判据（注入行 true 仍为 cr-1345 回放原文档判据） |

| P8 群 IM 契约重申 + env-pulse 门控 | ☑ cr-1550 2026-12-03 | `GROUP_CONTRACT_TEXT` 解冻：补「终稿 ≠ 群消息（只有 send_group 是对群说话）/ 沉默 = 不写终稿不空转」——调研结论：引导文本未丢，是 cr-712 终稿回投期间「直接输出不会发到群聊」为假、模型轨迹习得直答，cr-1547 机制纠回后契约须重申；env-pulse `[系统状态]` 注入门控 = restart_host/restart_shell 工具面在场（开发场景专属——此前每条群消息 ×N 成员各注一份）。广播抑制扩散裁决：不抑制（设计行为，短时多 run 前缀稳定即可） | env-pulse 8 例 + messaging-tools/core-utils + 全仓 unit + restart_shell | 群成员回到 send_group 说话；「嗯。」类空转终稿消失（观察期） |

| P9 委托桶私信 user 放行 | ☑ cr-1554 2026-12-03 | 推翻 P6 的「a~b 委托桶 → fail-loud 拒绝」：委托会话里 `send_agent(to:user)` = **主动私信用户**，与 `self~self` 自会话同语义——落 `pairKey(from,user)` 对桶（用户在与该 Agent 的 1v1 里看到），终稿仍回发起方不变。拒绝分支删除；`DIRECT_IM_CONTRACT` 注入面扩到委托桶（文案如实：终稿送达发起方、私信送达 1v1），群在册语境仍排除（归 GROUP_CONTRACT；群服务缺席的同形键按委托桶同路——键面不可辨）。群内 `send_agent(user)` → 引导 `send_group` 不变 | context-routing 4 例替换 + direct-im 2 例改写 + messaging-tools 26/26 | 委托任务中途可向用户通报进度（此前只能靠终稿） |

| P10 头部视图选择器归一 | ☑ cr-1750 2026-12-15 | 轨迹⇄IM 二元开关（`.view-switch`）与群头「成员轨迹」原生下拉合并为单一 kit `Select`（模型 = `header/viewSelector.ts` 纯派生：直答 / 独立会话两档〔值 = feed viewMode 原词〕/ 群 = IM + 「成员轨迹」分组〔cr-1722 组协议〕）；成员下钻只读头沿用群选项集（`ui.pairView` 携 `members`）、当前项 = `member:<id>`——**修：下钻后头部无返回控件**（此前唯一回路 = 侧栏重选群〔`exitOverlays` 同值重选边界〕，群行已高亮时不可发现）；feed `toggleViewMode` → `setViewMode(dialogId, mode)` 显式目标档（同档 no-op） | view-selector 4 例 + feed-view-mode 同档 no-op 1 例 + ui-store 下钻上下文 1 例 + 全仓 unit + 双构建 | 三种形态一个控件；下钻头选「IM 视图」= 返回群聊、选其他成员 = 换成员；真实 agent 对不画选择器 |

顺序依赖：P1 → P4 可并行；P2 → P3 顺序；P5 最后（P1-P4 稳定后收口）；P7 独立（P2/P6 铺好 user 域双向行后收口）；P8 承 P7（终稿不进群账本 → 契约须重申）；P9 修正 P6 的一条裁决；P10 独立（P2 / P4a 的控件面归一）。

## 五、风险与开放项

| # | 项 | 说明 |
|---|---|---|
| 1 | 直播帧广播面 | 群成员过程帧的服务端过滤口径（`isBackgroundSender`/self-pair）需 P4b 时逐帧核对（P4b 留观 cr-1328：P1 历史面已解 R2 主诉求——群成员思维链/工具卡经历史刷新与下钻两路径可见；直播过程流解封涉串台史〔2026-09-04 幽灵消息事故〕，需求实证再做）。**cr-1331 反向半边已做**：IM 视图侧的直播过程帧**抑制**（im 档下 delta/subcall 帧不建行）+ 机制 run 终稿 origin 分流——用户裁决「IM 视图中间口述文本是无关干扰项」 |
| 2 | mid-run 主动通报 | send_agent(user) 解锁的纯增量能力（agent 中途说话）——行为面红利，契约纪律同步立 |
| 3 | 双轨终稿/消息内容漂移 | 定义为特性（终稿=内部结论，消息=选择说的话）+ UI 互跳；不是对账问题 |
| 4 | 同触发兄弟视觉归因 | 线性轴上「谁在回应哪句话」的线索（回应标记/聚拢提示）留给交互设计裁决 |
| 5 | ~~注释矛盾校准~~ | ☑ cr-1329 已校准（singles-row 头注改述 cr-973 后的事实：元数据写者 = 本行，消息流写者 = 壳侧 agent 域账本） |
| 6 | **im 档排除法 → 白名单（用户裁决 2026-11-26）** | ☑ cr-1332 已实施（2026-11-26）：写面打标（入站/出站 `delivered:true`、终稿 origin 门控 `delivered:'final'` 独特值——用户裁决便于观察；机制/notice 缺省不打标）+ 读侧 im 档会话级白名单/排除法回退双模（存量零迁移）。**cr-1344 增量**：agent→user 出站行退役（user 桩落 user 域入站行 `delivered:true`——IM 的 agent 消息从 user 域取；谓词单源 foldUserReplay 并源 projectUserReplay）。裁决与实施详情见 `im-delivered-flag-handoff.md` §2.3。**cr-1547 读面收口（2026-12-03）**：im 档改 user 域直读——白名单/排除法双模退役；`delivered` 写面打标保留（注入行 `true` 仍为 cr-1345 回放原文档判据；`'final'` = 前端徽标观察面），不再是 IM 行集判据 |
| 7 | **用户参与注入行并入 IM（用户裁决 2026-11-26——cr-1333）** | ☑ 已实施：steer 插话/ask 作答（outcome=answered）在 `loop/inject-consumed` 落账点打 `delivered:true`（词表 `USER_PARTICIPATION_INJECT`——材料注入/超时通知不打）；白名单模式注入行随值直取进 IM 档 |
| 8 | **工具面形态裁决（用户 2026-11-26——cr-1339）** | ☑ 已实施：send_user 新工具否决（双通道歧义——send_agent(user) 不收窄则选择面变大、收窄则净复杂度不降反升；工具卡静态 schema × 会话漂移行为错配；群分支无独立语义）；采纳**语境路由完成体**（to=user 落桶随会话键形归一 + send_group 缺省化 captured 群分支收益）。观察触发线不设——行为数据由 admin 定期收集分析（非 agent 自观测）。agent~agent 委托桶 fail-loud（用户裁决）。 |

## 六、运行时验证记录（2026-11-26 走查）

宿主 23:58/00:07 两次换代（P1/P2 读面）+ 壳 00:16 换代（P3 契约段）后，浏览器实测（dev 数据根 `workspace/home`，端口 3830）：

| 项 | 观测 | 判定 |
|---|---|---|
| 前端产物装载 | 页面 200 / 控制台零 error / 零失败请求 | ☑ 双构建产物正确 |
| 视图切换控件 | `.thinking-switch` 两枚（思维链 + 视图档），轨迹态标签「轨迹视图」——**cr-1338 思维链开关退役后仅余视图档一枚**（`.view-switch`） | ☑ P2 控件上屏 |
| 切换真实生效 | 点切换：标签 → 「IM 视图」，`.chain-icon` 6 → 2（轨迹折叠链按 im 档剥 steps 归并）；切回：标签复原、链恢复 6 | ☑ im 档投影端到端成立（含双向可逆） |
| 群成员下钻下拉 | 群会话内实地验证（cr-1330）：选中成员 → pair 只读视角（42 条消息 + 2 条轨迹链 / `只读` 徽标 / 标题带群名）。**走查期修掉两个真缺陷**：① 模板表达式内 TS `as` 断言致 `member` 恒空串 → `openPairView(gid, '')` → 主区掉空态（改为事件签名 `@change="openMemberTrace"`，取值与占位复位归 script）；② 下钻标题裸露内部 gid（`pairView.label` 承载群名 + header `epA` 消费）。可发现性同步改善：胶囊样式 + `成员轨迹 ▾` + hover 高亮 + tooltip | ☑ |
| 源码装载面 | `fold.ts` im 档 / `groups-row.ts` memberViewOf / `ac-collab-tools` DIRECT_IM_CONTRACT 三处均在活源码 | ☑ 装载无漂移 |

**IM 视图观感观察**（供后续调优，非缺陷）：切档后「轨迹视图」档内 6 条折叠链在 im 档归并为 2 条——终稿正文与用户行保留，说明 im 档把「同 run 的多步」正确坍缩为单条消息；若产品希望 IM 档保留「一次 run 一条气泡」的严格对应，需在 P4b 一并裁决（当前按 fold 行族投影，未做 run → 单气泡的重聚合）。

**cr-1332 白名单切换运行时验证（2026-11-26 第二轮走查）**：

| 项 | 观测 | 判定 |
|---|---|---|
| 写面打标（新壳） | 入站行 `delivered:true` / 终稿行 `delivered:'final'`（origin=viewer 门控）/ 注入行零打标 | ☑ 三点落盘 |
| IM 档白名单投影 | 纯 delivered 行集（注入卡/机制行全剔除）；用户消息 + 终稿 + error 可见 | ☑ 会话级探测成立 |
| 终稿徽标 | 「已投递 · 终稿」上屏（新会话两终稿气泡均带） | ☑（走查期修掉 display 链两处字段拷贝丢词的真缺陷——feed.ts final 物化 + ChatMessage→FeedAgentMsg 桥） |
| 存量回退 | 零 delivered 会话维持排除法（消息流完整零徽标）；混合会话 = 白名单模式旧行漏投（宁漏不误，chat 档无损） | ☑ 零迁移过渡 |
| 系统性铺开 | 宿主换代后各壳新 run 自然打标（news~news delivered=3） | ☑ 封闭集合生效 |



**cr-1750 视图选择器归一运行时验证（2026-12-15）**：双构建 + `restart_host` 后 dev 宿主走查——single / direct 两档切换、群头「IM 视图 + 成员轨迹分组」一个控件、下钻头沿用群选项集且选 IM 即回群形态、下钻头直接换成员，全程控制台零 error；窄屏未实测（CSS 结构与旧头部同，仅选择器 max-width 收窄）。截图 `workspace/home/screenshots/cr1750-*.png`。

## 七、附录：本设计的深挖证据链

| 证据 | 文件 |
|---|---|
| send_agent 虚拟端点分支（M18 放行） | `packages/ac-collab-tools/src/index.ts` |
| 壳侧 deliver 跨壳分支（出站行落 agent 域账本） | `packages/ac-shell-conversation/src/service.ts` L448-500 |
| user 桩（收信纯通知 + 非回信直播帧） | `apps/host/user-stub.ts` |
| user 视角投影单源（吐出出站行） | `packages/ac-ledger/src/project.ts` |
| 群读面合并器原型 | `packages/ac-host-rows/src/groups-row.ts` L317-344 |
| 群分区早退特判 | `packages/ac-client-ui-conversation/client/feed-core.ts` L538/552/1996 |
| R2 搁置裁决原文 | `docs/design/archive/session/session-render-pipeline-plan.md` §八/1 |
