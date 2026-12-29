// ============================================================
// ac-core-utils/tests/workspaces.test.ts —— 工作区登记表读写面
// + 设置层（条目内嵌 settings——单元对象 = 替换 / null = 删 / 全空不留壳）
// 数据根恒 sandbox 独立目录（红线）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  ensureWorkspace, listWorkspaces, readWorkspaceDocs, registerWorkspace, updateWorkspace, removeWorkspace,
  workspaceOf, workspacePathOf, workspaceUnitOf, workspaceSettingsOf,
} from '../src/workspaces.ts';

const ROOT = path.join('sandbox', 'test-workspaces-' + process.pid);
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('工作区登记表', () => {
  it('登记 / 路径查询 / 改名改路径 / 删除；落点 meta/workspaces.json', () => {
    const ws = registerWorkspace(ROOT, 'C:\\proj\\demo', '演示');
    expect(ws).toMatchObject({ name: '演示', path: 'C:\\proj\\demo' });
    expect(fs.existsSync(path.join(ROOT, 'meta', 'workspaces.json'))).toBe(true);
    expect(listWorkspaces(ROOT)).toEqual([ws]);
    expect(workspaceOf(ROOT, ws.id)).toEqual(ws);
    expect(workspacePathOf(ROOT, ws.id)).toBe('C:\\proj\\demo');
    expect(workspacePathOf(ROOT, 'ws-ghost')).toBeNull();
    expect(updateWorkspace(ROOT, ws.id, { name: '改名' })?.name).toBe('改名');
    expect(updateWorkspace(ROOT, 'ws-ghost', { name: 'x' })).toBeUndefined();
    expect(removeWorkspace(ROOT, ws.id)).toBe(true);
    expect(removeWorkspace(ROOT, ws.id)).toBe(false);
    expect(listWorkspaces(ROOT)).toEqual([]);
  });

  it('系统工作区登记保障（固定 id）：缺席即登记；在场即原样返回——不覆写运营者改过的 name / path，不重复登记', () => {
    const spec = { id: 'ws-reception-workspace', name: 'reception-workspace', path: path.join(ROOT, 'reception-workspace') };
    const created = ensureWorkspace(ROOT, spec);
    expect(created).toMatchObject(spec);
    expect(listWorkspaces(ROOT)).toEqual([created]);
    // 再保障 = 幂等（不重复登记）
    expect(ensureWorkspace(ROOT, spec)).toEqual(created);
    expect(listWorkspaces(ROOT)).toHaveLength(1);
    // 运营者改过 name / path → 保障不覆写（系统只保证条目在场，不夺运营者的编辑权）
    updateWorkspace(ROOT, spec.id, { name: '前台手册', path: 'D:\\elsewhere' });
    expect(ensureWorkspace(ROOT, spec)).toMatchObject({ id: spec.id, name: '前台手册', path: 'D:\\elsewhere' });
    expect(listWorkspaces(ROOT)).toHaveLength(1);
    // 与用户建区并存：随机 id 条目不受影响
    const user = registerWorkspace(ROOT, 'C:\\proj\\demo');
    expect(listWorkspaces(ROOT).map((w) => w.id).sort()).toEqual([spec.id, user.id].sort());
  });

  it('缺席 / 损坏 / 非数组 = 空登记（损坏留档 .corrupt，防空表覆写）', () => {
    expect(listWorkspaces(ROOT)).toEqual([]);
    const file = path.join(ROOT, 'meta', 'workspaces.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{oops', 'utf-8');
    expect(listWorkspaces(ROOT)).toEqual([]);
    expect(fs.existsSync(file + '.corrupt')).toBe(true);
    fs.writeFileSync(file, JSON.stringify({ workspaces: [] }), 'utf-8');
    expect(listWorkspaces(ROOT)).toEqual([]);
  });
});

