# AgentChat 0.9.0 发版盘点清单（状态回填版）

> 首版盘点：2026-12-30 00:2x（只读盘点）｜状态回填：2026-12-30 01:0x（自主推进发版前置后）
> 状态图例：**✅ 已完成** ｜ **⏳ 剩余需风栗拍板 / 外部动作** ｜ **⊘ 已弃用**
> 结论速览：**代码侧 0.9.0 已可发**（版本 bump 完成、工作树收口、全量单测 743 文件 / 6692 用例绿、typecheck / webui:typecheck / check:deps 绿、build:bundle 与 e2e-bundle 通过）；剩 **push main + 打 tag v0.9.0** 等用户动作；本地 `release:preflight` 唯一红点为 `ac-browser` 有界面集成测试的本机环境残留（cr-2177 既有记录，与本轮改动无关）。

---

## 一、必须发版前解决（现状回填）

| # | 条目 | 状态 | 处置 / 结果 | 出处 |
|---|---|---|---|---|
| 1 | **工作树未提交（cr-2200 + CR 台账）** | ✅ 已完成 | cr-2200 已提交 `acbba78a`（ac-ledger / ac-host-rows / ac-client-ui-singles / 新弹层与测试 / `cr/logs/cr-2200.md`，未夹带其他文件）；cr-2199 / cr-2201 / cr-2192 此前已 commit；另会话的 cr-2203 已提交 `9eec5bdc`；`reports/dsh-go-mobile-analysis.md` 按仓库惯例（reports/ 报告入库，cr-2193 先例）随 **cr-2204** 入库 `a6de7f08`；cr-log / cr-meta 台账独立 `ledger --force` 提交。 | `git log` acbba78a / a6de7f08；cr-2200 / cr-2204 |
| 2 | **0.9.0 版本 bump + CHANGELOG 归档** | ✅ 已完成 | `package.json` 0.8.16→**0.9.0**、`desktop/package.json` 同步 **0.9.0**；`CHANGELOG.md` 新增 `## [0.9.0] - 2026-12-30`（0.8.16..HEAD 批次摘要 + 既有 Unreleased 归入本版）；提交 `dcf9a970`。**打 tag / push 留给风栗**。 | `package.json`、`desktop/package.json`、`CHANGELOG.md`；`docs/release.md` L18-33 |
| 3 | **cr-2202：`boot.test` 宿主重启隔离** | ✅ 已完成 | 调查结论：**「boot.test 重启真宿主」不成立（误归因）**——用例 `onRestartRequest` 注入桩、直调本地 `HostServiceDesk.handle`，不接 CLI `exit 42` 路径；真实日志 `sender=__creator__`（活壳 `restart_host` 工具帧）与用例载荷 `agentId:'creator'` 不符；隔离单跑前后真实宿主 pid 恒 52748 不变。真实弱点已加固：boot.test 沙箱数据根按进程 pid 唯一（防全量+单跑共用目录/IPC pipe 串线）+ 越界断言；`vitest-setup-chdir` 摘除 `AGENTCHAT_HOME`/`CATALOG`/`TEMPLATES`/`STATIC`/`SHELL_BOOT`/`VERSION_JSON`/`EXE`/`NO_BRANDED_EXE` 渗漏；新增隔离回归用例。提交 `257c6caf`，状态 done。验证：boot.test + shell-bundle + host-revive 3 文件 30 用例绿（boot.test 8/8）。 | `cr/logs/cr-2202.md`；`apps/host/tests/boot.test.ts`；`scripts/vitest-setup-chdir.mjs` |
| 4 | **发版预检（`pnpm release:preflight`）** | ◐ 部分通过（剩 1 个既有环境红点） | 预检过程发现并修 3 个真实发版坑：① `pnpm-lock.yaml` 与 `ac-computer-use` 漂移（cr-2183 移除 `ac-agents` 依赖漏锁）→ **cr-2205** `ffc29f9d` 修（frozen-lockfile 通过）；② `scripts/e2e-bundle.mjs` `agents/create` 仍平铺 `{name}`（现行契约 `{config:{name}}`）→ **cr-2206** `958d2b76` 修，e2e-bundle 全链通过；③ `agent-settings-panel` 弹窗离场固定 30ms 等待满载假红 → **cr-2207** `1b204590` 改轮询（连跑 3 次 54/54 绿）。终版预检：步 1–3 绿；步 4 全量测试 **768/769 文件、6863/6864 用例过**，唯一失败 `packages/ac-browser/tests/browser-actions.integration.test.ts`「有界面：视口跟随窗口」（本机有界面 Chrome 窗口尺寸不生效，cr-2177 既有记录环境残留、ac-browser 本轮零改动、单跑稳定复现 5/6）；步 5 `build:bundle` 手动通过；步 6 `e2e-bundle` 手动通过。**业务代码无失败。** | `scripts/release-preflight.mjs`；`cr-2205` / `cr-2206` / `cr-2207`；`cr/logs/cr-2177.md` L43 |
| 5 | **移动端更新链路 HTTPS 清单未部署（若随 0.9.0 发 APK）** | ⏳ 剩余（用户/外部动作） | **mobile/app 版本判断：不随 0.9.0 bump，维持 0.1.0**——移动端为独立 `m*` tag 版本线（现 tag `m0.1.0`），与前次 v0.8.16 发版同口径；若风栗决定本轮发 APK，再 bump `mobile/app/package.json` 并打 `m*` tag。HTTPS `mobile-manifest.json` / 信任锚仍未部署（`remote-client-relay-plan.md` §9.7），不部署则应用内更新 404。 | `docs/design/platform/mobile-realdevice-verify-2026-12-29.md` L29；`.github/workflows/mobile.yml`；`mobile/app/package.json` |
| 6 | **桌面端更新/下载链路依赖服务器 secrets 与产物齐全** | ⏳ 剩余（用户动作） | `v*` tag 会并行触发 `publish.yml`（npm OIDC）与 `desktop.yml`（win nsis / linux AppImage / mac dmg+zip → staging → downloads → manifest 重算 → GitHub Release 信任锚）。需确认 `SERVER_HOST/SERVER_USER/SSH_PRIVATE_KEY` 已配且 staging 服务器可用（未配则本地产物只留 artifact，下载面不更新）；macOS 仍未签名/公证（已知边界）。 | `.github/workflows/desktop.yml`；`.github/workflows/publish.yml`；`remote-client-relay-plan.md` L487 / §9.7 |

