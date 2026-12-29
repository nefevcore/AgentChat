// ============================================================
// dream.ts —— 睡眠期记忆整理轮（dream）
//
// 灵感与依据：Anthropic《The components of agent memory》的
//   Dreaming 范式 + Letta 的 sleep-time compute——利用空闲时段对记忆做
//   巩固：纠错/合并/沉降/精炼，而不是等到注入预算被旧条目挤爆。
//
// 归位：本控制器住在 ac-memory 行内（不是独立行）——整理对象是记忆时间线
//   本身，离开记忆服务整行无意义（inject 判据）；per-Agent 开关走
//   settings['memory'].dream.enabled（缺省开）。
//
// 机制形态（对齐 archive 整理轮，但写口不同）：
//   · 触发 = run 收束后检测（loop/after-run）：间隔够久 ∧（新增够多 ∨
//     条目超硬阈值）→ 唤醒一次整理 run；同一 Agent 单飞 + 冷却。
//   · 唤醒 = conversation.deliver 普通 run（自会话）——排队/steer/落账/
//     崩溃恢复全套白拿；requestId 前缀 dream-run- 使自身 run 不重复触发。
//   · 写口 = Agent 自己的工具（memory_grep 读 / memory_write 写 /
//     memory_forget 遗忘）——整理产物是「新条目 + 遗忘旧条目」，不直接
//     改写文件（append-only + 回收站语义不被绕过）。
//   · 收束 = 整理 run 的 after-run 更新水位（.dream.json：lastDreamAt /
//     lastEntryCount）——不做轮询等待，事件驱动天然幂等。
//
// 指令纪律：给方向、不给硬性规则（强模型上固定规则反而降低记忆增益）；
//   限额 maxSteps 防失控。
//
// v3（cr-2172）：触发加「未链规则 ≥N ∨ 验证欠账 ≥M」（backfill 压力源——归链/补
//   expect 收敛后自然回落）；指令按八动作优先级给方向（归链 / 补预期与索引句 /
//   验证欠账 / 机制化提名 / 环境重估 / 合并沉降 / 跨 Agent 去重 / 纠错），规则链
//   原件不 forget（attempts 留档，只折进索引）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Context } from '@agentchat/cordis';
import { deriveThreads, isExpired, type MemoryEntry } from 'ac-memory-core';

/** dream 行配置（settings['memory'].dream 覆盖） */
export interface DreamSettings {
  /** 关闭整理轮（缺省开） */
  enabled?: boolean;
  /** 两次整理最小间隔（小时，缺省 20） */
  minIntervalHours?: number;
  /** 触发所需的记忆新增条目数（缺省 8——低于此不唤醒，防空转） */
  minNewEntries?: number;
  /** 条目数硬阈值（缺省 400——膨胀治理独立触发，绕开新增数门槛） */
  maxEntries?: number;
  /** 整理 run 步数上限（缺省 20——限额防失控） */
  maxSteps?: number;
  /** 未链规则（孤立规则条目）触发阈值（缺省 12——backfill 压力源，归链后回落） */
  minUnlinked?: number;
  /** 验证欠账（有 expect 无 observe 的规则链）触发阈值（缺省 5） */
  minDebts?: number;
}

/** 记忆服务最小结构面（避免 index ↔ dream 循环依赖） */
interface MemoryFace {
  entries(agentId: string): MemoryEntry[];
  timelineFileOf(agentId: string): string;
}

/** deliver 最小结构面（use-time 软取——conversation 行缺席时静默不整理） */
interface ConversationFace {
  deliver(agentId: string, inbound: string, options: Record<string, unknown>): Promise<unknown>;
}

interface DreamState {
  /** 上次整理完成时刻（ms） */
  lastDreamAt?: number;
  /** 上次投递尝试时刻（ms）——重试下界（防投递成功但 run 不完成时的反复重投） */
  lastAttemptAt?: number;
  /** 上次整理完成时的条目数（增量基线） */
  lastEntryCount?: number;
}

/** 整理 run 的 requestId 前缀（runId = 'run-' + requestId——自身不重复触发） */
export const DREAM_REQUEST_PREFIX = 'dream-run-';
const DREAM_RUN_PREFIX = 'run-' + DREAM_REQUEST_PREFIX;

