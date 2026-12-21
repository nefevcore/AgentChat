# 工具可见性的归属维度——「会话结构性工具」评估

> 性质：调研报告——cr-1918 为 `submit` 开出的「骨架行注册工具面」例外是否该立为通则，
> 以及现行有哪些工具同属性、各自该落在哪个维度。结论供裁决，不含实施。
> 状态：现行 · cr-1918 2026-12-21 立项（submit 落位时开例外）；评估待做
> 读者：裁决工具可见性模型的维护者；给新增工具选落位的人。

## 一、问题

cr-1918 把 `ac-submit` 放进 shell.yml 骨架区（v14），并在 menu-assembly.md §2.1 把
「骨架行不得注册工具面」收窄为「不得注册 **Agent 装备类**工具面」，判据写的是：
**可见性由会话快照决定、不经 Agent 菜单授予 = 会话结构性工具**。

这是一次立法修订，而修订时只看了 submit 一个样本。实际上现行工具里不止它一个
「该不该有」不由 Agent 装备决定——本文把它们摆齐，让裁决有对照面。要回答的
问题三个：

1. 「可见性由什么决定」到底有几个维度，现行工具各落在哪；
2. 骨架行注册工具面这件事，是 submit 独有的例外，还是一类工具的常态；
3. 若是一类，立法该怎么写才不是「每个新成员开一次例外」。

## 二、可见性的决定维度（现行事实）

| 维度 | 决定者 | 现行机制 | 例 |
|---|---|---|---|
| A. Agent 装备 | Agent 菜单（rows） | 行集 → `faceOfConfig` 展开 | fs-tools / web-tools / math / browser |
| B. 工具调用模式 | 生效 toolMode（会话覆盖 ？? Agent 档） | 入口工具的 `discover` 谓词 + `narrowToolsByMode` | run_code（tc-programmatic 入口） |
| C. 会话形态（交互轴） | 会话键形 / 会话身份 / 说话人 | `requiresInteraction` + `formDeniedBy`（self 桶自动排除） | ask_questions |
| D. 会话快照（发起方声明） | session.json | `effectiveConfigOf` 合成 rows / toolMode | 判定会话的 tools/toolMode 固化（cr-1437）；**submit**（cr-1918） |
| E. run 成因（授权随 run 生灭） | 本轮是否某类机制轮 | 工具体内守卫（调用时拒，不是可见性裁剪） | **session_digest**（仅归档整理轮） |
| F. 注册面恒在（基座设施） | 装了即有 | 骨架行直接注册 | **help**（ac-tools，按请求面限定可见集） |

两个观察：

- D 和 E 是同一个意思的两半——「这类 run 才该有它」。D 在**可见性**层做（快照不声明
  → 不进面），E 在**执行**层做（面里可见、调用时守卫拒）。session_digest 选 E 是因为
  整理轮不是会话身份（它是既有会话上的一轮），没有快照位可落。
- C 的排除是负向的（某形态**不要**），D 是正向的（某形态**才要**）。两者都说明：
  「Agent 装了哪些行」不是可见性的全部输入。

## 三、候选清单（同属性工具）

| 工具 | 归属行 | 行分区 | 可见性现状 | 与 submit 的异同 |
|---|---|---|---|---|
| **submit** | ac-submit（cr-1918 新） | 骨架 | 快照 `submit:true` → rows 并入；**rows 未声明的 Agent 面里可见**（注册面全量语义） | 本体 |
| **session_digest** | archive 行内注册（ac-shell-rows） | 骨架 | 面里恒可见；整理轮外调用被守卫拒（E） | **同属性、不同层**：它选了执行守卫而非可见性裁剪。cr-1914 实证：判定会话受限面漏它 → 整理轮无法提交；补丁是手工把它加进 DEFAULT_RECEPTION_TOOLS。这正是「按会话形态决定可见性」没有统一模型时的补丁形态 |
| **help** | ac-tools | 骨架 | 恒可见，按 `call.face` 限定可见集（F） | 基座设施：它的「面」是 run 请求面的函数，不是独立装备。与 submit 的共同点：都是「运行时的结构性能力」而非「Agent 的能力扩展」 |
| ask_questions | ac-ask-questions | 能力 | 菜单授予 + self 桶排除（C） | 不同：基础可见性仍是装备决策，形态只做排除 |
| run_code | ac-run-code | 能力 | discover 谓词（B） | 不同：模式入口，菜单仍要装；但 cr-1920 让子 Agent 按父模式继承——「模式随父」与「submit 随发起方」是同一思路（形态继承而非装备继承） |
| list_tools / read_agent_info | ac-host-rows（host-face） | 宿主 | 能力 | 不同：装备 |
| restart_shell / restart_host | host-face-client | 骨架（宿主能力面代理） | 装了即有，执行时审批 | **候选**：它们注册自骨架行 host-face-client，面向「Agent 自身运维」而非任务能力——与「Agent 装备」的边界也模糊；但__creator__ 的 rows 里显式列了它们（include 词形），说明当前按装备对待 |
| timer / update_agent_profile | host-face-client 代理 | 骨架 | 同上 | 同上 |

