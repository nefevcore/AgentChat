// ============================================================
// ac-fs-tools / ac-fs-search / ac-str-replace-editor 工具行：
// 注册回收 + 沙箱 + read/write/edit + glob/grep + 四命令编辑器
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, Service, type Fiber } from '@agentchat/cordis';
import * as toolsRow from 'ac-tools';
import * as llmRow from 'ac-llm';
import * as loopRow from 'ac-agent-loop';
import * as fsToolsRow from 'ac-fs-tools';
import * as fsSearchRow from 'ac-fs-search';
import * as sreRow from 'ac-str-replace-editor';
import { grantedSharesFor } from 'ac-agents-core';
type ExecRes = { ok: boolean; output: any; error?: string; interrupt?: any };
async function exec(ctx: Context, call: Record<string, unknown>): Promise<ExecRes> {
  return (await ctx.tools.execute(call as never)) as ExecRes;
}

const tmps: string[] = [];
function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-fs-'));
  tmps.push(dir);
  return dir;
}

const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];

async function boot(root: string) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows: Array<[unknown, unknown]> = [
    [toolsRow, undefined],
    [llmRow, undefined],
    [loopRow, undefined],
    [fsToolsRow, { workdir: root }],
    [fsSearchRow, { workdir: root }],
    [sreRow, { workdir: root }],
  ];
  for (const [plugin, config] of rows) {
    const fiber = config === undefined ? ctx.plugin(plugin as any) : ctx.plugin(plugin as any, config);
    await fiber;
    fibers.push(fiber);
  }
  booted.push({ ctx, fibers });
  return { ctx, fibers };
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('ac-fs-tools', () => {
  it('read：行号内容 + 目录列表；分页与 token 截断标注', async () => {
    const root = tmpRoot();
    fs.writeFileSync(path.join(root, 'a.txt'), 'l1\nl2\nl3\n');
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: 'read', args: { file_path: 'a.txt' } });
    expect(r.ok).toBe(true);
    expect(r.output).toMatchObject({ total_lines: 4 });
    expect(r.output.content).toContain('1:l1');
    expect(r.output.content).toContain('4:'); // 尾空行也计数
    const p2 = await exec(ctx, { name: 'read', args: { file_path: 'a.txt', offset: 2, limit: 1 } });
    expect(p2.output.content).toBe('2:l2');
    fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
    const dir = await exec(ctx, { name: 'read', args: { file_path: '.' } });
    expect(dir.output).toMatchObject({ type: 'directory' });
    // 发现面条目过滤（对齐 glob/grep 结果过滤）：.env 条目名不外显
    expect(dir.output.items.map((i: { name: string }) => i.name)).toEqual(['a.txt']);
    // token 截断（大文件）
    fs.writeFileSync(path.join(root, 'big.txt'), `${'word '.repeat(60000)}\n`);
    const big = await exec(ctx, { name: 'read', args: { file_path: 'big.txt', limit: 5000 } });
    expect(big.output.note).toContain('token 预算');
  });

  it('write/edit/str_replace_editor risk 自评接线（cr-1078）：沙箱内相对路径 allow、越界/绝对 ask、view 恒 allow', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const w = ctx.tools.get('write')!;
    expect(w.risk?.({ file_path: 'src/a.ts', content: 'x' })).toBe('allow');
    expect(w.risk?.({ file_path: 'src\\a.ts', content: 'x' })).toBe('allow');
    expect(w.risk?.({ file_path: 'C:/Windows/x', content: 'x' })).toBe('ask');
    expect(w.risk?.({ file_path: '../x', content: 'x' })).toBe('ask');
    // 旧参数键兼容（readPathArg 兜底链）
    expect(w.risk?.({ path: 'a.txt', content: 'x' })).toBe('allow');
    const e = ctx.tools.get('edit')!;
    expect(e.risk?.({ file_path: 'a.ts', old_string: 'x', new_string: 'y' })).toBe('allow');
    expect(e.risk?.({ file_path: '/etc/x', old_string: 'x', new_string: 'y' })).toBe('ask');
    const s = ctx.tools.get('str_replace_editor')!;
    expect(s.risk?.({ command: 'view', path: '/abs' })).toBe('allow');
    expect(s.risk?.({ command: 'create', path: 'ok.txt', file_text: 'x' })).toBe('allow');
    expect(s.risk?.({ command: 'create', path: '../x', file_text: 'x' })).toBe('ask');
  });

  it('write：建目录写文件；沙箱越界拒绝；.env 黑名单拒绝', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const r = await exec(ctx, {
      name: 'write',
      args: { file_path: 'nested/dir/f.txt', content: 'hello' },
    });
    expect(r.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, 'nested/dir/f.txt'), 'utf-8')).toBe('hello');
    // 新建文件 = 全量新增（工具卡 Label +N 数据源）
    expect(r.output.diff_added).toBe(1);
    expect(r.output.diff_removed).toBe(0);
    const out = await exec(ctx, {
      name: 'write',
      args: { file_path: '../escape.txt', content: 'x' },
    });
    expect(out.ok).toBe(false);
    expect(out.error).toContain('沙箱');
    const denied = await exec(ctx, { name: 'write', args: { file_path: '.env', content: 'x' } });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('敏感文件黑名单');
  });

  it('edit：old/new 替换 + 增删统计 + readback；成功输出不带 diff 文本（cr-1663）；模糊匹配；旧形态迁移引导', async () => {
    const root = tmpRoot();
    fs.writeFileSync(path.join(root, 'e.txt'), 'alpha\n“quoted”\ngamma\n');
    const { ctx } = await boot(root);
    const r = await exec(ctx, {
      name: 'edit',
      args: { file_path: 'e.txt', old_string: '"quoted"', new_string: 'REPLACED' }, // ASCII 引号 → 模糊命中
    });
    expect(r.ok).toBe(true);
    expect(r.output.fuzzy_matches).toBe(1);
    // 行级增删统计（Label +N -M 数据源）：单行改写 → +1 -1
    expect(r.output.diff_added).toBe(1);
    expect(r.output.diff_removed).toBe(1);
    // cr-1663：diff 文本体与 edits_applied 不再回显（模型自付 old/new 的复述）；落点核验由 readback 承担
    expect(r.output).not.toHaveProperty('diff');
    expect(r.output).not.toHaveProperty('edits_applied');
    expect(r.output.first_changed_line).toBe(2);
    expect(r.output.readback).toContain('2 REPLACED');
    expect(fs.readFileSync(path.join(root, 'e.txt'), 'utf-8')).toBe('alpha\nREPLACED\ngamma\n');
    const legacy = await exec(ctx, { name: 'edit', args: { file_path: 'e.txt', input: '[x#1]' } });
    expect(legacy.ok).toBe(false);
    expect(legacy.error).toContain('已移除');
  });

  it('cr-1672 edit anchor：按行切原文（Tab/缩进保真、跨多行、文件末行）+ readback；互斥/越界/非法范围拒绝', async () => {
    const root = tmpRoot();
    const body = 'l1\n\tl2\n    l4 spaces\nl3 "q" `t` ${x}\n';
    fs.writeFileSync(path.join(root, 'a.txt'), body);
    const { ctx } = await boot(root);
    // 单行（Tab 缩进保真）：old_string 由工具切出 "\tl2"——模型不必转录 Tab
    const r1 = await exec(ctx, { name: 'edit', args: { file_path: 'a.txt', anchor: { from: 2, to: 2 }, new_string: '\tL2' } });
    expect(r1.ok).toBe(true);
    expect(r1.output.fuzzy_matches).toBe(0);
    expect(r1.output.first_changed_line).toBe(2);
    expect(r1.output.readback).toContain('2 \tL2');
    // 跨多行（含引号/反引号/${ 的行——不经模型转录即无转义问题）
    const r2 = await exec(ctx, { name: 'edit', args: { file_path: 'a.txt', anchor: { from: 3, to: 4 }, new_string: 'L3\nL4' } });
    expect(r2.ok).toBe(true);
    expect(r2.output.diff_removed).toBe(2);
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf-8')).toBe('l1\n\tL2\nL3\nL4\n');
    // 文件末行（to == total_lines，含尾换行后的空行计数与 read 一致）
    const r3 = await exec(ctx, { name: 'edit', args: { file_path: 'a.txt', anchor: { from: 4, to: 4 }, new_string: 'LAST' } });
    expect(r3.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf-8')).toBe('l1\n\tL2\nL3\nLAST\n');
    // 互斥：anchor + old_string 都给 → 拒
    const both = await exec(ctx, { name: 'edit', args: { file_path: 'a.txt', anchor: { from: 1, to: 1 }, old_string: 'l1', new_string: 'X' } });
    expect(both.ok).toBe(false);
    expect(both.error).toContain('只能给一个');
    // 都无 → 拒并指引 anchor
    const none = await exec(ctx, { name: 'edit', args: { file_path: 'a.txt', new_string: 'X' } });
    expect(none.ok).toBe(false);
    expect(none.error).toContain('anchor');
    // 越界：to > 总行数
    const over = await exec(ctx, { name: 'edit', args: { file_path: 'a.txt', anchor: { from: 1, to: 99 }, new_string: 'X' } });
    expect(over.ok).toBe(false);
    expect(over.error).toContain('越界');
    // 非法范围：from > to / from < 1
    expect((await exec(ctx, { name: 'edit', args: { file_path: 'a.txt', anchor: { from: 3, to: 1 }, new_string: 'X' } })).error).toContain('非法');
    expect((await exec(ctx, { name: 'edit', args: { file_path: 'a.txt', anchor: { from: 0, to: 1 }, new_string: 'X' } })).error).toContain('非法');
    // 非对象 anchor
    expect((await exec(ctx, { name: 'edit', args: { file_path: 'a.txt', anchor: [1, 2], new_string: 'X' } })).error).toContain('须为对象');
    expect(fs.readFileSync(path.join(root, 'a.txt'), 'utf-8')).toBe('l1\n\tL2\nL3\nLAST\n');
  });

  it('edit 文件不存在：回显原始路径；无分隔符时补「反斜杠可能被转义吃掉」提示（cr-1505 / ISSUE-42）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    // ① 现场形态：模型把 Windows 路径写进 JS 字符串字面量，反斜杠全被转义吃掉
    //    ⟹ 原始 file_path 一个分隔符都没有。提示必须在这一层判——跑到
    //    ac-edit-core 时路径已被 sandbox.resolve 成绝对路径（恒含分隔符）。
    const mangled = await exec(ctx, {
      name: 'edit',
      args: { file_path: 'AgentChatpackagesac-inbound-rowsrcservice.ts', old_string: 'a', new_string: 'b' },
    });
    expect(mangled.ok).toBe(false);
    expect(mangled.error).toContain('AgentChatpackagesac-inbound-rowsrcservice.ts');
    expect(mangled.error).toContain('分隔符');
    // ② 带分隔符的正常相对路径：只报不存在，不补转义提示（避免噪音）
    const normal = await exec(ctx, {
      name: 'edit',
      args: { file_path: 'sub/nope.txt', old_string: 'a', new_string: 'b' },
    });
    expect(normal.ok).toBe(false);
    expect(normal.error).toContain('文件不存在');
    expect(normal.error).not.toContain('分隔符');
  });

  it('read/edit 路径不存在：附纠偏提示——最近存在祖先 + 近似条目（cr-1564 / ISSUE-46）；黑名单条目不外显', async () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, 'packages', 'ac-session-core'), { recursive: true });
    fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(root, 'a.txt'), 'x');
    const { ctx } = await boot(root);
    // read：此前回 Node 裸文案 ENOENT: no such file or directory, stat '…'（无纠偏信息）
    const r = await exec(ctx, { name: 'read', args: { file_path: 'packages/ac-session/x.ts' } });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('路径不存在: packages/ac-session/x.ts');
    expect(r.error).toContain(`最近存在的祖先: ${path.join(root, 'packages').split(path.sep).join('/')}（缺失段: ac-session/x.ts）`);
    expect(r.error).toContain('祖先下近似「ac-session」的条目: ac-session-core/');
    // 黑名单条目名不进提示（与 read 目录列表同口径）
    const bare = await exec(ctx, { name: 'read', args: { file_path: 'zzz.txt' } });
    expect(bare.error).toContain('祖先下无近似「zzz.txt」的条目');
    expect(bare.error).not.toContain('.env');
    // 中间段是文件：ENOTDIR 同走纠偏
    const mid = await exec(ctx, { name: 'read', args: { file_path: 'a.txt/sub' } });
    expect(mid.error).toContain('是文件而非目录');
    // edit：edit-core 的「文件不存在」之后接同一纠偏提示
    const ed = await exec(ctx, { name: 'edit', args: { file_path: 'packages/ac-session/x.ts', old_string: 'a', new_string: 'b' } });
    expect(ed.error).toContain('文件不存在');
    expect(ed.error).toContain('最近存在的祖先');
    expect(ed.error).toContain('ac-session-core/');
  });

  it('注册随行卸载回收', async () => {
    const root = tmpRoot();
    const { ctx, fibers } = await boot(root);
    expect(ctx.tools.has('read')).toBe(true);
    await fibers[1].dispose();
    expect(ctx.tools.has('read')).toBe(false);
    expect(ctx.tools.has('glob')).toBe(true); // 其他行不受影响
  });
});

