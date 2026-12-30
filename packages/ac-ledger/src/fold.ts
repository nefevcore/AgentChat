// ============================================================
// fold.ts —— fold 壳：纯核（谓词族 + foldStepsOf + foldUserReplay + SessionFold
// 合并模型）在 ac-ledger-core fold-core.ts；本文件保留 fs 面
//（foldSession/foldViewRecords/foldLlmReplay）+ 全量 re-export——出口面不变。
// ============================================================
import type { LlmMessage } from 'ac-llm';
import * as fs from 'node:fs';
import { userMetaFile } from 'ac-ledger-core/src/user-core.ts';
import { readSubcalls } from './reader.ts';
import { sessionDir } from './writer.ts';
import { pairIncludes } from 'ac-conv-keys'; // 会话键词法单源
import { readDomainFacts, readDomainFactsWithArchive, type DomainFacts, type RunFactsV2, type SpeechEvent, type ContextEvent, type StepMeter, type InjectEvent, type CompactionFacts } from './events-v2.ts';
import { conversationDirs } from './manage.ts';
import { conversationFingerprint } from './fingerprint.ts';
import type { JournalToolResult, LedgerAttachment, ProjectedStep } from './records.ts';
import type { UserReplayRow } from './user.ts';
import { UNCOMMITTED_TOOL_ERROR } from './reader.ts';
import { wrapForReplay, REPLAY_BUILTIN_NONE, type ReplayKind } from './replay.ts';
import type { ViewRow } from './view.ts';
// 纯核 re-export（消费方 import 路径不变）
export {
  foldStepsOf, foldFromFacts, emptyFold, rowShadowedBy, stepBucketKeyer, stepShadowMapOf, firstSeenStepOrderOf, snapBoundaryToStep, shadowedByAny,
  foldDigestOf, foldUserReplay, foldTextReplay, ARCHIVE_SUMMARY_SOURCE,
  ARCHIVE_REVIEW_REQUEST_SOURCE, ARCHIVE_REVIEW_REQUEST_PREFIX, ARCHIVE_REVIEW_RUN_PREFIX, isArchiveReviewResidue, archiveReviewRunShadowed,
  COMPACTION_RUN_INFIX, isCompactionRun,
  type SessionFold,
} from 'ac-ledger-core/src/fold-core.ts';
import { orderKeyOf, foldStepsOf, rowShadowedBy, foldDigestOf, foldUserReplay, emptyFold, foldFromFacts, isArchiveReviewResidue, archiveReviewRunShadowed, stepShadowMapOf, shadowedByAny, ARCHIVE_REVIEW_REQUEST_SOURCE, type SessionFold } from 'ac-ledger-core/src/fold-core.ts';
import { RUN_FINISH_LABEL, type RunFinish } from 'ac-ledger-core/src/events-core.ts';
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
  /** steps 摘要档：'summary' = 大字段截断 + 占位，行带 stepsSummary
   *  标记；缺省全量。与 lite 正交——summary 更激进，同时在场时 summary 覆盖。 */
  steps?: 'summary';
  running?: FoldRunningEntry[];
  subcallsOf?: (domain: string, run: string) => JournalToolResult[] | undefined;
}

