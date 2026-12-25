# run_code 程序体处理链：归一、预检与错误归因

> 性质：域深设计——模型提交的可擦除 TS 程序体从进入到返回的全链路：词法归一、模块语法预检、擦除护栏、错误定位、lib 运行时与返回面。各环节的判据、边界与代码映射点。
> 状态：现行 · cr-1652 2026-12-08 成文（精简批：预检并入共享骨架 / 子系统提出 / 死代码清理）；cr-1818 2026-12-17 输出通道 log → console（§二步 5、§六）；cr-2018 2026-12-25 return 有值时 console 丢弃提示（§6.1）。
> 读者：改 run_code 归一逻辑、worker 侧错误提示、lib 机制，或排查「合法程序被改坏 / 被误拒 / 报错无法定位」的人。

## 一、设计目标

模型写的程序体（可擦除 TS）有三类语感漂移是确定性的、可机器救活的：shell/Python 的 `#` 注释、跨行字符串、对象键名尾随引号。归一层的目标是**只救活不改坏**——合法程序字节零触碰，擦除结果必须与模型本意一致；不确定时宁可让真实报错露头，不做猜测性改写。

与之配套的两条原则：

1. **报错必须可定位**。擦除失败与运行时错误都要带程序体行列与源行，并按源码特征给出修复嫌疑——模型拿到错误就能自修，省一轮往返。
2. **预检是防呆不是安全边界**。`import`/`require` 预检拦截的是「模型忘了自己不能 import」这类笔误；真正的 containment 在工具桥（tools.* 代理 + 主线程 `ctx.tools.execute` 全门禁），恶意拼装不在预检面内。

## 二、链路总览

程序体在 worker 内的处理序（`packages/ac-run-code/src/worker.ts` `main()`）：

| 步 | 环节 | 住处 | 失败处置 |
|---|---|---|---|
| 1 | `normalizeSource` 词法归一 | `ac-run-code-core/src/normalize.ts` | 不会失败（确定性改写） |
| 2 | `findBannedModuleSyntax` 预检 | 同上 | `done{ok:false, error}` 带命中位置 |
| 3 | 包裹 async IIFE + `stripTypeScriptTypes` | worker.ts | 归一版擦除失败 → 回退原文再试；都失败报**原文**错误 |
| 4 | `vm.compileFunction`（filename=program.ts, lineOffset=-1） | worker.ts | SyntaxError → 行列 + HASH_HINT |
| 5 | 执行 `fn(tools, lib, …vars)`；worker 的 `globalThis.console` 已替换为收集器 | worker.ts + console-collector.ts | 运行时错误 → 行列 + 特征提示 + 末 3 条 console 输出并入 error |
| 6 | 返回值 `serializeValue` + `enforceOutputBudget` | worker.ts / console-collector.ts | 不可序列化降级标注，不失败 |

lib.define 走同一条链的子集（归一 → 预检 → 擦除 → 求值），住 `lib-runtime.ts`，详见 §五。

## 三、词法骨架与归一（normalize.ts）

### 3.1 骨架单源：`lexicalRegionEnd(src, i)`

所有改写器与掩蔽器共用一个词法判定：`src[i]` 起若是字符串 / 模板（含插值段）/ 注释 / 正则字面量，返回区域结束索引；否则返回 `i`。

- `regexLiteralEnd`（cr-1651）：手写扫描正则到首个未转义、不在字符类内的 `/`。旧实现单条大正则对含 `*` 的正则识别失败，结束斜杠被当新正则起点，吞到同行字符串内的 `/`，引号奇偶翻转 → 跨行代码被当含裸换行的串改坏（账本 84 例）。
- `isRegexStartPosition`：按前一有效 token 判 `/` 是除法还是正则——操作数结尾（标识符 / 数字 / `)` / `]` / 串结束 / `}`）→ 除法；运算符 / 括号开头 / 关键字 / 文件头 → 正则。`if (x) /re/.test(y)` 这类误判方向是「不吞」，区域交给逐字符走查，零破坏。

### 3.2 三个归一器

