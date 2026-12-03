// ============================================================
// fold.ts —— fold 壳（cr-1245 B1：纯核〔谓词族 + foldStepsOf + foldUserReplay
// + SessionFold 合并模型〕迁 ac-ledger-core fold-core.ts；本文件保留 fs 面
//（foldSession/foldViewRecords/foldLlmReplay）+ 全量 re-export——出口面不变）。
// ============================================================
import type { LlmMessage } from 'ac-llm';
import { readSubcalls } from './reader.ts';
import { sessionDir } from './writer.ts';
import { pairIncludes } from 'ac-conv-keys'; // 会话键词法单源（cr-1238 B3）
import { readDomainFacts, readDomainFactsWithArchive, type DomainFacts, type RunFactsV2, type SpeechEvent, type ContextEvent, type StepMeter } from './events-v2.ts';
import { conversationDirs } from './manage.ts';
import { conversationFingerprint } from './fingerprint.ts';
import type { JournalToolResult, LedgerAttachment, ProjectedStep } from './records.ts';
import type { UserReplayRow } from './user.ts';
import { UNCOMMITTED_TOOL_ERROR } from './reader.ts';
import { wrapForReplay, REPLAY_BUILTIN_NONE, type ReplayKind } from './replay.ts';
import type { ViewRow } from './view.ts';
// cr-1245 B1：纯核 re-export（消费方 import 路径不变）
export {
  foldStepsOf, foldFromFacts, emptyFold, rowShadowedBy,
  foldDigestOf, foldUserReplay, foldTextReplay, ARCHIVE_SUMMARY_SOURCE,
  type SessionFold,
} from 'ac-ledger-core/src/fold-core.ts';
import { foldStepsOf, rowShadowedBy, foldDigestOf, foldUserReplay, emptyFold, foldFromFacts, type SessionFold } from 'ac-ledger-core/src/fold-core.ts';
// foldStepsOf 依赖注入卡（core reader-core）——壳内继续可用
import { injectSubcallCards } from 'ac-ledger-core/src/reader-core.ts';

/** 活跃 run 聚集行（view.ts RunningEntry 同形——配平门控输入；异名避免导出冲撞） */
export interface FoldRunningEntry {
  agentId: string;
  conversationId: string;
  runId: string | null;
}

export interface FoldViewOptions {
  view?: 'chat' | 'plain' | 'lite' | 'im';
  /** steps 摘要档（cr-1511）：'summary' = 大字段截断 + 占位，行带 stepsSummary
   *  标记；缺省全量。与 lite 正交——summary 更激进，同时在场时 summary 覆盖。 */
  steps?: 'summary';
  running?: FoldRunningEntry[];
  subcallsOf?: (domain: string, run: string) => JournalToolResult[] | undefined;
}

export interface FoldSessionOptions {
  /**
   * 展示口径（cr-1512）：每域并入归档段行（archive/history_N——物理回收
   * 搬走的原行）。仅 webui 投影启用；LLM 回放/归档阈值等模型侧口径
   * 缺省不读——归档 = 从上下文移出，并入即膨胀。
   */
  includeArchive?: boolean;
}

export function foldSession(dataRoot: string, conversationId: string, dirs?: string[], opts: FoldSessionOptions = {}): SessionFold {
  const list = dirs ?? conversationDirs(dataRoot, conversationId, { includeJournalOnly: true });
  const read = opts.includeArchive === true ? readDomainFactsWithArchive : readDomainFacts;
  const fold = emptyFold();
  for (const dir of list) {
    foldFromFacts(fold, read(dir, domainOfDir(dir)));
  }
  fold.speech.sort((a, b) => (a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0));
  return fold;
}

/**
 * 全域 fold 缓存（cr-1509）：session/history 每请求全量 fold 再切片——
 * fold 是 IO + JSON 解析 + 事件归一化的大头（实测 2613 行会话 ~40ms，
 * foldViewRecords 纯计算仅 ~3ms），切走再切回是纯重入。键 = 数据根 +
 * 会话键，失效判据 = historyView 跨域 stat 复合指纹（~0.4ms；任何域任何
 * 文件变化必变 size/mtime——与 RPC 层 fingerprint 短路同公式，互认）。
 * 显式传 dirs 的调用（子 Agent 单域形态）不走缓存——键空间不同。
 * 容量有界（FOLD_CACHE_MAX 条，插入序淘汰）；SessionFold 是纯数据，
 * 消费方按只读纪律使用（foldViewRecords 不变异 fold——cr-55 零变异同款）。
 */
const FOLD_CACHE_MAX = 64;
const foldCache = new Map<string, { fingerprint: string; fold: SessionFold }>();

export function foldSessionCached(dataRoot: string, conversationId: string): SessionFold {
  const key = dataRoot + '\u0000' + conversationId;
  const fingerprint = historyViewFingerprint(dataRoot, conversationId);
  const hit = foldCache.get(key);
  if (hit !== undefined && hit.fingerprint === fingerprint) {
    // 命中即刷新插入序（简易 LRU）
    foldCache.delete(key);
    foldCache.set(key, hit);
    return hit.fold;
  }
  // 展示口径（cr-1512）：webui 投影并归档段——归档后历史查看不截断
  const fold = foldSession(dataRoot, conversationId, undefined, { includeArchive: true });
  foldCache.set(key, { fingerprint, fold });
  if (foldCache.size > FOLD_CACHE_MAX) {
    const oldest = foldCache.keys().next().value;
    if (oldest !== undefined) foldCache.delete(oldest);
  }
  return fold;
}

/** 测试钩子：清空 fold 缓存（夹具间数据根复用时防串台） */
export function clearFoldCache(): void {
  foldCache.clear();
}

function historyViewFingerprint(dataRoot: string, conversationId: string): string {
  return conversationFingerprint(dataRoot, conversationId);
}

/** 会话目录 → 域名（agents/<domain>/sessions/<uuid> 与 viewer/sessions/<uuid> 同推导） */
function domainOfDir(dir: string): string {
  const parts = dir.split(/[\\/]/);
  return parts.at(-3) ?? '';
}


// —— 投影二：webui 视图（assembleSessionView 语义） ——

const LITE_FIELD_MAX = 2 * 1024;

function clipField(s: string): string {
  return s.slice(0, LITE_FIELD_MAX) + '…[+' + (s.length - LITE_FIELD_MAX) + 'B 截断]';
}

