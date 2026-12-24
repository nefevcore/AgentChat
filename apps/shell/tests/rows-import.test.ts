// ============================================================
// M8.1 第一批 + 第二批行导入装配验收（cr-519/520）
//
// 验收面：① cordis 装配通道（Context + IMPORTED_ROWS + 垫片行）真拉起
// 主线沿用行；② 装配链效果可观测（persona/system-prompt 经 loop/before-run
// 注入 system）；③ dispose 收割零悬挂；④ 数据根行 options 显式注入
//（config/memory/skill root = sandbox 独立目录）。
// 第二批追加：⑤ 模型编排 3 行服务真到位（ctx.llm / ctx.agentLoop）；
// ⑥ 工具面行工具真注册（fs_read/glob/math/web_search/adt_* 抽样）；
// ⑦ credentials 垫片数据根直读（加密往返 + resolve 链）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { bootShell } from '../boot.ts';
import { Context, FiberStates, type Plugin } from '@agentchat/cordis';
import { IMPORTED_ROWS, makeShimsRow } from 'ac-shell-rows';
import { writeAgentConfig } from 'ac-agents-core';
import type { AgentConfig } from 'ac-agents-core';
import type { BenchRunOptions, BenchReport } from 'ac-bench';
import type {} from 'ac-agent-loop'; // loop/* 事件目录 + 段注册面类型（type-only）