| 归一器 | 救活形态 | 判据 | 不动的边界 |
|---|---|---|---|
| `normalizeHashComments`（cr-59） | `# 注释` → `//` | `#!`、`#` 后接空白 / 非 ASCII、中缀习语 | `#x` 私有字段、`obj.#x`；中缀紧贴 `a #b` 罕见且与私有字段无法局部区分——保守不动 |
| `normalizeStringNewlines` | 单/双引号串内裸 LF / CRLF / CR → `\\n` | 先行配对扫描：遇换行仍不闭合即漂移形态 | 合法串跳过；未闭合串透传让 strip 报准确 unterminated；模板插值段内的串不归一 |
| `normalizeKeyTrailingQuote`（cr-1651） | `{ offset": 1 }` → `{ offset: 1 }` | 引号紧贴标识符且其后（可跨空白）为 `:` | 安全性来自走查顺序：合法字符串键 `"offset":` 从起始引号起被骨架整段跳过，走不到键位判定 |

`normalizeSource = normalizeKeyTrailingQuote ∘ normalizeStringNewlines ∘ normalizeHashComments`，幂等。

### 3.3 掩蔽器与预检（cr-1652 并源）

`maskLexicalRegions(src, keepQuotes)`：词法区域等长掩蔽为空白（非换行抹空格、换行原样——行号与行首锚定正则都不受影响）。`keepQuotes` 保留串 / 模板首尾界定符。

| 消费方 | keepQuotes | 用途 |
|---|---|---|
| `scanFreeVariables` | false | 自由变量扫描前剥词法区域 |
| `findBannedModuleSyntax` | true | 调用形态检测需要看到 `require('…')` 的引号 |

`findBannedModuleSyntax` 此前自带一套剥除扫描（不识别正则字面量），cr-1652 并入骨架后，`const re = /require\('x'\)/` 这类合法程序不再被误拒。预检只测代码位三类形态：行首静态 `import`、`require('字面量')`、`import('字面量')`；模板串插值段一并掩蔽（插值中写 require 属拼装规避，不在防呆面内）。

### 3.4 自由变量扫描（lib.define 告警用）

`scanFreeVariables` 是**近似**词法扫描（告警用，非精确作用域分析）：掩蔽 → 收集声明名（const/let/var/function/class）+ 参数名（箭头 / function 参数列表、单参箭头、catch）→ 收集剩余裸标识符（跳过属性访问 `.x` / `?.x` 与对象 key `x:`）→ 差集即自由变量，最多报 5 个。

动机：「同程序直调成功、跨程序 resolve 炸」的静默陷阱——`fn.toString()` 只带走源码不带闭包环境，定义期就该露头。漏报可接受（对象 key 启发式会误跳三元中段），误报尽量压。

词法白名单 `LEXER_GLOBALS`：JS 内置 + Node 运行时全局 + 闭包内置参数 `tools`/`lib`。`log` 自 cr-1818 起不在列——闭包参数退役后，库源码里引用 `log` 是真悬空引用，define 期就该告警（此前列为「内置参数」是句空话：函数体内引用 define 期不报，跨程序调用才 ReferenceError）。

## 四、擦除护栏与错误归因

### 4.1 归一回退（worker.ts）

归一后擦除失败 → 用**原文**（`init.code`）再试一次；原文可过即用原文（归一层词法失步的兜底——归一只许救活不许改坏）。都失败报原文错误（真实病因）。

### 4.2 归因纯函数（diagnostics.ts，cr-1652 提出）

| 函数 | 职责 |
|---|---|
| `frameOf(err, code)` | 解析 stack：strip 帧形态 `:行号` + `^` 指标行 → 扣除包裹首行得程序体行列；`compileFunction` 运行时帧 `program.ts:行:列` 直取。定位失败返回空串（不伪造位置） |
| `errText(err)` | strip 的 message 带长枚举尾——首行截到首个句点；仅 >140 字符且句点在 20 字符之后才截 |
| `hintSyntaxRecovery(code, msg)` | 按源码特征给嫌疑：含反引号 → 模板串转义；含 `${` → 字面插值；escape 类错误 + `\\u` 非 4 位 hex → Windows 路径；string literal 类 → 串内双引号 / 键名尾随引号；代码位残留 `#` → HASH_HINT |
| `hintRuntime(msg)` | 运行时错误按消息特征给提示（cr-1818）：`log is not defined` → 指出输出通道是 `console.log`；其余无提示 |