const DEFAULT_MIN_INTERVAL_HOURS = 20;
const DEFAULT_MIN_NEW_ENTRIES = 8;
const DEFAULT_MAX_ENTRIES = 400;
const DEFAULT_MAX_STEPS = 20;
const DEFAULT_MIN_UNLINKED = 12;
const DEFAULT_MIN_DEBTS = 5;
/** 在途整理轮的失效窗（超窗视为投递丢失，允许重来） */
const PENDING_TTL_MS = 15 * 60_000;
/** 重试下界：上一次投递尝试距现在不足此值时不投（防反复重投） */
const RETRY_GAP_MS = 60 * 60_000;

export class DreamController {
  /** 在途整理轮（agentId → 投递时刻；单飞 + 超窗自愈） */
  private pending = new Map<string, number>();
  // 显式字段声明 + 构造赋值（Node strip-only 加载器禁类参数属性——仓规红线）
  private ctx: Context;
  private memory: MemoryFace;
  private defaults: DreamSettings;

  constructor(ctx: Context, memory: MemoryFace, defaults: DreamSettings = {}) {
    this.ctx = ctx;
    this.memory = memory;
    this.defaults = defaults;
  }

  /** 挂载触发检测（apply 内一次性调用） */
  mount(): void {
    this.ctx.on('loop/after-run', (request) => {
      const agentId = request.agent;
      if (agentId === undefined) return;
      // 整理轮自身收束 → 记水位（不检测，防自激）
      if ((request.runId ?? '').startsWith(DREAM_RUN_PREFIX)) {
        this.complete(agentId);
        return;
      }
      void this.maybeDream(agentId, request.conversationId).catch((err: unknown) => {
        this.ctx.logger.warn('[dream] 触发检测失败（' + agentId + '）: ' + String(err));
      });
    }, { description: '记忆整理轮（dream）触发检测：间隔 ∧（新增 ∨ 超阈）→ 自会话唤醒整理 run' });
  }

  /**
   * 触发判定（幂等）：间隔够久 且（新增够多 或 条目超硬阈值）→ 唤醒。
   * 无记忆 / 整理轮在途 / 配置关闭 → 静默跳过（良定义降级）。
   */
  private async maybeDream(agentId: string, conversationId?: string): Promise<void> {
    const cfg = this.settingsOf(agentId, conversationId);
    if (cfg.enabled === false) return;
    const requestedAt = this.pending.get(agentId);
    if (requestedAt !== undefined) {
      if (Date.now() - requestedAt < PENDING_TTL_MS) return; // 在途
      this.pending.delete(agentId); // 超窗：投递丢失，允许重来
    }
    const entries = this.memory.entries(agentId);
    if (entries.length === 0) return;
    const state = this.readState(agentId);
    const intervalMs = this.intervalMsOf(agentId, cfg);
    if (Date.now() - (state.lastDreamAt ?? 0) < intervalMs) return;
    if (Date.now() - (state.lastAttemptAt ?? 0) < RETRY_GAP_MS) return; // 重试下界
    const growth = entries.length - (state.lastEntryCount ?? 0);
    const overSize = entries.length >= (cfg.maxEntries ?? DEFAULT_MAX_ENTRIES);
    const chain = chainStats(entries);
    const backlog = chain.unlinked >= (cfg.minUnlinked ?? DEFAULT_MIN_UNLINKED) || chain.debts >= (cfg.minDebts ?? DEFAULT_MIN_DEBTS);
    if (growth < (cfg.minNewEntries ?? DEFAULT_MIN_NEW_ENTRIES) && !overSize && !backlog) return;
    const conv = this.ctx.get('conversation', false) as ConversationFace | undefined;
    if (conv === undefined) return; // 会话行缺席 = 无法唤醒（静默降级）
    const now = Date.now();
    this.pending.set(agentId, now);
    try {
      // 整理轮 = 事件（origin:'dream' 由信封本体承载，不经 meta.origin /
      // mechanism 标记转手）
      await conv.deliver(agentId, this.promptOf(entries, state, chain), {
        origin: 'dream',
        conversationId: agentId + '~' + agentId, // 自会话：不打扰任何用户线程
        requestId: DREAM_REQUEST_PREFIX + now,
        maxSteps: cfg.maxSteps ?? DEFAULT_MAX_STEPS,
      });
      // 尝试时刻先落盘（与 pending 互为兜底：进程重启丢 pending 也不会立刻重投）
      this.writeState(agentId, { ...state, lastAttemptAt: now });
      this.ctx.logger.info('[dream] 已唤醒整理轮（' + agentId + '，' + entries.length + ' 条）');
    } catch (err: unknown) {
      this.pending.delete(agentId);
      this.ctx.logger.warn('[dream] 整理轮投递失败（' + agentId + '）: ' + String(err));
    }
  }

