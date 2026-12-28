# Agent 数据文档（agent-data）

> 性质：域深设计——Agent 身份与数据（档案、人设、插件单元数据、积累性状态、写者治理）。
> 读者：给 Agent 新增可编辑配置（<unit>.json）或积累性状态（目录/账本）的插件作者；装配切面先读 agent-assembly.md。
> 状态：现行 · cr-1004 2026-11-11 立档（批2/批2b 已落地，见下）· cr-1971 2026-12-23（§四 security：同壳子会话继承父会话挂载工作区根）· cr-1974 2026-12-23（§四 security：会话快照 workdir 层——壳垫片与宿主文件树同接）——cr-1008 2026-11-11 批1 检阅经代码核实（`agent.json` / `PROFILE_FILE` / 单元机制在 `ac-agents-core/patch-doc.ts` 均在位）。本文讲 **Agent 身份与数据**：
> 装配之外的 everything else——档案、人设、各插件单元数据、积累性状态。
> 后继：cr-1022 2026-11-12 立项菜单代数（cr-1025 修订：patch = 行定义菜单片段，词汇白名单）——本文 rebase 相关表述届时随换轨：定义面升级 rebase → 指纹校准（[menu-assembly.md](menu-assembly.md) §2.3）；origin 对账继续服务 config/docs 升级判定。
> 装配切面（`agent.patch.yml` 的合成代数）见 `agent-assembly.md`；
> 本文只消费其结果、不管它怎么合成。

## 一、身份模型与分家

```
Agent = 装配切面（assembly.patch.yml → agent-assembly.md）
      + 数据（本文档：档案 + 插件单元 + 积累性状态）
```

- 身份 = 跨会话连续性：agents/<id>/ 是持久地址（记忆、锁、点对点投递锚）；
- 分家判据：**改变装什么/怎么配 → 装配；改变行为参数/展示/积累 → 数据**；
- 装配代数不知 Agent（单向依赖）；本文档的写者治理负责装配文档的存放与
  写权限（身份层事实）。

## 二、目录布局（agents/<id>/）

```
agents/<id>/
  agent.patch.yml        # 装配切面（名字沿用——差量文档，内容只剩装配；agent-assembly.md）
  agent.json            # 档案数据（§三）
  AGENTS.md             # 人设文档（裸名入口——persona 消费）
  persona.json          # 人设单元数据（persona 行消费）
  <unit>.json           # 插件配置单元（§四：mcp/goal/memory/… 各自单元）
  sessions/             # 会话账本（§五）
  memory/               # 记忆时间线（§五）
  files/                # Agent 文件沙箱基准
  entries/              # 条目数据
  children/             # 子壳域（影子形态）
  interactions.jsonl    # 在途交互追加账
  activation.lock       # 单壳互斥锁
```

## 三、档案数据（agent.json）

单文件承载**框架解释**的 Agent 档案（替换 agent.patch.yml 的非装配字段）：

| 域 | 字段 |
|---|---|
| 模型路由 | model / provider / llm-params / max-steps |
| 授权档 | tier（base/sandbox/full-access）/ tool-mode |
| 展示 | name / description / virtual |
| 模板溯源 | **origin**（template + hash + configHash + docs/skills 逐名指纹——从 agent.patch.yml 迁入全量块） |

**origin 与 rebase 策略住这层**（装配文档只带 base 指纹）：模板升级时由
origin 对账决定是否对 assembly.patch.yml 触发 rebase（agent-assembly.md §五
的调用方）；docs/skills 指纹继续服务 copy-on-write 升级判定。（cr-1022 落地后：
rebase 收窄为定义面指纹校准 + config 保留，origin 策略面只余 config/docs。）

configHash 口径（cr-1995）= 活体读面投影指纹（`presetLiveConfigOf`：readAgentConfig
投影、rows 换为菜单片段 defs id 清单——去骨架、排序；stableStringify 键序无关），
写面（adoptShell 物化 / boot follow）一律落盘后经 `recordOriginOf` 读回记，与
reconcile 比对同源——此前写面记内存「模板 config 换 id」形态，cr-1022 后与读面
合成投影恒不等，模板升级跟随分支实际走不到（恒判「config 已被编辑」）。

