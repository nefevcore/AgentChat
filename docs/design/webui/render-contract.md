# 渲染契约(render-contract)——第三阶段分析稿

> 性质:设计分析稿(待裁决项见 §六)——UI 如何从落盘事实取数投影,与回放契约彻底分面。
> 状态:**已实施完毕**(cr-1109 切片 A:bytes 派生+注册声明优先+数据面透传+skill 文案退役;cr-1110 切片 B:ViewRow 类型化+恒等化判据修正+face-shell 对齐;cr-1111 切片 C:resume 收编(none 机制词集)+直播行 agent_id 真值;cr-1112 切片 D:MessageSourceKind 开放化+as never ×2 退役;cr-1132 注入卡挂靠:ViewRow 时间全序+投影层 anchor 锚定+viewer 域归属归一+buildTurns 坍缩+face-shell 收编单源——见 inject-card-anchoring-plan.md;cr-1286:ViewRow 增词 turnId 键控拆轮——见 ../archive/session/session-render-pipeline-plan.md §四 P4-1;cr-1581:注入卡行 attachments 透传——read_image 图片注入直接渲染;cr-2140/cr-2141:消费点直播帧随带 run 键 + 首步前注入卡占位轮 + 链头合成组;cr-2164:注入帧 bytes 过壳/桥白名单 + 载入中的卡点开即按需重拉 + 注入重拉去抖——见 §2.5;cr-2188:小体积正文随帧——直播注入卡到帧即可展开,不等 500ms 去抖 + 全量首屏重拉;cr-2189:注入 bytes 正名 UTF-8 字节数(发射点 / 投影 / 阈值同口径)——见 §2.5;cr-2225:落盘确证投影 context/journaled 取代注入帧 500ms 定时重拉(注入 / 会话级 context 行 fsync 后投影推送,前端按锚只吸收不建行)——见 §2.5;cr-2184:summary 档口述不截——思考过程展开态信息完整,口述归属思考过程随链栏折叠——见 §2.6)· 前序:replay-contract.md(cr-1101~1108)。
> 读者:动 foldViewRecords / web-api / historyApi / feed 的人。

## 一、现状事实(2026-11-15 复核)

**取数双路径**:
- 刷新/历史:rpc session/history → ac-host-webui/web-api → assembleSessionView → `foldViewRecords`(ac-ledger/fold.ts)→ historyApi.toHistoryMessages → feed;
  - im 档（cr-1547）：`assembleUserImView`——**user 域单域直读**（`agents/user/sessions/<id>/` 发言行：出站 + 入站；不进 foldViewRecords 全域投影，不按 delivered 词过滤）——1v1 `view:'im'` 与群 `group/history` 同一原语；轨迹档仍走全域 fold（agent 账本）；
  - cr-1509 两项成本修正:① fold 按指纹缓存(`foldSessionCached`——IO/解析大头一次成型,view 层逐次重算);② 分页单位 = **用户轮**(`pageByTurns`——user 行 + 其后非 user 行;`turns/turnOffset` 在场时优先于行级 limit/offset,pair/group/子 Agent 仍走行级)。行级 limit 把「轮」当「行」计——一个 50 步 run 折叠 1 行、短回复 1 行,页大小语义漂移,前端曾以两层 offset 换算补偿(historyPage 游标 + 页内 viewer 数校准,已退役)。
- 直播:`session/context-injected` 帧(feed-core showEventNotice)上屏;注入 / 会话级 context 行落盘即投影 `context/journaled` 帧(cr-2225)按锚原位吸收正文 / 附件,run/settled 时重拉权威行汇流;
- 同形机制:injectionId 同锚(帧铸 = 物化行 message_id)+ label 同源落盘(records.ts cr-707)+ payload 同源(cr-1107 起公共数据面)。

**判据污染矩阵(收敛对象)**:
| 位置 | 现状 | 问题 |
|---|---|---|
| fold.ts:311-312 | `isInjectCard = source==='inject' || source!=='error'` | 恒等化写法(前项永真)——黑名单「不属 error」|
| fold.ts:317/319 | label/source 回落黑名单(∉{inject,event}) | source 词兜底文案 = UI 语义寄生落盘词 |
| fold.ts:398/406/428 | error 红条 / 直落 context / event 分隔符三段特判 | 按词硬编码 |
| historyApi.ts:257 | `isInjectionRow = source∉{event,error}`(cr-890 补丁双在场) | 第二处同词异写 |
| feed.ts:205 | isInjectEvent 第三处同词异写 | — |
| feed-core.ts:2181 + historyApi.ts:267 | `as never` 宽化 ×2 | source meta 塞存储词,值域宽于枚举 |
| feed-core.ts:2634 | skill 写死文案 | label 数据面已同源,特判多余 |
| feed-core.ts:2177 附近 | 直播行 agent_id 写死 'system' | 与刷新行不同形 |

