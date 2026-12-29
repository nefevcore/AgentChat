# 入向通道（inbound）启用手册

> 性质：运营者操作手册——把 QQ 等外部 IM 接进 AgentChat 的启用步骤与排障。
> 状态：现行 · cr-1411 2026-11-29（P1~P4 落地后补写；设计正文见 inbound-channel-plan.md）；cr-1499 2026-12-01 增 §3.1 路由模板完整派活契约；cr-1709 2026-12-11 §5 增交互转发排障两行；cr-1796 2026-12-16 §5 增被动序号撞键排障行；cr-1900 2026-12-20 判定职位上提全局块 `inbound.reception`（§2 配置示例 / §3 键表 / §5 排障 / §7 / §9.2——通道级 `receptionAgentId` 等四键与 `userIsolation` 退役，升级步骤见 [reception-global-session-plan.md](reception-global-session-plan.md) §2.8）；cr-1902 2026-12-20 §3.1 增 `model` 字段（模板级模型选择——订阅额度耗尽时按模板切按量连接，不动目标 Agent 的模型）；cr-1906 2026-12-21 修首 run 装配时序（模板 `model` 自**首个 run** 起生效——此前首轮回落 Agent 模型）；cr-2169 2026-12-29 判定工具面 / 判定工作区改系统指定（§1 前置 / §3 键表 / §5 排障 / §7——`reception.tools` / `workspace` 两键退役，判定 Agent 行集不设限）
> 读者：要给自己/团队接外部 IM 的运营者；排查通道不工作的开发者。

## 1. 前置条件

| 项 | 要求 |
|---|---|
| 通道行 | `host.yml` 含 `inbound` 与 `inbound-face`（出厂已有——catalog 投影里可见） |
| 判定 Agent | 全局块 `inbound.reception.agentId` 指定（cr-1899：判定者是职位不是 Agent——一个职位一份）。须为**已存在**的 Agent——行集不设限（cr-2169：判定会话工具面由系统清单固化，与 Agent 行集无关；高权 Agent 如 admin 可入住）。块缺席 / Agent 不存在 → **全部通道拒启** + 一条 error（fail-closed）。判定工具面与挂靠工作区由系统指定（`DEFAULT_RECEPTION_TOOLS` / `<数据根>/reception-workspace` 自动登记），不提供配置 |
| 凭据 | QQ 开放平台的 `appId` + `clientSecret` |

## 2. 配置（两条路，择一）

### A. 环境变量（推荐——不落明文）

```powershell
$env:QQBOT_APP_ID="你的 appId"
$env:QQBOT_CLIENT_SECRET="你的 clientSecret"
```

配置里用 `credentialsRef: "env:QQBOT"` 引用（前缀可自定义，读 `<PREFIX>_APP_ID` / `<PREFIX>_CLIENT_SECRET`）。

### B. 内联（仅开发机）

```json
{ "credentials": { "appId": "...", "clientSecret": "..." } }
```

### 写在哪

`workspace/home/config.json`（数据根配置）的 `inbound` 域：

```json
{
  "inbound": {
    "reception": { "agentId": "admin" },
    "channels": [{
      "id": "qq",
      "adapter": "qqbot",
      "enabled": true,
      "allowFrom": ["<你的 openid>"],
      "credentialsRef": "env:QQBOT",
      "route": {
        "allowedTargets": "*",
        "maxApprovalTier": "allow-sandbox",
        "templates": { "work": { "approval": "ask" } }
      }
    }]
  }
}
```

改完**无需重启**（`config/changed` 热重载；也可 `inbound/reload` RPC 单通道重载）。

### 图形面（推荐，cr-2168）

设置 → 入向通道：通道清单按表单增删改——基础（id / 适配器 / 启用）、入口（白名单 / 凭据引用 / 可选工作区）、出口（缺省 / 无出口 / 转送）、派活路由（允许目标 / 档位上限）、行为参数（超时 / 合并 / 终稿模式 / 记账与看护）；表单未覆盖的键（路由模板 / 默认派活目标 / 看护阈值 / 内联凭据 / 第三方适配器自定义键）在「高级」以 JSON 对象编辑，保存时与表单合并、不丢手写键。每条通道显示运行态与**未启原因**（已停用 / 判定职位不可用 / 总开关关 / 适配器未知 / 凭据不可用），解析诊断列在清单上方。判定职位（判定 Agent / 读面时区）与总开关在同一节下方按字段编辑；判定工具面与判定工作区由系统指定、不提供配置（cr-2169）。下文键表仍是各键的事实源。

## 3. 关键配置项

