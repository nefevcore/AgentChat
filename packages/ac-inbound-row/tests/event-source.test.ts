// ============================================================
// event-source.test.ts —— 事件源适配器 × inbound 行（cr-1607 B7 验收）
//
// 必证（superagent-tickets-plan §六 B7）：
//   · CI 事件进判定（起判定 run——人作者事件过强度 Gate 照常判定）
//   · 作者类型 bot → observed（只登记、不起判定 run）
//   · 游标跨重启不丢（拉过的事件不重拉）
//   · 适配器纯库挂载：只经 InboundRowOptions.adapterFactories 注入，inbound 行本体零改动
//
// 用**真的** ac-event-source 适配器 + 真的 InboundService；provider 是离线假
// 事件流（按游标返回新事件），不起真网；数据根恒 sandbox/（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Context } from '@agentchat/cordis';
import { ConfigService } from 'ac-config';
import { writeAgentConfig } from 'ac-agents-core';
import type { ChannelAdapter } from 'ac-inbound-core';
import type { Ticket as TicketShape } from 'ac-ticket-core';
import {
  createEventSourceAdapter,
  createFileCursorStore,
  type EventBatch,
  type EventSourceProvider,
  type SourceEvent,
} from 'ac-event-source';
import { InboundService, type PostOfficeLike } from '../src/service.ts';

const ROOT = path.join('sandbox', 'test-event-source-row-' + process.pid);
const CATALOG = fileURLToPath(new URL('../../../apps/catalog/row-catalog.json', import.meta.url));
const CURSOR_FILE = path.join(ROOT, 'meta', 'inbound-eventsource-cursors.json');
const TICKETS_FILE = path.join(ROOT, 'meta', 'inbound-tickets.json');
const BUFFER_FILE = path.join(ROOT, 'meta', 'inbound-buffer.json');
const RECEPTION_ROWS = { include: ['host-face-client'] };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs = 3_000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeoutMs) throw new Error('waitFor 超时');
    await sleep(5);
  }
}

/** 离线事件流：游标 = { at }（只回 at 之后的事件——与真 provider 同语义） */
class FakeFeed implements EventSourceProvider {
  readonly id = 'git-feed';
  events: SourceEvent[] = [];
  readonly polls: Array<string | null> = [];

  async poll(cursor: string | null): Promise<EventBatch> {
    this.polls.push(cursor);
    let at = 0;
    if (cursor !== null && cursor !== '') {
      try { at = Number((JSON.parse(cursor) as { at?: number }).at) || 0; } catch { at = 0; }
    }
    const fresh = this.events
      .filter((e) => e.at > at)
      .sort((a, b) => a.at - b.at);
    const maxAt = this.events.reduce((m, e) => Math.max(m, e.at), at);
    return { events: fresh, cursor: JSON.stringify({ at: maxAt }) };
  }
}

/** 人作者 CI 失败（过强度 Gate 照常判定）；带 PR 线程键 */
const HUMAN_EVENT: SourceEvent = {
  id: 'gh-run-900-1-completed-failure',
  at: 1_700_000_000_000,
  kind: 'ci.run.failure',
  title: 'CI「build」失败 · main',
  text: '触发 push · run #900 · 作者 alice',
  actor: { id: 'alice', type: 'human' },
  thread: 'pr-12',
  url: 'https://github.com/o/r/actions/runs/900',
};

/** 机器作者 CI 成功（inferred → observed，不起判定 run） */
const BOT_EVENT: SourceEvent = {
  id: 'gh-run-901-1-completed-success',
  at: 1_700_000_060_000,
  kind: 'ci.run.success',
  title: 'CI「release」成功 · main',
  text: '触发 push · run #901 · 作者 dependabot[bot]',
  actor: { id: 'dependabot[bot]', type: 'bot' },
  url: 'https://github.com/o/r/actions/runs/901',
};

const CHANNEL = {
  id: 'git',
  adapter: 'event-source',
  // 事件源无用户身份：白名单 = 事件源身份（fail-closed，空 = 全拒）
  allowFrom: ['git'],
  receptionTimeoutMs: 60_000,
  pendingTimeoutMs: 600_000,
  maxReplyChars: 100,
  digestMode: 'off',
  route: { allowedTargets: '*', templates: {} },
  // 合并窗口 200ms：走既有「缓冲 → 投递成功 → 出盘」路径（mergeWindowMs=0 的
  // 直投分支不出盘，会把条目留在缓冲盘上，第二段「重启」用例会被 recoverBuffers
  // 当成崩溃恢复重投——那不是游标语义，是既有缓冲形态的干扰）
  mergeWindowMs: 200,
};

