// ============================================================
// ac-computer-use/src/takeover.ts —— 用户接管仲裁（纯状态机，无原生）
//
// cr-2187（调研：workspace/home/files/__creator__/research/computer-use-contention.md）：
// 本地共享输入面的产品（Codex Skydive / Agent S / Claude Code / UI-TARS）一律
// 「检测用户输入 → 暂停 → 空闲门控或显式恢复 → 重新观察」，没有一家做「模型重试即
// 自动恢复」。本模块是判定 / 等待 / 升级计数 / 模型可读文案的单源；感知
// （GetLastInputInfo / GetForegroundWindow / 光标）由 host.ts 注入，便于单测。
//
// 一次采样 Sense：tick = GetLastInputInfo.dwTime——任何键鼠 / 滚轮 / 点击（含
// SendInput 注入）都推进它；我们在自己每次注入后记录基线，之后推进 = 用户动过。
// mouse = 当前光标；fg = GetForegroundWindow（无输入也会变：弹窗 / 应用自开对话框）。
// 判定（按序）：
//   · corner：光标在四角 CORNER_PX 内（PyAutoGUI failsafe 同款急停手势）
//   · displaced：自基线位移 > USER_MOVE_PX（用户把鼠标拿走）
//   · input：tick 推进——任何键鼠 / 滚轮 / 点击。不按位移区分手抖：宁让勿抢——手放在
//     鼠标上时 AI 本就该等（误报代价是 2s 空闲等待 + 一次重截；漏报是 AI 在用户
//     操作时点击 / 键入）
//   · fg_changed：前台 hwnd 与基线不一致（不计入让路升级——不是用户在抢）
//   · tick 不可用（非 win32 / koffi 缺失）→ 退化为纯位移 + 前台
// ============================================================
import type { Point, Size } from './frame.ts';

export const USER_MOVE_PX = 60;
export const CORNER_PX = 3;
/** 让路后等用户空闲多久才把结果交回（ms）与等待上限（ms） */
export const IDLE_RESUME_MS = 2_000;
export const WAIT_CAP_MS = 10_000;
/** ESCALATE_WINDOW_MS 内让路达 ESCALATE_COUNT 次 → 要求模型询问用户而非再试 */
export const ESCALATE_COUNT = 3;
export const ESCALATE_WINDOW_MS = 60_000;

export type PauseReason =
  | 'corner' | 'displaced' | 'input' | 'busy' | 'escalated' | 'fg_changed' | 'aborted' | 'locked';

export interface Sense {
  tick?: number;
  mouse: Point;
  fg?: number;
}

