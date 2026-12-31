// ============================================================
// e2e-host-web.test.ts —— 宿主 web 面接线端到端
//
// 真链路：bootHostWeb → WS 连接（ws/ready）→ rpc/call 往返（deliver /
// history / agents/list）→ UserStub 投递 + user 账本直读对齐。
// 数据根恒 sandbox/（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import WebSocket from 'ws';
import { RPC_CALL, RPC_RESULT, WS_READY } from 'ac-ws-protocol';
import { deriveKey, machineMaterial, readCredential } from 'ac-credentials-core';
import { bootHostWeb, type HostWebResult } from '../src/host-web.ts';
import { LedgerWriter, sessionDir } from 'ac-ledger';
import { writeAgentConfig } from 'ac-agents-core';

const ROOT = path.join('sandbox', 'test-host-web-' + process.pid);
let host: HostWebResult | null = null;
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(async () => {
  if (host !== null) { await host.close(); host = null; }
  fs.rmSync(ROOT, { recursive: true, force: true });
});

function connect(port: number): Promise<{ ws: WebSocket; connId: string }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws');
    ws.once('open', () => {
      ws.once('message', (data) => {
        try {
          const m = JSON.parse(String(data)) as { type?: string; data?: { connId?: string } };
          if (m.type === WS_READY && typeof m.data?.connId === 'string') {
            resolve({ ws, connId: m.data.connId });
          } else reject(new Error('首帧非 ws/ready: ' + String(m.type)));
        } catch (e) { reject(e); }
      });
    });
    ws.once('error', reject);
  });
}

let rpcSeq = 0;
function rpc<T>(ws: WebSocket, method: string, params: Record<string, unknown>): Promise<T> {
  const requestId = 't-' + (++rpcSeq);
  return new Promise<T>((resolve, reject) => {
    const onMessage = (data: WebSocket.RawData): void => {
      try {
        const m = JSON.parse(String(data)) as { type?: string; data?: { requestId?: string; ok?: boolean; result?: unknown; error?: string } };
        if (m.type === RPC_RESULT && m.data?.requestId === requestId) {
          ws.off('message', onMessage);
          if (m.data.ok) resolve(m.data.result as T);
          else reject(new Error(m.data.error ?? 'rpc 失败'));
        }
      } catch { /* 非 JSON 帧忽略 */ }
    };
    ws.on('message', onMessage);
    ws.send(JSON.stringify({ type: RPC_CALL, data: { method, requestId, params } }));
  });
}