const ROOT = path.join('sandbox', 'test-rows-' + process.pid);
const CATALOG = path.join(process.env.AGENTCHAT_REPO_ROOT ?? process.cwd(), 'apps', 'catalog', 'row-catalog.json');
beforeEach(() => {
  fs.mkdirSync(ROOT, { recursive: true });
  // v3 播种经 writeAgentConfig（定义拷贝面读数据根 row-catalog.json——
  // cr-1022 批3：boot 对 config.json-only 旧形态 fail-loud）
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/** v3 播种（rows 点名/裁剪；settings 拆单元文件） */
function seedAgent(agentId: string, cfg: { rows?: AgentConfig['rows']; settings?: Record<string, unknown> } = {}): void {
  writeAgentConfig(ROOT, { id: agentId, model: 'mock', ...cfg });
}

describe('M8.1 行集收敛第一批：cordis 装配通道', () => {
  it('boot 真装配沿用行（tools/persona/memory/goal…经 ctx.plugin 激活）+ dispose 零悬挂', async () => {
    seedAgent('alpha');
    const boot = await bootShell(
      { dataRoot: ROOT, agentId: 'alpha', catalogFile: CATALOG },
    );
    try {
      // cr-1129 批4：节拍面 = boot-progress.json（stdout 信号退役）
      const progress = JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'alpha', 'boot-progress.json'), 'utf-8'));
      expect(progress.bootId).toBe(boot.lockInfo.bootId);
      expect(typeof progress.rows).toBe('number');
      // 缺省行集 = 基础壳行集（非捆绑行全量）——第一批导入行在内
      expect(boot.rowset.rowIds).toContain('tools');
      expect(boot.rowset.rowIds).toContain('persona');
      // 真装配验证：ctx 上 tools 服务可用（主线 ToolsService 激活）
      //（boot.result 不直接暴露 ctx——经事件效果观测，见下一用例）
    } finally {
      await boot.close();
    }
  }, 20_000);

  it('装配链效果：persona 块经 loop/before-run 注入 system（主线行真生效 + 垫片直读链全通）', async () => {
    seedAgent('beta', { settings: { persona: { text: '你是测试人格' } } });
    const boot = await bootShell(
      { dataRoot: ROOT, agentId: 'beta', catalogFile: CATALOG },
    );
    try {
      // 垫片直读链：settingsOf 合成（全局层 ∪ 差异层）
      const agents = boot.ctx.get('agents') as { settingsOf(id: string, name: string): unknown } | undefined;
      expect(agents).toBeDefined();
      expect(agents!.settingsOf('beta', 'persona')).toMatchObject({ text: '你是测试人格' });
      // cr-881 段注册制：persona 行 = PERSONA 段（run() 入口组装），
      // before-run 事件不再承载提示词装配——经 assemblePreview 观测（与
      // run() 入口同源的组装面）
      const loop = boot.ctx.get('agentLoop') as {
        assemblePreview(req: { agent?: string; model: string; messages: unknown[] }): string | undefined;
      };
      const system = loop.assemblePreview({ agent: 'beta', model: 'mock', messages: [] }) ?? '';
      expect(system).toContain('<persona>');
      expect(system).toContain('你是测试人格');
    } finally {
      await boot.close();
    }
  }, 20_000);

  it('第二批：模型编排 3 行服务到位 + 工具面行真注册 + credentials 垫片直读', async () => {
    seedAgent('gamma');
    // credentials 垫片消费链预置：__global__ 级 github 条目（加密往返）
    const credDir = path.join(ROOT, 'credentials');
    fs.mkdirSync(credDir, { recursive: true });
    const { encryptValue, deriveKey, machineMaterial, credentialKey, GLOBAL_AGENT_ID } = await import('ac-credentials-core');
    fs.writeFileSync(path.join(credDir, credentialKey(GLOBAL_AGENT_ID, 'github') + '.enc'),
      encryptValue(deriveKey(machineMaterial()), 'ghp-test-token'), 'utf-8');
    const boot = await bootShell(
      { dataRoot: ROOT, agentId: 'gamma', catalogFile: CATALOG },
    );
    try {
      // ① 模型编排：ctx.llm 路由 + ctx.agentLoop 服务到位
      const llm = boot.ctx.get('llm', false);
      expect(llm).toBeDefined();
      const loop = boot.ctx.get('agentLoop', false);
      expect(loop).toBeDefined();
      // ② 工具面：基础行集内的 math / fs 族（bundle 行不在基础集——抽样非 bundle 面）
      const tools = boot.ctx.get('tools') as { list(): Array<{ name: string; requiredTags?: string[] }> };
      const names = tools.list().map((t) => t.name);
      expect(names).toContain('math'); // math 行（非 bundle 基础行）
      expect(names).toContain('web_search'); // web-tools 行
      expect(names).toContain('browser'); // browser 行（缺省面含全部能力行——cr-1717 起独立插件 ac-browser）
      expect(names).not.toContain('submit_issue'); // issue-tools 行已退役（cr-1793）
      // rows 缺省 = 全部能力行（cr-1022 批3 写侧单源——旧差量语义只在
      // migrate 工具里；sap-adt 在缺省面）
      expect(names.some((n) => n.startsWith('adt_'))).toBe(true);
      // 点名裁剪面下一用例验证（不进即不装）
      // ③ credentials 垫片：resolve 链（Agent 级缺席 → 全局级回落）
      const creds = boot.ctx.get('credentials') as { resolve(id: string, p: string): string };
      expect(creds.resolve('gamma', 'github')).toBe('ghp-test-token');
    } finally {
      await boot.close();
    }
  }, 20_000);

  it('第二批：能力行点名面（fs 族 + shell-tools）装配 + 伴生行 + 主体指纹盖住新行集', async () => {
    // 点名裁剪（正清单定义拷贝）：fs 族 + shell-tools（骨架恒在；requires
    // 完备性校验——捆绑词 fs/infra 已退役，行 id 直读）
    seedAgent('delta', { rows: { include: ['fs-tools', 'fs-search', 'str-replace-editor', 'shell-tools'] } });
    const boot = await bootShell(
      { dataRoot: ROOT, agentId: 'delta', catalogFile: CATALOG },
    );
    try {
      const tools = boot.ctx.get('tools') as { list(): Array<{ name: string }> };
      const names = tools.list().map((t) => t.name);
      expect(names).toContain('read'); // fs-tools 行（工具真名 read/write/edit）
      expect(names).toContain('glob'); // fs-search 行
      expect(names).toContain('str_replace_editor'); // str-replace-editor 行（真名）
      expect(boot.rowset.rowIds).toContain('fs-tools');
      expect(boot.rowset.rowIds).toContain('shell-tools');
      expect(boot.rowset.rowIds).toContain('jobs'); // 骨架行恒在集（tools/jobs）
      expect(names).not.toContain('run_code'); // B−T：未点名的能力行出局
      expect(boot.ctx.get('fileSnapshots', false)).toBeDefined(); // 骨架行（cr-1653 转正——原 fs-tools 伴生）
      expect(boot.ctx.get('fileVersions', false)).toBeDefined();
      expect(boot.rowset.rowIds).toContain('file-snapshots');
      // 主体指纹：菜单内全部有 path 行入指纹（cr-1022 批2 path 单包根——
      // packs 数组退役；伴生根随 cr-1653 转正并入行本身）
      const fpRows = boot.rowset.rows.filter((r) => r.path !== undefined);
      const fsRow = fpRows.find((r) => r.id === 'fs-tools');
      expect(typeof fsRow!.path).toBe('string');
      expect(boot.fingerprint.root).toMatch(/^[0-9a-f]{64}$/);
    } finally {
      await boot.close();
    }
  }, 20_000);

  it('cr-1717：web-tools 与 browser 各为独立插件——行在菜单才是开关', async () => {
    // 此前两行同包共享一个插件（按插件引用去重）：只装 web-tools 行也带出
    // browser 工具，「行未装备」不构成开关。拆行后逐行可观测。
    const namesOf = (b: { ctx: { get(key: string, strict?: boolean): unknown } }) =>
      (b.ctx.get('tools') as { list(): Array<{ name: string }> }).list().map((t) => t.name);
    seedAgent('zeta', { rows: { include: ['web-tools'] } });
    const webOnly = await bootShell({ dataRoot: ROOT, agentId: 'zeta', catalogFile: CATALOG });
    try {
      expect(namesOf(webOnly)).toContain('web_search');
      expect(namesOf(webOnly)).toContain('web_fetch');
      expect(namesOf(webOnly)).not.toContain('browser');
      expect(webOnly.ctx.get('browser', false)).toBeUndefined();
    } finally {
      await webOnly.close();
    }
    seedAgent('eta', { rows: { include: ['browser'] } });
    const browserOnly = await bootShell({ dataRoot: ROOT, agentId: 'eta', catalogFile: CATALOG });
    try {
      expect(namesOf(browserOnly)).toContain('browser');
      expect(namesOf(browserOnly)).not.toContain('web_search');
      expect(namesOf(browserOnly)).not.toContain('web_fetch');
      expect(browserOnly.ctx.get('browser', false)).toBeDefined();
    } finally {
      await browserOnly.close();
    }
  }, 40_000);
});