### 4.3 运行时错误

`compileFunction` 替代 `new Function`（cr-1651）：filename + lineOffset 让 stack 帧带程序体行列。失败时程序已有 console 输出 → 末 3 条并进 error（受总预算约束）——LLM 读的是 error 字段，崩溃现场最需要已收集的诊断线索。

## 五、lib 运行时（lib-runtime.ts，cr-1652 提出）

会话级临时库；主线程在 run 间持源码注册表（同 agent+conversation 命名空间），init 注入 / done 快照带出。worker 侧 `createLibRuntime(init.libSource, tools, checkAbort, strip)` 前置求值，经闭包第二参数传入程序体。

### 5.1 define 自检链（按序）

| 步 | 检查 | 处置 |
|---|---|---|
| 1 | 名字 1-64 位标识符 | 抛 |
| 2 | value 为函数（取 `toString`）或非空串 | 抛，对象 / 数组给「无法跨程序传递」指引 |
| 3 | `normalizeSource` | — |
| 4 | `findBannedModuleSyntax`（求值门单次扫描，define / resolve / 直调三路同门） | 抛，define 路径追加「本程序将失败收束」 |
| 5 | 试求值（函数形括号包裹后 strip；程序体形 `function(){…}()` 包裹后 strip 再执行取 return） | 外围引用在干净作用域即 ReferenceError → 抛「必须自包含」；程序体含 await 给针对性提示 |
| 6 | `scanFreeVariables` | **不拒绝**，返回 `warning`（函数体内的外围引用试求值抓不到） |
| 7 | 容量闸 64KB / 32 条 | 抛 |

### 5.2 调用期 rot

函数形态库值经 `wrapCallable` 包裹：调用抛 ReferenceError → 改写为指向闭包陷阱的可读错误 + 记入 `rottedNames`，done 带出 `libRotted`，主线程从会话级 store 剔除（`tool.ts`）。与「失败 run 不回写」正交：坏条目已证明不可用，无论本 run 成败都剔。

### 5.3 resolve 与直调糖

`lib.resolve()` 无参 = 纯静态清单（kind / size / preview），**不执行任何库源码**（旧形态全量求值有「查看带执行副作用」与「单条坏库炸整表」两宗罪）。`lib.<名>(…)` 直调等价 `lib.resolve('<名>')`；保留名（define / resolve / then / catch / finally / toJSON / valueOf / toString / constructor）不代理到注册表。

## 六、返回面

- `serializeValue`：JSON.stringify 快路径；抛错则 replacer 把循环引用 / BigInt / function / symbol 替换为占位标注（`[Circular]` 等），保住主体 + note 标注——程序不失败。
- 截断后文本不再是合法 JSON，直接作字符串 value 带回（防 JSON.parse 往返炸、成功程序被假判失败）。
- `enforceOutputBudget`：按字节判定，UTF-8 安全切点（CJK 不撕裂），头 60% / 尾 20%，标注原始长度。return 值与单条 console 条目共用预算（cr-534）。
- console 条目上限 500，超出计丢弃数。

### 6.1 输出通道：console 收集器（console-collector.ts，cr-1818）

输出通道是 `console.*` 而非闭包参数：worker 以 `node:console` 的 `Console` 接内存 `Writable` 替换 `globalThis.console`（worker 一程序一线程、done 后 terminate，替换零外溢；lib 源码走 `new Function('tools', …)` 无闭包参数，库里写 `console.log` 同样进收集）。

根因（账本复盘）：`log` 是领域高频**数据名**（`git log` / `*.log` / cr 日志），模型把子调用结果命名为 `log` 时静默遮蔽输出通道——编译通过、子调用全部跑完后第一次 `log(...)` 才 TypeError，白耗一轮往返；`tools`/`lib` 同类遮蔽 0 例。换名比预检对：碰撞面从根上消失，而不是变便宜。