export interface FoldSessionOptions {
  /**
   * 展示口径：每域并入归档段行（archive/history_N——物理回收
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
  // 发言事实按排序键排（orderKeyOf——送达时刻 deliveredAt 优先，
  // 回落发言时刻 timestamp）：排队信的发言时刻早于落账时刻，按 timestamp 排
  // 会把「问二」抬到「答一」之前
  fold.speech.sort((a, b) => orderKeyOf(a) - orderKeyOf(b));
  return fold;
}

/**
 * 全域 fold 缓存：session/history 每请求全量 fold 再切片——
 * fold 是 IO + JSON 解析 + 事件归一化的大头（2613 行会话 ~40ms，
 * foldViewRecords 纯计算仅 ~3ms），切走再切回是纯重入。键 = 数据根 +
 * 会话键，失效判据 = historyView 跨域 stat 复合指纹（~0.4ms；任何域任何
 * 文件变化必变 size/mtime——与 RPC 层 fingerprint 短路同公式，互认）。
 * 显式传 dirs 的调用（子 Agent 单域形态）不走缓存——键空间不同。
 * 容量有界（FOLD_CACHE_MAX 条，插入序淘汰）；SessionFold 是纯数据，
 * 消费方按只读纪律使用（foldViewRecords 不变异 fold——零变异契约）。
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
  // 展示口径：webui 投影并归档段——归档后历史查看不截断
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

// —— steps 摘要档（懒加载收起态载荷） ——

/**
 * 步摘要投影：从历史载荷剥离的只有展开态才渲染的大头——全文 output / 长参数
 * （单 run tool result 可达 1.5MB）；主展示面（终稿 / 口述 / 思考全文）与
 * 小字段（步数/用时/速率 runMs / apiMs / usage、工具卡标题与错误文案 name /
 * args 摘要 / 信封 ok+error）全量随行。展开链栏时按 run 经 session/steps 拉
 * 全量换身。
 * 判据：摘要态**不得**让任何卡进入半损态。
 *   · **末步 content 不截**——末步正文即终稿（前端 toHistoryMessages 对带
 *     steps 的行按步展开、不读行级 content；buildTurns 的 final 取末步正文），
 *     截它等于把用户看到的终稿腰斩成前 600 字。终稿是收起态的主展示面，
 *     不属于「展开态才渲染的大头」。
 *   · **非末步 content（口述）不截**（cr-2184）——口述归属思考过程（随链栏
 *     折叠），用户展开链栏要看到完整信息；此前截 600 字靠 session/steps 懒
 *     加载换身补全，换身链任一环失败用户就读到半句且无任何提示（cr-2186
 *     实锤：触发链从未成立——步 assistant 缺 runId / stepsLazy，换身从未
 *     发出）。口述体积是信息本身的体积（与 reasoning 同
 *     判据），性能归渲染面，不靠丢信息换。
 *   · **reasoning 不截**——思考卡的主展示面就是 reasoning 正文（展开态全文
 *     渲染），剥成 200 字预览 = 卡半损；且「已展开」入口多不经用户点击
 *     （流式轮默认展开、停靠位展开重挂载、展开态下收束重拉把直播行换成
 *     摘要行），靠 toggleExpand 懒加载换身补全的链会断。全文 reasoning 只让
 *     summary 载荷 +10~20%（20 会话 5 轮首屏），大头在工具结果——省那点
 *     字节不值得让主展示面依赖一条易断的链。
 *   · run_code 程序体（arguments.code）是卡的主展示面，截断 = 代码面板坏；
 *     子调用参数（file_path / command / diff）是卡 Label 与预览的数据源，
 *     清空 = 卡失明。参数体积是信息本身的体积，不是冗余——性能归渲染面
 *     （分段构建 + 按卡展开），不靠丢信息换。
 *   · 其余工具参数过长时按 JSON 结构裁值（键全留、长字符串值截到
 *     fieldChars）——整串 slice 会产出非法 JSON，前端 parseToolArgs 回落
 *     原串 = 卡失明。
 * 占位形状保持信封可解析：parseToolResult 按 ok:boolean 判信封——output
 * 换占位对象不破收起态 status 判定；truncated 标记是前端区分「摘要」与
 * 「真值」的判据。信封 output 占位保留（展开经 session/steps 换身），但
 * **summary 骨架必须留**——run_code 卡以 summary 在场判「已执行完」，占位
 * 换掉它 = 卡永远转圈（「程序执行中…」）。summary.trace 不渲染，摘要态剔除。
 */
export const STEP_SUMMARY = {
  fieldChars: 1024,
} as const;

/**
 * 参数 JSON 结构裁值：整体超限时解析后逐键裁长字符串值，键集合
 * 不变、JSON 合法——卡 Label（file_path / command）与参数预览仍可读。解析失败
 *（非法 JSON）退回整串截断（输入本就坏，不额外造信息）。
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

export function summarizeStep(s: ProjectedStep): ProjectedStep {
  let out: ProjectedStep = s;
  // content / reasoning 不截——末步正文 = 终稿、非末步正文 = 口述（展开链栏要看全）、
  // reasoning = 思考卡正文，都是主展示面（见上方设计注释）
  if (s.toolCalls !== undefined) {
    out = {
      ...out,
      toolCalls: s.toolCalls.map((tc) => {
        let next = tc;
        // run_code 程序体（arguments.code）是卡的主展示面——不截；
        // 其余工具参数过长时按 JSON 结构裁值（键全留、长字符串值截到
        // fieldChars）——整串 slice 产出非法 JSON，前端 parseToolArgs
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
            // run_code 结果信封整份保留、只剔 summary.trace（卡内不渲染）——
            // summary 是卡判「已执行完」的骨架（换占位 = 永远转圈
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
  // 行级 content 剥离——带 steps 的终稿行里它与末步 content 是同一份
  // 全文（前端对带 steps 的行按步展开、不读行级 content），summary 档
  // 每次重拉却序列化两遍（125KB 响应里各占 ~58KB）。
  // 末步全文保留（终稿主展示面），行级置空串。全量/lite 档不动（消费方契约）。
  return { ...r, content: '', steps: steps.map((s) => summarizeStep(s)), stepsSummary: true };
}

/** 通道通信账旧形入站行的正文前缀（message 落形：「[入] 昵称: 正文」） */
const LEGACY_INBOUND_PREFIX = /^\[入\] (.+?): ([\s\S]*)$/;

/** 旧形入站发言行 → context 行（与现行 im-inbound context 行同形；payload 降级：
 *  平台名 / 平台消息 id 缺席，openid 缺席——发送者昵称从前缀解析） */
function legacyInboundContextOf(s: SpeechEvent): ContextEvent {
  const m = LEGACY_INBOUND_PREFIX.exec(s.content);
  return {
    kind: 'context', agentId: s.agentId, domain: s.domain,
    source: 'im-inbound',
    content: m !== null ? m[2]! : s.content,
    payload: {
      channel: s.agentId.startsWith('channel:') ? s.agentId.slice('channel:'.length) : '',
      direction: 'in',
      ...(m !== null ? { name: m[1]! } : {}),
      legacy: true,
    },
    messageId: s.messageId,
    timestamp: s.timestamp,
    ...(s.requestId !== undefined ? { requestId: s.requestId } : {}),
    ...(s.seq !== undefined ? { seq: s.seq } : {}),
    ...(s.deliveredAt !== undefined ? { deliveredAt: s.deliveredAt } : {}),
    ...(s.delivered !== undefined ? { delivered: s.delivered } : {}),
    ...(s.attachments !== undefined ? { attachments: s.attachments } : {}),
  };
}

/**
 * 通道通信账行归位：reception/delegations 卷（双端账本的
 * 通道侧）随重定向表并入全域读面后，其发言行按投递标记归位——
 *   · im-outbound（出向回执）：reply / notify 工具事实的通道侧回声——run 轨迹
 *     已承载（工具卡 + 终稿），视图与摘要都不重投（双份且噪音）；
 *   · im-inbound 旧形（message 落形）：读侧归一为 context 行（与现行
 *     im-inbound context 行同形——前端同一张入站卡），见 legacyInboundContextOf。
 * 无通信账行 = 原 fold 直通（零拷贝；factsOf / runs 不动）。
 */
export function foldWithoutChannelEcho(fold: SessionFold): SessionFold {
  if (!fold.speech.some((s) => s.source === 'im-outbound' || s.source === 'im-inbound')) return fold;
  const speech: SpeechEvent[] = [];
  const contexts = [...fold.contexts];
  for (const s of fold.speech) {
    if (s.source === 'im-outbound') continue;
    if (s.source === 'im-inbound') { contexts.push(legacyInboundContextOf(s)); continue; }
    speech.push(s);
  }
  return { ...fold, speech, contexts };
}

/**
 * 视图步投影：foldStepsOf + 显式提交终稿归位。submit 收束
 *（run-end 行带 submission）的末步是纯工具步，终稿正文只在终稿行 content；而视图
 * 消费方按「末步正文 = 终稿」契约只读末步 content（前端按步展开不读行级；summary
 * 档 summaryRow 据此剥行级）——不归位即收束重拉换权威行后终稿丢失。提交正文接在
 * 末步正文之后（旁白保留，不丢字），同文已在末步不重投。只放视图层：LLM 回放以
 * 终稿行为独立消息，归档物化 / 子 Agent 进度 / 压缩 parity 要的是轨迹事实。
 */
export function foldViewStepsOf(f: RunFactsV2, subcalls: JournalToolResult[]): { steps: ProjectedStep[]; partial: boolean } | null {
  const p = foldStepsOf(f, subcalls);
  const submission = f.end?.submission;
  if (p === null || submission === undefined) return p;
  const last = p.steps.at(-1);
  if (last === undefined || last.content === submission.result) return p;
  const content = last.content.trim() === '' ? submission.result : last.content + '\n\n' + submission.result;
  return { ...p, steps: [...p.steps.slice(0, -1), { ...last, content }] };
}

/** run 末事实时刻（非 tool-result 事件 + 聚合步的最大 ts；0 = 无任何 ts 事实）
 *  ——盲区行位次锚与零时刻注入卡的 run 锚同源。 */
function lastEventTsOf(rf: RunFactsV2): number {
  let lastTs = 0;
  for (const ev of rf.events) {
    if (ev.kind === 'tool-call-result') continue;
    if ((ev.timestamp ?? 0) > lastTs) lastTs = ev.timestamp ?? 0;
  }
  if (rf.aggregated !== undefined) for (const s of rf.aggregated) if ((s.ts ?? 0) > lastTs) lastTs = s.ts ?? 0;
  return lastTs;
}

/**
 * 会话登记 agentId（meta/sessions/<uuid>.json——与 ledger service 的重定向会话归属
 * 判据同源）。注入行 agent_id 的末级回落：rf.domain 是存储域名，重定向会话
 *（reception 真身）下不是 agent id——前端 buildTurns 按归属挂轮，域名永远匹配不到
 * 轮主（零步 run 的材料卡无人认领 → 收尾漂挂会话末轮链尾，cr-2221）。
 * 缺席 / 非法 / 无 agentId = undefined（对桶键等无登记形态）。
 */
function sessionAgentOf(dataRoot: string, conversationId: string): string | undefined {
  try {
    const raw = JSON.parse(fs.readFileSync(userMetaFile(dataRoot, conversationId), 'utf-8')) as { agentId?: unknown } | null;
    return raw !== null && typeof raw === 'object' && typeof raw.agentId === 'string' && raw.agentId !== '' ? raw.agentId : undefined;
  } catch {
    return undefined;
  }
}

export function foldViewRecords(fold: SessionFold, dataRoot: string, conversationId: string, opts: FoldViewOptions = {}): ViewRow[] {
  // im 档 = user 账本直读（IM 视图 = user 域投递事实流：出站行 +
  // 入站行；轨迹档 = agent 域）——不走下方全域投影。user 域账本恒持
  // 双向投递行，按域取行即封闭集合。
  if (opts.view === 'im') return foldUserIm(fold);
  // 通道通信账行归位（出向回声剔除 / 旧形入站归一 context）
  fold = foldWithoutChannelEcho(fold);
  // viewer 端点域判定——对桶键 <agent>~<viewer> 中 'user' 端点的域目录
  //（agents/user）是存量镜像域：speech 镜像行进终稿层（正文事实），但 run 事实
  //（journal）是镜像/迁移产物，webui 视图不重投（正主在 agent 域或已过时）。
  const viewerEndpoint = pairIncludes(conversationId, 'user') ? 'user' : null;
  // subcall 档案取值：索引钩子优先（按 run 定位 seek）；回落惰性全读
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
    return foldViewStepsOf(rf, subcallsFor(domain, run));
  };
  // 合并回复计数（run-end 行 inboundRequestIds；仅 N≥2 计：单条 run 不标）
  const mergedCountOf = (run: string): number | undefined => {
    const ids = fold.runs.get(run)?.end?.inboundRequestIds;
    return ids !== undefined && ids.length > 1 ? ids.length : undefined;
  };
  // 非 completed 收束标注——run-end 行 finish 派生到 run 的主投影行（终稿行 /
  // 盲区行）。标注落在读侧投影而非帧处理：收束后视图以账本重拉为准，帧上标的会被重拉
  // 覆盖（刷新即丢）。completed 与在飞 run 不标；标注取词表单源 RUN_FINISH_LABEL。
  const finishMarksOf = (run: string): { finish: RunFinish; finishLabel: string } | undefined => {
    const end = fold.runs.get(run)?.end;
    return end !== undefined && end.finish !== 'completed'
      ? { finish: end.finish, finishLabel: RUN_FINISH_LABEL[end.finish] }
      : undefined;
  };
  const replay = foldUserReplay(fold);
  // 注入卡归口（run 键）
  const injectRowsOf = new Map<string, ViewRow[]>();
  const seenInjectAnchors = new Set<string>();
  const viewerOwnRequestIds = new Set<string>();
  // run 主投影行的排序键（与全序归并 sortKey 同口径 deliveredAt ?? timestamp）：
  // 零时刻注入行（v1→v2 迁移段对无盖戳 journal 行的落值 0）继承它作行时刻——
  // 卡紧贴其 run 主行之前（同键 + 稳定序 = 推入序）。此前以 Date.now() 兜底：
  // 非确定（同账本两次投影值不同）且在全序归并里恒为最大键，迁移段注入卡被排到
  // 整个时间线末尾 = 「固化在底部」根因（cr-2214）。盲区 run（终稿层缺席）回落
  // 末事实时刻，与盲区行同锚；两者皆无 = 0（无时刻行守尾）。
  const runAnchorOf = new Map<string, number>();
  for (const r of replay) {
    if (r.role === 'user' && r.requestId !== undefined) viewerOwnRequestIds.add(r.requestId);
    if (r.run === undefined) continue;
    const key = r.deliveredAt ?? r.timestamp;
    if (key !== undefined && key > 0 && !runAnchorOf.has(r.run)) runAnchorOf.set(r.run, key);
  }
  for (const [run, rf] of fold.runs) {
    if (runAnchorOf.has(run)) continue;
    const lastTs = lastEventTsOf(rf);
    if (lastTs > 0) runAnchorOf.set(run, lastTs);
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
  // 驱动行归口：无 run 键的 context 行，其 requestId 是某 run 的信封 id
  //（run-<requestId>）且该 run 已有事实 = 它是那个 run 的入站指令（归档请求行：
  // 请求行即入站行——archive 行在请求时刻落账，整理轮撞 busy 排队后才消费）。
  // 直落卡按行时刻会落在在途轮步流中间；归口到驱动 run 后前端
  // 按 run 键挂到该轮头——与 foldLlmReplay 驱动行绑定
  // 同构。run 尚无事实（请求行刚落、整理轮未起步）= 保持直落卡（直播期位置即
  // 请求时刻，起跑后刷新归位）——归档请求行例外（cr-2176：整理轮 id 由
  // requestId 派生且必然到来，恒归口）。event 源行是分隔符语义（轮边界），不归口。
  const drivenRunOf = (c: ContextEvent): string | undefined => {
    if (c.run !== undefined || c.source === 'event' || c.source === 'error' || c.requestId === undefined) return undefined;
    const run = 'run-' + c.requestId;
    // 归档整理请求行恒归口（cr-2176 2026-12-29）：整理轮 id 由 requestId 派生
    // 且必然到来——请求行落账到整理轮首行之间 run 尚无事实，此前按直落卡
    //（无 run 键）投影 → 前端在首步前窗口走位置启发，与直播帧（同 run 键挂
    // 占位轮）不同形；恒归口 → 直播 / 刷新双拍同形（前端尾段占位轮承接）。
    if (c.source === ARCHIVE_REVIEW_REQUEST_SOURCE) return run;
    return fold.runs.has(run) ? run : undefined;
  };
  for (const c of fold.contexts) {
    // 非 error 的带 run 键 context 行进 run 归口；error 走尾段红条，
    // 无 run 键行走尾段直落。数据面透传判据在前端（historyApi 数据面在场）。
    // 无 run 键但命中驱动 run 的行同样归口（见 drivenRunOf）。
    const ownRun = c.run ?? drivenRunOf(c);
    if (c.source === 'error' || ownRun === undefined) continue;
    projectInject(ownRun, {
      role: 'context',
      content: c.content,
      ...(c.label !== undefined ? { label: c.label } : c.source !== 'inject' && c.source !== 'event' ? { label: c.source } : {}),
      ...(c.payload !== undefined ? { payload: c.payload } : {}),
      // 附件随注入卡透传（read_image 图片注入——前端注入卡直接渲染图片）
      ...(c.attachments !== undefined ? { attachments: c.attachments } : {}),
      bytes: Buffer.byteLength(c.content), // bytes 投影派生：UTF-8 字节数（cr-2189，与直播帧同口径——前端兜底链 parity 前提）
      source: c.injectSource ?? (c.source !== 'event' && c.source !== 'inject' ? c.source : 'inject'),
      message_id: c.messageId,
      timestamp: c.timestamp,
      agent_id: c.agentId,
      run: ownRun,
      ...(c.requestId !== undefined ? { requestId: c.requestId } : {}),
      ...(c.seq !== undefined ? { seq: c.seq } : {}),
    });
  }
  // run → 账本行归属（盲区行 / 注入行 agent_id 正源——镜像域与重定向域 run 事实的
  // domain 是目录名不是发言者；同 run 的账本 speech 行 agentId 才是真实归属）
  const speechAgentOfRun = new Map<string, string>();
  for (const s of fold.speech) {
    const r0 = s.run ?? s.sourceRun;
    if (r0 !== undefined && !speechAgentOfRun.has(r0) && s.agentId !== viewerEndpoint) speechAgentOfRun.set(r0, s.agentId);
  }
  // 会话登记归属：零步 run（无发言行）的注入行回落到此，再回落域名
  const sessionAgent = sessionAgentOf(dataRoot, conversationId);
  for (const rf of fold.runs.values()) {
    for (const ev of rf.events) {
      if (ev.kind !== 'inject') continue;
      projectInject(ev.run, {
        role: 'context',
        content: ev.content,
        ...(ev.label !== undefined ? { label: ev.label } : {}),
        ...(ev.payload !== undefined ? { payload: ev.payload } : {}),
        ...(ev.attachments !== undefined ? { attachments: ev.attachments } : {}),
        bytes: Buffer.byteLength(ev.content), // bytes 投影派生（UTF-8 字节数，cr-2189）
        source: ev.injectSource ?? 'inject',
        // 事件成因词透传（刷新路径事件行判定 + 卡图标，与直播帧同形）
        ...(ev.origin !== undefined ? { origin: ev.origin } : {}),
        message_id: ev.injectionId ?? 'jinj-' + ev.run + '-' + (ev.seq ?? 0),
        // 无时刻事实的注入行（v1→v2 迁移边对无盖戳 journal 行的落值 0）继承
        // run 主行排序键（见 runAnchorOf）——挂其 run 首位；run 无锚落 0 守尾
        timestamp: ev.timestamp || runAnchorOf.get(ev.run) || 0,
        // 归属 = 同 run 发言行的真实 agentId → 会话登记 agentId → 存储域名
        //（与盲区行同口径；重定向域的域名不是 agent id，前端归属匹配永远落空）
        agent_id: speechAgentOfRun.get(ev.run) ?? sessionAgent ?? rf.domain,
        run: ev.run,
        ...(ev.requestId !== undefined ? { requestId: ev.requestId } : {}),
        ...(ev.seq !== undefined ? { seq: ev.seq } : {}),
      });
    }
  }
  // 终稿层主投影
  const all: ViewRow[] = [];
  const viewerRuns = new Set<string>();
  for (const r of replay) {
    const projected = r.role === 'peer' && r.run !== undefined ? stepsFor(r.agentId, r.run) : null;
    const finishMarks = r.run !== undefined ? finishMarksOf(r.run) : undefined;
    if (r.run !== undefined) {
      viewerRuns.add(r.run);
      all.push(...(injectRowsOf.get(r.run) ?? []));
    }
    all.push({
      role: r.role === 'peer' ? 'assistant' : 'user',
      agent_id: r.role === 'peer' ? r.agentId : undefined,
      content: r.content,
      timestamp: r.timestamp,
      // 发言行 message_id 升格携带——anchor 锚目标（注入卡挂靠）
      ...(r.messageId ? { message_id: r.messageId } : {}),
      // requestId 透传（回执转发判据——im 档剔 subagent-done-reply 副本）
      ...(r.requestId !== undefined ? { requestId: r.requestId } : {}),
      ...(r.run !== undefined ? { run: r.run } : {}),
      // 轮身份键——peer 行 = run（无 run 回落 message_id）；user 行 =
      // message_id（用户轮独立成轮；老形态 run 键覆盖对话边界的场景 run 优先）
      ...(r.run ?? r.messageId ? { turnId: r.run ?? r.messageId } : {}),
      ...(r.runMs !== undefined ? { runMs: r.runMs } : {}),
      // 合并回复计数——run-end 行 inboundRequestIds 读侧投影到终稿行；
      // 前端链栏标注（排队行按 sentAt 落在轮前，因果视觉关系由此补回）
      ...(r.run !== undefined && mergedCountOf(r.run) !== undefined ? { mergedCount: mergedCountOf(r.run) } : {}),
      // 非正常收束标注（max-steps / veto / error / interrupted）
      ...(finishMarks ?? {}),
      ...(r.seq !== undefined ? { seq: r.seq } : {}),
      // 送达时刻透传（排序键；排队行的发言时刻早于落账时刻）
      ...(r.deliveredAt !== undefined ? { deliveredAt: r.deliveredAt } : {}),
      // 投递标记透传（落盘词——im 档白名单判据）
      ...(r.delivered !== undefined ? { delivered: r.delivered } : {}),
      // 发言行结构化载荷透传（ask 作答用户行——前端 QA 气泡数据面；存量行缺席）
      ...(r.payload !== undefined ? { payload: r.payload } : {}),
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
      all.push({ role: 'assistant', agent_id: run0.agentId, content: '', run: run0.runId, steps: [s], partial: true, turnId: run0.runId, ...(typeof s.ts === 'number' && s.ts > 0 ? { timestamp: s.ts } : {}) });
    }
  }
  // 盲区投影 + 配平（未闭合 run 投 partial——不回写）
  const runningIds = new Set(runningHere.map((r) => r.runId));
  // 盲区投出的 run 登记——尾段 consumedRuns 据此跳过（否则盲区段
  // 与尾段各投一次注入卡 = 同一卡双份，ViewRow 里出现两条同 message_id 行）
  const blindspotRuns = new Set<string>();
  for (const [run, rf] of fold.runs) {
    const hasFacts = rf.events.length > 0 || rf.aggregated !== undefined;
    if (!hasFacts || viewerRuns.has(run) || runningIds.has(run)) continue;
    // 盲区行归属 = 同 run 账本行的真实 agentId（优先）——镜像域
    //（agents/user）journal 的 run 事实以 rf.domain='user' 投出 assistant 行时
    // 前端按 viewer 渲染成 user 气泡（串台）。账本 speech 行的 agentId 是
    // 发言归属正源；缺席回落 rf.domain。
    // migrated 伪 run（无任何账本行锚 + 住 viewer 端点域）不投——迁移工具把
    // 历史消息造成的伪 run，正文已由真实消息行承载，重投即串台。
    if (viewerEndpoint !== null && rf.domain === viewerEndpoint && !speechAgentOfRun.has(run)) continue;
    const ledgerOwner = speechAgentOfRun.get(run) ?? rf.domain;
    const p = foldViewStepsOf(rf, subcallsFor(rf.domain, run));
    if (p === null) continue;
    // 末事实 ts（foldLlmReplay 孤儿 slot 同源）——时间全序位次锚
    const lastTs = lastEventTsOf(rf);
    // 已收束但无任何 ts 事实的孤儿 run 不投（foldLlmReplay 孤儿
    // slot 同判据「无 ts 事实——无锚不插」）——迁移 journal 的存量步无 ts 字段，
    // 盲区投出后排序守尾 + 无锚不去重，与真实终稿（另一 run 键承载同内容）双投，
    // 且 toHistoryMessages 缺 ts 继承后继=恒在会话末（live「agent 侧幻影」形态）。
    // 正主内容由带锚终稿行承载。在途 run（无 end）不受此限——活投影语义优先。
    if (lastTs <= 0 && rf.end !== undefined) continue;
    all.push(...(injectRowsOf.get(run) ?? []));
    blindspotRuns.add(run); // 注入卡已被本段消费——尾段不得重投
    all.push({
      role: 'assistant',
      agent_id: ledgerOwner,
      content: '',
      run,
      // 盲区行轮身份键 = run
      turnId: run,
      steps: p.steps,
      ...(p.partial ? { partial: true } : {}),
      ...(lastTs > 0 ? { timestamp: lastTs } : {}),
      ...(finishMarksOf(run) ?? {}), // 终稿行缺席（空正文）时标注随盲区行
    });
  }
  // 尾段行族（时间全序契约）：error 红条 / 直落 context / 机制
  // event 分隔符并入主时间线 slot 归并（ts 主序 + 收集序 tiebreak）——
  // 分页窗口 = 时间窗（web-api slice 不改自动变对）。锚定派生也在全序
  // 时间线上完成（后述）。
  const errRows: ViewRow[] = [];
  for (const c of fold.contexts) {
    if (c.source === 'error') {
      errRows.push({
        role: 'error', agent_id: c.agentId, content: c.content, message_id: c.messageId,
        timestamp: c.timestamp, run: c.run, ...(c.seq !== undefined ? { seq: c.seq } : {}),
        ...(c.deliveredAt !== undefined ? { deliveredAt: c.deliveredAt } : {}),
        // error 红条随终稿同门控打标透传（白名单模式失败须可见）
        ...(c.delivered !== undefined ? { delivered: c.delivered } : {}),
        ...(c.delivery !== undefined ? { delivery: c.delivery } : {}),
        ...(c.origin !== undefined ? { origin: c.origin } : {}),
      });
    }
  }
  const dropRows: ViewRow[] = [];
  for (const c of fold.contexts) {
    if (c.source === 'event' || c.source === 'error' || c.run !== undefined || drivenRunOf(c) !== undefined) continue;
    dropRows.push({
      role: 'context', content: c.content,
      label: c.label ?? c.source, source: c.source,
      // 结构化载荷与附件随直落卡透传（ViewRow 契约本就声明——
      // 入站卡 im-inbound 的发送者面 / 图片附件）
      ...(c.payload !== undefined ? { payload: c.payload } : {}),
      ...(c.attachments !== undefined ? { attachments: c.attachments } : {}),
      message_id: c.messageId, timestamp: c.timestamp,
      ...(c.delivery !== undefined ? { delivery: c.delivery } : {}),
      ...(c.origin !== undefined ? { origin: c.origin } : {}),
      // viewer 域（agents/user）恒值归属归一为无归属——v1 存量
      // 直落行的 agent_id='user' 是落账恒值不承载归属语义（前端若当真实
      // 归属参与挂轮判定会串台）。落盘不动，读侧归一。
      ...(c.domain === 'user' ? {} : { agent_id: c.agentId }),
      bytes: Buffer.byteLength(c.content), // bytes 投影派生（UTF-8 字节数，cr-2189）
      ...(c.seq !== undefined ? { seq: c.seq } : {}),
      ...(c.deliveredAt !== undefined ? { deliveredAt: c.deliveredAt } : {}),
    });
  }
  // 机制通知行：event 分隔符——现行 context+event 行，统一走 contexts 直投
  //（旧 speech 落形已由 normalize-restarted-rows.mjs 归一）。
  const eventRows: ViewRow[] = [];
  for (const c of fold.contexts) {
    if (c.source === 'event' && c.run === undefined) {
      eventRows.push({
        role: 'event', agent_id: c.agentId, content: c.content, message_id: c.messageId,
        timestamp: c.timestamp, ...(c.requestId !== undefined ? { requestId: c.requestId } : {}),
        ...(c.seq !== undefined ? { seq: c.seq } : {}),
        ...(c.deliveredAt !== undefined ? { deliveredAt: c.deliveredAt } : {}),
        // delivery/origin 透传——前端渲染归位判据（silent 便签成卡）+ 卡语义
        ...(c.delivery !== undefined ? { delivery: c.delivery } : {}),
        ...(c.origin !== undefined ? { origin: c.origin } : {}),
        // 带展示数据面的事件行（ask 作答回投）——ViewRow.source = 卡片注册键
        //（injectSource；缺席 = 'event' 机制词）+ label / payload 随行：前端走注入卡
        // 通道并按 interactionId 并回原提问卡，不把给模型看的正文当分隔行直出
        source: c.injectSource ?? 'event',
        ...(c.label !== undefined ? { label: c.label } : {}),
        ...(c.payload !== undefined ? { payload: c.payload } : {}),
      });
    }
  }
  const tailContextRows: ViewRow[] = [];
  // run 归口注入卡残留回落——带 run 键的 context 行进归口桶后，只在
  // 「该 run 的主投影行」出现时随行投出；run 有 run-end 却无终稿行（机制 run /
  // 死窗口）时桶内容永不可见（memory-delta 等注入卡整类缺席的根因）。
  // 已消费 run = 终稿层 run ∪ 活投影 run ∪ 盲区投出的 run；其余桶按直落卡投出。
  const consumedRuns = new Set<string>(viewerRuns);
  for (const r of runningHere) consumedRuns.add(r.runId);
  for (const run of blindspotRuns) consumedRuns.add(run); // 盲区投出的 run
  for (const [run, rf] of fold.runs) {
    const hasFacts = rf.events.length > 0 || rf.aggregated !== undefined;
    if (hasFacts && viewerEndpoint !== null && rf.domain === viewerEndpoint && !speechAgentOfRun.has(run)) consumedRuns.add(run);
  }
  for (const [run, rows] of injectRowsOf) {
    if (consumedRuns.has(run)) continue;
    for (const row of rows) tailContextRows.push(row);
  }
  // —— 全序归并（稳定语义——输入序 tiebreak）——
  // 主投影（终稿层 + run 归口注入 + 活投影 + 盲区）与尾段三族一体按
  // 排序键（送达时刻 deliveredAt ?? 发言时刻）稳定排序：同刻保持输入
  // 序（主投影行先于尾段行）。无时刻行（极端存量）守尾不参与乱序。
  // 只按 timestamp 排会出错：排队信（run 在途时发出、消费点落账）的发言
  // 时刻早于落账时刻，会被抬到在途 run 的终稿之前——展示序 ≠ 落账序。
  // 无时刻行守尾：裸行经归一化边界归 0（msOf）——0/缺席同 NaN（守尾不参与乱序）
  const sortKey = (r: ViewRow): number => {
    const t = r.deliveredAt ?? r.timestamp;
    return t !== undefined && t > 0 ? t : Number.MAX_SAFE_INTEGER;
  };
  const merged = [...all, ...errRows, ...dropRows, ...eventRows, ...tailContextRows]
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const ka = sortKey(a.r);
      const kb = sortKey(b.r);
      return ka !== kb ? (ka < kb ? -1 : 1) : a.i - b.i;
    })
    .map((e) => e.r);
  // —— anchor 派生（无 run 锚直落卡的时间线锚定——投影层全会话
  // 视野完成，前端不做窗口局部猜测）——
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
    // silent 便签（事件行 delivery:'silent'——不开 run，关于刚收束/在途
    // run 的便签）同直落卡参与锚定
    if ((r.role === 'context' || (r.role === 'event' && r.delivery === 'silent')) && r.run === undefined && next !== undefined) r.anchor = next;
  }
  // 前向回落：尾部直落卡（其后无任何 agent 发言行）锚向前向最近 agent 行
  let prev: string | undefined;
  for (let i = 0; i < merged.length; i++) {
    const r = merged[i];
    if (r.role === 'assistant' && r.message_id) {
      prev = r.message_id;
      continue;
    }
    if ((r.role === 'context' || (r.role === 'event' && r.delivery === 'silent')) && r.run === undefined && r.anchor === undefined && prev !== undefined) r.anchor = prev;
  }
  if (opts.steps === 'summary') return merged.map(summaryRow);
  return opts.view === 'lite' ? merged.map(liteRow) : merged;
}

