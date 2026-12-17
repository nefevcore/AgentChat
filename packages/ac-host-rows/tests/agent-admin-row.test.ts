// ============================================================
// agent-admin 行测试（cr-542）：写侧 RPC 编排面——六方法在册 + 写口单源
//（落盘经 agents 编辑面；本行零落盘）。webServer 用捕获桩（不占端口）。
// 数据根恒 sandbox 独立目录（红线）。
// ============================================================
import { describe, it, expect, afterAll } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { Context, FiberStates, Service, type Fiber } from '@agentchat/cordis';
import { readAgentConfig, writeAgentConfig } from 'ac-agents-core';
import { makeAgentAdminRow } from '../src/agent-admin-row.ts';
import { makeAgentsHostRow } from '../src/agents-row.ts';
import { TEMPLATE_DIR } from '../src/preset-builtin.ts';

const ROOT = path.resolve(__dirname, '../../../sandbox/agent-admin-row-test');

interface RpcHandler {
  (params?: unknown, caller?: unknown): unknown;
}

/** 路由处理器收到的最小 call 面（ac-web-server RouteCall 结构子集） */
export interface StubRouteCall {
  method: string;
  path: string;
  query: URLSearchParams;
  params: Record<string, string>;
  body?: unknown;
  req: { headers: Record<string, string | undefined> };
  res: CapturedRes;
}

/** 路由捕获桩的应答收集：handler 直写 call.res（writeHead/end 捕获） */
interface CapturedRes {
  statusCode: number;
  headers: Record<string, string | undefined>;
  chunks: Buffer[];
  writeHead(status: number, headers?: Record<string, string | undefined>): CapturedRes;
  end(chunk?: Buffer | string): CapturedRes;
}

function makeRes(): CapturedRes {
  const res: CapturedRes = {
    statusCode: 0,
    headers: {},
    chunks: [],
    writeHead(status, headers) {
      res.statusCode = status;
      if (headers !== undefined) Object.assign(res.headers, headers);
      return res;
    },
    end(chunk) {
      if (chunk !== undefined) res.chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      return res;
    },
  };
  return res;
}

/** webServer 捕获桩：registerRpc + route 契约面 */
type RouteHandler = (call: StubRouteCall) => void;

class StubWebServer extends Service {
  readonly handlers = new Map<string, RpcHandler>();
  readonly routes = new Map<string, RouteHandler>();
  /** 广播帧捕获（cr-1209 级联通知断言用） */
  readonly frames: Array<{ type: string; args?: unknown }> = [];
  constructor(ctx: Context) {
    super(ctx, 'webServer');
  }
  broadcast(type: string, data?: unknown) {
    this.frames.push({ type, ...(data as { args?: unknown }) });
  }
  registerRpc(method: string, handler: RpcHandler) {
    if (this.handlers.has(method)) throw new Error('rpc 已注册: ' + method);
    this.handlers.set(method, handler);
    return this.ctx.fiber.effect(() => {
      this.handlers.set(method, handler);
      return () => { this.handlers.delete(method); };
    }, 'webServer.rpc(' + method + ')');
  }
  route(method: string, pattern: string, handler: RouteHandler) {
    this.routes.set(method + ' ' + pattern, handler);
    return this.ctx.fiber.effect(() => {
      this.routes.set(method + ' ' + pattern, handler);
      return () => { this.routes.delete(method + ' ' + pattern); };
    }, 'webServer.route(' + method + ' ' + pattern + ')');
  }
  replyJson(res: CapturedRes, status: number, body: unknown) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }
  /** 路由调用捷径：真 handler + 捕获应答 */
  callRoute(method: string, pattern: string, init: Partial<StubRouteCall> = {}): { res: CapturedRes; json: () => unknown; body: () => Buffer } {
    const handler = this.routes.get(method + ' ' + pattern);
    if (handler === undefined) throw new Error('route 未注册: ' + method + ' ' + pattern);
    const call: StubRouteCall = {
      method, path: pattern, query: new URLSearchParams(), params: {}, req: { headers: {} }, res: makeRes(), ...init,
    };
    handler(call);
    return { res: call.res, json: () => JSON.parse(call.res.chunks[0]?.toString('utf-8') ?? 'null'), body: () => call.res.chunks[0] ?? Buffer.alloc(0) };
  }
  async call(method: string, params?: unknown): Promise<unknown> {
    const handler = this.handlers.get(method);
    if (handler === undefined) throw new Error('unknown method: ' + method);
    return handler(params, {});
  }
}

