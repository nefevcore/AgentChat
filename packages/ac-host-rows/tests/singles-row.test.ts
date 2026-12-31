// ============================================================
// singles-row.test.ts —— 宿主独立会话行（标题面两半）：
// ① 标题请求受理（壳侧 auto-title 行 → 信封 → 本行 write-if-absent 落盘
//    + singles/updated 广播）；② 派生标题兜底（用户行优先 / CRLF 剥尾 /
//    日期快照行跳过 / 上限 24 字）。数据根恒 sandbox（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { makeSinglesHostRow, migrateLegacyPrefixSnapshots, HostServiceDesk } from '../src/index.ts';
import { writeAgentConfig } from 'ac-agents-core';
import type { Envelope } from 'ac-envelope-core';

const ROOT = path.join('sandbox', 'test-singles-title-' + process.pid);
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

type Receiver = (env: Envelope) => Promise<{ ack: string; fresh: boolean }>;
type Handler = (params: unknown) => unknown;

/** agent 域会话目录（消息流单源，只认 agents 域） */
function sessionDir(id: string): string {
  return path.join(ROOT, 'agents', 'alpha', 'sessions', id);
}

/** 元数据新落点（数据分层第二层：meta/sessions/<sid>.json） */
function metaFile(id: string): string {
  return path.join(ROOT, 'meta', 'sessions', id + '.json');
}

/** 短名 → 确定性 uuid 形会话键（词汇锁：singles 会话 id 恒 uuid 形） */
function sidOf(name: string): string {
  let h = '';
  for (let i = 0; i < name.length; i++) h += name.charCodeAt(i).toString(16).padStart(2, '0');
  h = (h + '0'.repeat(32)).slice(0, 32);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

/** participants = 账本头名册（用户会话判据的事实源：缺省用户会话 [alpha, user]；
 *  子 Agent 任务 [alpha, parent] / Agent 间任务 [alpha, other] 传覆盖） */
function seedLedger(id: string, rows: Array<Record<string, unknown>>, participants: string[] = ['user', 'alpha']): void {
  const dir = sessionDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const lines = [{ type: 'session-header', version: 1, createdAt: '2026-10-24T00:00:00.000Z', participants, kind: participants.includes('user') ? 'user' : 'private' }];
  const body = rows.map((r, i) => ({ role: 'agent', message_id: id + '-' + i, timestamp: Date.parse('2026-10-24T00:00:0') + i + '.000Z', ...r }));
  fs.writeFileSync(path.join(dir, 'messages.jsonl'), [...lines, ...body].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
}

type SessionIndexFace = { messagesCatalog(): Array<{ conv: string; size: number; mtimeMs: number }> };

/** 收集器窄形（sweep 由用例直投——底座调度 / 报告不在此测） */
interface GcCollectorLike {
  name: string;
  sweep(ctx: { dataRoot: string; dryRun: boolean; now: number }): Promise<Record<string, unknown>>;
}
/** GC 底座桩：注册面捕获 */
interface GcStub { collectors: Map<string, GcCollectorLike> }
interface BootExtras {
  /** 全局层设置读面桩（config 行）：键 = 设置单元名（settings.<unit> 的 <unit> 段）→ 单元对象 */
  settings?: Record<string, unknown>;
  /** gc 服务在场（缺席 = 注册 fiber 挂起——gc 行摘除形态，行照常激活） */
  gc?: GcStub;
}

function boot(withDesk: boolean, sessionIndex?: SessionIndexFace, extras: BootExtras = {}) {
  const handlers = new Map<string, Handler>();
  const frames: Array<{ type: string; args?: unknown }> = [];
  const desk = new HostServiceDesk();
  const web = {
    registerRpc: (method: string, handler: Handler) => { handlers.set(method, handler); },
    broadcast: (type: string, data?: unknown) => { frames.push({ type, ...(data as { args?: unknown }) }); },
  };
  const plugin = makeSinglesHostRow({ dataRoot: ROOT, ...(withDesk ? { desk } : {}) }) as unknown as { apply(ctx: unknown): void };
  // 桩 ctx：webServer + get + 最小事件面（conv-settings/updated 订阅——cordis on 形状）
  // 桩补 effect（cordis 副作用面——立即执行，清理函数不收）与静默 logger
  const silentLogger = { info: () => {}, warn: () => {}, error: () => {} };
  const configStub = extras.settings === undefined ? undefined : { get: (key: string) => extras.settings?.[key.replace(/^settings\./, '')] };
  const gcStub = extras.gc;
  plugin.apply({
    webServer: web,
    get: (k: string) => (k === 'sessionIndex' ? sessionIndex ?? undefined : k === 'config' ? configStub : k === 'logger' ? silentLogger : undefined),
    on: () => {},
    effect: (fn: () => unknown) => { fn(); },
    // scoped inject 桩：依赖在场即同步回调，缺席 = 挂起不回调（真 fiber 语义见 singles-gc-wiring.test.ts）
    inject: (deps: string[], cb: (scoped: unknown) => void) => {
      if (deps.includes('gc') && gcStub === undefined) return { dispose: async () => {} };
      cb({ get: (k: string) => (k === 'gc' && gcStub !== undefined
        ? { register: (c: GcCollectorLike) => { gcStub.collectors.set(c.name, c); return () => { gcStub.collectors.delete(c.name); }; } }
        : undefined) });
      return { dispose: async () => {} };
    },
    logger: silentLogger,
  });
  /** title.set 服务帧直投（request 档） */
  const send = (payload: Record<string, unknown>) => desk.handle({ svc: 'title.set', reqId: 'title-req', payload }, null);
  /** session.register 服务帧直投 */
  const register = (payload: Record<string, unknown>) => desk.handle({ svc: 'session.register', reqId: 'reg-req', payload }, null);
  return { handlers, frames, send, register, gc: gcStub };
}

describe('快照按时间 GC（宿主 apply 启动钩子；异步分片）', () => {
  const seedSnap = (conv: string, ageDays: number): void => {
    const d = path.join(ROOT, 'file-snapshots', encodeURIComponent(conv));
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, encodeURIComponent(path.join(ROOT, 'f.ts')) + '.meta.json'),
      JSON.stringify({ existed: false, capturedAt: Date.now() - ageDays * 86400_000 }), 'utf-8');
    // 预判面：生产中超龄目录的 mtime 必旧（快照落在文件侧，目录项此后不变）
    const ts = (Date.now() - ageDays * 86400_000) / 1000;
    fs.utimesSync(d, ts, ts);
  };

  it('启动即清超龄会话目录（缺省 30 天）；窗口内保留', async () => {
    seedSnap('conv~old', 45);
    seedSnap('conv~fresh', 3);
    boot(false);
    await vi.waitFor(() => {
      expect(fs.existsSync(path.join(ROOT, 'file-snapshots', encodeURIComponent('conv~old')))).toBe(false);
    });
    expect(fs.existsSync(path.join(ROOT, 'file-snapshots', encodeURIComponent('conv~fresh')))).toBe(true);
  });
});

const titleRequest = (conversationId: string, title: string): Record<string, unknown> => ({
  conversationId,
  title,
  agent: 'alpha',
});

describe('标题请求受理', () => {
  it('落盘 session.json（元数据取派生值）+ singles/updated 广播', async () => {
    // 对端行在场 → agentId 由派生面带入 session.json（纯增量不迁移）
    seedLedger(sidOf('s1'), [{ agent_id: 'alpha', content: 'Agent 开场白' }, { agent_id: 'user', content: '首条用户消息' }]);
    const h = boot(true);
    const out = await h.send(titleRequest(sidOf('s1'), '重建会话标题面')) as { ok: boolean; result?: { applied?: boolean } };
    expect(out.ok).toBe(true);
    expect(out.result?.applied).toBe(true);
    const meta = JSON.parse(fs.readFileSync(metaFile(sidOf('s1')), 'utf-8')) as Record<string, unknown>;
    expect(meta).toMatchObject({ id: sidOf('s1'), title: '重建会话标题面', status: 'active', agentId: 'alpha' });
    expect(h.frames.at(-1)).toMatchObject({ type: 'singles/updated' });
    expect((h.frames.at(-1)!.args as unknown[])[1]).toBe('updated');
    // 派生面已被 meta 覆盖（列表回显 = 生成标题）
    const list = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; title?: string }> };
    expect(list.singles.find((s) => s.id === sidOf('s1'))?.title).toBe('重建会话标题面');
  });

  it('write-if-absent：已有标题（用户手改/fork 继承）不被覆盖', async () => {
    seedLedger(sidOf('s2'), [{ agent_id: 'user', content: '首条用户消息' }]);
    fs.mkdirSync(path.dirname(metaFile(sidOf('s2'))), { recursive: true });
    fs.writeFileSync(metaFile(sidOf('s2')), JSON.stringify({ id: sidOf('s2'), title: '手改标题' }), 'utf-8');
    const h = boot(true);
    await h.send(titleRequest(sidOf('s2'), '生成标题'));
    const meta = JSON.parse(fs.readFileSync(metaFile(sidOf('s2')), 'utf-8')) as Record<string, unknown>;
    expect(meta.title).toBe('手改标题');
    expect(h.frames).toHaveLength(0); // 未变更 = 不广播
  });

  it('非法 payload fail-loud（desk handler 抛错 → ok:false 回执——调用方明确失败）', async () => {
    seedLedger(sidOf('s3'), [{ agent_id: 'user', content: 'x' }]);
    const h = boot(true);
    const out = await h.send(titleRequest(sidOf('s3'), '   ')) as { ok: boolean; error?: string };
    expect(out.ok).toBe(false);
    expect(out.error).toContain('标题请求非法');
  });

  it('无收信面（inbox 缺省）→ 行照常装配，singles/* RPC 不受影响', async () => {
    seedLedger(sidOf('s4'), [{ agent_id: 'user', content: '首条用户消息' }]);
    const h = boot(false);
    const list = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; title?: string }> };
    expect(list.singles.find((s) => s.id === sidOf('s4'))?.title).toBe('首条用户消息');
  });
});