// —— 投影档 'im'（user 账本直读）：投递事实流 ——
/** IM 视图消费面 = user 域账本的发言行（出站行 agent_id='user' / 入站行
 *  agent_id=sender——投递统一契约恒持双向行；群成员发言与终稿亦经
 *  user 桩落同域）。按域取行即封闭集合——机制信（context/
 *  event 形）与轨迹族（journal 步/注入卡）天然不在 user 域发言行里。
 *  run/runMs/turnId 键保留——分页与键控复用同一行族（双视图切换不改
 *  行身份；run 键 = 成员轨迹下钻锚）。payload 透传：ask 作答出站行的问答
 *  Q/A——前端 UserMessage 据此切 QA 气泡（cr-2194：cr-1737 打通了写侧与
 *  前端转换层，漏了本投影这一跳——白名单透传链少一跳即断）。 */
export function foldUserIm(fold: SessionFold): ViewRow[] {
  return fold.speech.flatMap((s) => {
    if (s.domain !== 'user') return [];
    const run = s.run ?? s.sourceRun;
    return [{
      role: s.agentId === 'user' ? 'user' : 'assistant',
      content: s.content,
      ...(s.agentId !== 'user' ? { agent_id: s.agentId } : {}),
      message_id: s.messageId,
      timestamp: s.timestamp,
      ...(s.requestId !== undefined ? { requestId: s.requestId } : {}),
      ...(run !== undefined ? { run } : {}),
      ...(s.runMs !== undefined ? { runMs: s.runMs } : {}),
      ...(s.seq !== undefined ? { seq: s.seq } : {}),
      ...(s.deliveredAt !== undefined ? { deliveredAt: s.deliveredAt } : {}),
      ...(s.delivered !== undefined ? { delivered: s.delivered } : {}),
      ...(s.attachments !== undefined ? { attachments: s.attachments } : {}),
      ...(s.payload !== undefined ? { payload: s.payload } : {}),
      turnId: run ?? s.messageId,
    }];
  });
}