### 本轮验证记录（如实入账）

- `pnpm typecheck` / `pnpm webui:typecheck` / `pnpm check:deps`：全绿（check:deps 预检内再次通过；基线存量 148 只拦新增）。
- `pnpm test:unit`（全量单测，顺序要求点名）：**743 文件 / 6692 用例全绿，exit 0**（117s）。随后已按序补跑 `pnpm --filter ac-ui-app build:channel` + `pnpm webui:build` 成对重建；全程未调 `restart_host`，真实宿主 pid 52748 不变（避免 23:26 构建/重启并发「agents 行缺席」事故）。
- `pnpm release:preflight` 第 1 次：步 1 失败（ERR_PNPM_OUTDATED_LOCKFILE）→ cr-2205 修复。
- 第 2 次：步 1–3 绿，步 4 失败 2（browser 环境残留 + agent-settings 时序假红）→ cr-2207 修后者；步 5 手动绿；步 6 先失败（e2e-bundle 载荷陈旧）→ cr-2206 修复后手动绿。
- 第 3 次（终版）：步 1–3 绿；步 4 **768/769 文件过**，唯一红 `browser-actions.integration.test.ts`「有界面：视口跟随窗口」（cr-2177 记述的本机环境残留，非本轮改动引入）；步 5/6 已分别手动验证通过。
- 提交链（本轮新增）：`acbba78a`（cr-2200）→ `257c6caf`（cr-2202）→ `dcf9a970`（release 0.9.0 bump）→ `a6de7f08`（cr-2204 报告入库）→ `ffc29f9d`（cr-2205 锁同步）→ `958d2b76`（cr-2206 e2e-bundle）→ `1b204590`（cr-2207 测试稳定）→ 台账 + 本清单提交。

---

## 二、剩余需风栗拍板 / 外部动作（发版清单）

