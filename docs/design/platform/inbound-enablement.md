# 入向通道（inbound）启用手册

> 性质：运营者操作手册——把 QQ 等外部 IM 接进 AgentChat 的启用步骤与排障。
> 状态：现行 · cr-1411 2026-11-29（P1~P4 落地后补写；设计正文见 inbound-channel-plan.md）
> 读者：要给自己/团队接外部 IM 的运营者；排查通道不工作的开发者。

## 1. 前置条件

| 项 | 要求 |
|---|---|
| 通道行 | `host.yml` 含 `inbound` 与 `inbound-face`（出厂已有——catalog 投影里可见） |
| 判定 Agent | 满足低权双判据之一：**① 低权 Agent**（行集只含 `host-face-client` 之类，不含 fs-tools/shell-tools/browser 等 17 类执行行）——否则通道**拒启**并记 warn；**② 通道配置 `receptionTools`**（前台能力面固化——判定会话工具面与 Agent 行集解耦，高权 Agent 如 admin 可入住，cr-1437） |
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
    "channels": [{
      "id": "qq",
      "adapter": "qqbot",
      "enabled": true,
      "receptionAgentId": "admin",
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

## 3. 关键配置项

| 键 | 缺省 | 说明 |
|---|---|---|
| `allowFrom` | `[]` | 白名单，**空 = 全拒**（fail-closed）。填 openid 或昵称 |
| `receptionAgentId` | 必填 | 判定 Agent；热切换会重新校验。**配合 `receptionTools` 时可为高权 Agent**（如 admin）——判据② 豁免行集要求（见下行） |
| `receptionTools` | 缺省四工具 | 判定会话工具面固化（cr-1437 前台能力面）：缺省 `['dispatch','conversations','reply','notify']`。经首投信封固化到会话快照——判定会话工具面恒为此清单，与判定 Agent 行集无关（高权 Agent 入住即受限形态）。清单含工作类工具 = 豁免失效 |
| 数据位置 | — | 判定会话真身恒在 `workspace/home/reception/`（sessions/ = 前台处理账；delegations/ = 通道通信账：入向消息+出向回执同卷，cr-1438 双端账本）——与判定 Agent 无关，换判定者历史随会话走 |
| `userIsolation` | false | true = 每 openid 独立判定会话（共享前台/团队场景） |
| `receptionTimeoutMs` | 120000 | 判定 run 超时 |
| `pendingTimeoutMs` | 1800000 | 分派任务过期（超时后用户需重新发指令） |
| `maxReplyChars` | 1400 | 单条出向上限（超出自动分片） |
| `maxRepliesPerPending` | 5 | 单任务 reply 次数上限（防刷屏） |
| `route.allowedTargets` | `"*"` | 可分派目标白名单 |
| `route.maxApprovalTier` | `allow-sandbox` | 目标会话档位上限（超档拒分派） |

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
| 日志 `通道 qq 拒启：判定 Agent ... 含工作类工具行` | 判定 Agent 不够低权 | 二选一：从其 `agent.patch.yml` 移除 fs-tools/shell-tools 等执行行；**或通道配置 `receptionTools: ["dispatch","conversations","reply","notify"]`**（前台能力面固化豁免——admin 等高权 Agent 即可入住，cr-1437） |
| 日志 `凭据不可用` | `credentialsRef`/`credentials` 都没命中 | 检查环境变量名与前缀 |
| 消息无任何反应 | `allowFrom` 不含你的 openid | 加进去（日志有「非白名单丢弃」） |
| 有回复但内容不对 | 判定 Agent 误判落点 | 看它的 run 轨迹；可在 `route.templates` 收紧 |
| 群消息无反应 | 群会话语义**未接通**（明确拒收，日志有记录） | 当前仅支持私聊 |
| 审批卡没人回 → 超时拒 | IM 审批恒单次档（§6.3） | 属预期安全行为 |

## 6. 安全边界（必读）

- **白名单空 = 全拒**；非白名单消息丢弃且不回任何内容。
- **档位上限**：IM 源缺省 `allow-sandbox`——full 档会话永不从 IM 路由。
- **审批恒单次**：远程面一次批准不放大为整轮全免。
- **出向脱敏**：终稿/reply/notify 均过密钥模式过滤。
- **消息明文经过平台服务器**——架构上无法避免，知情使用。

## 7. 判定者能力面（cr-1453）

判定者（reception）是**路由角色**，不是执行角色。能力面按「读面优先、写面最小、执行面不给」裁剪；清单落在通道配置 `receptionTools`（缺省 `DEFAULT_RECEPTION_TOOLS`），经首投信封 `meta.tools` 固化到会话快照（`reception/sessions/<uuid>/session.json`）。

### 7.1 读面（给）

| 工具 | 归属 | 作用 |
|---|---|---|
| `conversations` | 宿主能力面 | 会话清单（标题/预览）+ Agent 名册忙闲 + 工作区清单 |
| `read_conversation` | 宿主能力面 | 跨域会话完整历史分页 + 标题 + 最近 run 收束态 |
| `search_history` | 宿主能力面 | 跨会话正则检索（mtime 新→旧，候选上限 60） |
| `dispatch_status` | 宿主能力面 | 分派/任务状态：`verdict` = running/stalled/done/failed/not_started/settled_unrecorded/expired |
| `workspace_stat` | 宿主能力面 | 路径存在性侦察（限定已登记工作区，不做全盘探测） |
| `load_skill` | 壳侧行 | 加载工作区手册（`receptionWorkspace` 的 `skills/`） |
| `memory_grep` | 壳侧行 | 检索判定者自己的记忆时间线 |

### 7.2 写面（只给记忆）

| 工具 | 归属 | 边界 |
|---|---|---|
| `memory_write` | 壳侧行 | 只写判定者自己的记忆时间线（`MemoryService` 的 agentId 作用域），不碰文件/账本 |
| `reply` / `notify` | 宿主能力面 | 出向消息（锚定本源 / 显式收件人），属回执面 |

### 7.3 执行面（不给，明确反对）

`fs-tools` / `fs-search` / `shell-tools` / `str-replace-editor` / `run-code` / `browser` / `web-tools` / `subagent` / `plugin-dev` / `restart` 等一律不进判定会话——理由是**外部触发路径的权限放大**：IM 消息是外部输入，一旦判定者具备执行面，注入攻击的成功面从「消息投错会话」升级为「代码执行」。需要执行的任务走 `dispatch` 交给 worker。

### 7.4 怎么改

1. 改通道配置 `receptionTools`（数组，列工具名或行 id）。
2. 下一条入站消息到达时，宿主带 `meta.toolsOverride: true` 重写会话快照——**无需手清快照、无需重启**。
3. `workspaceMenu` 收窄 dispatch 可选工作区；`receptionWorkspace` 定判定会话挂靠工作区（手册 skill 随它走）。

### 7.5 已知边界

- `search_history` 只扫最近 20 个候选会话（按写入时间），全库检索要显式抬 `max_conversations`（上限 60）。
- `read_conversation` 单文件读取上限 8MB（超出读尾部）。
- `dispatch_status` 的 `run.finish` 取自目标会话账本最近一条 `run-end`；分派后目标 run 尚未起时 `verdict = not_started`（权限门/壳未拉起）。
