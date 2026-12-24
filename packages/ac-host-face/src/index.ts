// ============================================================
// ac-host-face —— 宿主能力面行（cr-886 → cr-1121）
//
// ipc 端点 socketPathFor(dataRoot, 'host-face')：discover → 契约全量；
// execute → 远程工具执行（贡献行 executor 路由）；invalidate → 单向
// 失效通知（注册面变更时广播——壳收到后重拉 discover）。
//
// cr-1121 真动态化：契约 = HostFaceRegistry 注册面聚合——贡献行在宿主
// apply 内向 registry 自报 tools/sections/executor，host-face 行不再
// 持有工具清单（摘贡献行 = 该面从契约消失，双闸之宿主闸随行搬走）。
// 注册即归属：贡献行卸载由 cordis 自动回收，无需 dispose 代码。
//
// 契约缓存（meta/host-face-contract.json）：discover 处理器现算契约并
// 原子落盘——壳侧 boot 静态面数据源（首 boot 后零盲窗；壳侧对账语义
// 不变——缓存陈旧由 prepare 缝 discover 对账修正）。写失败不阻断
// discover（缓存 = 加速面，非一致性承重件）。
//
// cr-2009 连接名额仲裁：slot-* 机制帧不经注册面（不是模型工具、不进契约），
// 行内 SlotArbiter 直接处理——按连接（提供商）计在途与 FIFO 排队；peer = 壳
// 连接 socket，断连即回收它的全部名额与排队（壳硬死不占满连接）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Socket } from 'node:net';
import { Service, type Context, type Plugin } from '@agentchat/cordis';
import { listenIpcConns, socketPathFor, encodeFrame } from 'ac-envelope-core';
import { corrIdOf, SlotArbiter, type HostFaceFrame, type HostFaceContract, type HostFaceSectionSpec, type HostFaceToolSpec, type HostToolExecutor, type HostToolIdentity } from 'ac-host-face-core';
// 段位解析与壳侧 host-face-client 同一导出（SECTION_ORDER 惯例表同源，cr-1953）
import { resolveSectionPlacement } from 'ac-agent-loop';

export const name = 'ac-host-face';

import type { ExtensionMeta } from 'ac-extension-core';
export const extension: ExtensionMeta = {
  name: 'host-face',
  label: '宿主能力面',
  description: 'ipc 契约端点（discover/execute/invalidate）+ 宿主能力贡献注册面（cr-1121 真动态：契约 = 注册面聚合，宿主写契约缓存供壳 boot 静态面）',
  automatic: true,
};

export interface HostFaceRowOptions {
  dataRoot: string;
}

// —— 内置贡献行（cr-1121）：宿主侧能力行向注册面自报——第三方宿主行同 API ——
export { makeTimerFaceRow } from './timer-face.ts';
export { makeProfileFaceRow } from './profile-face.ts';

/** 贡献注册形状（宿主侧贡献行 → registry）。工具名 / 段名在注册面内须唯一——跨贡献撞名 = execute 路由歧义 / 壳侧同名段被吞，contribute throw（cr-1953） */
export interface HostFaceContribution {
  tools: HostFaceToolSpec[];
  sections: HostFaceSectionSpec[];
  executor: HostToolExecutor;
}


/** 契约缓存落点（宿主写壳读——meta/ 第二层寄居） */
export function contractCachePath(dataRoot: string): string {
  return path.join(dataRoot, 'meta', 'host-face-contract.json');
}

/** 原子写 JSON（tmp + rename） */
function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf-8');
  fs.renameSync(tmp, file);
}

/**
 * 宿主能力贡献注册面（服务键 'hostFaceRegistry'）。贡献行 apply 内
 * ctx.get('hostFaceRegistry') 拿面注册——注册即归属（disposer 由
 * fiber effect 归属贡献行 fiber），卸载自动回收；每次变更落契约缓存
 * + invalidate 广播。
 */
export class HostFaceRegistry extends Service {
  private entries = new Map<string, HostFaceContribution>();
  private cacheFile: string;
  private broadcast: () => void;

  /** @internal 行装配注入（invalidate 广播口） */
  bindBroadcast(broadcast: () => void): void {
    this.broadcast = broadcast;
  }

  constructor(ctx: Context, options: HostFaceRowOptions) {
    super(ctx, 'hostFaceRegistry');
    this.cacheFile = contractCachePath(options.dataRoot);
    this.broadcast = () => {};
  }

