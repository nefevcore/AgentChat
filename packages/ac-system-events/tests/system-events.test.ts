// ============================================================
// ac-system-events/tests —— 纯库单测（cr-1182 批1）
// ============================================================
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  appendSystemEvent, readSystemEventsSince, renderSystemEvents, maxSeqOfEvents,
  lastHostBootRowsetFp, rowsetFingerprintOf, rowsetDiffSummary, systemEventsFile, filterEventsFor,
} from '../src/index.ts';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-sysev-'));
});

describe('append / read 往返', () => {
  it('缺席文件读 = 空数组（fail-open）', () => {
    expect(readSystemEventsSince(root, 0)).toEqual([]);
  });

  it('append → seq 单调 +1，delta 按 since 过滤', () => {
    appendSystemEvent(root, 'host-boot', { pid: 1 });
    appendSystemEvent(root, 'shell-start', { agentId: 'a', pid: 2 });
    appendSystemEvent(root, 'rowset-changed', { summary: '新增行 x' });
    const all = readSystemEventsSince(root, 0);
    expect(all.map((e) => e.seq)).toEqual([1, 2, 3]);
    expect(all.map((e) => e.kind)).toEqual(['host-boot', 'shell-start', 'rowset-changed']);
    expect(readSystemEventsSince(root, 1).map((e) => e.seq)).toEqual([2, 3]);
    expect(readSystemEventsSince(root, 3)).toEqual([]);
  });

  it('坏行跳过、好行仍可读（append-only 容错）', () => {
    const file = systemEventsFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'not-json\n' + JSON.stringify({ seq: 1, ts: 123, kind: 'host-boot' }) + '\n', 'utf-8');
    const out = readSystemEventsSince(root, 0);
    expect(out).toHaveLength(1);
    expect(out[0]!.seq).toBe(1);
  });

  it('载荷缺席 = 无 payload 键；非 object payload 不投影', () => {
    appendSystemEvent(root, 'host-boot');
    const [ev] = readSystemEventsSince(root, 0);
    expect(ev!.payload).toBeUndefined();
  });
});

describe('作用域（per-agent vs 全局）', () => {
  it('agentId 落盘往返；filterEventsFor 只保留全局 + 本 Agent 事件', () => {
    appendSystemEvent(root, 'host-boot', { pid: 1 }); // 全局
    appendSystemEvent(root, 'shell-start', {}, 'alice'); // per-agent
    appendSystemEvent(root, 'shell-start', {}, 'bob'); // per-agent（他方）
    const all = readSystemEventsSince(root, 0);
    expect(all.map((e) => e.agentId)).toEqual([undefined, 'alice', 'bob']);
    expect(filterEventsFor(all, 'alice').map((e) => e.seq)).toEqual([1, 2]);
    expect(filterEventsFor(all, 'bob').map((e) => e.seq)).toEqual([1, 3]);
    expect(filterEventsFor(all).map((e) => e.seq)).toEqual([1, 2, 3]); // 无 viewer = 不过滤
  });

  it('读旧写新兼容窗：存量行 payload.agentId 提升为归属位（同样按 per-agent 过滤）', () => {
    const file = systemEventsFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // cr-1182 修补前的存量形态：agentId 在 payload 里
    fs.writeFileSync(file, [
      JSON.stringify({ seq: 1, ts: 1000, kind: 'host-boot', payload: { pid: 1 } }),
      JSON.stringify({ seq: 2, ts: 2000, kind: 'shell-start', payload: { agentId: 'alice' } }),
      JSON.stringify({ seq: 3, ts: 3000, kind: 'shell-start', payload: { agentId: 'bob' } }),
    ].join('\n') + '\n', 'utf-8');
    const all = readSystemEventsSince(root, 0);
    expect(all.map((e) => e.agentId)).toEqual([undefined, 'alice', 'bob']);
    expect(filterEventsFor(all, 'alice').map((e) => e.seq)).toEqual([1, 2]);
    // 旁观者只看到全局 host-boot，看不到任何人的壳重启
    expect(filterEventsFor(all, 'carol').map((e) => e.seq)).toEqual([1]);
    expect(renderSystemEvents(all, 'carol')).not.toContain('壳重启');
  });

  it('renderSystemEvents(viewer)：他方 per-agent 事件不渲染；全滤空 = undefined', () => {
    appendSystemEvent(root, 'shell-start', { pid: 9 }, 'bob');
    expect(renderSystemEvents(readSystemEventsSince(root, 0), 'alice')).toBeUndefined();
    const t = renderSystemEvents(readSystemEventsSince(root, 0), 'bob')!;
    expect(t).toContain('你的 Agent 壳重启');
    expect(t).not.toContain('bob');
  });
});

