// ============================================================
// ac-client-ui-jobs/client/index.ts —— jobs 域前端行 client 半边
//（M27.1，D19 改裁：ac-client-ui-* 独立 UI 行包）
//
// 自 webui/src/clients/jobs.ts 迁入（S2 域插件试点 → S3-1b 行包 →
// M27.1 独立 UI 行）：「域投影 + ctx 服务面」（§0.3 层 3）——
//   · 域插件在自己的 fiber 里订阅【自己域】的事件帧（job/started ·
//     job/settled → 重拉 jobs/list——谁的数据谁订帧）+ RPC 拉取，
//     维护投影（reactive），对外经客户端服务面暴露；
//   · 跨域消费一律 inject 服务面（ctx.jobBoard——服务名避让服务端
//     'jobs' 占名，D22 查重纪律）；
//   · 可摘除性（M27.1 双向）：卸本行 = 前端消费面消失（ctx.jobBoard
//     不可解析 → RunTrackingPanel 空态，不报错），后端照常；卸后端行
//     → RPC 失败 → null → 三态静默空态。
// 数据经 ctx.rpc 契约面（call + onEvent 事件帧订阅）——不 import webui
// 内部模块。依赖一律 inject 声明（D6）。
// ============================================================
import { Service, type Context } from '@agentchat/cordis';
import { clientPlugin, type ClientContext, type RpcClientFace } from 'ac-client-runtime';
import { ref, defineAsyncComponent, type Ref } from 'vue';

// 会话头任务清单 chip（异步：node 环境消费本模块不求值 .vue 视图链——
// 浏览器首渲染时装载。会话区重构自 conversation 迁域归位：jobs 域组件
// 住本行，经 conversation:header-widget 席位贡献——cr-1799 拆为后台任务
// （order 10）/ 子Agent 调用（order 12）两条，同一组件按 kind 分别渲染）
const ConversationJobsChipAsync = defineAsyncComponent(() => import('./ConversationJobsChip.vue'));

// ---- 域契约（契约随 UI 行走：owning = ac-client-ui-jobs） ----

/** 任务快照线形（= ac-jobs JobSnapshot，形状锁见 tests/wire-job-parity.test.ts；meta.output 为 500 字预览） */
export interface WireJob {
  id: string;
  kind: string;
  label: string;
  status: 'running' | 'stopping' | 'completed' | 'killed' | 'failed';
  ownerAgentId?: string;
  conversationId?: string;
  detail?: string;
  startedAt: number;
  finishedAt?: number;
  meta?: Record<string, unknown>;
}

/** 拉取任务清单（RPC 不可用 → null：面板静默隐藏，不报错） */
export async function fetchJobs(rpc: Pick<RpcClientFace, 'call'>): Promise<WireJob[] | null> {
  try {
    const r = await rpc.call<{ jobs?: WireJob[] }>('jobs/list');
    return Array.isArray(r.jobs) ? r.jobs : [];
  } catch {
    return null;
  }
}

/** 请求取消（宿主全权；真正终态经 job/settled 帧回投后清单刷新） */
export async function killJob(
  id: string,
  rpc: Pick<RpcClientFace, 'call'>,
): Promise<{ outcome?: string } | null> {
  try {
    return await rpc.call<{ outcome?: string }>('jobs/kill', { id });
  } catch {
    return null; // 失败静默：下轮事件帧对账
  }
}

// ---- 域投影服务 ----

export class JobBoardService extends Service {
  /** null = 面不可用（域件未装载/服务未装载/拉取失败）；空数组 = 无任务 */
  readonly jobs: Ref<WireJob[] | null> = ref(null);
  /** kill 请求进行中的任务 id（按钮态） */
  readonly killing: Ref<Set<string>> = ref(new Set());

  /** 构造期 ctx = 本域插件 fiber（订阅绑定于此——卸载即回收，D5） */
  private readonly own: ClientContext;
  private started = false;
  private inFlight = false;

  constructor(ctx: Context) {
    super(ctx, 'jobBoard');
    this.own = ctx as ClientContext;
  }

  /** 刷新投影（started/settled 连发时合并为一次在途请求） */
  async refresh(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const next = await fetchJobs(this.own.rpc);
      if (next !== null) this.jobs.value = next;
    } finally {
      this.inFlight = false;
    }
  }

  /** 请求取消：本地即时标记 killing，终态经 job/settled 帧回投后刷新 */
  async kill(id: string): Promise<void> {
    this.killing.value = new Set(this.killing.value).add(id);
    try {
      await killJob(id, this.own.rpc);
      await this.refresh();
    } finally {
      const done = new Set(this.killing.value);
      done.delete(id);
      this.killing.value = done;
    }
  }

  /** 首次使用启动（幂等）：初始拉取 + 域帧订阅（随本域 fiber 卸载回收） */
  ensureStarted(): void {
    if (this.started) return;
    this.started = true;
    void this.refresh();
    this.own.fiber.effect(() => this.own.rpc.onEvent((type) => {
      if (type === 'job/started' || type === 'job/settled') void this.refresh();
    }), 'jobBoard.wire');
  }
}

declare module 'ac-client-runtime' {
  interface ClientContext {
    /** jobs 域投影（ac-client-ui-jobs client 半边提供）：jobs/killing + refresh/kill/ensureStarted */
    jobBoard: JobBoardService;
  }
}