describe('M8.1 第三批：依赖链行装配（jobs/shell-tools/harness-tools；convSettings 归垫片）', () => {
  it('三行真装配 + 行集闭包自动补依赖（点名 shell-tools/harness-tools → tools/jobs 并入）', async () => {
    seedAgent('eps', { rows: { include: ['shell-tools', 'harness-tools'] } });
    const boot = await bootShell({ dataRoot: ROOT, agentId: 'eps', catalogFile: CATALOG });
    try {
      // 闭包：依赖行自动并入（含 tools 基座）
      for (const id of ['tools', 'jobs', 'shell-tools', 'harness-tools']) {
        expect(boot.rowset.rowIds, id + ' 应经闭包/点名在集').toContain(id);
      }
      // conv-settings 已改树入宿主（cr-565）：壳侧服务由垫片提供（非行集行）
      expect(boot.rowset.rowIds).not.toContain('conv-settings');
      expect(boot.ctx.get('jobs', false)).toBeDefined();
      const cs = boot.ctx.get('convSettings', false) as { listKeys(): Array<{ key: string }> };
      expect(cs).toBeDefined();
      // harness-tools apply 真执行证据 = 工具注册面（cr-1094 整键退役后不再注册
      // 会话键，见下方 run_harness 断言；cs 垫片本身仍须在场）
      // 工具面：平台命令工具 + job 管理 + harness 委托
      const tools = boot.ctx.get('tools') as { list(): Array<{ name: string }> };
      const names = tools.list().map((t) => t.name);
      expect(names).toContain('job');
      expect(names).toContain('run_harness');
      expect(names).toContain(process.platform === 'win32' ? 'pwsh' : 'bash');
    } finally {
      await boot.close();
    }
  }, 20_000);

  it('cordis PENDING 唤醒契约：依赖行后装，先装行（乱序）排空后 ACTIVE', async () => {
    const ctx = new Context();
    const fibers = [] as Array<{ state: number; uid: number | null; dispose(): Promise<void> }>;
    try {
      // 乱序装配：harness-tools 先行（tools 缺——convSettings 由垫片就位）→
      // PENDING；依赖行到位后 cordis notify 唤醒——await 排空后全部 ACTIVE。
      const shims = ctx.plugin(makeShimsRow(ROOT) as unknown as Plugin);
      // cr-881：shell-tools 段注册面 inject ['agentLoop']——llm/loop 先行
      const l = ctx.plugin(IMPORTED_ROWS['llm']!);
      const lp = ctx.plugin(IMPORTED_ROWS['agent-loop']!);
      const h = ctx.plugin(IMPORTED_ROWS['harness-tools']!);
      const s = ctx.plugin(IMPORTED_ROWS['shell-tools']!);
      fibers.push(shims, l, lp, h, s);
      await Promise.all([shims, l, lp, h, s]);
      expect(h.state).toBe(FiberStates.PENDING); // await 不报错的静默面（终检的动因）——tools 尚缺
      const t = ctx.plugin(IMPORTED_ROWS['tools']!);
      const j = ctx.plugin(IMPORTED_ROWS['jobs']!);
      fibers.push(t, j);
      // 排空两轮：依赖行（tools/jobs）就位唤醒等待者，等待者 ACTIVE 需再一拍
      await Promise.all([t, j]);
      await Promise.all([h, s, t, j, l, lp]);
      for (const f of [shims, h, s, j, t, l, lp]) expect(f.state).toBe(FiberStates.ACTIVE);
      // harness-tools apply 真执行证据 = 工具注册面（cr-1094：会话键注册已退役）
      const toolsSvc = ctx.get('tools') as { list(): Array<{ name: string }> };
      expect(toolsSvc.list().map((t) => t.name)).toContain('run_harness');
    } finally {
      for (const f of [...fibers].reverse()) {
        if (f.uid !== null) await f.dispose();
      }
    }
  }, 20_000);

  it('依赖完备性 fail-loud（cr-1022 批2）：行 requires 缺失 = boot 前拦截（骨架行恒装不可排除——旧 exclude 依赖行→PENDING 终检面退役，PENDING 契约由上一用例直测）', async () => {
    seedAgent('zet');
    const dir = path.join(ROOT, 'agents', 'zet');
    // v3 菜单片段点名行 + 缺失依赖（requires ⊆ 菜单——不进即不装，无自动注入）
    fs.writeFileSync(path.join(dir, 'agent.patch.yml'), [
      '# ac-menu: 1',
      '- id: math',
      '  requires: [ghost-row]',
      '',
    ].join('\n'), 'utf-8');
    await expect(bootShell({ dataRoot: ROOT, agentId: 'zet', catalogFile: CATALOG }))
      .rejects.toThrow(/requires 缺失/);
  }, 20_000);
});