**已就位资产(一/二期带来)**:inject-card:view 注册表(injectCardViews.ts,kind=source 精确匹配+priority+通用卡兜底+问答卡首例);payload 公共数据面(cr-1107);回放声明注册制(cr-1104——`none` 词有了合法落点);词表 watchdog(cr-1106)。

**Gap**:bytes(帧有、盘无、投影未派生);resume/resume-degraded 帧不落账(刷新永久丢);foldViewRecords 返回 `Array<Record<string,unknown>>` 无契约类型;MessageSourceKind 六死值。

## 二、设计支柱

### 2.1 ViewRow 判别联合(契约 owning = ac-ledger)

foldViewRecords 输出从裸 Record 升为显式判别联合(ProjectedStep 先例——字段即契约):

```ts
export type ViewRow =
  | { kind: 'message'; role: 'user'|'assistant'; content; agent_id?; run?; runMs?; seq?; steps?; partial?; turnId? }
  //   turnId（cr-1286 P4-1 增词，读侧派生不落盘）：轮身份键——run 承载行 = run、用户行 = message_id、活投影/盲区行 = run、机制行无键。前端 buildTurns 键控拆轮与渲染 key（useTurnDisplayItems）消费。
  | { kind: 'inject-card'; source: string; content; label?; payload?; attachments?; injectionId; bytes; agent_id; run?; requestId?; seq? }
  //   attachments（cr-1581 增词，账本行附件透传不落盘）：注入卡行携带的附件引用——read_image 图片注入由前端通用注入卡直接渲染为图片。
  | { kind: 'event-sep'; content; message_id; timestamp; agent_id; requestId?; seq? }
  | { kind: 'error'; content; message_id; timestamp; agent_id; run?; seq? };
```

- **kind = 渲染通道(封闭 4 值)**;**source = 身份键(开放)**——卡片注册 match 键不变。与回放契约「判定按行类别、身份键开放」同构,但两契约词汇不混(回放档 ≠ 渲染 kind,各自独立演化)。
- **判定声明制(用户裁决 2026-11-15),声明落点 = 前端席位注册**(2026-11-15 二次裁决:ctx.ledger 管不了 UI):
  - **跨进程硬约束**:渲染投影消费方在宿主进程(web-api.ts:230 + face-shell.ts:422/451 第四处判据复制),声明方(注入源行)在壳进程——ctx.ledger 运行时注册表跨不过进程边界(对照 registerReplayPolicy 合法性:historyMessagesFor 与声明方同在壳进程)。
  - **通道判断移前端**:`inject-card:view` 席位注册即声明——注册专用卡的词 → 卡;未注册走兜底链(role:'error' → 红条;role:'event' → 分隔符;数据面在场 context → 通用卡)。声明优先、启发式兜底。
  - **后端不做渲染裁决**:foldViewRecords 输出类型化数据行(role/source/label/payload/injectionId/bytes 派生——盘上事实 + 确定性派生,无 ViewKind 词)。后端四处判据(fold 三段 + face-shell 复制)全删,判断单点收敛前端。
  - **远期静态正名(方案 B,后续批)**:package.json `ac.sources`(cr-901 包即插件正脉)——宿主装配期静态可读、跨进程免疫、可进 catalog 生成投影;可反向给 replay 声明提供静态种子。需接宿主读行包元数据机制,独立管线不挡切片 A。
- **bytes 投影派生**(content.length,与帧定义恒等)——零落盘。
- **附件随注入卡行透传**(cr-1581):inject 事件 / 带 run 键 context 行的 `attachments` 原样进 ViewRow(盘上事实,LLM 回放已消费的同一份);直播帧不扩(瘦身纪律不变),前端经 cr-767 延迟重拉的权威行同锚吸收 `files`。
- 落盘事实仍不掺 UI 语义:kind 住投影层(读时纯函数),合规。

### 2.2 resume/resume-degraded 收编(二期注册制的新解)

