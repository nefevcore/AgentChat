// ============================================================
// usage-row.ts —— 宿主 usage 行（cr-538：R1 usage 行「计费聚合（对账
// ledger 自报事件信）」preview 落地）
//
// 形态：UsageService 聚合并（主线零改动导入）+ usage.report 服务帧受理面
//（cr-1175 批 2 前为会话信封 kind=receipt——寄生会话管道已退役）。壳 usage
// 帧（subject=usage-run / usage-step 二态）到达 → reportMeter 入账
//（审计流水 + 内存聚合——查询面/webui 数据源与主线恒等）。
// 主线 UsageService 的 loop/after-run 订阅在宿主进程内空转零成本
//（无 loop 事件源——计量经事件信到达）。
//
// 对账回填（boot 一次，cr-842）：壳 ledger 的 usage 信是尽力面（cr-1904：
// 收束点即壳退出点的 restart / archive 族在途帧被进程退出截断；宿主换代
// 窗口的连接失败被吞——无 at-least-once 重发）。计量事实源 = 账本
// agents/<agent>/sessions/<sid>/messages.jsonl 的 run-end 行（usage 随
// run-end 行落账——cr-1489 计量迁入；此前 journal/partials.jsonl 的
// journal-settled 行随 journal 退役清零，cr-1751 发现旧对账面自此空转）。
// boot 扫账本：run-end 计量与 audit 流水对拍，差额行经 reportMeter
// (timestamp=账本时间) 补录——丢的信从事实源补回，逐日数据恢复。
// cr-871 水位增量：已覆盖 session 跳过 + messages 懒读（稳态零全读）。
// cr-2021 在途让位：boot 前 grace 窗口内结束的 run 不回填（帧可能在路上——
// 与真丢失在 boot 快照上不可分，回填会与后到的帧双计，ISSUE-51）；入账口
// 按 runId 幂等兜底（ac-usage admitRun），窗口内真丢失由下次 boot 补回。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context, Plugin } from '@agentchat/cordis';
import { UsageService, type UsageRowOptions } from 'ac-usage';
import type { LoopRunUsage } from 'ac-agent-loop';
import type { UsageReportPayload, UsageStepPayload } from 'ac-envelope-core';
import { validateUsagePayload } from 'ac-envelope-core';
import type { HostServiceDesk } from './service-desk.ts';

/** usage 行装配参数 */
export interface UsageHostRowOptions extends UsageRowOptions {
  /** 宿主服务台（cr-1175 批 2 起收 usage.report 服务帧——report 档） */
  desk: HostServiceDesk;
}

/**
 * 宿主 usage 行：UsageService 聚合并 + host 端点收信面。
 * 服务实例直引（不经 ctx.usage getter——插件 inject 声明在同 fiber
 * 自注册场景会 PENDING 死锁；服务键注册照常，主线消费面不受影响）。
 */
// —— 对账回填：账本 run-end 计量（事实源）vs audit 流水对拍，差额补录 ——
// 水位（<root>/usage/reconcile-watermark.json = 上次成功扫描的开始时刻）
// 之前的 messages 已被覆盖（补录幂等、audit 持证）——stat 一次即跳过，
// boot 对账从 O(全历史) 降为 O(新增 session)。水位随 usage/ 清空消失 =
// 下次全量重建（清流水语义下从事实源重捞）。

/** run-end 计量候选行（账本行自带时间戳——cr-1589 账本行时刻 = epoch ms） */
interface LedgerCandidateRow {
  agent: string;
  conversationId: string;
  runId: string;
  model: string;
  finish: string;
  usage: LoopRunUsage;
  /** run 成因（账本行 origin——'archive' 补录时必须随行，否则错进覆盖轨） */
  origin?: string;
  /** 账本时间（ISO） */
  timestamp: string;
}

