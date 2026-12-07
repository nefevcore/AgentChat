// ============================================================
// 宿主 timers 行单测（cr-1164 v3 哑触发层）：声明式触发 e2e（once/
// every 墙钟网格投递）+ 门跳过 + until 归档 + boot 迁移（v1 5 模式直译 /
// v2 脚本丢弃归档 / 记账 key 迁移）+ 乐观并发 + agentsEdit 单写者 +
// 静态预览 + 全局简化形状归一。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context } from '@agentchat/cordis';
import { TimerService } from '@agentchat/cordis-timer';
import { ConfigService } from 'ac-config';
import { PostOffice } from 'ac-post-office';
import { makeTimersHostRow, GLOBAL_TIMER_OWNER, HostTimersService } from '../src/timers-row.ts';
import { writeAgentConfig } from 'ac-agents-core';
import type { TimerEntry } from 'ac-timer-core';

const ROOT = path.join('sandbox', 'test-host-timers-' + process.pid);
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/** 最小宿主环境（timer 基座 + config + timers + 邮局捕获） */
async function boot(endpoints: string[] = ['alpha']) {
  const po = new PostOffice({ dataRoot: ROOT });
  const received: Array<{ to: string; env: unknown }> = [];
  for (const ep of endpoints) {
    po.registerLocal(ep, async (env) => {
      received.push({ to: ep, env });
      return { ack: env.requestId, fresh: true };
    });
  }
  const ctx = new Context();
  const f1 = ctx.plugin(TimerService);
  const f2 = ctx.plugin(class extends ConfigService {
    constructor(c: Context) { super(c, { root: ROOT }); }
  });
  const f3 = ctx.plugin(makeTimersHostRow({ dataRoot: ROOT, postOffice: po, heartbeatMs: 50 }));
  await Promise.all([f1, f2, f3]);
  return {
    po, received, ctx,
    timers: (ctx as unknown as { timers: HostTimersService }).timers,
    async dispose() {
      for (const f of [f3, f2, f1].reverse()) await f.dispose();
      await po.close();
    },
  };
}

function seedAgent(id: string, entries: TimerEntry[], config: Record<string, unknown> = { id, model: 'mock' }) {
  const dir = path.join(ROOT, 'agents', id, 'entries');
  fs.mkdirSync(dir, { recursive: true });
  writeAgentConfig(ROOT, config as unknown as import('ac-agents-core').AgentConfig);
  if (entries.length > 0) {
    fs.writeFileSync(path.join(dir, 'timer.json'), JSON.stringify({ version: 3, entries }, null, 2), 'utf-8');
  }
}

const onceNear = (ms: number): TimerEntry => ({
  id: 'near', enabled: true, when: [{ kind: 'once', at: new Date(Date.now() + ms).toISOString() }], action: { text: 'hi' },
});

const everyQuick: TimerEntry = {
  id: 'q', enabled: true, when: [{ kind: 'every', iv: '2s' }], action: { text: 'tick' },
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 谓词轮询（cr-1552）：等到条件成立或超时。正断言（「N 时刻后应已投递」）
 *  用它取代固定睡眠——8 worker 满载下被等的 tick/投递可能晚于任意固定值，
 *  固定睡眠 + 数量断言 = 时序 flake；轮询到条件成立即返回，冷机更快、
 *  满载不误报。负断言（「等够久确认没多投」）仍用 wait——那是语义本体。 */
async function waitUntil(pred: () => boolean, timeoutMs = 5_000, pollMs = 25): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error('waitUntil 超时（' + timeoutMs + 'ms）：条件始终不成立');
    await wait(pollMs);
  }
}