| 键 | 缺省 | 说明 |
|---|---|---|
| `allowFrom` | `[]` | 白名单，**空 = 全拒**（fail-closed）。填 openid 或昵称 |
| `reception`（全局块） | 必填 `agentId` | 判定职位（cr-1899：一个职位一份，所有通道共用）：`agentId` 判定 Agent——热切换重校验 + 重登记（`session.register` rebind 刷新注册表；判定会话 uuid 不变）；`timezone` 判定读面时区（缺省沿 settings.timers.timezone，cr-1454）。`tools` / `workspace` 已退役（cr-2169：工具面与工作区由系统指定，见下两行）——配了启动有 warn 列键、值被忽略；通道级 `receptionAgentId` / `receptionTools` / `receptionWorkspace` / `timezone` / `userIsolation` 同样已退役 |
| 判定工具面（系统指定，不可配置） | `DEFAULT_RECEPTION_TOOLS` 12 项 | **无配置键**（cr-2169；原 `reception.tools` 退役）：判定会话工具面固化（cr-1437 前台能力面）——`ac-inbound-row/src/config.ts` `DEFAULT_RECEPTION_TOOLS` 12 项：路由/回执 3（`dispatch_task` `list_conversations` `send_reply`；notify 不在清单）+ 技能 `load_skill`（cr-1451）+ 读面 4（`read_conversation` `search_history` `dispatch_status` `probe_path`，cr-1453）+ 记忆 2（`memory_write` `memory_grep`，cr-1453）+ 归档整理轮提交面 1（`session_digest`，cr-1914；守卫仍在 `ac-shell-rows/src/archive.ts`——非整理轮调用返回 `ok:false` 无副作用）+ 告警闭卷口 1（`resolve_alert`）。经首投信封固化到会话快照——判定会话工具面恒为此清单，与判定 Agent 行集无关（高权 Agent 入住即受限形态）；清单不含任何执行面工具是安全不变量（单测守门）。要改 = 改常量并重启宿主，下一条入站消息带 `toolsOverride: true` 重写快照 |
| 判定工作区（系统指定，不可配置） | `<数据根>/reception-workspace` | **无配置键**（cr-2169；原 `reception.workspace` 退役）：判定会话挂靠工作区（cr-1451：手册 skill 跟工作区走）——登记表固定 id `ws-reception-workspace`，职位就绪时自动物化目录 + 补 `meta/workspaces.json` 条目（在场条目不覆写——运营者可改其 name / path）。手册放其 `skills/`；同时是判定会话的沙箱允许根。登记失败 → warn + 本次不挂靠（通道照常） |
| 数据位置 | — | 判定会话**全局一条**（cr-1899），uuid 住 `meta/inbound-reception.json`（`{ "reception": "<uuid>" }`）；真身恒在 `workspace/home/reception/`（sessions/ = 前台处理账；delegations/ = 通道通信账：入向消息+出向回执同卷，cr-1438 双端账本）——与判定 Agent 无关，换判定者历史随会话走；通道启停不碰它 |
| `receptionTimeoutMs` | 120000 | 判定 run 超时 |
| `pendingTimeoutMs` | 1800000 | 分派任务过期（超时后用户需重新发指令） |
| `maxReplyChars` | 1400 | 单条出向上限（超出自动分片） |
| `maxRepliesPerPending` | 5 | 单任务 send_reply 次数上限（防刷屏） |
| `route.allowedTargets` | `"*"` | 可分派目标白名单 |
| `timezone` | settings.timers.timezone | **已退役**（cr-1899 上提为 `reception.timezone`）：入向消息时间标注时区（cr-1454：正文带接收/受理/投递三时刻） |
| `mergeWindowMs` | 1200 | 同用户连发合并投递窗口（cr-1455；cr-1456 落盘恢复） |
| `mergeMax` | 5 | 单次合并投递消息数上限（cr-1455） |
| `digestMode` | `always` | 终稿回程模式（cr-1491）：`always` = worker 收束恒投判定会话【结束通知】（不携终稿全文），判定者 `read_conversation` 自读分流（≤600 字原样转发 / 长文摘要 ≤300 字 + 全文指引）`send_reply` 回用户；`explicit` = 仅 `dispatch_task{digest:true}` 触发（cr-1450 旧语义，通知携终稿全文）；`off` = 终稿直发、无通知层（cr-1520 起分派信封是事件信封——worker 终稿不再回执唤醒判定者，回程一律归本行 run/settled 订阅面）。两级超时兜底（一级 10min 投异常分析通知、二级落 undelivered 等被动窗补发） |
| `receptionWorkspace` | — | **已退役**（cr-1899 上提为 `reception.workspace`；cr-2169 全局块键亦退役——工作区由系统指定，见上表「判定工作区」行） |
| `route.maxApprovalTier` | `allow-sandbox` | 目标会话档位上限（超档拒分派；非法档位名 fail-closed） |
| `route.templates.<id>` | `{}` | 路由模板 = **完整派活契约**（cr-1499）：approval / workspace / agent / digest / outputLimit / model（cr-1902），见 §3.1 |

## 3.1 路由模板：一份完整的派活契约（cr-1499）

模板由运营者在通道配置里预定义；判定者只传 `template: <id>`，不传权限参数。目的是把「判定者每次手写容易漏的东西」沉到配置里——尤其 `workspace`（漏带 = 产物静默落 Agent 专用空间）与目标 Agent。

```json
{
  "route": {
    "maxApprovalTier": "allow-sandbox",
    "templates": {
      "dev": {
        "approval": "allow-sandbox",
        "workspace": "ws-mtoc7l26-yfif",
        "agent": "worker",
        "digest": true,
        "outputLimit": 800,
        "model": "deepseek@deepseek-flash"
      }
    }
  }
}
```

### 字段表

| 字段 | 类型 | 生效方式 | 说明 |
|---|---|---|---|
| `approval` | `deny\|ask\|allow-sandbox\|allow-full` | 物化进目标会话快照（信封 meta → `sessions/<uuid>/session.json`），权限门消费 | 只从模板取；不接受模型传权限参数。非法档位名或超 `maxApprovalTier` → 拒绝 |
| `workspace` | string（工作区 id） | `session.register.workspaceId`（目标会话挂靠） | 必须在通道可用工作区清单内（`meta/workspaces.json`，受 `workspaceMenu` 收窄）；不在 → 拒绝，**不降级成无工作区会话** |
| `agent`（别名 `target`） | string（Agent id） | 模板缺省目标 Agent（dispatch_task 未显式 `new`/`pair` 时开新会话到该 Agent） | 不存在 / 不在 `allowedTargets` / `settings.inbound.enabled=false` → 拒绝 |
| `digest` | boolean | 分派配对条目 `digest` + 回程形态 | 显式 `dispatch.digest` 优先（显式 `false` 可覆盖模板 `true`） |
| `outputLimit` | 正整数 | 追加一行【输出约束】到投递正文 + 回执/信封 meta 回显 | **文本级约束，不是强制截断**；显式 `dispatch.outputLimit` 优先 |
| `model` | string（`连接@模型` 或裸模型名） | 物化进目标会话快照（信封 meta → `sessions/<uuid>/session.json`），run 装配按它取模型（cr-1902；首个 run 即生效——壳侧装配前先落快照，cr-1906） | 只从模板取、无显式参数（判定者只能选模板 id）。`连接@模型`：连接须在模型池，清单非空时模型须被清单收录；裸模型名：须被某连接清单收录（全部清单为空 = 未做模型发现，不判）。典型用法：订阅额度耗尽时给模板配按量连接，不动目标 Agent 的模型 |
| `tools` / `levels` | — | **未实现** | 解析保留但 dispatch_task 一律拒绝（防「配了以为生效」；cr-1457 观察项收口） |