/** 水位读（缺席/损坏 = null → 全量扫描） */
function readReconcileWatermark(dataRoot: string): number | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataRoot, 'usage', 'reconcile-watermark.json'), 'utf-8')) as { at?: unknown };
    const at = typeof raw.at === 'string' ? Date.parse(raw.at) : Number.NaN;
    return Number.isFinite(at) ? at : null;
  } catch { return null; }
}

/** 水位写（尽力面：失败不抛——下次全量重扫，幂等无害）。值 = 本次扫描开始
 *  时刻 − 在途窗口（见 reconcileUsage）：窗口内让位的行保持未对账，其 session
 *  下次重扫；mtime < 水位的 messages 才视为已对账跳过。 */
function writeReconcileWatermark(dataRoot: string, watermarkMs: number): void {
  try {
    const dir = path.join(dataRoot, 'usage');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'reconcile-watermark.json'), JSON.stringify({ at: new Date(watermarkMs).toISOString() }), 'utf-8');
  } catch { /* 尽力面 */ }
}

/** 扫 agent 域账本的 run-end 计量候选。水位前的 session 已覆盖，stat 一次
 *  即跳过。无 usage 的 run-end 行（错误收束 / 零计量）跳过；timestamp 非
 *  数字（存量形态）回落文件 mtime。 */
function scanLedgerMeters(dataRoot: string, watermarkMs: number | null): LedgerCandidateRow[] {
  const out: LedgerCandidateRow[] = [];
  let agents: fs.Dirent[] = [];
  try { agents = fs.readdirSync(path.join(dataRoot, 'agents'), { withFileTypes: true }); } catch { return out; }
  for (const a of agents) {
    if (!a.isDirectory()) continue;
    let sids: fs.Dirent[] = [];
    try { sids = fs.readdirSync(path.join(dataRoot, 'agents', a.name, 'sessions'), { withFileTypes: true }); } catch { continue; }
    for (const s of sids) {
      if (!s.isDirectory()) continue;
      const sessDir = path.join(dataRoot, 'agents', a.name, 'sessions', s.name);
      const mf = path.join(sessDir, 'messages.jsonl');
      const st = fs.statSync(mf, { throwIfNoEntry: false });
      if (st === undefined || (watermarkMs !== null && st.mtimeMs < watermarkMs)) continue;
      let raw = '';
      try { raw = fs.readFileSync(mf, 'utf-8'); } catch { continue; }
      const mtime = new Date(st.mtimeMs).toISOString();
      for (const row of raw.split('\n')) {
        if (!row.includes('"run-end"')) continue;
        let l: any; try { l = JSON.parse(row); } catch { continue; }
        if (l?.type !== 'run-end' || typeof l?.run !== 'string' || !l?.usage) continue;
        out.push({
          agent: a.name,
          conversationId: s.name,
          runId: l.run,
          model: typeof l.model === 'string' ? l.model : '',
          finish: typeof l.finish === 'string' ? l.finish : '',
          usage: l.usage,
          ...(typeof l.origin === 'string' ? { origin: l.origin } : {}),
          timestamp: typeof l.timestamp === 'number' ? new Date(l.timestamp).toISOString() : mtime,
        });
      }
    }
  }
  return out;
}

/** 对拍身份键（cr-2021：runId 跨 agent 不唯一——群扇出同一条群消息派生的
 *  run-g-* 由各成员壳共享、各自计量；纯 runId 对拍会让成员 A 已到账遮蔽成员 B
 *  的丢失帧）。与 ac-usage 入账口 admitRun 同键。 */
function runKeyOf(agent: string, runId: string): string {
  return `${agent}\u0000${runId}`;
}

/** audit 流水已记账键集：(agent, runId) 键集（cr-1904 起流水带 runId——精确
 *  对拍）+ 无 runId 存量行的五元组指纹计数（agent, conversationId,
 *  promptAccumulated, completion, steps——同 run 重投与对账补录不撞新指纹；
 *  同指纹多 run 按计数容差）。 */