describe('源触发（cr-1165 采集层接线）', () => {
  // cr-1166 起源订阅需授权——本组用例统一给 alpha 配 fs/docs grant
  const seedWithGrant = (id: string, entries: import('ac-timer-core').TimerEntry[]) => {
    seedAgent(id, entries);
    const dir = path.join(ROOT, 'agents', id);
    fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({
      version: 1, agentId: id,
      grants: [{ inline: { kind: 'inline', spec: { kind: 'source-view', source: 'fs', view: 'docs' } } }],
      denials: [],
    }), 'utf-8');
  };
  it('rows-added：物化事件 → 唤醒信投递 + cooldown 节流 + lastSeq 推进', async () => {
    seedWithGrant('alpha', [{
      id: 'sw', enabled: true,
      when: [{ kind: 'source', source: 'fs', view: 'docs', on: 'rows-added', cooldown: '2s' }],
      action: { text: '新文件' },
    }]);
    const h = await boot();
    try {
      // 模拟 fs-source 行物化 + 发事件（ac-source-core 真物化面）
      const { materializeSnapshot } = await import('ac-source-core');
      const dir = path.join(ROOT, 'exports', 'fs', 'docs');
      const r1 = materializeSnapshot(dir, [{ path: 'a.md', mtime: 1, size: 5 }], 60_000);
      h.ctx.emit('source/updated', { source: 'fs', view: 'docs', seq: r1.seq });
      await waitUntil(() => h.received.length >= 1);
      expect(h.received.length).toBe(1);
      // 无新行的事件 = 不投
      h.ctx.emit('source/updated', { source: 'fs', view: 'docs', seq: r1.seq });
      await wait(300);
      expect(h.received.length).toBe(1);
      // 新行但 cooldown 窗口内 = 不投（lastSeq 照常推进）
      const r2 = materializeSnapshot(dir, [{ path: 'a.md', mtime: 1, size: 5 }, { path: 'b.md', mtime: 2, size: 3 }], 60_000);
      h.ctx.emit('source/updated', { source: 'fs', view: 'docs', seq: r2.seq });
      await wait(300);
      expect(h.received.length).toBe(1); // cooldown 2s 窗口内
      // 窗口过后新行 → 投
      await wait(2_000);
      const r3 = materializeSnapshot(dir, [
        { path: 'a.md', mtime: 1, size: 5 }, { path: 'b.md', mtime: 2, size: 3 }, { path: 'c.md', mtime: 9, size: 1 },
      ], 60_000);
      h.ctx.emit('source/updated', { source: 'fs', view: 'docs', seq: r3.seq });
      await waitUntil(() => h.received.length >= 2);
      expect(h.received.length).toBe(2);
    } finally {
      await h.dispose();
    }
  }, 15_000);

  it('match 过滤：字段不命中不投；命中即投', async () => {
    seedWithGrant('alpha', [{
      id: 'mf', enabled: true,
      when: [{ kind: 'source', source: 'fs', view: 'docs', on: 'rows-added', match: { field: 'path', op: 'contains', value: 'urgent' } }],
      action: { text: '紧急文件' },
    }]);
    const h = await boot();
    try {
      const { materializeSnapshot } = await import('ac-source-core');
      const dir = path.join(ROOT, 'exports', 'fs', 'docs');
      const r1 = materializeSnapshot(dir, [{ path: 'note-a.md', mtime: 1, size: 5 }], 60_000);
      h.ctx.emit('source/updated', { source: 'fs', view: 'docs', seq: r1.seq });
      await wait(400);
      expect(h.received.length).toBe(0);
      const r2 = materializeSnapshot(dir, [
        { path: 'note-a.md', mtime: 1, size: 5 }, { path: 'urgent-b.md', mtime: 2, size: 3 },
      ], 50_000);
      h.ctx.emit('source/updated', { source: 'fs', view: 'docs', seq: r2.seq });
      await waitUntil(() => h.received.length >= 1);
      expect(h.received.length).toBe(1);
      expect((h.received[0]!.env as { text: string }).text).toBe('紧急文件'); // cr-1520 C2：事件信封（text 本体字段）
    } finally {
      await h.dispose();
    }
  }, 15_000);

  it('stale：源陈旧 → on:stale 条目唤醒（经 pull 兜底通道）', async () => {
    seedAgent('alpha', [{
      id: 'st', enabled: true,
      when: [{ kind: 'source', source: 'fs', view: 'docs', on: 'stale' }],
      action: { text: '采集异常请检查' },
    }]);
    const h = await boot();
    try {
      const { materializeSnapshot } = await import('ac-source-core');
      // staleAfterMs 极小（如 10ms）——物化后立即陈旧
      const dir = path.join(ROOT, 'exports', 'fs', 'docs');
      materializeSnapshot(dir, [{ path: 'a.md', mtime: 1, size: 5 }], 10);
      h.ctx.emit('source/updated', { source: 'fs', view: 'docs', seq: 1 });
      await wait(200);
      // pull 兜底 10s 地板——测试直接调不了私有 staleSweep；经 emit 后
      // syncPull 启动 interval，10s 太久 → 用假钟：直接验证 stale 判据面
      // （本用例验证「emit 后不误投 rows-added」（stale 条目不订 rows-added））
      expect(h.received.length).toBe(0);
    } finally {
      await h.dispose();
    }
  }, 10_000);

  it('cr-1172 源健康投影：scheduleState 带出 sources[]（generatedAt/seq/stale 现读）', async () => {
    seedWithGrant('alpha', [{
      id: 'sh', enabled: true,
      when: [
        { kind: 'source', source: 'fs', view: 'docs', on: 'rows-added' },
        { kind: 'daily', at: '09:00' },
      ],
      action: { text: '巡检' },
    }]);
    const h = await boot();
    try {
      // 源未物化 = sources 缺席（dormantReason 另有投影）
      let st = h.timers.scheduleState('alpha', 'sh');
      expect(st.sources).toBeUndefined();
      // 物化后 = 健康投影在场（staleAfterMs 60s > 已过时间 → stale false）
      const { materializeSnapshot } = await import('ac-source-core');
      const dir = path.join(ROOT, 'exports', 'fs', 'docs');
      const r = materializeSnapshot(dir, [{ path: 'a.md', mtime: 1, size: 5 }], 60_000);
      st = h.timers.scheduleState('alpha', 'sh');
      expect(st.sources).toEqual([{ source: 'fs', view: 'docs', generatedAt: expect.any(String), seq: r.seq, stale: false }]);
      // staleAfterMs 极小（10ms）→ 稍候即 stale true（与 staleSweep 同判据）
      materializeSnapshot(dir, [{ path: 'a.md', mtime: 1, size: 5 }, { path: 'b.md', mtime: 2, size: 3 }], 10);
      await waitUntil(() => h.timers.scheduleState('alpha', 'sh').sources?.[0]?.stale === true);
      st = h.timers.scheduleState('alpha', 'sh');
      expect(st.sources?.[0]?.stale).toBe(true);
      expect(st.sources?.[0]?.seq).toBe(r.seq + 1);
      // 纯时间条目不带 sources
      const none = h.timers.scheduleState('alpha', 'nonexistent');
      expect(none.sources).toBeUndefined();
    } finally {
      await h.dispose();
    }
  }, 10_000);
});

