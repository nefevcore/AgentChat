// ============================================================
// ac-computer-use：动作词表归一行为锁（cr-1791）——按键组合 / 坐标换算 /
// 滚动与时长参数 / 执行器命令构造 / 自动截屏缺省
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  parseKeyCombo, parsePoint, toScreenPoint, parseScroll, parseDurationMs, buildCommand, autoScreenshotOf, ActionError,
} from '../src/actions.ts';

const IMAGE = { width: 1000, height: 500 };
const SCREEN = { width: 2000, height: 1000 };

describe('parseKeyCombo（xdotool 风格 → robotjs 键名）', () => {
  it('常见组合', () => {
    expect(parseKeyCombo('ctrl+s')).toEqual({ key: 's', modifiers: ['control'] });
    expect(parseKeyCombo('alt+Tab')).toEqual({ key: 'tab', modifiers: ['alt'] });
    expect(parseKeyCombo('Return')).toEqual({ key: 'enter', modifiers: [] });
    expect(parseKeyCombo('super+d')).toEqual({ key: 'd', modifiers: ['command'] });
    expect(parseKeyCombo('ctrl+shift+Page_Up')).toEqual({ key: 'pageup', modifiers: ['control', 'shift'] });
    expect(parseKeyCombo('Esc')).toEqual({ key: 'escape', modifiers: [] });
    expect(parseKeyCombo('f5')).toEqual({ key: 'f5', modifiers: [] });
    expect(parseKeyCombo('shift+=')).toEqual({ key: '=', modifiers: ['shift'] });
  });
  it('单个大写字母 = shift+字母；重复修饰键去重', () => {
    expect(parseKeyCombo('A')).toEqual({ key: 'a', modifiers: ['shift'] });
    expect(parseKeyCombo('ctrl+control+s')).toEqual({ key: 's', modifiers: ['control'] });
  });
  it('空 / 未知键名 / 未知修饰键 → ActionError', () => {
    expect(() => parseKeyCombo('')).toThrow(ActionError);
    expect(() => parseKeyCombo('Volume_Up')).toThrow(/不支持的按键名/);
    expect(() => parseKeyCombo('hyper+s')).toThrow(/不支持的修饰键/);
    expect(() => parseKeyCombo('ctrl+F25')).toThrow(/不支持的按键名/);
  });
});

describe('parsePoint / toScreenPoint', () => {
  it('接受 [x,y] / {x,y} / "x,y"，缺席 → undefined', () => {
    expect(parsePoint([10, 20.6], 'coordinate')).toEqual({ x: 10, y: 21 });
    expect(parsePoint({ x: '1', y: 2 }, 'coordinate')).toEqual({ x: 1, y: 2 });
    expect(parsePoint('30, 40', 'coordinate')).toEqual({ x: 30, y: 40 });
    expect(parsePoint(undefined, 'coordinate')).toBeUndefined();
    expect(parsePoint(null, 'coordinate')).toBeUndefined();
  });
  it('畸形 → ActionError', () => {
    expect(() => parsePoint([1], 'coordinate')).toThrow(ActionError);
    expect(() => parsePoint('abc', 'coordinate')).toThrow(ActionError);
    expect(() => parsePoint('nope', 'start_coordinate')).toThrow(/start_coordinate/);
  });
  it('截图像素 → 屏幕：按轴比例换算；越界先拒；换算后夹在屏内', () => {
    expect(toScreenPoint({ x: 100, y: 200 }, IMAGE, SCREEN)).toEqual({ x: 200, y: 400 });
    expect(toScreenPoint({ x: 50, y: 50 }, SCREEN, SCREEN)).toEqual({ x: 50, y: 50 });
    expect(toScreenPoint({ x: 999, y: 499 }, IMAGE, { width: 1500, height: 750 })).toEqual({ x: 1499, y: 749 });
    // 四舍五入越出屏宽时夹回最后一个像素
    expect(toScreenPoint({ x: 999, y: 0 }, IMAGE, { width: 1001, height: 500 })).toEqual({ x: 1000, y: 0 });
    expect(() => toScreenPoint({ x: 1000, y: 0 }, IMAGE, SCREEN)).toThrow(/超出截图像素范围 1000×500/);
    expect(() => toScreenPoint({ x: -1, y: 0 }, IMAGE, SCREEN)).toThrow(ActionError);
  });
});

