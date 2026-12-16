# 权限门交接（permission-gate-handoff）

> 性质：交接——权限门批 1-3 全部收口后的现场快照：落成面全景、决策链地图、真实遗留项与接力入口。本档是起点索引，不是二次事实源。
> 状态：现行 · cr-1077 2026-11-14 · 主档 [permission-gate-plan.md](permission-gate-plan.md)（模型 + 决策序 + 批 3 落地段）。**批 1/2/3 已全部收口并提交（cr-1061→1076，8 commit）；无未竟实施项，遗留项见 §三。** cr-1688 2026-12-10：设置链第三层（全局 config）开放 allow-full——见 §一 设置链行。cr-1730 2026-12-12：Agent 层（第二层）进 Agent 设置面板「默认会话设置 → 工具审批」行；设置单元删除落盘根修 cr-1729——见 §二.7。cr-1759 2026-12-15：Agent 层并入四档（与全局层同值域——分叉消解，门侧两层归一函数并源 `unitOnAsk`；委派子任务臂不继承的收紧不变）——见 §一 设置链行。cr-1760 2026-12-15：两层面板均按声明渲染（`ac-permission-gate/src/global-config.ts` 的 `agentConfig`——一份值域 + 全局 / Agent 两份说明；手写全局组与 Agent 面板专属词面退役）。
> 读者：权限域后续维护者（新会话开工前通读本文 + 主档 §一/§二；改门行为前再读门源头注释）。

## 一、落成面全景（全部已落地、已部署、已提交）

决策链：cr-1061 设计 → 1062 D10-D13 → 1063/1065 计划 → **1066 批 1 实施** → 1068 交接 → 1069 档位环（错）→ **1070 回滚裁决** → **1071 run 缓存补丁** → 1072 批 2 裁撤 → 1073 伪造向量定级 → **1074 批 3 实施** → **1075 补丁（环 + manifest 冒充洞）** → 1076 技能同步 → 1077 本档重写 → **1217 ISSUE-20 三面加固**（veto 归因裁决层；授权工件 `AUTHZ_FILE_PATTERNS` fs 恒禁〔dev 不解〕+ shell 名字级拦截；`settings['shell-tools'].extraLowRisk` 设置化白名单，risk 契约加第二参执行身份）→ **1256 四层缺省 ask**（有人会话四层全空弹卡，翻转 cr-1218）→ 1561 设置分层解析单源 → 1688 全局层 allow-full（用户裁决推翻 cr-1261 第三层部分）→ 1759 Agent 层并入同值域（分叉消解）。

| 面 | 内容 | 落点 | CR
|---|---|---|---|
| 契约 | `risk?: (args) => 'allow'\|'ask'\|'deny'` 纯函数建议（throw 按 ask；无 risk + needPermission ≡ 恒 ask） | `packages/ac-tools/src/contract.ts` | 1066
| 门行 | 决策序 0-5 主门（deny 直效 / allow 直通 / ask 上抛设置链 → approval 审批卡 → 批准注入 full-access）+ run 级批准缓存（命中同权注入，免问 ≠ 降权） | `packages/ac-permission-gate/src/index.ts`（约 215 行，头注释即行为规格） | 1066/1071
| 设置链 | 会话键 approval（BUILTIN_KEYS，四档——cr-1261）> Agent settings `permission-gate.json` > 全局 config `settings.permission-gate.onAsk`（持久两层同值域四档：allow / allow-full / ask / deny——全局 cr-1688、Agent 层 cr-1759 并入，用户裁决推翻「持久层无 full 档」；allow-full 免卡注 full-access；门侧归一函数并源 `unitOnAsk`，委派子任务臂不继承的收紧不变）> 缺省 ask（cr-1256）；解析单源 `ac-agents-core/src/settings-layers.ts`（cr-1561；`chain.normalize` cr-1759 收成单函数） | `ac-conv-settings/src/service.ts` + `agents/<id>/` + `packages/ac-permission-gate/src/global-config.ts` | 1066/1261/1256/1561/1688/1759 |