function liteProjectStep(step: ProjectedStep): ProjectedStep {
  let reasoning = step.reasoning;
  if (typeof reasoning === 'string' && reasoning.length > LITE_FIELD_MAX) reasoning = clipField(reasoning);
  const toolCalls = step.toolCalls?.map((tc) => {
    const next = { ...tc };
    if (typeof tc.arguments === 'string' && tc.arguments.length > LITE_FIELD_MAX) next.arguments = clipField(tc.arguments);
    const resultStr = JSON.stringify(tc.result);
    if (resultStr.length > LITE_FIELD_MAX) {
      (next as { resultTruncated?: boolean }).resultTruncated = true;
      next.result = { truncated: true, size: resultStr.length, preview: resultStr.slice(0, 200) };
    }
    return next;
  });
  return { ...step, ...(reasoning !== undefined ? { reasoning } : {}), ...(toolCalls !== undefined ? { toolCalls } : {}) };
}

function liteRow(r: ViewRow): ViewRow {
  if (!Array.isArray(r.steps)) return r;
  return { ...r, steps: (r.steps as ProjectedStep[]).map(liteProjectStep) };
}

// —— steps 摘要档（cr-1511 懒加载收起态载荷） ——

/**
 * 步摘要投影：链栏收起时前端只消费小字段——步数/用时/速率（runMs /
 * apiMs / usage）、思考预览（前 80 字）、工具卡标题与错误文案（name /
 * args 摘要 / 信封 ok+error）。全文 reasoning / output / 长参数是展开态
 * 才渲染的大头（实测单 run tool result 1.5MB + reasoning 663KB），从历史
 * 载荷剥离；展开链栏时按 run 经 session/steps 拉全量换身。
 * 占位形状保持信封可解析：parseToolResult 按 ok:boolean 判信封——output
 * 换占位对象不破收起态 status 判定；truncated 标记是前端区分「摘要」与
 * 「真值」的判据。
 * cr-1519：**末步 content 不截**——末步正文即终稿（前端 toHistoryMessages
 * 对带 steps 的行按步展开、不读行级 content；buildTurns 的 final 取末步正文）
 * ——截它等于把用户看到的终稿腰斩成前 600 字（admin~user / __creator__
 * 现场实锤：账本 1812 字、屏上 600 字）。终稿是收起态的主展示面，不属于
 * 「展开态才渲染的大头」；reasoning / toolCalls 照摘要。
 * cr-1529 纠偏（撤回 cr-1528 的参数剥离）：摘要态**不得**让任何卡进入半损
 * 态——run_code 卡的程序体（arguments.code）是卡的主展示面，截断 = 代码面板
 * 坏；子调用参数（file_path / command / diff）是卡 Label 与预览的数据源，
 * 清空 = 卡失明。参数体积是信息本身的体积，不是冗余——性能归渲染面（分段
 * 构建 + 按卡展开），不靠丢信息换。信封 output 占位保留（cr-1511 既有：展开
 * 经 session/steps 换身），但 **summary 骨架必须留**——run_code 卡以 summary
 * 在场判「已执行完」，占位换掉它 = 卡永远转圈（「程序执行中…」）。
 * summary.trace 不渲染（cr-764），摘要态剔除。
 */
export const STEP_SUMMARY = {
  reasoningChars: 200,
  contentChars: 600,
  fieldChars: 1024,
} as const;

/**
 * 参数 JSON 结构裁值（cr-1529）：整体超限时解析后逐键裁长字符串值，键集合
 * 不变、JSON 合法——卡 Label（file_path / command）与参数预览仍可读。解析失败
 *（非法 JSON）退回整串截断（与旧行为同款——输入本就坏，不额外造信息）。
 * 顶层非对象（裸串）直接截。__truncated 标记列出被裁的键（前端可提示）。
 */
function clipArgsJson(raw: string, cap: number): string {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return raw.slice(0, cap); }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return raw.slice(0, cap);
  const clipped: string[] = [];
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof v === 'string' && v.length > cap) {
      out[k] = v.slice(0, cap);
      clipped.push(k);
    } else out[k] = v;
  }
  if (clipped.length > 0) out.__truncated = clipped;
  return JSON.stringify(out);
}

export interface StepSummaryMarker {
  truncated: true;
  /** 原文 JSON 字节长度（卡片「展开查看 N KB」提示） */
  bytes: number;
}

export function summarizeStep(s: ProjectedStep, isLast = false): ProjectedStep {
  let out: ProjectedStep = s;
  if (typeof s.reasoning === 'string' && s.reasoning.length > STEP_SUMMARY.reasoningChars) {
    out = { ...out, reasoning: s.reasoning.slice(0, STEP_SUMMARY.reasoningChars) };
  }
  // cr-1519：末步正文 = 终稿，收起态主展示面——不截（见上方设计注释）
  if (!isLast && s.content.length > STEP_SUMMARY.contentChars) {
    out = { ...out, content: s.content.slice(0, STEP_SUMMARY.contentChars) };
  }
  if (s.toolCalls !== undefined) {
    out = {
      ...out,
      toolCalls: s.toolCalls.map((tc) => {
        let next = tc;
        // cr-1529：run_code 程序体（arguments.code）是卡的主展示面——不截；
        // 其余工具参数过长时**按 JSON 结构裁值**（键全留、长字符串值截到
        // fieldChars）——此前整串 slice 到 1024 产出非法 JSON，前端 parseToolArgs
        // 回落原串 = 卡丢 file_path/command 等（Label 与预览失明）。
        const isProgram = tc.name === 'run_code' && tc.subcall !== true;
        if (!isProgram && tc.arguments.length > STEP_SUMMARY.fieldChars) {
          next = { ...next, arguments: clipArgsJson(tc.arguments, STEP_SUMMARY.fieldChars) };
        }
        if (tc.result !== null && tc.result !== undefined) {
          const bytes = JSON.stringify(tc.result).length;
          if (bytes > STEP_SUMMARY.fieldChars) {
            const marker: StepSummaryMarker = { truncated: true, bytes };
            // 信封保骨架：ok/error 全留（错误文案收起态可见）；output 换占位。
            // 非信封（裸 output 形 / 扩展形）整体换占位。
            const env = tc.result as { ok?: unknown; error?: unknown; output?: { summary?: unknown } };
            // cr-1529：run_code 结果信封整份保留、只剔 summary.trace（卡内不渲染
            // cr-764）——summary 是卡判「已执行完」的骨架（换占位 = 永远转圈
            // 「程序执行中」），value 是模型 log 的正文（用户点开要读的东西，
            // 占位 = JSON 块垃圾），programHash 是程序体卡头。体积是信息本身
            // 的体积，不靠丢它换性能。
            const summary = env.output?.summary;
            if (isProgram && typeof env.ok === 'boolean' && summary !== null && typeof summary === 'object') {
              const { trace: _t, traceTruncated: _tt, ...skeleton } = summary as Record<string, unknown>;
              void _t; void _tt;
              next = { ...next, result: { ...tc.result, output: { ...env.output, summary: skeleton } } };
            } else {
              next = {
                ...next,
                result: typeof env.ok === 'boolean'
                  ? { ok: env.ok, ...(env.error !== undefined ? { error: env.error } : {}), output: marker }
                  : marker,
              };
            }
          }
        }
        return next;
      }),
    };
  }
  return out;
}