describe('ac-fs-search', () => {
  it('glob：无 / 模式匹配任意深度文件名；mtime 排序', async () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'a.ts'), 'x');
    fs.writeFileSync(path.join(root, 'src', 'b.ts'), 'x');
    fs.writeFileSync(path.join(root, 'src', 'c.js'), 'x');
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: 'glob', args: { pattern: '*.ts' } });
    expect(r.output.paths.sort()).toEqual(['a.ts', 'src/b.ts']);
    const r2 = await exec(ctx, { name: 'glob', args: { pattern: 'src/**' } });
    expect(r2.output.paths.sort()).toEqual(['src/b.ts', 'src/c.js']);
  });

  it('grep：正则 + include 过滤 + 二进制跳过', async () => {
    const root = tmpRoot();
    fs.writeFileSync(path.join(root, 'a.ts'), 'hello world\nsecond line\n');
    fs.writeFileSync(path.join(root, 'b.js'), 'hello again\n');
    fs.writeFileSync(path.join(root, 'bin.dat'), Buffer.from([0x00, 0x01, 0x02, 0x68, 0x69]));
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: 'grep', args: { pattern: 'hello' } });
    expect(r.output.total).toBe(2);
    expect(r.output.groups.map((g: { path: string }) => g.path).sort()).toEqual(['a.ts', 'b.js']);
    const r2 = await exec(ctx, { name: 'grep', args: { pattern: 'hello', include: '*.ts' } });
    expect(r2.output.groups).toHaveLength(1);
    // 单文件直搜
    const r3 = await exec(ctx, { name: 'grep', args: { pattern: 'second', path: 'a.ts' } });
    expect(r3.output.groups[0].matches[0]).toMatchObject({ line: 2 });
    // include 校验
    const bad = await exec(ctx, { name: 'grep', args: { pattern: 'x', include: '*.ts,*.js' } });
    expect(bad.ok).toBe(false);
    expect(bad.error).toContain('逗号列表');
  });

  it('glob/grep 路径不存在：附纠偏提示（最近存在祖先 + 同名命中相对锚点输出；cr-1564 / ISSUE-46）', async () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
    fs.mkdirSync(path.join(root, '.runtime', 'logs'), { recursive: true });
    fs.writeFileSync(path.join(root, '.runtime', 'logs', 'host.log'), 'x');
    const { ctx } = await boot(root);
    // 目录放错层级：末段 logs 同名在 .runtime/ 下命中，相对锚点可直接作 path
    const g = await exec(ctx, { name: 'glob', args: { pattern: '*.log', path: 'workspace/.runtime/logs' } });
    expect(g.ok).toBe(false);
    expect(g.error).toContain('路径不存在: workspace/.runtime/logs');
    expect(g.error).toContain('最近存在的祖先');
    expect(g.error).toContain('末段「logs」在祖先子树内的命中（相对锚点，可直接作 path）: .runtime/logs');
    const follow = await exec(ctx, { name: 'glob', args: { pattern: '*.log', path: '.runtime/logs' } });
    expect(follow.output.paths).toEqual(['.runtime/logs/host.log']);
    // grep：同款纠偏（此前只对父目录存在的兄弟编辑距离 ≤2 给近邻建议）
    const r = await exec(ctx, { name: 'grep', args: { pattern: 'x', path: 'workspace/.runtime/logs' } });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('路径不存在: workspace/.runtime/logs');
    expect(r.error).toContain('.runtime/logs');
  });

  it('敏感黑名单文件不进检索结果', async () => {
    const root = tmpRoot();
    fs.writeFileSync(path.join(root, 'ok.txt'), 'secret marker\n');
    fs.writeFileSync(path.join(root, '.env'), 'secret marker\n');
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: 'grep', args: { pattern: 'secret marker' } });
    expect(r.output.total).toBe(1);
    expect(r.output.groups[0].path).toBe('ok.txt');
  });

  it('grep include（rg 路径）：SKIP_DIRS 目录不因 include 泄漏进结果（cr-814）', async () => {
    const root = tmpRoot();
    fs.writeFileSync(path.join(root, 'normal.ts'), 'LEAKMARK-normal\n');
    fs.mkdirSync(path.join(root, '.git'), { recursive: true });
    fs.writeFileSync(path.join(root, '.git', 'leaked.ts'), 'LEAKMARK-leaked\n');
    fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(root, 'dist', 'leaked.ts'), 'LEAKMARK-leaked\n');
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: 'grep', args: { pattern: 'LEAKMARK', include: '*.ts' } });
    expect(r.output.total).toBe(1);
    expect(r.output.groups.map((g: { path: string }) => g.path)).toEqual(['normal.ts']);
  });

  it('grep（rg 路径）：file-snapshots 快照镜像树不进结果（cr-1205）', async () => {
    const root = tmpRoot();
    fs.writeFileSync(path.join(root, 'normal.ts'), 'SNAPMARK\n');
    fs.mkdirSync(path.join(root, 'file-snapshots'), { recursive: true });
    fs.writeFileSync(path.join(root, 'file-snapshots', 'mirror.ts'), 'SNAPMARK\n');
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: 'grep', args: { pattern: 'SNAPMARK', include: '*.ts' } });
    expect(r.output.total).toBe(1);
    expect(r.output.groups.map((g: { path: string }) => g.path)).toEqual(['normal.ts']);
  });

  it('glob path 基准（cr-1197）：模式在搜索根空间求值；锚点内输出保持锚点相对', async () => {
    const root = tmpRoot();
    fs.mkdirSync(path.join(root, 'sub', 'deep'), { recursive: true });
    fs.writeFileSync(path.join(root, 'sub', 'x.ts'), 'x');
    fs.writeFileSync(path.join(root, 'sub', 'deep', 'd.ts'), 'x');
    fs.writeFileSync(path.join(root, 'top.ts'), 'x');
    const { ctx } = await boot(root);
    // 收窄根 + 前缀模式：相对搜索根求值（此前在锚点空间匹配——收窄根后零命中）
    const r = await exec(ctx, { name: 'glob', args: { pattern: 'deep/*.ts', path: 'sub' } });
    expect(r.output.paths).toEqual(['sub/deep/d.ts']); // 输出锚点相对（read 直连）
    // matchBase（无 /）按文件名匹配，不受基准影响；输出仍带锚点前缀
    const r1 = await exec(ctx, { name: 'glob', args: { pattern: '*.ts', path: 'sub' } });
    expect(r1.output.paths.sort()).toEqual(['sub/deep/d.ts', 'sub/x.ts']);
    // 锚点外根：rel 相对搜索根（read 回读需以 path 拼回）
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-fs-out-'));
    tmps.push(outside);
    fs.writeFileSync(path.join(outside, 'y.ts'), 'y');
    const r2 = await exec(ctx, { name: 'glob', args: { pattern: '*.ts', path: outside } });
    expect(r2.output.paths).toEqual(['y.ts']);
    expect(r2.output.root).toBe(outside);
  });

  it('glob 多段字面前缀：剪枝按段序生效，路径序靠后的目录不丢失（cr-814）', async () => {
    const root = tmpRoot();
    // 复刻事故形态：字面前缀指向的目录前有按名序吃满预算的大目录
    fs.mkdirSync(path.join(root, 'aaa-big'), { recursive: true });
    fs.mkdirSync(path.join(root, 'pkg', 'tool-smoke'), { recursive: true });
    for (let i = 0; i < 20005; i++) {
      fs.writeFileSync(path.join(root, 'aaa-big', `f${i}.ts`), 'x');
    }
    fs.writeFileSync(path.join(root, 'pkg', 'tool-smoke', 'a.txt'), 'x');
    fs.writeFileSync(path.join(root, 'pkg', 'tool-smoke', 'b.txt'), 'x');
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: 'glob', args: { pattern: 'pkg/tool-smoke/*.txt' } });
    expect(r.ok).toBe(true);
    expect(r.output.capped ?? false).toBe(false); // 剪枝生效：aaa-big 整树不进入
    expect(r.output.paths.sort()).toEqual(['pkg/tool-smoke/a.txt', 'pkg/tool-smoke/b.txt']);
  }, 50_000); // 写 2 万文件的重型用例：并行 IO 慢化下默认超时不够（单跑 ~19s）
});