describe('宿主 web 面接线', () => {
  it('WS rpc 往返：deliver → user 桩投递 → history 回放对齐 → agents/list', async () => {
    // 种一个 agent 配置（agents/list 数据源 + deliver 目标）
    const agentDir = path.join(ROOT, 'agents', 'alpha');
    fs.mkdirSync(agentDir, { recursive: true });
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock', description: '阿尔法', access: 'full-access' });
    // 头像在场（agents/list 据此注入 hasAvatar/avatarVersion——版本化 URL 面）
    fs.writeFileSync(path.join(agentDir, 'avatar.png'), Buffer.from('<png>'));
    // 会话流域污染样本：pair 对角线域的兜底 config + 无 config 的
    // 子域目录——都不得进名册/healthz agents 计数
    fs.mkdirSync(path.join(ROOT, 'agents', 'alpha~alpha'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'agents', 'alpha~alpha', 'config.json'), JSON.stringify({ id: 'alpha~alpha' }), 'utf-8');
    fs.mkdirSync(path.join(ROOT, 'agents', 'sub_1'), { recursive: true });
    // 派生子身份：物化在 children/ 树，运行期又在顶层留兜底 config
    //（supervise 预置只含 id）——不得进名册/计数
    fs.mkdirSync(path.join(ROOT, 'agents', 'alpha', 'children', 'sub-x'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'agents', 'alpha', 'children', 'sub-x', 'config.json'), JSON.stringify({ id: 'sub-x' }), 'utf-8');
    fs.mkdirSync(path.join(ROOT, 'agents', 'sub-x'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'agents', 'sub-x', 'config.json'), JSON.stringify({ id: 'sub-x' }), 'utf-8');
    fs.writeFileSync(path.join(ROOT, 'config.json'), '{}', 'utf-8'); // healthz ok 面

    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);

    // ① agents/list：agents-core 直读 + 全量 config 展开 + 头像版本（名册四道
    // 闸：config 在场/身份词形/非预设词形/非派生子身份——子身份不入列）
    const list = await rpc<{ agents: Array<{ id: string; name?: string; description?: string; access?: string; hasAvatar?: boolean; avatarVersion?: string }> }>(ws, 'agents/list', {});
    expect(list.agents.map((a) => a.id)).toEqual(['alpha']);
    expect(list.agents[0]).toMatchObject({ description: '阿尔法', hasAvatar: true }); // agents/list 不投影 access 档位
    expect(list.agents[0]!.avatarVersion).toMatch(/^\d+:\d+$/);

    // ①a 预设清单头像：预设不进名册〔见上四道闸〕，头像经 agents/presets
    // 下发——三预设恒有（模板自带）+ 版本化 URL 所需 avatarVersion
    const catalog = await rpc<{ presets: Array<{ id: string; hasAvatar?: boolean; avatarVersion?: string }> }>(ws, 'agents/presets', {});
    expect(catalog.presets.map((p) => p.id)).toEqual(['__standard__', '__creator__', '__abap_dev__']);
    for (const preset of catalog.presets) {
      expect(preset.hasAvatar).toBe(true);
      expect(preset.avatarVersion).toMatch(/^\d+:\d+$/);
    }

    // ①b healthz agents 计数与名册同轴（裸目录计数会把 pair/子域误算）
    const hz = await fetch('http://127.0.0.1:' + host.port + '/api/healthz');
    expect(hz.status).toBe(200);
    expect(await hz.json()).toMatchObject({ ok: true, host: 'preview-host', agents: 1 });
    // 头像静态面（三条路由）住 agent-admin 行——本 e2e 装配面（webui +
    // web-api 两行）不含，路由级由 agent-admin-row.test 单测 + 产品宿主活体覆盖

    // ② deliver：UserStub 签发 + 邮局投递（agent 不可达 → outbox 滞留——
    // at-least-once；本测只验 user 半边链路，不依赖壳在线）。UserStub
    // 只投递不落账——发言行由壳侧落 agent 域入站行；agent 离线形态下
    // 入站行按壳侧形态手落（fixture）。
    const outcome = await rpc<{ kind: string; uuid: string }>(ws, 'conversation/deliver', {
      agentId: 'alpha', message: '第一问', requestId: 'rq-w1',
    });
    expect(outcome.kind).toBe('run');
    // 无显式 conversationId 的直答归一对桶键（不新签发 uuid，免得直答会话
    // 碎化）；显式入参（single sid）仍原样透传
    expect(outcome.uuid).toBe('alpha~user');
    const landWriter = new LedgerWriter(sessionDir(ROOT, 'alpha', outcome.uuid), { participants: ['alpha', 'user'], kind: 'user' });
    const landUserRow = async (text: string, requestId: string): Promise<boolean> =>
      landWriter.deliver({ role: 'agent', content: text, agent_id: 'user', requestId, uuid: outcome.uuid });
    await landUserRow('第一问', 'rq-w1');

    // ③ history：终稿层读时投影（projectUserReplay）——agent 域入站行落账即达
    const history = await rpc<{ records: Array<{ role: string; content: string; timestamp?: number }>; total: number }>(ws, 'session/history', {
      conversationId: outcome.uuid,
    });
    expect(history.total).toBe(1);
    expect(history.records[0]).toMatchObject({ role: 'user', content: '第一问' });
    // 行时刻在场：前端历史排序事实键（epoch ms）——缺席会让刷新后 user 行沉底乱序
    expect(typeof history.records[0].timestamp).toBe('number');

    // 幂等：同 requestId 重发 + 壳侧同键落账 → agent 域不重复行（requestId 准入）
    await rpc(ws, 'conversation/deliver', { agentId: 'alpha', message: '第一问', requestId: 'rq-w1', conversationId: outcome.uuid });
    expect(await landUserRow('第一问', 'rq-w1')).toBe(false); // 同键入站重发短路
    const again = await rpc<{ total: number }>(ws, 'session/history', { conversationId: outcome.uuid });
    expect(again.total).toBe(1);

    ws.close();
  }, 30_000);

  // deliver 顶层 attachments 进信封 payload（图片不降级成 [附件] 路径行）。
  // agent 离线 → outbox 滞留，信封即断言面。
  it('deliver attachments 透传到信封（outbox）；非法项丢弃不背包', async () => {
    writeAgentConfig(ROOT, { id: 'alpha' });
    fs.writeFileSync(path.join(ROOT, 'config.json'), '{}', 'utf-8');
    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);
    const atts = [{ kind: 'image', ref: 'files/alpha/_tmp/x.png', mime: 'image/png' }];
    await rpc(ws, 'conversation/deliver', { agentId: 'alpha', message: '看图', requestId: 'rq-att', attachments: atts });
    const entry = JSON.parse(fs.readFileSync(path.join(ROOT, 'outbox', '1-rq-att.json'), 'utf-8')) as { envelope: { payload: { text?: string; attachments?: unknown } } };
    // WebUI 发言 = 用户端点直接发言——payload.meta.origin 恒 'direct'（发信点显式）
    expect(entry.envelope.payload).toEqual({ text: '看图', attachments: atts, meta: { origin: 'direct' } });
    // 非法项（缺 ref）→ 整组丢弃，信封不带空键
    await rpc(ws, 'conversation/deliver', { agentId: 'alpha', message: '再看', requestId: 'rq-att2', attachments: [{ kind: 'image' }] });
    const entry2 = JSON.parse(fs.readFileSync(path.join(ROOT, 'outbox', '2-rq-att2.json'), 'utf-8')) as { envelope: { payload: Record<string, unknown> } };
    expect(entry2.envelope.payload.attachments).toBeUndefined();
    ws.close();
  }, 30_000);

  // user 虚拟身份必须在名册：isAgentIdentity 只判词形，保留字拒斥不得
  // 内嵌其中——否则 user 被名册除名 → 前端 getAgentAvatar('user') 恒 null
  // → 用户头像全域消失。
  it('agents/list 投影 user 虚拟身份（头像链）', async () => {
    writeAgentConfig(ROOT, { id: 'user', name: '风栗', virtual: true });
    fs.writeFileSync(path.join(ROOT, 'agents', 'user', 'avatar.png'), Buffer.from('<png>'));
    fs.writeFileSync(path.join(ROOT, 'config.json'), '{}', 'utf-8');
    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);
    const list = await rpc<{ agents: Array<{ id: string; name?: string; hasAvatar?: boolean; avatarVersion?: string }> }>(ws, 'agents/list', {});
    const user = list.agents.find((a) => a.id === 'user');
    expect(user).toMatchObject({ name: '风栗', hasAvatar: true });
    expect(user!.avatarVersion).toMatch(/^\d+:\d+$/);
    ws.close();
  }, 30_000);

  it('GET /api/ui/wire：装配态投影；boot-graph / hello 端点 404', async () => {
    host = await bootHostWeb({ dataRoot: ROOT });
    const res = await fetch('http://127.0.0.1:' + host.port + '/api/ui/wire');
    expect(res.status).toBe(200);
    const wire = await res.json() as { rows: unknown[]; seeds: Record<string, string>; warnings: string[] };
    expect(Array.isArray(wire.rows)).toBe(true);
    expect(wire.warnings).toEqual([]);
    // 缺席端点 fail-loud：boot-graph / hello 一律 404
    expect((await fetch('http://127.0.0.1:' + host.port + '/api/ui/boot-graph')).status).toBe(404);
    expect((await fetch('http://127.0.0.1:' + host.port + '/api/ui/hello')).status).toBe(404);
  }, 30_000);
  it('缺参 fail：deliver 无 agentId → rpc error', async () => {
    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);
    await expect(rpc(ws, 'conversation/deliver', { message: 'x' })).rejects.toThrow(/agentId/);
    ws.close();
  }, 30_000);

  // 配置写面：真凭据加密落盘 + 真 config.json + 真 WS rpc。
  // 不变式：api_key 明文永不进 config.json，只进 credentials/<credentialKey>.enc。
  it('config 写面：池 api_key 侧信道落 credentials/ → config.json 无 key → 掩码回读', async () => {
    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);
    const key = deriveKey(machineMaterial());
    const configFile = path.join(ROOT, 'config.json');
    const onDisk = (): Record<string, any> => JSON.parse(fs.readFileSync(configFile, 'utf-8')) as Record<string, any>;

    // ① config/set 两域新 key：凭据进 credentials/（冒号转义文件名），配置剥离
    await rpc(ws, 'config/set', {
      key: 'llmProviders',
      value: { deepseek: { api_key: 'sk-e2e-secret', base_url: 'https://api.deepseek.com/' } },
    });
    await rpc(ws, 'config/set', { key: 'searchProviders', value: { tavily: { api_key: 'sk-e2e-tavily' } } });
    expect(onDisk().llmProviders).toEqual({ deepseek: { base_url: 'https://api.deepseek.com/' } });
    expect(onDisk().searchProviders).toEqual({ tavily: {} });
    expect(fs.existsSync(path.join(ROOT, 'credentials', '__GLOBAL___POOL%3ADEEPSEEK_API_KEY.enc'))).toBe(true);
    expect(readCredential(ROOT, key, '__GLOBAL___POOL:DEEPSEEK_API_KEY')).toBe('sk-e2e-secret');
    expect(readCredential(ROOT, key, '__GLOBAL___SEARCHPOOL:TAVILY_API_KEY')).toBe('sk-e2e-tavily');

    // ② config/get 回填掩码（已设置 → 掩码；未设置条目 → 空串）
    const got = await rpc<{ config: Record<string, any> }>(ws, 'config/get', {});
    expect(got.config.llmProviders.deepseek).toEqual({ base_url: 'https://api.deepseek.com/', api_key: '••••••••' });
    expect(got.config.searchProviders.tavily).toEqual({ api_key: '••••••••' });

    // ③ 掩码回写 = 不动（凭据不变、盘上仍无明文）
    await rpc(ws, 'config/set', {
      key: 'llmProviders',
      value: { deepseek: { api_key: '••••••••', base_url: 'https://api.deepseek.com/' } },
    });
    expect(readCredential(ROOT, key, '__GLOBAL___POOL:DEEPSEEK_API_KEY')).toBe('sk-e2e-secret');
    expect(fs.readFileSync(configFile, 'utf-8')).not.toContain('sk-e2e-secret');

    // ④ config/save 白名单域 replace：给的键覆盖、缺的键删除
    await rpc(ws, 'config/save', { config: { llmProviders: { glm: { api_key: 'sk-e2e-glm' } } } });
    expect(onDisk().llmProviders).toEqual({ glm: {} });
    expect(onDisk().searchProviders).toBeUndefined();
    expect(readCredential(ROOT, key, '__GLOBAL___POOL:GLM_API_KEY')).toBe('sk-e2e-glm');

    // ⑤ config/delete：注册域外 fail-closed；注册域内删键
    await expect(rpc(ws, 'config/delete', { key: 'sessions' })).rejects.toThrow(/可写域集合/);
    await rpc(ws, 'config/delete', { key: 'llmProviders' });
    expect(onDisk().llmProviders).toBeUndefined();

    // ⑥ llm/pool-credential：删连接清凭据（残留会让种子名发现回写复活条目）
    await rpc(ws, 'llm/pool-credential', { name: 'glm', value: '' });
    expect(readCredential(ROOT, key, '__GLOBAL___POOL:GLM_API_KEY')).toBeNull();

    // ⑦ 点路径整值写的掩码保留（cr-2168）：inbound.channels[].credentials.clientSecret 读面
    //    打码（后缀匹配）→ 面板原样回传 = 不动；现值按点路径自嵌套对象取（首版按顶层键取
    //    致线上凭据丢键）。设置面板「入向通道」的通道编辑器就走这条路
    await rpc(ws, 'config/set', { key: 'inbound.channels', value: [{ id: 'qq', adapter: 'qqbot', credentials: { appId: 'a', clientSecret: 'cs-e2e-keep' }, allowFrom: ['u1'] }] });
    const gotInbound = await rpc<{ config: Record<string, any> }>(ws, 'config/get', {});
    expect(gotInbound.config.inbound.channels[0].credentials).toEqual({ appId: 'a', clientSecret: '••••••••' });
    await rpc(ws, 'config/set', { key: 'inbound.channels', value: [{ ...gotInbound.config.inbound.channels[0], allowFrom: ['u2'] }] });
    expect(onDisk().inbound.channels[0]).toEqual({ id: 'qq', adapter: 'qqbot', credentials: { appId: 'a', clientSecret: 'cs-e2e-keep' }, allowFrom: ['u2'] });

    ws.close();
  }, 30_000);

  // 全局配置声明面：config/schema = row-catalog 顶层
  // globalConfig + globalConfigSections 直吐（各包 ac.globalConfig 声明的构建期
  // 聚合）。不变式：目录内每个声明键都落在可写域集合——声明了就能写（gen 期
  // 聚合闸的运行时镜像，否则面板保存必撞白名单）；每个路由组的落点节在节目录
  // 内（面板据此派生叶——缺叶 = 该组不可达）。
  it('config/schema：声明目录直吐（组 + 节）+ 声明键全部可写（删/写往返零阻力）', async () => {
    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);
    const { groups, sections } = await rpc<{
      groups: Array<{ id: string; owner: string; section?: string; fields: Array<{ key: string }> }>;
      sections: Array<{ id: string; label: string; owners: string[] }>;
    }>(ws, 'config/schema', {});
    expect(groups.length).toBeGreaterThan(0);
    expect(groups[0].id).toBe('devMode'); // order 10 头位（排序稳定：order → owner → id）
    expect(groups.every((g) => g.owner.startsWith('ac-'))).toBe(true);
    expect(sections.map((s) => s.id)).toEqual(['sessions', 'execution', 'auxModels', 'permission', 'files', 'archive', 'skill', 'browser', 'collab', 'mcp', 'inbound', 'alerts', 'remote']); // order → id（sessions 12 会话自动清理 cr-2232；inbound 22 避模型管理叶撞值；auxModels 与 permission 同为 14，按 id 排前）


    const sectionIds = new Set(sections.map((s) => s.id));
    for (const g of groups) {
      if (g.section !== undefined) expect(sectionIds.has(g.section), g.id + ' → ' + g.section).toBe(true);
    }
    expect(groups.filter((g) => g.section === 'files').map((g) => g.id)).toEqual(['fileSnapshots', 'fileVersions', 'fs-tools', 'fsSource']); // 共享节（order → owner → id；fs-tools 为派生组）
    expect(sections.find((s) => s.id === 'files')!.owners).toEqual(['ac-file-snapshots', 'ac-source-core']);
    // 每个声明键过白名单：全新数据根上删键 = 零副作用探针（不构造部分 payload 写）
    for (const g of groups) {
      for (const field of g.fields) {
        const r = await rpc<{ deleted: boolean; key: string }>(ws, 'config/delete', { key: field.key });
        expect(r).toEqual({ deleted: true, key: field.key });
      }
    }
    // 真写往返：声明键 config/set → config/get 回读
    await rpc(ws, 'config/set', { key: 'settings.fileSnapshots.maxBytes', value: 4096 });
    const got = await rpc<{ config: Record<string, any> }>(ws, 'config/get', {});
    expect(got.config.settings.fileSnapshots.maxBytes).toBe(4096);
    ws.close();
  }, 30_000);

  // 会话覆盖面：输入框模型菜单的写读 → deliver 合并点 → 信封载体 →

  // singles 列表回显。1v1 直答键 = pairKey(viewer, agent)（前端不传会话键）。
  it('会话覆盖面：conv-settings 写读 + deliver 合并 + singles/update 同源', async () => {
    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);
    // 会话键用真实 uuid 形：对桶键 alpha~user 过不了词汇闸，不是 single，
    // 不得混进 singles 清单
    const conv = '01999aaa-bbbb-7ccc-8ddd-0123456789ab';

    // ① conv-settings 写读往返（宿主行原生键域校验）+ 盘上单源
    const set = await rpc<{ settings: Record<string, string> }>(ws, 'conv-settings/set', {
      conversationId: conv, patch: { model: 'deepseek@deepseek-flash' },
    });
    expect(set.settings).toEqual({ model: 'deepseek@deepseek-flash' });
    const readBack = await rpc<{ settings: Record<string, string> }>(ws, 'conv-settings/get', { conversationId: conv });
    expect(readBack.settings.model).toBe('deepseek@deepseek-flash');
    expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'conv-settings', conv + '.json'), 'utf-8')))
      .toEqual({ model: 'deepseek@deepseek-flash' });
    // 非法会话键 fail-closed（词法闸在 owning service）
    await expect(rpc(ws, 'conv-settings/get', { conversationId: '../escape' })).rejects.toThrow(/非法/);
    // 草稿哨兵键拒收：新会话未物化时写哨兵 = 键永远到不了真实
    // 会话（approval 对 run 不可见）——写面 fail-loud，正路 = 前端暂存+搬运
    await expect(rpc(ws, 'conv-settings/set', { conversationId: '__pending__', patch: { approval: 'allow' } }))
      .rejects.toThrow(/哨兵/);
    // 键目录只回实验组（主线同款 group 过滤——model/access/toolMode
    // 纯消费键不得混入输入框实验性菜单）。immediate 投影透传（approval
    // 选择即写——泛写口按 def 分流写时机）
    const keys = await rpc<{ keys: Array<{ key: string; group?: string; immediate?: boolean }> }>(ws, 'conv-settings/keys', {});
    expect(keys.keys.map((k) => k.key).sort()).toEqual(['approval', 'browserTier']);
    expect(keys.keys.find((k) => k.key === 'approval')?.immediate).toBe(true);
    expect(keys.keys.find((k) => k.key === 'browserTier')?.immediate).toBeUndefined();

    // ② deliver 合并点：1v1 直答不传 conversationId/model → 按 pairKey 读存盘覆盖。
    // 会话键显式传 uuid 形：singles/update 只认 single，对桶键 alpha~user
    // 过不了词汇闸
    const convUuid = '01999aaa-bbbb-7ccc-8ddd-0123456789ab';
    const delivered = await rpc<{ uuid: string }>(ws, 'conversation/deliver', { agentId: 'alpha', message: '带覆盖一问', conversationId: convUuid });
    // deliver 只投递——入站行按壳侧形态落 agent 域（账本在场 = 会话在场，
    // 会话据此在 singles 面可见）
    const dw = new LedgerWriter(sessionDir(ROOT, 'alpha', delivered.uuid), { participants: ['alpha', 'user'], kind: 'user' });
    await dw.deliver({ role: 'agent', content: '带覆盖一问', agent_id: 'user', uuid: delivered.uuid });
    const envelopeOf = (text: string): { payload?: { text?: string }; model?: string; access?: string } | null => {
      const dir = path.join(ROOT, 'outbox');
      if (!fs.existsSync(dir)) return null;
      for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
        const entry = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf-8')) as {
          envelope?: { payload?: { text?: string }; model?: string; access?: string };
        };
        if (entry.envelope?.payload?.text === text) return entry.envelope;
      }
      return null;
    };
    expect(envelopeOf('带覆盖一问')?.model).toBe('deepseek@deepseek-flash');

    // ③ 显式入参优先（临时换模随信投递、不回写存盘）
    await rpc(ws, 'conversation/deliver', { agentId: 'alpha', message: '临时换模一问', model: 'zai@glm-5.3' });
    expect(envelopeOf('临时换模一问')?.model).toBe('zai@glm-5.3');

    // ⑤ access 档位不随信投递：遗留参数静默剥除
    await rpc(ws, 'conversation/deliver', { agentId: 'alpha', message: '提权一问', access: 'full-access' });
    expect(envelopeOf('提权一问')?.access).toBeUndefined();
    const unchanged = await rpc<{ settings: Record<string, string> }>(ws, 'conv-settings/get', { conversationId: conv });
    expect(unchanged.settings.model).toBe('deepseek@deepseek-flash');

    // ④ singles/update：模型覆盖同源（singles/list 回显）+ 清除即删键删文件
    const updated = await rpc<{ single: { id: string; model?: string } }>(ws, 'singles/update', {
      id: delivered.uuid, model: 'deepseek@deepseek-v4-pro',
    });
    expect(updated.single.model).toBe('deepseek@deepseek-v4-pro');
    const list = await rpc<{ singles: Array<{ id: string; model?: string }> }>(ws, 'singles/list', {});
    expect(list.singles.find((s) => s.id === delivered.uuid)?.model).toBe('deepseek@deepseek-v4-pro');
    const cleared = await rpc<{ single: { model?: string } }>(ws, 'singles/update', { id: delivered.uuid, model: null });
    expect(cleared.single.model).toBeUndefined();
    expect(fs.existsSync(path.join(ROOT, 'meta', 'conv-settings', delivered.uuid + '.json'))).toBe(false);
    // 元数据面：改名走 session.json——与模型覆盖分文件、同时生效
    const renamed = await rpc<{ single: { title?: string } }>(ws, 'singles/update', { id: delivered.uuid, title: '改名' });
    expect(renamed.single.title).toBe('改名');
    expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'sessions', delivered.uuid + '.json'), 'utf-8')).title)
      .toBe('改名');

    ws.close();
  }, 30_000);

  // 独立会话全族：create（含 reuse）→ update → fork → archive → delete；
  // 每次变更都广播 singles/updated（前端 singleBoard 增量合并的单源）。
  it('singles 全族：create/reuse → update → fork → archive → delete + 事件帧', async () => {
    fs.mkdirSync(path.join(ROOT, 'agents', 'alpha'), { recursive: true });
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock' });
    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);
    const events: unknown[][] = [];
    ws.on('message', (data) => {
      try {
        const m = JSON.parse(String(data)) as { type?: string; data?: { args?: unknown[] } };
        if (m.type === 'singles/updated') events.push(m.data?.args ?? []);
      } catch { /* 非 JSON 帧忽略 */ }
    });

    const created = await rpc<{ single: { id: string; agentId: string; status: string; lastActivity?: string } }>(ws, 'singles/create', { agentId: 'alpha' });
    expect(created.single.agentId).toBe('alpha');
    expect(created.single.status).toBe('active');
    // 空会话不带 lastActivity（主线 ac-singles 同义——前端 isSingleFresh
    // 据此呈现新会话开场居中态）
    expect(created.single.lastActivity).toBeUndefined();
    // reuse：同 Agent 的空会话被复用（「新增」不刷屏）
    const reused = await rpc<{ single: { id: string }; reused?: boolean }>(ws, 'singles/create', { agentId: 'alpha', reuse: true });
    expect(reused.reused).toBe(true);
    expect(reused.single.id).toBe(created.single.id);

    // 两条消息（deliver 只投递——发言行按壳侧形态落 agent 域入站行）
    const convWriter = new LedgerWriter(sessionDir(ROOT, 'alpha', created.single.id), { participants: ['alpha', 'user'], kind: 'user' });
    await convWriter.deliver({ role: 'agent', content: '第一问', agent_id: 'user', requestId: 'sq-1', uuid: created.single.id });
    await convWriter.deliver({ role: 'agent', content: '第二问', agent_id: 'user', requestId: 'sq-2', uuid: created.single.id });
    const ledgerFile = path.join(sessionDir(ROOT, 'alpha', created.single.id), 'messages.jsonl');
    const messages = (): Array<Record<string, unknown>> => fs.readFileSync(ledgerFile, 'utf-8')
      .split('\n').filter((l) => l.trim() !== '')
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((r) => r.type !== 'session-header');
    expect(messages()).toHaveLength(2);

    // update：改名 + 模型覆盖（模型仍落 conv-settings 单源）
    const updated = await rpc<{ single: { title?: string; model?: string } }>(ws, 'singles/update', {
      id: created.single.id, title: '改过的标题', model: 'deepseek@deepseek-flash',
    });
    expect(updated.single.title).toBe('改过的标题');
    expect(updated.single.model).toBe('deepseek@deepseek-flash');
    expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'conv-settings', created.single.id + '.json'), 'utf-8')).model)
      .toBe('deepseek@deepseek-flash');
    // 已有消息时不许换/清 Agent（上下文语义）
    await expect(rpc(ws, 'singles/update', { id: created.single.id, agentId: '' })).rejects.toThrow(/已有消息/);

    // fork：以第一条消息为锚点 → 新会话按域复制 1 条（消息流在 agent 域，
    // 分支拷贝逐域进行）、元数据继承
    const anchor = String(messages()[0].message_id);
    const forked = await rpc<{ single: { id: string; title?: string } }>(ws, 'singles/fork', { id: created.single.id, anchorMessageId: anchor });
    expect(forked.single.id).not.toBe(created.single.id);
    expect(forked.single.title).toBe('改过的标题');
    const forkRows = fs.readFileSync(path.join(sessionDir(ROOT, 'alpha', forked.single.id), 'messages.jsonl'), 'utf-8')
      .split('\n').filter((l) => l.trim() !== '');
    expect(forkRows.filter((l) => !l.includes('session-header'))).toHaveLength(1);

    // archive：软删（列表只剩 active）
    await rpc(ws, 'singles/archive', { id: forked.single.id });
    const listed = await rpc<{ singles: Array<{ id: string }> }>(ws, 'singles/list', {});
    expect(listed.singles.map((s) => s.id)).toContain(created.single.id);
    expect(listed.singles.map((s) => s.id)).not.toContain(forked.single.id);

    // delete：硬删（agent 域账本目录 + 元数据 + 覆盖文件一并清）
    await rpc(ws, 'singles/delete', { id: created.single.id });
    expect(fs.existsSync(sessionDir(ROOT, 'alpha', created.single.id))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, 'meta', 'sessions', created.single.id + '.json'))).toBe(false);
    expect(fs.existsSync(path.join(ROOT, 'meta', 'conv-settings', created.single.id + '.json'))).toBe(false);

    // 事件帧：四种 kind 各至少一次（前端列表增量合并的输入）
    const kinds = events.map((args) => args[1]);
    for (const kind of ['created', 'updated', 'archived', 'removed']) expect(kinds).toContain(kind);
    ws.close();
  }, 30_000);

  // 消息面：删一条 / 截断其后——两侧账本同时改写
  it('session/delete-message + session/truncate：账本原子改写（会话全账本生效）', async () => {
    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);
    const conv = 'trunc-conv-1';
    // 发言行按壳侧形态直落 agent 域（deliver 只投递不落账）
    const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
    for (const [i, text] of ['一', '二', '三'].entries()) {
      await w.deliver({ role: 'agent', content: text, agent_id: 'user', requestId: 'tq-' + (i + 1), uuid: conv });
    }
    const file = path.join(sessionDir(ROOT, 'alpha', conv), 'messages.jsonl');
    const read = (): Array<Record<string, unknown>> => fs.readFileSync(file, 'utf-8')
      .split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as Record<string, unknown>);
    const messages = (): Array<Record<string, unknown>> => read().filter((r) => r.type !== 'session-header');
    expect(messages()).toHaveLength(3);

    const middle = String(messages()[1].message_id);
    const del = await rpc<{ deleted: boolean }>(ws, 'session/delete-message', { conversationId: conv, messageId: middle });
    expect(del.deleted).toBe(true);
    expect(messages().map((r) => r.content)).toEqual(['一', '三']);
    expect(read()[0].type).toBe('session-header'); // 表头保留

    const first = String(messages()[0].message_id);
    const trunc = await rpc<{ removed: number }>(ws, 'session/truncate', { conversationId: conv, messageId: first });
    expect(trunc.removed).toBe(2); // 删掉「一」「三」
    expect(messages()).toHaveLength(0);
    const miss = await rpc<{ removed: number }>(ws, 'session/truncate', { conversationId: conv, messageId: 'no-such-msg' });
    expect(miss.removed).toBe(0);
    ws.close();
  }, 30_000);

  // history 工具卡带出：user 终稿行按 run 键关联 agent 账本 journal
  // → steps 投影（思考/工具卡刷新不丢）；未收束 run 标 partial。
  it('session/history：peer 行 run 键带出 steps（result 内联 + partial 判定）', async () => {
    fs.mkdirSync(path.join(ROOT, 'agents', 'alpha'), { recursive: true });
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock' });
    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);
    const conv = 'hist-steps-1';

    // 终稿层读时投影：agent 域自著终稿行带 run 键
    const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
    await w.deliver({ role: 'agent', content: '终稿回复', agent_id: 'alpha', uuid: conv, run: 'run-ok', requestId: 'rq-h1' });
    await w.deliver({ role: 'agent', content: '中断回复', agent_id: 'alpha', uuid: conv, run: 'run-cut', requestId: 'rq-h2' });

    // agent 域 journal：run-ok 收束（工具卡全字段）；run-cut 无 settled 行
    const journalFile = path.join(sessionDir(ROOT, 'alpha', conv), 'journal', 'partials.jsonl');
    fs.mkdirSync(path.dirname(journalFile), { recursive: true });
    fs.writeFileSync(journalFile, [
      JSON.stringify({ type: 'journal-step', run: 'run-ok', step: 1, content: '想', reasoning: '思考', toolCalls: [{ id: 'c1', name: 'read', arguments: '{}' }], toolResults: [{ ok: true, output: '文件内容' }] }),
      JSON.stringify({ type: 'journal-settled', run: 'run-ok', finish: 'ok' }),
      JSON.stringify({ type: 'journal-step', run: 'run-cut', step: 1, content: '', toolCalls: [{ id: 'c2', name: 'write', arguments: '{}' }] }),
    ].join('\n') + '\n', 'utf-8');

    const history = await rpc<{
      total: number;
      records: Array<{ role: string; content: string; steps?: Array<{ reasoning?: string; toolCalls?: Array<{ id: string; result: unknown }> }>; partial?: boolean }>;
    }>(ws, 'session/history', { conversationId: conv });
    expect(history.total).toBe(2);
    const [ok, cut] = history.records;
    expect(ok).toMatchObject({ role: 'assistant', content: '终稿回复' });
    expect(ok!.steps).toEqual([{ content: '想', reasoning: '思考', toolCalls: [{ id: 'c1', name: 'read', arguments: '{}', result: { ok: true, output: '文件内容' } }] }]);
    expect(ok!.partial).toBeUndefined();
    expect(cut).toMatchObject({ role: 'assistant', content: '中断回复' });
    expect(cut!.partial).toBe(true);
    expect(cut!.steps![0]!.toolCalls![0]).toMatchObject({ id: 'c2', result: null });
    ws.close();
  }, 30_000);

  // 注入行回放：agent 域物化注入行（source:'inject'）→ context 行
  //（label / 来源词 / message_id = injectionId / 原 ts），投在该 run 步行之前。
  // 身份锚与直播行 persistedMsgId 同值（前端去重/归位前提）。
  it('session/history：注入行投影为 context 行（label/来源/身份锚/真序位）', async () => {
    fs.mkdirSync(path.join(ROOT, 'agents', 'alpha'), { recursive: true });
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock' });
    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);
    const conv = 'inj-row-1';
    const ts = 1_700_000_000_500;
    const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
    // v1 存量 journal 直写（注入行带身份锚——存量形态必须仍可回放）
    const jf = path.join(sessionDir(ROOT, 'alpha', conv), 'journal', 'partials.jsonl');
    fs.mkdirSync(path.dirname(jf), { recursive: true });
    fs.writeFileSync(jf, [
      JSON.stringify({ type: 'journal-step', run: 'run-i', step: 0, content: '前步', reasoning: '想', ts: ts - 2000 }),
      JSON.stringify({ type: 'journal-inject', run: 'run-i', content: '[系统通知] …已收到用户回答：…', injectionId: 'inj-e2e', injectSource: 'durable-interaction', label: '已收到用户回答', ts }),
      JSON.stringify({ type: 'journal-step', run: 'run-i', step: 1, content: '后步', reasoning: '再想', ts: ts + 1000 }),
    ].join('\n') + '\n', 'utf-8');
    await w.settle({ role: 'agent', content: '终稿', agent_id: 'alpha', uuid: conv, requestId: 'rq-inj', run: 'run-i' }, 'run-i', 'completed');

    const history = await rpc<{
      records: Array<{ role: string; content: string; label?: string; source?: string; message_id?: string; timestamp?: string; steps?: unknown[] }>;
      total: number;
    }>(ws, 'session/history', { conversationId: conv });
    const inj = history.records.find((r) => r.role === 'context')!;
    expect(inj).toMatchObject({
      label: '已收到用户回答',
      source: 'durable-interaction',
      message_id: 'inj-e2e',
      timestamp: ts,
    });
    expect(inj.content).toContain('已收到用户回答');
    // 真序：注入行在该 run 步行块之前（前端按 ts 排序落回段行之间）
    const injIdx = history.records.indexOf(inj);
    const stepsIdx = history.records.findIndex((r) => r.role === 'assistant' && Array.isArray(r.steps) && r.steps.length > 0);
    expect(stepsIdx).toBeGreaterThan(-1);
    expect(injIdx).toBeLessThan(stepsIdx);
    ws.close();
  }, 30_000);

  // busy-steer 注入行带 requestId 且 agent 域有同键入站 user 行（user 行
  // 即读时投影的来源）→ 注入卡不投（用户卡片承载，免得同一消息双卡，
  // 与直播形态一致）；机制注入（无同键行）照投。
  it('session/history：插队注入行与 agent 域入站 user 行同 requestId → 注入卡不投；机制注入照投', async () => {
    fs.mkdirSync(path.join(ROOT, 'agents', 'alpha'), { recursive: true });
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock' });
    const conv = 'inj-dup-1';
    const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
    // 插队消息的入站落账（壳侧 agent 域 user 行——requestId 同注入行）
    await w.deliver({ role: 'agent', content: '插队消息', agent_id: 'user', requestId: 'send-1', uuid: conv });
    await w.appendEvents([
      { type: 'step/content', run: 'run-x', step: 0, text: '步', timestamp: 1_700_000_000_000 },
      // busy-steer 注入（带 requestId——shell driveRun steer 分支形态）
      { type: 'inject', run: 'run-x', content: '插队消息', requestId: 'send-1', timestamp: 1_700_000_001_000 },
      // 机制注入（无 requestId——recordContext 形态）
      { type: 'inject', run: 'run-x', content: '已收到用户回答', injectionId: 'inj-m', injectSource: 'durable-interaction', label: '已收到用户回答', timestamp: 1_700_000_002_000 },
    ]);
    await w.settle({ role: 'agent', content: '终稿', agent_id: 'alpha', uuid: conv, requestId: 'rq-x', run: 'run-x' }, 'run-x', 'completed');

    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);
    const history = await rpc<{ total: number; records: Array<{ role: string; content: string; label?: string; requestId?: string }> }>(ws, 'session/history', { conversationId: conv });
    // 插队消息只出现一次（user 卡片），无同文 context 行
    expect(history.records.filter((r) => r.content.includes('插队消息')).length).toBe(1);
    expect(history.records.find((r) => r.role === 'user' && r.content === '插队消息')).toBeDefined();
    // 机制注入照投（context 行在场）
    expect(history.records.find((r) => r.role === 'context' && r.label === '已收到用户回答')).toBeDefined();
    ws.close();
  }, 30_000);

  // 直答 pair：终稿行在 alpha 域（读时投影源），journal 住尾段域
  //（agents/user/sessions/<a~user>）——history 对桶键双端并读带出。
  it('session/history 对桶键：peer 行 journal 从尾段域带出 steps', async () => {
    fs.mkdirSync(path.join(ROOT, 'agents', 'user'), { recursive: true });
    const conv = 'alpha~user';
    const w = new LedgerWriter(sessionDir(ROOT, 'alpha', conv), { participants: ['alpha', 'user'], kind: 'user' });
    await w.deliver({ role: 'agent', content: '直答回复', agent_id: 'alpha', uuid: conv, run: 'run-p1', requestId: 'rq-p1' });
    const journalFile = path.join(sessionDir(ROOT, 'user', conv), 'journal', 'partials.jsonl');
    fs.mkdirSync(path.dirname(journalFile), { recursive: true });
    fs.writeFileSync(journalFile, [
      JSON.stringify({ type: 'journal-step', run: 'run-p1', step: 1, content: '', reasoning: '对桶思考' }),
      JSON.stringify({ type: 'journal-settled', run: 'run-p1', finish: 'ok' }),
    ].join('\n') + '\n', 'utf-8');
    host = await bootHostWeb({ dataRoot: ROOT });
    const { ws } = await connect(host.port);
    const history = await rpc<{ total: number; records: Array<{ steps?: Array<{ reasoning?: string }>; partial?: boolean }> }>(ws, 'session/history', { conversationId: conv });
    expect(history.total).toBe(1);
    expect(history.records[0]).toMatchObject({ role: 'assistant', content: '直答回复' });
    expect(history.records[0]!.steps![0]).toMatchObject({ reasoning: '对桶思考' });
    expect(history.records[0]!.partial).toBeUndefined();
    ws.close();
  }, 30_000);

  // conversation/stats 接真活壳聚集（不硬编码空壳——resume 恢复与流式
  // 静默探针都靠它）+ history journal 活投影（run 中刷新按步带回已落盘步；
  // running 门控 = 孤儿 journal 不投）。
  it('conversation/stats 真源 + history journal 活投影（running 门控）', async () => {
    fs.mkdirSync(path.join(ROOT, 'agents', 'alpha'), { recursive: true });
    writeAgentConfig(ROOT, { id: 'alpha', model: 'mock' });
    const conv = 'hist-live-1';
    // agent 域 journal：run-live 两步未收束 + run-orphan 崩溃孤儿（同未收束）
    const NL = String.fromCharCode(10);
    const journalFile = path.join(sessionDir(ROOT, 'alpha', conv), 'journal', 'partials.jsonl');
    fs.mkdirSync(path.dirname(journalFile), { recursive: true });
    fs.writeFileSync(journalFile, [
      JSON.stringify({ type: 'journal-step', run: 'run-live', step: 0, content: '', reasoning: '第一步思考' }),
      JSON.stringify({ type: 'journal-step', run: 'run-live', step: 1, content: '', toolCalls: [{ id: 'c9', name: 'pwsh', arguments: '{}' }] }),
      JSON.stringify({ type: 'journal-step', run: 'run-orphan', step: 0, content: '', reasoning: '孤儿残留' }),
    ].join(NL) + NL, 'utf-8');
    // 活壳桩：run-state 报 busy + conversationId（collectRunning 命中）
    let busy = true;
    const alphaHandle = {
      control: async (req: { op?: string }): Promise<{ busy?: boolean; conversationId?: string; runId?: string } | null> =>
        req.op === 'run-state' ? { busy, conversationId: busy ? conv : '', runId: busy ? 'run-live' : '' } : null,
    };
    const shellPort = () => ({
      handles: () => new Map<string, typeof alphaHandle>([['alpha', alphaHandle]]),
    });
    host = await bootHostWeb({ dataRoot: ROOT, shellPort: shellPort as never });
    const { ws } = await connect(host.port);
    try {
      // stats：running 来自真活壳聚集，非空
      const stats = await rpc<{ running: Array<{ agentId: string; conversationId: string }> }>(ws, 'conversation/stats', {});
      expect(stats.running).toEqual([{ agentId: 'alpha', conversationId: conv }]);
      // history 活投影：run-live 两步各一行 partial；孤儿 run-orphan 经
      // 盲区投影带出（有 steps 无 viewer 行的 run 一律投——「有思考链
      // 无正文」是中断常态，显示形态归前端渲染）
      const h1 = await rpc<{ total: number; records: Array<{ run?: string; content: string; partial?: boolean; steps?: Array<{ reasoning?: string; toolCalls?: unknown[] }> }> }>(ws, 'session/history', { conversationId: conv });
      expect(h1.records).toHaveLength(3);
      expect(h1.records[0]).toMatchObject({ role: 'assistant', run: 'run-live', content: '', partial: true });
      expect(h1.records[0]!.steps![0]).toMatchObject({ reasoning: '第一步思考' });
      expect(h1.records[1]!.steps![0]!.toolCalls).toHaveLength(1);
      expect(h1.records[2]).toMatchObject({ run: 'run-orphan', partial: true });
      expect(h1.records[2]!.steps![0]).toMatchObject({ reasoning: '孤儿残留' });
      // run 收束（壳转闲）→ 活投影消失；两 run 皆无 viewer 行 → 盲区投影
      // 留驻（journal 步行仍在——未收束 run 如实 partial）
      busy = false;
      const h2 = await rpc<{ records: Array<{ run?: string; partial?: boolean }> }>(ws, 'session/history', { conversationId: conv });
      expect(h2.records).toHaveLength(2);
      expect(h2.records.map((r) => r.run).sort()).toEqual(['run-live', 'run-orphan']);
      expect(h2.records.every((r) => r.partial === true)).toBe(true);
      const stats2 = await rpc<{ running: unknown[] }>(ws, 'conversation/stats', {});
      expect(stats2.running).toEqual([]);
    } finally {
      ws.close();
    }
  }, 30_000);

  // cr-2120 P3 面板在场回报：入站走 rpc/call 真链路（method panel/presence，params
  // 认契约帧形 { args: [{ key, types }] }）→ 活壳各收 admin panel-presence 帧。
  // 裸 {type:'panel/presence'} 业务帧被传输层丢弃（ac-web-server 入站只分发
  // rpc/call）——先发裸帧、再发 RPC：同连接帧序处理，RPC 回执到达即裸帧已处理，
  // 活壳只收到 RPC 那一帧。
  it('panel/presence：rpc/call 形到达活壳；裸业务帧被传输层丢弃', async () => {
    const frames: Array<Record<string, unknown>> = [];
    const alphaHandle = { control: async (f: Record<string, unknown>) => { frames.push(f); return { ok: true }; } };
    const shellPort = () => ({ handles: () => new Map([['alpha', alphaHandle]]) });
    host = await bootHostWeb({ dataRoot: ROOT, shellPort: shellPort as never });
    const { ws } = await connect(host.port);
    try {
      ws.send(JSON.stringify({ type: 'panel/presence', data: { args: [{ key: 'k-raw', types: [{ type: 'checklist' }] }] } }));
      const out = await rpc<{ delivered: number }>(ws, 'panel/presence', {
        args: [{ key: 'alpha~user', types: [{ type: 'checklist', uses: ['read'] }] }],
      });
      expect(out).toEqual({ delivered: 1 });
      // 活壳另收宿主自发探针帧（stats 的 run-state 等）——只看 panel-presence：
      // 恰一帧且会话键是 RPC 那次的（裸帧的 k-raw 全程不见 = 被传输层丢弃）
      expect(frames.filter((f) => f.op === 'panel-presence')).toEqual([{
        ctrl: 'admin', agentId: 'alpha', op: 'panel-presence', conversationId: 'alpha~user',
        types: [{ type: 'checklist', uses: ['read'] }], ttlMs: 150_000,
      }]);
      expect(frames.some((f) => f.conversationId === 'k-raw')).toBe(false);
    } finally {
      ws.close();
    }
  }, 30_000);
});