class FakePostOffice implements PostOfficeLike {
  readonly dispatched: Array<Record<string, unknown>> = [];
  async dispatch(envelope: unknown): Promise<unknown> {
    this.dispatched.push(envelope as Record<string, unknown>);
    return [];
  }
}

interface Harness {
  ctx: Context;
  svc: InboundService;
  feed: FakeFeed;
  po: FakePostOffice;
  adapter: ChannelAdapter;
  tickets(p?: unknown): Promise<unknown>;
  dispose(): Promise<void>;
}

/** 装行：适配器只经 adapterFactories 挂载（行本体零改动） */
async function boot(events: SourceEvent[]): Promise<Harness> {
  writeAgentConfig(ROOT, { id: 'admin', model: 'mock', rows: RECEPTION_ROWS });
  const feed = new FakeFeed();
  feed.events = events;
  const po = new FakePostOffice();
  const ctx = new Context();
  const calls = new Map<string, (p: unknown) => unknown>();
  ctx.provide('webServer', { registerRpc: (n: string, h: (p: unknown) => unknown) => { calls.set(n, h); } } as never);
  const adapter = createEventSourceAdapter({
    provider: feed,
    cursorStore: createFileCursorStore(CURSOR_FILE),
    sourceId: 'git',            // 通道 id 同词 → 会话 channel 词 = git（契约档 §四）
    sourceName: 'GitHub Actions',
    intervalMs: 50,
    bootstrap: 'emit',          // 测试要回放既有事件（生产缺省 baseline：只落水位）
  });
  const f1 = ctx.plugin(class extends ConfigService { constructor(c: Context) { super(c, { root: ROOT }); } });
  const f2 = ctx.plugin(class extends InboundService {
    constructor(c: Context) {
      super(c, {
        dataRoot: ROOT, postOffice: po,
        adapterFactories: { 'event-source': () => adapter },
      });
    }
  });
  await Promise.all([f1, f2]);
  (ctx.get('config') as { set(k: string, v: unknown): void }).set('inbound', { reception: { agentId: 'admin' }, channels: [CHANNEL] });
  await waitFor(() => feed.polls.length >= 1); // 通道已起、首轮已拉
  return {
    ctx, svc: ctx.get('inbound') as InboundService, feed, po, adapter,
    tickets: (p?: unknown) => Promise.resolve(calls.get('inbound/tickets')!(p)),
    async dispose() { await f2.dispose(); await f1.dispose(); },
  };
}

interface ListResult { disabled: boolean; tickets?: TicketShape[]; omitted?: number }
const list = async (h: Harness): Promise<ListResult> => (await h.tickets({})) as ListResult;