describe('ac-str-replace-editor', () => {
  it('view：行号视图 + view_range；目录两层列表', async () => {
    const root = tmpRoot();
    fs.writeFileSync(path.join(root, 'v.txt'), 'one\ntwo\nthree\n');
    const { ctx } = await boot(root);
    const r = await exec(ctx, { name: 'str_replace_editor', args: { command: 'view', path: 'v.txt' } });
    expect(r.output.content).toContain('     1  one');
    const r2 = await exec(ctx, {
      name: 'str_replace_editor',
      args: { command: 'view', path: 'v.txt', view_range: [2, -1] },
    });
    expect(r2.output.content).toContain('     2  two');
    expect(r2.output.content).not.toContain('one\n');
    const d = await exec(ctx, { name: 'str_replace_editor', args: { command: 'view', path: '.' } });
    expect(d.output.content).toContain('d\t');
  });

  it('create / str_replace（唯一性）/ insert（行边界）', async () => {
    const root = tmpRoot();
    const { ctx } = await boot(root);
    const c = await exec(ctx, {
      name: 'str_replace_editor',
      args: { command: 'create', path: 'n.txt', file_text: 'aa\nbb\ncc\n' },
    });
    expect(c.ok).toBe(true);
    const dup = await exec(ctx, {
      name: 'str_replace_editor',
      args: { command: 'create', path: 'n.txt', file_text: 'x' },
    });
    expect(dup.ok).toBe(false);
    const s = await exec(ctx, {
      name: 'str_replace_editor',
      args: { command: 'str_replace', path: 'n.txt', old_str: 'bb', new_str: 'BB' },
    });
    expect(s.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, 'n.txt'), 'utf-8')).toBe('aa\nBB\ncc\n');
    const multi = await exec(ctx, {
      name: 'str_replace_editor',
      args: { command: 'str_replace', path: 'n.txt', old_str: 'a', new_str: 'z' },
    });
    expect(multi.ok).toBe(false);
    expect(multi.error).toContain('2 次');
    const i = await exec(ctx, {
      name: 'str_replace_editor',
      args: { command: 'insert', path: 'n.txt', insert_line: 0, new_str: 'HEAD' },
    });
    expect(i.ok).toBe(true);
    expect(fs.readFileSync(path.join(root, 'n.txt'), 'utf-8')).toBe('HEAD\naa\nBB\ncc\n');
  });
});