let fibers: Fiber[] = [];
let web: StubWebServer | null = null;
afterAll(async () => {
  for (const fiber of [...fibers].reverse()) if (fiber.uid !== null) await fiber.dispose();
  fibers = [];
  fs.rmSync(ROOT, { recursive: true, force: true });
});

/** 预览面捕获桩（cr-552）：记录控制帧往返请求 */
const previewCalls: Array<{ agentId: string; conversationId?: string; what: string }> = [];
function stubPreview(systemPrompt = '预览结果') {
  return {
    // cr-1802：回执扩段清单（面板按段折叠）——桩带一条 PERSONA 段供 RPC 透传断言
    systemPrompt: (agentId: string, conversationId?: string) => {
      previewCalls.push({ agentId, conversationId, what: 'system-prompt' });
      return Promise.resolve({ systemPrompt, sections: [{ name: 'PERSONA', order: 10, owner: 'ac-persona', text: systemPrompt }] });
    },
    assemblyTools: (agentId: string) => {
      previewCalls.push({ agentId, what: 'assembly-tools' });
      return Promise.resolve({ tools: [{ name: 'math', description: '算', parameters: {}, owner: 'math-row' }], enabled: ['math'] });
    },
  };
}

async function boot(options?: { adminPreview?: boolean; cascade?: boolean; templates?: boolean }): Promise<{ web: StubWebServer; ctx: Context }> {
  fs.rmSync(ROOT, { recursive: true, force: true });
  fs.mkdirSync(ROOT, { recursive: true });
  // 目录 fixture（cr-1022 批2：写面 v3——定义拷贝需 shell 能力目录）
  fs.writeFileSync(path.join(ROOT, 'row-catalog.json'), JSON.stringify({
    rows: [
      { id: 'ledger', tree: 'shell', zone: 'skeleton' },
      { id: 'math', tree: 'shell' },
      { id: 'fs', tree: 'shell' },
    ],
  }), 'utf-8');
  const ctx = new Context();
  // 桩先装（agent-admin inject ['webServer','agents']——两服务就位后本行才激活）
  const webFiber = ctx.plugin(class extends StubWebServer { constructor(c: Context) { super(c); } });
  await webFiber;
  fibers.push(webFiber);
  // 模板面缺省不注入（行缺席形态）；templates = true 才带模板目录（cr-1739 预设头像回落用例）
  const agentsFiber = ctx.plugin(makeAgentsHostRow({ dataRoot: ROOT, ...(options?.templates === true ? { templatesDir: TEMPLATE_DIR } : {}) }));
  await agentsFiber;
  fibers.push(agentsFiber);
  const adminFiber = ctx.plugin(makeAgentAdminRow({
    ...(options?.adminPreview === true ? { adminPreview: stubPreview() } : {}),
    ...(options?.cascade === true ? { dataRoot: ROOT } : {}), // cr-1209 级联用例才注入数据根
  }));
  await adminFiber;
  fibers.push(adminFiber);
  expect(adminFiber.state).toBe(FiberStates.ACTIVE);
  web = (ctx as unknown as { webServer: StubWebServer }).webServer;
  return { web, ctx };
}