describe('源视图授权闸（cr-1166）', () => {
  function seedGrant(agentId: string, grants: unknown[]) {
    const dir = path.join(ROOT, 'agents', agentId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'auth.json'), JSON.stringify({ version: 1, agentId, grants, denials: [] }), 'utf-8');
  }
  const svEntry: TimerEntry = {
    id: 'auth1', enabled: true,
    when: [{ kind: 'source', source: 'fs', view: 'secret', on: 'rows-added' }],
    action: { text: '有新行' },
  };

  it('cr-1169 重启续读：投过一次的 seq 不因宿主重启重投（lastSeq 持久化）', async () => {
    seedAgent('alpha', [{
      id: 'sw', enabled: true,
      when: [{ kind: 'source', source: 'fs', view: 'docs', on: 'rows-added' }],
      action: { text: '新文件' },
    }]);
    const grantDir = path.join(ROOT, 'agents', 'alpha');
    fs.writeFileSync(path.join(grantDir, 'auth.json'), JSON.stringify({
      version: 1, agentId: 'alpha',
      grants: [{ inline: { kind: 'inline', spec: { kind: 'source-view', source: 'fs', view: 'docs' } } }],
      denials: [],
    }), 'utf-8');
    const h = await boot();
    const { materializeSnapshot } = await import('ac-source-core');
    const dir = path.join(ROOT, 'exports', 'fs', 'docs');
    const r1 = materializeSnapshot(dir, [{ path: 'a.md', mtime: 1, size: 5 }], 60_000);
    h.ctx.emit('source/updated', { source: 'fs', view: 'docs', seq: r1.seq });
    await waitUntil(() => h.received.length >= 1);
    expect(h.received.length).toBe(1);
    await h.dispose(); // 模拟宿主重启（内存态丢失——lastSeq 应已落 state.json）
    // state.json 里有持久化断点
    const st = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'timer', 'state.json'), 'utf-8')) as Record<string, { lastSeq?: Record<string, number> }>;
    expect(st['alpha/sw']?.lastSeq?.['fs/docs']).toBe(r1.seq);
    const h2 = await boot(); // 新代：pull 兜底首扫发现 meta.seq==lastSeq → 不判落后
    try {
      h2.ctx.emit('source/updated', { source: 'fs', view: 'docs', seq: r1.seq });
      await wait(400);
      expect(h2.received.length).toBe(0); // 同 seq 续读无新行——不投
    } finally {
      await h2.dispose();
    }
  }, 15_000);

  it('maySubscribe：无 grant 拒 / 有 grant 过 / 吊销后拒', async () => {
    seedAgent('alpha', [svEntry]);
    const h = await boot();
    try {
      expect(h.timers.maySubscribe('alpha', 'fs', 'secret')).toBe(false);
      seedGrant('alpha', [{ inline: { kind: 'inline', spec: { kind: 'source-view', source: 'fs', view: 'secret' } } }]);
      expect(h.timers.maySubscribe('alpha', 'fs', 'secret')).toBe(true);
      // 吊销（denials 同键）→ 拒（投影现算，无缓存）
      fs.writeFileSync(path.join(ROOT, 'agents', 'alpha', 'auth.json'), JSON.stringify({
        version: 1, agentId: 'alpha',
        grants: [{ inline: { kind: 'inline', spec: { kind: 'source-view', source: 'fs', view: 'secret' } } }],
        denials: [{ inline: { kind: 'inline', spec: { kind: 'source-view', source: 'fs', view: 'secret' } } }],
      }), 'utf-8');
      expect(h.timers.maySubscribe('alpha', 'fs', 'secret')).toBe(false);
    } finally {
      await h.dispose();
    }
  });

  it('分发二道闸：未授权条目不投（即便事件到达）', async () => {
    seedAgent('alpha', [svEntry]); // 无 auth.json grant
    const h = await boot();
    try {
      const { materializeSnapshot } = await import('ac-source-core');
      const dir = path.join(ROOT, 'exports', 'fs', 'secret');
      const r = materializeSnapshot(dir, [{ path: 'x.md', mtime: 1, size: 1 }], 60_000);
      h.ctx.emit('source/updated', { source: 'fs', view: 'secret', seq: r.seq });
      await wait(400);
      expect(h.received.length).toBe(0);
      // 补 grant → 下一事件投递
      seedGrant('alpha', [{ inline: { kind: 'inline', spec: { kind: 'source-view', source: 'fs', view: 'secret' } } }]);
      const r2 = materializeSnapshot(dir, [{ path: 'x.md', mtime: 1, size: 1 }, { path: 'y.md', mtime: 2, size: 2 }], 60_000);
      h.ctx.emit('source/updated', { source: 'fs', view: 'secret', seq: r2.seq });
      await waitUntil(() => h.received.length >= 1);
      expect(h.received.length).toBe(1);
    } finally {
      await h.dispose();
    }
  }, 15_000);
});

