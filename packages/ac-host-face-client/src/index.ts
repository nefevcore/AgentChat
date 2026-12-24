// ============================================================
// ac-host-face-client —— 宿主能力面壳侧管道行（cr-886 → cr-1114 → cr-1121 → cr-1934）
//
// cr-1934 归位（设计 run-level-slots §七-8）：骨架 = RPC 管道（契约缓存 / 对账重建 /
// singles·group Shim / 惰性连接），**零工具面**——宿主声明的工具（timer /
// update_agent_profile）由能力行 host-face-tools（同包 ./tools-row.ts，ac.rows）经管道
// 注册：注册归属能力行 fiber，Agent 不装该行 = 工具面无 timer（此前骨架行恒装 ⇒ 全员
// 可见，cr-1438 只能靠 gate.agents 打补丁）。管道暴露 ctx.hostFace 服务（fiber 归属随行）。
//
// boot 静态面 = 宿主写契约缓存（meta/host-face-contract.json——cr-1121
// 真动态化换源：宿主 discover 处理器现算聚合契约并原子落盘，本行 boot
// 同步段读缓存注册代理工具与 promise 段——不再依赖 core 常量〔已随注册
// 面聚合退役〕，新增宿主能力对新拉壳首 run 前可见）。缓存缺席/损坏 =
// 静态面空（冷启动盲窗如实出现），prepare 缝对账照常收敛——对账语义
// 与 cr-1114 相同。execute 内惰性连接（宿主缺席 = 调用时报可读错误，
// boot 不被阻塞）；注册即归属——随行卸载自动回收，无 boot 期异步链
// （cr-886 的 fiber 挂死教训是 then 回调脱域，同步注册无此问题）。
// prepare 缝职责保持「对账重建」：discover 契约与在册面 diff——恒等时
// 零操作；schema/段漂移或 invalidate 后重建对应面。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context, type Plugin } from '@agentchat/cordis';
import { socketPathFor } from 'ac-envelope-core';
import { HostFaceClient, type HostFaceContract, type HostFaceSectionSpec, type HostFaceToolSpec } from 'ac-host-face-core';
import type { LlmSlotArbiter } from 'ac-llm'; // 连接名额仲裁器形状（cr-2009；type-only——ctx.llm 服务经 ac-llm 模块增强）
import type { ToolSource, ToolSourceFace } from 'ac-tools';
import { resolveSectionPlacement } from 'ac-agent-loop';
import { widenToolsForGating } from 'ac-agents';

export const name = 'ac-host-face-client';

import type { ExtensionMeta } from 'ac-extension-core';
export { makeHostFaceToolsRow } from './tools-row.ts';

declare module '@agentchat/cordis' {
  interface Context {
    /** 宿主能力面管道（cr-1934）：骨架行提供、能力行 host-face-tools 消费 */
    hostFace: HostFacePipe;
  }
}
export const extension: ExtensionMeta = {
  name: 'host-face-client',
  label: '宿主能力面（壳侧）',
  description: 'boot 静态面 = 宿主写契约缓存（cr-1121 真动态：代理工具 + promise 段）+ singles/group Shim；prepare 缝对账重建（schema 漂移/invalidate）；宿主缺席时调用报可读错误',
  automatic: true,
};

export interface HostFaceClientRowOptions {
  dataRoot: string;
  /**
   * 本壳服务的 Agent id（cr-1438）：工具与段的 `gate.agents` 据此过滤——宿主声明的
   * 「只给这些 Agent」（如入向通道的判定者工具 / 段，判定者热切换后宿主重拉契约即生效）。
   * 菜单答「这个 Agent 装没装 host-face-tools 行」，gate 答宿主侧的按 Agent 收窄——两轴
   * 并存：cr-1934 前它掩盖的是「骨架恒装 ⇒ 全员可见」，那个病根已随能力行拆分消失，
   * gate 本身仍是宿主事实（设计 run-level-slots §8.1，cr-1937 事实修正）。
   */
  agentId?: string;
};

