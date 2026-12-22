// ============================================================
// view.ts —— 会话读面视图组装（cr-768 读面优化回填）
//
// 归位数据拥有者 ac-ledger（web-api 传输层只透传参数——cr-95 D2
// 「投影归位」同款裁决的 cutover 后重现）：
//   · assembleSessionView：fold 单源 webui 投影的薄包装（cr-974 起——
//     读方配平与 v1/v2 归一化同源；cr-998 起 parity 夹具退役）；
//   · historyView：跨域 stat 复合指纹（fingerprint 短路判据，原
//     2026-09-19 切换重入优化回填）。
// ============================================================

/**
 * 渲染契约数据行(cr-1110 / docs/design/webui/render-contract.md 方案 A):
 * foldViewRecords 输出的类型化形态——盘上事实 + 确定性派生(bytes),
 * **不含渲染裁决**(通道判定在前端注册表 + 兜底链)。ProjectedStep 先例:
 * 字段即契约。
 */
export interface ViewRow {
  /** 行角色(盘上事实投影):user/assistant 发言;context 注入材料;error 错误;event 机制通知 */
  role: 'user' | 'assistant' | 'context' | 'error' | 'event';
  content: string;
  /** 说话人/归属端点 */
  agent_id?: string;
  /** run 关联键(轨迹联查/拆轮锚) */
  run?: string;
  /** run 墙钟耗时(毫秒,终稿行) */
  runMs?: number;
  /** 行级单调序号 */
  seq?: number;
  /** 送达时刻（cr-1588/cr-1591：仅送达点显式携带，缺省缺席——见 LedgerRow.
   *  deliveredAt）。前端展示排序键 = deliveredAt ?? timestamp；timestamp 是
   *  发言时刻（排队信的发送时刻早于落账时刻），两序分歧时以落账序为准——
   *  存量行缺席，前端回落 timestamp */
  deliveredAt?: number;
  /** ReAct 步投影(assistant 终稿行/活投影/盲区行) */
  steps?: import('./records.ts').ProjectedStep[];
  /** steps 为摘要形（cr-1511：steps:'summary' 投影——大字段截断 + 占位；
   *  前端展开链栏时按 run 经 session/steps 拉全量换身）。缺省 = 全量。 */
  stepsSummary?: boolean;
  /** 未收束 run 配平标记(仅读侧投影,不落盘) */
  partial?: boolean;
  /** context 行来源决策词(开放——卡片注册 match 键) */
  source?: string;
  /** context 行 UI 文案(与直播帧同源) */
  label?: string;
  /** 结构化载荷(公共数据面,键域随 source 词开放) */
  payload?: unknown;
  /** 注入体字节数(投影派生 content.length——与直播帧定义恒等) */
  bytes?: number;
  message_id?: string;
  requestId?: string;
  /** 行时刻（epoch ms） */
  timestamp?: number;
  /** 挂靠锚（cr-1132：无 run 锚 context 行携带——时间线上最近后续 agent
   *  发言行 message_id；投影层全会话视野派生，前端据此挂轮不猜） */
  anchor?: string;
  /** 轮身份键（cr-1286 P4-1 投影分组）：run 承载行 = run；用户/发步行 =
   *  自身 message_id；无键机制行（event/error/直落 context）缺席——前端
   *  回落窗口局部启发。词汇增量，读侧派生，不落盘。 */
  turnId?: string;
  /** 投递标记（cr-1332 落盘词）：入站/出站行 = true、终稿行 = 'final'
   *  （独特值——前端徽标观察面）。cr-1547 起 im 档不再以此为判据（IM =
   *  user 域行集），仅前端 'final' 徽标消费。 */
  delivered?: boolean | 'final';
  /** 多模态附件引用（cr-1278 发言行旁挂）：im 档 user 域发言行透传
   *  （群图刷新后 chips 恢复）；chat 档主投影不带。注入卡行（context）
   *  随附件透传（cr-1581：read_image 图片注入——前端注入卡直接渲染图片）。 */
  attachments?: LedgerAttachment[];
  /** 合并回复计数（cr-1544：run-end 行 inboundRequestIds 长度——cr-1543 合并
   *  消费下一次 run 消费 N 条排队信；仅 N≥2 投影）。读侧派生，不另落盘。 */
  mergedCount?: number;
  /**
   * run 收束词（cr-1618 读侧派生，不落盘）：仅非 completed 的 run 的主投影行携带
   * （终稿行 / 盲区行）——历史视图据此标注「这一轮不是正常收束」。completed 与在飞
   * run 缺席（常态不标）。词表单源 ac-ledger-core RunFinish。
   */
  finish?: import('ac-ledger-core/src/events-core.ts').RunFinish;
  /** 收束词的人读标注（RUN_FINISH_LABEL 单源——前端链栏直出，不自建词表） */
  finishLabel?: string;
  /** 投递方式（cr-1565：事件信封 context/error 行透传——前端渲染归位判据：
   *  分隔行 ⟺ 事件行且 delivery≠silent；旧行缺席 = queue 语义） */
  delivery?: 'steer' | 'queue' | 'silent';
  /** run 成因词（cr-1565：事件信封入站行携带——卡语义图标源；词表 =
   *  ac-agent-loop RunOrigin，开放 string） */
  origin?: string;
}
import * as path from 'node:path';
import { conversationDirs } from './manage.ts';
import { conversationFingerprint } from './fingerprint.ts';
import { foldSession, foldSessionCached, foldUserIm, foldViewRecords } from './fold.ts';
import type { JournalToolResult, LedgerAttachment, ProjectedStep } from './records.ts';
import { readSubcalls } from './reader.ts';
import { sessionDir } from './writer.ts';
import { foldViewStepsOf } from './fold.ts';

