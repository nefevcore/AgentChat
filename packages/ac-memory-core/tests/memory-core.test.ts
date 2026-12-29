import { describe, expect, it } from 'vitest';
import { estimateTokens } from 'ac-text-budget';
import {
  deriveThreads,
  grepEntries,
  kindOfEntry,
  maxSeqOf,
  mintEntry,
  mintForgotten,
  parseTimeline,
  renderDelta,
  renderGrepResult,
  renderIndexLine,
  renderSnapshot,
} from '../src/index';

const now = '2026-12-08T14:32:00.000Z';

function entry(content: string, at = now, origin = 'alice~bob', peers?: string[], tags?: string[]): string {
  // 标签是正文通道：拼进 content 前缀段（模拟 Agent 写法）
  const body = tags && tags.length > 0 ? `[${tags.join('|')}] ${content}` : content;
  return mintEntry({ at, origin, ...(peers ? { peers } : {}), content: body });
}

describe('parseTimeline', () => {
  it('铸造-解析往返：头字段完整；标签段在正文（Agent 通道）被提取为轴', () => {
    const text = [
      entry('与 alice 约定：每周五同步代码评审', now, 'g:前端群', ['alice'], ['约定']),
      entry('alice 的部署窗口是周三上午'),
    ].join('\n');
    const entries = parseTimeline(text);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ seq: 1, at: now, origin: 'g:前端群', peers: ['alice'] });
    // 正文 = [date]（宿主铸）+ [约定]（Agent 写）+ 正文；tags 轴从前缀提取
    expect(entries[0].content).toMatch(/^\[2026-12-08\] \[约定\] 与 alice 约定/);
    expect(entries[0].tags).toEqual(['约定']);
    expect(entries[1].content).toMatch(/^\[2026-12-08\] alice 的部署窗口/); // 无标签段省略
    expect(entries[1].tags).toBeUndefined();
  });

  it('容错：无头正文降级为纯文本条目（seq 照常位置派生）', () => {
    const entries = parseTimeline('裸行一\n<!-- 坏头 -->\n裸行二');
    // 坏头开启新条目（无字段 → 降级），空体条目滤除——两条降级正文
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.degraded === true)).toBe(true);
    expect(entries.map((e) => e.content)).toEqual(['裸行一', '裸行二']);
  });

  it('降级行自愈：裸 [date] [tags] 前缀行提取 at/tags 轴（fs 裸写场景）', () => {
    const entries = parseTimeline('[2026-09-27] [教训|环境] 不臆测环境参数\n[2026-09-26] 裸日期行');
    expect(entries).toHaveLength(2);
    expect(entries[0].at).toContain('2026-09-27');
    expect(entries[0].tags).toEqual(['教训', '环境']);
    expect(entries[0].degraded).toBe(true);
    expect(entries[1].tags).toBeUndefined();
  });

  it('渲染日期段去重：正文自带 [date] 时剥旧铸新；标签段保留（Agent 通道）', () => {
    const out = renderSnapshot(parseTimeline(entry('正常条目', now, 'o', undefined, ['偏好'])), { maxTokens: 500 });
    expect(out).toContain('[2026-12-08] [偏好] 正常条目');
    // Agent 手滑带 [date] 前缀 → mint 去重日期段（只一个）；自带标签段保留
    const dupe = parseTimeline(mintEntry({ at: now, origin: 'o', content: '[2026-12-08] [教训] 手滑带日期' }));
    expect(dupe[0].content).toBe('[2026-12-08] [教训] 手滑带日期');
    expect(dupe[0].tags).toEqual(['教训']);
  });

  it('空内容条目滤除（文件尾残留空头）', () => {
    expect(parseTimeline('<!-- at:x | origin:y -->\n')).toHaveLength(0);
    expect(parseTimeline('')).toHaveLength(0);
  });

  it('多行正文保留（含空行；前缀只铸首行）', () => {
    const entries = parseTimeline(entry('第一行\n\n第三行'));
    expect(entries[0].content).toBe('[2026-12-08] 第一行\n\n第三行');
  });
});

