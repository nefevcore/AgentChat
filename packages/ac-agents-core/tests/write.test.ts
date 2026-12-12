// ============================================================
// ac-agents-core 身份写面词汇测试（cr-542）
// ============================================================
import { describe, it, expect } from 'vitest';
import {
  applyConfigPatch,
  changedConfigKeysOf,
  configFromPatch,
  sanitizeAgentInput,
  type AgentConfig,
} from '../src/index.ts';

describe('sanitizeAgentInput', () => {
  it('create：id 按 name 派生 slug，撞名追加序号', () => {
    const patch = sanitizeAgentInput({ name: 'Write Face' }, undefined, {
      idTaken: (id) => id === 'write-face',
    });
    expect(patch.id).toBe('write-face-2');
  });

  it('create：非 ASCII 名回退时基 id（slug 不可得）', () => {
    const patch = sanitizeAgentInput({ name: '风栗' });
    expect(String(patch.id)).toMatch(/^agent-/);
  });

  it('model 引用归一：name@model 拆两字段（provider 显式被引用左段覆盖）', () => {
    const patch = sanitizeAgentInput({ id: 'a', provider: 'openai', model: 'mock@deepseek-chat' });
    expect(patch).toMatchObject({ model: 'deepseek-chat', provider: 'mock' });
  });

  it('model 清除词形 = null 标记；缺 model 不物化默认连接（键缺席）', () => {
    expect(sanitizeAgentInput({ id: 'a', model: '' })).toMatchObject({ model: null });
    expect('model' in sanitizeAgentInput({ id: 'a', name: 'x' })).toBe(false);
  });

  it('白名单 fail-closed：未知键拒绝；tags 非字符串数组拒绝', () => {
    expect(() => sanitizeAgentInput({ id: 'a', apiKey: 'x' })).toThrow(/白名单/);
    expect(() => sanitizeAgentInput({ id: 'a', tags: [1] })).toThrow(/tags/);
  });

  it('cr-1175 D6 端点保留字：create 拒 host/user/@ 前缀', () => {
    expect(() => sanitizeAgentInput({ id: 'host', name: 'H' })).toThrow(/端点保留字/);
    expect(() => sanitizeAgentInput({ id: 'user', name: 'U' })).toThrow(/端点保留字/);
    expect(() => sanitizeAgentInput({ id: '@group', name: 'G' })).toThrow(/端点保留字/);
    // update 语义（current 在场）不受影响——存量域不改判
    const patch = sanitizeAgentInput({ name: '改名' }, { id: 'host', name: 'H' } as AgentConfig);
    expect(patch.name).toBe('改名');
  });

  it('create 词法闸：id 禁 ~（对键桶会话键词形——主线 M19 承重墙）', () => {
    expect(() => sanitizeAgentInput({ id: 'a~b' })).toThrow(/禁 ~/);
    // update 不改判（id 由现值固定）
    expect(() => sanitizeAgentInput({ name: 'x' }, { id: 'a~b' })).not.toThrow();
  });

  it('update 语义：id 由现值固定，补丁不含未提及键', () => {
    const current: AgentConfig = { id: 'real', name: '原名' };
    const patch = sanitizeAgentInput({ id: 'ignored', description: '新简介' }, current);
    expect(patch).toEqual({ id: 'real', description: '新简介' });
  });
  it('cr-1727 主键闸：create 的显式 id 已被占用即拒绝（不覆盖既有身份）；未占用照常，派生 id 仍避让', () => {
    const idTaken = (id: string) => id === 'taken' || id === 'dup';
    expect(() => sanitizeAgentInput({ id: 'taken', name: '甲' }, undefined, { idTaken })).toThrow(/"taken" 已存在/);
    expect(sanitizeAgentInput({ id: 'fresh', name: '甲' }, undefined, { idTaken }).id).toBe('fresh');
    expect(sanitizeAgentInput({ name: 'dup' }, undefined, { idTaken }).id).toBe('dup-2');
  });

  it('cr-1727 create 须有 id 或 name（两者皆无不再落随机 id）；空白名 = 未命名（缺键）', () => {
    expect(() => sanitizeAgentInput({})).toThrow(/create 须携带 id 或 name/);
    expect(() => sanitizeAgentInput({ name: '   ' })).toThrow(/create 须携带 id 或 name/);
    expect('name' in sanitizeAgentInput({ id: 'a', name: '  ' })).toBe(false);
    expect(sanitizeAgentInput({ id: 'a' })).toEqual({ id: 'a' });
    expect(() => sanitizeAgentInput({ id: 'a', name: 123 })).toThrow(/name 须为字符串/);
  });

  it('cr-1727 名称唯一性闸：create 重名拒绝并指出持有者（首尾空白不计）；update 仅改名时判、排除自身、virtual 不判', () => {
    // 注册表视图：非 virtual 的 b 持有「甲」；c 是与 b 重名的存量身份
    const nameHolder = (name: string, exceptId?: string) => (exceptId !== 'b' && name === '甲' ? 'b' : undefined);
    expect(() => sanitizeAgentInput({ id: 'x', name: ' 甲 ' }, undefined, { nameHolder })).toThrow(/名称「甲」已被 Agent「b」使用/);
    expect(sanitizeAgentInput({ id: 'x', name: '乙' }, undefined, { nameHolder }).name).toBe('乙');
    // update：改成他人名拒绝
    expect(() => sanitizeAgentInput({ name: '甲' }, { id: 'a', name: '原名' }, { nameHolder })).toThrow(/已被 Agent「b」使用/);
    // update：名称未变不判——存量重名身份（c）提交同名放行（判了就会撞 b）
    expect(sanitizeAgentInput({ name: '甲' }, { id: 'c', name: '甲' }, { nameHolder }).name).toBe('甲');
    // update：virtual 身份（user 档案）不参与
    expect(sanitizeAgentInput({ name: '甲' }, { id: 'user', name: '旧', virtual: true }, { nameHolder }).name).toBe('甲');
  });

});

describe('applyConfigPatch / changedConfigKeysOf', () => {
  const current: AgentConfig = { id: 'a', model: 'm', settings: { timer: { x: 1, y: 2 } } };

  it('null 删键（键存在性有语义——deepMerge 删不掉的出口）', () => {
    const next = applyConfigPatch(current, { model: null });
    expect('model' in next).toBe(false);
  });

  it('嵌套对象深合并（未提及字段不动）', () => {
    const next = applyConfigPatch(current, { settings: { timer: { x: 9 } } });
    expect(next.settings).toEqual({ timer: { x: 9, y: 2 } });
  });

  it('变更键 = 并集比较（删除也报；id 恒不报）', () => {
    const next = applyConfigPatch(current, { model: null, name: 'new' });
    expect(changedConfigKeysOf(
      next as unknown as Record<string, unknown>,
      current as unknown as Record<string, unknown>,
    ).sort()).toEqual(['model', 'name']);
  });

  it('零变更 = 空表（写面不落盘的判据）', () => {
    expect(changedConfigKeysOf(
      current as unknown as Record<string, unknown>,
      current as unknown as Record<string, unknown>,
    )).toEqual([]);
  });

  it('configFromPatch：create 合成丢弃 null 标记', () => {
    const config = configFromPatch({ id: 'x', model: null, provider: 'p' });
    expect(config).toEqual({ id: 'x', provider: 'p' });
  });
});
