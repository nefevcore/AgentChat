// ============================================================
// ac-wire-format/src/ledger-projection.ts —— 事件日志 append → 前端帧投影
//
// 纯函数：壳 ledger/event-appended 旁带帧的行全集 → 帧族。帧不是第二
// 事实，是事件日志的视图——帧身份 = 事件身份（seq 锚直通，前端吸收/去重
// 从同锚启发式升级为同 seq 恒等）。
//
// 词汇映射：
//   · step/* 相位行批（journalStep 切片）→ `step/journaled`（行序即步内序，
//     步末计量挂末行）；
//   · step/tool-call-result 行 → `tool/result`（subcall 全文内联随行）；
//   · run-end 行 → `run/settled`（finish/usage/runMs + 同批终稿 message 行
//     的 text——收敛单事实：落盘 durable 与前端重拉同一因果链）；
//   · inject 行 / 会话级 context 行（role:'context'）→ `context/journaled`
//     （落盘确证，cr-2225 2026-12-30）：anchor = message_id ?? injectionId，与
//     fold 投影历史行同式；全文 + 附件随帧。直播卡由 session/context-injected
//     帧先上屏——事件先于落盘，账本行到达前直播卡是唯一载体；此前靠 500ms
//     定时重拉补正文，现在落盘即推送、前端按锚只吸收不建行（双渲染不成立）；
//   · 入站 message、compaction 机制行不投影（读面重拉覆盖）。
//
// 两个时标物理承认：llm/delta 流帧不经落盘（微批仍在传输层）；本投影只管
// durable 事实面。run/settled 前消费方须强制 flush 在途批（收敛前零在途
// ——清空职责在批器持有方，本模块只产出帧序）。
// ============================================================

/** 投影帧（webServer.broadcast 帧形：type + args 参数序） */
export interface ProjectedFrame {
  type: string;
  args: unknown[];
}

/** 路由 meta（旁带帧携带——agent/conversationId 寻址会话） */
export interface ProjectionMeta {
  agent?: string;
  conversationId?: string;
}

/** 前端帧词汇（新帧族——判别面单源） */
export const RUN_SETTLED_FRAME = 'run/settled';
export const STEP_JOURNALED_FRAME = 'step/journaled';
export const TOOL_RESULT_FRAME = 'tool/result';
export const CONTEXT_JOURNALED_FRAME = 'context/journaled';

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v !== '' ? v : undefined;
}
function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** run 收束词表（与 ac-ledger-core RunFinish 同拼写——本包不依赖账本域，字面量并存由 ac-host-rows 用例对拍） */
export const RUN_FINISH_WORDS = new Set(['completed', 'max-steps', 'veto', 'error', 'interrupted']);

/** run-end finish 原样入帧（帧 = 事实的视图，不并词）；缺席 / 词外表落 error（不可当完成） */
function finishOf(v: unknown): string {
  return typeof v === 'string' && RUN_FINISH_WORDS.has(v) ? v : 'error';
}

/** step/* 相位行批 → step/journaled 载荷（rows 原样直通——行序即步内序，
 *  聚合归前端；seq = 批末行，水位锚） */
function stepFrame(meta: ProjectionMeta, rows: Array<Record<string, unknown>>): ProjectedFrame {
  const last = rows[rows.length - 1]!;
  return {
    type: STEP_JOURNALED_FRAME,
    args: [{
      agent: meta.agent,
      conversationId: meta.conversationId,
      run: str(last.run),
      step: num(last.step),
      ...(str(last.stepId) !== undefined ? { stepId: str(last.stepId) } : {}),
      seq: num(last.seq),
      rows,
    }],
  };
}

/** step/tool-call-result 行 → tool/result 载荷（subcall 标记/名/参随行——
 *  run_code 子调用平铺卡的直播终值面） */
function toolResultFrame(meta: ProjectionMeta, row: Record<string, unknown>): ProjectedFrame {
  return {
    type: TOOL_RESULT_FRAME,
    args: [{
      agent: meta.agent,
      conversationId: meta.conversationId,
      run: str(row.run),
      toolCallId: str(row.toolCallId),
      seq: num(row.seq),
      ...(row.result !== undefined ? { result: row.result } : {}),
      ...(num(row.durationMs) !== undefined ? { durationMs: num(row.durationMs) } : {}),
      ...(row.subcall === true ? { subcall: true } : {}),
      ...(str(row.name) !== undefined ? { name: str(row.name) } : {}),
      ...(str(row.arguments) !== undefined ? { arguments: str(row.arguments) } : {}),
      ...(num(row.timestamp) !== undefined ? { ts: num(row.timestamp) } : {}),
    }],
  };
}

/** 收束切片（settle/compaction）→ run/settled 载荷：finish/usage/runMs 取
 *  run-end 行；text 取同批 type:'message' 终稿行（缺席 = ''——机制 run
 *  与对账补投同形，终稿以重拉权威行为准）。 */
