// ============================================================
// ac-computer-use/src/host.ts —— 执行器宿主（子进程）：@jitsi/robotjs 独占
//
// 全仓库唯一加载原生桌面自动化模块的文件（N-API 预编译覆盖 win32 / darwin /
// linux，node-gyp-build 免编译）。协议见 executor.ts。输入动作前的用户接管仲裁
// （cr-2187；判定 / 等待 / 文案单源 takeover.ts，本文件只做感知与执行）：
//   · 急停手势：光标在屏幕角落（PyAutoGUI failsafe 同款）→ 拒绝执行
//   · 用户接管：自上次注入后 GetLastInputInfo 推进（按键 / 点击 / 滚轮）或光标被
//     移走 >60px → 等待用户空闲后拒绝本动作（让路）；index.ts 重截画面让模型重判；
//     60 秒内让路 3 次 → 要求模型询问用户（取代旧的「中止后模型重试即恢复」）
//   · 前台守卫：前台窗口与最近观察不一致（无输入也会发生：弹窗 / 应用自开对话框）
//     → 拒绝本动作并要求重截图
//   · 桌面锁：多个 Agent 的执行器共享同一条系统输入队列——输入动作前取租约锁
//     （desktop-lock.ts），被占即拒绝并指名持有者
//   · 键入中途守卫：type 分段注入，段间检测到用户输入即中止剩余文本
// DPI 感知（cr-2143）：node 进程缺省非 DPI 感知——Windows 对其虚拟化 GetSystemMetrics
// （2560×1440@150% → 1707×960），而屏幕 DC 的 BitBlt 给的是 1:1 物理像素：robotjs 按
// 虚拟尺寸开位图 → 截图退化成左上角裁切（右下 1/3 丢失），鼠标 SendInput 按虚拟坐标
// 归一 → 与截图坐标错位 1.5×。故在加载 robotjs 之前先把本进程设为 DPI 感知；失败则
// 显式降级（hello dpiAware:false + stderr 警告，frame.ts 按比例折算仍可正确点击，但画面不全）。
// ============================================================
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Point } from './actions.ts';
import { DesktopLock, LOCK_LEASE_MS } from './desktop-lock.ts';
import {
  TakeoverArbiter, PauseError, waitForIdle, pauseMessage,
  ESCALATE_COUNT, WAIT_CAP_MS, type Sense,
} from './takeover.ts';
import { downscaleBgra, encodePng, encodeJpeg } from './image.ts';

/** robotjs 面（CJS 原生模块，createRequire 显式加载；类型就地声明——包内 d.ts 只出命名导出） */
interface RobotApi {
  getScreenSize(): { width: number; height: number };
  updateScreenMetrics(): void;
  getMousePos(): Point;
  moveMouse(x: number, y: number): void;
  dragMouse(x: number, y: number): void;
  mouseToggle(down?: string, button?: string): void;
  scrollMouse(x: number, y: number): void;
  setKeyboardDelay(ms: number): void;
  setMouseDelay(ms: number): void;
  keyTap(key: string, modifier?: string | string[]): void;
  keyToggle(key: string, down: string, modifier?: string | string[]): void;
  typeString(text: string): void;
  typeStringDelayed(text: string, cpm: number): void;
  screen: { capture(): { width: number; height: number; byteWidth: number; image: Buffer } };
}

type KoffiLib = { load(libPath: string): { func(sig: string): (arg?: unknown) => unknown } };

/** 动作间的微等待：点击前悬停 / 按下与松开 / 多击间隔（ms） */
const HOVER_MS = 60;
const PRESS_MS = 30;
const CLICK_GAP_MS = 80;
/** 滚动一格对应的 scrollMouse 参数量（Windows 一格 = 一个 WHEEL_DELTA；robotjs 原样透传 mouseData） */
const SCROLL_UNIT = 120;
/** 注入后到记录基线间的沉降：SendInput 注入的事件被系统处理有毫秒级延迟，立刻读
 *  tick 会把自己这一次注入记成「之后推进」而在下个动作误报用户输入 */
const SETTLE_MS = 50;
/** 键入速率（字符 / 分钟）：5000 cpm ≈ 12ms/字符，与 Anthropic computer-use-demo 的
 *  xdotool type --delay 12 同速；全速 typeString 的同批按键会被应用吞字 / 错位（"22" → "2"、
 *  "58⏎59" 错位，Win11 记事本可复现；仅重复处分段 20ms 仍偶发）——限速逐字符投递 */