function summaryRow(r: ViewRow): ViewRow {
  if (!Array.isArray(r.steps)) return r;
  const steps = r.steps as ProjectedStep[];
  const last = steps.length - 1;
  return { ...r, steps: steps.map((s, i) => summarizeStep(s, i === last)), stepsSummary: true };
}

export function foldViewRecords(fold: SessionFold, dataRoot: string, conversationId: string, opts: FoldViewOptions = {}): ViewRow[] {
  // cr-1133:viewer 端点域判定——对桶键 <agent>~<viewer> 中 'user' 端点的域目录
  //（agents/user）是存量镜像域：speech 镜像行进终稿层（正文事实），但 run 事实
  //（journal）是镜像/迁移产物，webui 视图不重投（正主在 agent 域或已过时）。
  const viewerEndpoint = pairIncludes(conversationId, 'user') ? 'user' : null;
  // subcall 档案取值：索引钩子优先（D-1——按 run 定位 seek）；回落惰性全读
  const subcallCache = new Map<string, JournalToolResult[]>();
  const subcallsFor = (domain: string, run: string): JournalToolResult[] => {
    const viaIndex = opts.subcallsOf?.(domain, run);
    if (viaIndex !== undefined) return viaIndex;
    let list = subcallCache.get(domain);
    if (list === undefined) {
      list = readSubcalls(sessionDir(dataRoot, domain, conversationId));
      subcallCache.set(domain, list);
    }
    return list;
  };
  const stepsFor = (domain: string, run: string): { steps: ProjectedStep[]; partial: boolean } | null => {
    const rf = fold.runs.get(run);
    if (rf === undefined) return null;
    return foldStepsOf(rf, subcallsFor(domain, run));
  };
  // cr-1544：合并回复计数（run-end 行 inboundRequestIds——cr-1543 合并消费；
  // 仅 N≥2 计：单条 run 不标）
  const mergedCountOf = (run: string): number | undefined => {
    const ids = fold.runs.get(run)?.end?.inboundRequestIds;
    return ids !== undefined && ids.length > 1 ? ids.length : undefined;
  };
  const replay = foldUserReplay(fold);
  // 注入卡归口（run 键）
  const injectRowsOf = new Map<string, ViewRow[]>();
  const seenInjectAnchors = new Set<string>();
  const viewerOwnRequestIds = new Set<string>();
  for (const r of replay) {
    if (r.role === 'user' && r.requestId !== undefined) viewerOwnRequestIds.add(r.requestId);
  }
  const projectInject = (run: string, row: ViewRow): void => {
    const anchor = String(row.message_id);
    if (seenInjectAnchors.has(anchor)) return;
    seenInjectAnchors.add(anchor);
    const req = row.requestId;
    if (typeof req === 'string' && req !== '' && viewerOwnRequestIds.has(req)) return;
    const bucket = injectRowsOf.get(run) ?? [];
    bucket.push(row);
    injectRowsOf.set(run, bucket);
  };
  for (const c of fold.contexts) {
    // cr-1110:恒等化写法修正(原 source==='inject'||source!=='error' 前项永真)
    // ——实际语义:非 error 的带 run 键 context 行进 run 归口;error 走尾段红条,
    // 无 run 键行走尾段直落。数据面透传判据在前端(historyApi 数据面在场)。
    if (c.source === 'error' || c.run === undefined) continue;
    projectInject(c.run, {
      role: 'context',
      content: c.content,
      ...(c.label !== undefined ? { label: c.label } : c.source !== 'inject' && c.source !== 'event' ? { label: c.source } : {}),
      ...(c.payload !== undefined ? { payload: c.payload } : {}),
      bytes: c.content.length, // cr-1109:bytes 投影派生(与直播帧 content.length 定义恒等)——前端兜底链 parity 前提
      source: c.injectSource ?? (c.source !== 'event' && c.source !== 'inject' ? c.source : 'inject'),
      message_id: c.messageId,
      timestamp: c.timestamp,
      agent_id: c.agentId,
      run: c.run,
      ...(c.requestId !== undefined ? { requestId: c.requestId } : {}),
      ...(c.seq !== undefined ? { seq: c.seq } : {}),
      // cr-1333：用户参与注入（steer/ask 作答）标记透传——im 白名单行集判据
      ...(c.delivered !== undefined ? { delivered: c.delivered } : {}),
    });
  }
  for (const rf of fold.runs.values()) {
    for (const ev of rf.events) {
      if (ev.kind !== 'inject') continue;
      projectInject(ev.run, {
        role: 'context',
        content: ev.content,
        ...(ev.label !== undefined ? { label: ev.label } : {}),
        ...(ev.payload !== undefined ? { payload: ev.payload } : {}),
        bytes: ev.content.length, // cr-1109:bytes 投影派生
        source: ev.injectSource ?? 'inject',
        message_id: ev.injectionId ?? 'jinj-' + ev.run + '-' + (ev.seq ?? 0),
        timestamp: new Date(ev.ts || Date.now()).toISOString(),
        agent_id: rf.domain,
        run: ev.run,
        ...(ev.requestId !== undefined ? { requestId: ev.requestId } : {}),
        ...(ev.seq !== undefined ? { seq: ev.seq } : {}),
        // cr-1333：用户参与注入（steer/ask 作答）标记透传——im 白名单行集判据
        ...(ev.delivered !== undefined ? { delivered: ev.delivered } : {}),
      });
    }
  }
  // 终稿层主投影
  const all: ViewRow[] = [];
  const viewerRuns = new Set<string>();
  // cr-1133:run → 账本行归属（盲区行 agent_id 正源——镜像域 run 事实的 domain
  // 是镜像端点不是发言者；同 run 的账本 speech 行 agentId 才是真实归属）
  const speechAgentOfRun = new Map<string, string>();
  for (const s of fold.speech) {
    const r0 = s.run ?? s.sourceRun;
    if (r0 !== undefined && !speechAgentOfRun.has(r0) && s.agentId !== viewerEndpoint) speechAgentOfRun.set(r0, s.agentId);
  }
  for (const r of replay) {
    const projected = r.role === 'peer' && r.run !== undefined ? stepsFor(r.agentId, r.run) : null;
    if (r.run !== undefined) {
      viewerRuns.add(r.run);
      all.push(...(injectRowsOf.get(r.run) ?? []));
    }
    all.push({
      role: r.role === 'peer' ? 'assistant' : 'user',
      agent_id: r.role === 'peer' ? r.agentId : undefined,
      content: r.content,
      timestamp: r.timestamp,
      // cr-1132:发言行 message_id 升格携带——anchor 锚目标(注入卡挂靠)
      ...(r.messageId ? { message_id: r.messageId } : {}),
      // cr-1331:requestId 透传（回执转发判据——im 档剔 subagent-done-reply 副本）
      ...(r.requestId !== undefined ? { requestId: r.requestId } : {}),
      ...(r.run !== undefined ? { run: r.run } : {}),
      // cr-1286 P4-1:轮身份键——peer 行 = run(无 run 回落 message_id);user 行 =
      // message_id(用户轮独立成轮;老形态 run 键覆盖对话边界的场景 run 优先)
      ...(r.run ?? r.messageId ? { turnId: r.run ?? r.messageId } : {}),
      ...(r.runMs !== undefined ? { runMs: r.runMs } : {}),
      // cr-1544：合并回复计数——run-end 行 inboundRequestIds（cr-1543 合并消费）
      // 读侧投影到终稿行；前端链栏标注（排队行按 sentAt 落在轮前，因果
      // 视觉关系由此补回）
      ...(r.run !== undefined && mergedCountOf(r.run) !== undefined ? { mergedCount: mergedCountOf(r.run) } : {}),
      ...(r.seq !== undefined ? { seq: r.seq } : {}),
      // cr-1332:投递标记透传（落盘词——im 档白名单判据）
      ...(r.delivered !== undefined ? { delivered: r.delivered } : {}),
      ...(projected !== null ? { steps: projected.steps, ...(projected.partial ? { partial: true } : {}) } : {}),
    });
  }
  // 活投影（runId 精确门控）
  const runningHere = (opts.running ?? [])
    .flatMap((r) => r.conversationId === conversationId && r.runId !== null ? [{ agentId: r.agentId, runId: r.runId }] : []);
  for (const run0 of runningHere) {
    const rf = fold.runs.get(run0.runId);
    if (rf === undefined) continue;
    const p = foldStepsOf(rf, subcallsFor(run0.agentId, run0.runId));
    if (p === null || !p.partial) continue;
    all.push(...(injectRowsOf.get(run0.runId) ?? []));
    for (const s of p.steps) {
      all.push({ role: 'assistant', agent_id: run0.agentId, content: '', run: run0.runId, steps: [s], partial: true, turnId: run0.runId, ...(typeof s.ts === 'number' && s.ts > 0 ? { timestamp: new Date(s.ts).toISOString() } : {}) });
    }
  }
  // 盲区投影（cr-628/698）+ 配平（D-3：未闭合 run 投 partial——不回写）
  const runningIds = new Set(runningHere.map((r) => r.runId));
  // cr-1486：盲区投出的 run 登记——尾段 consumedRuns 据此跳过（否则盲区段
  // 与尾段各投一次注入卡 = 同一卡双份；下方注释「已消费 run = … ∪ 盲区
  // 投出的 run」原先只有注释没有实现，现场实录：restart 注入卡在 ViewRow
  // 里出现两条同 message_id 行）
  const blindspotRuns = new Set<string>();
  for (const [run, rf] of fold.runs) {
    const hasFacts = rf.events.length > 0 || rf.aggregated !== undefined;
    if (!hasFacts || viewerRuns.has(run) || runningIds.has(run)) continue;
    // cr-1133:盲区行归属 = 同 run 账本行的真实 agentId（优先）——镜像域
    //（agents/user）journal 的 run 事实曾以 rf.domain='user' 投出 assistant 行，
    // 前端按 viewer 渲染成 user 气泡（neko~user「谢谢喵」/admin~user「明白了——」
    // 串台实锤）。账本 speech 行的 agentId 是发言归属正源；缺席回落 rf.domain。
    // migrated 伪 run（无任何账本行锚 + 住 viewer 端点域）不投——迁移工具把
    // 历史消息造成的伪 run，正文已由真实消息行承载，重投即串台。
    if (viewerEndpoint !== null && rf.domain === viewerEndpoint && !speechAgentOfRun.has(run)) continue;
    const ledgerOwner = speechAgentOfRun.get(run) ?? rf.domain;
    const p = foldStepsOf(rf, subcallsFor(rf.domain, run));
    if (p === null) continue;
    // 末事实 ts（foldLlmReplay 孤儿 slot 同源）——时间全序位次锚
    let lastTs = 0;
    for (const ev of rf.events) {
      if (ev.kind === 'tool-call-result') continue;
      if ((ev.ts ?? 0) > lastTs) lastTs = ev.ts ?? 0;
    }
    if (rf.aggregated !== undefined) for (const s of rf.aggregated) if ((s.ts ?? 0) > lastTs) lastTs = s.ts ?? 0;
    // cr-1134 续:已收束但无任何 ts 事实的孤儿 run 不投（foldLlmReplay 孤儿
    // slot 同判据「无 ts 事实——无锚不插」）——迁移 journal 的存量步无 ts 字段，
    // 盲区投出后排序守尾 + 无锚不去重，与真实终稿（另一 run 键承载同内容）双投，
    // 且 toHistoryMessages 缺 ts 继承后继=恒在会话末（live「agent 侧幻影」形态）。
    // 正主内容由带锚终稿行承载。在途 run（无 end）不受此限——活投影语义优先。
    if (lastTs <= 0 && rf.end !== undefined) continue;
    all.push(...(injectRowsOf.get(run) ?? []));
    blindspotRuns.add(run); // cr-1486：注入卡已被本段消费——尾段不得重投
    all.push({
      role: 'assistant',
      agent_id: ledgerOwner,
      content: '',
      run,
      // cr-1286 P4-1:盲区行轮身份键 = run
      turnId: run,
      steps: p.steps,
      ...(p.partial ? { partial: true } : {}),
      ...(lastTs > 0 ? { timestamp: new Date(lastTs).toISOString() } : {}),
    });
  }
  // 尾段行族（cr-1132 时间全序契约）：error 红条 / 直落 context / 机制
  // event 分隔符并入主时间线 slot 归并（ts 主序 + 收集序 tiebreak）——
  // 分页窗口 = 时间窗（web-api slice 不改自动变对）。锚定派生也在全序
  // 时间线上完成（后述）。
  const errRows: ViewRow[] = [];
  for (const c of fold.contexts) {
    if (c.source === 'error') {
      errRows.push({
        role: 'error', agent_id: c.agentId, content: c.content, message_id: c.messageId,
        timestamp: c.timestamp, run: c.run, ...(c.seq !== undefined ? { seq: c.seq } : {}),
        // cr-1332：error 红条随终稿同门控打标透传（白名单模式失败须可见）
        ...(c.delivered !== undefined ? { delivered: c.delivered } : {}),
      });
    }
  }
  const dropRows: ViewRow[] = [];
  for (const c of fold.contexts) {
    if (c.source === 'event' || c.source === 'error' || c.run !== undefined) continue;
    dropRows.push({
      role: 'context', content: c.content,
      label: c.label ?? c.source, source: c.source,
      message_id: c.messageId, timestamp: c.timestamp,
      // cr-1132:viewer 域（agents/user）恒值归属归一为无归属——v1 存量
      // 直落行的 agent_id='user' 是落账恒值不承载归属语义,前端曾当真实
      // 归属参与挂轮判定(实锤失败链)。落盘不动,读侧归一。
      ...(c.domain === 'user' ? {} : { agent_id: c.agentId }),
      bytes: c.content.length, // cr-1109:bytes 投影派生
      ...(c.seq !== undefined ? { seq: c.seq } : {}),
    });
  }
  // 机制通知行（cr-946）：event 分隔符——现行 context+event 行。
  // cr-1309：cr-946 前 speech 落形（agent_id='user' + restarted-*）已全量
  // 归一（normalize-restarted-rows.mjs），legacy 捞投分支退役——通知行统一
  // 走 contexts 直投。
  const eventRows: ViewRow[] = [];
  for (const c of fold.contexts) {
    if (c.source === 'event' && c.run === undefined) {
      eventRows.push({
        role: 'event', agent_id: c.agentId, content: c.content, message_id: c.messageId,
        timestamp: c.timestamp, source: 'event', ...(c.requestId !== undefined ? { requestId: c.requestId } : {}),
        ...(c.seq !== undefined ? { seq: c.seq } : {}),
      });
    }
  }
  const tailContextRows: ViewRow[] = [];
  // cr-1134:run 归口注入卡残留回落——带 run 键的 context 行进归口桶后，只在
  // 「该 run 的主投影行」出现时随行投出；run 有 run-end 却无终稿行（机制 run /
  // 死窗口）时桶内容永不可见（memory-delta 等注入卡整类缺席的根因）。
  // 已消费 run = 终稿层 run ∪ 活投影 run ∪ 盲区投出的 run；其余桶按直落卡投出。
  const consumedRuns = new Set<string>(viewerRuns);
  for (const r of runningHere) consumedRuns.add(r.runId);
  for (const run of blindspotRuns) consumedRuns.add(run); // cr-1486：盲区投出的 run（注释承诺的第三条）
  for (const [run, rf] of fold.runs) {
    const hasFacts = rf.events.length > 0 || rf.aggregated !== undefined;
    if (hasFacts && viewerEndpoint !== null && rf.domain === viewerEndpoint && !speechAgentOfRun.has(run)) consumedRuns.add(run);
  }
  for (const [run, rows] of injectRowsOf) {
    if (consumedRuns.has(run)) continue;
    for (const row of rows) tailContextRows.push(row);
  }
  // —— 时间全序归并（foldLlmReplay 同款稳定语义——输入序 tiebreak）——
  // 主投影（终稿层 + run 归口注入 + 活投影 + 盲区）与尾段三族一体按 ts
  // 稳定排序：同刻保持输入序（主投影行先于尾段行；错误行晚于收束、
  // event 行按文件序）。无 ts 行（极端存量）守尾不参与乱序。
  const sortKey = (r: ViewRow): string => {
    const t = String(r.timestamp ?? '');
    return t === '' ? '\uffff' : t;
  };
  const merged = [...all, ...errRows, ...dropRows, ...eventRows, ...tailContextRows]
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const ka = sortKey(a.r);
      const kb = sortKey(b.r);
      return ka !== kb ? (ka < kb ? -1 : 1) : a.i - b.i;
    })
    .map((e) => e.r);
  // —— anchor 派生（cr-1132：无 run 锚直落卡的时间线锚定——投影层全会话
  // 视野完成，前端不再窗口局部猜测）——
  // 锚 = 时间线上最近后续 agent 发言行 message_id（无后续则前向最近 agent
  // 行；全会话无 agent 发言行 → 无锚，前端降级卡）。发言行投影升格携带
  // message_id（增量字段，不迁数据）。v1 存量 viewer 域恒值归属（agent_id
  // ='user' 的直落行）归一为无归属——落盘不动，读侧归一。
  let next: string | undefined;
  for (let i = merged.length - 1; i >= 0; i--) {
    const r = merged[i];
    if (r.role === 'assistant' && r.message_id) {
      next = r.message_id;
      continue;
    }
    if (r.role === 'context' && r.run === undefined && next !== undefined) r.anchor = next;
  }
  // 前向回落：尾部直落卡（其后无任何 agent 发言行）锚向前向最近 agent 行
  let prev: string | undefined;
  for (let i = 0; i < merged.length; i++) {
    const r = merged[i];
    if (r.role === 'assistant' && r.message_id) {
      prev = r.message_id;
      continue;
    }
    if (r.role === 'context' && r.run === undefined && r.anchor === undefined && prev !== undefined) r.anchor = prev;
  }
  if (opts.view === 'im') {
    // 白名单模式（cr-1332）：会话内任一行带 delivered 标（写面落账打标——
    // 通道投递行 + origin 门控终稿行）→ 值在场直取（cr-1334 起仅取
    // delivered:true；'final' 值不投影）。封闭集合：新机制类型缺省不打标、
    // 天然不进 IM。值缺席但会话有标（第三方写面不知道约定）漏投不误投
    // ——宁漏（chat 档无恙）不误（IM 污染）。
    // 存量会话（零 delivered 行）→ 回退排除法（imRow——cr-1331 行为分毫
    // 不变）；按会话级切换：新会话天然纯白名单，老会话维持现状，零迁移。
    const hasDelivered = merged.some((r) => r.delivered !== undefined);
    if (hasDelivered) {
      // cr-1334：白名单仅取 delivered:true（通道投递行/用户参与注入）——
      // delivered:'final'（settle 终稿行）不再投影：终稿是 run 收束产物、
      // 轨迹面事实，非投递事实。值缺席但会话有标照旧漏投不误投。
      // cr-1335：入站 user 发言行恒放行——用户消息进会话即投递事实，
      // delivered 打标是新写面词汇（cr-1332 起），存量行缺标非「非投递」，
      // 全剔除会让 IM 视图丢掉打标上线前的全部用户消息（可用性缺陷）；
      // user 角色行天然非机制/非轨迹族（机制信恒 context 形），零误投增量。
      return merged.flatMap((r) => (r.delivered === true || r.role === 'user' ? imStripSteps(r) : []));
    }
    // 机制 run 终稿分流（cr-1331）：判据双源——
    //   ① run-end 行 origin 字段（cr-1242 落盘，新写面）
    //   ② runId 词形前缀（存量兜底：写面 requestId 前缀携带 origin 词——
    //      run-archive-* / run-timer-* / run-subagent-done-reply-* / run-local-*
    //      等；35/35 存量 run-end 无 origin 字段时的补充判据）
    // 机制成因的 run 终稿不是对用户的投递——IM 流不投。交互成因
    // （viewer/interaction）与双源皆缺席照常投（保守）。
    const mechanismOrigin = new Set(['archive', 'timer', 'subagent', 'bench', 'goal', 'job', 'mechanism']);
    const runOriginOf = new Map<string, string>();
    for (const [run, rf] of fold.runs) {
      if (rf.end?.origin !== undefined) runOriginOf.set(run, rf.end.origin);
    }
    const mechanismRunId = new Set<string>();
    for (const run of fold.runs.keys()) {
      if (run.startsWith('run-archive-') || run.startsWith('run-timer-')
        || run.startsWith('run-subagent-') || run.startsWith('run-local-')
        || run.startsWith('run-mech-')) mechanismRunId.add(run);
    }
    return merged.flatMap((r) => imRow(r, runOriginOf, mechanismOrigin, mechanismRunId));
  }
  if (opts.steps === 'summary') return merged.map(summaryRow);
  return opts.view === 'lite' ? merged.map(liteRow) : merged;
}

