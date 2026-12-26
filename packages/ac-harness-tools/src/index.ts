// ============================================================
// ac-harness-tools —— harness 委托工具行（run_harness）
//
// harness 桥接方案 B（docs/harness-bridge-plan.md）：把完整任务委托给
// 本地 CLI harness（Claude Code / Codex CLI——订阅额度复用，AgentChat
// 侧零 API key 管理）。算法住 ac-harness-core 纯库；本行只做注册胶水
// 与权限/并发/生命周期编排。
//
// 门禁面：
//   · 装载 = 菜单轴（harness-tools 能力行在集才注册；tag 门禁词已全链退役）
//   · needPermission（真实子进程 + 外部模型计费——base 档审批）
//   · 会话开关已退役（cr-1094 整键退役——harnessTier 原为壳内 registerKey
//     注册的键，宿主侧键目录不可见〔双树裂痕〕且 disabled 臂实为唯一活闸；
//     会话级禁用改由 Agent 行卸载表达，run_harness 工具本体保留）。
//   · 续接凭据链（cr-345 修复）：gateway 捕获 started 事件会话 id 回填
//     terminal → run_harness 成功后 recordSession 持久化 → 同会话下次
//     委托 resume=auto 自动续接（cr-279 承诺自此生效）
//   · 沙箱两档收死（plan 只读 / workspace-write），无 full 档
//   · agent 维互斥（同 Agent 同时仅一个 harness run）+ 全局上限
// ============================================================
import * as path from 'node:path';
import type { Context } from '@agentchat/cordis';
import type {} from 'ac-tools'; // ctx.tools 服务类型增强（type-only）
import { runGateway, claudeCodeAdapter, codexAdapter, type HarnessAdapter, type HarnessRunResult } from 'ac-harness-core';
import { sessionRunKeyOf, recordSession } from './sessions.ts';
import type { ExtensionMeta } from 'ac-extension-core';

export const name = 'ac-harness-tools';

// ── 扩展自述（A1 注册制目录：ac-web-api 扫 cordis registry 读取本声明）──
export const extension: ExtensionMeta = {
  name: 'harness-tools',
  label: 'Harness 委托',
  description: 'run_harness 工具：把完整任务委托给本地 CLI harness（Claude Code/Codex）执行，终稿回流（沙箱两档 + agent 维互斥）',
  automatic: true,
  // 无 fields：maxConcurrent/defaultTimeoutMs/gateways/enabled 是行配置（cordis.yml），
  // 不走 settings 面——假配置面撤除（sap-adt config-layer-bug 同款裁决）。
};

/** 网关 id（= run_harness 的 harness 枚举值） */
export type HarnessGatewayId = 'claude-code' | 'codex';

/**
 * 网关表——id → 适配器 + 缺省命令：schema 枚举 / 校验 / 命令解析 / 适配器选择单源
 * （cr-2033：加网关只加一行；此前枚举、三元式与缺省命令三处手写）
 */
const GATEWAYS: Record<HarnessGatewayId, { adapter: HarnessAdapter; command: string }> = {
  'claude-code': { adapter: claudeCodeAdapter, command: 'claude' },
  'codex': { adapter: codexAdapter, command: 'codex' },
};
const GATEWAY_IDS = Object.keys(GATEWAYS) as HarnessGatewayId[];

export interface HarnessToolsRowOptions {
  /** 全局停用（缺省启用） */
  enabled?: boolean;
  /** 全局并发上限（缺省 2；超出报忙不排队） */
  maxConcurrent?: number;
  /** 看门狗缺省毫秒（缺省 600000） */
  defaultTimeoutMs?: number;
  /** 网关命令覆盖（缺省 PATH 解析：claude / codex） */
  gateways?: Partial<Record<HarnessGatewayId, { command: string; enabled?: boolean }>>;
}

const DEFAULT_TIMEOUT_MS = 600000;
const DEFAULT_MAX_CONCURRENT = 2;
/** 过程事件摘要上限（notices 有界——防大 run 撑爆上下文） */
const NOTICES_MAX = 20;