describe('session.json 迁居 meta/sessions/（数据分层）', () => {
  it('写侧只写 meta/sessions/<sid>.json（agent 域目录无元数据文件）', async () => {
    seedLedger(sidOf('mv-1'), [{ agent_id: 'user', content: '迁居会话' }]);
    const h = boot(true);
    await h.send(titleRequest(sidOf('mv-1'), '迁居标题'));
    expect(JSON.parse(fs.readFileSync(metaFile(sidOf('mv-1')), 'utf-8'))).toMatchObject({ id: sidOf('mv-1'), title: '迁居标题' });
    expect(fs.existsSync(path.join(sessionDir(sidOf('mv-1')), 'session.json'))).toBe(false);
  });

  it('viewer 旧位 session.json 不被读：meta 单源，标题走账本派生', async () => {
    seedLedger(sidOf('mv-2'), [{ agent_id: 'user', content: '存量会话' }]);
    fs.mkdirSync(path.join(ROOT, 'viewer', 'sessions', sidOf('mv-2')), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'viewer', 'sessions', sidOf('mv-2'), 'session.json'), JSON.stringify({ id: sidOf('mv-2'), title: '旧位标题', status: 'active', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }), 'utf-8');
    const h = boot(false);
    // 读面：旧位置不生效（标题走账本派生）
    const list = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; title?: string }> };
    expect(list.singles.find((s) => s.id === sidOf('mv-2'))?.title).toBe('存量会话');
  });

  it('delete 摘除 meta 元数据 + agent 域账本 + 会话快照 + conv-settings + 前缀快照（级联，清单单源）', async () => {
    seedLedger(sidOf('mv-3'), [{ agent_id: 'user', content: '待删' }]);
    // 预置快照目录（模拟工具写路径落下的首见快照）
    const snapDir = path.join(ROOT, 'file-snapshots', encodeURIComponent(sidOf('mv-3')));
    fs.mkdirSync(snapDir, { recursive: true });
    fs.writeFileSync(path.join(snapDir, 'a.ts.meta.json'), '{}', 'utf-8');
    // cr-2231 实锤残留：ChatInput 发送边界写的会话键（approval / toolMode 等，
    // 非 model）与首 run 物化的前缀快照——此前只置空 model，其余随会话永久留存
    const convFile = path.join(ROOT, 'meta', 'conv-settings', sidOf('mv-3') + '.json');
    fs.mkdirSync(path.dirname(convFile), { recursive: true });
    fs.writeFileSync(convFile, JSON.stringify({ toolMode: 'tc-programmatic', browserTier: 'inject', approval: 'allow-full' }), 'utf-8');
    const legacyConvFile = path.join(ROOT, 'conv-settings', sidOf('mv-3') + '.json');
    fs.mkdirSync(path.dirname(legacyConvFile), { recursive: true });
    fs.writeFileSync(legacyConvFile, JSON.stringify({ model: 'x@y' }), 'utf-8');
    const prefixSnap = path.join(ROOT, 'meta', 'prefix-snapshots', sidOf('mv-3') + '.json');
    fs.mkdirSync(path.dirname(prefixSnap), { recursive: true });
    fs.writeFileSync(prefixSnap, JSON.stringify({ version: 1 }), 'utf-8');
    // 他人会话的设置不动
    const otherConv = path.join(ROOT, 'meta', 'conv-settings', sidOf('mv-9') + '.json');
    fs.writeFileSync(otherConv, JSON.stringify({ approval: 'ask' }), 'utf-8');
    const h = boot(false); // convSettings 服务缺席（桩 ctx.get 恒 undefined）——级联不依赖服务句柄
    await h.handlers.get('singles/delete')!({ id: sidOf('mv-3') });
    expect(fs.existsSync(metaFile(sidOf('mv-3')))).toBe(false);
    expect(fs.existsSync(sessionDir(sidOf('mv-3')))).toBe(false);
    expect(fs.existsSync(snapDir)).toBe(false); // 快照目录级联清理
    expect(fs.existsSync(convFile)).toBe(false); // 会话设置全键清（不只是 model）
    expect(fs.existsSync(legacyConvFile)).toBe(false); // 兼容窗旧位同清
    expect(fs.existsSync(prefixSnap)).toBe(false); // 前缀快照清
    expect(fs.existsSync(otherConv)).toBe(true);
  });
});

describe('派生标题兜底', () => {
  it('用户行优先于对端行；CRLF 剥尾；日期快照行跳过；超长 24 字 + 省略号', async () => {
    seedLedger(sidOf('d1'), [
      { agent_id: 'alpha', content: 'Agent 先说的开场白' },
      { agent_id: 'user', content: '真正的用户首句\r\n第二行' },
    ]);
    seedLedger(sidOf('d2'), [
      { agent_id: 'user', content: '[当前时间] 2026-10-24 周五' },
      { agent_id: 'user', content: '跳过日期快照后的内容' },
    ]);
    seedLedger(sidOf('d3'), [{ agent_id: 'user', content: '这是一条很长很长的用户消息用来验证二十四字上限与省略号尾巴' }]);
    // 附件路径 / @ 引用开头的消息：材料行筛选跳过引用行（否则标题会全变成同一条仓库路径）
    seedLedger(sidOf('d5'), [{ agent_id: 'user', content: '@docs/cutover/spec.md\n补规格与对账' }]);
    seedLedger(sidOf('d4'), []); // 空会话（只有头行）→ 不进列表
    const h = boot(false);
    const list = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; title?: string }> };
    const titleOf = (id: string) => list.singles.find((s) => s.id === id)?.title;
    expect(titleOf(sidOf('d1'))).toBe('真正的用户首句');
    expect(titleOf(sidOf('d2'))).toBe('跳过日期快照后的内容');
    expect(titleOf(sidOf('d3'))).toHaveLength(25);
    expect(titleOf(sidOf('d3'))!.endsWith('…')).toBe(true);
    expect(titleOf(sidOf('d5'))).toBe('补规格与对账');
    expect(titleOf(sidOf('d4'))).toBeUndefined();
    expect(list.singles.some((s) => s.id === sidOf('d4'))).toBe(false);
  });
});

describe('摘要缓存（size+mtimeMs 失效——写者单源同进程）', () => {
  it('账本追加（size 变）→ 摘要即时失效重算；未变 → 复用（list 两次结果一致）', async () => {
    seedLedger(sidOf('c1'), [{ agent_id: 'user', content: '首句' }]);
    const h = boot(false);
    const first = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; lastActivity?: string; title?: string }> };
    const v1 = first.singles.find((s) => s.id === sidOf('c1'))!;
    expect(v1.title).toBe('首句');
    // 账本追加一行（UserStub 同进程写者形态）：size+mtimeMs 变 → 缓存失效
    fs.appendFileSync(path.join(sessionDir(sidOf('c1')), 'messages.jsonl'),
      JSON.stringify({ role: 'agent', agent_id: 'user', content: '第二句', timestamp: Date.parse('2026-10-25T00:00:00.000Z') }) + '\n', 'utf-8');
    const second = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; lastActivity?: string }> };
    const v2 = second.singles.find((s) => s.id === sidOf('c1'))!;
    expect(v2.lastActivity).toBe('2026-10-25T00:00:00.000Z'); // 追加行被看见——无陈旧缓存
    // 未再写：第三次结果与第二次一致（缓存命中路径行为不变）
    const third = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; lastActivity?: string }> };
    expect(third.singles.find((s) => s.id === sidOf('c1'))!.lastActivity).toBe('2026-10-25T00:00:00.000Z');
  });

  it('账本删空（文件消失）→ 摘要回落 count 0（不进列表）', async () => {
    seedLedger(sidOf('c2'), [{ agent_id: 'user', content: '会消失' }]);
    const h = boot(false);
    let list = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(list.singles.some((s) => s.id === sidOf('c2'))).toBe(true);
    fs.rmSync(path.join(sessionDir(sidOf('c2')), 'messages.jsonl'));
    list = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(list.singles.some((s) => s.id === sidOf('c2'))).toBe(false); // stat 失败 = count 0
  });
});

