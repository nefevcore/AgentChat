// ============================================================
// ac-client-ui-conversation/tests/fileEdits.test.ts —— 文件编辑
// 面板纯函数层验收
//
// cr-1822 范式重构后本层只剩：extractFileEdits（消息流 → 事件，清单
// 补全）/ sessionFilesOf（会话文件清单）/ buildVersions（版本链 → 节点）
// / groupVersions（连续段）/ sessionDeltaOf（本会话净变更）/
// timelineTruncation（GC 截断标注）。原重放族用例随实现一并退役。
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  extractFileEdits, sessionFilesOf, fileBaseName, buildVersions, groupVersions, sessionDeltaOf, timelineTruncation, fingerprint, sessionTitlesOf, textLines,
  type VersionEntryLike,
} from '../client/fileEdits.ts';
import type { ChatMessage } from '../client/types.ts';

/** 构造 assistant 消息（历史形态：toolCalls[].arguments JSON 字符串 + result 对象） */
function histMsg(id: string, calls: Array<{ id: string; name: string; args: Record<string, unknown>; result: unknown }>, ts = 1000): ChatMessage {
  return {
    id, role: 'agent', content: '', timestamp: ts,
    toolCalls: calls.map((c) => ({ id: c.id, name: c.name, arguments: JSON.stringify(c.args), result: c.result })) as never,
  };
}

/** 构造直播形态（toolCalls[].arguments = 对象；结果在 role:'tool' 消息 content JSON） */
function liveMsg(id: string, calls: Array<{ id: string; name: string; args: Record<string, unknown> }>, ts = 1000): ChatMessage[] {
  const asst: ChatMessage = {
    id, role: 'agent', content: '', timestamp: ts,
    toolCalls: calls.map((c) => ({ id: c.id, name: c.name, arguments: c.args })) as never,
  };
  const tools: ChatMessage[] = calls.map((c) => ({
    id: `tool-${c.id}`, role: 'tool' as const, content: '', timestamp: ts + 1,
    tool_call_id: c.id, toolName: c.name,
  }));
  return [asst, ...tools];
}

/** 直播结果的 onToolEnd 落点改写（tool 消息 content = JSON 字符串） */
function withLiveResult(msgs: ChatMessage[], callId: string, result: Record<string, unknown>): ChatMessage[] {
  return msgs.map((m) =>
    m.role === 'tool' && m.tool_call_id === callId
      ? { ...m, content: JSON.stringify(result) }
      : m,
  );
}

const okWrite = (path: string, content: string) => ({ ok: true, output: { path, message: 'ok' } });
const okEdit = (path: string, added: number, removed: number) => ({ ok: true, output: { path, diff_added: added, diff_removed: removed } });
const fail = (error: string) => ({ ok: false, error });