/** 让路 / 急停 / 锁冲突：message 面向模型（工具 error），reason 供 index.ts 分流（重截图 / 不计） */
export class PauseError extends Error {
  reason: PauseReason;
  constructor(reason: PauseReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

export interface Verdict {
  reason: PauseReason;
  /** displaced：基线光标 */
  from?: Point;
  /** fg_changed：基线前台 hwnd */
  fgAt?: number;
}

export class TakeoverArbiter {
  private last: { tick?: number; mouse?: Point; fg?: number } = {};
  private pauses: number[] = [];

  /** 记录基线（我们自己注入后 / 截图后调用：此后的 tick 推进与位移都是别人的） */
  observe(s: Sense): void {
    this.last = { tick: s.tick, mouse: s.mouse, fg: s.fg };
  }

  /** 判定本次动作前是否该让路（不改基线：让路后由 index.ts 重截图 → observe 重立） */
  detect(s: Sense, screen: Size, options: { ignoreFg?: boolean } = {}): Verdict | undefined {
    const { mouse } = s;
    const atCorner = (mouse.x <= CORNER_PX || mouse.x >= screen.width - 1 - CORNER_PX)
      && (mouse.y <= CORNER_PX || mouse.y >= screen.height - 1 - CORNER_PX);
    if (atCorner) return { reason: 'corner' };
    const prev = this.last;
    const moved = prev.mouse === undefined ? 0 : Math.hypot(mouse.x - prev.mouse.x, mouse.y - prev.mouse.y);
    if (moved > USER_MOVE_PX) return { reason: 'displaced', from: prev.mouse };
    const tickAdvanced = s.tick !== undefined && prev.tick !== undefined && s.tick > prev.tick;
    if (tickAdvanced) return { reason: 'input' };
    if (!options.ignoreFg && s.fg !== undefined && prev.fg !== undefined && s.fg !== prev.fg) {
      return { reason: 'fg_changed', fgAt: prev.fg };
    }
    return undefined;
  }

  /** 记一次让路，返回窗口内的让路次数（含本次） */
  recordPause(now: number): number {
    this.pauses.push(now);
    return this.pausedCount(now);
  }

  pausedCount(now: number): number {
    this.pauses = this.pauses.filter((t) => now - t <= ESCALATE_WINDOW_MS);
    return this.pauses.length;
  }
}

export interface IdleOptions {
  idleMs?: number;
  capMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  intervalMs?: number;
}

/** 等用户空闲：tick 连续 idleMs 不变 → idle；到 capMs 仍动 → idle:false。tick 不可用 → 直接 idle */
export async function waitForIdle(
  read: () => number | undefined,
  options: IdleOptions = {},
): Promise<{ idle: boolean; waitedMs: number }> {
  const idleMs = options.idleMs ?? IDLE_RESUME_MS;
  const capMs = options.capMs ?? WAIT_CAP_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? Date.now;
  const intervalMs = options.intervalMs ?? 100;
  const start = now();
  let last = read();
  if (last === undefined) return { idle: true, waitedMs: 0 };
  let stableSince = start;
  while (now() - start < capMs) {
    await sleep(intervalMs);
    const t = read();
    if (t !== last) {
      last = t;
      stableSince = now();
    }
    if (now() - stableSince >= idleMs) return { idle: true, waitedMs: now() - start };
  }
  return { idle: false, waitedMs: now() - start };
}

export interface PauseInfo {
  waitedMs?: number;
  capMs?: number;
  count?: number;
  from?: Point;
  fgAt?: number;
  typed?: number;
  total?: number;
  holder?: string;
  pid?: number;
  ageMs?: number;
  leaseMs?: number;
}

/** 让路 / 急停 / 锁冲突的模型可读文案（单一出口；host.ts 与 index.ts 共用） */
export function pauseMessage(reason: PauseReason, s: Sense, info: PauseInfo = {}): string {
  const at = '(' + s.mouse.x + ', ' + s.mouse.y + ')';
  switch (reason) {
    case 'corner':
      return '急停：光标位于屏幕角落 ' + at + '——用户以「甩到角落」手势中止，本动作未执行';
    case 'displaced':
      return '检测到用户移动了鼠标（' + (info.from ? '(' + info.from.x + ', ' + info.from.y + ')' : '?') + ' → ' + at
        + '）——已让路并等待空闲 ' + info.waitedMs + 'ms；画面可能已变，请按新截图重新决定动作';
    case 'input':
      return '检测到用户键鼠输入（自上次动作后有新的按键 / 点击 / 滚轮事件）——已让路并等待空闲 ' + info.waitedMs
        + 'ms；画面可能已变，请按新截图重新决定动作';
    case 'busy':
      return '用户正在使用电脑（等待 ' + info.capMs + 'ms 仍未空闲），本动作未执行——请用 ask_questions 与用户约定继续时机，或改用 ui_* / 后台方式';
    case 'escalated':
      return ESCALATE_WINDOW_MS / 1000 + ' 秒内已让路 ' + info.count + ' 次，用户似乎正在使用电脑——请先用 ask_questions 确认用户允许后再继续，勿盲目重试';
    case 'fg_changed':
      return '前台窗口已变化（最近观察时 hwnd=' + info.fgAt + '，现在 hwnd=' + s.fg + '），本动作未执行——请按新截图重新定位目标';
    case 'aborted':
      return '用户在键入期间输入——已中止，剩余文本未键入（已键入 ' + info.typed + '/' + info.total + ' 字符）；请按新截图确认已输入内容后再决定';
    case 'locked':
      return '桌面正被另一会话操作（持有者 ' + (info.holder || '未知') + '，pid ' + info.pid + '，' + info.ageMs + 'ms 前活跃）——等其空闲 '
        + info.leaseMs + 'ms 后重试，或与该会话协调';
  }
}
