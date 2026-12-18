# WebUI v3 行热重载对带 Service 的前端行从未成立（webui-v3-row-reload-report）

> 性质：调研报告——boot-v3 `reload()` 的就地重物化路径在带 Service 的前端行上从未成立：根因、影响范围、当前修复状态与待裁决方向。
> 状态：已冻结归档 · cr-1842 2026-12-18 立档 · cr-1844 2026-12-18 裁决采纳并实施（A 整页重 boot + C 流式推迟守卫；B 否决）——本档冻结为决策轨迹，现行口径见 `docs/design/webui/webui-v3.md` §4.3.3 与裁决五注
> 读者：追溯「v3 行热重载为何退役、为何是整页重 boot」的人；现行口径看 `docs/design/webui/webui-v3.md` §4.3.3，实施与验证看 `cr/logs/cr-1844.md`。

## 结论速查

| 项 | 结论 |
|---|---|
| 现象 | `restart_host` / `wire/graph` 帧后通道 rev 变化 → 会话头 / 输入框 / 仪表整片消失，会话区变 `empty-chat` |
| 直接根因 | `apps/ui/client/boot-v3.ts` `reload()` 重装 rev 变化行时旧 fiber 未 dispose → 新 Service 撞同名注册抛错 → 行被跳过（cr-1842 已修：先 `await old.dispose()`） |
| 深层缺口 | 带 Service 的行重装后是**全新空状态**：`sessions.init()` 无人调、`roster.activeAgentId` 清零——就地热重载对它们从未成立过 |
| 影响范围 | 9 个前端行 `extends Service`，实质域行几乎全在（conversation / agents / group / jobs / singles / runview / workspace）——「纯展示行热更新」覆盖接近零 |
| 设计冲突 | `webui-v3.md` §4.8 裁决五「就地重物化」隐含前提不成立；§4.9 退役了 cr-846 的 `auto-reload`；`apps/ui/client/main.ts:76` 残留死注释 |
| 裁决（cr-1844） | **A 为主 + C 守卫**：非隔离行集合 / entry 变化（新增 · rev 变化 · 移除）= 整页重 boot（装配序列即生命周期）；流式窗口内推迟（`llm/delta` 末帧 2.5s，cr-846 守卫同款）；后台标签不推迟；**B 否决**（每行补启动链 = 长期腐化点）。顺带收口：行移除面（非隔离 → 重 boot，isolated → iframe 回收）、`wire/rebuilt` 帧与 `modules.invalidate` / `forget` 死面清除 |
| 已做 | cr-1838 TokenGauge 根修（已提交 `ca4253c0`，独立议题）；cr-1842 dispose 修复（随就地重装路径整体退役——cr-1844 移除）；cr-1844：boot-v3 `reload()` 改比对 → 重 boot（推迟门）、main.ts 接流式守卫、死面清除、用例改锁真机形态（HEAD 版探针红：`applies=2 · channel=err · service "svcProbe" has been registered`）、真机复核（rev 不变零动作 / rev 变化自动重 boot 后会话区在场）、设计档同步 |
| 未做 | （cr-1844 后余留，非本议题）dev 形态 `watch` 开关（cr-1330 摩擦）；换代窗口 `reload()` 撞 `wire 404` 的一次性未处理拒绝（重启窗口固有噪音，预存行为） |

## 1. 现象

用户反馈「restart_host / restart_shell 之后，会丢失整个控件」。真机复现（headless Chromium + MutationObserver 记录 `.session-token-gauge` 在场变化）：

| 场景 | 结果 |
|---|---|
| `restart_host`，通道 rev **不变** | 控件在场（`reload()` 走 `changed.length === 0` 零动作路径） |
| `restart_host`，通道 rev **变化**（之前跑过 `build:channel`） | 修前：console `[boot-v3] 行重载失败（跳过）"ac-client-ui-conversation"：Error: service "sessions" has been registered at <ConversationService>`，会话头 / 输入框 / 仪表整片消失 |
| 同上，cr-1842 修复后 | 不再抛错，但会话区变 `empty-chat`：头部、输入框、仪表仍不在——**激活会话丢失 + 新服务未启动** |