/** 代理工具执行面（能力行注册工具时拿到的桥） */
export interface HostFaceToolBridge {
  /** 惰性连接 + 远程执行；宿主缺席 = 可读错误，不阻塞 boot */
  execute(spec: HostFaceToolSpec, args: Record<string, unknown>, call: { agentId?: string; conversationId?: string; runId?: string; meta?: Record<string, unknown> }): Promise<{ ok: boolean; error?: string } | { ok: true; output: unknown }>;
}

/**
 * 宿主能力面管道服务（cr-1934）：骨架行提供、能力行消费——「能力调用（要返回值 / 依赖
 * 保证）→ Service 方法 + 消费方 inject」的归位形态。工具注册归属能力行 fiber（注册即归属，
 * 随行卸载回收）；对账重建经 onRebuild 通知能力行重拉契约（契约集是宿主事实，管道是单源）。
 */
export class HostFacePipe extends Service {
  private readonly options: HostFaceClientRowOptions;
  private client: HostFaceClient | undefined;
  private tools: HostFaceToolSpec[] = [];
  private rebuildListeners = new Set<() => void>();
  constructor(ctx: Context, options: HostFaceClientRowOptions) {
    super(ctx, 'hostFace');
    this.options = options;
  }
  /** 管道行 apply 内接线（client 由管道持有；惰性连接语义不变） */
  attach(client: HostFaceClient): void {
    this.client = client;
  }
  /** 当前工具契约（boot 静态面 = 缓存；首 run 对账后 = 宿主 discover 结果；缺席 = 空面） */
  currentTools(): HostFaceToolSpec[] {
    return this.tools;
  }
  /** 工具契约换新（对账基准面 = 本快照；同时通知能力行重拉——段不在此，住管道行自管） */
  setTools(tools: HostFaceToolSpec[]): void {
    this.tools = tools;
    for (const l of [...this.rebuildListeners]) l();
  }
  /** 对账重建通知（能力行据此 dispose 在册代理、按新契约重注册）——返回取消订阅 */
  onRebuild(listener: () => void): () => void {
    this.rebuildListeners.add(listener);
    return () => { this.rebuildListeners.delete(listener); };
  }
  gateAllows(spec: { gate?: { agents?: string[] } }): boolean {
    const g = spec.gate;
    return g?.agents === undefined || this.options.agentId === undefined || g.agents.includes(this.options.agentId);
  }