describe('清单注册表落盘（全视图清单：跨宿主重启复用）', () => {
  it('重挂（重启模拟）后指纹未变即复用注册表；账本变更后重算', async () => {
    seedLedger(sidOf('x1'), [{ agent_id: 'user', content: '索引跨重启' }]);
    await boot(false).handlers.get('singles/list')!({});
    const indexFile = path.join(ROOT, 'meta', 'sessions', '.singles-registry.json'); // 注册表落 meta 层
    expect(fs.existsSync(indexFile)).toBe(true); // 装载对账即落盘注册表
    // 重挂 = 新插件实例（宿主重启形态）：索引文件在场 → 命中复用
    const h2 = boot(false);
    const list2 = await h2.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; title?: string }> };
    expect(list2.singles.find((s) => s.id === sidOf('x1'))?.title).toBe('索引跨重启');
    // 账本追加（跨重启后的真实写）：指纹变 → 重算，新行被看见
    fs.appendFileSync(path.join(sessionDir(sidOf('x1')), 'messages.jsonl'),
      JSON.stringify({ role: 'agent', agent_id: 'user', content: '重启后新句', timestamp: Date.parse('2026-11-01T00:00:00.000Z') }) + '\n', 'utf-8');
    const h3 = boot(false);
    const list3 = await h3.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; lastActivity?: string }> };
    expect(list3.singles.find((s) => s.id === sidOf('x1'))?.lastActivity).toBe('2026-11-01T00:00:00.000Z');
  });

  it('索引文件损坏（非法 JSON / 形状不对）→ 回落空索引全量重算，不炸 list', async () => {
    seedLedger(sidOf('y1'), [{ agent_id: 'user', content: '损坏回落' }]);
    fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', '.singles-registry.json'), '{oops', 'utf-8');
    const h = boot(false);
    const list = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; title?: string }> };
    expect(list.singles.find((s) => s.id === sidOf('y1'))?.title).toBe('损坏回落');
    // 损坏注册表被重算结果覆写（自愈）
    const healed = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'sessions', '.singles-registry.json'), 'utf-8')) as { version: number };
    expect(healed.version).toBe(3); // 代次 3：origin 按账本名册解析
  });

  it('空会话目录（无账本无 meta）不落索引条目；仅 meta 的会话照常列出', async () => {
    fs.mkdirSync(sessionDir(sidOf('z-empty')), { recursive: true }); // 空目录：不进列表也不进索引
    fs.mkdirSync(path.dirname(metaFile(sidOf('z-meta'))), { recursive: true });
    fs.writeFileSync(metaFile(sidOf('z-meta')), JSON.stringify({ id: sidOf('z-meta'), title: '仅元数据', status: 'active', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }), 'utf-8');
    const h = boot(false);
    const list = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(list.singles.some((s) => s.id === sidOf('z-empty'))).toBe(false);
    expect(list.singles.some((s) => s.id === sidOf('z-meta'))).toBe(true);
  });
});
describe('清单注册表（写点维护 + list 零读）', () => {
  it('create/update/delete 写点同步注册表——list 直吐且与盘一致；delete 后重启不复活', async () => {
    fs.mkdirSync(path.join(ROOT, 'agents', 'alpha'), { recursive: true });
    writeAgentConfig(ROOT, { id: 'alpha', name: 'Alpha' }); // v3 写口
    const h = boot(false);
    await h.handlers.get('singles/create')!({ id: sidOf('r1'), agentId: 'alpha' }) as { single: { id: string } };
    await h.handlers.get('singles/update')!({ id: sidOf('r1'), title: '注册表标题' });
    let list = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; title?: string }> };
    expect(list.singles.find((s) => s.id === sidOf('r1'))?.title).toBe('注册表标题');
    // delete → 条目摘除；新 boot（装载对账）不复活
    await h.handlers.get('singles/delete')!({ id: sidOf('r1') });
    list = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(list.singles.some((s) => s.id === sidOf('r1'))).toBe(false);
    const h2 = boot(false);
    const list2 = await h2.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(list2.singles.some((s) => s.id === sidOf('r1'))).toBe(false);
  });

  it('跨 boot 复用：装载后条目在场，外部账本追加（UserStub 形态）list 仍看见新行', async () => {
    seedLedger(sidOf('k1'), [{ agent_id: 'user', content: '首句' }]);
    await boot(false).handlers.get('singles/list')!({});
    const h2 = boot(false); // 重启模拟：注册表复用
    fs.appendFileSync(path.join(sessionDir(sidOf('k1')), 'messages.jsonl'),
      JSON.stringify({ role: 'agent', agent_id: 'user', content: '第二句', timestamp: Date.parse('2026-11-02T00:00:00.000Z') }) + '\n', 'utf-8');
    const list = await h2.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; lastActivity?: string }> };
    expect(list.singles.find((s) => s.id === sidOf('k1'))?.lastActivity).toBe('2026-11-02T00:00:00.000Z');
  });

  it('手工改 meta/sessions/<sid>.json（指纹变）→ 装载复验回源重算，标题不驻留旧值', async () => {
    seedLedger(sidOf('w1'), [{ agent_id: 'user', content: '派生标题' }]);
    await boot(false).handlers.get('singles/list')!({});
    // 外部手改（绕过本行写点）
    fs.writeFileSync(metaFile(sidOf('w1')), JSON.stringify({ id: sidOf('w1'), title: '手改', status: 'active', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-02T00:00:00.000Z' }), 'utf-8');
    const h2 = boot(false);
    const list = await h2.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; title?: string }> };
    expect(list.singles.find((s) => s.id === sidOf('w1'))?.title).toBe('手改');
  });

  it('遗留索引文件（version 1 / .singles-index.json）在场被忽略：注册表仍按账本派生', async () => {
    seedLedger(sidOf('v1'), [{ agent_id: 'user', content: '旧版在场' }]);
    fs.mkdirSync(path.join(ROOT, 'viewer', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'viewer', 'sessions', '.singles-index.json'), JSON.stringify({ version: 1, entries: {} }), 'utf-8');
    const h = boot(false);
    const list = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; title?: string }> };
    expect(list.singles.find((s) => s.id === sidOf('v1'))?.title).toBe('旧版在场');
    expect(fs.existsSync(path.join(ROOT, 'meta', 'sessions', '.singles-registry.json'))).toBe(true); // 注册表落 meta 层
  });
});

describe('指定 id 物化（延迟落盘链路）', () => {
  it('带 id 创建 → 落盘同 id；重复带 id 创建 → 幂等返回现状视图（不重写 meta）', async () => {
    fs.mkdirSync(path.join(ROOT, 'agents', 'alpha'), { recursive: true });
    writeAgentConfig(ROOT, { id: 'alpha', name: 'Alpha' }); // v3 写口
    const h = boot(false);
    const created = await h.handlers.get('singles/create')!({ id: sidOf('fixed-1'), agentId: 'alpha', workspaceId: 'ws1' }) as { single: { id: string; agentId: string; workspaceId?: string } };
    expect(created.single.id).toBe(sidOf('fixed-1'));
    expect(created.single.agentId).toBe('alpha');
    const metaPath = metaFile(sidOf('fixed-1'));
    const meta1 = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
    expect(meta1.workspaceId).toBe('ws1');
    // 幂等重入：已有目录（meta 在场）→ 返回现状视图不重写（updatedAt 不变）
    const again = await h.handlers.get('singles/create')!({ id: sidOf('fixed-1'), agentId: 'alpha' }) as { single: { id: string; updatedAt: string } };
    expect(again.single.id).toBe(sidOf('fixed-1'));
    const meta2 = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>;
    expect(meta2.updatedAt).toBe(meta1.updatedAt);
  });

  it('仅账本在场的 id（消息先行）→ 幂等路径也能返回视图（meta 兜底落盘不丢消息会话）', async () => {
    seedLedger(sidOf('m-only'), [{ agent_id: 'user', content: '消息先到' }]);
    const h = boot(false);
    const r = await h.handlers.get('singles/create')!({ id: sidOf('m-only') }) as { single: { id: string; title?: string } };
    expect(r.single.id).toBe(sidOf('m-only'));
    expect(r.single.title).toBe('消息先到'); // 派生面照常工作
  });

  it('非法 id（路径分隔 / 非 uuid 形）→ fail-loud', async () => {
    const h = boot(false);
    await expect(async () => h.handlers.get('singles/create')!({ id: '../evil' })).rejects.toThrow(/非法/);
    // 词汇锁：对桶键 / 子Agent 键不是 singles 会话键
    await expect(async () => h.handlers.get('singles/create')!({ id: 'admin~tester' })).rejects.toThrow(/非法/);
    await expect(async () => h.handlers.get('singles/create')!({ id: 'sub_1791001449' })).rejects.toThrow(/非法/);
  });
});

describe('singles/list 分页 + 服务端搜索 + singles/ids presence', () => {
  /** 多会话种子：按 lastActivity 时间戳递增（i 越大越新） */
  const seedMany = (n: number, titleOf: (i: number) => string): string[] => {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = sidOf('p' + String(i).padStart(2, '0'));
      ids.push(id);
      const dir = sessionDir(id);
      fs.mkdirSync(dir, { recursive: true });
      const ts = Date.parse('2026-10-01T00:00:00.000Z') + i * 3_600_000;
      fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
        JSON.stringify({ type: 'session-header', version: 1, createdAt: '2026-10-01T00:00:00.000Z', participants: ['user', 'alpha'], kind: 'user' }),
        JSON.stringify({ role: 'user', agent_id: 'user', content: titleOf(i), message_id: id + '-0', timestamp: ts }),
        JSON.stringify({ role: 'agent', agent_id: 'alpha', content: '回复', message_id: id + '-1', timestamp: ts + 1000 }),
      ].join('\n') + '\n', 'utf-8');
    }
    return ids;
  };

  it('limit/offset：按最近活动降序截页 + total/hasMore；limit 缺席 = 全量（旧契约）', async () => {
    const ids = seedMany(7, (i) => '会话 ' + i);
    const h = boot(false);
    const all = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }>; total: number; hasMore: boolean };
    expect(all.singles.length).toBe(7);
    expect(all.total).toBe(7);
    expect(all.hasMore).toBe(false);
    const p1 = await h.handlers.get('singles/list')!({ limit: 3 }) as { singles: Array<{ id: string }>; total: number; hasMore: boolean };
    expect(p1.singles.map((s) => s.id)).toEqual([ids[6], ids[5], ids[4]]); // 最近活动在前
    expect(p1.total).toBe(7);
    expect(p1.hasMore).toBe(true);
    const p2 = await h.handlers.get('singles/list')!({ limit: 3, offset: 3 }) as { singles: Array<{ id: string }>; hasMore: boolean };
    expect(p2.singles.map((s) => s.id)).toEqual([ids[3], ids[2], ids[1]]);
    const p3 = await h.handlers.get('singles/list')!({ limit: 3, offset: 6 }) as { singles: Array<{ id: string }>; hasMore: boolean };
    expect(p3.singles.map((s) => s.id)).toEqual([ids[0]]);
    expect(p3.hasMore).toBe(false);
  });

  it('limit 上限 500（防误传）；offset 越界 = 空页', async () => {
    seedMany(2, (i) => '会话 ' + i);
    const h = boot(false);
    const r = await h.handlers.get('singles/list')!({ limit: 10_000, offset: 100 }) as { singles: unknown[]; hasMore: boolean };
    expect(r.singles).toHaveLength(0);
    expect(r.hasMore).toBe(false);
  });

  it('query：按标题包含匹配（大小写不敏感，含账本派生标题）；total 随过滤', async () => {
    seedMany(3, (i) => ['整理周报', 'Review API', '整理笔记'][i]!);
    const h = boot(false);
    const hit = await h.handlers.get('singles/list')!({ query: '整理' }) as { singles: Array<{ id: string }>; total: number };
    expect(hit.singles.map((s) => s.id)).toEqual([sidOf('p02'), sidOf('p00')]); // 最近活动序
    expect(hit.total).toBe(2);
    const ci = await h.handlers.get('singles/list')!({ query: 'review api' }) as { singles: Array<{ id: string }> };
    expect(ci.singles.map((s) => s.id)).toEqual([sidOf('p01')]);
    const none = await h.handlers.get('singles/list')!({ query: '不存在' }) as { singles: unknown[]; total: number };
    expect(none.singles).toHaveLength(0);
    expect(none.total).toBe(0);
  });

  it('singles/get：在册活跃会话回视图；不在册 / 归档 / 任务会话 = null', async () => {
    const ids = seedMany(2, (i) => '会话 ' + i);
    fs.mkdirSync(path.dirname(metaFile(sidOf('arch'))), { recursive: true });
    fs.writeFileSync(metaFile(sidOf('arch')), JSON.stringify({ id: sidOf('arch'), status: 'archived' }), 'utf-8');
    const h = boot(false);
    const hit = await h.handlers.get('singles/get')!({ id: ids[0] }) as { single: { id: string } | null };
    expect(hit.single?.id).toBe(ids[0]);
    expect((await h.handlers.get('singles/get')!({ id: sidOf('arch') }) as { single: unknown }).single).toBeNull();
    expect((await h.handlers.get('singles/get')!({ id: sidOf('ghost') }) as { single: unknown }).single).toBeNull();
  });

  it('singles/ids：全部活跃用户会话 id（不含视图，分向过滤与 list 同判）；归档/任务会话不入', async () => {
    const ids = seedMany(3, (i) => '会话 ' + i);
    // 一个归档、一个 Agent 发起的任务会话
    fs.mkdirSync(path.dirname(metaFile(sidOf('arch'))), { recursive: true });
    fs.writeFileSync(metaFile(sidOf('arch')), JSON.stringify({ id: sidOf('arch'), status: 'archived' }), 'utf-8');
    const taskSid = sidOf('task');
    fs.mkdirSync(path.dirname(metaFile(taskSid)), { recursive: true });
    fs.writeFileSync(metaFile(taskSid), JSON.stringify({ id: taskSid, status: 'active', origin: 'agent:beta', participants: ['beta', 'alpha'] }), 'utf-8');
    const h = boot(false);
    const r = await h.handlers.get('singles/ids')!({}) as { ids: string[] };
    expect(r.ids.sort()).toEqual([...ids].sort());
  });
});

