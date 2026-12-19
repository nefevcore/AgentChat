// ============================================================
// ac-client-ui-llm-pool/tests/pool-model-window.test.ts —— 模型上下文
// 窗口元数据（cr-1881，cr-1876 后续）：归一保留 contextWindow / 读取归并
// （既有元数据保留、端点窗口补缺、手配不覆盖）/ 徽章格式化 / probe 回包；
// 表单 DOM：窗口徽章内联编辑 + 保存不丢窗口（此前保存池表单会抹掉手配窗口）
// ============================================================
// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { createApp, h, nextTick } from 'vue';
import { fetchPoolModels, formatContextWindow, mergeDiscoveredModels, poolModelEntries, poolModelHasMeta, probeLlmModels } from '../client/poolApi.ts';
import PoolEntryForm from '../client/PoolEntryForm.vue';

vi.mock('ac-client-ui-settings/client/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('ac-client-ui-settings/client/api')>();
  return { ...actual, defaultRpc: { call: async () => { throw new Error('no rpc in test'); } } };
});

describe('poolModelEntries / poolModelHasMeta（contextWindow 归一保留）', () => {
  it('正整数才收（小数 / 负数 / 0 / 数字串一律视为未声明）；裸名与对象双形态同前', () => {
    expect(poolModelEntries(['a', { model: 'b', contextWindow: 200000 }, { model: 'c', contextWindow: 1.5 }, { model: 'd', contextWindow: -1 }, { model: 'e', contextWindow: '1000' }, { model: 'f', contextWindow: 0 }])).toEqual([
      { model: 'a' }, { model: 'b', contextWindow: 200000 }, { model: 'c' }, { model: 'd' }, { model: 'e' }, { model: 'f' },
    ]);
    expect(poolModelHasMeta({ model: 'x' })).toBe(false);
    expect(poolModelHasMeta({ model: 'x', contextWindow: 1 })).toBe(true);
    expect(poolModelHasMeta({ model: 'x', hidden: true })).toBe(true);
  });
});

describe('mergeDiscoveredModels（读取模型的归一点）', () => {
  const FOUND = {
    models: ['fill-bare', 'fill-obj', 'gone', 'keep', 'new-plain', 'new-w'],
    modelMeta: { 'fill-bare': { contextWindow: 32768 }, 'fill-obj': { contextWindow: 65536 }, keep: { contextWindow: 999999 }, 'new-w': { contextWindow: 128000 } },
  };
  const EXISTING = ['fill-bare', { model: 'fill-obj', vision: true }, { model: 'keep', contextWindow: 200000 }, { model: 'retired' }, { model: 'hand', manual: true }, 'plain'];

  it('注册路径（keepExisting）：既有清单整表保留——标志原样、未声明窗口补缺、手配不被端点覆盖、端点未暴露原样；新名字带窗口落对象、不带落裸名', () => {
    expect(mergeDiscoveredModels(EXISTING, FOUND, true)).toEqual([
      { model: 'fill-bare', contextWindow: 32768 },
      { model: 'fill-obj', vision: true, contextWindow: 65536 },
      { model: 'keep', contextWindow: 200000 },
      'retired', // 已下架但整表保留（无元数据 → 裸名）
      { model: 'hand', manual: true },
      'plain',
      'gone',
      'new-plain',
      { model: 'new-w', contextWindow: 128000 },
    ]);
  });

  it('草稿路径（端点为准）：下架模型移出、手工条目保留；无元数据落裸名', () => {
    expect(mergeDiscoveredModels(EXISTING, FOUND, false)).toEqual([
      { model: 'hand', manual: true },
      { model: 'fill-bare', contextWindow: 32768 },
      { model: 'fill-obj', vision: true, contextWindow: 65536 },
      'gone',
      { model: 'keep', contextWindow: 200000 },
      'new-plain',
      { model: 'new-w', contextWindow: 128000 },
    ]);
    expect(mergeDiscoveredModels(undefined, { models: ['a'], modelMeta: {} }, false)).toEqual(['a']);
  });
});

describe('formatContextWindow（徽章文案）', () => {
  it('≥1M 取 M（≥10 取整，否则一位小数）、≥1K 取 K、其余原数', () => {
    expect(formatContextWindow(1_048_576)).toBe('1M');
    expect(formatContextWindow(1_500_000)).toBe('1.5M');
    expect(formatContextWindow(2_000_000)).toBe('2M');
    expect(formatContextWindow(131_072)).toBe('131K');
    expect(formatContextWindow(4_096)).toBe('4.1K');
    expect(formatContextWindow(512)).toBe('512');
  });
});

describe('发现 RPC 回包（PoolDiscovery）', () => {
  it('probeLlmModels：连接参数透传（protocol 非 openai-compat 才带；auth_header / 非空 headers）；回包 modelMeta 缺省 {}', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const rpc = { call: async <T>(method: string, params?: Record<string, unknown>) => { calls.push({ method, params: params ?? {} }); return { models: ['a'] } as T; } };
    expect(await probeLlmModels({ baseUrl: 'https://x/v1', apiKey: 'k' }, rpc)).toEqual({ models: ['a'], modelMeta: {} });
    expect(calls[0]).toEqual({ method: 'llm/probe-models', params: { base_url: 'https://x/v1', api_key: 'k' } });
    await probeLlmModels({ baseUrl: 'https://y', apiKey: 'k', protocol: 'gemini', authHeader: 'api-key', headers: { 'x-a': '1' } }, rpc);
    expect(calls[1]!.params).toEqual({ base_url: 'https://y', api_key: 'k', protocol: 'gemini', auth_header: 'api-key', headers: { 'x-a': '1' } });
  });

  it('fetchPoolModels：回包 modelMeta 透传；缺席 {}', async () => {
    const rpc = { call: async <T>(_method: string, _params?: Record<string, unknown>) => ({ models: ['a', 'b'], modelMeta: { a: { contextWindow: 1000 } } }) as T };
    expect(await fetchPoolModels('p', false, rpc)).toEqual({ models: ['a', 'b'], modelMeta: { a: { contextWindow: 1000 } } });
  });
});