1. **⏳ 批准并执行 push + tag**：`git push origin main`；`git tag v0.9.0 && git push origin v0.9.0`（当前 main 领先 origin 160+ 提交）。tag 推上去即触发 `publish.yml`（npm）与 `desktop.yml`（三平台桌面产物 + 下载面 manifest + GitHub Release 信任锚）。
2. **⏳ CI 观察**：`publish.yml` 的 `pnpm test` 在 ubuntu runner 会跑全量测试；本机唯一红点 `ac-browser` 有界面集成测试依赖真浏览器窗口（文件头 `describe.skipIf(!browserAvailable)`，无 Chromium 的 CI 会整件跳过）。若 CI 实跑该用例也红，需按 cr-2177 线另立 CR 修测试/环境门控——不要为了绿灯放宽判据。
3. **⏳ 移动端（可选）**：若本轮随发 APK 或更新：先部署 HTTPS `mobile-manifest.json` / 信任锚（§9.7），再 bump `mobile/app/package.json`（现 0.1.0）并打 `m*` tag 触发 `mobile.yml`；APK 仍为 debug 签名（release 签名证书未做，已知边界）。
4. **⏳ 发后核验**：`npm view @nefevcore/agentchat version` = 0.9.0（CDN 延迟 ~1 分钟）；下载面 `/downloads/0.9.0/` manifest.json 与 GitHub Release 锚一致；如发移动端核对 `mobile-manifest.json`。
5. **⏳ 服务器侧既有遗留（非阻塞）**：GitHub secrets / 部署钥、AK 轮换、22/3389 安全组收紧（remote-client-relay-plan §9.7）。

---

## 三、可延后（不阻塞本次发版）

### A. 移动端 / 远程链路

| 条目 | 现状 | 出处 |
|---|---|---|
| 任务 dock 展开态返回键真机复验（cr-2192） | 单测覆盖；cr-2201 记录「真机当前无带 todo 的会话可走查，待下次有 dock 时复验」 | `cr/logs/cr-2201.md` L35；`cr/logs/cr-2192.md`；`docs/design/platform/mobile-realdevice-verify-2026-12-29.md` L31 |
| CameraX 扫码运行时人工验一次 | `ScanActivity` 非导出，仅编译 + ELF 对齐验证；需从配对面板「扫码」人工验 | 同实录 L33 |
| 16KB zip 对齐 | APK 内未压缩 .so 仍按 4KB 页对齐（AGP 8.2.1 / Gradle 8.2.1）；16KB 设备直接映射需 AGP ≥ 8.5.1，工具链升级另立 CR | `cr/logs/cr-2190.md` L22；同实录 L34 |
| 多设备并发在线真机验证 | 单机，未验（待第二台设备） | 同实录 L32；`remote-client-relay-plan.md` §9.6 |
| 移动端「面」F3（声明下沉 B2）、F4（可选原生承接） | F1（cr-2195）/ F2（cr-2201）已落地；F3（`ac.faces.web.mobile` → wire + gen 链）仍为计划，允许表与行声明分离会漂移 | `reports/mobile-face-plan-draft.md` §四；`cr/logs/cr-2193.md`（cr-meta 2193=`plan`） |
| 移动端 Phase② 设置面板 Sheet 化（§9.4） | 既有形态，按真机反馈决定 | `remote-client-relay-plan.md` §9.4 |
| color-mix 残量消化（§9.5） | 棘轮上限 9，持续项 | `remote-client-relay-plan.md` §9.5；`scripts/check-webview-baseline.mjs` |
| 移动端其他未做：WebView 默认线形仍走 `rpc/call`（Mux 可按端点切）；上传分片进度 UI；审计分页/筛选 UI；多宿主/状态键剩余消费面；SSH/LAN 直连（需依赖/安全评审） | 已在 cr-2152/2153/2156/2161 等记录 | `cr/logs/cr-2152.md`、`cr-2153.md`、`cr-2156.md`、`cr-2161.md`；`remote-client-relay-plan.md` §9 |
| dsh-go 调研 P2 项（R10 Android 本机运行时 spike / R11 渐进原生 UI / R12 加密分享等） | 调研建议，未立项 | `reports/dsh-go-mobile-analysis.md` §0 / §5 |
| 桌面端远程设备页视觉走查（§9.2） | 用户动作 / 待确认 | `remote-client-relay-plan.md` §9.2 |

### B. 近期 CR 未收口 / 已知边界（非阻塞）