describe('物化 seq 标记', () => {
  it('materialized：头注释带 seq:N → true；无 seq 头 → undefined（位置派生兜底）', () => {
    const withSeq = parseTimeline(mintEntry({ at: now, origin: 'o', seq: 7, content: '带号' }));
    expect(withSeq[0].seq).toBe(7);
    expect(withSeq[0].materialized).toBe(true);
    const noSeq = parseTimeline(mintEntry({ at: now, origin: 'o', content: '无号' }));
    expect(noSeq[0].seq).toBe(1); // 位置派生
    expect(noSeq[0].materialized).toBeUndefined();
  });

  it('maxSeqOf：行级扫描取最大物化号（无 seq 文本归 0）', () => {
    const text = [
      mintEntry({ at: now, origin: 'o', seq: 3, content: 'a' }),
      mintEntry({ at: now, origin: 'o', seq: 11, content: 'b' }),
      mintEntry({ at: now, origin: 'o', content: 'c' }),
    ].join('');
    expect(maxSeqOf(text)).toBe(11);
    expect(maxSeqOf('无任何 seq 字段')).toBe(0);
  });

  it('mintForgotten：保留字段 + forgotten + reason，可被 parseTimeline 读回（复原面）', () => {
    const [e] = parseTimeline(mintEntry({ at: now, origin: 'g:群', seq: 5, peers: ['alice'], content: '[教训] 待忘条目' }));
    const line = mintForgotten(e, '2026-11-22T15:00:00.000Z', '已失效');
    expect(line).toContain('seq:5');
    expect(line).toContain('forgotten:2026-11-22T15:00:00.000Z');
    expect(line).toContain('reason:已失效');
    const [back] = parseTimeline(line);
    expect(back.seq).toBe(5);
    expect(back.origin).toBe('g:群');
    expect(back.content).toContain('[教训] 待忘条目'); // content 含宿主铸的 [date] 前缀
  });
});
describe('renderSnapshot（确定性）', () => {
  it('空时间线 → 空态说明行', () => {
    expect(renderSnapshot([])).toContain('为空');
  });

  it('legacy 布局：统计行含条数/时间跨度/tags', () => {
    const entries = parseTimeline(
      entry('a', '2026-11-01T00:00:00.000Z', 'x', undefined, ['约定']) +
        entry('b', '2026-12-08T00:00:00.000Z', 'y', undefined, ['偏好']),
    );
    const out = renderSnapshot(entries, { layout: 'legacy' });
    expect(out).toContain('2 条');
    expect(out).toContain('2026-11-01 ~ 2026-12-08');
    expect(out).toContain('tags:');
  });

  it('legacy 布局：预算整数条截断 + 溢出注记', () => {
    const entries = parseTimeline(
      [1, 2, 3, 4, 5].map((i) => entry(`条目 ${i} ${'x'.repeat(400)}`, `2026-12-0${i}T00:00:00.000Z`)).join('\n'),
    );
    const out = renderSnapshot(entries, { maxTokens: 80, layout: 'legacy' });
    expect(out).toContain('更早记忆未注入');
    // 截断后仍含最新条、不含最早条
    expect(out).toContain('条目 5');
    expect(out).not.toContain('条目 1');
  });

  it('确定性：同输入同输出', () => {
    const entries = parseTimeline(entry('内容', now, 'o', ['p'], ['t']));
    expect(renderSnapshot(entries, { maxTokens: 500 })).toBe(renderSnapshot(entries, { maxTokens: 500 }));
  });
});


