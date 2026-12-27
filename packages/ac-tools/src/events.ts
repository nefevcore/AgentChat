// ============================================================
// ac-tools/src/events.ts —— 工具域事件目录（声明合并，零运行时）
//
// 谁 emit 谁声明：tool/* 事件的分发方是本包的 ToolsService，
// 类型与 JSDoc 契约（@mode 分发模式 + 拦截姿势）随之住在本包。
// 消费方 `import type {} from 'ac-tools'` 即获得类型增强。
// ============================================================
import type {} from '@agentchat/cordis';
import type { ToolCall, ToolDefinition, ToolExecution, ToolPanelEvent, ToolResult, ToolSourceDiff, ToolTransform } from './contract.ts';

declare module '@agentchat/cordis' {
  interface Events {
    /**
     * 工具执行前拦截（安全策略/审计/参数改写）。
     * @mode waterfall
     * @scope run
     * `next()` 不携带参数，两种姿势：
     *   · veto：不调 `next`，自返回 ToolResult（如 `{ ok: false, error: 'blocked' }`），
     *     工具体不会执行
     *   · 改写：`execution.call = { ...call, args: {...} }` 后 `return next()`
     *     （改写须保留执行身份 agentId/conversationId/toolCallId——
     *     ac-security 沙箱与 ac-session 定向 checkpoint 依赖它们）
     * 观察/标注型监听器必须调 `next()`（不调 = 静默吞下游默认行为）。
     */
    'tool/before-execute'(
      execution: ToolExecution,
      next: () => Promise<ToolResult>,
    ): Promise<ToolResult> | ToolResult;

    /**
     * 工具结果变换（工具体已执行完毕，结果回填消息/通知之前）。
     * @mode waterfall
     * @scope run
     * src 轨道 toolExecutionEndHook 的变换语义。载体携带执行现场
     * （call/durationMs/error），`result` 字段即最终回填值：
     *   · 变换：`payload.result = { ok: true, output: masked }` 后 `return next()`
     *   · 替换短路：不调 `next`，自返回 ToolResult（下游变换器不再执行）
     *   · 纯观察：直接 `return next()`（勿改 payload.result）
     */
    'tool/transform-result'(
      payload: ToolTransform,
      next: () => Promise<ToolResult>,
    ): Promise<ToolResult> | ToolResult;

    /**
     * 工具开始执行通知（before-execute waterfall 放行后、工具体执行前）。
     * 与 after-execute 对称的 begin/end 通知对：veto 路径不 emit（无
     * 「开始」事实）。call 携带执行身份（含 runCodeSubcall 标记）——
     * 消费方（ws-bridge → 前端）据此建 running 占位卡（否则 run_code 子调用
     * 平铺卡只能等终值到达才建，串行链阻塞时无从感知在途状态）。
     * @mode emit
     * @scope run
     */
    'tool/started'(call: ToolCall): void;

    /**
     * 工具执行后通知（审计/持久化/WS 广播订阅；error 非空表示工具体抛错）。
     * 通知的是**变换后**的最终结果（transform-result 之后的值）。
     * durationMs：工具体执行耗时（ToolTransform.durationMs 同值）
     * ——持久化（journal 补行）/前端工具卡耗时数据源。
     * @mode emit
     * @scope run
     */
    'tool/after-execute'(call: ToolCall, result: ToolResult, error?: unknown, durationMs?: number): void;

    /**
     * 工具流式进度增量（src chat.tool_execution.update 的 preview 形态）。
     * 工具体调 `call.onProgress(chunk)` 时由本服务
     * （ToolsService.execute 的中央接线）逐片 emit——call 携带执行身份
     * （agentId/conversationId/toolCallId），订阅方（WS 桥接）据此做
     * 后台过滤；调用方自挂的 onProgress 回调照常被调用（先 emit 后委托）。
     * @mode emit
     * @scope run
     */
    'tool/progress'(call: ToolCall, chunk: string): void;

    /**
     * 工具结构化面板帧（cr-2118）：工具体调 `call.panel.patch({snapshot|delta})` 时由
     * 本服务中央接线盖 rev 后 emit——流时序帧，不落盘（终值由工具体写进结果
     * output.panel 固化；崩溃恢复语义随工具行）。
     * @mode emit
     * @scope run
     */
    'tool/panel'(call: ToolCall, frame: ToolPanelEvent): void;

    /**
     * 工具注册通知（注册生效即 emit；def 携带完整定义，供订阅方按字段自取）。
     * 标签目录由 defs 现算（快照语义，装载序无关）；本事件面向行装卸审计与
     * 第三方订阅方（动态插件工具行跟踪）。
     * @mode emit
     * @scope host
     */
    'tool/registered'(def: ToolDefinition): void;

    /**
     * 工具回收通知（effect 逆序执行、defs 删除后 emit；载荷仅 name
     * ——回收方按名清理自家登记）。
     * @mode emit
     * @scope host
     */
    'tool/unregistered'(name: string): void;

    /**
     * 工具源对账完成通知：提供方发现集与
     * 注册面对账后 emit。消费方按 source 统一处理，无 per-source 分支——
     * host-face（ipc）与 MCP（子进程/HTTP）是同一模式的两实例。
     * 仅在差异非空时 emit（恒等对账零事件）。
     * @mode emit
     * @scope host
     */
    'tools/source-changed'(diff: ToolSourceDiff): void;
  }
}