describe('渲染', () => {
  it('renderSystemEvents：空 = undefined；多条 = 列表句', () => {
    expect(renderSystemEvents([])).toBeUndefined();
    appendSystemEvent(root, 'shell-start', { pid: 42 }, 'nana');
    const text = renderSystemEvents(readSystemEventsSince(root, 0))!;
    expect(text).toContain('[系统状态]');
    expect(text).toContain('你的 Agent 壳重启');
  });

  it('未知 kind 容错渲染（开放词汇）', () => {
    appendSystemEvent(root, 'plugin-installed', { name: 'x' });
    const text = renderSystemEvents(readSystemEventsSince(root, 0))!;
    expect(text).toContain('plugin-installed');
  });
});

describe('折叠渲染（cr-1648 / cr-1756）：同 kind ≥ 2 → 一行（逐条载荷独立的 kind 除外）', () => {
  // 直写 jsonl：appendSystemEvent 取 Date.now()，同毫秒多条分不出首末——固定 ts 才能断言跨度
  const writeEvents = (rows: Array<Record<string, unknown>>): void => {
    const file = systemEventsFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
  };
  const at = (hour: number, minute: number, day = 8): number => new Date(2026, 11, day, hour, minute).getTime();
  const render = (viewer?: string): string => renderSystemEvents(readSystemEventsSince(root, 0), viewer)!;

  it('同 kind 多条折叠：首–末时刻 ×N + 末代载荷；中间代 pid / 旧指纹不出现', () => {
    writeEvents([
      { seq: 1, ts: at(21, 0), kind: 'host-boot', payload: { pid: 1, rowsetFp: 'fp-a' } },
      { seq: 2, ts: at(21, 5), kind: 'shell-start', payload: { pid: 10 } },
      { seq: 3, ts: at(21, 30), kind: 'shell-start', payload: { pid: 11 } },
      { seq: 4, ts: at(22, 0), kind: 'host-boot', payload: { pid: 2, rowsetFp: 'fp-b' } },
      { seq: 5, ts: at(22, 10), kind: 'shell-start', payload: { pid: 12 } },
    ]);
    expect(render().split('\n')).toEqual([
      '[系统状态] 自你上次活跃后系统发生如下变化：',
      '- 21:00–22:00 宿主重启完成 ×2（当前代 pid 2，行集指纹 fp-b）',
      '- 21:05–22:10 你的 Agent 壳重启 ×3（进程内会话状态已重置；当前代 pid 12）',
    ]);
  });

  it('单条不折叠：文案与既有逐条形态一致', () => {
    writeEvents([{ seq: 1, ts: at(9, 0), kind: 'host-boot', payload: { pid: 7, rowsetFp: 'fp' } }]);
    expect(render()).toBe('[系统状态] 自你上次活跃后系统发生如下变化：\n- 09:00 宿主重启完成（新代 pid 7，行集指纹 fp）');
  });

  it('逐条载荷独立的 kind（rowset-changed）不折叠；其余 kind（含生态扩展）折叠行落在首现位置、相对次序不动', () => {
    writeEvents([
      { seq: 1, ts: at(9, 0), kind: 'rowset-changed', payload: { summary: '新增行 a' } },
      { seq: 2, ts: at(9, 1), kind: 'host-boot', payload: { pid: 1 } },
      { seq: 3, ts: at(9, 2), kind: 'plugin-installed', payload: { name: 'x' } },
      { seq: 4, ts: at(9, 3), kind: 'host-boot', payload: { pid: 2 } },
      { seq: 5, ts: at(9, 4), kind: 'rowset-changed', payload: { summary: '移除行 a' } },
      { seq: 6, ts: at(9, 5), kind: 'plugin-installed', payload: { name: 'y' } },
    ]);
    expect(render().split('\n').slice(1)).toEqual([
      '- 09:00 行集变化：新增行 a',
      '- 09:01–09:03 宿主重启完成 ×2（当前代 pid 2）',
      '- 09:02–09:05 [系统事件] plugin-installed ×2',
      '- 09:04 行集变化：移除行 a',
    ]);
  });

  // cr-1756：宿主每次启动异步自检（cr-1459）各写一条 timer-health——与 host-boot
  // 成对出现、跨多次重启同 kind 不相邻；此前走默认分支逐条列出，×N 行只剩时刻差异
  it('cr-1756：每次宿主启动一条 timer-health → 与重启行并列折叠成一行 ×N', () => {
    writeEvents([
      { seq: 1, ts: at(12, 41, 13), kind: 'shell-start', payload: { pid: 1 } },
      { seq: 2, ts: at(16, 1, 14), kind: 'host-boot', payload: { pid: 10, rowsetFp: 'fp' } },
      { seq: 3, ts: at(16, 5, 14), kind: 'timer-health', payload: { issues: 2, windowHours: 6, summary: [], hint: 'x' } },
      { seq: 4, ts: at(17, 10, 15), kind: 'shell-start', payload: { pid: 2 } },
      { seq: 5, ts: at(8, 50, 15), kind: 'host-boot', payload: { pid: 11, rowsetFp: 'fp' } },
      { seq: 6, ts: at(8, 51, 15), kind: 'timer-health', payload: { issues: 2, windowHours: 6, summary: [], hint: 'x' } },
      { seq: 7, ts: at(8, 53, 15), kind: 'host-boot', payload: { pid: 12, rowsetFp: 'fp' } },
      { seq: 8, ts: at(8, 54, 15), kind: 'timer-health', payload: { issues: 2, windowHours: 6, summary: [], hint: 'x' } },
    ]);
    expect(render().split('\n').slice(1)).toEqual([
      '- 12-13 12:41–12-15 17:10 你的 Agent 壳重启 ×2（进程内会话状态已重置；当前代 pid 2）',
      '- 12-14 16:01–12-15 08:53 宿主重启完成 ×3（当前代 pid 12，行集指纹 fp）',
      '- 12-14 16:05–12-15 08:54 [系统事件] timer-health ×3',
    ]);
  });

  it('跨天：两端带 MM-DD 日期', () => {
    writeEvents([
      { seq: 1, ts: at(23, 50, 7), kind: 'shell-start', payload: { pid: 1 } },
      { seq: 2, ts: at(0, 10, 8), kind: 'shell-start', payload: { pid: 2 } },
    ]);
    expect(render()).toBe('[系统状态] 自你上次活跃后系统发生如下变化：\n- 12-07 23:50–12-08 00:10 你的 Agent 壳重启 ×2（进程内会话状态已重置；当前代 pid 2）');
  });

  it('折叠形态下 pid 缺席（存量行）不渲染 pid 段', () => {
    writeEvents([
      { seq: 1, ts: at(9, 0), kind: 'shell-start' },
      { seq: 2, ts: at(9, 5), kind: 'shell-start' },
    ]);
    expect(render()).toContain('- 09:00–09:05 你的 Agent 壳重启 ×2（进程内会话状态已重置）');
  });

  it('作用域过滤先于折叠：他方壳重启不计入本 Agent 的条数', () => {
    writeEvents([
      { seq: 1, ts: at(9, 0), kind: 'shell-start', agentId: 'bob', payload: { pid: 1 } },
      { seq: 2, ts: at(9, 5), kind: 'shell-start', agentId: 'alice', payload: { pid: 2 } },
      { seq: 3, ts: at(9, 6), kind: 'shell-start', agentId: 'bob', payload: { pid: 3 } },
    ]);
    expect(render('alice')).toBe('[系统状态] 自你上次活跃后系统发生如下变化：\n- 09:05 你的 Agent 壳重启（新代 pid 2，进程内会话状态已重置）');
    expect(render('bob')).toContain('- 09:00–09:06 你的 Agent 壳重启 ×2（进程内会话状态已重置；当前代 pid 3）');
  });
});