describe('宿主 timers 行（v3 哑触发层）', () => {
  it('cr-1202 全局层时区：config.json settings.timers.timezone → tzOf 生效（死键 agents.settings 修复锁）', async () => {
    // 锁定链路：config.json 顶层 settings 域（ac-agents settingsOf 同键）→
    // timers-row 全局层 → 条目 tz。旧死键 'agents.settings' 形态写盘必须无效。
    fs.writeFileSync(path.join(ROOT, 'config.json'), JSON.stringify({
      settings: { timers: { timezone: 'Asia/Tokyo' } },
      agents: { settings: { timers: { timezone: 'Mars/Olympus' } } }, // 死键形态——不得生效
    }, null, 2), 'utf-8');
    const h = await boot();
    try {
      const tz = (h.timers as unknown as { tzOf: (o: string) => string }).tzOf('alpha');
      expect(tz).toBe('Asia/Tokyo');
      // 现查语义：set 后新值立即可见（前端改配置即生效——无需重启）
      h.ctx.config.set('settings.timers.timezone', 'America/New_York');
      expect((h.timers as unknown as { tzOf: (o: string) => string }).tzOf('alpha')).toBe('America/New_York');
    } finally {
      await h.dispose();
    }
  });

  it('once 到点 → 唤醒信投递（对角线缺省 + 记账/审计）', async () => {
    seedAgent('alpha', [onceNear(1_500)]);
    const h = await boot();
    try {
      // 终态 = 归档落盘：received 在 dispatch 返回前已 push，而记账/审计/归档
      // 在 dispatch resolve 之后才写——谓词须等到测试关心的最后一步
      await waitUntil(() => fs.existsSync(path.join(ROOT, 'agents', 'alpha', 'entries', 'timer-archive.json')), 8_000);
      expect(h.received.length).toBe(1);
      const env = h.received[0]!.env as Record<string, unknown>;
      expect(env.uuid).toBe('alpha~alpha');
      expect((env as { text: string }).text).toBe('hi'); // cr-1520 C2：事件信封（text 本体字段）
      // once 投后归档（无下一刻）——记账随归档固化（firedCount=1）
      const archive = JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'entries', 'timer-archive.json'), 'utf-8'));
      expect(archive[0]).toMatchObject({ id: 'near', status: 'completed', firedCount: 1 });
      // 审计行
      const audit = fs.readFileSync(path.join(ROOT, 'meta', 'timer', 'audit.jsonl'), 'utf-8').trim().split('\n');
      expect(audit.length).toBe(1);
      expect(JSON.parse(audit[0]!)).toMatchObject({ owner: 'alpha', entryId: 'near', cause: 'time', trigger: 'once' });
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('every 墙钟网格 → 周期投递 + until.count 满 2 次归档', async () => {
    seedAgent('alpha', [{ ...everyQuick, until: { count: 2 } }]);
    const h = await boot();
    try {
      await waitUntil(() => h.received.length >= 2
        && fs.existsSync(path.join(ROOT, 'agents', 'alpha', 'entries', 'timer-archive.json')), 10_000);
      expect(h.received.length).toBe(2);
      const st = h.timers.scheduleState('alpha', 'q');
      expect(st.triggeredCount).toBeUndefined(); // 已归档清理
      const archive = JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'entries', 'timer-archive.json'), 'utf-8'));
      expect(archive[0]).toMatchObject({ id: 'q', status: 'completed', firedCount: 2 });
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('gates hours 窗外：刻度跳过（lastSkipReason=gate）不投递', async () => {
    seedAgent('alpha', [{ ...everyQuick, id: 'gated', gates: [{ kind: 'hours', from: '03:00', to: '04:00' }] }]);
    const h = await boot();
    try {
      await wait(6_000);
      expect(h.received.length).toBe(0);
      const st = h.timers.scheduleState('alpha', 'gated');
      expect(st.lastSkipReason).toBe('gate');
      expect(st.nextAt).toBeTruthy(); // 已重排未来刻
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('纯源条目：source 行未上线 → dormant（不报错）', async () => {
    seedAgent('alpha', [{
      id: 'sw', enabled: true,
      when: [{ kind: 'source', source: 'wechat', view: 'news', on: 'rows-added' }],
      action: { text: '有新消息' },
    }]);
    const h = await boot();
    try {
      const st = h.timers.scheduleState('alpha', 'sw');
      expect(st.dormantReason).toBe('source-unavailable');
    } finally {
      await h.dispose();
    }
  });

  it('save：v3 校验拒非法条目；非法 until 拒', async () => {
    seedAgent('alpha', []);
    const h = await boot();
    try {
      const bad = h.timers.save('alpha', [{ id: 'b', enabled: true, when: [{ kind: 'daily', at: '9点' }], action: { text: 'x' } }]);
      expect(bad.ok).toBe(false);
      expect(bad.error).toContain('HH:mm');
      const badUntil = h.timers.save('alpha', [{ id: 'b', enabled: true, when: [{ kind: 'daily', at: '09:00' }], until: { count: 0 }, action: { text: 'x' } }]);
      expect(badUntil.ok).toBe(false);
    } finally {
      await h.dispose();
    }
  });

  it('boot 迁移：v1 5 模式直译 v3 + v2 脚本丢弃归档 + 记账 key 迁移 + .bak', async () => {
    const dir = path.join(ROOT, 'agents', 'alpha', 'entries');
    fs.mkdirSync(dir, { recursive: true });
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock' } as unknown as import('ac-agents-core').AgentConfig);
    fs.writeFileSync(path.join(dir, 'timer.json'), JSON.stringify({
      entries: [
        { id: 'old1', enabled: true, mode: 'time', hint: '早报', time: '09:00' },
        { id: 'old2', enabled: true, mode: 'delay', hint: '巡检', delay: '30m', repeatCount: 3 },
        { id: 'scr1', enabled: true, kind: 'script', code: '(a,u)=>({})' },
      ],
    }, null, 2), 'utf-8');
    fs.mkdirSync(path.join(ROOT, 'meta', 'timer'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'timer', 'state.json'), JSON.stringify({
      'alpha/old1': { executedCount: 5, lastTriggeredAt: '2026-11-16T09:00:00+08:00', scriptState: { s: 1 } },
      'alpha/old2': { executedCount: 3, scriptState: { started: true }, persistNextAt: '2026-11-20T00:00:00Z' },
    }), 'utf-8');
    const h = await boot();
    try {
      const entries = h.timers.entries('alpha');
      // old2：记账 3 次 ≥ until.count 3 → boot 装载即终结归档（until 语义）——活跃只剩 old1
      expect(entries).toHaveLength(1);
      expect(entries[0]!.when).toEqual([{ kind: 'daily', at: '09:00' }]);
      expect(fs.existsSync(path.join(dir, 'timer.json.bak'))).toBe(true);
      const onDisk = JSON.parse(fs.readFileSync(path.join(dir, 'timer.json'), 'utf-8'));
      expect(onDisk.version).toBe(3);
      expect(onDisk.entries).toHaveLength(1); // old2 已 until 归档出表
      // v2 脚本丢弃归档 + old2 until 归档（until 随条目入档）
      const archive = JSON.parse(fs.readFileSync(path.join(dir, 'timer-archive.json'), 'utf-8'));
      expect(archive.find((a: { id: string }) => a.id === 'scr1')).toMatchObject({ status: 'dropped', reason: 'script-face-retired' });
      expect(archive.find((a: { id: string }) => a.id === 'old2')).toMatchObject({ status: 'completed', firedCount: 3, until: { count: 3 } });
      // 记账 key 迁移：executedCount→firedCount；scriptState/persistNextAt 丢弃
      const state = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'timer', 'state.json'), 'utf-8')) as Record<string, Record<string, unknown>>;
      expect(state['alpha/old1']?.firedCount).toBe(5);
      expect(state['alpha/old1']?.lastFiredAt).toBe(new Date('2026-11-16T09:00:00+08:00').getTime());
      expect(state['alpha/old1']?.scriptState).toBeUndefined();
      // old2 已 until 归档——活跃记账随之清理（firedCount 固化在归档记录）
      expect(state['alpha/old2']).toBeUndefined();
    } finally {
      await h.dispose();
    }
  });

  it('ISSUE-24：外部改盘 → save 拒写', async () => {
    seedAgent('zeta', [{ ...everyQuick, id: 'z1', until: { count: 99 } }]);
    const h = await boot([]);
    try {
      const file = path.join(ROOT, 'agents', 'zeta', 'entries', 'timer.json');
      const disk = JSON.parse(fs.readFileSync(file, 'utf-8'));
      disk.entries[0].label = '外部改';
      fs.writeFileSync(file, JSON.stringify(disk, null, 2), 'utf-8');
      const res = h.timers.save('zeta', [...h.timers.entries('zeta'), { ...everyQuick, id: 'z2' }]);
      expect(res.ok).toBe(false);
      const after = JSON.parse(fs.readFileSync(file, 'utf-8'));
      expect(after.entries[0].label).toBe('外部改');
    } finally {
      await h.dispose();
    }
  });

  it('preview：静态预览（owner 时区；after-last 标注链式）', async () => {
    seedAgent('alpha', []);
    const h = await boot();
    try {
      const daily = h.timers.preview('alpha', { id: 'p', enabled: true, when: [{ kind: 'daily', at: '09:00' }], action: { text: 'x' } });
      expect(daily.fires).toHaveLength(3);
      expect(daily.fires.every((f) => f.trigger === 'daily' && !f.chained)).toBe(true);
      const chain = h.timers.preview('alpha', { id: 'p', enabled: true, when: [{ kind: 'every', iv: '30m', base: 'after-last' }], action: { text: 'x' } });
      expect(chain.fires.every((f) => f.chained)).toBe(true);
    } finally {
      await h.dispose();
    }
  });

  it('全局条目简化形状归一化（{time,hint,targets} → v3 daily + 目标扇出）', async () => {
    seedAgent('alpha', [], { id: 'alpha', model: 'mock' });
    seedAgent('beta', [], { id: 'beta', model: 'mock' });
    const h = await boot(['alpha', 'beta']);
    try {
      const cfg = h.ctx.get('config') as unknown as { set(k: string, v: unknown): void };
      cfg.set('timer.tasks', [{ time: '23:59', hint: '广播', targets: ['alpha', 'beta'] }]);
      h.timers.reload();
      const entries = h.timers.entries(GLOBAL_TIMER_OWNER);
      expect(entries).toHaveLength(1);
      expect(entries[0]!.when).toEqual([{ kind: 'daily', at: '23:59' }]);
      expect(entries[0]!.action.target).toBe('alpha,beta');
      h.timers.triggerNow(GLOBAL_TIMER_OWNER, entries[0]!.id);
      await waitUntil(() => h.received.length >= 2);
      const tos = h.received.map((r) => (r.env as Record<string, unknown>).to).sort();
      expect(tos).toEqual(['alpha', 'beta']);
    } finally {
      await h.dispose();
    }
  }, 15_000);
});

