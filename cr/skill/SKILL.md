---
name: cr
description: CR 变更登记制度——一切代码/文档变更动手前先登记 CR 取号（时间线追溯主键）。要登记变更、查变更历史、流转状态时用本技能。
---

# CR 变更登记

CR = Change Record（变更记录）：**动手前登记、注释引用 cr 号、项目变动沿时间线可追溯**。登记是自律动作，不是审批流。

## 三件分工

| 件 | 职责 | 写入纪律 |
|---|---|---|
| `cr/cr-log.md` | 纯索引（一行一 CR） | **append-only，永不手编**——只走 append |
| `cr/cr-meta.json` | 状态/标签/引用（稀疏） | CLI 维护禁手编——append/set 写入 |
| `cr/logs/cr-N.md` | 详情正本（可选） | 整文件自由写；**CR 只登记变更情报**，规划类内容写项目文档区勿入 |

## 核心循环

1. **动手前**：`node cr/cr.mjs append '一句话描述' ['#标签'] ['→cr-引用'] [--status plan|doing]`
   - 自动取号（索引最大号+1）、当日日期；缺省 done（随批闭环），在途 doing、立项 plan。
   - 代码注释里引用拿到的 cr 号（`// cr-N 2026-xx-xx …`）——追溯链的另一半。
2. **细节沉淀**（可选）：写 `cr/logs/cr-N.md`——动机/改动面/裁决/验证。
3. **收口**：`node cr/cr.mjs set <N> done`（或 drop + 缘由）——只改 meta，不动索引；标签/引用可后补：`node cr/cr.mjs set <N> '#标签' '→cr-M'`（增量合并，状态可省）。
4. **守门**（git 项目）：`node cr/cr-git.mjs check`。

## 命令速查

```
node cr/cr.mjs append '一句话描述' ['#标签…'] ['→cr-引用…'] [--status plan|doing|done|drop] [--date YYYY-MM-DD]
node cr/cr.mjs get <crN> [crM …]            # 索引行 + meta + 详情聚合
node cr/cr.mjs set <crN> [plan|doing|done|drop] ['#标签…'] ['→cr-引用…']   # 标签/引用增量合并；只补标签时状态可省
node cr/cr.mjs grep [head|detail] <词>… [--status S] [--id cr-N] [--scope #x] [-n N] [--oneline]
node cr/cr.mjs stats                        # 计数 + plan/doing 欠账清单
node cr/cr.mjs commit <crN> [--type T] [--scope S] -- <paths>…   # 提交：subject 自动拼 + pathspec 只带点名路径
node cr/cr.mjs ledger [--max-age H] [--min N] [--force]   # 台账提交门：批龄 ≥ 4h（或 ≥ N 条）才提交；--force 无条件
node cr/cr.mjs init [目标项目路径]           # 落地 cr/（重跑 = 升级工具）
node cr/cr-git.mjs migrate                  # v3.1 一次性：行内块剥离入 meta（幂等）
node cr/cr-git.mjs sync [--rebuild]         # cr-commits.json 投影 = 本地缓存（不入库；check 懒同步现算）
node cr/cr-git.mjs check                    # 守门
```

- grep 缺省 head（只查索引行）；detail 连 logs/ 详情一并检索（命中行带文件出处）。
- **`#标签` 一律加引号**（`'#session'`）：PowerShell 把未引号的 `#词` 当注释，连同其后所有参数一起吞掉——node 收不到、工具无从察觉（cr-1566 实锤：详情头声明的标签/引用大面积未落 meta）。append/set 回执回显实际落盘的标签/引用，与意图不符即 shell 吞参。
- 提交用 `cr.mjs commit <crN> -- <paths>`：subject 一行自动拼（索引行描述带 `fix(x):` 前缀则复用，否则给 `--type`；保证含本号；> 100 字截断、全文进 body），body 指向 `cr/logs/cr-N.md`，只带点名路径、不动其他已暂存内容；新文件先 `git add`。手写时同形态：`类型(域): cr-N 一句话`，叙事进 body 或详情文件。sync 扫 message 建 cr↔commit 反向索引。
- 投影 `cr-commits.json` 是 git log 扫描的**本地缓存，不入库**（已 gitignore；被跟踪 `check` 锁⑦即红）——没有「投影同步」提交；amend / rebase 后缓存失祖自动全量重建，无需纪律。
- 台账提交按**批龄**机械化（近 30 天实测：逐 CR 提交 242 次/月、单行占 50%，「攒批」写 6 周没守住；批龄 ≥ 4h 门 → ≈ 70 次/月且滞留有上界）：append / set / commit 回执报「台账未提交 k 条，批龄 Xh」；任一会话的 `node cr/cr.mjs ledger` 在批龄 ≥ 4h（`--max-age`）或 ≥ `--min N` 条时提交，否则回「未到阈值」。**收口动作 = 跑一次 `ledger`，未到阈值不用管**——行留给后续会话到龄提交；要立即提交用 `--force`。不逐 CR 手提台账、不随功能提交混；logs/ 详情可随功能提交。

## 委派与并行（子 Agent / 多会话）

取号已并行安全（O_EXCL 锁 + 写后重验）——多会话各自 `append` 不会撞号，不需要串行。并行真正要守的是三件事：

- **派活方登记**：会产出变更的子任务各一个 CR——`append '…' --status doing '→cr-父'`，任务书写明 cr 号与引用；只读调研 / 评审类子任务不登记。子 Agent 计划外发现要改 → 自行登记 `--status doing '→cr-任务书给的号'`，终稿报出来。父自己的 CR 是伞，收口前保持 `doing`；`stats` 欠账清单 = 未收口的伞。
- **提交权归父**（共享工作树——`spawn_subagent` 的 workdir 锚在会话工作区，子 Agent 与父共用一个 `.git/index`，A 暂存 B 提交即带走 A 的文件）：子 Agent 只改文件 + 写 `cr/logs/cr-N.md`（动机 / 改动面 / 验证）+ 终稿报改动文件清单，父审后提交。并行写用独立 worktree 时子自提交（各自分支，父 cherry-pick），登记走主工作区脚本 `node <主工作区>/cr/cr.mjs append …`（HOME 随脚本位置解析，台账不进子分支）。
- **提交只带自己的路径**：`node cr/cr.mjs commit <crN> -- <paths>`——pathspec 提交无视其他已暂存内容，台账文件拒入；新文件先 `git add`。
- 任务书四要素里带齐：cr 号与 →引用 / 文件边界 / 是否允许提交 / 详情落点 `cr/logs/cr-N.md` / subject 一行（允许提交时）。
## 状态机

plan → doing → done；任何态可 drop（留缘由）。无 meta 记录 = done 无标签。
