// ============================================================
// executor-core.test.ts —— 执行者角色库纯库（cr-1968）
//   · frontmatter 解析（数组 / {include, exclude} / 多行 description）
//   · 校验拒绝：缺 description / name 非法 / description 超长 / tools 词形非法 / 正文空
//   · 往返序列化；目录扫描跳过坏文件并计数（非 kebab 文件名 / 解析失败 / name 不一致）
//   · 目录指纹：改名 / 改描述 / 改正文任一即变；清单块形态
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  EXECUTOR_DESCRIPTION_MAX,
  buildExecutorsBlock,
  discoverExecutors,
  executorsFingerprint,
  isExecutorName,
  parseExecutor,
  serializeExecutor,
  validateExecutor,
  type ExecutorManifest,
} from '../src/index.ts';

const tmps: string[] = [];
afterEach(() => { for (const d of tmps.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
function tmpDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'cr1968-'));
  tmps.push(d);
  return d;
}

const REVIEWER = [
  '---',
  'name: code-reviewer',
  'description: 代码评审——按验收标准审 diff / 工件，只读不改',
  'tools:',
  '  include: [fs-tools]',
  '  exclude: [write]',
  'model: glm-5.4',
  'skills:',
  '  - review-checklist',
  '---',
  '你是只读评审者：按严重度排序报发现，带文件行号。',
].join('\n');

describe('cr-1968 frontmatter 解析', () => {
  it('全字段：tools {include, exclude} 嵌套对象 / model / skills / 正文 + 正文指纹', () => {
    const r = parseExecutor(REVIEWER);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest).toEqual({
      name: 'code-reviewer',
      description: '代码评审——按验收标准审 diff / 工件，只读不改',
      tools: { include: ['fs-tools'], exclude: ['write'] },
      model: 'glm-5.4',
      skills: ['review-checklist'],
      system: '你是只读评审者：按严重度排序报发现，带文件行号。',
      bodyHash: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
  });

  it('tools 数组词形与多行 description（块标量折成空格拼接的等价读法：取首行由清单渲染负责）', () => {
    const r = parseExecutor(['---', 'name: runner', 'description: |-', '  跑测试并回报', '  第二行', 'tools: [read, pwsh]', '---', '正文'].join('\n'));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.manifest.tools).toEqual(['read', 'pwsh']);
    expect(r.manifest.description).toBe('跑测试并回报\n第二行'); // 块标量保留换行——清单行取首行由 buildExecutorsBlock 负责
    expect(r.manifest.system).toBe('正文');
    expect(r.manifest.model).toBeUndefined();
  });

  it('可选字段缺省不落键（tools / model / skills 缺席 → 继承语义）', () => {
    const r = parseExecutor('---\nname: plain\ndescription: 纯推理\n---\n正文\n');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(Object.keys(r.manifest)).toEqual(['name', 'description', 'system', 'bodyHash']);
  });
});