describe('链字段（cr-2172：四型 + 问题链）', () => {
  it('mint-parse 往返：kind/thread/ref/expect/summary/observe/fix/env/until/links 全字段；`|` 与 `-->` 净化', () => {
    const text = mintEntry({
      at: now, origin: 'o', seq: 9, kind: 'rule', thread: '#169', ref: 'news#463',
      expect: '落盘时间=实时值 | 无名义时刻', summary: '时间戳一律脚本生成-->',
      observe: { target: '#169', outcome: 'miss' }, fix: 'mechanism', env: 'glm@abc',
      until: '2027-01-12T00:00:00.000Z', links: [186, 733], content: '[教训] 规则升级',
    });
    const [e] = parseTimeline(text);
    expect(e).toMatchObject({
      seq: 9, kind: 'rule', thread: '#169', ref: 'news#463', observe: { target: '#169', outcome: 'miss' },
      fix: 'mechanism', env: 'glm@abc', until: '2027-01-12T00:00:00.000Z', links: [186, 733], tags: ['教训'],
    });
    expect(e!.expect).toBe('落盘时间=实时值 / 无名义时刻');
    expect(e!.summary).toBe('时间戳一律脚本生成--›');
  });

  it('头字段值含 `>`（如「<名>.vN.cjs」「A > B」）整头照常解析，条目不并入前一条正文', () => {
    const text = mintEntry({ at: now, origin: 'o', seq: 1, content: '[教训] 甲' })
      + mintEntry({ at: now, origin: 'o', seq: 2, kind: 'rule', thread: '#2', expect: '报数前备份 tools/versions/<名>.vN.cjs；A > B 时停', summary: '报出口即冻结', links: [1], content: '[规则] 链头' });
    const entries = parseTimeline(text);
    expect(entries).toHaveLength(2);
    expect(entries[1]).toMatchObject({ seq: 2, thread: '#2', expect: '报数前备份 tools/versions/<名>.vN.cjs；A > B 时停', links: [1] });
    expect(entries[0].content).toMatch(/\[教训\] 甲$/); // 前一条正文没被后一条的头/正文污染
    expect(entries[0].content).not.toContain('链头');
    expect(deriveThreads(entries).threadIdOf.get(1)).toBe('#2');
  });

  it('observe 缺省 outcome=hit；非法 kind / 坏 until 忽略', () => {
    const [a, b] = parseTimeline([
      mintEntry({ at: now, origin: 'o', observe: { target: '#169', outcome: 'hit' }, content: '[验证] 命中' }),
      mintEntry({ at: now, origin: 'o', kind: 'rule', until: 'not-a-date', content: '[教训] x' }),
    ].join('\n'));
    expect(a!.observe).toEqual({ target: '#169', outcome: 'hit' });
    expect(b!.kind).toBe('rule');
    expect(b!.until).toBeUndefined();
  });

  it('kind 缺省按标签推导（档案/偏好→身份，教训/约定→规则，待办→状态，事实/记录/无标签→记录）', () => {
    const entries = parseTimeline([
      entry('a', now, 'o', undefined, ['档案']), entry('b', now, 'o', undefined, ['教训']),
      entry('c', now, 'o', undefined, ['待办']), entry('d', now, 'o', undefined, ['事实']), entry('e'),
      entry('f', now, 'o', undefined, ['判据·环境']), entry('g', now, 'o', undefined, ['发现·P1']), entry('h', now, 'o', undefined, ['自造词']),
    ].join('\n'));
    // 复合标签取 · 前首段；词表外标签按记录
    expect(entries.map(kindOfEntry)).toEqual(['identity', 'rule', 'state', 'record', 'record', 'rule', 'record', 'record']);
  });
});