describe('singles/list 指纹复验走 sessionIndex 账面', () => {
  /** 与 ledgerFingerprint 同公式（测试侧直算——账面值的生产源是 files 表） */
  const fpOf = (id: string): { size: number; mtimeMs: number } | null => {
    let size = 0;
    let mtimeMs = 0;
    let any = false;
    for (const dir of [path.join(ROOT, 'agents', 'alpha', 'sessions', id)]) {
      try {
        const st = fs.statSync(path.join(dir, 'messages.jsonl'));
        size += st.size;
        mtimeMs = Math.max(mtimeMs, st.mtimeMs);
        any = true;
      } catch { /* 该域无 messages 文件 */ }
    }
    return any ? { size, mtimeMs } : null;
  };
  /** 账面快照（构造时冻结——模拟 index 未对账的陈旧态；惰性直算会把
   *  追加后的新 stat 带进账面，测不出「信任账面」语义） */
  const catOf = (ids: string[]): { messagesCatalog(): Array<{ conv: string; size: number; mtimeMs: number }> } => {
    const frozen = ids.flatMap((id) => { const f = fpOf(id); return f ? [{ conv: id, ...f }] : []; });
    return { messagesCatalog: () => frozen.map((r) => ({ ...r })) };
  };

  it('账面未步进（index 陈旧）→ 条目视为未变，不回源重算（信任账面）', async () => {
    seedLedger(sidOf('s1'), [{ agent_id: 'alpha', content: '开场' }, { agent_id: 'user', content: '首条' }]);
    const staleCat = catOf([sidOf('s1')]); // 追加前冻结——模拟 index 未对账的陈旧账面
    const h = boot(false, staleCat);
    const first = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; lastActivity?: string }> };
    expect(first.singles.map((x) => x.id)).toContain(sidOf('s1'));
    // 盘上追加了，但陈旧账面未步进 → list 不触发重算
    fs.appendFileSync(path.join(ROOT, 'agents', 'alpha', 'sessions', sidOf('s1'), 'messages.jsonl'),
      JSON.stringify({ role: 'agent', agent_id: 'alpha', content: '追加行', message_id: 's1-x', timestamp: Date.parse('2026-10-24T09:00:00.000Z') }) + '\n');
    const h2 = boot(false, staleCat); // 重新 boot：registry 落盘复用（装载复验只看 meta mtime）
    const second = await h2.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; lastActivity?: string }> };
    const row = second.singles.find((x) => x.id === sidOf('s1'))!;
    // 追加未进账面 → 摘要未重算（lastActivity 仍是装载时点）
    expect(row.lastActivity).toBe(first.singles.find((x) => x.id === sidOf('s1'))!.lastActivity);
  });

  it('账面步进（size 变化）→ 条目回源重算（lastActivity 前进）', async () => {
    seedLedger(sidOf('s1'), [{ agent_id: 'alpha', content: '开场' }]);
    const h = boot(false, catOf([sidOf('s1')]));
    const first = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; lastActivity?: string }> };
    fs.appendFileSync(path.join(ROOT, 'agents', 'alpha', 'sessions', sidOf('s1'), 'messages.jsonl'),
      JSON.stringify({ role: 'agent', agent_id: 'alpha', content: '追加行', message_id: 's1-x', timestamp: Date.parse('2026-10-24T09:00:00.000Z') }) + '\n');
    // 账面已对账（重新 fpOf = 新 stat）→ list 重算
    const h2 = boot(false, catOf([sidOf('s1')]));
    const second = await h2.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; lastActivity?: string }> };
    expect(second.singles.find((x) => x.id === sidOf('s1'))!.lastActivity).toBe('2026-10-24T09:00:00.000Z');
    expect(first.singles.find((x) => x.id === sidOf('s1'))!.lastActivity).not.toBe('2026-10-24T09:00:00.000Z');
  });

  it('行缺席 → 逐条目 stat 复验回落（外部写仍被看见）', async () => {
    seedLedger(sidOf('s1'), [{ agent_id: 'alpha', content: '开场' }]);
    const h = boot(false); // 无 sessionIndex
    fs.appendFileSync(path.join(ROOT, 'agents', 'alpha', 'sessions', sidOf('s1'), 'messages.jsonl'),
      JSON.stringify({ role: 'agent', agent_id: 'alpha', content: '追加行', message_id: 's1-x', timestamp: Date.parse('2026-10-24T09:00:00.000Z') }) + '\n');
    const out = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string; lastActivity?: string }> };
    expect(out.singles.find((x) => x.id === sidOf('s1'))!.lastActivity).toBe('2026-10-24T09:00:00.000Z');
  });
});
describe('快照分居：旧位残留清空 + 通配不误收', () => {
  const snapDir = () => path.join(ROOT, 'meta', 'prefix-snapshots');
  /** 旧位寄居快照直投（历史落点形态：meta/sessions/<sid>.prefix-snapshot.json） */
  function seedLegacySnapshot(sid: string): void {
    fs.mkdirSync(path.dirname(metaFile(sid)), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', sid + '.prefix-snapshot.json'),
      JSON.stringify({ version: 1, createdAt: '2026-11-14T00:00:00.000Z', sections: [], settingsFingerprint: {} }), 'utf-8');
  }

  it('装载 sweep：旧位 *.prefix-snapshot.json 搬至 meta/prefix-snapshots/<sid>.json，旧位归零', () => {
    seedLegacySnapshot('01a1d4c2-7df9-7161-8fa3-b773f21f3e60');
    boot(false);
    expect(fs.existsSync(path.join(ROOT, 'meta', 'sessions', '01a1d4c2-7df9-7161-8fa3-b773f21f3e60.prefix-snapshot.json'))).toBe(false);
    expect(fs.existsSync(path.join(snapDir(), '01a1d4c2-7df9-7161-8fa3-b773f21f3e60.json'))).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(snapDir(), '01a1d4c2-7df9-7161-8fa3-b773f21f3e60.json'), 'utf-8'))).toMatchObject({ version: 1 });
    // 新位在场时同名残留即清（壳侧早写新位 → 宿主 sweep 只清旧壳留物）
    seedLegacySnapshot('01a1d4c2-7df9-7161-8fa3-b773f21f3e60');
    boot(false);
    expect(fs.existsSync(path.join(ROOT, 'meta', 'sessions', '01a1d4c2-7df9-7161-8fa3-b773f21f3e60.prefix-snapshot.json'))).toBe(false);
  });

  it('新位在场 → 不搬迁，旧位残留清空（壳宿主换代窗口不回滚）', () => {
    fs.mkdirSync(snapDir(), { recursive: true });
    fs.writeFileSync(path.join(snapDir(), 'sid-new.json'), JSON.stringify({ version: 1 }), 'utf-8');
    seedLegacySnapshot('sid-new');
    boot(false);
    expect(fs.readFileSync(path.join(snapDir(), 'sid-new.json'), 'utf-8')).toBe(JSON.stringify({ version: 1 }));
    expect(fs.existsSync(path.join(ROOT, 'meta', 'sessions', 'sid-new.prefix-snapshot.json'))).toBe(false);
  });


  it('单文件搬迁失败不中断整批（活壳持有旧文件——Windows 文件锁场景）', async () => {
    seedLegacySnapshot('sid-lock-1');
    seedLegacySnapshot('sid-lock-2');
    seedLegacySnapshot('sid-lock-3');
    // 注入失败面：首个文件 rename 抛 EPERM（模拟 Windows 文件锁占用）
    let failed = false;
    const realRename = fs.renameSync;
    const fakeFs = {
      readdirSync: fs.readdirSync.bind(fs),
      mkdirSync: fs.mkdirSync.bind(fs),
      existsSync: fs.existsSync.bind(fs),
      rmSync: fs.rmSync.bind(fs),
      renameSync: ((a: fs.PathLike, b: fs.PathLike) => {
        if (!failed && String(a).includes('sid-lock-1')) { failed = true; throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); }
        return realRename(a, b);
      }) as typeof fs.renameSync,
    };
    const res = migrateLegacyPrefixSnapshots(ROOT, fakeFs);
    expect(failed).toBe(true); // 失败确实发生过
    expect(res.moved).toBe(2); // 其余两个照常搬迁
    expect(fs.existsSync(path.join(snapDir(), 'sid-lock-2.json'))).toBe(true);
    expect(fs.existsSync(path.join(snapDir(), 'sid-lock-3.json'))).toBe(true);
    // 失败者留守（下次装载重试）
    expect(fs.existsSync(path.join(ROOT, 'meta', 'sessions', 'sid-lock-1.prefix-snapshot.json'))).toBe(true);
    // 残留对 list 无害：词汇锁排除含点文件名，不产幻影会话
    const h = boot(false);
    const out = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(out.singles.some((s) => s.id.endsWith('.prefix-snapshot'))).toBe(false);
  });
  it('sweep 幂等：二度 boot 旧位仍空（零枚举直通）', () => {
    seedLegacySnapshot('sid-aa');
    boot(false);
    boot(false);
    expect(fs.existsSync(path.join(snapDir(), 'sid-aa.json'))).toBe(true);
    expect(fs.readdirSync(path.join(ROOT, 'meta', 'sessions')).some((n) => n.endsWith('.prefix-snapshot.json'))).toBe(false);
  });

  it('幻影不收：旧位快照在场（迁移前夜形态）→ 不登记 <sid>.prefix-snapshot 假会话', async () => {
    seedLegacySnapshot('01a1b676-e2ac-7935-b201-594631bad288');
    const h = boot(false);
    const out = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(out.singles.some((s) => s.id.endsWith('.prefix-snapshot'))).toBe(false);
    const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'sessions', '.singles-registry.json'), 'utf-8')) as { entries: Record<string, unknown> };
    expect(Object.keys(reg.entries).some((k) => k.endsWith('.prefix-snapshot'))).toBe(false);
  });
});

