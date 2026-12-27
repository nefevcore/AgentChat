// ============================================================
// ac-tools/src/service.ts —— 工具注册中心（cordis Service）
//
// 本包同时是工具域契约的 owning package：域类型见 ./contract.ts，
// tool/* 事件目录见 ./events.ts（谁 emit 谁声明）。
//
// ctx.tools：fiber 归属注册 + 事件化执行链。
//   · register —— this.ctx 经 tracker 指向【调用方插件】，注册随其
//     卸载自动回收（effect 逆序执行）——工具行作者零 dispose 代码。
//   · execute —— tool/before-execute（waterfall：安全 veto / 参数改写）
//     → 工具体 → tool/after-execute（emit：审计/持久化/WS 广播订阅）。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';

/** 工具执行缺省超时：120s——覆盖绝大多数同步工具；长时工具按
 *  ToolDefinition.timeoutMs 放大或置 0 交由调用方 signal。 */
export const TOOL_TIMEOUT_DEFAULT_MS = 120_000;
import { AUTHORED_SUMMARY_MAX, validateToolArgs, withToolDoc } from 'ac-tool-disclosure';
import type { ToolCall, ToolExecution, ToolDefinition, ToolPanelFrame, ToolResult, ToolTransform } from './contract.ts';

/** 内部登记形态：定义 + 注册方行名（fiber.name——注册即归属的副产物） */
interface ToolEntry {
  def: ToolDefinition;
  owner: string;
}

export class ToolsService extends Service {
  private defs = new Map<string, ToolEntry>();

  constructor(ctx: Context) {
    super(ctx, 'tools');
  }

  /**
   * 注册工具（fiber 归属：随调用方插件卸载自动回收）。
   * @returns effect disposer（一般无需手动调用）
   */
  register(def: ToolDefinition) {
    if (!def.name) throw new Error('工具注册缺少 name');
    if (this.defs.has(def.name)) throw new Error(`工具 "${def.name}" 已注册`);
    // 摘要超限：warn 不抛——选型摘要过长是质量信号不是契约破坏；
    // 投影仍原样采用（截 authored 摘要会切在半句）
    if (def.summary !== undefined && def.summary.length > AUTHORED_SUMMARY_MAX) {
      this.ctx.logger.warn(`工具 "${def.name}" summary ${def.summary.length} 字超上限 ${AUTHORED_SUMMARY_MAX}——模型常驻面应以一句话说清是什么 / 何时用`);
    }
    // this.ctx 经 tracker 指向调用方插件——owner 即注册行名（目录分组锚点；
    // 动态插件 fiber 的 runtime.name = manifest.name，同样自成一组）
    const owner = this.ctx.fiber.name;
    return this.ctx.fiber.effect(() => {
      this.defs.set(def.name, { def, owner });
      this.ctx.emit('tool/registered', def);
      return () => {
        this.defs.delete(def.name);
        this.ctx.emit('tool/unregistered', def.name);
      };
    }, `tools.register(${def.name})`);
  }

  get(name: string): ToolDefinition | undefined {
    return this.defs.get(name)?.def;
  }

  has(name: string): boolean {
    return this.defs.has(name);
  }

  list(): ToolDefinition[] {
    return [...this.defs.values()].map((e) => e.def);
  }

  /**
   * 目录视图：工具定义 + 注册方行名（UI 按来源行分组/折叠用；
   * owner 是框架侧事实，不进 ToolDefinition 契约——作者不声明）。
   */
  listWithOwner(): Array<ToolDefinition & { owner: string }> {
    return [...this.defs.values()].map((e) => ({ ...e.def, owner: e.owner }));
  }

  /** 单工具目录视图（权限门信任面：按注册方 origin 判可信度） */
  getWithOwner(name: string): (ToolDefinition & { owner: string }) | undefined {
    const entry = this.defs.get(name);
    return entry === undefined ? undefined : { ...entry.def, owner: entry.owner };
  }