### 生效语义（显式参数优先、模板补缺）

- 显式 `new`/`pair` / `workspace` / `digest` / `outputLimit` **优先于**模板同名字段。
- 模板声明的字段**即使被显式覆盖也会校验**：配置漂移必须显式暴露，不能被「这次覆盖了」掩盖。
- `approval` / `model` 没有显式参数——只能来自模板（授权不可由模型传；模型选择同样只经运营者预定义的模板）。
- 模板只作用于 `new`/`pair`；`continue` + `template` 直接拒绝（不静默忽略）。

### 失败可见性（全部 fail-closed）

以下任一情况**拒绝派发、零投递**，错误文案指明模板 id/字段与可选值：

- 模板不存在；模板含未知字段（拼写错误）、未实现字段、类型/词形非法字段；
- `approval` 非法档位名 / 超通道上限 / `maxApprovalTier` 本身非法；
- `model` 引用的连接不在模型池，或模型不在该连接的清单内（裸模型名须被某连接清单收录）；
- 模板或显式 `workspace` 不在可用工作区清单；
- 模板 `agent` 不存在、不在目标白名单、或目标 Agent 关闭通道消息；
- `outputLimit` 非正整数。

### 物化边界（哪些字段进会话快照）

| 字段 | 落点 | 理由 |
|---|---|---|
| `approval` | 会话快照 `session.json`（首见固化） | 语义跨越整个会话生命周期，权限门在派发上下文消失后仍要读 |
| `model` | 会话快照 `session.json`（首见固化） | 任务会话的装配事实——run 装配按它取模型，跨会话生命周期持续生效（cr-1902） |
| `workspace` | 会话登记 `workspaceId`（会话快照面） | 决定沙箱允许根与 cwd，必须持续存在 |
| `agent` | 会话 `agentId` | 会话归属本体 |
| `digest` | 分派配对条目 | 派发期决策，收束回程时消费 |
| `outputLimit` | 投递正文 + 信封 meta | 派发期约束；不是会话持久授权 |

不把 `digest`/`outputLimit` 塞进会话快照：快照承载的是「持久授权与挂载事实」，派发期参数进快照会制造第二事实源。

### 安全边界：模板 workspace 是不是「隐藏授权」？

不是隐藏——模板只由运营者撰写（模型只能选模板 id、不能改字段），且 workspace 必须落在通道 `workspaceMenu` 白名单内。但它**确实是一份常驻预授权**：挂载工作区会扩展沙箱允许根，配合相对路径写入（risk=allow）即可免审批写该工作区。约束组合：

1. `workspaceMenu` 收窄可选工作区（模板 workspace 不在菜单内直接拒绝）；
2. `approval` 另受 `maxApprovalTier` 独立钳制——挂载不放松审批轴；
3. 显式 `workspace` 永远压过模板；回执 `workspaceId` + `templateApplied` 暴露来源；
4. 不给常驻授权就别在模板写 `workspace`，让判定者按任务显式传。

### 判定者侧只读面

`list_conversations` 返回 `templates: [{ id, approval?, model?, workspace?, agent?, digest?, outputLimit?, invalid?, unsupported?, unknown?, problem? }]`。判定者据此选模板，不需要猜模板名，也不需要读配置；带 `problem` 的模板 dispatch_task 必拒，读面先暴露。

### 明确不做

- `maxRuntime`：当前没有强制执行通道（run 中断靠 `dispatch_status` + 超时），加一个看似生效的字段只会制造新的静默陷阱。任务时长约束用现有 `pendingTimeoutMs` / 判定者读面。
- `readonly`：没有会话级只读工具闸；相对路径写入 risk=allow，`approval=deny` 也拦不住。真正的只读应通过目标 Agent 的行集（去掉写工具）表达，不是派发参数。

### 判定者侧怎么派活（可同步到 reception-handbook）

1. **先读再派**：`list_conversations` 一次拿全 `templates`（含 workspace/agent/digest/outputLimit/model/problem）、`workspaces`、`agents`——不要猜模板名。
2. **新任务优先用模板**：`dispatch_task { template: "<id>", text }`。模板已带 workspace/agent/输出约束，你不必手写；只模板形态（不写 `new`）时，模板必须声明 `agent`，否则会被拒。
3. **显式参数只用于当场判断**：用户明确要求换工作区/换目标/改摘要/改字数时再传 `workspace`/`new`/`digest`/`outputLimit`——显式值优先，模板补缺。
4. **派完看回执**：`workspaceId`、`templateApplied`、`digest`、`outputLimit`、`model`。若 `workspaceId=null` 且是开发/文件类任务 → 落点错了，补 `workspace` 重派（或换带 workspace 的模板）。
5. **失败即停**：模板不存在/字段非法/目标不存在/workspace 不在清单/model 不在模型池或连接清单 → dispatch_task 直接拒绝且**不创建会话**；按错误文案改配置或改参数，不要用假模板名或占位正文试探生产通道。
6. **`continue` 不带模板**：补充材料/同会话新任务走 `dispatch_task{continue}`，模板只用于 `new`/`pair`。

## 4. 验证通了没有

### 4.0 先跑冒烟脚本（推荐——不起整套系统）

```powershell
$env:QQBOT_APP_ID="..."; $env:QQBOT_CLIENT_SECRET="..."
node --experimental-strip-types scripts/inbound-smoke.mjs
```

逐项验证：① 适配器启动（token→gateway→WS→READY 全链）② **等你向 bot 发一条私聊** ③ 经适配器回发。
全绿即说明凭据、网络、平台协议**以及适配器实现本身**都没问题——剩下的只会是配置问题。

> 脚本直接复用 `packages/ac-im-qqbot` 的 `createQqBotAdapter`（cr-1434），不另写协议——
> 保证「冒烟测的就是生产跑的那套代码」。

