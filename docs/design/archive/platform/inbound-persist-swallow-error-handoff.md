# 交接：inbound 行落盘吞错——rename 失败静默丢写（疑似生产侧数据丢失路径）

> 交接时间：2026-12-16 · 来源会话：`__creator__` 派出的设置链任务会话（cr-1759~1766）
> 性质：**未修产品 bug 的调查交接**——不是「请修这个测试」，是「请裁决并修这个写面」
> 基线：HEAD `27cdd05f`，工作区干净；相关前序 CR：cr-1766（已 done，本问题是它的遗留项）
> 状态：已冻结归档 · cr-1767 2026-12-16——交接已处置（假设经复现证实，第五节逐题裁决与实施见第八节；细节正本 `cr/logs/cr-1767.md`）

---

## 一、问题是什么

`packages/ac-inbound-row/src/service.ts` 的两处原子写面 **吞掉所有落盘错误只 warn**，内存态与盘面静默分叉：

| 写面 | 位置 | 守护的数据 |
|---|---|---|
| `persistTickets()` | L2618–2628 | 任务账（inbound-tickets.json） |
| `persist()` | L2027–2036 | 配对表（pairings） |

两处同形：
```ts
try {
  fs.mkdirSync(...);
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(...), 'utf8');
  fs.renameSync(tmp, file);
} catch (err) {
  this.ctx.logger.warn('[inbound] xxx 落盘失败：' + msg);   // ← 之后内存态照走，下次写入才会补齐
}
```

**后果**：`renameSync` 在 Windows 下遇杀毒 / 索引器短暂锁目标文件时抛 EBUSY / EPERM → 该次写入丢失 → **内存里票已结算、盘上票仍在飞**。注释说「下次写入补齐，重启窗口由对账兜底」——但如果该票此后无新写入（已 done / recoverable 的终态），盘面就**永久**停在旧状态，直到进程重启走 `loadTickets` 对账。

## 二、怎么发现的（证据链）

调查 `ac-inbound-row/tests/ticket-ledger.test.ts`「结局口径：ok ⇔ completed」（L345）在全量 / 并发下**偶发红**：

- 现象：第 4 轮 `veto` 收束后断言 `qd-4` 缺 `outcome: 'failed'`——`runSettled` 帧发了、内存结算了，但紧接读盘没有
- **单文件连跑 10+ 轮全绿**；只在 vitest 并行（与 `ac-run-code/tests/budget-freeze.integration.test.ts` 同跑，或全量 610 文件）下偶发（3 次观测：父 Agent 1 次、本会话 2 次）
- 已排除：
  - 账面逻辑竞态——`onRunStarted` / `onRunSettled` / `register`（`ac-ticket-core/src/index.ts` L336–435）全是同步 Map / 数组操作，无异步
  - 测试数据交叉污染——数据根 `sandbox/test-inbound-tickets-<pid>` 按 pid 隔离，各测试文件名不同
  - 定时器泄漏——`sweepExpired` 60s 一拍，测试几秒跑完；`dispose` 清理面完整
  - 读盘异步——`persistTickets` 是 `writeFileSync` + `renameSync`，`rawTickets()` 是 `readFileSync`
- 剩下唯一与「并发 → 偶发 → 同步代码却丢写」一致的机制：**rename 在文件锁竞争下失败，被 catch 吞掉**

**注意**：这是推断（强嫌疑），**未经复现证实**。没有抓到那次 warn 日志。

## 三、为什么没在本会话修

1. 「吞错」是 upstream **有意设计**（P8），不能当 bug 直接改——需先裁决语义边界
2. 不在测试里加「读盘重试」掩盖——那会让产品侧的真实丢写继续隐身

## 四、关键区分：P8 的意图 vs 当前实现

P8 原文（`docs/design/platform/superagent-architecture.md` L45）：
> 账是增强不是依赖：任务账停用或写失败，派活照投、判定输入退化为仅配对表

**P8 说的是「写失败不阻断派活」**（可用性），**没说「写失败就该丢」**（持久性）。当前实现把两者捆在一起了。可以保留前者、修后者——这不是推翻 P8。

## 五、需要新会话裁决的问题

1. **定性**：接受「盘面旧一拍、终态票可能永久停旧直到重启」为已知行为？还是视为需修的持久性缺陷？
   - 若接受 → 本交接归档为「已知行为」，建议至少把注释改准确（现在写的「下次写入补齐」对终态票不成立）
   - 若视为缺陷 → 继续 2–4
