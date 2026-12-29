// ============================================================
// draft-single.test.ts —— 单例草稿态 board
// 服务面单测：startDraft（唯一草稿 / 身份初值取默认会话设置 / 零 RPC）/ dispatchDraft
//（首发签发 id + 失败留存同 id 重试 + 真值接管）/
// discardDraft / 留存恢复 + 真值接管清理。
// 桩 = 真 cordis Context + 手挂最小 ClientContext 面（同款姿势）。
// ============================================================
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { Context } from '@agentchat/cordis';
import { ref } from 'vue';

let SingleBoardService: typeof import('../client/index.ts').SingleBoardService;
let PENDING_SINGLE_ID: typeof import('../client/index.ts').PENDING_SINGLE_ID;
let loadPending: typeof import('../client/index.ts').loadPending;
let parkDraft: typeof import('ac-client-ui-conversation/client/api').parkDraft;
let takeDraft: typeof import('ac-client-ui-conversation/client/api').takeDraft;
let restoreDrafts: typeof import('ac-client-ui-conversation/client/api').restoreDrafts;
let clearParked: typeof import('ac-client-ui-conversation/client/api').__clearParkedForTest;

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null { return this.map.get(key) ?? null; }
  setItem(key: string, value: string): void { this.map.set(key, value); }
  removeItem(key: string): void { this.map.delete(key); }
  clear(): void { this.map.clear(); }
}

let storage: MemoryStorage;
let rpcCalls: Array<{ method: string; params: unknown }>;
/** singles/list 桩数据源（真值列表——对账用例填充） */
const boardTrueListRef = ref<Array<Record<string, unknown>>>([]);
/** singles/get 桩数据源（单点读面——前缀外会话重物化用例：不在首页但在册） */
const singleGetRef = ref<Array<Record<string, unknown>>>([]);
/** roster.clearSelection 调用计数（入口策略互斥判据） */
let rosterCleared = 0;
/** singles/search 桩（全文搜索回执；error 在场 = RPC 抛错） */
let searchStub: { result?: unknown; error?: string } = {};

function makeBoard(opts: { agents?: string[]; presets?: string[] } = {}) {
  const ctx = new Context() as unknown as Record<string, unknown>;
  const activeSingleId = ref('');
  ctx.sessions = {
    feed: { activeSingleId },
    chat: { setSingleContext: (id: string, agent: string) => { activeSingleId.value = id; }, clearSingleContext: () => { activeSingleId.value = ''; } },
    trackKnownSingle: () => undefined,
  };
  ctx.roster = {
    defaultPresetId: ref('__standard__'),
    agents: ref((opts.agents ?? []).map((id) => ({ id }))),
    presets: ref((opts.presets ?? []).map((id) => ({ id }))),
    clearSelection: () => { rosterCleared++; },
  };
  ctx.rpc = {
    onEvent: () => () => undefined,
    onOpen: undefined,
    call: async (method: string, params: unknown) => {
      rpcCalls.push({ method, params: params as Record<string, unknown> });
      // 分页桩：limit 在场 → 按 offset 截页 + total/hasMore；缺席 = 全量（旧契约）
      if (method === 'singles/list') {
        const p = params as { limit?: number; offset?: number; query?: string };
        const all = boardTrueListRef.value as Array<Record<string, unknown> & { title?: string }>;
        const src = p.query ? all.filter((s) => (s.title ?? '').toLowerCase().includes(p.query!.toLowerCase())) : all;
        if (p.limit === undefined) return { singles: src.map((s) => s) };
        const page = src.slice(p.offset ?? 0, (p.offset ?? 0) + p.limit);
        return { singles: page, total: src.length, hasMore: (p.offset ?? 0) + page.length < src.length };
      }
      if (method === 'singles/ids') return { ids: [...boardTrueListRef.value, ...singleGetRef.value].filter((s) => typeof s.id === 'string').map((s) => s.id as string) };
      if (method === 'singles/get') {
        const hit = singleGetRef.value.find((s) => s.id === (params as { id: string }).id);
        return { single: hit ? { ...hit, status: 'active' } : null };
      }
      if (method === 'singles/create') return { single: { id: (params as Record<string, unknown>).id, status: 'active', createdAt: '2026-11-04T00:00:00.000Z', updatedAt: '2026-11-04T00:00:00.000Z' } };
      if (method === 'singles/update') return { single: { ...(params as Record<string, unknown>) } };
      if (method === 'singles/search') {
        if (searchStub.error !== undefined) throw new Error(searchStub.error);
        return searchStub.result ?? { hits: [], scanned: 0, truncated: false };
      }
      return {};
    },
  };
  const board = new SingleBoardService(ctx as never);
  return { board, activeSingleId, ctx };
}

beforeAll(async () => {
  storage = new MemoryStorage();
  (globalThis as unknown as { localStorage: unknown }).localStorage = storage;
  const idx = await import('../client/index.ts');
  SingleBoardService = idx.SingleBoardService;
  PENDING_SINGLE_ID = idx.PENDING_SINGLE_ID;
  loadPending = idx.loadPending;
  const dp = await import('ac-client-ui-conversation/client/api');
  parkDraft = dp.parkDraft;
  takeDraft = dp.takeDraft;
  restoreDrafts = dp.restoreDrafts;
  clearParked = dp.__clearParkedForTest;
  restoreDrafts();
});