| 退出码 | 含义 |
|---|---|
| 0 | 全链通过 |
| 1 | 某步失败（脚本会打印具体哪步 + 平台返回） |
| 2 | 缺凭据（环境变量未设） |

1. 在 IM 里给 bot 发一条消息 → 应收到回复（判定 Agent 的直答或分派后的终稿）。
2. `inbound/list` RPC → 看 `channels[]`（是否在跑）与 `pairings[]`（配对条目状态）。
3. 宿主日志搜 `[inbound/qq]` —— 每条入站/投递/绑定/回发都有行。

## 5. 排障

| 现象 | 原因 | 处置 |
|---|---|---|
| 日志 `判定职位不可用——全部通道拒启：判定 Agent 不存在或配置缺席：...`（cr-1899 前为 `通道 qq 拒启：...` 每通道一条） | 判定 Agent id 写错 / Agent 已删 | 改全局块 `reception.agentId` 为存在的 Agent——行集不设限（cr-2169：工具面由系统固化，admin 等高权 Agent 可入住；cr-2169 前的「含工作类工具行」拒因已随 `tools` 键退役） |
| 日志 `判定职位不可用——全部通道拒启：全局块 inbound.reception 缺席` | 升级到 cr-1899 后未迁移配置（通道级 `receptionAgentId` 不再读） | 按 [reception-global-session-plan.md](reception-global-session-plan.md) §2.8：`receptionAgentId` → `inbound.reception.agentId`，顺手删 `userIsolation`；存量两条判定会话先修剪到一条（loader 恰一条自动采用，多条 warn + 铸新）。补上块后 `config/changed` 热启，无需重启 |
| 日志 `通道 qq 的退役键被忽略：receptionAgentId, userIsolation` | 通道配置残留退役键（值被忽略，运行取全局块） | 删掉即可（不影响运行；告警是防「配了以为生效」） |
| 日志 `判定职位热更新被拒（保留判定者 ...）` | 热切换的目标 Agent 不存在 | 通道照常运行（旧判定者）；修正目标 Agent id 后再切 |
| 日志 `凭据不可用` | `credentialsRef`/`credentials` 都没命中 | 检查环境变量名与前缀 |
| 消息无任何反应 | `allowFrom` 不含你的 openid | 加进去（日志有「非白名单丢弃」） |
| 有回复但内容不对 | 判定 Agent 误判落点 | 看它的 run 轨迹；可在 `route.templates` 收紧 |
| 群消息无反应 | 群会话语义**未接通**（明确拒收，日志有记录） | 当前仅支持私聊 |
| 消息无回复、配对表却显示 `sent` / 出向账有 `delivered` | cr-1463 之前：适配器 `{ok:false}` 被当成功（修复后拒收不再冒充 sent：条目留 `settled`（原名 completed，cr-1620）、日志有 `outbound 发送失败` + 平台原文）。cr-1796 之后仅剩平台静默去重一类（见下行） | 拒收看日志原因：超被动窗口的回发走主动消息，QQ 官方 bot 主动消息受配额限制，被拒是常态——长任务应在窗口内先 `send_reply` 一句受理回执（cr-1463） |
| 只收到「已派活」、终稿没来；配对表 `sent`、无 `undelivered`、日志零失败 | QQ 按 `(msg_id, msg_seq)` 去重，重号**静默丢弃且仍 2xx**。cr-1796 之前 msg_seq 由适配器进程内计数——宿主在「已派活」与终稿之间重启（派活改了宿主侧代码后 `restart_host` 即触发）则计数清零回 1，终稿首片与已派活同号被丢 | 升级到 cr-1796 之后并重启宿主：序号改由配对表持久化供给（`meta/inbound-pairings.json` 的 `seqs[]`），跨重启续增。已丢终稿正文仍在条目 `text` / 会话账本，可手动取出 |
| 消息无回复、配对表条目 `settled`/`expired` 且带 `undelivered` | 出向被平台拒收（cr-1466 起拒收落条目：`undelivered.error` 带通道/片序/平台原文，`undelivered.text` 是未送达正文）——不再是「只留一行 warn 日志」 | **等该用户下一条消息**：它带来的新鲜被动锚会自动补发（前缀「【补发】此前未能送达的回复」，成功即 `sent` + `undelivered` 清）。想立刻看原因：读 `meta/inbound-pairings.json` 该条目的 `undelivered.error`，不再需要翻日志 |
| 审批卡没人回 → 超时拒 | IM 审批恒单次档（§6.3） | 属预期安全行为 |
| 派活会话里 Agent 提了问 / 弹了审批卡，IM 没收到「【需要你确认】/【需要你审批】」 | cr-1709 之前：交互事件不出壳进程，入站行在宿主侧收不到（提问转发在生产从未生效） | 升级到 cr-1709 之后并重启宿主即生效。仍未转发时按序查：① 该会话是否有在飞派活条目（`inbound/list` 的 `pairings[]`——未绑 run / 已收束的会话不转）；② 日志 `ask 转发失败`（平台拒收主动消息，多因超出被动窗口——此时已撤出挂起队列，改在 WebUI 待答卡作答） |
| 提问转发后，我发的下一句没进判定，只收到「已收到你的答复，继续处理中…」 | 设计行为（§7.3）：该用户有挂起交互时，下一条消息即答案 | 回答它即可；不想答就在 WebUI 待答卡处理——卡片被代答 / 关闭后，下一条消息恢复走判定 |

## 6. 安全边界（必读）

- **白名单空 = 全拒**；非白名单消息丢弃且不回任何内容。
- **档位上限**：IM 源缺省 `allow-sandbox`——full 档会话永不从 IM 路由。
- **审批恒单次**：远程面一次批准不放大为整轮全免。
- **出向脱敏**：终稿/reply/notify 均过密钥模式过滤。
- **消息明文经过平台服务器**——架构上无法避免，知情使用。

## 7. 判定者能力面（cr-1453）

