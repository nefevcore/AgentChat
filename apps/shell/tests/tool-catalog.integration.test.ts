// ============================================================
// apps/shell/tests/tool-catalog.integration.test.ts —— tool-catalog.json 时效守门（cr-2138）
//
// 快照是生成物（scripts/gen-tool-catalog.mjs 真装配 dump）：改了工具 description /
// 参数 schema / 行集后忘重跑即陈旧，且无任何信号——cr-2127 / 2128 两提交时点均缺
// execute_mcp_tool，直到 cr-2130 才顺带补入；cr-git check 只查 CR 登记不比对时效，
// cr-1033 删 parity 锁后对账面悬空。本测试经 --out 把生成器重跑进临时目录，与入库
// 快照对拍：除 generatedAt 外一致，漂移即红——修法 = 重跑 node scripts/gen-tool-catalog.mjs。
// 生成器自建 mkdtemp 数据根；本测试另以 AGENTCHAT_DATA_ROOT 指向本轮 sandbox 目录，
// 环境不继承真实数据根（数据根隔离红线）。
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const SNAPSHOT = path.join(REPO, 'apps', 'catalog', 'tool-catalog.json');
const ROOT = path.join('sandbox', 'test-tool-catalog-' + process.pid);

/** 去 generatedAt（唯一合法差异——每次生成都是当下时刻） */
function bodyOf(file: string): Record<string, unknown> {
  const { generatedAt: _generatedAt, ...rest } = JSON.parse(fs.readFileSync(file, 'utf-8'));
  return rest;
}

describe('tool-catalog.json 时效守门', () => {
  it('重生成（--out 临时目录）与入库快照除 generatedAt 外一致', { timeout: 180_000 }, () => {
    fs.mkdirSync(ROOT, { recursive: true });
    const out = path.join(ROOT, 'tool-catalog.json');
    try {
      // --out 须绝对路径：子进程 cwd = 仓库根，相对路径会解析到别处（目录不存在 → 写失败）
      const r = spawnSync(process.execPath, [path.join('scripts', 'gen-tool-catalog.mjs'), '--out', path.resolve(out)], {
        cwd: REPO,
        encoding: 'utf-8',
        env: { ...process.env, AGENTCHAT_DATA_ROOT: path.resolve(ROOT) },
      });
      expect(r.status, `gen-tool-catalog 退出码 ${r.status}\n${r.stderr}`).toBe(0);
      const fresh = bodyOf(out);
      const committed = bodyOf(SNAPSHOT);
      expect(fresh, 'tool-catalog.json 陈旧：重跑 node scripts/gen-tool-catalog.mjs 后把快照一并提交').toEqual(committed);
      expect((fresh.tools as Array<{ name: string }>).length).toBeGreaterThan(0);
    } finally {
      fs.rmSync(ROOT, { recursive: true, force: true });
    }
  });
});
