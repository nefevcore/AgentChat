// ============================================================
// build-determinism.test.ts —— 通道构建确定性锁（cr-1642）
//
// 防的事故（cr-1488）：构建非确定性 → 测试内重建改写 client/dist → rev 漂
// → 宿主内存清单与盘面不一致 → 「构建了但不生效」误判为代码 bug。
// 锁形态：同一包连续两次 build-channel → index.js 字节等值 + manifest rev
// 等值（单包 ~1s；全量锁交给 CI 同款两次构建，此处只锁机制）。
// 第二锁（cr-1488 完整根因）：父进程 NODE_ENV=test/development 不得改变产物
// 字节——@vue/compiler-core 按加载时 NODE_ENV 选构建，vitest 泄漏即漂；
// build-channel 顶部锚定 production 后环境无关。
// ============================================================
import { describe, it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile) as (file: string, args: string[], opts: { cwd: string; timeout?: number; env?: NodeJS.ProcessEnv }) => Promise<{ stdout: string; stderr: string }>;
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PKG = 'ac-client-ui-agents'; // 含 .vue 的行——Vue 编译器 NODE_ENV 分支在锁面

const buildOnce = async (env: Record<string, string> = {}): Promise<{ rev: string; bytes: string }> => {
  await execFileAsync(process.execPath, [join(repoRoot, 'apps/ui/scripts/build-channel.mjs'), PKG], {
    cwd: repoRoot, timeout: 60_000,
    env: { ...process.env, ...env },
  });
  const dist = join(repoRoot, 'packages', PKG, 'client', 'dist');
  return {
    rev: (JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8')) as { rev: string }).rev,
    bytes: readFileSync(join(dist, 'index.js'), 'utf8'),
  };
};

describe('build-channel 确定性（cr-1488 根因锁）', () => {
  it('同源码两次构建：index.js 字节等值 + manifest rev 等值', async () => {
    const a = await buildOnce();
    const b = await buildOnce();
    expect(b.bytes).toBe(a.bytes);
    expect(b.rev).toBe(a.rev);
  }, 120_000);

  it('父进程 NODE_ENV=test / development 不改变产物字节（cr-1488 完整根因锁）', async () => {
    const base = await buildOnce({ NODE_ENV: 'production' });
    const asTest = await buildOnce({ NODE_ENV: 'test' });
    const asDev = await buildOnce({ NODE_ENV: 'development' });
    expect(asTest.rev, 'NODE_ENV=test 下 rev 漂——Vue 编译器走了 dev 构建').toBe(base.rev);
    expect(asDev.rev, 'NODE_ENV=development 下 rev 漂').toBe(base.rev);
    expect(asTest.bytes).toBe(base.bytes);
  }, 180_000);
});
