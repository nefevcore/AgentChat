// ============================================================
// 宿主 boot 测试（单树装配 + ACTIVE 终检）
//
// 覆盖：偏好派生 → 单树 cordis 装配 → web 表面 → 装配终检；webServer
// 消费者的活性（ws-bridge/remote-link/agent-admin——双 ctx 形态下恒 PENDING
// 的静默面，终检即断根点）；agent-admin 写侧 RPC 面。
// 数据根恒 sandbox 独立目录（红线）。
// ============================================================
import { describe, it, expect, afterAll } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { FiberStates } from '@agentchat/cordis';
import { LedgerWriter, projectUserReplay } from 'ac-ledger';
import { bootHost } from '../boot.ts';
import type { HostBootResult } from '../boot.ts';

const HERE = path.resolve(__dirname, '../../..');
const CATALOG = path.join(HERE, 'apps/catalog/row-catalog.json');
const SANDBOX = path.resolve(HERE, 'sandbox');

/** 每进程专属沙箱根（cr-2202）：固定目录会在全量 + 单跑并发时共用数据根与
 * PostOffice IPC 端点（Windows 同名 pipe 可多实例 → 帧串线/互删）。pid 后缀
 * 隔离 + 越界断言（只允许落在 sandbox/ 下，不得指向真实数据根）。 */
function sandboxRoot(name: string): string {
  const root = path.resolve(SANDBOX, `${name}-${process.pid}`);
  if (!root.startsWith(SANDBOX + path.sep)) throw new Error('测试数据根越界（须在 sandbox/ 下）：' + root);
  fs.rmSync(root, { recursive: true, force: true });
  return root;
}

let host: HostBootResult | null = null;
afterAll(async () => {
  if (host !== null) await host.close();
  host = null;
  fs.rmSync(ROOT, { recursive: true, force: true });
});
const ROOT = sandboxRoot('host-boot-test');

/** 宿主 agents 编辑面最小面（装配断言用——服务类型住 ac-host-rows） */
interface HostAgentsFace {
  templates(): Array<{ id: string }>;
  saveAgent(config: { id: string; model?: string }): void;
  agentIds(): string[];
}

/** 宿主 web 面 RPC 观测面（web-server 主线行面） */
interface WebRpcFace {
  rpcMethods(): string[];
  callRpc(method: string, params?: unknown): Promise<unknown>;
}