口径（实测裁决，探针见 `sandbox/console-probe*.cjs`）：

- 一次 console 调用 = 一次 write = 一条目（含空参 / 多行字串 / group 块）；去尾部换行，不拆多行字串。
- `inspectOptions: { breakLength: Infinity, depth: Infinity, compact: true }`——缺省 `compact: 3` 对内层元素仍展开，单 `breakLength` 不生效；缺省 `depth: 2` 把嵌套 4 层的工具结果打成 `[Array]`，等于逼模型再 log 一次。保留 inspect 缺省 `maxArrayLength 100 / maxStringLength 10000`（截断文案自带计数，比字节中切干净）。
- `warn`/`error` 行首 `[warn]`/`[error]` 标签（原生与 log 无区分；`assert`/`trace` 内部经 `this.warn`/`this.error` 自动带标签）；`table` 换 Markdown 表（原生 box 表 20×4 实测 1956B/25 行 vs Markdown 729B/22 行）；`profile`/`profileEnd`/`timeStamp` 在 `Console` 实例上不存在（只在全局 console 上是 no-op）——补 no-op 防 TypeError。
- 不重定向 `process.stdout/stderr`：直接 `write` 仍漏到壳进程，SDK 注释声明 console 是唯一输出通道。`console.error` 不让程序失败。
- 复合返回协议不变：return 有值 → `valueVia='return'`（条目不回流）；无值有条目 → 合成文本 `valueVia='logs'`（字段名沿用，仅包内消费）。旧写法 `log(...)` 报 ReferenceError 并经 `hintRuntime` 定向提示。
- return 有值时的条目不回流**不再静默**（cr-2018）：worker 把条目数（已收集 + 超限丢弃）作 `consoleDropped` 随 done 带出（协议 v6），主线程在 `output.consoleDropped` 合成一行提示「…[return 有值：console 条目 N 条未回流（结论出口二选一——console 只在无 return 值时合成返回）]」——此前模型以为 console.log 与 return 是叠加通道而混用，条目丢了自己不知道。失败路径不走此字段（末 3 条已并入 error）。
- `isVarsKeySafe` 不再排除 `log`（`=== log ===` 是合法段名，传日志文件内容正合用）；`console` 仍被全局名规则拒。

## 七、与代码的映射点

| 机制 | 文件 | 入口 |
|---|---|---|
| 词法骨架 / 三个归一器 / 掩蔽器 / 预检 / 自由变量扫描 | `packages/ac-run-code-core/src/normalize.ts` | `normalizeSource` / `findBannedModuleSyntax` / `scanFreeVariables` |
| 子调用参数可克隆预检 / 投影同源校验 | `packages/ac-run-code-core/src/index.ts` | `precheckInvokeArgs` / `validateInvoke` |
| 程序体处理主链 | `packages/ac-run-code/src/worker.ts` | `main()` |
| 错误归因纯函数 | `packages/ac-run-code/src/diagnostics.ts` | `frameOf` / `hintSyntaxRecovery` / `hintRuntime` |
| console 收集器 / 输出预算 | `packages/ac-run-code/src/console-collector.ts` | `createConsoleCollector` / `enforceOutputBudget` / `markdownTable` |
| lib 运行时 | `packages/ac-run-code/src/lib-runtime.ts` | `createLibRuntime` |
| worker 引导链（候选序 / 握手 / 快照回退） | `packages/ac-run-code/src/boot.ts` | `bootRunCodeWorker` |
| 主线程桥接（投影面 / 预算冻结 / 串行化 / 收尾） | `packages/ac-run-code/src/tool.ts` | `executeRunCode` |

测试锁定：

