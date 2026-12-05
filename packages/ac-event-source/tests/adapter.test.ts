// ============================================================
// adapter.test.ts —— 事件源适配器轮询编排（cr-1607 B7）
//
// 必证（§六 B7）：拉取 → 逐事件投递 → 游标落盘；重启从游标续拉、不重拉已投递
// 事件；首启只落水位；失败退避不拖垮启动；单条坏事件不拖垮整批；出向显式失败。
// 时间用真定时器 + 小周期（20ms），waitFor 收敛断言。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { BackoffCalculator } from 'ac-inbound-core';
import type { ChannelStartOptions, InboundMessage } from 'ac-inbound-core';
import { createEventSourceAdapter } from '../src/adapter.ts';
import { createFileCursorStore, createMemoryCursorStore } from '../src/cursor.ts';
import type { CursorStore, EventBatch, EventSourceProvider, SourceEvent } from '../src/types.ts';

const ROOT = path.join('sandbox', 'test-event-source-adapter-' + process.pid);
const CURSOR_FILE = path.join(ROOT, 'meta', 'inbound-eventsource-cursors.json');
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs = 3_000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error('waitFor 超时');
    await sleep(5);
  }
}

const EV = (id: string, at = Date.now(), over: Partial<SourceEvent> = {}): SourceEvent => ({
  id, at, kind: 'ci.run.failure', title: 'CI「build」失败 · main', ...over,
});

/** 可编排的 provider：按队列交出批次 / 抛错；记录每次收到的游标 */
class FakeProvider implements EventSourceProvider {
  readonly id = 'fake:feed';
  readonly polls: Array<string | null> = [];
  private readonly queue: Array<EventBatch | Error> = [];

  respond(...items: Array<EventBatch | Error>): void {
    this.queue.push(...items);
  }

  async poll(cursor: string | null): Promise<EventBatch> {
    this.polls.push(cursor);
    const next = this.queue.shift();
    if (next === undefined) return { events: [], cursor: cursor ?? '' };
    if (next instanceof Error) throw next;
    return next;
  }
}

interface Capture {
  msgs: InboundMessage[];
  logs: string[];
  fatals: Array<{ code: number; reason: string }>;
  opts: ChannelStartOptions;
}

