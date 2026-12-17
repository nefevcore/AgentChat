// ============================================================
// 宿主 workspace 薄面行单测（cr-1803）：服务键 'workspace' 与壳 WorkspaceShim
// 同形——设置读取器经 ctx.workspace 取工作区层（此前宿主树无此面 → 宿主
// 消费点看不到 W 层 = 归因错层，cr-1586 同款坑）。数据根恒 sandbox。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Context } from '@agentchat/cordis';
import { makeWorkspaceHostRow, WorkspaceHostService } from '../src/index.ts';
import { registerWorkspace, updateWorkspace } from 'ac-core-utils';
import { settingLayers } from 'ac-agents-core';

const ROOT = path.join('sandbox', 'test-host-workspace-' + process.pid);
beforeEach(() => { fs.rmSync(ROOT, { recursive: true, force: true }); fs.mkdirSync(ROOT, { recursive: true }); });
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

async function boot() {
  const ctx = new Context();
  const fiber = ctx.plugin(makeWorkspaceHostRow({ dataRoot: ROOT }));
  await fiber;
  return {
    ctx,
    workspace: (ctx as unknown as { workspace: WorkspaceHostService }).workspace,
    async dispose() { await fiber.dispose(); },
  };
}

function seed(conv: string, workspaceId: string): void {
  fs.mkdirSync(path.join(ROOT, 'meta', 'sessions'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'meta', 'sessions', conv + '.json'), JSON.stringify({ id: conv, workspaceId }), 'utf-8');
}

describe('宿主 workspace 薄面（cr-1803）', () => {
  it('conversationSettings / conversationUnit / unit：盘上登记 → 读面；未挂载 = undefined', async () => {
    const h = await boot();
    try {
      const ws = registerWorkspace(ROOT, 'C:\\proj\\demo');
      updateWorkspace(ROOT, ws.id, { settings: { 'shell-tools': { defaultTimeout: 5000 } } });
      seed('conv-a', ws.id);
      seed('conv-none', 'ws-ghost');
      expect(h.workspace.conversationSettings('conv-a')).toEqual({ 'shell-tools': { defaultTimeout: 5000 } });
      expect(h.workspace.conversationUnit('conv-a', 'shell-tools')).toEqual({ defaultTimeout: 5000 });
      expect(h.workspace.unit(ws.id, 'shell-tools')).toEqual({ defaultTimeout: 5000 });
      expect(h.workspace.conversationSettings('conv-none')).toBeUndefined();
      expect(h.workspace.conversationSettings('../escape')).toBeUndefined();
      expect(h.workspace.unit('ws-ghost', 'shell-tools')).toBeUndefined();
    } finally {
      await h.dispose();
    }
  });

  it('读取器联调：settingLayers 经 ctx.get(\'workspace\') 取到的就是本行——宿主进程里 W 层读面 / chain 序 / unit 合成正确', async () => {
    const h = await boot();
    try {
      const ws = registerWorkspace(ROOT, 'C:\\proj\\demo');
      updateWorkspace(ROOT, ws.id, { settings: { 'shell-tools': { defaultTimeout: 5000, outputMaxLen: 100 } } });
      seed('conv-a', ws.id);
      const r = settingLayers(h.ctx, { agentId: 'alpha', conversationId: 'conv-a' });
      expect(r.workspaceUnit('shell-tools')).toEqual({ defaultTimeout: 5000, outputMaxLen: 100 });
      expect(r.chain('shell-tools', 'defaultTimeout')).toEqual([
        { layer: '工作区设置（conv-a 挂载工作区 settings.shell-tools.defaultTimeout）', value: 5000 },
        { layer: 'Agent 设置（agents/alpha/shell-tools.json）', value: undefined },
        { layer: '全局 config（config.json settings.shell-tools.defaultTimeout）', value: undefined },
      ]);
      expect(r.unit('shell-tools')).toEqual({ defaultTimeout: 5000, outputMaxLen: 100 });
      // 未挂载会话：W 层空，链不断
      expect(settingLayers(h.ctx, { conversationId: 'conv-none' }).workspaceUnit('shell-tools')).toBeUndefined();
    } finally {
      await h.dispose();
    }
  });
});