describe('cr-1968 校验拒绝（文件解析面与 define 工具参数面同一入口）', () => {
  it('缺 description → 拒；description 非 string（YAML 把日期 / 数字形自动转型）→ 按类型报，不误报「缺少」（L2）', () => {
    expect(parseExecutor('---\nname: x\ndescription: ""\n---\n正文')).toEqual({ ok: false, error: '角色 x 缺少 description（一两句：什么任务该派它——编排者据此委派）' });
    expect(parseExecutor('---\nname: x\ndescription: 2024-01-01\n---\n正文')).toEqual({ ok: false, error: expect.stringContaining('description 须为字符串（当前 Date') });
    expect(parseExecutor('---\nname: x\ndescription: 123\n---\n正文')).toEqual({ ok: false, error: expect.stringContaining('description 须为字符串（当前 number') });
    expect(parseExecutor('---\nname: x\ndescription: "2024-01-01"\n---\n正文').ok).toBe(true); // 加引号保字符串
  });

  it('可选键悬空（YAML 空值 = null）统一视为缺席：tools: / model: / skills: 三者同语义；非空非法值仍拒（L3）', () => {
    const r = parseExecutor('---\nname: x\ndescription: d\ntools:\nmodel:\nskills:\n---\n正文');
    expect(r.ok).toBe(true);
    if (r.ok) expect(Object.keys(r.manifest)).toEqual(['name', 'description', 'system', 'bodyHash']);
    expect(validateExecutor({ name: 'x', description: 'd', system: 's', model: 7 }).ok).toBe(false);
    expect(validateExecutor({ name: 'x', description: 'd', system: 's', skills: [1] }).ok).toBe(false);
  });

  it('UTF-8 BOM：带 BOM 的文件读时剥——不被拒（L4）', () => {
    const r = parseExecutor('\uFEFF---\nname: x\ndescription: d\n---\n正文');
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.system).toBe('正文');
  });

  it('name 非法（非 kebab-case）→ 拒；isExecutorName 词形', () => {
    expect(isExecutorName('code-reviewer')).toBe(true);
    expect(isExecutorName('Code_Reviewer')).toBe(false);
    expect(isExecutorName('-lead')).toBe(false);
    const r = validateExecutor({ name: 'Bad Name', description: 'd', system: 's' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('name 非法');
  });

  it('description 超长（> ' + EXECUTOR_DESCRIPTION_MAX + '）→ 拒；恰等上限放行', () => {
    const long = 'x'.repeat(EXECUTOR_DESCRIPTION_MAX + 1);
    const r = validateExecutor({ name: 'x', description: long, system: 's' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error).toContain('description 超长');
    expect(validateExecutor({ name: 'x', description: 'x'.repeat(EXECUTOR_DESCRIPTION_MAX), system: 's' }).ok).toBe(true);
  });

  it('正文（system）空白 → 拒；tools 词形非法 → 拒（非字符串词 / 标量 / include 非数组）', () => {
    expect(parseExecutor('---\nname: x\ndescription: d\n---\n   \n').ok).toBe(false);
    expect(validateExecutor({ name: 'x', description: 'd', system: 's', tools: ['read', 7] }).ok).toBe(false);
    expect(validateExecutor({ name: 'x', description: 'd', system: 's', tools: 'read' }).ok).toBe(false);
    expect(validateExecutor({ name: 'x', description: 'd', system: 's', tools: { include: 'read' } }).ok).toBe(false);
    expect(validateExecutor({ name: 'x', description: 'd', system: 's', tools: { include: ['read'], exclude: ['pwsh'] } }).ok).toBe(true);
  });

  it('无 frontmatter / YAML 语法错 / 非对象 → 拒（错误可读）', () => {
    expect(parseExecutor('只是正文')).toEqual({ ok: false, error: expect.stringContaining('缺少 YAML frontmatter') });
    const bad = parseExecutor('---\nname: [unclosed\ndescription: d\n---\n正文');
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.error).toContain('frontmatter 解析失败');
    expect(parseExecutor('---\n- a\n- b\n---\n正文')).toEqual({ ok: false, error: expect.stringContaining('须为键值映射') });
  });
});

describe('cr-1968 序列化往返', () => {
  it('serialize → parse 恒等（全字段 / 最小字段）；输出 = frontmatter + 正文 + 尾换行', () => {
    const full: ExecutorManifest = {
      name: 'code-reviewer', description: '代码评审——按验收标准审 diff / 工件，只读不改',
      tools: { include: ['fs-tools'], exclude: ['write'] }, model: 'glm-5.4', skills: ['review-checklist'],
      system: '你是只读评审者。\n按严重度排序。',
    };
    const text = serializeExecutor(full);
    expect(text.startsWith('---\nname: code-reviewer\ndescription: ')).toBe(true);
    expect(text.endsWith('---\n你是只读评审者。\n按严重度排序。\n')).toBe(true);
    expect(parseExecutor(text)).toEqual({ ok: true, manifest: { ...full, bodyHash: expect.stringMatching(/^[0-9a-f]{16}$/) } });
    const min: ExecutorManifest = { name: 'plain', description: '纯推理', system: '正文' };
    const back = parseExecutor(serializeExecutor(min));
    expect(back.ok && back.manifest.system).toBe('正文');
    expect(back.ok && Object.keys(back.manifest)).toEqual(['name', 'description', 'system', 'bodyHash']);
  });

  it('需引号的 YAML 敏感值（true / 数字形 / 冒号）往返不变形', () => {
    const m: ExecutorManifest = { name: 'triage', description: 'yes: 123 true', system: '正文' };
    const back = parseExecutor(serializeExecutor(m));
    expect(back.ok && back.manifest.description).toBe('yes: 123 true');
  });
});

describe('cr-1968 目录扫描：跳过坏文件并计数', () => {
  it('好文件按名排序；非 kebab 文件名 / 缺 description / name 与文件名不一致 → skipped；点文件与非 .md 忽略', () => {
    const dir = tmpDir();
    fs.writeFileSync(path.join(dir, 'zeta.md'), '---\nname: zeta\ndescription: Z\n---\n正文');
    fs.writeFileSync(path.join(dir, 'alpha.md'), '---\nname: alpha\ndescription: A\n---\n正文');
    fs.writeFileSync(path.join(dir, 'Bad Name.md'), '---\nname: bad\ndescription: d\n---\n正文');
    fs.writeFileSync(path.join(dir, 'nodesc.md'), '---\nname: nodesc\n---\n正文');
    fs.writeFileSync(path.join(dir, 'mismatch.md'), '---\nname: other\ndescription: d\n---\n正文');
    fs.writeFileSync(path.join(dir, '.anchors.json'), '{"c":"x"}');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'x');
    const out = discoverExecutors(dir);
    expect(out.executors.map((e) => e.name)).toEqual(['alpha', 'zeta']);
    expect(out.skipped.map((s) => s.file)).toEqual(['Bad Name.md', 'mismatch.md', 'nodesc.md']);
    expect(out.skipped.find((s) => s.file === 'mismatch.md')?.error).toContain('name 与文件名不一致');
    expect(out.skipped.find((s) => s.file === 'nodesc.md')?.error).toContain('缺少 description');
  });

  it('目录不存在 → 空清单零跳过', () => {
    expect(discoverExecutors(path.join(tmpDir(), 'nope'))).toEqual({ executors: [], skipped: [] });
  });
});

