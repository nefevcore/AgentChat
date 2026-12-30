// ============================================================
// stream-bridge.ts —— 壳旁带帧 → 前端流式帧桥接
//
// 主线 ws-bridge 是「进程内事件 → WS 帧」；preview 形态事件源在壳进程，
// 宿主只见旁带 StreamFrame。本件做同款后半段：StreamFrame →
// llm/delta-batch（30ms 微批——主线 LlmDeltaBatcher 纯库复用，帧形与
// 主线逐字段一致）/ llm/delta-end 前端帧，经 webServer.broadcast 下发。
// wireLlmInput 投影同理对齐（前端 feed-core 按 input.meta 路由）。
// 桥接 = 纯函数 + 注入 broadcast——零 cordis 依赖可单测。
// ============================================================
import { LlmDeltaBatcher, wireLlmInput, projectLedgerAppend, RUN_SETTLED_FRAME } from 'ac-wire-format';
import { isStreamFrame, type StreamFrame } from 'ac-envelope-core';

/** 前端帧（webServer.broadcast 帧形：type = 事件名直转，data = { args }） */
export interface FrontendFrame {
  type: string;
  data: { args: unknown[] };
}

/** durable-interaction opened wire 整形（主线 bridge-events interactionWire 同义复制） */
function interactionWireOf(record: unknown): unknown {
  const r = record as { kind?: unknown; payload?: { questions?: unknown } | null } | null;
  if (r !== null && typeof r === 'object' && r.kind === 'ask_questions' && r.payload !== null
    && typeof r.payload === 'object' && Array.isArray(r.payload.questions)) {
    const { payload, ...rest } = r as Record<string, unknown> & { payload: { questions: unknown[] } };
    return { ...rest, questions: payload.questions };
  }
  return record;
}

/**
 * 桥接策略注入（背景过滤等目录策略在主线 ws-bridge 内联——preview 壳
 * 场景源恒壳自身，无宿主内后台会话；全量直转）。
 */
export interface StreamBridgeOptions {
  /** 下行出口（webServer.broadcast 或测试注入） */
  send: (frame: FrontendFrame) => void;
  /** 微批窗口 ms（缺省 30——主线同款） */
  windowMs?: number;
  /** 首帧直发（缺省 true——测试可关） */
  immediateFirst?: boolean;
  /**
   * 投影后通知钩子：宿主行在此观察全部前端帧——inbound 通道行订阅
   * run/settled 与 run-started 帧（帧面的宿主观察点）。fire-and-forget：
   * 观察者异常不得影响广播路径。
   */
  onFrame?: (frame: FrontendFrame) => void;
}

/**
 * 旁带帧 → 前端帧映射（纯函数核心，单测面）。
 * · delta 帧 → 批器入队（30ms 窗口合帧——llm/delta-batch）。
 * · 其余帧 → 先 flushNow（保序：end 前清空在途 delta），再按 kind 投影转发。
 * · ledger-event 帧 → 事件日志 append 投影转发（step/journaled · tool/result
 *   · run/settled · context/journaled——收敛与 durable 落盘同一因果，帧 =
 *   事件日志的视图）。
 */