// —— 投影三：LLM 回放（historyMessagesFor 语义——轨迹展开 + injected 判重） ——

/**
 * LLM 回放投影（viewer = 本壳 agent）：时间线 = speech ∪ 机制通知
 *（context+event 行）按 ts 归并；带 run 键的终稿行前置该 run 轨迹
 *（协议对，含末步与终稿同文让位）；注入 requestId 判重防双喂。
 * summary 头由调用方置首（summaryTextOf 取源）。
 */
export interface FoldLlmOptions {
  /** 活动 run 排除：driveRun 传当前 runId——防轮间重派生把
   *  在途 run 自己的轨迹喂回自己（双喂）；续跑（resume）前缀与回放各管
   *  一半（回放管其他 run 的一切事实，resume 管本 run 前缀），无交集。 */
  excludeRun?: string;
  /** 声明查值（注册制）：source/injectSource 词 → 注册档；
   *  缺省（未注册/未传）= wrapper（非 speech 事实行默认档） */
  replayOf?: (word: string) => ReplayKind | undefined;
  /** 说话人标注：非 viewer 发言行 → 标注前缀；undefined = 不标注
   *  （1v1 / 非群会话——「对面说的话」在 user 位本就无歧义）。群成员流里
   *  user 位对应多个说话人（成员广播 + 用户），合并消费后 k 条匿名轮易
   *  张冠李戴——调用方按会话语义决定（fold 不认识群）。只标 speech 行：
   *  inject 行（steer 落账）与 live 注入须同字节，不在回放侧单边改写。 */
  speakerOf?: (agentId: string) => string | undefined;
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
  // 压缩三态 + V3 摘要头单源：archive-summary 行在场（未 shadow）时摘要即行
  // ——V3 行正文以 context 行进时间线（wrapper 包裹），天然落新代头部，
  // system 头不另发（防与 v2 存量摘要双计）；无行才回落 v2 事件摘要头；
  // v1 无压缩 → 调用方概要兼容窗。
  void foldDigestOf;
  // 注册制分档：声明词按注册档（original 原文/none 跳过），缺省 wrapper
  const kindOf = (word: string | undefined): ReplayKind =>
    (word !== undefined && REPLAY_BUILTIN_NONE.has(word)) ? 'none' : (word !== undefined ? opts.replayOf?.(word) : undefined) ?? 'wrapper';