## 四、插件单元数据（<unit>.json 机制——cr-906 切片二已落）

机制单源：**各插件自定自读**——框架不解释内容；单元文件赢、装配文档内联
为窗口兜底；单元名 param-case、锁保留字（config/auth/agent.patch/preset-origin）；
读写经 ac-agents-core readPluginConfig/writePluginConfig（原子写）。**删除是
显式动作**（cr-1729）：writeAgentConfig 只写不删——宿主编辑面两个补丁写口
（update-config / assembly/update）按「现值有、合成后无」调 removePluginConfig
删单元文件；此前「null = 删单元」只改内存档，文件留存、下次读回复活。

各插件的数据形态（独立小节，随插件演进各自维护）：

### persona（人设）

- `persona.json`（单元）赢；装配 settings 内联 `{ text?, file? }` 兜底；
- `file` 词形：**裸文件名（如 AGENTS.md）→ Agent 目录内文档**；路径 → 文件系统；
  file 优先 text 回退（cr-912 裁决：现机制全覆盖，零码改收口）。

### mcp（服务器清单）

- `mcp.json`（缺省清单文件）：`{ servers: [...] }` 或裸数组——**文件存在即
  整体替换行基线**（cordis.yml mcp 行 config），改动下一调用热生效；
- Agent 差异层 = 指向自己的清单文件即覆盖（可含池外服务器，调用时懒注册懒建连）；
  调用范围按生效清单收敛（cr-2127：工具面恒为单工具 `execute_mcp_tool`，
  服务器清单经 before-run 指纹注入的 `<available_mcp_servers>` 上下文块告知——cr-2131 取代原提示段；`enabled:false` 隐藏该工具）。

### goal / todo

- 会话桶状态（conversationId 寻址），住会话域非 Agent 域——列此仅为单元清单
  完整性；数据形态见各 owning 行。

### memory

- `memory/timeline.md` 单文件时间线（结构化条目——宿主铸造头含物化单调 `seq:N`，
  cr-1252；fs 裸写条目降级兜底）；`memory/timeline.forget.md` 遗忘归档
  （memory_forget 移入，回收站语义：不进注入/检索，fs 可读恢复）；
- 工具面 memory_write / memory_grep / memory_forget；注入水位 `.anchors.json`、
  整理轮水位 `.dream.json`（均行私有）；dream 整理轮（cr-1254）经自会话唤醒，
  不改写时间线文件。

### security（沙箱）

- `security.json`（单元）：`allowedPaths`（追加允许根，字符串数组）/ `workdir`
  （相对路径解析基准）/ `accessDenyPaths` / `readDenyPaths`（追加黑名单）等；
  全局层（`config.json` `settings.security`）打底、Agent 层覆盖（`settingsOf`）。
- 消费（每次工具调用现读）：壳侧 workspace 垫片 `sandboxAllowedPaths` =
  `allowedPaths` ∪ 会话挂载工作区根 ∪ 共享授予 → 工具行基线
  `createAgentSandboxCache`；允许根 = 会话当前工作目录 ∪ 上述并集 ∪ Agent 专用
  空间，黑名单恒优先；deny 键经 `denyExtrasOf`。
- 会话挂载工作区根（基准与允许根同源）对**同壳子会话继承**（cr-1971）：
  `spawn_subagent` 开的 uuid 会话没有 `meta/sessions` 条目，自身查不到挂载时按
  `agents/<id>/sessions/<cid>/session.json`（`origin=subagent` + `replyConversation`）
  逐级向发起会话取挂载根——只认 `subagent` 来由（`task` / `inbound` 会话不借链），
  环 / 超长链由 16 步 guard 截断。
