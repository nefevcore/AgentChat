// ============================================================
// ac-client-ui-conversation/client/historyApi.ts —— 历史回放族
//（M27.2-2 随 conversation 件迁入：feed-core 的历史数据面）
//
// 自 webui api/runs.ts（toHistoryMessages/parseToolArgs/
// PMediaAttachment/PSessionRecord/fetchPairHistory）与 api/groups.ts
//（fetchGroupHistory/expandGroupRecord）迁入。rpc 契约面注入（包装传 wireRpc 缺省）。
// ============================================================
import type { RpcClientFace } from 'ac-client-runtime';
import { fmtElapsed, type HistoryRow } from './feed.ts';

type Rpc = Pick<RpcClientFace, 'call'>;

// ---- preview 形状（历史回放族） ----

/** 多模态附件引用（与后端 LlmAttachment 同形：image/video/file） */
export interface PMediaAttachment {
  kind: 'image' | 'video' | 'file';
  ref: string;
  mime?: string;
  filename?: string;
  detail?: string;
}

/** 会话历史行（中性格式；session/history RPC 载荷——导出供跨行 type-import，如 SubagentConversationView） */
export interface PSessionRecord {
  role: string;
  content: string;
  message_id: string;
  timestamp: string;
  /** 说话人端点（中性格式归属标记，M21/D13——一切真实发言 role:'agent' 必有） */
  agent_id?: string;
  /** 事件来源标注（role:'event' 行；P3）/ context 行来源决策词（词汇 v2） */
  source?: string;
  /** context 行 UI 文案（词汇 v2；缺省按 source 回落） */
  label?: string;
  /** 思维链全文（agent 回复行；P3——刷新后恢复 thinking 折叠栏） */
  reasoning_content?: string;
  /** ReAct 步记录（agent 回复行；M18 #6——刷新后按步重建工具卡片） */
  steps?: PSessionStep[];
  /** steps 为摘要形（cr-1511：服务端 steps:'summary' 投影——大字段截断 +
   *  占位；展开链栏时按 run 经 session/steps 拉全量换身） */
  stepsSummary?: boolean;
  /** 多模态附件引用（入站消息行；刷新后恢复附件 chips） */
  attachments?: PMediaAttachment[];
  /** 产生该行的 run 键（web-api 联查投影行；cr-699 步级 runId 透传源） */
  run?: string;
  /** run 墙钟耗时（毫秒，cr-772）——历史链栏「用时」段持久锚（存量行缺席） */
  runMs?: number;
  /** 行级单调序号（B1 行级 seq 持久化——writer 跨实例续接后单调；存量行缺席） */
  seq?: number;
  /** 注入体字节数（cr-1109 渲染契约:foldViewRecords 投影派生 content.length——与直播帧 bytes 定义恒等;存量行/发言行缺席） */
  bytes?: number;
  /** 注入结构化载荷（cr-765 #4 问答卡：context 注入行专用——Q/A 数据面；
   *  旧行缺席 → UI 回落纯文本正文） */
  payload?: { questions?: Array<{ question: string; options?: string[]; multi?: boolean }>; answers?: Array<string | string[] | null>; outcome?: 'answered' | 'timeout' };
  /** 挂靠锚（cr-1132：投影层派生——时间线上最近 agent 发言行 message_id） */
  anchor?: string;
  /** 轮身份键（cr-1286 P4-1 投影分组）：run 承载行 = run；用户行 = message_id；机制行缺席 */
  turnId?: string;
  /** 合并回复计数（cr-1544：run-end 行 inboundRequestIds 长度——cr-1543 合并消费
   *  下一次 run 消费 N 条排队信；仅 N≥2 投影）。历史链栏「合并回复 N 条」源。 */
  mergedCount?: number;
  /** 投递标记（cr-1332 白名单词汇）：入站 = true / 终稿 = 'final'（服务端
   *  fold 透传——白名单模式会话的行身份观察面；存量行缺席） */
  delivered?: boolean | 'final';
}

