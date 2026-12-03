// ============================================================
// ac-glob-core：pathNotFoundHint —— 「路径不存在」纠偏提示（cr-1564 / ISSUE-46）
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathNotFoundHint } from '../src/index.ts';

const tmps: string[] = [];
function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-hint-'));
  tmps.push(dir);
  return dir;
}
const posix = (p: string): string => p.split(path.sep).join('/');

afterEach(() => {
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('pathNotFoundHint', () => {
  it('① 最近存在的祖先 + 缺失段；② 旧包名形态按前缀近似命中（ac-session → ac-session-core）', async () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, 'packages', 'ac-session-core', 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'packages', 'ac-session-core', 'src', 'x.ts'), '1');
    const input = 'packages/ac-session/src/x.ts';
    const lines = await pathNotFoundHint(input, path.resolve(root, input), { anchor: root });
    expect(lines).toContain(`最近存在的祖先: ${posix(root)}/packages（缺失段: ac-session/src/x.ts）`);
    expect(lines.join('\n')).toContain('祖先下近似「ac-session」的条目: ac-session-core/');
    // ③ 同名末段在近似目录下命中——两条信息叠加即给出可直接使用的路径
    expect(lines.join('\n')).toContain('末段「x.ts」在祖先子树内的命中（相对锚点，可直接作 path）: packages/ac-session-core/src/x.ts');
    // 换基准不可解析：不出对应行
    expect(lines.some((l) => l.startsWith('同一输入换基准'))).toBe(false);
  });

  it('② 无近似条目时给目录样本（目录在前、黑名单条目不外显）；空目录如实告知', async () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, 'packages', 'ac-session-core'), { recursive: true });
    fs.writeFileSync(path.join(root, 'packages', 'README.md'), 'x');
    fs.writeFileSync(path.join(root, 'packages', '.env'), 'SECRET');
    const input = 'packages/ac-groups';
    const lines = await pathNotFoundHint(input, path.resolve(root, input), {
      anchor: root,
      isDenied: (abs) => abs.endsWith('.env'),
    });
    expect(lines.join('\n')).toContain('祖先下无近似「ac-groups」的条目（目录含: ac-session-core/、README.md）');
    expect(lines.join('\n')).not.toContain('.env');
    const empty = path.join(root, 'empty');
    fs.mkdirSync(empty);
    const l2 = await pathNotFoundHint('empty/x', path.join(empty, 'x'), { anchor: root });
    expect(l2).toContain('祖先目录为空');
  });

  it('② 大小写 / 编辑距离 ≤2 近似（短名不巧合）', async () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, 'Packages'), { recursive: true });
    fs.mkdirSync(path.join(root, 'protocol'), { recursive: true });
    fs.mkdirSync(path.join(root, 'ab'), { recursive: true });
    const near = async (name: string): Promise<string> =>
      (await pathNotFoundHint(name, path.join(root, name), { anchor: root })).join('\n');
    expect(await near('packages')).toContain('祖先下近似「packages」的条目: Packages/');
    expect(await near('protcol')).toContain('祖先下近似「protcol」的条目: protocol/');
    // 短名（<4）不做编辑距离近似：ab 与 xy 距离 2 也不算近似
    expect(await near('xy')).toContain('祖先下无近似「xy」');
  });

  it('③ 末段同名在祖先子树内命中（目录放错层级：<root>/workspace/.runtime/logs → .runtime/logs），路径相对锚点输出', async () => {
    const root = tmpRoot();
    const anchor = path.join(root, 'files', 'tester');
    fs.mkdirSync(anchor, { recursive: true });
    fs.mkdirSync(path.join(root, '.runtime', 'logs'), { recursive: true });
    fs.mkdirSync(path.join(root, 'node_modules', 'logs'), { recursive: true }); // SKIP_DIRS 不进
    const input = path.join(root, 'workspace', '.runtime', 'logs');
    const lines = await pathNotFoundHint(input, input, { anchor });
    expect(lines).toContain(`最近存在的祖先: ${posix(root)}（缺失段: workspace/.runtime/logs）`);
    expect(lines.join('\n')).toContain('末段「logs」在祖先子树内的命中（相对锚点，可直接作 path）: ../../.runtime/logs');
  });

  it('④ 同一输入沿锚点父链换基准可解析（数据根相对路径 files/shared/x 被当成锚点相对）', async () => {
    const root = tmpRoot();
    const anchor = path.join(root, 'files', '__creator__');
    fs.mkdirSync(anchor, { recursive: true });
    fs.mkdirSync(path.join(root, 'files', 'shared'), { recursive: true });
    fs.writeFileSync(path.join(root, 'files', 'shared', 'platform_digest.json'), '{}');
    const input = 'files/shared/platform_digest.json';
    const lines = await pathNotFoundHint(input, path.resolve(anchor, input), { anchor });
    // 输入自带 files/ 前缀：可解析的基准是数据根本身（files/ 的上一级），不是 files/
    expect(lines.join('\n')).toContain(`同一输入换基准可解析: 相对 ${posix(root)} → ${posix(root)}/files/shared/platform_digest.json`);
    // 绝对路径输入不做换基准尝试
    const absInput = path.join(anchor, input);
    const l2 = await pathNotFoundHint(absInput, absInput, { anchor });
    expect(l2.some((l) => l.startsWith('同一输入换基准'))).toBe(false);
  });

  it('⑤ 盘符后无分隔符指纹（JS 字符串字面量吃掉反斜杠）；中间段是文件；祖先被拒不列条目不搜子树', async () => {
    const root = tmpRoot();
    fs.writeFileSync(path.join(root, 'a.txt'), 'x');
    const drive = await pathNotFoundHint('C:Usersfoo\\bar\\x.ts', path.join(root, 'nope', 'x.ts'), { anchor: root });
    expect(drive.join('\n')).toContain('盘符后无分隔符');
    const mid = await pathNotFoundHint('a.txt/sub', path.join(root, 'a.txt', 'sub'), { anchor: root });
    expect(mid).toEqual([`路径中间段 ${posix(root)}/a.txt 是文件而非目录`]);
    fs.mkdirSync(path.join(root, 'secret', 'inner'), { recursive: true });
    fs.writeFileSync(path.join(root, 'secret', 'target.md'), 'x');
    fs.writeFileSync(path.join(root, 'secret', 'inner', 'target.md'), 'x');
    const denied = await pathNotFoundHint('secret/zzz/target.md', path.join(root, 'secret', 'zzz', 'target.md'), {
      anchor: root,
      isDenied: (abs) => abs.startsWith(path.join(root, 'secret')),
    });
    expect(denied).toEqual([`最近存在的祖先: ${posix(root)}/secret（缺失段: zzz/target.md）`]);
  });
});