describe('cr-1968 目录指纹与清单块', () => {
  const base: ExecutorManifest = { name: 'reviewer', description: '代码评审', system: '正文', bodyHash: 'h1' };
  it('指纹 = 注入块本身：位置 / 改名 / 改首行描述即变；改正文 / 改 description 非首行不变（不重注字节同形清单——L1）', () => {
    const fp = executorsFingerprint(buildExecutorsBlock([base], '/d'));
    expect(fp).toMatch(/^[0-9a-f]{16}$/);
    expect(executorsFingerprint(buildExecutorsBlock([base], '/d'))).toBe(fp);
    expect(executorsFingerprint(buildExecutorsBlock([base], '/e'))).not.toBe(fp);
    expect(executorsFingerprint(buildExecutorsBlock([{ ...base, name: 'r2' }], '/d'))).not.toBe(fp);
    expect(executorsFingerprint(buildExecutorsBlock([{ ...base, description: '改了' }], '/d'))).not.toBe(fp);
    expect(executorsFingerprint(buildExecutorsBlock([{ ...base, bodyHash: 'h2', system: '新正文' }], '/d'))).toBe(fp);
    expect(executorsFingerprint(buildExecutorsBlock([{ ...base, description: '代码评审\n第二行改了' }], '/d'))).toBe(fp);
  });

  it('清单块：lead-in + <available_executors> 信封每角色一行 name：description 首行；空清单 = 空串', () => {
    const block = buildExecutorsBlock([base, { ...base, name: 'b', description: '第一行\n第二行' }], 'C:\\x\\files\\a\\executors');
    expect(block.split('\n')).toEqual([
      '执行者角色库 C:/x/files/a/executors/<name>.md（正文 = system prompt，可 read 回看）：派活时 spawn_subagent 的 executor 参数按名委派；同类任务手写 system ≥ 2 次可 define_executor 固化为角色，不再需要的 forget_executor 删除。',
      '<available_executors>',
      '- reviewer：代码评审',
      '- b：第一行',
      '</available_executors>',
    ]);
    expect(buildExecutorsBlock([], '/d')).toBe('');
  });
});