// —— 投影档 'im'（cr-1326 dual-view P2）：投递事实流 ——
// IM 视图消费面（cr-1334 白名单口径）：入站行 / 用户参与注入行（皆
// delivered:true）。终稿行（delivered:'final'）与轨迹族（partial 步行、
// 注入卡 context 行、盲区 run 步块）不投影——终稿 = run 收束产物，归
// 轨迹档。存量无标会话走 imRow 回退（cr-1331 排除法——会话级切换，
// 行为零迁移）。run/turnId/anchor 键保留——分页与键控复用同一行族
// （双视图切换不改行身份）。
/** 白名单模式剥 steps（cr-1332）：打标行值直取后的正文投递——与 imRow 的
 *  剥离口径单源（带 steps 行剥后投、空正文不投）。 */
function imStripSteps(r: ViewRow): ViewRow[] {
  if (r.steps !== undefined) {
    const { steps: _steps, ...rest } = r;
    return rest.content.trim() !== '' ? [rest as ViewRow] : [];
  }
  return [r];
}

function imRow(r: ViewRow, runOriginOf: Map<string, string>, mechanismOrigin: Set<string>, mechanismRunId: Set<string>): ViewRow[] {
  if (r.partial === true) return []; // 在途 run 步行——IM 直播走帧，历史面无终态
  if (r.role === 'context') return []; // 注入卡/直落材料——IM 不消费
  if (r.role === 'event') return []; // 机制通知（重启等）——IM 档剔除（用户裁决：干扰项）；error 保留（失败须可见）
  // 回执转发行剔除（cr-1331）：requestId 前缀 subagent-done-reply-（cr-711 完成回执
  // 转投）与子 Agent 自著终稿同文双份——IM 档保终稿正本，剔转发副本
  if (typeof r.requestId === 'string' && r.requestId.startsWith('subagent-done-reply-')) return [];
  // 机制 run 终稿分流（cr-1331）：origin 字段（新写面）∪ runId 词形（存量兜底）
  const origin = r.run !== undefined ? runOriginOf.get(r.run) : undefined;
  if (origin !== undefined && mechanismOrigin.has(origin)) return [];
  if (r.run !== undefined && mechanismRunId.has(r.run)) return [];
  return imStripSteps(r);
}