  /**
   * LLM 连接名额仲裁器（cr-2009）：桥 ctx.llm ↔ 宿主 slot 机制帧。宿主不可达（缺席 /
   * 重启中 / 断连）= acquire 返回 undefined——LlmService 只持本地名额（fail-open：宿主
   * 缺席不该让模型调用失败，降级为 cr-2008 的进程内闸）；排队中被中止 → 撤销宿主侧等待
   * 并以中止原因拒绝。宿主侧的陈旧名额（换代 / 断连）不在账——release 即 no-op。
   */
  slotArbiter(): LlmSlotArbiter {
    const client = this.client;
    if (client === undefined) throw new Error('[host-face-client] 管道未接线');
    const address = socketPathFor(this.options.dataRoot, 'host-face');
    const prefix = Math.random().toString(36).slice(2, 8);
    let seq = 0;
    let warned = false;
    const warnUnreachable = (err: unknown): void => {
      if (warned) return;
      warned = true;
      this.ctx.logger.warn('[host-face-client] 宿主不可达——LLM 连接名额回落本地闸（跨壳额度暂不共享）: ' + String(err instanceof Error ? err.message : err));
    };
    return {
      acquire: async (provider, max, signal) => {
        if (signal?.aborted) throw signal.reason;
        try {
          await client.connect(address);
        } catch (err) {
          warnUnreachable(err);
          return undefined;
        }
        warned = false;
        const waiterId = prefix + '-' + (++seq).toString(36);
        const pending = client.acquireSlot(provider, max, waiterId);
        // 中止与准许竞速：中止即刻拒绝（不等宿主的「已撤销」回帧——回帧丢失 / 宿主卡住不该让中止挂起）；
        // 撤销未赶上准许时归还这名额
        let rejectAbort: ((err: unknown) => void) | undefined;
        const aborted = new Promise<never>((_resolve, reject) => { rejectAbort = reject; });
        const onAbort = (): void => {
          client.cancelSlot(waiterId);
          void pending.then((leaseId) => { if (leaseId !== null) client.releaseSlot(leaseId); }, () => {});
          rejectAbort!(signal!.reason);
        };
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
        try {
          const leaseId = await (signal === undefined ? pending : Promise.race([pending, aborted]));
          if (leaseId === null) throw signal?.reason ?? new Error('LLM 连接名额排队被撤销');
          return () => client.releaseSlot(leaseId);
        } catch (err) {
          if (signal?.aborted) throw signal.reason;
          warnUnreachable(err); // 传输失败（断连）≠ 中止：fail-open
          return undefined;
        } finally {
          signal?.removeEventListener('abort', onAbort);
        }
      },
      limitChanged: (provider, max) => client.setSlotLimit(provider, max ?? null),
    };
  }
  bridge(): HostFaceToolBridge {
    const client = this.client;
    if (client === undefined) throw new Error('[host-face-client] 管道未接线');
    const dataRoot = this.options.dataRoot;
    return {
      async execute(spec, args, call) {
        try {
          await client.connect(socketPathFor(dataRoot, 'host-face'));
        } catch (err) {
          return { ok: false, error: '宿主能力面不可达（宿主进程缺席或重启中）——' + String(err instanceof Error ? err.message : err) };
        }
        const r = await client.execute(spec.name, args, {
          agentId: call.agentId,
          conversationId: call.conversationId,
          ...(call.runId !== undefined ? { runId: call.runId } : {}),
          ...(call.meta !== undefined ? { meta: call.meta } : {}),
        });
        if (!r.ok) return { ok: false, error: r.error ?? '远程执行失败' };
        return { ok: true, output: r.result ?? {} };
      },
    };
  }
}

/** 契约缓存读面（宿主写 meta/host-face-contract.json——cr-1121 boot 静态面数据源；缺席/损坏 = null） */
export function readContractCache(dataRoot: string): HostFaceContract | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(path.join(dataRoot, 'meta', 'host-face-contract.json'), 'utf-8'));
    if (raw === null || typeof raw !== 'object') return null;
    const v = raw as { version?: unknown; tools?: unknown; sections?: unknown };
    return v.version === 1 && Array.isArray(v.tools) && Array.isArray(v.sections) ? v as HostFaceContract : null;
  } catch {
    return null;
  }
}

/** singles 判定 Shim（ctx.get('singles') 消费口——数据根直读 .singles-registry.json） */
class SinglesShim extends Service {
  private dataRoot: string;
  constructor(ctx: Context, dataRoot: string) {
    super(ctx, 'singles');
    this.dataRoot = dataRoot;
  }
  get(conversationId: string): unknown {
    try {
      // cr-973 迁 meta/sessions/（cr-998 修正：旧 viewer 位是迁移前残留，
      // 自 cr-973 起恒 miss——壳侧 singles 判定失效）
      const raw = JSON.parse(fs.readFileSync(
        path.join(this.dataRoot, 'meta', 'sessions', '.singles-registry.json'), 'utf-8'),
      ) as { entries?: Record<string, unknown> };
      return raw.entries !== undefined && conversationId in raw.entries ? { id: conversationId } : undefined;
    } catch {
      return undefined;
    }
  }
}

/** group 查询 Shim（ctx.get('group') 消费口——groups/<gid>/group.json 直读） */
class GroupShim extends Service {
  private dataRoot: string;
  constructor(ctx: Context, dataRoot: string) {
    super(ctx, 'group');
    this.dataRoot = dataRoot;
  }
  get(gid: string): { id: string; name: string; members: string[] } | undefined {
    // 元数据已迁第二层（meta/groups/<gid>/group.json）；兼容窗回落旧位置
    for (const file of [path.join(this.dataRoot, 'meta', 'groups', gid, 'group.json'),
      path.join(this.dataRoot, 'groups', gid, 'group.json')]) {
      try {
        const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as {
          id?: string; name?: string; members?: unknown;
        };
        if (typeof raw.name !== 'string' || !Array.isArray(raw.members)) return undefined;
        return { id: gid, name: raw.name, members: raw.members.filter((m): m is string => typeof m === 'string') };
      } catch { /* 试下一位置 */ }
    }
    return undefined;
  }
}

