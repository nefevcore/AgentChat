// ============================================================
// ac-computer-use/src/host.ts —— 执行器宿主（子进程）：@jitsi/robotjs 独占
//
// cr-1791 2026-12-16：全仓库唯一加载原生桌面自动化模块的文件（N-API
// 预编译覆盖 win32 / darwin / linux，node-gyp-build 免编译）。协议见
// executor.ts。安全预检（输入动作前）：
//   · 急停手势：光标在屏幕角落（PyAutoGUI failsafe 同款）→ 拒绝执行
//   · 用户接管：自上次动作后光标被外部移动（> USER_MOVE_PX）→ 拒绝并
//     重新基线（用户在争抢鼠标时 Agent 让路；模型重试即恢复）
// 已知限制：node 进程非 DPI 感知——高缩放屏上 getScreenSize / capture /
// 坐标系一致地是虚拟化尺寸（2560×1440@150% → 1707×960），可用但偏软。
// ============================================================
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Point } from './actions.ts';
import { downscaleBgra, encodePng } from './image.ts';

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

/** 急停手势判定边距（px）与「用户接管」位移阈值（px） */
const CORNER_PX = 3;
const USER_MOVE_PX = 60;
/** 滚动一格对应的 scrollMouse 参数量（Windows 一格 = 一个 WHEEL_DELTA；robotjs 原样透传 mouseData） */
const SCROLL_UNIT = 120;
/** 动作间的微等待：点击前悬停 / 按下与松开 / 多击间隔（ms） */
const HOVER_MS = 60;
const PRESS_MS = 30;
const CLICK_GAP_MS = 80;

const require = createRequire(import.meta.url);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function send(msg: Record<string, unknown>): void {
  if (process.connected) process.send?.(msg);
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
send({ type: 'hello', ok: true, platform: process.platform, arch: process.arch, screen: robot.getScreenSize() });

/** 上次动作后的光标位置（用户接管检测的基线） */
let lastPos: Point | undefined;

/** 输入动作前预检：急停手势 / 用户接管（见文件头） */
function preflight(): void {
  const { x, y } = robot.getMousePos();
  const { width, height } = robot.getScreenSize();
  const atCorner = (x <= CORNER_PX || x >= width - 1 - CORNER_PX) && (y <= CORNER_PX || y >= height - 1 - CORNER_PX);
  if (atCorner) {
    throw new Error('急停：光标位于屏幕角落 (' + x + ', ' + y + ')——用户以「甩到角落」手势中止，本动作未执行');
  }
  if (lastPos !== undefined && Math.hypot(x - lastPos.x, y - lastPos.y) > USER_MOVE_PX) {
    const from = lastPos;
    lastPos = undefined;
    throw new Error('检测到用户移动了鼠标（(' + from.x + ', ' + from.y + ') → (' + x + ', ' + y + ')）——本动作已中止以免争抢；如需继续请重新调用');
  }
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
  const png = encodePng(raster.data, raster.width, raster.height);
  const file = String(params.file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, png);
  return { width: raster.width, height: raster.height, screen: robot.getScreenSize(), file, bytes: png.length };
}

/** 键入速率（字符 / 分钟）：5000 cpm ≈ 12ms/字符，与 Anthropic computer-use-demo 的
 *  xdotool type --delay 12 同速；全速 typeString 的同批按键会被应用吞字 / 错位（"22" → "2"、
 *  "58⏎59" 错位，实测 Win11 记事本，仅重复处分段 20ms 仍偶发）——限速逐字符投递 */
const TYPE_CPM = 5000;
/** 相同连续字符分段间的额外停顿（ms） */
const REPEAT_GAP_MS = 20;

/** type 文本：换行显式转 Return（UNICODE 直输的 0x0A 在多数控件里不生效）；限速逐字符投递，相邻重复字符处分段并停顿 */
async function typeText(text: string): Promise<void> {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    let start = 0;
    while (start < line.length) {
      let end = start + 1;
      while (end < line.length && line[end] !== line[end - 1]) end++;
      robot.typeStringDelayed(line.slice(start, end), TYPE_CPM);
      start = end;
      if (start < line.length) await sleep(REPEAT_GAP_MS);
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
  if (action === 'screenshot') return screenshot(params);
  if (action === 'cursor_position') return { ...robot.getMousePos() };
  if (action === 'wait') {
    await sleep(Math.max(0, Math.min(30_000, Number(params.ms) || 0)));
    return { waitedMs: Number(params.ms) || 0 };
  }
  preflight();
  const point = params.point as Point | undefined;
  // 动作起点光标：无坐标的动作（原地点击 / 键入）不动光标——用户接管基线取起点
  // 而非动作结束时的实测位置（动作期间被外部移动也能被下一次预检识别）
  const startPos = robot.getMousePos();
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
  lastPos = point ?? startPos;
  return { mouse: robot.getMousePos() };
}

process.on('message', (msg: { id?: number; params?: Record<string, unknown> }) => {
  if (msg.id === undefined || msg.params === undefined) return;
  run(msg.params)
    .then((result) => send({ id: msg.id, ok: true, result }))
    .catch((err: unknown) => send({ id: msg.id, ok: false, error: err instanceof Error ? err.message : String(err) }));
});