describe('deriveThreads（问题链派生：显式 > links 收编 > observe > 正文引用 > 自开）', () => {
  const mk = (seq: number, content: string, extra: Partial<Parameters<typeof mintEntry>[0]> = {}): string =>
    mintEntry({ at: now, origin: 'o', seq, ...extra, content });
  const chain = parseTimeline([
    mk(169, '[教训] 写时间戳先取实时值'),
    mk(186, '[教训] 复发：手填未来值（同根因）'),
    mk(733, '[教训] 更正 #169：started 字段取脚本完成时刻'),
    mk(861, '[教训] 第三次复发', { kind: 'rule', thread: '#169', observe: { target: '#169', outcome: 'miss' }, summary: '时间戳一律脚本生成' }),
    mk(900, '[记录] cr-1214 收口', { kind: 'record', thread: 'cr-1214', links: [1000, 1001], summary: 'cr-1214 真机验证 → CR 台账' }),
    mk(1000, '[教训] 研究第 1 轮'),
    mk(1001, '[教训] 研究第 2 轮'),
    mk(2000, '[教训] 承 #2001'),
    mk(2001, '[教训] 更正 #2002'),
    mk(2002, '[教训] 原始结论'),
  ].join('\n'));

  it('显式 thread / observe 目标 / 正文「更正 #N」归同链，miss 计数与 summary 取链内最新', () => {
    const { threads, threadIdOf } = deriveThreads(chain);
    expect(threadIdOf.get(169)).toBe('#169');
    expect(threadIdOf.get(733)).toBe('#169');
    expect(threadIdOf.get(861)).toBe('#169');
    const t = threads.find((x) => x.id === '#169')!;
    expect(t.seqs).toEqual([169, 733, 861]);
    expect(t).toMatchObject({ kind: 'rule', miss: 1, hit: 0, summary: '时间戳一律脚本生成', linked: true, fix: false });
    // 孤立单例 = 未链（dream 归链对象）
    expect(threads.find((x) => x.id === '#186')).toMatchObject({ linked: false, seqs: [186] });
  });

  it('observe 条目自带 summary 不盖掉链的规则句（索引行仍是规则，不是观察笔记）', () => {
    const { threads } = deriveThreads(parseTimeline([
      mk(10, '[规则] 报数先标尺子', { kind: 'rule', thread: '#10', summary: '换尺子未说→报数须标量什么/怎么切/单位' }),
      mk(11, '[观察] 暂停期无触发', { kind: 'rule', thread: '#10', observe: { target: '#10', outcome: 'partial' }, summary: '观察：暂停期无触发，待重验' }),
    ].join('\n')));
    const t = threads.find((x) => x.id === '#10')!;
    expect(renderIndexLine(t)).toBe('#10 换尺子未说→报数须标量什么/怎么切/单位 · 〜1');
    // 纯观察链（无规则句）才用观察笔记兜底
    const pure = deriveThreads(parseTimeline([mk(12, '[观察] 只有一条观察', { kind: 'rule', observe: { target: '#12', outcome: 'miss' }, summary: '观察：复发一次' })].join('\n'))).threads[0];
    expect(renderIndexLine(pure)).toContain('观察：复发一次');
  });

  it('外部 thread id 原样归组；links 收编成员并入链并改型（教训→记录）', () => {
    const { threads, kindOf } = deriveThreads(chain);
    const t = threads.find((x) => x.id === 'cr-1214')!;
    expect(t.seqs).toEqual([900, 1000, 1001]);
    expect(t.kind).toBe('record');
    expect(kindOf.get(1000)).toBe('record');
    expect(t.linked).toBe(true);
  });

  it('引用链传递到根：承 #2001、更正 #2002 ⇒ 三条同归 #2002', () => {
    const { threadIdOf } = deriveThreads(chain);
    expect(threadIdOf.get(2000)).toBe('#2002');
    expect(threadIdOf.get(2001)).toBe('#2002');
    expect(threadIdOf.get(2002)).toBe('#2002');
  });
});