describe('PoolEntryForm 窗口徽章内联编辑 + 保存保留窗口（DOM）', () => {
  const POOLS = { p: { base_url: 'https://p.example/v1', defaultModel: 'm-2', models: [
    { model: 'm-1', contextWindow: 200000 }, 'm-2', { model: 'm-3', vision: true, contextWindow: 128000 }, { model: 'm-4', manual: true },
  ] } };
  const mounted: Array<() => void> = [];
  afterEach(() => { for (const off of mounted.splice(0)) off(); });

  async function tick(n = 4) { for (let i = 0; i < n; i++) await nextTick(); }
  function mountForm(editingName: string | null, pools: Record<string, unknown> = POOLS) {
    const emitted: Array<{ name: string; entry: Record<string, any> }> = [];
    const root = document.createElement('div');
    document.body.appendChild(root);
    const app = createApp({ render: () => h(PoolEntryForm as never, { pools, editingName, onSave: (name: string, entry: Record<string, any>) => { emitted.push({ name, entry }); } }) });
    app.mount(root);
    mounted.push(() => { app.unmount(); root.remove(); });
    return { root, emitted };
  }
  const rows = (root: HTMLElement) => Array.from(root.querySelectorAll<HTMLElement>('.pool-model-row'));
  const windowBadge = (row: HTMLElement) => Array.from(row.querySelectorAll<HTMLButtonElement>('button.pool-model-badge'))[0]!;
  const windowInput = (root: HTMLElement) => root.querySelector<HTMLInputElement>('input.pool-model-window-input');
  async function typeInto(input: HTMLInputElement, value: string, key: string) {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }));
    await tick();
  }

  it('编辑态挂载：窗口徽章显示格式化值（title 带精确数），未声明显示 —', async () => {
    const { root } = mountForm('p');
    await tick();
    const rs = rows(root);
    expect(rs.map((r) => r.querySelector('.pool-model-name')!.textContent!.trim())).toEqual(['m-4', 'm-3', 'm-2', 'm-1']);
    expect(rs.map((r) => windowBadge(r).textContent!.trim())).toEqual(['窗口 —', '窗口 128K', '窗口 —', '窗口 200K']);
    expect(windowBadge(rs[1]!).classList.contains('on')).toBe(true);
    expect(windowBadge(rs[1]!).title).toContain('128000 token');
    expect(windowBadge(rs[2]!).title).toContain('256K');
  });

  it('点击徽章进入内联输入：填 65536 回车落键（显示 66K）；清空回车移除键；ESC 退出不改；保存 emit 的 models 保留窗口与标志、隐藏切换不丢窗口', async () => {
    const { root, emitted } = mountForm('p');
    await tick();
    const rs = rows(root);
    windowBadge(rs[2]!).click(); // m-2：未声明
    await tick();
    let input = windowInput(root)!;
    expect(input.value).toBe('');
    await typeInto(input, '65536', 'Enter');
    expect(windowInput(root)).toBeNull();
    expect(windowBadge(rs[2]!).textContent!.trim()).toBe('窗口 66K');

    windowBadge(rs[3]!).click(); // m-1：手配 200K
    await tick();
    input = windowInput(root)!;
    expect(input.value).toBe('200000');
    await typeInto(input, '', 'Enter');
    expect(windowBadge(rs[3]!).textContent!.trim()).toBe('窗口 —');

    windowBadge(rs[1]!).click(); // m-3：ESC 退出
    await tick();
    await typeInto(windowInput(root)!, '999', 'Escape');
    expect(windowInput(root)).toBeNull();
    expect(windowBadge(rs[1]!).textContent!.trim()).toBe('窗口 128K');

    windowBadge(rs[0]!).click(); // m-4：非法文本不改
    await tick();
    await typeInto(windowInput(root)!, '12k', 'Enter');
    expect(windowBadge(rs[0]!).textContent!.trim()).toBe('窗口 —');

    Array.from(rs[1]!.querySelectorAll<HTMLButtonElement>('button.pool-model-badge'))[2]!.click(); // m-3 隐藏切换
    await tick();
    const save = Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === '保存')!;
    save.click();
    await tick();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]!.entry.models).toEqual([
      'm-1', // 窗口已清空且无其它标志 → 裸名
      { model: 'm-2', contextWindow: 65536 },
      { model: 'm-3', vision: true, contextWindow: 128000, hidden: true },
      { model: 'm-4', manual: true },
    ]);
  });

  it('无元数据的条目保存落裸名（poolModelHasMeta 分界）', async () => {
    const { root, emitted } = mountForm('q', { q: { base_url: 'https://q.example/v1', defaultModel: 'b', models: [{ model: 'a' }, 'b'] } });
    await tick();
    Array.from(root.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === '保存')!.click();
    await tick();
    expect(emitted[0]!.entry.models).toEqual(['a', 'b']);
  });
});