beforeEach(() => {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('B7：CI 事件进判定（§三 代码托管 / CI 行）', () => {
  it('人作者 CI 失败 → 起判定 run：判定投递正文含事件，配对条目按 msgId 登记', async () => {
    const h = await boot([HUMAN_EVENT]);
    try {
      await waitFor(() => h.po.dispatched.length === 1);
      await waitFor(() => !fs.existsSync(BUFFER_FILE)); // 投递成功已出盘
      const text = (h.po.dispatched[0] as { text: string }).text;
      expect(text).toContain('CI「build」失败 · main');
      expect(text).toContain('GitHub Actions(git)'); // 无用户身份：来源只给事件源身份
      expect(text).toContain('https://github.com/o/r/actions/runs/900');
      // 配对键 = <通道>b-<msgId>（行侧幂等键就是事件 id）
      const pairing = h.svc.pairingOf('gitb-' + HUMAN_EVENT.id);
      expect(pairing?.status).toBe('pending');
      expect(pairing?.source).toEqual({ channel: 'git', openid: 'git', msgRef: HUMAN_EVENT.id });
      // 线程键随配对条目落下（同 PR 的后续事件可直通续投）
      expect(pairing?.thread).toBe('pr-12');
      expect(h.adapter.id).toBe('event-source');
    } finally { await h.dispose(); }
  });

  it('机器作者事件 → 只登记 observed 票，不起判定 run、不登记配对', async () => {
    const h = await boot([BOT_EVENT]);
    try {
      await waitFor(() => fs.existsSync(TICKETS_FILE));
      await waitFor(() => (JSON.parse(fs.readFileSync(TICKETS_FILE, 'utf8')) as unknown[]).length === 1);
      expect(h.po.dispatched).toHaveLength(0); // 机器作者不得命令判定
      expect(h.svc.pairingOf('gitb-' + BOT_EVENT.id)).toBeUndefined();
      const res = await list(h);
      expect(res.tickets).toHaveLength(1);
      expect(res.tickets![0]).toMatchObject({
        status: 'observed', round: 0, dispatches: [], origin: ['gitb-' + BOT_EVENT.id],
        scope: { channel: 'git', openid: 'git' },
      });
      expect(res.tickets![0].decision).toContain('bot 作者：CI「release」成功');
    } finally { await h.dispose(); }
  });

  it('同批混合（人 + 机器）：人事件起判定、机器事件只登记 observed，两账各归各', async () => {
    const h = await boot([HUMAN_EVENT, BOT_EVENT]);
    try {
      await waitFor(() => h.po.dispatched.length === 1);
      await waitFor(() => fs.existsSync(TICKETS_FILE)
        && (JSON.parse(fs.readFileSync(TICKETS_FILE, 'utf8')) as unknown[]).length === 1);
      expect(h.svc.pairingOf('gitb-' + HUMAN_EVENT.id)).toBeDefined();
      expect(h.svc.pairingOf('gitb-' + BOT_EVENT.id)).toBeUndefined();
      expect((await list(h)).tickets![0].status).toBe('observed');
    } finally { await h.dispose(); }
  });
});

describe('B7：游标跨重启不丢（拉过的事件不重拉）', () => {
  it('首启拉取后游标落盘；重启（新服务 + 新适配器实例）从游标续拉、零重复投递', async () => {
    const first = await boot([HUMAN_EVENT, BOT_EVENT]);
    try {
      await waitFor(() => first.po.dispatched.length === 1);
      await waitFor(() => !fs.existsSync(BUFFER_FILE)); // 缓冲已出盘（第二段才只验游标语义）
      await waitFor(() => fs.existsSync(CURSOR_FILE));
      await waitFor(() => createFileCursorStore(CURSOR_FILE).get('git-feed') !== undefined);
      const persisted = createFileCursorStore(CURSOR_FILE).get('git-feed')!;
      expect(JSON.parse(persisted).at).toBe(BOT_EVENT.at); // 水位 = 最新事件时刻
    } finally { await first.dispose(); }

    // 重启：同一数据根 / 同一假事件流（事件未变）——游标在盘，事件不重拉
    const second = await boot([HUMAN_EVENT, BOT_EVENT]);
    try {
      expect(second.feed.polls[0]).not.toBeNull(); // 断点续拉（不是重头）
      expect(JSON.parse(second.feed.polls[0]!).at).toBe(BOT_EVENT.at);
      await sleep(150); // 给若干轮拉取窗口
      expect(second.po.dispatched).toHaveLength(0); // 人事件不重判
      const res = await list(second);
      expect(res.tickets).toHaveLength(1); // 机器事件不重复铸 observed 票
      expect(res.tickets![0].origin).toEqual(['gitb-' + BOT_EVENT.id]);
    } finally { await second.dispose(); }
  });

  it('新增事件照常投递（游标续拉不挡新事件）', async () => {
    const first = await boot([HUMAN_EVENT]);
    try {
      await waitFor(() => first.po.dispatched.length === 1);
      await waitFor(() => !fs.existsSync(BUFFER_FILE));
      await waitFor(() => createFileCursorStore(CURSOR_FILE).get('git-feed') !== undefined);
    } finally { await first.dispose(); }

    const fresh: SourceEvent = {
      ...BOT_EVENT,
      id: 'gh-run-902-1-completed-failure',
      at: BOT_EVENT.at + 60_000,
      title: 'CI「build」失败 · main',
    };
    const second = await boot([HUMAN_EVENT, fresh]);
    try {
      await waitFor(() => (fs.existsSync(TICKETS_FILE)
        ? (JSON.parse(fs.readFileSync(TICKETS_FILE, 'utf8')) as unknown[]).length : 0) === 1);
      expect(second.po.dispatched).toHaveLength(0); // 旧事件不重判
      const res = await list(second);
      expect(res.tickets![0].origin).toEqual(['gitb-' + fresh.id]);
    } finally { await second.dispose(); }
  });
});