  /**
   * 工具体执行 + 超时：race 承诺与计时器，超时即 abort 传入
   * signal 并返回失败结果。**不依赖工具体自查 signal**——同步/不检查
   * signal 的工具体（大文件同步解析、死循环）同样被打断，否则单步卡死
   * 整个壳（同壳化后子任务的同类风险并进父的威胁模型）。
   * 计时器恒清：race 落定（成功/失败/超时）都清，无定时器泄漏。
   */
  private async runWithTimeout(def: ToolDefinition, call: ToolCall): Promise<ToolResult> {
    const limit = def.timeoutMs !== undefined ? def.timeoutMs : TOOL_TIMEOUT_DEFAULT_MS;
    // 挂起交互类（ask_questions / 审批）**恒豁免**：等用户回答可以是几分钟
    // 到几小时，执行超时会把正常交互当卡死打断（requiresInteraction
    // 语义即「本工具会挂起等人」，与执行超时互斥）
    if (def.requiresInteraction === true) return def.execute(call.args ?? {}, call);
    if (!(limit > 0)) return def.execute(call.args ?? {}, call); // 0 / 负数 = 不限
    // 内部 signal 承接两路中止：超时（本层造）+ 调用方 signal（loop 的 abort）
    // ——工具体尊重 call.signal 即可优雅中止；不尊重也不影响 race 的收回
    const ctrl = new AbortController();
    const onOuterAbort = (): void => ctrl.abort(call.signal?.reason);
    if (call.signal !== undefined) {
      if (call.signal.aborted) ctrl.abort(call.signal.reason);
      else call.signal.addEventListener('abort', onOuterAbort, { once: true });
    }
    const wired: ToolCall = { ...call, signal: ctrl.signal };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => { ctrl.abort(new Error('tool timeout')); resolve('timeout'); }, limit);
    });
    try {
      const out = await Promise.race([Promise.resolve(def.execute(wired.args ?? {}, wired)), timeout]);
      if (out === 'timeout') {
        return {
          ok: false,
          // 文案面向模型：timeoutMs 是 ToolDefinition 字段，对调用方
          // 不可见不可改——不要提示模型「请声明 timeoutMs」（那个旋钮不存在）。
          // 可行动路径只有两条：拆分任务，或工具体自身的 background 形态。
          error: '工具执行超时（' + def.name + '，' + limit + 'ms）——已中断；请拆分为更短的调用，或改用该工具的后台/background 形态（若有）',
        };
      }
      return out;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      call.signal?.removeEventListener('abort', onOuterAbort);
    }
  }

  /**
   * 事件化执行链：
   *   waterfall tool/before-execute（veto：不调 next；改写：变异 execution.call 后 next()）
   *   → 工具体 → waterfall tool/transform-result（变换/替换最终结果）
   *   → emit tool/after-execute（通知的是变换后的结果；error 非空 = 工具体抛错）。
   * 工具体抛错不向上传播，收敛为 { ok: false, error }。
   */
  async execute(call: ToolCall): Promise<ToolResult> {
    const entry = this.defs.get(call.name);
    if (!entry) return { ok: false, error: `unknown tool: ${call.name}` };
    const def = entry.def;
    // 报错即文档：参数形状类失败（缺 required / enum
    // 错值 / additionalProperties:false 未知键——与 run_code 子调用前置校验
    // validateInvoke 同一实现）在 waterfall 之前拒绝：畸形调用不进权限门
    //（不弹审批卡）、不进工具体；错误内联该工具用法全文，模型下一步直接可修
    //（零额外轮次）。after-execute 照 emit——账本终值行 / 前端卡片不断链
    //（缺终值行才是断链；与 loop 越面拦截同形）。
    const invalid = validateToolArgs(def, call.args);
    if (invalid !== undefined) {
      const denied: ToolResult = { ok: false, error: withToolDoc(def, invalid) };
      this.ctx.emit('tool/after-execute', call, denied);
      return denied;
    }
    const execution: ToolExecution = { call };
    return this.ctx.waterfall('tool/before-execute', execution, async () => {
      const finalCall = execution.call; // 读取时机在拦截之后：改写生效
      // 开始通知：waterfall 放行后、工具体执行前
      // emit——与 after-execute 对称的 emit 面（before-execute 本体是拦截
      // 链不是广播面）。消费者：ws-bridge → 前端 run_code 子调用占位卡等。
      // 放行后必 emit：veto 路径不进本块（无「开始」事实）。
      this.ctx.emit('tool/started', finalCall);
      // 中央接线：工具体调 onProgress → 逐片 emit tool/progress，
      // 再委托调用方自挂的回调。包装对象传入工具体（不改写调用方对象）。
      // 结构化面板通道（cr-2118）：rev 单调递增——前端据此去重 / 丢弃迟到旧帧
      let panelRev = 0;
      const wired: ToolCall = {
        ...finalCall,
        onProgress: (chunk: string) => {
          // 进度链在高频回调（子进程 stdout data）里同步执行——
          // emit 已由 vendor 逐回调隔离；调用方自挂回调再兜一层，
          // 任何订阅者/回调抛错不得上窜为 uncaughtException
          this.ctx.emit('tool/progress', finalCall, chunk);
          try {
            finalCall.onProgress?.(chunk);
          } catch (err: unknown) {
            this.ctx.logger.error(err);
          }
        },
        panel: {
          patch: (frame: ToolPanelFrame) => {
            panelRev++;
            this.ctx.emit('tool/panel', finalCall, { ...frame, rev: panelRev });
          },
        },
      };
      const started = Date.now();
      let result: ToolResult;
      let error: unknown;
      try {
        result = await this.runWithTimeout(def, wired);
      } catch (err) {
        error = err;
        result = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      // 变换链：工具体产出 → 变换器改写 payload.result → 最终回填值；
      // error 随 payload 构造填充——events/contract 承诺的执行现场
      // 三件套（call/durationMs/error）缺一不可。
      const payload: ToolTransform = {
        call: finalCall,
        result,
        durationMs: Date.now() - started,
        ...(error !== undefined ? { error } : {}),
      };
      const final = await this.ctx.waterfall(
        'tool/transform-result',
        payload,
        async () => payload.result,
      );
      this.ctx.emit('tool/after-execute', finalCall, final, error, payload.durationMs);
      return final;
    });
  }
}

declare module '@agentchat/cordis' {
  interface Context {
    /** 工具注册中心（ac-tools 提供；各工具域行 inject 后注册） */
    tools: ToolsService;
  }
}