describe('M8.1 第四批：交互承重与评测行（durable-interaction / ask-questions / bench）', () => {
  it('durable-interaction + ask-questions 真装配：服务到位 + jsonl 落盘指错数据根 + ask_questions 工具发起-作答闭环', async () => {
    seedAgent('eta', { rows: { include: ['ask-questions'] } });
    const boot = await bootShell({ dataRoot: ROOT, agentId: 'eta', catalogFile: CATALOG });
    try {
      // 闭包并入：ask-questions requires tools + durable-interaction
      for (const id of ['tools', 'durable-interaction', 'ask-questions']) {
        expect(boot.rowset.rowIds, id + ' 应经闭包/点名在集').toContain(id);
      }
      const svc = boot.ctx.get('durableInteraction') as {
        open(i: { key: string; kind: string; payload: unknown; owner?: string }): { id: string; state: string };
        reply(id: string, answer: unknown): { status: string };
        get(id: string): { state: string } | undefined;
      };
      expect(svc).toBeDefined();
      // 落盘锚定 agent 域（A8 per-agent 数据化 cr-528——jsonl 后端懒建目录，open 后才可见）
      const rec = svc.open({ key: 'a~b', kind: 'ask_questions', payload: { questions: [] }, owner: 'eta' });
      expect(rec.state).toBe('pending');
      expect(fs.existsSync(path.join(ROOT, 'agents', 'eta', 'interactions.jsonl'))).toBe(true);
      expect(svc.reply(rec.id, { answers: ['A'] }).status).toBe('ok');
      expect(svc.get(rec.id)!.state).toBe('answered');
      // ask_questions 工具在册（发起体——会话/应答通道缺席组合可选，不阻断装配）
      const tools = boot.ctx.get('tools') as { list(): Array<{ name: string }> };
      expect(tools.list().map((t) => t.name)).toContain('ask_questions');
    } finally {
      await boot.close();
    }
  }, 20_000);

  it('M8.6 idle-exit 探针：durable pending 阻止收割，答毕且四面空闲 → 可收割', async () => {
    seedAgent('eta', { rows: { include: ['ask-questions'] } });
    const { shellIsIdle } = await import('../boot.ts');
    const boot = await bootShell({ dataRoot: ROOT, agentId: 'eta', catalogFile: CATALOG, mockProvider: true });
    try {
      // 四面空闲（无 run / 无 inbox / 无在途交互 / 无活跃 job）
      expect(shellIsIdle(boot.ctx)).toBe(true);
      // 在途交互阻止（③——ask_questions 等待中）
      const svc = boot.ctx.get('durableInteraction') as {
        open(i: { key: string; kind: string; payload: unknown; owner?: string }): { id: string };
        reply(id: string, answer: unknown): { status: string };
      };
      const rec = svc.open({ key: 'idle~probe', kind: 'ask_questions', payload: { questions: [] }, owner: 'eta' });
      expect(shellIsIdle(boot.ctx)).toBe(false);
      expect(svc.reply(rec.id, { answers: ['A'] }).status).toBe('ok');
      // reply 触发 late-reply 唤醒 run（ask-questions 行语义——conversation
      // 行随会话基座恒在集后该链真实生效）；等 run 收束后再断言可收割。
      const idleDeadline = Date.now() + 10_000;
      while (!shellIsIdle(boot.ctx)) {
        if (Date.now() > idleDeadline) throw new Error('唤醒 run 未收束——壳恒忙');
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(shellIsIdle(boot.ctx)).toBe(true);
    } finally {
      await boot.close();
    }
  }, 20_000);

  it('idle-exit 探针第 ⑤ 条（cr-1989）：archive 行报「待空闲压缩」→ 阻止收割；出窗 / 行缺席 / 不待压缩 → 原四条件结果', async () => {
    const { shellIsIdle } = await import('../boot.ts');
    seedAgent('idleProbe');
    const boot = await bootShell({ dataRoot: ROOT, agentId: 'idleProbe', catalogFile: CATALOG, mockProvider: true });
    try {
      const archive = boot.ctx.get('archive', false) as { idleCompactPending(): boolean } | undefined;
      expect(archive).toBeDefined(); // archive 骨架行在基座 shell.yml
      // 不待压缩（无活动锚）→ 原四条件（空闲）→ 可收割
      expect(archive!.idleCompactPending()).toBe(false);
      expect(shellIsIdle(boot.ctx)).toBe(true);
      // 注入一条窗口内的活动锚（大会话，刚收束）→ 探针阻止收割（壳 15 分钟 idle-exit 不能在 45 分定时器前把它收走）
      const anchors = (archive as unknown as { lastActivityAt: Map<string, { at: number; activeTokens: number }> }).lastActivityAt;
      anchors.set('user~idleProbe', { at: Date.now(), activeTokens: 300_000 });
      expect(shellIsIdle(boot.ctx)).toBe(false);
      // 出窗（60 分前收束）→ 缓存已过期 → 不阻止
      anchors.set('user~idleProbe', { at: Date.now() - 60 * 60_000, activeTokens: 300_000 });
      expect(shellIsIdle(boot.ctx)).toBe(true);
      // 会话太小 → 不阻止
      anchors.set('user~idleProbe', { at: Date.now(), activeTokens: 1_000 });
      expect(shellIsIdle(boot.ctx)).toBe(true);
      anchors.clear();
    } finally {
      await boot.close();
    }
    // archive 行缺席（裸 Context——行集裁剪的合法降级）→ 视闲
    const bare = new Context();
    expect(shellIsIdle(bare as unknown as typeof boot.ctx)).toBe(true);
  }, 20_000);
  it('bench 真装配 + scripted 全链路（mock provider → loop → 临时工具 → 对拍 → 报告）', async () => {
    seedAgent('the', { rows: { include: ['bench'] } });
    const boot = await bootShell({ dataRoot: ROOT, agentId: 'the', catalogFile: CATALOG });
    try {
      // 闭包并入：bench requires tools + agent-loop（llm 经 agent-loop requires 链再并入）
      for (const id of ['tools', 'agent-loop', 'llm', 'bench']) {
        expect(boot.rowset.rowIds, id + ' 应经闭包/点名在集').toContain(id);
      }
      expect(boot.ctx.get('bench', false)).toBeDefined();
      // mock 薄行动态挂（主线测试同款形态——scriptedBenchRow 非 catalog 行）
      const { scriptedBenchRow, MOCK_PROVIDER, MOCK_MODEL } = await import('ac-bench');
      const mockFiber = boot.ctx.plugin(scriptedBenchRow() as unknown as Plugin);
      await mockFiber;
      try {
        const bench = boot.ctx.get('bench') as {
          run(suiteName: string, options: BenchRunOptions): Promise<BenchReport>;
        };
        const report = await bench.run('bfcl', { model: MOCK_MODEL, provider: MOCK_PROVIDER, scripted: true, limit: 2 });
        expect(report.total).toBeGreaterThan(0);
        expect(report.cases.every((c) => c.pass), JSON.stringify(report.cases.map((c) => ({ id: c.id, error: c.error }))))
          .toBe(true);
      } finally {
        if (mockFiber.uid !== null) await mockFiber.dispose();
      }
    } finally {
      await boot.close();
    }
  }, 30_000);
});

describe('M8.3 run 内 spawn 工具面（subagent 行 + 影子嵌套账本）', () => {
  it('subagent 行装配：工具在册 + ctx.subagents 软取（含 tools 闭包）', async () => {
    seedAgent('lamda', { rows: { include: ['subagent'] } });
    const boot = await bootShell({ dataRoot: ROOT, agentId: 'lamda', catalogFile: CATALOG });
    try {
      for (const id of ['tools', 'subagent']) {
        expect(boot.rowset.rowIds, id + ' 应经闭包/点名在集').toContain(id);
      }
      const tools = boot.ctx.get('tools') as { list(): Array<{ name: string }> };
      // cr-1965：subagent 行的工具面拆四（旧名 subagent 不留）
      const names = tools.list().map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(['spawn_subagent', 'send_subagent', 'subagents', 'stop_subagent']));
      expect(names).not.toContain('subagent');
      expect(boot.ctx.get('subagents', false)).toBeDefined();
    } finally { await boot.close(); }
  }, 20_000);

  it('影子壳嵌套账本域：子壳 ledger 写 agents/<parent>/children/<child>/sessions/（D4 空间不变式）', async () => {
    // 直接验证 LedgerService agentDirOverride 面（真子壳进程链归 e2e-subagent）
    const { makeLedgerRow } = await import('ac-ledger');
    const ctx = new Context();
    const fiber = ctx.plugin(makeLedgerRow({
      dataRoot: ROOT, agentId: 'kid',
      agentDirOverride: path.join(ROOT, 'agents', 'lamda', 'children', 'kid'),
    }));
    await fiber;
    try {
      const ledger = ctx.get('ledger') as {
        deliverRow(uuid: string, participants: string[], kind: string, row: Record<string, unknown>): Promise<boolean>;
        historyFor(uuid: string): Array<{ role: string; content: string }>;
      };
      await ledger.deliverRow('lamda~kid', ['kid', 'lamda'], 'user', {
        role: 'agent', content: '嵌套域入站', agent_id: 'lamda', requestId: 'r1', uuid: 'lamda~kid',
      });
      expect(fs.existsSync(path.join(ROOT, 'agents', 'lamda', 'children', 'kid', 'sessions', 'lamda~kid', 'messages.jsonl'))).toBe(true);
      expect(ledger.historyFor('lamda~kid').length).toBe(1);
    } finally {
      if (fiber.uid !== null) await fiber.dispose();
    }
  });
});

