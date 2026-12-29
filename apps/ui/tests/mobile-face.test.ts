// @vitest-environment jsdom
// ============================================================
// mobile-face.test.ts —— 移动端「面」：按面裁行 + 面判定 + boot 级不请求被裁行包（cr-2195）
// ============================================================
import { describe, it, expect } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { Wire } from 'ac-webui-core';
import { applyFace, detectFace, MOBILE_FACE_ROWS } from '../client/mobile-face.ts';
import { bootUiClientV3 } from '../client/boot-v3.ts';

function wireOf(rows: Wire['rows']): Wire {
  return { rev: 'test', rows, seeds: {}, warnings: [] };
}

function row(id: string, over: Partial<Wire['rows'][number]> = {}): Wire['rows'][number] {
  return { id, version: '1.0.0', entry: '/ui-asset/' + id + '/r1/index.js', seats: [], isolated: false, ...over };
}

function plainBundle(name: string): string {
  return 'globalThis.__ModuleLoader__.load({ id: ' + JSON.stringify(name)
    + ', factory: () => ({ default: { name: ' + JSON.stringify(name) + ', apply() {} } }) });';
}

describe('mobile-face · 按面裁行', () => {
  it('desktop = 恒等（同一 wire 引用，零裁剪）', () => {
    const wire = wireOf([row('ac-client-ui-plugin-registry'), row('ac-client-ui-tool')]);
    expect(applyFace(wire, 'desktop')).toEqual({ wire, dropped: [] });
    expect(applyFace(wire, 'desktop').wire).toBe(wire);
  });

  it('mobile：允许表外裁掉、表内保留，wire 其余字段（rev / seeds / warnings）原样', () => {
    const wire = wireOf([row('ac-client-ui-plugin-registry'), row('ac-client-ui-tool'), row('ac-client-ui-llm-pool'), row('ac-client-ui-shell')]);
    const sel = applyFace(wire, 'mobile');
    expect(sel.wire.rows.map((r) => r.id)).toEqual(['ac-client-ui-tool']);
    expect(sel.dropped).toEqual(['ac-client-ui-plugin-registry', 'ac-client-ui-llm-pool', 'ac-client-ui-shell']);
    expect(sel.wire.rev).toBe('test');
    expect(sel.wire.seeds).toBe(wire.seeds);
    expect(wire.rows.length).toBe(4); // 入参不变异
  });

  it('inject 闭包：依赖被裁的行一并裁；依赖在表内的保留；点名缺席不算', () => {
    const wire = wireOf([
      row('ac-client-ui-tickets'),
      row('ac-client-ui-onboarding', { inject: ['ac-client-ui-tickets'] }), // 表外 + 依赖被裁
      row('ac-client-ui-group', { inject: ['ac-client-ui-agents'] }),       // 两行都在表内
      row('ac-client-ui-agents'),
      row('ac-client-ui-subagent', { inject: ['ghost-row'] }),              // 点名缺席不连带
    ]);
    const sel = applyFace(wire, 'mobile');
    expect(sel.dropped).toEqual(['ac-client-ui-tickets', 'ac-client-ui-onboarding']);
    expect(sel.wire.rows.map((r) => r.id)).toEqual(['ac-client-ui-group', 'ac-client-ui-agents', 'ac-client-ui-subagent']);
  });

  it('允许表与目录一致：进 14 + 降级 7 = 21 行（fs/shell/run-code/browser 纯工具卡行不进——退回通用卡）', () => {
    expect(MOBILE_FACE_ROWS.size).toBe(21);
    for (const id of ['ac-client-ui-fs', 'ac-client-ui-shell', 'ac-client-ui-run-code', 'ac-client-ui-browser']) expect(MOBILE_FACE_ROWS.has(id)).toBe(false);
    expect(MOBILE_FACE_ROWS.has('ac-client-theme-midnight')).toBe(true);
    expect(MOBILE_FACE_ROWS.has('ac-client-ui-conversation')).toBe(true);
  });
});

describe('mobile-face · 面判定', () => {
  it('?face= 显式覆盖 > 壳桥在场 > desktop', () => {
    expect(detectFace({ location: { search: '?face=mobile' } })).toBe('mobile');
    expect(detectFace({ location: { search: '?x=1&face=desktop' }, AgentChatShell: { post() {} } })).toBe('desktop');
    expect(detectFace({ location: { search: '' }, AgentChatShell: { post() {} } })).toBe('mobile');
    expect(detectFace({ location: { search: '' }, AgentChatShell: {} })).toBe('desktop');
    expect(detectFace({ location: { search: '?face=bogus' } })).toBe('desktop');
    // localStorage 覆盖（「更多」面开关写入）压过壳桥（cr-2201）
    expect(detectFace({ location: { search: '' }, localStorage: { getItem: () => 'desktop', setItem: () => {}, removeItem: () => {} }, AgentChatShell: { post() {} } })).toBe('desktop');
  });
});

describe('mobile-face · boot 级', () => {
  it('mobile 面下被裁行的 bundle 不会被请求，表内行照常物化；结果 wire 已是裁后行集', async () => {
    setActivePinia(createPinia());
    const requested: string[] = [];
    const result = await bootUiClientV3({
      face: 'mobile',
      fetchWire: async () => wireOf([row('ac-client-ui-plugin-registry'), row('ac-client-ui-tool'), row('ac-client-ui-settings')]),
      loadScript: async (url: string) => { requested.push(url); (0, eval)(plainBundle(url.includes('settings') ? 'ac-client-ui-settings' : 'ac-client-ui-tool')); },
    });
    expect(requested.some((u) => u.includes('plugin-registry'))).toBe(false);
    expect(requested.length).toBe(2);
    expect(result.wire.rows.map((r) => r.id)).toEqual(['ac-client-ui-tool', 'ac-client-ui-settings']);
    expect(result.channel.get('ac-client-ui-tool')).toBe('ok');
    expect(result.channel.has('ac-client-ui-plugin-registry')).toBe(false);
  });

  it('缺省面（jsdom 无壳桥）= desktop：全部行照常请求', async () => {
    setActivePinia(createPinia());
    const requested: string[] = [];
    await bootUiClientV3({
      fetchWire: async () => wireOf([row('ac-client-ui-plugin-registry')]),
      loadScript: async (url: string) => { requested.push(url); (0, eval)(plainBundle('ac-client-ui-plugin-registry')); },
    });
    expect(requested.length).toBe(1);
  });
});