| 文件 | 覆盖 |
|---|---|
| `ac-run-code-core/tests/normalize.test.ts` | 裸换行三形态 / 零触碰 / 转义保留 / 未闭合透传 / 幂等 / 组合全链 / `#` 注释 / banned 预检（含正则字面量不误拒）/ freeVars |
| `ac-run-code-core/tests/cr1651-lexical.test.ts` | 正则识别 / 除法消歧 / 键名尾随引号 / **账本真实语料 2000 条：归一后仍擦除通过 + 不被预检误拒** |
| `ac-run-code/tests/diagnostics.test.ts` | 两种 stack 帧格式 / errText 截断边界 / hint 四类嫌疑与无嫌疑形态 / hintRuntime |
| `ac-run-code/tests/console-collector.test.ts` | 条目口径 / 占位符 / 标签透传 / time·count·group 族 / Markdown 表 / 上限与预算截断 |
| `ac-run-code/tests/cr1818-console-channel.test.ts` | 端到端（经 worker）：`const log = 子调用结果` 后 console 照常 / 旧写法报错带提示 / return 优先 + 丢弃提示行（cr-2018）/ 解构 console |
| `ac-run-code/tests/lib-runtime.test.ts` | define 七步自检链 / rot 同步与 Promise 路径 / 静态清单 |
| `ac-run-code/tests/cr1651-error-position.test.ts` | 端到端错误位置（经 worker） |

## 八、已知边界

- 中缀 `a #b` 形态不改写，交 HASH_HINT 报错提示兜底。
- 模板串插值段内的漂移串 / `require` 不归一、不预检（骨架把整个模板当单区域，cr-59 口径）。
- `scanFreeVariables` 对象 key 启发式会误跳三元中段（漏报方向）；`validateInvoke` 只做顶层参数级，嵌套对象不递归。
- `)` 后接正则按除法处理——`if (x) /re/.test(y)` 不被骨架识别为区域，交逐字符走查（零破坏但可能少救活一个漂移串）。

## 九、精简批裁决（cr-1652）

| 项 | 裁决 | 依据 |
|---|---|---|
| `findBannedModuleSyntax` 自带剥除扫描 | 并入 `maskLexicalRegions(code, true)` | 文件头承诺「共享骨架」与实际不符；自带扫描不识别正则导致合法程序被误拒 |
| worker.ts `main()` 内 5 个纯函数 | 提出 `diagnostics.ts` | 不捕获 main 局部变量，闭包化只损失可测性；stack 帧解析是脆弱字符串解析，需直接单测 |
| worker.ts 内联 lib 子系统（~270 行） | 提出 `lib-runtime.ts` | 自包含；tools / checkAbort / strip 经参数注入即可单测 |
| tool.ts 引导链（~135 行） | 提出 `boot.ts` | 只依赖 Worker / fs / process.execArgv，与桥接、预算冻结无共享状态 |
| define 路径 banned 预检调两次 | 合并为求值门单次扫描，define 路径追加失败收束提示 | 纯函数同参同果 |
| `stripTypeScriptTypes ?? (code => code)` 兜底 | 删除 | engines ≥22.18，API 22.13 起有；走到了是静默降级（带类型代码透传 → 编译错），不如具名 import |
| `joinPath` 手写 | 换 `node:path` `join` | 文件已 import 六个 node: 内建 |
| `computeMs: Math.max(worker, main)` | 取主线程 | worker 侧 computeMs 恒 0 |
| `failInvoke` + invalid 分支 | 合并 `rejectSubcall` | 同一段计数 / trace / 回程 |
| 投影面逐子调用重算 | run 开头解析一次 | 校验面 = 注入面（prompt.ts 同一时点）；省 `ctx.tools.list` × 200 |
| `scanFreeVariables` 第 257 行排除子句 | 删 | 被下一行 `/\.\s*$|\?\.$/` 兜住，死逻辑 |
| cr-1651 语料用例路径 `../../../../` | 修为 `../../../` | 多上一级落到仓库外，语料永远缺席、用例一直静默跳过——零破坏守卫形同虚设 |

未动项（有意保留）：

- `normalizeKeyTrailingQuote`「可跨空白」——逻辑对，只改注释（安全性来自走查顺序而非「合法 JS 不可能出现」）。
- `subcallBrief` 独立词表——桥接层不可 import 前端包的硬约束。
- `hashText` FNV-1a——账本存量 programHash 同算法，改了对不上老记录。