判定者（reception）是**路由角色**，不是执行角色。能力面按「读面优先、写面最小、执行面不给」裁剪；清单 = 系统常量 `DEFAULT_RECEPTION_TOOLS`（`ac-inbound-row/src/config.ts`；cr-2169 前可经全局块 `inbound.reception.tools` 配置，cr-1899 前住通道配置 `receptionTools`），经首投信封 `meta.tools` 固化到会话快照（`reception/sessions/<uuid>/session.json`）。


### 7.1 读面（给）

| 工具 | 归属 | 作用 |
|---|---|---|
| `list_conversations` | 宿主能力面 | 会话清单（标题/预览）+ Agent 名册忙闲 + 工作区清单 |
| `read_conversation` | 宿主能力面 | 跨域会话完整历史分页 + 标题 + 最近 run 收束态 |
| `search_history` | 宿主能力面 | 跨会话正则检索（mtime 新→旧，候选上限 60） |
| `dispatch_status` | 宿主能力面 | 分派/任务状态：`verdict` = running/stalled/done/failed/not_started/settled_unrecorded/expired |
| `probe_path` | 宿主能力面 | 路径存在性侦察（限定已登记工作区，不做全盘探测） |
| `load_skill` | 壳侧行 | 加载工作区手册（系统判定工作区 `<数据根>/reception-workspace` 的 `skills/`，cr-2169；此前由 `reception.workspace` 配置） |
| `memory_grep` | 壳侧行 | 检索判定者自己的记忆时间线 |

### 7.1.1 归档整理轮提交面（cr-1914）

| 工具 | 归属 | 边界 |
|---|---|---|
| `session_digest` | 壳侧 archive 骨架行 | 仅归档整理轮可提交总结（run meta 绑定 `archive-review-request`；非整理轮调用返回 `ok:false` 无副作用）。判定会话同样会触发归档整理轮，缺它时整理轮只能手工替代（cr-1189 §2.2 守卫语义不变） |

### 7.2 写面（只给记忆）

| 工具 | 归属 | 边界 |
|---|---|---|
| `memory_write` | 壳侧行 | 只写判定者自己的记忆时间线（`MemoryService` 的 agentId 作用域），不碰文件/账本 |
| `send_reply` / `notify` | 宿主能力面 | 出向消息（锚定本源 / 显式收件人），属回执面 |

### 7.3 执行面（不给，明确反对）

`fs-tools` / `fs-search` / `shell-tools` / `str-replace-editor` / `run-code` / `browser` / `web-tools` / `subagent` / `plugin-dev` / `restart` 等一律不进判定会话——理由是**外部触发路径的权限放大**：IM 消息是外部输入，一旦判定者具备执行面，注入攻击的成功面从「消息投错会话」升级为「代码执行」。需要执行的任务走 `dispatch_task` 交给 worker。

### 7.4 怎么改

能力面与工作区由系统指定（cr-2169），**不提供配置**：

1. 改清单 = 改 `ac-inbound-row/src/config.ts` `DEFAULT_RECEPTION_TOOLS`（工具名；不得加入执行面工具——不变量有单测守门）并重启宿主。
2. 下一条入站消息到达时，宿主带 `meta.toolsOverride: true` 重写会话快照——**无需手清快照**。
3. 手册放 `<数据根>/reception-workspace/skills/`（登记表固定 id `ws-reception-workspace`，职位就绪时自动物化 + 登记；运营者可改其 name / path，系统不覆写）。`workspaceMenu` 收窄 dispatch_task 可选工作区（通道级入口属性）不受影响。

### 7.5 已知边界

- `search_history` 只扫最近 20 个候选会话（按写入时间），全库检索要显式抬 `max_conversations`（上限 60）。
- `read_conversation` 单文件读取上限 8MB（超出读尾部）。
- `dispatch_status` 的 `run.finish` 取自目标会话账本最近一条 `run-end`；分派后目标 run 尚未起时 `verdict = not_started`（权限门/壳未拉起）。

## 8. 判定读面时序标注（cr-1454）

判定者需要「这条消息何时到达」作为时序基准（缺时间轴会把待机读成故障、把「最近活跃」当成「用户指的那个会话」）。实证：2026-11-29 判定者把 13:08 睡眠 / 15:08 唤醒与消息时序对不上，误判定时任务停摆。

### 8.1 入站正文的三个时刻

`inbound-row` 的 `receptionText` 在正文头（「来自 …」之后）落三行：

```
[时间] 平台接收 2026-11-29 周日 16:40:23 +08:00
       首次受理 2026-11-29 周日 16:40:23 +08:00
       本次投递 2026-11-29 周日 16:40:23 +08:00（与首次受理同一时刻）
       （判补投：若本行时刻明显早于你现在的时间，说明这是恢复重投的旧信封——按 requestId 判重，勿重复分派）
```

| 字段 | 来源 | 语义 |
|---|---|---|
| 平台接收 | `InboundMessage.at`（适配器从平台 `timestamp` 解析） | **平台侧事实**——消息在 IM 平台被接收的时刻。适配器给不出时显式写「未知（适配器未提供时间戳）」，不静默填当前时间 |
| 首次受理 | 配对表 `PairingRecord.createdAt` | 宿主第一次接受这条消息的墙钟（幂等键首次落库时刻） |
| 本次投递 | `Date.now()`（构造投递文本时） | 本信封投进判定会话的时刻。与首次受理相差 >2s 时标注「补投…不是新消息」 |

格式恒为 `YYYY-MM-DD 周X HH:mm:ss +HH:MM`（带秒 + 带偏移：判定常见判断是「相隔几分钟」，秒级与偏移缺一不可）。

### 8.2 时区

通道配置 `timezone`（可选）→ 全局 `settings.timers.timezone` → `Asia/Shanghai`。**不用进程本地 TZ**：宿主与壳环境可能不同，账本字段（`timestamp`）已含偏移，文本标注必须同源。

### 8.3 pending 分派表

```
- qq-maind-088095cc → 会话 01a2…（pending，受理于 2026-11-29 周日 16:40 +08:00，4 分 23 秒前，判定新会话分派（admin））
```