// —— 投影三：LLM 回放（historyMessagesFor 语义——轨迹展开 + injected 判重） ——

/**
 * LLM 回放投影（viewer = 本壳 agent）：时间线 = speech ∪ 机制通知
 *（context+event 行）按 ts 归并；带 run 键的终稿行前置该 run 轨迹
 *（协议对，含末步与终稿同文让位）；注入 requestId 判重防双喂。
 * summary 头由调用方置首（summaryTextOf 取源）。
 */
export interface FoldLlmOptions {
  /** 活动 run 排除（cr-1101）：driveRun 传当前 runId——防轮间重派生把
   *  在途 run 自己的轨迹喂回自己（双喂）；续跑（resume）前缀与回放各管
   *  一半（回放管其他 run 的一切事实，resume 管本 run 前缀），无交集。 */
  excludeRun?: string;
  /** 声明查值（cr-1104 注册制）：source/injectSource 词 → 注册档；
   *  缺省（未注册/未传）= wrapper（非 speech 事实行默认档） */
  replayOf?: (word: string) => ReplayKind | undefined;
}

export function foldLlmReplay(
  fold: SessionFold,
  viewer: string,
  dataRoot: string,
  conversationId: string,
  subcallsOf?: (domain: string, run: string) => JournalToolResult[] | undefined,
  opts: FoldLlmOptions = {},
): LlmMessage[] {
  const out: LlmMessage[] = [];
  const traced = new Set<string>();
  // 压缩三态（§2.3）+ cr-1189 V3 摘要头单源：archive-summary 行在场
  // （未 shadow）时摘要即行——wrapper 档随下方时间线进回放，天然落新代
  // 头部，system 头不再另发（防与 v2 存量摘要双份）；无行才回落 v2
  // 事件摘要头；v1 无压缩 → 调用方概要兼容窗
  // cr-1274 摘要单源：V3 行正文以 context 行进时间线（wrapper 包裹），
  // digest 在场时不发 system 头防双计；v2 存量代头已随全量物化退役。
  void foldDigestOf;
  // cr-1104 注册制分档：声明词按注册档（original 原文/none 跳过），缺省 wrapper
  const kindOf = (word: string | undefined): ReplayKind =>
    (word !== undefined && REPLAY_BUILTIN_NONE.has(word)) ? 'none' : (word !== undefined ? opts.replayOf?.(word) : undefined) ?? 'wrapper';

  // 时间线（文件序 ≈ 时间序；稳定归并——speech 先于同刻 context）。
  // cr-1101：error 行进时间线（曾进入 run 的失败事实必须回放——user
  // 语义位 + wrapper 包裹）；孤儿 run（有步/注入事实、无 run-end、无终稿
  // 行锚——settle 前崩溃）轨迹按末事实 ts 插入时间线。有 run-end 无终稿
  // 行 = 机制 run（归档整理三不）仍排除；活动 run 由 excludeRun 排除。
  type Slot = { ts: string; ord: number; speech?: SpeechEvent; notice?: ContextEvent; orphan?: string; orphanSeq?: number };
  const timeline: Slot[] = [];
  let ord = 0;
  for (const s of fold.speech) timeline.push({ ts: s.timestamp, ord: ord++, speech: s });
  // cr-1106 全量准入:一切 context 行进时间线(词 → 回放档由声明分派:
  // none 跳过、original 裸文、缺省 wrapper)——拆掉「非 event 词天生 once」
  // 的结构坑。v1 存量 skill/memory/durable context 行随之恢复跨 run 回放
  // (原则 1:曾进入 run 的事实必须回放);数据根实证 context/inject 零双写。
  for (const c of fold.contexts) {
    if (c.content.trim() !== '') timeline.push({ ts: c.timestamp, ord: ord++, notice: c });
  }
  const anchored = new Set<string>();
  for (const s of fold.speech) {
    const r0 = s.run ?? s.sourceRun;
    if (r0 !== undefined && r0 !== '') anchored.add(r0);
  }
  for (const [run, rf] of fold.runs) {
    if (anchored.has(run) || run === opts.excludeRun || rf.end !== undefined) continue;
    const hasFacts = rf.events.some((ev) => ev.kind !== 'tool-call-result') || rf.aggregated !== undefined;
    if (!hasFacts) continue;
    let lastTs = 0;
    let lastSeq: number | undefined;
    for (const ev of rf.events) {
      if (ev.kind === 'tool-call-result') continue;
      if ((ev.ts ?? 0) > lastTs) lastTs = ev.ts ?? 0;
      if (ev.seq !== undefined && ev.seq > (lastSeq ?? 0)) lastSeq = ev.seq;
    }
    if (lastTs <= 0) continue; // 无 ts 事实（极端存量）——无锚不插
    timeline.push({ ts: new Date(lastTs).toISOString(), ord: ord++, orphan: run, ...(lastSeq !== undefined ? { orphanSeq: lastSeq } : {}) });
  }
  timeline.sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : a.ord - b.ord));
  // 压缩边界过滤（cr-1160 P2：多轮叠加 + 三级裁决谓词 rowShadowedBy）。
  // 单维 seq → 双维 (seq, endTs)：位置维精确（v2 行恒带 seq），时刻维兜
  // 物理/事件后落账行（cr-1156 正式化）；v1 无 seq 行的第三级文件位置维
  // 由索引批消费（此处保守放行——与既有口径等价）。
  const tsNumOf = (s: Slot): number | undefined => {
    const ts = s.speech?.timestamp ?? s.notice?.timestamp;
    if (ts === undefined) return undefined;
    const n = Date.parse(ts);
    return Number.isFinite(n) ? n : undefined;
  };
  const bounded = fold.compactions.length > 0
    ? timeline.filter((s) => {
        const seq = s.speech?.seq ?? s.notice?.seq ?? s.orphanSeq;
        const tsNum = tsNumOf(s);
        return !fold.compactions.some((b) => rowShadowedBy(
          { ...(seq !== undefined ? { seq } : {}), ...(tsNum !== undefined ? { ts: tsNum } : {}) },
          b,
        ));
      })
    : timeline;
  const subcallsFor = (domain: string, run: string): JournalToolResult[] =>
    subcallsOf?.(domain, run) ?? foldSubcallArchive(fold, dataRoot, conversationId, domain);
  for (const slot of bounded) {
    if (slot.notice !== undefined) {
      // cr-888/1101/1106：context 行按 user 回放（事件通知/错误/注入材料
      // 全量准入）；cr-1104 分档：声明词按注册档（none = 不进回放），缺省 wrapper
      // cr-1345：用户参与注入（delivered——steer 插话/ask 作答）原文回放
      //（注入行是该消息唯一落账时，wrapper 包壳 = 模型失明用户发言原文）
      if (kindOf(slot.notice.source) === 'none') continue;
      const userSaid = slot.notice.delivered === true;
      out.push({
        role: 'user',
        content: wrapForReplay(slot.notice.content, userSaid ? 'original' : kindOf(slot.notice.source)),
        // cr-1520：context 行附件旁路（事件信封的入站附件——inbound 图片多模态）
        ...(slot.notice.attachments !== undefined ? { attachments: slot.notice.attachments } : {}),
      });
      continue;
    }
    if (slot.orphan !== undefined) {
      // cr-1101 孤儿 run 轨迹：无终稿行锚也回放（once 绝不允许）；无终稿
      // 行 = 无末步去重对象，全量直发
      const rf = fold.runs.get(slot.orphan);
      if (rf !== undefined) out.push(...trajectoryOfFacts(rf, slot.orphan, subcallsFor));
      continue;
    }
    const r = slot.speech!;
    const run = r.run ?? r.sourceRun;
    if (run !== undefined && run !== '' && !traced.has(run)) {
      traced.add(run);
      const rf = fold.runs.get(run);
      if (rf !== undefined) {
        const traj = trajectoryOfFacts(rf, run, subcallsFor, opts.replayOf);
        // 末步去重（v1 trajFromRows 消费点同款）：自然收束 run 的末步 content
        // 即终稿——轨迹末条无工具 assistant 与终稿行同文时让位给终稿行
        const last = traj.at(-1);
        if (r.content.trim() !== '' && last !== undefined && last.role === 'assistant'
          && !Array.isArray((last as { tool_calls?: unknown }).tool_calls) && last.content === r.content) {
          traj.pop();
        }
        out.push(...traj);
      }
    }
    if (r.content.trim() !== '') {
      // cr-1278：入站发言行的附件旁路随回放还原（仅 user 位——provider 物化
      // 只认 user 消息；assistant 行恒无附件）
      const toUser = r.agentId !== viewer;
      out.push({
        role: toUser ? 'user' : 'assistant',
        content: r.content,
        ...(toUser && r.attachments !== undefined ? { attachments: r.attachments } : {}),
      });
    }
  }
  return out;
}