// ============================================================
// settings.security.allowedPaths 端到端（经 workspace 沙箱面进基线 resolver）
// ============================================================

/** 最小 workspace 沙箱面（SandboxWorkdirSource 全形态）：按表出基准与授予根；
 *  sessions 表模拟 singles 挂载（conversationId → 基准指向工作区根 + 授予并出） */
class FakeWorkspaceService extends Service {
  private table: Record<string, { base?: string; grants?: string[]; agentDir?: string }>;
  private sessions: Record<string, string>;

  constructor(
    ctx: Context,
    options: {
      agents?: Record<string, { base?: string; grants?: string[]; agentDir?: string }>;
      sessions?: Record<string, string>;
      root?: string;
    } = {},
  ) {
    super(ctx, 'workspace');
    this.table = options.agents ?? {};
    this.sessions = options.sessions ?? {};
    this.rootValue = options.root;
  }

  private rootValue: string | undefined;
  get root(): string | undefined {
    return this.rootValue;
  }

  sandboxWorkdir(id?: string, conversationId?: string): string | undefined {
    const session = conversationId !== undefined ? this.sessions[conversationId] : undefined;
    if (session) return session;
    return id !== undefined ? this.table[id]?.base : undefined;
  }

  sandboxAllowedPaths(id?: string, conversationId?: string): string[] {
    const granted = (id !== undefined ? this.table[id]?.grants : undefined) ?? [];
    const session = conversationId !== undefined ? this.sessions[conversationId] : undefined;
    // cr-1654：镜像 WorkspaceShim 的共享并根
    const shared = id !== undefined && this.rootValue !== undefined ? grantedSharesFor(this.rootValue, id).map((g) => g.path) : [];
    return session ? [...granted, ...shared, session] : [...granted, ...shared];
  }