interface PSessionStep {
  content?: string;
  reasoning?: string;
  /**
   * 中止步标记（cr-766）：LLM 流被 abort 时的部分聚合——前端渲染中断态
   *（部分正文照常展示 + 中断标识）；工具卡无结果（调用未执行）。
   */
  aborted?: boolean;
  /**
   * 步身份键（2026-09-24 身份贯通）：= `${runId}:${index}——与直播流式帧
   * meta.stepId 同源。历史行带此键时，前端历史合并按键控对齐（直播行与
   * journal 行同键 = 同一步，不靠内容前缀猜测）；旧行无键回落启发式。
   * cr-772 起随 journal-step 落盘透传（此前落盘面漏传——存量行无键）。
   */
  stepId?: string;
  /** 步完成时刻（epoch ms；落盘步级时序锚——收束行展开时恢复中途插行的渲染序） */
  ts?: number;
  /** 步内相位序（落盘透传）：true = 本步正文先于工具调用——步内卡片渲染序 */
  textBeforeTools?: boolean;
  /** 思考相位时长（毫秒；落盘透传）：历史回放恢复「已思考 · XmYs」耗时 */
  reasoningMs?: number;
  /** 正文相位时长（毫秒，cr-766 落盘透传） */
  textMs?: number;
  /** 本步 API 流时间（毫秒；dispatch 计时）+ 步用量——链头速率（输出口径）
   * 数据源：completion/elapsedMs 成对消费 */
  elapsedMs?: number;
  usage?: { prompt: number; completion: number; total?: number };
  toolCalls?: Array<{
    id: string;
    name: string;
    /** 参数原始 JSON 字符串 */
    arguments: string;
    /** 工具体返回的 ToolResult（对象原样） */
    result: unknown;
    /** run_code 子调用标记（session subcalls 投影注入的条目——平铺卡片缩进样式） */
    subcall?: boolean;
    /** 工具执行耗时（毫秒，cr-766 落盘透传）——历史回放工具卡耗时 */
    durationMs?: number;
  }>;
}

/** pair 历史消息（宽松形态，按 role 渲染；feed.historyRowToChatMessage 消费——cr-1283 并轨单源） */
interface PairHistoryMessage {
  role: string;
  content: string | null;
  agent_id?: string;
  message_id?: string;
  timestamp?: string;
  label?: string;
  reasoning_content?: string;
}

/**
 * SessionRecord[] → src 历史消息行（pair 视角 + WS history.response 共用）。
 * 【M21/D13 中性格式】role:'agent' 行 = 一切真实发言，归属 agent_id（取代
 * name）；'error' 行 = run 错误收束（错误分隔符）。旧 baked 行（user/
 * assistant + name）兼容读取已随 v1 存量迁移退役（cr-1273——服务端
 * ViewRow 投影无 name 键，读取链恒 undefined）。带 steps 的回复行（M18 #6）→
 * 按步重建：每步一个 assistant 气泡（含 thinking/toolCalls）+ 每个工具调用
 * 一个 tool 气泡（与直播/resume 快照同构——工具卡片刷新后不丢）；event 行
 * （P3：timer/机制触发）→ role:'event' 事件分隔符。
 * 【步级时序（2026-09-02 顺序反馈）】收束行把整轮 run 折叠为单行——run
 * 中途的插行（send_agent 投递、机制通知）在磁盘上按事件序与部分行交错，
 * 若整块展开会全部排到插行之后（渲染序 ≠ 落盘序）。steps[].ts 在场时每步
 * 以自身时刻展开，末尾对全列表做**稳定**时间排序：插行回到真实位置；无
 * 步级 ts 的旧行整块按行时刻排序（行为与此前一致）。
 */