beforeEach(() => {
  storage.clear();
  clearParked();
  rpcCalls = [];
  boardTrueListRef.value = [];
  singleGetRef.value = [];
  rosterCleared = 0;
  searchStub = {};
});

describe('单例草稿态', () => {
  it('startDraft：零 RPC 即进入草稿位（哨兵 id 激活）；身份初值 = 默认会话设置（不继承上次会话）；重复 start = 回到同一草稿，改过的身份不回跳', () => {
    const { board, activeSingleId } = makeBoard();
    const v = board.startDraft();
    expect(rpcCalls).toHaveLength(0);
    expect(v.id).toBe('__pending__');
    expect(activeSingleId.value).toBe(PENDING_SINGLE_ID);
    // 无默认设置 = 出厂缺省身份（默认预设 / 无模型覆盖 / 工作区未选择）
    expect(board.pending.value).toMatchObject({ agentId: '' });
    expect(board.pending.value?.model).toBeUndefined();
    expect(board.pending.value?.workspaceId).toBeUndefined();
    // 草稿位显式改过身份、写了半截后再次 start：回到同一草稿，不回跳
    board.updateSession(PENDING_SINGLE_ID, { agentId: 'beta', model: 'gpt-x' });
    parkDraft('single:' + PENDING_SINGLE_ID, '半截话');
    board.startDraft({ inheritWorkspaceOfSelected: true });
    expect(board.pending.value).toMatchObject({ agentId: 'beta', model: 'gpt-x' });
  });

  it('草稿不占列表行（activeSingles = 真值）；activeSingle 经哨兵可见；title 不从草稿正文派生（正文预览不得顶掉「新会话」）', () => {
    const { board } = makeBoard();
    parkDraft('single:' + PENDING_SINGLE_ID, '第一行草稿');
    board.startDraft();
    expect(board.activeSingles.value).toHaveLength(0); // 不占行
    expect(board.activeSingle.value).not.toBeNull(); // 哨兵视图可见
    expect(board.activeSingle.value!.title ?? '').toBe(''); // 无派生 title——会话头回落「新会话」
  });

  it('dispatchDraft：首发签发 id；create 带同 id；成功后草稿退役 + 切到真值行', async () => {
    storage.setItem('agentchat.sessionDefaults', JSON.stringify({"agentId":"alpha","workspaceId":"ws1"})); // 身份初值取默认会话设置
    const { board, activeSingleId } = makeBoard();
    board.startDraft();
    await board.dispatchDraft();
    expect(rpcCalls.filter(c => c.method === 'singles/create')).toHaveLength(1);
    const created = rpcCalls.find(c => c.method === 'singles/create')!.params as Record<string, unknown>;
    expect(created.id).toMatch(/^[0-9a-f]{8}-/); // UUIDv7
    expect(created.agentId).toBe('alpha');
    expect(created.workspaceId).toBe('ws1');
    expect(board.pending.value).toBeNull(); // 草稿退役
    expect(activeSingleId.value).toBe(created.id); // 真值行接管
  });

  it('草稿物化零 conv-settings 写：会话键归 ChatInput 发送链', async () => {
    const { board } = makeBoard();
    board.startDraft();
    await board.dispatchDraft();
    // 物化不搬运会话键——写发生在 ChatInput.flushConvSettings（表单脏值一次 patch）
    expect(rpcCalls.filter(c => c.method === 'conv-settings/set')).toHaveLength(0);
    expect(board.pending.value).toBeNull(); // 草稿照常退役
  });

  it('草稿留存形状不含 convOverrides；存量草稿带该字段读侧忽略', () => {
    const { board } = makeBoard();
    board.startDraft();
    expect(loadPending()).not.toHaveProperty('convOverrides');
    // 存量草稿（早期版本留存了暂存面）回读 = 忽略该字段，不炸
    storage.setItem('agentchat.pendingSingle', JSON.stringify({ agentId: 'beta', convOverrides: { approval: 'deny' } }));
    expect(loadPending()).not.toHaveProperty('convOverrides');
  });

  it('失败留存同 id 重试（幂等锚）：create 失败 → pendingId 不动 → 再发同 id', async () => {
    const { board } = makeBoard();
    board.startDraft();
    // 注入一次 create 失败
    const orig = (board as unknown as { own: { rpc: { call: (m: string, p: unknown) => Promise<unknown> } } }).own.rpc;
    let failOnce = true;
    const realCall = orig.call.bind(orig);
    orig.call = async (m: string, p: unknown) => {
      if (m === 'singles/create' && failOnce) {
        failOnce = false;
        rpcCalls.push({ method: m, params: p }); // 失败调用也入账（观察 id）
        throw new Error('网络闪断');
      }
      return realCall(m, p);
    };
    await expect(board.dispatchDraft()).rejects.toThrow();
    const id1 = board.pending.value?.pendingId;
    expect(id1).toMatch(/^[0-9a-f]{8}-/); // 失败留存
    await board.dispatchDraft(); // 重试
    const creates = rpcCalls.filter(c => c.method === 'singles/create');
    expect(creates).toHaveLength(2);
    expect((creates[1]!.params as Record<string, unknown>).id).toBe(id1); // 同 id
    expect(board.pending.value).toBeNull(); // 成功退役
  });

  it('留存恢复 + 真值接管清理：pendingId 已在服务端 → refresh 退役', async () => {
    const { board } = makeBoard();
    board.startDraft();
    // 模拟：create 实际成功但响应丢失（pendingId 留存，服务端已有同 id 真值）
    await board.dispatchDraft().catch(() => undefined);
    // 直接构造：把 pendingId 写回并留存（等效失败窗口形态）
    const pid = rpcCalls.find(c => c.method === 'singles/create')?.params as Record<string, unknown> | undefined;
    board.pending.value = { agentId: '', ...(pid ? { pendingId: pid.id as string } : {}) };
    (board as unknown as { savePending: () => void }).savePending();
    // 服务端真值带上同 id
    boardTrueListRef.value = pid ? [{ id: pid.id, status: 'active', agentId: '', createdAt: '2026-11-04T00:00:00.000Z', updatedAt: '2026-11-04T00:00:00.000Z' }] : [];
    await board.refresh();
    expect(board.pending.value).toBeNull(); // 真值接管清理
  });

  it('discardDraft：身份清空 + 草稿清位 + 退出草稿视角', () => {
    const { board, activeSingleId } = makeBoard();
    parkDraft('single:' + PENDING_SINGLE_ID, '半截话');
    board.startDraft();
    board.discardDraft();
    expect(board.pending.value).toBeNull();
    expect(loadPending()).toBeNull();
    expect(activeSingleId.value).toBe('');
  });

  it('updateSession 草稿分流：零 RPC 本地生效（物化时带上）', async () => {
    const { board } = makeBoard();
    board.startDraft();
    await board.updateSession(PENDING_SINGLE_ID, { agentId: 'alpha', model: 'gpt-x' });
    expect(rpcCalls).toHaveLength(0); // 草稿期零 RPC
    expect(board.pending.value).toMatchObject({ agentId: 'alpha', model: 'gpt-x' });
  });

  it('串台防线：dispatchDraft 成功退役时清哨兵正文位——下一个新会话 takeDraft 哨兵键取空', async () => {
    const { board, activeSingleId } = makeBoard();
    board.startDraft();
    parkDraft('single:' + PENDING_SINGLE_ID, '会话 1 的首发正文'); // 模拟发送链 watcher/兜底回写哨兵键
    await board.dispatchDraft();
    expect(board.pending.value).toBeNull();
    expect(takeDraft('single:' + PENDING_SINGLE_ID)).toBe(''); // 哨兵位已清——新会话 2 不串台
    expect(JSON.parse(storage.getItem('agentchat.drafts')!)).toEqual([]); // 留存层同步清
    expect(activeSingleId.value).toMatch(/^[0-9a-f]{8}-/); // 已切真值行
  });

  it('串台防线：真值帧对账（mergeUpdate created）同样清哨兵正文位', async () => {
    const { board } = makeBoard();
    await board.refresh(); // 外部帧路径有未装载守卫（!loaded 提前返回）——真世界 board 恒已装载
    board.startDraft();
    const pid = (board.pending.value!.pendingId = '11111111-2222-3333-4444-555555555555'); // 模拟失败窗口留存
    parkDraft('single:' + PENDING_SINGLE_ID, '失败窗口的半截正文');
    // created 帧到达（create 实际成功但响应丢失的恢复路径）
    (board as unknown as { mergeUpdate: (m: unknown, a: string) => void }).mergeUpdate(
      { id: pid, status: 'active', agentId: '', createdAt: '2026-11-04T00:00:00.000Z', updatedAt: '2026-11-04T00:00:00.000Z' },
      'created',
    );
    expect(board.pending.value).toBeNull();
    expect(takeDraft('single:' + PENDING_SINGLE_ID)).toBe(''); // 哨兵位已清
  });

  it('哨兵对拍：conversation 内联副本（ChatInput）与 pending.ts 本体一致——防双源漂移', async () => {
    // conversation 侧字面量内联（跨包值导入会造 bundle 模块环），
    // 漂移即门禁失效；此处静态对拍：读源断言内联值与本模块导出一致。
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const src = readFileSync(fileURLToPath(new URL('../../ac-client-ui-conversation/client/ChatInput.vue', import.meta.url)), 'utf8');
    expect(src).toContain("const PENDING_SINGLE_ID = '" + PENDING_SINGLE_ID + "'");
  });

  it('草稿派发判据对拍：ChatInput 发送面只认哨兵位（props.single.id === 哨兵），不认全局草稿态——切离草稿位后发送不得派发新会话', async () => {
    // 判据在 ChatInput.vue 发送面（send/sendNow 共用的 prepareSend）；此处静态
    // 对拍手法（静态读源）：断言判据带哨兵 id 比较——只看 isPending() 的判据
    // （props.single && isPending()）会在「草稿留存 + 切去其他会话」时
    // 把别的会话的发送误派发成新会话。
    const { readFileSync } = await import('node:fs');
    const { fileURLToPath } = await import('node:url');
    const src = readFileSync(fileURLToPath(new URL('../../ac-client-ui-conversation/client/ChatInput.vue', import.meta.url)), 'utf8');
    // 两处：prepareSend 的发送判据（send/sendNow 共用一处）
    // + onDraft 草稿位判定（草稿位跳过服务端回读用）
    expect((src.match(/props\.single\?\.id === PENDING_SINGLE_ID && singlesBoard\?\.isPending\(\)/g) ?? []).length).toBe(2);
    expect(src).not.toContain('props.single && singlesBoard?.isPending()');
  });

  it('草稿工作区三态：未选择（undefined）与显式未分组（\'\'）分流保留——门禁判据', async () => {
    const { board } = makeBoard();
    board.startDraft();
    // 未选择：键缺席（undefined）——fresh 门禁锁输入
    expect(board.pending.value?.workspaceId).toBeUndefined();
    expect(board.activeSingle.value?.workspaceId).toBeUndefined();
    // 显式选「未分组」：空串保留（不塌缩回 undefined）——门禁解除
    await board.updateSession(PENDING_SINGLE_ID, { workspaceId: '' });
    expect(board.pending.value?.workspaceId).toBe('');
    expect(board.activeSingle.value?.workspaceId).toBe('');
    // 留存往返：'' 不丢（loadPending 保留空串——区别于 undefined）
    const restored = loadPending();
    expect(restored?.workspaceId).toBe('');
    // 挂指定工作区
    await board.updateSession(PENDING_SINGLE_ID, { workspaceId: 'ws1' });
    expect(board.pending.value?.workspaceId).toBe('ws1');
  });

  it('留存：刷新形态（新 board 实例）后 loadPending 恢复', () => {
    storage.setItem('agentchat.sessionDefaults', JSON.stringify({"agentId":"alpha"})); // 身份初值取默认会话设置
    const { board } = makeBoard();
    board.startDraft();
    expect(storage.getItem('agentchat.pendingSingle')).toContain('alpha');
    expect(loadPending()?.agentId).toBe('alpha');
  });

  it('旧幻影留存迁移：agentchat.phantomSingles 数组 → 单例草稿态（身份 + 草稿正文键改哨兵）', async () => {
    // 预置旧形状：一个幻影 + 其草稿正文
    storage.setItem('agentchat.phantomSingles', JSON.stringify([{ id: 'old-uuid', agentId: 'alpha', model: 'm1', createdAt: '2026-11-01T00:00:00.000Z' }]));
    storage.setItem('agentchat.drafts', JSON.stringify([['single:old-uuid', '旧草稿正文']]));
    makeBoard(); // 构造器触发迁移
    expect(storage.getItem('agentchat.phantomSingles')).toBeNull(); // 旧键清除
    expect(loadPending()).toMatchObject({ agentId: 'alpha', model: 'm1' });
    expect(storage.getItem('agentchat.drafts')).toContain('__pending__'); // 正文键迁移
    expect(storage.getItem('agentchat.drafts')).not.toContain('old-uuid');
  });
});