/** 域 subcall 档案缓存（LLM 回放路径的回落全读） */
const subcallArchiveCache = new WeakMap<SessionFold, Map<string, JournalToolResult[]>>();
function foldSubcallArchive(fold: SessionFold, dataRoot: string, conversationId: string, domain: string): JournalToolResult[] {
  let cache = subcallArchiveCache.get(fold);
  if (cache === undefined) { cache = new Map(); subcallArchiveCache.set(fold, cache); }
  let list = cache.get(domain);
  if (list === undefined) {
    const facts = fold.factsOf.get(domain);
    list = facts?.subcallArchive ?? readSubcalls(sessionDir(dataRoot, domain, conversationId));
    cache.set(domain, list);
  }
  return list;
}

/**
 * run 轨迹 → 协议消息对（trajFromRows/trajectoryOfRun 的 fold 统一形态）：
 * 步/注入按事件行序归并——注入点前已见步全部冲刷；子调用平铺卡不进
 * 回放（宿主调用对即模型真实所见）；无结果调用已由 foldStepsOf 收束
 *（合成终态或 settled 合成空成功——与 v1 读侧同口径）。
 */
export function trajectoryOfFacts(
  rf: RunFactsV2 & { domain: string },
  run: string,
  subcallsFor: (domain: string, run: string) => JournalToolResult[],
  replayOf?: (word: string) => ReplayKind | undefined,
): LlmMessage[] {
  // cr-1104 注册制分档（trajectory 内 inject 同口径；缺省 wrapper）
  const kindOfT = (word: string | undefined): ReplayKind =>
    (word !== undefined && REPLAY_BUILTIN_NONE.has(word)) ? 'none' : (word !== undefined ? replayOf?.(word) : undefined) ?? 'wrapper';
  const steps0 = foldStepsOf(rf, subcallsFor(rf.domain, run))?.steps ?? [];
  // cr-1101 未收束 run（孤儿）读方配平：无结果调用合成「结果未知/未
  // 启动」终态（resumeStateFor / UNCOMMITTED_TOOL_ERROR 同语义）——回放
  // 不许出现盲 ok；已收束 run 的合成仍由 foldStepsOf 收口（不变）。
  const steps = rf.end === undefined
    ? steps0.map((s) => s.toolCalls === undefined ? s : {
        ...s,
        toolCalls: s.toolCalls.map((tc) => tc.result == null
          ? { ...tc, result: { ok: false, error: s.aborted === true ? 'TOOL_NOT_STARTED' : UNCOMMITTED_TOOL_ERROR } }
          : tc),
      })
    : steps0;
  const out: LlmMessage[] = [];
  // 事件行序 → 步/注入交错（步号按首见序对应 foldStepsOf 的 acc 序）
  const stepOrder: number[] = [];
  const seenStep = new Set<number>();
  const slots: Array<{ kind: 'step'; step: number } | { kind: 'inject'; content: string; injectSource?: string; delivered?: boolean | 'final'; attachments?: LedgerAttachment[] }> = [];
  for (const ev of rf.events) {
    if (ev.kind === 'inject') { slots.push({ kind: 'inject', content: ev.content, ...(ev.injectSource !== undefined ? { injectSource: ev.injectSource } : {}), ...(ev.delivered !== undefined ? { delivered: ev.delivered } : {}), ...(ev.attachments !== undefined ? { attachments: ev.attachments } : {}) }); continue; }
    if (ev.kind === 'tool-call-result') continue;
    if (!seenStep.has(ev.step)) { seenStep.add(ev.step); stepOrder.push(ev.step); slots.push({ kind: 'step', step: ev.step }); }
  }
  const byStep = new Map<number, ProjectedStep>();
  stepOrder.forEach((s, i) => byStep.set(s, steps[i]!));
  let covered = 0;
  for (const slot of slots) {
    if (slot.kind === 'inject') {
      if (kindOfT(slot.injectSource) === 'none') continue;
      // cr-1345：用户参与注入（delivered——steer 插话/ask 作答）原文回放
      const userSaid = slot.delivered === true;
      out.push({
        role: 'user',
        content: wrapForReplay(slot.content, userSaid ? 'original' : kindOfT(slot.injectSource)),
        ...(slot.attachments !== undefined ? { attachments: slot.attachments } : {}),
      });
      continue;
    }
    pushStep(out, byStep.get(slot.step));
    covered++;
  }
  // 聚合轨迹兜底（v1 settle 后 journal 已清——事件流无步插槽，steps 全量直发）
  for (; covered < steps.length; covered++) pushStep(out, steps[covered]);
  return out;
}

function pushStep(out: LlmMessage[], s: ProjectedStep | undefined): void {
  if (s === undefined) return;
  const calls = (s.toolCalls ?? []).filter((tc) => tc.subcall !== true && (tc.id || tc.name));
  if (calls.length === 0 && s.content.trim() === '') return;
  out.push({
    role: 'assistant',
    content: s.content,
    ...(calls.length > 0 ? { tool_calls: calls.map((tc) => ({ id: tc.id, type: 'function' as const, function: { name: tc.name, arguments: tc.arguments } })) } : {}),
  });
  for (const tc of calls) {
    out.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(tc.result ?? { ok: true }) });
  }
}