describe('extractFileEdits —— 消息流 → 编辑事件', () => {
  it('run_code 子调用（subcall 平铺，方向 B）：编辑类子调用天然追踪（参数 + diff 统计齐全）', () => {
    // 直播形态：run_code 步的 toolCalls 混排宿主 + 子调用（feed-core
    // onSubcallEnd 追加；历史形态同构——subcalls 投影注入 steps）
    const msgs: ChatMessage[] = [
      histMsg('m1', [
        { id: 'run-1', name: 'run_code', args: { code: 'return 1;' }, result: { ok: true, output: { value: 1 } } },
        { id: 'run-1#2', name: 'edit', args: { file_path: 'src/a.ts', old_string: 'x', new_string: 'y' }, result: okEdit('src/a.ts', 1, 1) },
      ]),
    ];
    const ev = extractFileEdits(msgs);
    // 宿主 run_code 不是编辑工具——跳过；子调用 edit 是——收录（diff 追踪修复的验收点）
    expect(ev).toHaveLength(1);
    expect(ev[0]).toMatchObject({ tool: 'edit', path: 'src/a.ts', ok: true, added: 1, removed: 1 });
  });

  it('历史形态：arguments JSON 字符串 + result 对象', () => {
    const msgs: ChatMessage[] = [
      histMsg('m1', [{ id: 'c1', name: 'write', args: { file_path: 'a.ts', content: 'hi\n' }, result: okWrite('a.ts', 'hi\n') }]),
    ];
    const ev = extractFileEdits(msgs);
    expect(ev).toHaveLength(1);
    expect(ev[0].path).toBe('a.ts');
    expect(ev[0].action).toBe('overwrite');
    expect(ev[0].ok).toBe(true);
  });

  it('直播形态：arguments 对象 + tool 消息 content JSON 结果', () => {
    let msgs = liveMsg('m1', [{ id: 'c1', name: 'edit', args: { file_path: 'b.ts', old_string: 'x', new_string: 'y' } }]);
    msgs = withLiveResult(msgs, 'c1', okEdit('b.ts', 1, 1));
    const ev = extractFileEdits(msgs);
    expect(ev).toHaveLength(1);
    expect(ev[0].added).toBe(1);
    expect(ev[0].removed).toBe(1);
  });

  it('str_replace_editor 按命令归一：create/str_replace/insert；view 跳过', () => {
    const msgs: ChatMessage[] = [
      histMsg('m1', [
        { id: 'v', name: 'str_replace_editor', args: { command: 'view', path: 'd' }, result: { ok: true } },
        { id: 'c', name: 'str_replace_editor', args: { command: 'create', path: 'n.md', file_text: '# n\n' }, result: { ok: true, output: { diff_added: 2 } } },
        { id: 'r', name: 'str_replace_editor', args: { command: 'str_replace', path: 'n.md', old_str: '# n', new_str: '# N' }, result: okEdit('n.md', 1, 1) },
        { id: 'i', name: 'str_replace_editor', args: { command: 'insert', path: 'n.md', new_str: 'tail', insert_line: 1 }, result: okEdit('n.md', 1, 0) },
      ]),
    ];
    const ev = extractFileEdits(msgs);
    expect(ev.map((e) => e.action)).toEqual(['create', 'replace', 'insert']);
    expect(ev.every((e) => e.path === 'n.md')).toBe(true);
  });

  it('失败调用保留（ok=false），非编辑工具跳过', () => {
    const msgs: ChatMessage[] = [
      histMsg('m1', [
        { id: 'r1', name: 'read', args: { file_path: 'x' }, result: { ok: true } },
        { id: 'e1', name: 'edit', args: { file_path: 'y.ts', old_string: 'a', new_string: 'b' }, result: fail('old_str 未逐字出现') },
      ]),
    ];
    const ev = extractFileEdits(msgs);
    expect(ev).toHaveLength(1);
    expect(ev[0].ok).toBe(false);
  });
});

describe('sessionFilesOf —— 会话文件清单（快照路径 ∪ 事件路径）', () => {
  const ev = (path: string, timestamp: number, ok = true) =>
    ({ callId: `${path}-${timestamp}`, tool: 'edit', action: 'edit' as const, path, ok, agentId: 'a', timestamp });

  it('快照路径胜出（绝对形态）；事件补计数 / 末次时刻；按文件基名字典序（cr-1841——时刻序会让清单随写入重排）', () => {
    const list = sessionFilesOf(
      ['C:\\w\\b.ts', 'C:\\w\\a.ts', 'C:\\w\\z.ts'],
      [ev('C:/w/a.ts', 300), ev('C:/w/b.ts', 500), ev('C:/w/a.ts', 100), ev('src/c.ts', 400)],
    );
    // 快照路径原样胜出（Windows 反斜杠形态）——事件侧正斜杠形态同键合并
    expect(list.map((f) => f.path)).toEqual(['C:\\w\\a.ts', 'C:\\w\\b.ts', 'src/c.ts', 'C:\\w\\z.ts']);
    expect(list[0]).toMatchObject({ edits: 2, lastAt: 300 });
    expect(list[1]).toMatchObject({ edits: 1, lastAt: 500 });
    expect(list[3]).toMatchObject({ edits: 0, lastAt: 0 });
  });

  it('同基名按全路径定序；fileBaseName 取末段（两种分隔符）', () => {
    const list = sessionFilesOf(['C:\\w\\src\\m.ts', 'C:\\w\\lib\\m.ts', 'C:\\w\\B.ts'], []);
    expect(list.map((f) => f.path)).toEqual(['C:\\w\\B.ts', 'C:\\w\\lib\\m.ts', 'C:\\w\\src\\m.ts']);
    expect(list.map((f) => fileBaseName(f.path))).toEqual(['B.ts', 'm.ts', 'm.ts']);
  });

  it('失败事件不计也不入清单；空路径跳过', () => {
    const list = sessionFilesOf([''], [ev('', 1), ev('x.ts', 1, false), ev('y.ts', 2)]);
    expect(list.map((f) => [f.path, f.edits])).toEqual([['y.ts', 1]]);
  });
});

// ── 版本链 → 节点模型（cr-1822）──
/** 链条目构造（默认 = 带归因的写入，blob 在场） */
function entry(over: Partial<VersionEntryLike> & { next: string }): VersionEntryLike {
  return {
    ts: 1000, agent: 'alpha', agentName: '甲', conv: 'alpha~user', tool: 'edit',
    added: 1, removed: 0, blob: true, prev: null, ...over,
  };
}