export function toHistoryMessages(records: PSessionRecord[], conversationId: string): HistoryRow[] {
  const out: HistoryRow[] = [];
  for (const r of records) {
    // B1 行级 seq 透传（cr-1150 修正可达性）：本记录展开的所有行统一打标。
    // 此前打标语句在末尾 context 分支——agent/user/tool/error 分支各自
    // continue 早退，回复行的 seq 从未到达客户端（水位恒缺、读位只能凭
    // messageId）。存量行无 seq → 不带（前端回落位置锚）。
    const pushRow = (row: HistoryRow): void => {
      out.push(r.seq !== undefined ? { ...row, seq: r.seq } : row);
    };
    if (r.role === 'user') {
      pushRow({ role: 'agent', content: r.content, agent_id: r.agent_id ?? 'user', message_id: r.message_id, timestamp: r.timestamp, ...(r.turnId !== undefined ? { turnId: r.turnId } : {}), ...(r.delivered !== undefined ? { delivered: r.delivered } : {}), ...(r.attachments?.length ? { attachments: r.attachments } : {}) });
      continue;
    }
    if (r.role === 'agent' || r.role === 'assistant') {
      const agentId = r.agent_id ?? conversationId;
      if (r.steps && r.steps.length > 0) {
        // reasoning 单份存储（2026-09-20 终版）读侧：正源 = steps[].reasoning
        // 直读；存量行级 reasoning_content（迁移前旧数据）挂首步保底
        // 行 id 基（2026-09-21 反馈 #3 后续）：步行（journal 活投影）message_id
        // 恒空——多行 steps 展开若都用 message_id-s{i} 会合成相同的 "-s0"，
        // mergeHistoryPage 按 persistedMsgId 去重把第二条起全部吞掉（运行中
        // 刷新「回放只到 journal-inject，后续 step 丢失」根因）。run 键在场
        // 即参与合成（行内 i 已保证步间唯一，run 键保证跨行唯一）；无 run
        // 的定稿行保持旧形（message_id 非空恒唯一）。
        // 行 id 基（2026-09-21 分支锚点修复）：步行 message_id = **收束行真实
        // message_id**（同 run 步行同锚）——服务端按 message_id 定位的操作
        //（singles/fork、session/truncate）才能命中；此前合成的 `<base>-s{i}`
        // 在后端不存在，分支/截断锚点失效。渲染 key 去重改用下行合成 sid。
        const ridBase = r.message_id;
        // cr-1511 懒加载标记：摘要行的全部展开行打 stepsLazy（assistant 行 +
        // tool 行）——链栏展开时 feed.loadRunSteps 按 run 拉全量换身；直播行
        // 与全量历史行无此标记（它们本就是全量）。
        const lazy = r.stepsSummary === true;
        for (let i = 0; i < r.steps.length; i++) {
          const s = r.steps[i];
          const stepThinking = s.reasoning || ''; // 行级 reasoning_content 挂首步已退役（cr-1275：全数据根零命中）
          const stepTs = typeof s.ts === 'number' ? new Date(s.ts).toISOString() : r.timestamp;
          // 幻影调用（id/name 双空的聚合残片——provider 空冲洗片曾产生）不
          // 展开：否则历史多一张无名工具卡（result null 永久转圈）
          // 键名用 src 持久化约定 tool_calls（historyRowToChatMessage 消费下划线形）
          const toolCalls = (s.toolCalls ?? []).filter((tc) => tc.id || tc.name).map((tc) => ({
            id: tc.id,
            name: tc.name,
            arguments: parseToolArgs(tc.arguments),
            result: tc.result ?? '',
            label: tc.name,
            ...(tc.subcall === true ? { subcall: true } : {}),
            ...(tc.durationMs !== undefined ? { durationMs: tc.durationMs } : {}),
          }));
          pushRow({
            role: 'agent',
            content: s.content || '',
            thinking: stepThinking || undefined,
            reasoning_content: stepThinking || undefined,
            ...(lazy ? { stepsLazy: true } : {}),
            // 中止步标记（cr-766）：中断态渲染依据——部分正文 + 中断标识
            ...(s.aborted === true ? { aborted: true } : {}),
            // run 身份键透传（cr-699）：注入卡 run 键挂靠判定源——
            // 中断-续跑 run 的中途总结步不独立成卡
            ...(typeof r.run === 'string' && r.run !== '' ? { runId: r.run } : {}),
            // 轮身份键透传（cr-1286 P4-1）：步行与终稿行同键恒同轮——
            // 跨分页窗口轮边界恒同的判定源；用户行 = message_id
            ...(r.turnId !== undefined ? { turnId: r.turnId } : {}),
            // 步身份键透传（身份贯通）：直播 delta 帧 meta.stepId 与此同值——
            // 历史合并按键配对（mergeHistory 键控快路径）
            ...(typeof s.stepId === 'string' && s.stepId ? { stepId: s.stepId } : {}),
            // 思考耗时（与直播 closeThinking 同款构造）：<1s 不写（秒级以下
            // 不显示是既有产品约定）——组件回落「已思考」；中止步追加
            // 「已中断」段（cr-766——历史回放的中断态标识）
            ...(s.reasoningMs !== undefined && s.reasoningMs >= 1000
              ? { label: `已思考 · ${fmtElapsed(s.reasoningMs / 1000)}` + (s.aborted === true ? ' · 已中断' : '') }
              : s.aborted === true ? { label: '已中断' } : {}),
            ...(s.textBeforeTools !== undefined ? { textBeforeTools: s.textBeforeTools } : {}),
            // 步级 API 计时/token（直播/历史同源；成对在场才参与链头速率）
            ...(s.elapsedMs !== undefined && s.usage?.completion !== undefined
              ? { apiMs: s.elapsedMs, apiCompletion: s.usage.completion }
              : {}),
            // run 墙钟耗时（cr-772）：挂首步——历史链栏「用时」段权威锚
            ...(r.runMs !== undefined && i === 0 ? { runMs: r.runMs } : {}),
            // 合并回复计数（cr-1544）：挂首步——链栏标注源（直播期缺席，
            // 收束重拉补齐；流式轮无标注是设计内）
            ...(r.mergedCount !== undefined && i === 0 ? { mergedCount: r.mergedCount } : {}),
            ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
            agent_id: agentId,
            // 真实收束行 id（服务端锚点）+ 合成 sid（渲染 key 去重——
            // mergeHistoryPage 仍按 persistedMsgId 去重，同锚步行第二条起
            // 靠本字段保 Vue key 唯一）
            message_id: r.message_id,
            ...(r.message_id ? { sid: `${ridBase}-s${i}` } : {}),
            timestamp: stepTs,
          });
          for (const tc of (s.toolCalls ?? []).filter((tc) => tc.id || tc.name)) {
            pushRow({
              role: 'tool',
              content: tc.result ?? '',
              ...(lazy ? { stepsLazy: true } : {}),
              agent_id: agentId,
              name: tc.name,
              toolName: tc.name,
              tool_call_id: tc.id,
              label: tc.name,
              // run_code 子调用（session subcalls 投影）：平铺卡片带缩进标记；
              // 参数透传（工具卡按参数渲染专用视图——edit diff / write 预览）
              ...(tc.subcall === true ? { subcall: true, arguments: parseToolArgs(tc.arguments) } : {}),
              // 耗时透传（cr-1316）：直调与 subcall 卡 Label 尾缀统一数据源
              ...(tc.durationMs !== undefined ? { durationMs: tc.durationMs } : {}),
              message_id: tc.id || `${r.message_id}-s${i}-t`,
              // run 键透传（cr-1511：懒加载按 run 扫分区——tool 行须与步行同键；
              // 直播占位行本就带 runId，历史行此前缺席）
              ...(typeof r.run === 'string' && r.run !== '' ? { runId: r.run } : {}),
              // 轮身份键透传（cr-1286）：tool 行与同轮步行同键
              ...(r.turnId !== undefined ? { turnId: r.turnId } : {}),
              timestamp: stepTs,
            });
          }
        }
        continue;
      }
      pushRow({
        role: 'agent',
        content: r.content,
        agent_id: agentId,
        message_id: r.message_id,
        timestamp: r.timestamp,
        ...(typeof r.run === 'string' && r.run !== '' ? { runId: r.run } : {}),
        // 轮身份键透传（cr-1286 P4-1）——无步终稿行/用户直通行
        ...(r.turnId !== undefined ? { turnId: r.turnId } : {}),
        // 合并回复计数透传（cr-1544）
        ...(r.mergedCount !== undefined ? { mergedCount: r.mergedCount } : {}),
        // 投递标记透传（cr-1332 终稿观察面）
        ...(r.delivered !== undefined ? { delivered: r.delivered } : {}),
        // reasoning 单份存储读侧投影：行级缺场（新数据）从 steps[].reasoning
        // 拼整轮（replayTrajectory 关闭用户的折叠栏）；存量行级原样透传
        ...(r.reasoning_content !== undefined
          ? { reasoning_content: r.reasoning_content }
          : r.steps?.some((s) => s.reasoning)
            ? { reasoning_content: (r.steps ?? []).map((s) => s.reasoning ?? '').filter((x) => x.trim()).join('\n\n') }
            : {}),
        // 附件引用透传（多模态一期：中性 role:'agent' 行的入站消息也可能带图）
        ...(r.attachments?.length ? { attachments: r.attachments } : {}),
      });
      continue;
    }
    if (r.role === 'error' || (r.role === 'context' && r.source === 'error')) {
      // run 错误收束（D12/F7；词汇 v2：context+source:error 同形态）：错误分隔符
      pushRow({ role: 'error', content: r.content, agent_id: 'system', message_id: r.message_id, timestamp: r.timestamp });
      continue;
    }
    if (r.role === 'tool') {
      pushRow({ role: 'tool', content: r.content, agent_id: r.agent_id ?? conversationId, tool_call_id: r.message_id, message_id: r.message_id, timestamp: r.timestamp });
      continue;
    }
    // 词汇 v2：context 行（source:event 机制行 / source:skill 技能注入）与
    // cr-1109 渲染契约(方案 A):透传按数据面在场(payload/bytes/label+正文),
    // 通道判定收敛 feed 单点(注册声明 > 兜底启发式);裸 event(无数据面)
    // 维持分隔符。注入体原文随行透传 contextContent(卡片展开体渲染)。
    // cr-1109 渲染契约(方案 A):透传判据从「按词黑名单」改「数据面在场」
    // (payload / bytes 投影派生 / label+正文双在场)——通道判定收敛 feed 单点
    // (注册声明 > 兜底启发式);裸 event(无数据面)维持分隔符,parity 不变。
    const hasDataPlane = r.payload !== undefined || typeof r.bytes === 'number'
      || (r.label !== undefined && r.label !== '' && r.content.trim() !== '');
    pushRow({
      role: 'event',
      content: r.label ?? r.content,
      agent_id: r.agent_id ?? 'system',
      message_id: r.message_id,
      timestamp: r.timestamp,
      ...(hasDataPlane ? { contextContent: r.content } : {}),
      ...(hasDataPlane && r.payload !== undefined ? { payload: r.payload } : {}),
      ...(typeof r.bytes === 'number' ? { injectBytes: r.bytes } : {}),
      ...(r.anchor !== undefined ? { anchor: r.anchor } : {}),
      // cr-1112:kind 开放 string 后 as never 宽化退役——存储 source 决策词原样透传
      ...(r.source !== undefined ? { source: { summary: r.label ?? '', ...(typeof r.source === 'string' ? { kind: r.source } : {}) } } : {}),
      // run 归口键透传（cr-1285 P3-4）：注入行挂靠按键不猜——run 归口卡
      //（fold projectInject 携带 c.run/ev.run）与直播帧同键
      ...(typeof r.run === 'string' && r.run !== '' ? { runId: r.run } : {}),
    });
  }
  // 稳定时间排序（步级 ts 展开后恢复与落盘事件序一致的渲染序；等时刻
  // 保持输入序）。缺时刻行继承前驱时刻（cr-716）：不可解析时刻按 0 排序
  // 会把这些行整体沉到列表头部——服务端投影丢 ts 的 user 行全部「漂」到
  // 会话最前（刷新后 user/user/assistant/assistant 乱序形态）；继承前驱
  // 让缺时刻行留在输入序位置（与真实落盘位一致），前驱缺席则继承后继。
  const keyed = out.map((m, i) => {
    const t = Date.parse(String(m.timestamp ?? ''));
    return { m, i, t: Number.isNaN(t) ? null : t };
  });
  for (let k = 1; k < keyed.length; k++) {
    if (keyed[k].t === null) keyed[k].t = keyed[k - 1].t;
  }
  for (let k = keyed.length - 2; k >= 0; k--) {
    if (keyed[k].t === null) keyed[k].t = keyed[k + 1].t;
  }
  return keyed
    .sort((a, b) => (a.t ?? 0) - (b.t ?? 0) || a.i - b.i)
    .map((e) => e.m);
}