2. **重试**：对 EBUSY / EPERM 做有限次同步重试（如 3 次 × 10ms backoff）是否可接受？同步重试会阻塞事件循环，但落盘频率低（每帧结算一次），影响可忽略——需你判断
3. **告警升级**：重试仍失败时是否从 `warn` 升 `error`？或加 metrics 计数（有观测面吗）？
4. **终态兜底**：票进终态（done / recoverable / cancelled）后的那次 `persistTickets` 是否该「必须成功」——失败则内存回滚到结算前、让帧重放（cr-1622 对账路径）再试？这是更重的改法，列出供否决
5. **配对表 `persist()` 同形**——两处要么一起修、要么明确只修任务账并说明理由

## 六、修完后的验证要求

- **复现**：先证实假设——在 `persistTickets` 的 catch 里临时 `console.error(err.code)`，循环跑 `pnpm vitest run packages/ac-inbound-row/tests/ticket-ledger.test.ts packages/ac-run-code/tests/budget-freeze.integration.test.ts` 直到红，看是否 EBUSY / EPERM。**没复现就不算证实**（可能是别的机制）
- 回归：ticket-ledger 75 例 + service.test / event-source.test 全绿；单跑 + 与 budget-freeze 同跑各 5 轮
- 新增锁：若加重试，模拟 `renameSync` 抛 EBUSY（`vi.spyOn(fs, 'renameSync')`）验证重试后成功 + 重试耗尽时告警
- 不改 P8 语义：写失败仍不阻断派活（现有「记账失败照投」用例须保持绿）

## 七、约束与坐标

- CR 制度：动手前 `node cr/cr.mjs append '…' ['#inbound' '#persistence'] '→cr-1766'` 取号
- 技能：`agentchat-dev`（仓库核心指南）先 load
- 相关代码：
  - 写面：`packages/ac-inbound-row/src/service.ts` L2027（persist）/ L2618（persistTickets）
  - 账本：`packages/ac-ticket-core/src/index.ts`（TicketTable，纯同步）
  - 读盘：`loadTickets` L2596 / `loadTable` L2020（坏文件按空表 + warn）
  - 对账兜底：cr-1622（帧同形重放进 onRunSettled）
- 设计文档：`docs/design/platform/superagent-architecture.md` P8；`docs/design/platform/superagent-tickets-plan.md`
- 前序日志：`cr/logs/cr-1766.md`（四红处置 + 本问题调查原文）
- 验证阶梯：`pnpm typecheck`（两处存量红无关）/ 定向 eslint / `pnpm vitest run <包>`；改宿主侧装载源码后需 `restart_host`

## 八、裁决与处置（cr-1767，2026-12-16）

**复现证实（第六节）**：两文件配方连跑 15 轮、两包全量 16 轮均绿（自然频率低）；定向复现（同夹具 boot 真服务，800 轮 register → run-started → run/settled 逐轮比对盘面与内存）第 431 轮抓到 `persistTickets` catch **`EPERM` · `rename`**——内存已 `outcome: 'failed'`、盘面只有 `runId`，与偶发红签名一致；微基准 3 进程 90s 各约 2 万次成功 / 8–102 次 EPERM，`workspace/` 与 `sandbox/` 路径无差。假设坐实。

| 题 | 裁决 |
|---|---|
| 1 定性 | 需修的持久性缺陷，不推翻 P8（P8 约束可用性，不等于写失败就该丢） |
| 2 重试 | 接受；参数取 cr-705 口径（10 次 × 25ms·n 线性退避，最坏约 1.4s），不取 3×10ms——偶发恰在 CPU 争用下出现 |
| 3 告警升级 | 耗尽 → `error`（两账）；非瞬时错首次即 `error`；不加 metrics（仓内无观测面） |
| 4 终态兜底（内存回滚） | 否决——结算副作用在同一调用内发生于落盘之后，回滚等于把可补的账行换成不可补的通知；永久失败类无增益 |
| 5 配对表同形 | 一起修：两账 + 同文件第三处同形（缓冲盘）统一 `writeJsonAtomic`；缓冲保持 `warn`，两账升 `error` |

实施与验证记录见 `cr/logs/cr-1767.md`。