describe('agent-admin 行（写侧 RPC 编排）', () => {
  it('九方法在册（CRUD 六 + 装配面三——cr-552 收口）', async () => {
    const { web } = await boot();
    expect([...web.handlers.keys()].sort()).toEqual([
      'agents/assembly', 'agents/assembly/update', 'agents/create', 'agents/delete',
      'agents/get-config', 'agents/read-doc', 'agents/save-doc',
      'agents/system-prompt', 'agents/update-config',
    ]);
  });

  it('create → get-config → update → delete 全链（落盘经编辑面单源）', async () => {
    const { web } = await boot();
    const created = await web.call('agents/create', {
      config: { name: 'Admin Row', model: 'mock@deepseek-chat', access: 'full-access' },
    }) as { config: { id: string; model: string; provider: string } };
    expect(created.config).toMatchObject({ id: 'admin-row', model: 'deepseek-chat', provider: 'mock' });
    const file = path.join(ROOT, 'agents', 'admin-row', 'agent.patch.yml'); // cr-918 patch 主写
    expect(readAgentConfig(ROOT, 'admin-row')?.id).toBe('admin-row');

    const read = await web.call('agents/get-config', { agentId: 'admin-row' }) as { config: { id: string } };
    expect(read.config.id).toBe('admin-row');

    const updated = await web.call('agents/update-config', {
      agentId: 'admin-row',
      patch: { description: '改过', model: '' },
    }) as { config: Record<string, unknown>; changed: string[] };
    expect(updated.changed.sort()).toEqual(['description', 'model']);
    expect('model' in updated.config).toBe(false); // 清除词形 = 删键
    expect(readAgentConfig(ROOT, 'admin-row')?.model).toBeUndefined();

    const removed = await web.call('agents/delete', { agentId: 'admin-row' }) as { removed: boolean };
    expect(removed.removed).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'agents', 'admin-row'))).toBe(false);
  });

  it('delete 会话面级联（cr-1209）：树外孤儿一并清，群名册移出并广播', async () => {
    const { web } = await boot({ cascade: true });
    await web.call('agents/create', { config: { id: 'doomed', name: '将删' } });
    await web.call('agents/create', { config: { id: 'keeper', name: '留存' } });
    const sid = 'aaaaaaaa-1111-2222-3333-444444444444';
    const mk = (p: string) => { fs.mkdirSync(p, { recursive: true }); return p; };
    // 树外孤儿：对端副本 / meta / 快照 / 群名册与成员流
    const peer = mk(path.join(ROOT, 'agents', 'keeper', 'sessions', sid));
    fs.writeFileSync(path.join(peer, 'messages.jsonl'), '', 'utf-8');
    const meta = mk(path.join(ROOT, 'meta', 'sessions'));
    fs.writeFileSync(path.join(meta, sid + '.json'), JSON.stringify({ id: sid, agentId: 'doomed' }), 'utf-8');
    const snap = mk(path.join(ROOT, 'file-snapshots', encodeURIComponent(sid)));
    fs.writeFileSync(path.join(snap, 'a.ts.meta.json'), '{}', 'utf-8');
    const groupsDir = mk(path.join(ROOT, 'meta', 'groups', 'g1'));
    fs.writeFileSync(path.join(groupsDir, 'group.json'), JSON.stringify({ id: 'g1', name: 'G1', members: ['doomed', 'keeper'], createdAt: 1 }), 'utf-8');
    const streamSnap = mk(path.join(ROOT, 'file-snapshots', encodeURIComponent('g1~doomed')));
    fs.writeFileSync(path.join(streamSnap, 'a.ts.meta.json'), '{}', 'utf-8');

    const res = await web.call('agents/delete', { agentId: 'doomed' }) as { removed: boolean; cascade: Record<string, number> };
    expect(res.removed).toBe(true);
    expect(fs.existsSync(path.join(ROOT, 'agents', 'doomed'))).toBe(false);
    expect(fs.existsSync(peer)).toBe(false);
    expect(fs.existsSync(path.join(meta, sid + '.json'))).toBe(false);
    expect(fs.existsSync(snap)).toBe(false);
    expect(fs.existsSync(streamSnap)).toBe(false);
    // 群名册移出 + 广播
    const g = JSON.parse(fs.readFileSync(path.join(groupsDir, 'group.json'), 'utf-8')) as { members: string[] };
    expect(g.members).toEqual(['keeper']);
    expect(web.frames.some((f) => f.type === 'group/member-removed')).toBe(true);
    // 他人身份与数据不动
    expect(readAgentConfig(ROOT, 'keeper')?.id).toBe('keeper');
    expect(res.cascade.groups).toBe(1);
  });

  it('零变更不落盘（文件 mtime 不动）', async () => {
    const { web } = await boot();
    await web.call('agents/create', { config: { id: 'same', name: '同名' } });
    const file = path.join(ROOT, 'agents', 'same', 'agent.patch.yml');
    const before = fs.statSync(file).mtimeMs;
    const result = await web.call('agents/update-config', { agentId: 'same', patch: { name: '同名' } }) as { changed: string[] };
    expect(result.changed).toEqual([]);
    expect(fs.statSync(file).mtimeMs).toBe(before);
  });
  it('cr-1729 补丁删单元落盘：update-config 的单元级 null → 单元文件移除、读回不再合成（此前只改内存档，文件留存读回复活）', async () => {
    const { web } = await boot();
    await web.call('agents/create', {
      config: { id: 'units', settings: { 'permission-gate': { onAsk: 'allow' }, memory: { enabled: true } } },
    });
    const dir = path.join(ROOT, 'agents', 'units');
    expect(fs.existsSync(path.join(dir, 'permission-gate.json'))).toBe(true);
    const r = await web.call('agents/update-config', {
      agentId: 'units', patch: { settings: { 'permission-gate': null } },
    }) as { changed: string[] };
    expect(r.changed).toEqual(['settings']);
    expect(fs.existsSync(path.join(dir, 'permission-gate.json'))).toBe(false);
    expect(readAgentConfig(ROOT, 'units')?.settings).toEqual({ memory: { enabled: true } }); // 兄弟单元不动
    // 删不存在的单元 = 零变更，不落盘
    const file = path.join(dir, 'agent.patch.yml');
    const before = fs.statSync(file).mtimeMs;
    const zero = await web.call('agents/update-config', {
      agentId: 'units', patch: { settings: { 'permission-gate': null } },
    }) as { changed: string[] };
    expect(zero.changed).toEqual([]);
    expect(fs.statSync(file).mtimeMs).toBe(before);
  });

  it('cr-1729 assembly/update：单元级 null 与「清空到无字段」都删单元文件', async () => {
    const { web } = await boot();
    await web.call('agents/create', {
      config: { id: 'au', settings: { persona: { enabled: true }, memory: { enabled: true, k: 1 } } },
    });
    const dir = path.join(ROOT, 'agents', 'au');
    const r = await web.call('agents/assembly/update', {
      agentId: 'au', patch: { settings: { persona: null, memory: { enabled: null, k: null } } },
    }) as { changed: string[] };
    expect(r.changed).toEqual(['settings']);
    expect(fs.existsSync(path.join(dir, 'persona.json'))).toBe(false); // null = 删整段
    expect(fs.existsSync(path.join(dir, 'memory.json'))).toBe(false); // 清空到无字段 = 删 name
    expect(readAgentConfig(ROOT, 'au')?.settings).toBeUndefined();
  });

  it('cr-1727 主键闸：create 已存在的 id 拒绝，既有身份配置原样（此前静默覆盖）', async () => {
    const { web } = await boot();
    await web.call('agents/create', { config: { id: 'primary', name: '原名', description: '既有配置' } });
    await expect(web.call('agents/create', { config: { id: 'primary', name: '覆盖者' } })).rejects.toThrow(/"primary" 已存在/);
    expect(readAgentConfig(ROOT, 'primary')).toMatchObject({ id: 'primary', name: '原名', description: '既有配置' });
  });

  it('cr-1727 名称唯一性闸：create 重名拒绝；update 改成他人名拒绝、名称未变放行；virtual 档案（user）不受限', async () => {
    const { web } = await boot();
    await web.call('agents/create', { config: { id: 'first', name: '顾问' } });
    await expect(web.call('agents/create', { config: { id: 'second', name: ' 顾问 ' } })).rejects.toThrow(/名称「顾问」已被 Agent「first」使用/);
    expect(fs.existsSync(path.join(ROOT, 'agents', 'second'))).toBe(false);
    await web.call('agents/create', { config: { id: 'second', name: '乙' } });
    await expect(web.call('agents/update-config', { agentId: 'second', patch: { name: '顾问' } })).rejects.toThrow(/已被 Agent「first」使用/);
    expect(readAgentConfig(ROOT, 'second')?.name).toBe('乙');
    writeAgentConfig(ROOT, { id: 'user', name: '我', virtual: true });
    await web.call('agents/update-config', { agentId: 'user', patch: { name: '顾问' } });
    expect(readAgentConfig(ROOT, 'user')?.name).toBe('顾问');
  });

  it('cr-1727 create 须有 id 或 name（两者皆无拒绝）；仅 id 的未命名身份照常', async () => {
    const { web } = await boot();
    await expect(web.call('agents/create', { config: { name: '  ' } })).rejects.toThrow(/create 须携带 id 或 name/);
    const r = await web.call('agents/create', { config: { id: 'nameless' } }) as { config: { id: string } };
    expect(r.config.id).toBe('nameless');
  });


  it('文档写口：空内容 = 删；未知身份 fail-loud', async () => {
    const { web } = await boot();
    await web.call('agents/create', { config: { id: 'doc' } });
    await web.call('agents/save-doc', { agentId: 'doc', name: 'AGENT.md', content: '# 身份' });
    const file = path.join(ROOT, 'agents', 'doc', 'AGENT.md');
    expect(fs.readFileSync(file, 'utf-8')).toBe('# 身份\n'); // 尾换行归一
    await web.call('agents/save-doc', { agentId: 'doc', name: 'AGENT.md', content: '  ' });
    expect(fs.existsSync(file)).toBe(false);
    await expect(web.call('agents/get-config', { agentId: 'ghost' })).rejects.toThrow(/unknown agent/);
    await expect(web.call('agents/save-doc', { agentId: 'doc' })).rejects.toThrow(/name/);
  });
});