describe('水位与指纹', () => {
  it('maxSeqOfEvents：空 = 0；非空 = 尾 seq', () => {
    expect(maxSeqOfEvents([])).toBe(0);
    appendSystemEvent(root, 'a');
    appendSystemEvent(root, 'b');
    expect(maxSeqOfEvents(readSystemEventsSince(root, 0))).toBe(2);
  });

  it('lastHostBootRowsetFp：取最后一条 host-boot 的指纹；缺席 = undefined', () => {
    expect(lastHostBootRowsetFp(root)).toBeUndefined();
    appendSystemEvent(root, 'host-boot', { pid: 1, rowsetFp: 'aaa' });
    appendSystemEvent(root, 'shell-start', { agentId: 'a' });
    expect(lastHostBootRowsetFp(root)).toBe('aaa');
  });

  it('rowsetFingerprintOf：序无关同集同指纹', () => {
    expect(rowsetFingerprintOf(['b', 'a'])).toBe(rowsetFingerprintOf(['a', 'b']));
    expect(rowsetFingerprintOf(['a', 'b'])).not.toBe(rowsetFingerprintOf(['a', 'c']));
  });

  it('rowsetDiffSummary：增删摘要；同集 = undefined', () => {
    expect(rowsetDiffSummary(['a'], ['a'])).toBeUndefined();
    expect(rowsetDiffSummary(['a', 'b'], ['b', 'c'])).toBe('新增行 c；移除行 a');
  });
});