describe('工作区设置层', () => {
  it('PATCH settings：对象 = 替换单元、null = 删单元、其余单元不动；全空 = 不留 settings 壳', () => {
    const ws = registerWorkspace(ROOT, 'C:\\proj\\demo');
    const w1 = updateWorkspace(ROOT, ws.id, { settings: { 'shell-tools': { defaultTimeout: 5000 }, memory: { enabled: true } } })!;
    expect(w1.settings).toEqual({ 'shell-tools': { defaultTimeout: 5000 }, memory: { enabled: true } });
    // 替换 = 单元整体写（非深并——与 Agent 单元文件同语义）
    const w2 = updateWorkspace(ROOT, ws.id, { settings: { 'shell-tools': { outputMaxLen: 100 } } })!;
    expect(w2.settings).toEqual({ 'shell-tools': { outputMaxLen: 100 }, memory: { enabled: true } });
    // null 删单元；同时改另一单元
    const w3 = updateWorkspace(ROOT, ws.id, { settings: { memory: null, 'fs-tools': { versioning: 'on' } } })!;
    expect(w3.settings).toEqual({ 'shell-tools': { outputMaxLen: 100 }, 'fs-tools': { versioning: 'on' } });
    // 非对象值 = 删单元（守卫）
    const w4 = updateWorkspace(ROOT, ws.id, { settings: { 'fs-tools': 'garbage' as unknown as null } })!;
    expect(w4.settings).toEqual({ 'shell-tools': { outputMaxLen: 100 } });
    // 全空 → 键消失
    const w5 = updateWorkspace(ROOT, ws.id, { settings: { 'shell-tools': null } })!;
    expect('settings' in w5).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(ROOT, 'meta', 'workspaces.json'), 'utf-8'))).toEqual([w5]);
    // 无 settings 的 patch 不触碰设置层
    const w6 = updateWorkspace(ROOT, ws.id, { settings: { 'shell-tools': { a: 1 } } })!;
    expect(updateWorkspace(ROOT, ws.id, { name: 'x' })?.settings).toEqual({ 'shell-tools': { a: 1 } });
    void w6;
  });

  it('读口：workspaceUnitOf / workspaceSettingsOf（未登记 / 无单元 / 无设置 = undefined）', () => {
    const ws = registerWorkspace(ROOT, 'C:\\proj\\demo');
    expect(workspaceSettingsOf(ROOT, ws.id)).toBeUndefined();
    expect(workspaceUnitOf(ROOT, ws.id, 'shell-tools')).toBeUndefined();
    updateWorkspace(ROOT, ws.id, { settings: { 'shell-tools': { defaultTimeout: 5000 } } });
    expect(workspaceSettingsOf(ROOT, ws.id)).toEqual({ 'shell-tools': { defaultTimeout: 5000 } });
    expect(workspaceUnitOf(ROOT, ws.id, 'shell-tools')).toEqual({ defaultTimeout: 5000 });
    expect(workspaceUnitOf(ROOT, ws.id, 'absent')).toBeUndefined();
    expect(workspaceSettingsOf(ROOT, 'ws-ghost')).toBeUndefined();
    expect(workspaceUnitOf(ROOT, 'ws-ghost', 'shell-tools')).toBeUndefined();
  });

  it('存量条目无 settings 字段读回照旧（兼容：旧登记表零迁移）', () => {
    const file = path.join(ROOT, 'meta', 'workspaces.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const legacy = [{ id: 'ws-legacy', name: '旧', path: 'C:\\old', createdAt: 't', updatedAt: 't' }];
    fs.writeFileSync(file, JSON.stringify(legacy), 'utf-8');
    expect(listWorkspaces(ROOT)).toEqual(legacy);
    expect(workspaceSettingsOf(ROOT, 'ws-legacy')).toBeUndefined();
    // 在存量条目上首次写设置 = 增量加字段
    expect(updateWorkspace(ROOT, 'ws-legacy', { settings: { mcp: { x: 1 } } })?.settings).toEqual({ mcp: { x: 1 } });
  });
});

describe('readWorkspaceDocs（宽松读口——判定者读面 / 壳垫片单源）', () => {
  it('条目原样：无 name / 无 path / 空 id 都保留、非对象剔除；损坏 = 空且不留档；旧位回落与正典同；包装形态不认', () => {
    const file = path.join(ROOT, 'meta', 'workspaces.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const docs = [{ id: 'ws-a' }, { id: '', name: 'x' }, { id: 'ws-c', name: 'c', path: 'C:\\p', settings: { m: { a: 1 } } }, 'junk', null, 42, ['arr']];
    fs.writeFileSync(file, JSON.stringify(docs), 'utf-8');
    expect(readWorkspaceDocs(ROOT)).toEqual([docs[0], docs[1], docs[2]]);
    // 正典 read 过滤无 name / 无 path 的条目——宽松读口不过滤，取舍归调用方
    expect(listWorkspaces(ROOT)).toEqual([docs[2]]);
    fs.writeFileSync(file, '{oops', 'utf-8');
    expect(readWorkspaceDocs(ROOT)).toEqual([]);
    expect(fs.existsSync(file + '.corrupt')).toBe(false); // 留档是写口防线（read），读口不动盘
    // meta/ 缺席 → 根级旧位回落（与正典同一兼容窗）
    fs.rmSync(path.join(ROOT, 'meta'), { recursive: true, force: true });
    fs.writeFileSync(path.join(ROOT, 'workspaces.json'), JSON.stringify([{ id: 'ws-old', path: 'C:\\old' }]), 'utf-8');
    expect(readWorkspaceDocs(ROOT)).toEqual([{ id: 'ws-old', path: 'C:\\old' }]);
    // {workspaces:[...]} 包装形态不认（正典只认顶层数组）
    fs.writeFileSync(path.join(ROOT, 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'w' }] }), 'utf-8');
    expect(readWorkspaceDocs(ROOT)).toEqual([]);
  });
});