绝对时刻（分钟精度）+ 相对年龄双给：只有「N 分钟前」时，长时间挂着的项无法与外部事件（通道断连/宿主重启/睡眠）对时。

### 8.4 补投与幂等

- 宿主层：同一平台消息（`msgId`）或同一内容指纹（`msgId` 缺席，10 分钟窗）重投 → **不重复登记、不重复投递**（配对表幂等键拦截）。
- 壳层：inbox 恢复会把**同一信封**再投一次，正文里的「本次投递」仍是首投时刻——故正文给出「判补投」判据行，判定者据「本行时刻 vs 当前时间」区分「补投」与「新消息」。
- 信封 `payload.meta` 同时携带 `receivedAt`（平台）/ `deliveredAt`（首投）——账本审计与壳侧诊断可追溯，不依赖文本解析。

### 8.5 已知边界

- 未在壳侧落「补投声明」独立账本行：该行会插在入站行之后，破坏「上下文末条 = 当前消息」这一既有不变量（实测会让两处恢复面用例的终稿流失）。补投判据由正文判据行 + meta 双时间戳承担。
- 平台接收时间依赖适配器：QQ 适配器取网关 `timestamp`；某些平台通道可能只给本地接收时刻，此时三者近似相等。

## 9. 合并投递（cr-1455）

### 9.1 现状核查结论（为什么不是并发问题）

| 问题 | 结论 | 证据 |
|---|---|---|
| 多条同来是并发还是串行？ | **串行**。同一会话有串行化门（`ConversationMachine.plan`）：空闲 → `run`（决策即占门），忙 → `queue`（inbox durable）或 `steer` | `packages/ac-shell-conversation/src/state.ts` `plan()` / `runStarted()` 断言「串行化门冲突」 |
| 判定者会被多个 run 交错执行吗？ | **不会**。`busy` 同步置位，`plan` 与 `runStarted` 之间无并发缝 | 同上（代码注释与断言行） |
| 既有保护有哪些？ | ① 串行化门（同会话一次一 run）② inbox durable 队列（busy 消息持久化，崩溃可恢复）③ 投递方式 `delivery`（cr-1542：silent 不唤起；防自激靴带 = replyTargetOf 自回环判定 + completion 标记 + 引导文案，budget 已退役）④ 判定输入预算（`PENDING_TABLE_LIMIT` + `TOTAL_CHARS_BUDGET` 40k）⑤ 归档阈值（长会话压缩） | `state.ts` / `ac-shell-conversation` `deliveryOf` / `service.ts` `receptionText` |

**结论**：并发控制已经存在且正确。「补缓冲」要补的不是并发，而是**决策次数与上下文增长**——N 条连发 = N 个串行判定 run = N 次决策 + 上下文逐轮累积 + 可能 N 次重复分派。

### 9.2 合并投递（本改动）

`inbound-row` 在**投递面**做短窗合并：同通道窗口内到达的多条消息合成**一个信封**投给判定会话。

```
窗口 mergeWindowMs   缺省 1200ms（可配 0 = 关闭合并）
上限 mergeMax        缺省 5 条（超出立即转下一批，不等第二窗口）
分桶                 按通道（cr-1899：userIsolation 的 openid 分桶退役——同通道不同用户的连发也合并，配对条目各自独立）
投递方式             judgeDeliveryOf：判定会话上 pending 条目全属本通道才 steer，否则 queue（跨源不并批）
```

**取值理由**：
- 窗口 1.2 秒：实测连发间隔多在 200~800ms；再长（3~5 秒）用户会感到"平台没反应"，再短（<500ms）吸收不了连发。
- 上限 5 条：合并的意义是"一次判完"，超过 5 条正文本身就会变长；同时给"下一批"留出空间——合并不追求一次吞完。

### 9.3 不变量（合并的边界）

| 不变量 | 实现 |
|---|---|
| 每条消息**独立登记**（配对表 requestId / 通信账 / 幂等键） | 合并只发生在 `deliverReception`，`table.register` 与 `recordChannelInbound` 仍逐条 |
| 每条 requestId **不丢** | 正文逐条分节头 `requestId = …`；信封 `meta.inboundRequestIds` 携带全量；`meta.inboundRequestId` = 首条（回程默认锚） |
| 每条**时间戳不丢** | 分节内「平台接收 / 首次受理」逐条给；批次头只给本次投递时刻 |
| 一次判定 run **收口全部 N 条** | `run-started` 帧按 `meta.inboundRequestIds` 逐条 `bindRun`；`settleRun` 把同 `runId` 的其余条目一并 settled（`batchClosed`）——否则余下会挂到超时（用户看到「判完还在飞」） |
| **不丢消息** | 通道停止/重载时 `flushAllBuffers` 立即投出缓冲；超上限余量 0ms 转下一批 |
| 迟到的单条**不被吞** | 窗口外到达 → 不合并，各自成批 |

### 9.4 合并后的正文样例

```
[入向消息 · qq-main] 来自 来一点风栗(70EB…) · 本轮合并 3 条（0.8 秒内连发）
[时间] 本次投递 2026-11-29 周日 17:02:11 +08:00（3 条合并为一次判定；各自时刻见分节）

—— 第 1/3 条 · requestId = qq-mainb-ROBOT1.0_xxx ——
平台接收 2026-11-29 周日 17:02:10 +08:00 · 首次受理 2026-11-29 周日 17:02:10 +08:00
帮我整理桌面那份清单

—— 第 2/3 条 · requestId = qq-mainb-ROBOT1.0_yyy ——
平台接收 2026-11-29 周日 17:02:10 +08:00 · 首次受理 2026-11-29 周日 17:02:10 +08:00
顺便把重复的合并一下

—— 第 3/3 条 · requestId = qq-mainb-ROBOT1.0_zzz ——
平台接收 2026-11-29 周日 17:02:11 +08:00 · 首次受理 2026-11-29 周日 17:02:11 +08:00
别太细

[pending 分派表] （空——无在飞任务）

（合并判定须知：本轮 3 条消息已在一次投递里给你，请一次判定完——① 同一话题…② 不同话题…③ 纯闲聊…④ 逐条判重按各自 requestId…）
（你是入向通道判定者：…本条 requestId = qq-mainb-…_xxx, qq-mainb-…_yyy, qq-mainb-…_zzz）
```