// cr-1984：alert kind——ac-alerts 枢轴写；summary 由枢轴渲染（词汇单源在枢轴），本库
// 只拼前缀与路由注；逐条保留（每条告警类 / 主体 / 累计各异，折叠丢信息）。
describe('alert kind（cr-1984）', () => {
  it('渲染：summary 直出 + 路由注；summary 缺席回落 alertKind · subject', () => {
    appendSystemEvent(root, 'alert', { alertId: 'al-1', alertKind: 'quota', subject: 'glm', route: 'notify-only', count: 2, summary: '额度耗尽 · glm（累计 2 次）：LLM HTTP 402' });
    appendSystemEvent(root, 'alert', { alertId: 'al-2', alertKind: 'shell-crash', subject: 'a1', route: 'judge' }, 'a1');
    const all = readSystemEventsSince(root, 0);
    const text = renderSystemEvents(all)!;
    expect(text).toContain('系统告警：额度耗尽 · glm（累计 2 次）：LLM HTTP 402（仅记账、未投判定——自行处置：换连接 / 模型或等额度重置，不要原样重试）');
    expect(text).toContain('系统告警：shell-crash · a1（已投判定会话——处置归判定 Agent，不要重复告警）');
    expect(text).not.toContain('×2'); // 两条 alert 不折叠
  });
  it('作用域：带 agentId 的告警只对该 Agent 可见；无 agentId（额度类）全员可见', () => {
    appendSystemEvent(root, 'alert', { alertKind: 'quota', subject: 'glm', summary: '额度耗尽 · glm' });
    appendSystemEvent(root, 'alert', { alertKind: 'run-error', subject: 'a1', summary: 'run 异常中止 · a1' }, 'a1');
    const all = readSystemEventsSince(root, 0);
    expect(renderSystemEvents(all, 'bob')).not.toContain('run 异常中止');
    expect(renderSystemEvents(all, 'bob')).toContain('额度耗尽');
    expect(renderSystemEvents(all, 'a1')).toContain('run 异常中止');
  });
});