  /** 聚合契约（discover 数据源——always-live 现算，facts 恒宿主全集） */
  contract(): HostFaceContract {
    const tools: HostFaceToolSpec[] = [];
    const sections: HostFaceSectionSpec[] = [];
    for (const contribution of this.entries.values()) {
      tools.push(...contribution.tools);
      sections.push(...contribution.sections);
    }
    return { version: 1, tools, sections, facts: ['singles', 'group'] };
  }

  /** 按名路由执行（宿主闸 = 贡献行 executor 自带：admin 复查/服务在场判） */
  execute(ctx: Context, tool: string, args: Record<string, unknown>, identity: HostToolIdentity): { ok: boolean; result?: unknown; error?: string } | Promise<{ ok: boolean; result?: unknown; error?: string }> {
    for (const contribution of this.entries.values()) {
      if (contribution.tools.some((t) => t.name === tool)) {
        return contribution.executor(ctx, args, identity);
      }
    }
    return { ok: false, error: '未知远程工具: ' + tool };
  }

  /**
   * 重同步契约（cr-1438）：贡献项内部可变字段（如 gate.agents）变更后调用——
   * 让契约缓存重写 + invalidate 广播，壳侧重 discover。无需拆行重装。
   */
  resync(): void {
    this.sync();
  }

  /**
   * 契约不变量（cr-1953）：段位可解析（与壳侧消费面同一函数——壳侧必拒装的段不进
   * 契约）；工具名 / 段名在注册面内唯一（跨贡献撞名 = execute 路由歧义 / 壳侧同名段
   * 被吞；贡献内重名同判）。pending = 待登记贡献：contribute 登记前校验——拒绝不留半态。
   */
  private assertContractValid(pending?: [string, HostFaceContribution]): void {
    const toolOwner = new Map<string, string>();
    const sectionOwner = new Map<string, string>();
    const clash = (kind: string, n: string, prev: string, key: string): Error =>
      new Error('host-face ' + kind + (prev === key ? '贡献内重名: ' : '撞名（' + prev + ' × ' + key + '）: ') + n);
    const check = (key: string, c: HostFaceContribution): void => {
      for (const tool of c.tools) {
        const prev = toolOwner.get(tool.name);
        if (prev !== undefined) throw clash('工具', tool.name, prev, key);
        toolOwner.set(tool.name, key);
      }
      for (const section of c.sections) {
        try {
          resolveSectionPlacement(section.name, section.order);
        } catch (err) {
          throw new Error('host-face 贡献段位非法: ' + key + ' 段 ' + JSON.stringify(section.name) + ' —— ' + (err instanceof Error ? err.message : String(err)), { cause: err });
        }
        const prev = sectionOwner.get(section.name);
        if (prev !== undefined) throw clash('段', section.name, prev, key);
        sectionOwner.set(section.name, key);
      }
    };
    for (const [key, c] of this.entries) check(key, c);
    if (pending !== undefined) check(pending[0], pending[1]);
  }

  /**
   * 贡献登记（宿主侧能力行 apply 内调用——注册即归属：cleanup 挂 caller
   * fiber effect，贡献行卸载自动回收 + 契约收敛，调用方零 dispose 代码）。
   * key 撞名 fail-loud；段位 + 工具名 / 段名唯一性源头校验（cr-1953）：不过即
   * throw——贡献行 apply 失败、fiber await reject → 宿主 boot 整体 fail-loud；
   * 壳侧必拒装的段不进契约。校验先于登记——拒绝不留半态。
   */
  contribute(caller: Context, key: string, contribution: HostFaceContribution): void {
    if (this.entries.has(key)) throw new Error('host-face 贡献撞名: ' + key);
    this.assertContractValid([key, contribution]);
    this.entries.set(key, contribution);
    this.sync();
    caller.fiber.effect(() => () => {
      this.entries.delete(key);
      this.sync();
    }, 'host-face-contribute:' + key);
  }

  /** 注册面快照（诊断/审计） */
  contributors(): string[] {
    return [...this.entries.keys()];
  }