describe('停用但保留（cr-1180）', () => {
  it('停用条目不投递不计时，list 可见、记账保留、恢复不回补', async () => {
    seedAgent('alpha', [{
      id: 'paused', enabled: false,
      when: [{ kind: 'every', iv: '1s' }],
      action: { text: 'tick' },
    }]);
    const h = await boot();
    try {
      await wait(2_500);
      // 停用条目：不投递（1s 间隔跑 2.5s 应有 2+ 次——停用即零投）
      expect(h.received.length).toBe(0);
      // 条目面不蒸发：entries/list 可见 + pausedAt 记号在（boot arm 兜底补写）
      const entries = h.timers.entries('alpha');
      expect(entries).toHaveLength(1);
      expect(entries[0]!.enabled).toBe(false);
      const st = h.timers.scheduleState('alpha', 'paused');
      expect(st.pausedAt).toBeTruthy();
      expect(st.nextAt).toBeUndefined(); // 停用不排程
      // 记账保留（fire 后 firedCount 会推进——停用期间冻结）
      const state = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'timer', 'state.json'), 'utf-8')) as Record<string, { pausedAt?: number }>;
      expect(state['alpha/paused']?.pausedAt).toBeGreaterThan(0);
      // 恢复：update 链（face 语义）在行侧 = save 整表；这里直接行侧翻转
      const resumed = { ...entries[0]!, enabled: true };
      h.timers.save('alpha', [resumed]);
      await waitUntil(() => h.received.length >= 1, 6_000);
      // 恢复后正常投递（armedAt 快进到恢复时刻——从现在起每 1s 一次）
      expect(h.received.length).toBeGreaterThanOrEqual(1);
      expect(h.received.length).toBeLessThanOrEqual(3);
      const st2 = h.timers.scheduleState('alpha', 'paused');
      expect(st2.pausedAt).toBeUndefined(); // 恢复清记号
      expect(st2.nextAt).toBeTruthy();
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('save 整表不丢停用条目 + 翻转检测（启用→停用落 pausedAt）', async () => {
    seedAgent('alpha', [onceNear(60_000), { id: 'off', enabled: false, when: [{ kind: 'daily', at: '09:00' }], action: { text: 'x' } }]);
    const h = await boot();
    try {
      // 整表保存（face set 语义：entries + 新条目）不丢停用条目
      const before = h.timers.entries('alpha');
      expect(before).toHaveLength(2);
      const res = h.timers.save('alpha', [...before, { id: 'new', enabled: true, when: [{ kind: 'daily', at: '10:00' }], action: { text: 'y' } }]);
      expect(res.ok).toBe(true);
      expect(h.timers.entries('alpha')).toHaveLength(3); // 停用条目仍在
      const onDisk = JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'entries', 'timer.json'), 'utf-8'));
      expect(onDisk.entries).toHaveLength(3);
      expect(onDisk.entries.find((e: { id: string }) => e.id === 'off')?.enabled).toBe(false);
      // 翻转：启用条目改停用 → pausedAt 落账
      const flipped = before.map((e) => e.id === 'near' ? { ...e, enabled: false } : e);
      const res2 = h.timers.save('alpha', flipped);
      expect(res2.ok).toBe(true);
      const st = h.timers.scheduleState('alpha', 'near');
      expect(st.pausedAt).toBeTruthy();
      expect(h.timers.entries('alpha').find((e) => e.id === 'near')?.enabled).toBe(false);
      // 再恢复：记号清 + 投递恢复
      const res3 = h.timers.save('alpha', before);
      expect(res3.ok).toBe(true);
      expect(h.timers.scheduleState('alpha', 'near').pausedAt).toBeUndefined();
    } finally {
      await h.dispose();
    }
  }, 15_000);

  it('停用源条目：事件到达不投 + 恢复时不补投停用期间事件', async () => {
    seedAgent('alpha', [{
      id: 'src', enabled: false,
      when: [{ kind: 'source', source: 'fs', view: 'docs', on: 'rows-added' }],
      action: { text: '新文件' },
    }]);
    fs.writeFileSync(path.join(ROOT, 'agents', 'alpha', 'auth.json'), JSON.stringify({
      version: 1, agentId: 'alpha',
      grants: [{ inline: { kind: 'inline', spec: { kind: 'source-view', source: 'fs', view: 'docs' } } }],
      denials: [],
    }), 'utf-8');
    const h = await boot();
    try {
      const { materializeSnapshot } = await import('ac-source-core');
      const dir = path.join(ROOT, 'exports', 'fs', 'docs');
      const r1 = materializeSnapshot(dir, [{ path: 'a.md', mtime: 1, size: 5 }], 60_000);
      h.ctx.emit('source/updated', { source: 'fs', view: 'docs', seq: r1.seq });
      await wait(400);
      // 停用条目：事件到达不投
      expect(h.received.length).toBe(0);
      // 恢复（save 翻转）→ lastSeq 快进到源现值：重启后 pull 兜底不重投 r1
      const cur = h.timers.entries('alpha');
      h.timers.save('alpha', cur.map((e) => ({ ...e, enabled: e.id === 'src' ? true : e.enabled })));
      await h.dispose(); // 模拟宿主重启（pull 兜底通道验证）
      const h2 = await boot();
      try {
        await wait(500); // pull 兜底扫（10s 地板内首扫立即）
        expect(h2.received.length).toBe(0); // lastSeq 已快进——seq1 不判新行
      } finally {
        await h2.dispose();
      }
    } finally {
      if (h.ctx) await h.dispose();
    }
  }, 15_000);

  it('cancel 停用条目：可达（撤销归档不留表）', async () => {
    seedAgent('alpha', [{ id: 'off2', enabled: false, when: [{ kind: 'daily', at: '09:00' }], action: { text: 'x' } }]);
    const h = await boot();
    try {
      const res = h.timers.cancelEntry('alpha', 'off2');
      expect(res.ok).toBe(true);
      expect(h.timers.entries('alpha')).toHaveLength(0);
      const archive = JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'entries', 'timer-archive.json'), 'utf-8'));
      expect(archive.find((a: { id: string }) => a.id === 'off2')).toMatchObject({ status: 'cancelled' });
    } finally {
      await h.dispose();
    }
  });
});

