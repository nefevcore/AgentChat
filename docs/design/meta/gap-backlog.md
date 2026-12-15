# 缺口活清单（gap-backlog）

> 性质：本仓唯一活的缺口/待办清单——开放项 + 来源追踪。
> 状态：现行（活清单，随修随更）· cr-23 2026-09-29 基线成文 · cr-269 2026-10-06 组治理合并 · cr-1008 2026-11-11 整理批归位并入 §五。
> 读者：领任务前必读（避免重复领已闭环项）；修完一项改状态符并注 cr 号与真实日历日。

> 基线 = 2026-09-29 全仓代码注释/文档字面搜索「缺口」（47 处：src 40 + mobile 5 + CHANGELOG 2）核实成文（cr-23）；2026-10-06 治理批（cr-269 组）合并 polish-backlog / run-code-hardening-backlog / run-code-usage-profile-2026-09-20 / dsh-0.2-contract-takeaways-plan 的开放项，四档完成态迁 `archive/`（完成态原档不再维护）。
> 排除范围：`sandbox/`（Agent 沙箱：临时工作区/测试数据根/工具链）、`workspace/`（会话数据落盘）。
> 状态标记：☐ 开放待修 / ◐ 部分完成 / ☑ 已闭环（留档）。
> **日期纠偏（2026-10-06）**：本档首版头部原记「来源：2026-10-14」，与三处实证互斥——① cr-log `cr-23`（2026-09-29）记载该 47 处搜索并形成本清单；② 文内「2026-10-05 复核」早于 10-14；③ 本档文件创建于 2026-09-28、末次提交 361ce14a（2026-10-05）。故真实来源日 = 2026-09-28/29，「2026-10-14」系笔误（疑月份错记）。同理 `../archive/ops/run-code-hardening-backlog.md` 与 `../archive/ops/run-code-usage-profile-2026-09-20.md` 头部「2026-11-19」晚于其落盘提交 47d01ce4（2026-09-21），真实时间线 = 2026-09-19～09-21——证据与判定见 `sandbox/docs-rewrite/group-backlog.md`。
> 维护约定：每修一项把对应条目改 ☑ 并注明 cr 号与真实日历日；来源档案已冻结于 `archive/`，勿改档案原文、勿按档案行号对拍当前代码。

## 一、开放缺口（按域分组，组内按建议修复顺序）

### A. 安全与会话

1. ◐ **按 source 降档——Agent 间唆使链路无硬边界**〔安全〕——**IM 路径已闭合**（cr-1568 校准，2026-12-03）：inbound 前台能力面固化（cr-1437）+ `route.maxApprovalTier` 档位上限 + 授权键只从运营者模板取——IM 源触发的 run 其注入上限 = 消息投错会话，不再可达 Agent 的最高档；**余 agent~agent / timer / fs-source 路径仍无硬边界**，落点见 `../platform/superagent-architecture.md` §五 G1（强度 Gate）/ G4（统一路径）。
   - 出处：`../archive/session/security-access-tier-plan.md` L55 / L292 / L416 / L448（该文档 §十 明确「延期」）；原 gap 第 2 项。
   - 内容：full 档 Agent 被 source='agent' 消息触发的 run 应降档执行——当前只有 prompt 级软缓解（run 边界注入防御提示词），无硬边界；系统整体强度 = 可达 Agent 最高档。
     ~~`send_agent` 无 requiredTags，任何 Agent 可联系任何 Agent~~（**cr-726 校正**：requiredTags 已随 cr-484/cr-691 tag 机制解体全链退役——现行门禁 = 行集引用 + 会话键 grants，见「装载即归属」；本句为旧词表时期口径）。
   - 现状核实（2026-10-06）：全仓 grep「降档」仅命中「继承不降档」族（`ac-conv-settings/src/contract.ts` L15、`ac-conversation/src/service.ts` L402 + elev-inherit/conversation 集成用例）——那是提权水位继承语义（2026-09-12 反馈修正：降档会使唤醒轮逐工具弹审批卡），与按 source 降档无关；本项未实现。
   - seam 现成：`router/before-deliver` / `loop/before-run`。
   - 注意：`security-access-tier-plan.md` §8.3 表中「prompt 级防御可被话术绕过」为显式接受项，非本条待修。

