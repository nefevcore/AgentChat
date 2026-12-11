# ac-sap-adt — SAP ABAP ADT 工具行

AgentChat 的 **SAP ABAP 开发工具面**：37 个 `adt_*` 工具直连 SAP ADT REST 协议
（`/sap/bc/adt`，不依赖任何 SAP 闭源库），覆盖完整开发闭环
*搜索 → 读 → 改 → 激活 → 单测 → ATC → 传输 → 执行 → 调试 → 错误分析*，
外加代理尺度能力（协议级 `$batch`、整包发布门禁、DDIC 结构化编辑器、
一步建表、冲突检查本地快照、源码导出、离线 abaplint、co-change 分析）
与对话式建连接（从本机 SAP GUI 连接列表导入）。

## 引擎与单一事实源

引擎 = npm 包 [`@nefevcore/abap-adt-core`](https://github.com/nefevcore/dsh-adt)
（纯内核）——同一份代码同时服务 DeepSeek Harness 适配层（`abap-adt-dsh-plugin`）
与本行（源仓库 290+ 项测试锁定全部行为：策略/OCC 快照/$batch/调试器/quirk 回归）。
0.11 起 `adt_create_destination` 支持自由文本 `description`（连接用途备注，
list 面可见——Agent 起名的连接不再需要看名字猜用途）；FUGR/FF 函数模块解析
改走 search 定位，不再对未知组伪造 URI。
本行只做宿主适配（工具形状归一、能力门禁、fs/credentials/config 三缝），
**不含任何业务逻辑**——升级内核即升级两宿主。

## 本地制品（cr-1706：0.13.0 未发布 npm 期间的唯一来源）

内核 0.13.0 目前只在源仓库 `WorkDev/adt` 工作树里（`@nefevcore/abap-adt-*`
在 npm 的 `latest` 仍是 0.12.2，`0.13.0` 查 404），本行因此消费本地
`pnpm pack` 制品——**不发 npm 也照常升级**：

```
# 1) 源仓库打包（三个包都要：core 直接依赖，mock/protocol 是它改写不了的
#    0.13.0 传递依赖）
cd <WorkDev>/adt
pnpm --filter @nefevcore/abap-adt-protocol pack --pack-destination <AgentChat>/dist-tarballs
pnpm --filter @nefevcore/abap-adt-mock     pack --pack-destination <AgentChat>/dist-tarballs
pnpm --filter @nefevcore/abap-adt-core     pack --pack-destination <AgentChat>/dist-tarballs
# 2) 接回仓库
cd <AgentChat> && pnpm install
```

- `dist-tarballs/` 是**不入库**的本地制品位（`.gitignore` 拦）；
- 解析入口：本包 `dependencies` 的 `file:../../dist-tarballs/…core-0.13.0.tgz`
  + `pnpm-workspace.yaml` 的 `overrides`（mock/protocol 同指过去）；
- 改了源仓库 lib 后：**重打 tarball → `pnpm install`**（pnpm 按 tarball
  内容哈希识别，同版本号重打也会被认出）；
- npm 发布 0.13.0 后：删 `overrides` 整段，本包规格改回 `^0.13.0` 再 install。

## 启用方式

工具带 `requiredTags: ['sap-adt']` 门禁——只有 `tags` 里显式加了
`sap-adt` 的 Agent 可见/可调用（对齐 DSH 侧"默认不加载、按会话启用"的哲学；
未授权 Agent 的工具列表不会被 37 个工具淹没）：

```json
// <数据根>/agents/<id>/config.json
{
  "agent_id": "abap_dev",
  "name": "ABAP 开发",
  "tags": ["sap-adt"]
}
```

**demo 目的地默认开启**（进程内 mock ADT 服务器，零 SAP 系统端到端可用）。
直接对 Agent 说：`列出 ADT 目的地 → 搜索 ZCL_DEMO → 读取 → 修改 → 激活 → 跑单测`。

## 启停（settings['sap-adt'].enabled，热生效）

| 层 | 键 | 语义 |
|---|---|---|
| 行 config | `enabled: false` | 进程级硬停（boot 不注册工具；改后重载行生效） |
| 全局默认层 | `settings.sap-adt.enabled`（config.json，插件库弹窗） | 软停用：adt_* 从停用方暴露面移除 + 执行 veto；`config/changed` 热生效 |
| Agent 差异层 | `settings['sap-adt'].enabled`（Agent 页弹窗） | 覆盖全局层（`settingsOf` 合成——`true` 可在全局停用下单独放行本 Agent） |

## 引擎配置分层（热生效）

```
① 行 config（cordis.yml `sap-adt` 行 / bootTree）
② config.json 顶层 `sap-adt:` 段（引擎域：destinations/configFile/policy——
   进程级，非弹窗面；与 settings 域分工）
③ 显式 configFile（团队共享 YAML；相对路径锚定 AgentChat 数据根）
④ 工作区层（最近层——对话式 adt_create_destination 写这里；目录随宿主
   档案声明，AgentChat 不复用 DSH 的 .dsh-abap-adt）。锚点 =
   ac-workspace sandboxWorkdir 唯一事实源（与提示词 [工作目录] 同源）：
   Agent 会话 → 自身专用空间 files/<agentId>/.ac-sap-adt/destinations.yaml，
   single 预设会话（挂载项目工作区）→ <项目>/.ac-sap-adt/destinations.yaml
   （各项目各持一份，互不可见）；仅宿主直调（无身份且无工作区解析）→
   <数据根>/.ac-sap-adt/destinations.yaml
⑤ SAP_* 环境变量（仅权限开关，且仅在 ①-④ 均未设置时）
```

`config/changed` 事件热重载目的地表与策略（无需重启）。密码走
`passwordEnv` 引用（如 `ADT_DEV_PASSWORD`）：对话里直接告诉 Agent，
`adt_create_destination` 会存进 ac-credentials 全局级凭据（AES-GCM 加密），
配置文件只留引用。

```jsonc
// config.json 示例（`sap-adt:` 段）
{
  "sap-adt": {
    "demo": true,
    "defaultDestination": "dev",
    "destinations": [
      {
        "name": "dev",
        "url": "https://sap.example.com:44301",
        "client": "100",
        "username": "DEVELOPER",
        "passwordEnv": "ADT_DEV_PASSWORD",
        "strictSSL": false
      }
    ]
  }
}
```

## 宿主适配细节

| 缝 | 实现 |
|---|---|
| 工具注册 | 引擎 `DefinedTool`（参数已是标准 JSON Schema）→ `{name, description, parameters, requiredTags, execute}`；执行返回值经 `deepCompact` 去 `undefined` 后归一 `{ok, output}` / `{ok:false, error}` |
| 执行上下文 | `call.signal` → 引擎 `exec.signal`；`exec.agent.session.header.cwd` = `<数据根>/sap-adt`（工作区层锚点） |
| fs | `SapAdtFs`：node:fs 适配器，全部路径圈定 `<数据根>/sap-adt/`（快照 `.adt-snapshots/`、导出、abaplint 本地检查；越界即拒绝） |
| credentials | ac-credentials 全局级 ↔ 引擎密码引用词汇（`ADT_<NAME>_PASSWORD`） |
| 配置 | 行 config < `config.json` `sap-adt:` < configFile；`config/changed` 热重载；init 失败不拖垮宿主（无工具 + 日志，配置修复后热恢复） |
| 回收 | `ctx.effect` 反注册：调试会话 detach + mock 服务器关闭 |

写侧治理（per-destination policy 11 开关、dev/qa/prd 环境分级——prd 硬拒
执行/批量写/调试器、读侧敏感表黑名单）全部随引擎，`adt_permissions` 可查
每个目的地的生效策略。

## 使用规约注入（loop/before-run）

生效工具集含 `adt_*` 且调用方未停用时，行向 `request.system` 追加一块
`<sap-adt-tools>` 静态规约（对齐 ac-fs-tools `FILE_MENTION_GUIDE` 的
owner 行条件注入形态）——教模型在真实 SAP 系统上的安全习惯：

- **建请求先问**：新建传输请求 / 目的地等配置前先向用户确认，不得自建；
- **复用优先**：改对象前查未释放传输请求（`status=modifiable`），避免
  后端自动新建任务；
- **写前先读**（快照兼作乐观并发基准）、**删除必确认**、**探路起步**
  （新目的地先 ping / 查 `adt_permissions`）。

判据与文案都只认 `adt_` 前缀（代际无关——引擎换代换名不影响），引擎
升级后指引自动跟随；停用方（`settings['sap-adt'].enabled = false`）
不注入，与暴露面收敛同口径。
