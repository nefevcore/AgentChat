// ============================================================
// tools 授权门：门随行集含 tools 即装配（per-run 现算投影 + 工具 waterfall 硬闸）。
//
// 门语义：
//   · fail-closed：投影空（无 auth）→ MCP 工具执行被拒，非 MCP 照常；
//   · 放行线：per-agent grants [{mcp}] → 该服务器工具可执行；
//   · 每 run 前重读：吊销后经 loop/before-run 边界生效（最终一致）；
//   · denials 优先：grants 与 denials 并存 → 拒绝；
//   · children 物化快照（subagent spawnOp → child auth.json ⊆ 父投影）
//     归 subagent 测试域，此处只验门语义。
// 全链真身：主线 ac-mcp 行 + 假连接（clientFactory 注入——零网络），
// tools.execute 走完整 waterfall（门在链上真拦截）；cr-2127 起 MCP 为单工具
// execute_mcp_tool，门按实参 server 裁断（serverOfCall）。
// ============================================================
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { bootShell } from '../boot.ts';
import type { Context } from '@agentchat/cordis';
import type { ToolResult } from 'ac-tools';
import type { McpConnection, McpToolDef } from 'ac-mcp-core';
import { writeAgentConfig } from 'ac-agents-core';

const ROOT = path.join('sandbox', 'test-gate-' + process.pid);
const CATALOG = path.join(process.env.AGENTCHAT_REPO_ROOT ?? process.cwd(), 'apps', 'catalog', 'row-catalog.json');
beforeEach(() => fs.mkdirSync(ROOT, { recursive: true }));
afterEach(() => fs.rmSync(ROOT, { recursive: true, force: true }));

/** 门拒绝文案（与 ac-shell-rows gate.ts 同文——精确等式锁契约，改文案须两侧同步） */
const DENIED_NO_SERVER = '工具 execute_mcp_tool 缺少 server 参数——MCP 调用须点名服务器（授权门按 mcp-server 投影裁断，fail-closed）。';
const DENIED_NOT_GRANTED = '工具 execute_mcp_tool 所属 MCP 服务器 "alpha" 不在本 agent 授权投影内（denials/未授予/行集不含 mcp 行）——门禁拒绝（fail-closed）。';

/** 假 MCP 服务器连接（主线 mcp.test.ts 同款——零网络零子进程） */
function fakeConnection(name: string, tools: McpToolDef[]): McpConnection {
  const state = { connected: false };
  const conn: McpConnection = {
    serverName: name,
    get connected() { return state.connected; },
    async connect() { state.connected = true; },
    async listTools() { return tools; },
    async callTool(toolName: string) { return { text: name + ':' + toolName }; },
    close() { state.connected = false; },
  };
  return conn;
}

const ECHO: McpToolDef = {
  name: 'gate_echo',
  description: '门测试回声',
  inputSchema: { type: 'object', properties: {} },
};

/** 装配带 mcp 行 + 假服务器 alpha 的壳（MCP 调用经单工具 execute_mcp_tool） */
async function bootWithMcp(agentId: string, writeAuth?: (root: string) => void) {
  // 正清单定义拷贝——mcp/math 点名才装（骨架行恒装，不进 rows）
  fs.copyFileSync(CATALOG, path.join(ROOT, 'row-catalog.json'));
  writeAgentConfig(ROOT, { id: agentId, model: 'mock', rows: ['mcp', 'math'] });
  writeAuth?.(ROOT);
  const boot = await bootShell({ dataRoot: ROOT, agentId, catalogFile: CATALOG });
  const mcp = boot.ctx.get('mcp', false) as {
    registerServer(def: { name: string; clientFactory: () => McpConnection }): void;
    serverOfCall(n: string, a?: Record<string, unknown>): string | null | undefined;
  } | undefined;
  if (mcp === undefined) throw new Error('mcp 服务缺席——基础行集应含 mcp 行');
  mcp.registerServer({ name: 'alpha', clientFactory: () => fakeConnection('alpha', [ECHO]) });
  const tools = boot.ctx.get('tools') as {
    list(): Array<{ name: string }>;
    execute(call: { name: string; args?: Record<string, unknown>; agentId?: string }): Promise<ToolResult>;
  };
  if (!tools.list().some((t) => t.name === 'execute_mcp_tool')) throw new Error('execute_mcp_tool 未注册（mcp 行未生效）');
  return { boot, mcp, tools };
}

/** MCP 调用主路径（cr-2128 扁平：server=alpha, tool=gate_echo，参数直接放顶层） */
function callMcp(tools: { execute(call: { name: string; args?: Record<string, unknown> }): Promise<ToolResult> }): Promise<ToolResult> {
  return tools.execute({ name: 'execute_mcp_tool', args: { server: 'alpha', tool: 'gate_echo' } });
}

/** 触发 run 边界（门在 loop/before-run 清投影缓存——吊销生效时点） */
async function runBoundary(ctx: Context): Promise<void> {
  await ctx.waterfall('loop/before-run', { request: { agent: 'x', model: 'mock', messages: [] } } as never,
    async () => ({ finish: 'completed' }) as never);
}