function start(adapter: ReturnType<typeof createEventSourceAdapter>): Capture {
  const cap: Capture = {
    msgs: [],
    logs: [],
    fatals: [],
    opts: {
      onMessage: (m) => cap.msgs.push(m),
      onFatal: (code, reason) => cap.fatals.push({ code, reason }),
      log: (line) => cap.logs.push(line),
    },
  };
  void adapter.start(cap.opts);
  return cap;
}

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('拉取 → 投递 → 游标推进', () => {
  it('逐事件投递（保持 provider 顺序）、游标写穿存储、下一轮从游标续拉', async () => {
    const provider = new FakeProvider();
    const store = createMemoryCursorStore();
    provider.respond({ events: [EV('e-1', 1), EV('e-2', 2)], cursor: 'c-1' });
    const adapter = createEventSourceAdapter({
      provider, cursorStore: store, sourceId: 'git', intervalMs: 20, bootstrap: 'emit',
    });
    try {
      const cap = start(adapter);
      await waitFor(() => cap.msgs.length === 2);
      expect(cap.msgs.map((m) => m.msgId)).toEqual(['e-1', 'e-2']);
      expect(cap.msgs[0]).toMatchObject({ channel: 'git', from: { id: 'git' }, author: 'bot' });
      expect(store.get(provider.id)).toBe('c-1');
      await waitFor(() => provider.polls.length >= 2);
      expect(provider.polls[0]).toBeNull(); // 首启无游标
      expect(provider.polls[1]).toBe('c-1'); // 第二轮接着拉
    } finally {
      adapter.stop();
    }
  });

  it('首启默认只落水位（不回放历史事件）；之后的新事件照常投递', async () => {
    const provider = new FakeProvider();
    const store = createMemoryCursorStore();
    provider.respond({ events: [EV('h-1', 1), EV('h-2', 2)], cursor: 'h-cursor' });
    const adapter = createEventSourceAdapter({ provider, cursorStore: store, sourceId: 'git', intervalMs: 20 });
    try {
      const cap = start(adapter);
      await waitFor(() => store.get(provider.id) === 'h-cursor');
      expect(cap.msgs).toEqual([]); // 历史事件不进判定
      expect(cap.logs.some((l) => l.includes('首启') && l.includes('不回放'))).toBe(true);
      provider.respond({ events: [EV('n-1', 3)], cursor: 'n-cursor' });
      await waitFor(() => cap.msgs.length === 1);
      expect(cap.msgs[0].msgId).toBe('n-1');
    } finally {
      adapter.stop();
    }
  });

  it('bootstrap=emit 显式回放首启事件', async () => {
    const provider = new FakeProvider();
    const store = createMemoryCursorStore();
    provider.respond({ events: [EV('h-1', 1)], cursor: 'h-cursor' });
    const adapter = createEventSourceAdapter({
      provider, cursorStore: store, sourceId: 'git', intervalMs: 20, bootstrap: 'emit',
    });
    try {
      const cap = start(adapter);
      await waitFor(() => cap.msgs.length === 1);
      expect(cap.msgs[0].msgId).toBe('h-1');
    } finally {
      adapter.stop();
    }
  });

  it('游标跨重启不丢：新实例从落盘游标续拉，已投递事件不重拉', async () => {
    const providerA = new FakeProvider();
    providerA.respond({ events: [EV('e-1', 1)], cursor: 'c-1' });
    const adapterA = createEventSourceAdapter({
      provider: providerA, cursorStore: createFileCursorStore(CURSOR_FILE), sourceId: 'git', intervalMs: 20, bootstrap: 'emit',
    });
    const capA = start(adapterA);
    await waitFor(() => capA.msgs.length === 1);
    expect(capA.msgs[0].msgId).toBe('e-1');
    await waitFor(() => createFileCursorStore(CURSOR_FILE).get(providerA.id) === 'c-1');
    adapterA.stop();

    // 「重启」：新适配器实例 + 新 provider + 新文件存储实例（不共享任何内存态）
    const providerB = new FakeProvider();
    providerB.respond({ events: [EV('e-2', 2)], cursor: 'c-2' });
    const adapterB = createEventSourceAdapter({
      provider: providerB, cursorStore: createFileCursorStore(CURSOR_FILE), sourceId: 'git', intervalMs: 20,
    });
    try {
      const cap = start(adapterB);
      await waitFor(() => cap.msgs.length === 1);
      expect(providerB.polls[0]).toBe('c-1'); // 断点续拉（不是 null 重头拉）
      expect(cap.msgs.map((m) => m.msgId)).toEqual(['e-2']); // e-1 不重拉
    } finally {
      adapterB.stop();
    }
  });
});

describe('批次编排', () => {
  it('hasMore 立即续拉；maxBatchesPerTick 封顶（余下留到下轮）', async () => {
    const provider = new FakeProvider();
    const store = createMemoryCursorStore();
    provider.respond(
      { events: [EV('e-1', 1)], cursor: 'c-1', hasMore: true },
      { events: [EV('e-2', 2)], cursor: 'c-2', hasMore: true },
      { events: [EV('e-3', 3)], cursor: 'c-3' },
    );
    const adapter = createEventSourceAdapter({
      provider, cursorStore: store, sourceId: 'git', intervalMs: 5_000, maxBatchesPerTick: 2, bootstrap: 'emit',
    });
    try {
      const cap = start(adapter);
      await waitFor(() => store.get(provider.id) === 'c-2');
      expect(cap.msgs.map((m) => m.msgId)).toEqual(['e-1', 'e-2']);
      expect(provider.polls.length).toBe(2); // 第三批留到下一 tick（5s 后）
    } finally {
      adapter.stop();
    }
  });

  it('单条事件映射失败只跳过该条：其余照投、游标照推进', async () => {
    const provider = new FakeProvider();
    const store = createMemoryCursorStore();
    provider.respond({ events: [EV('', 1), EV('ok-1', 2)], cursor: 'c-x' });
    const adapter = createEventSourceAdapter({
      provider, cursorStore: store, sourceId: 'git', intervalMs: 20, bootstrap: 'emit',
    });
    try {
      const cap = start(adapter);
      await waitFor(() => cap.msgs.length === 1);
      expect(cap.msgs[0].msgId).toBe('ok-1');
      expect(cap.logs.some((l) => l.includes('跳过该事件'))).toBe(true);
      expect(store.get(provider.id)).toBe('c-x');
    } finally {
      adapter.stop();
    }
  });
});

