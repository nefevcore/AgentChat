# webui 编译通道重划——共享面契约化（webui-channel-split）

> 性质：域深设计——前端包 client 面的划分判据、三条编译通道、公开面契约与边界规则；webui-v3 裁决二「中间态」的后继裁决。
> 状态：现行 · cr-1642 2026-12-07 立档并落地切片 0 / 1a–1e（构建确定性使 cr-1488 根因消解——测试构建不再改写生产 rev）；切片 2 消边为低优先后继；发布态构建器随 build-bundle 分发为后继项（§五 余留）。
> 读者：改 `apps/ui` 构建脚本 / 模块表 / 种子表、给 `ac-client-ui-*` 加跨包引用、写第三方 UI 插件的人。

## 一、取代关系与背景

| 项 | 值 |
|---|---|
| 取代 | `webui-v3.md` §4.4「种子词版本治理」段中 shared-modules 收集的中间态（cr-930 注记「全惰性化 = 包结构债务，后继立项」）；§4.5「external 根修」行的双保险（字面清单 + 路径归一插件）——本档以公开面声明取代两套机制 |
| 不取代 | webui-v3 的 wire / 模块系统 / revision URL / isolated 档 / 资产囚笼——全部保留；本档只换「哪段码进哪个产物」的判据 |
| 上游 | `webui-v3.md`（cr-923）；cr-1310（路径归一）；cr-938/1296/1300（共享面事故三连） |
| 参照实测 | 2026-12-07 扫描：34 个 `ac-client-ui-*` 间 216 处深路径 import vs 14 处包级；57 个文件被跨包深引；3 个包级环；R6/R7 前端 22 条边全在基线 |

### 1.1 根因：划分判据错位

现行四套划分（编译归属 / 种子表 / 骨架词汇 / 边界规则）共用一个隐含判据——**「谁伸手引了它」**：某文件被别包深引，它就进 `shared-modules.ts`，于是被内联进壳 main bundle；宿主模块表、种子表、`__deep` 导出面全是这一动作的派生物并对账。后果：

- 行的实体在宿主里（`tool` 行 bundle 2KB = 从宿主 require 回自己的三个文件再注册），摘不掉、换不了、独立版本不了；
- 每新增一处深引，要么静默双实例（cr-1296 frameScheduler / cr-1300 fallback-probes / cr-1310 chatOps 同族三连），要么三张表各加一行；
- 对第三方**没有合法 API 面**：种子契约全在 `ac-client-ui-*` 命名空间，而插件命名规约禁占用 `ac-` 前缀——第三方 UI 插件只剩 isolated iframe 一条路；
- 边界规则纸面在场、现实全豁免（R3 对 `ac-*` 明文豁免；R6/R7 入基线）。

### 1.2 新判据（一句话）

**包的 client 面分两半——插件面与共享面；跨包只准引共享面；共享面由提供方在 `exports` 里声明，不由消费方的伸手定义。**

| 半 | 目录 | 性质 | 产物 |
|---|---|---|---|
| 插件面 | `./client/*`（index.ts + 组件 + 本包私有） | 有生命周期、占席位、`ctx.plugin` 装配 | 行 bundle（`<pkg>/client/dist`，factory CJS + revision） |
| 共享面 | `./client/api.ts`（re-export 本包愿意公开的模块） | 无席位、无生命周期、纯 API/状态/通用件 | 壳 main bundle（经模块表外部化，单例归壳） |

## 二、三条编译通道

| 通道 | 成员 | 产物 | 判定来源（单源） |
|---|---|---|---|
| 壳 main | 壳 runtime + 骨架 3 件插件面 + 各包声明的共享面 + 库种子 | `apps/ui/dist`（ESM，内容 hash） | `exports['./client/api']` 在场 ∪ 骨架清单 ∪ 库 |
| 行 bundle | 各行插件面 + 本包私有文件 | `<pkg>/client/dist`（factory CJS + revision） | `ac.faces.web.entry` |
| 退役 | `shared-modules.ts` / `host-module-table.ts` 手工清单 / `__deep` 合成 / 两遍构建 / `skeletonModuleHost` / `shared-externalize` 相对归一 | — | — |

