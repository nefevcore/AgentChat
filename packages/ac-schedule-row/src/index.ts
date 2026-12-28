// ============================================================
// ac-schedule-row —— 用户日程域宿主行（cr-2142，设计正本
// docs/design/platform/schedule-domain.md）
//
// 两行拆分（「进不进 Agent 工具面」是装配决策，不焊死在域实现里）：
//   · schedule（服务行）  ctx.schedule：meta/schedule.json 唯一写口（原子写）
//                          + 快照 + 门谓词（timer gates available/busy 经
//                          resolver 软取消费）+ schedule 事件帧（进下次 run
//                          的「[系统状态]」注入）。不注册任何工具。
//   · schedule-face（贡献行）schedule 工具 declare/clear/status + GUIDELINES_
//                          指引段，向 hostFaceRegistry 自报（timer-face 同款）。
//                          不装 = Agent 无此工具，服务行与数据面完好。
// 弱耦合契约：消费方只读快照取谓词；摘除本行 = 门直通 / 归因回落电源窗
// （读不到 meta/schedule.json = 现行为）。本行不知道 timer 存在。
//
// 写口与权限：schedule 工具是 events 数组唯一写口；needPermission:true +
// allowWhen{action:[status]}（HostFaceToolSpec 可序列化 risk 声明——壳侧合成
// risk(args)：status 自评 allow 免卡，其余 ask；permission-gate 据此弹有人会话
// 审批卡〔payload 含事件全文 = 知情授权〕，无人桶 fail-closed 拒；会话键
// approval 可预授权免卡）。冲突写：events 允许重叠（都为真声明），不做自动
// 互斥；过期不自动删（归因回看历史窗需要）。
// 变更通知：persist 后 emit schedule/changed（消费方：inbound notify 攒批的
// 即时 flush；读面仍走快照谓词——本行不知道消费方存在）。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Service, type Context, type Plugin } from '@agentchat/cordis';
import { DEFAULT_TZ } from 'ac-core-utils';
import type { HostFaceContribution } from 'ac-host-face';
import { appendSystemEvent } from 'ac-system-events';
import {
  describeScheduleEvent,
  isAvailableAt,
  isBusyAt,
  isReachableAt,
  SCHEDULE_KINDS,
  scheduleFile,
  scheduleViewOf,
  scheduleWindowsOf,
  unreachableWindowAt,
  validateScheduleEvent,
  validateScheduleEvents,
  type ScheduleEvent,
  type ScheduleView,
  type ScheduleWindow,
} from 'ac-schedule-core';

export type {} from './events.ts';

export const name = 'ac-schedule-row';

export interface ScheduleRowOptions {
  dataRoot: string;
  /** 日键缺省时区（事件 tz 缺席时；缺省 DEFAULT_TZ） */
  timezone?: string;
}

export class ScheduleService extends Service {
  private readonly dataRoot: string;
  private readonly file: string;
  private readonly tz: string;
  private list: ScheduleEvent[] = [];
  private windows: ScheduleWindow[] = [];

  constructor(ctx: Context, options: ScheduleRowOptions) {
    super(ctx, 'schedule');
    this.dataRoot = path.resolve(options.dataRoot);
    this.file = scheduleFile(this.dataRoot);
    this.tz = options.timezone ?? DEFAULT_TZ;
    this.load();
  }