describe('renderSnapshot index 布局（cr-2172）', () => {
  const mk = (seq: number, content: string, extra: Partial<Parameters<typeof mintEntry>[0]> = {}): string =>
    mintEntry({ at: now, origin: 'o', seq, ...extra, content });
  const entries = parseTimeline([
    mk(1, '[档案] 名册：admin、news、tester'),
    mk(169, '[教训] 写时间戳先取实时值：落盘前 pwsh Get-Date'),
    mk(186, '[教训] 更正 #169：started 取脚本完成时刻'),
    mk(861, '[教训] 第三次复发', { kind: 'rule', thread: '#169', observe: { target: '#169', outcome: 'miss' }, summary: '时间戳一律脚本生成' }),
    mk(300, '[事实] 12-29 12:30 轮巡档 结论码 S'),
    mk(301, '[事实] 数码宝贝 12-29 官方公布续作'),
    mk(302, '[待办] 补核 ①级', { kind: 'state', until: '2026-12-01T00:00:00.000Z' }),
    mk(400, '[教训] 截断正确性靠界证明，不靠结果稳定。正本 note/research-methodology.md 原则六十一'),
  ].join('\n'));
  const NOW = Date.parse('2026-12-08T14:32:00.000Z');

  it('三段：身份 / 问题簿（一链一行）/ 最近；统计行计数；溢出注记含过期状态', () => {
    const out = renderSnapshot(entries, { now: NOW });
    expect(out).toContain('【身份】');
    expect(out).toContain('名册：admin、news、tester');
    expect(out).toContain('【问题簿】');
    expect(out).toContain('#169 时间戳一律脚本生成 · ✗1');
    expect(out).toContain('#400 截断正确性靠界证明，不靠结果稳定 → note/research-methodology.md');
    expect(out).toContain('【最近】');
    expect(out).toContain('数码宝贝');
    expect(out).toContain('规则 2 链（未链 1）· 记录 2 · 状态 0');
    expect(out).toContain('另有 2 条未注入（含已过期状态）');
  });

  it('运行日志形态（时刻开头）不进最近段；已过期状态不注入、未过期状态注入', () => {
    const out = renderSnapshot(entries, { now: NOW });
    expect(out).not.toContain('轮巡档');
    expect(out).not.toContain('补核 ①级');
    const fresh = parseTimeline(mk(302, '[待办] 补核 ①级', { kind: 'state', until: '2027-01-01T00:00:00.000Z' }).replace('seq:302', 'seq:303'));
    const out2 = renderSnapshot([...entries, ...fresh], { now: NOW });
    expect(out2).toContain('补核 ①级');
    expect(out2).toContain('状态 1');
  });

  it('问题簿排序：✗多在前，有 expect 无 observe 次之，机制化沉底', () => {
    const ranked = parseTimeline([
      mk(10, '[教训] 甲', { kind: 'rule', fix: 'mechanism', observe: { target: '#10', outcome: 'miss' }, summary: '甲规则' }),
      mk(11, '[教训] 乙', { kind: 'rule', expect: '乙预期', summary: '乙规则' }),
      mk(12, '[教训] 丙', { kind: 'rule', observe: { target: '#12', outcome: 'miss' }, summary: '丙规则' }),
      mk(13, '[教训] 丁', { kind: 'rule', observe: { target: '#13', outcome: 'miss' }, summary: '丁规则' }),
    ].join('\n'));
    const out = renderSnapshot(ranked, { now: NOW });
    const pos = (s: string): number => out.indexOf(s);
    // ✗1（10）> 欠账（1）> 机制化沉底（-90）；同级按 id 稳定序
    expect(pos('#12 丙规则 · ✗1')).toBeGreaterThan(0);
    expect(pos('#13 丁规则 · ✗1')).toBeGreaterThan(pos('#12 丙规则'));
    expect(pos('#11 乙规则 · 待验证')).toBeGreaterThan(pos('#13 丁规则'));
    expect(pos('#10 甲规则 · ✗1 · 机制化')).toBeGreaterThan(pos('#11 乙规则'));
  });

  it('legacy 布局保留纯尾部形态（settings 回退面）', () => {
    const out = renderSnapshot(entries, { layout: 'legacy', now: NOW });
    expect(out).toContain('tags:');
    expect(out).not.toContain('【问题簿】');
    expect(out).toContain('补核 ①级'); // legacy 不看过期
  });

  it('grep kind/thread 过滤（thread 接受 169 / #169 / 外部 id）', () => {
    expect(grepEntries(entries, { thread: '169' }).map((e) => e.seq)).toEqual([169, 186, 861]);
    expect(grepEntries(entries, { thread: '#169' })).toHaveLength(3);
    expect(grepEntries(entries, { kind: 'identity' }).map((e) => e.seq)).toEqual([1]);
    expect(grepEntries(entries, { kind: 'record' }).map((e) => e.seq)).toEqual([300, 301]);
    expect(grepEntries(entries, { thread: '169', pattern: '第三次' }).map((e) => e.seq)).toEqual([861]);
    expect(grepEntries(entries, { thread: 'cr-999' })).toHaveLength(0);
  });

  it('grep before/after 翻页：seq 窗口 + 溢出注记给续翻游标', () => {
    const many = parseTimeline([1, 2, 3, 4, 5, 6].map((i) => entry(`规则 ${i}`, now, 'o', undefined, ['教训'])).join('\n'));
    const page1 = grepEntries(many, { tag: '教训', before: 5 });
    expect(page1.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(grepEntries(many, { tag: '教训', after: 4 }).map((e) => e.seq)).toEqual([5, 6]);
    expect(renderGrepResult(many, 4)).toContain('更早 2 条匹配未展示——memory_grep before:3 继续翻');
  });
});

describe('renderDelta', () => {
  it('(S, H] 区间升序渲染；空区间 undefined', () => {
    const entries = parseTimeline([1, 2, 3, 4].map((i) => entry(`条目 ${i}`)).join('\n'));
    expect(renderDelta(entries, { from: 2, to: 2 })).toBeUndefined();
    const out = renderDelta(entries, { from: 2, to: 4 });
    expect(out).toContain('条目 3');
    expect(out).toContain('条目 4');
    expect(out).not.toContain('条目 2');
  });

  // delta 注入行随会话流每步重发，无预算时休眠会话醒来一次能吃进数万 token
  it('超预算：头行计区间全量 + 只保留最近整数条 + 溢出注记 = 全量 - 注入数；总 token 含注记不超预算', () => {
    const entries = parseTimeline(
      [1, 2, 3, 4, 5, 6].map((i) => entry(`条目${i} ${'x'.repeat(400)}`, `2026-12-0${i}T00:00:00.000Z`)).join('\n'),
    );
    const out = renderDelta(entries, { from: 0, to: 6 }, { maxTokens: 300 })!;
    expect(out).toContain('新增记忆 6 条'); // 头行 = 区间全量，不是注入条数
    expect(out).toContain('条目6');
    expect(out).not.toContain('条目1');
    const kept = ['1', '2', '3', '4', '5', '6'].filter((i) => out.includes(`条目${i} `)).length;
    expect(out).toContain(`另有 ${6 - kept} 条更早新增记忆未注入，memory_grep 可查`);
    expect(estimateTokens(out)).toBeLessThanOrEqual(300);
  });

  it('maxEntries 条数上限（碎条挤爆防线，与快照同口径）', () => {
    const entries = parseTimeline([1, 2, 3, 4, 5].map((i) => entry(`条目 ${i}`)).join('\n'));
    const out = renderDelta(entries, { from: 0, to: 5 }, { maxEntries: 2 })!;
    expect(out).toContain('新增记忆 5 条');
    expect(out).toContain('条目 5');
    expect(out).toContain('条目 4');
    expect(out).not.toContain('条目 3');
    expect(out).toContain('另有 3 条');
  });

  it('maxTokens <= 0 显式不限；预算内输出与显式不限字节一致', () => {
    const entries = parseTimeline([1, 2, 3].map((i) => entry(`条目 ${i}`)).join('\n'));
    const unbudgeted = renderDelta(entries, { from: 0, to: 3 }, { maxTokens: 0 })!;
    expect(unbudgeted).toContain('条目 1');
    expect(unbudgeted).not.toContain('另有');
    expect(renderDelta(entries, { from: 0, to: 3 })).toBe(unbudgeted);
  });

  it('最新一条独自超预算仍保留（至少 1 条——空体注入比超预算更糟）', () => {
    const entries = parseTimeline([1, 2].map((i) => entry(`条目 ${i} ${'x'.repeat(400)}`)).join('\n'));
    const out = renderDelta(entries, { from: 0, to: 2 }, { maxTokens: 50 })!;
    expect(out).toContain('条目 2');
    expect(out).toContain('另有 1 条');
  });
});

describe('grepEntries 过滤轴', () => {
  it('pattern/peer/tag/时间轴 AND 组合', () => {
    const entries = parseTimeline(
      [
        entry('部署窗口周三', '2026-11-01T00:00:00.000Z', 'g:群', ['alice'], ['约定']),
        entry('deploy window', '2026-12-05T00:00:00.000Z', 'p', ['bob'], ['偏好']),
      ].join('\n'),
    );
    expect(grepEntries(entries, { pattern: '部署' })).toHaveLength(1);
    expect(grepEntries(entries, { peer: 'bob' })).toHaveLength(1);
    expect(grepEntries(entries, { tag: '约定' })).toHaveLength(1);
    expect(grepEntries(entries, { since: '2026-12-01' })).toHaveLength(1);
    expect(grepEntries(entries, { until: '2026-12-01' })).toHaveLength(1);
    expect(grepEntries(entries, { pattern: 'w', peer: 'bob' })).toHaveLength(1);
    expect(grepEntries(entries, { pattern: 'zzz' })).toHaveLength(0);
  });

  it('renderGrepResult 条目级分组 + 溢出计数', () => {
    const entries = parseTimeline([1, 2, 3].map((i) => entry(`条目 ${i}`)).join('\n'));
    expect(renderGrepResult(entries)).toContain('#3');
    expect(renderGrepResult(entries, 2)).toContain('更早 1 条');
    expect(renderGrepResult([])).toContain('无匹配');
  });
});

describe('锚协议辅助（H 计数语义）', () => {
  it('条目数 = 盘上状态 H（H>S delta、H<S 自愈的判定输入）', () => {
    const entries = parseTimeline(entry('a') + entry('b') + entry('c'));
    expect(entries.length).toBe(3);
    expect(entries.at(-1)!.seq).toBe(3);
  });
});