describe('任务会话登记与清单分向', () => {
  const REG_SID = '0198b2c1-7a2e-7d1e-9f0a-c4e000000001';
  it('session.register 落 meta（origin/participants/system/channel）；幂等不覆盖', async () => {
    const h = boot(true);
    const out = await h.register({
      id: REG_SID, agentId: 'beta', origin: 'agent:alpha', channel: 'qq@847A5B', originConversation: 'user~alpha',
      participants: ['alpha', 'beta'], system: '你是本次任务的执行者', title: '任务标题',
    }) as { ok: boolean; result?: { registered?: boolean; origin?: string } };
    expect(out.ok).toBe(true);
    expect(out.result?.origin).toBe('agent:alpha');
    const meta = JSON.parse(fs.readFileSync(metaFile(REG_SID), 'utf-8')) as Record<string, unknown>;
    expect(meta).toMatchObject({ id: REG_SID, agentId: 'beta', origin: 'agent:alpha', channel: 'qq@847A5B', originConversation: 'user~alpha', participants: ['alpha', 'beta'], system: '你是本次任务的执行者', title: '任务标题' });
    // 幂等：二次登记（不同 system / channel）不覆盖首见固化
    await h.register({ id: REG_SID, agentId: 'beta', origin: 'agent:gamma', channel: 'qq@other', system: '后写的' });
    const again = JSON.parse(fs.readFileSync(metaFile(REG_SID), 'utf-8')) as Record<string, unknown>;
    expect(again.origin).toBe('agent:alpha');
    expect(again.system).toBe('你是本次任务的执行者');
    expect(again.channel).toBe('qq@847A5B');
    expect(again.originConversation).toBe('user~alpha'); // 登记面身份字段同受首见固化保护
    // 视图透传 origin（前端区分「我」/「介入」气泡与输入上下文 chip）
    const view = await h.handlers.get('singles/get')!({ id: REG_SID }) as { single: { origin?: string } | null };
    expect(view.single?.origin).toBe('agent:alpha');
  });

  it('rebind：已登记会话显式 rebind → 重绑服务方 agentId / participants / workspaceId（视图与注册表同步刷新）；身份字段仍固化；无 rebind 不动', async () => {
    const h = boot(true);
    const sid = '0198b2c1-7a2e-7d1e-9f0a-c4e000000009';
    await h.register({ id: sid, agentId: 'admin', origin: 'agent:inbound-qq-main', participants: ['admin'], channel: 'qq@u1' }) as never;
    // 判定者热切换（判定会话 uuid 不变）

    const out = await h.register({ id: sid, agentId: 'admin2', origin: 'agent:inbound-global', participants: ['admin2'], workspaceId: 'ws-hb', rebind: true }) as { result?: { rebound?: boolean; origin?: string } };
    expect(out.result).toMatchObject({ rebound: true, origin: 'agent:inbound-qq-main' }); // origin 首见固化
    const meta = JSON.parse(fs.readFileSync(metaFile(sid), 'utf-8')) as Record<string, unknown>;
    expect(meta).toMatchObject({ agentId: 'admin2', participants: ['admin2'], workspaceId: 'ws-hb', origin: 'agent:inbound-qq-main', channel: 'qq@u1' });
    // 视图 / 清单读面立即反映新判定者（前台树 / 取消协作按它反查）
    const view = await h.handlers.get('singles/get')!({ id: sid }) as { single: { agentId?: string; workspaceId?: string } | null };
    expect(view.single).toMatchObject({ agentId: 'admin2', workspaceId: 'ws-hb' });
    const list = await h.handlers.get('singles/list')!({ all: true }) as { singles: Array<{ id: string; agentId: string }> };
    expect(list.singles.find((s) => s.id === sid)?.agentId).toBe('admin2');
    // 同值重登记（无变化）→ 不 rebound；不带 rebind 的重复登记恒不动服务方
    const same = await h.register({ id: sid, agentId: 'admin2', origin: 'agent:inbound-global', participants: ['admin2'], workspaceId: 'ws-hb', rebind: true }) as { result?: { rebound?: boolean } };
    expect(same.result).not.toHaveProperty('rebound');
    const plain = await h.register({ id: sid, agentId: 'admin3', origin: 'agent:inbound-global' }) as { result?: { rebound?: boolean } };
    expect(plain.result).not.toHaveProperty('rebound');
    expect((JSON.parse(fs.readFileSync(metaFile(sid), 'utf-8')) as { agentId: string }).agentId).toBe('admin2');
  });

  it('判定会话（origin agent:inbound-<key>）缺省标题「判定会话」——不取账本首条对端发言；手改标题 / 任务会话不受影响', async () => {
    const h = boot(true);
    const sid = '0198b2c1-7a2e-7d1e-9f0a-c4e000000002';
    await h.register({ id: sid, agentId: 'beta', origin: 'agent:inbound-qq-main', participants: ['beta'] }) as never;
    // 账本首条对端发言 = 判定者终稿（markdown 标题）——派生标题本会取它
    const dir = path.join(ROOT, 'agents', 'beta', 'sessions', sid);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      JSON.stringify({ type: 'session-header', version: 2, participants: ['beta', 'host'], kind: 'private' }),
      JSON.stringify({ type: 'message', role: 'agent', content: '## 注入场景测试：判定正确', agent_id: 'beta', message_id: 'm1', timestamp: 1 }),
    ].join('\n') + '\n', 'utf-8');
    await h.handlers.get('singles/create')!({ id: sid }) as never; // 幂等物化（已有 meta → 返回现状视图并刷新注册表）
    const view = await h.handlers.get('singles/get')!({ id: sid }) as { single: { title?: string } | null };
    expect(view.single?.title).toBe('判定会话');
  });

  it('origin 非 agent: 前缀 fail-loud；非 uuid id 拒收', async () => {
    const h = boot(true);
    await expect(Promise.resolve(h.register({ id: REG_SID, origin: 'user' }))).resolves.toMatchObject({ ok: false });
    await expect(Promise.resolve(h.register({ id: 'a~b', origin: 'agent:x' }))).resolves.toMatchObject({ ok: false });
  });

  it('singles/list 缺省只列 origin=user（含无 meta 存量桶）；all=true 列全部', async () => {
    seedLedger(sidOf('u1'), [{ agent_id: 'user', content: '用户会话' }]);
    const taskSid = '0198b2c1-7a2e-7d1e-9f0a-c4e000000002';
    seedLedger(taskSid, [{ agent_id: 'alpha', content: '任务会话' }]);
    const h = boot(true);
    await h.register({ id: taskSid, agentId: 'beta', origin: 'agent:alpha', participants: ['alpha', 'beta'] });
    const def = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(def.singles.map((s) => s.id)).toContain(sidOf('u1'));
    expect(def.singles.map((s) => s.id)).not.toContain(taskSid);
    const all = await h.handlers.get('singles/list')!({ all: true }) as { singles: Array<{ id: string }> };
    expect(all.singles.map((s) => s.id)).toContain(taskSid);
  });

  it('title.set 重建 meta 时保留 origin/participants/system', async () => {
    const sid = '0198b2c1-7a2e-7d1e-9f0a-c4e000000003';
    seedLedger(sid, [{ agent_id: 'alpha', content: '任务' }]);
    const h = boot(true);
    await h.register({ id: sid, agentId: 'beta', origin: 'agent:alpha', originConversation: 'user~alpha', participants: ['alpha', 'beta'], system: '覆写' });
    await h.send(titleRequest(sid, '后生成标题'));
    const meta = JSON.parse(fs.readFileSync(metaFile(sid), 'utf-8')) as Record<string, unknown>;
    expect(meta.title).toBe('后生成标题');
    expect(meta.origin).toBe('agent:alpha'); // 未被 title.set 顺手丢掉
    expect(meta.system).toBe('覆写');
    expect(meta.participants).toEqual(['alpha', 'beta']);
    expect(meta.originConversation).toBe('user~alpha'); // 同受重建保留

  });
});

