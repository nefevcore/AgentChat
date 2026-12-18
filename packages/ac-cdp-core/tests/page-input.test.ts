// ============================================================
// cr-1813 行为锁（fake ws）：输入 / 求值 / 滚动 / 附着的协议面
//   · press 修饰键组合：Control+A → rawKeyDown(modifiers=2, commands=selectAll)，
//     可打印字符走 keyDown 带 text；非法修饰键 fail-loud 且零命令
//   · evalExpr 缺省 awaitPromise（async IIFE 不再静默 {}）；显式不等待时
//     Promise 结果报可读错误
//   · scroll 方向：down 取负 yDistance（CDP 正值 = 向上），手势锚视口中心
//   · attach：DOM.enable 进域启用链；viewport:null 不覆盖设备度量
//   · setViewport（cr-1831）：运行时重发设备度量，mobile 透传、走本 session
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import { CdpClient } from '../src/client.ts';
import { CdpPage } from '../src/page.ts';
import { FakeCdpServer } from '../src/fake-cdp.ts';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn(); });

async function page(): Promise<{ s: FakeCdpServer; p: CdpPage }> {
  const s = new FakeCdpServer();
  await s.listen();
  cleanup.push(() => s.close());
  s.handlers.set('Target.createTarget', () => ({ targetId: 't-1' }));
  s.handlers.set('Target.attachToTarget', () => ({ sessionId: 'sess-1' }));
  const c = await CdpClient.connect(s.url());
  cleanup.push(() => Promise.resolve(c.close()));
  const p = await CdpPage.open(c, {});
  return { s, p };
}
const keyEvents = (s: FakeCdpServer) => s.calls.filter((x) => x.method === 'Input.dispatchKeyEvent');

describe('press 修饰键组合（cr-1813）', () => {
  it('Control+a → rawKeyDown + keyUp，modifiers=2，commands=selectAll，不送 text', async () => {
    const { s, p } = await page();
    await p.press('Control+a');
    const ev = keyEvents(s);
    expect(ev.map((x) => x.params['type'])).toEqual(['rawKeyDown', 'keyUp']);
    expect(ev[0]!.params).toMatchObject({ modifiers: 2, key: 'a', windowsVirtualKeyCode: 65, commands: ['selectAll'] });
    expect(ev[0]!.params['text']).toBeUndefined();
  });

  it('Shift+Tab / 单字符 / Shift+字符：可打印字符走 keyDown 带 text', async () => {
    const { s, p } = await page();
    await p.press('Shift+Tab');
    expect(keyEvents(s)[0]!.params).toMatchObject({ modifiers: 8, key: 'Tab', windowsVirtualKeyCode: 9 });
    await p.press('x');
    expect(keyEvents(s).slice(2)[0]!.params).toMatchObject({ type: 'keyDown', text: 'x', key: 'x' });
    await p.press('Shift+A');
    expect(keyEvents(s).slice(4)[0]!.params).toMatchObject({ type: 'keyDown', text: 'A', key: 'A', modifiers: 8 });
  });

  it('未知修饰键 / 未知键：fail-loud 且零命令发出', async () => {
    const { s, p } = await page();
    const before = s.calls.length;
    await expect(p.press('Foo+a')).rejects.toThrow(/不支持的修饰键/);
    await expect(p.press('Control+F12')).rejects.toThrow(/不支持的按键/);
    expect(s.calls.length).toBe(before);
  });
});

describe('evalExpr awaitPromise 缺省开（cr-1813）', () => {
  it('缺省 awaitPromise=true；显式 false 下 Promise 结果报可读错误', async () => {
    const { s, p } = await page();
    // 桩：awaitPromise=false 时页面回未等待的 Promise（真实浏览器行为）；开启时回解析后的值
    s.handlers.set('Runtime.evaluate', (p) => (p.awaitPromise ? { result: { value: 42 } } : { result: { type: 'object', subtype: 'promise' } }));
    expect((await p.evalExpr('(async () => 1)()')).value).toBe(42);
    expect(s.calls.filter((x) => x.method === 'Runtime.evaluate').at(-1)!.params['awaitPromise']).toBe(true);
    await expect(p.evalExpr('(async () => 1)()', false)).rejects.toThrow(/未等待的 Promise/);
  });
});

describe('scroll 方向与锚点（cr-1813）', () => {
  it('down → yDistance 负值；up → 正值；锚在视口中心', async () => {
    const { s, p } = await page();
    await p.scroll('down', 800);
    await p.scroll('up', 300, { width: 1000, height: 500 });
    const gs = s.calls.filter((x) => x.method === 'Input.synthesizeScrollGesture').map((x) => x.params);
    expect(gs[0]).toMatchObject({ x: 640, y: 360, yDistance: -800 });
    expect(gs[1]).toMatchObject({ x: 500, y: 250, yDistance: 300 });
  });
});

describe('CdpPage.attach（弹窗跟随 / tabs select 的附着链）', () => {
  it('域启用链含 DOM.enable；viewport:null 不覆盖设备度量', async () => {
    const s = new FakeCdpServer();
    await s.listen();
    cleanup.push(() => s.close());
    const c = await CdpClient.connect(s.url());
    cleanup.push(() => Promise.resolve(c.close()));
    await CdpPage.attach(c, 'sess-9', 't-9', { viewport: null });
    const methods = s.calls.map((x) => x.method);
    for (const m of ['Page.enable', 'Runtime.enable', 'Network.enable', 'Log.enable', 'DOM.enable']) expect(methods).toContain(m);
    expect(methods).not.toContain('Emulation.setDeviceMetricsOverride');
    expect(s.calls.filter((x) => x.method === 'Page.enable').every((x) => x.sessionId === 'sess-9')).toBe(true);
  });
});

describe('setViewport（cr-1831 browser resize：运行时改设备度量）', () => {
  it('open 缺省 1280×720 mobile:false；setViewport 重发设备度量、mobile 透传、走本 session', async () => {
    const { s, p } = await page();
    const metrics = () => s.calls.filter((x) => x.method === 'Emulation.setDeviceMetricsOverride');
    expect(metrics().map((x) => x.params)).toEqual([{ width: 1280, height: 720, deviceScaleFactor: 1, mobile: false }]);
    await p.setViewport({ width: 375, height: 812 }, true);
    expect(metrics().at(-1)).toMatchObject({ sessionId: 'sess-1', params: { width: 375, height: 812, deviceScaleFactor: 1, mobile: true } });
    await p.setViewport({ width: 1280, height: 720 });
    expect(metrics().at(-1)!.params).toMatchObject({ width: 1280, height: 720, mobile: false });
  });
});