/** 工具参数 JSON 字符串 → 对象（失败降级原串——卡片少显示参数不崩）。
 *  导出供群历史展开（expandGroupRecord）同款复用——唯一解析点，防两处漂移 */
export function parseToolArgs(raw: string | undefined): Record<string, unknown> | string {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return raw;
  }
}

/** Agent 会话对（pair）只读历史（矩阵格子点击视角；conversationId = 对桶键
 *  pairKey(a,b)——M19 与后端寻址同词表）。rpc 契约面必传（webui 包装
 *  传 wireRpc / feed-core 闭传注入面） */
export async function fetchPairHistory(from: string, to: string, limit: number, offset: number, rpc: Rpc, view?: 'im', convKey?: string): Promise<{ messages: PairHistoryMessage[] }> {
  void from; // from 仅参与对键（与 to 合成）；保留签名兼容
  // convKey（cr-1328 P4a）：显式会话键直传——群成员流（gid~member，member 恒
  // 最右——键库规格）不走 sort 推导（字典序重排会指错目录）；缺省 = 对桶
  // pairKey 语义（现状不变）
  const conversationId = convKey ?? [from, to].sort().join('~');
  const r = await rpc.call<{ records?: PSessionRecord[] }>('session/history', {
    conversationId,
    ...(Number.isFinite(limit) ? { limit } : {}),
    ...(offset > 0 ? { offset } : {}),
    ...(view !== undefined ? { view } : {}),
  });
  return { messages: toHistoryMessages(r.records ?? [], conversationId) as unknown as PairHistoryMessage[] };
}

