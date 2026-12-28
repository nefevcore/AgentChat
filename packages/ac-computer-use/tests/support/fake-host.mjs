// ============================================================
// ac-computer-use/tests/support/fake-host.mjs —— 执行器假宿主（无 robotjs）
//
// 与 host.ts 同协议（hello 握手 + { id, ok, result | error }），
// 假屏幕 2000×1000、假截图 1000×500（2× 缩放关系用于坐标换算断言）。
// FAKE_HOST_MODE=unavailable → hello ok:false 后退出（后端缺失形态）。
// 动作：screen 返回尺寸 + pid；screenshot 落 1×1 PNG；slow 延时回应；
// crash 直接退出；其余原样回显 params。
// ============================================================
import * as fs from 'node:fs';
import * as path from 'node:path';

const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const SCREEN = { width: 2000, height: 1000 };
const IMAGE = { width: 1000, height: 500 };

if (process.env.FAKE_HOST_MODE === 'unavailable') {
  process.send({ type: 'hello', ok: false, error: '桌面执行器不可用（win32/x64）：@jitsi/robotjs 加载失败——模拟' });
  process.exit(2);
}
// cr-2143：假宿主视为 DPI 感知（input = physical），回执形状与 host.ts 一致
process.send({ type: 'hello', ok: true, platform: process.platform, screen: SCREEN, dpiAware: true, dpiAwareness: 'fake' });

process.on('message', (msg) => {
  const { id, params } = msg;
  const reply = (result) => process.send({ id, ok: true, result });
  switch (params.action) {
    case 'crash':
      process.exit(3);
      return;
    case 'slow':
      setTimeout(() => reply({ slow: true }), Number(params.ms) || 5000);
      return;
    case 'screen':
      reply({ ...SCREEN, pid: process.pid });
      return;
    case 'screenshot':
      fs.mkdirSync(path.dirname(params.file), { recursive: true });
      fs.writeFileSync(params.file, PNG_1x1);
      reply({ ...IMAGE, screen: SCREEN, file: params.file, bytes: PNG_1x1.length, format: params.format === 'jpeg' ? 'jpeg' : 'png' });
      return;
    default:
      reply({ echo: params, mouse: params.point ?? { x: 0, y: 0 } });
  }
});
