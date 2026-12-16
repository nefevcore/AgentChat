// ============================================================
// ac-computer-use/tests/support/fake-uia-host.mjs —— UIA 假宿主（行协议，无 UIA）
//
// cr-1797：与 uia-host.ps1 同协议——stdin 每行 { id, params }，stdout 每行
// hello | { id, ok, result | error }。假物理屏 2000×1000（与 fake-host 的
// robotjs 虚拟化屏同尺寸——坐标折算 1:1；测试注入 2× 用例时用 FAKE_UIA_SCALE）。
// read 返回固定 3 节点；invoke / set_value / expand 回显 params + 固定 target；
// crash 退出；slow 延时。
// ============================================================
import * as readline from 'node:readline';

const SCALE = Number(process.env.FAKE_UIA_SCALE) || 1;
const PHYS = { width: 2000 * SCALE, height: 1000 * SCALE };
const rect = (x, y, w, h) => ({ x: x * SCALE, y: y * SCALE, w: w * SCALE, h: h * SCALE });

if (process.env.FAKE_UIA_MODE === 'unavailable') {
  process.stdout.write(JSON.stringify({ type: 'hello', ok: false, error: '无障碍宿主不可用（模拟）' }) + '\n');
  process.exit(2);
}
process.stdout.write(JSON.stringify({ type: 'hello', ok: true, platform: 'win32' }) + '\n');

const reply = (id, obj) => process.stdout.write(JSON.stringify({ id, ...obj }) + '\n');
const NODES = [
  { i: 0, type: 'Window', name: '假窗口', rect: rect(0, 0, 2000, 1000), off: false, en: true, auto: '', patterns: ['Window', 'Transform'] },
  { i: 1, type: 'Button', name: '确定', rect: rect(100, 100, 80, 40), off: false, en: true, auto: 'btn_ok', patterns: ['Invoke', 'ScrollItem'] },
  { i: 2, type: 'Edit', name: '搜索框', rect: rect(200, 200, 300, 36), off: false, en: true, auto: 'ed_search', patterns: ['Value', 'Text'] },
];

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const s = line.trim();
  if (!s) return;
  const req = JSON.parse(s);
  switch (req.action) {
    case 'crash': process.exit(3);
    case 'slow': setTimeout(() => reply(req.id, { ok: true, result: { slow: true } }), req.ms || 5000); return;
    case 'dpi': reply(req.id, { ok: true, result: { ...PHYS, dpi: 96 * SCALE, scale: SCALE } }); return;
    case 'read': {
      const { maxNodes = 400, types, includeOffscreen } = req;
      let nodes = NODES.filter((n) => (includeOffscreen || !n.off) && (!types || types.includes(n.type)));
      const truncated = nodes.length > maxNodes;
      if (truncated) nodes = nodes.slice(0, maxNodes);
      reply(req.id, { ok: true, result: { window: { hwnd: 4242, name: '假窗口', class: 'FakeClass', rect: rect(0, 0, 2000, 1000) }, nodes, total: NODES.length, truncated, elapsedMs: 5 } });
      return;
    }
    case 'invoke': reply(req.id, { ok: true, result: { how: 'Invoke', matches: 1, target: NODES[1] } }); return;
    case 'set_value': reply(req.id, { ok: true, result: { matches: 1, target: NODES[2], value: req.value } }); return;
    case 'expand': reply(req.id, { ok: true, result: { how: req.mode === 'collapse' ? 'Collapse' : 'Expand', matches: 1, target: NODES[1] } }); return;
    default: reply(req.id, { ok: false, error: '未知动作：' + req.action });
  }
});