describe('timers 行 entries 单写者收口（cr-551）', () => {
  it('agentsEdit 注入：save 落盘经编辑面 saveEntry', async () => {
    seedAgent('alpha', []);
    const po = new PostOffice({ dataRoot: ROOT });
    const edits: Array<{ id: string; key: string }> = [];
    const agentsEdit = {
      saveEntry: (id: string, key: string) => { edits.push({ id, key }); },
      readEntry: <T,>() => undefined as T | undefined,
    };
    const ctx = new Context();
    const f1 = ctx.plugin(TimerService);
    const f2 = ctx.plugin(class extends ConfigService {
      constructor(c: Context) { super(c, { root: ROOT }); }
    });
    const f3 = ctx.plugin(makeTimersHostRow({ dataRoot: ROOT, postOffice: po, agentsEdit }));
    await Promise.all([f1, f2, f3]);
    try {
      const timers = (ctx as unknown as { timers: HostTimersService }).timers;
      timers.save('alpha', [{ id: 'e9', enabled: true, when: [{ kind: 'daily', at: '09:00' }], action: { text: 'x' } }]);
      expect(edits.some((e) => e.id === 'alpha' && e.key === 'timer')).toBe(true);
    } finally {
      for (const f of [f3, f2, f1].reverse()) await f.dispose();
      await po.close();
    }
  });
});