describe('宿主 boot（单树装配面）', () => {
  it('偏好缺省全装：全部宿主行就位对账（全集对账，无 ui 分流行）', async () => {
    // 期望清单即全集正本：web 表面 4 行（web-server/webui/web-api + post-office
    // 编排件）、guardian / preset-builtin（编排与数据面）、cordis 直装面 = 导入行
    // + options 工厂行（usage/timers/agents/plugin-registry/auth-registry/group）
    // + agent-admin（写侧 RPC 编排）、session-index（指针索引行，宿主单写者）
    // 及各贡献行；无 ui 域行（通道装载面恒在 webui 行 boot graph），archive 行
    // 住壳树不进宿主数据服务组。
    const dataRoot = ROOT;
    host = await bootHost({
      dataRoot,
      catalogFile: CATALOG,
    });
    const expected = ['agent-admin', 'agents', 'alerts', 'alerts-face', 'auth-registry', 'backup', 'config', 'conv-settings', 'event-policy', 'fs-source', 'gc', 'group', 'guardian',
      'host-face', 'inbound', 'inbound-face', 'logger-console', 'post-office', 'plugin-market', 'plugin-registry', 'preset-builtin', 'profile-face',
      'remote-link', 'schedule', 'schedule-face', 'session-index', 'singles', 'timer', 'timer-face', 'timers', 'usage',
      'ws-bridge', 'web-server', 'webui', 'web-api', 'workspace',
    ];
    // 派生集即全集（无 ui 域行——通道装载面恒在 webui 行 boot graph）
    expect(host.rowIds.slice().sort()).toEqual(expected.sort());
    expect(host.rowIds.every((id) => !id.startsWith('ui-'))).toBe(true);
    expect(host.web.port).toBeGreaterThan(0);

    // 装配终检：全部 fiber ACTIVE——无静默半激活面
    for (const fiber of host.fibers) expect(fiber.state).toBe(FiberStates.ACTIVE);

    // 宿主事实源落盘（restart_host 回执探测锚点——pid/port/bootAt）
    const facts = JSON.parse(fs.readFileSync(path.join(dataRoot, '.runtime', 'host-facts.json'), 'utf-8')) as {
      pid: number; port: number; bootAt: string;
    };
    expect(facts.pid).toBe(process.pid);
    expect(facts.port).toBe(host.web.port);
    expect(Number.isNaN(Date.parse(facts.bootAt))).toBe(false);
    // WS_READY epoch 与 host-facts bootAt 同代同值：host-facts 在 web-server 行
    // 装配之后才落盘，epoch 不能读盘取（否则每代滞后一代）。
    // epoch 经 WS_READY/healthz 对外——healthz 与 WS_READY 同一服务字段，HTTP 直测
    const health = JSON.parse(await (await fetch(`http://127.0.0.1:${host.web.port}/healthz`)).text()) as { epoch: string };
    expect(health.epoch).toBe(facts.bootAt);
    // 契约 = 注册面聚合：贡献行（timer-face/profile-face）boot 即注册，
    // 契约缓存落盘（壳侧 boot 静态面数据源）
    const contract = JSON.parse(fs.readFileSync(path.join(dataRoot, 'meta', 'host-face-contract.json'), 'utf-8')) as {
      tools: Array<{ name: string }>;
    };
    // 工具集 = 各贡献行注册面聚合：inbound-face 贡献 dispatch_task / send_reply
    //（宿主能力面）；判定者读面五工具（list_conversations / read_conversation /
    // search_history / dispatch_status / probe_path）；alerts-face 贡献
    // resolve_alert（告警判定登记处置；gate.agents 随判定者）；schedule-face 贡献
    // schedule（用户日程 declare/clear/status；needPermission——cr-2142）
    expect(contract.tools.map((t) => t.name).sort()).toEqual([
      'dispatch_status', 'dispatch_task', 'list_conversations', 'probe_path',
      'read_conversation', 'resolve_alert', 'schedule', 'search_history', 'send_reply',
      'timer', 'update_agent_profile',
    ]);

    // webServer 消费者在单树形态下必须真激活（双 ctx 形态恒 PENDING 的静默面）
    const names = host.fibers.map((fiber) => fiber.name);
    for (const name of ['ac-ws-bridge', 'ac-remote-link', 'ac-host-rows/agent-admin']) {
      expect(names).toContain(name);
    }

    // 身份编辑面行真在册：写口活 + 模板面经 preset-builtin 行注入
    const agents = (host.ctx as unknown as { agents: HostAgentsFace }).agents;
    expect(agents.templates().map((t) => t.id)).toEqual(['standard', 'creator', 'abap-dev']);
    agents.saveAgent({ id: 'wired', model: 'mock' });
    expect(fs.existsSync(path.join(dataRoot, 'agents', 'wired', 'agent.patch.yml'))).toBe(true); // 写口 = agent.patch.yml
    expect(agents.agentIds()).toContain('wired');

    // agent-admin 写侧 RPC 面：六方法在册 + 全链真跑（写口单源落盘）
    const web = (host.ctx as unknown as { webServer: WebRpcFace }).webServer;
    const methods = web.rpcMethods();
    for (const method of ['agents/get-config', 'agents/create', 'agents/update-config',
      'agents/delete', 'agents/save-doc', 'agents/read-doc']) {
      expect(methods).toContain(method);
    }
    const created = await web.callRpc('agents/create', { config: { name: 'Write Face', model: 'mock@deepseek-chat' } }) as {
      config: { id: string; model: string; provider?: string };
    };
    expect(created.config.id).toBe('write-face');
    expect(created.config).toMatchObject({ model: 'deepseek-chat', provider: 'mock' });
    const updated = await web.callRpc('agents/update-config', { agentId: 'write-face', patch: { description: '改过' } }) as {
      changed: string[];
    };
    expect(updated.changed).toEqual(['description']);
    await web.callRpc('agents/save-doc', { agentId: 'write-face', name: 'AGENT.md', content: '# 身份' });
    const doc = await web.callRpc('agents/read-doc', { agentId: 'write-face', name: 'AGENT.md' }) as { content: string };
    expect(doc.content.trim()).toBe('# 身份');
    const removed = await web.callRpc('agents/delete', { agentId: 'write-face' }) as { removed: boolean };
    expect(removed.removed).toBe(true);
    expect(fs.existsSync(path.join(dataRoot, 'agents', 'write-face'))).toBe(false);

    // 群存储行：成员表 CRUD + 成员流预登记 + 读面（send 扇出归 e2e）
    for (const method of ['group/list', 'group/create', 'group/delete', 'group/join', 'group/leave',
      'group/rename', 'group/set-description', 'group/send', 'group/history']) {
      expect(methods).toContain(method);
    }
    const grp = await web.callRpc('group/create', { name: '测试群', members: ['wired'] }) as { group: { id: string; members: string[] } };
    expect(grp.group.members).toEqual(['wired']);
    // 成员流 uuid 预登记（多发送方子集一致校验的输入面）：user 与成员来信均放行
    expect(host.po.registry.lookup(grp.group.id + '~wired')?.participants.sort()).toEqual(['user', 'wired']);
    const joined = await web.callRpc('group/join', { groupId: grp.group.id, agentId: 'wired' }) as { joined: boolean };
    expect(joined.joined).toBe(true); // 幂等
    const hist = await web.callRpc('group/history', { groupId: grp.group.id }) as { messages: unknown[] };
    expect(hist.messages).toEqual([]);
    const deleted = await web.callRpc('group/delete', { groupId: grp.group.id }) as { deleted: boolean };
    expect(deleted.deleted).toBe(true);

    // 插件治理面：装载裁决 + 熔断 + 行偏好急救 + 市场行（沿用
    // 导入，inject ['webServer','pluginRegistry']——两服务同树才激活）
    for (const method of ['plugin/installed', 'plugin/stage', 'plugin/approve', 'plugin/reject',
      'plugin/uninstall', 'plugin/rows', 'plugin/load-health', 'plugin/load-failure',
      'rows/list', 'rows/set', 'rows/reset', 'market/search', 'market/stage']) {
      expect(methods).toContain(method);
    }
    const setRows = await web.callRpc('rows/set', { id: 'backup', disabled: true }) as {
      state: string; restartRequired: boolean; rows: Array<{ id: string; disabled: boolean }>;
    };
    expect(setRows.state).toBe('written');
    // 恒冷生效（偏好文件写即生效于下次 boot，不热更）
    expect(setRows.restartRequired).toBe(true);
    expect(setRows.rows.find((row) => row.id === 'backup')?.disabled).toBe(true);
    expect(fs.existsSync(path.join(dataRoot, 'host-rows.json'))).toBe(true);
    await web.callRpc('rows/reset');
    expect(JSON.parse(fs.readFileSync(path.join(dataRoot, 'host-rows.json'), 'utf-8'))).toEqual([]);

    // 全局配置写面：单树里 web-api 经 ctx.get('config') 拿到 config 行
    // 服务（配置落盘单源），池 api_key 走 credentials/ 侧信道
    for (const method of ['config/get', 'config/set', 'config/delete', 'config/save', 'llm/pool-credential']) {
      expect(methods).toContain(method);
    }
    await web.callRpc('config/set', { key: 'llmProviders', value: { probe: { api_key: 'sk-boot-probe' } } });
    const cfg = await web.callRpc('config/get') as { config: { llmProviders?: Record<string, { api_key?: string }> } };
    const pools = cfg.config.llmProviders ?? {};
    expect(Object.keys(pools)).toEqual(['probe']);
    expect(pools['probe'].api_key).toBe('••••••••');
    expect(fs.readFileSync(path.join(dataRoot, 'config.json'), 'utf-8')).not.toContain('sk-boot-probe');
    expect(fs.readdirSync(path.join(dataRoot, 'credentials'))).toContain('__GLOBAL___POOL%3APROBE_API_KEY.enc');
    await web.callRpc('config/delete', { key: 'llmProviders' });
    // 宿主直读面：timer / 预设 / 标签 / 技能 / 快照 / 用量 / 版本 / 事件治理
    const saved = await web.callRpc('timer/save', {
      agentId: 'wired', entries: [{ id: 't1', enabled: true, when: [{ kind: 'daily', at: '09:00' }], action: { text: '早' } }],
    }) as { saved: boolean; owner: string };
    expect(saved).toMatchObject({ saved: true, owner: 'wired' });
    const entries = await web.callRpc('timer/entries', { agentId: 'wired' }) as { owner: string; entries: Array<{ id: string }> };
    expect(entries.owner).toBe('wired');
    expect(entries.entries.map((e) => e.id)).toEqual(['t1']);
    await expect(web.callRpc('timer/save', { agentId: 'wired', entries: [{ id: 'x', enabled: true, when: [], action: { text: '' } }] })).rejects.toThrow(/when/);
    const presets = await web.callRpc('agents/presets') as { presets: Array<{ id: string }> };
    // id = 预设 Agent 身份（物化时用的 __name__ 形式——独立会话可选用）
    expect(presets.presets.map((t) => t.id).sort()).toEqual(['__abap_dev__', '__creator__', '__standard__']);
    // 无 tags/catalog RPC（能力 tags 目录消费面不存在）——方法不在册
    await expect(web.callRpc('tags/catalog')).rejects.toThrow();
    // 技能目录 = 数据根 <root>/skills 直读（frontmatter name/description）
    fs.mkdirSync(path.join(dataRoot, 'skills', 'demo-skill'), { recursive: true });
    fs.writeFileSync(path.join(dataRoot, 'skills', 'demo-skill', 'SKILL.md'), '---\nname: demo\ndescription: 演示技能\n---\n正文', 'utf-8');
    const skills = await web.callRpc('skills/list', { agentId: 'wired' }) as { skills: { global: Array<{ name: string; description: string }> } };
    expect(skills.skills.global.map((s) => [s.name, s.description])).toEqual([['demo', '演示技能']]);
    // 文件快照：空清单 + 磁盘终版读取
    expect((await web.callRpc('fileSnapshots/list', { conversationId: 'c1' }) as { snapshots: unknown[] }).snapshots).toEqual([]);
    const noteFile = path.join(dataRoot, 'note.txt');
    fs.writeFileSync(noteFile, '你好', 'utf-8');
    const current = await web.callRpc('fileSnapshots/read-current', { paths: [noteFile] }) as { contents: Record<string, string | null> };
    expect(current.contents[noteFile]).toBe('你好');
    // 文件版本链读面：三方法在册 + 空链往返（limits = GC 双限单源）+ blob 缺席
    for (const method of ['fileVersions/chain', 'fileVersions/diff', 'fileVersions/content']) {
      expect(methods).toContain(method);
    }
    const chain = await web.callRpc('fileVersions/chain', { absPath: noteFile }) as { pathKey: string; entries: unknown[]; limits: Record<string, number> };
    expect(chain.pathKey).toMatch(/^[0-9a-f]{32}$/);
    expect(chain.entries).toEqual([]);
    expect(chain.limits).toMatchObject({ keepPerFile: expect.any(Number), maxAgeDays: expect.any(Number) });
    expect(await web.callRpc('fileVersions/diff', { pathKey: chain.pathKey, from: '0'.repeat(64), to: '0'.repeat(64) })).toEqual({ available: false });
    expect(await web.callRpc('fileVersions/content', { pathKey: chain.pathKey, hash: '0'.repeat(64) })).toEqual({ available: false });
    // 用量汇总：主线同形九维
    const usage = await web.callRpc('usage/tokens') as Record<string, unknown>;
    for (const key of ['byAgent', 'byModel', 'byDay', 'byDayModel', 'byDayPair', 'byConversation', 'byPair', 'bySelfSession', 'totals']) {
      expect(usage).toHaveProperty(key);
    }
    // 版本面：仓库 package.json + 无自更新通道的显式上报
    const version = await web.callRpc('system/version') as { current: string };
    expect(version.current).toMatch(/^\d+\.\d+\.\d+/);
    expect((await web.callRpc('system/version-check') as { checkFailed?: boolean }).checkFailed).toBe(true);
    expect(typeof (await web.callRpc('system/version-changelog') as { content: string }).content).toBe('string');
    await expect(web.callRpc('system/version-update')).rejects.toThrow(/自更新/);
    // 事件治理写口（config events.disabled——host 单树有 eventPolicy 行）
    const policy = await web.callRpc('events/policy-set', { key: 'logger-console::config/changed', disabled: true }) as { set: boolean; disabledList: string[] };
    expect(policy.set).toBe(true);
    expect(policy.disabledList).toContain('logger-console::config/changed');
    // 事件目录面：宿主树活态 ≥ eventPolicy 自己的注册面（快照底座 + 宿主
    // _hooks 并——bootHost 无 catalogFile 传参时快照走包相对缺省，仍非空）；
    // policy-list 同源可读
    const listeners = await web.callRpc('events/listeners') as { events: Array<{ name: string }> };
    expect(listeners.events.length).toBeGreaterThan(0);
    const policyView = await web.callRpc('events/policy-list') as { disabled: string[]; live: string[] };
    expect(policyView.disabled).toContain('logger-console::config/changed');
    expect(policyView.live.length).toBeGreaterThan(0);
    const after = JSON.parse(fs.readFileSync(path.join(dataRoot, 'config.json'), 'utf-8')) as Record<string, unknown>;
    expect(after.llmProviders).toBeUndefined();
    // 工作区域：本机目录浏览（原生选择/系统打开只在真机手动验证——
    // 测试面不触发窗口副作用，只验错误分支与参数闸）
    const roots = await web.callRpc('workspace/browse-dirs', {}) as { roots?: Array<{ path: string }>; dirs: unknown[] };
    expect(Array.isArray(roots.roots)).toBe(true);
    expect(roots.roots!.length).toBeGreaterThan(0);
    expect(roots.dirs).toEqual([]);
    const listed = await web.callRpc('workspace/browse-dirs', { path: dataRoot }) as { dirs: Array<{ name: string }> };
    expect(listed.dirs.map((d) => d.name)).toContain('agents');
    expect((await web.callRpc('workspace/browse-dirs', { path: 'relative/path' }) as { error?: string }).error).toMatch(/绝对路径/);
    expect((await web.callRpc('workspace/open-local', { path: 'no-such-file.txt' }) as { error?: string }).error).toMatch(/不存在/);
    // open-dir（与主线 resolveOpenDir 同语义）：workspaceId 未登记 = error；
    // 未知 agentId 走 treeBase 语义落数据根（会真开资源管理器，测试面不触达）
    expect((await web.callRpc('workspace/open-dir', { workspaceId: 'ws-ghost' }) as { error?: string }).error)
      .toMatch(/工作区不存在/);
    // 插件目录面：builtin = 行集目录（宿主行 assembled），local/pending 空
    const catalog = await web.callRpc('plugin/catalog') as {
      builtin: Array<{ name: string; assembled: boolean; entryId: string }>; local: unknown[]; pending: unknown[]; note?: string;
    };
    expect(catalog.builtin.length).toBeGreaterThan(40);
    expect(catalog.builtin.find((r) => r.name === 'web-api')?.assembled).toBe(true);
    expect(catalog.builtin.find((r) => r.name === 'conversation')?.assembled).toBe(false); // 壳行
    expect(catalog.local).toEqual([]);
    expect(catalog.pending).toEqual([]);
    expect(catalog.note).toMatch(/行集条目/);
    // 装载/热更语义在 preview 不存在 → 可读原因 fail-loud（不空转）
    await expect(web.callRpc('plugin/load', { dir: '/' })).rejects.toThrow(/不装载第三方代码/);
    await expect(web.callRpc('plugin/unload', { name: 'x' })).rejects.toThrow(/不驻留第三方代码/);
    await expect(web.callRpc('plugin/patch-set', { key: 'k', value: 1 })).rejects.toThrow(/退役/);
    // 模型连接面：按 config llmProviders 投影（模型清单 + 能力元数据）
    fs.writeFileSync(path.join(dataRoot, 'config.json'), JSON.stringify({
      llmProviders: { demo: { base_url: 'https://demo.example/', models: ['m1', { model: 'm2', vision: true }] } },
    }), 'utf-8');
    const llm = await web.callRpc('llm/providers') as {
      providers: string[]; stats: Array<{ name: string; models: string[]; instantiated: boolean; baseUrl?: string; modelMeta?: Record<string, { vision?: boolean }> }>;
    };
    expect(llm.providers).toEqual(['demo']);
    expect(llm.stats[0].models).toEqual(['m1', 'm2']);
    expect(llm.stats[0].baseUrl).toBe('https://demo.example/');
    expect(llm.stats[0].modelMeta?.m2.vision).toBe(true);
    expect(llm.stats[0].instantiated).toBe(false); // 宿主进程无 provider 实例（池在壳内）
  });

  it('偏好裁剪：disable 一行 = 派生集少一行（缺行 fail-loud 已无目标行——全就位）', async () => {
    const dataRoot = sandboxRoot('host-boot-missing-test');
    const h = await bootHost({ dataRoot, catalogFile: CATALOG, preferences: [{ id: 'backup', disabled: true }] });
    expect(h.rowIds).not.toContain('backup');
    expect(h.rowIds.length).toBe(35); // 全集 36 - disabled backup
    await h.close();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  it('装配终检 fail-loud：依赖行被显式排除 → 未激活', async () => {
    // agent-admin inject ['webServer','agents']：摘 agents 行 = 本行 PENDING
    //（双 ctx 形态下这条洞是静默的——终检即断根点）
    const dataRoot = sandboxRoot('host-boot-pending-test');
    await expect(bootHost({
      dataRoot,
      catalogFile: CATALOG,
      preferences: [{ id: 'agents', disabled: true }],
    })).rejects.toThrow(/未激活/);
    // fail-loud 路径的行卸载是异步收尾（session-index 的 SQLite 句柄随
    // effect disposer 关闭）——Windows 上句柄未及释放即删目录会 EPERM，
    // 短暂重试后仍锁则留待进程退出（sandbox 目录不入库）
    for (let i = 0; i < 10; i++) {
      try { fs.rmSync(dataRoot, { recursive: true, force: true }); break; } catch { await new Promise((r) => setTimeout(r, 200)); }
    }
  });
});

describe('restart_host 完成通知 × 保留字端点闸', () => {
  it('host.restart：agentId 为保留字（user）→ accepted:false 且不落标记、不触重启；省略 agentId → 只重启不通知', async () => {
    const dataRoot = sandboxRoot('host-boot-restart-notify-test');
    const restarts: string[] = [];
    const h = await bootHost({ dataRoot, catalogFile: CATALOG, orchestrate: false, onRestartRequest: (s) => { restarts.push(s); } });
    const desk = h.po.serviceDesk!;
    const rejected = await desk.handle({ svc: 'host.restart', reqId: 'r1', payload: { agentId: 'user', conversationId: null } }, null) as { ok: boolean; error?: string };
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toMatch(/保留字端点/);
    expect(fs.existsSync(path.join(dataRoot, '.runtime', 'restart-host-notify.json'))).toBe(false); // 未落标记
    expect(restarts).toEqual([]); // 未触重启
    const accepted = await desk.handle({ svc: 'host.restart', reqId: 'r2', payload: { agentId: 'creator', conversationId: 'c1' } }, null) as { ok: boolean; result: { accepted: boolean } };
    expect(accepted).toMatchObject({ ok: true, result: { accepted: true } });
    expect(restarts).toEqual(['creator']);
    expect(JSON.parse(fs.readFileSync(path.join(dataRoot, '.runtime', 'restart-host-notify.json'), 'utf-8')))
      .toMatchObject({ sender: 'creator', conversationId: 'c1' });
    await h.close();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  it('boot 通知段：旧代标记 sender=user（保留字）→ 跳过投递、标记已删、outbox 零死信', async () => {
    const dataRoot = sandboxRoot('host-boot-restart-notify-test-2');
    fs.mkdirSync(path.join(dataRoot, '.runtime'), { recursive: true });
    fs.writeFileSync(path.join(dataRoot, '.runtime', 'restart-host-notify.json'),
      JSON.stringify({ sender: 'user', conversationId: null, requestedAt: new Date().toISOString() }), 'utf-8');
    const h = await bootHost({ dataRoot, catalogFile: CATALOG, orchestrate: false });
    expect(fs.existsSync(path.join(dataRoot, '.runtime', 'restart-host-notify.json'))).toBe(false); // 读后即删
    const outboxDir = path.join(dataRoot, 'outbox');
    expect(fs.existsSync(outboxDir) ? fs.readdirSync(outboxDir) : []).toEqual([]); // 零死信
    await h.close();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });
});

describe('boot viewer 投影对账自愈（读时投影固有属性）', () => {
  it('agent 账本在场 viewer 缺席 → boot 不物化；终稿层读时投影恒可读（清 viewer/ 自愈成为读面属性）', async () => {
    const dataRoot = sandboxRoot('host-boot-projection-test');
    // 第一层真值在场、第三层投影缺席（清 viewer/ 后的形态）
    const uuid = 'proj-1';
    const w = new LedgerWriter(path.join(dataRoot, 'agents', 'helper', 'sessions', uuid),
      { participants: ['helper', 'user'], kind: 'user' });
    await w.deliver({ role: 'agent', content: '你好，投影对账', agent_id: 'helper', uuid, requestId: 'r1' });
    const h = await bootHost({ dataRoot, catalogFile: CATALOG, orchestrate: false });
    // boot 不补建 viewer 文件（无物化派生）
    const proj = path.join(dataRoot, 'viewer', 'sessions', uuid, 'messages.jsonl');
    expect(fs.existsSync(proj)).toBe(false);
    // 自愈是读面属性：终稿层 = agent 域账本读时投影，恒可读、恒幂等
    expect(projectUserReplay(dataRoot, uuid).map((r) => [r.role, r.content]))
      .toEqual([['peer', '你好，投影对账']]);
    await h.close();
    const h2 = await bootHost({ dataRoot, catalogFile: CATALOG, orchestrate: false });
    expect(fs.existsSync(proj)).toBe(false); // 重复 boot 同样零物化
    expect(projectUserReplay(dataRoot, uuid)).toHaveLength(1);
    await h2.close();
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }, 60000);
});

describe('host.patch.yml 用户差量层', () => {
  it('custom 停用一行 = 派生行集少一行（∪ host-rows 镜像窗口）', async () => {
    const dataRoot = sandboxRoot('test-host-custom');
    try {
      const all = await bootHost({ dataRoot: dataRoot + '-a', catalogFile: CATALOG, orchestrate: false });
      const base = all.rowIds.length;
      await all.close();
      fs.mkdirSync(path.join(dataRoot + '-b', 'profile'), { recursive: true });
      fs.writeFileSync(path.join(dataRoot + '-b', 'profile', 'host.patch.yml'),
        '- id: plugin-market' + String.fromCharCode(10) + '  disabled: true' + String.fromCharCode(10));
      const cut = await bootHost({ dataRoot: dataRoot + '-b', catalogFile: CATALOG, orchestrate: false });
      expect(cut.rowIds).toHaveLength(base - 1);
      expect(cut.rowIds).not.toContain('plugin-market');
      await cut.close();
    } finally {
      fs.rmSync(dataRoot, { recursive: true, force: true });
      fs.rmSync(dataRoot + '-a', { recursive: true, force: true });
      fs.rmSync(dataRoot + '-b', { recursive: true, force: true });
    }
  }, 30000);
});

describe('测试数据根与宿主锚隔离（cr-2202）', () => {
  it('测试进程不继承真实数据根 / 安装锚 env；沙箱根恒在 sandbox/ 下且按 pid 隔离', () => {
    expect(process.env.AGENTCHAT_DATA_ROOT).toBeUndefined();
    expect(process.env.AGENTCHAT_HOME).toBeUndefined();
    expect(path.resolve(ROOT).startsWith(SANDBOX + path.sep)).toBe(true);
    expect(ROOT.endsWith('-' + process.pid)).toBe(true);
  });
});