export function streamFrameToFrontend(
  frame: StreamFrame,
  batcher: LlmDeltaBatcher,
  send: (frame: FrontendFrame) => void,
): void {
  if (frame.kind === 'delta') {
    // 前端帧 args = [input(投影), chunk, meta] 参数序（主线事件目录同源）。
    // chunk 复原 = 正文 + 思考/工具分片（feed-core 思考直播与 preparing 卡
    // 消费 chunk.reasoning / chunk.toolCalls——空正文帧照发）。
    batcher.push(
      { meta: frame.meta },
      {
        delta: frame.text,
        ...(frame.reasoning !== undefined ? { reasoning: frame.reasoning } : {}),
        ...(frame.toolCalls !== undefined ? { toolCalls: frame.toolCalls } : {}),
      },
      frame.meta,
    );
    return;
  }
  batcher.flushNow();
  if (frame.kind === 'run-started') {
    // 主线 loop/run-started 帧形（args = [request]）：request 携带路由四键
    // ——前端点亮分区 streaming（run 级忙态）+ 重置 run 计时锚。
    send({
      type: 'loop/run-started',
      data: {
        args: [{
          agent: frame.meta?.agent,
          conversationId: frame.meta?.conversationId,
          sender: frame.meta?.sender,
          source: frame.meta?.source,
          // runId 透传（主线 loop/run-started = [request] 全量含 runId；旁带帧
          // meta.runId 恒在场）——inbound 配对状态的 run 绑定步依赖它
          // （run-started 帧按 conversationId + requestId 命中填 runId）。
          ...(frame.meta?.runId !== undefined ? { run: frame.meta.runId } : {}),
          // run 机制旗标透传（runMeta → meta）：前端 archive-review 判定消费面
          // （feed-core 整理 run 门控）据此路由；inbound 的 inboundRequestId
          // 亦在此透传（绑定键）。
          ...(frame.meta?.runMeta !== undefined ? { meta: frame.meta.runMeta } : {}),
        }],
      },
    });
    return;
  }
  if (frame.kind === 'ledger-event') {
    // ledger-event 投影转发：落账行 → 新帧族（step/journaled · tool/result ·
    // run/settled · context/journaled——seq 锚直通，帧 = 事件日志的视图）。run/settled 前强制
    // 清空在途 delta 批（收敛前零在途——保序）。帧序 ≡ 事件行序。
    const projected = projectLedgerAppend(
      { agent: frame.meta?.agent, conversationId: frame.meta?.conversationId },
      frame.rows,
    );
    for (const f of projected) {
      if (f.type === RUN_SETTLED_FRAME) batcher.flushNow();
      send({ type: f.type, data: { args: f.args } });
    }
    return;
  }
  if (frame.kind === 'tool-started') {
    // 主线 tool/started 帧形（args = [call]）——run_code 子调用占位卡
    send({ type: 'tool/started', data: { args: [frame.call] } });
    return;
  }
  if (frame.kind === 'tool-progress') {
    // 主线 tool/progress 帧形（args = [call, chunk]）——长任务执行期增量
    send({ type: 'tool/progress', data: { args: [frame.call, frame.chunk] } });
    return;
  }
  if (frame.kind === 'tool-panel') {
    // 主线 tool/panel 帧形（args = [call, panel]）——工具结构化面板（cr-2118）
    send({ type: 'tool/panel', data: { args: [frame.call, frame.panel] } });
    return;
  }
  if (frame.kind === 'queue-changed') {
    // 主线 conversation/queue-changed 帧形（args 参数序：agentId, conversationId,
    // handle, items——前端 useQueuedMessages 权威快照直接套用）。
    send({
      type: 'conversation/queue-changed',
      data: { args: [frame.meta?.agent, frame.meta?.conversationId, frame.handle, frame.items] },
    });
    return;
  }
  if (frame.kind === 'interaction-opened') {
    // 主线 durable-interaction/opened 帧形（args = [record]）——wire 整形
    // 与主线 ws-bridge bridge-events interactionWire 同义：ask_questions 的
    // payload.questions 上提顶层（前端 pickAskQuestions 两形归一消费）；
    // 他 kind 原样。replied/closed 主线恒等透传。
    send({ type: 'durable-interaction/opened', data: { args: [interactionWireOf(frame.record)] } });
    return;
  }
  if (frame.kind === 'interaction-replied') {
    send({ type: 'durable-interaction/replied', data: { args: [frame.record] } });
    return;
  }
  if (frame.kind === 'interaction-closed') {
    send({ type: 'durable-interaction/closed', data: { args: [frame.record] } });
    return;
  }
  if (frame.kind === 'interaction-updated') {
    // 主线 durable-interaction/updated 帧形（args = [record]）——多轮交互 Agent 补丁（cr-2119）
    send({ type: 'durable-interaction/updated', data: { args: [frame.record] } });
    return;
  }
  if (frame.kind === 'interaction-acted') {
    // 主线 durable-interaction/acted 帧形（args = [record]）——用户中途动作（cr-2119）
    send({ type: 'durable-interaction/acted', data: { args: [frame.record] } });
    return;
  }
  if (frame.kind === 'context-injected') {
    // 主线 session/context-injected 帧形（args = [conversationId, agentId,
    // meta] 参数序，wire 恒等透传）——前端 feed 事件分隔行（label 直出）。
    send({
      type: 'session/context-injected',
      data: {
        args: [
          frame.meta?.conversationId,
          frame.meta?.agent,
          {
            source: frame.source,
            ...(frame.injectionId !== undefined ? { injectionId: frame.injectionId } : {}),
            ...(frame.label !== undefined ? { label: frame.label } : {}),
            // 成因词 + 投递方式透传（前端注入卡 kind / silent 便签判定）
            ...(frame.origin !== undefined ? { origin: frame.origin } : {}),
            ...(frame.delivery !== undefined ? { delivery: frame.delivery } : {}),
            ...(frame.run !== undefined ? { run: frame.run } : {}),
            // 结构化载荷透传（ask 作答行的问答 Q/A + 关联键——前端据此把作答
            // 并回原提问卡；此处是白名单重建 meta，不带即整键剥落）
            ...(frame.payload !== undefined ? { payload: frame.payload } : {}),
            // 注入体字节数（cr-2164）：前端载入态判据——此处不带即前端永远判不出载入窗口
            ...(frame.bytes !== undefined ? { bytes: frame.bytes } : {}),
            // 小体积正文（cr-2188）：壳侧已按阈值裁——此处不带即前端退回「载入中」等重拉
            ...(frame.content !== undefined ? { content: frame.content } : {}),
          },
        ],
      },
    });
    return;
  }
  if (frame.kind === 'job-event') {
    // 主线 job/started · job/settled 帧形（args = [job]——主线 bridge-events
    // wire 恒等透传同形）：前端 jobBoard.onEvent 按帧 type 重拉 jobs/list
    //（帧载荷仅触发器，清单以 RPC 权威快照为准）。
    send({ type: 'job/' + frame.phase, data: { args: [frame.job] } });
    return;
  }
  if (frame.kind === 'subagents-updated') {
    // 主线 subagents/updated 帧形（args = [info, action] 参数序）：前端
    // subagentBoard.onEvent 重拉 subagents/list（帧载荷仅触发器）。
    send({ type: 'subagents/updated', data: { args: [frame.info, frame.action] } });
    return;
  }
  if (frame.kind === 'event') {
    // 低频机制事件直通（archive/completed 等）：宿主直转同名前端帧，
    // payload = args[0] 单参（主线 bridge-events 恒等 wire 同形）。
    send({ type: frame.name, data: { args: [frame.payload] } });
    return;
  }
  send({ type: 'llm/delta-end', data: { args: [{ model: undefined, meta: frame.meta }, frame.meta] } });
}