describe('parseScroll / parseDurationMs', () => {
  it('方向与格数：缺省 down/3；夹在 1-20；非法方向拒', () => {
    expect(parseScroll({})).toEqual({ dx: 0, dy: 1, amount: 3 });
    expect(parseScroll({ scroll_direction: 'up', scroll_amount: 5 })).toEqual({ dx: 0, dy: -1, amount: 5 });
    expect(parseScroll({ scroll_direction: 'left', scroll_amount: 99 })).toEqual({ dx: -1, dy: 0, amount: 20 });
    expect(() => parseScroll({ scroll_direction: 'sideways' })).toThrow(ActionError);
  });
  it('秒 → 毫秒：缺省 / 上限 / 非法', () => {
    expect(parseDurationMs({}, 30_000, 1000)).toBe(1000);
    expect(parseDurationMs({ duration: 2.5 }, 30_000, 1000)).toBe(2500);
    expect(parseDurationMs({ duration: 100 }, 30_000, 1000)).toBe(30_000);
    expect(() => parseDurationMs({ duration: -1 }, 30_000, 1000)).toThrow(ActionError);
  });
});

describe('buildCommand（模型参数 → 执行器命令）', () => {
  it('screenshot：文件 + 上限', () => {
    expect(buildCommand('screenshot', {}, IMAGE, SCREEN, '/tmp/a.png', 1920, 1080)).toEqual({
      action: 'screenshot', file: '/tmp/a.png', maxWidth: 1920, maxHeight: 1080,
    });
  });
  it('点动作：坐标换算 + 鼠标键 / 次数', () => {
    expect(buildCommand('left_click', { coordinate: [100, 200] }, IMAGE, SCREEN, '', 1920, 1080)).toEqual({
      action: 'left_click', point: { x: 200, y: 400 }, button: 'left', clicks: 1,
    });
    expect(buildCommand('triple_click', { coordinate: [10, 10] }, IMAGE, SCREEN, '', 1, 1)).toMatchObject({ button: 'left', clicks: 3 });
    expect(buildCommand('right_click', {}, IMAGE, SCREEN, '', 1, 1)).toEqual({ action: 'right_click', button: 'right', clicks: 1 });
    expect(() => buildCommand('mouse_move', {}, IMAGE, SCREEN, '', 1, 1)).toThrow(/mouse_move 需要 coordinate/);
  });
  it('left_click_drag：起点 + 终点都换算；缺一即拒', () => {
    expect(buildCommand('left_click_drag', { start_coordinate: [0, 0], coordinate: [500, 250] }, IMAGE, SCREEN, '', 1, 1))
      .toMatchObject({ from: { x: 0, y: 0 }, point: { x: 1000, y: 500 } });
    expect(() => buildCommand('left_click_drag', { coordinate: [1, 1] }, IMAGE, SCREEN, '', 1, 1)).toThrow(/start_coordinate/);
  });
  it('scroll / key / hold_key / type / wait', () => {
    expect(buildCommand('scroll', { coordinate: [10, 10], scroll_direction: 'up', scroll_amount: 2 }, IMAGE, SCREEN, '', 1, 1))
      .toMatchObject({ point: { x: 20, y: 20 }, dx: 0, dy: -1, amount: 2 });
    expect(buildCommand('key', { text: 'ctrl+s' }, IMAGE, SCREEN, '', 1, 1)).toEqual({ action: 'key', combo: { key: 's', modifiers: ['control'] } });
    expect(buildCommand('hold_key', { text: 'shift', duration: 0.5 }, IMAGE, SCREEN, '', 1, 1)).toEqual({ action: 'hold_key', combo: { key: 'shift', modifiers: [] }, ms: 500 });
    expect(buildCommand('type', { text: '你好\n第二行' }, IMAGE, SCREEN, '', 1, 1)).toEqual({ action: 'type', text: '你好\n第二行' });
    expect(buildCommand('wait', { duration: 3 }, IMAGE, SCREEN, '', 1, 1)).toEqual({ action: 'wait', ms: 3000 });
    expect(() => buildCommand('type', { text: 'x'.repeat(10_001) }, IMAGE, SCREEN, '', 1, 1)).toThrow(/过长/);
    expect(() => buildCommand('key', {}, IMAGE, SCREEN, '', 1, 1)).toThrow(/key 动作需要 text/);
  });
});

describe('autoScreenshotOf（自动截屏缺省）', () => {
  it('点击 / 拖拽 / 滚动 / 按键 / 输入后缺省截；mouse_move / 按下松开 / wait 不截；显式值优先', () => {
    for (const a of ['left_click', 'left_click_drag', 'scroll', 'key', 'hold_key', 'type']) expect(autoScreenshotOf({}, a)).toBe(true);
    for (const a of ['mouse_move', 'left_mouse_down', 'left_mouse_up', 'wait', 'screenshot', 'cursor_position']) expect(autoScreenshotOf({}, a)).toBe(false);
    expect(autoScreenshotOf({ with_screenshot: false }, 'left_click')).toBe(false);
    expect(autoScreenshotOf({ withScreenshot: true }, 'mouse_move')).toBe(true);
  });
});
