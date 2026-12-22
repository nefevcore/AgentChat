// ============================================================
// 保留字表一致性（M23 P1b 恢复，cr-1928）：boot 全树对照实际注册面——
// 出厂行新增 / 改名工具未同步 BUILTIN_TOOL_NAMES = 本测试红灯。
// 原测试住 ac-plugin-registry（随包退役 cr-696 删除后无替代）；现住能 boot
// 整棵壳树的位置（apps/shell/tests——bootShell 同口径）。
// 方向：注册面 ⊆ 表（出厂行注册名必在表）；表 ⊇ 注册面不成立是合法的
//（平台相关 bash/pwsh 双占、需宿主在线的 host-face 代理、需配置的 adt_*）。
// 数据根纪律：恒 sandbox/ 独立目录。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootShell } from '../boot.ts';
import { writeAgentConfig } from 'ac-agents-core';
import { BUILTIN_TOOL_NAMES } from 'ac-plugin-core';

const ROOT = path.join('sandbox', 'test-reserved-' + process.pid);
const CATALOG = fileURLToPath(new URL('../../catalog/row-catalog.json', import.meta.url));
beforeEach(() => {
  fs.mkdirSync(ROOT, { recursive: true });
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
});
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

describe('保留字表一致性（cr-1928）', () => {
  it('boot 全树（缺省行集 = 全部能力行）注册面 ⊆ BUILTIN_TOOL_NAMES', async () => {
    writeAgentConfig(ROOT, { id: 'reserved', model: 'mock' });
    const boot = await bootShell({ dataRoot: ROOT, agentId: 'reserved', catalogFile: CATALOG });
    try {
      const tools = boot.ctx.get('tools') as { list(): Array<{ name: string }> };
      const registered = tools.list().map((t) => t.name).sort();
      const table = new Set(BUILTIN_TOOL_NAMES);
      const missing = registered.filter((n) => !table.has(n));
      expect(missing, '出厂行注册名未进保留字表（动态插件可抢注 → 出厂行 FAILED）').toEqual([]);
      // 五名专项（cr-1924 普查缺口）：协议载体 / 自省 / 重启面都是出厂注册
      for (const n of ['help', 'submit', 'session_digest', 'restart_shell', 'restart_host']) {
        expect(table.has(n), n).toBe(true);
      }
    } finally {
      await boot.close();
    }
  }, 30_000);

  it('骨架行零工具面门禁（cr-1932；menu-assembly §2.1 全文禁令）：boot 全树后任一骨架行（zone=skeleton）不得注册工具', async () => {
    writeAgentConfig(ROOT, { id: 'skeleton', model: 'mock' });
    const boot = await bootShell({ dataRoot: ROOT, agentId: 'skeleton', catalogFile: CATALOG });
    try {
      // 行 id → 工具名投影 = boot 审计快照 rowTools（rowToolFace 活查询的落盘面，与 conversation 同源）
      const graph = JSON.parse(fs.readFileSync(path.join(ROOT, 'agents', 'skeleton', 'boot-graph.json'), 'utf-8')) as { rowTools?: Record<string, string[]> };
      const rowTools = graph.rowTools ?? {};
      const skeletonIds = boot.rowset.rows.filter((r: { zone?: string }) => r.zone === 'skeleton').map((r: { id: string }) => r.id);
      expect(skeletonIds.length).toBeGreaterThan(0);
      const offenders = skeletonIds
        .map((id) => ({ id, tools: rowTools[id] ?? [] }))
        .filter((r) => r.tools.length > 0);
      // 骨架行注册工具 = 红（骨架只管管道：注册中心 / 会话机 / 账本 / 权限门）——无例外：
      // 要再加例外先改 menu-assembly §2.1 立法，本测试随之显式放行
      expect(offenders, '骨架行注册了工具面——工具归能力行（ac.rows），机制归机制行').toEqual([]);
    } finally {
      await boot.close();
    }
  }, 30_000);
});