  agentWorkdir(id?: string): string | undefined {
    return id !== undefined ? this.table[id]?.agentDir : undefined;
  }
}

describe('ac-fs-tools × workspace 沙箱面（allowedPaths 端到端）', () => {
  async function bootWs(
    root: string,
    agents: Record<string, { base?: string; grants?: string[]; agentDir?: string }>,
    sessions: Record<string, string> = {},
    dataRoot?: string,
  ) {
    const ctx = new Context();
    const fibers: Fiber[] = [];
    const rows: Array<[unknown, unknown]> = [
      [toolsRow, undefined],
      [llmRow, undefined],
      [loopRow, undefined],
      [FakeWorkspaceService, { agents, sessions, root: dataRoot }],
      [fsToolsRow, { workdir: root }],
    ];
    for (const [plugin, config] of rows) {
      const fiber = config === undefined ? ctx.plugin(plugin as any) : ctx.plugin(plugin as any, config);
      await fiber;
      fibers.push(fiber);
    }
    booted.push({ ctx, fibers });
    return { ctx, fibers };
  }

  it('cr-1654 共享授予端到端：A share → B 绝对路径写放行（沙箱并根 + risk allow）→ unshare → B 越界；转授/越界/deny 拒', async () => {
    const root = tmpRoot();
    const dataRoot = path.join(root, 'data');
    const aBase = path.join(root, 'files', 'alpha');
    const bBase = path.join(root, 'files', 'beta');
    fs.mkdirSync(aBase, { recursive: true });
    fs.mkdirSync(bBase, { recursive: true });
    fs.mkdirSync(path.join(dataRoot, 'agents'), { recursive: true });
    fs.writeFileSync(path.join(aBase, 'shared.ts'), 'v1\n', 'utf-8');
    fs.writeFileSync(path.join(aBase, '.env'), 'SECRET', 'utf-8');
    const { ctx } = await bootWs(root, { alpha: { base: aBase }, beta: { base: bBase } }, {}, dataRoot);
    // B 未获共享：A 的文件对 B 越界
    const denied0 = await exec(ctx, { name: 'write', agentId: 'beta', args: { file_path: path.join(aBase, 'shared.ts'), content: 'x' } });
    expect(denied0.ok).toBe(false);
    expect(denied0.error).toContain('越界');
    // A share 给 B（相对路径 = A 空间内）
    const s = await exec(ctx, { name: 'share', agentId: 'alpha', args: { file_path: 'shared.ts', members: ['beta'] } });
    expect(s.ok).toBe(true);
    // B 用绝对路径 edit：沙箱并根放行 + risk 自评 allow
    const w = ctx.tools.get('write')!;
    expect(w.risk?.({ file_path: path.join(aBase, 'shared.ts'), content: 'x' }, { agentId: 'beta' })).toBe('allow');
    const e1 = await exec(ctx, { name: 'edit', agentId: 'beta', conversationId: 'c-b', args: { file_path: path.join(aBase, 'shared.ts'), old_string: 'v1', new_string: 'v2' } });
    expect(e1.ok).toBe(true);
    expect(fs.readFileSync(path.join(aBase, 'shared.ts'), 'utf-8')).toBe('v2\n');
    // deny 恒优先：.env 不可共享
    const sEnv = await exec(ctx, { name: 'share', agentId: 'alpha', args: { file_path: '.env', members: ['beta'] } });
    expect(sEnv.ok).toBe(false);
    expect(sEnv.error).toContain('黑名单');
    // 边界 1：B 不能共享 A 空间里自己碰不到的东西（shared.ts 之外的文件）
    fs.writeFileSync(path.join(aBase, 'other.ts'), 'x', 'utf-8');
    const sOther = await exec(ctx, { name: 'share', agentId: 'beta', args: { file_path: path.join(aBase, 'other.ts'), members: ['gamma'] } });
    expect(sOther.ok).toBe(false);
    expect(sOther.error).toContain('只能共享你自己');
    // 边界 2：B 不可转授（shared.ts 是 A 共享给 B 的）
    const sRe = await exec(ctx, { name: 'share', agentId: 'beta', args: { file_path: path.join(aBase, 'shared.ts'), members: ['gamma'] } });
    expect(sRe.ok).toBe(false);
    expect(sRe.error).toContain('不可转授');
    // A unshare → B 再写越界（即时生效）
    const u = await exec(ctx, { name: 'unshare', agentId: 'alpha', args: { file_path: 'shared.ts' } });
    expect(u.ok).toBe(true);
    const denied1 = await exec(ctx, { name: 'write', agentId: 'beta', args: { file_path: path.join(aBase, 'shared.ts'), content: 'x' } });
    expect(denied1.ok).toBe(false);
    expect(denied1.error).toContain('越界');
    // shares.json 对 fs 工具恒禁（AUTHZ_FILE_PATTERNS）
    const wShares = await exec(ctx, { name: 'write', agentId: 'alpha', args: { file_path: 'shares.json', content: '{}' } });
    expect(wShares.ok).toBe(false);
    expect(wShares.error).toContain('黑名单');
  });

  it('授予根内绝对路径放行；授予外仍越界；相对路径仍锚专用空间；黑名单优先于授予', async () => {
    const root = tmpRoot();
    const granted = path.join(root, 'granted');
    const base = path.join(root, 'files', 'neko');
    fs.mkdirSync(granted, { recursive: true });
    fs.writeFileSync(path.join(granted, 'g.txt'), 'granted-content');
    const { ctx } = await bootWs(root, { neko: { base, grants: [granted] } });

    // 授予根内：绝对路径 write/read 放行（修复前此处被基线 resolver 拦）
    const w = await exec(ctx, {
      name: 'write',
      agentId: 'neko',
      args: { file_path: path.join(granted, 'w.txt'), content: 'x' },
    });
    expect(w.ok).toBe(true);
    expect(fs.readFileSync(path.join(granted, 'w.txt'), 'utf-8')).toBe('x');
    const r = await exec(ctx, { name: 'read', agentId: 'neko', args: { file_path: path.join(granted, 'g.txt') } });
    expect(r.ok).toBe(true);
    expect(r.output.content).toContain('granted-content');

    // 授予外：read 读不设防（§9.1 放宽——现存文件可读，只过双黑名单）
    fs.mkdirSync(path.join(root, 'outside'), { recursive: true });
    fs.writeFileSync(path.join(root, 'outside', 'x.txt'), 'outside-content');
    const outRead = await exec(ctx, {
      name: 'read',
      agentId: 'neko',
      args: { file_path: path.join(root, 'outside', 'x.txt') },
    });
    expect(outRead.ok).toBe(true);
    expect(outRead.output.content).toContain('outside-content');
    // write 授予外仍被基线沙箱拦（写侧防线不动）
    const outWrite = await exec(ctx, {
      name: 'write',
      agentId: 'neko',
      args: { file_path: path.join(root, 'outside', 'w.txt'), content: 'x' },
    });
    expect(outWrite.ok).toBe(false);
    expect(outWrite.error).toContain('沙箱');

    // 相对路径仍锚 Agent 专用空间（基准不被授予影响）
    const rel = await exec(ctx, { name: 'write', agentId: 'neko', args: { file_path: 'rel.txt', content: 'y' } });
    expect(rel.ok).toBe(true);
    expect(fs.readFileSync(path.join(base, 'rel.txt'), 'utf-8')).toBe('y');

    // 读黑名单仍优先于一切：授予根内的 .env 照拦（§9.2 readDeny）
    const denied = await exec(ctx, {
      name: 'read',
      agentId: 'neko',
      args: { file_path: path.join(granted, '.env') },
    });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('读黑名单');
  });

  it('写侧对齐读侧：基准分叉（显式 workdir）时专用空间并根——记忆文件绝对路径可达', async () => {
    const root = tmpRoot();
    const mounted = path.join(root, 'mounted');
    const agentDir = path.join(root, 'files', 'neko');
    fs.mkdirSync(mounted, { recursive: true });
    const { ctx } = await bootWs(root, { neko: { base: mounted, agentDir } });

    // 相对路径锚显式 workdir（挂载目录）
    const rel = await exec(ctx, { name: 'write', agentId: 'neko', args: { file_path: 'note.txt', content: 'm' } });
    expect(rel.ok).toBe(true);
    expect(fs.readFileSync(path.join(mounted, 'note.txt'), 'utf-8')).toBe('m');

    // 专用空间 files/neko 自动并入允许根：memory/<键>.md 绝对路径放行
    //（读侧 ac-memory 注入锚 agentWorkdir——归档整理 hint 在分叉时给该绝对路径）
    const memoryFile = path.join(agentDir, 'memory', 'neko~user.md');
    const w = await exec(ctx, { name: 'write', agentId: 'neko', args: { file_path: memoryFile, content: '记忆' } });
    expect(w.ok).toBe(true);
    expect(fs.readFileSync(memoryFile, 'utf-8')).toBe('记忆');

    // 授予外（含他人专用空间）仍越界
    const out = await exec(ctx, {
      name: 'write',
      agentId: 'neko',
      args: { file_path: path.join(root, 'files', 'mochi', 'memory', 'x.md'), content: 'x' },
    });
    expect(out.ok).toBe(false);
    expect(out.error).toContain('沙箱');
  });

  it('基线层档位感知：access=full 越界写放行（跳过沙箱白名单）；accessDeny 不随档位跳过（域规则与档位正交）', async () => {
    const root = tmpRoot();
    const base = path.join(root, 'files', 'neko');
    const secret = path.join(root, 'vault', 's.txt');
    fs.mkdirSync(path.join(root, 'vault'), { recursive: true });
    // 行配置追加访问黑名单（settings/系统域部分之外的可测通道）
    const ctx = new Context();
    const fibers: Fiber[] = [];
    const rows: Array<[unknown, unknown]> = [
      [toolsRow, undefined],
      [llmRow, undefined],
      [loopRow, undefined],
      [FakeWorkspaceService, { agents: { neko: { base } } }],
      [fsToolsRow, { workdir: root, accessDenyPaths: [path.join(root, 'vault')] }],
    ];
    for (const [plugin, config] of rows) {
      const fiber = config === undefined ? ctx.plugin(plugin as any) : ctx.plugin(plugin as any, config);
      await fiber;
      fibers.push(fiber);
    }
    booted.push({ ctx, fibers });

    // 无 access：沙箱内相对路径可写；沙箱外（vault）越界拦
    const inside = await exec(ctx, { name: 'write', agentId: 'neko', args: { file_path: 'ok.txt', content: 'x' } });
    expect(inside.ok).toBe(true);
    const outside = await exec(ctx, { name: 'write', agentId: 'neko', args: { file_path: secret, content: 'x' } });
    expect(outside.ok).toBe(false);

    // access=full-access（审批/机制提权）：跳过沙箱白名单——沙箱外放行…
    const elevated = await exec(ctx, {
      name: 'write',
      agentId: 'neko',
      access: 'full-access',
      args: { file_path: path.join(root, 'outside-elev', 'w.txt'), content: 'x' },
    });
    expect(elevated.ok).toBe(true);
    // …但 accessDeny 命中仍拦（域规则与档位正交，§9.3）
    const denied = await exec(ctx, {
      name: 'write',
      agentId: 'neko',
      access: 'full-access',
      args: { file_path: secret, content: 'x' },
    });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('访问黑名单');
  });

  it('singles 会话挂载工作区 = 会话级工作目录：基准指向工作区根（相对/绝对路径锚工作区）；他 conversationId/无会话键仍拦', async () => {
    const root = tmpRoot();
    const base = path.join(root, 'files', 'neko');
    const project = path.join(root, 'project');
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    fs.writeFileSync(path.join(project, 'src', 'app.ts'), 'export {}');
    // sid-attached 挂载 project 工作区；sid-bare 未挂
    const { ctx } = await bootWs(
      root,
      { neko: { base } },
      { 'sid-attached': project },
    );

    // 挂载会话内：工作区绝对路径 read/write 放行
    const r = await exec(ctx, {
      name: 'read',
      agentId: 'neko',
      conversationId: 'sid-attached',
      args: { file_path: path.join(project, 'src', 'app.ts') },
    });
    expect(r.ok).toBe(true);
    expect(r.output.content).toContain('export {}');
    const w = await exec(ctx, {
      name: 'write',
      agentId: 'neko',
      conversationId: 'sid-attached',
      args: { file_path: path.join(project, 'src', 'new.ts'), content: 'x' },
    });
    expect(w.ok).toBe(true);

    // 挂载会话内：相对路径锚工作区根（会话级工作目录——不再落专用空间）
    const relWrite = await exec(ctx, {
      name: 'write',
      agentId: 'neko',
      conversationId: 'sid-attached',
      args: { file_path: 'rel-in-ws.txt', content: 'r' },
    });
    expect(relWrite.ok).toBe(true);
    expect(fs.readFileSync(path.join(project, 'rel-in-ws.txt'), 'utf-8')).toBe('r');
    const relRead = await exec(ctx, {
      name: 'read',
      agentId: 'neko',
      conversationId: 'sid-attached',
      args: { file_path: 'src/app.ts' },
    });
    expect(relRead.ok).toBe(true);
    expect(relRead.output.content).toContain('export {}');

    // 同一 Agent 的未挂会话 / 无会话键（1v1、群、直连）：read 读不设防
    // （§9.1——同路径可读）；write 仍按会话授予判定（未挂 = 越界拦）
    const bare = await exec(ctx, {
      name: 'read',
      agentId: 'neko',
      conversationId: 'sid-bare',
      args: { file_path: path.join(project, 'src', 'app.ts') },
    });
    expect(bare.ok).toBe(true);
    const noCid = await exec(ctx, {
      name: 'read',
      agentId: 'neko',
      args: { file_path: path.join(project, 'src', 'app.ts') },
    });
    expect(noCid.ok).toBe(true);
    const bareWrite = await exec(ctx, {
      name: 'write',
      agentId: 'neko',
      conversationId: 'sid-bare',
      args: { file_path: path.join(project, 'src', 'bare.ts'), content: 'x' },
    });
    expect(bareWrite.ok).toBe(false);
    expect(bareWrite.error).toContain('沙箱');

    // 读黑名单仍优先：工作区内 .env 照拦（挂载授予不豁免敏感文件）
    const denied = await exec(ctx, {
      name: 'read',
      agentId: 'neko',
      conversationId: 'sid-attached',
      args: { file_path: path.join(project, '.env') },
    });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('读黑名单');
  });

  it('@ 路径引用约定：Agent 生效工具集含 read 才注入（read 的 owner 行；DSH 条件安装同款）', async () => {
    const root = tmpRoot();
    const { ctx } = await bootWs(root, {});

    /** 段制观测（cr-881）：@引用约定 = REFERENCE_FS 段，经 assemblePreview 组装面验 */
    async function runWithTools(tools?: string[]): Promise<string | undefined> {
      const loop = ctx.get('agentLoop') as {
        assemblePreview(req: unknown): string | undefined;
      };
      return loop.assemblePreview({ tools, messages: [] });
    }

    // tools 白名单含 read → 注入一句话约定
    const withRead = await runWithTools(['read', 'write']);
    expect(withRead).toContain('[引用约定]');
    expect(withRead).toContain('@<路径>');
    // 白名单不含 read（如纯检索 Agent）→ 不教做不到的事
    const withoutRead = await runWithTools(['write']);
    expect(withoutRead).toBeUndefined();
    // 缺省（request.tools 未给）= 全部已注册工具（含 read）→ 注入
    const fallback = await runWithTools(undefined);
    expect(fallback).toContain('[引用约定]');
  });

  it('@ 路径引用约定 PTC：request.tools 收窄为 [run_code] 时按能力面判 read 在场（2026-09-21 基线段丢失修复）', async () => {
    const root = tmpRoot();
    // 装配：tools + agents（注册带 fs 标签的 Agent）+ run_code mode 工具 + fs 行
    const ctx = new Context();
    const fibers: Fiber[] = [];
    const rows: Array<[unknown, unknown]> = [
      [toolsRow, undefined],
      [llmRow, undefined],
      [loopRow, undefined],
      [(await import('ac-agents')).AgentsService, undefined],
      [fsToolsRow, { workdir: root }],
    ];
    for (const [plugin, config] of rows) {
      const fiber = config === undefined ? ctx.plugin(plugin as any) : ctx.plugin(plugin as any, config);
      await fiber;
      fibers.push(fiber);
    }
    ctx.agents.register({ id: 'prog', model: 'm' });
    fibers.push(await ctx.plugin({
      name: 'fake-run-code-row',
      inject: ['tools'],
      apply(c: Context) {
        c.tools.register({ name: 'run_code', discover: () => true, description: 'x', execute: () => ({ ok: true }) });
      },
    } as any));
    booted.push({ ctx, fibers });

    // PTC run：请求面 = 恰好 [run_code]（router 收窄后的终值形态）——段制观测
    // （cr-881：@引用约定 = REFERENCE_FS 段，经 assemblePreview 验；widenToolsForGating
    //  展开逻辑不变——修复前 names 只有 run_code → read 不在场 → @ 约定丢失）
    const loop = ctx.get('agentLoop') as { assemblePreview(req: unknown): string | undefined };
    const system = loop.assemblePreview({ agent: 'prog', tools: ['run_code'], messages: [] });
    expect(system).toContain('[引用约定]');
    expect(system).toContain('@<路径>');
    // 对照（cr-953 行装载单闸）：注册面恒含 read——@ 约定注入不再按标签分层
    ctx.agents.register({ id: 'nofs', model: 'm' });
    const system2 = loop.assemblePreview({ agent: 'nofs', tools: ['run_code'], messages: [] });
    expect(system2).toContain('[引用约定]');
  });
});