describe('清单分向判据驻留注册表（list 零 meta 盘读）', () => {
  it('origin 随条目落盘（user 缺省归一）；旧表条目（无 origin）装载补读 meta 回填——分向过滤不丢', async () => {
    const TASK_SID = '0198b2c1-7a2e-7d1e-9f0a-c4e000000011';
    seedLedger(sidOf('u1'), [{ agent_id: 'user', content: '用户会话' }]);
    seedLedger(TASK_SID, [{ agent_id: 'alpha', content: '任务会话' }]);
    let h = boot(true);
    await h.register({ id: TASK_SID, agentId: 'beta', origin: 'agent:alpha', participants: ['alpha', 'beta'] });
    const regFile = path.join(ROOT, 'meta', 'sessions', '.singles-registry.json');
    const read = () => (JSON.parse(fs.readFileSync(regFile, 'utf-8')) as { entries: Record<string, { origin?: string }> }).entries;
    expect(read()[sidOf('u1')]?.origin).toBe('user'); // 无 meta 存量桶归一为 user
    expect(read()[TASK_SID]?.origin).toBe('agent:alpha');
    // 模拟旧表形态：剥掉 origin（meta 不动 → metaMtime 复验通过，走补读分支而非回源重建）
    const legacy = JSON.parse(fs.readFileSync(regFile, 'utf-8')) as { version: number; entries: Record<string, { origin?: string }> };
    for (const e of Object.values(legacy.entries)) delete e.origin;
    fs.writeFileSync(regFile, JSON.stringify(legacy), 'utf-8');
    h = boot(true);
    const def = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(def.singles.map((s) => s.id)).toContain(sidOf('u1'));
    expect(def.singles.map((s) => s.id)).not.toContain(TASK_SID);
    expect(read()[TASK_SID]?.origin).toBe('agent:alpha'); // 回填即落盘——下次装载零补读
    expect(read()[sidOf('u1')]?.origin).toBe('user');
  });
});

describe('用户会话判据（账本头名册——uuid 键三态同形）', () => {
  const CHILD_SID = '0198b2c1-7a2e-7d1e-9f0a-c4e000000021';
  const TASK_SID = '0198b2c1-7a2e-7d1e-9f0a-c4e000000022';
  const readReg = () => (JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'sessions', '.singles-registry.json'), 'utf-8')) as { version: number; entries: Record<string, { origin?: string }> });

  it('子 Agent 任务（无 meta，名册 [alpha, parent]）与旧任务会话（meta 有标题无 origin，名册 [alpha, gamma]）→ 缺省不列；all=true 列全部；发起方自名册解析', async () => {
    seedLedger(sidOf('u1'), [{ agent_id: 'user', content: '用户会话' }]);
    seedLedger(CHILD_SID, [{ agent_id: 'alpha', content: '子任务' }], ['alpha', 'parent']);
    seedLedger(TASK_SID, [{ agent_id: 'alpha', content: '任务' }], ['alpha', 'gamma']);
    fs.mkdirSync(path.dirname(metaFile(TASK_SID)), { recursive: true });
    fs.writeFileSync(metaFile(TASK_SID), JSON.stringify({ id: TASK_SID, title: '旧任务标题', status: 'active', createdAt: '2026-11-28T00:00:00.000Z', updatedAt: '2026-11-28T00:00:00.000Z' }), 'utf-8');
    const h = boot(false);
    const def = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(def.singles.map((s) => s.id)).toEqual([sidOf('u1')]);
    const all = await h.handlers.get('singles/list')!({ all: true }) as { singles: Array<{ id: string }> };
    expect(all.singles.map((s) => s.id).sort()).toEqual([CHILD_SID, TASK_SID, sidOf('u1')].sort());
    expect(readReg().entries[CHILD_SID]?.origin).toBe('agent:parent');
    expect(readReg().entries[TASK_SID]?.origin).toBe('agent:gamma');
    expect(readReg().entries[sidOf('u1')]?.origin).toBe('user');
  });

  it('meta 先行的空会话（无账本）= 用户会话；singles/create 显式固化 origin=user', async () => {
    const h = boot(false);
    const created = await h.handlers.get('singles/create')!({}) as { single: { id: string } };
    expect(JSON.parse(fs.readFileSync(metaFile(created.single.id), 'utf-8'))).toMatchObject({ origin: 'user' });
    const def = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(def.singles.map((s) => s.id)).toEqual([created.single.id]);
  });

  it('v2 注册表（origin 缺省归 user 的旧判据）装载时按名册一次性重判——不回源重建摘要、落盘升 v3', async () => {
    seedLedger(CHILD_SID, [{ agent_id: 'alpha', content: '子任务' }], ['alpha', 'parent']);
    const st = fs.statSync(path.join(sessionDir(CHILD_SID), 'messages.jsonl'));
    const summary = { agentId: 'alpha', title: '子任务', lastActivity: '2026-10-24T00:00:00.000Z', count: 1 };
    fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', '.singles-registry.json'), JSON.stringify({
      version: 2,
      entries: { [CHILD_SID]: { size: st.size, mtimeMs: st.mtimeMs, metaMtimeMs: 0, summary, origin: 'user', view: { id: CHILD_SID, agentId: 'alpha', title: '子任务', status: 'active', createdAt: '2026-10-24T00:00:00.000Z', updatedAt: '2026-10-24T00:00:00.000Z' } } },
    }), 'utf-8');
    const h = boot(false);
    const def = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(def.singles).toHaveLength(0);
    expect(readReg().version).toBe(3);
    expect(readReg().entries[CHILD_SID]?.origin).toBe('agent:parent');
    expect(readReg().entries[CHILD_SID]).toMatchObject({ summary }); // 复验一致：只重判分向，摘要未重算
    // 二次装载（v3）：零补判，判据驻留
    boot(false);
    const again = await h.handlers.get('singles/list')!({ all: true }) as { singles: Array<{ id: string }> };
    expect(again.singles.map((s) => s.id)).toContain(CHILD_SID);
  });

  it('singles/create reuse 只复用用户的空会话——session.register 先于首信的任务会话（活跃 + 零行 + 同 Agent）不被当成用户的草稿位', async () => {
    writeAgentConfig(ROOT, { id: 'beta', name: 'Beta' });
    const h = boot(true);
    await h.register({ id: TASK_SID, agentId: 'beta', origin: 'agent:alpha', participants: ['alpha', 'beta'] });
    const reused = await h.handlers.get('singles/create')!({ agentId: 'beta', reuse: true }) as { single: { id: string }; reused?: boolean };
    expect(reused.single.id).not.toBe(TASK_SID);
    expect(reused.reused).toBeUndefined(); // 新建（无用户空会话可复用）
  });
  it('singles/update 与 singles/archive 重建 meta 保留登记面字段（origin/participants/system）', async () => {
    seedLedger(TASK_SID, [{ agent_id: 'alpha', content: '任务' }], ['alpha', 'gamma']);
    const h = boot(true);
    await h.register({ id: TASK_SID, agentId: 'alpha', origin: 'agent:gamma', participants: ['gamma', 'alpha'], system: '覆写' });
    await h.handlers.get('singles/update')!({ id: TASK_SID, title: '改名' });
    await h.handlers.get('singles/archive')!({ id: TASK_SID });
    const meta = JSON.parse(fs.readFileSync(metaFile(TASK_SID), 'utf-8')) as Record<string, unknown>;
    expect(meta).toMatchObject({ title: '改名', status: 'archived', origin: 'agent:gamma', participants: ['gamma', 'alpha'], system: '覆写' });
    // 注册表分向随写点维持——丢 origin 即被当作用户会话
    expect(readReg().entries[TASK_SID]?.origin).toBe('agent:gamma');
  });
});
describe('channel 登记、身份字段保全与存量兼容', () => {
  const CH_SID = '0198b2c1-7a2e-7d1e-9f0a-c4e000000031';
  const metaOf = (id: string): Record<string, unknown> => JSON.parse(fs.readFileSync(metaFile(id), 'utf-8')) as Record<string, unknown>;

  it('channel 缺席不落键（subagent 路径零改动）；空串 / 非字符串视同缺席', async () => {
    const h = boot(true);
    const bare = await h.register({ id: sidOf('ch-bare'), agentId: 'alpha', origin: 'agent:parent', participants: ['parent', 'alpha'] });
    expect((bare as { ok: boolean }).ok).toBe(true);
    expect(metaOf(sidOf('ch-bare'))).not.toHaveProperty('channel');
    await h.register({ id: sidOf('ch-empty'), agentId: 'alpha', origin: 'agent:parent', channel: '' });
    expect(metaOf(sidOf('ch-empty'))).not.toHaveProperty('channel');
    await h.register({ id: sidOf('ch-bad'), agentId: 'alpha', origin: 'agent:parent', channel: 42 });
    expect(metaOf(sidOf('ch-bad'))).not.toHaveProperty('channel');
  });

  it('title.set / singles/update / singles/archive 重建 meta 保留 channel（丢 channel 即丢通道权限入口）', async () => {
    seedLedger(CH_SID, [{ agent_id: 'alpha', content: '任务' }], ['alpha', 'admin']);
    const h = boot(true);
    await h.register({ id: CH_SID, agentId: 'alpha', origin: 'agent:admin', channel: 'qq@847A5B', participants: ['admin', 'alpha'] });
    await h.send(titleRequest(CH_SID, '后生成标题'));
    expect(metaOf(CH_SID).channel).toBe('qq@847A5B');
    await h.handlers.get('singles/update')!({ id: CH_SID, title: '改名' });
    expect(metaOf(CH_SID).channel).toBe('qq@847A5B');
    await h.handlers.get('singles/archive')!({ id: CH_SID });
    expect(metaOf(CH_SID)).toMatchObject({ status: 'archived', origin: 'agent:admin', channel: 'qq@847A5B' });
  });

  it('存量兼容：旧条目（origin 借通道位、无 channel）首见固化——重复登记带双字段不覆盖不补写；分向按 agent: 前缀不受影响', async () => {
    seedLedger(CH_SID, [{ agent_id: 'alpha', content: '存量任务' }], ['alpha', 'qq']);
    const h = boot(true);
    await h.register({ id: CH_SID, agentId: 'alpha', origin: 'agent:qq', participants: ['alpha'] });
    const again = await h.register({ id: CH_SID, agentId: 'alpha', origin: 'agent:admin', channel: 'qq@847A5B' }) as { ok: boolean; result?: { origin?: string } };
    expect(again.result?.origin).toBe('agent:qq'); // 回执 = 现状（首见固化）
    expect(metaOf(CH_SID)).toMatchObject({ origin: 'agent:qq' });
    expect(metaOf(CH_SID)).not.toHaveProperty('channel');
    // 清单分向判据 = 'agent:' 前缀（非通道位字面）：缺省不列，任务视图（all=true）可见
    const def = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(def.singles.map((s) => s.id)).not.toContain(CH_SID);
    const all = await h.handlers.get('singles/list')!({ all: true }) as { singles: Array<{ id: string }> };
    expect(all.singles.map((s) => s.id)).toContain(CH_SID);
  });
});