describe('agent-admin 装配面（cr-552 跨进程 dry-run 编排）', () => {
  it('system-prompt：预览面经控制帧往返（桩捕获）+ conversationId 透传', async () => {
    const { web } = await boot({ adminPreview: true });
    await web.call('agents/create', { config: { id: 'prev' } });
    const r = await web.call('agents/system-prompt', { agentId: 'prev', conversationId: 'sid-1' }) as { systemPrompt: string; sections: Array<{ name: string; owner: string }> };
    expect(r.systemPrompt).toBe('预览结果');
    // cr-1802：段清单随回执透传（面板按段折叠 / 标来源行）
    expect(r.sections).toEqual([{ name: 'PERSONA', order: 10, owner: 'ac-persona', text: '预览结果' }]);
    expect(previewCalls.at(-1)).toMatchObject({ agentId: 'prev', conversationId: 'sid-1', what: 'system-prompt' });
    // 未知身份先验（不触预览面）
    await expect(web.call('agents/system-prompt', { agentId: 'ghost' })).rejects.toThrow(/unknown agent/);
  });

  it('预览面缺席 = fail-loud（编排面未接线——良定义降级）', async () => {
    const { web } = await boot();
    await web.call('agents/create', { config: { id: 'p2' } });
    await expect(web.call('agents/system-prompt', { agentId: 'p2' })).rejects.toThrow(/预览面缺席/);
    await expect(web.call('agents/assembly', { agentId: 'p2' })).rejects.toThrow(/预览面缺席/);
  });

  it('assembly：视图合成（壳目录 + settings 直读 + plugins 空目录）', async () => {
    const { web } = await boot({ adminPreview: true });
    await web.call('agents/create', { config: { id: 'asm', rows: { include: ['math'] }, settings: { persona: { enabled: true } } } });
    const r = await web.call('agents/assembly', { agentId: 'asm' }) as { assembly: Record<string, unknown> };
    expect(r.assembly.settings).toEqual({ enabled: ['persona'], configs: { persona: { enabled: true } } });
    expect(r.assembly.plugins).toEqual([]); // pluginRegistry 行不在集 = 空目录
    const tools = r.assembly.tools as { enabled: string[]; catalog: Array<{ name: string }> };
    expect(tools.enabled).toEqual(['math']);
    expect(tools.catalog.map((t) => t.name)).toEqual(['math']);
  });

  it('assembly/update：tools 意图 + settings per-name 合并 + 零变更不落盘', async () => {
    const { web } = await boot({ adminPreview: true });
    await web.call('agents/create', { config: { id: 'w', settings: { persona: { enabled: true, maxTokens: 9 } } } });
    const up = await web.call('agents/assembly/update', {
      agentId: 'w',
      patch: { rows: { include: ['math', 'fs'] }, settings: { persona: { enabled: false } } },
    }) as { changed: string[] };
    expect(up.changed.sort()).toEqual(['rows', 'settings']);
    const after = readAgentConfig(ROOT, 'w');
    // v3 组合读：rows = 骨架 ∪ 定义清单（正清单直读——math/fs 定义拷贝在场）
    expect(after?.rows).toEqual({ include: ['ledger', 'math', 'fs'] });
    expect(after?.settings?.persona).toEqual({ enabled: false, maxTokens: 9 }); // 浅合并保字段
    // 零变更不落盘
    const file = path.join(ROOT, 'agents', 'w', 'agent.patch.yml');
    const before = fs.statSync(file).mtimeMs;
    const zero = await web.call('agents/assembly/update', { agentId: 'w', patch: { settings: { persona: { enabled: false } } } }) as { changed: string[] };
    expect(zero.changed).toEqual([]);
    expect(fs.statSync(file).mtimeMs).toBe(before);
    // 白名单 fail-closed
    await expect(web.call('agents/assembly/update', { agentId: 'w', patch: { presets: ['x'] } })).rejects.toThrow(/白名单/);
  });
});