  /**
   * 间隔（含 per-Agent 抖动 ±15%）：多 Agent 同批部署时错峰唤醒，避免惊群
   * （所有壳在同一分钟齐发整理 run）。哈希只依赖 agentId——同一 Agent 的
   * 抖动恒定，行为可预测，便于排障。
   */
  private intervalMsOf(agentId: string, cfg: DreamSettings): number {
    const base = (cfg.minIntervalHours ?? DEFAULT_MIN_INTERVAL_HOURS) * 3600_000;
    let h = 0;
    for (let i = 0; i < agentId.length; i++) h = (h * 31 + agentId.charCodeAt(i)) % 1000;
    return Math.round(base * (0.85 + 0.3 * (h / 1000)));
  }

  /** 整理轮收束：记水位（lastDreamAt + 条目基线——下次增量从这里起算） */
  private complete(agentId: string): void {
    this.pending.delete(agentId);
    const count = this.memory.entries(agentId).length;
    this.writeState(agentId, { lastDreamAt: Date.now(), lastEntryCount: count });
    this.ctx.logger.info('[dream] 整理轮完成（' + agentId + '，' + count + ' 条）');
  }

  /** 状态文件：与 timeline.md 同目录 .dream.json（记忆域私有，tmp+rename 原子） */
  private stateFileOf(agentId: string): string {
    return path.join(path.dirname(this.memory.timelineFileOf(agentId)), '.dream.json');
  }