/** 带工作区板桩的 board（生产码经 ctx.get 可选探测 workspaceBoard——桩须经 ctx.provide 进 reflect store） */
async function makeBoardWithWorkspaces(ids: string[]) {
  const made = makeBoard();
  await (made.ctx as unknown as { plugin: (row: unknown) => Promise<unknown> }).plugin({
    name: 'ws-board-stub',
    apply(c: { provide: (name: string, value: unknown) => void }) {
      c.provide('workspaceBoard', { loaded: ref(true), workspaces: ref(ids.map((id) => ({ id }))) });
    },
  });
  return made;
}

describe('默认会话设置继承（新会话不继承上次会话）', () => {
  const KEY = 'agentchat.sessionDefaults';
  const session = (id: string, workspaceId?: string) => ({
    id, status: 'active', agentId: '', ...(workspaceId ? { workspaceId } : {}),
    createdAt: '2026-11-04T00:00:00.000Z', updatedAt: '2026-11-04T00:00:00.000Z',
  });

  it('新草稿身份 = 默认会话设置（Agent / 模型 / 工作区）；无默认设置 = 出厂缺省', () => {
    const blank = makeBoard().board;
    blank.startDraft();
    expect(blank.pending.value).toMatchObject({ agentId: '' });
    expect(blank.pending.value?.model).toBeUndefined();
    storage.setItem(KEY, JSON.stringify({ agentId: 'alpha', model: 'gpt-x', workspaceId: 'ws1' }));
    const { board } = makeBoard();
    board.startDraft();
    expect(board.pending.value).toMatchObject({ agentId: 'alpha', model: 'gpt-x', workspaceId: 'ws1' });
  });

  it('工作区落点三级：入口显式 > 默认设置 > 当前所在会话的工作区；三级皆无 = 未选择（fresh 门禁）', async () => {
    storage.setItem(KEY, JSON.stringify({ workspaceId: 'ws-default' }));
    const { board, activeSingleId } = makeBoard();
    boardTrueListRef.value = [session('s1', 'ws-selected')];
    await board.refresh();
    // ① 默认设置 > 所在会话（顶部新增）
    activeSingleId.value = 's1';
    board.startDraft({ inheritWorkspaceOfSelected: true });
    expect(board.pending.value?.workspaceId).toBe('ws-default');
    board.discardDraft();
    // ② 入口显式 > 默认设置（工作区 + 号）
    board.startDraft({ workspaceId: 'ws-clicked' });
    expect(board.pending.value?.workspaceId).toBe('ws-clicked');
    board.discardDraft();
    // ③ 无默认设置 → 所在会话的工作区
    storage.setItem(KEY, '{}');
    activeSingleId.value = 's1';
    board.startDraft({ inheritWorkspaceOfSelected: true });
    expect(board.pending.value?.workspaceId).toBe('ws-selected');
    board.discardDraft();
    // ④ 三级皆无
    board.startDraft({ inheritWorkspaceOfSelected: true });
    expect(board.pending.value?.workspaceId).toBeUndefined();
  });

  it('失效回落：默认 Agent 不在名册/预设目录、默认工作区不在登记表 → 视为未设置；清单未装载（冷启动窗口）不校验', async () => {
    storage.setItem(KEY, JSON.stringify({ agentId: 'ghost', model: 'gpt-x', workspaceId: 'ws-gone' }));
    // 名册未装载（空名册 + 空预设）：不校验，照原值透传
    const cold = makeBoard().board;
    cold.startDraft();
    expect(cold.pending.value).toMatchObject({ agentId: 'ghost', workspaceId: 'ws-gone' });
    // 名册已装载且不含 ghost → 回落默认预设；模型不经此校验（失效回落住 ChatInput）
    const loaded = makeBoard({ agents: ['real'] }).board;
    loaded.startDraft();
    expect(loaded.pending.value).toMatchObject({ agentId: '', model: 'gpt-x' });
    // 预设目录命中同样有效
    storage.setItem(KEY, JSON.stringify({ agentId: '__abap_dev__' }));
    expect(makeBoard({ presets: ['__abap_dev__'] }).board.startDraft().agentId).toBe('__abap_dev__');
    // 工作区登记表已装载且不含 ws-gone → 回落（不指定）
    storage.setItem(KEY, JSON.stringify({ workspaceId: 'ws-gone' }));
    const withWs = await makeBoardWithWorkspaces(['ws-live']);
    withWs.board.startDraft();
    expect(withWs.board.pending.value?.workspaceId).toBeUndefined();
    // 默认「未分组」（''）是有效设置值——登记表已装载也保留（不当作失效）
    storage.setItem(KEY, JSON.stringify({ workspaceId: '' }));
    const ungrouped = await makeBoardWithWorkspaces(['ws-live']);
    ungrouped.board.startDraft();
    expect(ungrouped.board.pending.value?.workspaceId).toBe('');
  });

  it('已有草稿：回到它，身份不回填（默认预设 / 无覆盖本是合法选择）；入口显式工作区重挂', () => {
    const { board } = makeBoard();
    board.startDraft(); // 无默认设置 → 出厂缺省身份
    parkDraft('single:' + PENDING_SINGLE_ID, '半截话'); // 有实义（写了半截）才算既有草稿
    storage.setItem(KEY, JSON.stringify({ agentId: 'alpha', model: 'gpt-x', workspaceId: 'ws-default' }));
    board.startDraft(); // 后来才设置的默认值不套到既有草稿上
    expect(board.pending.value).toMatchObject({ agentId: '' });
    expect(board.pending.value?.model).toBeUndefined();
    expect(board.pending.value?.workspaceId).toBeUndefined();
    board.startDraft({ workspaceId: 'ws-clicked' }); // 工作区 + 号：显式重挂
    expect(board.pending.value?.workspaceId).toBe('ws-clicked');
  });

  it('空壳草稿（空正文、无续发 id）视同无草稿：新建照常套默认会话设置——不让遗留空草稿挡住「新增从默认设置继承」', () => {
    const { board } = makeBoard();
    board.startDraft(); // 上次点了新增没写的空草稿
    expect(board.pending.value?.agentId).toBe('');
    storage.setItem(KEY, JSON.stringify({ agentId: 'alpha', workspaceId: 'ws-default' }));
    board.startDraft({ inheritWorkspaceOfSelected: true });
    expect(board.pending.value).toMatchObject({ agentId: 'alpha', workspaceId: 'ws-default' });
    parkDraft('single:' + PENDING_SINGLE_ID, '写了半截'); // 有正文后：身份保持，不重建
    storage.setItem(KEY, JSON.stringify({ agentId: 'gamma' }));
    board.startDraft();
    expect(board.pending.value?.agentId).toBe('alpha');
  });
  it('空壳草稿就地重建：哨兵 id 不变但 draftEpoch +1（ChatInput 据此把组合表单重置为默认初值）；有实义的草稿不 bump', () => {
    const { board } = makeBoard();
    const e0 = board.startDraft().draftEpoch;
    expect(board.startDraft().draftEpoch).toBe(e0! + 1); // 空壳：重建
    parkDraft('single:' + PENDING_SINGLE_ID, '半截话');
    expect(board.startDraft().draftEpoch).toBe(e0! + 1); // 有实义：回到它，不重建
  });

  it('新建入口只交代入口工作区上下文、不透传上次会话选择：SessionList 静态对拍', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('../client/SessionList.vue', import.meta.url), 'utf8');
    expect(src).not.toContain('ComposePrefs');
    expect(src).toContain('singlesBoard?.startDraft(workspaceId');
    expect(src).toContain(': { inheritWorkspaceOfSelected: true });');
  });
});
describe('refresh 在途共享', () => {
  it('refreshFlight 用例：并发 refresh 只发一趟 singles/list', async () => {
    const { board } = makeBoard();
    // 首轮装载（顺带把桩数据源置非空）
    boardTrueListRef.value = [{ id: 's1', status: 'active', createdAt: '2026-11-10T00:00:00Z', updatedAt: '2026-11-10T00:00:00Z' }];
    await board.refresh();
    const callsBefore = rpcCalls.filter((c) => c.method === 'singles/list').length;
    await Promise.all([board.refresh(), board.refresh(), board.refresh()]);
    expect(rpcCalls.filter((c) => c.method === 'singles/list').length - callsBefore).toBe(1);
    // 航班落定后再次 refresh 正常新发
    await board.refresh();
    expect(rpcCalls.filter((c) => c.method === 'singles/list').length - callsBefore).toBe(2);
    expect(board.singles.value.map((s) => s.id)).toEqual(['s1']);
  });
});