describe('失败与降级', () => {
  it('provider 抛错 = 运行期退避（start 不抛）：告警后退避重试，恢复后照常投递', async () => {
    const provider = new FakeProvider();
    provider.respond(new Error('502 Bad Gateway'));
    const adapter = createEventSourceAdapter({
      provider, cursorStore: createMemoryCursorStore(), sourceId: 'git', intervalMs: 10, bootstrap: 'emit',
      backoff: new BackoffCalculator({ baseMs: 5, maxMs: 20 }),
    });
    try {
      const cap = start(adapter);
      await waitFor(() => cap.logs.some((l) => l.includes('拉取失败') && l.includes('502')));
      provider.respond({ events: [EV('r-1', 1)], cursor: 'c-r' });
      await waitFor(() => cap.msgs.length === 1);
      expect(cap.msgs[0].msgId).toBe('r-1');
      expect(cap.fatals).toEqual([]);
    } finally {
      adapter.stop();
    }
  });

  it('连败熔断 → onFatal 告警（不静默）', async () => {
    const provider = new FakeProvider();
    provider.respond(new Error('boom'), new Error('boom'));
    const adapter = createEventSourceAdapter({
      provider, cursorStore: createMemoryCursorStore(), sourceId: 'git', intervalMs: 10,
      backoff: new BackoffCalculator({ baseMs: 1, maxMs: 1, fatalThreshold: 2, fatalBackoffMs: 50 }),
    });
    try {
      const cap = start(adapter);
      await waitFor(() => cap.fatals.length === 1);
      expect(cap.fatals[0].reason).toContain('连续拉取失败');
    } finally {
      adapter.stop();
    }
  });

  it('游标读取失败按首启处理（最坏重拉，行侧幂等吸收）；落盘失败只告警', async () => {
    const throwingRead: CursorStore = {
      get() { throw new Error('EACCES'); },
      set() { /* noop */ },
    };
    const provider = new FakeProvider();
    provider.respond({ events: [EV('e-1', 1)], cursor: 'c-1' });
    const adapter = createEventSourceAdapter({
      provider, cursorStore: throwingRead, sourceId: 'git', intervalMs: 20, bootstrap: 'emit',
    });
    try {
      const cap = start(adapter);
      await waitFor(() => cap.msgs.length === 1);
      expect(cap.logs.some((l) => l.includes('游标读取失败'))).toBe(true);
      expect(provider.polls[0]).toBeNull();
    } finally {
      adapter.stop();
    }

    const throwingWrite: CursorStore = {
      get() { return undefined; },
      set() { throw new Error('ENOSPC'); },
    };
    const provider2 = new FakeProvider();
    provider2.respond({ events: [EV('e-2', 2)], cursor: 'c-2' });
    const adapter2 = createEventSourceAdapter({
      provider: provider2, cursorStore: throwingWrite, sourceId: 'git', intervalMs: 20, bootstrap: 'emit',
    });
    try {
      const cap2 = start(adapter2);
      await waitFor(() => cap2.msgs.length === 1);
      expect(cap2.logs.some((l) => l.includes('游标落盘失败'))).toBe(true);
    } finally {
      adapter2.stop();
    }
  });
});

describe('契约面', () => {
  it('出向显式失败（事件源只入站，不做假成功）', async () => {
    const adapter = createEventSourceAdapter({
      provider: new FakeProvider(), cursorStore: createMemoryCursorStore(), sourceId: 'git',
    });
    const res = await adapter.send({ id: 'git' }, '你好');
    expect(res.ok).toBe(false);
    expect(res.error).toContain('只入站');
  });

  it('stop 后不再拉取；构造期缺 provider / cursorStore / sourceId fail-loud', async () => {
    const provider = new FakeProvider();
    const adapter = createEventSourceAdapter({
      provider, cursorStore: createMemoryCursorStore(), sourceId: 'git', intervalMs: 10,
    });
    start(adapter);
    await waitFor(() => provider.polls.length >= 2);
    adapter.stop();
    const seen = provider.polls.length;
    await sleep(80);
    expect(provider.polls.length).toBe(seen);

    const base = { provider, cursorStore: createMemoryCursorStore(), sourceId: 'git' };
    expect(() => createEventSourceAdapter({ ...base, provider: undefined as never })).toThrow(/provider/);
    expect(() => createEventSourceAdapter({ ...base, cursorStore: undefined as never })).toThrow(/cursorStore/);
    expect(() => createEventSourceAdapter({ ...base, sourceId: '' })).toThrow(/sourceId/);
  });
});