| 条目 | 现状 | 出处 |
|---|---|---|
| 交互式面板 P2/P3（cr-2118/2119/2120 与未做子步） | cr-2115 伞状态 `doing`；P1 完成，P2-a 工具进度面板、P2-b 多轮交互、P3 自定义组件面板 plan；第三方 isolated iframe 桥、非 run 面板调用落账、L3 黑名单一致性测试、IM 档 act/panel 映射未做 | `cr/logs/cr-2115.md`；`cr/logs/cr-2119.md` L19；`cr/logs/cr-2120.md` L25；`cr-meta.json` 2115=`doing` |
| timer 农历节假日静默失效 | `ac-timer-core/src/index.ts` `isLunarHoliday` 用 `import * as lunar` + `lunar.solarToLunar(date)`，Node ESM 下 TypeError 被 try/catch 吞掉恒 false（本轮复核仍在） | `cr/logs/cr-2165.md` L22；`packages/ac-timer-core/src/index.ts` |
| 记忆 v3 requireKind 开关待用户开启 | cr-2172 推广完成 10/10；后续需用户在设置 → 记忆归档开 `requireKind` 才 `set done`（兜底定时 t-eiq77e 12-30 09:30） | `cr/logs/cr-2172.md` L82 |
| 电脑操作（computer-use）未做项 | 低级钩子（WH_MOUSE_LL + LLMHF_INJECTED）与 RegisterHotKey 暂停热键未做；R2 / R9 未做 | `cr/logs/cr-2187.md` L32 / L36 |
| cr-2110 锚点 map 无界增长 | `.reply-anchor.json` / `.hour-anchor.json` per-agent 无界 map，会话删除不回收 | `cr/logs/cr-2110.md` L40 |
| cr-2111 间接调用 hintRuntime 匹配不到 | 仅丢提示不丢正确性 | `cr/logs/cr-2111.md` L48-52 |
| cr-2178 边界 | 不报归档阈值；v1 summary.md 概要不计 | `cr/logs/cr-2178.md` L29-31 |
| cr-2200 已知边界 | 含拉丁字母短关键词（如 "API"）走解码全扫慢路径；归档段只在主日志未凑满 limit 时补扫（truncated 提示） | `cr/logs/cr-2200.md` L34 |
| cr-1982 残余 | `ac-invoke` 工具描述仍以「归档整理轮的 session_digest」举例；既有流程同类缺步面（run 收束后下一次压缩边界落在 run 中段）候选修法另立 CR | `CHANGELOG.md` L15 |
| cr-1909/1910 已知边界 | anthropic 兼容网关对文本模型静默吞 image 块 → probeVision 恒 true，可池里手改 vision 标志 | `CHANGELOG.md` L42 |
| cr-1876 学习记录跨 Agent 共享 | per-Agent 域内写，跨 Agent 共享待宿主侧登记面；冷却窗内超限 400 不重触发 | `CHANGELOG.md` L95 |
| cr-2177 browser 有界面集成测试本机环境红 | `browser-actions.integration.test.ts`「有界面：视口跟随窗口」本机 Chrome 窗口尺寸不生效（5/6 绿）；本轮发版预检唯一红点，ac-browser 零改动 | `cr/logs/cr-2177.md` L43；本轮预检记录 |

### C. 活清单 `docs/design/meta/gap-backlog.md` 开放项（☐/◐）

| 条目 | 说明 | 出处 |
|---|---|---|
| A1 按 source 降档——Agent 间 / timer / fs-source 路径无硬边界 | IM 路径已闭合（cr-1568），余路径未实现 | `gap-backlog.md` §A 1 |
| 2a bash-scan 把裸 `/` 误判为 Unix 绝对路径 | 除法 / 日期格式可能被误拦 | §A 2a |
| 2b sandbox-access 档位改用 icacls/完整性标签 | 候选需求，缓行待评估 | §A 2b |
| 2c full-access 档位未生效复核 | 待复核三处链路 | §A 2c |
| 3 模板串转义税——传输层根治未做 | run_code / DX | §B 3 |
| 6 UI 全量浏览器走查 / 7 事件树手感 | 人工目验 / 产品手感 | §C 6 / 7 |
| 8 真机 WebView 兼容缺口残余 | 对目标真机跑清单核验 | §D 8 |
| 9/10/11/13 A2 声明位 / A3 npm 发布行包+市场 / A5 dep-graph 盲区 / A7 group 配置簇并源 | 架构演进缓行项 | §E 9-13 |
| 15 harness P3 观望 / 16 子 Agent 会话视图 P1 / 17 文档疑点批 33 条 | 外部条件 / 未实施 / 需人工定责 | §F 15-17 |
| 五、整理批移交疑点：protocol-spec A9 口径冲突、D1 规格字段滞后、remote-plan 引用残留 3 处、RPC 死链（`llm/pool-references` 等）、mic 符号漂移、31 个 declareClient 无消费者、manifest 行数账目、数据根分类表缺 `index/` | ☐/◐ 开放 | `gap-backlog.md` §五 #2/#3/#4/#5/#6/#10/#11/#12 |