2. ☐ **机制 run steer 拦截全类型覆盖审计**（2026-10-06 复核：设置面已核完，收窄为维护约定，可在下次 review 关闭）
   - 出处：`ac-archive/tests/archive.integration.test.ts` L521（回归锁定）+ `ac-client-ui-conversation/client/feed-core.ts` L187（认知缺口留档）；原 gap 第 4 项。
   - 事实（2026-10-06 逐点核实）：拦截判定单源 = `isArchiveReviewRun(meta)`（`ac-agent-loop/src/service.ts` L171）；设置面全仓仅两处——`ac-../archive/src/service.ts` L407-409 与 `ac-bench/src/service.ts` L170-172（均 `meta: { [ARCHIVE_REVIEW_META]: true }`）；两门 = `ac-conversation/src/service.ts` L465（deliver steer 门）与 L649（steerQueued 门）。
   - 其余 `source: 'event'` 调用点（ac-ask-questions L154/L174、ac-goal L235、ac-jobs wakeup（原 ac-job-wakeup，cr-992 随迁入行）、ac-collab-tools L98、ac-dev-tools L246）均为「事件触发的普通 run」——回复落盘，steer 不会进黑洞，无需同款拦截。
   - 动作：无代码缺口；维护约定 = 新增「不落盘机制 run」时必须设 ARCHIVE_REVIEW_META（否则两门失效、用户消息注入即"回复掉黑洞"）。

2a. ☐ **bash-scan 把裸 `/` 误判为 Unix 绝对路径**〔bug，2026-10-27 实测复现〕
   - 出处：cr-723 现场。命令里出现除法（如 `(... ).Sum / 1MB`）即被拒，报「命令包含允许范围外的 Unix 绝对路径（/）访问，被沙箱拦截」。
   - 根因：`ac-sandbox-core/src/bash-scan.ts` L117 token 正则会捕获裸 `/`；L118 的 `isWindowsSwitch` 豁免面只覆盖 `dir /b`、`date /t` 这类开关，不含除法/纯分隔符形态。
   - 影响面：正常算术、`+%Y/%m` 日期格式、`1/2` 之类文本都会被误拦，且报错指向「越权」极易误导排查方向。
   - 动作：捕获后先剔除「裸 `/`（长度 1）」与「两侧为数字/空白」的算术形态，再进 contains 判定；补测试锁定（`$x / 1MB`、`1/2`、`date +%Y/%m` 均不误报）。

2b. ☐ **sandbox-access 档位改用 icacls / 完整性标签限制范围**〔候选需求，缓行待评估，cr-723 记档〕
   - 现状：档位边界全在软件层（`ac-sandbox-core` 白名单 + bash 词法扫描），属软边界——`..` 变体、变量展开、脚本内二次拼路径、子进程都可绕过（该软边界在 `security-access-tier-plan.md` §八 为显式接受项）。
   - 候选：对 sandbox 档子进程建立 **Low 完整性作业对象**，或对工作区目录打 Low 标签，让「默认拒绝越界写」下沉到内核 MIC（本次事故正好反向实证了 MIC 的有效性：ACL 全权在手仍写不出去）。
   - 先评估项：① 平台不可移植（Windows only）；② 标签继承污染与清理责任（本次事故的 `bin\AgentChat.exe` 带 Low 标签即导致整链被压顶，须有自愈/校验）；③ 与 full-access 的语义互斥如何表达；④ 跨数据根/外部工作区的白名单落法。
   - 结论：只登记不实施，待有实际越权事故或安全评审要求时再启动。

2c. ☐ **full-access 档位未生效复核（会话档位落盘 / 信封投递一致性）**〔待复核，cr-723〕
   - 用户报告：「本会话是 full-access，但工具调用仍被沙箱拦」——若成立即 bug（设计矩阵：full-access 跳过 bash 扫描与路径复检）。
   - 已核事实（2026-10-27）：`ac-shell-tools/src/executor.ts` L173 `unrestricted = effectiveTierOfCall(call, deps.agentsOf) === 'full-access'`；档位来源 = `ToolCall.elevation` ?? `AgentConfig.tags`；链路 `conv-settings.elevation` →（前端信封）→ `ac-shell-conversation` L497 → `ac-agent-loop` L385。
   - 疑点：数据根 `workspace/home/conv-settings/` 下**最新会话文件无 `elevation` 键**（多数历史会话有 `"elevation": "full-access"`），且数据根下不存在 `agents/` 目录 ⇒ `tierOf(agent)` 回落 base。即档位很可能**只存在于前端展示、未落盘或未随信封投递**（cr-626 同类缺口）。
   - 现场实证（2026-10-27）：同一会话内，应用**重启前**含绝对路径的命令未被软件沙箱拦（只被 NTFS MIC 拦），**重启后**同类命令被软件沙箱拦——唯一变量是重启，指向「会话档位重启后未恢复」。
   - 动作：前端设 full-access → 校验 ① conv-settings 写入 ② 信封是否带 elevation ③ 工具调用是否 full 档；三处任一断链都按 bug 修。