  // 时间线（文件序 ≈ 时间序；稳定归并——speech 先于同刻 context）。
  // error 行进时间线（进入过 run 的失败事实必须回放——user
  // 语义位 + wrapper 包裹）；孤儿 run（有步/注入事实、无 run-end、无终稿
  // 行锚——settle 前崩溃）轨迹按末事实 ts 插入时间线。有 run-end 无终稿
  // 行 = 机制 run（归档整理三不）仍排除；活动 run 由 excludeRun 排除。
  // at = 排序键（orderKeyOf——送达时刻 deliveredAt ?? 发言时刻）；ts
  // 保留发言时刻（压缩边界时刻维判据沿用）。
  type Slot = { at: number; ord: number; speech?: SpeechEvent; notice?: ContextEvent; orphan?: string; orphanSeq?: number; lead?: boolean };
  // 轮位锚：run → 其轨迹在时间线上的发出位——有终稿行的 run 锚在
  // 首条带 run 键的 speech 槽（轨迹随该槽发出，下方 traced 判重）；孤儿 run 锚在
  // 末事实 ts。turnEnds = 这些槽的排序键集（驱动行压埋判定面，见下方 context 循环）。
  const anchored = new Set<string>();
  const turnAt = new Map<string, number>();
  const turnEnds: number[] = [];
  for (const s of fold.speech) {
    const r0 = s.run ?? s.sourceRun;
    if (r0 === undefined || r0 === '') continue;
    anchored.add(r0);
    const at = orderKeyOf(s);
    turnEnds.push(at);
    const prev = turnAt.get(r0);
    if (prev === undefined || at < prev) turnAt.set(r0, at);
  }
  const orphanSeqOf = new Map<string, number>();
  for (const [run, rf] of fold.runs) {
    if (anchored.has(run) || run === opts.excludeRun || rf.end !== undefined) continue;
    const hasFacts = rf.events.some((ev) => ev.kind !== 'tool-call-result') || rf.aggregated !== undefined;
    if (!hasFacts) continue;
    let lastTs = 0;
    let lastSeq: number | undefined;
    for (const ev of rf.events) {
      if (ev.kind === 'tool-call-result') continue;
      if ((ev.timestamp ?? 0) > lastTs) lastTs = ev.timestamp ?? 0;
      if (ev.seq !== undefined && ev.seq > (lastSeq ?? 0)) lastSeq = ev.seq;
    }
    if (lastTs <= 0) continue; // 无 ts 事实（极端存量）——无锚不插
    turnAt.set(run, lastTs);
    turnEnds.push(lastTs);
    if (lastSeq !== undefined) orphanSeqOf.set(run, lastSeq);
  }
  const timeline: Slot[] = [];
  let ord = 0;
  for (const s of fold.speech) timeline.push({ at: orderKeyOf(s), ord: ord++, speech: s });
  // 全量准入：一切 context 行进时间线（词 → 回放档由声明分派：
  // none 跳过、original 裸文、缺省 wrapper）——拆掉「非 event 词天生 once」
  // 的结构坑；v1 存量 skill/memory/durable context 行随之跨 run 回放
  //（原则 1：进入过 run 的事实必须回放）。context/inject 零双写，无重复。
  for (const c of fold.contexts) {
    if (c.content.trim() === '') continue;
    // 驱动行绑定：context 行的 requestId 是某 run 的信封 id
    //（run-<requestId>）= 该行是那个 run 的入站指令，回放位不得被**请求时刻
    // 仍在途的其他 run 轨迹**压住——在途 run 的轨迹锚在其终稿行（晚于本行
    // 落账），按行自身时刻排会把指令排进那段轨迹之前：整理轮消费时模型把
    // 上一终稿当对话末尾、看不见当前指令（归档请求行落在 restart_shell
    // 续跑轮步流中间 → 不调 session_digest、空转收束、无总结压缩）。
    //   · 活动 run（excludeRun）= 时间线末（当前轮入站——行已落、run 事实尚未
    //     起步，不能依赖 fold.runs 在场）；
    //   · 已收束且自身位与轮位锚之间夹着别的轮末位 → 提到自身轮位锚之前
    //     （紧邻轨迹）；否则保持行自身排序键（直达形态零漂移——与 live 数组
    //     同序，KV 前缀不动）。
    const driven = c.requestId !== undefined ? 'run-' + c.requestId : undefined;
    let boundAt: number | undefined;
    if (driven !== undefined) {
      if (driven === opts.excludeRun) boundAt = Number.MAX_SAFE_INTEGER;
      else {
        const anchorAt = turnAt.get(driven);
        const ownAt = orderKeyOf(c);
        if (anchorAt !== undefined && ownAt < anchorAt && turnEnds.some((t) => t > ownAt && t < anchorAt)) boundAt = anchorAt;
      }
    }
    timeline.push({ at: boundAt ?? orderKeyOf(c), ord: ord++, notice: c, ...(boundAt !== undefined ? { lead: true } : {}) });
  }
  for (const [run, at] of turnAt) {
    if (anchored.has(run)) continue; // 有终稿行锚——轨迹随终稿 speech 槽发出
    timeline.push({ at, ord: ord++, orphan: run, ...(orphanSeqOf.has(run) ? { orphanSeq: orphanSeqOf.get(run) } : {}) });
  }
  // 按排序键排（送达时刻优先——只按发言时刻排队信会被抬到在途 run
  // 终稿之前）；绑定行（lead）排在其 run 的轮位槽之前（轨迹随该槽发出）
  timeline.sort((a, b) => a.at - b.at || Number(b.lead === true) - Number(a.lead === true) || a.ord - b.ord);
  // 压缩边界过滤（多轮叠加 + 三级裁决谓词 rowShadowedBy）：
  // 双维 (seq, endTs)——位置维精确（v2 行恒带 seq），时刻维兜
  // 物理/事件后落账行；v1 无 seq 行的第三级文件位置维
  // 由索引批消费（此处保守放行——与既有口径等价）。
  // 整理轮残留随本代压缩出清——整理指令行与整理轮自身的轨迹/终稿
  // 排在保留尾部、seq 大于边界，不处理则压缩后仍占活跃上下文：
  //   · 请求行（notice）：带 residue 标记，谓词内按时刻判；例外 = 活动 run
  //     自己的入站指令（超窗兜底后整理轮仍在途时，指令就是本轮任务——与
  //     驱动行绑定的 excludeRun 同口径）；
  //   · 整理轮 run（轨迹 / 终稿 / 孤儿槽）：整轮判（archiveReviewRunShadowed）
  //     ——不看行自身时刻，压缩收束后落账的后半也不留在下一代。
  const reviewRunShadowed = (s: Slot): boolean => {
    const run = s.orphan ?? s.speech?.run ?? s.speech?.sourceRun;
    if (run === undefined || run === opts.excludeRun || !isArchiveReviewResidue({ run })) return false;
    const rf = fold.runs.get(run);
    // run 事实缺席（仅终稿行、步事件已随归档段搬走）→ 以终稿行时刻判
    return rf === undefined
      ? s.speech !== undefined && fold.compactions.some((b) => b.endTs > 0 && s.speech!.timestamp <= b.endTs)
      : archiveReviewRunShadowed(rf, fold.compactions);
  };
  const bounded = fold.compactions.length > 0
    ? timeline.filter((s) => {
        if (reviewRunShadowed(s)) return false;
        const seq = s.speech?.seq ?? s.notice?.seq ?? s.orphanSeq;
        const rowTs = s.speech?.timestamp ?? s.notice?.timestamp;
        const residue = s.notice !== undefined
          && !(s.notice.requestId !== undefined && 'run-' + s.notice.requestId === opts.excludeRun)
          && isArchiveReviewResidue({ source: s.notice.source, run: s.notice.run });
        return !fold.compactions.some((b) => rowShadowedBy(
          { ...(seq !== undefined ? { seq } : {}), ...(rowTs !== undefined ? { timestamp: rowTs } : {}), residue },
          b,
        ));
      })
    : timeline;
  const subcallsFor = (domain: string, run: string): JournalToolResult[] =>
    subcallsOf?.(domain, run) ?? foldSubcallArchive(fold, dataRoot, conversationId, domain);
  for (const slot of bounded) {
    if (slot.notice !== undefined) {
      // context 行按 user 回放（事件通知/错误/注入材料全量准入）；
      // 声明词按注册档（none = 不进回放），缺省 wrapper。
      // 用户参与注入（delivered——steer 插话/ask 作答）原文回放
      //（注入行是该消息唯一落账时，wrapper 包壳 = 模型失明用户发言原文）
      if (kindOf(slot.notice.source) === 'none') continue;
      const userSaid = slot.notice.delivered === true;
      out.push({
        role: 'user',
        content: wrapForReplay(slot.notice.content, userSaid ? 'original' : kindOf(slot.notice.source)),
        // context 行附件旁路（事件信封的入站附件——inbound 图片多模态）
        ...(slot.notice.attachments !== undefined ? { attachments: slot.notice.attachments } : {}),
      });
      continue;
    }
    if (slot.orphan !== undefined) {
      // 孤儿 run 轨迹：无终稿行锚也回放（once 绝不允许）；无终稿
      // 行 = 无末步去重对象，全量直发
      const rf = fold.runs.get(slot.orphan);
      if (rf !== undefined) out.push(...trajectoryOfFacts(rf, slot.orphan, subcallsFor, undefined, fold.compactions));
      continue;
    }
    const r = slot.speech!;
    const run = r.run ?? r.sourceRun;
    // 末步让位时其 reasoning 随终稿行走（让位 = 终稿行替代末步，不是丢末步）
    let finalReasoning: string | undefined;
    if (run !== undefined && run !== '' && !traced.has(run)) {
      traced.add(run);
      const rf = fold.runs.get(run);
      if (rf !== undefined) {
        const traj = trajectoryOfFacts(rf, run, subcallsFor, opts.replayOf, fold.compactions);
        // 末步去重（v1 trajFromRows 消费点同款）：自然收束 run 的末步 content
        // 即终稿——轨迹末条无工具 assistant 与终稿行同文时让位给终稿行
        const last = traj.at(-1);
        if (r.content.trim() !== '' && last !== undefined && last.role === 'assistant'
          && !Array.isArray((last as { tool_calls?: unknown }).tool_calls) && last.content === r.content) {
          finalReasoning = (last as { reasoning?: string }).reasoning;
          traj.pop();
        }
        out.push(...traj);
      }
    }
    if (r.content.trim() !== '') {
      // 入站发言行的附件旁路随回放还原（仅 user 位——provider 物化
      // 只认 user 消息；assistant 行恒无附件）
      const toUser = r.agentId !== viewer;
      // 说话人标注（群成员流——user 位多说话人可辨）
      const speaker = toUser ? opts.speakerOf?.(r.agentId) : undefined;
      out.push({
        role: toUser ? 'user' : 'assistant',
        content: speaker !== undefined && speaker !== '' ? speaker + r.content : r.content,
        ...(toUser && r.attachments !== undefined ? { attachments: r.attachments } : {}),
        // 终稿行替代让位末步时带其 reasoning（user 位不带——user 消息无思考槽）
        ...(!toUser && finalReasoning !== undefined ? { reasoning: finalReasoning } : {}),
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
  // 压缩代边界——跨边界 run 按步级出清（整步在边界内才丢，不拆 tool 对）；inject 按 seq
  boundaries?: CompactionFacts[],
): LlmMessage[] {
  // 注册制分档（trajectory 内 inject 同口径；缺省 wrapper）
  const kindOfT = (word: string | undefined): ReplayKind =>
    (word !== undefined && REPLAY_BUILTIN_NONE.has(word)) ? 'none' : (word !== undefined ? replayOf?.(word) : undefined) ?? 'wrapper';
  const steps0 = foldStepsOf(rf, subcallsFor(rf.domain, run))?.steps ?? [];
  // 未收束 run（孤儿）读方配平：无结果调用合成「结果未知/未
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
  // 跨压缩代 run 的步级出清：整步落在同一边界内才丢（不拆 tool 对——stepShadowMapOf）；
  // inject 行按自身 seq/时刻判（与 notice 槽同谓词）。整 run 在边界前的已由槽位过滤整轮出清，
  // 此处只处理边界落在 run 中段的形态（自主压缩 / 长 run 跨 keep 窗口）。
  const shadowOfStep = boundaries !== undefined && boundaries.length > 0 ? stepShadowMapOf(rf, boundaries) : undefined;
  const injectShadowed = (ev: InjectEvent): boolean => boundaries !== undefined && shadowedByAny(
    { ...(ev.seq !== undefined ? { seq: ev.seq } : {}), ...(ev.timestamp !== undefined ? { timestamp: ev.timestamp } : {}) },
    boundaries,
  );
  const slots: Array<{ kind: 'step'; step: number } | { kind: 'inject'; content: string; injectSource?: string; delivered?: boolean | 'final'; attachments?: LedgerAttachment[] }> = [];
  for (const ev of rf.events) {
    if (ev.kind === 'inject') {
      if (injectShadowed(ev)) continue;
      slots.push({ kind: 'inject', content: ev.content, ...(ev.injectSource !== undefined ? { injectSource: ev.injectSource } : {}), ...(ev.delivered !== undefined ? { delivered: ev.delivered } : {}), ...(ev.attachments !== undefined ? { attachments: ev.attachments } : {}) });
      continue;
    }
    if (ev.kind === 'tool-call-result') continue;
    if (!seenStep.has(ev.step)) { seenStep.add(ev.step); stepOrder.push(ev.step); slots.push({ kind: 'step', step: ev.step }); }
  }
  const byStep = new Map<number, ProjectedStep>();
  stepOrder.forEach((s, i) => byStep.set(s, steps[i]!));
  let covered = 0;
  for (const slot of slots) {
    if (slot.kind === 'inject') {
      if (kindOfT(slot.injectSource) === 'none') continue;
      // 用户参与注入（delivered——steer 插话/ask 作答）原文回放
      const userSaid = slot.delivered === true;
      out.push({
        role: 'user',
        content: wrapForReplay(slot.content, userSaid ? 'original' : kindOfT(slot.injectSource)),
        ...(slot.attachments !== undefined ? { attachments: slot.attachments } : {}),
      });
      continue;
    }
    // 步槽位仍占序（byStep 对齐），整步在边界内 → 不发
    if (shadowOfStep?.get(slot.step) === true) { covered++; continue; }
    pushStep(out, byStep.get(slot.step));
    covered++;
  }
  // 聚合轨迹兜底（v1 settle 后 journal 已清——事件流无步插槽，steps 全量直发）
  for (; covered < steps.length; covered++) pushStep(out, steps[covered]);
  return out;
}

/**
 * 步 → assistant 消息 + 配对 tool 行（与 agent-loop live assistantOf 同形）。
 * reasoning 中立键随 assistant 消息回放——GLM chat template 对无
 * reasoning 的历史 assistant 恒渲染空 <think></think>，空 think 轮累计越多
 * 模型越跳过思考；z.ai 前缀缓存以含 reasoning 的完整序列为键，不带 = 零命中。
 * 家族翻译在 provider 边界（ac-openai-completions normalizeAssistantMessage：
 * GLM/DeepSeek → reasoning_content，其余 strip）。
 */
function pushStep(out: LlmMessage[], s: ProjectedStep | undefined): void {
  if (s === undefined) return;
  const calls = (s.toolCalls ?? []).filter((tc) => tc.subcall !== true && (tc.id || tc.name));
  // 有 reasoning 的步不跳（空 think 步——reasoning 空串——照旧跳）
  if (calls.length === 0 && s.content.trim() === '' && !s.reasoning) return;
  out.push({
    role: 'assistant',
    content: s.content,
    ...(s.reasoning ? { reasoning: s.reasoning } : {}),
    ...(calls.length > 0 ? { tool_calls: calls.map((tc) => ({ id: tc.id, type: 'function' as const, function: { name: tc.name, arguments: tc.arguments } })) } : {}),
  });
  for (const tc of calls) {
    out.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(tc.result ?? { ok: true }) });
  }
}