  private readState(agentId: string): DreamState {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.stateFileOf(agentId), 'utf-8')) as unknown;
      // 原样返回（字段逐条白名单会让新增字段静默失传，如 lastAttemptAt 被剥掉后重试下界失效）；
      // 只挡非对象畸形值。
      return parsed !== null && typeof parsed === 'object' ? parsed as DreamState : {};
    } catch {
      return {}; // 缺席/坏文件 = 从未整理（最坏多整理一次，幂等收敛）
    }
  }

  private writeState(agentId: string, state: DreamState): void {
    try {
      const file = this.stateFileOf(agentId);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(state), 'utf-8');
      fs.renameSync(tmp, file);
    } catch {
      // 写失败 = 下次重整理一次（幂等），不阻断
    }
  }

  /** per-Agent 配置（settings['memory'].dream；工作区层随触发会话键） */
  private settingsOf(agentId: string, conversationId?: string): DreamSettings {
    const agents = this.ctx.get('agents', false) as
      | { settingsOf(id: string, name?: string, conversationId?: string): unknown }
      | undefined;
    const cfg = agents?.settingsOf(agentId, 'memory', conversationId);
    const dream = cfg !== null && typeof cfg === 'object'
      ? (cfg as { dream?: unknown }).dream
      : undefined;
    return { ...this.defaults, ...(dream !== null && typeof dream === 'object' ? dream as DreamSettings : {}) };
  }

  /**
   * 整理指令（措辞按「给方向不给规则」：四类动作 + 纪律，做多少由 Agent 判断）。
   * 统计行给足定位信息（条数/时间跨度/tag 分布）——避免 Agent 为摸底而翻全量。
   */
  private promptOf(entries: MemoryEntry[], state: DreamState, chain: ChainStats): string {
    const times = entries.map((e) => e.at).filter((t): t is string => t !== undefined).sort();
    const span = times.length > 0 ? times[0].slice(0, 10) + ' ~ ' + times[times.length - 1].slice(0, 10) : '时间未知';
    const tags = new Map<string, number>();
    for (const e of entries) for (const t of e.tags ?? []) tags.set(t, (tags.get(t) ?? 0) + 1);
    const tagLine = tags.size > 0
      ? [...tags.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) => t + '×' + n).join('、')
      : '无标签';
    const last = state.lastDreamAt !== undefined
      ? new Date(state.lastDreamAt).toISOString().slice(0, 16).replace('T', ' ')
      : '从未整理';
    return [
      '[记忆整理] 这是你的睡眠期记忆整理（dream）。你的长期记忆时间线现有 ' + entries.length + ' 条（时间跨度 ' + span + '；tags：' + tagLine + '；上次整理：' + last + '）。',
      '四型盘点：规则 ' + chain.rules + ' 链，其中未链（孤立条目）' + chain.unlinked + '、验证欠账（有预期无观察）' + chain.debts + '；记录 ' + chain.records + '；过期状态 ' + chain.expiredState + '。新会话只注入：身份块 + 规则索引（一链一行）+ 最近记录——规则是否在场取决于链是否归好、索引句是否一句说清。',
      '',
      '可用手段：memory_grep（thread:#N 列全链 / kind / tag / since·until；超过 50 条按溢出注记的游标 before 续翻——读全量未链规则靠它）、memory_write（带 kind / thread / expect / summary / observe / fix / links）、memory_forget（移入遗忘归档，可恢复，reason 记原因）。',
      '',
      '建议按此优先级处理（做多少由你判断，拿不准就保留）：',
      '1. 归链：未链的规则——同根因的挂到既有链（thread:#开启条）；散落多条的写一条带 summary/expect 的链头，用 links 收编；标成「教训」的研究轮次/运行日志 → 写一条 kind:record 的链头 links 收编（不改原件）；标成「档案」的一次性记录（某次点评原文 / 某次终态 / 某月沉降）同样收进记录链——身份段只留名册、协作关系、偏好。链 id 可用外部体系（cr-N / ISSUE-N / §21.x / 原则 N / goal id）。',
      '2. 补预期与索引句：规则链缺 expect 的补 expect（适用条件/预期）；缺 summary 的补一条 summary（根因 → 规则一句，≤60 字）；正本在 note/台账的链只写指针 + 版本戳。',
      '3. 验证欠账：有 expect 无 observe 的规则链——对照近期实际行为写 observe（hit / miss / partial）；miss 即复发，写明哪条、什么形态。',
      '4. 机制化提名：✗≥3 的链——规则已固化进脚本/字段/守门的写 fix:mechanism；没有固化就不要标。',
      '5. 环境重估：env 与当前模型/行集不符的链，写 observe:partial 注明「待重验」。',
      '6. 合并与沉降：过期状态（until 已过）与一次性记录 → forget（reason 写原因）；无 until 的旧待办按是否仍有效判断，已失效的 forget；同一事件多份记录合并成一条；规则链的原件不 forget（attempts 留档，只折进索引）；被拆分/取代的旧链头只是被覆盖的索引句，不算原件——新链就位后 forget 旧链头（reason 写「拆分入 #新链」）。同一条目被多条链头 links 收编时以 seq 最大的链头为准（后写覆盖先写）。',
      '7. 跨 Agent 去重：同一事故多方各记一条的——保留一条主，其余用 ref 指回当事方条目。',
      '8. 纠错：与当前已知事实矛盾、或已被后来条目推翻的结论——写一条更正条目挂同链，再 forget 错条。',
      '',
      '纪律：不要凭空新增知识（新条目必须来自对已有条目的归纳/更正/验证）；本次控制在 20 条操作内，按优先级做，做不完留给下次；这是机制任务——不要发起对话、不要等待用户，结束后用一两句话汇报（归链/补预期/验证/沉降各几条）。',
    ].join('\n');
  }
}

/** 四型盘点（触发判定与指令统计行共用） */
interface ChainStats {
  rules: number;
  unlinked: number;
  debts: number;
  records: number;
  expiredState: number;
}

function chainStats(entries: MemoryEntry[]): ChainStats {
  const now = Date.now();
  const { threads, kindOf } = deriveThreads(entries);
  const rules = threads.filter((t) => t.kind === 'rule');
  return {
    rules: rules.length,
    unlinked: rules.filter((t) => !t.linked).length,
    debts: rules.filter((t) => t.expect !== undefined && t.miss + t.hit + t.partial === 0).length,
    records: entries.filter((e) => kindOf.get(e.seq) === 'record').length,
    expiredState: entries.filter((e) => kindOf.get(e.seq) === 'state' && isExpired(e, now)).length,
  };
}