/** 活跃 run 聚集行（face-ops collectRunning 形状子集） */
export interface RunningEntry {
  agentId: string;
  conversationId: string;
  runId: string | null;
}

export interface SessionViewOptions {
  /** 视图参数化（cr-973，纯函数零存储差异）：lite = steps 超长字段截断
   *  摘要（移动端瘦身）；plain = DSH 式无气泡视图——无气泡是前端渲染
   *  参数，记录面与 chat 同构（服务端等值透传，不另立投影）。 */
  view?: 'chat' | 'plain' | 'lite' | 'im';
  /** steps 投影档（cr-1511）：'summary' = 大字段截断 + 占位（行带
   *  stepsSummary 标记——前端懒加载判据）；缺省 = 全量。与 view 正交
   *  （lite 是移动端整体瘦身，本档是桌面端懒加载的收起态载荷）。 */
  steps?: 'summary';
  /** 活壳 run 聚集（journal 活投影门控——runId 精确命中才投在途步） */
  running?: RunningEntry[];
  /** subcall 档案定向读钩子（cr-973 索引辅助）：给该域该 run 的
   *  subcalls.jsonl 行（seek 定位）；undefined = 该域档案未索引 → 调用方
   *  回落全文件读。返回数组（可空）= 已索引，直接采用。 */
  subcallsOf?: (domain: string, run: string) => JournalToolResult[] | undefined;
}

/**
 * 会话读面视图组装（session/history 的投影体）。
 * cr-974（cr-972 第二刀）起 = fold 单源的 webui 投影（fold.ts——读方配平
 * 与 v1/v2 归一化同源；cr-998 起 parity 夹具 assembleSessionViewLegacy
 * 退役——v1 存量文件形态由归一化层直接覆盖）。
 */
export function assembleSessionView(
  dataRoot: string,
  conversationId: string,
  opts: SessionViewOptions = {},
): ViewRow[] {
  // cr-1547：im 档 = user 账本直读（不走全域缓存 fold——单域读更窄）
  if (opts.view === 'im') return assembleUserImView(dataRoot, conversationId);
  // cr-1509：fold 走指纹缓存（IO/解析大头一次成型；view 层纯计算逐次重算
  // ——running/subcallsOf 是逐次闭包，不进缓存）
  return foldViewRecords(foldSessionCached(dataRoot, conversationId), dataRoot, conversationId, {
    ...(opts.view !== undefined ? { view: opts.view } : {}),
    ...(opts.steps !== undefined ? { steps: opts.steps } : {}),
    ...(opts.running !== undefined ? { running: opts.running } : {}),
    ...(opts.subcallsOf !== undefined ? { subcallsOf: opts.subcallsOf } : {}),
  });
}

/** IM 档投影（cr-1547）：user 账本直读——双视图的域分工：IM 视图 = user
 *  域账本（投递事实流），轨迹视图 = agent 域（run 轨迹）。只读
 *  agents/user/sessions/<id>/（缺席 = 空视图；conversationDirs 兼做键词法
 *  闸），展示口径并归档段（cr-1512）。群 IM 读面（group/history）与 1v1
 *  im 档（session/history view:'im'）同一原语。 */