## 四、判据草案（供评估推翻或确认）

**工具是「Agent 装备」还是「会话 / 运行结构性能力」**，三问：

1. **菜单层能否表达它的可见性？** 能（fs-tools：这个 Agent 该不该读写文件是装备决策）
   → 能力层。不能（submit：哪些会话需要显式产出，菜单无此维度）→ 结构性。
2. **摘掉它的降级是否良定义？** submit：退回隐式终稿（消费面读作「未提交」）；
   session_digest：整理轮无法提交（归档空转）；help：help 不可用、描述全文不可达。
   三者降级都是「功能退化」而非「崩溃」，与骨架行的良定义降级要求一致。
3. **可见性输入是否随会话 / run 变化？** 是 → 结构性；否（恒在或只随 Agent 变）→ 装备。

按三问：submit / session_digest / help 是结构性；restart_* / timer / update_agent_profile
边界模糊（第 1 问「能」——菜单确实能表达；第 3 问「否」——它们随 Agent 不随会话）→
按现行（装备）处理是对的，不必动。

## 五、现行落位的分歧（需要裁决的点）

结构性工具目前三种落法并存：

| 落法 | 代表 | 优点 | 代价 |
|---|---|---|---|
| ① 骨架行 + 快照并入 rows | submit | 可见性精确（声明了才有，除注册面全量语义的边界）；一行一包；工具 + 指引段同包 | 开了 §2.1 例外；快照键 `submit` 是专用布尔，第二个同类工具就要再加键 |
| ② 骨架行内注册 + 执行守卫 | session_digest | 零新机制；授权随 run 生灭（整理轮结束即关） | 面里恒可见（普通会话也背着 schema + 指引）；受限面要手工补（cr-1914 补丁） |
| ③ 骨架基座行直接注册 | help | 最简 | 只有基座设施配得上这种「恒在」 |

分歧的根：**没有「结构性工具可见性」的统一声明位**。D 维度现在只有 submit 一个键。

## 六、待评估的方向（不预设结论）

- **甲、维持现状**：submit 例外写死在裁决簿，下一个同类再议。代价 = 每次
  重复一轮论证，且 §2.1 的例外条款会越写越长。
- **乙、立「会话结构性工具」为正式类别**：骨架行可注册，条件 = 可见性由会话 / run
  态决定 + 良定义降级；声明位泛化（快照键从 `submit` 泛化为 `structuralTools?: string[]`
  或由行自述「我按哪个会话谓词可见」）。session_digest 是否迁到 D 层（整理轮的
  run 事实落快照位？——整理轮不是会话身份，可能仍该留在 E）待议。
- **丙、收窄 submit 回能力行 + 模板点名**：撤回 §2.1 例外。代价 = worker 跑到未装
  该行的目标 Agent 时假阳性「未提交」（cr-1918 已否决过一次，列出只为完整）。

评估该回答的，是甲/乙之间选哪个、乙的声明位怎么泛化、session_digest 归 D 还是 E。
丙只作对照。

## 七、材料坐标

- 立法与判例：`docs/design/assembly/menu-assembly.md` §2.1；
  `docs/design/assembly/host-shell-decisions.md`〈会话结构性工具归骨架：submit〉
- submit 落地：cr-1918 / cr-1920（`cr/logs/`），真机探针会话 01a29922 / 01a29938 / 01a2993c
- session_digest 守卫：`packages/ac-shell-rows/src/archive-row.ts`（§2.2 注册、守卫文案、
  digestCommits 回捞）；判定会话补丁 cr-1914
- help：`packages/ac-tools`（cr-1819 渐进披露；`call.face` 限定）
- 交互轴：`packages/ac-agents/src/service.ts` formDeniedBy / humanReachOf（cr-1889）
- 模式轴：ac-agents `discoverTools` / `narrowToolsByMode`；ac-run-code `resolveEffectiveTools`
  （按会话快照 toolFaceOf 收窄——cr-1920 起对子 Agent 生效）
- 骨架行资格：host-shell-row-manifest.md R0b 三问