interface AuditKeys {
  runIds: Set<string>;
  fingerprints: Map<string, number>;
}

function scanAuditKeys(dataRoot: string): AuditKeys {
  const runIds = new Set<string>();
  const fingerprints = new Map<string, number>();
  const usageDir = path.join(dataRoot, 'usage');
  let files: string[] = [];
  try { files = fs.readdirSync(usageDir).filter((f) => f.endsWith('.jsonl')); } catch { return { runIds, fingerprints }; }
  for (const f of files) {
    let raw = '';
    try { raw = fs.readFileSync(path.join(usageDir, f), 'utf-8'); } catch { continue; }
    for (const row of raw.split('\n')) {
      if (!row.trim()) continue;
      let l: any; try { l = JSON.parse(row); } catch { continue; }
      if (typeof l?.agent !== 'string' || !l?.usage) continue;
      if (typeof l?.runId === 'string') runIds.add(runKeyOf(l.agent, l.runId));
      // stepCache 字段变化不进指纹（同 run 重投时 stepCache 可能有无两态）
      const key = [l.agent, l.conversationId ?? l.agent, l.usage.promptAccumulated, l.usage.completion, l.usage.steps].join('\u0000');
      fingerprints.set(key, (fingerprints.get(key) ?? 0) + 1);
    }
  }
  return { runIds, fingerprints };
}

function fingerprintOf(c: { agent: string; conversationId: string; usage: LoopRunUsage }): string {
  return [c.agent, c.conversationId, c.usage.promptAccumulated, c.usage.completion, c.usage.steps].join('\u0000');
}

/** 在途让位窗口（cr-2021）：run-end 落账到壳 usage 帧送达之间的常规在途期
 *  （宿主刚换代时壳侧重连邮局，实测秒级——ISSUE-51 为 11s）；窗口内结束的
 *  run 不回填，帧到了即入账（带 stepCache 的第一手数据优先，不退化成回填
 *  行）。窗口内真丢失的帧由下次 boot 补回（水位卡在窗口起点）。 */
export const RECONCILE_GRACE_MS = 120_000;

/** 对账补录：账本有而 audit 无的计量行 → reportMeter(timestamp=账本时间,
 *  带 runId/origin) 补入。返回实际补录条数（boot 日志观测——快照后帧先到
 *  的被入账口拒重不计，cr-2021）。幂等：补录后 audit 即持 runId，下次对拍
 *  为空。无候选（水位全覆盖）时零全读；补录中途抛错则水位不推进（下次
 *  重扫，幂等兜底）。 */
function reconcileUsage(svc: UsageService, dataRoot: string): number {
  const scanStartMs = Date.now();
  const wmOld = readReconcileWatermark(dataRoot);
  const candidates = scanLedgerMeters(dataRoot, wmOld);
  let backfilled = 0;
  if (candidates.length > 0) {
    const audit = scanAuditKeys(dataRoot);
    const inFlightAfter = scanStartMs - RECONCILE_GRACE_MS;
    const missing: LedgerCandidateRow[] = [];
    for (const c of candidates) {
      if (audit.runIds.has(runKeyOf(c.agent, c.runId))) continue; // 已到账（精确——身份含 agent）
      if (Date.parse(c.timestamp) > inFlightAfter) continue; // 在途窗口：让位给帧（cr-2021）
      const fp = fingerprintOf(c);
      const seen = audit.fingerprints.get(fp) ?? 0;
      if (seen > 0) { audit.fingerprints.set(fp, seen - 1); continue; } // 已到账（存量行指纹容差消撞）
      missing.push(c);
    }
    for (const m of missing) {
      // 快照与补录之间帧先到（窗口外仍可能在途）→ 入账口拒重，不计补录
      if (svc.reportMeter({
        agent: m.agent,
        model: m.model,
        finish: m.finish,
        usage: m.usage,
        conversationId: m.conversationId,
        runId: m.runId,
        ...(m.origin !== undefined ? { origin: m.origin } : {}),
        timestamp: m.timestamp,
      })) backfilled++;
    }
  }
  // 单调推进（max）：时钟回拨/人工改水位时不收窄覆盖面——不变式
  // 「mtime < 水位的 messages 已对账」只进不退。水位 = 窗口起点而非扫描时刻：
  // 窗口内让位的行仍未对账，其 session 下次重扫（帧到了 runId 精确跳过 /
  // 真丢补回）。
  writeReconcileWatermark(dataRoot, Math.max(scanStartMs - RECONCILE_GRACE_MS, wmOld ?? 0));
  return backfilled;
}

