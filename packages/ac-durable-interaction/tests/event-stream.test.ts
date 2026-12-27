// ============================================================
// event-stream.test.ts —— P2-b 多轮交互核写口（cr-2119）
//
// · applyPatchJson：add / replace / remove / '-' 追加 / 根替换；非法 op / 路径 / 根删除拒绝
// · update / act 写口：仅 pending、kind 须声明、rev 单调、事件流投影；
//   act 的 actionId 幂等 + expectedRev 乐观并发；reply / close 入流
// · jsonl：落盘 + 重载恢复事件流 / 投影 / rev；存量无事件流记录不补写
// ============================================================
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  MemoryDurableInteractionStore,
  JsonlDurableInteractionStore,
  ReadOnlyJsonlDurableInteractionStore,
} from '../src/store.ts';
import { applyPatchJson, DurableInteractionPatchError } from '../src/types.ts';

const base = () => ({
  key: 'k1', kind: 'panel', owner: 'a1',
  payload: { title: '部署', steps: ['拉代码'], meta: { env: 'test' } } as any,
  writes: ['update', 'act'] as Array<'update' | 'act'>,
});

describe('applyPatchJson', () => {
  it('add / replace / remove / 追加 / 根替换：产出新值，入参不动', () => {
    const src: any = { a: { b: 1 }, list: [1, 2] };
    const out: any = applyPatchJson(src, [
      { op: 'replace', path: '/a/b', value: 9 },
      { op: 'add', path: '/a/c', value: 'x' },
      { op: 'add', path: '/list/-', value: 3 },
      { op: 'remove', path: '/list/0' },
    ]);
    expect(out).toEqual({ a: { b: 9, c: 'x' }, list: [2, 3] });
    expect(src).toEqual({ a: { b: 1 }, list: [1, 2] });
    expect(applyPatchJson({ x: 1 } as any, [{ op: 'replace', path: '', value: { y: 2 } as any }])).toEqual({ y: 2 });
  });

  it('非法 op / 路径不存在 / 根删除 / path 非字符串 → 抛 PatchError', () => {
    expect(() => applyPatchJson({ a: 1 } as any, [{ op: 'copy' as any, path: '/a' }])).toThrow(DurableInteractionPatchError);
    expect(() => applyPatchJson({ a: 1 } as any, [{ op: 'replace', path: '/x/y', value: 1 }])).toThrow(/not found/);
    expect(() => applyPatchJson({ a: 1 } as any, [{ op: 'remove', path: '/x' }])).toThrow(/not found/);
    expect(() => applyPatchJson({ a: 1 } as any, [{ op: 'remove', path: '' }])).toThrow(/root/);
    expect(() => applyPatchJson({ a: 1 } as any, [{ op: 'remove', path: '' }])).toThrow(DurableInteractionPatchError);
    expect(() => applyPatchJson({ a: 1 } as any, [{ op: 'add', path: 5 as any, value: 1 }])).toThrow(/path must be a string/);
  });
});