describe('tools 授权门（投影 per-run 现算 + 工具 waterfall 硬闸）', () => {
  it('fail-closed：无授权 → MCP 调用被拒，非 MCP 工具照常（装了即可见）', async () => {
    const { boot, mcp, tools } = await bootWithMcp('anon');
    try {
      expect(mcp.serverOfCall('execute_mcp_tool', { server: 'alpha' })).toBe('alpha');
      expect(mcp.serverOfCall('execute_mcp_tool', {})).toBeNull(); // 缺 server → 门 fail-closed 拒
      expect(mcp.serverOfCall('math')).toBeUndefined(); // 非 MCP 工具
      const denied = await callMcp(tools);
      expect(denied.ok).toBe(false);
      expect(denied.error).toBe(DENIED_NOT_GRANTED);
      // 非 MCP 工具：第一方行工具无第二闸（math 行基础集内）
      const math = await tools.execute({ name: 'math', args: { expression: '1+1' } });
      expect(math.ok).toBe(true);
    } finally {
      await boot.close();
    }
  }, 20_000);

  it('缺 server 经真实 execute 路径 fail-closed：键缺席由 schema 前置校验拒；空名 / 空白名由门拒（文案精确）', async () => {
    const { boot, tools } = await bootWithMcp('noserver');
    try {
      // 键缺席：ac-tools 前置校验（required: server）在 waterfall 之前拒——不进门，
      // 报错即文档（内联用法全文）；门分支兜的是键在场但解不出服务器名
      const absent = await tools.execute({ name: 'execute_mcp_tool', args: { tool: 'gate_echo' } });
      expect(absent.ok).toBe(false);
      expect(absent.error?.startsWith('工具 "execute_mcp_tool" 缺必填参数 server（schema required）——补参后重试。')).toBe(true);
      // 键在场但解不出名（空串 / 空白）→ 进 waterfall → 门 serverOfCall = null → fail-closed
      for (const args of [{ server: '' }, { server: '   ', tool: 'gate_echo' }]) {
        const denied = await tools.execute({ name: 'execute_mcp_tool', args });
        expect(denied.ok).toBe(false);
        expect(denied.error).toBe(DENIED_NO_SERVER);
      }
    } finally {
      await boot.close();
    }
  }, 20_000);

  it('放行线：per-agent grants [{mcp:alpha}] → alpha 工具可执行', async () => {
    const { boot, tools } = await bootWithMcp('granted', (root) => {
      fs.writeFileSync(path.join(root, 'agents', 'granted', 'auth.json'),
        JSON.stringify({ version: 1, agentId: 'granted', grants: [{ mcp: 'alpha' }], denials: [] }), 'utf-8');
    });
    try {
      const ok = await callMcp(tools);
      expect(ok.ok).toBe(true);
      expect(JSON.stringify(ok.output)).toContain('alpha:gate_echo');
      // arguments 整包兼容形态（cr-2128 前写法）仍放行——门只看 server 实参
      const compat = await tools.execute({ name: 'execute_mcp_tool', args: { server: 'alpha', tool: 'gate_echo', arguments: {} } });
      expect(compat.ok).toBe(true);
    } finally {
      await boot.close();
    }
  }, 20_000);

  it('每 run 前重读：放行 → 吊销（denials）→ run 边界后生效（最终一致）', async () => {
    const { boot, tools } = await bootWithMcp('flux', (root) => {
      fs.writeFileSync(path.join(root, 'agents', 'flux', 'auth.json'),
        JSON.stringify({ version: 1, agentId: 'flux', grants: [{ mcp: 'alpha' }], denials: [] }), 'utf-8');
    });
    try {
      // 初始放行（缓存此刻建立）
      expect((await callMcp(tools)).ok).toBe(true);
      // 宿主写者面吊销（denials 优先于一切）
      fs.writeFileSync(path.join(ROOT, 'agents', 'flux', 'auth.json'),
        JSON.stringify({ version: 1, agentId: 'flux', grants: [{ mcp: 'alpha' }], denials: [{ mcp: 'alpha' }] }), 'utf-8');
      // 同 run 内（缓存未失效）仍放行——生效时点 = run 收束 + 下次重读
      expect((await callMcp(tools)).ok).toBe(true);
      // run 边界 → 缓存失效 → 下一调用现算 → 拒绝
      await runBoundary(boot.ctx);
      const denied = await callMcp(tools);
      expect(denied.ok).toBe(false);
      expect(denied.error).toBe(DENIED_NOT_GRANTED);
    } finally {
      await boot.close();
    }
  }, 20_000);

  it('全局层 mcp-server 授权（全局有效条目 → 行集含 mcp 行的 agent 均放行）', async () => {
    const { boot, tools } = await bootWithMcp('globalgranted', (root) => {
      fs.writeFileSync(path.join(root, 'auth.json'),
        JSON.stringify({ version: 1, entries: [{ id: 'g1', asset: { kind: 'mcp-server', name: 'alpha' }, grantedAt: '2026-10-18T00:00:00Z', grantSource: 'user-webui' }] }), 'utf-8');
    });
    try {
      expect((await callMcp(tools)).ok).toBe(true);
    } finally {
      await boot.close();
    }
  }, 20_000);
});