### D. 文档 / 调研 / 其他

| 条目 | 说明 | 出处 |
|---|---|---|
| cr-2130 审计 F6-F8 待办 | ADT 域工具长描述（SAP 域主裁决）、.dsh 本地技能体量、非默认 Agent 人格偏长未动 | `cr/logs/cr-2130.md` L37；`docs/design/platform/llm-prompt-text-audit.md` L65-67 |
| perf-followups #5/#6 | 存量数据清理（可选）、诊断打点去留（观察一个版本后回收） | `docs/design/ops/perf-followups-2026-11-10.md` §5/§6 |
| mobile-face-plan-draft.md | 待裁决后迁设计正本（F3 未做） | `reports/mobile-face-plan-draft.md` 头部 |
| 桌面 macOS 公证、手机 APK release 签名证书 | 均未做（当前 debug 签名 / 未签名） | `remote-client-relay-plan.md` L487；`.github/workflows/mobile.yml` 头部 |
| 各 Agent memory/TODO.md / DONE.md | 仅 admin 的 `workspace/home/files/admin/memory/TODO.md` 属项目开发线，且停留在 2026-12-01（早已过时；P0/P1/P2 清零、剩余 ISSUE-23 打磨）；designer / editor / impc-consultant / deloitte-consultant 的 TODO 是各自业务挂账，**与 AgentChat 发版无关** | `workspace/home/files/*/memory/TODO.md` |

---

## 四、已弃用 / 已收口（不再作为发版待办）

- **`cr-meta.json` 中 `status: drop` 的 CR**：1031、1038、1040、1069、1195、1219、1220、1221、1340、1358、1397、1435、1436、1517、1545、1656、1711、1842、1895（共 19 条）——来源 `cr/cr-meta.json`。
- **gap-backlog 已闭环/归档项**：原 gap 第 1/3/4/5/6 项、polish P1-P12 / C3-C8、run_code 三立项、E2 宿主-壳读面搬迁三批、A6 ac-web-api 瘦身（随包退役失效）、§五 #1/#7/#8/#9 等——来源 `docs/design/meta/gap-backlog.md` §二 / §五。
- **移动端草案明确「不做」路线**：独立移动优先前端（C）、整体重写（D）、Flutter 第三栈、预先造声明式视图协议——来源 `reports/mobile-face-plan-draft.md` §五。
- **本轮已收口的历史待办**：admin TODO 头部「提交工作树（cr-1502 后）」早已过期；`mobile-realdevice-verify` §二 第 9/11 项中 cr-2192 已修并 commit；cr-2202（误归因 + 隔离加固）done；cr-2205（锁漂移）/ cr-2206（e2e-bundle 载荷）/ cr-2207（测试时序）已修并提交。

## 五、发版核对表（当前态）

- [x] 提交工作树（cr-2200 / cr-2202 / cr-2204 / cr-2205 / cr-2206 / cr-2207 / 台账 / 本清单）
- [x] bump 版本：根 `package.json` → `0.9.0`；`desktop/package.json` → `0.9.0`；`CHANGELOG.md` `[0.9.0] - 2026-12-30`
- [x] `pnpm test:unit` 全量绿（743 文件 / 6692 用例）；`build:channel` + `webui:build` 成对重建；`typecheck` / `webui:typecheck` / `check:deps` 绿
- [x] `pnpm release:preflight`：步 1–3 绿；步 4 仅余 `ac-browser` 有界面前端集成环境红（cr-2177 既有，非本轮改动）；步 5 `build:bundle` / 步 6 `e2e-bundle` 手动验证通过
- [ ] **（风栗）** `git push origin main` + `git tag v0.9.0 && git push origin v0.9.0`
- [ ] **（风栗/运营）** 确认 GitHub secrets / 下载服务器 staging 可用；推 tag 后核对 npm / desktop 三腿产物 / manifest 信任锚 / 下载面
- [ ] **（风栗，可选）** 移动端：部署 HTTPS `mobile-manifest.json` 后按独立 `m*` 线 bump `mobile/app` 版本并发 APK
