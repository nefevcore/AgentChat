// ============================================================
// ac-client-ui-subagent/client/board.ts —— 子 Agent 域投影（board 半边）
//
// 子Agent 持久化清单主源（2026-09-22：对齐 singles 取值链——注册表面
// subagents/list RPC + subagents/updated 帧驱动刷新，跨重启完整；
// jobBoard（进程内 job 注册中心）不再是子Agent 清单源——运行徽章/停
// 止按钮同链可用：displayStatus running + subagents/stop RPC）。
//   · 域投影 + ctx 服务面（§0.3 层 3）：域件在自己的 fiber 里订阅
//     自己域的帧（subagents/updated → refresh——谁的数据谁订帧）+
//     RPC 拉取，维护投影（reactive），对外经客户端服务面暴露；
//   · 跨域消费一律 inject 服务面（ctx.subagentBoard——服务端已占
//     'subagents' 名，Board 后缀避让，D22 查重纪律）；
//   · 可摘除性（双向）：卸本行 = 前端消费面消失（空态，不报错）；
//     卸后端行 → RPC 失败 → null → 面板静默空态。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import type { ClientContext, RpcClientFace } from 'ac-client-runtime';
import { ref, type Ref } from 'vue';
import { resyncRetry } from 'ac-client-runtime';

// ---- 域契约（契约随 UI 行走：owning = ac-client-ui-subagent） ----

/**
 * 子 Agent 清单行（= ac-subagent SubagentInfo 投影面）。
 * cr-1369 B5：清单同面两类（D3/D4 统一登记面）——
 *   · kind='child' = 本壳亲生的子 Agent（铸子路径）；
 *   · kind='task'  = 任务会话（既有端点开的 uuid session，D1 target 形态）——
 *     其 id 是会话 uuid，历史读 subagents/history（宿主按 meta 分派到服务方域）。
 * sessionId 对 task 恒等于 subId（显式给消费面一个语义名）。
 */
export interface SubBoardEntry {
  subId: string;
  /** 条目种类（缺省 'child'——老宿主不带该字段时按存量子处理） */
  kind: 'child' | 'task';
  /** 任务会话的会话 uuid（kind='task' 时 = subId；child 缺席） */
  sessionId?: string;
  name?: string;
  parentId?: string;
  task: string;
  /** 徽章词汇：running | done | error | timeout | stopped | idle */
  displayStatus: string;
  runs: number;
  createdAt: number;
  updatedAt: number;
  /** 墓碑标记（展示面「已删除」徽章——会话文件保留，点击仍可看历史） */
  deleted: boolean;
  /** 发起会话键（cr-1846：subagent 调用所在的会话——对桶键 / singles sid / 群 gid；
   *  缺席 = 存量无键 / 宿主直调。会话头 chip 按它向服务端要会话域清单） */
  originConversation?: string;
}

/** 拉取子 Agent 清单（含墓碑——展示面保留已删除历史入口；RPC 不可用 →
 *  null：消费面静默空态）。conversation 给定（cr-1846）= 只要该会话派生的
 *  条目——服务端在截断前过滤（全局清单按 updatedAt 降序截 limit，老会话条目
 *  会被挤出，客户端过滤必然少数） */
export async function fetchSubagents(
  rpc: Pick<RpcClientFace, 'call'>,
  limit = 100,
  conversation?: string,
): Promise<SubBoardEntry[] | null> {
  try {
    const r = await rpc.call<{ subs?: Array<Record<string, unknown>> }>('subagents/list', {
      limit,
      include_deleted: true,
      ...(conversation !== undefined ? { conversation } : {}),
    });
    return (r.subs ?? []).map((s) => ({
      subId: String(s.id ?? ''),
      // cr-1369 B5：宿主带 kind（'child' | 'task'）；老宿主缺席按存量子
      kind: s.kind === 'task' ? ('task' as const) : ('child' as const),
      ...(s.kind === 'task' ? { sessionId: String(s.id ?? '') } : {}),
      ...(typeof s.name === 'string' && s.name ? { name: s.name } : {}),
      ...(typeof s.parentId === 'string' && s.parentId ? { parentId: s.parentId } : {}),
      ...(typeof s.originConversation === 'string' && s.originConversation ? { originConversation: s.originConversation } : {}),
      task: typeof s.task === 'string' ? s.task : '',
      displayStatus: String(s.displayStatus ?? 'idle'),
      runs: typeof s.runs === 'number' ? s.runs : 0,
      createdAt: typeof s.createdAt === 'number' ? s.createdAt : 0,
      updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : 0,
      deleted: s.deleted === true,
    }));
  } catch {
    return null;
  }
}

/** 请求停止（true = 确有活跃 run 被停；清单经 subagents/updated 帧刷新） */
export async function stopSubagent(
  id: string,
  rpc: Pick<RpcClientFace, 'call'>,
): Promise<boolean> {
  try {
    const r = await rpc.call<{ stopped?: boolean }>('subagents/stop', { id });
    return r.stopped === true;
  } catch {
    return false; // 失败静默：下轮事件帧对账
  }
}

// ---- 域投影服务（无 options：装配面 cordis.yml/TREE 零 config 传递，
// 拉取上限 100 = 服务面上限常量内联） ----