### B. run_code / DX

3. ☐ **模板串转义税——传输层根治未做**（方向一重量部分 + 方向三）
   - 出处：原 gap 第 6 项；`../archive/ops/run-code-hardening-backlog.md` 立项②；`../archive/ops/run-code-usage-profile-2026-09-20.md`（09-20 ②号线索与 11-19 追记）。
   - 已落地（2026-09-21）：SDK 投影 DEFAULT_GUIDANCE「字符串书写纪律」行 + worker 擦除失败针对性提示 `hintSyntaxRecovery`（`ac-run-code/src/worker.ts` L191 / L278 / L442）。
   - 未做：方向一重量部分（消除模板串在传输层的形状假设）+ 方向三（edit 的 old_string/new_string 允许引用「外部文件片段」路径，复杂编辑不走程序体内嵌字符串）。
   - 关联事故：worker 死锁事故连锁因素②（`../archive/ops/run-code-hardening-backlog.md` 事故实录）。

4. ☑ **读结果分层（收束行 steps + subcalls.jsonl 读结果全文）**（cr-803，2026-10-30）
   - 出处：`../archive/ops/run-code-usage-profile-2026-09-20.md` 优化线索 ①④（两轮画像同构实证：前支 425KB 收束行 / subcalls 1898KB；后支 messages 1384KB / 21 行、subcalls 1416KB ≈ messages）。
   - 已落地（cr-803）：subcall 档案分流独立 `subcalls.jsonl`（段行 steps 不内联子调用卡，读面 `stepsOfLedger` 联查注入——UI 等价、主文件瘦身 68% 实测）；存量迁移脚本 `sandbox/migrate-subcalls-relocate.ts`。
   - 残余：宿主直调工具 result 全文仍随段行 steps 落盘（KV 前缀保真必需——非纯收益，维持现状）；归档压缩/按需加载未做。

5. ☑ **dev worker 坏态全链路验收**（cr-1744，2026-12-15）
   - 出处：`../archive/ops/run-code-hardening-backlog.md` 立项① 遗留项。原为手动验收项；ISSUE-48（12-08 news 短寿壳 29 次候选耗尽）证伪旧快照形态——单文件快照 import 绝对化到活源码，dev 中间态让 dev 与磁盘快照同死。
   - 已落地（cr-1744）：引导链改 esbuild 自包含镜像（零 import，`new Worker(js, { eval: true })`）+ 候选序 pinned → dev → bundle → disk + 进程内钉住（长寿壳不再读活 dev）；构建即预检（被使用的导出缺失在构建期暴露）。自动化锁定：`ac-run-code/tests/snapshot-fallback.test.ts`（事故复现 ①②：dev 坏 → 可诊断失败 / 磁盘镜像靴成跑通；钉住：dev 变坏不击穿本进程）。手动验收不再需要。

### C. 前端 / UI

5a. ☑ **历史加载读面优化回填**（cr-768，2026-10-29）：cutover 迁移遗漏——lite 视图（cr-54/55）与 fingerprint 短路（2026-09-19）在新 web-api session/history 静默丢失（前端/remote-link 仍发参数、服务端不读）。已回填：ac-ledger view.ts（assembleSessionView 单次读组装 + lite 投影 + historyView 跨域复合指纹〔viewer 域必须入指纹——replay 输入〕），web-api 只透传。前端零改动。测试锁：view.test.ts（lite 语义/零变异/指纹）+ history-opt.test.ts（e2e 短路失效/透传）。