resume 帧改落账 context 行(source='resume',label 照旧)+ `registerReplayPolicy({source:'resume', replay:'none'})`:
- UI 刷新可恢复(经投影 inject-card 通道,数据面 label 在场);
- LLM 不受扰(none 档);
- 词表经 watchdog 纳管。
直播帧继续同锚发射(injectionId),mergeHistoryPage 双键去重照常。

### 2.3 直播/刷新同形收口

- 直播行 agent_id 用帧 agentId(去 'system' 写死);
- skill 写死文案删除——label 数据面已同源,通用文案回落;
- 同形对拍测试:recordContext 帧构造的直播行 vs foldViewRecords 投影行,label/kind/payload/bytes 等值。

### 2.5 首步前到窗的注入卡与链头合成(cr-2140 / cr-2141 / cr-2164 / cr-2188 / cr-2189,2026-12-28~29)

- **帧带 run 键**:`loop/inject-consumed` 消费点(ac-ledger)发射的 `session/context-injected` 帧随带 `run`(此前缺席——与 journal-inject 落账行 / 壳侧 recordContext 帧不对齐)。before-run 材料(时间信息 / MCP 目录 / 技能目录 / 执行者清单)的消费点发射先于 `loop/run-started` 与首步入窗,是本缺陷的主现场:帧无 run 键 → 前端只能走位置启发 → cur 是用户轮 → 降级成逐张「独立上下文」卡。
- **占位轮**:buildTurns 对「run 在窗口内无承载行 ∧ 卡在窗口尾段(其后无任何轮承载域行)」的 run 键卡不再剥键,按 run 聚成零步 agent 轮(turnId = run,卡挂轮头 afterStep=0)——读作「该 agent 的轮已开始、回复未到」;首步行到达即被真轮接替(同键不重挂载,卡转链头随链栏折叠)。非尾段(其后已有别的轮 = run 中断于首步前的存量)维持剥键兜底 + 探针;归属缺席(system)回落降级独立卡。刷新投影行(fold 活投影 / 尾段直落带 run)同形同位。
- **链头合成**:链头(inChain[0])/ 轮头(beforeFinal)/ 降级位连续 ≥2 张通用材料卡合成一张「上下文注入 ×N」组卡(InjectGroupCard:label 行直出组内标题串,展开体逐卡通用卡——各卡展开体 / 载入态单源不重实现);专用视图卡 / 载荷卡 / 附件卡 / error 卡独立不进组;链尾与步间卡不合成。规则单源 `injectSlots.groupInjectCards`。
- **直播期可展开**(cr-2164,2026-12-29):直播帧按瘦身纪律不带正文,卡可展开依赖重拉同锚吸收 contextContent。用户现场「发送消息后立即展示的注入上下文,无法点击展开」三层根因:① `bytes` 在壳 `contextInjectedFrameOf` 与宿主 `stream-bridge` 两跳白名单重建中被剥落 → 前端判不出载入窗口,卡无「载入中」提示、看似已就位;② 载入行 `canExpand=false`(label 退化为 div,点击无反应);③ 注入帧触发的 500ms 重拉被「durable 驱动 2s 内跳过」守卫吞掉(守卫服务的是已退役的 after-run 兜底;排队信在上一 run 收束瞬间起跑即命中——整个 run 存续期无正文),且同拍 ×N 帧各起一次 RPC。裁决:`bytes` 过两跳白名单;载入行(content 缺席 + bytes 在场)可点开——展开体亮「载入中」并经 `feed.loadInjectBodies(agentId, conversationId)` 立即强制重拉该分区(无指纹短路、不等定时器;组头与组内卡同触发,在途互斥归 feed);注入重拉按分区去抖(一拍一次),陈旧守卫撤。
- **小体积正文随帧**(cr-2188,2026-12-29):cr-2164 让载入窗口可见后,用户现场「26 B 的时间信息载入这么久」——载入时长 = 固定 500ms 去抖 + 一次全量首屏 RPC 往返 + 同锚吸收,与注入体大小无关(瘦身纪律对几 KB 的技能正文成立,对几十字符的 before-run 材料是纯开销:为不广播 26 字符付出一次全量首屏)。裁决:瘦身纪律按体积分级——正文 UTF-8 字节数 ≤ 4096(`INJECT_INLINE_MAX_BYTES`;cr-2188 初立时按 `content.length ≤ 2048`,cr-2189 正名 bytes 为 UTF-8 字节数后阈值随口径重标定,覆盖面不变)的正文随 `session/context-injected` 帧过两跳白名单:四处带 bytes 的发射点(ledger 消费点 / 壳 recordContext / 事件行 / 归档请求行)恒带 content(进程内扇出零成本),壳 `contextInjectedFrameOf` 单点按阈值裁,宿主 `stream-bridge` 透传;前端 `showEventNotice` 直落直播行 `contextContent`,卡到帧即可展开、`isLoading` 不亮。超阈值不随帧,维持 cr-2164 载入态 + 重拉路径不变;注入帧的 500ms 去抖重拉照发(权威行换身 / 附件 / persistedMsgId 仍需),同锚吸收「历史值不回卷直播值」保证正文不被覆盖。
- **注入 bytes 正名**(cr-2189,2026-12-29):`bytes` 自 cr-2164 立键起取 `content.length`(UTF-16 码元数),中文正文低估约 3 倍(截图「102 B」真身约 300 B);发射点四处 / 账本 fold 投影派生三处 / 壳侧随帧阈值统一改 `Buffer.byteLength(content)`——直播帧与刷新投影行同口径,前端 `formatFileSize` 显示即真实字节。前端对 bytes 无数值比较(仅显示 + 在场判据),零前端逻辑改动。
- **占位轮接替与归档请求行**(cr-2176,2026-12-29):① 占位轮在非流式态下创建,链栏折叠位按「历史轮默认折叠」初始化——首步到达后同键复用组件实例,流式链停留在折叠态(链头注入卡与思考过程不可见);出生于占位形态的轮在流式链首次在场时按流式轮默认展开,用户手动切换过(本实例 / 停靠位)则尊重。② 归档整理请求行(`archive-review-request`)此前只有落账没有直播帧(deliverRow 直落不经 loop 消费点)——请求卡与「正在整理」态要等下一次重拉;现在 archive 行落账即发 `session/context-injected`(同锚同 run 键 = 整理轮 id),读侧 fold 恒归口(不要求整理 run 已有事实)——直播 / 刷新双拍同形落占位轮。正本见 ../session/compaction-v3-injection.md §8 #28。