const TYPE_CPM = 5000;
/** 相同连续字符分段间的额外停顿（ms） */
const REPEAT_GAP_MS = 20;
/** type 分段上限：段间守卫检测用户输入（用户中途开始打字 → 中止剩余文本） */
const TYPE_CHUNK = 32;

const require = createRequire(import.meta.url);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function send(msg: Record<string, unknown>): void {
  if (process.connected) process.send?.(msg);
}

/** koffi 懒加载（缺失 → undefined：DPI 感知与输入感知均降级） */
function loadKoffi(): KoffiLib | undefined {
  try {
    return require('koffi') as KoffiLib;
  } catch {
    return undefined;
  }
}
const koffi = loadKoffi();

/** 进程 DPI 感知：须在首次 user32 / GDI 调用（加载 robotjs）之前；koffi 缺失即降级 */
function setDpiAwareness(k: KoffiLib | undefined): { dpiAware: boolean; dpiAwareness: string } {
  if (process.platform !== 'win32') return { dpiAware: false, dpiAwareness: 'non-win32' };
  if (k === undefined) return { dpiAware: false, dpiAwareness: 'koffi-unavailable' };
  try {
    const user32 = k.load('user32.dll');
    // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4（Win10 1703+；混合 DPI 多屏下亦为物理像素）
    const ctxType = process.arch === 'ia32' ? 'int32_t' : 'int64_t';
    try {
      if (user32.func('bool __stdcall SetProcessDpiAwarenessContext(' + ctxType + ' ctx)')(-4) === true) {
        return { dpiAware: true, dpiAwareness: 'per-monitor-v2' };
      }
    } catch {
      // 入口不存在（旧系统）→ 回落系统级感知
    }
    return user32.func('bool __stdcall SetProcessDPIAware()')() === true
      ? { dpiAware: true, dpiAwareness: 'system' }
      : { dpiAware: false, dpiAwareness: 'refused' };
  } catch (err: unknown) {
    return { dpiAware: false, dpiAwareness: 'error: ' + (err instanceof Error ? err.message : String(err)) };
  }
}

const dpi = setDpiAwareness(koffi);
if (!dpi.dpiAware && process.platform === 'win32') {
  process.stderr.write('[computer executor] 执行器非 DPI 感知（' + dpi.dpiAwareness + '）：高缩放屏上截图退化为左上角裁切、鼠标坐标被虚拟化——点击仍按比例折算，但画面不全\n');
}

let robot: RobotApi;
try {
  robot = require('@jitsi/robotjs') as RobotApi;
  robot.setKeyboardDelay(10);
  robot.setMouseDelay(10);
} catch (err: unknown) {
  send({
    type: 'hello',
    ok: false,
    error: '桌面执行器不可用（' + process.platform + '/' + process.arch + '）：@jitsi/robotjs 加载失败——'
      + (err instanceof Error ? err.message : String(err))
      + '。该平台缺少预编译二进制或无显示会话（Linux 需 X11，Wayland 不支持）。',
  });
  process.exit(2);
}

/** 输入感知（win32 user32 经 koffi）：tick = GetLastInputInfo.dwTime，fg = 前台 hwnd；
 *  缺失 → 全 undefined，仲裁退化为纯光标位移 */
interface DeskSensor {
  tick(): number | undefined;
  fg(): number | undefined;
}
const NO_SENSOR: DeskSensor = { tick: () => undefined, fg: () => undefined };
function loadSensor(): DeskSensor {
  if (process.platform !== 'win32' || koffi === undefined) return NO_SENSOR;
  try {
    const user32 = koffi.load('user32.dll');
    // LASTINPUTINFO { UINT cbSize; DWORD dwTime } = 8 字节：Buffer 直填直读
    const getLastInputInfo = user32.func('bool __stdcall GetLastInputInfo(void *plii)');
    const buf = Buffer.alloc(8);
    buf.writeUInt32LE(8, 0);
    const getForegroundWindow = user32.func('int32 __stdcall GetForegroundWindow()');
    return {
      tick: () => (getLastInputInfo(buf) === true ? buf.readUInt32LE(4) : undefined),
      fg: () => {
        const h = Number(getForegroundWindow());
        return h === 0 ? undefined : h;
      },
    };
  } catch {
    process.stderr.write('[computer executor] 输入感知不可用（user32 经 koffi 加载失败）——让路检测退化为纯光标位移\n');
    return NO_SENSOR;
  }
}
const sensor = loadSensor();