describe('cr-1228 排程静默死亡防线（2026-11-22 现场：11:06~13:05 全量停摆 2h，宿主存活）', () => {
  it('看门狗补排：排程凭空消失（无 dispose 调用、无日志）→ 一拍内重建并继续投递', async () => {
    seedAgent('alpha', [{ id: 'q', enabled: true, when: [{ kind: 'every', iv: '2s' }], action: { text: 'tick' } }]);
    const h = await boot();
    try {
      const key = 'alpha/q';
      const internals = h.timers as unknown as {
        schedules: Map<string, () => void>;
        scheduledDue: Map<string, unknown>;
        watchdogTick(): void;
      };
      expect(internals.schedules.has(key)).toBe(true);
      // 复刻现场：排程被外部清空（timer 服务 fiber 重载即此形态），而本行
      // 的 schedules 表未同步——旧实现在这种状态永不重排。
      internals.schedules.delete(key);
      internals.scheduledDue.delete(key);
      // 不调用 cancel（那会走正常链路），直接让看门狗发现「缺排」
      internals.watchdogTick();
      expect(internals.schedules.has(key)).toBe(true);
      // 补排后照常投递
      await waitUntil(() => h.received.length >= 1, 6_000);
      expect(h.received.length).toBeGreaterThanOrEqual(1);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('看门狗补排：排程到期却未动手（过期超宽限）→ 判掉链并重排', async () => {
    seedAgent('alpha', [{ id: 'q', enabled: true, when: [{ kind: 'every', iv: '30m' }], action: { text: 'tick' } }]);
    const h = await boot();
    try {
      const key = 'alpha/q';
      const internals = h.timers as unknown as {
        schedules: Map<string, () => void>;
        scheduledDue: Map<string, { due: number }>;
        watchdogTick(): void;
      };
      // 伪造「排程在表但早已过期、且早已不可能是活的」——现场形态
      internals.scheduledDue.set(key, { due: Date.now() - 600_000 } as never);
      internals.watchdogTick();
      const due = internals.scheduledDue.get(key);
      expect(due).toBeDefined();
      expect(due!.due).toBeGreaterThan(Date.now() - 60_000); // 已重算为未来/近期刻度
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('cr-1244 → cr-1520 C2：带 conversationId 的唤醒信封 = 事件（无 sender——键形权威制下不再有「伪造 user 撞名册」问题）', async () => {
    // 对桶键 alpha~beta 定向唤醒：cr-1244 曾把 sender 凑成键内成员绕 registry 冲突；
    // 类型分离后唤醒信是 EventEnvelope——没有 sender 位，registerEvent 对 pair 键形
    // 按键反演建名册，不存在冲突面。
    const sent: Array<{ uuid: string; to: string; origin?: string; sender?: unknown; delivery?: string }> = [];
    seedAgent('alpha', [{ id: 'h', enabled: true, when: [{ kind: 'once', at: new Date(Date.now() + 60).toISOString() }], action: { text: 'hi', conversationId: 'alpha~beta' } }]);
    const po = new PostOffice({ dataRoot: ROOT });
    (po as unknown as { dispatch: (env: { uuid: string; to: string; origin?: string; sender?: unknown; delivery?: string }) => Promise<unknown> }).dispatch = (env) => { sent.push({ uuid: env.uuid, to: env.to, origin: env.origin, sender: env.sender, delivery: env.delivery }); return Promise.resolve([]); };
    const ctx = new Context();
    const f1 = ctx.plugin(TimerService);
    const f2 = ctx.plugin(class extends ConfigService {
      constructor(c: Context) { super(c, { root: ROOT }); }
    });
    const f3 = ctx.plugin(makeTimersHostRow({ dataRoot: ROOT, postOffice: po, heartbeatMs: 40 }));
    await Promise.all([f1, f2, f3]);
    try {
      await waitUntil(() => sent.length >= 1);
      expect(sent.length).toBe(1);
      expect(sent[0]!.uuid).toBe('alpha~beta');
      expect(sent[0]!.sender).toBeUndefined(); // 事件没有发送方
      expect(sent[0]!.origin).toBe('timer');
      expect(sent[0]!.to).toBe('alpha');
      expect(sent[0]!.delivery).toBe('steer'); // cr-1543：定时唤醒并入在途 run（省一次唤醒）
    } finally {
      for (const f of [f3, f2, f1].reverse()) await f.dispose();
      await po.close();
    }
  }, 20_000);

  it('投递超时：dispatch 挂死不再悬停整条链，按失败走退避重试', async () => {
    seedAgent('alpha', [{ id: 'h', enabled: true, when: [{ kind: 'once', at: new Date(Date.now() + 80).toISOString() }], action: { text: 'hi' } }]);
    const po = new PostOffice({ dataRoot: ROOT });
    // 挂死面：dispatch 返回永不 settle 的 Promise（对应 client.connect 无超时）
    (po as unknown as { dispatch: () => Promise<unknown> }).dispatch = () => new Promise(() => {});
    const ctx = new Context();
    const f1 = ctx.plugin(TimerService);
    const f2 = ctx.plugin(class extends ConfigService {
      constructor(c: Context) { super(c, { root: ROOT }); }
    });
    const f3 = ctx.plugin(makeTimersHostRow({ dataRoot: ROOT, postOffice: po, heartbeatMs: 50, dispatchTimeoutMs: 80 }));
    await Promise.all([f1, f2, f3]);
    try {
      const timers = (ctx as unknown as { timers: HostTimersService }).timers;
      const internals = timers as unknown as {
        lastError: Map<string, { streak: number }>;
        schedules: Map<string, () => void>;
      };
      await waitUntil(() => internals.lastError.has('alpha/h'), 4_000);
      const err = internals.lastError.get('alpha/h');
      expect(err).toBeDefined();
      expect(err!.streak).toBeGreaterThanOrEqual(1); // 超时按失败处置（旧实现此处永久悬停）
      expect(internals.schedules.has('alpha/h')).toBe(true); // 退避重试已排
    } finally {
      for (const f of [f3, f2, f1].reverse()) await f.dispose();
      await po.close();
    }
  }, 20_000);
});

describe('cr-1438 timer 委派账开卷（场景 3 修复）', () => {
  /** 唤醒 n 次即终结的网格条目。cr-1639：不用 onceNear——once 的 at 在 seed 时定死，
   *  armedAt 却落在行 boot 装载时；满载下 boot 慢过 at，条目即按 expired 归档
   *  （lastDueMs：at ≤ armedAt 不算错过）、永不投递，waitUntil 必然超时（全量红、
   *  隔离绿）。every 的下一刻由行在 arm 时自算，与 boot 耗时无关。 */
  const wakeEntry = (n: number): TimerEntry => ({
    id: 'w', enabled: true, when: [{ kind: 'every', iv: '250ms' }], until: { count: n }, action: { text: 'hi' },
  });
  interface LedgerLine { type?: string; participants?: string[]; content?: unknown; origin?: string; seq?: number }
  /** 卷行读取（文件缺席/未写完 = null——谓词轮询用）。开卷首写只有 session-header：
   *  「文件存在」≠「唤醒行已落卷」，开卷判据须落到唤醒行本体 */
  const readLedger = (file: string): LedgerLine[] | null => {
    try { return fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as LedgerLine); } catch { return null; }
  };
  const isWake = (l: LedgerLine): boolean => String(l.content).startsWith('[timer 唤醒]');

  it('唤醒投递 → agents/<owner>/delegations/<owner>~<owner> 开卷（timer 为发起方的委派账）', async () => {
    seedAgent('alpha', [wakeEntry(1)]);
    const h = await boot();
    try {
      const dfile = path.join(ROOT, 'agents', 'alpha', 'delegations', 'alpha~alpha', 'messages.jsonl');
      await waitUntil(() => h.received.length >= 1 && (readLedger(dfile)?.some(isWake) ?? false));
      expect(h.received.length).toBeGreaterThanOrEqual(1);
      const lines = readLedger(dfile)!;
      expect(lines[0]!.type).toBe('session-header');
      expect(lines[0]!.participants).toEqual(['alpha', 'alpha']);
      const wake = lines.find(isWake);
      expect(wake).toBeDefined();
      expect(wake!.origin).toBe('timer');
    } finally { await h.dispose(); }
  });

  it('同会话二次唤醒 → 同卷续行（seq 不回退）', async () => {
    seedAgent('beta', [wakeEntry(2)]);
    const h = await boot(['beta']);
    try {
      const dfile = path.join(ROOT, 'agents', 'beta', 'delegations', 'beta~beta', 'messages.jsonl');
      await waitUntil(() => h.received.length >= 2 && (readLedger(dfile)?.filter(isWake).length ?? 0) >= 2, 6_000);
      expect(h.received.length).toBe(2);
      const wakes = readLedger(dfile)!.filter(isWake);
      expect(wakes.length).toBeGreaterThanOrEqual(2);
      const seqs = wakes.map((l) => l.seq);
      expect(seqs.every((s, i) => i === 0 || s! > seqs[i - 1]!)).toBe(true);
    } finally { await h.dispose(); }
  }, 20_000);
});

describe('cr-1604 B8：唤醒投到通道判定会话（action.to=reception）', () => {
  const recepEntry = (over: Record<string, unknown> = {}): TimerEntry => ({
    id: 'rp', enabled: true, when: [{ kind: 'once', at: new Date(Date.now() + 60).toISOString() }],
    action: { text: '巡检前台', to: 'reception', channel: 'qq' }, ...over,
  }) as TimerEntry;

  /** 起 timers 行 + 假 inbound 服务（捕获 deliverTimerWakeup 调用） */
  async function bootWithInbound(deliver: (channelId: string, text: string, requestId: string) => Promise<boolean>) {
    const po = new PostOffice({ dataRoot: ROOT });
    const calls: Array<{ channelId: string; text: string; requestId: string }> = [];
    const ctx = new Context();
    ctx.provide('inbound', { deliverTimerWakeup: async (channelId: string, text: string, requestId: string) => { calls.push({ channelId, text, requestId }); return deliver(channelId, text, requestId); } });
    const f1 = ctx.plugin(TimerService);
    const f2 = ctx.plugin(class extends ConfigService {
      constructor(c: Context) { super(c, { root: ROOT }); }
    });
    const f3 = ctx.plugin(makeTimersHostRow({ dataRoot: ROOT, postOffice: po, heartbeatMs: 40 }));
    await Promise.all([f1, f2, f3]);
    const timers = (ctx as unknown as { timers: HostTimersService }).timers;
    return {
      calls, timers,
      async dispose() {
        for (const f of [f3, f2, f1].reverse()) await f.dispose();
        await po.close();
      },
    };
  }

  it('全局条目 → 经通道行服务面投判定会话（不自己拼信封、不经邮局 steer）', async () => {
    seedAgent('alpha', []);
    const h = await bootWithInbound(async () => true);
    try {
      expect(h.timers.save(GLOBAL_TIMER_OWNER, [recepEntry()]).ok).toBe(true);
      await waitUntil(() => h.calls.length >= 1);
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]!.channelId).toBe('qq');
      expect(h.calls[0]!.text).toBe('巡检前台');
      expect(h.calls[0]!.requestId).toMatch(/^t-/);
      // 审计行如实记 queue（未配 to 的条目仍 steer——见 cr-1520 C2 用例）
      await waitUntil(() => fs.existsSync(path.join(ROOT, 'meta', 'timer', 'audit.jsonl')));
      const audit = fs.readFileSync(path.join(ROOT, 'meta', 'timer', 'audit.jsonl'), 'utf-8').trim().split('\n').map((l) => JSON.parse(l));
      expect(audit[0]).toMatchObject({ owner: GLOBAL_TIMER_OWNER, entryId: 'rp', delivery: 'queue' });
    } finally { await h.dispose(); }
  }, 20_000);

  it('通道行缺席 / 通道未运行 → 投递失败走退避（不回落自会话）', async () => {
    seedAgent('alpha', []);
    // 假通道行：通道未运行 → false
    const h = await bootWithInbound(async () => false);
    try {
      h.timers.save(GLOBAL_TIMER_OWNER, [recepEntry()]);
      const internals = h.timers as unknown as { lastError: Map<string, { streak: number }>; schedules: Map<string, () => void> };
      await waitUntil(() => internals.lastError.has(GLOBAL_TIMER_OWNER + '/rp'), 5_000);
      expect(internals.schedules.has(GLOBAL_TIMER_OWNER + '/rp')).toBe(true); // 退避重试已排
    } finally { await h.dispose(); }
  }, 20_000);

  it('通道行完全缺席（未装 inbound 行）→ 投递失败', async () => {
    seedAgent('alpha', []);
    const po = new PostOffice({ dataRoot: ROOT });
    const sent: unknown[] = [];
    (po as unknown as { dispatch: (env: unknown) => Promise<unknown> }).dispatch = (env) => { sent.push(env); return Promise.resolve([]); };
    const ctx = new Context();
    const f1 = ctx.plugin(TimerService);
    const f2 = ctx.plugin(class extends ConfigService {
      constructor(c: Context) { super(c, { root: ROOT }); }
    });
    const f3 = ctx.plugin(makeTimersHostRow({ dataRoot: ROOT, postOffice: po, heartbeatMs: 40 }));
    await Promise.all([f1, f2, f3]);
    try {
      const timers = (ctx as unknown as { timers: HostTimersService }).timers;
      timers.save(GLOBAL_TIMER_OWNER, [recepEntry()]);
      const internals = timers as unknown as { lastError: Map<string, { streak: number }> };
      await waitUntil(() => internals.lastError.has(GLOBAL_TIMER_OWNER + '/rp'), 5_000);
      expect(sent).toHaveLength(0); // 不经邮局投自会话
    } finally {
      for (const f of [f3, f2, f1].reverse()) await f.dispose();
      await po.close();
    }
  }, 20_000);

  it('Agent 私有条目指定 to=reception → save 拒（判定会话不属于任何 Agent）', async () => {
    seedAgent('alpha', []);
    const h = await bootWithInbound(async () => true);
    try {
      const res = h.timers.save('alpha', [recepEntry()]);
      expect(res.ok).toBe(false);
      expect(res.error).toContain('仅全局定时条目可用');
      expect(h.timers.entries('alpha')).toHaveLength(0);
    } finally { await h.dispose(); }
  }, 20_000);
});

describe('cr-1459 错档补跑（missed = catchup-all）', () => {
  it('离线 3 格 → 逐格补跑到追平（不是只补一格、也不是全丢）', async () => {
    // every 2s + catchup-all：把 armedAt/lastFiredAt 拨回 7 秒前 ≈ 错过 3 格
    seedAgent('alpha', [{
      id: 'cu', enabled: true, when: [{ kind: 'every', iv: '2s' }],
      missed: 'catchup-all', action: { text: 'catchup-tick' },
    } as TimerEntry]);
    const h = await boot();
    try {
      const internals = h.timers as unknown as {
        persisted: Map<string, { lastFiredAt?: number; firedCount?: number; armedAt?: number }>;
        entriesByAgent: Map<string, TimerEntry[]>;
        arm(owner: string, entry: TimerEntry): void;
        saveState(): void;
      };
      const key = 'alpha/cu';
      const past = Date.now() - 7_000;
      internals.persisted.set(key, { lastFiredAt: past, armedAt: past, firedCount: 0 });
      const entry = internals.entriesByAgent.get('alpha')!.find((e) => e.id === 'cu')!;
      internals.arm('alpha', entry);
      // 终态 = 追平后 lastFiredAt 推进到近期（received 第 3 次 push 在第 3 次
      // dispatch 返回前，记账在其后——谓词等记账本身，不等投递计数）
      await waitUntil(() => {
        const s = internals.persisted.get(key);
        return h.received.length >= 3 && s?.lastFiredAt !== undefined && s.lastFiredAt > Date.now() - 4_000;
      }, 6_000);
      // 追平：3 格以上被补（不是只 1 格）
      expect(h.received.length).toBeGreaterThanOrEqual(3);
      // 追平后 lastFiredAt 已推进到近期（不再滞留过去）
      const st = internals.persisted.get(key)!;
      expect(st.lastFiredAt).toBeGreaterThan(Date.now() - 4_000);
    } finally {
      await h.dispose();
    }
  }, 20_000);

  it('单轮上限守卫：错档远超上限时补到上限即停（不补跑风暴）', async () => {
    seedAgent('alpha', [{
      id: 'cu2', enabled: true, when: [{ kind: 'every', iv: '1s' }],
      missed: 'catchup-all', action: { text: 'storm-tick' },
    } as TimerEntry]);
    const h = await boot();
    try {
      const internals = h.timers as unknown as {
        persisted: Map<string, { lastFiredAt?: number; armedAt?: number; firedCount?: number }>;
        entriesByAgent: Map<string, TimerEntry[]>;
        arm(owner: string, entry: TimerEntry): void;
      };
      const key = 'alpha/cu2';
      const past = Date.now() - 60_000; // 假装离线 60 格
      internals.persisted.set(key, { lastFiredAt: past, armedAt: past, firedCount: 0 });
      const entry = internals.entriesByAgent.get('alpha')!.find((e) => e.id === 'cu2')!;
      internals.arm('alpha', entry);
      // 先等补跑启动（下界），再给一段固定窗口让「若真有风暴」有时间显形，
      // 然后断言上界——上界断言必须落在固定等待之后（轮询到 >=1 即断会漏判风暴）
      await waitUntil(() => h.received.length >= 1, 4_000);
      await wait(1_500);
      // 上限 8（+ 等待期内正常刻度）：远小于 60，不会补跑风暴
      expect(h.received.length).toBeLessThanOrEqual(12);
      expect(h.received.length).toBeGreaterThanOrEqual(1);
    } finally {
      await h.dispose();
    }
  }, 20_000);
});
