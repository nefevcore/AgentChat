// ============================================================
// 判定指令词形一致性（cr-2032）：四层指令（schema / 指引段 / 判定信 / 手册）教给判定者的
// dispatch_task 参数词与值 ⊆ schema；判定信与指引段不得再教退役词（next-turn / lane——cr-1542
// 退役的 delivery 词形仍在教，判定账本 95 封 qq 判定信全带）；faceHasTool 点名的工具 ⊆
// 判定者可达面（教了面里得有——session_digest 8 轮 / 归档轮 5 次的坑）。静态读源：判定信
// 文案是拼字符串，不经运行时也能对账。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DEFAULT_RECEPTION_TOOLS } from '../src/service.ts';

const SRC = path.join(import.meta.dirname, '..', 'src');
const read = (f: string): string => fs.readFileSync(path.join(SRC, f), 'utf8');
/** 去块注释与整行 // 注释——只查会拼进指令的代码行 */
function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
}
/** dispatch_task schema 属性名（face.ts 的 parameters.properties 键） */
function dispatchSchemaKeys(): Set<string> {
  const face = read('face.ts');
  const start = face.indexOf("name: 'dispatch_task',");
  const end = face.indexOf("required: ['text']", start);
  const block = face.slice(start, end);
  const keys = new Set<string>();
  for (const m of block.matchAll(/^\s{14}([A-Za-z]+): \{ type:/gm)) keys.add(m[1]);
  return keys;
}

describe('判定指令词形 ⊆ schema（cr-2032）', () => {
  const sources = { 'service.ts': stripComments(read('service.ts')), 'face.ts': stripComments(read('face.ts')) };

  it('dispatch_task{…} 里教的参数词都是 schema 属性', () => {
    const allowed = dispatchSchemaKeys();
    expect(allowed.has('delivery')).toBe(true); // 自检：schema 块定位正确
    for (const [file, src] of Object.entries(sources)) {
      for (const m of src.matchAll(/dispatch\{([^{}]*)\}/g)) {
        for (const part of m[1].split(/[,+]/)) {
          const p = part.trim();
          if (!/[A-Za-z]/.test(p)) continue; // 拼接碎片（引号 / 空白）跳过
          const key = /^([A-Za-z_]+)/.exec(p)?.[1];
          expect(key, file + ': dispatch_task{' + m[1] + '}').toBeDefined();
          expect(allowed.has(key!), file + ': dispatch_task{' + m[1] + '} 的 ' + key).toBe(true);
        }
      }
    }
  });

  it('delivery 教的值只有 steer / queue；不再教 next-turn / lane', () => {
    for (const [file, src] of Object.entries(sources)) {
      for (const m of src.matchAll(/delivery[\\s]*[:=][\\s]*"([a-z-]+)"/g)) {
        expect(['steer', 'queue'], file + ': delivery=' + m[1]).toContain(m[1]);
      }
      expect(src, file + ' 仍教 next-turn').not.toMatch(/dispatch\{continue\}\+next-turn|delivery[\\s]*[:=][\\s]*"next-turn"/);
      expect(src, file + ' 仍教 lane').not.toMatch(/\blane[\\s]*[:=][\\s]*"/);
      expect(src, file + ' 仍用 +steer 简写').not.toMatch(/dispatch\{continue\}\+steer/);
    }
  });

  it('faceHasTool 点名的工具 ⊆ 判定者可达面（缺省面 ∪ 显式配置专用）', () => {
    // notify 退出缺省面（cr-2032）但实现保留给显式配置——判定信按面里有才教
    const reachable = new Set([...DEFAULT_RECEPTION_TOOLS, 'notify']);
    const names = [...sources['service.ts'].matchAll(/faceHasTool\('([a-z_]+)'\)/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(0);
    for (const n of names) expect(reachable.has(n), 'faceHasTool(' + n + ')').toBe(true);
  });
});