function runSettledFrame(meta: ProjectionMeta, rows: Array<Record<string, unknown>>): ProjectedFrame | null {
  const end = rows.find((r) => r.type === 'run-end');
  if (end === undefined) return null;
  const finalMsg = rows.find((r) => r.type === 'message' && r.role !== 'context');
  return {
    type: RUN_SETTLED_FRAME,
    args: [{
      agent: meta.agent,
      conversationId: meta.conversationId,
      run: str(end.run),
      seq: num(end.seq),
      finish: finishOf(end.finish),
      text: finalMsg !== undefined ? String(finalMsg.content ?? '') : '',
      ...(str(end.errorMessage) !== undefined ? { error: str(end.errorMessage) } : {}),
      ...(end.usage !== undefined ? { usage: end.usage } : {}),
      ...(str(end.model) !== undefined ? { model: str(end.model) } : {}),
      ...(str(end.provider) !== undefined ? { provider: str(end.provider) } : {}),
      ...(num(end.runMs) !== undefined ? { runMs: num(end.runMs) } : {}),
      // 驱动信封 id 直通：envelopeId = 驱动本 run 的信封；inboundRequestIds =
      // 合并消费批的信封 id 集（N≥2 落键）。入向通道收束兜底匹配键——起跑前拦截
      //（veto）不发 run-started 帧，派活条目未绑 run，收束帧按它结构命中
      ...(str(end.envelopeId) !== undefined ? { envelopeId: str(end.envelopeId) } : {}),
      ...(Array.isArray(end.inboundRequestIds) ? { inboundRequestIds: end.inboundRequestIds.filter((x): x is string => typeof x === 'string') } : {}),
      // 显式提交直通：有宿主侧读者（入向通道结束通知按它写「已提交 / 未确认」
      // ——与 interruptReason 不同，那个无帧级消费方只入账本行）
      ...(end.submission !== null && typeof end.submission === 'object' ? { submission: end.submission as Record<string, unknown> } : {}),
      // 投递契约回声直通：宿主侧读者按 runDeliveryStateOf 判五态——无契约 / 载体缺席不读成「未提交」
      ...(end.deliverable !== null && typeof end.deliverable === 'object' ? { deliverable: end.deliverable as Record<string, unknown> } : {}),
      ...(num(end.timestamp) !== undefined ? { ts: num(end.timestamp) } : {}),
    }],
  };
}

/** inject 行 / 会话级 context 行 → context/journaled 载荷（落盘确证）：
 *  anchor 与 fold.ts 投影历史行的 message_id 同式（前端 persistedMsgId 同锚）；
 *  content / attachments 全文随帧——直播帧按阈值裁，durable 行多大帧多大。 */
function contextJournaledFrame(meta: ProjectionMeta, row: Record<string, unknown>): ProjectedFrame {
  const run = str(row.run);
  const seq = num(row.seq);
  return {
    type: CONTEXT_JOURNALED_FRAME,
    args: [{
      agent: meta.agent,
      conversationId: meta.conversationId,
      ...(seq !== undefined ? { seq } : {}),
      anchor: str(row.message_id) ?? str(row.injectionId) ?? 'jinj-' + (run ?? '') + '-' + (seq ?? 0),
      ...(run !== undefined ? { run } : {}),
      source: str(row.injectSource) ?? str(row.source) ?? 'inject',
      ...(str(row.label) !== undefined ? { label: str(row.label) } : {}),
      ...(str(row.origin) !== undefined ? { origin: str(row.origin) } : {}),
      ...(row.payload !== undefined ? { payload: row.payload } : {}),
      ...(row.delivered === true ? { delivered: true } : {}),
      content: typeof row.content === 'string' ? row.content : '',
      ...(Array.isArray(row.attachments) && row.attachments.length > 0 ? { attachments: row.attachments } : {}),
      ...(num(row.timestamp) !== undefined ? { ts: num(row.timestamp) } : {}),
    }],
  };
}

/**
 * 落账切片 → 前端帧序列（纯函数核心，单测面）。同批多类行（settle 切片
 * = 终稿 + run-end）产单收束帧；步相位批产单步帧；tool-call-result 行
 * 逐行产帧。未知行安全忽略（判别面宽容——v2 未知 type 前向兼容沿用）。
 */
export function projectLedgerAppend(meta: ProjectionMeta, rows: Array<Record<string, unknown>>): ProjectedFrame[] {
  const out: ProjectedFrame[] = [];
  // 收束切片优先整批判（run-end 在批内即可投影，text 取同批终稿行）
  const settled = runSettledFrame(meta, rows);
  if (settled !== null) {
    out.push(settled);
    return out;
  }
  const stepRows: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const t = row.type;
    if (t === 'step/reasoning' || t === 'step/content' || t === 'step/tool-call') {
      stepRows.push(row);
    } else if (t === 'step/tool-call-result') {
      out.push(toolResultFrame(meta, row));
    } else if (t === 'inject' || row.role === 'context') {
      out.push(contextJournaledFrame(meta, row));
    }
    // message / compaction：不投影（见文件头）
  }
  if (stepRows.length > 0) out.push(stepFrame(meta, stepRows));
  return out;
}