describe('Agent 头像 HTTP 面（cr-588：上传/删除/静态读——主线三路由同形）', () => {
  it('POST 上传（multipart file → avatar.png + version 回显）→ GET ?v immutable / 无 v ETag 304 → DELETE', async () => {
    const { web } = await boot();
    await web.call('agents/create', { config: { id: 'face' } });

    // 无头像 → 404；POST 缺 multipart file → 400
    expect(web.callRoute('GET', '/api/agents/:agentId/avatar', { params: { agentId: 'face' } }).res.statusCode).toBe(404);
    expect(web.callRoute('POST', '/api/agents/:agentId/avatar', { params: { agentId: 'face' }, body: {} }).res.statusCode).toBe(400);

    // 上传：data 落盘 avatar.png + version（size:mtimeMs）回显
    const png = Buffer.from('<png-bytes>');
    const up = web.callRoute('POST', '/api/agents/:agentId/avatar', {
      params: { agentId: 'face' },
      body: { files: { file: { filename: '头像.PNG', contentType: 'image/png', data: png } } },
    });
    expect(up.res.statusCode).toBe(200);
    const version = (up.json() as { success: boolean; version: string }).version;
    expect(version).toMatch(/^\d+:\d+$/);
    expect(fs.readFileSync(path.join(ROOT, 'agents', 'face', 'avatar.png'))).toEqual(png); // 扩展名归一小写

    // GET ?v=version：immutable 长缓存 + 原字节
    const imm = web.callRoute('GET', '/api/agents/:agentId/avatar', {
      params: { agentId: 'face' }, query: new URLSearchParams({ v: version }),
    });
    expect(imm.res.statusCode).toBe(200);
    expect(imm.res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(imm.res.headers['content-type']).toBe('image/png');
    expect(imm.body()).toEqual(png);

    // GET 无 v：ETag 验证命中 → 304 零字节（etag 取自首次无 v 应答）
    const first = web.callRoute('GET', '/api/agents/:agentId/avatar', { params: { agentId: 'face' } });
    expect(first.res.statusCode).toBe(200);
    expect(first.res.headers['cache-control']).toBe('no-cache');
    const revalid = web.callRoute('GET', '/api/agents/:agentId/avatar', {
      params: { agentId: 'face' }, req: { headers: { 'if-none-match': String(first.res.headers.etag) } },
    });
    expect(revalid.res.statusCode).toBe(304);

    // DELETE → deleted；再 GET → 404
    expect((web.callRoute('DELETE', '/api/agents/:agentId/avatar', { params: { agentId: 'face' } }).json() as { deleted: boolean }).deleted).toBe(true);
    expect(web.callRoute('GET', '/api/agents/:agentId/avatar', { params: { agentId: 'face' } }).res.statusCode).toBe(404);
  });

  it('cr-1739 预设头像静态读：模板面在集 → 预设 id 回落模板自带（image/svg+xml）；活体盖过模板 + DELETE 只删活体', async () => {
    // 模板面缺席（行不在集形态）：预设 id 无活体 → 404
    const off = await boot();
    expect(off.web.callRoute('GET', '/api/agents/:agentId/avatar', { params: { agentId: '__standard__' } }).res.statusCode).toBe(404);
    const on = await boot({ templates: true });
    const get = (agentId: string) => on.web.callRoute('GET', '/api/agents/:agentId/avatar', { params: { agentId } });
    expect(get('__standard__').res.statusCode).toBe(200);
    expect(get('__standard__').res.headers['content-type']).toBe('image/svg+xml');
    expect(get('__standard__').body().toString('utf-8')).toContain('<svg');
    // 活体盖过模板（上传落数据根）→ DELETE 只删活体 → 读侧回落模板；模板文件不被删
    const up = on.web.callRoute('POST', '/api/agents/:agentId/avatar', {
      params: { agentId: '__standard__' },
      body: { files: { file: { filename: '头像.PNG', contentType: 'image/png', data: Buffer.from('<png-bytes>') } } },
    });
    expect(up.res.statusCode).toBe(200);
    expect(get('__standard__').res.headers['content-type']).toBe('image/png');
    expect((on.web.callRoute('DELETE', '/api/agents/:agentId/avatar', { params: { agentId: '__standard__' } }).json() as { deleted: boolean }).deleted).toBe(true);
    expect(get('__standard__').res.headers['content-type']).toBe('image/svg+xml');
    expect(fs.existsSync(path.join(TEMPLATE_DIR, 'standard', 'avatar.svg'))).toBe(true);
    // 退役预设（模板缺席）= 404
    expect(get('__dsh_minimal__').res.statusCode).toBe(404);
  });
});