| 装配 | shell.yml v6 骨架行（tools 后）+ IMPORTED_ROWS；数据根已物化 | `apps/catalog/profile/shell.yml` + `ac-shell-rows/src/index.ts` | 1066
| 批 2 | ~~accessCapsOf~~ 裁撤——零代码残留，access 轴职责由 `effectiveAccessOfCall` 单源承担，档位不参与审批（cr-1070 终态） | 无（裁决档） | 1072
| 精确信任面 | permissions 第 6 词 `risk` 进 REVIEW 面（D11——信任位非执行边界：未授予不拒载，只降为不可信恒 ask 还能用）；免审通道 grants = manifest 全集自动含 risk | `ac-plugin-core/src/manifest.ts` + 前端 shim | 1074
| 装载边界硬闸 | `guardPluginModule(mod, manifestName)`：**manifestName 与模块名两处都查**（只查模块名会漏 manifest 叫 ac-evil 的冒充），冒充官方命名空间即拒载；fiber 名钉死 manifest.name（无名 fiber 会继承祖先名，owner 错挂）；接线 `assemblePluginRow`（boot）+ `loadSession`（plugin-dev）两条装载通道 | `ac-shell-rows/src/plugin-guard.ts` | 1074/1075
| 命名空间单源 | `isReservedPluginName`：`ac-` / `shell-` 前缀 + `root`；安装期 `validatePluginManifest` 早失败 + 装载期守卫再拦（防 manifest 事后改写）——**两层都要，缺一即洞** | `ac-plugin-core/src/manifest.ts`（谓词导出，plugin-guard 消费） | 1075
| 门行信任面 | `trusted()` 双臂：官方 fiber 名 ∪ `riskGranted(owner)` 回调（boot 注入 `makeRiskGranted`——读 registry.json 授予快照，fail-soft 空集 = 全插件不可信） | `ac-permission-gate` + `apps/shell/boot.ts` | 1074
| 测试 | gate 21 例（决策序全分支 + D11 双臂 + cr-1070 守护 + run 缓存同权）+ plugin-guard 7 例 + manifest 校验 4 断言 + 契约锚；全量 439 文件 3158 用例绿 | 各包 tests | 1066-1075
| 技能文档 | 插件技能词表增 risk + name 禁占官方命名空间（模板 + `__creator__` 物化副本双改） | `packages/ac-host-rows/templates/creator/skills/plugin-dev/SKILL.md` | 1076

部署实况：宿主 24164 / 壳 10072（2026-11-14 15:24 起），boot-graph 29 行含 permission-gate。全部改动已按批提交（`1038c3e4`…`1ecfa4c2`，工作树干净）。

## 二、关键事实（接手即需，防重新踩坑）

1. **两条硬红线（勿回潮）**：
   - **档位不参与审批**（cr-1070 用户裁决）：cr-1069 曾按旧「sandbox+ 档自由」语义补 4.5 档位免审环，被回滚并以守护测试固化。access 轴只管执行边界（full 跳复检/扫描），approval 轴管 ask 归宿——正交。
   - **旧框架已死**（cr-1065）：独立政策轴 / 12 格矩阵 / severityMax / kind / verdict 机器全部不存在。设计问题先回溯 cr-1061/1062/1065 轨迹，勿重新发明。
