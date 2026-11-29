// 实验 B：重启后检查补投 / 重复 / 配对残留
import * as fs from 'node:fs';
import * as path from 'node:path';
import { boot } from './harness.mjs';

const root = path.resolve('sandbox', 'cr1456-kill-root');
const evidence = JSON.parse(fs.readFileSync(path.join(root, 'evidence.json'), 'utf8'));
const h = await boot(root);
await new Promise((r) => setTimeout(r, 2000));
const bufFile = path.join(root, 'meta', 'inbound-buffer.json');
const stagedAfter = fs.existsSync(bufFile) ? JSON.parse(fs.readFileSync(bufFile, 'utf8')).length : 0;
const texts = h.dispatched.map((e) => String(e.payload?.text ?? ''));
const ids = h.dispatched.flatMap((e) => (Array.isArray(e.payload?.meta?.inboundRequestIds) ? e.payload.meta.inboundRequestIds : [e.payload?.meta?.inboundRequestId]).filter(Boolean));
const pairings = h.svc.pairings();
process.stdout.write(JSON.stringify({
  stagedBeforeKill: evidence.stagedBeforeKill,
  dispatchedBeforeKill: evidence.dispatchedBeforeKill,
  stagedAfterRestart: stagedAfter,
  dispatchedAfterRestart: h.dispatched.length,
  mergedHeader: texts[0] ? texts[0].split('\n')[0] : null,
  hasAllTexts: ['强杀测试一', '强杀测试二', '强杀测试三'].every((t) => texts.join('\n').includes(t)),
  deliveredRequestIds: ids.sort(),
  duplicateDeliveries: ids.length - new Set(ids).size,
  pairingCount: pairings.length,
  pairingStatuses: pairings.map((p) => p.status),
}, null, 2) + '\n');
process.exit(0);