判定者据「合并判定须知」一次判完：同一话题 → 一次 dispatch_task（正文写「连发 3 条，主旨是整理清单」）。

### 9.5 已知边界

- 合并窗口内到达的**单条**消息会延迟 ≤1.2 秒投递（代价换合并能力）。要即时可配 `mergeWindowMs: 0`。
- 合并批次只有**一条终稿**（一次用户可见回复）——这是合并的目的；若判定者要为不同话题分别回复，应分别 dispatch_task 给 worker（各自回执各自回发）。
- `steer` 形态（判定 run 进行中的补充材料）不走合并：它由壳侧 `delivery:'steer'` 语义处理（cr-1542），合并层不介入。

### 9.6 缓冲的持久性边界（cr-1456）

**结论先行：强制终止不会丢消息。** 依据见下（含 SIGKILL 实验）。

#### 9.6.1 问题

cr-1455 的合并窗口把投递推迟了最多 1.2 秒，这 1.2 秒内消息只存在于**内存缓冲**——是 cr-1455 自己引入的新窗口（此前直通投递无此窗）。必须确认：强杀/崩溃/断电时落在窗口里的消息会怎样。

#### 9.6.2 各退出路径的实际行为

| 退出路径 | 缓冲行为 | 结论 |
|---|---|---|
| 优雅退出（`restart_host` exit 42 / `restart_shell`） | `stopAll` → `stopChannel(false)` → `flushAllBuffers` 立即投出；投递成功才出盘 | 不丢 |
| `SIGTERM`（可捕获） | 同上（cordis dispose 链） | 不丢 |
| **`SIGKILL` / 崩溃 / 断电** | 无 flush 机会；**消息正文已先落盘**（`meta/inbound-buffer.json`），下次启动 `recoverBuffers` 读盘重投 | 不丢（重投） |
| 投递失败（邮局未注入 / dispatch_task 抛错） | 条目原样留盘（`deliverReception` 返回 false 不出盘） | 不丢（留待恢复） |

#### 9.6.3 关键设计：先落库、投递成功才出库

```
onInbound:
  ① stageBuffer      → meta/inbound-buffer.json   （正文先落盘，同步原子写）
  ② table.register   → meta/inbound-pairings.json （配对键 + 幂等）
  ③ activateDelivery → 内存缓冲 + 窗口定时器
flush:
  await deliverReception(...)  // 走既有链路：信封 → 壳 inbox durable
  成功 → dropBuffered          // 才出盘（失败/崩溃则留盘）
```

**为什么出盘在投递之后**：此前实现是「先出盘再投」，优雅退出时进程可能来不及完成异步 dispatch_task，消息就既不在盘上也没投出去——那是修持久性时新造的丢窗口。改为「投递成功才出盘」后，最坏情况变成**重复投递**而不是丢失。

#### 9.6.4 重投的去重判据（防重复）

`recoverBuffers` 启动时逐条判断，只有全部通过才重投：

| 条件 | 处置 | 理由 |
|---|---|---|
| 超龄（> `receptionTimeoutMs`） | 丢弃条目 | 配对表 `sweepExpired` 会给用户超时告知 |
| 配对状态已终结（settled/expired…） | 丢弃条目 | 已判定过 |
| **配对已绑 `runId`** | 丢弃条目 | 上代投递成功且判定 run 已起 → 「投递后-出盘前」崩溃窗口的去重判据 |
| 配对缺席（盘上有、表没登记） | 补登记后投递 | 崩溃在 register 之前的极端时序 |
| 其余（pending 且未绑 run） | 重投（0 延迟，不额外等窗口） | 正常恢复 |

**前置不变量（cr-1457）：盘面条目的 `msg.channel` 恒等于通道 `cfg.id`。** `recoverBuffers` 按它过滤本通道条目——通道身份由行在入口归一（`onMessage` 包装器覆写 `channel`），不由适配器决定。修前 qqbot 适配器硬编码 `channel:'qq'`，线上通道 id 是 `qq-main`，过滤恒空 → 崩溃恢复从未命中（缓冲盘面只增不减，SIGKILL 实验因夹具 id 恰为 `qq` 而假绿）。回归锁：service.test「通道身份归一」。

#### 9.6.5 实验证据（真实 SIGKILL）

可复现脚本：`packages/ac-inbound-row/experiments/cr1456/`（`child.mjs` 强杀 / `recover.mjs` 重启检查）。

```
$ node --experimental-strip-types packages/ac-inbound-row/experiments/cr1456/child.mjs
BEFORE_KILL staged=3 dispatched=0        # 3 条都在盘上，一条都没投出
$ # 该进程在 1.2s 窗口内 process.kill(pid, SIGKILL)
$ node --experimental-strip-types packages/ac-inbound-row/experiments/cr1456/recover.mjs
{ "stagedBeforeKill": 3, "dispatchedBeforeKill": 0,
  "stagedAfterRestart": 0,          # 盘上清空（已投出）
  "dispatchedAfterRestart": 1,      # 一次合并投递
  "mergedHeader": "...本轮合并 3 条（崩溃恢复补投：上代在合并窗口内被中断，本条批次重启后重投）",
  "hasAllTexts": true,              # 三条正文都在
  "deliveredRequestIds": ["qqb-k1","qqb-k2","qqb-k3"],
  "duplicateDeliveries": 0,         # 无重复
  "pairingCount": 3, "pairingStatuses": ["pending","pending","pending"] }
```

单元回归（`service.test.ts`）：入缓冲即落盘 / 强杀等价形态恢复投递 / 已终结不重投 / 已绑 run 不重投。

#### 9.6.6 残留风险（诚实列出）

