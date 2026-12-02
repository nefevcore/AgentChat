// ============================================================
// plugin-request schema 单测（cr-553；cr-1175 批 3b 起去请求信封面；
// cr-1520 批 E 起去回执信封——回执归 plugin.request 服务帧 response）：
// payload 校验。
// ============================================================
import { describe, it, expect } from 'vitest';
import { validatePluginRequestPayload } from '../src/plugin-request.ts';

describe('插件装卸请求 payload schema（cr-553；服务帧形态）', () => {
  it('validate：install 缺 dir / uninstall 缺 name / conversationId 缺席均拒收', () => {
    expect(validatePluginRequestPayload({ action: 'install', dir: '', conversationId: 'c' })[0]).toContain('install 缺 dir');
    expect(validatePluginRequestPayload({ action: 'uninstall', conversationId: 'c' })[0]).toContain('uninstall 缺 name');
    expect(validatePluginRequestPayload({ action: 'install', dir: 'd' }).at(-1)).toContain('conversationId 缺席');
    expect(validatePluginRequestPayload('not-an-object' as unknown)).toEqual(['payload 非对象']);
    expect(validatePluginRequestPayload({ action: 'reload', dir: 'd', conversationId: 'c' })[0]).toContain('action 非法');
  });

  it('validate：合法两形态零 issues', () => {
    expect(validatePluginRequestPayload({ action: 'install', dir: 'dev-hello', conversationId: 'c' })).toEqual([]);
    expect(validatePluginRequestPayload({ action: 'uninstall', name: 'dev-hello', conversationId: 'c' })).toEqual([]);
  });
});