  /** 盘上装载：缺席 = 空；坏文件 fail-soft 清空 + warn（写口保证合法性，坏 = 手编） */
  private load(): void {
    try {
      // JSON.parse 可返回 null（文件内容为 'null'）——类型如实标可空
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { events?: unknown } | null;
      const events = validateScheduleEvents(raw?.events);
      this.windows = scheduleWindowsOf(events, this.tz);
      this.list = events;
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.ctx.logger.warn('[schedule] 日程文件不可读，按空日程处理（门直通 / 归因回落）：' + (e instanceof Error ? e.message : String(e)));
      }
      this.list = [];
      this.windows = [];
    }
  }

  /** 快照（副本——调用方不得改写内部态） */
  events(): ScheduleEvent[] {
    return this.list.map((e) => ({ ...e }));
  }

  /** 门谓词：此刻落在任一 expectOnline=true 窗（timer gates available 消费） */
  isAvailableAt(ms: number): boolean {
    return isAvailableAt(this.windows, ms);
  }

  /** 门谓词：此刻落在任一 expectOnline=false 窗（timer gates busy 消费） */
  isBusyAt(ms: number): boolean {
    return isBusyAt(this.windows, ms);
  }

  /** 可达谓词：此刻不落在任一 expectReachable=false 窗（notify 攒批消费） */
  isReachableAt(ms: number): boolean {
    return isReachableAt(this.windows, ms);
  }

  /** 此刻落在的不可达窗（攒批恢复点 untilMs；多窗重叠取最晚）；可达 = undefined */
  unreachableWindowAt(ms: number): ScheduleWindow | undefined {
    return unreachableWindowAt(this.windows, ms);
  }

  /** 读面投影（status 工具 / WebUI schedule/list 共用单源） */
  view(now: number): ScheduleView {
    return scheduleViewOf(this.windows, now);
  }

  /**
   * 声明 / 覆盖一条事件（id 缺省铸造；同 id = 覆盖）。校验 + 窗序 → 原子写
   * → 事件帧。非法整条拒（未落盘）。
   */
  declare(raw: Record<string, unknown>): { ok: true; event: ScheduleEvent; replaced: boolean } | { ok: false; error: string } {
    let event: ScheduleEvent;
    try {
      const input = raw.id === undefined || raw.id === '' ? { ...raw, id: 's-' + Math.random().toString(36).slice(2, 8) } : raw;
      event = validateScheduleEvent(input);
      scheduleWindowsOf([event], this.tz);
    } catch (e: unknown) {
      return { ok: false, error: '日程非法（未落盘）：' + (e instanceof Error ? e.message : String(e)) };
    }
    const idx = this.list.findIndex((e) => e.id === event.id);
    const next = idx >= 0 ? this.list.map((e, i) => (i === idx ? event : e)) : [...this.list, event];
    this.persist(next);
    appendSystemEvent(this.dataRoot, 'schedule', { op: 'declare', id: event.id, text: describeScheduleEvent(event) });
    return { ok: true, event, replaced: idx >= 0 };
  }

  /**
   * 撤销：按 id，或 'latest' = 当前进行中的窗优先、否则 until 最晚的一条
   *（「行程取消了」的缺省对象）。原子写 → 事件帧。
   */
  clear(idOrLatest: string): { ok: true; removed: ScheduleEvent } | { ok: false; error: string } {
    const now = Date.now();
    const target = idOrLatest === 'latest'
      ? (this.windows.find((w) => now >= w.fromMs && now <= w.untilMs)?.event
        ?? [...this.windows].sort((a, b) => b.untilMs - a.untilMs)[0]?.event)
      : this.list.find((e) => e.id === idOrLatest);
    if (target === undefined) return { ok: false, error: '日程不存在: ' + idOrLatest + '（status 可查全部事件）' };
    this.persist(this.list.filter((e) => e.id !== target.id));
    appendSystemEvent(this.dataRoot, 'schedule', { op: 'clear', id: target.id, text: describeScheduleEvent(target) });
    return { ok: true, removed: target };
  }

  /** 原子写（tmp + rename）+ 内存快照同步 */
  private persist(events: ScheduleEvent[]): void {
    const windows = scheduleWindowsOf(events, this.tz);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, events }, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
    this.list = events;
    this.windows = windows;
    this.ctx.emit('schedule/changed', { events: events.length });
  }
}

/** 宿主服务行工厂（boot rowOptionsFor 装配） */
export function makeScheduleHostRow(options: ScheduleRowOptions): Plugin {
  return {
    name: 'ac-schedule-row',
    inject: [],
    apply(c: Context) { c.plugin(ScheduleService, options); },
  };
}

export const SCHEDULE_TOOL = 'schedule';

const err = (msg: string): { ok: false; error: string } => ({ ok: false, error: msg });

async function executeSchedule(ctx: Context, args: Record<string, unknown>): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const svc = ctx.get('schedule', false) as ScheduleService | undefined;
  if (svc === undefined) return err('schedule 服务未装配（宿主行集无 schedule 行）——日程工具不可用');
  const action = String(args.action ?? '');
  if (action === 'status') {
    return { ok: true, result: { file: 'meta/schedule.json', ...svc.view(Date.now()) } };
  }
  if (action === 'declare') {
    const r = svc.declare(args);
    if (!r.ok) return err(r.error);
    return { ok: true, result: { id: r.event.id, replaced: r.replaced, summary: describeScheduleEvent(r.event), total: svc.events().length } };
  }
  if (action === 'clear') {
    const id = String(args.id ?? '').trim();
    if (!id) return err('clear 需要 id（status 可查）或 "latest"（当前进行中 / until 最晚的一条）');
    const r = svc.clear(id);
    if (!r.ok) return err(r.error);
    return { ok: true, result: { cleared: r.removed.id, summary: describeScheduleEvent(r.removed), remaining: svc.events().length } };
  }
  return err('未知 action: ' + action);
}

