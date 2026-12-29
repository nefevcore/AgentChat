// ============================================================
// ac-client-ui-layout/tests/face.test.ts —— 端「面」判定单源（cr-2201）
// 优先级：?face= > localStorage 覆盖 > 壳桥在场 > desktop；覆盖读写与
// mobileFace 派生。node 环境（伪 window 注入，零 DOM）。
// ============================================================
import { describe, it, expect } from 'vitest';
import { detectFace, persistFaceOverride, faceRef, mobileFace, FACE_STORAGE_KEY } from '../client/face.ts';

function fakeLs(init: Record<string, string> = {}): Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & { dump: () => Record<string, string> } {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    dump: () => Object.fromEntries(m),
  };
}

describe('detectFace · 判定优先级', () => {
  it('?face= 显式覆盖最高（压过 localStorage 与壳桥）', () => {
    expect(detectFace({ location: { search: '?face=mobile' } })).toBe('mobile');
    expect(detectFace({ location: { search: '?x=1&face=desktop' }, localStorage: fakeLs({ [FACE_STORAGE_KEY]: 'mobile' }), AgentChatShell: { post() {} } })).toBe('desktop');
    expect(detectFace({ location: { search: '?face=bogus' } })).toBe('desktop');
  });

  it('localStorage 覆盖次之（「更多」面开关写入）；非法值视为无覆盖', () => {
    expect(detectFace({ location: { search: '' }, localStorage: fakeLs({ [FACE_STORAGE_KEY]: 'mobile' }) })).toBe('mobile');
    expect(detectFace({ location: { search: '' }, localStorage: fakeLs({ [FACE_STORAGE_KEY]: 'desktop' }), AgentChatShell: { post() {} } })).toBe('desktop');
    expect(detectFace({ location: { search: '' }, localStorage: fakeLs({ [FACE_STORAGE_KEY]: 'tablet' }), AgentChatShell: { post() {} } })).toBe('mobile');
  });

  it('壳桥在场（window.AgentChatShell.post）= mobile；缺席 = desktop；读 localStorage 抛错不致崩', () => {
    expect(detectFace({ location: { search: '' }, AgentChatShell: { post() {} } })).toBe('mobile');
    expect(detectFace({ location: { search: '' }, AgentChatShell: {} })).toBe('desktop');
    expect(detectFace({ location: { search: '' } })).toBe('desktop');
    expect(detectFace({} as never)).toBe('desktop'); // 单测最小 window 桩（无 location）不抛
    const throwing = { getItem: (): string | null => { throw new Error('denied'); }, setItem: () => {}, removeItem: () => {} };
    expect(detectFace({ location: { search: '' }, localStorage: throwing, AgentChatShell: { post() {} } })).toBe('mobile');
  });
});

describe('面覆盖读写 + 派生', () => {
  it('persistFaceOverride 写 / 清；读回经 detectFace 生效', () => {
    const ls = fakeLs();
    persistFaceOverride(ls, 'desktop');
    expect(ls.dump()).toEqual({ [FACE_STORAGE_KEY]: 'desktop' });
    expect(detectFace({ location: { search: '' }, localStorage: ls, AgentChatShell: { post() {} } })).toBe('desktop');
    persistFaceOverride(ls, null);
    expect(ls.dump()).toEqual({});
    expect(detectFace({ location: { search: '' }, localStorage: ls, AgentChatShell: { post() {} } })).toBe('mobile');
    expect(() => persistFaceOverride(undefined, 'mobile')).not.toThrow();
  });

  it('mobileFace 跟随 faceRef（行内面感知入口）', () => {
    const prev = faceRef.value;
    faceRef.value = 'mobile';
    expect(mobileFace.value).toBe(true);
    faceRef.value = 'desktop';
    expect(mobileFace.value).toBe(false);
    faceRef.value = prev;
  });
});