骨架 = **3 件**（theme / renderer / layout，协议持有者，ui-tree §2）——`package.json agentchat.client.phase: 'base'` 的 7 件集合是历史词，R7 相位守卫的 base 集合按本档收窄为骨架 3 件 + 共享面提供方（见 §四）。

## 三、公开面契约

### 3.1 声明形态

```jsonc
// package.json
{
  "exports": {
    ".": "./src/index.ts",
    "./src/*": "./src/*",
    "./client": "./client/index.ts",
    "./client/api": "./client/api.ts"   // 唯一跨包入口；撤 "./client/*" 通配
  }
}
```

```ts
// client/api.ts —— 提供方声明：本包愿意被别包引用的模块，逐项 re-export
export * from './themeStore.ts';
export { default as CodeCard } from './CodeCard.vue';
```

- 跨包引用词形 = **包名 `/client/api`**：`import { useChatStore } from 'ac-client-ui-conversation/client/api'`。
- 宿主模块表 = 生成物：`gen-webui-module-table.mjs` 扫 `packages/*/package.json` 的 `exports['./client/api']` + 骨架清单 + 库种子 → `apps/ui/scripts/host-module-table.ts`（键集）与 `apps/ui/client/shared-modules.ts`（键 → 壳实例）。两侧同源生成，对账锁从「锁清单」改为「锁生成器」。
- 模块系统解析：`require('<pkg>/client/api')` ① 种子命中 → 壳实例（与现在深词同路）；`__deep` 面退役——行 bundle 不再导出深路径，跨行引用一律经种子。

### 3.2 公开面准入（提供方自决，评审兜底）

| 准入 | 例 |
|---|---|
| ✓ 通用件 / 协议件 / 纯函数 / 类型 | renderer 的 CodeCard、SlotOutlet、useMarkdown；settings 的 SettingField、ConfirmDialog、schema；layout 的 uiStore |
| ✓ 稳定域服务 | conversation 的 chatStore / feedStore / viewer / historyApi；agents 的 rosterAccess |
| ✗ 行内部实现（组件本体、内部状态机） | ConversationView.vue 这类视图本体——被引是当前耦合的症状，切片 2 消边对象 |
| ✗ 第三方不该碰的 | 按 §五——`ac.faces.web.isolated:false` 的第三方插件可引共享面；`ui` 权限门管的是「能不能装」不是「能引什么」 |

公开面即承诺面：入列后收窄按版本走（wire `seeds` 区间对拍承接），**禁止**无声删导出（cr-938 类事故）。

### 3.3 第三方插件

- 第一方与第三方引**同一个面**（零特权路径 cr-474 在此兑现）：`require('ac-client-ui-renderer/client/api')` 对两类作者同词。
- 第三方包名不带 `ac-` 前缀 → `exports['./client/api']` 不进宿主模块表（它不是宿主共享面提供方），其 bundle 走 `isolated` 档或经 `inject` 声明依赖行。
- 构建入口：`ac plugin build <dir>`（切片 1e）——输入包目录 + 宿主模块表，产出与第一方同形产物；作者不必懂 `__ModuleLoader__` 格式。

## 四、边界规则（恢复实效）

| 规则 | 判定 | 落点 |
|---|---|---|
| R3 深路径 | 跨包说明符 ≠ `pkg` / `pkg/client` / `pkg/client/api` / exports 显式键 → 红 | `check-deps`（撤 M29 对 `ac-*` 的豁免）+ 构建纯度门同词闭环 |
| 单向 | 库 < 骨架 < 行；骨架不引任何行；行间只经对方 `./client/api` | R7（base 收窄为骨架 3 件）+ R6 放宽为「只经 api 面」 |
| R5 环 | 包级环含 `.vue` 边 → 红 | `check-deps` |
| 一套 vite 配置源 | main 与 channel 共享 vue 插件参数 / target / alias，只差输出形态 | `apps/ui/scripts/vite-shared.ts` |