/** 能力面贡献行工厂（需 host-face 在集：inject hostFaceRegistry——行缺席即不装，不悬空） */
export function makeScheduleFaceRow(): Plugin {
  return {
    name: 'ac-schedule-row/schedule-face',
    inject: ['hostFaceRegistry'],
    apply(ctx: Context) {
      const contribution: HostFaceContribution = {
        tools: [{
          name: SCHEDULE_TOOL,
          needPermission: true,
          // 读面免卡：status 自评 allow（壳侧 tools-row 合成 risk）；declare/clear 仍 ask
          allowWhen: { arg: 'action', values: ['status'] },
          description:
            '用户日程（可规划时间结构——服务对象是 Agent 的调度与归因，不是待办清单）：declare 声明一段日程窗（from/until = \'YYYY-MM-DD\'〔until 含当日全天〕或 \'YYYY-MM-DDTHH:mm\' / ISO 时刻；kind = travel 差旅 / work-away 外出办公 / rest 休息 / offline 离线 / custom；expectOnline 窗内机器是否会开〔缺省 true；false = timer busy 门静默 + 断档归因可解释〕；expectReachable 人是否能看消息〔缺省 true〕；note 一句话；id 可选——同 id 再 declare = 覆盖，缺省铸造）。'
            + ' clear 撤销（id，或 \'latest\' = 当前进行中 / until 最晚的一条）。status 回读全部事件 + 此刻门禁效果（available/busy/reachable——reachable=false 窗内发往用户的通知会被攒批到窗后合并投出）。写影响全体 Agent：timer 的 busy/available 门与 timer-health 断档归因都读它；declare/clear 需用户审批（知情确认），status 免审批。',
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['declare', 'clear', 'status'], description: '操作' },
              from: { type: 'string', description: "[declare] 窗起：'YYYY-MM-DD' / 'YYYY-MM-DDTHH:mm' / ISO 时刻" },
              until: { type: 'string', description: "[declare] 窗止（日键含当日全天）；须不早于 from" },
              kind: { type: 'string', enum: [...SCHEDULE_KINDS], description: '[declare] 事项性质（通知文案与归因标签；不做调度判断——缺省 custom）' },
              expectOnline: { type: 'boolean', description: '[declare] 窗内机器是否会开（缺省 true）' },
              expectReachable: { type: 'boolean', description: '[declare] 窗内人是否能看消息（缺省 true）' },
              note: { type: 'string', description: "[declare] 一句话（如「在呼和浩特」）" },
              id: { type: 'string', description: "[declare 可选：同 id = 覆盖] / [clear] 要撤销的 id，或 'latest'" },
              tz: { type: 'string', description: '[declare 可选] 日键 / 墙钟解析时区（IANA；缺省宿主默认）' },
            },
            required: ['action'],
          },
        }],
        sections: [{
          name: 'GUIDELINES_SCHEDULE',
          text: "用户提到行程 / 出差 / 休假 / 不在 / 外出等时间计划时，主动用 schedule(action=\"declare\") 落成日程——它是全体 Agent 的门禁与归因参照：expectOnline（机器会不会开）决定 timer 的 busy 门与断档归因，expectReachable（人能不能看）决定通知降噪；属性拿不准就 ask_questions 补问，别猜。行程取消 / 变更 → clear（id 或 \"latest\"）后重新 declare；status 回读核对。declare/clear 需用户审批（知情确认）。timer 门禁联动：差旅静默 = timer gates [{kind:\"busy\"}]（窗内不投、其余照投，可配 missed:\"catchup-all\" 期外补齐）；仅在场窗口投 = [{kind:\"available\"}]。",
          promise: true,
          gate: { toolsAny: [SCHEDULE_TOOL] },
        }],
        executor: (c, args) => executeSchedule(c as Context, args),
      };
      ctx.get('hostFaceRegistry')!.contribute(ctx, 'schedule-face', contribution);
    },
  } satisfies Plugin;
}
