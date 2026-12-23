// ============================================================
// WorkspaceShim 沙箱消费面单测（cr-614）：会话挂载工作区即基准+授予、
// settings security.allowedPaths 并出——主线 ac-workspace 同语义。
// 数据根恒 sandbox 独立目录（红线）。
// ============================================================
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context } from '@agentchat/cordis';
import { WorkspaceShim, AgentsShim } from '../src/shims.ts';
import { writeAgentConfig, writeAgentPatchV3At, writePluginConfigAt, addShare, removeShare, pickLayered, settingLayers } from 'ac-agents-core';

// cr-755：影子形态 config 物化在 children 嵌套域——get 顶层缺席须回落
// （否则 tags 丢失 → run_code SDK 投影空）。

const ROOT = path.resolve('sandbox/workspace-shim-test-' + process.pid);
const WS_DIR = path.resolve(ROOT, 'proj'); // 模拟外挂工作区目录
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

function seed(conv: string, wsId: string | null): void {
  // cr-998：会话元数据单源 meta/sessions/<conv>.json（viewer 旧位退役）
  fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', conv + '.json'), JSON.stringify({ id: conv, workspaceId: wsId }), 'utf-8');
}

describe('WorkspaceShim 沙箱消费面（cr-614）', () => {
  it('会话挂载工作区：sandboxWorkdir 基准 = 工作区根；sandboxAllowedPaths 并入根', () => {
    fs.mkdirSync(WS_DIR, { recursive: true });
    fs.mkdirSync(path.join(ROOT), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'ws-1', name: '项目', path: WS_DIR }] }), 'utf-8');
    seed('conv-a', 'ws-1');
    const ctx = new Context();
    const shim = new WorkspaceShim(ctx, ROOT);
    expect(shim.conversationWorkspaceRoot('conv-a')).toBe(WS_DIR);
    // 挂载即基准（主线同语义——bash cwd / 相对路径锚指向工作区根）
    expect(shim.sandboxWorkdir('neko', 'conv-a')).toBe(WS_DIR);
    // 无会话 = 专用空间回落（cr-754：首触懒建——主线 ensureAgentWorkdir
    // 同构，无人物化目录的 Agent 不再得到幻影基准）；无身份 = 数据根
    expect(shim.sandboxWorkdir('neko')).toBe(path.join(ROOT, 'files', 'neko'));
    expect(fs.existsSync(path.join(ROOT, 'files', 'neko'))).toBe(true);
    expect(shim.sandboxAllowedPaths('neko', 'conv-a')).toEqual([WS_DIR]);
  });

  it('cr-1654 共享授予并入允许根：A 共享 → B 的 sandboxAllowedPaths 含该根；撤销即时生效；A 自己不并', () => {
    fs.mkdirSync(path.join(ROOT), { recursive: true });
    const shared = path.join(ROOT, 'agents', 'alpha', 'space');
    fs.mkdirSync(shared, { recursive: true });
    addShare(ROOT, 'alpha', shared, ['beta']);
    const shim = new WorkspaceShim(new Context(), ROOT);
    // B（成员）：未挂载会话 → 允许根 = 共享根（settings 无）
    expect(shim.sandboxAllowedPaths('beta', undefined)).toEqual([shared]);
    // A（所有者）：自己的共享不并根（本就在自己空间内）
    expect(shim.sandboxAllowedPaths('alpha', undefined)).toEqual([]);
    // 无身份：不并
    expect(shim.sandboxAllowedPaths(undefined, undefined)).toEqual([]);
    // 撤销即时生效（每 call 现算，无缓存）
    removeShare(ROOT, 'alpha', shared, undefined);
    expect(shim.sandboxAllowedPaths('beta', undefined)).toEqual([]);
  });

  it('cr-627 宿主 owning 写者真实形态：workspaces.json 顶层数组（非包装对象）', () => {
    // ac-host-rows workspaces.ts 写的是裸数组——此前读面只认 {workspaces:[...]}
    // 包装形态，恒不命中 = conversationWorkspaceRoot 恒 null（工作区技能/
    // 沙箱授予断链根因）。两形态都必须解析成功。
    fs.mkdirSync(WS_DIR, { recursive: true });
    fs.mkdirSync(path.join(ROOT), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'workspaces.json'),
      JSON.stringify([{ id: 'ws-real', name: '仓库', path: WS_DIR, createdAt: 't', updatedAt: 't' }]), 'utf-8');
    seed('conv-host', 'ws-real');
    const ctx = new Context();
    const shim = new WorkspaceShim(ctx, ROOT);
    expect(shim.conversationWorkspaceRoot('conv-host')).toBe(WS_DIR);
    expect(shim.sandboxAllowedPaths('neko', 'conv-host')).toEqual([WS_DIR]);
  });

  it('未挂载会话 + settings security.allowedPaths 并出面（真 agents 垫片链）', () => {
    // cr-1036 批3：身份 fixture 走 v3 写口（config.json 读窗退役；cr-1082 起 access 不再落盘）
    writeAgentConfig(ROOT, {
      id: 'neko', model: 'mock',
      settings: { security: { allowedPaths: ['C:\\data\\a', '', 42] } },
    });
    const ctx = new Context();
    new AgentsShim(ctx, ROOT); // 注册 ctx.agents（settingsOf 消费面）
    const shim = new WorkspaceShim(ctx, ROOT);
    // settings 白名单并出（非字符串/空条目静默剔除——主线同语义）
    expect(shim.sandboxAllowedPaths('neko', 'conv-none')).toEqual(['C:\\data\\a']);
    // agents 服务缺席场景在第三用例覆盖（软依赖不抛）
    // 非法会话键（路径穿越）fail-safe 判未挂载
    expect(shim.conversationWorkspaceRoot('../escape')).toBeNull();
  });

  // cr-1561：壳垫片 settingsOf 补全局层——此前恒 undefined（全局默认层在壳侧
  // 从未生效），主线 AgentsService.settingsOf 同形（全局打底、Agent 覆盖）。
  it('AgentsShim.settingsOf 全局层接通：config 行在场 = 全局 ∪ Agent；缺席 = 差异层直读', () => {
    writeAgentConfig(ROOT, { id: 'layered', model: 'mock', settings: { timers: { timezone: 'Agent TZ' } } });
    const ctx = new Context();
    ctx.provide('config', {
      get: (key: string) => (key === 'settings'
        ? { timers: { timezone: 'Global TZ', holidays: ['1-1'] }, memory: { depth: 3 } }
        : undefined),
    });
    new AgentsShim(ctx, ROOT);
    expect(ctx.agents.settingsOf('layered', 'timers')).toEqual({ timezone: 'Agent TZ', holidays: ['1-1'] });
    expect(ctx.agents.settingsOf('layered', 'memory')).toEqual({ depth: 3 });
    expect(ctx.agents.settingsOf('layered')).toEqual({
      timers: { timezone: 'Agent TZ', holidays: ['1-1'] }, memory: { depth: 3 },
    });
    // config 行缺席（最小单测树）：差异层直读
    const bare = new Context();
    new AgentsShim(bare, ROOT);
    expect(bare.agents.settingsOf('layered', 'timers')).toEqual({ timezone: 'Agent TZ' });
    expect(bare.agents.settingsOf('layered', 'memory')).toBeUndefined();
  });

  it('agents 服务缺席（软依赖）：settings 面跳过不抛', () => {
    const ctx = new Context(); // 无 agents 垫片注册
    const shim = new WorkspaceShim(ctx, ROOT);
    expect(shim.sandboxAllowedPaths('neko', 'conv-none')).toEqual([]);
  });

  // cr-758 显式 workdir 层：主线 ac-workspace 同序第二层——Agent 级 settings.
  // security.workdir（同壳任务经 conv.effectiveConfigOf 快照合成，cr-1380 A1）
  // 经此层生效。（cr-755 子域回落面与 cr-1396 E2 铸子路径一并退役。）
  it('cr-758 显式 settings security.workdir：非挂载会话基准 = workdir（层序：挂载 > workdir > 专用空间）', () => {
    const WS2 = path.resolve(ROOT, 'proj2'); // 第二工作区（层序判别用）
    fs.mkdirSync(WS_DIR, { recursive: true });
    fs.mkdirSync(WS2, { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'ws-1', name: '项目', path: WS_DIR }] }), 'utf-8');
    seed('conv-mount', 'ws-1');
    // Agent 级 config 带 workdir 快照——AgentsShim settingsOf 读取
    const agentDir = path.join(ROOT, 'agents', 'anchored');
    writeAgentConfig(ROOT, { id: 'anchored', model: 'mock' });
    writePluginConfigAt(agentDir, 'security', { workdir: WS2 });
    // 无 workdir 的对照组 Agent
    fs.mkdirSync(path.join(ROOT, 'agents', 'plain'), { recursive: true });
    writeAgentConfig(ROOT, { id: 'plain', model: 'mock' });
    const ctx = new Context();
    new AgentsShim(ctx, ROOT);
    const shim = new WorkspaceShim(ctx, ROOT);
    // 任务会话键（singles 无记录）与无会话形态：基准 = 快照 workdir
    expect(shim.sandboxWorkdir('anchored', 'task~anchored')).toBe(WS2);
    expect(shim.sandboxWorkdir('anchored')).toBe(WS2);
    // 层序：会话挂载仍最优先（主线同序）
    expect(shim.sandboxWorkdir('anchored', 'conv-mount')).toBe(WS_DIR);
    // 无 workdir 的 Agent 不受影响：专用空间回落
    expect(shim.sandboxWorkdir('plain')).toBe(path.join(ROOT, 'files', 'plain'));
  });

  it('workspaces.json / session.json 缺席或损坏 = 未挂载（不抛）', () => {
    fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', 'conv-c.json'), '{oops', 'utf-8');
    fs.writeFileSync(path.join(ROOT, 'workspaces.json'), '{oops', 'utf-8');
    const ctx = new Context();
    const shim = new WorkspaceShim(ctx, ROOT);
    expect(shim.conversationWorkspaceRoot('conv-c')).toBeNull();
    expect(shim.sandboxAllowedPaths('neko', 'conv-c')).toEqual([]);
  });

  // cr-1279：媒体物化读面——ac-llm-pool 的 workspaceMediaResolver 调
  // ws.resolveFile(ref)；垫片此前无该方法 → 每个 workspace 引用恒不可
  // 物化 → 图片一律降级「[图片无法加载: …]」（多模态整链最后断点）。
  it('cr-1279 resolveFile：相对/绝对双形态命中，越界与缺失照抛', () => {
    const rel = path.join('files', 'neko', '_tmp', 'a.png');
    fs.mkdirSync(path.dirname(path.join(ROOT, rel)), { recursive: true });
    fs.writeFileSync(path.join(ROOT, rel), Buffer.from([0x89, 0x50]));
    const ctx = new Context();
    const shim = new WorkspaceShim(ctx, ROOT);
    const abs = path.join(ROOT, rel);
    // ① workspace 相对形态（files/<id>/_tmp/x.png）
    expect(shim.resolveFile(rel)).toBe(abs);
    // ② 绝对形态（cr-22 上传 absPath 主形态）
    expect(shim.resolveFile(abs)).toBe(abs);
    // ③ 大小写不同（win32 盘面惯例）仍命中——返回可读路径，拼写随输入
    if (process.platform === 'win32') expect(shim.resolveFile(abs.toUpperCase()).toLowerCase()).toBe(abs.toLowerCase());
    // ④ 越界（数据根之外）照抛——媒体读面不得成为任意读口
    expect(() => shim.resolveFile(path.resolve(ROOT, '..', 'outside.png'))).toThrow();
    // ⑤ 缺失文件 / 空引用照抛（调用方降级占位）
    expect(() => shim.resolveFile(path.join('files', 'neko', '_tmp', 'gone.png'))).toThrow();
    expect(() => shim.resolveFile('')).toThrow();
    // ⑥ 已登记外挂工作区根内的绝对路径放行
    fs.mkdirSync(WS_DIR, { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'workspaces.json'), JSON.stringify([{ id: 'ws-r', name: 'r', path: WS_DIR }]), 'utf-8');
    const mounted = path.join(WS_DIR, 'shot.png');
    fs.writeFileSync(mounted, Buffer.from([1]));
    expect(shim.resolveFile(mounted)).toBe(mounted);
  });

  // cr-1803：设置分层工作区层读口——登记条目 settings 经 ac-ledger 纯读面单源
  //（与宿主 workspace 薄面同形；读取器经 ctx.workspace 软取）
  it('cr-1803 conversationSettings / conversationUnit：挂载会话 → 条目 settings；未挂载 / 无设置 / 非法键 = undefined', () => {
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'workspaces.json'),
      JSON.stringify([{ id: 'ws-s', name: '项目', path: WS_DIR, createdAt: 't', updatedAt: 't', settings: { 'shell-tools': { defaultTimeout: 5000 } } }]), 'utf-8');
    seed('conv-s', 'ws-s');
    seed('conv-n', 'ws-ghost');
    const shim = new WorkspaceShim(new Context(), ROOT);
    expect(shim.conversationSettings('conv-s')).toEqual({ 'shell-tools': { defaultTimeout: 5000 } });
    expect(shim.conversationUnit('conv-s', 'shell-tools')).toEqual({ defaultTimeout: 5000 });
    expect(shim.conversationUnit('conv-s', 'absent')).toBeUndefined();
    expect(shim.conversationSettings('conv-n')).toBeUndefined();
    expect(shim.conversationSettings('../escape')).toBeUndefined();
    // 读取器联调：壳树里经 ctx.get('workspace') 取到的就是本垫片
    const ctx = new Context();
    new WorkspaceShim(ctx, ROOT);
    const r = settingLayers(ctx, { agentId: 'neko', conversationId: 'conv-s' });
    expect(r.workspaceUnit('shell-tools')).toEqual({ defaultTimeout: 5000 });
    expect(pickLayered(r.chain('shell-tools', 'defaultTimeout'), undefined, 0))
      .toEqual({ value: 5000, layer: '工作区设置（conv-s 挂载工作区 settings.shell-tools.defaultTimeout）' });
  });

  // cr-1811：AgentsShim.settingsOf 第三参 conversationId = 工作区层——cr-1803 只把
  // W 层接进读取器 chain/unit，settingsOf 口（memory / skill / mcp / persona /
  // datetime… 单层消费点）看不到 UI 写入的工作区设置。合成序同读取器：全局打底
  // → W 覆盖 → Agent 覆盖；无会话键 / 未挂载 = 该层空（cr-1561 两层行为不变）。
  it('cr-1811 AgentsShim.settingsOf 工作区层：第三参 conversationId → 全局 ∪ W ∪ Agent；无会话键 / 未挂载 = 两层行为不变', () => {
    writeAgentConfig(ROOT, { id: 'layered', model: 'mock', settings: { timers: { timezone: 'Agent TZ' } } });
    fs.mkdirSync(path.join(ROOT, 'meta'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'meta', 'workspaces.json'),
      JSON.stringify([{ id: 'ws-s', name: '项目', path: WS_DIR, createdAt: 't', updatedAt: 't', settings: { timers: { timezone: 'WS TZ' }, memory: { depth: 9 } } }]), 'utf-8');
    seed('conv-s', 'ws-s');
    seed('conv-n', 'ws-ghost');
    const ctx = new Context();
    ctx.provide('config', {
      get: (key: string) => (key === 'settings' ? { timers: { holidays: ['1-1'] }, memory: { depth: 3 } } : undefined),
    });
    new AgentsShim(ctx, ROOT);
    new WorkspaceShim(ctx, ROOT);
    // Agent 层压过 W 的 timezone；W 无 holidays → 全局层透出
    expect(ctx.agents.settingsOf('layered', 'timers', 'conv-s')).toEqual({ timezone: 'Agent TZ', holidays: ['1-1'] });
    // W 压过全局层
    expect(ctx.agents.settingsOf('layered', 'memory', 'conv-s')).toEqual({ depth: 9 });
    // 无会话键 / 未挂载会话（登记缺席）= cr-1561 两层行为不变
    expect(ctx.agents.settingsOf('layered', 'memory')).toEqual({ depth: 3 });
    expect(ctx.agents.settingsOf('layered', 'memory', 'conv-n')).toEqual({ depth: 3 });
    // 未知 id = 无 Agent 层：全局 ∪ W
    expect(ctx.agents.settingsOf('ghost', 'timers', 'conv-s')).toEqual({ timezone: 'WS TZ', holidays: ['1-1'] });
    // 全图形态同含 W
    expect(ctx.agents.settingsOf('layered', undefined, 'conv-s')).toEqual({
      timers: { timezone: 'Agent TZ', holidays: ['1-1'] }, memory: { depth: 9 },
    });
  });

  // cr-1971：同壳子会话继承父会话挂载——spawn_subagent 开的 uuid 会话没有
  // meta/sessions 条目，自身查不到挂载时按 agents/<agentId>/sessions/<cid>/
  // session.json（origin='subagent' + replyConversation）逐级向发起会话取
  // 挂载根；两面同愈（sandboxWorkdir 基准 + sandboxAllowedPaths 允许根）。
  describe('cr-1971 同壳子会话继承父挂载', () => {
    const WS2 = path.resolve(ROOT, 'proj2');
    /** 同壳任务会话快照（spawnInProcess writeSessionSnapshot 的落盘词形） */
    const seedLink = (agentId: string, id: string, link: Record<string, unknown>): void => {
      const dir = path.join(ROOT, 'agents', agentId, 'sessions', id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify(link), 'utf-8');
    };
    beforeEach(() => {
      fs.mkdirSync(WS_DIR, { recursive: true });
      fs.mkdirSync(WS2, { recursive: true });
      fs.writeFileSync(path.join(ROOT, 'workspaces.json'), JSON.stringify([
        { id: 'ws-1', name: '项目', path: WS_DIR }, { id: 'ws-2', name: '项目2', path: WS2 },
      ]), 'utf-8');
    });

    it('子 / 孙会话沿 replyConversation 取到发起会话的挂载根；基准与允许根两面同愈', () => {
      seed('parent', 'ws-1');
      seedLink('neko', 'child', { origin: 'subagent', replyConversation: 'parent' });
      seedLink('neko', 'grandchild', { origin: 'subagent', replyConversation: 'child' });
      const shim = new WorkspaceShim(new Context(), ROOT);
      expect(shim.conversationWorkspaceRoot('child', 'neko')).toBe(WS_DIR);
      expect(shim.conversationWorkspaceRoot('grandchild', 'neko')).toBe(WS_DIR);
      expect(shim.sandboxWorkdir('neko', 'child')).toBe(WS_DIR);
      expect(shim.sandboxAllowedPaths('neko', 'grandchild')).toEqual([WS_DIR]);
    });

    it('自身挂载最优先（有 meta 条目即不借链）；不传 agentId / 无身份 = 不上溯（行为同前）', () => {
      seed('parent', 'ws-1');
      seed('child', 'ws-2');
      seedLink('neko', 'child', { origin: 'subagent', replyConversation: 'parent' });
      seedLink('neko', 'orphan', { origin: 'subagent', replyConversation: 'parent' });
      const shim = new WorkspaceShim(new Context(), ROOT);
      expect(shim.conversationWorkspaceRoot('child', 'neko')).toBe(WS2);
      expect(shim.conversationWorkspaceRoot('orphan')).toBeNull();
      expect(shim.sandboxAllowedPaths(undefined, 'orphan')).toEqual([]);
    });

    it('不借链：origin≠subagent（task / inbound）、发起会话未挂载、快照缺席或损坏；快照只认本 Agent 域', () => {
      seed('parent', 'ws-1');
      seedLink('neko', 'task', { origin: 'task', replyConversation: 'parent' });
      seedLink('neko', 'inbound', { origin: 'inbound', replyConversation: 'parent' });
      seedLink('neko', 'unmounted', { origin: 'subagent', replyConversation: 'plain' });
      seedLink('neko', 'no-reply', { origin: 'subagent' });
      seedLink('other', 'foreign', { origin: 'subagent', replyConversation: 'parent' });
      seedLink('neko', 'broken', { origin: 'subagent', replyConversation: 'parent' });
      fs.writeFileSync(path.join(ROOT, 'agents', 'neko', 'sessions', 'broken', 'session.json'), '{oops', 'utf-8');
      const shim = new WorkspaceShim(new Context(), ROOT);
      for (const id of ['task', 'inbound', 'unmounted', 'no-reply', 'broken', 'absent']) {
        expect(shim.conversationWorkspaceRoot(id, 'neko'), id).toBeNull();
      }
      expect(shim.conversationWorkspaceRoot('foreign', 'neko')).toBeNull();
      expect(shim.conversationWorkspaceRoot('foreign', 'other')).toBe(WS_DIR);
    });

    it('replyConversation 非法键（路径分隔 / .. / 空）拒；环与超长链由 16 步 guard 截断（null、不抛）', () => {
      const bad: Record<string, string> = { slash: 'a/b', dotdot: '../escape', backslash: 'a\\b', empty: '' };
      for (const [id, reply] of Object.entries(bad)) seedLink('neko', id, { origin: 'subagent', replyConversation: reply });
      seedLink('neko', 'self', { origin: 'subagent', replyConversation: 'self' });
      seedLink('neko', 'a', { origin: 'subagent', replyConversation: 'b' });
      seedLink('neko', 'b', { origin: 'subagent', replyConversation: 'a' });
      // 链 c0 → c40：从 c0 走 16 步只查到 c16（挂载在 c40 = guard 外 → null）；从 c24 起 16 步内查到 c40
      for (let i = 0; i < 40; i++) seedLink('neko', 'c' + i, { origin: 'subagent', replyConversation: 'c' + (i + 1) });
      seed('c40', 'ws-1');
      const shim = new WorkspaceShim(new Context(), ROOT);
      for (const id of [...Object.keys(bad), 'self', 'a', 'b']) {
        expect(shim.conversationWorkspaceRoot(id, 'neko'), id).toBeNull();
      }
      expect(shim.conversationWorkspaceRoot('c0', 'neko')).toBeNull();
      expect(shim.conversationWorkspaceRoot('c24', 'neko')).toBe(WS_DIR);
    });
  });
  // cr-1974：会话快照 workdir 层——spawn 快照的锚点（sessions/<cid>/session.json workdir）
  // 此前只经 conv.effectiveConfigOf 合成进 run 装配 config，垫片 sandboxWorkdir /
  // sandboxAllowedPaths 读盘上 Agent 配置看不到 → fs 工具基准落回 files/<id>。层序：
  // 挂载 > 快照 > 显式 settings.security.workdir > files/<id>；基准与允许根同源。
  describe('cr-1974 会话快照 workdir 层', () => {
    const WS2 = path.resolve(ROOT, 'proj2');
    /** 会话快照表（conversation.readSessionSnapshot 语义：缺席 = undefined） */
    const snaps = new Map<string, Record<string, unknown>>();
    const withConv = (): Context => {
      const ctx = new Context();
      ctx.provide('conversation', { readSessionSnapshot: (cid: string) => snaps.get(cid) });
      return ctx;
    };
    beforeEach(() => {
      snaps.clear();
      fs.mkdirSync(WS_DIR, { recursive: true });
      fs.mkdirSync(WS2, { recursive: true });
      fs.writeFileSync(path.join(ROOT, 'workspaces.json'), JSON.stringify([
        { id: 'ws-1', name: '项目', path: WS_DIR }, { id: 'ws-2', name: '项目2', path: WS2 },
      ]), 'utf-8');
    });

    it('子会话（origin subagent、发起会话无挂载）快照 workdir → 基准 = 快照根；允许根含它（与基准同源）', () => {
      snaps.set('child', { origin: 'subagent', replyConversation: 'parent', workdir: WS_DIR });
      const shim = new WorkspaceShim(withConv(), ROOT);
      expect(shim.conversationWorkspaceRoot('child', 'neko')).toBeNull(); // 挂载层查不到（父无挂载）
      expect(shim.sandboxWorkdir('neko', 'child')).toBe(WS_DIR);
      expect(shim.sandboxAllowedPaths('neko', 'child')).toEqual([WS_DIR]);
      // 不限来由：task / inbound 会话的快照同层
      snaps.set('task', { origin: 'task', workdir: WS2 });
      expect(shim.sandboxWorkdir('neko', 'task')).toBe(WS2);
      expect(shim.sandboxAllowedPaths('neko', 'task')).toEqual([WS2]);
      // 无 agentId 也认（快照是会话事实，不依赖 Agent 身份）
      expect(shim.sandboxWorkdir(undefined, 'task')).toBe(WS2);
    });

    it('层序：挂载 > 快照 > 显式 settings.security.workdir > files/<id>', () => {
      writeAgentConfig(ROOT, { id: 'neko', model: 'mock' });
      writePluginConfigAt(path.join(ROOT, 'agents', 'neko'), 'security', { workdir: WS2 });
      const ctx = withConv();
      new AgentsShim(ctx, ROOT);
      const shim = new WorkspaceShim(ctx, ROOT);
      // 快照（ROOT/snap）> 显式 workdir（WS2）
      snaps.set('child', { origin: 'subagent', replyConversation: 'parent', workdir: path.resolve(ROOT, 'snap') });
      expect(shim.sandboxWorkdir('neko', 'child')).toBe(path.resolve(ROOT, 'snap'));
      // 挂载（自身 meta 条目 WS_DIR）> 快照（ROOT/snap）
      seed('child', 'ws-1');
      expect(shim.sandboxWorkdir('neko', 'child')).toBe(WS_DIR);
      expect(shim.sandboxAllowedPaths('neko', 'child')).toEqual([WS_DIR]);
    });

    it('无快照 / 快照无 workdir / 非字符串 / 会话行缺席 / 非法会话键 = 原行为（显式 workdir > 专用空间；允许根不含快照）', () => {
      writeAgentConfig(ROOT, { id: 'neko', model: 'mock' });
      writePluginConfigAt(path.join(ROOT, 'agents', 'neko'), 'security', { workdir: WS2 });
      writeAgentConfig(ROOT, { id: 'plain', model: 'mock' });
      const ctx = withConv();
      new AgentsShim(ctx, ROOT);
      const shim = new WorkspaceShim(ctx, ROOT);
      snaps.set('no-workdir', { origin: 'subagent', replyConversation: 'parent' });
      snaps.set('bad-type', { origin: 'subagent', workdir: 42 });
      snaps.set('empty', { origin: 'subagent', workdir: '' });
      for (const cid of ['absent', 'no-workdir', 'bad-type', 'empty']) {
        expect(shim.sandboxWorkdir('neko', cid), cid).toBe(WS2);      // 显式层接住
        expect(shim.sandboxWorkdir('plain', cid), cid).toBe(path.join(ROOT, 'files', 'plain'));
        expect(shim.sandboxAllowedPaths('plain', cid), cid).toEqual([]);
      }
      expect(shim.sandboxWorkdir('plain', '../escape')).toBe(path.join(ROOT, 'files', 'plain'));
      // 会话行未装（最小单测树）：快照层软取缺席 = 原行为
      const bare = new WorkspaceShim(new Context(), ROOT);
      snaps.set('child', { origin: 'subagent', workdir: WS_DIR });
      expect(bare.sandboxWorkdir('plain', 'child')).toBe(path.join(ROOT, 'files', 'plain'));
      expect(bare.sandboxAllowedPaths('plain', 'child')).toEqual([]);
    });
  });
});
