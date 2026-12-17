// ============================================================
// ac-ledger/tests/user-workspace.test.ts —— 会话 → 工作区纯读面（cr-1803）
// conversationWorkspaceOf / conversationWorkspaceUnitOf：meta/sessions/<uuid>.json
// 的 workspaceId → meta/workspaces.json 条目 / 条目 settings.<unit>。
// 未挂载 / 未登记 / 非法路径组件 = undefined（设置链上 = 该层空）。
// 数据根恒 sandbox。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { conversationWorkspaceOf, conversationWorkspaceUnitOf } from '../src/user.ts';
import { registerWorkspace, updateWorkspace } from 'ac-core-utils';

const ROOT = path.join('sandbox', 'test-ledger-user-ws-' + process.pid);
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

function seed(conv: string, workspaceId: string | null): void {
  fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', conv + '.json'),
    JSON.stringify({ id: conv, ...(workspaceId !== null ? { workspaceId } : {}) }), 'utf-8');
}

describe('会话 → 工作区纯读面（cr-1803）', () => {
  it('挂载会话 → 登记条目 / 设置单元；未挂载 / 未登记 / 无单元 = undefined', () => {
    const ws = registerWorkspace(ROOT, 'C:\\proj\\demo');
    updateWorkspace(ROOT, ws.id, { settings: { 'shell-tools': { defaultTimeout: 5000 } } });
    seed('conv-a', ws.id);
    seed('conv-none', null);
    seed('conv-ghost', 'ws-ghost');
    expect(conversationWorkspaceOf(ROOT, 'conv-a')?.id).toBe(ws.id);
    expect(conversationWorkspaceUnitOf(ROOT, 'conv-a', 'shell-tools')).toEqual({ defaultTimeout: 5000 });
    expect(conversationWorkspaceUnitOf(ROOT, 'conv-a', 'absent')).toBeUndefined();
    expect(conversationWorkspaceOf(ROOT, 'conv-none')).toBeUndefined();
    expect(conversationWorkspaceOf(ROOT, 'conv-ghost')).toBeUndefined();
    expect(conversationWorkspaceUnitOf(ROOT, 'conv-ghost', 'shell-tools')).toBeUndefined();
    // 无会话元数据 / 损坏 / 非法路径组件
    expect(conversationWorkspaceOf(ROOT, 'conv-missing')).toBeUndefined();
    expect(conversationWorkspaceOf(ROOT, '../escape')).toBeUndefined();
    fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', 'conv-bad.json'), '{oops', 'utf-8');
    expect(conversationWorkspaceOf(ROOT, 'conv-bad')).toBeUndefined();
    // workspaceId 空串 = 未挂载
    fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', 'conv-empty.json'), JSON.stringify({ workspaceId: '' }), 'utf-8');
    expect(conversationWorkspaceOf(ROOT, 'conv-empty')).toBeUndefined();
  });

  it('无设置的登记条目：条目命中、单元 undefined（链上层空）', () => {
    const ws = registerWorkspace(ROOT, 'C:\\proj\\demo');
    seed('conv-a', ws.id);
    expect(conversationWorkspaceOf(ROOT, 'conv-a')?.settings).toBeUndefined();
    expect(conversationWorkspaceUnitOf(ROOT, 'conv-a', 'shell-tools')).toBeUndefined();
  });
});