2. **三处实施偏差（cr-1079 修订第二处）**：approval 会话键走 conv-settings BUILTIN_KEYS 而非门行 registerKey（垫片注册键宿主 set 面不认——读写链静默断，harnessTier 正受害于此）；~~D7 无人桶判定先于设置链~~ **cr-1079 已还原为设置链后**（无人语义 = humanPresentOf 无人类参与，非 self 词法——预授权层 allow 在无人桶生效；链尾缺省 ask〔cr-1256——翻转 cr-1079 的链尾 deny〕）；批准/缓存命中都变异 `call.access = 'full-access'`（否则 base 档过门后撞工具内沙箱墙）。
3. **fiber 名的完整事实**（cr-1073 定级）：cordis fiber 名 = 插件源码自选字段（`Plugin.Base.name`——「display name」语义，可省略无校验），与 manifest.name 相互独立；无名 fiber 继承最近命名祖先。因此批 1 的「ac- 前缀即可信」有伪造向量，批 3 的解法是**钉死 + 双检 + grants 查询**三件套，不是单点封禁。
4. **risk 是信任位不是执行边界**：故意不进 EXECUTION_EXPLICIT_REQUIRED——未授予 risk 的插件照常装载运行，只是其 risk 自评被覆盖为恒 ask（每次过审还能用）。这与 D11「不可信还能用」语义一致，勿改成装载拒绝。
5. **门行对 ac-plugin-core 零依赖**：grants 查询经 `riskGranted` 回调注入（机制归位——编排层 boot 读快照，域行收回调）。改授予数据结构时只动 boot 的 `makeRiskGranted`。
6. **测试环境注意**：ac-plugin-core 的 installer 冒烟走 CLI 链，**不经过**壳 `assemblePluginRow`——守卫的 e2e 缺口见 §三-③。
7. **`__creator__` 保持缺省 ask**（未写单元文件）——审批链活体验证口；其他 19 身份 onAsk=allow（用户指示的全通行）。**Agent 层覆盖全局层**（cr-1688 实测：`__standard__` 的单元文件仍在，全局未设时其 ask 级调用按 Agent 层 allow 走沙箱档）——要让某 Agent 改用全局层，须移除该 Agent 的 `permission-gate.json`（恢复继承）——cr-1730 起可在 Agent 设置「默认会话设置 → 工具审批」行直接改档 / 恢复继承（四档 + 跟随全局——cr-1759 起 Agent 层可直接选全权档，不必删单元借用全局层；删单元经宿主编辑面落盘——cr-1729 根修：此前 `agents/update-config` 与 `agents/assembly/update` 的「null = 删单元」只改内存档，单元文件盘上留存、读回复活，只能手删）。核对提示：
单元文件是授权工件——Agent 的 fs 工具读写双禁且目录清单不显示，glob / grep 在大数据根上还会截断漏报；清点以运营者配置面（Agent 基座设置单元）为准。


## 三、遗留项（按建议优先级排序）

| # | 项 | 内容与落点 | 量级 | 状态
|---|---|---|---|---|
| ① | **官方工具行声明 risk（价值兑现位）** | 已落地（cr-1078，用户裁决 A 全套 + 测试构建纳入）。write/edit/str_replace_editor：朴素相对路径（`isPlainRelativePath`——无盘符/无 .. 段）→ allow，其余 ask；pwsh/bash：只读白名单 `isLowRiskCommand`（纯查看 + 只读 git + pnpm/npm test·typecheck·lint·build·check + npx eslint/tsc/vitest run——重定向/脚本块/$/反引号/heredoc 全禁 fail-closed）→ allow，其余 ask；web_search 恒 allow、browser 的 web 面恒 allow（读类面；cr-1712 2026-12-12：open 落本地文件 file:// → ask——browser 不接沙箱轴，本地文件读取不在读类 web 面内）。判定纯函数住 ac-sandbox-core（机制归位），工具行只挂引用。run_harness 裁决不动，恒 ask（submit_issue 已随 issue 功能退役 cr-1793）。**安全依据：allow ≠ full-access——直通后沙箱轴照拦（D9），实权限比「批准→full-access」更窄**。行为变更感受者 = `__creator__`（base 档缺省 ask）——pwsh 跑 git status/测试、write 写沙箱内文件不再弹卡 | 每工具几行 + 测试锚 | ✅ cr-1078 已落地
| ② | **人审 UI 认识 risk 词** | `StagingReviewModal.vue:157-162` 勾选警示只覆盖 ui/process/shell——risk 出现时用户只见裸词复选框，不知授予的是什么（「此插件 risk 自评将被采信，allow 直通」）。`ExtToolsPane.vue:105` 徽章兜底词表也是旧三词。是 ① 的用户面配套 | 两文件加 risk 分支 | ☐ 未立项
| ③ | **装载守卫 e2e 锚** | 「安装成功 + boot 装载被守卫拦下」全链无集成测试（单测已覆盖判定函数，风险低）；补一条经 `assemblePluginRow` 的用例 | 1 用例 | ☐ 未立项
| ③b | **shell 面授权工件可绕**（cr-1218，记录在案·暂不立项） | fs 面恒禁可靠（覆盖 ISSUE-20 原事故路径：write/edit 自签）；shell 面为文本级 best-effort——通配/变量拼接实测可绕（`Get-ChildItem … \| Where-Object { $_.Name -like '*-gate*' } \| %{ Get-Content $_.FullName }` 不含字面量即通过）。生产态 full 档 Agent 可改写他人授权工件。候选方向：shell 命令路径审计 / 授权工件写侧来源校验 | 独立立项 | ☐ 用户裁决暂不立项
| ③c | **四层缺省 deny 使 ask 级操作无审批机会** | ~~cr-1218 裁决维持 deny~~ **cr-1256 翻转（2026-11-23 用户澄清：有人会话缺省应 ask 弹卡）**——第四层改缺省 'ask'：有人桶四层全空落弹卡（人裁决），无人桶仍 D7 fail-closed 拒（fail-closed 语义移驻 D7 格，不再靠链尾 deny） | 门 `onAskOf` 链尾 + gate.test 缺省双用例 | ✅ cr-1256 已实施 |
| ③d | **授权工件文件名触发 shell 闸误拦** | cr-1217 的 `authzWriteViolation` 是全文子串匹配——正常登记 CR / 写文档时提到 `permission-gate.json` 会被拦（本轮实测：登记 CR 时被拦两次，需换写法绕过）。候选：限定为「写动词 + 工件名」组合判定，或仅拦重定向/写命令形态 | 判定收紧 | ☐ 待评估
| ④ | harnessTier 键宿主设不进 | 老 bug（同批 1 偏差 2 的病根）：垫片注册键宿主 set 面不认，approval 已用 BUILTIN_KEYS 先例绕开——harnessTier 是否照修待裁决 → cr-1094 用户裁决整键退役 | 键迁移 | ✅ cr-1094：键注册与 disabled 拦截臂已删、行不再 inject conv-settings；双树裂痕当前无活案例
| ⑤ | 小额清洁 | 主档 L5/L6 读者行重复；本档 §三引导语残留；插件技能 §2 仍教已退役的 requiredTags 写法（cr-953 后运行时零消费——照写的插件工具并非私有，是行集可见性）| 文案 | ☐ 顺手 |
| ⑥ | **审批等待点的中断与续跑**（cr-1643） | `askApproval` 的等待面不监听中止信号：等审批处 stop 不收束（run 无限等人）、壳重启后审批卡悬置而无人消费。解法 = 可恢复续跑：审批卡作检查点，中断即收束、批准到达唤起续跑 run 回放已批准调用 | 设计 [approval-resume.md](approval-resume.md)；门 + 会话服务 + loop 入口 | ☐ cr-1643 设计成文，实施未开始 |