export function assembleUserImView(dataRoot: string, conversationId: string): ViewRow[] {
  const userDir = conversationDirs(dataRoot, conversationId, { includeJournalOnly: true })
    .find((dir) => path.basename(path.dirname(path.dirname(dir))) === 'user');
  return foldUserIm(foldSession(dataRoot, conversationId, userDir !== undefined ? [userDir] : [], { includeArchive: true }));
}

/**
 * 某 run 的全量步投影（cr-1511 session/steps 的投影体；异名 runStepsOf——
 * reader.ts 的 v1 stepsOfRun(lines, run) 已占名且经 index 重导出）：直接读 fold 的
 * run 事实（foldSessionCached 同一缓存）→ foldViewStepsOf（foldStepsOf + 显式
 * 提交终稿归位末步 cr-1926；含 subcall 卡注入、已收束合成终态——与视图行同源）。run 不存在 / 无步事实 → null。
 * 不经视图行：同 run 在视图里可分散多行（终稿全量 / 活投影逐步 / 盲区），
 * 按行拼会重复。
 */
export function runStepsOf(
  dataRoot: string,
  conversationId: string,
  run: string,
  subcallsOf?: (domain: string, run: string) => JournalToolResult[] | undefined,
): ProjectedStep[] | null {
  const fold = foldSessionCached(dataRoot, conversationId);
  const rf = fold.runs.get(run);
  if (rf === undefined) return null;
  const subcalls = subcallsOf?.(rf.domain, run) ?? readSubcalls(sessionDir(dataRoot, rf.domain, conversationId));
  return foldViewStepsOf(rf, subcalls)?.steps ?? null;
}

/**
 * 按用户轮分页（cr-1509）：轮 = 一条 user 行 + 其后全部非 user 行（直到下
 * 一条 user 行）。缺省的行级 limit 把「轮」当「行」计——一个 50 步 run 折
 * 叠成 1 行、短回复 1 行，limit=50 的页可能是 1 轮也可能是 30 轮，前端只能
 * 拿回页再数用户行校准 offset（两层猜测）。轮级分页把页大小语义钉在
 * 「N 个用户轮」：turns 缺省 = 不分页；turnOffset 从尾部数（0 = 最近 N 轮）。
 * 会话首行之前无 user 行的前导 agent/context 行归入首轮（无锚头段）。
 */
export interface TurnPage {
  page: ViewRow[];
  totalTurns: number;
  hasMore: boolean;
}

export function pageByTurns(all: ViewRow[], turns: number, turnOffset = 0): TurnPage {
  // 轮起点索引（user 行位；会话开头若无 user 行则 0 为前导段起点）
  const starts: number[] = [];
  if (all.length > 0 && all[0]!.role !== 'user') starts.push(0);
  for (let i = 0; i < all.length; i++) {
    if (all[i]!.role === 'user') starts.push(i);
  }
  const totalTurns = starts.length;
  if (totalTurns === 0) return { page: [], totalTurns: 0, hasMore: false };
  // 尾部第 turnOffset 轮起、取 turns 轮（轮索引从尾部数：end = total - offset）
  const endTurn = Math.max(0, totalTurns - turnOffset);
  const startTurn = Math.max(0, endTurn - turns);
  const startIdx = starts[startTurn]!;
  const endIdx = endTurn < totalTurns ? starts[endTurn]! : all.length;
  return { page: all.slice(startIdx, endIdx), totalTurns, hasMore: startTurn > 0 };
}

/**
 * 会话视图指纹（fingerprint 短路判据；原 2026-09-19 优化回填，cr-768）：
 * 公式单源 fingerprint.ts（cr-1509——与 foldSessionCached 的缓存失效判据
 * 同源；两处各写一份公式即走散风险）。
 */
export interface HistoryViewMeta {
  /** agent 域 id 集（投影派生源——不含 'viewer'） */
  domains: string[];
  fingerprint: string;
}

export function historyView(dataRoot: string, conversationId: string): HistoryViewMeta {
  const domains: string[] = [];
  // domains（派生源参数）只含 agent 域；viewer 域文件仍进指纹（replay 的输入）
  for (const dir of conversationDirs(dataRoot, conversationId, { includeJournalOnly: true })) {
    const domain = path.basename(path.dirname(path.dirname(dir)));
    if (domain !== 'viewer') domains.push(domain);
  }
  return { domains, fingerprint: conversationFingerprint(dataRoot, conversationId) };
}