存量环（layout↔system / agents↔conversation↔singles / agents↔timer）与 22 条基线边在切片 2 消化；切片 1 期间 R3 改词后基线同步收缩。

## 五、切片与验收

| 切片 | 内容 | 测试标准 | 验证目标（目的态） |
|---|---|---|---|
| 0 词汇对齐 | 骨架 = 3 件；`SKELETON4` 退役；`phase` 与 ui-tree 对齐；三判据合一；`skeletonModuleHost` 删；清陈旧头注 | typecheck / test:unit / check:deps | 全仓「骨架」一词只有一个集合；通道包判据只有一份实现 |
| 1a 生成器 | `gen-webui-module-table.mjs` 产出两张表 | 同上 + 生成物与手写版等值（一次） | 两张表头部带「生成物禁手改」且 `check` 模式可锁漂移 |
| 1b 公开面 | 各包 `client/api.ts` + `exports`；撤通配；深引改词 | typecheck / test:unit / check:deps / webui:typecheck | 跨包深引 = 0；`./client/*` 通配 = 0 |
| 1c 构建简化 | 去 `__deep` / 两遍构建；共享 vite preset | build:channel / webui:build / e2e-v3 | 产物形态不变（factory + revision）；main bundle 无双实例（frameScheduler 探针） |
| 1d 门恢复 | R3 撤豁免（40 项非前端行存量入基线，走 cr-1402 消化） | check:deps / build-determinism.test | 新增深引即红；同源码两次构建 rev 等值（cr-1488 根因消解，无需临时 outDir） |
| 1e 第三方通路 | `ac plugin build` / `init --web` / installPackage 自动构建；plugin-dev 技能补 UI 节 | third-party-web-plugin.test（脚手架 → install → wire → 物化 → 席位） | Agent 写的 UI 插件不经仓库构建链即可装载；产物与第一方同形（factory + revision + 种子外部化） |
| 2 消边（后继） | layout→system / agents↔timer / agents↔conversation↔singles；基线清零 | 全量 test + e2e | R5 前端环 = 0；R6/R7 前端基线 = 0 |

## 六、与代码的映射点

| 概念 | 代码 |
|---|---|
| 公开面声明 | `packages/ac-client-ui-*/client/api.ts` + `package.json exports` |
| 模块表生成 | `scripts/gen-webui-module-table.mjs` → `apps/ui/scripts/host-module-table.ts`、`apps/ui/client/shared-modules.ts` |
| 构建器 | `apps/ui/scripts/build-channel.mjs`（单遍；消费生成表） |
| 模块系统 | `apps/ui/client/module-system.ts`（① 种子 / ③ wire 行；深路径归一支退役） |
| 第三方构建 | `bin/agentchat.js` `ac plugin build` → `packages/ac-plugin-core/src/build.ts` |
| 边界门 | `scripts/check-deps.mjs` R3/R5/R6/R7 |

## 七、余留项

| 项 | 归属 |
|---|---|
| 切片 2 消边：layout↔system / agents↔conversation↔singles / agents↔timer 三环 + R6/R7 前端 22 条基线边 | 后继 CR（减债，非通路前提） |
| 发布态构建器：`apps/ui/scripts/build-channel.mjs` + vite 随 build-bundle 进 dist（当前 `findBuildChannel` 仅仓库 dev 态可达，缺席 = failed 回执不静默） | 发版批 |
| R3 撤豁免暴露的 40 项非前端行 `ac-*/src/*` 深引 | cr-1402 基线消化线 |
| 第三方非隔离行的 `ui` 权限人审面（当前走 approval 卡既有流程） | 插件域 |

本档纪律：切片 2 立项时补 §四 存量消化清单。