| 风险 | 概率 | 影响 |
|---|---|---|
| 崩溃在「投递成功 → 出盘」之间的极小时窗（一次 `await` 返回后几行 JS） | 极低 | 重启后**重复投递**一次（不是丢）。判定者按 requestId 可判重 |
| 崩溃在「配对表持久化 → 激活投递」之间 | 极低 | 盘上无条目、配对表有 pending → 用户最终收到超时告知（不静默） |
| `meta/inbound-buffer.json` 本身损坏 | 极低 | 读盘按空处理（不阻断通道启动），该批消息走超时告知 |

#### 9.6.7 用户裁决记录（2026-11-29）

**合并窗口保持全局缺省 1.2 秒**——不改为「首条立即投 + 后续窗口内合并」。用户原话：「全局即可，远程环境 1 秒的等待可以接受」。此裁决已定，后续若有人提出「单条消息不该等 1.2 秒」，请引用本条：**这是有意的取舍**（换来连发不被拆成 N 次判定），不是未决项；确需即时可用通道配置 `mergeWindowMs: 0` 关闭合并。

## 10. 入站图片：判定者怎么看到图（cr-1460）

### 10.1 事实链路

```
QQ 图片鉴权 URL
  → inbound-row 下载转存 exports/inbound/<channel>/<openid>/<msgId>/<n>.<ext>
    （image.ts，cr-1406 P4；单图 ≤20MB，保留期 24h 随 sweepImages 清理）
  → 转存路径作为**多模态附件**挂进判定投递信封 payload.attachments
    （{kind:image, ref:绝对路径, mime, detail:low}，cr-1460）
  → 壳侧 attachmentsOf(env) → 账本行 attachments（cr-1278 旁路）
  → 回放还原 LlmMessage.attachments（toUser = agent_id ≠ viewer）
  → provider 经 ctx.workspace.resolveFile 物化 base64 → 模型直接看到图
```

### 10.2 为什么不是「给判定者 read_image」

**read_image 在判定者这里必然是假能力**（生产态）：

| 面 | 判据 | 结果 |
|---|---|---|
| `ac-fs-tools` read_image | `readDenyHitOf` = accessDeny ∪ readDeny；**accessDeny 含 PERSISTENCE_TREES，而 exports 在表内** | **拒绝**（`路径被访问黑名单拒绝（系统域读+写双禁）`） |
| provider 媒体物化 | `ctx.workspace.resolveFile`：根 = 数据根 ∪ 已登记工作区根，**不经 deny** | **放行** |

开发机因 `AGENTCHAT_DEV_MODE=1` 时 accessDeny 整表不注入，read_image 看似能读 exports——**这正是最危险的假绿**：本地能用、生产被拒。实测（`sandbox/verify-image-path2.mjs`）：

```
DEV_MODE = true（dev 时 accessDeny 整表不注入 → read_image 可读 exports）
exports 在 PERSISTENCE_TREES: true
生产态 read_image 读 exports: NO（accessDeny 命中）
```

结论：**多模态直挂是唯一跨环境稳定的路径**；不给判定者 read_image（给了也只是 dev 环境的幻觉）。

### 10.3 为什么 detail = low

判定者看图的目的只有一个：**认出这是什么、该交给谁**（截图/文档/照片/表情包/报错界面）。它不需要逐像素细节。

| detail | 用途 | 成本 |
|---|---|---|
| `low`（本实现） | 路由判断（是什么/给谁） | 最低 token |
| `high` / `original` | 细节识别（OCR、细粒度对比） | 高 token，且判定用不上 |

若判定者需要细节（例如判断截图里写的是哪份文件），正确做法是 **dispatch_task 给 worker**（worker 有完整工具面），而不是把判定会话变成图像分析会话。

### 10.4 正文形态（判定者看到的）

```
[入向消息 · qq-main] 来自 来一点风栗(70EB…)
[时间] 平台接收 2026-11-29 周日 19:16:16 +08:00
       首次受理 2026-11-29 周日 19:16:17 +08:00
       本次投递 2026-11-29 周日 19:16:19 +08:00（平台到投递相隔 3 秒）

（纯图片消息，无文字）

附件：1 个（image）——图片已作为多模态附件随本条消息提供，直接看即可

[pending 分派表] （空——无在飞任务）

[图片]
1. C:\…\workspace\home\exports\inbound\qq-main\70EB…\ROBOT1.0_…\0.jpg（253KB, image/jpeg）
```

**路径完整性**：`[图片]` 段给的是**完整绝对路径**（不截断）；此前正文里的「附件：image:<URL 前 80 字>」是**平台 URL 截断**，既不是可用路径、截断后也无法解析——cr-1460 已改为「N 个（image）…直接看即可」，不再把截断 URL 当路径给判定者。

### 10.5 已知边界

| 边界 | 说明 |
|---|---|
| 非视觉模型 | provider 侧剥离 attachments（`ac-llm-pool` 按模型能力判定），判定者看不到图——**read_image 同样无效**（同一模型），此时只能按文字路由或问用户 |
| 24h 清理后 | 账本行仍带 attachments 引用，文件已删 → 回放时降级为占位（`[图片无法加载: …]`），属历史事实的必然残留 |
| 图片数量 | attachments 白名单上限（`ATTACHMENT_LIMIT`）——超出部分不挂，正文 `[图片]` 段仍会列出（路径可用但模型看不到） |
| 单图大小 | 转存 ≤20MB；更大的图转存失败，正文给「下载失败」原因 |

### 10.6 张数上限（cr-1460 补）

`MAX_JUDGE_IMAGES = 5`（与 `ac-fs-tools` read_image 单次注入上限同口径）：单批超过 5 张只挂前 5 张多模态，余下在正文明示「另有 N 张图未附多模态——落盘路径已列出，如需查看请让用户分批重发」。

**为什么必须有这条**：attachments 随每一次回放重进上下文（判定会话是长滚动会话），张数不设限等于让一次连发 20 张图永久占据后续每一轮的上下文。`detail` 字段是声明式的（DeepSeek 无 detail 语义、GLM 忽略）——**真正压 token 的是张数上限**，不是 detail。
