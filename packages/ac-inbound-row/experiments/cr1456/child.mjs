// 实验 A：合并窗口内强杀（SIGKILL——无 exit handler / 无 flush 机会）
import * as fs from 'node:fs';
import * as path from 'node:path';
import { boot, MSG } from './harness.mjs';

const root = path.resolve('sandbox', 'cr1456-kill-root');
fs.rmSync(root, { recursive: true, force: true });
const h = await boot(root);
h.adapter.onMessage(MSG('k1', '强杀测试一'));
h.adapter.onMessage(MSG('k2', '强杀测试二'));
h.adapter.onMessage(MSG('k3', '强杀测试三'));
await new Promise((r) => setTimeout(r, 150)); // 仍在 1.2 秒窗口内
const bufFile = path.join(root, 'meta', 'inbound-buffer.json');
const staged = fs.existsSync(bufFile) ? JSON.parse(fs.readFileSync(bufFile, 'utf8')).length : 0;
fs.writeFileSync(path.join(root, 'evidence.json'), JSON.stringify({ stagedBeforeKill: staged, dispatchedBeforeKill: h.dispatched.length }));
process.stdout.write('BEFORE_KILL staged=' + staged + ' dispatched=' + h.dispatched.length + '\n');
process.kill(process.pid, 'SIGKILL');