// ---- 群历史（本体投影展开） ----

/** 群历史行（feed.historyRowToChatMessage 的宽松输入形状——cr-1283 并轨单源） */
interface GroupHistoryMessage {
  /** 落盘锚（群行的 readMark 键：requestId 优先，缺席 = 成员:message_id）——
   *  读位位置锚（cr-1150：群未读按此消） */
  id?: string;
  role: string;
  content: string | null;
  agent_id: string;
  name?: string;
  tool_calls?: unknown[];
  tool_call_id?: string;
  toolName?: string;
  reasoning_content?: string;
  label?: string;
  timestamp: string;
  attachments?: PMediaAttachment[];
}

/** group/history RPC 行（D11：本体投影——成员回复行带 steps[]/reasoning；
 *  cr-1325 P1：扩 run/turnId/runMs（服务端 fold 单源透传——与 1v1 ViewRow 同构） */
interface PGroupRecord {
  id?: string;
  from?: string;
  content?: string;
  at?: number;
  reasoning?: string;
  run?: string;
  turnId?: string;
  runMs?: number;
  /** 合并回复计数（cr-1544——群链 fold 投影扩展面同源） */
  mergedCount?: number;
  /** 投递标记（cr-1332 白名单词汇——群行透传，存量行缺席） */
  delivered?: boolean | 'final';
  attachments?: PMediaAttachment[];
  steps?: Array<{
    content?: string;
    reasoning?: string;
    /** 中止步标记（cr-766）——群历史展开的中断态渲染依据 */
    aborted?: boolean;
    /** 步内相位序（落盘透传）：true = 本步正文先于工具调用——步内卡片渲染序 */
    textBeforeTools?: boolean;
    /** 思考相位时长（毫秒；落盘透传）：历史回放恢复「已思考 · XmYs」耗时 */
    reasoningMs?: number;
    /** 正文相位时长（毫秒，cr-766 落盘透传） */
    textMs?: number;
    /** 本步 API 流时间（毫秒；dispatch 计时）+ 步用量——链头速率数据源 */
    elapsedMs?: number;
    usage?: { prompt: number; completion: number; total?: number };
    toolCalls?: Array<{ id: string; name: string; arguments: string; result?: unknown }>;
  }>;
}