describe('分页 + presence', () => {
  const mk = (i: number): Record<string, unknown> => ({ id: 's' + String(i).padStart(2, '0'), status: 'active', title: '会话 ' + i, createdAt: '2026-11-10T00:00:00Z', updatedAt: '2026-11-10T00:00:00Z' });

  it('refresh 只拉首页（limit=SINGLES_FIRST_PAGE）+ singles/ids 并行；hasMore 随响应', async () => {
    boardTrueListRef.value = Array.from({ length: 150 }, (_, i) => mk(i));
    const { board } = makeBoard();
    await board.refresh();
    const listCall = rpcCalls.find((c) => c.method === 'singles/list')!;
    expect(listCall.params).toMatchObject({ limit: 100 });
    expect(board.singles.value).toHaveLength(100);
    expect(board.hasMore.value).toBe(true);
    expect(board.loadedSingles).toBe(100);
    expect(rpcCalls.some((c) => c.method === 'singles/ids')).toBe(true);
    // restoreLastSingle 的存亡判据：不在首页但在册 → 不清记录、按 id 直选
    expect((board as unknown as { knownIds: Set<string> }).knownIds.has('s149')).toBe(true);
  });

  it('loadMore：按已装载条数为 offset 追加；重叠行去重；到底后 no-op', async () => {
    boardTrueListRef.value = Array.from({ length: 150 }, (_, i) => mk(i));
    const { board } = makeBoard();
    await board.refresh();
    expect(await board.loadMore()).toBe(true);
    const moreCall = rpcCalls.filter((c) => c.method === 'singles/list').at(-1)!;
    expect(moreCall.params).toMatchObject({ limit: 100, offset: 100 });
    expect(board.singles.value).toHaveLength(150);
    expect(board.hasMore.value).toBe(false);
    expect(await board.loadMore()).toBe(false); // 到底 no-op，不发请求
    expect(rpcCalls.filter((c) => c.method === 'singles/list')).toHaveLength(2);
  });

  it('loadMore 去重：翻页窗口内新建挤进前缀时，重复行只留一份', async () => {
    boardTrueListRef.value = Array.from({ length: 120 }, (_, i) => mk(i));
    const { board } = makeBoard();
    await board.refresh();
    // 窗口内「别端新建」帧先到：插到最前（前缀 101 条）
    board.mergeUpdateForTest({ ...mk(999), id: 's999' } as never, 'created');
    expect(board.singles.value).toHaveLength(101);
    await board.loadMore(); // offset=101 → 服务端页 = s101..s119 + 1 条重叠区
    const ids = board.singles.value.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('search：走服务端 query，不并入 singles；空串 = []', async () => {
    boardTrueListRef.value = [mk(0), { ...mk(1), title: '整理周报' }, { ...mk(2), title: 'Review API' }];
    const { board } = makeBoard();
    await board.refresh();
    expect(await board.search('整理')).toMatchObject([{ id: 's01' }]);
    expect(rpcCalls.filter((c) => c.method === 'singles/list').at(-1)!.params).toMatchObject({ query: '整理' });
    expect(board.singles.value).toHaveLength(3); // 搜索态不污染列表
    expect(await board.search('   ')).toEqual([]);
  });

  it('searchContent：走 singles/search（全文搜索）不并入 singles；空串零 RPC；RPC 失败 → error 随结果带回不抛（cr-2200）', async () => {
    boardTrueListRef.value = [mk(0), { ...mk(1), title: '整理周报' }];
    const { board } = makeBoard();
    await board.refresh();
    searchStub = { result: { hits: [{ single: { ...mk(1) }, count: 2, snippets: [{ role: 'user', kind: 'message', ts: 1, snippet: '…整理…' }] }], scanned: 12, truncated: true } };
    const r = await board.searchContent(' 整理 ');
    expect(rpcCalls.filter((c) => c.method === 'singles/search').at(-1)!.params).toEqual({ query: '整理' });
    expect(r).toMatchObject({ scanned: 12, truncated: true });
    expect(r.hits).toHaveLength(1);
    expect(r.error).toBeUndefined();
    expect(board.singles.value).toHaveLength(2); // 搜索态不污染列表
    const before = rpcCalls.length;
    expect(await board.searchContent('   ')).toEqual({ hits: [], scanned: 0, truncated: false });
    expect(rpcCalls).toHaveLength(before);
    searchStub = { error: 'boom' };
    expect(await board.searchContent('整理')).toMatchObject({ hits: [], scanned: 0, error: 'boom' });
  });

  it('mergeUpdate 维护 loadedCount：created +1 / removed -1', async () => {
    boardTrueListRef.value = [mk(0), mk(1)];
    const { board } = makeBoard();
    await board.refresh();
    board.mergeUpdateForTest({ ...mk(5), id: 's05' } as never, 'created');
    expect(board.loadedSingles).toBe(3);
    board.mergeUpdateForTest({ id: 's00' } as never, 'removed');
    expect(board.loadedSingles).toBe(2);
  });
});

describe('面板入口策略 enterDefault：进会话列表面板 → 主区落会话列表域', () => {
  // 壳 meta.enter 契约的会话域落点。域归属按会话身份（isUserSingle）：判定会话
  //（agent:inbound-<key>）/ 任务会话（agent:<id>）属前台域——从前台切到会话列表不算「已在
  // 本域」。落点：实义草稿 → 上一次用户会话（域内记录 agentchat.lastUserSingle）→ fresh。
  // 不让位 agent/group 恢复链（进面板 = 用户明确要会话域）
  const session = (id: string, origin?: string) => ({
    id, status: 'active', title: '会话 ' + id, ...(origin ? { origin } : {}),
    createdAt: '2026-11-10T00:00:00Z', updatedAt: '2026-11-10T00:00:00Z',
  });
  const JUDGE = 'judge-conv';

  it('已在用户会话（含草稿位）→ 不动（不碰互斥）', async () => {
    boardTrueListRef.value = [session('s1'), session('s2')];
    const { board, activeSingleId } = makeBoard();
    await board.refresh();
    activeSingleId.value = 's2';
    expect(await board.enterDefault()).toBe('s2');
    expect(activeSingleId.value).toBe('s2');
    expect(rosterCleared).toBe(0);
    const draft = makeBoard().board;
    draft.startDraft();
    expect(await draft.enterDefault()).toBe(PENDING_SINGLE_ID); // 草稿位 = 会话列表域的 fresh
  });

  it('主区在判定会话（前台域）→ 不停留：落上一次用户会话（前台落点不改写域内记录）；无上一次记录 → fresh', async () => {
    boardTrueListRef.value = [session('s1'), session('s2')];
    singleGetRef.value = [session(JUDGE, 'agent:inbound-qq-main')];
    const { board, activeSingleId } = makeBoard();
    await board.refresh();
    board.selectSingle('s2');
    board.selectSingle(JUDGE); // 前台落点：前缀外判定会话按 id 物化
    await new Promise((r) => setTimeout(r, 0));
    expect(board.activeSingle.value?.id).toBe(JUDGE);
    expect(JSON.parse(storage.getItem('agentchat.lastContext')!)).toEqual({ kind: 'single', id: JUDGE });
    expect(await board.enterDefault()).toBe('s2'); // 从前台进会话列表：回上一次用户会话
    expect(activeSingleId.value).toBe('s2');
    expect(rosterCleared).toBe(1);
    // 无上一次记录（从未选过用户会话）→ fresh
    storage.removeItem('agentchat.lastUserSingle');
    activeSingleId.value = JUDGE;
    expect(await board.enterDefault()).toBe(PENDING_SINGLE_ID);
  });

  it('主区在 Agent 聊天（lastContext=agent）：openDefaultSingle 让位不动（启动语义）；enterDefault 落上一次用户会话 + 清 Agent 选中 + lastContext 改写为 single（迟到的 agent 恢复链不抢位）', async () => {
    boardTrueListRef.value = [session('s1'), session('s2')];
    const { board, activeSingleId } = makeBoard();
    await board.refresh();
    board.selectSingle('s2');
    activeSingleId.value = '';
    storage.setItem('agentchat.lastContext', JSON.stringify({ kind: 'agent', id: 'alpha' }));
    expect(await board.openDefaultSingle()).toBeNull();
    expect(activeSingleId.value).toBe('');
    expect(await board.enterDefault()).toBe('s2');
    expect(activeSingleId.value).toBe('s2');
    expect(rosterCleared).toBe(1);
    expect(JSON.parse(storage.getItem('agentchat.lastContext')!)).toEqual({ kind: 'single', id: 's2' });
  });

  it('上一次用户会话已删 / 不在册 → 清记录落 fresh；已归档同理', async () => {
    storage.setItem('agentchat.lastUserSingle', 's-gone');
    const { board, activeSingleId } = makeBoard();
    expect(await board.enterDefault()).toBe(PENDING_SINGLE_ID);
    expect(activeSingleId.value).toBe(PENDING_SINGLE_ID);
    expect(storage.getItem('agentchat.lastUserSingle')).toBeNull();
    storage.setItem('agentchat.lastUserSingle', 's-archived');
    boardTrueListRef.value = [{ ...session('s-archived'), status: 'archived' }];
    const arch = makeBoard();
    expect(await arch.board.enterDefault()).toBe(PENDING_SINGLE_ID);
    expect(storage.getItem('agentchat.lastUserSingle')).toBeNull();
  });

  it('上下文指向前缀外用户会话而列表行缺席（主区空态）→ 按 id 重物化：singles/get → 并入列表 → 该会话可渲染', async () => {
    boardTrueListRef.value = [session('s1')];
    singleGetRef.value = [session('s149')];
    const { board, activeSingleId } = makeBoard();
    await board.refresh();
    activeSingleId.value = 's149'; // 不在首页前缀的用户会话
    expect(board.activeSingle.value).toBeNull();
    expect(await board.enterDefault()).toBe('s149');
    expect(rpcCalls.some((c) => c.method === 'singles/get' && (c.params as { id: string }).id === 's149')).toBe(true);
    expect(board.activeSingle.value?.id).toBe('s149');
    expect(activeSingleId.value).toBe('s149');
  });

  it('openDefaultSingle 每 board 只跑一次：壳重挂载再调不动选中——前缀外会话被刷新挤掉后不被恢复链顶到「最近会话」', async () => {
    boardTrueListRef.value = [session('s1')];
    singleGetRef.value = [session('s-deep')];
    const { board, activeSingleId } = makeBoard();
    await board.refresh(); // 壳启动链：先拉列表再恢复（与 PrimarySidebarHost 同序）
    expect(await board.openDefaultSingle()).toBe('s1'); // 首启：列表非空 → 最近会话
    activeSingleId.value = 's-deep'; // 用户切到前缀外用户会话
    await board.refresh(); // 重挂载刷新重建首页前缀：s-deep 行缺席 → 主区空态
    expect(board.activeSingle.value).toBeNull();
    expect(await board.openDefaultSingle()).toBeNull(); // 重挂载再调：no-op（重跑会清记录并顶到 s1）
    expect(activeSingleId.value).toBe('s-deep');
    expect(await board.enterDefault()).toBe('s-deep'); // 入口策略重挂载重跑：按 id 重物化修复空态
    expect(board.activeSingle.value?.id).toBe('s-deep');
  });

  it('实义草稿优先于上一次会话（正在写的 fresh 要紧）', async () => {
    boardTrueListRef.value = [session('s1')];
    const { board, activeSingleId } = makeBoard();
    await board.refresh();
    board.selectSingle('s1');
    board.startDraft();
    parkDraft('single:' + PENDING_SINGLE_ID, '半截话'); // 有实义才算草稿
    activeSingleId.value = ''; // 主区去了 Agent 聊天
    expect(await board.enterDefault()).toBe(PENDING_SINGLE_ID);
    expect(activeSingleId.value).toBe(PENDING_SINGLE_ID);

  });
});

describe('刷新不挤掉选中的前缀外会话', () => {
  // 页内全量刷新 / 宿主换代都走 singleBoard.refresh——首页前缀替换会让已物化
  // 进列表的当前会话行缺席（activeSingle 找不到行 → 主区空态：用户正看的会话
  // 一点刷新就没了）。刷新自身保证「选中会话行在场」：旧列表有该行即并回。
  const session = (id: string) => ({
    id, status: 'active', title: '会话 ' + id,
    createdAt: '2026-11-10T00:00:00Z', updatedAt: '2026-11-10T00:00:00Z',
  });

  it('选中会话已物化进列表 → refresh 后行仍在（主区不空态）；loadedCount 仍按服务端前缀计', async () => {
    boardTrueListRef.value = [session('s1')];
    singleGetRef.value = [session('s-deep')];
    const { board, activeSingleId } = makeBoard();
    await board.refresh();
    board.selectSingle('s-deep'); // 前缀外：按 id 物化并入列表
    await new Promise((r) => setTimeout(r, 0));
    expect(board.activeSingle.value?.id).toBe('s-deep');
    rpcCalls.length = 0;
    await board.refresh(); // 全量刷新重建首页前缀
    expect(board.activeSingle.value?.id).toBe('s-deep'); // 行未被挤掉
    expect(board.singles.value.map((s) => s.id)).toEqual(['s-deep', 's1']);
    expect(board.loadedSingles).toBe(1); // 翻页 offset 轴不含并回行
    expect(activeSingleId.value).toBe('s-deep');
    expect(rpcCalls.some((c) => c.method === 'singles/get')).toBe(false); // 并回旧值，不额外单点拉取
  });

  it('选中会话从未物化（列表无旧行）→ refresh 不无中生有：行缺席语义不变，由入口策略按 id 重物化', async () => {
    boardTrueListRef.value = [session('s1')];
    singleGetRef.value = [session('s-deep')];
    const { board, activeSingleId } = makeBoard();
    await board.refresh();
    activeSingleId.value = 's-deep';
    await board.refresh();
    expect(board.activeSingle.value).toBeNull();
    expect(rpcCalls.filter((c) => c.method === 'singles/get')).toHaveLength(0);
    expect(await board.enterDefault()).toBe('s-deep');
    expect(board.activeSingle.value?.id).toBe('s-deep');
  });
});