6. ☐ **UI 全量浏览器走查**（原 polish C1）
   - 内容：插件卡片（红绿 toggle / ⚙ 徽章 / 点击弹窗 / 滚动收口）、工具参数表格、事件树、配置弹窗分区（字段描述 / enabled 分区）、还原按钮组——全部经事故链阻隔未经目验（单测/构建已过），需人工浏览器目验。

7. ☐ **事件树手感**（原 polish C2）
   - 内容：默认收拢是否合适、展开状态记忆（localStorage）、scope 根计数徽章信息量——产品手感决策，暂维持现状（scope 根展开 / 事件收拢）。

### D. 移动端

8. ☐ **真机 WebView 兼容缺口残余**
   - 出处：原 gap 第 5 项；核验清单 `../archive/session/m3-realdevice-checklist.md` §1.1。
   - 现状核实（2026-10-06；**cr-726 校正**）：三份同源副本在当时的 src/webui 轨；cr-703 后 `src/webui` 已退役，垫片真实源 = `apps/ui/public/legacy-runtime.js`，经 mobile sync 脚本同步到 android assets（旧 `mobile/app/www/` 为 Capacitor 中转，cr-43 起改双落点）。本条「真机 WebView 兼容」本身仍开放。
   - 动作：对目标真机 WebView 版本跑清单核验；对照 MDN/Chrome 状态更新垫片覆盖面（如 `Object.hasOwn`、`structuredClone`、`Array.prototype.at` 等按真机版本裁剪）。

### E. 架构演进与缓行（原 polish §三 + DSH 比对增量）

9. ☐ **A2 `agentchat.contracts: "^1"`**：声明位已留，等市场/版本门工作启用（勿提前加投机字段）。
10. ☐ **A3 npm 发布行包 + 市场打通**：`keywords: "agentchat"` / `agentchat.plugin: true` 已就位；发布与 `market/search` 消费是下一步。
11. ☐ **A5 dep-graph 软依赖盲区**：`ctx.get` 依赖不在图内（已文档化；补齐需静态分析，代价高收益低）。
12. ☑ **A6 ac-web-api 静态 inject 瘦身**（17 项）——**cr-726 判定已随布局变化失效**：`ac-web-api` 包已退役（现 `ac-host-webui` 的 `web-api.ts` 是文件而非包），原「17 项静态 inject」清单无对应实体；如后续 web 面仍需要瘦身，按 `ac-host-webui` 重新盘点后另立。
13. ☐ **A7 group 配置簇事件并源（缓行）**：created/deleted/renamed/description-set/member-added/member-removed 六事件订阅面完全重合（后端仅 ws-bridge；载荷已统一携带 GroupConfig 终值），可并为 `group/updated(group, action)`。缓行理由 = 前端按 type 分两个刷新作用域（列表态 vs 详情态），合并需前端改按 action 分流。触发条件 = 第三处同形态域出现，或前端群视图重构时顺手并源。
14. ☑ **ac-config 热更三小件**（DSH 0.2 契约比对增量；2026-10-06 逐条核实：三件均未做）——2026-10-13 cr-377 落地：
    - **P1 `config/changed` 载荷携带变更路径** ✅：签名 `(path, changed?)`——set/merge 载荷 = 写入键（点路径/顶层键），reload = 内容有异的顶层键（changedKeys 粗粒度 diff）；深等价不广播。既有订阅方（7 行）回调签名自适应零改动，ws-bridge `wire: (a) => a` 直转零破坏。
    - **P2 commit 前深等价去重** ✅：`jsonEqual`（JSON 序列化形状比较，ac-agent-admin jsonEq 同款）入口判等，无实质变化静默返回（不写盘不 emit）；reload 内容等价 = true 不广播（返回值语义维持 true=文件存在且已对账），测试锁定（同值 set mtime 不变 + reload 等价零广播）。
    - **P3（候选）快照深冻结替代 structuredClone** ✗ 不做：前置审计（cr-377 逐点核验 14 处 `config.get` 调用点）确认读侧快照隔离无 mutate 场景；改为补写侧对称——`set/merge` 值深拷贝入内存（写侧存引用 = 调用方事后变异静默绕过写盘与事件，读侧隔离承诺被写侧戳穿），测试锁定。冻结替代的 fail-loud 收益在双侧隔离下不存在，不引入。
    - 落点/验证阶梯/原则记档：`archive/platform/dsh-0.2-contract-takeaways-plan.md`（§3 记档见本档 §三）。


