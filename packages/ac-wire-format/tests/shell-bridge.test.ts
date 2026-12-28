// ============================================================
// ac-wire-format/tests/shell-bridge.test.ts —— 移动壳桥契约纯逻辑（cr-2146）
//   · 信封编码/解析宽容外部输入；
//   · 版本协商交集最大；
//   · native 事件白名单。
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  SHELL_BRIDGE_VERSION,
  encodeShellCall,
  parseShellEnvelope,
  negotiateShellVersion,
  isShellNativeEvent,
} from '../src/shell-bridge.ts';

describe('shell-bridge 契约纯逻辑', () => {
  it('encodeShellCall 产出统一信封（v/id/type/data）', () => {
    const raw = encodeShellCall('shell/notify', { title: '甲', body: '乙', tag: 't' }, 'web-1');
    const env = parseShellEnvelope(raw);
    expect(env).toEqual({
      v: SHELL_BRIDGE_VERSION,
      id: 'web-1',
      type: 'shell/notify',
      data: { title: '甲', body: '乙', tag: 't' },
    });
  });

  it('parseShellEnvelope 容忍非法输入', () => {
    expect(parseShellEnvelope('not json')).toBeNull();
    expect(parseShellEnvelope(null)).toBeNull();
    expect(parseShellEnvelope('{}')).toBeNull();
    expect(parseShellEnvelope({ type: 'x' })).toEqual({ v: 0, id: undefined, type: 'x', data: undefined });
  });

  it('版本协商取交集最大', () => {
    expect(negotiateShellVersion([1])).toBe(1);
    expect(negotiateShellVersion([0, 1, 2])).toBe(1);
    expect(negotiateShellVersion([2, 3])).toBeNull();
    expect(negotiateShellVersion([])).toBeNull();
  });

  it('native 事件白名单', () => {
    expect(isShellNativeEvent('ready')).toBe(true);
    expect(isShellNativeEvent('link-state')).toBe(true);
    expect(isShellNativeEvent('notify')).toBe(true);
    expect(isShellNativeEvent('evil')).toBe(false);
    expect(isShellNativeEvent(1)).toBe(false);
  });
});