describe('buildVersions —— 版本链条目 → 节点', () => {
  it('read 锚点：新哈希 = 外部版本节点（写入者置空、发现者进 observedBy）；哈希已在链上 = 纯观察跳过', () => {
    const nodes = buildVersions([
      entry({ next: 'h0', agent: 'beta', agentName: '乙', conv: 'beta~user', tool: 'read', added: null, removed: null }),
      entry({ next: 'h1', prev: 'h0' }),
      entry({ next: 'h1', agent: 'beta', agentName: '乙', conv: 'beta~user', tool: 'read', added: null, removed: null }),
    ], 'alpha~user');
    expect(nodes.map((n) => n.hash)).toEqual(['h0', 'h1']);
    expect(nodes[0]).toMatchObject({ kind: 'external', agent: null, conv: null, tool: null, observedBy: '乙', parent: null, contiguous: true, inCurrentSession: false });
    expect(nodes[1]).toMatchObject({ kind: 'write', agent: 'alpha', conv: 'alpha~user', tool: 'edit', parent: 'h0', contiguous: true, inCurrentSession: true });
    expect(nodes[1].observedBy).toBeUndefined();
  });

  it('agent / tool 归因缺席的条目 = 外部修改（无发现者）；发现者无名时回落 agent id', () => {
    const nodes = buildVersions([
      entry({ next: 'h1', agent: null, agentName: undefined, conv: null, tool: null, added: null, removed: null }),
      entry({ next: 'h2', agent: 'beta', agentName: undefined, conv: 'beta~user', tool: 'read', added: null, removed: null }),
    ], null);
    expect(nodes.map((n) => n.kind)).toEqual(['external', 'external']);
    expect(nodes[0].observedBy).toBeUndefined();
    expect(nodes[1].observedBy).toBe('beta');
    expect(nodes.every((n) => !n.inCurrentSession)).toBe(true);
  });

  it('缺口：条目 prev ≠ 链上前一哈希 = 中间有未归因外部修改（contiguous=false，基准仍是 parent）；首节点恒连续', () => {
    const nodes = buildVersions([
      entry({ next: 'h1', prev: null }),
      entry({ next: 'h2', prev: 'h1' }),
      entry({ next: 'h3', prev: 'hX' }), // IDE 直改后工具写入：写前磁盘哈希 hX 不在链上
    ], 'alpha~user');
    expect(nodes.map((n) => [n.parent, n.contiguous])).toEqual([[null, true], ['h1', true], ['h2', false]]);
  });

  it('本会话标记 = conv 与当前会话键全等；无活跃对话一律不标', () => {
    const nodes = buildVersions([entry({ next: 'h1' }), entry({ next: 'h2', prev: 'h1', conv: 'beta~user' })], 'alpha~user');
    expect(nodes.map((n) => n.inCurrentSession)).toEqual([true, false]);
    expect(buildVersions([entry({ next: 'h1' })], null)[0].inCurrentSession).toBe(false);
  });
});

describe('groupVersions —— 按「写入会话 × 写入者」连续段分组', () => {
  const conv = 'alpha~user';
  const nodes = buildVersions([
    entry({ next: 'h1', conv }),
    entry({ next: 'h2', prev: 'h1', conv }),
    entry({ next: 'h3', prev: 'h2', agent: null, agentName: undefined, conv: null, tool: null, added: null, removed: null }),
    entry({ next: 'h4', prev: 'h3', conv: 'beta~user', agent: 'beta', agentName: '乙' }),
    entry({ next: 'h5', prev: 'h4', conv, agent: 'gamma', agentName: '丙' }),
    entry({ next: 'h6', prev: 'h5', conv, agent: 'gamma', agentName: '丙' }),
  ], conv);
  it('同段合并闭区间；会话或写入者变化即分段；空链 = 空段', () => {
    const groups = groupVersions(nodes);
    expect(groups.map((g) => [g.conv, g.agent, g.kind, g.inCurrentSession, g.first, g.last])).toEqual([
      [conv, 'alpha', 'write', true, 0, 1],
      [null, null, 'external', false, 2, 2],
      ['beta~user', 'beta', 'write', false, 3, 3],
      [conv, 'gamma', 'write', true, 4, 5],
    ]);
    expect(groups[0].agentName).toBe('甲');
    expect(groupVersions([])).toEqual([]);
  });
});