/** 段位解析失败 → null 拒装（warn + 跳过，不阻塞壳 boot）。解析口径与宿主注册面
 * contribute 同源（resolveSectionPlacement，cr-1953 源头已 throw）——此处保留为
 * 第二道防线：契约缓存 / ipc 载荷可能来自旧宿主代或被手改 */
function placementOrNull(name: string, order: number | undefined): number | null {
  try {
    return resolveSectionPlacement(name, order);
  } catch {
    return null;
  }
}

/** 声明式门控展开：gate → provider（widenToolsForGating 展开面 + singles 判定） */
function sectionProvider(
  ctx: Context,
  spec: HostFaceSectionSpec,
): (request: { agent?: string; conversationId?: string; tools?: string[] }) => string {
  return (request) => {
    const gate = spec.gate;
    if (gate !== undefined) {
      // cr-1438：按 Agent 门控（动态——判定者热切换后新判定者立即拿到段）
      if (gate.agents !== undefined && (request.agent === undefined || !gate.agents.includes(request.agent))) return '';
      if (gate.notSingle === true) {
        const singles = ctx.get('singles', false) as { get(id: string): unknown } | undefined;
        if (request.conversationId !== undefined && singles?.get(request.conversationId) !== undefined) return '';
      }
      if (gate.toolsAll !== undefined || gate.toolsAny !== undefined) {
        const names = new Set(widenToolsForGating(ctx, request.agent, request.conversationId, request.tools));
        if (gate.toolsAll !== undefined && !gate.toolsAll.every((t) => names.has(t))) return '';
        if (gate.toolsAny !== undefined && !gate.toolsAny.some((t) => names.has(t))) return '';
      }
    }
    return spec.text;
  };
}

/** spec 等价判定（对账用——工具 name / description / parameters / gate 逐字段比对；gate 入比对：判定者热切换只改 gate.agents，名集不变也要重建） */
function toolSpecEquals(a: HostFaceToolSpec, b: HostFaceToolSpec): boolean {
  return a.name === b.name && a.description === b.description
    && JSON.stringify(a.parameters) === JSON.stringify(b.parameters)
    && JSON.stringify(a.gate) === JSON.stringify(b.gate);
}

function sectionSpecEquals(a: HostFaceSectionSpec, b: HostFaceSectionSpec): boolean {
  return a.name === b.name && a.text === b.text && a.order === b.order
    && JSON.stringify(a.gate) === JSON.stringify(b.gate);
}

/**
 * ToolSource 契约实现（cr-1114 批2 改动 10；cr-1121 换源）：host-face 的
 * 声明面收口。bootFace = 宿主写契约缓存投影（零 ipc）；discover = ipc
 * 拉宿主注册面聚合契约（宿主缺席 reject，调用方降级为上态面）。行的
 * apply 内部走同一缓存/同一 client 实例——本导出是契约面的官方入口
 * （诊断/审计/对账消费），不引入第二套注册路径。
 */
export function hostFaceToolSource(dataRoot: string): ToolSource & { close(): void } {
  const client = new HostFaceClient();
  return {
    source: 'host-face',
    bootFace: (): ToolSourceFace[] => {
      const cached = readContractCache(dataRoot);
      return cached === null ? [] : cached.tools.map((s) => ({
        name: s.name,
        description: s.description,
        parameters: s.parameters,
      }));
    },
    discover: async (): Promise<ToolSourceFace[]> => {
      await client.connect(socketPathFor(dataRoot, 'host-face'));
      const contract = await client.discover();
      return contract.tools.map((s) => ({ name: s.name, description: s.description, parameters: s.parameters }));
    },
    close: () => client.close(),
  };
}