describe('会话键词汇锁（对桶键 / 子Agent 键不进 singles 清单）', () => {
  it('agents 域对桶键（a~b / 群成员流 gid~member）与 sub_ 键 → 不进 list 也不进注册表', async () => {
    // agent⇄agent 对桶 + 群成员流 + 子Agent 编排会话：同住 agents 域 sessions/，
    // 均非 singles（历史 bug：listIds 无差别并集 → 未分组幻影行）
    seedLedger('admin~tester', [{ agent_id: 'alpha', content: '对桶对话' }]);
    seedLedger('g1~alpha', [{ agent_id: 'alpha', content: '群成员流' }]);
    seedLedger('sub_1791001449', [{ agent_id: 'alpha', content: '子Agent 会话' }]);
    seedLedger(sidOf('s1'), [{ agent_id: 'user', content: '真独立会话' }]);
    const h = boot(false);
    const out = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(out.singles.map((s) => s.id)).toContain(sidOf('s1'));
    expect(out.singles.some((s) => s.id.includes('~'))).toBe(false);
    expect(out.singles.some((s) => s.id.startsWith('sub_'))).toBe(false);
    const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'sessions', '.singles-registry.json'), 'utf-8')) as { entries: Record<string, unknown> };
    expect(Object.keys(reg.entries).some((k) => k.includes('~') || k.startsWith('sub_'))).toBe(false);
  });

  it('meta/sessions 非 uuid 残留（title-request 历史误写）→ 装载对账剔除、list 不出', async () => {
    // 历史窗口的 title-request 对对桶键落过 meta/sessions/<a~b>.json——残留即幻影行源
    fs.mkdirSync(path.dirname(metaFile('admin~designer')), { recursive: true });
    fs.writeFileSync(metaFile('admin~designer'), JSON.stringify({ id: 'admin~designer', title: '残留标题', status: 'active', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' }), 'utf-8');
    const h = boot(false);
    const out = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(out.singles.some((s) => s.id === 'admin~designer')).toBe(false);
    const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'sessions', '.singles-registry.json'), 'utf-8')) as { entries: Record<string, unknown> };
    expect(reg.entries['admin~designer']).toBeUndefined();
  });

  it('title.set 对非 uuid 键 fail-loud（不落 meta）', async () => {
    seedLedger('admin~nana', [{ agent_id: 'user', content: '对桶' }]);
    const h = boot(true);
    const out = await h.send(titleRequest('admin~nana', '不该落的标题')) as { ok: boolean; error?: string };
    expect(out.ok).toBe(false);
    expect(out.error).toContain('非法');
    expect(fs.existsSync(metaFile('admin~nana'))).toBe(false);
  });

  it('注册表历史污染条目（非 uuid 键在册）→ 装载重建剔除', async () => {
    // 旧宿主已落脏注册表：装载对账按 diskIds 重建——非 uuid 条目不在 diskIds 内即剔除
    fs.mkdirSync(path.dirname(metaFile(sidOf('k1'))), { recursive: true });
    const dirty = {
      version: 2,
      entries: {
        'admin~user': { size: 10, mtimeMs: 1, metaMtimeMs: 1, summary: { count: 1 }, view: { id: 'admin~user', agentId: 'admin', status: 'active', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' } },
      },
    };
    fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', '.singles-registry.json'), JSON.stringify(dirty), 'utf-8');
    const h = boot(false);
    const out = await h.handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(out.singles.some((s) => s.id === 'admin~user')).toBe(false);
    const reg = JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'sessions', '.singles-registry.json'), 'utf-8')) as { entries: Record<string, unknown> };
    expect(reg.entries['admin~user']).toBeUndefined();
  });
});


describe('工作区挂靠（session.register）', () => {
  it('register 带 workspaceId → 落 session.json；缺席不落', async () => {
    const h = boot(true);
    const out1 = await h.register({ id: sidOf('ws1'), agentId: 'alpha', origin: 'agent:qq-main', participants: ['alpha'], workspaceId: 'ws-main' });
    expect((out1 as { ok: boolean }).ok).toBe(true);
    const meta1 = JSON.parse(fs.readFileSync(metaFile(sidOf('ws1')), 'utf-8')) as Record<string, unknown>;
    expect(meta1.workspaceId).toBe('ws-main');
    // 缺席：不落键（向后兼容——旧调用方零改动）
    await h.register({ id: sidOf('ws2'), agentId: 'alpha', origin: 'agent:qq-main', participants: ['alpha'] });
    const meta2 = JSON.parse(fs.readFileSync(metaFile(sidOf('ws2')), 'utf-8')) as Record<string, unknown>;
    expect(meta2.workspaceId).toBeUndefined();
  });
});