describe('sessionDeltaOf —— 本会话净变更', () => {
  const conv = 'alpha~user';
  it('from = 首个本会话写入的 parent、to = 末个本会话写入；区间内非本会话节点计入 interleaved', () => {
    const nodes = buildVersions([
      entry({ next: 'h1', conv: 'beta~user', agent: 'beta', agentName: '乙' }),
      entry({ next: 'h2', prev: 'h1', conv }),
      entry({ next: 'h3', prev: 'h2', conv: 'beta~user', agent: 'beta', agentName: '乙' }),
      entry({ next: 'h4', prev: 'h3', conv }),
    ], conv);
    expect(sessionDeltaOf(nodes)).toEqual({ writes: [1, 3], from: 'h1', to: 'h4', interleaved: 1 });
  });

  it('本会话新建（首节点即本会话写入）= from null；无本会话写入 = null', () => {
    const created = buildVersions([entry({ next: 'h1', conv }), entry({ next: 'h2', prev: 'h1', conv })], conv);
    expect(sessionDeltaOf(created)).toEqual({ writes: [0, 1], from: null, to: 'h2', interleaved: 0 });
    const foreign = buildVersions([entry({ next: 'h1', conv: 'beta~user' }), entry({ next: 'h2', prev: 'h1', agent: null, agentName: undefined, conv: null, tool: null, added: null, removed: null })], conv);
    expect(sessionDeltaOf(foreign)).toBeNull();
  });
});

describe('fingerprint / sessionTitlesOf —— 行副文指纹 + 会话标题映射（cr-1823）', () => {
  it('指纹 = 内容哈希前 8 位（短哈希不补不长）', () => {
    expect(fingerprint('abcdef0123456789ffff')).toBe('abcdef01');
    expect(fingerprint('abc')).toBe('abc');
  });

  it('会话键 → 标题：空白标题不入表（调用方回落键）；同 id 后者覆盖', () => {
    const m = sessionTitlesOf([{ id: 's1', title: '  重构面板  ' }, { id: 's2', title: '   ' }, { id: 's3' }, { id: 's1', title: '改名' }]);
    expect(m.get('s1')).toBe('改名');
    expect(m.has('s2')).toBe(false);
    expect(m.has('s3')).toBe(false);
    expect(sessionTitlesOf([]).size).toBe(0);
  });
});

describe('timelineTruncation —— GC 截断标注', () => {
  it('链长达 GC 上限 = capped（按落盘条数计，含 read 锚点）；整链临近保留期按链尾起算', () => {
    const limits = { keepPerFile: 3, maxAgeDays: 30 };
    const now = 100 * 86_400_000;
    const fresh = [
      entry({ next: 'h1', ts: now - 86_400_000 }),
      entry({ next: 'h2', ts: now - 1000 }),
    ];
    // 未达上限 + 链尾新鲜 → 无标注
    expect(timelineTruncation(fresh, limits, now)).toEqual({ capped: false, expiresInDays: null });
    // 达上限（3 条，含 read 锚点）→ capped；链尾距今 1 天 → 距到期 30 天，不临近
    const capped = [...fresh, entry({ next: 'h3', ts: now - 86_400_000, tool: 'read' })];
    expect(timelineTruncation(capped, limits, now)).toEqual({ capped: true, expiresInDays: null });
    // 链尾距今 25 天 → 5 天后到期（≤ 7 天 = 临近）；链首更老不影响（GC 无逐条过期）
    const aging = [
      entry({ next: 'h1', ts: now - 60 * 86_400_000 }),
      entry({ next: 'h2', ts: now - 25 * 86_400_000 }),
    ];
    expect(timelineTruncation(aging, limits, now)).toEqual({ capped: false, expiresInDays: 5 });
    // 已过期但 GC 未跑（链尾 40 天前）→ 0 而非负数；空链 = 无标注
    expect(timelineTruncation([entry({ next: 'h9', ts: now - 40 * 86_400_000 })], limits, now).expiresInDays).toBe(0);
    expect(timelineTruncation([], limits, now)).toEqual({ capped: false, expiresInDays: null });
  });
});

describe('textLines —— 全文行数口径（cr-1827：概览徽章与右栏全文同源）', () => {
  it('尾随换行的末位空串不是真实行；无尾换行 / 空串 / 仅换行', () => {
    expect(textLines('a\nb\n')).toEqual(['a', 'b']);
    expect(textLines('a\nb')).toEqual(['a', 'b']);
    expect(textLines('')).toEqual(['']);
    expect(textLines('\n')).toEqual(['']);
  });
});