- **落盘确证投影取代定时重拉**(cr-2225,2026-12-30):cr-2188 保留的「注入帧 500ms 去抖重拉照发」退役——前端的账本变化感知不再靠猜的常数 + 全量首屏 RPC。根因:`recordContext` / 消费点「事件先于落盘」(刻意——journal IO 挡帧前会让续跑帧超车),账本行 fsync 前直播卡是唯一载体,cr-2223 之前重拉还以「run 在途」为门保留直播行 → 卡闪没。修法:落账通知链本就完整(writer.onAppend → `ledger/event-appended` → 壳 `ledger-event` 旁带 → 宿主 stream-bridge `projectLedgerAppend`),cr-976「inject 行不投影」的前提「与直播帧同锚同时发射」不成立——现在 `type:'inject'` 与 `role:'context'` 行逐行投影 `context/journaled`(anchor = message_id ?? injectionId,同 fold 投影式;content / attachments 全文随帧,不受直播帧阈值裁);前端 `case 'context/journaled'` **只吸收不建行**:命中 `persistedMsgId === anchor` 的直播行即补 contextContent / files,未命中 no-op(IM 档 / 丢帧 / 分区未落首屏 → 历史重拉覆盖)。`loadInjectBodies` 保留为丢帧兜底;cr-2223 的有锚直播行按锚保留降为对账兜底(重连 / 丢帧)。正本见 ../session/context-journaled-projection.md。

### 2.6 思考过程展开态信息完整:summary 档口述不截(cr-2184,2026-12-29)

- **裁决(用户,2026-12-29)**:口述(步正文 ≠ final 正文)在平台设计中归属思考过程——随链栏折叠,收起态不另露;要求是**展开思考过程时看到完整信息**。同日曾试「收起态常显口述」(口述视为信息面、收起只折思考卡 / 工具卡)后撤回:header 折着、底下却有正文,「折叠到底折了什么」自相矛盾。用户现场「回看历史丢信息、容易误解」= 展开链栏后口述被 summary 档截成前 600 字且无任何提示。
- **修法**:`ac-ledger/src/fold.ts` `summarizeStep` 非末步 content 不截——与 reasoning / 末步终稿同判据(主展示面不截);`STEP_SUMMARY.contentChars` 退役、`isLast` 参数随之删除。此前全文只靠 `session/steps` 懒加载换身补全,而触发链本身从未成立(cr-2186:`buildTurns` 两跳转换都没把 runId / stepsLazy 透传到步 assistant,`TurnDisplayItem.requestLazySteps` 恒跳过——摘要行从不换身,口述停在 600 字、参数裁值、结果占位;已修并用 buildTurns 用例锁定),用户就读到半句且无任何提示;性能归渲染面(展开态才建链体、按卡分段),不靠丢信息换。
- **IM 视图不受影响**:im 档终稿剥 steps(cr-1547),无链即无口述——「IM 视图中间口述是干扰项」裁决(cr-1331)不变。

