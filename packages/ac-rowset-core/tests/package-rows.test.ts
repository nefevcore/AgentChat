// ============================================================
// package-rows.test.ts —— 包自述能力行聚合锁（cr-1033 B1）
//
// 双源等价锁（B1-B2 窗口期）已随 B3 删能力区退役——聚合单源后的
// 新鲜度锁（JSON 能力区 == 聚合投影）在 base-docs.test.ts。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { aggregatePackageRows } from '../src/package-rows.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

const byId = (rows: Array<{ id: string }>) => [...rows].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

describe('cr-1033 包自述能力行聚合', () => {
  it('聚合面：29 行覆盖全部能力行（id 全集锚定——cr-2030 artifacts 退役；cr-2031 session-query→system-status；cr-1118 archive 归基座；cr-1182 datetime 归基座；cr-1791 computer；cr-1793 issue-tools 退役；cr-1932 submit；cr-1932 session-digest；cr-1934 help / host-face-tools；cr-1951 invoke——骨架零工具面）', () => {
    const aggregated = byId(aggregatePackageRows(REPO_ROOT));
    expect(aggregated).toHaveLength(29);
    expect(aggregated.map((r) => r.id)).toEqual([
      'ask-questions', 'auto-title', 'bench', 'browser', 'computer',
      'fs-search', 'fs-tools', 'goal', 'harness-tools', 'help', 'host-face-tools', 'invoke', 'math', 'mcp',
      'memory', 'messaging-tools', 'plugin-dev', 'restart', 'run-code', 'sap-adt', 'session-digest', 'shell-tools',
      'skill', 'str-replace-editor', 'subagent', 'submit', 'system-status', 'todo', 'web-tools',
    ]);
  });

  it('name 派生单源：link: + 包目录（多行包同 name）', () => {
    const rows = aggregatePackageRows(REPO_ROOT);
    const shellRowsPkg = rows.filter((r) => r.name === 'link:packages/ac-shell-rows');
    expect(shellRowsPkg.map((r) => r.id).sort()).toEqual(['auto-title', 'plugin-dev', 'restart', 'session-digest', 'system-status']); // cr-1118 archive 归基座；cr-1932 session-digest 自 archive 拆出
    expect(rows.filter((r) => r.name === 'link:packages/ac-web-tools').map((r) => r.id)).toEqual(['web-tools']); // cr-1717：browser 行拆出独立包
    expect(rows.filter((r) => r.name === 'link:packages/ac-browser').map((r) => r.id)).toEqual(['browser']);
    expect(rows.filter((r) => r.name === 'link:packages/ac-computer-use').map((r) => r.id)).toEqual(['computer']); // cr-1791
  });

  it('词汇白名单 / 撞名 / 缺 id fail-loud', () => {
    const ROOT = path.join('sandbox', 'test-package-rows-' + process.pid);
    const write = (dir: string, ac: unknown) => {
      fs.mkdirSync(path.join(ROOT, 'packages', dir), { recursive: true });
      fs.writeFileSync(path.join(ROOT, 'packages', dir, 'package.json'),
        JSON.stringify({ name: dir, ac }), 'utf-8');
    };
    try {
      write('pkg-a', { rows: [{ id: 'x', name: 'link:packages/pkg-a' }] });
      expect(() => aggregatePackageRows(ROOT)).toThrow('白名单外字段');
      // configKeys（cr-1037 批3b）：键面自述聚合——字符串数组透传、非字符串拒
      write('pkg-a', { rows: [{ id: 'x', configKeys: ['level', 'headless'] }] });
      expect(aggregatePackageRows(ROOT)[0]?.configKeys).toEqual(['level', 'headless']);
      write('pkg-a', { rows: [{ id: 'x', configKeys: ['ok', 3] }] });
      expect(aggregatePackageRows(ROOT)[0]?.configKeys).toBeUndefined(); // 非全字符串 = 视同未声明
      write('pkg-a', { rows: [{ id: 'x' }, { id: 'x' }] });
      expect(() => aggregatePackageRows(ROOT)).toThrow('撞名');
      write('pkg-a', { rows: [{ description: '无 id' }] });
      expect(() => aggregatePackageRows(ROOT)).toThrow('缺 id');
    } finally {
      fs.rmSync(ROOT, { recursive: true, force: true });
    }
  });
});