describe('update / act 写口（memory）', () => {
  it('事件流：open(1) → update(2) → act(3) → reply(4) → close(5)；投影 = 补丁后的 payload', () => {
    const store = new MemoryDurableInteractionStore();
    const r = store.open({ ...base(), id: 'p1' });
    expect(r.rev).toBe(1);
    expect(r.events?.map((e) => e.type)).toEqual(['open']);
    expect(r.writes).toEqual(['update', 'act']);

    const u = store.update('p1', [
      { op: 'add', path: '/steps/-', value: '跑测试' },
      { op: 'replace', path: '/meta/env', value: 'prod' },
    ]);
    expect(u.status).toBe('ok');
    expect(u.rev).toBe(2);
    const after = store.get('p1')!;
    expect(after.payload).toEqual({ title: '部署', steps: ['拉代码', '跑测试'], meta: { env: 'prod' } });
    expect(after.state).toBe('pending');
    expect(after.events?.map((e) => [e.type, e.rev])).toEqual([['open', 1], ['update', 2]]);

    const a = store.act('p1', { action: 'pause', actionId: 'act-1' });
    expect(a.status).toBe('ok');
    expect(a.rev).toBe(3);
    expect(store.get('p1')!.state).toBe('pending'); // act 不改 state
    expect(store.get('p1')!.events?.at(-1)).toMatchObject({ type: 'act', rev: 3, action: 'pause', actionId: 'act-1' });

    const rep = store.reply('p1', { ok: true });
    expect(rep.status).toBe('ok');
    expect(rep.interaction?.rev).toBe(4);
    expect(rep.interaction?.events?.at(-1)).toMatchObject({ type: 'reply', rev: 4, answer: { ok: true } });

    expect(store.close('p1', 'consumed')).toBe(true);
    expect(store.get('p1')!.events?.at(-1)).toMatchObject({ type: 'close', rev: 5, reason: 'consumed' });
  });

  it('幂等与门控：actId 重放 duplicate；expectedRev 落后 stale；未声明写口 forbidden；终态后 closed/answered', () => {
    const store = new MemoryDurableInteractionStore();
    store.open({ ...base(), id: 'p2' });
    store.act('p2', { action: 'pause', actionId: 'x1' });
    expect(store.act('p2', { action: 'pause', actionId: 'x1' }).status).toBe('duplicate');
    expect(store.act('p2', { action: 'go', expectedRev: 1 }).status).toBe('stale'); // 当前 rev=2
    expect(store.act('p2', { action: 'go', expectedRev: 2 }).status).toBe('ok');
    // 未声明写口的 kind（ask 形态）
    store.open({ key: 'k1', kind: 'ask_questions', payload: {} as any, id: 'q1' });
    expect(store.update('q1', [{ op: 'add', path: '/a', value: 1 }]).status).toBe('forbidden');
    expect(store.act('q1', { action: 'x' }).status).toBe('forbidden');
    expect(store.update('nope', []).status).toBe('not-found');
    // 终态门控
    store.reply('p2', { done: true });
    expect(store.update('p2', [{ op: 'add', path: '/a', value: 1 }]).status).toBe('answered');
    expect(store.act('p2', { action: 'late' }).status).toBe('answered');
    store.close('p2', 'consumed');
    expect(store.update('p2', [{ op: 'add', path: '/a', value: 1 }]).status).toBe('closed');
  });

  it('补丁不可应用 → 抛 PatchError，投影与事件流不变', () => {
    const store = new MemoryDurableInteractionStore();
    store.open({ ...base(), id: 'p3' });
    expect(() => store.update('p3', [{ op: 'replace', path: '/nope/x', value: 1 }])).toThrow(DurableInteractionPatchError);
    const r = store.get('p1' === 'p1' ? 'p3' : 'p3')!;
    expect(r.rev).toBe(1);
    expect(r.events).toHaveLength(1);
  });
});

describe('jsonl 持久化与恢复', () => {
  it('update / act / reply 全部落盘；重载恢复事件流、投影与 rev；只读盘读形态同见', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'di-ev-'));
    const file = path.join(dir, 'interactions.jsonl');
    const store = new JsonlDurableInteractionStore(file, { fsync: false });
    store.open({ ...base(), id: 'j1' });
    store.update('j1', [{ op: 'add', path: '/steps/-', value: '部署' }]);
    store.act('j1', { action: 'pause', actionId: 'a1' });
    store.close('j1', 'aborted');
    store.dispose();

    const reloaded = new JsonlDurableInteractionStore(file, { fsync: false });
    const r = reloaded.get('j1')!;
    expect(r.state).toBe('closed');
    expect(r.rev).toBe(4);
    expect(r.events?.map((e) => [e.type, e.rev])).toEqual([['open', 1], ['update', 2], ['act', 3], ['close', 4]]);
    expect((r.payload as any).steps).toEqual(['拉代码', '部署']);
    // 重放 act 幂等键跨重启仍判重（closed 先于幂等判定——终态门控优先）
    expect(reloaded.act('j1', { action: 'pause', actionId: 'a1' }).status).toBe('closed');

    const ro = new ReadOnlyJsonlDurableInteractionStore(file);
    expect(ro.list()[0]!.events).toHaveLength(4);
    reloaded.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('存量无事件流记录（旧行）：reply / close 不补写事件，语义不变', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'di-legacy-'));
    const file = path.join(dir, 'interactions.jsonl');
    fs.writeFileSync(file, JSON.stringify({ id: 'old1', key: 'k', kind: 'ask_questions', payload: { q: 'q' }, state: 'pending', createdAt: 1, updatedAt: 1 }) + '\n');
    const store = new JsonlDurableInteractionStore(file, { fsync: false });
    const rep = store.reply('old1', 'A');
    expect(rep.status).toBe('ok');
    expect(rep.interaction?.events).toBeUndefined();
    expect(rep.interaction?.rev).toBeUndefined();
    store.close('old1', 'consumed');
    expect(store.get('old1')!.events).toBeUndefined();
    store.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
