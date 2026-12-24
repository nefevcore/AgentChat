// ============================================================
// ac-host-face/tests/host-face.test.ts —— 宿主能力面端到端（cr-886 → cr-1121）
//
// 真 ipc loopback：宿主行（listenIpcConns + HostFaceRegistry）× 贡献行
//（timer-face/profile-face）× HostFaceClient——discover 聚合契约 /
// execute 贡献行路由 / 注册面变更 invalidate 广播 + 契约缓存落盘。
// ============================================================
import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Context, FiberStates, type Fiber } from '@agentchat/cordis';
import { HostFaceClient } from 'ac-host-face-core';
import { readAgentConfig, writeAgentConfig } from 'ac-agents-core';
import { makeHostFaceRow, makeTimerFaceRow, makeProfileFaceRow, currentHostFace, contractCachePath, type HostFaceContribution } from '../src/index.ts';

const tmps: string[] = [];
const booted: Array<{ ctx: Context; fibers: Fiber[] }> = [];
function tmpRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-face-'));
  tmps.push(dir);
  return dir;
}

afterEach(async () => {
  for (const { fibers } of booted.splice(0)) {
    for (const fiber of [...fibers].reverse()) {
      if (fiber.uid !== null) await fiber.dispose();
    }
  }
  for (const dir of tmps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

async function bootFace(dataRoot: string) {
  const ctx = new Context();
  const fibers: Fiber[] = [];
  const rows = [
    makeHostFaceRow({ dataRoot }),
    makeTimerFaceRow(),
    makeProfileFaceRow({ dataRoot }),
  ];
  for (const row of rows) {
    const f = ctx.plugin(row as any, undefined);
    await f;
    fibers.push(f);
  }
  booted.push({ ctx, fibers });
  // listen 在 fiber.effect 内异步起——轮询等端点就绪（上限 2s）
  const probe = new HostFaceClient();
  for (let i = 0; i < 40; i++) {
    try {
      await probe.connect(pipeOf(dataRoot));
      probe.close();
      return { ctx };
    } catch {
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  probe.close();
  throw new Error('host-face 端点 2s 内未就绪');
}

describe('宿主能力面注册面（cr-1121）', () => {
  it('discover → 聚合契约（tools/sections/facts = 贡献行并集）+ 缓存落盘', async () => {
    const root = tmpRoot();
    await bootFace(root);
    const client = new HostFaceClient();
    await client.connect(pipeOf(root));
    const contract = await client.discover();
    expect(contract.version).toBe(1);
    expect(contract.tools.map((t) => t.name).sort()).toEqual(['timer', 'update_agent_profile']);
    expect(contract.sections.map((s) => s.name)).toContain('GUIDELINES_TIMER');
    expect(contract.facts).toEqual(['singles', 'group']);
    // 契约缓存（宿主写——壳侧 boot 静态面数据源）
    const cached = JSON.parse(fs.readFileSync(contractCachePath(root), 'utf-8')) as typeof contract;
    expect(cached.tools.map((t) => t.name).sort()).toEqual(['timer', 'update_agent_profile']);
    client.close();
  });

  it('execute update_agent_profile：改自己落盘；改他人非 admin 拒绝（贡献行路由 + 宿主闸）', async () => {
    const root = tmpRoot();
    writeAgentConfig(root, { id: 'a1', model: 'm' }); // cr-1036 批3：v3 写口
    writeAgentConfig(root, { id: 'a2', model: 'm' });
    await bootFace(root);
    const client = new HostFaceClient();
    await client.connect(pipeOf(root));
    const self = await client.execute('update_agent_profile', { fields: { name: '新名字' } }, { agentId: 'a1' });
    expect(self.ok).toBe(true);
    expect(readAgentConfig(root, 'a1')?.name).toBe('新名字'); // patch 主写读回（cr-918）
    // 宿主闸：非 admin 改他人 → 拒绝
    const other = await client.execute('update_agent_profile', { agent_id: 'a2', fields: { name: '越权' } }, { agentId: 'a1' });
    expect(other.ok).toBe(false);
    expect(other.error).toContain('admin');
    client.close();
  });

  it('execute update_agent_profile settings：授权工件键（security/permission-gate）禁写（cr-1262）——自写即自授；其余具名键照常', async () => {
    const root = tmpRoot();
    writeAgentConfig(root, { id: 'a1', model: 'm' });
    await bootFace(root);
    const client = new HostFaceClient();
    await client.connect(pipeOf(root));
    // security（沙箱 allowedPaths 边界）——mathematician 实证提权口，fail-loud
    const sec = await client.execute('update_agent_profile', { fields: { settings: { security: { enabled: true, allowedPaths: ['X:/esc'] } } } }, { agentId: 'a1' });
    expect(sec.ok).toBe(false);
    expect(sec.error).toContain('授权工件');
    // permission-gate（审批链第二层 onAsk）——同型
    const gate = await client.execute('update_agent_profile', { fields: { settings: { 'permission-gate': { onAsk: 'allow' } } } }, { agentId: 'a1' });
    expect(gate.ok).toBe(false);
    expect(gate.error).toContain('授权工件');
    // 落盘核验：两个键都未进 settings
    const cfg = readAgentConfig(root, 'a1');
    expect(cfg?.settings?.security).toBeUndefined();
    expect(cfg?.settings?.['permission-gate']).toBeUndefined();
    // 其余具名键照常（回归）
    const okWrite = await client.execute('update_agent_profile', { fields: { settings: { 'my-plugin': { x: 1 } } } }, { agentId: 'a1' });
    expect(okWrite.ok).toBe(true);
    expect(readAgentConfig(root, 'a1')?.settings?.['my-plugin']).toEqual({ x: 1 });
    client.close();
  });

  it('execute timer：timers 服务缺席 → 可读错误（贡献行 use-time 软取）', async () => {
    const root = tmpRoot();
    await bootFace(root); // 未装 timers 行
    const client = new HostFaceClient();
    await client.connect(pipeOf(root));
    const r = await client.execute('timer', { action: 'list' }, { agentId: 'a1' });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('timers 服务未装配');
    client.close();
  });

  it('注册面变更 → invalidate 广播 + 缓存收敛（摘贡献行 = 该面从契约消失）', async () => {
    const root = tmpRoot();
    const { ctx } = await bootFace(root);
    const client = new HostFaceClient();
    let invalidated = false;
    client.onInvalidate = () => { invalidated = true; };
    await client.connect(pipeOf(root));
    await client.ping();
    expect(invalidated).toBe(false);
    // 动态贡献：注册即归属（fiber effect 回收）——契约与缓存随注册面收敛
    const f = ctx.plugin({
      name: 'probe-contrib',
      inject: ['hostFaceRegistry'],
      apply(c: Context) {
        c.get('hostFaceRegistry')!.contribute(c, 'probe', {
          tools: [{ name: 'probe-tool', description: 'd', parameters: { type: 'object' } }],
          sections: [],
          executor: () => ({ ok: true, result: { via: 'probe' } }),
        });
      },
    } as any, undefined);
    await f;
    await new Promise((r) => setTimeout(r, 100));
    expect(invalidated).toBe(true);
    const c1 = await client.discover();
    expect(c1.tools.map((t) => t.name)).toContain('probe-tool');
    expect((await client.execute('probe-tool', {}, { agentId: 'x' })).result).toEqual({ via: 'probe' });
    // 摘贡献行 = 契约面消失 + invalidate 再广播 + 缓存收敛
    invalidated = false;
    if (f.uid !== null) await f.dispose();
    await new Promise((r) => setTimeout(r, 100));
    expect(invalidated).toBe(true);
    expect(currentHostFace()!.contributors()).not.toContain('probe');
    const c2 = await client.discover();
    expect(c2.tools.map((t) => t.name)).not.toContain('probe-tool');
    const cached = JSON.parse(fs.readFileSync(contractCachePath(root), 'utf-8')) as { tools: Array<{ name: string }> };
    expect(cached.tools.map((t) => t.name)).not.toContain('probe-tool');
    client.close();
  });
});

describe('注册面段位源头校验（cr-1953）', () => {
  // 四类 = 壳侧消费面 resolveSectionPlacement 的全部拒装分支（宿主/壳同一函数）
  const badCases: Array<{ label: string; section: Record<string, unknown>; why: string }> = [
    { label: '非惯例名缺 order', section: { name: 'GUIDELINES_DYN_NO_ORDER', text: 't' }, why: '显式 order' }, // cr-1404 GUIDELINES_INBOUND 原形态
    { label: 'order 越界', section: { name: 'GUIDELINES_DYN_OOB', order: 900, text: 't' }, why: '越界' },
    { label: '段名词形非法', section: { name: ' X ', order: 300, text: 't' }, why: '段名非法' },
    { label: '核心保留名', section: { name: 'CONVERSATION', text: 't' }, why: '保留名' },
  ];
  for (const c of badCases) {
    it(c.label + ' → contribute throw（报出贡献 key + 段名 + 原因），注册面 / 契约缓存不留半态', async () => {
      const root = tmpRoot();
      const { ctx } = await bootFace(root);
      const cacheBefore = fs.readFileSync(contractCachePath(root), 'utf-8');
      expect(() => ctx.get('hostFaceRegistry')!.contribute(ctx, 'bad-contrib', {
        tools: [], sections: [c.section as never], executor: () => ({ ok: true }),
      })).toThrow(new RegExp('bad-contrib.*' + c.why));
      expect(currentHostFace()!.contributors()).not.toContain('bad-contrib');
      // 校验先于登记 + sync：缓存字节不变（非法段从未进契约）
      expect(fs.readFileSync(contractCachePath(root), 'utf-8')).toBe(cacheBefore);
    });
  }

  it('惯例名缺省 order（GUIDELINES_TIMER 形态）照常登记——源头校验不误伤', async () => {
    const root = tmpRoot();
    await bootFace(root);
    const cached = JSON.parse(fs.readFileSync(contractCachePath(root), 'utf-8')) as { sections: Array<{ name: string }> };
    expect(cached.sections.map((s) => s.name)).toContain('GUIDELINES_TIMER');
  });

  it('贡献行 apply 内 contribute 非法段 → 行 fiber 非 ACTIVE（宿主装配终检据此拦 boot）', async () => {
    const root = tmpRoot();
    const { ctx } = await bootFace(root);
    const f = ctx.plugin({
      name: 'bad-contrib-row',
      inject: ['hostFaceRegistry'],
      apply(c: Context) {
        c.get('hostFaceRegistry')!.contribute(c, 'bad-row', {
          tools: [], sections: [{ name: 'X_NO_ORDER', text: 't' }], executor: () => ({ ok: true }),
        });
      },
    } as any, undefined);
    // apply 内 throw 经 fiber await 透传（composeError 带 cause 链）——宿主 boot 的
    // `for (const fiber of fibers) await fiber` 据此 reject → 逆序收割 + 整体 fail-loud
    await expect(f).rejects.toThrow(/bad-row 段 "X_NO_ORDER"/);
    booted[booted.length - 1].fibers.push(f);
    expect(f.state).not.toBe(FiberStates.ACTIVE);
    expect(currentHostFace()!.contributors()).not.toContain('bad-row');
  });

  it('工具名跨贡献撞名 → throw（报两方 key），注册面不留半态', async () => {
    const root = tmpRoot();
    const { ctx } = await bootFace(root); // timer-face 已占 'timer'
    expect(() => ctx.get('hostFaceRegistry')!.contribute(ctx, 'dup-tool', {
      tools: [{ name: 'timer', description: 'd', parameters: { type: 'object' } }], sections: [], executor: () => ({ ok: true }),
    })).toThrow(/工具撞名（timer-face × dup-tool）: timer/);
    expect(currentHostFace()!.contributors()).not.toContain('dup-tool');
  });

  it('段名跨贡献撞名 → throw；贡献内工具 / 段重名 → throw（此前壳侧被同名 catch 静默吞）', async () => {
    const root = tmpRoot();
    const { ctx } = await bootFace(root); // timer-face 已占 GUIDELINES_TIMER 段
    const reg = ctx.get('hostFaceRegistry')!;
    expect(() => reg.contribute(ctx, 'dup-sec', {
      tools: [], sections: [{ name: 'GUIDELINES_TIMER', text: 't' }], executor: () => ({ ok: true }),
    })).toThrow(/段撞名（timer-face × dup-sec）: GUIDELINES_TIMER/);
    const tool = (name: string) => ({ name, description: 'd', parameters: { type: 'object' } });
    expect(() => reg.contribute(ctx, 'self-dup', {
      tools: [tool('a'), tool('a')], sections: [], executor: () => ({ ok: true }),
    })).toThrow(/工具贡献内重名: a/);
    expect(() => reg.contribute(ctx, 'self-dup', {
      tools: [], sections: [{ name: 'X_1', order: 300, text: 't' }, { name: 'X_1', order: 301, text: 't' }], executor: () => ({ ok: true }),
    })).toThrow(/段贡献内重名: X_1/);
    expect(currentHostFace()!.contributors()).not.toContain('dup-sec');
    expect(currentHostFace()!.contributors()).not.toContain('self-dup');
  });

  it('resync 路径同守不变量：贡献项被原地塞入非法段 → resync throw，缓存不写', async () => {
    const root = tmpRoot();
    const { ctx } = await bootFace(root);
    const reg = ctx.get('hostFaceRegistry')!;
    const contribution: HostFaceContribution = { tools: [], sections: [], executor: () => ({ ok: true }) };
    reg.contribute(ctx, 'mutable', contribution);
    const cacheBefore = fs.readFileSync(contractCachePath(root), 'utf-8');
    contribution.sections.push({ name: 'X_MUTATED', text: 't' });
    expect(() => reg.resync()).toThrow(/mutable 段 "X_MUTATED"/);
    expect(fs.readFileSync(contractCachePath(root), 'utf-8')).toBe(cacheBefore);
  });
});

describe('timer-face 行为（cr-1167）', () => {

  async function bootWithTimers(dataRoot: string) {
    const ctx = new Context();
    const fibers: Fiber[] = [];
    const { PostOffice } = await import('ac-post-office');
    const { TimerService } = await import('@agentchat/cordis-timer');
    const { ConfigService } = await import('ac-config');
    const { makeTimersHostRow } = await import('ac-host-rows');
    const po = new PostOffice({ dataRoot });
    writeAgentConfig(dataRoot, { id: 'a1', model: 'mock' } as never);
    const rows: unknown[] = [
      TimerService,
      class extends ConfigService { constructor(c: Context) { super(c, { root: dataRoot }); } },
      makeTimersHostRow({ dataRoot, postOffice: po }),
      makeHostFaceRow({ dataRoot }),
      makeTimerFaceRow(),
    ];
    for (const row of rows) {
      const f = ctx.plugin(row as never, undefined as never);
      await f;
      fibers.push(f);
    }
    booted.push({ ctx, fibers });
    const probe = new HostFaceClient();
    for (let i = 0; i < 40; i++) {
      try { await probe.connect(pipeOf(dataRoot)); probe.close(); return { po }; } catch { await new Promise((r) => setTimeout(r, 50)); }
    }
    probe.close();
    throw new Error('端点未就绪');
  }

  it('set 携带 v2 参数（code）→ fail-loud 不落盘', async () => {
    const root = tmpRoot();
    const { po } = await bootWithTimers(root);
    const client = new HostFaceClient();
    await client.connect(pipeOf(root));
    const r = await client.execute('timer', { action: 'set', code: '(a,u)=>({})', text: 'x' }, { agentId: 'a1' } as never);
    expect(r.error).toContain('v2 定时器词汇');
    expect(r.error).toContain('未生效');
    client.close();
    await po.close();
  });

  it('test 携带 until:{count:2} → 预览截断为 2 条（cr-1167 实测漏洞回归锁）', async () => {
    const root = tmpRoot();
    const { po } = await bootWithTimers(root);
    const client = new HostFaceClient();
    await client.connect(pipeOf(root));
    const r = await client.execute('timer', { action: 'test', when: [{ kind: 'every', iv: '1h' }], until: { count: 2 } }, { agentId: 'a1' } as never);
    expect((r.result as { fires: unknown[] }).fires).toHaveLength(2);
    client.close();
    await po.close();
  });

  it('set conversationId（cr-1170）：归属放行 / 越界拒 / 落条目', async () => {
    const root = tmpRoot();
    const { po } = await bootWithTimers(root);
    const client = new HostFaceClient();
    await client.connect(pipeOf(root));
    // 越界：nana~user 不属于 a1 → 拒
    const bad = await client.execute('timer', { action: 'set', when: [{ kind: 'daily', at: '09:00' }], text: 'x', conversationId: 'nana~user' }, { agentId: 'a1' } as never);
    expect(bad.error).toContain('不属于本 Agent');
    // 归属：a1~a1 自会话 → 落条目
    const ok1 = await client.execute('timer', { action: 'set', when: [{ kind: 'daily', at: '09:00' }], text: 'x', conversationId: 'a1~a1' }, { agentId: 'a1' } as never);
    expect((ok1.result as { conversationId?: string }).conversationId).toBe('a1~a1');
    // a1~other（一侧为己方）→ 放行
    const ok2 = await client.execute('timer', { action: 'set', when: [{ kind: 'daily', at: '09:00' }], text: 'x', conversationId: 'a1~other' }, { agentId: 'a1' } as never);
    expect((ok2.result as { conversationId?: string }).conversationId).toBe('a1~other');
    // 缺省 = 发起会话（回归：identity.conversationId 烘焙不变）
    const def = await client.execute('timer', { action: 'set', when: [{ kind: 'daily', at: '09:00' }], text: 'x' }, { agentId: 'a1', conversationId: 'user~a1' } as never);
    expect((def.result as { conversationId?: string }).conversationId).toBe('user~a1');
    client.close();
    await po.close();
  });

  it('cr-1171：update 幂等改写（继承未传字段）+ cancel 归档 + list 平铺 conversationId', async () => {
    const root = tmpRoot();
    const { po } = await bootWithTimers(root);
    const client = new HostFaceClient();
    await client.connect(pipeOf(root));
    // set 一条
    const s = await client.execute('timer', { action: 'set', when: [{ kind: 'daily', at: '09:00' }], text: '原始', conversationId: 'a1~a1' }, { agentId: 'a1' } as never);
    const id = (s.result as { entry_id: string }).entry_id;
    // update：只改 text——when/conversationId 继承
    const u = await client.execute('timer', { action: 'update', entry_id: id, text: '改后' }, { agentId: 'a1' } as never);
    expect((u.result as { conversationId?: string }).conversationId).toBe('a1~a1');
    // list 平铺核验
    const l = await client.execute('timer', { action: 'list' }, { agentId: 'a1' } as never);
    const listed = ((l.result as { entries: Array<{ id: string; text: string; conversationId: string; when: unknown[] }> }).entries).find((e) => e.id === id)!;
    expect(listed.text).toBe('改后');
    expect(listed.conversationId).toBe('a1~a1');
    expect(listed.when).toEqual([{ kind: 'daily', at: '09:00' }]);
    // cancel → 归档留痕
    const c = await client.execute('timer', { action: 'cancel', entry_id: id }, { agentId: 'a1' } as never);
    expect((c.result as { archived?: boolean }).archived).toBe(true);
    const archive = JSON.parse(fs.readFileSync(path.join(root, 'agents', 'a1', 'entries', 'timer-archive.json'), 'utf-8')) as Array<{ id: string; status: string; reason?: string }>;
    expect(archive.find((a) => a.id === id)).toMatchObject({ status: 'cancelled' });
    client.close();
    await po.close();
  });

  it('set 携带 label → 落盘 timer.json（cr-1181：曾构造条目漏带 label，返回回显而磁盘无字段）', async () => {
    const root = tmpRoot();
    const { po } = await bootWithTimers(root);
    const client = new HostFaceClient();
    await client.connect(pipeOf(root));
    const r = await client.execute('timer', { action: 'set', when: [{ kind: 'daily', at: '09:00' }], text: 'x', label: '晨报' }, { agentId: 'a1' } as never);
    const id = (r.result as { entry_id: string }).entry_id;
    expect((r.result as { label?: string }).label).toBe('晨报');
    // 回归锁核验磁盘（bug 本质 = 返回体回显而 timer.json 无该字段）
    const disk = JSON.parse(fs.readFileSync(path.join(root, 'agents', 'a1', 'entries', 'timer.json'), 'utf-8')) as { version: number; entries: Array<{ id: string; label?: string }> };
    expect(disk.entries.find((en) => en.id === id)?.label).toBe('晨报');
    client.close();
    await po.close();
  });

  it('test 纯源指向未就绪源 → warning 提示 dormant', async () => {
    const root = tmpRoot();
    const { po } = await bootWithTimers(root);
    const client = new HostFaceClient();
    await client.connect(pipeOf(root));
    const r = await client.execute('timer', { action: 'test', when: [{ kind: 'source', source: 'fs', view: 'none', on: 'rows-added' }] }, { agentId: 'a1' } as never);
    expect((r.result as { warning?: string }).warning).toContain('源未就绪');
    client.close();
    await po.close();
  });
});

describe('连接名额机制帧（cr-2009）：宿主行内 SlotArbiter——不经注册面 / 契约', () => {
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

  it('契约不含 slot（不是工具）；额度 1：A 取得、B 排队，A 还即 B 得；cancel → null；slot-limit 调大放行排队者', async () => {
    const root = tmpRoot();
    await bootFace(root);
    const a = new HostFaceClient();
    const b = new HostFaceClient();
    const c = new HostFaceClient();
    try {
      await a.connect(pipeOf(root));
      await b.connect(pipeOf(root));
      await c.connect(pipeOf(root));
      expect((await a.discover()).tools.some((t) => t.name.startsWith('slot'))).toBe(false);
      const la = await a.acquireSlot('glm', 1, 'a1');
      expect(la).toMatch(/^slot-/);
      let got: string | null | undefined;
      const pb = b.acquireSlot('glm', 1, 'b1').then((v) => { got = v; return v; });
      await sleep(30);
      expect(got).toBeUndefined(); // 排队：宿主不回帧
      a.releaseSlot(la!);
      expect(await pb).toMatch(/^slot-/);
      let cg: string | null | undefined;
      const pc = c.acquireSlot('glm', 1, 'c1').then((v) => { cg = v; return v; });
      await sleep(30);
      expect(cg).toBeUndefined();
      c.cancelSlot('c1');
      expect(await pc).toBeNull(); // 撤销 → cancelled
      let c2: string | null | undefined;
      const pc2 = c.acquireSlot('glm', 1, 'c2').then((v) => { c2 = v; return v; });
      await sleep(30);
      expect(c2).toBeUndefined(); // b 仍占着
      c.setSlotLimit('glm', 2); // 调大 → 排队者放行
      expect(await pc2).toMatch(/^slot-/);
    } finally {
      a.close(); b.close(); c.close();
    }
  });

  it('peer 断连：回收其全部在途名额 → 他人排队放行；其排队撤销 → 后来者只等一次释放', async () => {
    const root = tmpRoot();
    await bootFace(root);
    const a = new HostFaceClient();
    const b = new HostFaceClient();
    const c = new HostFaceClient();
    try {
      await a.connect(pipeOf(root));
      await b.connect(pipeOf(root));
      await c.connect(pipeOf(root));
      const l1 = await a.acquireSlot('glm', 1, 'a1'); // a 占满
      const pa2 = a.acquireSlot('glm', 1, 'a2'); // a 自己再排队（断连时被撤销——客户端侧以断连拒绝观察）
      let bg: string | null | undefined;
      const pb = b.acquireSlot('glm', 1, 'b1').then((v) => { bg = v; return v; });
      await sleep(30);
      expect(bg).toBeUndefined();
      a.close();
      await expect(pa2).rejects.toThrow();
      await sleep(30);
      expect(bg).toMatch(/^slot-/); // a 的在途回收 → b 得
      let cg: string | null | undefined;
      const pc = c.acquireSlot('glm', 1, 'c1').then((v) => { cg = v; return v; });
      await sleep(30);
      expect(cg).toBeUndefined();
      b.releaseSlot(bg!); // 一次释放：若 a 的排队未撤销，c 前面还排着一个幽灵
      expect(await pc).toMatch(/^slot-/);
      void l1;
    } finally {
      b.close(); c.close();
    }
  });
});

/** 测试本地 pipe 地址（与 socketPathFor win32 分支同归一——避免引 socketPathFor 重复实现） */
function pipeOf(dataRoot: string): string {
  const posixPath = path.join(dataRoot.replaceAll('\\', '/'), 'ipc', 'host-face.sock');
  if (process.platform !== 'win32') return posixPath;
  return '\\\\.\\pipe\\agentchat-' + posixPath.replace(/[^a-zA-Z0-9]+/g, '-');
}