export const inject = ['tools'];

export function apply(ctx: Context, options: HarnessToolsRowOptions = {}) {
  const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const commandOf = (gw: HarnessGatewayId): { command: string; enabled: boolean } => {
    const override = options.gateways?.[gw];
    return {
      command: override?.command ?? GATEWAYS[gw].command,
      enabled: override?.enabled !== false,
    };
  };

  // 并发纪律（D4）：agent 维互斥（内存表）+ 全局上限；占线报忙不排队
  const busyAgents = new Set<string>();
  let inFlight = 0;

  ctx.tools.register({
    name: 'run_harness',
    needPermission: true,
    // 执行超时交本行自管（cr-1384）：工具自带 maxMs（缺省 10 分钟）并下传
    // signal——外层 120s race 会提前掐断合法的长委托
    timeoutMs: 0,
    description:
      '把一个完整任务委托给本地 CLI harness（Claude Code / Codex CLI）执行：harness 全权跑自己的 agent 循环（工具/文件/命令），终稿作为本工具结果回流。harness 使用自己的登录凭证（订阅额度），无需 API key。task 必须是自足完整的委托任务书（把背景、目标、产出要求全部写进 task）；同会话非首次委托默认续接上次 harness 会话（resume=auto——上下文已延续，task 只写增量即可）。工作目录缺省为本 Agent 的专属空间 files/<id>/harness/。沙箱两档：plan（只读分析）/ workspace-write（可写工作区，Codex 保持默认禁网）。长任务建议显式放宽 timeout_ms（缺省 10 分钟）。同一 Agent 同时仅一个 harness run（占线报忙）。',
    parameters: {
      type: 'object',
      properties: {
        harness: { type: 'string', enum: GATEWAY_IDS, description: '目标 harness 网关（' + GATEWAY_IDS.join(' / ') + '）' },
        task: { type: 'string', description: '完整委托任务书（原样作为 prompt 传入——自足完整，含背景/目标/产出要求）' },
        cwd: { type: 'string', description: '工作目录（相对 Agent 专属空间解析；缺省 files/<agentId>/harness/）' },
        sandbox: { type: 'string', enum: ['plan', 'workspace-write'], description: '沙箱档（plan=只读分析；workspace-write=可写工作区；无更高档）' },
        model: { type: 'string', description: 'harness 侧模型覆盖（可选，走 harness 自己的模型名）' },
        timeout_ms: { type: 'number', description: '看门狗超时毫秒（缺省 600000；长任务显式放宽）' },
        resume: { type: 'string', enum: ['auto', 'new'], description: '会话续接（P2）：auto=有本会话上次成功的 runKey 则续接 harness 侧会话（上下文延续，task 可只写增量）；new=强制新会话。续接凭据过期时 harness 报错，改 new 重试即可' },
      },
      required: ['harness', 'task'],
    },
    async execute(args, call) {
      if (options.enabled === false) {
        return { ok: false, error: 'run_harness 已被本行配置停用' };
      }

      const gw = GATEWAY_IDS.find((id) => id === args.harness);
      if (gw === undefined) {
        return { ok: false, error: '未知 harness "' + String(args.harness) + '"（可选：' + GATEWAY_IDS.join(', ') + '）' };
      }
      const gateway = commandOf(gw);
      if (!gateway.enabled) {
        return { ok: false, error: '网关 ' + gw + ' 已在行配置中停用（gateways.' + gw + '.enabled=false）' };
      }
      const task = typeof args.task === 'string' ? args.task.trim() : '';
      if (!task) {
        return { ok: false, error: 'task 不能为空——委托任务书是唯一信息载体（背景/目标/产出要求全部写进 task）' };
      }

      // cwd 解析：缺省 Agent 专属空间 files/<id>/harness/（workspace 行缺席或无执行身份
      // → 进程 cwd 兜底）；workspace 相对路径解析
      const workspace = ctx.get('workspace', false) as
        | { sandboxWorkdir(agentId: string | undefined, conversationId?: string): string | undefined }
        | undefined;
      const base = workspace?.sandboxWorkdir(call.agentId, call.conversationId) ?? process.cwd();
      const cwdArg = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : undefined;
      const cwd = path.resolve(base, cwdArg ?? path.join('harness', ''));

      const sandbox = args.sandbox === 'plan' ? 'plan' as const : 'workspace-write' as const;
      const maxMs = typeof args.timeout_ms === 'number' && args.timeout_ms > 0 ? args.timeout_ms : defaultTimeoutMs;
      const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim() : undefined;

      // 会话续接（P2）：resume=auto（缺省）查 Agent 专属空间映射表——同会话同网关的
      // 上次成功 runKey；new 或无记录 = 新会话。映射表恒住基准根的 harness/ 子
      // 目录，不随显式 cwd 漂移——cwd 只是工作目录，凭据是 Agent 的（cr-345）。
      const resumeMode = args.resume === 'new' ? 'new' as const : 'auto' as const;
      const agentDir = base; // 恒基准根（修复前 dirname(cwd) 随显式 cwd 漂移——键位漂移即凭据丢失）
      const resumeKey = resumeMode === 'auto'
        ? sessionRunKeyOf(agentDir, call.conversationId, gw)
        : undefined;

      // 并发闸（agent 维互斥 + 全局上限；报忙不排队——模型自行决定等待策略）
      const agentKey = call.agentId ?? '<host>';
      if (busyAgents.has(agentKey)) {
        return { ok: false, error: '本 Agent 已有一个 harness run 在执行（agent 维互斥）——等它完成后再委托。' };
      }
      if (inFlight >= maxConcurrent) {
        return { ok: false, error: 'harness 全局并发已满（' + maxConcurrent + '）——稍后再试或减小任务粒度。' };
      }
      busyAgents.add(agentKey);
      inFlight++;

      // 过程事件直播（onProgress）+ notices 摘要（有界）
      const notices: string[] = [];
      const pushNotice = (line: string) => {
        if (notices.length < NOTICES_MAX) notices.push(line);
        else if (notices.length === NOTICES_MAX) notices.push('…[后续事件省略]');
      };
      try {
        const result: HarnessRunResult = await runGateway(
          GATEWAYS[gw].adapter,
          gateway.command,
          { prompt: task, cwd, sandbox, model, maxMs, signal: call.signal, ...(resumeKey !== undefined ? { resumeKey } : {}) },
          {
            onEvent(e) {
              if (e.kind === 'started') {
                const line = `已启动（${e.model ?? gw}${e.runKey ? '，runKey=' + e.runKey : ''}）`;
                pushNotice(line);
                call.onProgress?.(line);
              } else if (e.kind === 'notice') {
                pushNotice(e.label);
                call.onProgress?.(e.label);
              } else {
                // delta / reasoning（codex 思考流）——文本直播
                call.onProgress?.(e.text);
              }
            },
          },
        );
        // 成功即记续接凭据（失败/超时/中止不覆盖——上次成功凭据保留）；无会话上下文不记
        if (result.ok && result.finish === 'stop' && result.runKey !== undefined && call.conversationId !== undefined) {
          recordSession(agentDir, call.conversationId, { gateway: gw, runKey: result.runKey, ts: Date.now() });
        }
        return {
          ok: result.ok,
          output: {
            ok: result.ok,
            text: result.text,
            finish: result.finish,
            ...(resumeKey !== undefined ? { resumed: true } : {}),
            ...(result.runKey !== undefined ? { runKey: result.runKey } : {}),
            ...(result.usage !== undefined ? { usage: result.usage } : {}),
            ...(result.stats !== undefined ? { stats: result.stats } : {}),
            ...(notices.length ? { notices } : {}),
          },
          ...(result.ok ? {} : { error: result.text }),
        };
      } finally {
        busyAgents.delete(agentKey);
        inFlight--;
      }
    },
  });
}