describe('M8.2 全量 loop 接线（conversation 域 + messaging-tools）', () => {
  it('messaging-tools 真装配：send_agent 工具在册 + deliver 方言叶闭环（注入会话真身）', async () => {
    seedAgent('iota', { rows: { include: ['messaging-tools'] } });
    const boot = await bootShell({ dataRoot: ROOT, agentId: 'iota', catalogFile: CATALOG });
    try {
      // 闭包并入：messaging-tools requires tools + conversation（agent-loop/llm 经链）
      for (const id of ['tools', 'conversation', 'ledger', 'agent-loop', 'llm']) {
        expect(boot.rowset.rowIds, id + ' 应经闭包/点名在集').toContain(id);
      }
      const tools = boot.ctx.get('tools') as { list(): Array<{ name: string }> };
      const names = tools.list().map((t) => t.name);
      expect(names).toContain('send_agent');
      expect(names).toContain('list_agents');
      // deliver 方言叶闭环：preview conversation 服务注入真身（mock run 收束）
      const conv = boot.ctx.get('conversation', false) as unknown as {
        deliver(agentId: string, inbound: string, options?: { sender?: string }): Promise<{ kind: string }>;
        isBusy(): boolean;
      };
      expect(conv.isBusy()).toBe(false);
      const outcome = await conv.deliver('iota', '协作测试', { sender: 'kappa' });
      expect(outcome.kind).toBe('run');
      // 终稿经全量 loop 真身产出（mock provider 未注册——seed model 'mock' 但无 provider 行路由；
      // llm roster 报错 = error 收束入账，deliver 返回 run 形状即方言叶契约面成立）
      const ledgerRows = (await import('ac-ledger')).readLedger(
        path.join(ROOT, 'agents', 'iota', 'sessions', 'iota~kappa'),
      );
      expect(ledgerRows.rows.length).toBeGreaterThanOrEqual(2); // 入站 + 终稿（error 文本）
    } finally {
      await boot.close();
    }
  }, 30_000);
});