send({ type: 'hello', ok: true, platform: process.platform, arch: process.arch, screen: robot.getScreenSize(), inputSense: sensor !== NO_SENSOR, ...dpi });

const arbiter = new TakeoverArbiter();
const lock = new DesktopLock(path.join(os.tmpdir(), 'agentchat-computer-use', 'desktop.lock'), { leaseMs: LOCK_LEASE_MS });
process.on('exit', () => lock.release());

function sense(): Sense {
  return { tick: sensor.tick(), mouse: robot.getMousePos(), fg: sensor.fg() };
}

/** 记录基线（我们自己注入后 / 截图后）：此后的 tick 推进与位移都是用户的 */
async function observe(): Promise<void> {
  await sleep(SETTLE_MS);
  arbiter.observe(sense());
}

/** 输入动作前预检：急停 / 用户接管（等待空闲后让路）/ 前台守卫；让路达阈值 → 要求询问用户 */
async function preflight(): Promise<void> {
  const s = sense();
  const verdict = arbiter.detect(s, robot.getScreenSize());
  if (verdict === undefined) return;
  if (verdict.reason === 'corner' || verdict.reason === 'fg_changed') {
    throw new PauseError(verdict.reason, pauseMessage(verdict.reason, s, { fgAt: verdict.fgAt }));
  }
  const count = arbiter.recordPause(Date.now());
  if (count >= ESCALATE_COUNT) throw new PauseError('escalated', pauseMessage('escalated', s, { count }));
  const { idle, waitedMs } = await waitForIdle(() => sensor.tick());
  const reason = idle ? verdict.reason : 'busy';
  throw new PauseError(reason, pauseMessage(reason, s, { waitedMs, capMs: WAIT_CAP_MS, from: verdict.from }));
}

/** ui_* 动作前的同款判定（不住留等待：UIA 调用本身慢；文案随结果回） */
function probe(): Record<string, unknown> {
  const s = sense();
  const verdict = arbiter.detect(s, robot.getScreenSize());
  if (verdict === undefined) return {};
  const count = verdict.reason === 'fg_changed' ? arbiter.pausedCount(Date.now()) : arbiter.recordPause(Date.now());
  const reason = verdict.reason !== 'fg_changed' && count >= ESCALATE_COUNT ? 'escalated' : verdict.reason;
  return { reason, count, message: pauseMessage(reason, s, { count, fgAt: verdict.fgAt, from: verdict.from }) };
}

function ensureLock(holder: string): void {
  const r = lock.acquire(holder);
  if (r.ok) return;
  const rec = r.record;
  throw new PauseError('locked', pauseMessage('locked', sense(), {
    holder: rec.holder, pid: rec.pid, ageMs: r.ageMs, leaseMs: LOCK_LEASE_MS,
  }));
}

async function moveTo(point: Point | undefined): Promise<void> {
  if (point === undefined) return;
  robot.moveMouse(point.x, point.y);
  await sleep(HOVER_MS);
}

async function screenshot(params: Record<string, unknown>): Promise<Record<string, unknown>> {
  robot.updateScreenMetrics();
  const bmp = robot.screen.capture();
  const raster = downscaleBgra(bmp.image, bmp.width, bmp.height, bmp.byteWidth, Number(params.maxWidth) || 4096, Number(params.maxHeight) || 4096);
  const format = params.format === 'jpeg' ? 'jpeg' : 'png';
  const data = format === 'jpeg' ? encodeJpeg(raster, Number(params.quality) || 75) : encodePng(raster.data, raster.width, raster.height);
  const file = String(params.file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, data);
  return { width: raster.width, height: raster.height, screen: robot.getScreenSize(), file, bytes: data.length, format };
}

/** type 文本：换行显式转 Return（UNICODE 直输的 0x0A 在多数控件里不生效）；限速逐字符投递，
 *  相邻重复字符处 / 每 TYPE_CHUNK 字符分段并停顿；段间守卫：用户中途输入 → 中止剩余文本 */