/** jobs 域 client 半边插件（boot graph 装载；宿主半边见 src/index.ts） */
export const jobsClientPlugin = clientPlugin({
  name: 'ac-client-ui-jobs.client',
  inject: ['rpc', 'slots'],
  async apply(ctx: ClientContext) {
    await ctx.plugin(JobBoardService);
    // 会话头任务清单 chip（会话区重构迁域归位：conversation:header-widget
    // 贡献——数据与组件同域；ownerProps = 会话形态与会话键，组件内按本会话
    // 该类任务数自隐〔零任务不渲染〕。cr-1799：kind 经 entry.props 注入
    // （slotRender 条目 props 优先于 data 同名键）。经 slots.inject 声明
    // 存活期效应落位：席位在场即注册、缺席即等待、塌缩/卸载即回收）
    // 效应须返回撤销函数——inject 效应「已执行」的判据是返回值（slots.ts
    // runInjectEffects），空返回会被 seats-audit 记作挂起
    ctx.slots.inject('conversation:header-widget', () => {
      const offs = [
        ctx.slots.register('conversation:header-widget', {
          id: 'jobs-chip',
          component: ConversationJobsChipAsync,
          order: 10,
          props: { kind: 'job' },
        }),
        ctx.slots.register('conversation:header-widget', {
          id: 'subagent-chip',
          component: ConversationJobsChipAsync,
          order: 12,
          props: { kind: 'subagent' },
        }),
      ];
      return () => { for (const off of offs) off(); };
    });
  },
});

export default jobsClientPlugin;

// ---- 纯视图拆分（M27.2 conversation 视图半边随件迁：会话头任务
//      chip 与运行跟踪面板共用的清单词汇） ----

/** 运行中（running/stopping 都算未收束） */
export function jobIsRunning(j: WireJob): boolean {
  return j.status === 'running' || j.status === 'stopping';
}

/** subagent 委派任务（与 bash 后台同注册表、kind 区分） */
export function jobIsSubagent(j: WireJob): boolean {
  return j.kind === 'subagent';
}

/** 本会话清单（按发起会话键过滤——对桶键 / singles sid / 群 gid 同词表；
 *  无会话归属的任务（宿主机制任务等）归全局面板，不进会话头） */
export function jobsForConversation(jobs: WireJob[], conversationId: string | null | undefined): WireJob[] {
  if (!conversationId) return [];
  return jobs.filter((j) => j.conversationId === conversationId);
}

/** 状态 → 中文标签（清单行/弹层共用词汇） */
export function jobStatusLabel(s: WireJob['status']): string {
  const map: Record<WireJob['status'], string> = {
    running: '运行中', stopping: '停止中', completed: '完成', failed: '失败', killed: '已终止',
  };
  return map[s];
}

/** 子Agent displayStatus → 中文标签（SubagentRunSummary 词汇：done/error/
 *  timeout/stopped/idle + running——跨重启历史行（subagents/list）与工具卡
 *  徽章共用；映射对齐 ToolResultSubagent 旧词表，色类仍由组件 st-<词> 自取 */
export function subStatusLabel(s: string): string {
  const map: Record<string, string> = {
    running: '运行中', done: '完成', error: '异常', timeout: '超时', stopped: '已停止', idle: '空闲', deleted: '已删除',
  };
  return map[s] ?? s;
}

/** 状态 → 图标名（lucide；色类由组件按 `st-<status>` 自取） */
export function jobStatusIcon(s: WireJob['status']): string {
  const map: Record<WireJob['status'], string> = {
    running: 'zap', stopping: 'clock', completed: 'check-circle', failed: 'alert-circle', killed: 'ban',
  };
  return map[s];
}

/** 清单拆分：running 按启动序在前；终态最新优先在后（"最近 run"清单） */
export function splitJobs(jobs: WireJob[]): { running: WireJob[]; settled: WireJob[] } {
  const running = jobs.filter(jobIsRunning).sort((a, b) => a.startedAt - b.startedAt);
  const settled = jobs
    .filter((j) => !jobIsRunning(j))
    .sort((a, b) => (b.finishedAt ?? b.startedAt) - (a.finishedAt ?? a.startedAt));
  return { running, settled };
}

/** 终态输出预览（meta.output[settle 回写] → detail 兜底；截 max 字） */
export function jobOutputPreview(j: WireJob, max = 160): string {
  const src = typeof j.meta?.output === 'string' ? j.meta.output : (j.detail ?? '');
  const text = src.trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * subagent meta 视图（name/parentId/subagentId——producer 私有元数据）。
 * cr-1369 B5：kind/sessionId 同形透传（任务会话 job 卡与子 Agent 卡同形消费面；
 * 缺席 = 存量子）。
 */
export function subagentMeta(j: WireJob): { name?: string; parentId?: string; subagentId?: string; kind?: 'child' | 'task'; sessionId?: string } {
  const meta = j.meta ?? {};
  return {
    ...(typeof meta.name === 'string' ? { name: meta.name } : {}),
    ...(typeof meta.parentId === 'string' ? { parentId: meta.parentId } : {}),
    ...(typeof meta.subagentId === 'string' ? { subagentId: meta.subagentId } : {}),
    ...(meta.kind === 'child' || meta.kind === 'task' ? { kind: meta.kind } : {}),
    ...(typeof meta.sessionId === 'string' ? { sessionId: meta.sessionId } : {}),
  };
}