export function makeUsageHostRow(options: UsageHostRowOptions): Plugin {
  return {
    name: 'host-usage-row',
    inject: [],
    apply(ctx: Context) {
      let svc: UsageService | null = null;
      // 对账回填（cr-842）在服务构造器内跑：svc 捕获与 ctx.plugin 的 fiber
      // 时序不可依赖（plugin 装载异步），构造器是「this 就绪」的唯一确定点。
      // try/catch 包裹——对账失败不阻塞宿主 boot（观测面降级，信收面照常）。
      ctx.plugin(class extends UsageService {
        constructor(c: Context) {
          super(c, options);
          svc = this;
          try {
            const backfilled = reconcileUsage(this, options.root ?? './data');
            if (backfilled > 0) c.logger.info(`[usage] 对账回填 ${backfilled} 条丢失计量（账本 run-end → audit）`);
          } catch (err: unknown) {
            c.logger.warn('[usage] 对账回填失败: ' + String(err));
          }
        }
      });
      // usage 计量受理面（cr-1175 批 2 起经服务帧 usage.report——report 档
      // fire-and-forget；payload 原样沿用 UsageReportPayload 二态 subject）。
      // 非法 payload 抛错 = desk 回 ok:false 无回执面（report 档 W/E 日志——
      // 计量事实源在账本 run-end 行，对账面兜底）
      options.desk.register('usage.report', (payload: unknown) => {
        const issues = validateUsagePayload(payload);
        if (issues.length > 0) throw new Error('[usage] 计量帧 payload 非法：' + issues.join('；'));
        const p = payload as UsageReportPayload | UsageStepPayload;
        if (svc === null) return; // 服务未就绪（理论上不可达——构造先于注册）
        // 步级缓存帧（cr-760）：pending 入账——运行中 run 的 KV 走势实时段
        // prompt 透传（cr-2028）：壳信自 cr-761 带 prompt，reportStepPending 据它发
        // usage/reported usage-step 帧 + 走势 pending 点带 prompt（cr-1838）。本受理面
        // 此前按 cr-760 形态重建对象把它丢了（cr-1838 改动面漏此适配器）——帧从未
        // 发出，前端 run 中读数只能回落走势末点 = 上一 run 末步（恒陈旧一轮）。
        if (p.subject === 'usage-step') {
          svc.reportStepPending(p.conversationId, { ts: p.ts, hit: p.hit, miss: p.miss, ...(p.prompt !== undefined ? { prompt: p.prompt } : {}) });
          return;
        }
        // 归档整理轮（壳 settleRun origin='archive' 随信）成因透传入账（cr-1751：
        // reportMeter 内分流——累加轨记、覆盖轨 / KV timeline 不记、pending 出清；
        // cr-1398 曾在此整体丢弃，压缩成本从看板蒸发）
        svc.reportMeter({
          agent: p.agent,
          model: p.model,
          finish: p.finish,
          usage: p.usage,
          conversationId: p.conversationId,
          runId: p.runId,
          ...(p.origin !== undefined ? { origin: p.origin } : {}),
          ...(p.stepCache !== undefined ? { stepCache: p.stepCache } : {}),
        });
      });
    },
  } satisfies Plugin;
}