describe('cr-593：agents 垫片词形展开（AgentConfig.rows 行 id → 工具名）', () => {
  it('get()：行 id 按目录投影展开（保序去重）；对象形态 include/exclude 各自展开；无投影透传', async () => {
    // cr-1036 批3：身份 fixture 走 v3 写口（mini shell 目录注入——定义拷贝面）
    const MINI_ROWS = ['fs-tools', 'shell-tools', 'subagent', 'math'].map((id) => ({ id, tree: 'shell' as const, zone: 'capability' as const }));
    writeAgentConfig(ROOT, {
      id: 'vocab', model: 'mock',
      rows: ['fs-tools', 'subagent', 'math'],
    }, { shellRows: MINI_ROWS });
    writeAgentConfig(ROOT, {
      id: 'vocab-obj', model: 'mock',
      rows: { include: ['fs-tools'], exclude: ['shell-tools', 'pwsh'] },
    }, { shellRows: MINI_ROWS });
    const rowTools = { 'fs-tools': ['read', 'write', 'edit'], 'shell-tools': ['pwsh', 'job'] };
    const rowToolFace = () => rowTools;
    const ctx = new Context();
    const fibers: Array<{ uid: number | null; dispose(): Promise<void> }> = [];
    try {
      const shim = ctx.plugin(makeShimsRow(ROOT, rowToolFace) as unknown as Plugin);
      fibers.push(shim);
      await shim;
      const agents = ctx.get('agents') as unknown as { get(id: string): { rows: unknown } };
      // 数组意图写入口 → v3 组合读恒 include 形态（cr-1036 批3，含骨架恒并面）：
      // 行 id 展开 + 工具名透传（骨架 = 数据根投影解析，断言能力面即可）
      const vocabRows = (agents.get('vocab').rows as { include: string[] }).include;
      expect(vocabRows).toEqual(expect.arrayContaining(['read', 'write', 'edit', 'subagent', 'math']));
      expect(vocabRows).toContain('tools'); // 骨架恒并在场
      // 对象形态：include 展开直读；exclude 在 v3 世代经「不进即不装」表达
      //（cr-1036 批3——shell-tools 不进 defs，组合读无 exclude 键）
      const objRows = (agents.get('vocab-obj').rows as { include: string[] }).include;
      expect(objRows).toEqual(expect.arrayContaining(['read', 'write', 'edit']));
      expect(objRows).not.toContain('pwsh');
      expect(objRows).not.toContain('job');
    } finally {
      for (const f of [...fibers].reverse()) if (f.uid !== null) await f.dispose();
    }
    // 无投影（旧调用面）：原样透传
    const ctx2 = new Context();
    const shim2 = ctx2.plugin(makeShimsRow(ROOT) as unknown as Plugin);
    await shim2;
    try {
      const agents2 = ctx2.get('agents') as unknown as { get(id: string): { rows: unknown } };
      // v3 组合读恒 include 形态（骨架 ∪ defs——cr-1036 批3 后无裸数组读面）
      const plainRows = (agents2.get('vocab').rows as { include: string[] }).include;
      expect(plainRows).toEqual(expect.arrayContaining(['fs-tools', 'subagent', 'math']));
    } finally {
      if (shim2.uid !== null) await shim2.dispose();
    }
  }, 20_000);
});