### E2. 宿主-壳读面搬迁（cr-822，2026-10-31 立）

> **2026-11-11 cr-1008 复核核销**：三批（cr-824 批一 / cr-825 批二 / cr-826 批三）当日已全部落地收口——证据见归档档 `archive/assembly/host-shell-read-face-audit.md` §五 与 cr-log 台账，代码符号 `liveShells` 实测在位。原 ☐/◐ 标记为落地前状态，此处核销；残余观察项随对应条目跟踪。

1. ☑ **批一：读面换数据源（假依赖根除）**〔架构〕——cr-824 已落地
   - 出处：`docs/design/archive/assembly/host-shell-read-face-audit.md` §五（本轮审计成文）。
   - 内容：goal/get、todo/get 改 entries/ 盘直读；interaction/list 改 interactions.jsonl 直读；subagents/list 叠加通道 port.handles() 改 liveShells()。零新机制（垫片模式承 conv-settings 先例）。
2. ☑ **批二：stats/collectRunning 接 poller 镜像（光环根除）**——cr-825 已落地
   - 内容：conversation/stats、runs/snapshot 活跃集读改 poller.snapshot()（cr-748 已建成、boot 已接线），消灭 web-api.ts 里对 cr-802 三值语义的空集折叠。
3. ☑ **批三：工具目录静态化（ExtensionMeta.tools 声明面）——cr-826 已落地；原文残留描述：**
   - 内容：行包自述工具 schema，tools/list、agents/tool-defs 静态离线算 + 活壳真值覆盖，冷启动不拉代表壳。与 rpc-audit A4/A6/B1/B2（事件/扩展目录数据化）同族，可合并批。风险 = 双源漂移，需静态测试锁。

### F. 外部条件观望与未实施（cr-726 收编，2026-10-27）

15. ☐ **harness P3 观望项**（原 `harness-bridge-plan.md` §七）：① DSH web 桥（需双侧开发）；② 方案 A provider 形态（`llm-protocol-extensibility` 已实施 cr-39，可重新评估）。触发 = 外部条件具备。
16. ☐ **子 Agent 会话视图未实施 P1**（原 `subagent-session-view-plan.md`，已归档）：① live 流式（子会话运行中实时帧）；② 步级 partial 可视化；③ 嵌套导航（子 Agent 下钻）。
17. ☐ **文档疑点批（cr-726 审查产出 33 条）**：需人工逐条定责的文档/代码不一致项，清单见仓库外归档根 `docs-review-2026-10-27/suspects-总清单.md`——高优先 8 条（含 `scripts/check-deps.mjs` SRC 指向已消灭 src/ 致检查恒绿、row-catalog restart 行描述与代码相反）建议先行处置。

## 二、已闭环留档（不再领；原档全文在 `archive/` 或 git 历史）