  /**
   * 契约缓存落盘 + invalidate 广播。缓存 = 壳 boot 静态面数据源（新拉
   * 壳首 run 前可见全集）；写失败仅 warn（缓存缺席 = 壳 boot 静态面空，
   * prepare 缝对账照常收敛）。同步调用——贡献登记都在宿主 boot 期。
   * 落盘 / 广播前守契约不变量（cr-1953）——resync（贡献项原地改写）路径同闸。
   */
  sync(): void {
    this.assertContractValid();
    const contract = this.contract();
    try {
      writeJsonAtomic(this.cacheFile, contract);
    } catch (err) {
      this.ctx.logger.warn('[host-face] 契约缓存写失败（boot 面回落 discover 对账）: ' + String(err instanceof Error ? err.message : err));
    }
    this.broadcast();
  }
}

let service: HostFaceRegistry | null = null;

/** 测试/装配面：取当面注册面（诊断/invalidate 调用口） */
export function currentHostFace(): HostFaceRegistry | null {
  return service;
}

export function makeHostFaceRow(options: HostFaceRowOptions): Plugin {
  return {
    name: 'ac-host-face',
    inject: [],
    apply(ctx: Context) {
      const svc = new HostFaceRegistry(ctx, options);
      service = svc;
      const address = socketPathFor(options.dataRoot, 'host-face');
      // cr-2009：名额仲裁器 + peer 跟踪——首个 slot 帧到达时登记 close 回收
      const slots = new SlotArbiter<Socket>();
      const peers = new Set<Socket>();
      const trackPeer = (socket: Socket): void => {
        if (peers.has(socket)) return;
        peers.add(socket);
        socket.once('close', () => {
          peers.delete(socket);
          slots.dropPeer(socket);
        });
      };
      const fiber = listenIpcConns(address, async (payload, socket) => {
        if (payload === null || typeof payload !== 'object' || typeof (payload as { kind?: unknown }).kind !== 'string') {
          return undefined;
        }
        const frame = payload as HostFaceFrame;
        const corrId = corrIdOf(frame);
        if (frame.kind === 'ping') return { kind: 'pong', corrId };
        // 连接名额机制帧（cr-2009）：单向帧无回帧（undefined = 不写）
        if (frame.kind === 'slot-acquire') {
          trackPeer(socket);
          const leaseId = await slots.acquire(frame.connection, frame.max, socket, frame.waiterId);
          return leaseId === null ? { kind: 'slot-result', corrId, cancelled: true } : { kind: 'slot-result', corrId, leaseId };
        }
        if (frame.kind === 'slot-release') {
          trackPeer(socket);
          slots.release(frame.leaseId);
          return undefined;
        }
        if (frame.kind === 'slot-cancel') {
          slots.cancel(frame.waiterId);
          return undefined;
        }
        if (frame.kind === 'slot-limit') {
          slots.setLimit(frame.connection, typeof frame.max === 'number' && Number.isInteger(frame.max) && frame.max > 0 ? frame.max : undefined);
          return undefined;
        }
        if (frame.kind === 'discover') {
          const contract = svc.contract();
          try {
            writeJsonAtomic(contractCachePath(options.dataRoot), contract);
          } catch { /* 同 sync()：缓存失败不阻断 discover */ }
          return { kind: 'contract', corrId, contract };
        }
        if (frame.kind === 'execute') {
          const r = await svc.execute(ctx, frame.tool, frame.args, {
            agentId: frame.agentId,
            conversationId: frame.conversationId,
            ...(frame.runId !== undefined ? { runId: frame.runId } : {}),
            ...(frame.meta !== undefined ? { meta: frame.meta } : {}),
          });
          return { kind: 'exec-result', corrId, ok: r.ok, ...(r.result !== undefined ? { result: r.result } : {}), ...(r.error !== undefined ? { error: r.error } : {}) };
        }
        // invalidate 是宿主→壳单向帧——壳→宿主方向无意义，忽略
        return undefined;
      });
      ctx.fiber.effect(() => {
        void fiber.then(({ server, conns }) => {
          // invalidate 广播口（宿主注册面 sync 时调用）
          svc.bindBroadcast(() => {
            for (const s of conns) {
              try {
                s.write(encodeFrame({ kind: 'invalidate' }));
              } catch {
                /* 断连由 close 事件回收 */
              }
            }
          });
          listening = server;
        });
        let listening: { close(): Promise<void> } | null = null;
        return () => {
          if (service === svc) service = null;
          void listening?.close();
        };
      }, 'host-face.listen');
    },
  } satisfies Plugin;
}