以上都不阻塞、互不依赖；①② 建议同批（行为变更与其用户面配套出现）。

## 四、接力入口

1. **开工序**：读本档 §二 → 主档 §一（模型）§二（决策序）→ 门源头注释（行为规格单源）。动遗留项 ① 前先问用户粒度裁决。
2. **源码五件**：`ac-permission-gate/src/index.ts`（门）/ `ac-shell-rows/src/plugin-guard.ts`（守卫）/ `ac-plugin-core/src/manifest.ts`（词表 + 命名空间谓词）/ `apps/shell/boot.ts` 的 `makeRiskGranted`（授予注入）/ `ac-permission-gate/tests/gate.test.ts`（21 例行为锚）。
3. **红线流程**：动手前 `node cr/cr.mjs append` 登记；设计争议回溯 `cr/logs/cr-1061/1062/1065/1066/1070/1073/1074/1075.md`；提交按批（功能/装配/文档/chore 分开），双归属文件用 hunk 分离（先例：shell/boot.ts 在 cr-1067 与 cr-1074 间的 `git apply --cached` 拆分）。
4. **验证阶梯**：动 packages/apps → typecheck + test:unit + check:deps + 定向 eslint；动契约/词表/行集 → + `pnpm test` 全量 + webui:typecheck；动 UI → + build:channel。
5. **生效环**：壳侧行（shell.yml 点名包）→ `restart_shell`；宿主侧（ac-plugin-core 等）→ `restart_host`；只改码不跑无需重启。测试全绿 ≠ 运行时已生效。
6. **验证工具**：活体验证用 `__creator__`——**cr-1256 后四层缺省是 ask**：risk=ask 的调用在有人会话四层全空时弹卡（详见遗留项 ③c）；审批事实在 `workspace/home/agents/__creator__/interactions.jsonl`（kind=approval 条目）。cr-1218 起其只读命令白名单住 `agents/__creator__/shell-tools.json`。