- **原 gap 第 1 项** 协议多态（cr-39：三协议纯库 + 池条目 protocol 分发）——2026-10-01 复核核销。**原 gap 第 3 项** `/models` 真代理（`llm/models` RPC + AgentPane 自动读取）——2026-10-05 复核核销。文档滞后表 A/B/C 三行同批核销（cr-267）。
- **polish**：§一 P1–P12 全部完成；§二 C3（孤儿 CSS）/ C4（PluginMeta 死接口）/ C5（市场空态引导）/ C6（目录扩至 18 条）/ C8①②（死组件清理 + 行语言收敛）——均 2026-08-30 打磨轮。
- **polish C8③ 徽章族**——2026-10-02 cr-128（webui 重构 P4「browser+usage+system 徽章归 ui-badge」）已消化：本次核实全仓无 `.plugin-state-badge` / `.perm-badge` / `.load-badge` 定义（仅 `webui/design/gallery.html` 存迁移注记），徽章语言单源 = `ui/badge.css` `.ui-badge` 族。
- **polish C7 ws-bridge 描述模板**——描述已携带事件名（`ac-ws-bridge/src/index.ts` L86 模板），叠加 A1 注册制目录（行入口自述 `extension.listeners`，2026-08-31 落地）后不再存在「同款模板文案」问题。
- **polish A1** 注册制目录（2026-08-31 落地，静态 EXTENSION_CATALOG 退役）；**A4** 生产 bundle 内置组为空为既定缩水 → 见 §三 边界备忘。
- **run_code 三立项**（`../archive/ops/run-code-hardening-backlog.md`）：① worker 防退化护栏（含后续 bundle 候选回归修复）、② 转义税轻量部分、③ lib 注册表自愈——均 2026-09-21 落地（run-code 集成 62/62、projection 9/9）。
- **run_code 画像线索**（`../archive/ops/run-code-usage-profile-2026-09-20.md`）：Ⓐ pwsh failure_class 分类、Ⓑ edit 行尾归一化 + 失配诊断、Ⓒ grep 转义建议、追记Ⓐ lib.define 非源码即时诊断、追记Ⓑ load_skill 注入型语义标注、lib 直调糖、自由变量告警——均 2026-09-21 落地。
- **原 gap 附录剔除的闭环项**：m32 白屏四处、m28 UI 插件树三个 P0、地图 §3.4 工具行五件套（突变队列/预算截断/遍历统一/str_replace 串行/text-budget）、M3.x 真机系列（X25519/LoopbackBridge/deviceId 信令/loopback 绕过）、ac-subagent journal append 失败窗口、ac-workspace M11、ac-web-api 映射、ac-app bootDist 迁移、feed-core 历史对账、webui 可见性恢复。
  - 日期存疑备注：原档给 m28 收口标称「2026-11-08」，晚于今日（2026-10-06）且 cr-log 无该日期条目（`archive/README.md`、`archive/m28-*.md` 同源标称）——按「原档标称、真实日期未可考」留档，勿据此排期；日期纠偏属母任务收口范围。

## 三、边界备忘（勿顺手恢复）

- M24/M25 缩水红线：监听器优先度/重排、**单监听器粒度治理**、capabilities 减法、签名形态统一、治理面按 Agent 细分（归 agentGate facet）。
- 停用 ac-web-server = UI 无法自救（传输本体），手工编辑 `cordis.patch.yml` 是设计兜底。
- `workspace/default` 是 src 旧轨数据，preview 迁移脚本不得触碰。
- A4：生产 bundle 内置组为空（既定缩水），由 market + 声明判据接管。
- `security-access-tier-plan.md` §8.3「prompt 级防御可被话术绕过」= 显式接受项（非待修）。
- **机制不搬（DSH 比对记档，原档 §3 全文保留在 `archive/platform/dsh-0.2-contract-takeaways-plan.md`）**：`Volatile<T>` 原地提交 / schema 投影表单 / bundle + pnpm workspace 分发与 peer 门禁 / 分层持久化 + 高层覆盖写拒绝——不搬原因与「将来真成痛点时的现成答案」见档案 §3，勿按 DSH 形态改造本仓。

## 四、来源追踪（2026-10-06 组治理合并映射）

| 来源档案 | 处置 | 活清单落点 |
|---|---|---|
| `polish-backlog.md`（2026-08-30 打磨轮基线） | 归档 `../archive/platform/polish-backlog.md`（冻结） | C1→§一 6；C2→§一 7；A2–A7→§一 9–13；§四 边界备忘→§三；完成态→§二 |
| `run-code-hardening-backlog.md`（2026-09-19～09-21 会话） | 归档 `../archive/ops/run-code-hardening-backlog.md`（事故实录独立保留，未压缩） | 立项②残余→§一 3；立项①遗留验收→§一 5；立项①②③ 落地→§二；事故→档案 |
| `run-code-usage-profile-2026-09-20.md`（纯快照） | 归档 `../archive/ops/run-code-usage-profile-2026-09-20.md`（冻结，数据不复核） | ①④→§一 4；②方向三→§一 3；Ⓐ/Ⓑ/Ⓒ 落地→§二 |
| `dsh-0.2-contract-takeaways-plan.md`（2026-10-01 比对） | 归档 `archive/platform/dsh-0.2-contract-takeaways-plan.md`（冻结） | P1/P2/P3→§一 14；§3 原则记档→§三 |
| 本档前身（2026-09-29 cr-23 首版缺口清单） | 就地续写为活清单 | 原开放第 2 项→§一 1；第 4 项→§一 2；第 5 项→§一 8；第 6 项→§一 3；闭环项→§二 |