async function typeText(text: string): Promise<void> {
  const lines = text.split('\n');
  let typed = 0;
  const guard = async (): Promise<void> => {
    await sleep(REPEAT_GAP_MS);
    const s = sense();
    // 只看用户信号（急停 / 位移 / 输入）；我们自己的键入会让应用换前台（如下拉收起）——不算
    const verdict = arbiter.detect(s, robot.getScreenSize(), { ignoreFg: true });
    if (verdict !== undefined) {
      throw new PauseError('aborted', pauseMessage('aborted', s, { typed, total: text.length }));
    }
    arbiter.observe(s);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let start = 0;
    while (start < line.length) {
      let end = start + 1;
      while (end < line.length && line[end] !== line[end - 1] && end - start < TYPE_CHUNK) end++;
      robot.typeStringDelayed(line.slice(start, end), TYPE_CPM);
      typed += end - start;
      start = end;
      await guard();
    }
    if (i < lines.length - 1) robot.keyTap('enter');
  }
}

async function run(params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const action = String(params.action);
  if (action === 'screen') {
    robot.updateScreenMetrics();
    return { ...robot.getScreenSize() };
  }
  if (action === 'screenshot') {
    const shot = await screenshot(params);
    await observe();
    return shot;
  }
  if (action === 'cursor_position') return { ...robot.getMousePos() };
  if (action === 'probe') return probe();
  if (action === 'wait') {
    await sleep(Math.max(0, Math.min(30_000, Number(params.ms) || 0)));
    return { waitedMs: Number(params.ms) || 0 };
  }
  await preflight();
  ensureLock(String(params.holder ?? 'unknown'));
  const point = params.point as Point | undefined;
  switch (action) {
    case 'mouse_move':
      await moveTo(point);
      break;
    case 'left_click':
    case 'right_click':
    case 'middle_click':
    case 'double_click':
    case 'triple_click': {
      await moveTo(point);
      const button = String(params.button ?? 'left');
      const clicks = Math.max(1, Number(params.clicks) || 1);
      for (let i = 0; i < clicks; i++) {
        robot.mouseToggle('down', button);
        await sleep(PRESS_MS);
        robot.mouseToggle('up', button);
        if (i < clicks - 1) await sleep(CLICK_GAP_MS);
      }
      break;
    }
    case 'left_click_drag': {
      const from = params.from as Point;
      await moveTo(from);
      robot.mouseToggle('down', 'left');
      await sleep(PRESS_MS);
      // 分步插值移动：一次跳跃式 moveMouse 不少应用不识别为拖动
      const steps = Math.max(2, Math.min(40, Math.ceil(Math.hypot(point!.x - from.x, point!.y - from.y) / 20)));
      for (let i = 1; i <= steps; i++) {
        robot.moveMouse(Math.round(from.x + ((point!.x - from.x) * i) / steps), Math.round(from.y + ((point!.y - from.y) * i) / steps));
        await sleep(8);
      }
      await sleep(PRESS_MS);
      robot.mouseToggle('up', 'left');
      break;
    }
    case 'left_mouse_down':
    case 'left_mouse_up':
      await moveTo(point);
      robot.mouseToggle(action === 'left_mouse_down' ? 'down' : 'up', 'left');
      break;
    case 'scroll': {
      await moveTo(point);
      const dx = (Number(params.dx) || 0) * SCROLL_UNIT;
      const dy = (Number(params.dy) || 0) * SCROLL_UNIT;
      const amount = Math.max(1, Number(params.amount) || 1);
      for (let i = 0; i < amount; i++) {
        robot.scrollMouse(dx, dy);
        await sleep(30);
      }
      break;
    }
    case 'key': {
      const combo = params.combo as { key: string; modifiers: string[] };
      robot.keyTap(combo.key, combo.modifiers);
      break;
    }
    case 'hold_key': {
      const combo = params.combo as { key: string; modifiers: string[] };
      robot.keyToggle(combo.key, 'down', combo.modifiers);
      await sleep(Math.max(0, Math.min(10_000, Number(params.ms) || 0)));
      robot.keyToggle(combo.key, 'up', combo.modifiers);
      break;
    }
    case 'type':
      await typeText(String(params.text ?? ''));
      break;
    default:
      throw new Error('未知动作：' + action);
  }
  lock.touch();
  await observe();
  return { mouse: robot.getMousePos() };
}

process.on('message', (msg: { id?: number; params?: Record<string, unknown> }) => {
  if (msg.id === undefined || msg.params === undefined) return;
  run(msg.params)
    .then((result) => send({ id: msg.id, ok: true, result }))
    .catch((err: unknown) => send({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      reason: err instanceof PauseError ? err.reason : undefined,
    }));
});
