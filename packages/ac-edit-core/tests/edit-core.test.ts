// ============================================================
// ac-edit-core：模糊匹配 / 行尾保留 / 唯一性校验 / 突变队列 / 统一管线
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  fuzzyFindText,
  normalizeForFuzzyMatch,
  applyEditsToNormalizedContent,
  countLineChanges,
  summarizeEdits,
  generateDiffString,
  generateDiffLines,
  formatDiffLines,
  withFileMutationQueue,
  applyEditBatch,
  detectLineEnding,
  repairDuplicatedCr,
  stripBom,
} from '../src/index.ts';

const tmps: string[] = [];
function tmpFile(content: string, name = 'a.txt'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-edit-'));
  tmps.push(dir);
  const file = path.join(dir, name);
  fs.writeFileSync(file, content, 'utf-8');
  return file;
}

afterEach(() => {
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('三级模糊匹配', () => {
  it('Level 0：精确命中', () => {
    const r = fuzzyFindText('hello world', 'world');
    expect(r).toMatchObject({ found: true, index: 6, usedFuzzyMatch: false, fuzzyLevel: 0 });
  });

  it('Level 1：smart quotes/行尾空白归一化后命中，索引映射回原文', () => {
    const content = 'say “hi” now\nnext line   \nend';
    const old = 'say "hi" now';
    const r = fuzzyFindText(content, old);
    expect(r.found).toBe(true);
    expect(r.usedFuzzyMatch).toBe(true);
    expect(r.fuzzyLevel).toBe(1);
    expect(r.index).toBe(0);
  });

  it('Level 2：old 带行首空格而原文没有 → trim 归一化命中，索引指回原文行首', () => {
    const content = 'line1\nindented code\nline3';
    // L1（trimEnd，保留行首）不命中：'   indented code' 不是子串；
    // L2（trim 行首行尾）命中
    const old = '   indented code';
    const r = fuzzyFindText(content, old);
    expect(r).toMatchObject({ found: true, usedFuzzyMatch: true, fuzzyLevel: 2 });
    expect(r.index).toBe(6);
    expect(content.slice(r.index, r.index + 'indented code'.length)).toBe('indented code');
  });

  it('未命中返回 found:false', () => {
    expect(fuzzyFindText('abc', 'xyz').found).toBe(false);
  });

  it('normalizeForFuzzyMatch：各类 Unicode 差异归一化', () => {
    expect(normalizeForFuzzyMatch('“a” – b\u00A0c  ', false)).toBe('"a" - b c');
  });
});

describe('applyEditsToNormalizedContent 校验', () => {
  it('未找到 old_string → 可读错误含恢复建议', () => {
    expect(() =>
      applyEditsToNormalizedContent('aaa', [{ oldText: 'zzz', newText: 'b' }], 'f.txt'),
    ).toThrow(/未找到 old_string/);
  });

  it('失配诊断（cr-2020）：尾部多出换行——转义形态可见，线索指出尾换行与文件中其后内容', () => {
    let err = '';
    try {
      applyEditsToNormalizedContent("const needle = ['a', 'b', 'c'];\nnext();\n", [{ oldText: ", 'b',\n", newText: ", 'B',\n" }], 'f.ts');
    } catch (e) {
      err = String((e as Error).message);
    }
    expect(err).toContain('未找到 old_string');
    expect(err).toContain('转义形态（换行 / 首尾空白可见）：", \'b\',\\n"');
    expect(err).toContain('定位线索：old_string 尾部多出换行/空白（"\\n"），而文件中该文本其后是 " \'c\'];\\nnext();\\n"——去掉尾部换行/空白后重试');
  });

  it('失配诊断（cr-2020）：尾换行但文件该处非行尾 → 尾部线索；尾空格无换行走 Level 1 落编辑；首部空白由 Level 2 既有拒绝兜住；无首尾差异的失配不出线索', () => {
    const content = 'value = compute(arg); // note\n';
    const msg = (oldText: string): string => {
      try {
        applyEditsToNormalizedContent(content, [{ oldText, newText: 'X' }], 'f.ts');
        return '';
      } catch (e) {
        return String((e as Error).message);
      }
    };
    expect(msg('compute(arg);\n')).toContain('尾部多出换行/空白（"\\n"），而文件中该文本其后是 " // note\\n"');
    expect(msg('compute(arg);')).toBe(''); // 精确命中
    expect(msg('compute(arg); ')).toBe(''); // 尾空格无换行：Level 1 逐行 trimEnd 归一化命中即落编辑——既有语义
    expect(msg('compute[arg];')).not.toContain('多出换行/空白'); // 无首尾差异的失配走行级线索
    expect(msg('  compute(arg);')).toContain('不允许模糊替换'); // 首部空白：Level 2 命中即拒，既有语义
    expect(msg('  compute(arg);')).not.toContain('多出换行/空白');
  });

  it('多次出现 → 唯一性错误（含三级计数）', () => {
    expect(() =>
      applyEditsToNormalizedContent('x x x', [{ oldText: 'x', newText: 'y' }], 'f.txt'),
    ).toThrow(/有歧义.*出现 3 次/);
  });

  it('空 old_string → 错误', () => {
    expect(() =>
      applyEditsToNormalizedContent('aaa', [{ oldText: '', newText: 'b' }], 'f.txt'),
    ).toThrow(/不能为空/);
  });

  it('old_string === new_string（无变化）→ 拒绝编辑', () => {
    expect(() =>
      applyEditsToNormalizedContent('aaa', [{ oldText: 'a', newText: 'a' }], 'f.txt'),
    ).toThrow(/完全相同/);
  });

  it('重叠编辑 → 错误', () => {
    expect(() =>
      applyEditsToNormalizedContent(
        'abcdef',
        [
          { oldText: 'abcd', newText: 'x' },
          { oldText: 'cdef', newText: 'y' },
        ],
        'f.txt',
      ),
    ).toThrow(/重叠/);
  });

  it('两个不重叠编辑：从后往前替换，位置供增量 diff', () => {
    const r = applyEditsToNormalizedContent(
      'one two three',
      [
        { oldText: 'one', newText: '1' },
        { oldText: 'three', newText: '3' },
      ],
      'f.txt',
    );
    expect(r.newContent).toBe('1 two 3');
    expect(r.editPositions).toHaveLength(2);
  });
});

describe('变更摘要与 diff 文本（cr-1663：edit 成功路径只出摘要，不渲染 diff 文本）', () => {
  it('变更摘要（增量路径）：单行改写 → 首变更行 +1 -1', () => {
    const r = applyEditsToNormalizedContent(
      'a\nb\nc\nd',
      [{ oldText: 'b', newText: 'B' }],
      'f.txt',
    );
    const d = summarizeEdits(r.baseContent, r.newContent, r.editPositions);
    expect(d.firstChangedLine).toBe(2);
    expect(d.diffAdded).toBe(1);
    expect(d.diffRemoved).toBe(1);
  });

  it('全量 diff 文本 generateDiffString（前端面板 / 版本保护 since-read 消费）：-/+ 行 + 行号 + 首变更行', () => {
    const d = generateDiffString('a\nb\nc', 'a\nX\nc', 1);
    expect(d.firstChangedLine).toBe(2);
    expect(d.diff).toContain('  1 a'); // 上下文行
    expect(d.diff).toContain('- 2 b');
    expect(d.diff).toContain('+ 2 X');
  });

  it('变更摘要：无编辑位置 → 无变更（零值短路，不走全量比对）', () => {
    expect(summarizeEdits('a\nb', 'a\nb', [])).toEqual({ firstChangedLine: undefined, diffAdded: 0, diffRemoved: 0 });
  });

  // ── 行级增删统计（工具卡 Label +N -M 数据源）──
  it('变更摘要：多行替换多行 → 按行数计（+3 -2）', () => {
    const r = applyEditsToNormalizedContent(
      'a\nold1\nold2\nz',
      [{ oldText: 'old1\nold2', newText: 'n1\nn2\nn3' }],
      'f.txt',
    );
    const d = summarizeEdits(r.baseContent, r.newContent, r.editPositions);
    expect(d.diffAdded).toBe(3);
    expect(d.diffRemoved).toBe(2);
    expect(d.firstChangedLine).toBe(2);
  });

  it('countLineChanges：同内容 → 0/0；纯新增；改前缀共享尾', () => {
    expect(countLineChanges('a\nb\nc', 'a\nb\nc')).toEqual({ added: 0, removed: 0 });
    // ''→'x\ny'：split 后 old=['']（1 幻影行）、new=['x','y'] → +2 -1
    expect(countLineChanges('', 'x\ny')).toEqual({ added: 2, removed: 1 });
    // 写回共享尾行：仅首行变更（write 覆盖的最常见形态）
    expect(countLineChanges('old\nshared1\nshared2', 'new\nshared1\nshared2'))
      .toEqual({ added: 1, removed: 1 });
    // cr-1828：CRLF → LF 行尾收敛不计增删；真改一行仍按 1/1 计
    expect(countLineChanges('a\r\nb\r\n', 'a\nb\n')).toEqual({ added: 0, removed: 0 });
    expect(countLineChanges('a\r\nb\r\n', 'a\nB\n')).toEqual({ added: 1, removed: 1 });
  });
});

describe('结构化 diff 行 generateDiffLines（cr-1827：渲染面双行号随行；文本派生自同一结构）', () => {
  it('插入两行：add 带新号（旧号 null）、ctx 双号按块偏移对齐', () => {
    const oldText = ['l1', 'l2', 'l3', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'l10'].join('\n');
    const newText = ['l1', 'l2', 'l3', 'N1', 'N2', 'l4', 'l5', 'l6', 'l7', 'l8', 'l9', 'l10'].join('\n');
    const d = generateDiffLines(oldText, newText, 1);
    expect(d.firstChangedLine).toBe(4);
    expect(d.diffAdded).toBe(2);
    expect(d.diffRemoved).toBe(0);
    expect(d.lines).toEqual([
      { kind: 'ctx', oldNum: 3, newNum: 3, text: 'l3' },
      { kind: 'add', oldNum: null, newNum: 4, text: 'N1' },
      { kind: 'add', oldNum: null, newNum: 5, text: 'N2' },
      { kind: 'ctx', oldNum: 4, newNum: 6, text: 'l4' },
    ]);
  });

  it('改写 + 追加两处远隔变更：hunk 间 sep 行；del 带旧号（新号 null）、追加行新号续接', () => {
    const oldLines = Array.from({ length: 20 }, (_, i) => `l${i + 1}`);
    const next = [...oldLines];
    next[1] = 'X';
    next.push('tail');
    const d = generateDiffLines(oldLines.join('\n'), next.join('\n'), 1);
    expect(d.lines.filter((l) => l.kind === 'sep')).toEqual([{ kind: 'sep', oldNum: null, newNum: null, text: '' }]);
    expect(d.lines).toContainEqual({ kind: 'del', oldNum: 2, newNum: null, text: 'l2' });
    expect(d.lines).toContainEqual({ kind: 'add', oldNum: null, newNum: 2, text: 'X' });
    expect(d.lines).toContainEqual({ kind: 'ctx', oldNum: 20, newNum: 20, text: 'l20' });
    expect(d.lines.at(-1)).toEqual({ kind: 'add', oldNum: null, newNum: 21, text: 'tail' });
    expect(d).toMatchObject({ firstChangedLine: 2, diffAdded: 2, diffRemoved: 1 });
  });

  it('文本派生自同一结构：formatDiffLines(generateDiffLines) ≡ generateDiffString（多块 / 空行 / 无变更 / 空文件）', () => {
    const cases: Array<[string, string, number]> = [
      ['a\nb\nc', 'a\nX\nc', 1],
      ['l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10', 'l1\nl2\nl3\nN1\nN2\nl4\nl5\nl6\nl7\nl8\nl9\nl10', 1],
      ['a\n\nb', 'a\n \nb', 4], // 空行改写：文本行带尾随空格（既有契约原样）
      ['same', 'same', 3], // 无变更 → 「（无变更）」
      ['', 'x\ny', 2],
    ];
    for (const [o, n, ctx] of cases) {
      const s = generateDiffString(o, n, ctx);
      const d = generateDiffLines(o, n, ctx);
      expect(formatDiffLines(d.lines)).toBe(s.diff);
      expect(d.diffAdded).toBe(s.diffAdded);
      expect(d.diffRemoved).toBe(s.diffRemoved);
      expect(d.firstChangedLine).toBe(s.firstChangedLine);
    }
  });
});

describe('行尾与 BOM', () => {
  it('mixed 检测（写回恒 LF 后仅检测用——cr-1000 收敛器语义）', () => {
    // 实现事实：hasCrlf 蕴含 hasLf，故含 CRLF 即报 mixed——restoreLineEndings
    // 只判 lineEnding !== '\n'（是否需要恢复 CRLF），mixed/\r\n 同归一，无害
    expect(detectLineEnding('keep1\r\nedit\nkeep2\r\n')).toBe('mixed');
    expect(detectLineEnding('a\r\nb\r\n')).toBe('mixed');
    expect(detectLineEnding('a\nb')).toBe('\n');
  });

  it('BOM 剥离', () => {
    expect(stripBom('\uFEFFabc')).toBe('abc');
    expect(stripBom('abc')).toBe('abc');
  });
});

describe('文件突变队列', () => {
  it('同一文件串行（realpath 同 key）；不同文件并行', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-edit-'));
    tmps.push(dir);
    const a = path.join(dir, 'same.txt');
    fs.writeFileSync(a, '0\n', 'utf-8');
    // 并发 5 次自增读改写：串行化保证不丢更新（并行即竞态）
    await Promise.all(
      Array.from({ length: 5 }, () =>
        withFileMutationQueue(a, async () => {
          const n = Number(fs.readFileSync(a, 'utf-8').trim());
          await new Promise((r) => setTimeout(r, 2));
          fs.writeFileSync(a, `${n + 1}\n`, 'utf-8');
        }),
      ),
    );
    expect(fs.readFileSync(a, 'utf-8').trim()).toBe('5');
  });
});

describe('applyEditBatch 统一管线', () => {
  it('端到端：编辑 + 变更摘要 + readback + 写回 + 模糊计数（结果无 diff 文本）', async () => {
    const file = tmpFile('alpha\nbeta\ngamma\n');
    const r = await applyEditBatch(file, {
      textEdits: [{ oldText: 'beta', newText: 'BETA' }],
    });
    expect(fs.readFileSync(file, 'utf-8')).toBe('alpha\nBETA\ngamma\n');
    expect(r.firstChangedLine).toBe(2);
    expect(r.diffAdded).toBe(1);
    expect(r.diffRemoved).toBe(1);
    expect(r.readback).toContain('2 BETA');
    expect(r).not.toHaveProperty('diff');
    expect(r.fuzzyMatches).toBe(0);
  });

  it('模糊命中计数 + CRLF 文件编辑后收敛 LF（cr-1000 行尾统一）', async () => {
    const file = tmpFile('“quoted”\r\nplain\r\n');
    const r = await applyEditBatch(file, {
      // smart quotes 归一化后命中（Level 1 模糊）
      textEdits: [{ oldText: '"quoted"', newText: 'replaced' }],
    });
    expect(fs.readFileSync(file, 'utf-8')).toBe('replaced\nplain\n');
    expect(r.fuzzyMatches).toBe(1);
  });

  it('文件不存在 → 提示用 write 工具，且回显收到的路径原文（cr-1505）', async () => {
    const file = path.join(os.tmpdir(), `nope-${Date.now()}.txt`);
    await expect(applyEditBatch(file, { textEdits: [{ oldText: 'a', newText: 'b' }] })).rejects.toThrow(
      new RegExp(`文件不存在: ${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}。如需创建新文件请使用 write 工具。$`),
    );
  });

  it('文件不存在 → 逐字回显收到的路径（含未解析形态；转义提示归调用方，cr-1505）', async () => {
    // 现场形态：模型把 Windows 路径写进 JS 字符串字面量，`\\p \\a \\s` 全被转义吃掉。
    // 本库只负责如实回显它收到的路径——启发式提示在 ac-fs-tools（那里握有
    // 未解析的用户原始输入；跑到这里时已被 sandbox.resolve 成绝对路径）。
    await expect(
      applyEditBatch('AgentChatpackagesac-inbound-rowsrcservice.ts', { textEdits: [{ oldText: 'a', newText: 'b' }] }),
    ).rejects.toThrow(/文件不存在: AgentChatpackagesac-inbound-rowsrcservice\.ts。如需创建新文件请使用 write 工具。$/);
  });

  it('old_string === new_string → 拒绝且文件保持原状（不写盘）', async () => {
    const file = tmpFile('alpha\nbeta\ngamma\n');
    const before = fs.readFileSync(file, 'utf-8');
    await expect(
      applyEditBatch(file, { textEdits: [{ oldText: 'beta', newText: 'beta' }] }),
    ).rejects.toThrow(/完全相同/);
    expect(fs.readFileSync(file, 'utf-8')).toBe(before); // 未写回
  });
});

// ============================================================
// P0 匹配语义收口（事故回归：docs/design/archive/ops/edit-tool-incident-report.md）
// ============================================================

// ============================================================
// 2026-09-21 画像 Ⓑ：行尾归一化 + CR 双写治理回归
// ============================================================

describe('Ⓑ：行尾归一化与 CR 双写治理（2026-09-21 画像）', () => {
  it('源头治理：带 CRLF 的 old_string/new_string 自动归一化 LF 匹配——不再产出 \r\r\n', async () => {
    // CRLF 文件；模型从 read 复制的 old/new 带 \r\n（read 输出含行尾）
    const file = tmpFile('const a = 1;\r\nconst b = 2;\r\n');
    await applyEditBatch(file, {
      textEdits: [{ oldText: 'const a = 1;\r\nconst b = 2;', newText: 'const x = 9;\r\nconst y = 8;' }],
    });
    const after = fs.readFileSync(file, 'utf-8');
    expect(after).not.toContain('\r\r\n'); // 关键断言：无 CR 双写
    expect(after).toContain('const x = 9;');
    expect(after).toContain('const y = 8;');
  });

  it('写回恒 LF 收敛：CRLF 文件编辑一次即归一（非 bat/cmd）', async () => {
    const file = tmpFile('alpha\r\nbeta\r\n');
    await applyEditBatch(file, { textEdits: [{ oldText: 'beta', newText: 'BETA' }] });
    expect(fs.readFileSync(file, 'utf-8')).toBe('alpha\nBETA\n');
  });

  it('bat/cmd 例外：CRLF 保持（Windows 批处理执行必需）', async () => {
    const file = tmpFile('alpha\r\nbeta\r\n', 'build.bat');
    await applyEditBatch(file, { textEdits: [{ oldText: 'beta', newText: 'BETA' }] });
    expect(fs.readFileSync(file, 'utf-8')).toBe('alpha\r\nBETA\r\n');
  });

  it('存量损伤修复：读入时 \r\r\n → \r\n（一次行尾损伤不再放大成连环失配）', async () => {
    // 文件带既往事故的 CR 双写损伤
    const file = tmpFile('line1\r\r\nline2\r\r\n');
    const r = await applyEditBatch(file, { textEdits: [{ oldText: 'line2', newText: 'LINE2' }] });
    expect(r.repairedCr).toBe(2); // 修复处数回显
    const after = fs.readFileSync(file, 'utf-8');
    expect(after).not.toContain('\r\r\n');
    expect(after).toBe('line1\nLINE2\n'); // 修复后写回收敛 LF
  });

  it('LF 文件保持 LF（双向不误伤）', async () => {
    const file = tmpFile('one\ntwo\n');
    await applyEditBatch(file, { textEdits: [{ oldText: 'two', newText: 'TWO' }] });
    expect(fs.readFileSync(file, 'utf-8')).toBe('one\nTWO\n');
  });

  it('失配诊断：未命中错误含定位线索；文件与 old_string 双纯 LF 时不附行尾诊断（cr-1828）', async () => {
    const file = tmpFile('const target = 1;\nother = 2;\n');
    await expect(
      applyEditBatch(file, { textEdits: [{ oldText: 'const target = 1;\nwrong next = 3;', newText: 'X' }] }),
    ).rejects.toThrow(/定位线索/);
    await expect(
      applyEditBatch(file, { textEdits: [{ oldText: 'const target = 1;\nwrong next = 3;', newText: 'X' }] }),
    ).rejects.not.toThrow(/行尾诊断/);
    // 文件含 CR → 附行尾诊断（行尾是否失配原因一眼可判）
    const crlfFile = tmpFile('const target = 1;\r\nother = 2;\r\n');
    await expect(
      applyEditBatch(crlfFile, { textEdits: [{ oldText: 'const target = 1;\nwrong next = 3;', newText: 'X' }] }),
    ).rejects.toThrow(/行尾诊断：文件 CRLF=2 LF=0 孤立CR=0；old_string CRLF=0/);
    // 文件纯 LF、old_string 带 CRLF → 附诊断且 old_string 侧统计反映原始形态（非归一化后的 0）
    const lfFile = tmpFile('const target = 1;\nother = 2;\n');
    await expect(
      applyEditBatch(lfFile, { textEdits: [{ oldText: 'const target = 1;\r\nwrong next = 3;', newText: 'X' }] }),
    ).rejects.toThrow(/文件 CRLF=0 LF=2 孤立CR=0；old_string CRLF=1/);
  });

  it('repairDuplicatedCr 纯函数：\r{2,}\n 归一 + 计数', () => {
    expect(repairDuplicatedCr('a\r\r\nb\r\nc')).toEqual({ fixed: 'a\r\nb\r\nc', count: 1 });
    expect(repairDuplicatedCr('a\r\r\r\nb')).toEqual({ fixed: 'a\r\nb', count: 1 });
    expect(repairDuplicatedCr('a\r\nb')).toEqual({ fixed: 'a\r\nb', count: 0 });
    expect(repairDuplicatedCr('a\rb')).toEqual({ fixed: 'a\rb', count: 0 }); // 孤立 CR 不动
  });
});

describe('P0：模糊匹配护栏', () => {
  it('Level 2（trim 行首空白）命中 → 拒绝编辑、文件不变', async () => {
    const file = tmpFile('line1\nindented code\nline3\n');
    await expect(
      applyEditBatch(file, { textEdits: [{ oldText: '   indented code', newText: 'X' }] }),
    ).rejects.toThrow(/fuzzy level 2/);
    expect(fs.readFileSync(file, 'utf-8')).toBe('line1\nindented code\nline3\n'); // 文件未被破坏
  });

  it('精确唯一但全归一化（trim）下趋同 → 放行（cr-1683：落点由精确文本确定）', () => {
    // 两行内容相同、仅缩进不同；old_string 带第二行的行首缩进——精确文本全文件
    // 只出现一次（第一行行首是 4 空格，不是制表符），但 trim 空间下两处趋同
    const content = 'function a() {\n    doWork();\n}\nfunction b() {\n\tdoWork();\n}\n';
    const oldText = '\tdoWork();\n}';
    const r = applyEditsToNormalizedContent(content, [{ oldText, newText: 'X' }], 'f.ts');
    expect(r.newContent).toBe('function a() {\n    doWork();\n}\nfunction b() {\nX\n');
    // 反向：old_string 用 4 空格缩进 → 精确命中第一处
    const r2 = applyEditsToNormalizedContent(content, [{ oldText: '    doWork();\n}', newText: 'Y' }], 'f.ts');
    expect(r2.newContent).toBe('function a() {\nY\nfunction b() {\n\tdoWork();\n}\n');
  });

  it('精确文本自身重复（与缩进无关的整行相同）→ 仍拒绝：落点不确定', () => {
    // 换行处起匹配会跳过前导空白——'doWork();\n}' 在两个块里都精确出现
    const content = 'function a() {\n  doWork();\n}\nfunction b() {\ndoWork();\n}\n';
    expect(() =>
      applyEditsToNormalizedContent(content, [{ oldText: 'doWork();\n}', newText: 'X' }], 'f.ts'),
    ).toThrow(/有歧义.*出现 2 次/);
  });


  it('精确文本自身重复 → 仍拒绝（落点不确定，与级别无关）', () => {
    const content = '/** 注释 */\nconst a = 1;\n/** 注释 */\nconst b = 2;\n';
    expect(() =>
      applyEditsToNormalizedContent(content, [{ oldText: '/** 注释 */', newText: 'X' }], 'f.ts'),
    ).toThrow(/有歧义.*出现 2 次/);
    expect(() => applyEditsToNormalizedContent(content, [{ oldText: '/** 注释 */', newText: 'X' }], 'f.ts')).toThrow(/扩大 old_string 上下文/);
  });

  it('归一化（Level 1）命中：归一化后唯一才放行，重复则拒', () => {
    // 弯引号 vs 直引号——精确不命中，Level 1 归一化后命中
    const unique = "const s = “hello”;\n";
    expect(applyEditsToNormalizedContent(unique, [{ oldText: 'const s = "hello";', newText: 'X' }], 'f.ts').newContent).toBe('X\n');
    const dup = "const s = “hello”;\nconst s = “hello”;\n";
    expect(() =>
      applyEditsToNormalizedContent(dup, [{ oldText: 'const s = "hello";', newText: 'X' }], 'f.ts'),
    ).toThrow(/有歧义/);
  });

  it('清晰唯一的精确编辑不受影响（护栏零误伤回归）', async () => {
    const file = tmpFile('const RESERVED = [\n  "a",\n];\ninterface T {\n  x?: number;\n}\n');
    const r = await applyEditBatch(file, {
      textEdits: [{ oldText: 'x?: number;', newText: 'x?: string;' }],
    });
    expect(r.fuzzyMatches).toBe(0);
    expect(fs.readFileSync(file, 'utf-8')).toContain('x?: string;');
  });
});

// ============================================================
// P1 写回前语法预检
// ============================================================

describe('P1：写回前语法预检', () => {
  it('.json 破坏（括号丢失）→ 拒绝写回、文件保持原状', async () => {
    const file = tmpFile('{"a": 1, "b": [2, 3]}\n', 'a.json');
    await expect(
      applyEditBatch(file, {
        // 匹配吞掉闭括号 → JSON 解析失败
        textEdits: [{ oldText: '"b": [2, 3]}\n', newText: '"b": [2' }],
      }),
    ).rejects.toThrow(/语法预检/);
    expect(fs.readFileSync(file, 'utf-8')).toBe('{"a": 1, "b": [2, 3]}\n'); // 原状
  });

  it('.ts 括号不配平 → 拒绝写回', async () => {
    const file = tmpFile('interface T {\n  /** doc */\n  x?: number;\n}\n', 'a.ts');
    await expect(
      applyEditBatch(file, {
        // JSDoc + 字段行 + 闭括号整体替换为新文本但丢失闭括号 → 配平失败
        textEdits: [{ oldText: '/** doc */\n  x?: number;\n}\n', newText: '/** doc */\n  x?: number;\n' }],
      }),
    ).rejects.toThrow(/语法解析失败：第 4 行第 1 列：'\}' expected/);
    expect(fs.readFileSync(file, 'utf-8')).toBe('interface T {\n  /** doc */\n  x?: number;\n}\n');
  });

  it('.ts 解析报错带行号定位：多余闭括号 → 指向出错行（工具链同口径的诊断）', async () => {
    const file = tmpFile('const a = 1;\nconst b = 2;\nfoo();\n', 'a.ts');
    await expect(
      applyEditBatch(file, {
        textEdits: [{ oldText: 'foo();', newText: 'foo());' }],
      }),
    ).rejects.toThrow(/语法解析失败：第 3 行第 6 列（foo\(\)\);）：';' expected/);
    expect(fs.readFileSync(file, 'utf-8')).toBe('const a = 1;\nconst b = 2;\nfoo();\n'); // 原状
  });

  it('.ts 吞掉闭括号 → 解析器报它放弃的位置，括号计数线索点名少了的括号', async () => {
    const before = 'function f() {\n  return 1;\n}\nconst g = 2;\n';
    const file = tmpFile(before, 'a.ts');
    const err = await applyEditBatch(file, { textEdits: [{ oldText: '}\nconst', newText: 'const' }] }).catch((e: Error) => e.message);
    expect(err).toMatch(/语法解析失败：第 4 行第 1 列：'\}' expected/);
    expect(err).toContain('括号计数（old_string→new_string）：{ 0→0、} 1→0'); // 被吞的 } 本在 old_string 里
    expect(fs.readFileSync(file, 'utf-8')).toBe(before); // 原状
  });

  it('.css 只做括号配平：未闭合开括号 → 定位指向开启行', async () => {
    const before = '.a {\n  color: red;\n}\n.b { margin: 0; }\n';
    const file = tmpFile(before, 'a.css');
    await expect(
      applyEditBatch(file, { textEdits: [{ oldText: '}\n.b {', newText: '\n.b {' }] }),
    ).rejects.toThrow(/配平预检失败：第 1 行.*'\{' 未闭合/);
    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
  });

  it('.ts 正常编辑（括号完好的代码含字符串/注释/模板/正则）→ 预检放行', async () => {
    const file = tmpFile(
      [
        'const s = "(((";',
        'const t = `a ${x} b`;',
        'const re = /[/](+)/g;',
        '/* ) { ( 注释 */',
        'function f() { return (1); }',
      ].join('\n') + '\n',
      'a.ts',
    );
    const r = await applyEditBatch(file, {
      textEdits: [{ oldText: 'return (1);', newText: 'return (2);' }],
    });
    expect(fs.readFileSync(file, 'utf-8')).toContain('return (2);');
    expect(r.fuzzyMatches).toBe(0);
  });

  it('.ts 关键字后的正则不当除号（账本误拦复现）→ 预检放行', async () => {
    const file = tmpFile(
      [
        '/** 单条库源码 → 值（函数直接求值；程序体形态包裹后求值取 return） */',
        'function evalLibSource(name: string, src: string): unknown {',
        '  return src;',
        '}',
        '',
      ].join('\n'),
      'a.ts',
    );
    const r = await applyEditBatch(file, {
      // 正则里的 \( 若被当代码扫描 → 栈里多一个永不闭合的 ( → 合法编辑被拒（cr-1685 前的实况）
      textEdits: [{
        oldText: '/** 单条库源码 → 值',
        newText: [
          '/** 库源码形态判定（函数形 vs 程序体） */',
          'function isFnFormSrc(src: string): boolean {',
          '  return /^\\s*(async\\s+)?(function\\b|\\(|[\\w$]+\\s*=>)/.test(src);',
          '}',
          '',
          '/** 单条库源码 → 值',
        ].join('\n'),
      }],
    });
    expect(fs.readFileSync(file, 'utf-8')).toContain('function isFnFormSrc');
  });

  it('.ts 控制括号后的 / 按正则处理；属性名与操作数之间的 / 仍是除号', async () => {
    const file = tmpFile('function g() {}\n', 'a.ts');
    const r = await applyEditBatch(file, {
      // 条件括号后的 /[(]/ 若按除号 → [ 与 ( 入栈、] 弹到 ( → 误报不配对；
      // obj.return / 2 若把属性名当关键字 → / 2); 被当跨行正则吞掉闭括号 → 误报 ( 未闭合
      textEdits: [{
        oldText: 'function g() {}',
        newText: [
          'function g(a: boolean, b: string, c: unknown, obj: { return: number }) {',
          '  if (a) /[(]/.test(b);',
          '  while (b) /{/.test(b);',
          '  const t = f(obj.return / 2);',
          '  const u = (c in {}) / 2;',
          '}',
        ].join('\n'),
      }],
    });
    expect(fs.readFileSync(file, 'utf-8')).toContain('if (a) /[(]/.test(b);');
  });


  it('tsconfig*.json / jsconfig.json / .jsonc 按 JSONC 读（消费方接受注释与尾逗号）→ 预检放行', async () => {
    for (const name of ['tsconfig.json', 'tsconfig.spec.json', 'jsconfig.json', 'a.jsonc']) {
      const file = tmpFile('{\n  "include": ["a"]\n}\n', name);
      await applyEditBatch(file, {
        // 账本实锤：往 tsconfig 写迁移说明注释被拒（cr-1685 前按严格 JSON 校验）
        textEdits: [{
          oldText: '  "include": ["a"]',
          newText: ['  // 迁移批说明', '  "include": [', '    "a",', '    "b",', '  ],'].join('\n'),
        }],
      });
      expect(fs.readFileSync(file, 'utf-8')).toContain('// 迁移批说明');
    }
  });

  it('package.json 写入注释仍拦截（消费方读严格 JSON——账本实锤：带注释 = pnpm 装不上）', async () => {
    const before = '{\n  "a": "1"\n}\n';
    const file = tmpFile(before, 'package.json');
    await expect(
      applyEditBatch(file, { textEdits: [{ oldText: '  "a": "1"', newText: '  "a": "1", // 说明' }] }),
    ).rejects.toThrow(/JSON 解析失败/);
    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
  });

  it('.jsonc 尾逗号放行，真损坏（数组没闭合）仍拦', async () => {
    const file = tmpFile('{\n  "x": "a, }",\n  "y": [1, 2,],\n}\n', 'a.jsonc');
    const r = await applyEditBatch(file, { textEdits: [{ oldText: '"y": [1, 2,],', newText: '"y": [1, 2, 3,],' }] });
    expect(fs.readFileSync(file, 'utf-8')).toContain('"y": [1, 2, 3,],');
    await expect(
      applyEditBatch(file, { textEdits: [{ oldText: '"y": [1, 2, 3,],', newText: '"y": [1, 2, 3 ' }] }),
    ).rejects.toThrow(/JSON 解析失败/);
  });

  it('拒绝原因附括号计数，且恢复建议不再引导改用 write 绕过', async () => {
    const file = tmpFile('const a = f(1);\nconst b = 2;\n', 'a.ts');
    const err = await applyEditBatch(file, { textEdits: [{ oldText: 'f(1);', newText: 'f(1;' }] }).catch((e: Error) => e.message);
    expect(err).toContain('括号计数（old_string→new_string）：( 1→1、) 1→0'); // 只列净差不为零的括号对
    expect(err).toContain('修正 new_string 后重试 edit');
    expect(err).toMatch(/write 不做语法预检/);
    expect(err).not.toMatch(/改用 write 整段重写/);
  });

  it('括号线索只列净差不为零的括号对（成对平衡的新增不是线索）', async () => {
    const file = tmpFile('const a = f(x[0]);\nconst b = 2;\n', 'a.ts');
    const err = await applyEditBatch(file, { textEdits: [{ oldText: 'f(x[0]);', newText: 'f(x[0' }] }).catch((e: Error) => e.message);
    expect(err).toContain('括号计数（old_string→new_string）：( 1→1、) 1→0；[ 1→1、] 1→0');
  });

  it('拒绝原因点名 new_string 里未闭合即换行的字符串（括号没少、是裸换行）', async () => {
    const file = tmpFile('call(a);\nconst b = 2;\n', 'a.ts');
    const err = await applyEditBatch(file, { textEdits: [{ oldText: 'call(a);', newText: "call('x\ny');" }] }).catch((e: Error) => e.message);
    expect(err).toContain('new_string 第 1 行：字符串未闭合即换行');
    expect(err).not.toContain('括号计数'); // 括号收支是对的——不给误导线索
  });

  it('old_string 自身起点在字符串里（同样被判未闭合）→ 不给裸换行提示', async () => {
    const file = tmpFile("const t = `it's\nhere`;\nconst b = f(1);\n", 'a.ts');
    const err = await applyEditBatch(file, { textEdits: [{ oldText: "it's\nhere`;\nconst b = f(1);", newText: "it's\nthere`;\nconst b = f(1;" }] }).catch((e: Error) => e.message);
    expect(err).toMatch(/语法解析失败/);
    expect(err).toContain('括号计数（old_string→new_string）：( 1→1、) 1→0');
    expect(err).not.toContain('字符串未闭合即换行');
  });

  it('.ts 括号平衡但语法非法（关键字误用——括号扫描看不见的漏检类）→ 解析器拦截', async () => {
    const before = 'const a = 1;\nconst b = 2;\n';
    const file = tmpFile(before, 'a.ts');
    const err = await applyEditBatch(file, { textEdits: [{ oldText: 'const b = 2;', newText: 'const const 2;' }] }).catch((e: Error) => e.message);
    expect(err).toMatch(/语法解析失败：第 2 行第 7 列（const const 2;）：'const' is not allowed as a variable declaration name/);
    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
  });

  it('.ts 字符串里的裸换行（括号没少——账本漏检的最大一类）→ 拦截并点名 new_string 的行号', async () => {
    const before = "const s = 'x';\nconst t = 2;\n";
    const file = tmpFile(before, 'a.ts');
    const err = await applyEditBatch(file, { textEdits: [{ oldText: "'x'", newText: "'x\ny'" }] }).catch((e: Error) => e.message);
    expect(err).toMatch(/语法解析失败：第 1 行.*Unterminated string literal/);
    expect(err).toContain('new_string 第 1 行：字符串未闭合即换行');
    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
  });

  it('.tsx 括号扫描的启发式误判（JSX 文本里的撇号吞掉表达式开括号）→ 解析器放行', async () => {
    const file = tmpFile("<p>it's</p>\n", 'a.tsx');
    const r = await applyEditBatch(file, {
      // 扫描器把撇号当字符串起点、吞掉 { 和 ( → 误报「) 无对应开括号」；TSX 解析器认定合法
      textEdits: [{ oldText: "<p>it's</p>", newText: "<p>it's {f(\n  1)}</p>" }],
    });
    expect(fs.readFileSync(file, 'utf-8')).toContain('{f(');
    expect(r.fuzzyMatches).toBe(0);
  });

  it('.ts enum / 参数属性 / 装饰器等合法语法不被误拦（只解析，不做类型检查）', async () => {
    const file = tmpFile(['enum E { A = 1, B }', 'class C { constructor(@dec private x: number) {} }', ''].join('\n'), 'a.ts');
    const r = await applyEditBatch(file, { textEdits: [{ oldText: 'A = 1, B', newText: 'A = 1, B, C = 3' }] });
    expect(fs.readFileSync(file, 'utf-8')).toContain('C = 3');
    expect(r.fuzzyMatches).toBe(0);
  });

  it('编辑前就解析不过的文件（方言不归解析器管）→ 退回括号配平，仍拦得住', async () => {
    // .ts 里写 JSX 不是合法 TS（靠工具链另有配置才成立）——解析器对这份文件无发言权
    const before = 'export const A = <div>x</div>;\nfoo();\n';
    const file = tmpFile(before, 'a.ts');
    await expect(
      applyEditBatch(file, { textEdits: [{ oldText: 'foo();', newText: 'foo());' }] }),
    ).rejects.toThrow(/配平预检失败：第 2 行.*无对应开括号/);
    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
  });

  it('超过解析上限的大文件 → 不解析，退回括号配平', async () => {
    const file = tmpFile(`// ${'x'.repeat(2_000_000)}\nfoo();\n`, 'a.ts');
    await expect(
      applyEditBatch(file, { textEdits: [{ oldText: 'foo();', newText: 'foo());' }] }),
    ).rejects.toThrow(/配平预检失败：第 2 行.*无对应开括号/);
  });

  it('.vue <script> 里括号平衡但语法非法 → 解析器拦截', async () => {
    const before = ['<template>x</template>', '', '<script setup lang="ts">', "const s = 'a';", '</script>', ''].join('\n');
    const file = tmpFile(before, 'a.vue');
    const err = await applyEditBatch(file, { textEdits: [{ oldText: "const s = 'a';", newText: "const s = 'a\nb';" }] }).catch((e: Error) => e.message);
    expect(err).toMatch(/语法解析失败：第 4 行.*Unterminated string literal/);
    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
  });

  it('.txt 不做语法预检（配平破坏也放行——非代码文件）', async () => {
    const file = tmpFile('记录：((( 备忘\n');
    const r = await applyEditBatch(file, { textEdits: [{ oldText: '备忘', newText: 'X))' }] });
    // readback 回显新内容：文本里的括号不参与任何配平校验
    expect(r.readback).toContain('记录：((( X))');
  });

  it('.vue 模板段不参与校验：跨行属性值（账本误拦复现）→ 预检放行', async () => {
    const file = tmpFile(
      ['<template>', '  <div class="row">x</div>', '</template>', '', '<script setup lang="ts">', 'const a = 1;', '</script>', ''].join('\n'),
      'a.vue',
    );
    const r = await applyEditBatch(file, {
      // 整文件按脚本扫描时 :class="{ 的换行 = 未闭合字符串 → 吞掉 { → 误报「} 无对应开括号」
      textEdits: [{
        oldText: '<div class="row">x</div>',
        newText: ['<div', '  :class="{', '    stacked: a < 1,', '  }"', '>', '  x', '</div>'].join('\n'),
      }],
    });
    expect(fs.readFileSync(file, 'utf-8')).toContain('stacked: a < 1,');
  });

  it('.vue 模板里的括号破坏不拦（HTML，非校验对象）', async () => {
    const file = tmpFile(['<template>', '  <p>{{ g() }}</p>', '</template>', ''].join('\n'), 'a.vue');
    const r = await applyEditBatch(file, { textEdits: [{ oldText: '{{ g() }}', newText: '{{ g( }}' }] });
    expect(fs.readFileSync(file, 'utf-8')).toContain('{{ g( }}');
  });

  it('.vue <script> 块内括号破坏 → 拦截，行号按全文件计', async () => {
    const before = [
      '<template>', '  <p>{{ g() }}</p>', '</template>', '', '<script setup lang="ts">',
      'function g(): number {', '  return 1;', '}', '</script>', '',
    ].join('\n');
    const file = tmpFile(before, 'a.vue');
    await expect(
      applyEditBatch(file, { textEdits: [{ oldText: '  return 1;\n}', newText: '  return 1;' }] }),
    ).rejects.toThrow(/语法解析失败：第 8 行第 1 列（<\/script>）：'\}' expected/); // 块体末尾 = </script> 所在行，按全文计
    expect(fs.readFileSync(file, 'utf-8')).toBe(before);
  });

  it('.vue <style> 块内括号破坏 → 拦截', async () => {
    const file = tmpFile(['<style scoped>', '.p { color: red; }', '</style>', ''].join('\n'), 'a.vue');
    await expect(
      applyEditBatch(file, { textEdits: [{ oldText: '.p { color: red; }', newText: '.p { color: red;' }] }),
    ).rejects.toThrow(/<style> 块内 第 2 行.*未闭合/);
  });

  it('.vue 丢闭标签 </script> → 拦截（块体配不出来不等于免检）', async () => {
    const file = tmpFile(
      ['<template>x</template>', '', '<script setup lang="ts">', 'const a = 1;', '</script>', ''].join('\n'),
      'a.vue',
    );
    await expect(
      applyEditBatch(file, { textEdits: [{ oldText: 'const a = 1;\n</script>', newText: 'const a = 1;' }] }),
    ).rejects.toThrow(/<script> 块未闭合/);
  });

  it('编辑前已损坏的 .ts → 修复编辑放行（基线比对防死锁）', async () => {
    const before = 'interface T {\n  x?: number;\n'; // 本身缺闭括号
    const file = tmpFile(before, 'a.ts');
    const r = await applyEditBatch(file, {
      textEdits: [{ oldText: '  x?: number;\n', newText: '  x?: number;\n}\n' }], // 补上闭括号
    });
    expect(fs.readFileSync(file, 'utf-8')).toBe('interface T {\n  x?: number;\n}\n');
    expect(r.fuzzyMatches).toBe(0);
  });
});