## 2. 链路

```
宿主 restart_host（换代）
  → WS 重连，WS_READY epoch 变化
  → main.ts onEpoch → reload()
  → fetchWire()：宿主重扫 client/dist，rev 变化行 entry URL 变
  → boot-v3 reload(): changed = entryChanged 的行
     → modules.forget(row.id)      （只清模块缓存）
     → 修前：直接 ctx.plugin(newPlugin)
          新 fiber apply → ConversationService 构造 → ctx.provide('sessions')
          → cordis: store[key] 仍被【旧 fiber】占着 → throw
          → channel.set('err') 跳过 → 该行新贡献一条没注册
     → 修后（cr-1842）：先 await old.dispose() 再装
          装是装上了，但新 Service 是全新空状态：
            · ConversationService.init() 没人调（wire 订阅 + 名册启动链——
              main.ts:62 ctx.sessions.init() 只在 boot 调一次）
            · RosterCore.activeAgentId = ''（激活会话随旧实例蒸发）
          → 会话区 empty-chat
```

触发条件补充：`wire/graph` 帧（宿主 `apps/ui/src/webui-row-v3.ts:233`，rev 变才发）与 `onEpoch` 都走同一个 `reload()`——所以**不重启宿主、仅 build:channel 后等 wire/graph 帧**也会触发同样路径。

## 3. 为什么以前没暴露

- 通道 rev 只在 `pnpm --filter ac-ui-app build:channel` 后变化；`restart_host` 多数时候 rev 不变 → 零动作路径
- `pnpm test` 里的 e2e-v3 会重建通道产物（cr-1488 实锤），之后首次 restart_host 就会撞上——开发者最近频繁「构建 + 重启」才显形
- 现有 `apps/ui/tests/boot.test.ts` 的 reload 用例只覆盖无状态插件（`apply() {}`）；我加的 cr-1842 用例在修前也绿——**测试未抓住真机形态**（见 §8 第 3 条）

## 4. 影响范围清点

前端行中 `extends Service` 的（`client/index.ts`）：

| 行 | 服务名 | 有状态？ |
|---|---|---|
| ac-client-ui-conversation | sessions | 是（feed 分区 / chat / unread / wire 订阅） |
| ac-client-ui-agents | roster | 是（activeAgentId / 名册缓存） |
| ac-client-ui-group | groups | 是 |
| ac-client-ui-jobs | jobBoard | 是 |
| ac-client-ui-singles | （见包） | 是 |
| ac-client-ui-runview | RunsClientService | 是 |
| ac-client-ui-workspace | workspaceBoard | 是 |
| ac-client-ui-renderer | vueRenderer | 骨架种子（不走 wire，不受影响） |
| ac-client-ui-theme | theme | 骨架种子（同上） |

即：**实质域行几乎全部有状态**——「纯展示行热更新」的实际覆盖接近零。此外行移除的卸载面也从未拆件（cr-931 注记「行移除卸载面本批不拆件」）。

## 5. 设计层冲突

`docs/design/webui/webui-v3.md` §4.8 裁决五：「更新 = 事件驱动（WS wire/graph·wire/rebuilt 帧——断连重拉全量）」= 就地重物化；§4.9 把 cr-846 的 `auto-reload`（整页刷新）列入退役清单。`apps/ui/client/main.ts:76-77` 还留着「产物更新自动刷新（cr-846）→ 自动 reload」的死注释。

裁决五的隐含前提——行可无状态重物化——对带 Service 的行不成立。

## 6. 当前工作区状态（未提交）

| 文件 | 状态 | 说明 |
|---|---|---|
| `apps/ui/client/boot-v3.ts` | M（+17/−2） | cr-1842：`rowFibers` Map；boot 装载记 fiber；reload 重装前 `await old.dispose()` |
| `apps/ui/tests/boot.test.ts` | M（+41） | 新增 cr-1842 用例（行内 Service 重装不撞同名）——**修前也绿，未真正锁住根因，需重写**（见 §8 第 3 条） |
| `docs/design/webui/webui-v3-row-reload-report.md` | 新 | 本报告 |
| `cr/cr-log.md` `cr/cr-meta.json` | M | 含 cr-1832~1837（他人在途）+ cr-1838 + cr-1842 登记——按惯例攒批 chore 提交 |
| 其余 M/??（renderer / FileEditsPanel / run-code / cr-1832~1837 logs） | — | 非本议题，未动 |