/**
 * 壳旁带流桥接（宿主持有；生命周期 = tap 连接生命周期——连接断裂即丢，
 * 不重连）。批器随桥接件走（per-tap 实例——壳重启后新 tap
 * 新批器，不跨壳串扰）。
 */
export class ShellStreamBridge {
  private readonly batcher: LlmDeltaBatcher;
  private readonly send: (frame: FrontendFrame) => void;

  private readonly onFrame: ((frame: FrontendFrame) => void) | undefined;

  constructor(options: StreamBridgeOptions) {
    this.send = options.send;
    this.onFrame = options.onFrame;
    this.batcher = new LlmDeltaBatcher((args) => {
      this.notify({ type: 'llm/delta-batch', data: { args: [args] } });
    }, options.windowMs);
  }

  /** 下行统一出口：send + 观察通知（观察者异常隔离——warn 不炸广播） */
  private notify(frame: FrontendFrame): void {
    this.send(frame);
    if (this.onFrame !== undefined) {
      try { this.onFrame(frame); } catch (err: unknown) { this.warnOf(err); }
    }
  }

  private warnOf(err: unknown): void {
    try { process.stderr.write('[stream-bridge] 帧观察者异常（忽略）：' + String(err) + '\n'); } catch { /* 末路静默 */ }
  }

  /** 旁带帧入口（tap 回调接线点） */
  ingest(frame: unknown): void {
    if (!isStreamFrame(frame)) return;
    // notify 经箭头包传（保 this 绑定——裸引用会丢）
    streamFrameToFrontend(frame, this.batcher, (f) => this.notify(f));
  }

  /** 连接收束：清空在途批（不丢帧） */
  close(): void {
    this.batcher.flushNow();
  }
}