// ============================================================
// P2 readback 回显
// ============================================================

describe('P2：readback 回显', () => {
  it('编辑落点上下文带行号回显（read 同款格式），远距编辑用 ... 分隔', async () => {
    const file = tmpFile('l1\nl2\nl3\nl4\nl5\nl6\nl7\nl8\nl9\nl10\nl11\nl12\n');
    const r = await applyEditBatch(file, {
      textEdits: [
        { oldText: 'l2', newText: 'L2' },
        { oldText: 'l11', newText: 'L11' },
      ],
    });
    expect(r.readback).toBeDefined();
    expect(r.readback).toContain('2 L2');
    expect(r.readback).toContain('11 L11');
    expect(r.readback).toContain('1 l1');   // 上下文行
    expect(r.readback).toContain('...');    // 两编辑区之间有间隔
  });

  it('单处编辑的 readback 覆盖落点前后各 ~3 行', async () => {
    const file = tmpFile('a\nb\nc\nd\ne\nf\ng\nh\n');
    const r = await applyEditBatch(file, { textEdits: [{ oldText: 'e', newText: 'E' }] });
    // 第 5 行编辑 → readback 含 2..8 行（前后各 3），不含第 1 行
    expect(r.readback).toContain('5 E');
    expect(r.readback).toContain('2 b');
    expect(r.readback).toContain('8 h');
    expect(r.readback).not.toContain('1 a');
  });

  it('多行替换：readback 覆盖整个编辑区及其后 ~3 行（cr-1662——原按起点 ±3 取，块尾缺失）', async () => {
    const lines = Array.from({ length: 12 }, (_, i) => `l${i + 1}`);
    const file = tmpFile(lines.join('\n') + '\n');
    // 第 3-5 行（3 行）替换为 6 行
    const r = await applyEditBatch(file, {
      textEdits: [{ oldText: 'l3\nl4\nl5', newText: 'n3\nn4\nn5\nn6\nn7\nn8' }],
    });
    // 前文 1-2、编辑区 3-8、后文 9-11（原 l6-l8 顺移 +3）
    expect(r.readback?.split('\n')).toEqual([
      '1 l1', '2 l2',
      '3 n3', '4 n4', '5 n5', '6 n6', '7 n7', '8 n8',
      '9 l6', '10 l7', '11 l8',
    ]);
  });

  it('多处编辑且前一处改变长度：后一处按新内容坐标取窗口（cr-1662）', async () => {
    const lines = Array.from({ length: 20 }, (_, i) => String.fromCharCode(97 + i));
    const file = tmpFile(lines.join('\n') + '\n');
    // 第 2 行 b → 3 行（+2）；原第 15 行 o → 新第 17 行
    const r = await applyEditBatch(file, {
      textEdits: [
        { oldText: 'b', newText: 'B1\nB2\nB3' },
        { oldText: 'o', newText: 'O' },
      ],
    });
    expect(r.readback?.split('\n')).toEqual([
      '1 a', '2 B1', '3 B2', '4 B3', '5 c', '6 d', '7 e',
      '...',
      '14 l', '15 m', '16 n', '17 O', '18 p', '19 q', '20 r',
    ]);
  });

  it('纯删除：窗口锚在删除点（新内容中紧随其后的行）', async () => {
    const file = tmpFile('a\nb\nc\nd\ne\nf\ng\nh\n');
    const r = await applyEditBatch(file, { textEdits: [{ oldText: 'c\nd\n', newText: '' }] });
    expect(r.readback?.split('\n')).toEqual(['1 a', '2 b', '3 e', '4 f', '5 g', '6 h']);
  });
});