/**
 * 本体行 → feed 消息（D11：steps 按步展开——与 toHistoryMessages 的
 * 1v1 展开同构：每步 agent 气泡[tool_calls/thinking] + 配对 tool 气泡；
 * 用户发言直通）。群成员工具卡片/思维链刷新后不丢。
 */
function expandGroupRecord(m: PGroupRecord): GroupHistoryMessage[] {
  const base = {
    agent_id: m.from ?? '',
    name: m.from,
    timestamp: new Date(m.at ?? Date.now()).toISOString(),
    // 行锚透传（cr-1150）：同 record 展开的多行共享该锚（读到该行即整条已读）
    ...(m.id !== undefined ? { id: m.id } : {}),
    // cr-1325 P1：run/turnId 透传（与 1v1 展开同构——群成员行的 run 键控拆轮 /
    // 注入卡挂靠锚）；runMs 缺席容忍（服务端 fold 透传，存量行无）
    ...(m.run !== undefined ? { runId: m.run } : {}),
    ...(m.turnId !== undefined ? { turnId: m.turnId } : {}),
    ...(m.mergedCount !== undefined ? { mergedCount: m.mergedCount } : {}),
    // 投递标记透传（cr-1332——群行终稿观察面，存量行缺席）
    ...(m.delivered !== undefined ? { delivered: m.delivered } : {}),
  };
  if (!m.steps || m.steps.length === 0) {
    return [
      {
        role: 'agent',
        content: m.content ?? '',
        ...base,
        ...(m.reasoning ? { reasoning_content: m.reasoning } : {}),
        ...(m.attachments?.length ? { attachments: m.attachments } : {}),
      },
    ];
  }
  const out: GroupHistoryMessage[] = [];
  for (const s of m.steps) {
    // 幻影调用（id/name 双空的聚合残片）不展开——同 toHistoryMessages
    const calls = (s.toolCalls ?? []).filter((tc) => tc.id || tc.name);
    const toolCalls = calls.map((tc) => ({
      id: tc.id,
      name: tc.name,
      arguments: parseToolArgs(tc.arguments),
      result: tc.result ?? '',
      label: tc.name,
    }));
    const firstStep = out.length === 0;
    out.push({
      role: 'agent',
      content: s.content || '',
      ...(s.reasoning ? { reasoning_content: s.reasoning } : {}),
      // 中止步标记（cr-766）透传
      ...(s.aborted === true ? { aborted: true } : {}),
      // 思考耗时（与 1v1 展开同款构造；<1s 不写）；中止步追加「已中断」段
      ...(s.reasoningMs !== undefined && s.reasoningMs >= 1000
        ? { label: `已思考 · ${fmtElapsed(s.reasoningMs / 1000)}` + (s.aborted === true ? ' · 已中断' : '') }
        : s.aborted === true ? { label: '已中断' } : {}),
      ...(s.textBeforeTools !== undefined ? { textBeforeTools: s.textBeforeTools } : {}),
      ...(s.elapsedMs !== undefined && s.usage?.completion !== undefined
        ? { apiMs: s.elapsedMs, apiCompletion: s.usage.completion }
        : {}),
      // run 墙钟耗时（cr-1325 P1 与 1v1 同款）：挂首步——历史链栏「用时」段权威锚
      ...(m.runMs !== undefined && firstStep ? { runMs: m.runMs } : {}),
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      ...base,
    });
    for (const tc of calls) {
      out.push({
        role: 'tool',
        content: JSON.stringify(tc.result ?? ''),
        tool_call_id: tc.id,
        label: tc.name,
        ...base,
        name: tc.name, // 工具名（覆盖基座的说话人标注——tool 气泡归工具）
        toolName: tc.name, // 与 1v1 展开（toHistoryMessages）同款词汇
      });
    }
  }
  return out;
}

/** 群组历史（分页：最新 limit 条 + offset 上翻更早；首屏满页 50 = hasMore）。
 *  rpc 契约面必传（webui 包装传 wireRpc / feed-core 闭传注入面） */
export async function fetchGroupHistory(
  groupId: string,
  offset: number,
  limit: number,
  rpc: Rpc,
): Promise<{ messages: GroupHistoryMessage[] }> {
  const r = await rpc.call<{ messages?: PGroupRecord[] }>('group/history', {
    groupId,
    ...(Number.isFinite(limit) ? { limit } : {}),
    ...(offset > 0 ? { offset } : {}),
  });
  return { messages: (r.messages ?? []).flatMap(expandGroupRecord) };
}