describe('全文搜索（singles/search，cr-2200）', () => {
  type Hit = { single: { id: string }; count: number; snippets: Array<{ role: string; kind: string; snippet: string; ts: number }> };
  const T = 1_700_000_000_000;
  const userMsg = (content: string, seq: number, ts = T + seq) => ({ type: 'message', agent_id: 'user', content, requestId: 'req-' + seq, timestamp: ts });
  const agentStep = (text: string, seq: number, ts = T + seq) => ({ type: 'step/content', run: 'run-' + seq, stepId: 'st-' + seq, text, timestamp: ts });
  const search = (h: ReturnType<typeof boot>, params: Record<string, unknown>) => h.handlers.get('singles/search')!(params) as Promise<{ hits: Hit[]; scanned: number; truncated: boolean }>;

  it('按内容命中：用户发言 / 对端口述；工具行 / 注入 / context 不算内容；片段最新在前带角色', async () => {
    const a = sidOf('sa'); const b = sidOf('sb'); const c = sidOf('sc');
    seedLedger(a, [userMsg('把搜索框加上清空钮', 1), agentStep('好的，搜索框已加', 2, T + 100_000)]);
    seedLedger(b, [userMsg('别的事', 1, T + 200_000),
      { type: 'step/tool-call', run: 'r', toolCallId: 't', name: 'edit', arguments: '{"x":"搜索框"}', timestamp: T + 201_000 },
      { type: 'inject', run: 'r', content: 'skill 搜索框', timestamp: T + 202_000 },
      { type: 'context', role: 'context', agent_id: 'alpha', source: 'event', content: '搜索框 事件', timestamp: T + 203_000 }]);
    seedLedger(c, [userMsg('无关会话', 1, T + 300_000)]);
    const out = await search(boot(false), { query: '搜索框' });
    expect(out.hits.map((x) => x.single.id)).toEqual([a]);
    expect(out.scanned).toBe(3);
    expect(out.truncated).toBe(false);
    expect(out.hits[0]!.count).toBe(2);
    expect(out.hits[0]!.snippets).toEqual([
      { role: 'agent', kind: 'content', snippet: '好的，搜索框已加', ts: T + 100_000 },
      { role: 'user', kind: 'message', snippet: '把搜索框加上清空钮', ts: T + 1 },
    ]);
  });

  it('跨域同一条消息（user 域出站 + agent 域入站，同 requestId）只计一次', async () => {
    const a = sidOf('dup');
    seedLedger(a, [userMsg('关键词 去重', 1)]);
    const dir = path.join(ROOT, 'agents', 'user', 'sessions', a);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'messages.jsonl'), [
      { type: 'session-header', version: 2, kind: 'user', participants: ['user', 'alpha'] },
      { type: 'message', role: 'agent', agent_id: 'user', content: '关键词 去重', requestId: 'req-1', message_id: 'req-1', timestamp: T + 1, expectsInbound: true },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf-8');
    const out = await search(boot(false), { query: '去重' });
    expect(out.hits).toHaveLength(1);
    expect(out.hits[0]!.count).toBe(1);
  });

  it('分向同 list：任务会话（origin agent:*）缺省不搜，all=true 可搜；空会话不扫', async () => {
    const a = sidOf('task');
    seedLedger(a, [userMsg('任务里的关键词', 1)], ['alpha', 'beta']);
    fs.mkdirSync(path.dirname(metaFile(sidOf('empty'))), { recursive: true });
    fs.writeFileSync(metaFile(sidOf('empty')), JSON.stringify({ id: sidOf('empty'), title: '空会话', status: 'active', createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z' }), 'utf-8');
    const h = boot(false);
    const def = await search(h, { query: '关键词' });
    expect(def.hits).toEqual([]);
    expect(def.scanned).toBe(0); // 空会话（零行）不进候选
    const all = await search(h, { query: '关键词', all: true });
    expect(all.hits.map((x) => x.single.id)).toEqual([a]);
  });

  it('limit 截断：按最近活动降序先扫、凑满即停 → truncated；空关键词 = 空', async () => {
    for (const n of ['l1', 'l2', 'l3']) seedLedger(sidOf(n), [userMsg('都含 关键词 ' + n, 1, T + Number(n[1]))]);
    const h = boot(false);
    const out = await search(h, { query: '关键词', limit: 2 });
    expect(out.hits.map((x) => x.single.id)).toEqual([sidOf('l3'), sidOf('l2')]);
    expect(out.truncated).toBe(true);
    expect((await search(h, { query: '关键词' })).truncated).toBe(false);
    expect((await search(h, { query: '   ' })).hits).toEqual([]);
  });

  it('归档段补扫：主日志无命中、归档段有命中 → 第二遍带回', async () => {
    const a = sidOf('arc');
    seedLedger(a, [userMsg('主日志无关', 1)]);
    const dir = sessionDir(a);
    fs.mkdirSync(path.join(dir, 'archive'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'archive', 'history_1.jsonl'), JSON.stringify(agentStep('归档里提到 补扫词', 9)) + '\n', 'utf-8');
    const out = await search(boot(false), { query: '补扫词' });
    expect(out.hits.map((x) => x.single.id)).toEqual([a]);
  });
});

describe('会话 GC（ac-gc 收集器——cr-2232）', () => {
  const NOW = Date.parse('2026-12-31T12:00:00.000Z');
  const DAY = 86_400_000;
  const ON = { sessionGc: { enabled: true, maxIdleDays: 30 } };
  /** 账本行时刻可控的用户会话（数值 timestamp——与 UserStub 追加形态同） */
  const seedAt = (id: string, ageDays: number, content = '会话内容'): string => {
    seedLedger(id, [{ type: 'message', agent_id: 'user', content, requestId: 'r-' + id, timestamp: NOW - ageDays * DAY }]);
    return id;
  };
  /** 仅元数据的空会话（活动锚 = updatedAt） */
  const seedMetaAt = (id: string, ageDays: number, extra: Record<string, unknown> = {}): string => {
    fs.mkdirSync(path.dirname(metaFile(id)), { recursive: true });
    const at = new Date(NOW - ageDays * DAY).toISOString();
    fs.writeFileSync(metaFile(id), JSON.stringify({ id, status: 'active', createdAt: at, updatedAt: at, ...extra }), 'utf-8');
    return id;
  };
  const sweep = (h: ReturnType<typeof boot>, dryRun = false) => h.gc!.collectors.get('sessions')!.sweep({ dataRoot: ROOT, dryRun, now: NOW });
  const registryIds = (): string[] => Object.keys((JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'sessions', '.singles-registry.json'), 'utf-8')) as { entries: Record<string, unknown> }).entries);

  it('gc 服务在场 → 收集器 sessions 在册；缺席 → 行照常激活（RPC 全在）', async () => {
    const on: GcStub = { collectors: new Map() };
    boot(false, undefined, { gc: on });
    expect([...on.collectors.keys()]).toEqual(['sessions']);
    const off = boot(false);
    expect(off.handlers.has('singles/list')).toBe(true);
    expect(await off.handlers.get('singles/list')!({})).toEqual({ singles: [], total: 0, hasMore: false });
  });

  it('缺省关闭：settings 缺席 → 不扫不删（note disabled）', async () => {
    seedAt(sidOf('g-off'), 400);
    const h = boot(false, undefined, { gc: { collectors: new Map() } });
    const before = registryIds();
    expect(await sweep(h)).toEqual({ removed: 0, bytes: 0, note: 'disabled' });
    expect(fs.existsSync(sessionDir(sidOf('g-off')))).toBe(true);
    expect(registryIds()).toEqual(before);
  });

  it('打开后：超龄用户会话删（账本目录 / meta / 会话设置 / 快照一并清）+ removed 广播 + 注册表摘条落盘；窗口内保留；重启不复活', async () => {
    const old = seedAt(sidOf('g-old'), 120);
    seedAt(sidOf('g-new'), 5);
    const emptyOld = seedMetaAt(sidOf('g-empty'), 120); // 空会话：活动锚 = updatedAt
    const archOld = seedMetaAt(sidOf('g-arch'), 120, { status: 'archived' }); // 已归档同样清理
    const convFile = path.join(ROOT, 'meta', 'conv-settings', old + '.json');
    fs.mkdirSync(path.dirname(convFile), { recursive: true });
    fs.writeFileSync(convFile, JSON.stringify({ toolMode: 'tc-programmatic' }), 'utf-8');
    const snapDir = path.join(ROOT, 'file-snapshots', encodeURIComponent(old));
    fs.mkdirSync(snapDir, { recursive: true });
    fs.writeFileSync(path.join(snapDir, 'a.ts.meta.json'), '{}', 'utf-8');
    const h = boot(false, undefined, { gc: { collectors: new Map() }, settings: ON });
    const r = await sweep(h);
    expect(r).toMatchObject({ removed: 3, kept: 1, scanned: 4 });
    expect(r.bytes).toBeGreaterThan(0);
    for (const id of [old, emptyOld, archOld]) {
      expect(fs.existsSync(sessionDir(id))).toBe(false);
      expect(fs.existsSync(metaFile(id))).toBe(false);
    }
    expect(fs.existsSync(convFile)).toBe(false); // 级联单源：会话设置同清
    expect(fs.existsSync(snapDir)).toBe(false); // 文件快照同清
    expect(fs.existsSync(sessionDir(sidOf('g-new')))).toBe(true);
    // removed 广播逐会话一帧（前端清单增量下线）
    const removed = h.frames.filter((f) => f.type === 'singles/updated' && (f.args as unknown[] | undefined)?.[1] === 'removed');
    expect(removed.map((f) => ((f.args as unknown[])[0] as { id: string }).id).sort()).toEqual([old, archOld, emptyOld].sort());
    // 注册表摘条落盘：list 不再列出，新 boot 不复活
    expect(registryIds()).toEqual([sidOf('g-new')]);
    const list = await boot(false).handlers.get('singles/list')!({}) as { singles: Array<{ id: string }> };
    expect(list.singles.map((s) => s.id)).toEqual([sidOf('g-new')]);
  });

  it('只收用户会话：任务会话（origin agent:*）与判定会话超龄也不动', async () => {
    // 子 Agent 任务会话：账本名册无 user → origin = agent:parent（meta 缺显式 origin 按名册解析）
    seedLedger(sidOf('g-task'), [{ type: 'message', agent_id: 'alpha', content: '任务', requestId: 'r', timestamp: NOW - 400 * DAY }], ['alpha', 'parent']);
    seedMetaAt(sidOf('g-judge'), 400, { origin: 'agent:inbound-qq', agentId: 'alpha' });
    const h = boot(false, undefined, { gc: { collectors: new Map() }, settings: ON });
    expect(await sweep(h)).toMatchObject({ removed: 0, kept: 2, scanned: 2 });
    expect(fs.existsSync(sessionDir(sidOf('g-task')))).toBe(true);
    expect(fs.existsSync(metaFile(sidOf('g-judge')))).toBe(true);
  });

  it('dryRun：只报告（removed 计数）不删文件、不广播、不动注册表', async () => {
    seedAt(sidOf('g-dry'), 120);
    const h = boot(false, undefined, { gc: { collectors: new Map() }, settings: ON });
    const before = registryIds();
    expect(await sweep(h, true)).toMatchObject({ removed: 1, kept: 0, scanned: 1 });
    expect(fs.existsSync(sessionDir(sidOf('g-dry')))).toBe(true);
    expect(h.frames).toHaveLength(0);
    expect(registryIds()).toEqual(before);
  });

  it('候选回源复核：驻留视图超龄但盘上刚追加新行（事件未达）→ 不删', async () => {
    const id = seedAt(sidOf('g-stale'), 120);
    const h = boot(false, undefined, { gc: { collectors: new Map() }, settings: ON });
    // 装载后账本追加一行新发言（绕过 ledger/viewer-appended 通知——注册表未标 stale）
    fs.appendFileSync(path.join(sessionDir(id), 'messages.jsonl'),
      JSON.stringify({ type: 'message', agent_id: 'user', content: '刚回来', requestId: 'r2', timestamp: NOW - DAY }) + '\n', 'utf-8');
    expect(await sweep(h)).toMatchObject({ removed: 0, kept: 1, scanned: 1 });
    expect(fs.existsSync(sessionDir(id))).toBe(true);
  });

  it('盘上已消失的候选（外部删）：live 只摘注册表条目、不计 removed、不广播；dryRun 连注册表都不动', async () => {
    const id = seedAt(sidOf('g-gone'), 120);
    const h = boot(false, undefined, { gc: { collectors: new Map() }, settings: ON });
    fs.rmSync(sessionDir(id), { recursive: true, force: true });
    expect(await sweep(h, true)).toMatchObject({ removed: 0 });
    expect(registryIds()).toContain(id);
    expect(await sweep(h)).toMatchObject({ removed: 0, kept: 0, scanned: 1 });
    expect(registryIds()).not.toContain(id);
    expect(h.frames).toHaveLength(0);
  });

  it('边界：恰等于保留期不删；settings 非法形状回落缺省（关闭）', async () => {
    seedAt(sidOf('g-edge'), 30);
    const h = boot(false, undefined, { gc: { collectors: new Map() }, settings: ON });
    expect(await sweep(h)).toMatchObject({ removed: 0, kept: 1 });
    const bad = boot(false, undefined, { gc: { collectors: new Map() }, settings: { sessionGc: 'on' } });
    expect(await sweep(bad)).toMatchObject({ removed: 0, note: 'disabled' });
  });
});