cr-1838（TokenGauge 根修）已提交 `ca4253c0`，与本议题独立。cr-1842 的 dispose 修复无论最终选哪个方向都应保留（防 fail-loud 遮蔽真实问题）。

## 7. 待裁决的方向

| 方案 | 做法 | 代价 |
|---|---|---|
| **A 整页 reload** | `reload()` 发现 rev 变化行 → `location.reload()`；删就地重装段（forget / rowFibers） | 违背裁决五字面；流式回复被打断（WS 断连重连期间本就丢帧）；草稿 / 滚动位置丢失 |
| **B 补齐生命周期** | 保留就地重装 + dispose；重装后按行调启动链（`sessions.init()` 等）+ 恢复激活态（lastContext） | 每个有状态行都要补一处，新行易漏——长期腐化点 |
| **C 延迟 reload** | 同 A，但 run 进行中推迟到收束（cr-846 原本有「流式 / 后台推迟」） | 同 A + 实现稍复杂 |

报告作者倾向 A 或 C：rev 变化只在开发态 `build:channel` 后发生，整页刷新可接受；收益是删掉一条从未成立的热重载路径。

## 8. 建议的验证口径（接手者）

1. **复现基线**：`build:channel`（改 rev）→ 浏览器开页面 → `restart_host` → 装 MutationObserver 记 `.session-token-gauge` / `.chat-header` 在场 + 捕获 console.error / unhandledrejection（过滤 ERR_CONNECTION_REFUSED / wire 404 噪音——重启窗口固有）
2. **判据**：重装后会话区不得变 `empty-chat`；激活会话保持；`ctx.sessions` 可用且已 init（wire 事件能到 feed）；`channel` 无 `err`
3. **测试要锁真机形态**：现有 jsdom 用例抓不住——真机是「插件顶层 `ctx.plugin(ConversationService)` + cordis 同 isolate 下两 fiber」；需让测试里第二次 apply 真的在旧实例未卸载时发生（或改用 e2e-v3 的真浏览器路径）
4. **文档同步**：`docs/design/webui/webui-v3.md` 裁决五加注（或改裁决）；删 `main.ts` 死注释；`cr/logs/cr-1842.md` 写详情；本报告裁决采纳后按规约归档
5. **验证阶梯**：动了 apps/ui → `pnpm webui:typecheck` + 双构建配对（`build:channel` + `webui:build`）+ `restart_host` 后按 cr-1488 判据核对 main hash / 通道 rev

## 9. 相关文件索引

| 文件 | 内容 |
|---|---|
| `apps/ui/client/boot-v3.ts` | reload() 本体（L164-209）；cr-1842 rowFibers（L100-105, L134, L187-206） |
| `apps/ui/client/main.ts` | onEpoch/onEvent → reload()（L40-49）；sessions.init() 单次调用（L62）；死注释（L76-77） |
| `apps/ui/client/module-system.ts` | forget / invalidate（L149-163） |
| `apps/ui/src/webui-row-v3.ts` | 宿主侧 wire/graph · wire/rebuilt 发射（L227-254） |
| `packages/ac-client-ui-conversation/client/index.ts` | ConversationService（L119-170）、init()（L174）、插件 apply（L211） |
| `packages/ac-client-ui-agents/client/index.ts` | RosterService（L392）、tryRestoreLastAgent（L340） |
| `node_modules/@agentchat/cordis/lib/index.js` | provide 同名抛错（L847） |
| `apps/ui/tests/boot.test.ts` | 装配 / reload 测试 |
| `docs/design/webui/webui-v3.md` | §4.3.3 断连/更新语义、§4.8 裁决五、§4.9 退役清单 |