> 变更登记：首版 `cr-23`（2026-09-29 登记；初登误取号 cr-31，随 cr-24 勘误改号）；2026-10-05 复核批 `cr-267`（第 1/3 项核销、第 4 项补判定面注记、滞后表 A/B/C 核销）；2026-10-06 组治理合并批 `cr-269`（母任务持有——四档归档 + 本清单重写）。
> 变更登记纪律：本档任何修改先登 cr-log，再改本档。

## 五、整理批移交疑点（cr-1008，2026-11-11）

> 来源：docs 整理批各批次检阅发现、但**不属于文档整理范畴**（需改代码 / 需域裁决）的开放项。原档已修正的部分不在此列。

| # | 域 | 条目 | 状态 | 出处 |
|---|---|---|---|---|
| 1 | session | ~~S1 恢复面缝隙~~ 已修（cr-1015，2026-11-12）：R4 改挂 `inboxRecovery` 串行链 + 回归锁（矩阵档已归档 archive/session/，cr-1467） | ☑ cr-1015 | `archive/session/subagent-recovery-matrix.md` §S1 |
| 2 | platform | **protocol-spec A9 口径冲突**：「cordis.patch.yml 全链退役」vs 根 README「行级启停走 patch.yml 行偏好层」——需确认 boot 读链现行为后收口一侧 | ☐ | `platform/protocol-spec-envelope-lock-guardian.md` §A9 |
| 3 | platform | **D1 规格字段滞后**：run.started/settled 的 TSV 列定义早于 cr-740 实现（实现多出 source/model/steps/totalTokens/elapsedMs） | ☐ | 同上 §D1 |
| 4 | platform | **remote-plan 引用残留 3 处**：`src/README.md:895` 已随单轨失效、cr-log 两处只读、`ac-remote-link/src/service.ts` 注释指向应改为本文附录 B | ☐ | `platform/remote-client-relay-plan.md` |
| 5 | platform | **RPC 死链处置**：`llm/probe-vision` 已补注册（cr-1580，2026-12-04——宿主 `packages/ac-host-webui/src/face-ops.ts` `registerLlm`，免注册/注册双路径 + 三态）；余 `llm/pool-references` 前端调用（`ac-client-ui-llm-pool/client/poolApi.ts` `fetchPoolReferences`）后端仍无注册待裁；另 A1/A2/A4/A5/A6 五死链现状待逐条复核 | ◐ | `platform/rpc-transitional-audit.md` |
| 6 | ops | **mic 篇符号漂移**：正文 `effectiveTierOfCall` 已改名 `effectiveAccessOfCall`（cr-947）；「重启是唯一变量」需对照实验补证 | ☐ | `ops/mic-integrity-sandbox-incident-2026-10-27.md` §四 + 本档 §A 2c |
| 7 | platform | ~~移动端两图件过期~~ 已归档（cr-1467，2026-11-29）：两图件迁 archive/platform/ 冻结（findings-E 判定 b+d——假 KK 时序、9 卡片过时、内含 `src/docs/` 断链）；重绘需求留 superagent 线立项时再裁 | ☑ cr-1467 | `archive/platform/*.html` |
| 8 | platform | ~~superagent 立项依据不可追溯~~ 已闭环（cr-1568，2026-12-03）：架构结论固化进 `platform/superagent-architecture.md`（cr-1569 纯域深设计；Router 层已由 inbound 前台落地，两旧计划归档 archive/platform/） | ☑ cr-1568 | `platform/superagent-architecture.md` |
| 9 | platform | ~~skill-vocab §3 口径偏差~~ 已修（cr-1451，2026-11-29）：直调 `load_skill` 同登记同注入，skill-vocab §3/§10 已同步 | ☑ cr-1451 | `platform/skill-injection-and-storage-vocab.md` §3 |
| 10 | webui | **31 个 `ctx.webui.declareClient` 无消费者**：现役 v3 装载走 wire 投影，声明半边待裁（清理或恢复） | ☐ | `webui/ui-rows-and-slots.md` 疑点块 |
| 11 | assembly | **manifest 行数账目未对平**：62→65 逐笔 CR 账缺衔接说明 | ☐ | `assembly/host-shell-row-manifest.md` §R8 |
| 12 | assembly | **数据根分类表缺 `index/`**：session-index 新顶层项未入表，待 owning 方裁定 | ☐ | `assembly/data-root-layers.md` |