export function makeHostFaceClientRow(options: HostFaceClientRowOptions): Plugin {
  return {
    name: 'ac-host-face-client',
    // tools 进 inject：对账 diff 读注册面（tools/source-changed 事件目录）+ 能力行
    // host-face-tools 经 ctx.hostFace 注册（cr-886 实测：缺此声明 register 挂死）。
    // 本行零工具面（cr-1934）：工具注册归属能力行 fiber。
    // llm（cr-2009）：连接名额仲裁器注册进 ctx.llm——骨架行恒装，限流是 maxConcurrent 的正确实现而非可选能力面。
    inject: ['agentLoop', 'tools', 'llm'],
    apply(ctx: Context) {
      const client = new HostFaceClient();
      const pipe = new HostFacePipe(ctx, options);
      pipe.attach(client);
      ctx.llm.setSlotArbiter(pipe.slotArbiter()); // 注册归属本行 fiber，卸载自动撤销
      // facts Shim 无条件先建（apply 同步段——行自身 fiber 域）：Shim 是数据根
      // 直读，不依赖宿主进程在场；契约 facts 字段只是「宿主保证注册表可达」的声明。
      // 本地行已提供同名服务时跳过（本地优先）。
      if (ctx.get('singles', false) === undefined) new SinglesShim(ctx, options.dataRoot);
      if (ctx.get('group', false) === undefined) new GroupShim(ctx, options.dataRoot);
      let disposers: Array<() => void> = [];
      // 在册段 spec（对账基准面）——boot 注册壳内无 owner 段；工具基准面 = 管道快照（pipe.currentTools）
      let liveSectionSpecs: HostFaceSectionSpec[] = [];

      const registerSection = (spec: HostFaceSectionSpec): void => {
        const order = placementOrNull(spec.name, spec.order);
        if (order === null) {
          ctx.logger.warn('[host-face-client] 契约段位无法解析（词形/越界/缺 order），拒装: ' + spec.name);
          return;
        }
        // 同名段在册的两种来由分开处理（cr-1953：不再 catch-all 吞错——registerPromptSection
        // 的其它 throw 原样上抛）：① 本行已注册过同名 = 契约内重名（旧宿主代 / 手改缓存）
        // → warn 拒装后者；② 本地 owner 行已注册 → 本地优先，宿主补位段跳过（cr-1114 语义）。
        if (ctx.agentLoop.hasPromptSection(spec.name)) {
          if (liveSectionSpecs.some((s) => s.name === spec.name)) {
            ctx.logger.warn('[host-face-client] 契约段重名，后者拒装: ' + spec.name);
          }
          return;
        }
        const d = ctx.agentLoop.registerPromptSection({
          name: spec.name,
          order,
          text: sectionProvider(ctx, spec),
        }, 'ac-host-face-client');
        disposers.push(d);
        liveSectionSpecs.push(spec);
      };

      // —— boot 静态面（cr-1114 批1 承诺面 → cr-1121 换缓存源）：宿主写契约
      // 缓存缺席（宿主从未起过）= 静态面空——冷启动盲窗如实，prepare 缝对账
      // 收敛（与 MCP 无缓存同款取舍）。工具面经 ctx.hostFace 交能力行（cr-1934）。
      const cached = readContractCache(options.dataRoot);
      if (cached !== null) {
        pipe.setTools(cached.tools);
        // 段静态面只收 promise 段（恒真静态文本——宿主贡献行自报标记）；
        // 本地 owner 段（TERMINOLOGY/GUIDELINES_COLLAB——messaging-tools）不进
        // boot 面：骨架行先装先占位会饿死本地 owner 的 fail-loud 注册
        // （实测事故：messaging-tools 装配抛段名已注册 → 整壳 boot 失败）。
        // 非 promise 段的对账补位在 applyReconcile 承载（行集不含
        // messaging-tools 时 catch 静默跳过 = 兜底语义保持）。
        for (const spec of cached.sections) {
          if (spec.promise === true) registerSection(spec);
        }
      }

      // —— 对账重建（prepare 缝——run() 入口第一拍）：discover 拉取契约与在册
      // 静态面 diff——恒等零操作；漂移（schema 变/invalidate/重连）重建对应面。
      let pending: Promise<void> | null = null;
      let hostSeen = false; // 从未见宿主 → 每 run 重试首连（connect ENOENT 开销极小）；
                              // 见过之后掉线 = 保持上态，重连成功走 onInvalidate 排队对账
      let reconcileQueued = false; // invalidate 置位——下一 run 边界重拉对账

      const applyReconcile = (contract: HostFaceContract): void => {
        // 工具对账（cr-1114 批2 事件载荷——与 MCP 对账同构的 tools/source-changed，消费方无
        // per-source 分支）：基准面 = 管道快照（上次 boot 缓存 / 对账结果）。增删 / spec 漂移
        //（schema、gate.agents）任一命中即重建——能力行据 onRebuild 按新契约重注册，
        // 名集比对不够（cr-1937 修：cr-1934 拆行后只比名，description / parameters 漂移漏检）。
        const prev = pipe.currentTools();
        const beforeNames = new Set(prev.map((t) => t.name));
        const nextNames = new Set(contract.tools.map((t) => t.name));
        const diff = {
          added: contract.tools.filter((t) => !beforeNames.has(t.name)).map((t) => t.name),
          removed: prev.filter((t) => !nextNames.has(t.name)).map((t) => t.name),
          changed: contract.tools.filter((t) => {
            const old = prev.find((p) => p.name === t.name);
            return old !== undefined && !toolSpecEquals(t, old);
          }).map((t) => t.name),
        };
        if (diff.added.length > 0 || diff.removed.length > 0 || diff.changed.length > 0) {
          // 段整体重建（段注册面无定向 dispose 索引——只能整体；与工具面同批换新）
          for (const d of disposers.splice(0)) d();
          liveSectionSpecs = [];
          pipe.setTools(contract.tools);
          for (const spec of contract.sections) registerSection(spec);
          ctx.emit('tools/source-changed', { source: 'host-face', ...diff });
          return;
        }
        // sections 对账：承诺面外新段注册补位；既有段 spec 漂移重建
        for (const spec of contract.sections) {
          const live = liveSectionSpecs.find((s) => s.name === spec.name);
          if (live === undefined) {
            registerSection(spec);
          } else if (!sectionSpecEquals(spec, live)) {
            // 段 spec 漂移：段整体重建（段注册面无定向 dispose 索引——只能整体；
            // 工具面住能力行、契约未变则不触碰）
            for (const d of disposers.splice(0)) d();
            liveSectionSpecs = [];
            for (const s of contract.sections) registerSection(s);
            return;
          }
        }
      };


      const reconcile = (): Promise<void> => {
        if (pending !== null) return pending;
        const address = socketPathFor(options.dataRoot, 'host-face');
        pending = client.connect(address)
          .then(() => client.discover())
          .then((contract) => {
            applyReconcile(contract);
            hostSeen = true;
            reconcileQueued = false;
          })
          .catch((err) => {
            if (!hostSeen) {
              ctx.logger.info('[host-face-client] 宿主能力面缺席（静态面在册，调用时按需连接）: ' + String(err instanceof Error ? err.message : err));
            } else {
              ctx.logger.warn('[host-face-client] discover 失败，代理面保持上态: ' + String(err instanceof Error ? err.message : err));
            }
          })
          .finally(() => { pending = null; });
        return pending;
      };

      // invalidate / 重连成功 → 排队对账，下一 run 边界执行（不在通知链里注册——fiber 域外）
      client.onInvalidate = () => { reconcileQueued = true; };

      // cr-944 P2b：prepare 缝——run() 入口第一拍。首 run 触发首连对账（发现
      // 集与承诺面恒等时零操作）；invalidate 后重拉。宿主离线时 prepare 抛错由
      // agentLoop 放行（软降级）——静态面已在册，工具调用时按需连接。
      ctx.agentLoop.registerSectionPrepare(async () => {
        if (reconcileQueued || !hostSeen) await reconcile();
      }, 'ac-host-face-client');

      ctx.fiber.effect(() => {
        return () => {
          for (const d of disposers.splice(0)) d();
          client.close();
        };
      }, 'host-face-client.lifecycle');
    },
  } satisfies Plugin;
}