- 会话快照 `workdir` 层（cr-1974）：层序 **挂载 > 快照 > 显式 `security.workdir` >
  `files/<id>`**——快照的锚点（当前唯一写者 = 同壳 spawn 写父挂载根；跨壳 `task` / `inbound`
  会话快照暂无 workdir 写者——cr-1403 四键不含它，读面不限来由、写者另 CR 补）此前只经 `conv.effectiveConfigOf` 合成进 run 装配 config，
  垫片 `sandboxWorkdir` / `sandboxAllowedPaths` 读盘上 Agent 配置（`agents.settingsOf`
  = 全局 ∪ 工作区登记条目 ∪ Agent 层）看不到，fs 工具相对路径基准落回 `files/<id>`。
  现壳垫片经 `conversation.readSessionSnapshot(cid).workdir` 取（cr-1437 寻址契约：重定向
  会话随真身走），基准与允许根同源；不限来由（快照有锚点即本会话的作业根）；宿主文件树
  `workspaceTreeBase` / 读面基准 `readBases` 同层直读 `session.json`（label = 登记名或
  basename）。快照不进 `agents.settingsOf`：它是会话事实不是 Agent 配置，合成只发生在
  run 装配面（`effectiveConfigOf`）。
- 编辑面（cr-1732）：Agent 设置「沙箱 → 允许路径」行，只编辑 `allowedPaths`
  （单元内其余键原样保留、如实列出）；清空 = 恢复默认（单元内无其余键即删单元）。
  本单元**不进声明面**（cr-1760）——多行胶囊清单是专属控件行（webui-standard-controls
  §4.2 语义耦合维持原位），走 `raw.security` 专属通道而非 `raw.units`。
  单元是授权工件：`update_agent_profile` 工具面禁写（cr-1262），运营者写口 =
  宿主编辑面（`agents/update-config`）。

> 新插件指南：需要 per-Agent 可编辑配置 → 声明单元名，走 <unit>.json；**要进设置面板**
>（Agent 设置「行配置」分区 + 全局设置同名项两个 scope）→ owning 包声明模块导出
> `agentConfig`（契约与聚合见 [global-config-declaration.md §八](../platform/global-config-declaration.md)，
> cr-1760）——字段形状只写这一份，面板不再手写；需要积累性状态 → 自建目录（append-only
> 语义），勿混入配置单元。

## 五、积累性状态（非配置——不可重写面）

| 域 | 形态 | 说明 |
|---|---|---|
| sessions/<uuid>/ | 账本 messages.jsonl + inbox + journal | conversationId 寻址；ledger 行 owning |
| entries/ | 条目数据 | |
| interactions.jsonl | 追加账 | 在途交互 |
| children/ | 子壳域 | 影子形态嵌套 |
| memory/ | 时间线 | §四 |

这些是**事实记录**而非偏好声明：不参与文档合成、无「编辑」语义（归档/截断
走 owning 行的显式操作面）。判据：配置可以「改了就换」，事实只能「追加与
收束」。

## 六、写者治理（单一写者原则）

| 文档/域 | 写者 |
|---|---|
| assembly.patch.yml | 编辑面 / 创建流（preset 物化）/ rebase 策略（cr-1022 后：boot 校准，写入走原子纪律） |
| agent.json | 编辑面 / update_agent_profile |
| <unit>.json | 各 owning 插件 + 编辑面 |
| AGENTS.md / 人设文档 | 用户 / persona 行操作面 |
| 积累性状态 | owning 行独占（ledger/persona/memory…） |

## 七、迁移注记（随 cr-1004 实施批）

agent.patch.yml 拆分三向：rows → agent.patch.yml 差量化（含 base 指纹）；
档案字段 → agent.json（origin 全量块随迁）；levels → 装配条目 config。
确定性转换、幂等可逆，migrate 脚本一档（与 agent-assembly.md §七 同批；
基座/登记改名 `<base>.patch.yml`→`<base>.yml`、`installed.patch.yml`→`installed.yml` 同批顺带）。