### 2.4 降级矩阵(插槽-插头,与回放声明降级同构)

| 缺失 | 降级 |
|---|---|
| source 未注册专用卡 | 通用注入卡(数据面渲染 label/content/payload/bytes) |
| kind 未识别(未来新值) | event-sep 回落(不崩) |
| 数据面缺席 | 纯文本 content |
| 注册行卸载 | 通用卡 |

## 三、实施切片(各自独立 CR)

- **A(地基)**:ViewRow 类型化数据行(无渲染裁决)+ bytes 派生 + 后端四处判据删除 + 前端通道映射(注册表 > 兜底链)+ fold 快照测试(全词表夹具)。foldViewRecords 消费方(web-api/historyApi)先兼容读(新旧字段并存一轮)。
- **B(前端切换)**:historyApi/feed 判据删、as never ×2 清、前端直读 kind;同形对拍测试。
- **C(收编)**:resume 落账 + none 词注册 + 直播行 agent_id/skill 文案清理。
- **D(退休收尾)**:MessageSourceKind 死值退役、shim 瘦身(kind 判据坍缩后安全)。

A→B 顺序依赖;C/D 可与 A 并行。

## 四、验证设计

1. fold 快照:全词表 v2 夹具 → ViewRow.kind/字段面断言(渲染契约锁,防判据回潮);
2. 同形对拍:直播帧行 ≡ 投影行(label/kind/payload/bytes);
3. 数据根扫描:现有 v1/v2 会话经投影,kind 分布对拍(行为变化点显式列出);
4. 注册表:未注册 kind 通用卡不崩(扩 inject-card.test);
5. 词表 watchdog 补 'resume'。

## 五、行为变化点(需在切片 A 快照测试中显式钉住)

1. 带数据面的 event 行(如 singles 设置变更通知,label:'会话设置变更')从「event 分隔符」升为 inject-card——**待裁决 §六-2**;
2. 无 run 锚的直落 context 行(cr-1106 兜底产物)从尾段直落行归入 inject-card 通道;
3. v1 存量 skill context 行(无 run 键)从「尾段直落 context 行」变为 inject-card(带 label 数据面)——cr-1132 起这些行随时间全序自然落位、携带投影层 anchor,前端按锚挂轮(inject-card-anchoring-plan.md 已实施);
4. 驱动行归口(cr-1635,2026-12-07):无 run 键的 context 行,其 requestId 是某 run 的信封 id(`run-<requestId>`)且该 run 已有事实 → 投影层归口到该 run(注入卡携带 run 键,前端按 run 键挂轮头——cr-1285 P3-4 主机制),不再按行时刻直落。适用面 = 归档请求行(请求行即入站行:请求时刻落账、整理轮撞 busy 排队后才消费——直落会落在在途轮步流中间,01a24c1b 现场);与 LLM 回放的驱动行绑定(compaction-v3-injection §8 #9)同构。run 尚无事实(请求刚落、整理轮未起步)= 维持直落卡,起跑后刷新归位;event 源行(分隔符语义)不归口。

## 六、待裁决

1. **error 通道是否开放注册**(自定义错误卡)?建议不——错误红条是系统级语义,保持核心渲染;未来有需求再开。
2. ~~event 升卡边界~~ **已随声明制消解**(2026-11-15):不再统一规则,逐词声明——设置变更通知要卡就声明卡,不声明走兜底;行为变化从全局切换变为各词自主选择,无全局回归面。
3. **ViewRow 契约 owning**:ac-ledger(foldViewRecords 旁,ProjectedStep 先例)vs 独立 webui 域包。倾向 ac-ledger——投影产出方即契约方,前端仅消费。
4. event-sep 通道的未来:cr-946 机制通知(重启「已重启」)现走 event 分隔符——声明制下由其 owning 方(壳)自行声明升卡或维持;裸 event(v1 无 label 遗产)继续兜底走分隔符。通道保留(兜底语义),是否逐步收编归后续观测。