export class SubagentBoardService extends Service {
  /** null = 面不可用（域件未装载/服务未装载/拉取失败）；空数组 = 无子 Agent */
  readonly subs: Ref<SubBoardEntry[] | null> = ref(null);
  /** stop 请求进行中的子 Agent id（按钮态） */
  readonly stopping: Ref<Set<string>> = ref(new Set());

  /** 拉取上限（subagents/list RPC 服务面上限 100） */
  private static readonly LIMIT = 100;

  private readonly own: ClientContext;
  private started = false;
  /** 在途刷新（null = 空闲；并发调用共享同一 Promise——见 refresh） */
  private inFlight: Promise<void> | null = null;

  constructor(ctx: Context) {
    super(ctx, 'subagentBoard');
    this.own = ctx as ClientContext;
  }

  /** 刷新投影（帧连发 / 多消费方同时拉取时合并：在途请求共享同一 Promise——
   * 一次 RPC；cr-1531 chat-core 的 presence 首拉与本面 ensureStarted 共用）。
   *  cr-1846：在场会话域清单一并刷新（并行、同一在途窗——帧驱动同源）。 */
  refresh(): Promise<void> {
    this.inFlight ??= (async () => {
      try {
        const rpc = this.ctx.get('rpc') as ClientContext['rpc'];
        const scopes = [...this.scoped];
        const [next, ...scoped] = await Promise.all([
          fetchSubagents(rpc, SubagentBoardService.LIMIT),
          ...scopes.map(([id]) => fetchSubagents(rpc, SubagentBoardService.LIMIT, id)),
        ]);
        if (next !== null) this.subs.value = next;
        scopes.forEach(([id, into], i) => this.applyScoped(id, into, scoped[i]!));
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }

  /** 会话域清单（cr-1846：会话头子Agent chip）：键 = 发起会话键。全局清单按
   *  updatedAt 降序截 limit，老会话的条目会被挤出——按会话向服务端要（过滤在
   *  截断之前）。首次取用即拉一次；此后随 refresh 一并刷新；消费方卸载即
   *  release（表随在场会话数有界——每帧刷新成本 = 1 + 在场会话数）。 */
  private scoped = new Map<string, Ref<SubBoardEntry[] | null>>();
  forConversation(conversationId: string): Ref<SubBoardEntry[] | null> {
    let into = this.scoped.get(conversationId);
    if (into === undefined) {
      into = ref(null);
      this.scoped.set(conversationId, into);
      void fetchSubagents(this.ctx.get('rpc') as ClientContext['rpc'], SubagentBoardService.LIMIT, conversationId)
        .then((next) => this.applyScoped(conversationId, into!, next));
    }
    return into;
  }
  releaseConversation(conversationId: string): void {
    this.scoped.delete(conversationId);
  }
  /** 会话域结果落位（已 release / 换代的 ref 不写——过期结果直接丢） */
  private applyScoped(conversationId: string, into: Ref<SubBoardEntry[] | null>, next: SubBoardEntry[] | null): void {
    if (next !== null && this.scoped.get(conversationId) === into) into.value = next;
  }

  /** 请求停止：本地即时标记，终态经 subagents/updated 帧回投后刷新 */
  async stop(id: string): Promise<void> {
    this.stopping.value = new Set(this.stopping.value).add(id);
    try {
      await stopSubagent(id, this.ctx.get('rpc') as ClientContext['rpc']);
      await this.refresh();
    } finally {
      const done = new Set(this.stopping.value);
      done.delete(id);
      this.stopping.value = done;
    }
  }

  /** 首次使用启动（幂等）：初始拉取 + 域帧订阅（随本域 fiber 卸载回收）。
   *  rpc 经 ctx.get 取（root-traced 解析——服务 fiber 内 this.ctx.rpc 直访
   *  在受限调用方下会断链，跨服务访问一律 get，框架铁律 2） */
  ensureStarted(): void {
    if (this.started) return;
    this.started = true;
    void this.refresh();
    const rpc = this.ctx.get('rpc') as ClientContext['rpc'];
    this.own.fiber.effect(() => {
      const off = rpc.onEvent((type) => {
        if (type === 'subagents/updated') void this.refresh();
      });
      // 重连即刷（cr-948）：断连窗口 subagents/updated 帧丢失（新建/停止/
      // 状态迁移不可见）——onOpen 补拉；RPC 失败经 resyncRetry 退避重试
      //（restart_host 后首连常撞宿主 boot 早期窗口）。onOpen/onEpoch 均
      // 可选成员（测试桩缺席时跳过）。
      const offOpen = rpc.onOpen?.(() => {
        if (this.subs.value !== null) resyncRetry('subagentBoard', () => this.refresh());
      }) ?? (() => {});
      const offEpoch = rpc.onEpoch?.(() => {
        resyncRetry('subagentBoard', () => this.refresh());
      }) ?? (() => {});
      return () => { off(); offOpen(); offEpoch(); };
    }, 'subagentBoard.wire');
  }
}

declare module 'ac-client-runtime' {
  interface ClientContext {
    /** subagent 域投影（ac-client-ui-subagent client 半边提供）：subs/stopping + refresh/stop/ensureStarted + 会话域清单 forConversation/releaseConversation（cr-1846） */
    subagentBoard: SubagentBoardService;

  }
}
